import { describe, expect, it } from "vitest";
import { BLOCK_M, blockBox, boxAround, FAR_M, farBox, farGroupOf, fromUtm, groupOf, nearBlocks, parseBlockRequest, toUtm, utmZone } from "./grid";

const ask = (q: string) => parseBlockRequest(new URLSearchParams(q));

describe("UTM arithmetic", () => {
  it("agrees with PROJ and comes back to the same point in every kind of zone", () => {
    // PROJ: 30.2672 N 97.7431 W in EPSG:32614
    const [e, n] = toUtm(-97.7431, 30.2672, 32614);
    expect(e).toBeCloseTo(620903.83006, 3);
    expect(n).toBeCloseTo(3349062.3641, 3);
    for (const [lon, lat] of [[-97.7431, 30.2672], [2.35, 48.85], [151.21, -33.87], [-68.3, -54.8], [18.95, 69.65], [179.4, -16.5], [-0.1, 0.001]]) {
      const epsg = utmZone(lon, lat);
      const [x, y] = toUtm(lon, lat, epsg);
      const [lon2, lat2] = fromUtm(x, y, epsg);
      expect(Math.abs(lon2 - lon)).toBeLessThan(1e-9);
      expect(Math.abs(lat2 - lat)).toBeLessThan(1e-9);
    }
  });
  it("names zones north and south", () => {
    expect([utmZone(-97.7, 30.3), utmZone(151.2, -33.9), utmZone(180, 1), utmZone(-180, 1)]).toEqual([32614, 32756, 32601, 32601]);
  });
});

describe("parseBlockRequest", () => {
  it("reads the three stages", () => {
    expect(ask("epsg=32614&bx=1552&by=8372")).toEqual({ kind: "block", stage: "block", block: { epsg: 32614, bx: 1552, by: 8372 } });
    expect(ask("epsg=32614&bx=1552&by=8372&stage=first")).toMatchObject({ kind: "block", stage: "first" });
    expect(ask("stage=fine&by=8372&bx=1552&epsg=32614")).toMatchObject({ kind: "block", stage: "fine" });
  });
  it("reads the far form: 2 km squares, asked in groups of 4 km", () => {
    expect(ask("epsg=32618&fx=292&fy=2253")).toEqual({ kind: "far", far: { epsg: 32618, fx: 292, fy: 2253 } });
    expect(farGroupOf({ epsg: 32756, fx: 167, fy: 3126 })).toEqual({ epsg: 32756, gx: 83, gy: 1563 });
    expect(farBox({ epsg: 32618, fx: 292, fy: 2253 })).toEqual(boxAround(32618, 584_000, 4_506_000, FAR_M));
  });
  it.each([
    ["epsg=32618&fx=292", "fy"], ["epsg=32618&fy=2253", "fx"], ["epsg=32618&fx=0292&fy=2253", "fx"], ["epsg=32618&fx=292&fy=2253&fy=2253", "fy"], ["epsg=32618&fx=292&fy=2253&bx=1", "bx"],
    ["epsg=32618&fx=292&fy=2253&stage=far", "stage"], ["epsg=32618&fx=292&fy=2253&near=N", "near"], ["epsg=32618&fx=292.5&fy=2253", "fx"], ["epsg=32618&fx=2920&fy=2253", "zone"], ["epsg=4326&fx=292&fy=2253", "epsg"],
    ["", "epsg"], ["epsg=32614&bx=1552", "by"], ["epsg=32614&bx=1552&by=8372&stage=block", "stage"], ["epsg=32614&bx=1552&by=8372&stage=", "stage"],
    ["epsg=4326&bx=1552&by=8372", "epsg"], ["epsg=32600&bx=1552&by=8372", "epsg"], ["epsg=32661&bx=1552&by=8372", "epsg"], ["epsg=32700&bx=1552&by=8372", "epsg"],
    ["epsg=32614&bx=01552&by=8372", "bx"], ["epsg=32614&bx=%2B1552&by=8372", "bx"], ["epsg=32614&bx=1552.0&by=8372", "bx"], ["epsg=32614&bx=1e3&by=8372", "bx"],
    ["epsg=32614&bx=-0&by=8372", "bx"], ["epsg=32614&bx=1552&by=8372&by=8372", "by"], ["epsg=32614&bx=1552&by=8372&lat=30", "lat"], ["epsg=32614&bx=1552&by=8372&ahead=2", "ahead"],
    ["epsg=32614&bx=1552&by=8372&_=1", "_"],
    ["epsg=32614&bx=1552&by=8372&near=X", "near"], ["epsg=32614&bx=1552&by=8372&near=N&ahead=7", "ahead"], ["epsg=32614&bx=1552&by=8372&near=N&ahead=0", "ahead"], ["epsg=32614&bx=1552&by=8372&near=N&stage=first", "stage"],
  ])("refuses %s and names %s", (q, word) => {
    const r = ask(q);
    expect(r).toHaveProperty("error");
    expect((r as { error: string }).error).toContain(word);
  });
  it("keeps a square to its own zone, with half a degree to walk over the edge", () => {
    const at = (lon: number, lat: number, epsg: number) => {
      const [x, y] = toUtm(lon, lat, epsg);
      return ask(`epsg=${epsg}&bx=${Math.floor(x / 400)}&by=${Math.floor(y / 400)}`);
    };
    expect(at(-95.7, 30, 32614)).toHaveProperty("kind");
    expect(at(-95.3, 30, 32614)).toHaveProperty("error");
    expect(at(-97, 83.9, 32614)).toHaveProperty("kind");
    expect(at(-97, 84.5, 32614)).toHaveProperty("error");
    expect(at(-97, -0.4, 32614)).toHaveProperty("kind");
    expect(at(-97, -0.6, 32614)).toHaveProperty("error");
    expect(at(153, 0.6, 32756)).toHaveProperty("error");
    expect(at(153, 0.4, 32756)).toHaveProperty("kind");
    expect(ask("epsg=32614&bx=99999999&by=1")).toHaveProperty("error");
  });
});

