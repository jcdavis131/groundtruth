// Heights for /api/world/cell, anywhere on Earth, from the public terrain tiles (terrarium PNG, zoom 14).
// The tiles are read with care (every length checked, broken heights mended), sampled on a lattice that all cells
// of a row share, and freed from the false hills that dense building leaves in heights measured from above.
// Every step looks only at lattice points near the sample, by their place on Earth and not in the cell, and the
// lattice reaches far enough past the cell; so two neighbours compute the same height for the same point.

import { inflateSync } from "node:zlib";
import { TERRARIUM } from "@/lib/terrain/products";
import { terrariumHeight } from "@/lib/terrain/webmercator";
import { round7, ROW_DEG, stepOf, type Box, type CellId } from "./grid";

export const TILE_ZOOM = 14;
export const TILE_PX = 256;
/** Highest summit, with room to spare. */
const HIGHEST_M = 9_000;

/** Steps across a cell, samples past its edge on each side, and samples along a side in all. */
const STEPS = 100;
const MARGIN = 8;
export const GRID_N = STEPS + 1 + 2 * MARGIN;

export class GroundError extends Error {}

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
 * sound heights beside it, from the rim of a patch inwards. The answer depends on the tile alone, so cells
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

export type Tile = [z: number, x: number, y: number];
export const tileUrl = ([z, x, y]: Tile) => TERRARIUM.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y));
export const tileKey = (t: Tile) => t.join("/");

/** `sources`: the surveys a tile was made from, best first, as the tiles' own header names them. */
export interface TileHeights { z: Float32Array; sources: string }

/**
 * The 5 m survey of the far north counts from the ellipsoid, not from the sea: Reykjavik's harbour lies at 66 m in
 * it, with a cliff where the next survey begins. Such a tile is not used; a coarser zoom without that survey is.
 */
export const wrongDatum = (t: TileHeights) => /\bpgdc_/.test(t.sources);
/** Surveys from space or of the treetops and roofs. The national ones have the buildings taken out already. */
const fromAbove = (t: TileHeights) => !t.sources || /^(srtm|eudem|gmted|etopo1|pgdc_)/.test(t.sources);
/** Zooms to fall back to, the finer first. */
export const COARSE_ZOOMS = [10, 9] as const;

const world = (zoom: number) => TILE_PX * 2 ** zoom;
/** East of the 180 degree line the pictures go on with the first column. */
const round = (x: number, most: number) => ((x % most) + most) % most;
/** Web map pixel (fractional) of a longitude and of a latitude. */
const pixelX = (lon: number, zoom: number) => ((lon + 180) / 360) * world(zoom);
const pixelY = (lat: number, zoom: number) => ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * world(zoom);

function tilesOver(zoom: number, x0: number, y0: number, x1: number, y1: number): Tile[] {
  const out: Tile[] = [];
  const last = 2 ** zoom - 1;
  for (let y = Math.max(0, Math.floor(y0 / TILE_PX)); y <= Math.min(last, Math.floor(y1 / TILE_PX)); y++) {
    for (let x = Math.floor(x0 / TILE_PX); x <= Math.floor(x1 / TILE_PX); x++) out.push([zoom, round(x, last + 1), y]);
  }
  return out;
}

const spline = (t: number) => [(1 - t) ** 3 / 6, (3 * t ** 3 - 6 * t * t + 4) / 6, (-3 * t ** 3 + 3 * t * t + 3 * t + 1) / 6, t ** 3 / 6];

/** Cubic B-spline over the 4 x 4 pixels around a point: no steps where the pixels are. `u`, `v`: pixel middles at whole numbers. */
export function smoothAt(px: (col: number, row: number) => number, u: number, v: number): number {
  const [i, j] = [Math.floor(u), Math.floor(v)];
  const [kx, ky] = [spline(u - i), spline(v - j)];
  let h = 0;
  for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) h += ky[y] * kx[x] * px(i + x - 1, j + y - 1);
  return h;
}

// -------------------------------------------------------------------------------------- the lattice

// Lengths in steps of the lattice, about 10 m each.
/** Half the width of what is taken for building on flat land, and on a hillside. */
const OPEN_FLAT = 12;
const OPEN_HILL = 4;
/** A hill is where the bare land rises by this many metres within RELIEF steps to either side: none yet, and fully. */
const RELIEF = 20;
const HILL_M = [15, 30] as const;
const SMOOTH = 5;
const SMOOTH_REACH = 3 * SMOOTH;
const REACH = 2 * OPEN_FLAT + RELIEF + 2 * SMOOTH_REACH;
const NET_N = GRID_N + 2 * REACH;

