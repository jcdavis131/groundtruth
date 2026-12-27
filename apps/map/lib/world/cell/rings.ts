// Plane geometry for /api/world/cell: member ways joined into rings, areas and lines cut to the window, and the
// sea put together from the coast. Points are [lon, lat]; over one cell a plane is close enough.

import type { ScenePoint } from "@/lib/liveWorld/scene";
import { round7, type Box } from "./grid";

export type Line = ScenePoint[];

const same = (a: ScenePoint, b: ScenePoint) => a[0] === b[0] && a[1] === b[1];
const key = (p: ScenePoint) => `${p[0]},${p[1]}`;
const tidy = ([x, y]: ScenePoint): ScenePoint => [round7(x), round7(y)];
export const closed = (l: Line) => l.length > 3 && same(l[0], l[l.length - 1]);

/** Twice the area, positive when the ring runs against the clock. Taken from its first point, so that small rings keep their digits. */
export function area2(ring: Line): number {
  const [x0, y0] = ring[0];
  let sum = 0;
  for (let i = 1; i < ring.length; i++) sum += (ring[i - 1][0] - x0) * (ring[i][1] - y0) - (ring[i][0] - x0) * (ring[i - 1][1] - y0);
  return sum;
}

/** Even-odd: is the point inside? */
export function within([x, y]: ScenePoint, rings: readonly Line[]): boolean {
  let inside = false;
  for (const ring of rings) {
    for (let i = 1; i < ring.length; i++) {
      const [a, b] = [ring[i - 1], ring[i]];
      if (a[1] > y !== b[1] > y && a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0]) > x) inside = !inside;
    }
  }
  return inside;
}

/** A point inside a closed ring, in none of its holes and not on an edge: the middle of the widest part on a level between two corners. */
export function pointInside(ring: Line, holes: readonly Line[] = []): ScenePoint | null {
  const levels = [...new Set(ring.map((p) => p[1]))].sort((a, b) => a - b);
  const m = levels.length >> 1;
  if (!m) return null;
  const y = (levels[m - 1] + levels[m]) / 2;
  const xs: number[] = [];
  for (const r of [ring, ...holes]) for (let i = 1; i < r.length; i++) {
    const [a, b] = [r[i - 1], r[i]];
    if (a[1] > y !== b[1] > y) xs.push(a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
  }
  xs.sort((a, b) => a - b);
  let best: ScenePoint | null = null;
  let wide = 0;
  for (let i = 1; i < xs.length; i += 2) {
    if (xs[i] - xs[i - 1] <= wide) continue;
    wide = xs[i] - xs[i - 1];
    best = [(xs[i] + xs[i - 1]) / 2, y];
  }
  return best;
}

/**
 * Member ways joined end to end into closed rings. A way may run either way round. One with an unknown point
 * (null) is not bridged: whatever needed it stays open, and `open` counts what did not close.
 */
export function stitch(ways: readonly (ScenePoint | null)[][]): { rings: Line[]; open: number } {
  const rings: Line[] = [];
  const parts: Line[] = [];
  let open = 0;
  for (const way of ways) {
    if (way.length < 2 || way.some((p) => !p)) open++;
    else if (closed(way as Line)) rings.push(way as Line);
    else parts.push(way as Line);
  }
  const ends = new Map<string, Set<Line>>();
  const put = (p: ScenePoint, l: Line) => void (ends.get(key(p)) ?? ends.set(key(p), new Set()).get(key(p))!).add(l);
  for (const l of parts) {
    put(l[0], l);
    put(l[l.length - 1], l);
  }
  const used = new Set<Line>();
  for (const first of parts) {
    if (used.has(first)) continue;
    used.add(first);
    const ring = [...first];
    while (!same(ring[0], ring[ring.length - 1])) {
      const end = ring[ring.length - 1];
      const next = [...ends.get(key(end))!].find((l) => !used.has(l));
      if (!next) break;
      used.add(next);
      ring.push(...(same(next[0], end) ? next : [...next].reverse()).slice(1));
    }
    if (closed(ring)) rings.push(ring);
    else open++;
  }
  return { rings, open };
}

/** A closed ring cut to the box, or null when nothing of it is inside. A ring that leaves and comes back runs along the border between. */
export function cutRing(ring: Line, [w, s, e, n]: Box): Line | null {
  let from = ring.slice(0, -1);
  const sides: [0 | 1, number, 1 | -1][] = [[0, w, 1], [0, e, -1], [1, s, 1], [1, n, -1]];
  for (const [axis, at, sign] of sides) {
    const out: Line = [];
    const inside = (p: ScenePoint) => (p[axis] - at) * sign >= 0;
    from.forEach((p, i) => {
      const last = from[(i || from.length) - 1];
      if (inside(p) !== inside(last)) {
        const t = (at - last[axis]) / (p[axis] - last[axis]);
        out.push(axis ? [last[0] + t * (p[0] - last[0]), at] : [at, last[1] + t * (p[1] - last[1])]);
      }
      if (inside(p)) out.push(p);
    });
    from = out;
    if (!from.length) return null;
  }
  const out = from.map(tidy).filter((p, i, all) => !same(p, all[(i || all.length) - 1]));
  if (out.length < 3) return null;
  out.push(out[0]);
  // A sliver on the border has no area; the smallest pond has some square metres, 1e-10 square degrees each.
  return Math.abs(area2(out)) < 1e-11 ? null : out;
}

/** The pieces of a line inside the box, in its own direction. An end on the border is exactly on it. */
export function cutLine(line: Line, [w, s, e, n]: Box): Line[] {
  const out: Line[] = [];
  let piece: Line = [];
  const end = () => {
    if (piece.length > 1) out.push(piece);
    piece = [];
  };
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1], line[i]];
    let [lo, hi] = [0, 1];
    let [atLo, atHi]: [[0 | 1, number] | null, [0 | 1, number] | null] = [null, null];
    for (const [axis, min, max] of [[0, w, e], [1, s, n]] as [0 | 1, number, number][]) {
      const d = b[axis] - a[axis];
      if (d === 0) {
        if (a[axis] < min || a[axis] > max) hi = -1;
        continue;
      }
      const [t0, side0, t1, side1] = d > 0 ? [(min - a[axis]) / d, min, (max - a[axis]) / d, max] : [(max - a[axis]) / d, max, (min - a[axis]) / d, min];
      if (t0 > lo) [lo, atLo] = [t0, [axis, side0]];
      if (t1 < hi) [hi, atHi] = [t1, [axis, side1]];
    }
    if (lo >= hi) {
      end();
      continue;
    }
    const at = (t: number, side: [0 | 1, number] | null): ScenePoint => {
      if (!side) return t === 0 ? a : b;
      const p: ScenePoint = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
      p[side[0]] = side[1];
      return tidy(p);
    };
    if (lo > 0) end();
    if (!piece.length) piece.push(at(lo, atLo));
    const to = at(hi, atHi);
    if (!same(piece[piece.length - 1], to)) piece.push(to);
    if (hi < 1) end();
  }
  end();
  return out;
}

