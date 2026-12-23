// Heights for the squares of /api/world/block, in two stages, both read by group of 2 x 2 squares:
//   first  terrain tiles (terrarium PNG, zoom 14), worldwide, smoothed because they are coarser than the step
//   fine   USGS 3DEP, asked for in the square's own zone, so that every sample is one pixel of the reply
// The two readers take only the exact kind of file these services send and check every length first.

import { inflateSync } from "node:zlib";
import { TERRARIUM } from "@/lib/terrain/products";
import { terrariumHeight } from "@/lib/terrain/webmercator";
import { BLOCK_M, boxAround, fromUtm, GROUP, type Box, type GroupId } from "./grid";

export const TILE_ZOOM = 14;
export const TILE_PX = 256;
const GROUP_M = BLOCK_M * GROUP;
/** Lowest shore and highest summit on land, with room to spare; the tiles also hold the sea floor. */
const LOWEST_M = -12_000;
const HIGHEST_M = 9_000;
/** Nearer to zero than this, but not zero, is no height: the survey sends 1.18e-38 where it has none. */
const NOTHING_M = 1e-30;

/** Samples along a side of a square and of its group, metres between them, and what the numbers are. */
export const GROUND = {
  first: { n: 81, group: 161, stepM: 5, source: "aws-terrain-tiles", datum: "mixed, near mean sea level" },
  fine: { n: 201, group: 401, stepM: 2, source: "usgs-3dep", datum: "NAVD88" },
} as const;
export type GroundStage = keyof typeof GROUND;

/** `n` x `n` heights in metres over a group, south row first, both edges included; NaN where unknown. */
export interface HeightNet { n: number; z: Float32Array }

export interface BlockGround {
  status: "ready" | "partial" | "none";
  source: (typeof GROUND)[GroundStage]["source"];
  datum: string;
  n: number;
  stepM: number;
  baseM: number | null;
  cm: (number | null)[] | null;
}

export class GroundError extends Error {}

/** Where 3DEP can have a survey: the states, Puerto Rico and the Virgin Islands, Guam and the Marianas, American Samoa. */
const SURVEYED: Box[] = [
  [-125, 24, -66, 50], [-180, 51, -129, 72], [172, 51, 180, 54], [-161, 18.5, -154, 23], [-68, 17.5, -64.4, 18.7], [144.4, 13, 146.3, 20.7], [-171.3, -14.7, -168, -11],
];
export function surveyed([w, s, e, n]: Box): boolean {
  return SURVEYED.some(([w0, s0, e0, n0]) => w >= w0 && s >= s0 && e <= e0 && n <= n0 && w <= e);
}
const datumAt = ([w, s]: Box) => (s < 24 && !(w > -98 && w < -79) ? "local vertical datum of the islands" : GROUND.fine.datum);

// ------------------------------------------------------------------------------------ terrain tiles

