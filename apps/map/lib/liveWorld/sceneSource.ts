import { source } from "@/lib/provenance/sources";
import type { Enveloped, ProvenanceInput } from "@/lib/provenance/types";
import { cached, cacheDelete } from "@/lib/server/cache";
import { polite, upstream, UpstreamError } from "@/lib/server/upstream";
import type { SceneBuilding, ScenePoint, SceneRoad, SceneWindow, WorldScene } from "./scene";

const OVERPASS_URL = "https://maps.vk.com/osm/tools/overpass/api/interpreter";
const OSM_LICENSE = "https://www.openstreetmap.org/copyright";
const SOURCE = source("openstreetmap");
const QUERY_TIMEOUT_S = 18;
const SOURCE_DEADLINE_MS = 22_000;
export const SCENE_TTL_MS = 15 * 60_000;
export const SCENE_LIMITS = {
  roads: 800,
  buildings: 1200,
  vertices: 24_000,
  wayVertices: 512,
  sourceBytes: 4 * 1024 * 1024,
} as const;
const SCENE_CACHE_KEYS = 32;
const MAX_PENDING_SCENES = 8;
const cacheKeys = new Set<string>();
let pendingScenes = 0;

const HIGHWAYS = [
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
const METRES_PER_LEVEL = 3;

export class SceneSourceError extends Error {
  constructor(message: string, readonly status = 502) {
    super(message);
  }
}

export function buildSceneQuery([west, south, east, north]: SceneWindow["bbox"]): string {
  const box = `(${[south, west, north, east].map((n) => n.toFixed(7)).join(",")})`;
  const access = ACCESS_TAGS.map((key) => `(${PUBLIC_ACCESS.map((value) => `t["${key}"] == "${value}"`).join(" || ")})`).join(" && ");
  const timeRestrictions = CONDITIONAL_TAGS.map((key) => `[!"${key}"]`).join("");
  // Separate limits leave room for roads even in a dense building district. The
  // extra row in each set lets us disclose a limit without guessing from a count.
  return [
    `[out:json][timeout:${QUERY_TIMEOUT_S}][maxsize:67108864];`,
    `way["highway"~"^(${HIGHWAYS.join("|")})$"]["area"!="yes"][!"building"]${timeRestrictions}${box}(if:${access});`,
    `out geom ${SCENE_LIMITS.roads + 1};`,
    `way["building"]["building"!~"^(no|construction|demolished|ruins)$"]${box}(if:is_closed());`,
    `out geom ${SCENE_LIMITS.buildings + 1};`,
  ].join("\n");
}

type Fields = Record<string, unknown>;
type RoadMeasurements = Required<Pick<SceneRoad, "widthM" | "widthSource" | "tunnel">>;
type SceneGeometry = Pick<WorldScene, "fetchedAt" | "buildings" | "notes"> & {
  observedAt: WorldScene["source"]["observedAt"];
  roads: (SceneRoad & RoadMeasurements)[];
};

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

function sourceGeometry(way: Fields): { nodeIds: number[]; coordinates: ScenePoint[] } | null {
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

function publicRoad(tags: Fields): tags is Fields & { highway: string } {
  return typeof tags.highway === "string" && HIGHWAY_SET.has(tags.highway) && tags.area !== "yes" && tags.building === undefined
    && ACCESS_TAGS.every((key) => tags[key] === undefined || (typeof tags[key] === "string" && PUBLIC_ACCESS.includes(tags[key])))
    && CONDITIONAL_TAGS.every((key) => tags[key] === undefined);
}

function roadDirection(tags: Fields & { highway: string }): SceneRoad["oneway"] | null {
  const value = tags["oneway:motorcar"] ?? tags["oneway:motor_vehicle"] ?? tags.oneway;
  if (value === "-1" || value === "reverse") return "reverse";
  if (value === "yes" || value === "1" || value === "true") return "forward";
  if (value === "no" || value === "0" || value === "false") return "both";
  if (value !== undefined && value !== "") return null;
  return tags.highway === "motorway" || tags.highway === "motorway_link" || tags.junction === "roundabout" ? "forward" : "both";
}

function roadLevel(value: unknown): number | null {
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

function roadMeasurements(tags: Fields): RoadMeasurements {
  const rawTunnel = tags.tunnel;
  const tunnel = rawTunnel !== undefined && (typeof rawTunnel !== "string" || !["no", "false", "0"].includes(rawTunnel.trim().toLowerCase()));
  const carriageway = parsedWidth(tags["width:carriageway"]);
  if (carriageway !== null) return { tunnel, widthM: carriageway, widthSource: "osm-width:carriageway" };
  const widthM = parsedWidth(tags.width);
  return { tunnel, widthM, widthSource: widthM === null ? "unknown" : "osm-width" };
}

function buildingHeight(tags: Fields): Pick<SceneBuilding, "heightM" | "heightSource"> {
  const value = typeof tags.height === "string" ? tags.height.trim() : "";
  const metres = /^(\d+(?:\.\d+)?)\s*m?$/.exec(value);
  const imperial = /^(\d+)'(?:(\d(?:\.\d+)?|1[01](?:\.\d+)?)")?$/.exec(value);
  let heightM = metres ? Number(metres[1]) : NaN;
  if (imperial) heightM = Number(imperial[1]) * 0.3048 + Number(imperial[2] ?? 0) * 0.0254;
  if (heightM > 0 && heightM <= 1200) return { heightM, heightSource: "published" };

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

function usableRing(nodeIds: number[], coordinates: ScenePoint[]): boolean {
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
  return new SceneSourceError("OpenStreetMap returned an invalid scene response.");
}

function tooLarge(): SceneSourceError {
  return new SceneSourceError("The OpenStreetMap scene exceeded the source size limit. Try a smaller radius.", 422);
}

function timedOut(): SceneSourceError {
  return new SceneSourceError("OpenStreetMap timed out while loading this scene.", 504);
}

export function parseSceneGeometry(raw: unknown, fetchedAt: number): SceneGeometry {
  const body = record(raw);
  if (!body) throw malformed();
  if (body.remark !== undefined) {
    if (typeof body.remark === "string" && /timed?\s*out|timeout/i.test(body.remark)) throw timedOut();
    throw new SceneSourceError("OpenStreetMap reported an incomplete scene response.");
  }
  const metadata = record(body.osm3s);
  if (!metadata || !Array.isArray(body.elements) || body.elements.length > SCENE_LIMITS.roads + SCENE_LIMITS.buildings + 2) throw malformed();
  const observedAt = observedTime(metadata);
  if (!observedAt && body.elements.length === 0) throw malformed();

  const roads: SceneGeometry["roads"] = [];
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
    const road = publicRoad(tags);
    const building = typeof tags.building === "string" && !["", "no", "construction", "demolished", "ruins"].includes(tags.building);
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

  const notes = [...BASE_NOTES];
  if (limited) notes.push("The scene hit a feature or vertex limit. Some mapped ways are omitted.");
  if (invalidWays) notes.push("Ways with unusable geometry or unsupported road direction are omitted.");
  if (!observedAt) notes.push("The source did not supply a readable OpenStreetMap database timestamp.");
  if (roads.length === 0) notes.push("No supported road geometry was returned for this window.");
  if (buildings.length === 0) notes.push("No supported building footprints were returned for this window.");
  return { fetchedAt, observedAt, roads, buildings, notes };
}

export async function readSceneJson(response: Response, deadlineMs: number): Promise<unknown> {
  const stream = response.body;
  if (!stream) throw malformed();
  const reader = stream.getReader();
  let timer: ReturnType<typeof setTimeout> | undefined;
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
    const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(timedOut()), deadlineMs); });
    return await Promise.race([read(), deadline]);
  } catch (error) {
    if (error instanceof SceneSourceError) throw error;
    throw malformed();
  } finally {
    clearTimeout(timer);
    void reader.cancel().catch(() => {});
  }
}

