// Buildings that the map tells in parts (building:part): which outline a part belongs to, whether the parts are all of
// it, and pointed and round roofs as stacks of thin parts, because the engine draws nothing but upright walls and flat
// roofs. The fields are described in apps/drop/CELL3.md.

import type { ScenePoint } from "@/lib/liveWorld/scene";
import { buildingHeight } from "@/lib/liveWorld/sceneSource";
import { round7 } from "./grid";
import { area2, pointInside, within, type Line } from "./rings";

type Tags = Record<string, string>;
/** Heights in metres above the ground at the building. Without `heightM` as high as the building, without `fromM` from the ground up. */
export interface ScenePart {
  rings: Line[]; heightM?: number; fromM?: number;
  /** Only where the height is worked out from the storeys. */
  heightSource?: "levels";
}
/** The outlines of one mapped part. */
export interface MappedPart { id: string; rings: Line[]; tags: Tags }
export interface Outline { rings: Line[]; heightM: number | null }

const M_PER_DEG = 111_320;
/** What the engine takes: a part ends below 1,000 m, has 0.1 m between its edges and stays within 20 m of the box round its outline. */
const LIMITS = { topM: 1_000, thickM: 0.1, beyondM: 20 };
/** Share of an outline that must lie under parts before they stand for all of it. The rest is slits between outlines drawn by hand. */
const COVER = 0.95;
/** Points asked along the longer side of an outline. */
const ACROSS = 24;

const cm = (x: number) => Math.round(x * 100) / 100;
const metresOf = (value: string | undefined) => buildingHeight({ height: value }).heightM;
const storeysOf = (value: string | undefined) => buildingHeight({ "building:levels": value }).heightM;

type Reach = [w: number, s: number, e: number, n: number];
const reachOf = (ring: Line): Reach => ring.reduce<Reach>(([w, s, e, n], [x, y]) => [Math.min(w, x), Math.min(s, y), Math.max(e, x), Math.max(n, y)], [Infinity, Infinity, -Infinity, -Infinity]);

/** Lower edge, eaves and top as mapped. `null`: nothing that can be drawn. */
export interface Edges { from: number; top: number | null; source?: "levels" }
export function edgesOf(t: Tags): Edges | null {
  const { heightM, heightSource } = buildingHeight(t);
  // The height goes to the top of the roof; storeys end where the roof begins.
  const top = heightM !== null && heightSource === "levels" ? heightM + (roofOf(t) ?? 0) : heightM;
  const from = metresOf(t.min_height) ?? storeysOf(t["building:min_level"]) ?? 0;
  if (top === null) return from ? null : { from, top };
  if (top >= LIMITS.topM || top - from < LIMITS.thickM) return null;
  return { from: cm(from), top: cm(top), ...(heightSource === "levels" ? { source: "levels" as const } : {}) };
}
const roofOf = (t: Tags) => metresOf(t["roof:height"]) ?? storeysOf(t["roof:levels"]);

/** For each part its building: the smallest outline round a point of it. One much smaller than the part only stands under or beside it. */
export function homesOf(parts: readonly MappedPart[], outlines: readonly Outline[]): (number | null)[] {
  const known = outlines.map(({ rings }) => ({ reach: reachOf(rings[0]), size: Math.abs(area2(rings[0])) }));
  return parts.map(({ rings }) => {
    const p = pointInside(rings[0]);
    if (!p) return null;
    const [size, own] = [Math.abs(area2(rings[0])), reachOf(rings[0])];
    const dy = LIMITS.beyondM / M_PER_DEG;
    const dx = dy / Math.cos((p[1] * Math.PI) / 180);
    let best: number | null = null;
    known.forEach(({ reach: [w, s, e, n], size: all }, k) => {
      if (p[0] < w || p[0] > e || p[1] < s || p[1] > n || all < size / 2 || (best !== null && known[best].size <= all)) return;
      if (own[0] < w - dx || own[1] < s - dy || own[2] > e + dx || own[3] > n + dy) return;
      if (within(p, outlines[k].rings)) best = k;
    });
    return best;
  });
}

/** Do the parts lie over the whole outline? Asked on a lattice, because parts lie over each other and their areas say nothing. */
export function covers(outline: readonly Line[], parts: readonly (readonly Line[])[]): boolean {
  const [w, s, e, n] = reachOf(outline[0]);
  const k = Math.cos((s * Math.PI) / 180);
  const step = Math.max((e - w) * k, n - s) / ACROSS;
  const boxes = parts.map((rings) => reachOf(rings[0]));
  let [all, under] = [0, 0];
  for (let y = s + step / 2; y < n; y += step) {
    for (let x = w + step / k / 2; x < e; x += step / k) {
      if (!within([x, y], outline)) continue;
      all++;
      if (parts.some((rings, i) => x >= boxes[i][0] && x <= boxes[i][2] && y >= boxes[i][1] && y <= boxes[i][3] && within([x, y], rings))) under++;
    }
  }
  return all > 0 && under >= all * COVER;
}

// ------------------------------------------------------------------------------------- roofs in steps

