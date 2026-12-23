// What /api/world/block answers with, and what it remembers. Three memories, nearest first:
//   the CDN        one address per square and stage, a week, then a month of "serve it and refresh behind"
//   this process   whole groups of 2 x 2 squares, so three neighbours of every new square are ready
//   Next's cache   the same groups, packed, shared by all server instances (on the host only)
// Only good answers are kept. A failure is remembered for a few seconds, as a failure.

import { createHash, randomBytes } from "node:crypto";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";
import { unstable_cache } from "next/cache";
import { provenance, type Provenance } from "@/lib/provenance/types";
import { BLOCK_M, blockBox, boxAround, GROUP, groupOf, type BlockId, type GroupId, type Stage } from "./grid";
import { cutGround, GROUND, noGround, surveyed, type BlockGround, type GroundStage, type HeightNet } from "./ground";
import { cutMap } from "./osm";
import { askFineGround, askFirstGround, askMap, BlockError, SOURCES, type MapAnswer } from "./sources";

const zip = promisify(gzip);
const unzip = promisify(gunzip);

export const KEEP_S = 7 * 86_400;
export const STALE_S = 30 * 86_400;
const MEMORY_BYTES = 96 * 1024 * 1024;
const FAILED_MS = 8_000;
/** How long one service's word alone stands for an empty place in this process. */
const UNSURE_MS = 30_000;
/** Next refuses entries above 2 MB, its own wrapping included. */
const PACKED_MOST = 1_900_000;

// ------------------------------------------------------------------------------------ one visitor

/** New work one visitor may cause: a full arrival at once, then what a car or a plane needs. Kept answers cost nothing. */
export const VISITOR = { most: 24, perSecond: 0.25, remembered: 5_000 } as const;
const COST = { map: 1, single: 0.5, fine: 1, first: 0.25 } as const;
const purses = new Map<string, { left: number; at: number }>();
const salt = randomBytes(16);

