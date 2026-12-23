// Where the water is on the horizon: a grid of wet and dry points for each square of the skyline, small enough to go
// along with it. A shore is a line that changes sides, so one point whose side is known is enough: count the shores
// between it and any other point. The point is known in three ways. A water that came whole is dry far outside. For a
// great one the map service says on which side the middle of the box lies. A coast line has the sea on its right.

import { FAR_GROUP, FAR_M, toUtm, type FarGroupId } from "./grid";
import type { MapElement } from "./osm";

/** Metres from one point to the next, and points on a square's side, both edges included: neighbours agree on their border. */
export const WET_M = 25;
export const WET_N = FAR_M / WET_M + 1;

type Flat = [number, number];
/** South-west corner and side of what the map service was asked for, in metres from the group's corner. */
export interface Asked { x: number; y: number; size: number }

/** The longest stretch of these lines inside the box, as a point 2 m to its right: at sea, if the lines are a coast. */
function rightOf(lines: Flat[][], { x, y, size }: Asked): Flat | null {
  let best = 0;
  let out: Flat | null = null;
  for (const l of lines) {
    for (let i = 1; i < l.length; i++) {
      const [[ax, ay], [bx, by]] = [l[i - 1], l[i]];
      const [dx, dy] = [bx - ax, by - ay];
      let [from, to] = [0, 1];
      for (const [p, q] of [[-dx, ax - x], [dx, x + size - ax], [-dy, ay - y], [dy, y + size - ay]]) {
        if (p < 0) from = Math.max(from, q / p);
        else if (p > 0) to = Math.min(to, q / p);
        else if (q < 0) to = -1;
      }
      const long = Math.hypot(dx, dy);
      if ((to - from) * long <= best) continue;
      best = (to - from) * long;
      const m = (from + to) / 2;
      out = [ax + dx * m + (2 * dy) / long, ay + dy * m - (2 * dx) / long];
    }
  }
  return out;
}

/** What a mapper may have left open. */
const MEND_M = 60;
/**
 * The same lines with small gaps closed, or null where an end stays loose: an open shore has no inside, and counting
 * across it floods a strip up to the edge. `box`: only ends in there count, for lines of which only a part was sent.
 */
function mended(lines: Flat[][], box?: Asked): Flat[][] | null {
  const loose = new Map<string, Flat>();
  for (const l of lines) for (const p of l.length ? [l[0], l[l.length - 1]] : []) { const k = p.map((v) => v.toFixed(1)).join(); if (!loose.delete(k)) loose.set(k, p); }
  const inside = ([x, y]: Flat) => !box || (x > box.x && y > box.y && x < box.x + box.size && y < box.y + box.size);
  const ends = [...loose.values()];
  const pairs = ends.flatMap((a, i) => ends.slice(i + 1).filter((b) => inside(a) || inside(b)).map((b) => ({ a, b, d: Math.hypot(a[0] - b[0], a[1] - b[1]) }))).filter((q) => q.d <= MEND_M).sort((p, q) => p.d - q.d);
  const [done, bridges] = [new Set<Flat>(), [] as Flat[][]];
  for (const { a, b } of pairs) {
    if (done.has(a) || done.has(b)) continue;
    done.add(a).add(b);
    bridges.push([a, b]);
  }
  return ends.some((p) => inside(p) && !done.has(p)) ? null : [...lines, ...bridges];
}

/** Marks what lies in the water that these lines bound. `ref` is a point whose side is known. */
function fill(wet: Uint8Array, n: number, lines: Flat[][], [rx, ry]: Flat, inside: boolean) {
  const rows: number[][] = Array.from({ length: n }, () => []);
  const column: number[] = [];
  for (const l of lines) {
    for (let i = 1; i < l.length; i++) {
      const [[ax, ay], [bx, by]] = [l[i - 1], l[i]];
      if (ax > rx !== bx > rx) column.push(ay + ((rx - ax) / (bx - ax)) * (by - ay));
      // A row counts a line that starts on it and not one that ends on it: every corner counts once.
      const [low, high] = [Math.ceil(Math.min(ay, by) / WET_M), Math.ceil(Math.max(ay, by) / WET_M)];
      for (let j = Math.max(0, low); j < Math.min(n, high); j++) rows[j].push(ax + ((j * WET_M - ay) / (by - ay)) * (bx - ax));
    }
  }
  rows.forEach((cuts, j) => {
    const y = j * WET_M;
    let now = inside;
    // From the known point up or down its own column to this row, and along the row from there to its west end.
    for (const c of column) if (c > ry !== c > y) now = !now;
    for (const c of cuts) if (c < rx) now = !now;
    cuts.sort((a, b) => a - b);
    let k = 0;
    for (let i = 0; i < n; i++) {
      while (k < cuts.length && cuts[k] < i * WET_M) {
        now = !now;
        k++;
      }
      if (now) wet[j * n + i] = 1;
    }
  });
}

