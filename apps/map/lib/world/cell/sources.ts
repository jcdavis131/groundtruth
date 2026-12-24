// The public services behind /api/world/cell, and how gently they are asked.
//
// Map services: each has one lane, so it answers one question of ours at a time, and starts at least 2 s
// apart (the gate of lib/server/upstream, shared with /api/world/scene). A question goes to the
// preferred free service; when it has not answered after 3 s the second one is asked as well, the first
// whole answer wins and the other request is dropped. An empty answer is believed only when a second
// service agrees. A service that fails rests, longer each time, or as long as it asks; when all have
// failed a question once, it goes round one more time, because their gateways often fail for a second only.
// A copy of the map that is months old is used only when nobody has a newer one, and one from years ago never.
//
// These are free services, most of them run by volunteers. Whatever comes in, this process asks each no more
// than a fixed number of times an hour, and one visitor holds only a few of the waiting places. The numbers
// and where they come from: README.md, "Load". The heights come from open data on S3, which needs no such care.

import { setImmediate as nextTurn } from "node:timers/promises";
import { source } from "@/lib/provenance/sources";
import { CONUS_TERRAIN_BOUNDS } from "@/lib/liveWorld/terrain";
import { polite, RETRY_AFTER_CAP_MS, retryAfterMs, UpstreamError, USER_AGENT } from "@/lib/server/upstream";
import type { Box, CellId } from "./grid";
import { COARSE_ZOOMS, coarseTilesFor, decodeHeightPng, GroundError, groundOf, mendTile, TILE_ZOOM, tileKey, tilesFor, tileUrl, wrongDatum, type CellGround, type Tile, type TileHeights } from "./ground";
import { buildMapQuery, MapError, readMapReply, type MapReply } from "./osm";

export class CellError extends Error {
  constructor(readonly status: 429 | 502 | 503 | 504, message: string, readonly retryAfterS: number, readonly tooBig = false, /** Too big, or only asked of a busy service: nobody can tell. */ readonly slow = false) {
    super(message);
  }
}

const MAP_SERVICES = {
  dresel: { name: "Dresel Systems", url: "https://ovp.dresel.systems/api-na/interpreter", gate: "overpass-scene-dresel" },
  vk: { name: "VK Maps", url: "https://maps.vk.com/osm/tools/overpass/api/interpreter", gate: "overpass-scene-vk" },
  de: { name: "FOSSGIS", url: "https://overpass-api.de/api/interpreter", gate: "overpass-block-de" },
} as const;
export type MapService = keyof typeof MAP_SERVICES;

export const LIMITS = {
  /** The second service is asked when the first has been silent this long. */
  raceAfterMs: 3_000,
  mapTryMs: 28_000,
  /** One question from first to last, kept under the route's 60 s. */
  mapTotalMs: 44_000,
  /**
   * With less time left than this no question is started: a whole cell took VK Maps 6 to 13 s, three of four over 9 s,
   * and Dresel Systems 16 s (README.md, "Measured"). A later one to them mostly reaches nobody and still uses up their hour.
   * FOSSGIS answers in about 2 s and could start later; a number of its own won nothing in the simulation, so there is one for all.
   */
  mapLeastMs: 12_000,
  /** The same for a quarter of a full cell, which nobody has measured yet. */
  mapLeastPartMs: 6_000,
  /** A question waits this long for a service that rests. */
  mapPatienceMs: 6_000,
  mapWaiting: 16,
  /** Waiting places one address may hold. The page asks for two cells at a time, and a full one is asked in quarters, two at a time. */
  mapEach: 4,
  /** Questions to each map service in any hour. */
  mapHour: { dresel: 360, vk: 360, de: 60 },
  /** Older than this, a copy of the map is used only when nobody has a newer one, and is marked. */
  mapOldMs: 30 * 86_400_000,
  /** Older than this it is refused: too much has been built since. */
  mapOldestMs: 365 * 86_400_000,
  /** With an old copy in hand, how much longer to look for a newer one. */
  oldWaitMs: 8_000,
  mapBytes: 16 * 1024 * 1024,
  /** All tiles of a cell, first to last. */
  tileMs: 12_000,
  tileBytes: 512 * 1024,
  /** The first rest after a failure; three times as long after each further one. */
  restMs: 4_000,
  /** The shortest rest after "too many requests", when the service names no time. */
  restRefusedMs: 60_000,
  restMostMs: 5 * 60_000,
} as const;