export interface Visitor { spend(cost: number): void }
/** The address is hashed with a secret of this process, held in memory only and never logged. */
export function visitorOf(request: Request): Visitor {
  const address = request.headers.get("x-vercel-forwarded-for") ?? request.headers.get("x-forwarded-for") ?? "";
  const key = createHash("sha256").update(salt).update(address.split(",")[0].trim()).digest("base64").slice(0, 16);
  return {
    spend(cost) {
      const now = Date.now();
      const old = purses.get(key);
      const left = old ? Math.min(VISITOR.most, old.left + ((now - old.at) / 1000) * VISITOR.perSecond) : VISITOR.most;
      const ok = left >= cost;
      purses.delete(key);
      purses.set(key, { left: ok ? left - cost : left, at: now });
      if (purses.size > VISITOR.remembered) purses.delete(purses.keys().next().value!);
      if (!ok) throw new BlockError(429, "Too many new squares at once. The ones already built stay free.", Math.ceil((cost - left) / VISITOR.perSecond));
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

interface Keeper<T> { bytes: (v: T) => number; good: (v: T) => boolean; pack: (v: T) => Promise<string>; unpack: (s: string) => Promise<T> }
class NotKept<T> extends Error {
  constructor(readonly value: T) {
    super("not kept");
  }
}

/** The value from memory, from the cache all instances share, or from `make`; one `make` at a time per key. */
async function recall<T>(key: string, k: Keeper<T>, make: () => Promise<T>): Promise<T> {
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
  if (same) return same;
  const run = (async () => {
    let value: T;
    if (process.env.VERCEL === "1") {
      // What the closure holds is not part of Next's key, so the key itself is named beside the version.
      const shared = unstable_cache(async () => {
        const made = await make();
        const packed = k.good(made) ? await k.pack(made) : "";
        if (!packed || packed.length > PACKED_MOST) throw new NotKept(made);
        return packed;
      }, ["world-block-1", key], { revalidate: KEEP_S });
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
    keep(key, value, k.bytes(value), k.good(value) ? KEEP_S * 1000 : UNSURE_MS);
    return value;
  })();
  coming.set(key, run);
  try {
    return await run;
  } catch (error) {
    // A visitor over budget is that visitor's own matter; everybody else may still ask.
    if (error instanceof BlockError && error.status !== 429) {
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
interface MapGroup extends Pick<MapAnswer, "observedAt" | "service" | "url" | "at" | "sure"> { squares: Square[] }

const mapKeeper: Keeper<MapGroup> = {
  bytes: (v) => v.squares.reduce((s, q) => s + q.elements.length * 2, 200),
  good: (v) => v.sure,
  pack: async (v) => (await zip(JSON.stringify(v))).toString("base64"),
  unpack: async (s) => JSON.parse((await unzip(Buffer.from(s, "base64"))).toString()) as MapGroup,
};

const groupName = (g: GroupId) => `${g.epsg}/${g.gx}/${g.gy}`;
/** Groups that were too much for one question, asked by the square from then on. */
const crowded = new Set<string>();

function squareOf(answer: MapAnswer, b: BlockId): Square {
  const { elements, dropped } = cutMap(answer.elements, b);
  return { elements: JSON.stringify(elements), count: elements.length, dropped };
}
const facts = ({ observedAt, service, url, at, sure }: MapAnswer) => ({ observedAt, service, url, at, sure });

async function mapOf(b: BlockId, who: Visitor): Promise<{ from: MapGroup; square: Square }> {
  const g = groupOf(b);
  const name = groupName(g);
  const [qx, qy] = [b.bx - g.gx * GROUP, b.by - g.gy * GROUP];
  if (!crowded.has(name)) {
    try {
      const from = await recall(`map/${name}`, mapKeeper, async () => {
        who.spend(COST.map);
        const a = await askMap(boxAround(g.epsg, g.gx * GROUP * BLOCK_M, g.gy * GROUP * BLOCK_M, GROUP * BLOCK_M));
        return { ...facts(a), squares: [0, 1, 2, 3].map((k) => squareOf(a, { epsg: g.epsg, bx: g.gx * GROUP + (k % GROUP), by: g.gy * GROUP + Math.floor(k / GROUP) })) };
      });
      return { from, square: from.squares[qy * GROUP + qx] };
    } catch (error) {
      if (!(error instanceof BlockError) || !error.tooBig) throw error;
      crowded.add(name);
      if (crowded.size > 1_000) crowded.delete(crowded.values().next().value!);
    }
  }
  const from = await recall(`square/${b.epsg}/${b.bx}/${b.by}`, mapKeeper, async () => {
    who.spend(COST.single);
    const a = await askMap(blockBox(b));
    return { ...facts(a), squares: [squareOf(a, b)] };
  });
  return { from, square: from.squares[0] };
}

interface Ground { net: HeightNet; at: number; url: string }
const HOLE = -2_147_483_648;
const groundKeeper: Keeper<Ground> = {
  bytes: (v) => v.net.z.byteLength + 200,
  good: () => true,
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

async function groundOf(b: BlockId, stage: GroundStage, who: Visitor): Promise<{ ground: BlockGround; from: Ground | null }> {
  const g = groupOf(b);
  const side = GROUP * BLOCK_M;
  if (stage === "fine" && !surveyed(boxAround(g.epsg, g.gx * side, g.gy * side, side))) return { ground: noGround("fine"), from: null };
  const from = await recall(`${stage}/${groupName(g)}`, groundKeeper, () => {
    who.spend(COST[stage]);
    return stage === "first" ? askFirstGround(g) : askFineGround(g);
  });
  return { ground: cutGround(from.net, stage, b.bx - g.gx * GROUP, b.by - g.gy * GROUP, blockBox(b)), from };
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
    if (!height) gaps.push({ what: "ground", why: "source", note: "The terrain tiles did not load. Ask stage=first again." });
    if (map.square.dropped) gaps.push({ what: "map", why: "limit", note: `${map.square.dropped} trees, lamps or areas were left out: the square is too full for one reply.` });
    if (!map.from.sure && !map.square.count) gaps.push({ what: "map", why: "source", note: "One map service says that nothing is here; no second one could confirm it." });
    receipts.push(provenance(SOURCES.map, {
      kind: "published", upstreamUrl: map.from.url, retrievedAt: iso(map.from.at), releasedAt: map.from.observedAt,
      notes: [`Elements that touch the square, whole, read through ${map.from.service}. Addresses, owners and contacts are left out.`],
    }));
    caveats.push("OpenStreetMap is made by volunteers: heights, trees and entrances are missing in many places.");
  } else height = await groundOf(b, stage, who);
  if (height?.from) receipts.push(groundReceipt(stage === "fine" ? "fine" : "first", height.from));
  if (height?.ground.status === "partial") caveats.push("The heights have holes, given as null.");
  if (height?.ground.status === "none") caveats.push("The fine survey does not cover this square. Keep the first ground.");

  const waiting = gaps.some((q) => q.why === "source");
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
    cacheControl: waiting ? "no-store" : `public, max-age=3600, s-maxage=${KEEP_S}, stale-while-revalidate=${STALE_S}`,
  };
}

/** For tests: an empty process. */
export function forgetBlocks() {
  memory.clear();
  held = 0;
  failed.clear();
  crowded.clear();
  purses.clear();
}
