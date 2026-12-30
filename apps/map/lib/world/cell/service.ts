// What /api/world/cell answers with, and what it remembers. Three memories, nearest first:
//   the CDN        one address per cell and part, a week, then a month of "serve it and refresh behind"; a deploy ends both
//   this process   finished scenes and grounds
//   Next's cache   the same, packed, shared by all server instances (on the host only), also after a deploy
// Only good answers are kept that long. An old copy of the map stays an hour, an unconfirmed empty place is not
// kept outside this process, and a failure is remembered for as long as it tells the visitor to wait, as a failure.

import { createHash, randomBytes } from "node:crypto";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";
import { unstable_cache } from "next/cache";
import { METRES_PER_LEVEL } from "@/lib/liveWorld/sceneSource";
import { provenance, type Provenance } from "@/lib/provenance/types";
import { quarters, windowOf, type CellId, type CellPart } from "./grid";
import { mergeElements } from "./osm";
import { buildScene, fitScene, STEPPED } from "./scene";
import { askGround, askMap, CellError, SOURCES, type Asker, type GroundAnswer, type MapAnswer } from "./sources";

const zip = promisify(gzip);
const unzip = promisify(gunzip);

export const KEEP_S = 7 * 86_400;
export const STALE_S = 30 * 86_400;
/** For an answer that is usable but doubtful. */
export const BRIEF_S = 3_600;
const MEMORY_BYTES = 96 * 1024 * 1024;
/** A failure stands this long at least, else as long as its reply tells the visitor to wait. */
const FAILED_MS = 8_000;
const FAILED_MOST_MS = 600_000;
/** How long one service's word alone stands for an empty place in this process. */
const UNSURE_MS = 30_000;
const KEEP_MS = KEEP_S * 1000;
const BRIEF_MS = BRIEF_S * 1000;
/** Next refuses entries above 2 MB, its own wrapping included. */
const PACKED_MOST = 1_900_000;

// ------------------------------------------------------------------------------------ one visitor

/**
 * New work one visitor may cause: a full arrival at once, then what a car or a plane needs, and over an hour no
 * more than a share of what the services are asked in all. Kept answers cost nothing.
 */
export const VISITOR = { most: 24, perSecond: 0.25, hourMost: 60, hourPerSecond: 0.02, forgetS: 900, remembered: 5_000 } as const;
const COST = { map: 1, quarter: 0.5, ground: 0.25 } as const;
/** Grounds on their way in this process, and of one visitor among them: each takes the processor for itself for a while. */
export const GROUNDS = { waiting: 16, each: 4 } as const;
const purses = new Map<string, { left: number; hour: number; got: number; at: number }>();
const salt = randomBytes(16);

/**
 * What counts as one visitor. A home line has a whole IPv6 network of 2^64 addresses (/64), so only that half
 * of the address counts; an IPv4 address written the IPv6 way is the IPv4 address.
 */