/** The whole body, or an error as soon as it grows past `most`. */
export async function readBody(res: Response, most: number, tooLarge: () => Error): Promise<Uint8Array<ArrayBuffer>> {
  if (Number(res.headers.get("content-length")) > most) {
    void res.body?.cancel().catch(() => {});
    throw tooLarge();
  }
  const parts: Uint8Array[] = [];
  let size = 0;
  const reader = res.body?.getReader();
  for (let r = await reader?.read(); r && !r.done; r = await reader?.read()) {
    size += r.value.byteLength;
    if (size > most) {
      void reader?.cancel().catch(() => {});
      throw tooLarge();
    }
    parts.push(r.value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}

async function ask(name: string, url: string, init: RequestInit, signal: AbortSignal): Promise<Response> {
  const res = await fetch(url, { ...init, cache: "no-store", redirect: "error", signal, headers: { "user-agent": USER_AGENT, ...init.headers } });
  if (res.ok) return res;
  void res.body?.cancel().catch(() => {});
  throw new UpstreamError(name, res.status, `${name} answered ${res.status}`, retryAfterMs(res));
}

const HOUR_MS = 3_600_000;

/** A service that failed is left alone for a while, and so is one that has given its share for now. */
class Rest {
  until = 0;
  private fails = 0;
  /** What is left of the share: a sixth of the hour's ceiling at once, the rest spread over the hour. */
  private left: number;
  private at = 0;
  private readonly burst: number;
  private readonly perMs: number;
  /** `hourMost`: requests in any hour, never more. */
  constructor(hourMost: number) {
    this.left = this.burst = Math.floor(hourMost / 6);
    this.perMs = (hourMost - this.burst) / HOUR_MS;
  }
  private share() {
    const now = Date.now();
    this.left = Math.min(this.burst, this.left + Math.max(0, now - this.at) * this.perMs);
    this.at = now;
    return this.left;
  }
  /** Notes one request that goes out now. */
  spend() {
    this.left = this.share() - 1;
  }
  /** When the service may be asked again; not later than now means at once. */
  openAt() {
    const short = 1 - this.share();
    return short > 0 ? Math.max(this.until, Date.now() + Math.ceil(short / this.perMs)) : this.until;
  }
  /** Room for a request that is a convenience, not a need. */
  spare() {
    return this.share() > this.burst / 2;
  }
  good() {
    this.fails = 0;
  }
  bad(error: unknown) {
    const least = error instanceof UpstreamError && error.status === 429 ? LIMITS.restRefusedMs : 0;
    const own = Math.max(least, Math.min(LIMITS.restMostMs, LIMITS.restMs * 3 ** Math.min(this.fails++, 5)));
    const asked = error instanceof UpstreamError ? Math.min(error.retryAfterMs ?? 0, RETRY_AFTER_CAP_MS) : 0;
    this.until = Math.max(this.until, Date.now() + Math.max(own, asked));
  }
  clear(hour = true) {
    this.until = this.fails = 0;
    if (hour) this.clearHour();
  }
  clearHour() {
    this.left = this.burst;
  }
}

/** Whose question it is: an opaque name for one address, and how much new work it has caused lately. */
export interface Asker { name: string; had: number }
const NOBODY: Asker = { name: "", had: 0 };
/** Takes the price of a question, or turns it away by throwing. What it gives back returns the price. */
type Pay = () => () => void;
const FREE: Pay = () => () => {};

const BUSY_YOURS = "You already have several new cells on the way. Ask again when one has come.";

// ---------------------------------------------------------------------------------------- the map

export interface MapAnswer extends MapReply {
  service: string;
  url: string;
  at: number;
  /** False: an old copy, or nothing is there and one service alone says so. */
  sure: boolean;
  /** The copy is older than LIMITS.mapOldMs, and nobody had a newer one. */
  old: boolean;
}

/** The service's copy of the map is not today's. */
class AgeError extends MapError {}

interface Lane { busy: boolean; rest: Rest }
const lane = (s: MapService): Lane => ({ busy: false, rest: new Rest(LIMITS.mapHour[s]) });
const lanes: Record<MapService, Lane> = { dresel: lane("dresel"), vk: lane("vk"), de: lane("de") };

interface Job {
  box: Box;
  owner: string;
  /** Its place in the queue: what its visitor had before it. Lower comes first, then the older question. */
  turn: number;
  order: MapService[];
  /** It cannot be asked in smaller parts. */
  smallest: boolean;
  tried: Set<MapService>;
  running: Map<MapService, AbortController>;
  /** When it last went to a service; 0 while it only waits. */
  lastStart: number;
  /** A service has been asked. Until then it costs nothing. */
  sent: boolean;
  /** Past this no service is asked any more: LIMITS.mapLeastMs. */
  startBy: number;
  round: number;
  errors: unknown[];
  empty: MapAnswer | null;
  old: MapAnswer | null;
  end: (settle: () => void) => void;
  resolve: (a: MapAnswer) => void;
  reject: (e: Error) => void;
}
const jobs = new Set<Job>();

/** Dresel holds North America and is asked only inside the area this site already uses it for. */
export function mapOrder([w, s, e, n]: Box): MapService[] {
  const [w0, s0, e0, n0] = CONUS_TERRAIN_BOUNDS;
  return w >= w0 && s >= s0 && e <= e0 && n <= n0 && w <= e ? ["dresel", "vk", "de"] : ["vk", "de"];
}

const secondsUntil = (t: number) => Math.max(5, Math.ceil((t - Date.now()) / 1000));

/** Refused for want of time, before any service was asked. */
const noTurn = (part: boolean) => new CellError(503, part ? "This cell is full and comes in parts. Ask again for the rest." : "No map service had a turn for this cell in time. Try again shortly.", 9);

function giveUp(job: Job) {
  job.end(() => {
    const spare = job.old?.elements.length ? job.old : (job.empty ?? job.old);
    if (spare) return job.resolve(spare);
    const opens = Math.min(...job.order.map((s) => lanes[s].rest.openAt()));
    if (!job.sent && opens <= Date.now()) return job.reject(noTurn(job.smallest));
    const next = secondsUntil(opens);
    const aged = job.errors.findLast((e) => e instanceof AgeError);
    if (aged) return job.reject(new CellError(502, (aged as AgeError).message, next));
    const big = job.errors.filter((e) => e instanceof MapError && e.tooBig) as MapError[];
    if (big.length) return job.reject(new CellError(504, "This cell is too much for one question to the map services.", next, true, big.every((e) => e.slow)));
    const refused = job.errors.every((e) => e instanceof UpstreamError && e.status === 429);
    const late = job.errors.some((e) => (e instanceof UpstreamError && e.status === 504) || (e instanceof DOMException && e.name === "TimeoutError"));
    if (refused || !job.sent) job.reject(new CellError(503, "The public map services are resting. Try again shortly.", next));
    else if (late) job.reject(new CellError(504, "The public map services were too slow for this cell.", next));
    else job.reject(new CellError(502, "The public map services could not answer for this cell.", next));
  });
}

async function tryMap(job: Job, service: MapService) {
  const lane = lanes[service];
  const { name, url, gate } = MAP_SERVICES[service];
  const stop = new AbortController();
  job.tried.add(service);
  job.running.set(service, stop);
  job.lastStart = Date.now();
  lane.busy = true;
  const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(LIMITS.mapTryMs)]);
  try {
    const reply = await polite(gate, 2_000, 60_000, async () => {
      // The gate is shared, and may have held it up for too long.
      if (Date.now() > job.startBy) stop.abort();
      signal.throwIfAborted();
      lane.rest.spend();
      job.sent = true;
      const res = await ask(gate, url, {
        method: "POST",
        body: new URLSearchParams({ data: buildMapQuery(job.box) }),
        headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
      }, signal);
      const body = await readBody(res, LIMITS.mapBytes, () => new MapError("The map of this cell is too large.", true));
      let raw: unknown;
      try {
        raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
      } catch {
        throw new MapError("The map service sent something else than map data.");
      }
      return readMapReply(raw);
    });
    const age = Date.now() - Date.parse(reply.observedAt);
    if (age > LIMITS.mapOldestMs || age < -86_400_000) {
      throw new AgeError(`The map services only have a copy dated ${reply.observedAt.slice(0, 10)}, ${age < 0 ? "which cannot be" : "too old to pass for today's map"}.`);
    }
    lane.rest.good();
    const answer: MapAnswer = { ...reply, service: name, url, at: Date.now(), sure: true, old: age > LIMITS.mapOldMs };
    if (answer.old) {
      const better = !job.old || (reply.elements.length ? !job.old.elements.length || reply.observedAt > job.old.observedAt : false);
      if (better) job.old = { ...answer, sure: false };
      setTimeout(() => giveUp(job), LIMITS.oldWaitMs);
    } else if (reply.elements.length || job.empty) job.end(() => job.resolve(answer));
    // A broken copy of the map also says "nothing here", and says it quickly.
    else job.empty = { ...answer, sure: false };
  } catch (error) {
    if (!stop.signal.aborted) {
      job.errors.push(error);
      const big = error instanceof MapError && error.tooBig;
      // Out of time can mean a full cell or a service with too much to do: smaller questions, and a rest.
      if (!big || error.slow) lane.rest.bad(error);
      console.warn(`world.cell map=${service} status=${error instanceof UpstreamError ? error.status : big ? "too-big" : error instanceof Error ? error.name : "failed"}`);
      // Smaller questions come next. Where there are none, another service may have the time that this one had not.
      if (big && job.running.size <= 1 && !(job.smallest && error.slow)) giveUp(job);
    }
  } finally {
    job.running.delete(service);
    lane.busy = false;
    pump();
  }
}

