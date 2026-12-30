import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { unstable_cache } from "next/cache";
import { source } from "@/lib/provenance/sources";
import type { Enveloped, ProvenanceInput } from "@/lib/provenance/types";
import { polite, retryAfterMs, UpstreamError } from "@/lib/server/upstream";
import { USER_AGENT } from "@/lib/server/ua";
import type { SceneBuilding, ScenePoint, SceneRoad, SceneWindow, WorldScene } from "./scene";
import { SCENE_BACKUP_NOTE, SCENE_BUILDINGS_BACKUP_NOTE, SCENE_BUILDINGS_CACHED_NOTE, SCENE_BUILDINGS_SOURCE_PREFIX, SCENE_BUILDINGS_UNAVAILABLE_NOTE, SCENE_CACHED_NOTE } from "./sceneNotices";
import { CONUS_TERRAIN_BOUNDS } from "./terrain";

const PROVIDERS = {
  vk: "https://maps.vk.com/osm/tools/overpass/api/interpreter",
  dresel: "https://ovp.dresel.systems/api-na/interpreter",
} as const;
type Provider = keyof typeof PROVIDERS;
type ScenePart = "roads" | "buildings";
export const OSM_LICENSE = "https://www.openstreetmap.org/copyright";
const SOURCE = source("openstreetmap");
const ROAD_BUDGET_MS = 20_000;
const BUILDING_BUDGET_MS = 8_000;
const SOURCE_DEADLINE_MS = 44_000;
const ASSEMBLY_HEADROOM_MS = 500;
export const SCENE_TTL_MS = 15 * 60_000;
export const SCENE_LAST_GOOD_MS = 24 * 60 * 60_000;
export const SCENE_LIMITS = {
  roads: 800,
  buildings: 1200,
  vertices: 24_000,
  wayVertices: 512,
  sourceBytes: 4 * 1024 * 1024,
} as const;
const SCENE_CACHE_KEYS = 32;
const MAX_PENDING_SCENES = 8;
// Leave room for Next's JSON envelope and escaping inside the 2 MiB entry limit.
const MAX_PERSISTED_BYTES = 1_900_000;
const PROVIDER_BACKOFF_STATUS = [429, ...Array.from({ length: 100 }, (_, i) => 500 + i)];

export const HIGHWAYS = [
  "motorway", "motorway_link", "trunk", "trunk_link", "primary", "primary_link",
  "secondary", "secondary_link", "tertiary", "tertiary_link", "unclassified", "residential", "living_street",
];
const HIGHWAY_SET = new Set(HIGHWAYS);
const PUBLIC_ACCESS = ["", "yes", "permissive", "designated"];
const ACCESS_TAGS = ["access", "vehicle", "motor_vehicle", "motorcar"];
const CONDITIONAL_TAGS = [...ACCESS_TAGS.map((key) => `${key}:conditional`), "oneway:conditional", "oneway:motor_vehicle:conditional", "oneway:motorcar:conditional"];
const BASE_NOTES = [
  "Building coverage is partial. This scene uses closed building ways and omits multipolygon relations.",
  "Roads are a subset of OpenStreetMap motor roads. Access and traffic rules may be incomplete. This scene is for simulation.",
  "OpenStreetMap selects ways within the query box. Returned ways retain their full source geometry.",
  "Road widths use explicit OpenStreetMap contributor values where available. Other roads have centerlines only.",
];
export const METRES_PER_LEVEL = 3;

export class SceneSourceError extends Error {
  constructor(message: string, readonly status = 502, readonly retryable = false) {
    super(message);
  }
}

export function buildSceneQuery([west, south, east, north]: SceneWindow["bbox"], part: ScenePart = "roads"): string {
  const box = `(${[south, west, north, east].map((n) => n.toFixed(7)).join(",")})`;
  const access = ACCESS_TAGS.map((key) => `(${PUBLIC_ACCESS.map((value) => `t["${key}"] == "${value}"`).join(" || ")})`).join(" && ");
  const timeRestrictions = CONDITIONAL_TAGS.map((key) => `[!"${key}"]`).join("");
  const ways = part === "roads"
    ? `way["highway"~"^(${HIGHWAYS.join("|")})$"]["area"!="yes"][!"building"]${timeRestrictions}${box}(if:${access});`
    : `way["building"]["building"!~"^(no|construction|demolished|ruins)$"]${box}(if:is_closed());`;
  return [
    `[out:json][timeout:${part === "roads" ? 18 : 7}][maxsize:67108864];`,
    ways,
    // The extra row lets us disclose a limit without guessing from a count.
    `out geom ${SCENE_LIMITS[part] + 1};`,
  ].join("\n");
}

