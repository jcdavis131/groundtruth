// What /api/world/block answers with, and what it remembers. Three memories, nearest first:
//   the CDN        one address per square and stage, a week, then a month of "serve it and refresh behind"
//   this process   whole groups of 2 x 2 squares, so three neighbours of every new square are ready
//   Next's cache   the same groups, packed, shared by all server instances (on the host only)
// Only good answers are kept that long. An answer that may be better tomorrow (an old copy of the map, a survey
// without one height) stays an hour, and a failure is remembered for a few seconds, as a failure.

import { createHash, randomBytes } from "node:crypto";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";
import { unstable_cache } from "next/cache";
import { provenance, type Provenance } from "@/lib/provenance/types";
import { cutFar, FAR_EDGE_M, TALL_M, type FarSquare } from "./far";
import { BLOCK_M, blockBox, boxAround, FAR_GROUP, FAR_M, farBox, farGroupOf, GROUP, groupOf, type BlockId, type FarId, type GroupId, type Stage } from "./grid";
import { cutGround, GROUND, noGround, surveyed, type BlockGround, type GroundStage, type HeightNet } from "./ground";
import { cutMap } from "./osm";
import { shoresOf, WET_M, WET_N, type Wet } from "./shore";
import { askFar, askFineGround, askFirstGround, askMap, BlockError, SOURCES, type Asker, type MapAnswer } from "./sources";
import { decksOf } from "./span";

const zip = promisify(gzip);
const unzip = promisify(gunzip);

export const KEEP_S = 7 * 86_400;
export const STALE_S = 30 * 86_400;
/** A skyline changes slowly, and nobody stands in it. */
export const FAR_KEEP_S = 28 * 86_400;
/** For an answer that is usable but doubtful. */
export const BRIEF_S = 3_600;
const MEMORY_BYTES = 96 * 1024 * 1024;
const FAILED_MS = 8_000;
/** How long one service's word alone stands for an empty place in this process. */
const UNSURE_MS = 30_000;
const KEEP_MS = KEEP_S * 1000;
const BRIEF_MS = BRIEF_S * 1000;
/** Next refuses entries above 2 MB, its own wrapping included. */
const PACKED_MOST = 1_900_000;

// ------------------------------------------------------------------------------------ one visitor

/**
 * New work one visitor may cause: a full arrival at once, then what a car or a plane needs, and over an hour no
 * more than a share of what the services are asked in all. Kept answers cost nothing. The first ground is paid from
 * a purse of its own: it comes from an open data store that no volunteer runs, and must not use up what the map needs.
 */
export const VISITOR = { most: 24, perSecond: 0.25, hourMost: 96, hourPerSecond: 0.04, forgetS: 900, remembered: 20_000 } as const;
/**
 * A larger IPv6 network (/48) holds 65,536 home lines. One person can have all of them, or a city's phones share it.
 * Together they may cause as much as `times` visitors. In the queue that counts only while they have had more than `part`
 * of everything that was read lately: then all of them wait as one who has had the middle one's part. So one person
 * with borrowed lines gets that much of a busy hour and no more, and people on phones wait like everybody else.
 */
export const NETWORK = { times: 4, part: 1 / 8 } as const;
const COST = { map: 1, single: 0.5, fine: 1, first: 0.25, far: 1 } as const;
const purses = new Map<string, { left: number; hour: number; got: number; at: number }>();
const salt = randomBytes(16);
/** What was read lately, without the first ground, for each larger network, and for everybody under "". It fades to a third in `forgetS`. */
const lately = new Map<string, { read: number; at: number }>();
const readFor = (who: string, now: number) => {
  const l = lately.get(who);
  return l ? l.read * Math.exp((l.at - now) / 1000 / VISITOR.forgetS) : 0;
};
function note(who: string, cost: number, now: number) {
  const read = readFor(who, now) + cost;
  lately.delete(who);
  lately.set(who, { read, at: now });
  if (lately.size > VISITOR.remembered) lately.delete(lately.keys().next().value!);
}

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

/** The larger network a home line is in, or null: for IPv4 one address is all that is counted. */
export const networkName = (visitor: string): string | null => (visitor.endsWith("::/64") ? `${visitor.split(":").slice(0, 3).join(":")}::/48` : null);
/** Who counts as a neighbour in the queue: that network, or a range of 256 IPv4 addresses. */
const nearName = (visitor: string) => networkName(visitor) ?? visitor.split(".").slice(0, 3).join(".");