const METRES = 111_320;
function lengthM(line: Line): number {
  const narrow = Math.cos((line[0][1] * Math.PI) / 180);
  let sum = 0;
  for (let i = 1; i < line.length; i++) sum += Math.hypot((line[i][0] - line[i - 1][0]) * narrow, line[i][1] - line[i - 1][1]);
  return sum * METRES;
}

/** What is left of a line outside all these areas. Pieces of under 2 m, where two areas nearly meet, go too. */
export function outsideOf(line: Line, areas: readonly Line[][]): Line[] {
  const out: Line[] = [];
  let piece: Line = [];
  const end = () => {
    if (piece.length > 1 && lengthM(piece) >= 2) out.push(piece);
    piece = [];
  };
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1], line[i]];
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const stops = [0, 1];
    for (const rings of areas) for (const ring of rings) for (let k = 1; k < ring.length; k++) {
      const [p, q] = [ring[k - 1], ring[k]];
      const [ex, ey] = [q[0] - p[0], q[1] - p[1]];
      const det = dx * ey - dy * ex;
      if (det === 0) continue;
      const t = ((p[0] - a[0]) * ey - (p[1] - a[1]) * ex) / det;
      const u = ((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / det;
      if (t > 0 && t < 1 && u >= 0 && u <= 1) stops.push(t);
    }
    stops.sort((x, y) => x - y);
    const at = (t: number): ScenePoint => (t === 0 ? a : t === 1 ? b : tidy([a[0] + t * dx, a[1] + t * dy]));
    for (let k = 1; k < stops.length; k++) {
      if (stops[k] === stops[k - 1]) continue;
      const mid = (stops[k - 1] + stops[k]) / 2;
      const middle: ScenePoint = [a[0] + mid * dx, a[1] + mid * dy];
      if (areas.some((rings) => within(middle, rings))) {
        end();
        continue;
      }
      if (!piece.length) piece.push(at(stops[k - 1]));
      const to = at(stops[k]);
      if (!same(piece[piece.length - 1], to)) piece.push(to);
    }
  }
  end();
  return out;
}

// --------------------------------------------------------------------------------------------- the sea