export type Fields = Record<string, unknown>;
type RoadMeasurements = Required<Pick<SceneRoad, "widthM" | "widthSource" | "tunnel">>;
type ParsedGeometry = Pick<WorldScene, "fetchedAt" | "buildings" | "notes"> & {
  observedAt: WorldScene["source"]["observedAt"];
  roads: (SceneRoad & RoadMeasurements)[];
};
type GeometryPart = ParsedGeometry & {
  part: ScenePart;
  bbox: SceneWindow["bbox"];
  provider: Provider;
};
type PartRequest = Pick<GeometryPart, "part" | "bbox"> & { preferred: Provider; endsAt: number };
type SceneParts = { roads: GeometryPart; buildings?: GeometryPart };

function record(value: unknown): Fields | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Fields : null;
}

function osmId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function observedTime(metadata: Fields): string | null {
  const value = metadata.timestamp_osm_base;
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value.replace(/Z$/, ".000Z") ? value : null;
}

export function sourceGeometry(way: Fields): { nodeIds: number[]; coordinates: ScenePoint[] } | null {
  const { nodes, geometry } = way;
  if (!Array.isArray(nodes) || !Array.isArray(geometry) || nodes.length !== geometry.length || nodes.length < 2 || !nodes.every(osmId)) return null;
  const coordinates: ScenePoint[] = [];
  const positions = new Map<number, ScenePoint>();
  for (const [index, raw] of geometry.entries()) {
    const point = record(raw);
    if (!point) return null;
    const { lon, lat } = point;
    if (typeof lon !== "number" || typeof lat !== "number" || !Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lon) > 180 || Math.abs(lat) > 90) return null;
    const previous = coordinates.at(-1);
    if (previous && Math.abs(previous[0] - lon) > 180) return null;
    const known = positions.get(nodes[index]);
    if (known && (known[0] !== lon || known[1] !== lat)) return null;
    const coordinate: ScenePoint = [lon, lat];
    coordinates.push(coordinate);
    positions.set(nodes[index], coordinate);
  }
  return { nodeIds: nodes, coordinates };
}

export function publicRoad(tags: Fields): tags is Fields & { highway: string } {
  return typeof tags.highway === "string" && HIGHWAY_SET.has(tags.highway) && tags.area !== "yes" && tags.building === undefined
    && ACCESS_TAGS.every((key) => tags[key] === undefined || (typeof tags[key] === "string" && PUBLIC_ACCESS.includes(tags[key])))
    && CONDITIONAL_TAGS.every((key) => tags[key] === undefined);
}

export function roadDirection(tags: Fields & { highway: string }): SceneRoad["oneway"] | null {
  const value = tags["oneway:motorcar"] ?? tags["oneway:motor_vehicle"] ?? tags.oneway;
  if (value === "-1" || value === "reverse") return "reverse";
  if (value === "yes" || value === "1" || value === "true") return "forward";
  if (value === "no" || value === "0" || value === "false") return "both";
  if (value !== undefined && value !== "") return null;
  return tags.highway === "motorway" || tags.highway === "motorway_link" || tags.junction === "roundabout" ? "forward" : "both";
}

export function roadLevel(value: unknown): number | null {
  if (typeof value !== "string" || !/^[+-]?\d{1,2}$/.test(value)) return null;
  const level = Number(value);
  return Math.abs(level) <= 10 ? level : null;
}