async function fetchSceneGeometry(bbox: SceneWindow["bbox"]): Promise<SceneGeometry> {
  if (pendingScenes >= MAX_PENDING_SCENES) throw new SceneSourceError("OpenStreetMap scene loading is busy. Try again shortly.", 503);
  pendingScenes++;
  const deadline = Date.now() + SOURCE_DEADLINE_MS;
  try {
    return await polite("overpass-scene", 2_000, 60_000, async () => {
      if (Date.now() >= deadline) throw timedOut();
      const response = await upstream("overpass-scene", OVERPASS_URL, {
        method: "POST",
        body: new URLSearchParams({ data: buildSceneQuery(bbox) }),
        headers: { "content-type": "application/x-www-form-urlencoded" },
        redirect: "error",
        timeoutMs: deadline - Date.now(),
      });
      const raw = await readSceneJson(response, Math.max(0, deadline - Date.now()));
      return parseSceneGeometry(raw, Date.now());
    }, [429, 502, 503, 504]);
  } catch (error) {
    if (error instanceof SceneSourceError) throw error;
    if ((error instanceof Error && error.name === "AbortError") || (error instanceof UpstreamError && error.status === 504)) throw timedOut();
    if (error instanceof UpstreamError && error.status === 429) throw new SceneSourceError("OpenStreetMap scene loading is busy. Try again shortly.", 503);
    throw new SceneSourceError("OpenStreetMap could not load this scene.");
  } finally {
    pendingScenes--;
  }
}

