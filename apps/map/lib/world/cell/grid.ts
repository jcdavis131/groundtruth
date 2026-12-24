// The fixed grid of /api/world/cell: the same cells as the page at /drop, so that all visitors to a street
// ask for one address. About 1 km each way.
//   row     cy = floor(lat / 0.009)
//   column  cx = floor(lon / step), step = 0.009 / cos(latitude of the row's middle), rounded to 4 decimals

export interface CellId { cx: number; cy: number }
/** Degrees: west, south, east, north. */
export type Box = [w: number, s: number, e: number, n: number];

export const ROW_DEG = 0.009;
/** How far the window reaches past the cell, in degrees of latitude: some 66 m. */
const MARGIN_DEG = 0.0006;
const MAX_LATITUDE = 80;
const RAD = Math.PI / 180;

export const round7 = (x: number) => Math.round(x * 1e7) / 1e7 + 0;
const middle = (cy: number) => (cy + 0.5) * ROW_DEG;

/** Width of a column in this row, in degrees. */
export const stepOf = (cy: number) => Math.round((ROW_DEG / Math.cos(middle(cy) * RAD)) * 1e4) / 1e4;

export function cellBox({ cx, cy }: CellId): Box {
  const step = stepOf(cy);
  return [cx * step, cy * ROW_DEG, (cx + 1) * step, (cy + 1) * ROW_DEG];
}

/** What is read for a cell: its box and a margin, so that a street does not end at the cell's edge. */
export function windowOf(c: CellId): Box {
  const [w, s, e, n] = cellBox(c);
  const wide = MARGIN_DEG / Math.cos(middle(c.cy) * RAD);
  return [round7(w - wide), round7(s - MARGIN_DEG), round7(e + wide), round7(n + MARGIN_DEG)];
}

/** The window in four parts, for a place that is too full for one question. */
export function quarters([w, s, e, n]: Box): Box[] {
  const [x, y] = [round7((w + e) / 2), round7((s + n) / 2)];
  return [[w, s, x, y], [x, s, e, y], [w, y, x, n], [x, y, e, n]];
}

const whole = (raw: string | null) => (raw !== null && /^(?:0|-?[1-9]\d{0,5})$/.test(raw) ? Number(raw) : null);

export type CellPart = "scene" | "ground";

/** One spelling per cell, so that one cell is one address at the CDN. */
export function parseCellRequest(params: URLSearchParams): { cell: CellId; part: CellPart } | { error: string } {
  const names = [...params.keys()];
  if (names.some((k) => !["cx", "cy", "part"].includes(k)) || new Set(names).size !== names.length) return { error: "Ask with cx and cy, once each, and part=ground for the heights. Nothing else is accepted." };
  const [cx, cy] = [whole(params.get("cx")), whole(params.get("cy"))];
  if (cx === null || cy === null) return { error: "cx and cy are whole numbers, written plainly: cx=-6218&cy=4528." };
  const part = params.get("part");
  if (part !== null && part !== "ground") return { error: "part can only be ground." };
  if (Math.abs(middle(cy)) > MAX_LATITUDE) return { error: `Cells end at ${MAX_LATITUDE} degrees north and south.` };
  const [w, , e] = windowOf({ cx, cy });
  if (w <= -180 || e >= 180) return { error: "Cells that touch the 180 degree line are not served." };
  return { cell: { cx, cy }, part: part ?? "scene" };
}
