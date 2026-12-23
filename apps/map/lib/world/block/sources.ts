// The public services behind /api/world/block, and how gently they are asked.
//
// Map services: each has one lane, so it answers one question of ours at a time, and starts at least 2 s
// apart (the gate of lib/server/upstream, shared with /api/world/scene). A question goes to the
// preferred free service; when it has not answered after 3 s the second one is asked as well, the first
// whole answer wins and the other request is dropped. An empty answer is believed only when a second
// service agrees. A service that fails rests, longer each time, or as long as it asks; when all have
// failed a question once, it goes round one more time, because their gateways often fail for a second only.
// A copy of the map that is months old is used only when nobody has a newer one, and one from years ago never.
//
// The skyline is asked for on the same lanes, but only as long as nobody is waiting for the map they stand on: a far
// question starts when no other waits, leaves one service free, and gives its own back as soon as a landing needs it.
//
// /api/world/scene asks two of these services for the live page at /drop and goes through the same gates. Its
// questions count against our hour (Rest), and while it has a gate closed we ask elsewhere. We never stand in line at a
// gate, so it is not held back by us beyond the 2 s between two questions.
//
// Elevation server: two lanes, one more try after a failure, the same rest. A question that has waited in line until
// there is no time left for an answer is sent back unasked and free.
//
// These are free services, most of them run by volunteers. Whatever comes in, this process asks each no more
// than a fixed number of times an hour, and one visitor holds only a few of the waiting places. The numbers
// and where they come from: README.md, "Load".

import { source } from "@/lib/provenance/sources";
import { CONUS_TERRAIN_BOUNDS } from "@/lib/liveWorld/terrain";
import { gateState, polite, RETRY_AFTER_CAP_MS, retryAfterMs, UpstreamError, USER_AGENT } from "@/lib/server/upstream";
import type { Box, GroupId } from "./grid";
import { decodeHeightPng, decodeHeightTiff, fineRequest, firstNet, GROUND, GroundError, mendTile, tilesFor, tileUrl, type HeightNet } from "./ground";
import { buildFarQuery, readFarReply } from "./far";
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
  mapWaiting: 16,
  /** Waiting places one address may hold. A landing touches four groups. */
  mapEach: 4,
  /** Waiting places all addresses of one larger network may hold. */
  mapNetwork: 8,
  /** Questions for the skyline: places in the queue, places for one address, and how long one waits for its turn. */
  farWaiting: 6,
  farEach: 1,
  farPatienceMs: 20_000,
  /** The part of each service's hour that is the skyline's even when landings could use up all of it. */
  farPart: 0.1,
  /** Questions to each map service in any hour. */
  mapHour: { dresel: 360, vk: 360, de: 120 },
  /** Older than this, a copy of the map is used only when nobody has a newer one, and is marked. */
  mapOldMs: 30 * 86_400_000,
  /** Older than this it is refused: too much has been built since. */
  mapOldestMs: 365 * 86_400_000,
  /** With an old copy in hand, how much longer to look for a newer one. */
  oldWaitMs: 8_000,
  mapBytes: 16 * 1024 * 1024,
  fineTryMs: 26_000,
  fineTotalMs: 48_000,
  /** A question with less time left than this is not put to the service: cold answers took up to 14.9 s. */
  fineLeastMs: 15_000,
  fineLanes: 2,
  fineWaiting: 8,
  fineEach: 4,
  fineHour: 360,
  fineBytes: 2 * 1024 * 1024,
  tileMs: 8_000,
  tileBytes: 512 * 1024,
  /** The first rest after a failure; three times as long after each further one, up to `restFailedMostMs`. */
  restMs: 4_000,
  /** After an outage somebody may be waiting: a service that is away is looked at this often, never more. */
  restFailedMostMs: 36_000,
  /** The shortest rest after "too many requests", when the service names no time, and the longest. */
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
export class Rest {
  private own = 0;
  private fails = 0;
  /** What is left of the share: a sixth of the hour's ceiling at once, the rest spread over the hour. */
  private left: number;
  private at = 0;
  private readonly burst: number;
  private readonly perMs: number;
  /** Calls through the gate that are in the count already, and those of others that are still to be. */
  private seen = 0;
  private owed = 0;
  /**
   * `hourMost`: requests in any hour, never more. `gate`: another route asks this service through the same gate.
   * What it asks comes out of the same hour, but it can take no more than half of what comes back to us.
   */
  constructor(hourMost: number, private readonly gate?: string) {
    if (gate) this.seen = gateState(gate).passed;
    this.left = this.burst = Math.floor(hourMost / 6);
    this.perMs = (hourMost - this.burst) / HOUR_MS;
  }
  private share() {
    const now = Date.now();
    const back = Math.max(0, now - this.at) * this.perMs;
    if (this.gate) {
      const { passed } = gateState(this.gate);
      this.owed = Math.min(this.burst, this.owed + Math.max(0, passed - this.seen));
      this.seen = Math.max(this.seen, passed);
    }
    const taken = Math.min(this.owed, back / 2);
    this.owed -= taken;
    this.left = Math.min(this.burst, this.left + back - taken);
    this.at = now;
    return this.left;
  }
  /** Closed until then: after a failure, or because the other route was refused there. */
  get until() {
    return Math.max(this.own, this.gate ? gateState(this.gate).blockedUntil : 0);
  }
  /** Notes one request that goes out now. */
  spend() {
    this.left = this.share() - 1;
    this.seen++;
  }
  /** When the service may be asked again; not later than now means at once. A turn at the gate is taken only when it is free. */
  openAt() {
    const short = 1 - this.share();
    return Math.max(this.until, this.gate ? gateState(this.gate).next : 0, short > 0 ? Date.now() + Math.ceil(short / this.perMs) : 0);
  }
  /** Room for a request that is a convenience, not a need. */
  spare() {
    return this.share() > this.burst / 2;
  }
  good() {
    this.fails = 0;
  }
  bad(error: unknown) {
    const [least, most] = error instanceof UpstreamError && error.status === 429 ? [LIMITS.restRefusedMs, LIMITS.restMostMs] : [0, LIMITS.restFailedMostMs];
    const own = Math.max(least, Math.min(most, LIMITS.restMs * 3 ** Math.min(this.fails++, 5)));
    const asked = error instanceof UpstreamError ? Math.min(error.retryAfterMs ?? 0, RETRY_AFTER_CAP_MS) : 0;
    this.own = Math.max(this.own, Date.now() + Math.max(own, asked));
  }
  clear(hour = true) {
    this.own = this.fails = 0;
    if (hour) this.clearHour();
  }
  clearHour() {
    this.left = this.burst;
    this.owed = 0;
  }
}