/** A 256 px, 8 bit RGB(A) terrarium PNG as heights, north row first. */
export function decodeHeightPng(file: Uint8Array): Float32Array {
  const bad = () => new GroundError("The terrain tile is not a readable picture.");
  const v = new DataView(file.buffer, file.byteOffset, file.byteLength);
  if (file.length < 45 || v.getUint32(0) !== 0x89504e47 || v.getUint32(12) !== 0x49484452) throw bad();
  const channels = file[25] === 2 ? 3 : file[25] === 6 ? 4 : 0;
  if (v.getUint32(16) !== TILE_PX || v.getUint32(20) !== TILE_PX || file[24] !== 8 || !channels || file[28] !== 0) throw bad();
  const parts: Uint8Array[] = [];
  for (let at = 8; at + 12 <= file.length; ) {
    const size = v.getUint32(at);
    if (at + 12 + size > file.length) throw bad();
    if (v.getUint32(at + 4) === 0x49444154) parts.push(file.subarray(at + 8, at + 8 + size));
    at += 12 + size;
  }
  const row = TILE_PX * channels;
  const length = (row + 1) * TILE_PX;
  let d: Buffer;
  try {
    d = inflateSync(Buffer.concat(parts), { maxOutputLength: length });
  } catch {
    throw bad();
  }
  if (d.length !== length) throw bad();
  const out = new Float32Array(TILE_PX * TILE_PX);
  for (let y = 0; y < TILE_PX; y++) {
    const start = y * (row + 1) + 1;
    const filter = d[start - 1];
    if (filter > 4) throw bad();
    for (let i = 0; i < row; i++) {
      const p = start + i;
      const a = i >= channels ? d[p - channels] : 0;
      const b = y ? d[p - row - 1] : 0;
      const c = y && i >= channels ? d[p - row - 1 - channels] : 0;
      let add = 0;
      if (filter === 1) add = a;
      else if (filter === 2) add = b;
      else if (filter === 3) add = (a + b) >> 1;
      else if (filter === 4) {
        const [da, db, dc] = [Math.abs(b - c), Math.abs(a - c), Math.abs(a + b - 2 * c)];
        add = da <= db && da <= dc ? a : db <= dc ? b : c;
      }
      d[p] = (d[p] + add) & 255;
    }
    for (let x = 0; x < TILE_PX; x++) {
      const p = start + x * channels;
      out[y * TILE_PX + x] = terrariumHeight(d[p], d[p + 1], d[p + 2]);
    }
  }
  return out;
}

/** No land lies this deep: the lowest shore is at -430 m. */
const DEEP_M = -450;

/**
 * Takes broken heights out of a terrain tile, in place. The public tiles hold values such as 17,470 m in
 * Seattle or -9,056 m at Cape Town, alone or in patches, mostly along the shore: needles and pits in a city.
 * A height is broken when
 *   no land can have it, or
 *   it lies below -20 m with a wall of more than 40 m beside it (the sea floor is never seen, a pit is), or
 *   it stands out from its neighbours, above or below, by more than 30 m and is nearly alone at its height.
 * A real cliff has ground above it and below it, so it stays. A broken height takes the middle one of the
 * sound heights beside it, from the rim of a patch inwards. The answer depends on the tile alone, so squares
 * that share a tile still meet.
 */
export function mendTile(z: Float32Array): void {
  const N = TILE_PX;
  const wild = (h: number) => !(h >= DEEP_M && h < HIGHEST_M);
  const around = (k: number, r: number): number[] => {
    const [i, j] = [k % N, Math.floor(k / N)];
    const list: number[] = [];
    for (let y = Math.max(0, j - r); y <= Math.min(N - 1, j + r); y++) for (let x = Math.max(0, i - r); x <= Math.min(N - 1, i + r); x++) if (y !== j || x !== i) list.push(y * N + x);
    return list;
  };
  const isBroken = (k: number) => {
    const h = z[k];
    if (wild(h)) return true;
    const x = k % N;
    let [up, down] = [0, 0];
    for (const q of [x > 0 ? k - 1 : k, x < N - 1 ? k + 1 : k, k >= N ? k - N : k, k < z.length - N ? k + N : k]) {
      if (wild(z[q])) continue;
      up = Math.max(up, z[q] - h);
      down = Math.max(down, h - z[q]);
    }
    if (h < -20 && up > 40) return true;
    if (up <= 40 && down <= 40) return false;
    const beside = around(k, 1).filter((q) => !wild(z[q]));
    const few = beside.length >> 2;
    if (beside.filter((q) => z[q] - h < 30).length > few && beside.filter((q) => h - z[q] < 30).length > few) return false;
    return around(k, 2).filter((q) => Math.abs(z[q] - h) < 30).length < 4;
  };
  // Mending the rim of a pit lays bare the next ring of it; 24 rings are a pit of some 400 m.
  for (let pass = 0, look: Iterable<number> = z.keys(); pass < 24; pass++) {
    let bad = [...new Set(look)].filter(isBroken);
    if (!bad.length) return;
    const all = bad;
    const broken = new Uint8Array(z.length);
    for (const k of bad) broken[k] = 1;
    // Four rounds close every small patch; what no land can have and is still there is the sea floor.
    for (let round = 0; round < 4 && bad.length; round++) {
      const mended: [number, number][] = [];
      bad = bad.filter((k) => {
        const sound = around(k, 2).filter((q) => !broken[q]).map((q) => z[q]).sort((a, b) => a - b);
        if (sound.length) mended.push([k, sound[sound.length >> 1]]);
        return !sound.length;
      });
      for (const [k, h] of mended) { z[k] = h; broken[k] = 0; }
    }
    for (const k of bad) z[k] = DEEP_M;
    look = all.length > 20_000 ? [] : all.flatMap((k) => [k, ...around(k, 1)]);
  }
}