describe("blockBox and groupOf", () => {
  it("contains all four corners and is no wider than the turn of the grid explains", () => {
    const b = { epsg: 32614, bx: 1552, by: 8372 };
    const [w, s, e, n] = blockBox(b);
    for (const [dx, dy] of [[0, 0], [400, 0], [0, 400], [400, 400]]) {
      const [lon, lat] = fromUtm(b.bx * BLOCK_M + dx, b.by * BLOCK_M + dy, b.epsg);
      expect(lon >= w && lon <= e && lat >= s && lat <= n).toBe(true);
    }
    expect((n - s) * 110_900).toBeLessThan(415);
  });
  it("puts 2 x 2 squares in one group, below zero as well", () => {
    expect(groupOf({ epsg: 32614, bx: 1553, by: 8373 })).toEqual({ epsg: 32614, gx: 776, gy: 4186 });
    expect(groupOf({ epsg: 32614, bx: 1552, by: -1 })).toEqual({ epsg: 32614, gx: 776, gy: -1 });
  });
});

describe("nearBlocks", () => {
  const c = { epsg: 32614, bx: 1552, by: 8372 };
  it("looks ahead in the direction of travel and hardly behind", () => {
    const l = nearBlocks(c, "E", 4);
    expect(l[0]).not.toEqual({ ...c, ring: 0 });
    expect(l.some((b) => b.bx === c.bx + 4 && b.by === c.by)).toBe(true);
    expect(Math.min(...l.map((b) => b.bx))).toBe(c.bx - 1);
    expect(Math.max(...l.map((b) => Math.abs(b.by - c.by)))).toBeLessThanOrEqual(2);
    expect(new Set(l.map((b) => `${b.bx},${b.by}`)).size).toBe(l.length);
    const ne = nearBlocks(c, "NE", 2);
    expect(ne.some((b) => b.bx === c.bx + 2 && b.by === c.by + 2)).toBe(true);
  });
  it("begins with one square of each group, so that the service warms the rest", () => {
    const l = nearBlocks(c, "here", 2);
    expect(l).toHaveLength(24);
    const groups = new Set(l.map((b) => JSON.stringify(groupOf(b))));
    const first = l.slice(0, groups.size - 1).map((b) => JSON.stringify(groupOf(b)));
    expect(new Set(first).size).toBe(first.length);
    expect(l[0].ring).toBe(1);
  });
  it("is a bounded list at the longest look", () => {
    for (const d of ["N", "NE", "here"] as const) expect(nearBlocks(c, d, 6).length).toBeLessThanOrEqual(168);
  });
});
