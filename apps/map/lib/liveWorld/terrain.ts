import { source } from "@/lib/provenance/sources";
import type { SceneRoad, SceneTerrain, SceneWindow, TerrainGeoid, TerrainGrid } from "./scene";

export type { SceneTerrain, TerrainGeoid, TerrainGrid } from "./scene";

export const TERRAIN_GRID_LIMIT = 129;
export const TERRAIN_ELEVATION_LIMIT_M = 12_000;
export const GEOID_OFFSET_LIMIT_M = 150;
export const GEOID_ERROR_LIMIT_M = 10;
const BBOX_TOLERANCE_DEG = 1e-7;
export const CONUS_TERRAIN_BOUNDS: TerrainGrid["bbox"] = [-125, 24, -66, 50];

export const TERRAIN_SOURCE = source("usgs-3dep");

export function unavailableTerrain(
  window: Pick<SceneWindow, "origin" | "radiusM">, checkedAt: number, reason: string,
): SceneTerrain {
  const { name, publisher, url, license } = TERRAIN_SOURCE;
  return {
    schema: "arxiviq.terrain/1", status: "unavailable", origin: window.origin, radiusM: window.radiusM,
    fetchedAt: null, checkedAt, source: { name, publisher, url, license, observedAt: null },
    grid: null, geoid: null, verticalDatum: "NAVD88", notes: [reason],
  };
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function within(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= minimum && value <= maximum;
}

function boundedText(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 1024;
}

function sourceDescriptor(value: unknown): boolean {
  return record(value) && [value.name, value.publisher, value.url, value.license].every(boundedText)
    && value.observedAt === null;
}

function timestamp(value: unknown): value is number {
  return within(value, 1, 8.64e15) && Number.isSafeInteger(value);
}

function axisSize(value: unknown): value is number {
  return within(value, 2, TERRAIN_GRID_LIMIT) && Number.isInteger(value);
}

function geographicBox(bbox: unknown): bbox is TerrainGrid["bbox"] {
  if (!Array.isArray(bbox) || bbox.length !== 4) return false;
  const [west, south, east, north]: unknown[] = bbox;
  const [minLon, minLat, maxLon, maxLat] = CONUS_TERRAIN_BOUNDS;
  return within(west, minLon, maxLon) && within(east, minLon, maxLon) && west < east
    && within(south, minLat, maxLat) && within(north, minLat, maxLat) && south < north;
}

function validGeoid(value: unknown, checkedAt: number): boolean {
  return record(value) && value.model === "GEOID18" && boundedText(value.sourceUrl)
    && timestamp(value.fetchedAt) && value.fetchedAt <= checkedAt
    && within(value.errorM, 0, GEOID_ERROR_LIMIT_M)
    && Array.isArray(value.offsetsM) && value.offsetsM.length === 4
    && Array.from(value.offsetsM).every((offset) => within(offset, -GEOID_OFFSET_LIMIT_M, GEOID_OFFSET_LIMIT_M));
}

export function isSceneTerrain(value: unknown): value is SceneTerrain {
  if (!record(value) || value.schema !== "arxiviq.terrain/1" || value.verticalDatum !== "NAVD88"
      || !record(value.origin) || !within(value.origin.lon, -180, 180) || !within(value.origin.lat, -85, 85)
      || !within(value.radiusM, 250, 1500) || !timestamp(value.checkedAt) || !sourceDescriptor(value.source)
      || !Array.isArray(value.notes) || value.notes.length > 32 || !Array.from(value.notes).every(boundedText)) return false;
  if (value.status === "unavailable") return value.grid === null && value.geoid === null && value.fetchedAt === null;
  if (value.status !== "ready" && value.status !== "partial" && value.status !== "stale") return false;
  if (!timestamp(value.fetchedAt) || value.fetchedAt > value.checkedAt || !validGeoid(value.geoid, value.checkedAt)) return false;

  const grid = value.grid;
  if (!record(grid) || !axisSize(grid.width) || !axisSize(grid.height) || !geographicBox(grid.bbox)
      || !Array.isArray(grid.elevationsM) || grid.elevationsM.length !== grid.width * grid.height) return false;
  const [west, south, east, north] = grid.bbox;
  if (!within(value.origin.lon, west, east) || !within(value.origin.lat, south, north)) return false;
  let missing = 0;
  for (const height of grid.elevationsM) {
    if (height === null) missing++;
    else if (!within(height, -TERRAIN_ELEVATION_LIMIT_M, TERRAIN_ELEVATION_LIMIT_M)) return false;
  }
  return missing < grid.elevationsM.length && (value.status === "stale" || (value.status === "partial") === (missing > 0));
}

/** Terrain may extend just outside the scene to keep its outer sample centers inside the loaded grid. */
export function terrainCoversWindow(bbox: TerrainGrid["bbox"], window: SceneWindow): boolean {
  const [west, south, east, north] = bbox;
  const [sceneWest, sceneSouth, sceneEast, sceneNorth] = window.bbox;
  return west <= sceneWest + BBOX_TOLERANCE_DEG && south <= sceneSouth + BBOX_TOLERANCE_DEG
    && east >= sceneEast - BBOX_TOLERANCE_DEG && north >= sceneNorth - BBOX_TOLERANCE_DEG
    && east - west <= 1.1 * (sceneEast - sceneWest) && north - south <= 1.1 * (sceneNorth - sceneSouth);
}

function mix(a: number, b: number, weight: number): number {
  return a * (1 - weight) + b * weight;
}

function mixKnown(a: number | null, b: number | null, weight: number): number | null {
  if (weight === 0) return a;
  if (weight === 1) return b;
  return a === null || b === null ? null : mix(a, b, weight);
}

function ellipsoidHeight(elevationM: number, geoid: TerrainGeoid, x: number, fromNorth: number): number {
  const [sw, se, nw, ne] = geoid.offsetsM;
  return elevationM + mix(mix(nw, ne, x), mix(sw, se, x), fromNorth);
}

// Round off cancellation in degree-to-grid arithmetic at an exact grid line.
function snapIndex(value: number): number {
  const integer = Math.round(value);
  return Math.abs(value - integer) <= 1e-9 ? integer : value;
}

/** An edge or vertex can have a known elevation without adjoining a rendered face. */
export function hasTerrainSurface(terrain: SceneTerrain | null | undefined, lon: number, lat: number): boolean {
  const grid = terrain?.grid;
  if (!grid || !terrain?.geoid || terrain.status === "unavailable") return false;
  const [west, south, east, north] = grid.bbox;
  if (!within(lon, west, east) || !within(lat, south, north)) return false;
  if (terrain.status === "ready") return true;
  const { width, height, elevationsM } = grid;
  const col = snapIndex((lon - west) / (east - west) * (width - 1));
  const row = snapIndex((north - lat) / (north - south) * (height - 1));
  const firstCol = Math.max(0, Math.ceil(col) - 1);
  const firstRow = Math.max(0, Math.ceil(row) - 1);
  const lastCol = Math.min(width - 2, Math.floor(col));
  const lastRow = Math.min(height - 2, Math.floor(row));
  for (let y = firstRow; y <= lastRow; y++) {
    for (let x = firstCol; x <= lastCol; x++) {
      const i = y * width + x;
      if (elevationsM[i] !== null && elevationsM[i + 1] !== null && elevationsM[i + width] !== null && elevationsM[i + width + 1] !== null) return true;
    }
  }
  return false;
}

export function sampleTerrain(
  terrain: SceneTerrain | null | undefined, lon: number, lat: number,
): { elevationM: number; ellipsoidHeightM: number } | null {
  const grid = terrain?.grid;
  const geoid = terrain?.geoid;
  if (!grid || !geoid || terrain.status === "unavailable") return null;
  const [west, south, east, north] = grid.bbox;
  if (!within(lon, west, east) || !within(lat, south, north)) return null;

  const x = (lon - west) / (east - west);
  const y = (north - lat) / (north - south);
  const { width, height, elevationsM } = grid;
  const col = snapIndex((width - 1) * x);
  const row = snapIndex((height - 1) * y);
  const x0 = Math.floor(col), x1 = Math.ceil(col);
  const y0 = Math.floor(row), y1 = Math.ceil(row);
  const nw = elevationsM[y0 * width + x0], ne = elevationsM[y0 * width + x1];
  const sw = elevationsM[y1 * width + x0], se = elevationsM[y1 * width + x1];
  const u = col - x0, v = row - y0;
  let elevationM: number | null;
  if (x0 === x1) elevationM = mixKnown(nw, sw, v);
  else if (y0 === y1) elevationM = mixKnown(nw, ne, u);
  else if (nw === null || ne === null || sw === null || se === null) return null;
  // Match the terrain mesh's northwest-to-southeast diagonal. Each full
  // cell is two planes, with no triangles in cells containing NoData.
  else if (u >= v) elevationM = nw * (1 - u) + ne * (u - v) + se * v;
  else elevationM = nw * (1 - v) + se * u + sw * (v - u);
  return elevationM === null ? null : { elevationM, ellipsoidHeightM: ellipsoidHeight(elevationM, geoid, x, y) };
}

export function terrainPoint(
  terrain: SceneTerrain | null | undefined, row: number, col: number,
): [lon: number, lat: number, ellipsoidHeightM: number] | null {
  const grid = terrain?.grid;
  const geoid = terrain?.geoid;
  if (!grid || !geoid || terrain.status === "unavailable" || !Number.isInteger(row) || !Number.isInteger(col)
      || row < 0 || row >= grid.height || col < 0 || col >= grid.width) return null;
  const elevation = grid.elevationsM[row * grid.width + col];
  if (elevation === null) return null;
  const [west, south, east, north] = grid.bbox;
  const x = col / (grid.width - 1), y = row / (grid.height - 1);
  return [mix(west, east, x), mix(north, south, y), ellipsoidHeight(elevation, geoid, x, y)];
}

export function canDriveRoad(road: Pick<SceneRoad, "bridge" | "tunnel" | "level">): boolean {
  return !road.bridge && !road.tunnel && (road.level === null || road.level === 0);
}

export function terrainGeometryKey(terrain: SceneTerrain | null | undefined): string {
  const grid = terrain?.grid;
  const geoid = terrain?.geoid;
  if (!grid || !geoid) return "";
  return JSON.stringify([grid.width, grid.height, grid.bbox, grid.elevationsM, geoid.offsetsM]);
}
