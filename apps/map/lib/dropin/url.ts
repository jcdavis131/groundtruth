// The link that opens the street at a spot, in the page this app serves or in the game (./setting). Its names are the permalink's own (lib/globe/share.ts):
//
//   /drop/index.html?lat=40.75856&lon=-73.98553&h=300&hd=45&p=-55&from=%2F%3Flat%3D...
//
// lat and lon are the spot, h the camera's height above it in metres, hd and p the camera's
// heading and pitch in degrees, and from the map view to come back to: a path on this site.

import { dropInPath } from "./setting";

export interface Spot {
  lat: number;
  lon: number;
}

export interface Arrival {
  h: number;
  hd: number;
  p: number;
}

/** Where the way down ends and the street begins: this high above the spot, looking down at it. */
export const DIVE_HEIGHT_M = 300;
export const DIVE_PITCH_DEG = -55;

/** Longer than any permalink the map writes, short enough for every server on the way. */
const MAX_RETURN_CHARS = 4000;

export function validSpot(spot: Spot | null | undefined): spot is Spot {
  return !!spot && Number.isFinite(spot.lat) && Number.isFinite(spot.lon) && Math.abs(spot.lat) <= 90 && Math.abs(spot.lon) <= 180;
}

/** A path on this site ("/..."), or "/" for anything a browser could read as another site. */
export function safeReturnPath(raw: string | null | undefined): string {
  if (!raw || raw.length > MAX_RETURN_CHARS) return "/";
  // Browsers drop tabs and newlines and read a backslash as a slash, so none may be there.
  if (!/^\/(?!\/)[\x21-\x5b\x5d-\x7e]*$/.test(raw)) return "/";
  // Dot segments can leave "//host" behind once they are resolved.
  if (/\/\//.test(raw.split(/[?#]/, 1)[0]) || /^\/\.\.?\//.test(raw)) return "/";
  return raw;
}

/** Five decimals (about 1 m), without a "-0". */
export const degrees = (n: number) => (Math.abs(n) < 5e-6 ? 0 : n).toFixed(5);

/** The link for a spot, or null when the spot is not a place on Earth. */
export function dropInUrl(spot: Spot | null, view: Arrival, back: string): string | null {
  if (!validSpot(spot)) return null;
  const q = new URLSearchParams({ lat: degrees(spot.lat), lon: degrees(spot.lon) });
  if (Number.isFinite(view.h)) q.set("h", String(Math.round(view.h)));
  if (Number.isFinite(view.hd)) q.set("hd", String((((Math.round(view.hd) % 360) + 360) % 360)));
  if (Number.isFinite(view.p)) q.set("p", String(Math.round(Math.min(0, Math.max(-90, view.p))) || 0));
  // encodeURIComponent, not URLSearchParams: a space in a path must not come back as "+".
  return `${dropInPath()}?${q}&from=${encodeURIComponent(safeReturnPath(back))}`;
}