/** Web map pixel (fractional, at TILE_ZOOM) of a point. */
function pixel(lon: number, lat: number): [number, number] {
  const size = TILE_PX * 2 ** TILE_ZOOM;
  const m = Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI;
  return [((lon + 180) / 360) * size, ((1 - m) / 2) * size];
}

type Tile = [z: number, x: number, y: number];
export const tileUrl = ([z, x, y]: Tile) => TERRARIUM.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y));

/** The tiles a group needs, the two pixels of smoothing around it included. */
export function tilesFor(g: GroupId): Tile[] {
  const [w, s, e, n] = boxAround(g.epsg, g.gx * GROUP_M, g.gy * GROUP_M, GROUP_M);
  const [x0, y0] = pixel(w, n);
  const [x1, y1] = pixel(e < w ? e + 360 : e, s);
  const count = 2 ** TILE_ZOOM;
  const out: Tile[] = [];
  for (let y = Math.max(0, Math.floor((y0 - 2.5) / TILE_PX)); y <= Math.min(count - 1, Math.floor((y1 + 2.5) / TILE_PX)); y++) {
    for (let x = Math.floor((x0 - 2.5) / TILE_PX); x <= Math.floor((x1 + 2.5) / TILE_PX); x++) out.push([TILE_ZOOM, ((x % count) + count) % count, y]);
  }
  return out;
}

const spline = (t: number) => [(1 - t) ** 3 / 6, (3 * t ** 3 - 6 * t * t + 4) / 6, (-3 * t ** 3 + 3 * t * t + 3 * t + 1) / 6, t ** 3 / 6];

/** A patch of map pixels, row by row. */
export interface Patch { width: number; px: Float32Array }

/** Cubic B-spline over the 4 x 4 pixels around a point in pixel-middle coordinates: no steps where the pixels are. */
export function smoothAt({ width, px }: Patch, u: number, v: number): number {
  const [i, j] = [Math.floor(u), Math.floor(v)];
  const [kx, ky] = [spline(u - i), spline(v - j)];
  let h = 0;
  for (let y = 0; y < 4; y++) {
    const at = (j + y - 1) * width + i - 1;
    h += ky[y] * (kx[0] * px[at] + kx[1] * px[at + 1] + kx[2] * px[at + 2] + kx[3] * px[at + 3]);
  }
  return h;
}

/** Steps of the net on which the projection is computed exactly; between them it is straight to under a millimetre. */
const LATTICE = 20;