/** The map says that the tide comes here. A harbour can also lie on a lake: its reader has to look how high the land is. */
const tidal = (t: Record<string, string>) => t.tidal === "yes" || t.salt === "yes" || (t.tidal !== "no" && (t.waterway === "dock" || /^(harbour|lagoon|tidal|bay|dock)$/.test(t.water ?? "")));

export interface Wet { /** Which points lie in water. */ bits: string; /** Which of them in the sea or in water with a tide. */ tide: string }

export interface Shores {
  /**
   * For the four squares of a group: one bit a point, row by row from the south-west, the lowest bit of a byte first, as base64.
   * "" when all of it is dry; null when the map does not tell: `known` false, or a coast that is broken.
   */
  squares: (Wet | null)[];
  /** 0 dry or not known, 1 wet, 2 wet with a tide, in metres from the group's corner; beyond the edge what the edge has. */
  at: (x: number, y: number) => 0 | 1 | 2;
  /** For each square, how many waters near it were left out because their outline is not closed. */
  open: number[];
  /** A coast or the shore of a great water breaks off in here, so nobody can say on which side the water is. */
  torn: boolean;
}

/** `known`: the map knows land or water here, and the side of every great water. */
export function shoresOf(elements: MapElement[], g: FarGroupId, asked: Asked, known: boolean): Shores {
  const side = FAR_GROUP * FAR_M;
  const n = side / WET_M + 1;
  const flat = (l: ({ lat: number; lon: number } | null)[]) => l.flatMap((p): Flat[] => { if (!p) return []; const [x, y] = toUtm(p.lon, p.lat, g.epsg); return [[x - g.gx * side, y - g.gy * side]]; });
  const [wet, tide] = [new Uint8Array(n * n), new Uint8Array(n * n)];
  const open = Array<number>(FAR_GROUP ** 2).fill(0);
  let torn = false;
  const coast: Flat[][] = [];
  for (const e of elements) {
    if (e.type === "node") continue;
    if (e.tags.natural === "coastline" && e.type === "way") coast.push(flat(e.geometry));
    else if (e.tags.natural === "water" || e.tags.waterway === "dock") {
      const sent = e.type === "way" ? [flat(e.geometry)] : e.members.map((m) => flat(m.geometry));
      const great = e.inside !== undefined && !!e.at;
      const lines = mended(sent, great ? asked : undefined);
      if (!lines) {
        if (great) torn = true;
        else for (let q = 0; q < open.length; q++) {
          const [x0, y0] = [(q % FAR_GROUP) * FAR_M, Math.floor(q / FAR_GROUP) * FAR_M];
          const all = sent.flat();
          const [xs, ys] = [all.map((p) => p[0]), all.map((p) => p[1])];
          if (Math.min(...xs) < x0 + FAR_M && Math.max(...xs) > x0 && Math.min(...ys) < y0 + FAR_M && Math.max(...ys) > y0) open[q]++;
        }
        continue;
      }
      const [ref, inside]: [Flat, boolean] = great ? [flat([e.at!])[0], e.inside!] : [[-1e7, 0], false];
      for (const to of tidal(e.tags) ? [wet, tide] : [wet]) fill(to, n, lines, ref, inside);
    }
  }
  const shore = mended(coast, asked);
  const sea = shore && rightOf(shore, asked);
  if (sea) for (const to of [wet, tide]) fill(to, n, shore, sea, true);
  torn ||= !shore;
  const told = known && !torn;
  const pack = (from: Uint8Array, q: number) => {
    const [i0, j0] = [(q % FAR_GROUP) * (WET_N - 1), Math.floor(q / FAR_GROUP) * (WET_N - 1)];
    const bits = new Uint8Array(Math.ceil(WET_N ** 2 / 8));
    let any = false;
    for (let j = 0; j < WET_N; j++) for (let i = 0; i < WET_N; i++) if (from[(j0 + j) * n + i0 + i]) { const k = j * WET_N + i; bits[k >> 3] |= 1 << (k & 7); any = true; }
    return any ? Buffer.from(bits).toString("base64") : "";
  };
  const near = (v: number) => Math.max(0, Math.min(n - 1, Math.round(v / WET_M)));
  return {
    squares: open.map((_, q) => (told ? { bits: pack(wet, q), tide: pack(tide, q) } : null)),
    at: (x, y) => { const k = near(y) * n + near(x); return !told ? 0 : tide[k] ? 2 : wet[k] ? 1 : 0; },
    open, torn,
  };
}
