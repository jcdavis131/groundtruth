import { describe, expect, it } from "vitest";
import { encode, png } from "./__tests__/files";
import { parseCellRequest, stepOf, type CellId } from "./grid";
import { coarseTilesFor, decodeHeightPng, GRID_N, groundOf, mendTile, smoothAt, tileKey, tilesFor, wrongDatum, type Tile, type TileHeights } from "./ground";

describe("decodeHeightPng", () => {
  it("undoes all five row filters", () => {
    const h = (x: number, y: number) => 100 + x * 0.25 - y * 0.5;
    const z = decodeHeightPng(png(256, (x, y) => encode(h(x, y))));
    for (const [x, y] of [[0, 0], [255, 0], [3, 1], [7, 2], [100, 3], [200, 4], [255, 255]]) expect(z[y * 256 + x]).toBeCloseTo(h(x, y), 2);
  });
  it("refuses anything that is not a 256 px, 8 bit RGB picture of the right length", () => {
    const good = png(256, () => [128, 0, 0]);
    expect(() => decodeHeightPng(new TextEncoder().encode("<html>bad gateway</html>"))).toThrow();
    expect(() => decodeHeightPng(png(64, () => [128, 0, 0]))).toThrow();
    expect(() => decodeHeightPng(good.subarray(0, good.length - 60))).toThrow();
    const bad = Uint8Array.from(good);
    bad[24] = 16;
    expect(() => decodeHeightPng(bad)).toThrow();
  });
});

describe("mendTile", () => {
  const N = 256;
  const land = (x: number, y: number) => (x < 100 ? 5 + 10 * y : 900 + y);
  const tile = () => Float32Array.from({ length: N * N }, (_, k) => land(k % N, Math.floor(k / N)));
  it("takes out single broken heights and small deep patches, and leaves slopes and cliffs alone", () => {
    const z = tile();
    const broken: [number, number, number][] = [[30, 30, 17_470], [31, 30, -2_796], [150, 35, 700], [145, 255, -9_056], [0, 0, 4_000]];
    for (let y = 10; y < 14; y++) for (let x = 20; x < 24; x++) broken.push([x, y, -5_582]);
    // A pit that dry land could have, too wide to be alone at its height.
    for (let y = 60; y < 72; y++) for (let x = 0; x < 9; x++) broken.push([x, y, -390 + x]);
    for (const [x, y, h] of broken) z[y * N + x] = h;
    mendTile(z);
    for (const [x, y] of broken) expect(Math.abs(z[y * N + x] - land(x, y)), `${x},${y}`).toBeLessThan(y >= 60 && y < 72 ? 80 : 45);
    const touched = new Set(broken.map(([x, y]) => y * N + x));
    const plain = tile();
    expect(z.findIndex((h, k) => !touched.has(k) && h !== plain[k])).toBe(-1);
  });
  it("keeps the open sea deep, but no deeper than any use of it", () => {
    const z = new Float32Array(N * N).fill(-3_000);
    mendTile(z);
    expect(z.every((h) => h === -450)).toBe(true);
  });
});

it("smooths without moving a plane", () => {
  expect(smoothAt((x, y) => 3 * x + 2 * y, 10.25, 7.5)).toBeCloseTo(3 * 10.25 + 2 * 7.5, 5);
});

const AUSTIN = { cx: -9399, cy: 3363 };
const SRTM = "srtm/N30W098.tif";
const M = 111_320;
/** Tiles made from a height for each place, in metres east and north of the cell's middle. */
function world(c: CellId, height: (x: number, y: number) => number, sources: string | ((t: Tile) => string) = SRTM, list = tilesFor(c), origin = c) {
  const [lon0, lat0] = [(origin.cx + 0.5) * stepOf(origin.cy), (origin.cy + 0.5) * 0.009];
  const narrow = Math.cos((lat0 * Math.PI) / 180);
  return new Map<string, TileHeights>(list.map((t) => {
    const n = 256 * 2 ** t[0];
    return [tileKey(t), {
      sources: typeof sources === "string" ? sources : sources(t),
      z: Float32Array.from({ length: 65536 }, (_, k) => {
        const lon = ((t[1] * 256 + (k % 256) + 0.5) / n) * 360 - 180;
        const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (t[2] * 256 + Math.floor(k / 256) + 0.5)) / n))) * 180) / Math.PI;
        return height((lon - lon0) * M * narrow, (lat - lat0) * M);
      }),
    }];
  }));
}
const stats = (z: number[]) => ({ low: Math.min(...z), high: Math.max(...z) });
/** Height at so many steps (10 m) east and north of the middle. */
const from = (z: number[], i: number, j: number) => z[(58 - j) * GRID_N + 58 + i];