/** The questions in the order they are served: a landing before the next street of somebody who is there already. */
const inTurn = () => [...jobs].sort((a, b) => a.turn - b.turn);

/** Gives free lanes work: waiting questions first, in turn, then a second service to slow ones. */
function pump() {
  const now = Date.now();
  const start = (job: Job) => {
    const race = job.running.size > 0;
    // Too late for one more: what is on its way may still come.
    if (now > job.startBy) return void (race || giveUp(job));
    if (!race && job.tried.size === job.order.length && !job.empty && !job.old && !job.round++) job.tried.clear();
    const left = job.order.filter((s) => !job.tried.has(s));
    const free = left.find((s) => !lanes[s].busy && lanes[s].rest.openAt() <= now && (!race || lanes[s].rest.spare()));
    if (free) return void tryMap(job, free);
    if (race) return;
    // Everybody left is resting: worth a short wait, not a long one. Where only the share of the hour is used up,
    // the next bit of it is near, and waiting here keeps the order: a landing first.
    const back = Math.min(...left.map((s) => lanes[s].rest.until));
    const soon = Math.min(...left.map((s) => lanes[s].rest.openAt()));
    if (back > now + LIMITS.mapPatienceMs || soon > job.startBy) giveUp(job);
  };
  const line = inTurn();
  for (const job of line) if (!job.running.size) start(job);
  for (const job of line) if (jobs.has(job) && job.running.size === 1 && job.tried.size === 1 && !job.round && now - job.lastStart >= LIMITS.raceAfterMs) start(job);
}