/** `spend` gives back a way to return the price. `extra`: a convenience, paid only from the better half of the purse and not held against the visitor in the queue. */
export interface Visitor extends Asker { spend(cost: number, extra?: boolean): () => void; /** The purse for the first ground. */ first: Pick<Visitor, "spend"> }

/** One purse as it is now. `size`: how many visitors it is for. */
function purseAt(name: string, size: number, now: number) {
  const old = purses.get(name);
  const past = old ? (now - old.at) / 1000 : 0;
  return {
    name, size,
    left: old ? Math.min(VISITOR.most * size, old.left + past * VISITOR.perSecond * size) : VISITOR.most * size,
    hour: old ? Math.min(VISITOR.hourMost * size, old.hour + past * VISITOR.hourPerSecond * size) : VISITOR.hourMost * size,
    // What the visitor has had, for the queue: a quarter of an hour later one reading is forgotten.
    got: old ? Math.max(0, old.got - (past * size) / VISITOR.forgetS) : 0,
  };
}

/** The addresses are hashed with a secret of this process, held in memory only and never logged. */
export function visitorOf(request: Request): Visitor {
  const secret = (what: string) => createHash("sha256").update(salt).update(what).digest("base64").slice(0, 16);
  const address = request.headers.get("x-vercel-forwarded-for") ?? request.headers.get("x-forwarded-for") ?? "";
  const visitor = visitorName(address.split(",")[0]);
  const near = secret(nearName(visitor));
  return account(`${near}:${secret(visitor)}`, networkName(visitor) ? near : undefined);
}

const FIRST = ":first";
/** `network`: the larger network that shares a second, coarser allowance. `kind`: which allowance, the map's or the first ground's. */
function account(name: string, network?: string, kind = ""): Visitor {
  const mine = (now: number, of = kind) => [purseAt(name + of, 1, now), ...(network ? [purseAt(network + of, NETWORK.times, now)] : [])];
  return {
    name, network,
    get first() {
      return account(name, network, FIRST);
    },
    // The first ground has its own allowance but counts here: whoever asks again stands behind somebody who has just landed.
    get had() {
      const now = Date.now();
      const first = mine(now, FIRST);
      const [own, together = 0] = mine(now, "").map((p, i) => (p.got + first[i].got) / p.size);
      return Math.round(network && readFor(network, now) > NETWORK.part * readFor("", now) ? Math.max(own, together) : own);
    },
    spend(cost, extra = false) {
      const now = Date.now();
      const all = mine(now);
      const wait = Math.max(...all.map(({ size, left, hour }) => {
        const [least, leastHour] = extra ? [(VISITOR.most * size) / 2, (VISITOR.hourMost * size) / 2] : [0, 0];
        return Math.max((cost + least - left) / (VISITOR.perSecond * size), (cost + leastHour - hour) / (VISITOR.hourPerSecond * size));
      }));
      const paid = wait > 0 ? 0 : cost;
      const felt = extra ? 0 : paid;
      // The first ground waits in no queue, so it is no part of anybody's turn.
      const turns = kind === FIRST ? 0 : felt;
      const count = (cost: number, now: number) => ["", ...(network ? [network] : [])].forEach((who) => note(who, cost, now));
      if (turns) count(turns, now);
      for (const { name, left, hour, got } of all) {
        purses.delete(name);
        purses.set(name, { left: left - paid, hour: hour - paid, got: got + felt, at: now });
      }
      while (purses.size > VISITOR.remembered) purses.delete(purses.keys().next().value!);
      if (wait > 0) throw new BlockError(429, "Too many new squares at once. The ones already built stay free.", Math.ceil(wait));
      return () => {
        if (turns) count(-turns, Date.now());
        for (const { name } of all) {
          const p = purses.get(name);
          if (p) purses.set(name, { ...p, left: p.left + cost, hour: p.hour + cost, got: p.got - (extra ? 0 : cost) });
        }
      };
    },
  };
}

// ------------------------------------------------------------------------------------- the memory

interface Kept { value: unknown; bytes: number; until: number }
const memory = new Map<string, Kept>();
let held = 0;
const coming = new Map<string, Promise<unknown>>();
const failed = new Map<string, { error: Error; until: number }>();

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