/** West and south end of the lattice needed for a cell, counted in steps from the equator and Greenwich. */
const corner = ({ cx, cy }: CellId): [number, number] => [cx * STEPS - MARGIN - REACH, cy * STEPS - MARGIN - REACH];
// The step first, then the count: the same number for the same point, whichever cell asks.
const lonAt = (i: number, cy: number) => (i * stepOf(cy)) / STEPS;
const latAt = (j: number) => (j * ROW_DEG) / STEPS;

/** The tiles a cell needs, everything that has a say in its heights included. */
export function tilesFor(c: CellId): Tile[] {
  const [i0, j0] = corner(c);
  const z = TILE_ZOOM;
  return tilesOver(z, pixelX(lonAt(i0, c.cy), z) - 2.5, pixelY(latAt(j0 + NET_N - 1), z) - 2.5, pixelX(lonAt(i0 + NET_N - 1, c.cy), z) + 2.5, pixelY(latAt(j0), z) + 2.5);
}

/** The coarser tiles that stand in for zoom 14 ones. */
export function coarseTilesFor(tiles: Tile[], zoom: number): Tile[] {
  const share = TILE_PX / 2 ** (TILE_ZOOM - zoom);
  const all = tiles.flatMap(([, x, y]) => tilesOver(zoom, x * share - 2, y * share - 2, (x + 1) * share + 2, (y + 1) * share + 2));
  return [...new Map(all.map((t) => [tileKey(t), t])).values()];
}

type Net = Float64Array<ArrayBuffer>;

/** The least (`sign` 1) or greatest (-1) height within `r` steps, east-west and then north-south. */
function extreme(z: Net, r: number, sign: 1 | -1): Net {
  let from = z;
  // Places that can still be the least of a window to come, their heights rising: each place goes in and out once.
  const line = new Int32Array(NET_N);
  for (const [stride, next] of [[1, NET_N], [NET_N, 1]]) {
    const out = new Float64Array(z.length);
    for (let n = 0; n < NET_N; n++) {
      const start = n * next;
      let [head, tail] = [0, 0];
      for (let q = 0; q < NET_N + r; q++) {
        if (q < NET_N) {
          const h = sign * from[start + q * stride];
          while (tail > head && sign * from[start + line[tail - 1] * stride] >= h) tail--;
          line[tail++] = q;
        }
        const at = q - r;
        if (at < 0) continue;
        if (line[head] < at - r) head++;
        out[start + at * stride] = from[start + line[head] * stride];
      }
    }
    from = out;
  }
  return from;
}
/** Takes off everything narrower than 2 r + 1 steps that stands above its surroundings. A slope stays as it is. */
const opened = (z: Net, r: number) => extreme(extreme(z, r, 1), r, -1);

const BELL = Array.from({ length: 2 * SMOOTH_REACH + 1 }, (_, i) => Math.exp(-(((i - SMOOTH_REACH) / SMOOTH) ** 2) / 2));
const BELL_SUM = BELL.reduce((a, b) => a + b);
function smoothed(z: Net): Net {
  let from = z;
  /** One row or column, its ends drawn out. */
  const line = new Float64Array(NET_N + 2 * SMOOTH_REACH);
  for (const [stride, next] of [[1, NET_N], [NET_N, 1]]) {
    const out = new Float64Array(z.length);
    for (let n = 0; n < NET_N; n++) {
      const start = n * next;
      for (let q = 0; q < line.length; q++) line[q] = from[start + Math.max(0, Math.min(NET_N - 1, q - SMOOTH_REACH)) * stride];
      for (let at = 0; at < NET_N; at++) {
        let sum = 0;
        for (let q = 0; q < BELL.length; q++) sum += BELL[q] * line[at + q];
        out[start + at * stride] = sum / BELL_SUM;
      }
    }
    from = out;
  }
  return from;
}

/**
 * The land under a dense town. Heights from space show roofs and streets as one bumpy cover, some 5 to 20 m up.
 * What is narrower than about 250 m and stands above its surroundings is taken off, then the rest is smoothed.
 * That would also cut the top off a real hill; so where the land that is left still climbs, only what is narrower
 * than some 90 m goes.
 */
function withoutBuildings(z: Net): Net {
  const flat = opened(z, OPEN_FLAT);
  const land = smoothed(flat);
  const [top, foot] = [extreme(land, RELIEF, -1), extreme(land, RELIEF, 1)];
  const hill = opened(z, OPEN_HILL);
  return smoothed(flat.map((h, k) => {
    const t = Math.max(0, Math.min(1, (top[k] - foot[k] - HILL_M[0]) / (HILL_M[1] - HILL_M[0])));
    return h + (hill[k] - h) * t * t * (3 - 2 * t);
  }));
}

