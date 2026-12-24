// A link that lands others at a spot: the street's own address (./url), so whoever opens it needs no
// map first. The way back from there is the map right above the spot.

import { canDropAt } from "./city";
import { degrees, DIVE_HEIGHT_M, DIVE_PITCH_DEG, dropInUrl, type Spot } from "./url";

const compass = (hd: number) => (Number.isFinite(hd) ? ((Math.round(hd) % 360) + 360) % 360 : 0);

/** The map right above a spot, as a path on this site. */
export function overview(spot: Spot, hd = 0): string {
  return `/?lat=${degrees(spot.lat)}&lon=${degrees(spot.lon)}&h=1500&hd=${compass(hd)}&p=${DIVE_PITCH_DEG}`;
}

/** The link to the street at a spot, as a path on this site; null where Drop in opens nothing. */
export function dropLink(spot: Spot, hd = 0): string | null {
  return canDropAt(spot) ? dropInUrl(spot, { h: DIVE_HEIGHT_M, hd: compass(hd), p: DIVE_PITCH_DEG }, overview(spot, hd)) : null;
}