/**
 * Everything mapped in a box, from the first service that gives a whole answer. `pay` runs once the question
 * has its place in the queue; a question that no service was ever asked gets its price back. `endsAt`: when the
 * whole reply must be done. `smallest`: the box is not going to be asked in parts.
 */
export async function askMap(box: Box, owner: Asker = NOBODY, pay = FREE, endsAt = Infinity, smallest = false): Promise<MapAnswer> {
  const time = Math.min(LIMITS.mapTotalMs, endsAt - Date.now());
  const least = smallest ? LIMITS.mapLeastPartMs : LIMITS.mapLeastMs;
  if (time < least) throw noTurn(smallest);
  const mine = [...jobs].filter((job) => job.owner === owner.name).length;
  if (mine >= LIMITS.mapEach) throw new CellError(429, BUSY_YOURS, 3);
  const turn = owner.had + mine;
  const full = () => new CellError(503, "Too many new cells are being built. Try again shortly.", 10);
  // A full queue still takes a landing, in the place of a question that waits for somebody who has had more.
  const last = jobs.size < LIMITS.mapWaiting ? null : inTurn().findLast((job) => !job.lastStart);
  if (last === undefined || (last && last.turn <= turn)) throw full();
  const giveBack = pay();
  last?.end(() => last.reject(full()));
  return new Promise((resolve, reject) => {
    const tick = setInterval(pump, 500);
    const late = setTimeout(() => {
      job.errors.push(new DOMException("too slow", "TimeoutError"));
      giveUp(job);
    }, time);
    const job: Job = {
      box, owner: owner.name, turn, order: mapOrder(box), smallest, tried: new Set(), running: new Map(), lastStart: 0, sent: false, startBy: Date.now() + time - least, round: 0, errors: [], empty: null, old: null, resolve, reject,
      end(settle) {
        if (!jobs.delete(job)) return;
        clearInterval(tick);
        clearTimeout(late);
        for (const stop of job.running.values()) stop.abort();
        if (!job.sent) giveBack();
        settle();
      },
    };
    jobs.add(job);
    pump();
  });
}

