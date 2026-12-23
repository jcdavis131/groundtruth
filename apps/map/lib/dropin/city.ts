// The button over a US city that drops in at the middle of the view: whether it
// is offered here, the ground point it opens at, and the data cell the page at
// /drop asks for first. Pure, so every edge of it is tested without a globe.

import { CONUS_TERRAIN_BOUNDS } from "@/lib/liveWorld/terrain";
import { cityOn, dropInAnywhere, US_PAGE } from "./setting";
import type { Spot } from "./url";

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
 * Drive and Play have no height limit: they start wherever the camera is. This
 * one has to mean a city, so the limit sits above the height the search box flies
 * to for the widest ones: a city 0.9 degrees across opens at about 160 km.
 */
export const DROP_MAX_HEIGHT_M = 200_000;
/** Below this a still camera is taken as interest in one place, and its first cell is warmed. */
export const WARM_MAX_HEIGHT_M = 30_000;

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

// The land border and a line off the coasts, simplified by hand to a kilometre
// or two at the larger paired border cities and more elsewhere. It only decides
// whether the control shows; it is not a boundary record.
const LOWER_48: readonly LonLat[] = [
  [-125, 48.5], [-123.6, 48.2], [-123.2, 48.35], [-123.2, 48.7], [-123.05, 49], [-95.15, 49], [-94.6, 48.71],
  [-93.4, 48.61], [-92, 48.3], [-90.8, 48.2], [-89.6, 48.01], [-88.4, 48.3], [-84.9, 46.9], [-84.35, 46.505],
  [-84.12, 46.3], [-83.6, 46.1], [-83.5, 45.85], [-82.5, 45.3], [-82.41, 43.01], [-82.5, 42.6], [-82.9, 42.35],
  [-83.04, 42.323], [-83.13, 42.24], [-83.15, 42], [-82.7, 41.68], [-81.2, 42.2], [-78.92, 42.85], [-78.91, 42.95],
  [-79.065, 43.09], [-79.05, 43.26], [-79.2, 43.45], [-78.7, 43.63], [-76.8, 43.63], [-76.3, 44.2], [-75.3, 44.83],
  [-74.7, 45], [-71.5, 45.01], [-70.85, 45.25], [-70.3, 45.9], [-70, 46.7], [-69.23, 47.46], [-68.3, 47.36],
  [-67.79, 47.07], [-67.79, 45.7], [-67.45, 45.28], [-67.3, 45.15], [-66.96, 44.95], [-66.93, 44.8], [-66.9, 44.4],
  [-69.5, 41], [-74, 38.5], [-75, 35], [-79.5, 31.5], [-79.9, 27], [-79.9, 25], [-80.5, 24.4], [-82.2, 24.3],
  [-83.2, 26], [-85, 28.9], [-89, 28.8], [-94, 28.9], [-96.9, 27], [-97.05, 25.95],
  [-97.42, 25.84], [-97.5, 25.885], [-98.3, 26.11], [-99.1, 26.4], [-99.45, 27], [-99.53, 27.498], [-100.3, 28.28], [-100.51, 28.7],
  [-100.67, 29.1], [-100.93, 29.36], [-101.4, 29.77], [-102.3, 29.88], [-102.7, 29.7], [-103.15, 28.98],
  [-104.4, 29.55], [-104.9, 30.6], [-106.2, 31.46], [-106.336, 31.67], [-106.451, 31.761], [-106.487, 31.7475], [-106.53, 31.784], [-108.21, 31.784],
  [-108.21, 31.333], [-111.07, 31.333], [-114.81, 32.5], [-114.72, 32.72], [-117.13, 32.535], [-117.3, 32.5],
  [-118.7, 32.7], [-121, 34.2], [-123.2, 37.6], [-124.6, 40.3], [-124.7, 43],
];

export function inLower48([lon, lat]: LonLat): boolean {
  const [west, south, east, north] = CONUS_TERRAIN_BOUNDS;
  if (!(lon >= west && lon <= east && lat >= south && lat <= north)) return false;
  let inside = false;
  for (let i = 0, j = LOWER_48.length - 1; i < LOWER_48.length; j = i++) {
    const [ax, ay] = LOWER_48[i];
    const [bx, by] = LOWER_48[j];
    if (ay > lat !== by > lat && lon < ((bx - ax) * (lat - ay)) / (by - ay) + ax) inside = !inside;
  }
  return inside;
}

/** Whether this build has something to open at a spot. */
export function canDropAt({ lat, lon }: Spot): boolean {
  return dropInAnywhere() || cityOn() || inLower48([lon, lat]);
}

/** Whether Drop in at a spot opens /city; else it opens what ./setting's dropInPath names. */
export function opensCity({ lat, lon }: Spot, us = US_PAGE): boolean {
  return cityOn() && (us === "city" || !inLower48([lon, lat]));
}

export type DropOffer =
  | { state: "ready"; target: LonLat }
  | { state: "too-high" }
  | { state: "outside" }
  | { state: "no-view" };

/** The numbers the link carries (./url), so that the page and the warmed cell start from the same point. */
const asWritten = (degrees: number) => degrees.toFixed(5);

export function dropOffer(look: Look | null): DropOffer {
  if (!look || !Number.isFinite(look.height)) return { state: "no-view" };
  if (look.height > DROP_MAX_HEIGHT_M) return { state: "too-high" };
  const target = dropTarget(look);
  if (!target) return { state: "no-view" };
  if (!inLower48(target)) return { state: "outside" };
  return { state: "ready", target };
}

export interface DropCell {
  cx: number;
  cy: number;
  lat: number;
  lon: number;
}

/** Search radius the drop page asks for around a cell's centre. */
export const CELL_RADIUS_M = 560;
const CELL_DEG = 0.009;

const decimals = (x: number, n: number) => Math.round(x * 10 ** n) / 10 ** n;

/** The cell the drop page opens for this point: found from the rounded address, not from the exact point. */
export function openedCell([lon, lat]: LonLat): DropCell {
  return dropCell([Number(asWritten(lon)), Number(asWritten(lat))]);
}

/** The drop page's fixed grid, so every visitor to a street asks the server for the same address. */
export function dropCell([lon, lat]: LonLat): DropCell {
  const cy = Math.floor(lat / CELL_DEG);
  const row = (cy + 0.5) * CELL_DEG;
  const step = decimals(CELL_DEG / Math.cos(row * RAD), 4);
  const cx = Math.floor(lon / step);
  return { cx, cy, lat: decimals(row, 5), lon: decimals((cx + 0.5) * step, 5) };
}

/** The page reads ground heights from USGS itself, so the streets are all there is to warm. */
export function sceneAddress({ lat, lon }: DropCell): string {
  return `/api/world/scene?lat=${lat}&lon=${lon}&radius=${CELL_RADIUS_M}`;
}