function parsedWidth(value: unknown): number | null {
  if (typeof value !== "string" || value.length > 32) return null;
  const raw = value.trim();
  const quantity = /^(\d+(?:\.\d+)?|\.\d+)(?:\s*(m|ft|'))?$/i.exec(raw);
  const feetAndInches = /^(\d+)'\s*(\d{1,2}(?:\.\d+)?)"$/.exec(raw);
  let metres = NaN;
  if (quantity) {
    const unit = quantity[2]?.toLowerCase();
    metres = Number(quantity[1]) * (unit === "'" || unit === "ft" ? 0.3048 : 1);
  } else if (feetAndInches && Number(feetAndInches[2]) < 12) {
    metres = Number(feetAndInches[1]) * 0.3048 + Number(feetAndInches[2]) * 0.0254;
  }
  return metres > 0 && metres <= 100 ? metres : null;
}

export function roadMeasurements(tags: Fields): RoadMeasurements {
  const rawTunnel = tags.tunnel;
  const tunnel = rawTunnel !== undefined && (typeof rawTunnel !== "string" || !["no", "false", "0"].includes(rawTunnel.trim().toLowerCase()));
  const carriageway = parsedWidth(tags["width:carriageway"]);
  if (carriageway !== null) return { tunnel, widthM: carriageway, widthSource: "osm-width:carriageway" };
  const widthM = parsedWidth(tags.width);
  return { tunnel, widthM, widthSource: widthM === null ? "unknown" : "osm-width" };
}

/** A height as people write it on the map, `12`, `12.5 m`, `40'` or `40'6"`, in metres; at most 1200. */
export function mappedHeight(value: unknown): number | null {
  const text = typeof value === "string" ? value.trim() : "";
  const metres = /^(\d+(?:\.\d+)?)\s*m?$/.exec(text);
  const imperial = /^(\d+)'(?:(\d(?:\.\d+)?|1[01](?:\.\d+)?)")?$/.exec(text);
  const high = metres ? Number(metres[1]) : imperial ? Number(imperial[1]) * 0.3048 + Number(imperial[2] ?? 0) * 0.0254 : NaN;
  return high <= 1200 ? high : null;
}

export function buildingHeight(tags: Fields): Pick<SceneBuilding, "heightM" | "heightSource"> {
  const heightM = mappedHeight(tags.height);
  if (heightM) return { heightM, heightSource: "published" };

  const raw = tags["building:levels"];
  const levels = typeof raw === "string" && /^\d+(?:\.\d+)?$/.test(raw.trim()) ? Number(raw) : NaN;
  return levels > 0 && levels <= 400
    ? { heightM: levels * METRES_PER_LEVEL, heightSource: "levels" }
    : { heightM: null, heightSource: "unknown" };
}

function cross(a: ScenePoint, b: ScenePoint, c: ScenePoint): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function segmentsTouch(a: ScenePoint, b: ScenePoint, c: ScenePoint, d: ScenePoint): boolean {
  for (const axis of [0, 1] as const) {
    if (Math.max(a[axis], b[axis]) < Math.min(c[axis], d[axis]) || Math.max(c[axis], d[axis]) < Math.min(a[axis], b[axis])) return false;
  }
  return cross(a, b, c) * cross(a, b, d) <= 0 && cross(c, d, a) * cross(c, d, b) <= 0;
}

export function usableRing(nodeIds: number[], coordinates: ScenePoint[]): boolean {
  if (nodeIds.length < 4 || nodeIds[0] !== nodeIds.at(-1)) return false;
  const unique = new Set(coordinates.slice(0, -1).map(([lon, lat]) => `${lon},${lat}`));
  if (unique.size !== coordinates.length - 1) return false;
  // Translate before the shoelace sum to avoid cancellation for small footprints.
  let doubleArea = 0;
  const edges = coordinates.length - 1;
  for (let i = 1; i < edges; i++) doubleArea += cross(coordinates[0], coordinates[i], coordinates[i + 1]);
  if (doubleArea === 0) return false;

  // Adjacent edges share an endpoint by design. Any other contact makes this
  // footprint unsuitable for triangulation. Per-way and total-vertex caps
  // bound the work of this check.
  for (let i = 0; i < edges - 2; i++) {
    const last = i === 0 ? edges - 1 : edges;
    for (let j = i + 2; j < last; j++) {
      if (segmentsTouch(coordinates[i], coordinates[i + 1], coordinates[j], coordinates[j + 1])) return false;
    }
  }
  return true;
}

function malformed(): SceneSourceError {
  return new SceneSourceError("OpenStreetMap returned an invalid scene response.", 502, true);
}

function tooLarge(): SceneSourceError {
  return new SceneSourceError("The OpenStreetMap scene exceeded the source size limit. Try a smaller radius.", 422);
}

function timedOut(): SceneSourceError {
  return new SceneSourceError("OpenStreetMap timed out while loading this scene.", 504, true);
}

export function parseSceneGeometry(raw: unknown, fetchedAt: number, part?: ScenePart): ParsedGeometry {
  const body = record(raw);
  if (!body) throw malformed();
  if (body.remark !== undefined) {
    if (typeof body.remark === "string" && /timed?\s*out|timeout/i.test(body.remark)) throw timedOut();
    throw new SceneSourceError("OpenStreetMap reported an incomplete scene response.", 502, true);
  }
  const metadata = record(body.osm3s);
  const maxElements = part ? SCENE_LIMITS[part] + 1 : SCENE_LIMITS.roads + SCENE_LIMITS.buildings + 2;
  if (!metadata || !Array.isArray(body.elements) || body.elements.length > maxElements) throw malformed();
  const observedAt = observedTime(metadata);
  if (!observedAt && body.elements.length === 0) throw malformed();

  const roads: ParsedGeometry["roads"] = [];
  const buildings: SceneBuilding[] = [];
  const seen = new Set<number>();
  const roadNodes = new Map<number, ScenePoint>();
  let limited = false;
  let invalidWays = false;
  let vertices = 0;
  for (const rawWay of body.elements) {
    const way = record(rawWay);
    const tags = record(way?.tags);
    if (!way || way.type !== "way" || !osmId(way.id) || !tags || seen.has(way.id)) throw malformed();
    seen.add(way.id);
    const road = part !== "buildings" && publicRoad(tags);
    const building = part !== "roads" && typeof tags.building === "string" && !["", "no", "construction", "demolished", "ruins"].includes(tags.building);
    if (!road && !building) continue;
    const count = Array.isArray(way.geometry) ? way.geometry.length : 0;
    if ((road && roads.length >= SCENE_LIMITS.roads) || (building && buildings.length >= SCENE_LIMITS.buildings)
        || count > SCENE_LIMITS.wayVertices || vertices + count > SCENE_LIMITS.vertices) {
      limited = true;
      continue;
    }
    const geometry = sourceGeometry(way);
    if (!geometry) {
      invalidWays = true;
      continue;
    }
    const { nodeIds, coordinates } = geometry;
    const id = `osm:way:${way.id}`;
    if (road) {
      const oneway = roadDirection(tags);
      if (!oneway) {
        invalidWays = true;
        continue;
      }
      for (const [index, node] of nodeIds.entries()) {
        const coordinate = coordinates[index];
        const known = roadNodes.get(node);
        if (known && (known[0] !== coordinate[0] || known[1] !== coordinate[1])) throw malformed();
        roadNodes.set(node, coordinate);
      }
      roads.push({ id, nodeIds, coordinates, oneway, highway: tags.highway,
        bridge: typeof tags.bridge === "string" && tags.bridge !== "" && tags.bridge !== "no",
        level: roadLevel(tags.layer), ...roadMeasurements(tags) });
    } else if (usableRing(nodeIds, coordinates)) {
      buildings.push({ id, rings: [coordinates], ...buildingHeight(tags) });
    } else {
      invalidWays = true;
      continue;
    }
    vertices += count;
  }
  if (invalidWays && roads.length === 0 && buildings.length === 0) throw malformed();

  const notes = part ? [] : [...BASE_NOTES];
  if (limited) notes.push("The scene hit a feature or vertex limit. Some mapped ways are omitted.");
  if (invalidWays) notes.push("Ways with unusable geometry or unsupported road direction are omitted.");
  if (!observedAt) notes.push("The source did not supply a readable OpenStreetMap database timestamp.");
  if (part !== "buildings" && roads.length === 0) notes.push("No supported road geometry was returned for this window.");
  if (part !== "roads" && buildings.length === 0) notes.push("No supported building footprints were returned for this window.");
  return { fetchedAt, observedAt, roads, buildings, notes };
}

function deadlineUntil(endsAt: number) {
  const controller = new AbortController();
  const remaining = endsAt - Date.now();
  const timer = remaining > 0 ? setTimeout(() => controller.abort(timedOut()), remaining) : undefined;
  if (remaining <= 0) controller.abort(timedOut());
  return { signal: controller.signal, clear: () => clearTimeout(timer) };
}

async function beforeAbort<T>(signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  let abort!: () => void;
  const canceled = new Promise<never>((_resolve, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([operation(), canceled]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

export async function readSceneJson(response: Response, deadline: number | AbortSignal): Promise<unknown> {
  const stream = response.body;
  if (!stream) throw malformed();
  const reader = stream.getReader();
  const timer = typeof deadline === "number" ? deadlineUntil(Date.now() + deadline) : null;
  const signal = timer?.signal ?? deadline as AbortSignal;
  const read = async (): Promise<unknown> => {
    const buffer = new Uint8Array(SCENE_LIMITS.sourceBytes);
    let bytes = 0;
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      const end = bytes + chunk.value.byteLength;
      if (end > SCENE_LIMITS.sourceBytes) throw tooLarge();
      buffer.set(chunk.value, bytes);
      bytes = end;
    }
    const text = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, bytes));
    return JSON.parse(text) as unknown;
  };
  try {
    if (Number(response.headers.get("content-length")) > SCENE_LIMITS.sourceBytes) throw tooLarge();
    return await beforeAbort(signal, read);
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof SceneSourceError) throw error;
    throw malformed();
  } finally {
    timer?.clear();
    void reader.cancel().catch(() => {});
  }
}

type ProviderLane = { busy: boolean; waiting: Set<() => void>; buildingsBlockedUntil: number };
const lanes: Record<Provider, ProviderLane> = {
  vk: { busy: false, waiting: new Set(), buildingsBlockedUntil: 0 },
  dresel: { busy: false, waiting: new Set(), buildingsBlockedUntil: 0 },
};

async function claimProvider(lane: ProviderLane, signal: AbortSignal): Promise<() => void> {
  signal.throwIfAborted();
  if (lane.busy) {
    await new Promise<void>((resolve, reject) => {
      function abort() {
        lane.waiting.delete(grant);
        reject(signal.reason);
      }
      function grant() {
        lane.waiting.delete(grant);
        signal.removeEventListener("abort", abort);
        resolve();
      }
      lane.waiting.add(grant);
      signal.addEventListener("abort", abort, { once: true });
    });
  } else {
    lane.busy = true;
  }
  return () => {
    const next = lane.waiting.values().next().value;
    if (next) next();
    else lane.busy = false;
  };
}

function busy(): SceneSourceError {
  return new SceneSourceError("OpenStreetMap scene loading is busy. Try again shortly.", 503, true);
}

function providerError(error: unknown): SceneSourceError {
  if (error instanceof SceneSourceError) return error;
  if (!(error instanceof UpstreamError)) throw error;
  if (error.status === 504) return timedOut();
  if (error.status === 429) return busy();
  if (error.status === 422) return tooLarge();
  if (error.status === 400) return new SceneSourceError("OpenStreetMap rejected the scene query.");
  return new SceneSourceError("OpenStreetMap could not load this scene.", 502, error.status >= 500 && error.status <= 599);
}

async function requestPart(provider: Provider, part: ScenePart, bbox: SceneWindow["bbox"], endsAt: number): Promise<ParsedGeometry> {
  const budget = part === "roads" ? ROAD_BUDGET_MS : BUILDING_BUDGET_MS;
  const deadline = Math.min(endsAt, Date.now() + budget);
  const { signal, clear } = deadlineUntil(deadline);
  const lane = lanes[provider];
  try {
    if (part === "buildings" && lane.buildingsBlockedUntil > Date.now()) throw busy();
    const release = await claimProvider(lane, signal);
    const name = `overpass-scene-${provider}`;
    const query = polite(name, 2_000, 60_000, async () => {
      if (Date.now() >= deadline) throw timedOut();
      if (part === "buildings" && lane.buildingsBlockedUntil > Date.now()) throw busy();
      let response: Response;
      try {
        response = await beforeAbort(signal, () => fetch(PROVIDERS[provider], {
          method: "POST", cache: "no-store", redirect: "error", signal,
          body: new URLSearchParams({ data: buildSceneQuery(bbox, part) }),
          headers: { "user-agent": USER_AGENT, accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
        }));
      } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof TypeError)) throw error;
        throw new SceneSourceError("OpenStreetMap could not load this scene.", 502, true);
      }
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        const retryAfter = retryAfterMs(response);
        const failure = new UpstreamError(name, response.status, "Overpass did not return data.", retryAfter);
        if (part === "buildings" && response.status >= 500 && response.status <= 599 && retryAfter === undefined) {
          // A footprint-only failure can be query-specific. Keep a separate
          // pause, while honoring 429 and explicit delays for the whole host.
          lane.buildingsBlockedUntil = Date.now() + 60_000;
          throw new SceneSourceError("OpenStreetMap footprint loading is temporarily unavailable.", response.status, true);
        }
        throw failure;
      }
      const raw = await readSceneJson(response, signal);
      const geometry = parseSceneGeometry(raw, Date.now(), part);
      if (Date.now() >= deadline) throw timedOut();
      return geometry;
    }, PROVIDER_BACKOFF_STATUS);
    // Hold the lane until polite's spacing timer and the body reader have
    // settled. A queued callback checks the signal before starting a fetch.
    void query.then(release, release);
    return await beforeAbort(signal, () => query);
  } catch (error) {
    const failure = providerError(error);
    console.warn(`world.scene provider=${provider} phase=${part} status=${error instanceof UpstreamError ? error.status : failure.status}`);
    throw failure;
  } finally {
    clear();
  }
}