export async function loadWorldScene(window: SceneWindow): Promise<Enveloped<WorldScene>> {
  const key = `world-scene:2:${window.bbox.join(",")}`;
  cacheKeys.delete(key);
  cacheKeys.add(key);
  if (cacheKeys.size > SCENE_CACHE_KEYS) {
    const oldest = cacheKeys.values().next().value!;
    cacheKeys.delete(oldest);
    cacheDelete(oldest);
  }
  let geometry: SceneGeometry;
  try {
    const result = await cached(key, SCENE_TTL_MS, () => fetchSceneGeometry(window.bbox));
    // The shared cache can serve expired data on failure. Let the client keep
    // its already loaded scene and mark it stale instead of accepting a snapshot.
    if (result.age >= SCENE_TTL_MS) throw new SceneSourceError("OpenStreetMap could not refresh this scene.");
    geometry = result.value;
  } finally {
    if (!cacheKeys.has(key)) cacheDelete(key);
  }

  const { observedAt, ...geography } = geometry;
  const data: WorldScene = {
    schema: "arxiviq.scene/2",
    ...window,
    ...geography,
    complete: false,
    source: { name: SOURCE.name, publisher: SOURCE.publisher, url: SOURCE.url, license: OSM_LICENSE, observedAt },
  };
  const receipt: ProvenanceInput = {
    sourceId: SOURCE.id,
    upstreamRecordUrl: OVERPASS_URL,
    retrievedAt: new Date(data.fetchedAt).toISOString(),
    ...(observedAt ? { releasedAt: observedAt } : {}),
  };
  const provenance: Enveloped<WorldScene>["provenance"] = [{
    source: SOURCE,
    upstreamUrl: OVERPASS_URL,
    retrievedAt: receipt.retrievedAt,
    releasedAt: receipt.releasedAt,
    kind: "published",
  }];
  if (data.buildings.some((building) => building.heightSource === "levels")) {
    provenance.push({ source: SOURCE, kind: "estimate", retrievedAt: receipt.retrievedAt,
      method: `OpenStreetMap building:levels × ${METRES_PER_LEVEL} metres per level.`, inputs: [receipt] });
  }
  return { data, provenance, generatedAt: new Date().toISOString(), caveats: data.notes };
}
