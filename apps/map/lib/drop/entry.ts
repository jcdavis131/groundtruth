// The address of the city page, read strictly: every part is checked, and a part that is wrong is as if it were missing.
// The names are explained in lib/dropin/cityUrl.ts, which writes them.

import { overview, safeReturnPath, validSpot, type Arrival, type Spot } from "@/lib/dropin/cityUrl";

export interface Entry {
  spot: Spot;
  arrival: Arrival;
  /** The map view to come back to. */
  from: string;
  /** The colour the map's last picture had, "#rrggbb", so that nothing flashes. */
  colour: string | null;
}

type Raw = Record<string, string | string[] | undefined>;

/** Without a height in the link the fall starts here, metres above the ground. */
export const DEFAULT_H = 600;
export const DEFAULT_P = -55;

export function readEntry(raw: Raw): Entry | null {
  const text = (k: string) => (typeof raw[k] === "string" ? raw[k].trim() : "");
  const num = (k: string, low: number, high: number) => {
    const n = text(k) ? Number(text(k)) : NaN;
    return Number.isFinite(n) ? Math.min(high, Math.max(low, n)) : undefined;
  };
  const spot = { lat: text("lat") ? Number(text("lat")) : NaN, lon: text("lon") ? Number(text("lon")) : NaN };
  if (!validSpot(spot)) return null;
  const heading = (((num("hd", -1e6, 1e6) ?? 0) % 360) + 360) % 360;
  const arrival: Arrival = { h: num("h", 40, 6000) ?? DEFAULT_H, hd: heading, p: num("p", -90, -8) ?? DEFAULT_P };
  // The exact camera only as a pair: one half of it would put the picture somewhere else.
  const ce = num("ce", -20000, 20000);
  const cn = num("cn", -20000, 20000);
  if (ce !== undefined && cn !== undefined) Object.assign(arrival, { ce, cn });
  const fv = num("fv", 10, 110);
  if (fv !== undefined) arrival.fv = fv;
  const from = text("from");
  return {
    spot,
    arrival,
    from: from ? safeReturnPath(from) : overview(spot, heading),
    colour: /^[0-9a-f]{6}$/.test(text("ex")) ? `#${text("ex")}` : null,
  };
}

/** How far somebody may stray before "back to the globe" means the place where they are now, metres. */
export const STRAY_M = 300;

export function metresBetween(a: Spot, b: Spot): number {
  const k = Math.PI / 180;
  const x = (b.lon - a.lon) * k * Math.cos(((a.lat + b.lat) / 2) * k);
  return Math.hypot(x, (b.lat - a.lat) * k) * 6371008.8;
}

/** The way back: the very view they came from, or the same map moved to where they walked to. */
export function wayBack(entry: Entry, here: (Spot & { hd: number }) | null): string {
  if (!here || !validSpot(here) || metresBetween(entry.spot, here) < STRAY_M) return entry.from;
  const [path, query = ""] = entry.from.split("#")[0].split("?");
  const q = new URLSearchParams(query);
  if (!q.has("lat") || !q.has("lon")) return overview(here, here.hd);
  q.set("lat", here.lat.toFixed(5));
  q.set("lon", here.lon.toFixed(5));
  q.set("hd", String(Math.round(((here.hd % 360) + 360) % 360) % 360));
  return safeReturnPath(`${path}?${q}`);
}