/** Joined in the direction they are drawn, never turned round: the side the land is on hangs on it. */
function coasts(ways: readonly Line[]): Line[] | null {
  const from = new Map<string, Line>();
  const into = new Set<string>();
  const rings: Line[] = [];
  for (const way of ways) {
    if (closed(way)) {
      rings.push(way);
      continue;
    }
    const [a, b] = [key(way[0]), key(way[way.length - 1])];
    // Two coasts that part or meet in one point: which goes on with which would be a guess.
    if (from.has(a) || into.has(b)) return null;
    from.set(a, way);
    into.add(b);
  }
  const out: Line[] = [];
  const take = (start: Line) => {
    const line = [...start];
    from.delete(key(start[0]));
    for (let next = from.get(key(line[line.length - 1])); next; next = from.get(key(line[line.length - 1]))) {
      from.delete(key(next[0]));
      line.push(...next.slice(1));
    }
    out.push(line);
  };
  for (const way of [...from.values()]) if (!into.has(key(way[0]))) take(way);
  for (const way of [...from.values()]) if (from.has(key(way[0]))) take(way);
  return [...rings, ...out];
}

export type Sea = { rings: Line[] } | { why: string };

/**
 * The sea in the box, from coastline ways, which have the land on their left and the water on their right. A coast
 * that crosses the box is closed along the border: from where it leaves, with the clock, to where the next one
 * enters. Islands and enclosed seas are added as rings of their own (even-odd). When the coast stops inside the
 * box, or its parts contradict one another, there is no sea but a reason: half a sea on the wrong side of a
 * street is worse than none. No rings: the coast does not touch the box.
 */
export function seaOf(ways: readonly Line[], box: Box): Sea {
  const [w, s, e, n] = box;
  const [wide, tall] = [e - w, n - s];
  const lines = coasts(ways);
  if (!lines) return { why: "its ways meet in a way that does not tell water from land" };
  /** Place on the border, with the clock from the north-west corner, 0 to 4; null inside. */
  const onBorder = ([x, y]: ScenePoint): number | null =>
    y === n ? (x - w) / wide : x === e ? 1 + (n - y) / tall : y === s ? 2 + (e - x) / wide : x === w ? 3 + (y - s) / tall : null;
  const corners: ScenePoint[] = [[w, n], [e, n], [e, s], [w, s]];
  const isIn = ([x, y]: ScenePoint) => x > w && x < e && y > s && y < n;

  const loops: Line[] = [];
  const pieces: { line: Line; enter: number; leave: number }[] = [];
  for (let line of lines) {
    if (closed(line)) {
      const out = line.findIndex((p) => !isIn(p));
      if (out < 0) {
        loops.push(line);
        continue;
      }
      line = [...line.slice(out), ...line.slice(1, out + 1)];
    }
    for (const piece of cutLine(line, box)) {
      const [enter, leave] = [onBorder(piece[0]), onBorder(piece[piece.length - 1])];
      if (enter === null || leave === null) return { why: "it stops in the middle of the window" };
      // A coast that only runs along the border cuts nothing off.
      if (piece.some(isIn) || Math.floor(enter) !== Math.floor(leave)) pieces.push({ line: piece, enter, leave });
    }
  }

  const rings: Line[] = [];
  const events = [...pieces.map((p) => ({ at: p.enter, piece: p, enters: true })), ...pieces.map((p) => ({ at: p.leave, piece: p, enters: false }))].sort((a, b) => a.at - b.at);
  for (let i = 0; i < events.length; i++) {
    const next = events[(i + 1) % events.length];
    if (next.enters === events[i].enters || (events.length > 1 && next.at === events[i].at)) return { why: "its parts contradict one another" };
  }
  const left = new Set(pieces);
  for (const first of pieces) {
    if (!left.has(first)) continue;
    const ring: Line = [];
    for (let piece = first; ; ) {
      left.delete(piece);
      ring.push(...piece.line);
      const next = events[(events.findIndex((v) => v.piece === piece && !v.enters) + 1) % events.length];
      const to = next.at > piece.leave ? next.at : next.at + 4;
      for (let c = Math.floor(piece.leave) + 1; c < to; c++) ring.push(corners[c % 4]);
      piece = next.piece;
      if (piece === first) break;
      if (!left.has(piece)) return { why: "its parts contradict one another" };
    }
    const tight = ring.map(tidy).filter((p, i, all) => i === 0 || !same(p, all[i - 1]));
    if (!same(tight[0], tight[tight.length - 1])) tight.push(tight[0]);
    rings.push(tight);
  }

  // From the largest: what lies around each loop must be what the loop says it is.
  loops.sort((a, b) => Math.abs(area2(b)) - Math.abs(area2(a)));
  // Without a crossing coast the outermost loop tells what the rest of the box is.
  if (!rings.length && loops.length && area2(loops[0]) > 0) rings.push([[w, n], [e, n], [e, s], [w, s], [w, n]]);
  for (const loop of loops) {
    const p = pointInside(loop);
    if (!p) continue;
    const island = area2(loop) > 0;
    if (within(p, rings) !== island) return { why: "its parts contradict one another" };
    rings.push(loop);
  }
  return { rings };
}