/** Half the width of a roof at a share of its height, against half the width at its foot. `round` is a barrel and not here. */
const PROFILES: Record<string, (up: number) => number> = {
  pyramidal: (up) => 1 - up,
  cone: (up) => 1 - up,
  dome: (up) => Math.sqrt(1 - up * up),
  onion: (up) => {
    const at = [[0, 0.8], [0.2, 1], [0.4, 0.9], [0.6, 0.5], [0.75, 0.22], [1, 0]];
    const i = at.findIndex(([u]) => u >= up);
    if (i < 1) return at[0][1];
    const [[a, p], [b, q]] = [at[i - 1], at[i]];
    return p + ((up - a) / (b - a)) * (q - p);
  },
};
/**
 * Up to a metre each: the page draws no window in the last metre below the top of a wall, so such a step stays blank.
 * A roof of more than 24 m has thicker ones.
 */
const STEP_M = 1;
const MOST_STEPS = 24;
/** Steps in one cell. The highest roofs come first; what is left stays flat. */
export const CELL_STEPS = 800;
/** The tip is this wide from its middle, and corners closer than this are one: the engine's low wall round a roof needs the room. */
const TIP_M = 0.4;
const NEAR_M = 0.15;
/** Share of its hull that an outline must fill to be drawn smaller about its middle. */
const ROUND = 0.9;

function hullArea(points: readonly ScenePoint[]): number {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (from: ScenePoint[]) => {
    const out: ScenePoint[] = [];
    for (const p of from) {
      while (out.length > 1 && (out.at(-1)![0] - out.at(-2)![0]) * (p[1] - out.at(-2)![1]) - (out.at(-1)![1] - out.at(-2)![1]) * (p[0] - out.at(-2)![0]) <= 0) out.pop();
      out.push(p);
    }
    return out.slice(0, -1);
  };
  const hull = [...half(sorted), ...half(sorted.reverse())];
  return hull.length < 3 ? 0 : Math.abs(area2([...hull, hull[0]])) / 2;
}

/** A pointed or round roof: where it begins, and its steps. `guessed`: its height is not mapped. */
export interface Roof { eaves: number; steps: ScenePart[]; guessed: boolean }

/** The roof of something as a stack of steps, or null where it is flat, of a shape that is not drawn, or not mapped well enough. */
export function roofSteps(rings: readonly Line[], t: Tags, { from, top }: Edges): Roof | null {
  const profile = Object.hasOwn(PROFILES, t["roof:shape"] ?? "") ? PROFILES[t["roof:shape"]] : null;
  if (!profile || top === null || rings.length !== 1) return null;
  const [lon, lat] = rings[0][0];
  const k = M_PER_DEG * Math.cos((lat * Math.PI) / 180);
  const flat = rings[0].map(([x, y]): ScenePoint => [(x - lon) * k, (y - lat) * M_PER_DEG]);
  const twice = area2(flat);
  if (Math.abs(twice) / 2 < ROUND * hullArea(flat)) return null;
  const half = Math.sqrt(Math.abs(twice) / 2 / Math.PI);
  // A dome is as high as half its width when the map does not say; a spire can be anything, so it stays flat then.
  const mapped = roofOf(t);
  const high = Math.min(mapped ?? (t["roof:shape"] === "dome" || t["roof:shape"] === "onion" ? half : 0), top - from);
  if (high < 2 * LIMITS.thickM || half <= TIP_M) return null;
  let [cx, cy] = [0, 0];
  for (let i = 1; i < flat.length; i++) {
    const cross = flat[i - 1][0] * flat[i][1] - flat[i][0] * flat[i - 1][1];
    cx += ((flat[i - 1][0] + flat[i][0]) * cross) / (3 * twice);
    cy += ((flat[i - 1][1] + flat[i][1]) * cross) / (3 * twice);
  }
  const count = Math.min(MOST_STEPS, Math.max(2, Math.ceil(high / STEP_M - 1e-6)));
  const eaves = cm(top - high);
  const edge = (i: number) => (i === count ? top : cm(eaves + (high * i) / count));
  const steps: ScenePart[] = [];
  for (let i = 0; i < count; i++) {
    const scale = Math.max(profile((i + 0.5) / count), TIP_M / half);
    const ring: Line = [];
    for (const [x, y] of flat.slice(0, -1)) {
      const p: ScenePoint = [cx + (x - cx) * scale, cy + (y - cy) * scale];
      const near = (q: ScenePoint | undefined) => q !== undefined && Math.hypot(p[0] - q[0], p[1] - q[1]) < NEAR_M;
      if (!near(ring.at(-1)) && !(ring.length > 2 && near(ring[0]))) ring.push(p);
    }
    if (ring.length < 3) return null;
    const line = ring.map(([x, y]): ScenePoint => [round7(lon + x / k), round7(lat + y / M_PER_DEG)]);
    line.push(line[0]);
    steps.push({ rings: [line], heightM: edge(i + 1), ...(edge(i) > 0 ? { fromM: edge(i) } : {}) });
  }
  return { eaves, steps, guessed: mapped === null };
}

/** A part as the reply has it, with its roof in steps if there is one. */
export function drawPart(rings: Line[], { from, top, source }: Edges, roof: Roof | null): ScenePart[] {
  const told = source ? { heightSource: source } : {};
  const body = { rings, ...(from ? { fromM: from } : {}), ...told };
  if (!roof) return [top === null ? body : { ...body, heightM: top }];
  const steps = roof.steps.map((s) => ({ ...s, ...told }));
  return roof.eaves - from < LIMITS.thickM ? steps : [{ ...body, heightM: roof.eaves }, ...steps];
}
