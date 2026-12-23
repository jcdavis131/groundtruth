// The public services behind /api/world/block, and how gently they are asked.
//
// Map services: each has one lane, so it answers one question of ours at a time, and starts at least 2 s
// apart (the gate of lib/server/upstream, shared with /api/world/scene). A question goes to the
// preferred free service; when it has not answered after 3 s the second one is asked as well, the first
// whole answer wins and the other request is dropped. An empty answer is believed only when a second
// service agrees. A service that fails rests, longer each time, or as long as it asks; when all have
// failed a question once, it goes round one more time, because their gateways often fail for a second only.
//
// Elevation server: two lanes, one more try after a failure, the same rest.

import { source } from "@/lib/provenance/sources";
import { CONUS_TERRAIN_BOUNDS } from "@/lib/liveWorld/terrain";
import { polite, RETRY_AFTER_CAP_MS, retryAfterMs, UpstreamError, USER_AGENT } from "@/lib/server/upstream";
import type { Box, GroupId } from "./grid";
import { decodeHeightPng, decodeHeightTiff, fineRequest, firstNet, GROUND, GroundError, mendTile, tilesFor, tileUrl, type HeightNet } from "./ground";
import { buildMapQuery, MapError, readMapReply, type MapReply } from "./osm";

export class BlockError extends Error {
  constructor(readonly status: 429 | 502 | 503 | 504, message: string, readonly retryAfterS: number, readonly tooBig = false) {
    super(message);
  }
}

const MAP_SERVICES = {
  dresel: { name: "Dresel Systems", url: "https://ovp.dresel.systems/api-na/interpreter", gate: "overpass-scene-dresel" },
  vk: { name: "VK Maps", url: "https://maps.vk.com/osm/tools/overpass/api/interpreter", gate: "overpass-scene-vk" },
  de: { name: "FOSSGIS", url: "https://overpass-api.de/api/interpreter", gate: "overpass-block-de" },
} as const;
export type MapService = keyof typeof MAP_SERVICES;
const EXPORT_URL = "https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage";