function supportsBackup([west, south, east, north]: SceneWindow["bbox"]) {
  const [minLon, minLat, maxLon, maxLat] = CONUS_TERRAIN_BOUNDS;
  return west >= minLon && south >= minLat && east <= maxLon && north <= maxLat;
}

async function fetchGeometryPart({ part, bbox, preferred, endsAt }: PartRequest): Promise<GeometryPart> {
  let provider = preferred;
  let response: ParsedGeometry;
  try {
    response = await requestPart(provider, part, bbox, endsAt);
  } catch (error) {
    const alternate = provider === "vk" ? "dresel" : "vk";
    if (!(error instanceof SceneSourceError) || !error.retryable || Date.now() >= endsAt ||
        (alternate === "dresel" && !supportsBackup(bbox))) throw error;
    provider = alternate;
    response = await requestPart(provider, part, bbox, endsAt);
  }
  return { ...response, part, bbox, provider };
}

const localGeometry: Record<ScenePart, Map<string, GeometryPart>> = { roads: new Map(), buildings: new Map() };
const loads = new Map<string, Promise<SceneParts>>();
const refreshes = new Map<string, { region: string; read: Promise<GeometryPart> }>();

function remember(key: string, data: GeometryPart) {
  const cache = localGeometry[data.part];
  const previous = cache.get(key);
  const latest = previous && previous.fetchedAt > data.fetchedAt ? previous : data;
  cache.delete(key);
  cache.set(key, latest);
  if (cache.size > SCENE_CACHE_KEYS) cache.delete(cache.keys().next().value!);
  return latest;
}