export function visitorName(address: string): string {
  const a = address.trim().toLowerCase().replace(/^\[|\]$|%.*$/g, "");
  if (!a.includes(":")) return a;
  const v4 = /^(?:0*:)*:?(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/.exec(a);
  if (v4) return v4[1];
  const [head, tail] = a.split("::");
  const groups = head ? head.split(":") : [];
  if (tail !== undefined) groups.push(...Array(Math.max(0, 8 - groups.length - (tail ? tail.split(":").length : 0))).fill("0"), ...(tail ? tail.split(":") : []));
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/** `spend` gives back a way to return the price. */
export interface Visitor extends Asker { spend(cost: number): () => void }
/** The address is hashed with a secret of this process, held in memory only and never logged. */
export function visitorOf(request: Request): Visitor {
  const address = request.headers.get("x-vercel-forwarded-for") ?? request.headers.get("x-forwarded-for") ?? "";
  const name = createHash("sha256").update(salt).update(visitorName(address.split(",")[0])).digest("base64").slice(0, 16);
  const purseAt = (now: number) => {
    const old = purses.get(name);
    const past = old ? (now - old.at) / 1000 : 0;
    return {
      left: old ? Math.min(VISITOR.most, old.left + past * VISITOR.perSecond) : VISITOR.most,
      hour: old ? Math.min(VISITOR.hourMost, old.hour + past * VISITOR.hourPerSecond) : VISITOR.hourMost,
      // What the visitor has had, for the queue: a quarter of an hour later one reading is forgotten.
      got: old ? Math.max(0, old.got - past / VISITOR.forgetS) : 0,
    };
  };
  return {
    name,
    get had() {
      return Math.round(purseAt(Date.now()).got);
    },
    spend(cost) {
      const now = Date.now();
      const purse = purseAt(now);
      const wait = Math.max((cost - purse.left) / VISITOR.perSecond, (cost - purse.hour) / VISITOR.hourPerSecond);
      const paid = wait > 0 ? 0 : cost;
      purses.delete(name);
      purses.set(name, { left: purse.left - paid, hour: purse.hour - paid, got: purse.got + paid, at: now });
      if (purses.size > VISITOR.remembered) purses.delete(purses.keys().next().value!);
      if (wait > 0) throw new CellError(429, "Too many new cells at once. The ones already built stay free.", Math.ceil(wait));
      return () => {
        const mine = purses.get(name);
        if (mine) purses.set(name, { ...mine, left: mine.left + cost, hour: mine.hour + cost, got: mine.got - cost });
      };
    },
  };
}

// ------------------------------------------------------------------------------------- the memory

interface Kept { value: unknown; bytes: number; until: number }
const memory = new Map<string, Kept>();
let held = 0;
const coming = new Map<string, Promise<unknown>>();
const failed = new Map<string, { error: CellError; until: number }>();

function keep(key: string, value: unknown, bytes: number, ms: number) {
  held -= memory.get(key)?.bytes ?? 0;
  memory.delete(key);
  memory.set(key, { value, bytes, until: Date.now() + ms });
  held += bytes;
  for (const [k, v] of memory) {
    if (held <= MEMORY_BYTES || k === key) break;
    memory.delete(k);
    held -= v.bytes;
  }
}

interface Keeper<T> { /** False: too raw to share, kept by this process alone. */ shared: boolean; bytes: (v: T) => number; /** How long the value may stand, in ms; only KEEP_S is shared between processes. */ life: (v: T) => number; pack: (v: T) => Promise<string>; unpack: (s: string) => Promise<T> }
class NotKept<T> extends Error {
  constructor(readonly value: T) {
    super("not kept");
  }
}

/** A visitor over budget is that visitor's own matter; everybody else may still ask. */
const ownMatter = (error: unknown) => error instanceof CellError && error.status === 429;

/** The value from memory, from the cache all instances share, or from `make`; one `make` at a time per key. */
async function recall<T>(key: string, k: Keeper<T>, make: () => Promise<T>): Promise<T> {
  for (;;) {
    const now = Date.now();
    const here = memory.get(key);
    if (here && here.until > now) {
      memory.delete(key);
      memory.set(key, here);
      return here.value as T;
    }
    const bad = failed.get(key);
    if (bad && bad.until > now) {
      const { status, message, tooBig } = bad.error;
      throw new CellError(status, message, Math.max(1, Math.ceil((bad.until - now) / 1000)), tooBig);
    }
    const same = coming.get(key) as Promise<T> | undefined;
    if (!same) break;
    try {
      return await same;
    } catch (error) {
      // Whoever asked first was turned away, not the question: the next one asks it on their own account.
      if (!ownMatter(error)) throw error;
    }
  }
  const run = (async () => {
    let value: T;
    if (k.shared && process.env.VERCEL === "1") {
      // What the closure holds is not part of Next's key, so the key itself is named beside the version. The text of
      // the function is part of it, and a new build may print that with other names: a text that never changes keeps
      // the cells through releases. So only the number empties the store. Raise it when what is kept changes.
      const shared = unstable_cache(Object.assign(async () => {
        const made = await make();
        const packed = k.life(made) === KEEP_MS ? await k.pack(made) : "";
        if (!packed || packed.length > PACKED_MOST) throw new NotKept(made);
        return packed;
      }, { toString: () => "world-cell" }), ["world-cell-2", key], { revalidate: KEEP_S, tags: ["world-cell", key] });
      try {
        value = await k.unpack(await shared());
      } catch (error) {
        if (error instanceof CellError) throw error;
        if (error instanceof NotKept) value = error.value as T;
        else {
          console.warn("world.cell cache=unavailable");
          value = await make();
        }
      }
    } else value = await make();
    keep(key, value, k.bytes(value), k.life(value));
    return value;
  })();
  coming.set(key, run);
  try {
    return await run;
  } catch (error) {
    if (error instanceof CellError && !ownMatter(error)) {
      failed.set(key, { error, until: Date.now() + Math.min(FAILED_MOST_MS, Math.max(FAILED_MS, error.retryAfterS * 1000)) });
      if (failed.size > 500) failed.delete(failed.keys().next().value!);
    }
    throw error;
  } finally {
    coming.delete(key);
  }
}

// ------------------------------------------------------------------------------------- the scene

/** The time a reply may take in all, under the route's 60 s. */
const REPLY_MS = 54_000;

type Receipt = Pick<MapAnswer, "observedAt" | "service" | "url" | "at">;
interface Built { text: string; receipts: Receipt[]; sure: boolean; old: boolean; levels: boolean; steps: boolean; sea: boolean }

/** `sure`: not an empty place on one service's word. An old copy with something in it is, for an hour. */
const lifeOf = (v: { sure: boolean; old: boolean }) => (!v.sure ? UNSURE_MS : v.old ? BRIEF_MS : KEEP_MS);
const vouched = (p: MapAnswer) => p.sure || (p.old && p.elements.length > 0);
const packed = async (v: unknown) => (await zip(JSON.stringify(v))).toString("base64");
const unpacked = async (s: string) => JSON.parse((await unzip(Buffer.from(s, "base64"))).toString()) as unknown;

const sceneKeeper: Keeper<Built> = { shared: true, bytes: (v) => v.text.length * 2 + 500, life: lifeOf, pack: packed, unpack: async (s) => (await unpacked(s)) as Built };
/** One quarter of a full cell, so that a second request only asks for what is still missing. Some 100 bytes a point. */
const quarterKeeper: Keeper<MapAnswer> = {
  shared: false, life: (v) => Math.min(lifeOf({ sure: vouched(v), old: v.old }), BRIEF_MS), pack: packed, unpack: async (s) => (await unpacked(s)) as MapAnswer,
  bytes: (v) => v.elements.reduce((sum, e) => sum + 200 + 100 * (e.type === "way" ? e.line.length : e.type === "node" ? 1 : e.members.reduce((n, m) => n + m.line.length, 0)), 0),
};

const nameOf = (c: CellId) => `${c.cx}/${c.cy}`;
/** Cells that were too much for one question, asked in quarters from then on. */
const crowded = new Set<string>();

async function mapOf(c: CellId, who: Visitor, endsAt: number): Promise<MapAnswer[]> {
  const name = nameOf(c);
  if (!crowded.has(name)) {
    try {
      return [await askMap(windowOf(c), who, () => who.spend(COST.map), endsAt)];
    } catch (error) {
      if (!(error instanceof CellError) || !error.tooBig) throw error;
      crowded.add(name);
      if (crowded.size > 1_000) crowded.delete(crowded.values().next().value!);
    }
  }
  const boxes = quarters(windowOf(c));
  const part = (k: number) => recall(`quarter/${name}/${k}`, quarterKeeper, () => askMap(boxes[k], who, () => who.spend(COST.quarter), endsAt, true).catch((error) => {
    if (!(error instanceof CellError) || !error.tooBig) throw error;
    // Nothing smaller is left to ask for, and the same question soon again would fail the same way. Unless the
    // service only had too much to do: then a short while helps, and the next try may go to another one.
    throw error.slow ? new CellError(504, "The public map services were too slow for this cell.", 30) : new CellError(504, "This cell is too much for the map services, even in parts.", 600);
  }));
  // Two at a time: all four would take every waiting place this visitor has.
  return [...(await Promise.all([part(0), part(1)])), ...(await Promise.all([part(2), part(3)]))];
}

async function sceneOf(c: CellId, who: Visitor, endsAt: number): Promise<Built> {
  const parts = await mapOf(c, who, endsAt);
  // The oldest part speaks for all.
  const observedAt = parts.map((p) => p.observedAt).sort()[0];
  const [sure, old] = [parts.every(vouched), parts.some((p) => p.old)];
  const elements = parts.length > 1 ? mergeElements(parts.map((p) => p.elements)) : parts[0].elements;
  const scene = buildScene(c, elements, { observedAt, at: Math.min(...parts.map((p) => p.at)), broken: parts.reduce((n, p) => n + p.broken, 0) });
  if (old) scene.notes.push(`This is an old copy of the map, dated ${observedAt.slice(0, 10)}; no service had a newer one. What was built or changed since is not in it.`);
  if (!sure) scene.notes.push(`One map service says that nothing is ${parts.length > 1 ? "in a part of this cell" : "here"}; no second one could confirm it.`);
  const text = fitScene(scene);
  if (!text) throw new CellError(502, "The streets, buildings and water of this cell are too much for one reply.", 600);
  const receipts = new Map(parts.map((p) => [`${p.url} ${p.observedAt}`, { observedAt: p.observedAt, service: p.service, url: p.url, at: p.at }]));
  return { text, receipts: [...receipts.values()], sure, old, levels: scene.buildings.some((b) => b.heightSource === "levels" || b.parts?.some((p) => p.heightSource)), steps: scene.notes.includes(STEPPED), sea: scene.areas.some((a) => a.id === "osm:coastline") };
}

// ------------------------------------------------------------------------------------- the reply

export interface CellReply { body: string; cacheControl: string }

const iso = (ms: number) => new Date(ms).toISOString();
const envelope = (data: string, receipts: Provenance[]) => `{"data":${data},"provenance":${JSON.stringify(receipts)},"generatedAt":"${iso(Date.now())}"}`;
const GOOD = `public, max-age=3600, s-maxage=${KEEP_S}, stale-while-revalidate=${STALE_S}`;

function sceneReceipts(v: Built): Provenance[] {
  const inputs = v.receipts.map((p) => ({ sourceId: SOURCES.map.id, upstreamRecordUrl: p.url, retrievedAt: iso(p.at), releasedAt: p.observedAt }));
  const estimate = (method: string) => provenance(SOURCES.map, { kind: "estimate", retrievedAt: inputs[0].retrievedAt, method, inputs });
  return [
    ...v.receipts.map((p) => provenance(SOURCES.map, {
      kind: "published", upstreamUrl: p.url, retrievedAt: iso(p.at), releasedAt: p.observedAt,
      notes: [`Read through ${p.service}. Roads and buildings that touch the window, whole; areas and waterways cut to it. Names, addresses and uses are left out.`],
    })),
    ...(v.levels ? [estimate(`Building heights marked "levels": building:levels x ${METRES_PER_LEVEL} m.`)] : []),
    ...(v.steps ? [estimate("Roofs mapped as pyramidal, cone, dome or onion: up to 24 flat steps between eaves and top, each the outline drawn smaller about its middle. Without a mapped roof:height a dome or onion is as high as half its width.")] : []),
    ...(v.sea ? [estimate("The area osm:coastline: coastline ways, land on their left, closed along the window.")] : []),
  ];
}

const groundKeeper: Keeper<GroundAnswer> = { shared: true, bytes: (v) => v.ground.elevationsM.length * 8 + 500, life: () => KEEP_MS, pack: packed, unpack: async (s) => (await unpacked(s)) as GroundAnswer };

function groundReply(cell: CellId, { ground, at, url, zooms }: GroundAnswer): CellReply {
  const src = SOURCES.ground;
  const notes = ["Heights from space show roofs and trees. What they leave of a town is taken out by its shape, so the ground can be some metres off."];
  if (zooms.at(-1)! < 14) notes.push(`The fine survey of this place does not count from the sea, so coarser heights (zoom ${zooms.at(-1)}) stand in for it.`);
  const data = {
    schema: "arxiviq.terrain/1", cell, status: "ready", fetchedAt: at, verticalDatum: "mixed, near mean sea level",
    source: { name: src.name, publisher: src.publisher, url: src.url, license: src.license, observedAt: null }, grid: ground, notes,
  };
  const receipt = provenance(src, {
    kind: "estimate", retrievedAt: iso(at), inputs: [{ sourceId: src.id, upstreamRecordUrl: url, retrievedAt: iso(at) }],
    method: `Cubic B-spline over the pixels of zoom ${zooms.join(" and ")}, read on a lattice of a hundredth of a cell; where the survey has buildings in it, a morphological opening and a Gaussian of 5 steps.`,
  });
  return { body: envelope(JSON.stringify(data), [receipt]), cacheControl: GOOD };
}

/** Whose grounds are on their way. */
const grounds: string[] = [];

export async function buildCell(cell: CellId, part: CellPart, who: Visitor): Promise<CellReply> {
  if (part === "ground") {
    return groundReply(cell, await recall(`ground/${nameOf(cell)}`, groundKeeper, async () => {
      if (grounds.filter((name) => name === who.name).length >= GROUNDS.each) throw new CellError(429, "You already have several grounds on the way. Ask again when one has come.", 2);
      if (grounds.length >= GROUNDS.waiting) throw new CellError(503, "Too many new cells are being built. Try again shortly.", 5);
      who.spend(COST.ground);
      grounds.push(who.name);
      try {
        return await askGround(cell);
      } finally {
        grounds.splice(grounds.indexOf(who.name), 1);
      }
    }));
  }
  // From here on, also for whoever first waits on somebody else's question and then asks again.
  const endsAt = Date.now() + REPLY_MS;
  const built = await recall(`scene/${nameOf(cell)}`, sceneKeeper, () => sceneOf(cell, who, endsAt));
  return { body: envelope(built.text, sceneReceipts(built)), cacheControl: !built.sure ? "no-store" : built.old ? `public, max-age=300, s-maxage=${BRIEF_S}` : GOOD };
}

/** For tests: an empty process. */
export function forgetCells() {
  memory.clear();
  held = 0;
  failed.clear();
  crowded.clear();
  purses.clear();
}
