// The button that drops in at the middle of the view, anywhere on Earth: whether it
// is offered here, the ground point it opens at, and the data cell the page at
// /drop asks for first. Pure, so every edge of it is tested without a globe.

import { dropInAnywhere } from "./setting";
import { degrees, type Spot } from "./url";

export type LonLat = readonly [lon: number, lat: number];

/** What the camera is doing, in degrees and metres. */
export interface Look {
  /** Ground under the middle of the screen; null when that is sky. */
  centre: LonLat | null;
  /** Ground straight below the camera. */
  under: LonLat;
  /** Camera height above the ellipsoid. */
  height: number;
}

/**
 * The drive on the globe has no height limit: it starts wherever the camera is. This
 * one has to mean a city, so the limit sits above the height the search box flies
 * to for the widest ones: a city 0.9 degrees across opens at about 160 km.
 */
export const DROP_MAX_HEIGHT_M = 200_000;
/** Below this a still camera is taken as interest in one place, and its first cell is warmed. Low, because volunteers run the map services. */
export const WARM_MAX_HEIGHT_M = 5_000;

const EARTH_RADIUS_M = 6_371_008.8;
const RAD = Math.PI / 180;

const isPoint = (p: LonLat | null): p is LonLat =>
  !!p && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90;

function metresBetween([lonA, latA]: LonLat, [lonB, latB]: LonLat): number {
  const a = Math.sin(((latB - latA) * RAD) / 2) ** 2 +
    Math.cos(latA * RAD) * Math.cos(latB * RAD) * Math.sin(((lonB - lonA) * RAD) / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * The middle of the view, or the ground below the camera when the middle is sky
 * or so near the horizon that a small tilt moves it by tens of kilometres.
 */
export function dropTarget({ centre, under, height }: Look): LonLat | null {
  const below = isPoint(under) ? under : null;
  if (!isPoint(centre)) return below;
  if (!below || !Number.isFinite(height)) return centre;
  return metresBetween(centre, below) <= Math.max(20_000, 4 * height) ? centre : below;
}

/** The numbers the link carries (./url), so that the limits, the page and the warmed cell all start from the same point. */
const asWritten = ([lon, lat]: LonLat): LonLat => [Number(degrees(lon)), Number(degrees(lat))];

/** The page and its data route go this far north and south. */
export const MAX_LAT = 80;

/** Up to 80 degrees north and south, and off the 180 degree line, which no window of data may touch. Land or sea. */
export function withinLimits(point: LonLat): boolean {
  if (!isPoint(point)) return false;
  const [lon, lat] = asWritten(point);
  if (Math.abs(lat) > MAX_LAT) return false;
  const { row, step } = rowAt(lat);
  const cx = Math.floor(lon / step);
  const margin = WINDOW_MARGIN_DEG / Math.cos(row * RAD);
  return cx * step - margin > -180 && (cx + 1) * step + margin < 180;
}

/** Whether this build has something to open at a spot. */
export function canDropAt({ lat, lon }: Spot): boolean {
  return dropInAnywhere() || withinLimits([lon, lat]);
}

export type DropOffer =
  | { state: "ready"; target: LonLat }
  | { state: "too-high" }
  /** Past 80 degrees north or south, or on the 180 degree line. */
  | { state: "outside" }
  | { state: "no-view" };

export function dropOffer(look: Look | null): DropOffer {
  if (!look || !Number.isFinite(look.height)) return { state: "no-view" };
  if (look.height > DROP_MAX_HEIGHT_M) return { state: "too-high" };
  const target = dropTarget(look);
  if (!target) return { state: "no-view" };
  if (!withinLimits(target)) return { state: "outside" };
  return { state: "ready", target };
}

export interface DropCell {
  cx: number;
  cy: number;
  lat: number;
  lon: number;
}

const CELL_DEG = 0.009;
/** How far the data of a cell reaches past its edges: this much latitude, and as many metres of longitude. */
const WINDOW_MARGIN_DEG = 0.0006;

const decimals = (x: number, n: number) => Math.round(x * 10 ** n) / 10 ** n;

/** The row of cells a latitude is in: its number, the latitude of its middle and the width of its cells. */
function rowAt(lat: number) {
  const cy = Math.floor(lat / CELL_DEG);
  const row = (cy + 0.5) * CELL_DEG;
  return { cy, row, step: decimals(CELL_DEG / Math.cos(row * RAD), 4) };
}

/** The cell the drop page opens for this point: found from the rounded address, not from the exact point. */
export function openedCell(point: LonLat): DropCell {
  return dropCell(asWritten(point));
}

/** The drop page's fixed grid, so every visitor to a street asks the server for the same address. */
export function dropCell([lon, lat]: LonLat): DropCell {
  const { cy, row, step } = rowAt(lat);
  const cx = Math.floor(lon / step);
  return { cx, cy, lat: decimals(row, 5), lon: decimals((cx + 0.5) * step, 5) };
}

/** Streets, buildings, water and trees of a cell. The ground is a request of its own, which only the page makes. */
export function cellAddress({ cx, cy }: DropCell): string {
  return `/api/world/cell?cx=${cx}&cy=${cy}`;
}