function fresh(data: GeometryPart) {
  return Date.now() - data.fetchedAt < SCENE_TTL_MS;
}

function atCapacity(region: string) {
  if (loads.has(region)) return false;
  const active = new Set(loads.keys());
  for (const pending of refreshes.values()) active.add(pending.region);
  return !active.has(region) && active.size >= MAX_PENDING_SCENES;
}

async function refreshPart(request: PartRequest): Promise<GeometryPart> {
  const { part, bbox, endsAt } = request;
  const region = bbox.join(",");
  const key = `${part}:${region}`;
  const previous = localGeometry[part].get(region);
  if (previous && fresh(previous)) return previous;
  const active = refreshes.get(key);
  if (active) return active.read;
  if (atCapacity(region)) throw busy();
  const roadsRefreshing = part === "buildings" ? refreshes.get(`roads:${region}`) : undefined;
  const read = (async () => {
    if (roadsRefreshing) {
      // A durable stale road read can return before its background request.
      // Keep the optional source work behind that existing road request too.
      const deadline = deadlineUntil(endsAt);
      try {
        await beforeAbort(deadline.signal, () => roadsRefreshing.read.catch(() => undefined));
      } finally {
        deadline.clear();
      }
    }
    return remember(region, await fetchGeometryPart(request));
  })().finally(() => { refreshes.delete(key); });
  refreshes.set(key, { region, read });
  return read;
}

