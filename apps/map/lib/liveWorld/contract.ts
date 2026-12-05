import type { LayerId } from "@/lib/layers/types";
import type { WorldScene } from "./scene";

export const WORLD_SCHEMA = "arxiviq.live-world/1" as const;
export const WORLD_PROJECTION = { kind: "local-enu", units: "m", nativeAxes: "east/up/-north" } as const;

export interface WorldRegion {
  lon: number;
  lat: number;
  radiusM: number;
}

export type WorldBox = [west: number, south: number, east: number, north: number];
export type WorldLayerRole = "actor" | "environment" | "geometry" | "context" | "surface" | "flow";
export type WorldLayerStatus = "disabled" | "unavailable" | "excluded" | "loading" | "loaded" | "empty" | "partial" | "stale" | "error" | "historical";

/** The area an actual publisher query covered, when known. */
export type WorldCoverage =
  | { kind: "unknown"; complete: false }
  | { kind: "world"; complete: boolean }
  | { kind: "box"; bbox: WorldBox; complete: boolean }
  | { kind: "circle"; lon: number; lat: number; radiusM: number; complete: boolean };

export interface WorldVertex {
  wgs84: [longitude: number, latitude: number, ellipsoidHeightM: number | null];
  /** Local east, north, up. Unknown height uses the ellipsoid reference for the local vector. */
  enu: [eastM: number, northM: number, upM: number];
}

export type WorldGeometry =
  | { kind: "point"; point: WorldVertex }
  /** Observed boundary/line segments clipped to the regional box. No polygon fill or inferred footprint. */
  | { kind: "line" | "boundary"; fragments: [WorldVertex, WorldVertex][]; containsOrigin: boolean | null; truncated: boolean };

export interface WorldObject {
  id: string;
  layer: LayerId;
  role: WorldLayerRole;
  geometry: WorldGeometry;
  source: string;
  fetchedAt: number;
  observedAt: number | null;
  headingDeg: number | null;
  speedMps: number | null;
  stale: boolean;
}

export interface WorldWeather {
  kind: string;
  lon: number;
  lat: number;
  distanceM: number;
  source: string;
  fetchedAt: number;
  observedAt: number;
  temperatureC: number | null;
  windSpeedMps: number | null;
  windToDeg: number | null;
}

export interface WorldSurface {
  kind: "raster";
  /** Configuration or index metadata was returned. Tile coverage/loading is separate. */
  source: string;
  attribution: string;
  releaseDate: string | null;
  editionYear: number | null;
  scenarioFeet: number | null;
  availableAtCenter: boolean | null;
  tileHealth: "unknown" | "error";
}

export interface WorldFlow {
  source: string;
  observedAt: number | null;
  grid: { lat0: number; lon0: number; dlat: number; dlon: number; nlat: number; nlon: number };
  /** Nearby published grid cells, including their missing values, without interpolation. */
  cells: { lon: number; lat: number; eastMps: number | null; northMps: number | null; seaSurfaceC: number | null }[];
}

export interface WorldLayerFrame {
  id: LayerId;
  label: string;
  role: WorldLayerRole;
  status: WorldLayerStatus;
  cadenceMs: number | null;
  source: string | null;
  attribution: string;
  estimate: string | null;
  fetchedAt: number | null;
  coverage: WorldCoverage;
  /** Count reported by the answer or present in its collection, separate from exported regional objects. */
  count: number | null;
  objects: WorldObject[];
  objectsTruncated: boolean;
  surface: WorldSurface | null;
  flow: WorldFlow | null;
  stale: boolean;
  note: string | null;
}

export interface WorldFrame {
  schema: typeof WORLD_SCHEMA;
  region: WorldRegion;
  projection: typeof WORLD_PROJECTION;
  revision: number;
  generatedAt: number;
  layers: WorldLayerFrame[];
  environment: { weather: WorldWeather | null };
  scene: WorldScene | null;
}
