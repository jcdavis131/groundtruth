// The links of Drop in. Their names are the permalink's own (lib/globe/share.ts).
//
// Into the city, at the picture the map ends with:
//
//   /drop?lat=40.75856&lon=-73.98553&h=300&hd=45&p=-55&ce=-148.55&cn=-148.55&fv=36.1&from=%2F%3Flat%3D...
//
//   lat, lon  the spot
//   h         the camera's height above the ground there, metres
//   hd, p     the camera's heading and pitch, degrees
//   from      the map view to come back to: a path on this site
// The rest lets the first city picture be the map's last one; each may be missing:
//   ce, cn    the camera, metres east and north of the spot (without them it looks straight at it)
//   fv        the camera's vertical field of view, degrees
//   gz        the map's own height of the ground there, metres, to come back up to the same height
//   ex        the picture's average colour, rrggbb: the page starts in it, so nothing flashes
//   ve        how fast the camera was falling: e-folds of height per second
// With lat and lon alone the page arrives by itself, from above.
//
// To the same spot for someone else, from space: /?lat=...&lon=...&h=1500&hd=16&p=-55&drop=1. In a
// build without Drop in that is simply the map at the place.

import { DROP_PATH } from "./setting";

export interface Spot {
  lat: number;
  lon: number;
}

export interface Arrival {
  h: number;
  hd: number;
  p: number;
  ce?: number;
  cn?: number;
  fv?: number;
  gz?: number;
  ex?: string;
  ve?: number;
}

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
const degrees = (n: number) => (Math.abs(n) < 5e-6 ? 0 : n).toFixed(5);

/** The spot as its link says it, so that what is measured from it stays right. */
export function linkSpot(spot: Spot): Spot {
  return { lat: Number(degrees(spot.lat)), lon: Number(degrees(spot.lon)) };
}

const compass = (n: number, digits: number) => Number((((n % 360) + 360) % 360).toFixed(digits)) % 360;

/** The city's link for a spot, or null when the spot is not a place on Earth. */
export function dropInUrl(spot: Spot | null, view: Arrival, back: string): string | null {
  if (!validSpot(spot)) return null;
  const q = new URLSearchParams({ lat: degrees(spot.lat), lon: degrees(spot.lon) });
  // Whole metres and degrees read well in a link, but against an exact camera they would show as a jump.
  const digits = view.ce == null ? 0 : 2;
  const round = (n: number) => Number(n.toFixed(digits)) || 0;
  if (Number.isFinite(view.h)) q.set("h", String(round(view.h)));
  if (Number.isFinite(view.hd)) q.set("hd", String(compass(view.hd, digits)));
  if (Number.isFinite(view.p)) q.set("p", String(round(Math.min(0, Math.max(-90, view.p)))));
  for (const key of ["ce", "cn", "fv", "gz", "ve"] as const) {
    const n = view[key];
    if (n != null && Number.isFinite(n)) q.set(key, String(Number(n.toFixed(2)) || 0));
  }
  if (view.ex && /^[0-9a-f]{6}$/.test(view.ex)) q.set("ex", view.ex);
  // encodeURIComponent, not URLSearchParams: a space in a path must not come back as "+".
  return `${DROP_PATH}?${q}&from=${encodeURIComponent(safeReturnPath(back))}`;
}

/** The map right above a spot: what a shared link opens over, and what Back returns to from there. */
export function overview(spot: Spot, hd = 0): string {
  return `/?lat=${degrees(spot.lat)}&lon=${degrees(spot.lon)}&h=1500&hd=${compass(hd, 0)}&p=-55`;
}

/** A link that lands others in the same spot, as a path on this site; null for no place on Earth. */
export function dropLink(spot: Spot | null, hd = 0): string | null {
  return validSpot(spot) ? `${overview(spot, hd)}&drop=1` : null;
}

/** The spot a shared link names, or null for any other link. */
export function readDropLink(search: string): (Spot & { hd: number }) | null {
  const q = new URLSearchParams(search);
  const num = (k: string) => (q.get(k)?.trim() ? Number(q.get(k)) : NaN);
  const spot = { lat: num("lat"), lon: num("lon") };
  if (q.get("drop") !== "1" || !validSpot(spot)) return null;
  return { ...spot, hd: Number.isFinite(num("hd")) ? compass(num("hd"), 2) : 0 };
}