describe("the ground of a cell", () => {
  it("names the tiles by hand count and spans the cell with 8 steps around it", () => {
    // (180 - 97.743) / 360 * 16384 = 3743.6, and (1 - asinh(tan 30.268) / pi) / 2 * 16384 = 6745.6.
    expect(tilesFor(AUSTIN)).toContainEqual([14, 3743, 6745]);
    const g = groundOf(AUSTIN, world(AUSTIN, () => 5));
    expect([g.width, g.height, g.elevationsM.length]).toEqual([117, 117, 117 * 117]);
    const step = stepOf(3363);
    [(-9399 - 0.08) * step, (3363 - 0.08) * 0.009, (-9398 + 0.08) * step, (3364 + 0.08) * 0.009].forEach((v, i) => expect(g.bbox[i]).toBe(Number(v.toFixed(7))));
    expect(stats(g.elevationsM)).toEqual({ low: 5, high: 5 });
  });
  it.each([["Austin", AUSTIN], ["south and east", { cx: 13, cy: -3845 }], ["far north", { cx: -1066, cy: 7127 }]])("puts every height where it belongs, north row first: %s", (_n, c) => {
    const g = groundOf(c, world(c, (x, y) => 100 + x * 0.01 + y * 0.02));
    // A slope is no building: it stays as it is.
    expect(from(g.elevationsM, 0, 0)).toBeCloseTo(100, 1);
    expect(from(g.elevationsM, 50, 0)).toBeCloseTo(105, 0);
    expect(from(g.elevationsM, 0, 50)).toBeCloseTo(110, 0);
    expect(g.elevationsM[0]).toBeGreaterThan(g.elevationsM[116 * 117]);
  });
  it("takes the blocks of a dense town out of heights from space, and leaves the streets' level", () => {
    // Blocks of 90 m, up to 18 m high, with streets of 30 m between them, on land that rises gently.
    const town = (x: number, y: number) => 20 + x * 0.004 + (((x % 120) + 120) % 120 < 90 && ((y % 120) + 120) % 120 < 90 ? 12 + 6 * Math.sin(x / 200) : 0);
    const before = groundOf(AUSTIN, world(AUSTIN, town), false).elevationsM;
    const after = groundOf(AUSTIN, world(AUSTIN, town)).elevationsM;
    expect(stats(before).high - stats(before).low).toBeGreaterThan(12);
    expect(stats(after).high - stats(after).low).toBeLessThan(6);
    for (const i of [-40, 0, 40]) expect(Math.abs(from(after, i, 0) - (20 + i * 0.04))).toBeLessThan(2);
  });
  it("keeps a real hill", () => {
    const hill = (x: number, y: number) => 30 + 90 * Math.exp(-(x * x + y * y) / (2 * 220 ** 2));
    const z = groundOf(AUSTIN, world(AUSTIN, hill)).elevationsM;
    expect(from(z, 0, 0)).toBeGreaterThan(108);
    expect(from(z, 0, 0)).toBeLessThan(121);
    expect(Math.abs(from(z, 30, 0) - hill(300, 0))).toBeLessThan(6);
  });
  it("does not touch a survey that has the buildings taken out already", () => {
    const bump = (x: number, y: number) => (Math.hypot(x, y) < 60 ? 25 : 10);
    const tiles = world(AUSTIN, bump, "ned13/imgn31w098_13.tif, srtm/N30W098.tif");
    expect(groundOf(AUSTIN, tiles).elevationsM).toEqual(groundOf(AUSTIN, tiles, false).elevationsM);
    expect(from(groundOf(AUSTIN, tiles).elevationsM, 0, 0)).toBeGreaterThan(20);
  });
  it.each([["east", 1, 0], ["north", 0, 1]])("meets its neighbour to the %s at the same heights", (_n, dx, dy) => {
    // A row where the next one has the same column width.
    const a = { cx: 40, cy: 10 };
    const b = { cx: 40 + dx, cy: 10 + dy };
    expect(stepOf(a.cy)).toBe(stepOf(b.cy));
    const rough = (x: number, y: number) => 50 + 20 * Math.sin(x / 90) * Math.cos(y / 70) + x * 0.05;
    const [za, zb] = [a, b].map((c) => groundOf(c, world(c, rough, SRTM, tilesFor(c), a)).elevationsM);
    let shared = 0;
    for (let row = 0; row < GRID_N; row++) for (let i = 0; i < GRID_N; i++) {
      const [r2, i2] = [row + 100 * dy, i - 100 * dx];
      if (r2 >= GRID_N || i2 < 0) continue;
      shared++;
      expect(zb[r2 * GRID_N + i2]).toBe(za[row * GRID_N + i]);
    }
    expect(shared).toBe(17 * GRID_N);
  });
  it("reads coarser tiles where the fine survey does not count from the sea", () => {
    const c = { cx: -1066, cy: 7127 };
    const wrong = world(c, () => 71, "pgdc_5m/32_36_1_1_5m_v2.0.tif, srtm/x.tif");
    expect([...wrong.values()].every(wrongDatum)).toBe(true);
    expect(() => groundOf(c, wrong)).toThrow();
    const coarse = coarseTilesFor(tilesFor(c), 10);
    expect(coarse.length).toBeLessThanOrEqual(4);
    const both = new Map([...wrong, ...world(c, (_x, y) => 5 + y * 0.01, "gmted/x.tif", coarse)]);
    const z = groundOf(c, both).elevationsM;
    expect(from(z, 0, 0)).toBeCloseTo(5, 0);
    expect(from(z, 0, 50)).toBeCloseTo(10, 0);
  });
  it.each([["west", -2112], ["west", 7400], ["east", -1800], ["east", 7400]])("reaches over the 180 degree line: the outermost cell in the %s of row %i", (side, cy) => {
    const served = (cx: number) => !("error" in parseCellRequest(new URLSearchParams({ cx: String(cx), cy: String(cy) })));
    const [edge, inwards] = side === "west" ? [Math.floor(-180 / stepOf(cy)), 1] : [Math.floor(180 / stepOf(cy)), -1];
    const cx = [0, 1, 2].map((k) => edge + k * inwards).find(served)!;
    const c = { cx, cy };
    const tiles = tilesFor(c);
    expect(tiles.every(([, x]) => x >= 0 && x < 2 ** 14)).toBe(true);
    expect(new Set(tiles.map(tileKey)).size).toBe(tiles.length);
    const g = groundOf(c, new Map(tiles.map((t) => [tileKey(t), { z: new Float32Array(65536).fill(7), sources: SRTM }])));
    expect(stats(g.elevationsM)).toEqual({ low: 7, high: 7 });
    // The coarser tiles as well.
    const coarse = coarseTilesFor(tiles, 10);
    const far = new Map<string, TileHeights>();
    for (const t of tiles) far.set(tileKey(t), { z: new Float32Array(65536).fill(70), sources: "pgdc_5m/x.tif" });
    for (const t of coarse) far.set(tileKey(t), { z: new Float32Array(65536).fill(3), sources: "gmted/x.tif" });
    expect(stats(groundOf(c, far).elevationsM)).toEqual({ low: 3, high: 3 });
  });
  it("fails without one of its tiles", () => {
    const tiles = world(AUSTIN, () => 5);
    tiles.delete(tileKey(tilesFor(AUSTIN)[0]));
    expect(() => groundOf(AUSTIN, tiles)).toThrow();
  });
});