export const LIMITS = {
  /** The second service is asked when the first has been silent this long. */
  raceAfterMs: 3_000,
  mapTryMs: 28_000,
  /** One question from first to last, kept under the route's 60 s. */
  mapTotalMs: 44_000,
  /** A question waits this long for a service that rests. */
  mapPatienceMs: 6_000,
  mapWaiting: 12,
  mapBytes: 16 * 1024 * 1024,
  fineTryMs: 26_000,
  fineTotalMs: 48_000,
  fineLanes: 2,
  fineWaiting: 8,
  fineBytes: 2 * 1024 * 1024,
  tileMs: 8_000,
  tileBytes: 512 * 1024,
  /** The first rest after a failure; three times as long after each further one. */
  restMs: 4_000,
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

/** A service that failed is left alone for a while. */
class Rest {
  until = 0;
  private fails = 0;
  good() {
    this.fails = 0;
  }
  bad(error: unknown) {
    const own = Math.min(LIMITS.restMostMs, LIMITS.restMs * 3 ** Math.min(this.fails++, 5));
    const asked = error instanceof UpstreamError ? Math.min(error.retryAfterMs ?? 0, RETRY_AFTER_CAP_MS) : 0;
    this.until = Math.max(this.until, Date.now() + Math.max(own, asked));
  }
  clear() {
    this.until = this.fails = 0;
  }
}

// ---------------------------------------------------------------------------------------- the map

export interface MapAnswer extends MapReply { service: string; url: string; at: number; /** False: nothing is there, says one service alone. */ sure: boolean }

interface Lane { busy: boolean; rest: Rest }
const lanes: Record<MapService, Lane> = { dresel: { busy: false, rest: new Rest() }, vk: { busy: false, rest: new Rest() }, de: { busy: false, rest: new Rest() } };

interface Job {
  box: Box;
  order: MapService[];
  tried: Set<MapService>;
  running: Map<MapService, AbortController>;
  lastStart: number;
  endsAt: number;
  round: number;
  errors: unknown[];
  empty: MapAnswer | null;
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

function giveUp(job: Job) {
  job.end(() => {
    if (job.empty) return job.resolve(job.empty);
    const next = secondsUntil(Math.min(...job.order.map((s) => lanes[s].rest.until)));
    if (job.errors.some((e) => e instanceof MapError && e.tooBig)) return job.reject(new BlockError(504, "This square is too much for one question to the map services.", next, true));
    const refused = job.errors.every((e) => e instanceof UpstreamError && e.status === 429);
    const late = job.errors.some((e) => (e instanceof UpstreamError && e.status === 504) || (e instanceof DOMException && e.name === "TimeoutError"));
    if (refused) job.reject(new BlockError(503, "The public map services are resting. Try again shortly.", next));
    else if (late) job.reject(new BlockError(504, "The public map services were too slow for this square.", next));
    else job.reject(new BlockError(502, "The public map services could not answer for this square.", next));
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
      signal.throwIfAborted();
      const res = await ask(gate, url, {
        method: "POST",
        body: new URLSearchParams({ data: buildMapQuery(job.box) }),
        headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
      }, signal);
      const body = await readBody(res, LIMITS.mapBytes, () => new MapError("The map of this square is too large.", true));
      let raw: unknown;
      try {
        raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
      } catch {
        throw new MapError("The map service sent something else than map data.");
      }
      return readMapReply(raw);
    });
    lane.rest.good();
    const answer: MapAnswer = { ...reply, service: name, url, at: Date.now(), sure: true };
    // A broken copy of the map also says "nothing here", and says it quickly.
    if (reply.elements.length || job.empty) job.end(() => job.resolve(answer));
    else job.empty = { ...answer, sure: false };
  } catch (error) {
    if (!stop.signal.aborted) {
      job.errors.push(error);
      const big = error instanceof MapError && error.tooBig;
      if (!big) lane.rest.bad(error);
      console.warn(`world.block map=${service} status=${error instanceof UpstreamError ? error.status : big ? "too-big" : error instanceof Error ? error.name : "failed"}`);
      if (big && job.running.size <= 1) giveUp(job);
    }
  } finally {
    job.running.delete(service);
    lane.busy = false;
    pump();
  }
}

/** Gives free lanes work: waiting questions first, in order, then a second service to slow ones. */
function pump() {
  const now = Date.now();
  const start = (job: Job) => {
    if (!job.running.size && job.tried.size === job.order.length && !job.empty && !job.round++) job.tried.clear();
    const left = job.order.filter((s) => !job.tried.has(s));
    const free = left.find((s) => !lanes[s].busy && lanes[s].rest.until <= now);
    if (free) return void tryMap(job, free);
    if (job.running.size) return;
    // Everybody left is resting: worth a short wait, not a long one.
    const soon = Math.min(...left.map((s) => (lanes[s].busy ? now : lanes[s].rest.until)));
    if (soon > now + LIMITS.mapPatienceMs || soon > job.endsAt - 5_000) giveUp(job);
  };
  for (const job of jobs) if (!job.running.size) start(job);
  for (const job of jobs) if (job.running.size === 1 && job.tried.size === 1 && !job.round && now - job.lastStart >= LIMITS.raceAfterMs) start(job);
}

/** Everything mapped in a box, from the first service that gives a whole answer. */
export function askMap(box: Box): Promise<MapAnswer> {
  if (jobs.size >= LIMITS.mapWaiting) return Promise.reject(new BlockError(503, "Too many new squares are being built. Try again shortly.", 10));
  return new Promise((resolve, reject) => {
    const tick = setInterval(pump, 500);
    const late = setTimeout(() => {
      job.errors.push(new DOMException("too slow", "TimeoutError"));
      giveUp(job);
    }, LIMITS.mapTotalMs);
    const job: Job = {
      box, order: mapOrder(box), tried: new Set(), running: new Map(), lastStart: 0, endsAt: Date.now() + LIMITS.mapTotalMs, round: 0, errors: [], empty: null, resolve, reject,
      end(settle) {
        if (!jobs.delete(job)) return;
        clearInterval(tick);
        clearTimeout(late);
        for (const stop of job.running.values()) stop.abort();
        settle();
      },
    };
    jobs.add(job);
    pump();
  });
}

// ------------------------------------------------------------------------------------- the ground

export interface GroundAnswer { net: HeightNet; at: number; url: string }

export async function askFirstGround(g: GroupId): Promise<GroundAnswer> {
  const signal = AbortSignal.timeout(LIMITS.tileMs);
  const tiles = tilesFor(g);
  const one = async (t: (typeof tiles)[number]): Promise<[string, Float32Array]> => {
    for (let again = true; ; again = false) {
      try {
        const res = await ask("terrain-tiles", tileUrl(t), { headers: { accept: "image/png" } }, signal);
        const heights = decodeHeightPng(await readBody(res, LIMITS.tileBytes, () => new GroundError("The terrain tile is too large.")));
        mendTile(heights);
        return [`${t[1]},${t[2]}`, heights];
      } catch (error) {
        if (!again || signal.aborted || (error instanceof UpstreamError && error.status < 500)) throw error;
      }
    }
  };
  try {
    const net = firstNet(g, new Map(await Promise.all(tiles.map(one))));
    return { net, at: Date.now(), url: tileUrl(tiles[0]) };
  } catch (error) {
    console.warn(`world.block ground=first status=${error instanceof UpstreamError ? error.status : "failed"}`);
    throw new BlockError(signal.aborted ? 504 : 502, "The terrain tiles for this square did not load.", 5);
  }
}

const usgs = { active: 0, waiting: [] as (() => void)[], rest: new Rest() };

export async function askFineGround(g: GroupId): Promise<GroundAnswer> {
  const resting = () => new BlockError(503, "The elevation service is resting. Try again shortly.", secondsUntil(usgs.rest.until));
  if (usgs.rest.until > Date.now()) throw resting();
  if (usgs.waiting.length >= LIMITS.fineWaiting) throw new BlockError(503, "The elevation service is busy. Try again shortly.", 15);
  const ends = Date.now() + LIMITS.fineTotalMs;
  if (usgs.active >= LIMITS.fineLanes) await new Promise<void>((go) => usgs.waiting.push(go));
  else usgs.active++;
  const { query, place } = fineRequest(g);
  // A plain address, not a form: the publisher's own edge keeps the answer, also one that came too late for us.
  const url = `${EXPORT_URL}?${query}`;
  let slow = false;
  let refused: UpstreamError | null = null;
  try {
    for (let tries = 0; !refused && tries < 3 && ends - Date.now() > 2_000; tries++) {
      if (usgs.rest.until > Date.now()) throw resting();
      const signal = AbortSignal.timeout(Math.min(LIMITS.fineTryMs, ends - Date.now()));
      try {
        const net = await polite("usgs-block-ground", 500, 60_000, async () => {
          const res = await ask("usgs-block-ground", url, { headers: { accept: "image/tiff" } }, signal);
          const file = await readBody(res, LIMITS.fineBytes, () => new GroundError("The elevation picture is too large."));
          return { n: GROUND.fine.group, z: decodeHeightTiff(file.buffer, GROUND.fine.group, place) };
        });
        usgs.rest.good();
        return { net, at: Date.now(), url };
      } catch (error) {
        slow = signal.aborted || (error instanceof UpstreamError && error.status === 504);
        console.warn(`world.block ground=fine status=${error instanceof UpstreamError ? error.status : slow ? "too-slow" : "failed"}`);
        // Its gateway gives up now and then and answers the next call well; a refusal means stay away.
        if (error instanceof UpstreamError && error.status < 500) refused = error;
        else await new Promise((r) => setTimeout(r, 1_000));
      }
    }
    usgs.rest.bad(refused);
    throw new BlockError(slow ? 504 : 502, "The elevation service did not answer for this square.", secondsUntil(usgs.rest.until));
  } finally {
    const next = usgs.waiting.shift();
    if (next) next();
    else usgs.active--;
  }
}

/** For tests: forget every rest, as a new server process would. */
export function forgetRests() {
  for (const l of Object.values(lanes)) l.rest.clear();
  usgs.rest.clear();
}

export const SOURCES = { map: source("openstreetmap"), first: source("aws-terrain-tiles"), fine: source("usgs-3dep") };
