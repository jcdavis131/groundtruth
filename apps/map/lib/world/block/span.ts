// Bridges over wide water for the skyline. Their pylons stand high enough to be seen from far away, and a pylon
// without its deck is a block in the river: both go along, or neither.
//
// How high a bridge hangs is worked out by the page, as for a near square, from the whole chain of ways that hang on
// each other. So every square the chain passes through gets all of it, and draws what lies in that square.

import { FAR_GROUP, FAR_M, toUtm, type FarGroupId } from "./grid";
import type { MapElement } from "./osm";

/** Metres of a chain that must lie over water. */
const OVER_M = 80;
/** How far a chain is followed onto the land: an elevated road can go on through a whole city. */
const ASHORE_M = 800;
/** From the middle line of a bridge to what holds it. */
const HOLDS_M = 40;
const STEP_M = 10;

type Flat = [number, number];
/** `path`: like a thing's `line`, but open. `wet`: from where to where it runs over water, in metres along it; 1 where the water has a tide. */
export interface FarDeck { id: string; tags: Record<string, string>; path: number[]; wet: [number, number, 0 | 1][] }
export interface Decks { /** For the four squares of a group. */ squares: FarDeck[][]; /** Does something of this half size, with its middle here, stand at one of these bridges? */ stands: (mid: Flat, half: number) => boolean }

const TAGS = ["highway", "railway", "bridge", "layer", "lanes", "width"];
interface Way { id: number; tags: Record<string, string>; line: Flat[]; long: number; wet: FarDeck["wet"]; ends: string[] }

/** `at`: 0 dry, 1 wet, 2 with a tide, for metres from the group's corner. */
export function decksOf(elements: MapElement[], g: FarGroupId, at: (x: number, y: number) => 0 | 1 | 2): Decks {
  const side = FAR_GROUP * FAR_M;
  const ways = elements.flatMap((e): Way[] => {
    const { bridge, highway, railway } = e.tags;
    if (e.type !== "way" || !bridge || bridge === "no" || !(highway || railway) || e.geometry.length < 2) return [];
    const line = e.geometry.map((p): Flat => { const [x, y] = toUtm(p.lon, p.lat, g.epsg); return [x - g.gx * side, y - g.gy * side]; });
    const wet: FarDeck["wet"] = [];
    let run = 0;
    let open: { from: number; tide: 0 | 1 } | null = null;
    for (let i = 1; i < line.length; i++) {
      const [[ax, ay], [bx, by]] = [line[i - 1], line[i]];
      const d = Math.hypot(bx - ax, by - ay);
      const n = Math.max(1, Math.ceil(d / STEP_M));
      for (let k = 0; k < n; k++) {
        const now = at(ax + ((bx - ax) * (k + 0.5)) / n, ay + ((by - ay) * (k + 0.5)) / n);
        const here = run + (d * k) / n;
        if (now && !open) open = { from: here, tide: now === 2 ? 1 : 0 };
        else if (!now && open) {
          wet.push([Math.round(open.from), Math.round(here), open.tide]);
          open = null;
        }
      }
      run += d;
    }
    if (open) wet.push([Math.round(open.from), Math.round(run), open.tide]);
    return [{ id: e.id, tags: Object.fromEntries(TAGS.flatMap((k) => (e.tags[k] ? [[k, e.tags[k]]] : []))), line, long: run, wet, ends: [line[0], line.at(-1)!].map((q) => q.map((v) => v.toFixed(1)).join()) }];
  });

  const byEnd = new Map<string, Way[]>();
  for (const w of ways) for (const k of w.ends) { const l = byEnd.get(k); if (l) l.push(w); else byEnd.set(k, [w]); }
  /** Everything that hangs together with these ways, over ways that `goes` lets through. */
  const chain = (from: Way[], goes: (w: Way, far: number) => boolean) => {
    const far = new Map(from.map((w) => [w, 0]));
    const todo = [...from];
    for (let w = todo.shift(); w; w = todo.shift()) {
      for (const next of w.ends.flatMap((k) => byEnd.get(k)!)) {
        const d = far.get(w)! + next.long;
        if (d >= (far.get(next) ?? Infinity) || !goes(next, d)) continue;
        far.set(next, d);
        todo.push(next);
      }
    }
    return [...far.keys()];
  };
  const over = (l: Way[]) => l.reduce((s, w) => s + w.wet.reduce((t, [a, b]) => t + b - a, 0), 0);

  const squares = Array.from({ length: FAR_GROUP ** 2 }, (): FarDeck[] => []);
  const kept: Way[] = [];
  const seen = new Set<Way>();
  for (const first of ways) {
    if (seen.has(first) || !first.wet.length) continue;
    const afloat = chain([first], (w) => w.wet.length > 0);
    for (const w of afloat) seen.add(w);
    if (over(afloat) < OVER_M) continue;
    const all = chain(afloat, (_, d) => d <= ASHORE_M).filter((w) => !kept.includes(w));
    kept.push(...all);
  }
  // Two spans of the same road can meet on an island: what hangs together now goes together.
  const left = new Set(kept);
  for (const first of kept) {
    if (!left.has(first)) continue;
    const all = chain([first], (w) => left.has(w)).sort((a, b) => a.id - b.id);
    for (const w of all) left.delete(w);
    squares.forEach((square, q) => {
      const [x0, y0] = [(q % FAR_GROUP) * FAR_M, Math.floor(q / FAR_GROUP) * FAR_M];
      if (!all.some((w) => touches(w.line, x0, y0))) return;
      for (const w of all) {
        let [px, py] = [x0 * 10, y0 * 10];
        square.push({
          id: `w${w.id}`, tags: w.tags, wet: w.wet,
          path: w.line.flatMap(([x, y]) => {
            const [dx, dy] = [Math.round(x * 10) - px, Math.round(y * 10) - py];
            [px, py] = [px + dx, py + dy];
            return [dx, dy];
          }),
        });
      }
    });
  }
  const stands = ([x, y]: Flat, half: number) => kept.some((w) => w.line.some((b, i) => {
    if (!i) return false;
    const [ax, ay] = w.line[i - 1];
    const [dx, dy] = [b[0] - ax, b[1] - ay];
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(ax + dx * t - x, ay + dy * t - y) <= HOLDS_M + half;
  }));
  return { squares, stands };
}

/** Does the line enter the square with this south-west corner? */
function touches(line: Flat[], x0: number, y0: number): boolean {
  return line.some((b, i) => {
    if (!i) return false;
    const [ax, ay] = line[i - 1];
    let [from, to] = [0, 1];
    for (const [p, q] of [[ax - b[0], ax - x0], [b[0] - ax, x0 + FAR_M - ax], [ay - b[1], ay - y0], [b[1] - ay, y0 + FAR_M - ay]]) {
      if (p < 0) from = Math.max(from, q / p);
      else if (p > 0) to = Math.min(to, q / p);
      else if (q < 0) return false;
    }
    return from < to;
  });
}