/** The first ground of a group from its decoded tiles, by "x,y". */
export function firstNet(g: GroupId, tiles: Map<string, Float32Array>): HeightNet {
  const { group: n, stepM } = GROUND.first;
  const world = TILE_PX * 2 ** TILE_ZOOM;
  const knots = (n - 1) / LATTICE + 1;
  const at: [number, number][] = [];
  for (let j = 0; j < knots; j++) {
    for (let i = 0; i < knots; i++) {
      const [lon, lat] = fromUtm(g.gx * GROUP_M + i * LATTICE * stepM, g.gy * GROUP_M + j * LATTICE * stepM, g.epsg);
      const [u, v] = pixel(lon, lat);
      // One side of the 180 degree line for all of them.
      at.push([u - 0.5 + (at.length ? world * Math.round((at[0][0] - u) / world) : 0), v - 0.5]);
    }
  }
  const [us, vs] = [at.map((p) => p[0]), at.map((p) => p[1])];
  const [left, top] = [Math.floor(Math.min(...us)) - 2, Math.floor(Math.min(...vs)) - 2];
  const [width, height] = [Math.ceil(Math.max(...us)) + 4 - left, Math.ceil(Math.max(...vs)) + 4 - top];
  const patch: Patch = { width, px: new Float32Array(width * height) };
  for (let y = 0; y < height; y++) {
    const row = Math.max(0, Math.min(world - 1, top + y));
    for (let x = 0; x < width; x++) {
      const col = (((left + x) % world) + world) % world;
      patch.px[y * width + x] = tiles.get(`${Math.floor(col / TILE_PX)},${Math.floor(row / TILE_PX)}`)?.[(row % TILE_PX) * TILE_PX + (col % TILE_PX)] ?? NaN;
    }
  }
  const z = new Float32Array(n * n);
  for (let j = 0; j < n; j++) {
    const kj = Math.min(knots - 2, Math.floor(j / LATTICE));
    const t = j / LATTICE - kj;
    for (let i = 0; i < n; i++) {
      const ki = Math.min(knots - 2, Math.floor(i / LATTICE));
      const s = i / LATTICE - ki;
      const [a, b, c, d] = [at[kj * knots + ki], at[kj * knots + ki + 1], at[(kj + 1) * knots + ki], at[(kj + 1) * knots + ki + 1]];
      const mix = (k: 0 | 1) => (a[k] * (1 - s) + b[k] * s) * (1 - t) + (c[k] * (1 - s) + d[k] * s) * t;
      z[j * n + i] = smoothAt(patch, mix(0) - left, mix(1) - top);
    }
  }
  if (z.every(Number.isNaN)) throw new GroundError("The terrain tiles do not cover this square.");
  return { n, z };
}

// -------------------------------------------------------------------------------------------- 3DEP

/** What to ask the elevation server for, so that pixel middles fall on the samples. `place` is the reply's outer corner. */
export function fineRequest(g: GroupId) {
  const { group: size, stepM } = GROUND.fine;
  const [x0, y0] = [g.gx * GROUP_M - stepM / 2, g.gy * GROUP_M - stepM / 2];
  const side = size * stepM;
  return {
    place: { x: x0, y: y0 + side, step: stepM },
    query: new URLSearchParams({
      bbox: [x0, y0, x0 + side, y0 + side].join(","), bboxSR: String(g.epsg), imageSR: String(g.epsg), size: `${size},${size}`,
      format: "tiff", pixelType: "F32", interpolation: "RSP_BilinearInterpolation", f: "image",
    }).toString(),
  };
}