// ------------------------------------------------------------------------------------- the ground

export interface GroundAnswer { ground: CellGround; at: number; url: string; /** Zooms that were read, the finest first. */ zooms: number[] }

/** Decoded tiles of the last cells: neighbours share most of theirs. A tile weighs 256 kB, and a cell near 80 degrees needs 49. */
const TILES_KEPT = 64;
const kept = new Map<string, Promise<TileHeights>>();

async function readTile(t: Tile, signal: AbortSignal): Promise<TileHeights> {
  for (let again = true; ; again = false) {
    try {
      const res = await ask("terrain-tiles", tileUrl(t), { headers: { accept: "image/png" } }, signal);
      const z = decodeHeightPng(await readBody(res, LIMITS.tileBytes, () => new GroundError("The terrain tile is too large.")));
      // Between the wide pixels of a coarse tile a mountain side looks like a broken height.
      if (t[0] === TILE_ZOOM) mendTile(z);
      return { z, sources: res.headers.get("x-amz-meta-x-imagery-sources") ?? "" };
    } catch (error) {
      if (!again || signal.aborted || (error instanceof UpstreamError && error.status < 500)) throw error;
    }
  }
}

function tile(t: Tile, signal: AbortSignal): Promise<TileHeights> {
  const key = tileKey(t);
  const read = kept.get(key) ?? readTile(t, signal);
  kept.delete(key);
  kept.set(key, read);
  read.catch(() => { if (kept.get(key) === read) kept.delete(key); });
  if (kept.size > TILES_KEPT) kept.delete(kept.keys().next().value!);
  return read;
}

let line: Promise<unknown> = Promise.resolve();
/** Long sums one at a time, with a turn for everything else in between. */
function inLine<T>(work: () => T): Promise<T> {
  const mine = line.then(() => nextTurn()).then(work);
  line = mine.catch(() => {});
  return mine;
}

export async function askGround(c: CellId): Promise<GroundAnswer> {
  const signal = AbortSignal.timeout(LIMITS.tileMs);
  const got = new Map<string, TileHeights>();
  const read = async (tiles: Tile[]) => {
    const all = await Promise.all(tiles.map((t) => tile(t, signal)));
    tiles.forEach((t, i) => got.set(tileKey(t), all[i]));
    return all;
  };
  try {
    const tiles = tilesFor(c);
    const wrong = (await read(tiles)).flatMap((t, i) => (wrongDatum(t) ? [tiles[i]] : []));
    const zooms: number[] = wrong.length < tiles.length ? [TILE_ZOOM] : [];
    if (wrong.length) {
      for (const zoom of COARSE_ZOOMS) {
        const coarse = coarseTilesFor(wrong, zoom);
        if ((await read(coarse)).some(wrongDatum)) {
          for (const t of coarse) got.delete(tileKey(t));
          continue;
        }
        zooms.push(zoom);
        break;
      }
    }
    return { ground: await inLine(() => groundOf(c, got)), at: Date.now(), url: tileUrl(tiles[0]), zooms };
  } catch (error) {
    console.warn(`world.cell ground status=${error instanceof UpstreamError ? error.status : "failed"}`);
    throw new CellError(signal.aborted ? 504 : 502, "The terrain tiles for this cell did not load.", 5);
  }
}

/** For tests: a new server process (`hour` false: the hour's count stays). Questions still on their way are dropped. */
export function forgetRests(hour = true) {
  for (const job of jobs) job.end(() => job.reject(new CellError(503, "Forgotten.", 1)));
  for (const l of Object.values(lanes)) {
    l.busy = false;
    l.rest.clear(hour);
  }
  kept.clear();
}
export function forgetHours() {
  for (const l of Object.values(lanes)) l.rest.clearHour();
}

export const SOURCES = { map: source("openstreetmap"), ground: source("aws-terrain-tiles") };