/**
 * Whose question it is: an opaque name for one address, `neighbourhood:address`, and how much new work it has caused
 * lately. `network`: a larger network that holds no more places than its share, because one person can have all of it.
 */
export interface Asker { name: string; network?: string; had: number }
const networkOf = (name: string) => name.split(":")[0];
/** This many places held by neighbours in a network weigh as much as one held by the visitor. */
const NEIGHBOURS = 4;
/**
 * How far back a question stands in a line: what its visitor has had and holds there already, and what the visitor's
 * network holds. So a network with many addresses cannot fill the line in front of somebody from elsewhere, and people
 * who share one, as on a phone, are hardly set back.
 */
function turnOf(owner: Asker, held: string[]): number {
  const mine = held.filter((name) => name === owner.name).length;
  const near = held.filter((name) => networkOf(name) === networkOf(owner.name)).length - mine;
  return owner.had + mine + Math.floor(near / NEIGHBOURS);
}
const NOBODY: Asker = { name: "", had: 0 };
/** Takes the price of a question, or turns it away by throwing. What it gives back returns the price. */
type Pay = () => () => void;
const FREE: Pay = () => () => {};

const BUSY_YOURS = "You already have several new squares on the way. Ask again when one has come.";

// ---------------------------------------------------------------------------------------- the map

export interface MapAnswer extends MapReply {
  service: string;
  url: string;
  at: number;
  /** False: an old copy, or nothing is there and one service alone says so. */
  sure: boolean;
  /** The copy is older than LIMITS.mapOldMs, and nobody had a newer one. */
  old: boolean;
  /** Of a skyline only: the map knows a shore, or something that stands on land. */
  land?: boolean;
}

/** The service's copy of the map is not today's. */
class AgeError extends MapError {}

interface Lane { busy: boolean; rest: Rest; /** What the skyline may take of it in any case. */ far: Rest }
const lane = (s: MapService): Lane => ({ busy: false, rest: new Rest(LIMITS.mapHour[s], MAP_SERVICES[s].gate), far: new Rest(LIMITS.mapHour[s] * LIMITS.farPart) });
const lanes: Record<MapService, Lane> = { dresel: lane("dresel"), vk: lane("vk"), de: lane("de") };