export interface CellGround { width: number; height: number; bbox: Box; elevationsM: number[] }

/** The heights of a cell from its tiles, by tileKey. */
export function groundOf(c: CellId, tiles: ReadonlyMap<string, TileHeights>, clean = true): CellGround {
  const all = tilesFor(c);
  const good = new Map<number, TileHeights>();
  const place = (x: number, y: number) => y * 2 ** TILE_ZOOM + x;
  for (const t of all) {
    const tile = tiles.get(tileKey(t));
    if (!tile) throw new GroundError("A terrain tile of this cell is missing.");
    if (!wrongDatum(tile)) good.set(place(t[1], t[2]), tile);
  }
  const coarse = good.size === all.length ? undefined : COARSE_ZOOMS.find((zoom) => tiles.has(tileKey(coarseTilesFor(all.filter(([, x, y]) => !good.has(place(x, y))), zoom)[0])));
  if (good.size < all.length && !coarse) throw new GroundError("The terrain tiles of this cell do not count from the sea.");
  const coarsePixel = (column: number, row: number) => {
    const col = round(column, world(coarse!));
    const h = tiles.get(tileKey([coarse!, Math.floor(col / TILE_PX), Math.floor(row / TILE_PX)]))?.z[(row % TILE_PX) * TILE_PX + (col % TILE_PX)] ?? NaN;
    return Math.max(DEEP_M, h);
  };
  const shrink = 2 ** (TILE_ZOOM - (coarse ?? TILE_ZOOM));
  const made = new Map<number, number>();
  let [last, lastTile]: [number, TileHeights | undefined] = [-1, undefined];
  const tileAt = (col: number, row: number) => {
    const k = place(Math.floor(col / TILE_PX), Math.floor(row / TILE_PX));
    if (k !== last) [last, lastTile] = [k, good.get(k)];
    return lastTile;
  };
  const pixel = (column: number, row: number) => {
    const col = round(column, world(TILE_ZOOM));
    const tile = tileAt(col, row);
    if (tile) return tile.z[(row % TILE_PX) * TILE_PX + (col % TILE_PX)];
    const key = row * world(TILE_ZOOM) + col;
    let h = made.get(key);
    if (h === undefined) made.set(key, (h = smoothAt(coarsePixel, (col + 0.5) / shrink - 0.5, (row + 0.5) / shrink - 0.5)));
    return h;
  };

  const [i0, j0] = corner(c);
  const us = Array.from({ length: NET_N }, (_, i) => pixelX(lonAt(i0 + i, c.cy), TILE_ZOOM) - 0.5);
  const vs = Array.from({ length: NET_N }, (_, j) => pixelY(latAt(j0 + j), TILE_ZOOM) - 0.5);
  const net: Net = new Float64Array(NET_N * NET_N);
  /** 1 where the survey has no buildings in it. */
  const bare: Net = new Float64Array(NET_N * NET_N);
  const above = new Map([...good.values()].map((t) => [t, fromAbove(t)]));
  // smoothAt for every point, with the weights of a row and of a column worked out once.
  const kxs = us.map((u) => spline(u - Math.floor(u)));
  vs.forEach((v, j) => {
    const [ky, top] = [spline(v - Math.floor(v)), Math.floor(v) - 1];
    us.forEach((u, i) => {
      const [kx, left] = [kxs[i], Math.floor(u) - 1];
      let h = 0;
      for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) h += ky[y] * kx[x] * pixel(left + x, top + y);
      net[j * NET_N + i] = h;
      const tile = tileAt(round(Math.floor(u + 0.5), world(TILE_ZOOM)), Math.floor(v + 0.5));
      bare[j * NET_N + i] = tile && !above.get(tile) ? 1 : 0;
    });
  });
  if (net.some(Number.isNaN)) throw new GroundError("The terrain tiles do not cover this cell.");

  let land = net;
  if (clean && bare.some((b) => !b)) {
    const [low, share] = [withoutBuildings(net), smoothed(bare)];
    land = net.map((h, k) => h * share[k] + low[k] * (1 - share[k]));
  }
  const elevationsM: number[] = [];
  for (let row = 0; row < GRID_N; row++) {
    for (let i = 0; i < GRID_N; i++) elevationsM.push(Math.round(land[(REACH + GRID_N - 1 - row) * NET_N + REACH + i] * 100) / 100 + 0);
  }
  const [w, s] = [lonAt(i0 + REACH, c.cy), latAt(j0 + REACH)];
  return { width: GRID_N, height: GRID_N, bbox: [round7(w), round7(s), round7(lonAt(i0 + REACH + GRID_N - 1, c.cy)), round7(latAt(j0 + REACH + GRID_N - 1))], elevationsM };
}