/** Plain 32 bit little-endian heights, `n` x `n`, lying exactly at `place`; south row first, NaN for holes. */
export function decodeHeightTiff(file: ArrayBuffer, n: number, place: { x: number; y: number; step: number }): Float32Array {
  const bad = () => new GroundError("The elevation service did not send plain heights for this square.");
  if (file.byteLength < 14) throw bad();
  const v = new DataView(file);
  const inside = (at: number, size: number) => { if (at < 0 || at + size > file.byteLength) throw bad(); };
  if (v.getUint16(0) !== 0x4949 || v.getUint16(2, true) !== 42) throw bad();
  const dir = v.getUint32(4, true);
  inside(dir, 2);
  const entries = v.getUint16(dir, true);
  inside(dir + 2, entries * 12);
  if (entries > 64) throw bad();
  const tags = new Map<number, number[]>();
  let hole = NaN;
  const widths: Record<number, number> = { 2: 1, 3: 2, 4: 4, 12: 8 };
  for (let k = 0; k < entries; k++) {
    const p = dir + 2 + k * 12;
    const tag = v.getUint16(p, true);
    const type = v.getUint16(p + 2, true);
    const count = v.getUint32(p + 4, true);
    const width = widths[type];
    if (![256, 257, 258, 259, 277, 273, 278, 322, 323, 324, 339, 317, 33550, 33922, 34264, 42113].includes(tag)) continue;
    if (!width || count > 4096) throw bad();
    const at = width * count > 4 ? v.getUint32(p + 8, true) : p + 8;
    inside(at, width * count);
    if (tag === 42113) hole = Number(new TextDecoder().decode(new Uint8Array(file, at, count)).replace(/\0.*$/, ""));
    else if (type !== 2) tags.set(tag, Array.from({ length: count }, (_, i) => (type === 3 ? v.getUint16(at + 2 * i, true) : type === 4 ? v.getUint32(at + 4 * i, true) : v.getFloat64(at + 8 * i, true))));
  }
  const one = (tag: number, other?: number) => tags.get(tag)?.[0] ?? other;
  if (one(256) !== n || one(257) !== n || one(258) !== 32 || one(259, 1) !== 1 || one(277, 1) !== 1 || one(339) !== 3 || one(317, 1) !== 1 || tags.has(34264)) throw bad();
  const tie = tags.get(33922);
  const scale = tags.get(33550);
  const near = (a: number, b: number) => Math.abs(a - b) < 0.01;
  if (tie?.length !== 6 || tie[0] !== 0 || tie[1] !== 0 || !near(tie[3], place.x) || !near(tie[4], place.y) || !scale || Math.abs(scale[0] - place.step) > 1e-6 || Math.abs(scale[1] - place.step) > 1e-6) throw bad();
  const tiled = tags.has(324);
  const [tw, th] = tiled ? [one(322, 0)!, one(323, 0)!] : [n, Math.min(n, one(278, n)!)];
  const offsets = tags.get(tiled ? 324 : 273);
  if (tw < 1 || th < 1 || tw > 4096 || th > 4096) throw bad();
  const across = Math.ceil(n / tw);
  if (offsets?.length !== across * Math.ceil(n / th)) throw bad();
  hole = Math.fround(hole);
  const out = new Float32Array(n * n).fill(NaN);
  offsets.forEach((start, k) => {
    // A tile without data, open sea for one, is left out of the file and has offset 0.
    if (start === 0) return;
    const left = (k % across) * tw;
    const top = Math.floor(k / across) * th;
    const rows = Math.min(th, n - top);
    inside(start, (tiled ? th : rows) * tw * 4);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < tw && left + c < n; c++) {
        const h = v.getFloat32(start + (r * tw + c) * 4, true);
        out[(n - 1 - top - r) * n + left + c] = h > LOWEST_M && h < HIGHEST_M && h !== hole && !(h !== 0 && Math.abs(h) < NOTHING_M) ? h : NaN;
      }
    }
  });
  return out;
}

// ------------------------------------------------------------------------------------------ squares

/** Nothing is surveyed here; not a failure. */
export function noGround(stage: GroundStage): BlockGround {
  const { n, stepM, source, datum } = GROUND[stage];
  return { status: "none", source, datum, n, stepM, baseM: null, cm: null };
}

/** One square out of its group (`qx`, `qy` 0 or 1, from the south-west), in whole centimetres. */
export function cutGround(net: HeightNet, stage: GroundStage, qx: number, qy: number, box?: Box): BlockGround {
  const { n, stepM, source, datum } = GROUND[stage];
  let low = Infinity;
  let holes = 0;
  const at = (i: number, j: number) => net.z[(qy * (n - 1) + j) * net.n + qx * (n - 1) + i];
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const h = at(i, j);
      if (Number.isNaN(h)) holes++;
      else if (h < low) low = h;
    }
  }
  if (holes === n * n) return noGround(stage);
  // A whole decimetre, so that neighbours with different bases still agree on their shared edge.
  const base = Math.floor(low * 10);
  const cm: (number | null)[] = new Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) cm[j * n + i] = Number.isNaN(at(i, j)) ? null : Math.round(at(i, j) * 100) - base * 10;
  return { status: holes ? "partial" : "ready", source, datum: stage === "fine" && box ? datumAt(box) : datum, n, stepM, baseM: base / 10, cm };
}