interface Job {
  /** The text of the question, and the reader of its answer. */
  query: string;
  read: (raw: unknown) => MapReply & { witness?: boolean; land?: boolean };
  /** For the skyline: everybody else comes first. */
  far: boolean;
  owner: string;
  network?: string;
  /** Its place in the queue (turnOf). Lower comes first, then the older question. */
  turn: number;
  order: MapService[];
  tried: Set<MapService>;
  running: Map<MapService, AbortController>;
  /** When it last went to a service; 0 while it only waits. */
  lastStart: number;
  /** For a far question: since when it waits for its turn. */
  waitsFrom: number;
  endsAt: number;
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

function giveUp(job: Job) {
  job.end(() => {
    const spare = job.old?.elements.length ? job.old : (job.empty ?? job.old);
    if (spare) return job.resolve(spare);
    const next = secondsUntil(Math.min(...job.order.map((s) => lanes[s].rest.openAt())));
    const aged = job.errors.findLast((e) => e instanceof AgeError);
    if (aged) return job.reject(new BlockError(502, (aged as AgeError).message, next));
    if (job.errors.some((e) => e instanceof MapError && e.tooBig)) return job.reject(new BlockError(504, "This square is too much for one question to the map services.", next, true));
    const refused = job.errors.every((e) => e instanceof UpstreamError && e.status === 429);
    const late = job.errors.some((e) => (e instanceof UpstreamError && e.status === 504) || (e instanceof DOMException && e.name === "TimeoutError"));
    if (refused || !job.lastStart) job.reject(new BlockError(503, "The public map services are resting. Try again shortly.", next));
    else if (late) job.reject(new BlockError(504, "The public map services were too slow for this square.", next));
    else job.reject(new BlockError(502, "The public map services could not answer for this square.", next));
  });
}

/** What a far question is stopped with when a landing needs its service. */
const STEP_ASIDE = "step aside";

async function tryMap(job: Job, service: MapService) {
  const lane = lanes[service];
  const { name, url, gate } = MAP_SERVICES[service];
  const stop = new AbortController();
  job.tried.add(service);
  job.running.set(service, stop);
  job.lastStart = Date.now();
  lane.busy = true;
  lane.rest.spend();
  if (job.far) lane.far.spend();
  const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(LIMITS.mapTryMs)]);
  try {
    const reply = await polite(gate, 2_000, 60_000, async () => {
      signal.throwIfAborted();
      const res = await ask(gate, url, {
        method: "POST",
        body: new URLSearchParams({ data: job.query }),
        headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
      }, signal);
      const body = await readBody(res, LIMITS.mapBytes, () => new MapError("The map of this square is too large.", true));
      let raw: unknown;
      try {
        raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
      } catch {
        throw new MapError("The map service sent something else than map data.");
      }
      return job.read(raw);
    });
    const age = Date.now() - Date.parse(reply.observedAt);
    if (age > LIMITS.mapOldestMs || age < -86_400_000) {
      throw new AgeError(`The map services only have a copy dated ${reply.observedAt.slice(0, 10)}, ${age < 0 ? "which cannot be" : "too old to pass for today's map"}.`);
    }
    lane.rest.good();
    const { witness, ...rest } = reply;
    const answer: MapAnswer = { ...rest, service: name, url, at: Date.now(), sure: true, old: age > LIMITS.mapOldMs };
    // Nobody is asked twice for a skyline.
    if (job.far) job.end(() => job.resolve({ ...answer, sure: !!witness && !answer.old }));
    else if (answer.old) {
      const better = !job.old || (reply.elements.length ? !job.old.elements.length || reply.observedAt > job.old.observedAt : false);
      if (better) job.old = { ...answer, sure: false };
      setTimeout(() => giveUp(job), LIMITS.oldWaitMs);
    } else if (reply.elements.length || job.empty) job.end(() => job.resolve(answer));
    // A broken copy of the map also says "nothing here", and says it quickly.
    else job.empty = { ...answer, sure: false };
  } catch (error) {
    if (stop.signal.reason === STEP_ASIDE) {
      job.tried.delete(service);
      job.waitsFrom = Date.now();
    } else if (!stop.signal.aborted) {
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

/** The questions in the order they are served: a landing before the next street of somebody who is there already. */
const inTurn = (far = false) => [...jobs].filter((job) => job.far === far).sort((a, b) => a.turn - b.turn);
const open = (s: MapService, now: number) => !lanes[s].busy && lanes[s].rest.openAt() <= now;

/** Gives free lanes work: waiting questions first, in turn, then a second service to slow ones. */
function pump() {
  const now = Date.now();
  const start = (job: Job) => {
    const race = job.running.size > 0;
    if (!race && job.tried.size === job.order.length && !job.empty && !job.old && !job.round++) job.tried.clear();
    const left = job.order.filter((s) => !job.tried.has(s));
    const free = left.find((s) => !lanes[s].busy && lanes[s].rest.openAt() <= now && (!race || lanes[s].rest.spare()));
    if (free) return void tryMap(job, free);
    if (race) return;
    const lent = [...jobs].find((j) => j.far && left.some((s) => j.running.has(s) && !j.running.get(s)!.signal.aborted));
    if (lent) return lent.running.forEach((stop) => stop.abort(STEP_ASIDE)); // its end calls this function again
    // Everybody left is resting: worth a short wait, not a long one. Where only the share of the hour is used up,
    // the next bit of it is near, and waiting here keeps the order: a landing first.
    const back = Math.min(...left.map((s) => lanes[s].rest.until));
    const soon = Math.min(...left.map((s) => Math.max(lanes[s].busy ? now : 0, lanes[s].rest.openAt())));
    if (back > now + LIMITS.mapPatienceMs || soon > job.endsAt - 5_000) giveUp(job);
  };
  const line = inTurn();
  for (const job of line) if (!job.running.size) start(job);
  for (const job of line) if (jobs.has(job) && job.running.size === 1 && job.tried.size === 1 && !job.round && now - job.lastStart >= LIMITS.raceAfterMs) start(job);
  // The skyline: at a service that no waiting landing could use, when there is plenty left, or a little of its own.
  const waiting = inTurn().filter((job) => !job.running.size);
  const roomy = (s: MapService) => open(s, now) && lanes[s].rest.spare();
  for (const job of inTurn(true)) {
    if (job.running.size) continue;
    const left = job.order.filter((s) => !job.tried.has(s));
    const next = left.find((s) => open(s, now) && !waiting.some((w) => w.order.includes(s) && !w.tried.has(s))
      && (lanes[s].far.openAt() <= now || (roomy(s) && job.order.some((o) => o !== s && roomy(o)))));
    if (next) void tryMap(job, next);
    else if (!left.length || now - job.waitsFrom >= LIMITS.farPatienceMs) giveUp(job);
  }
}

/**
 * Everything mapped in a box, from the first service that gives a whole answer. `pay` runs once the question
 * has its place in the queue; a question that no service was ever asked gets its price back.
 */
export async function askMap(box: Box, owner: Asker = NOBODY, pay = FREE): Promise<MapAnswer> {
  const line = inTurn();
  const mine = line.filter((job) => job.owner === owner.name).length;
  if (mine >= LIMITS.mapEach || (owner.network && line.filter((job) => job.network === owner.network).length >= LIMITS.mapNetwork)) throw new BlockError(429, BUSY_YOURS, 3);
  const turn = turnOf(owner, line.map((job) => job.owner));
  const full = () => new BlockError(503, "Too many new squares are being built. Try again shortly.", 10);
  // A full queue still takes a landing, in the place of a question that waits for somebody, or some network, that has had more.
  const last = line.length < LIMITS.mapWaiting ? null : line.findLast((job) => !job.lastStart);
  if (last === undefined || (last && last.turn <= turn)) throw full();
  const giveBack = pay();
  last?.end(() => last.reject(full()));
  return queue({ query: buildMapQuery(box), read: (raw) => readMapReply(raw, box), far: false, owner: owner.name, network: owner.network, turn, order: mapOrder(box) }, giveBack);
}

/** What stands high in a box, when nobody waits for anything nearer. One service, one answer: a skyline is not worth a second. */
export async function askFar(box: Box, owner: Asker = NOBODY, pay = FREE): Promise<MapAnswer> {
  const line = inTurn(true);
  if (line.filter((job) => job.owner === owner.name).length >= LIMITS.farEach) throw new BlockError(429, BUSY_YOURS, 5);
  if (line.length >= LIMITS.farWaiting) throw new BlockError(503, "Nearer squares come first. Ask for the skyline again shortly.", 20);
  return queue({ query: buildFarQuery(box), read: (raw) => readFarReply(raw, box), far: true, owner: owner.name, turn: line.length, order: mapOrder(box) }, pay());
}

function queue(what: Pick<Job, "query" | "read" | "far" | "owner" | "network" | "turn" | "order">, giveBack: () => void): Promise<MapAnswer> {
  return new Promise((resolve, reject) => {
    const tick = setInterval(pump, 500);
    const late = setTimeout(() => {
      job.errors.push(new DOMException("too slow", "TimeoutError"));
      giveUp(job);
    }, LIMITS.mapTotalMs);
    const job: Job = {
      ...what, tried: new Set(), waitsFrom: Date.now(), running: new Map(), lastStart: 0, endsAt: Date.now() + LIMITS.mapTotalMs, round: 0, errors: [], empty: null, old: null, resolve, reject,
      end(settle) {
        if (!jobs.delete(job)) return;
        clearInterval(tick);
        clearTimeout(late);
        for (const stop of job.running.values()) stop.abort();
        if (!job.lastStart) giveBack();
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

interface Waiting { name: string; turn: number; go: () => void; leave: (why: BlockError) => void }
const usgs = { active: [] as string[], waiting: [] as Waiting[], rest: new Rest(LIMITS.fineHour) };

export async function askFineGround(g: GroupId, owner: Asker = NOBODY, pay = FREE): Promise<GroundAnswer> {
  const resting = () => new BlockError(503, "The elevation service is resting. Try again shortly.", secondsUntil(usgs.rest.openAt()));
  if (usgs.rest.openAt() > Date.now()) throw resting();
  const held = [...usgs.active, ...usgs.waiting.map((w) => w.name)];
  if (held.filter((o) => o === owner.name).length >= LIMITS.fineEach) throw new BlockError(429, BUSY_YOURS, 5);
  const busy = () => new BlockError(503, "Too many squares wait for the elevation service. Try again shortly.", 15);
  const turn = turnOf(owner, held);
  // The same rule as for the map: in a full line somebody who has had less takes the last place.
  const last = usgs.waiting.length < LIMITS.fineWaiting ? null : usgs.waiting.toSorted((a, b) => a.turn - b.turn).at(-1)!;
  if (last && last.turn <= turn) throw busy();
  const giveBack = pay();
  last?.leave(busy());
  const ends = Date.now() + LIMITS.fineTotalMs;
  if (usgs.active.length < LIMITS.fineLanes) usgs.active.push(owner.name);
  else {
    let late: ReturnType<typeof setTimeout> | undefined;
    await new Promise<void>((go, no) => {
      const place: Waiting = {
        name: owner.name, turn, go,
        // Nobody was asked, so nothing is owed, and the service has done nothing wrong.
        leave(why) {
          usgs.waiting.splice(usgs.waiting.indexOf(place), 1);
          giveBack();
          no(why);
        },
      };
      usgs.waiting.push(place);
      late = setTimeout(() => place.leave(busy()), LIMITS.fineTotalMs - LIMITS.fineLeastMs);
    }).finally(() => clearTimeout(late));
  }
  const { query, place } = fineRequest(g);
  // A plain address, not a form: the publisher's own edge keeps the answer, also one that came too late for us.
  const url = `${EXPORT_URL}?${query}`;
  let asked = false;
  let slow = false;
  let refused: UpstreamError | null = null;
  try {
    for (let tries = 0; !refused && tries < 3 && ends - Date.now() >= LIMITS.fineLeastMs; tries++) {
      if (usgs.rest.openAt() > Date.now()) {
        if (!asked) giveBack();
        throw resting();
      }
      asked = true;
      usgs.rest.spend();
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
    if (!asked) {
      giveBack();
      throw busy();
    }
    usgs.rest.bad(refused);
    throw new BlockError(slow ? 504 : 502, "The elevation service did not answer for this square.", secondsUntil(usgs.rest.openAt()));
  } finally {
    usgs.active.splice(usgs.active.indexOf(owner.name), 1);
    const next = usgs.waiting.toSorted((a, b) => a.turn - b.turn)[0];
    if (next) {
      usgs.waiting.splice(usgs.waiting.indexOf(next), 1);
      usgs.active.push(next.name);
      next.go();
    }
  }
}

/** For tests: a new server process (`hour` false: the hour's count stays). Questions still on their way are dropped. */
export function forgetRests(hour = true) {
  for (const job of jobs) job.end(() => job.reject(new BlockError(503, "Forgotten.", 1)));
  for (const l of Object.values(lanes)) {
    l.busy = false;
    l.rest.clear(hour);
    l.far.clear(hour);
  }
  usgs.rest.clear(hour);
}
export function forgetHours() {
  for (const l of Object.values(lanes)) {
    l.rest.clearHour();
    l.far.clearHour();
  }
}

export const SOURCES = { map: source("openstreetmap"), first: source("aws-terrain-tiles"), fine: source("usgs-3dep") };