interface Keeper<T> { bytes: (v: T) => number; /** The longest a value stands, in seconds. */ most: number; /** How long this one may stand, in ms; only what stands longest is shared between processes. */ life: (v: T) => number; pack: (v: T) => Promise<string>; unpack: (s: string) => Promise<T> }
class NotKept<T> extends Error {
  constructor(readonly value: T) {
    super("not kept");
  }
}

/** A visitor over budget is that visitor's own matter; everybody else may still ask. */
const ownMatter = (error: unknown) => error instanceof BlockError && error.status === 429;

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
    if (bad && bad.until > now) throw bad.error;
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
    if (process.env.VERCEL === "1") {
      // What the closure holds is not part of Next's key, so the key itself is named beside the version.
      const shared = unstable_cache(async () => {
        const made = await make();
        const packed = k.life(made) === k.most * 1000 ? await k.pack(made) : "";
        if (!packed || packed.length > PACKED_MOST) throw new NotKept(made);
        return packed;
      }, ["world-block-3", key], { revalidate: k.most });
      try {
        value = await k.unpack(await shared());
      } catch (error) {
        if (error instanceof BlockError) throw error;
        if (error instanceof NotKept) value = error.value as T;
        else {
          console.warn("world.block cache=unavailable");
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
    if (error instanceof BlockError && !ownMatter(error)) {
      failed.set(key, { error, until: Date.now() + FAILED_MS });
      if (failed.size > 500) failed.delete(failed.keys().next().value!);
    }
    throw error;
  } finally {
    coming.delete(key);
  }
}

// --------------------------------------------------------------------------------- map and ground

interface Square { elements: string; count: number; dropped: number }
interface MapGroup extends Omit<MapAnswer, "elements"> { squares: Square[] }

const packed = {
  pack: async (v: unknown) => (await zip(JSON.stringify(v))).toString("base64"),
  unpack: async (s: string) => JSON.parse((await unzip(Buffer.from(s, "base64"))).toString()),
};
const mapKeeper: Keeper<MapGroup> = {
  ...packed, most: KEEP_S,
  bytes: (v) => v.squares.reduce((s, q) => s + q.elements.length * 2, 200),
  life: (v) => (v.old ? BRIEF_MS : !v.sure ? UNSURE_MS : v.unsaid ? BRIEF_MS : KEEP_MS),
};

const groupName = (g: GroupId) => `${g.epsg}/${g.gx}/${g.gy}`;
/** Groups that were too much for one question, asked by the square from then on. */
const crowded = new Set<string>();
function crowd(name: string) {
  crowded.add(name);
  if (crowded.size > 1_000) crowded.delete(crowded.values().next().value!);
}

function squareOf(answer: MapAnswer, b: BlockId): Square {
  const { elements, dropped } = cutMap(answer.elements, b);
  return { elements: JSON.stringify(elements), count: elements.length, dropped };
}
const facts = ({ elements: _, ...rest }: MapAnswer) => rest;

async function mapOf(b: BlockId, who: Visitor): Promise<{ from: MapGroup; square: Square }> {
  const g = groupOf(b);
  const name = groupName(g);
  const [qx, qy] = [b.bx - g.gx * GROUP, b.by - g.gy * GROUP];
  if (!crowded.has(name)) {
    try {
      const from = await recall(`map/${name}`, mapKeeper, async () => {
        const a = await askMap(boxAround(g.epsg, g.gx * GROUP * BLOCK_M, g.gy * GROUP * BLOCK_M, GROUP * BLOCK_M), who, () => who.spend(COST.map));
        return { ...facts(a), squares: [0, 1, 2, 3].map((k) => squareOf(a, { epsg: g.epsg, bx: g.gx * GROUP + (k % GROUP), by: g.gy * GROUP + Math.floor(k / GROUP) })) };
      });
      return { from, square: from.squares[qy * GROUP + qx] };
    } catch (error) {
      if (!(error instanceof BlockError) || !error.tooBig) throw error;
      crowd(name);
    }
  }
  const from = await recall(`square/${b.epsg}/${b.bx}/${b.by}`, mapKeeper, async () => {
    const a = await askMap(blockBox(b), who, () => who.spend(COST.single));
    return { ...facts(a), squares: [squareOf(a, b)] };
  });
  return { from, square: from.squares[0] };
}

interface Ground { net: HeightNet; at: number; url: string }
const HOLE = -2_147_483_648;
const groundKeeper: Keeper<Ground> = {
  most: KEEP_S,
  bytes: (v) => v.net.z.byteLength + 200,
  // "No data" everywhere can be the sea or the land next door, and it can be a survey that is out of order.
  life: (v) => (v.net.z.some((h) => !Number.isNaN(h)) ? KEEP_MS : BRIEF_MS),
  // Differences along each row, in centimetres: small numbers, which pack well.
  pack: async ({ net: { n, z }, at, url }) => {
    const d = new Int32Array(z.length);
    let last = 0;
    z.forEach((h, i) => {
      const cm = Math.round(h * 100);
      if (Number.isNaN(cm)) d[i] = HOLE;
      else {
        d[i] = cm - last;
        last = cm;
      }
    });
    return JSON.stringify({ n, at, url, d: (await zip(Buffer.from(d.buffer))).toString("base64") });
  },
  unpack: async (s) => {
    const { n, at, url, d } = JSON.parse(s) as { n: number; at: number; url: string; d: string };
    const raw = await unzip(Buffer.from(d, "base64"));
    const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const z = new Float32Array(n * n);
    let last = 0;
    for (let i = 0; i < z.length; i++) {
      const step = v.getInt32(i * 4, true);
      z[i] = step === HOLE ? NaN : (last += step) / 100;
    }
    return { net: { n, z }, at, url };
  },
};

async function groundOf(b: BlockId, stage: GroundStage, who: Visitor): Promise<{ ground: BlockGround; from: Ground | null; blank?: boolean }> {
  const g = groupOf(b);
  const side = GROUP * BLOCK_M;
  if (stage === "fine" && !surveyed(boxAround(g.epsg, g.gx * side, g.gy * side, side))) return { ground: noGround("fine"), from: null };
  const from = await recall(`${stage}/${groupName(g)}`, groundKeeper, async () => {
    if (stage === "fine") return askFineGround(g, who, () => who.spend(COST.fine));
    who.first.spend(COST.first);
    return askFirstGround(g);
  });
  return { ground: cutGround(from.net, stage, b.bx - g.gx * GROUP, b.by - g.gy * GROUP, blockBox(b)), from, blank: groundKeeper.life(from) !== KEEP_MS };
}

// -------------------------------------------------------------------------------------- the reply

export interface Gap { what: "map" | "ground"; why: "limit" | "source"; note: string }
export interface BlockReply { body: string; cacheControl: string }

const iso = (ms: number) => new Date(ms).toISOString();

function groundReceipt(stage: GroundStage, from: Ground): Provenance {
  const src = SOURCES[stage];
  const { stepM } = GROUND[stage];
  if (stage === "fine") {
    return provenance(src, {
      kind: "published", upstreamUrl: from.url, retrievedAt: iso(from.at), seriesId: "3DEPElevation ImageServer, exportImage",
      notes: [`Bare ground every ${stepM} m, rounded to a centimetre. Survey dates and native resolution vary and are not in the reply.`],
    });
  }
  return provenance(src, {
    kind: "estimate", retrievedAt: iso(from.at),
    method: `Cubic B-spline over the tiles' zoom 14 pixels, read every ${stepM} m and rounded to a centimetre.`,
    inputs: [{ sourceId: src.id, upstreamRecordUrl: from.url, retrievedAt: iso(from.at) }],
    notes: ["A first ground, good to a few metres. Replace it with stage=fine where that is ready."],
  });
}

const HOLD = "\u0000elements";

export async function buildBlock(b: BlockId, stage: Stage, who: Visitor): Promise<BlockReply> {
  const gaps: Gap[] = [];
  const receipts: Provenance[] = [];
  const caveats: string[] = [];
  /** Seconds this reply may be kept. */
  let life: number = KEEP_S;
  const gap = (what: Gap["what"], why: Gap["why"], note: string, most: number) => {
    gaps.push({ what, why, note });
    life = Math.min(life, most);
  };
  let map: Awaited<ReturnType<typeof mapOf>> | null = null;
  let height: Awaited<ReturnType<typeof groundOf>> | null = null;
  if (stage === "block") {
    const ground = groundOf(b, "first", who).catch((error: unknown) => {
      if (error instanceof BlockError) return null;
      throw error;
    });
    // Without a map there is no reply, but the ground may still be on its way: do not leave it unheard.
    ground.catch(() => {});
    map = await mapOf(b, who);
    height = await ground;
    if (!height) gap("ground", "source", "The terrain tiles did not load. Ask stage=first again.", 0);
    if (map.square.dropped) gap("map", "limit", `${map.square.dropped} trees, lamps or areas were left out: the square is too full for one reply.`, KEEP_S);
    if (map.from.old) gap("map", "source", `This is an old copy of the map, dated ${map.from.observedAt.slice(0, 10)}; no service had a newer one. What was built or changed since is not in it.`, BRIEF_S);
    if (map.from.unsaid) gap("map", "source", "A large water near here is left out: the map service gave its shore but not on which side the water is.", BRIEF_S);
    if (!map.from.sure && !map.square.count) gap("map", "source", "One map service says that nothing is here; no second one could confirm it.", 0);
    receipts.push(provenance(SOURCES.map, {
      kind: "published", upstreamUrl: map.from.url, retrievedAt: iso(map.from.at), releasedAt: map.from.observedAt,
      notes: [`Elements that touch the square, whole, read through ${map.from.service}. Addresses, owners and contacts are left out.`],
    }));
    if (map.square.elements.includes('"inside":')) caveats.push("Waters of 200 and more members come as their shore lines within 1200 m and whether the square's middle lies in them (inside). That is worked out here, from the service's word for the middle of the group and the lines between.");
    caveats.push("OpenStreetMap is made by volunteers: heights, trees and entrances are missing in many places.");
  } else height = await groundOf(b, stage, who);
  if (height?.blank) gap("ground", "source", "The survey sent only \"no data\" for this place, which can be true or a fault of the day.", BRIEF_S);
  if (height?.from) receipts.push(groundReceipt(stage === "fine" ? "fine" : "first", height.from));
  if (height?.ground.status === "partial") caveats.push("The heights have holes, given as null.");
  if (height?.ground.status === "none") caveats.push("The fine survey has no heights for this square. Keep the first ground.");

  const body = JSON.stringify({
    data: {
      schema: "arxiviq.block/1", ...b, origin: [b.bx * BLOCK_M, b.by * BLOCK_M], sizeM: BLOCK_M, bbox: blockBox(b), stage,
      status: gaps.length ? "partial" : "ready", gaps,
      osm: map && { osm3s: { timestamp_osm_base: map.from.observedAt }, elements: HOLD },
      ground: height?.ground ?? null,
    },
    provenance: receipts, generatedAt: iso(Date.now()), ...(caveats.length ? { caveats } : {}),
  });
  return {
    // The elements are kept as text; putting them in as text saves reading and writing them again.
    body: map ? body.replace(JSON.stringify(HOLD), () => map.square.elements) : body,
    cacheControl: !life ? "no-store" : life < KEEP_S ? `public, max-age=300, s-maxage=${life}` : `public, max-age=3600, s-maxage=${life}, stale-while-revalidate=${STALE_S}`,
  };
}

// ------------------------------------------------------------------------------------ the skyline

interface FarGroup extends Omit<MapAnswer, "elements"> { /** The coast breaks off in here. */ torn: boolean; squares: (Omit<FarSquare, "things"> & { things: string; wet: Wet | null; /** waters left out for an open outline */ open: number })[] }
const FAR_KEEP_MS = FAR_KEEP_S * 1000;
/** May be better in an hour: whole and of today, but for the water. */
const doubted = (v: FarGroup) => !v.sure || v.unsaid > 0 || v.torn;
const farKeeper: Keeper<FarGroup> = {
  ...packed, most: FAR_KEEP_S,
  bytes: (v) => v.squares.reduce((s, q) => s + (q.things.length + (q.wet ? q.wet.bits.length + q.wet.tide.length : 0)) * 2, 200),
  life: (v) => (doubted(v) ? BRIEF_MS : FAR_KEEP_MS),
};

async function farOf(f: FarId, who: Visitor): Promise<{ from: FarGroup; square: FarGroup["squares"][number] }> {
  const g = farGroupOf(f);
  const side = FAR_GROUP * FAR_M;
  const [i, j] = [f.fx - g.gx * FAR_GROUP, f.fy - g.gy * FAR_GROUP];
  const read = async (x: number, y: number, size: number): Promise<FarGroup> => {
    const { elements, ...rest } = await askFar(boxAround(g.epsg, x - FAR_EDGE_M, y - FAR_EDGE_M, size + 2 * FAR_EDGE_M), who, () => who.spend(COST.far, true));
    const asked = { x: x - g.gx * side - FAR_EDGE_M, y: y - g.gy * side - FAR_EDGE_M, size: size + 2 * FAR_EDGE_M };
    const { squares: wet, at, open, torn } = shoresOf(elements, g, asked, !!rest.land && !rest.unsaid);
    return { ...rest, torn, squares: cutFar(elements, g, undefined, decksOf(elements, g, at)).squares.map(({ things, ...s }, i) => ({ ...s, things: JSON.stringify(things), wet: wet[i], open: open[i] })) };
  };
  const name = `far/${groupName(g)}`;
  if (!crowded.has(name)) {
    try {
      const from = await recall(name, farKeeper, () => read(g.gx * side, g.gy * side, side));
      return { from, square: from.squares[j * FAR_GROUP + i] };
    } catch (error) {
      if (!(error instanceof BlockError) || !error.tooBig) throw error;
      crowd(name);
    }
  }
  const from = await recall(`farsquare/${f.epsg}/${f.fx}/${f.fy}`, farKeeper, async () => {
    const all = await read(f.fx * FAR_M, f.fy * FAR_M, FAR_M);
    return { ...all, squares: [all.squares[j * FAR_GROUP + i]] };
  });
  return { from, square: from.squares[0] };
}

const THINGS = "\u0000things";

export async function buildFar(f: FarId, who: Visitor): Promise<BlockReply> {
  const { from, square } = await farOf(f, who);
  const gaps: Gap[] = [];
  if (square.dropped) gaps.push({ what: "map", why: "limit", note: `${square.dropped} buildings of up to ${square.below} m were left out: the square is too full for one reply.` });
  if (from.old) gaps.push({ what: "map", why: "source", note: `This is an old copy of the map, dated ${from.observedAt.slice(0, 10)}.` });
  else if (!from.sure) gaps.push({ what: "map", why: "source", note: "The map service knows neither a tower nor a street here; no second one was asked." });
  if (from.unsaid) gaps.push({ what: "map", why: "source", note: "The water is left out: the map service gave the shore of a large one but not on which side the water is." });
  if (from.torn) gaps.push({ what: "map", why: "source", note: "The water is left out: the coast on the map is broken here." });
  if (square.open) gaps.push({ what: "map", why: "limit", note: `${square.open} waters were left out: their outline on the map is not closed.` });
  const body = JSON.stringify({
    data: {
      schema: "arxiviq.block-far/1", ...f, origin: [f.fx * FAR_M, f.fy * FAR_M], sizeM: FAR_M, bbox: farBox(f),
      status: gaps.length ? "partial" : "ready", gaps, observedAt: from.observedAt, tallM: TALL_M, unitM: 0.1,
      water: square.wet === null ? null : { stepM: WET_M, n: WET_N, ...square.wet }, things: THINGS,
    },
    provenance: [provenance(SOURCES.map, {
      kind: "published", upstreamUrl: from.url, retrievedAt: iso(from.at), releasedAt: from.observedAt,
      notes: [`Buildings, building parts and towers mapped with a height or floors that reach ${TALL_M} m, each with all its parts, and bridges over wide water, read through ${from.service}. Lines are rounded to a decimetre. Names and addresses are left out.`],
    }), ...(square.wet === null ? [] : [provenance(SOURCES.map, {
      kind: "estimate", retrievedAt: iso(from.at), releasedAt: from.observedAt,
      method: `Which points of a ${WET_M} m grid lie in water, from the shore lines and the side the water is on.`,
      inputs: [{ sourceId: SOURCES.map.id, upstreamRecordUrl: from.url, retrievedAt: iso(from.at) }],
      notes: ["For the horizon only. Water with a shore of less than 600 m is not in it."],
    })])],
    generatedAt: iso(Date.now()),
    caveats: ["OpenStreetMap is made by volunteers: a tower without a height or a number of floors on the map is not in this list."],
  });
  const life = doubted(from) ? BRIEF_S : FAR_KEEP_S;
  return {
    body: body.replace(JSON.stringify(THINGS), () => square.things),
    cacheControl: life < FAR_KEEP_S ? `public, max-age=300, s-maxage=${life}` : `public, max-age=86400, s-maxage=${life}, stale-while-revalidate=${STALE_S}`,
  };
}

/** For tests: an empty process. */
export function forgetBlocks() {
  memory.clear();
  held = 0;
  failed.clear();
  crowded.clear();
  purses.clear();
  lately.clear();
}