class CacheWriteSkipped extends Error {}
class CacheProducerFailure extends Error {
  #failure: unknown;
  constructor(failure: unknown) {
    super("Scene cache producer failed.");
    this.#failure = failure;
  }
  get failure() { return this.#failure; }
}

// Next can log a cache invocation key during revalidation. Hash the exact
// bbox and part, and keep the deadline and provider preference out of the key.
const cacheContext = new AsyncLocalStorage<{ key: string; request: PartRequest }>();
const persistentPart = unstable_cache(async (key: string) => {
  const context = cacheContext.getStore();
  if (!context || context.key !== key) throw new CacheProducerFailure(new Error("Scene cache context is missing."));
  let value: GeometryPart;
  try {
    value = await refreshPart(context.request);
  } catch (error) {
    if (error instanceof SceneSourceError) throw error;
    throw new CacheProducerFailure(error);
  }
  if (Buffer.byteLength(JSON.stringify(value)) > MAX_PERSISTED_BYTES) throw new CacheWriteSkipped("Scene exceeds persistent cache write limit.");
  return value;
}, ["live-world-osm-part-1"], { revalidate: SCENE_TTL_MS / 1000 });

async function readPart(request: PartRequest): Promise<GeometryPart> {
  const { part, bbox, endsAt } = request;
  const key = bbox.join(",");
  if (process.env.VERCEL !== "1") return refreshPart(request);
  const deadline = deadlineUntil(endsAt);
  const digest = createHash("sha256").update(`${part}:${key}`).digest("hex");
  try {
    const candidate = await beforeAbort(deadline.signal, () => cacheContext.run({ key: digest, request }, () => persistentPart(digest)));
    if (!candidate || candidate.part !== part || (candidate.provider !== "vk" && candidate.provider !== "dresel") ||
        (candidate.provider === "dresel" && !supportsBackup(bbox)) ||
        !Number.isSafeInteger(candidate.fetchedAt) || candidate.fetchedAt <= 0 || candidate.fetchedAt > Date.now() ||
        !Array.isArray(candidate.bbox) || candidate.bbox.join(",") !== key ||
        !Array.isArray(candidate.roads) || candidate.roads.length > SCENE_LIMITS.roads ||
        !Array.isArray(candidate.buildings) || candidate.buildings.length > SCENE_LIMITS.buildings ||
        (part === "roads" ? candidate.buildings.length !== 0 : candidate.roads.length !== 0) ||
        (!candidate.roads.length && !candidate.buildings.length && candidate.observedAt === null) ||
        !Array.isArray(candidate.notes) || !candidate.notes.every((note) => typeof note === "string") ||
        (candidate.observedAt !== null && observedTime({ timestamp_osm_base: candidate.observedAt }) === null)) {
      throw new Error("Invalid persistent scene entry.");
    }
    return candidate;
  } catch (error) {
    if (error instanceof CacheProducerFailure) throw error.failure;
    if (error instanceof SceneSourceError) throw error;
    // A failed write can occur after a successful source read. Recover that
    // validated value from the process cache before considering another read.
    console.warn(`world.scene cache=${error instanceof CacheWriteSkipped ? "size-limit" : "unavailable"}`);
    return refreshPart(request);
  } finally {
    deadline.clear();
  }
}

function withinLastGood(data: GeometryPart | undefined): data is GeometryPart {
  return !!data && Date.now() - data.fetchedAt < SCENE_LAST_GOOD_MS;
}

async function loadPart(request: PartRequest): Promise<GeometryPart> {
  const { part, bbox } = request;
  const region = bbox.join(",");
  const cache = localGeometry[part];
  const previous = cache.get(region);
  if (previous && fresh(previous)) {
    return remember(region, previous);
  }
  let geometry: GeometryPart;
  try {
    geometry = await readPart(request);
  } catch (error) {
    const retained = cache.get(region) ?? previous;
    if (error instanceof SceneSourceError && (error.retryable || part === "buildings") && withinLastGood(retained)) return retained;
    throw error;
  }
  const retained = cache.get(region);
  if (retained && retained.fetchedAt > geometry.fetchedAt) geometry = retained;
  if (!withinLastGood(geometry)) {
    // Join Next's refresh rather than returning an expired durable value.
    try {
      geometry = await refreshPart(request);
    } catch (error) {
      if (error instanceof SceneSourceError && error.retryable) {
        const expired = part === "roads" ? "Earlier road geometry" : "Earlier building footprints";
        throw new SceneSourceError(`${expired} expired. Try again after the source refresh.`, error.status);
      }
      throw error;
    }
  }
  return remember(region, geometry);
}

async function loadSceneParts(bbox: SceneWindow["bbox"]): Promise<SceneParts> {
  const region = bbox.join(",");
  const pending = loads.get(region);
  if (pending) return pending;
  if (atCapacity(region)) {
    const roads = localGeometry.roads.get(region);
    const buildings = localGeometry.buildings.get(region);
    if (withinLastGood(roads)) return { roads, buildings: withinLastGood(buildings) ? buildings : undefined };
    throw busy();
  }
  const endsAt = Date.now() + SOURCE_DEADLINE_MS;
  const load = (async () => {
    const roads = await loadPart({ part: "roads", bbox, preferred: "vk", endsAt });
    try {
      const buildings = await loadPart({ part: "buildings", bbox, preferred: roads.provider, endsAt: endsAt - ASSEMBLY_HEADROOM_MS });
      return { roads, buildings };
    } catch (error) {
      if (!(error instanceof SceneSourceError)) throw error;
      return { roads };
    }
  })().finally(() => { loads.delete(region); });
  loads.set(region, load);
  return load;
}

function partReceipt(value: GeometryPart): ProvenanceInput {
  return {
    sourceId: SOURCE.id,
    upstreamRecordUrl: PROVIDERS[value.provider],
    retrievedAt: new Date(value.fetchedAt).toISOString(),
    ...(value.observedAt ? { releasedAt: value.observedAt } : {}),
  };
}

function assembleFootprints(roads: ParsedGeometry["roads"], footprints: SceneBuilding[], notes: string[]) {
  const roadIds = new Set(roads.map(({ id }) => id));
  let remaining = SCENE_LIMITS.vertices - roads.reduce((count, road) => count + road.coordinates.length, 0);
  let conflict = false;
  let limited = false;
  const buildings = footprints.filter((footprint) => {
    if (roadIds.has(footprint.id)) {
      conflict = true;
      return false;
    }
    const vertices = footprint.rings.reduce((count, ring) => count + ring.length, 0);
    if (vertices > remaining) {
      limited = true;
      return false;
    }
    remaining -= vertices;
    return true;
  });
  if (conflict) notes.push("Footprints with road way IDs from the separate source reads were omitted.");
  if (limited) notes.push("The scene hit a feature or vertex limit. Some mapped ways are omitted.");
  return buildings;
}

export async function loadWorldScene(window: SceneWindow): Promise<Enveloped<WorldScene>> {
  const parts = await loadSceneParts(window.bbox);
  const generatedAt = new Date();
  if (!withinLastGood(parts.roads)) throw new SceneSourceError("Earlier road geometry expired. Try again after the source refresh.");
  const buildingRead = withinLastGood(parts.buildings) ? parts.buildings : undefined;
  const { roads, fetchedAt, observedAt, provider } = parts.roads;
  const notes = [...BASE_NOTES, ...parts.roads.notes];
  if (provider === "dresel") notes.push(SCENE_BACKUP_NOTE, `North America backup: Dresel Systems. Road database date ${observedAt ?? "unavailable"}.`);
  if (generatedAt.getTime() - fetchedAt >= SCENE_TTL_MS) {
    notes.push(SCENE_CACHED_NOTE, `Road geometry originally retrieved ${new Date(fetchedAt).toISOString()}.`);
  }
  if (buildingRead) {
    const name = buildingRead.provider === "vk" ? "VK" : "Dresel Systems";
    if (buildingRead.provider === "dresel") notes.push(SCENE_BUILDINGS_BACKUP_NOTE);
    if (generatedAt.getTime() - buildingRead.fetchedAt >= SCENE_TTL_MS) notes.push(SCENE_BUILDINGS_CACHED_NOTE);
    notes.push(...buildingRead.notes, `${SCENE_BUILDINGS_SOURCE_PREFIX}${name}; OSM database date ${buildingRead.observedAt ?? "unavailable"}; retrieved ${new Date(buildingRead.fetchedAt).toISOString()}.`);
  } else {
    notes.push(SCENE_BUILDINGS_UNAVAILABLE_NOTE);
  }
  const buildings = assembleFootprints(roads, buildingRead?.buildings ?? [], notes);
  const caveats = [...new Set(notes)];

  const data: WorldScene = {
    schema: "arxiviq.scene/2",
    ...window,
    roads, buildings, fetchedAt, notes: caveats,
    complete: false,
    source: { name: SOURCE.name, publisher: SOURCE.publisher, url: SOURCE.url, license: OSM_LICENSE, observedAt },
  };
  const roadReceipt = partReceipt(parts.roads);
  const provenance: Enveloped<WorldScene>["provenance"] = [{
    source: SOURCE, upstreamUrl: roadReceipt.upstreamRecordUrl, retrievedAt: roadReceipt.retrievedAt,
    releasedAt: roadReceipt.releasedAt, kind: "published", seriesId: "roads",
  }];
  if (buildingRead) {
    const receipt = partReceipt(buildingRead);
    provenance.push({ source: SOURCE, upstreamUrl: receipt.upstreamRecordUrl, retrievedAt: receipt.retrievedAt,
      releasedAt: receipt.releasedAt, kind: "published", seriesId: "buildings" });
    if (data.buildings.some((building) => building.heightSource === "levels")) {
      provenance.push({ source: SOURCE, kind: "estimate", retrievedAt: receipt.retrievedAt,
        method: `OpenStreetMap building:levels × ${METRES_PER_LEVEL} metres per level.`, inputs: [receipt] });
    }
  }
  return { data, provenance, generatedAt: generatedAt.toISOString(), caveats };
}
