import { describe, expect, it } from "vitest";
import { fromUtm } from "./grid";
import { cutGround, decodeHeightPng, decodeHeightTiff, firstNet, GROUND, mendTile, smoothAt, surveyed, tilesFor, type HeightNet } from "./ground";
import { encode, png, tiff } from "./__tests__/files";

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

describe("decodeHeightTiff", () => {
  const place = { x: 619_999, y: 3_348_801, step: 2 };
  it("turns the picture the right way up: the south row comes first", () => {
    const z = decodeHeightTiff(tiff(401, (i, row) => i + (400 - row) * 1000 / 400, place), 401, place);
    expect(z[0]).toBeCloseTo(0);
    expect(z[400]).toBeCloseTo(400);
    expect(z[400 * 401]).toBeCloseTo(1000);
  });
  it("makes missing and impossible values holes", () => {
    const z = decodeHeightTiff(tiff(401, (i, row) => (row === 400 ? [-3.4028234663852886e38, NaN, 9999, 20_000][i] ?? 5 : 5), place, "9999"), 401, place);
    expect([...z.slice(0, 5)]).toEqual([NaN, NaN, NaN, NaN, 5]);
  });
  it("takes the smallest number there is for a hole, and a real zero for the height of the sea", () => {
    // The survey sends 1.18e-38 where it has nothing, without a tag that says so.
    const z = decodeHeightTiff(tiff(401, (i, row) => (row === 400 ? [1.1754943508222875e-38, -1.1754943508222875e-38, 0, 0.01][i] ?? 5 : 5), place), 401, place);
    expect([...z.slice(0, 5)]).toEqual([NaN, NaN, 0, Math.fround(0.01), 5]);
  });
  it("reads a tile the service left out (offset 0) as holes, not as the head of the file", () => {
    const place = { x: 600_000, y: 2_300_000, step: 2 };
    const file = tiff(200, () => 7.5, place);
    const v = new DataView(file);
    for (let k = 0; k < v.getUint16(8, true); k++) if (v.getUint16(10 + k * 12, true) === 324) v.setUint32(v.getUint32(18 + k * 12, true) + 4, 0, true);
    const z = decodeHeightTiff(file, 200, place);
    // The left-out tile holds the northern rows east of column 128.
    expect(z[199 * 200 + 127]).toBe(7.5);
    expect(z[199 * 200 + 128]).toBeNaN();
    expect(z[72 * 200 + 199]).toBeNaN();
    expect(z[71 * 200 + 199]).toBe(7.5);
  });
  it("refuses a picture of another place, another size, cut short, or not a TIFF", () => {
    const good = tiff(401, () => 5, place);
    expect(() => decodeHeightTiff(good, 401, { ...place, x: place.x + 2 })).toThrow();
    expect(() => decodeHeightTiff(tiff(200, () => 5, place), 401, place)).toThrow();
    expect(() => decodeHeightTiff(good.slice(0, good.byteLength - 10), 401, place)).toThrow();
    expect(() => decodeHeightTiff(new TextEncoder().encode("<html>502").buffer as ArrayBuffer, 401, place)).toThrow();
    const wild = good.slice(0);
    new DataView(wild).setUint32(4, 0xfffffff0, true);
    expect(() => decodeHeightTiff(wild, 401, place)).toThrow();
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

describe("the first ground from tiles", () => {
  it("names at most four tiles for a group in the middle latitudes", () => {
    const t = tilesFor({ epsg: 32614, gx: 776, gy: 4186 });
    expect(t.length).toBeGreaterThan(0);
    expect(t.length).toBeLessThanOrEqual(4);
    // By hand: (180 - 97.743) / 360 * 16384 = 3743.6, and (1 - asinh(tan 30.263) / pi) / 2 * 16384 = 6745.9.
    expect(t).toContainEqual([14, 3743, 6745]);
  });
  it("smooths without moving a plane", () => {
    const px = Float32Array.from({ length: 400 }, (_, k) => 3 * (k % 20) + 2 * Math.floor(k / 20));
    expect(smoothAt({ width: 20, px }, 10.25, 7.5)).toBeCloseTo(3 * 10.25 + 2 * 7.5, 5);
  });
  it.each([["Austin", { epsg: 32614, gx: 776, gy: 4186 }], ["Fiji, over the 180 degree line", { epsg: 32701, gx: 224, gy: 10220 }], ["Tromso", { epsg: 32633, gx: 814, gy: 9660 }]])("puts every height where it belongs: %s", (_name, g) => {
    // A world whose height is its own position, so that each sample tells which point it was read at.
    const world = 256 * 2 ** 14;
    const place = (lon: number, lat: number) => [((lon + 180) / 360) * world, ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * world];
    const [ox, oy] = place(...fromUtm(g.gx * 800, g.gy * 800, g.epsg));
    const off = (d: number) => d - world * Math.round(d / world);
    const list = tilesFor(g);
    for (const axis of [0, 1]) {
      const tiles = new Map(list.map(([, tx, ty]) => [`${tx},${ty}`, Float32Array.from({ length: 65536 }, (_, k) => (axis ? ty * 256 + Math.floor(k / 256) + 0.5 - oy : off(tx * 256 + (k % 256) + 0.5 - ox)))]));
      const { n, z } = firstNet(g, tiles);
      for (const [i, j] of [[0, 0], [160, 160], [7, 133], [90, 11]]) {
        const p = place(...fromUtm(g.gx * 800 + i * 5, g.gy * 800 + j * 5, g.epsg));
        expect(z[j * n + i]).toBeCloseTo(axis ? p[1] - oy : off(p[0] - ox), 2);
      }
    }
  });
});

describe("cutGround", () => {
  it("cuts a group into squares that share their edge samples", () => {
    const n = GROUND.fine.group;
    const z = Float32Array.from({ length: n * n }, (_, k) => 100 + (k % n) * 0.02 + Math.floor(k / n) * 0.05);
    const net: HeightNet = { n, z };
    const sw = cutGround(net, "fine", 0, 0);
    const se = cutGround(net, "fine", 1, 0);
    const nw = cutGround(net, "fine", 0, 1);
    expect(sw).toMatchObject({ status: "ready", n: 201, stepM: 2, source: "usgs-3dep", datum: "NAVD88" });
    const at = (g: typeof sw, i: number, j: number) => g.baseM! + g.cm![j * g.n + i]! / 100;
    expect(at(sw, 0, 0)).toBeCloseTo(100, 2);
    for (const j of [0, 77, 200]) expect(at(sw, 200, j)).toBeCloseTo(at(se, 0, j), 6);
    for (const i of [0, 77, 200]) expect(at(sw, i, 200)).toBeCloseTo(at(nw, i, 0), 6);
    expect(at(sw, 200, 200)).toBeCloseTo(100 + 200 * 0.02 + 200 * 0.05, 1);
  });
  it("tells holes from no survey at all", () => {
    const n = GROUND.fine.group;
    const z = new Float32Array(n * n).fill(7);
    z[0] = NaN;
    expect(cutGround({ n, z }, "fine", 0, 0)).toMatchObject({ status: "partial" });
    expect(cutGround({ n, z }, "fine", 0, 0).cm![0]).toBeNull();
    expect(cutGround({ n, z }, "fine", 1, 1).status).toBe("ready");
    expect(cutGround({ n, z: new Float32Array(n * n).fill(NaN) }, "fine", 0, 0)).toMatchObject({ status: "none", cm: null, baseM: null });
  });
});

it("knows where a national survey can be", () => {
  expect([[-97.74, 30.26], [-157.86, 21.3], [-149.9, 61.2], [-66.1, 18.4], [144.8, 13.5]].every(([x, y]) => surveyed([x, y, x + 0.01, y + 0.01]))).toBe(true);
  expect([[-1.55, 47.21], [151.2, -33.87], [139.7, 35.68], [-99.13, 19.43]].some(([x, y]) => surveyed([x, y, x + 0.01, y + 0.01]))).toBe(false);
});
