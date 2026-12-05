/** Longitude and latitude in WGS84, in the order used by GeoJSON. */
export type ScenePoint = [number, number];

export interface SceneRoad {
  id: string;
  nodeIds: number[];
  coordinates: ScenePoint[];
  highway: string;
  oneway: "forward" | "reverse" | "both";
  bridge: boolean;
  level: number | null;
  widthM?: number | null;
  widthSource?: "osm-width" | "osm-width:carriageway" | "unknown";
  tunnel?: boolean;
}

export interface SceneBuilding {
  id: string;
  rings: ScenePoint[][];
  heightM: number | null;
  heightSource: "published" | "levels" | "unknown";
}

export interface WorldScene {
  schema: "arxiviq.scene/1" | "arxiviq.scene/2";
  origin: { lon: number; lat: number };
  bbox: [number, number, number, number];
  radiusM: number;
  fetchedAt: number;
  source: { name: string; publisher: string; url: string; license: string; observedAt: string | null };
  roads: SceneRoad[];
  buildings: SceneBuilding[];
  complete: boolean;
  notes: string[];
  terrain?: SceneTerrain;
}

export interface TerrainGrid {
  width: number;
  height: number;
  /** Sample centers in west, south, east, north order. */
  bbox: [number, number, number, number];
  /** NAVD88 metres, row-major starting with the northernmost row. */
  elevationsM: (number | null)[];
}

export interface TerrainGeoid {
  model: "GEOID18";
  /** Metres in southwest, southeast, northwest, northeast order. */
  offsetsM: [number, number, number, number];
  errorM: number;
  sourceUrl: string;
  fetchedAt: number;
}

export interface SceneTerrain {
  schema: "arxiviq.terrain/1";
  status: "ready" | "partial" | "stale" | "unavailable";
  origin: WorldScene["origin"];
  radiusM: number;
  fetchedAt: number | null;
  checkedAt: number;
  source: WorldScene["source"];
  grid: TerrainGrid | null;
  geoid: TerrainGeoid | null;
  verticalDatum: "NAVD88";
  notes: string[];
}

export type SceneWindow = Pick<WorldScene, "origin" | "bbox" | "radiusM">;

export const DEFAULT_SCENE_RADIUS_M = 1000;
const MIN_RADIUS_M = 250;
const MAX_RADIUS_M = 1500;
// Conservative metre-to-degree conversion. The window is a search box, distinct
// from the radius used to constrain gameplay. Round outward at OSM precision.
const METRES_PER_DEGREE = 110_500;
const MAX_LATITUDE = 85;
const DEG_TO_RAD = Math.PI / 180;
const OSM_SCALE = 10_000_000;

function decimal(raw: string | null): number {
  if (raw === null || raw.length > 32 || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(raw)) return NaN;
  return Number(raw);
}

export function parseSceneWindow(params: URLSearchParams): { window: SceneWindow } | { error: string } {
  const supported = ["lon", "lat", "radius"];
  if ([...params.keys()].some((name) => !supported.includes(name))) {
    return { error: "Scene requests accept lon, lat and radius." };
  }
  if (supported.some((name) => params.getAll(name).length > 1)) {
    return { error: "Send a single lon, lat and radius." };
  }
  const lon = decimal(params.get("lon"));
  const lat = decimal(params.get("lat"));
  if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lon) > 180 || Math.abs(lat) > 90) {
    return { error: "Provide finite WGS84 coordinates within longitude ±180 and latitude ±90." };
  }
  const rawRadius = params.get("radius");
  const radiusM = rawRadius === null ? DEFAULT_SCENE_RADIUS_M : decimal(rawRadius);
  if (!Number.isFinite(radiusM) || radiusM < MIN_RADIUS_M || radiusM > MAX_RADIUS_M) {
    return { error: `Radius must be between ${MIN_RADIUS_M} and ${MAX_RADIUS_M} metres.` };
  }

  const latSpan = radiusM / METRES_PER_DEGREE;
  const polewardEdge = Math.abs(lat) + latSpan;
  if (polewardEdge > MAX_LATITUDE) return { error: "Scene windows above 85° latitude in either hemisphere are unsupported." };
  const lonSpan = latSpan / Math.cos(polewardEdge * DEG_TO_RAD);
  if (Math.abs(lon) + lonSpan >= 180) return { error: "Scene windows touching or crossing the antimeridian are unsupported." };

  const bbox: SceneWindow["bbox"] = [
    Math.floor((lon - lonSpan) * OSM_SCALE) / OSM_SCALE,
    Math.floor((lat - latSpan) * OSM_SCALE) / OSM_SCALE,
    Math.ceil((lon + lonSpan) * OSM_SCALE) / OSM_SCALE,
    Math.ceil((lat + latSpan) * OSM_SCALE) / OSM_SCALE,
  ];
  if (bbox[0] <= -180 || bbox[2] >= 180) return { error: "Scene windows touching or crossing the antimeridian are unsupported." };
  return { window: { origin: { lon, lat }, bbox, radiusM } };
}
