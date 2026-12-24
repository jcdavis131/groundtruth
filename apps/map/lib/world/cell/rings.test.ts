import { describe, expect, it } from "vitest";
import type { Box } from "./grid";
import { area2, cutLine, cutRing, outsideOf, pointInside, seaOf, stitch, within, type Line } from "./rings";

const BOX: Box = [0, 0, 10, 10];
const square = (x: number, y: number, size: number): Line => [[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]];
const size = (rings: readonly Line[]) => {
  // Even-odd, counted on a fine net: the share of the box that is covered.
  let n = 0;
  for (let i = 0; i < 100; i++) for (let j = 0; j < 100; j++) if (within([i / 10 + 0.0503, j / 10 + 0.0507], rings)) n++;
  return n / 100;
};

describe("stitch", () => {
  it("joins ways into a ring, whichever way round each one runs", () => {
    const { rings, open } = stitch([[[0, 0], [4, 0]], [[4, 4], [4, 0]], [[4, 4], [0, 4], [0, 0]]]);
    expect(open).toBe(0);
    expect(rings).toHaveLength(1);
    expect(rings[0][0]).toEqual(rings[0].at(-1));
    expect(Math.abs(area2(rings[0]))).toBe(32);
  });
  it("finds several rings, closed members among them", () => {
    const { rings, open } = stitch([square(0, 0, 2), [[5, 5], [7, 5], [7, 7]], [[7, 7], [5, 7], [5, 5]]]);
    expect([rings.length, open]).toEqual([2, 0]);
  });
  it("does not close a ring over a missing way or an unknown point", () => {
    expect(stitch([[[0, 0], [4, 0]], [[4, 0], [4, 4]]])).toEqual({ rings: [], open: 1 });
    expect(stitch([[[0, 0], null, [4, 0]], [[4, 0], [4, 4], [0, 0]]])).toEqual({ rings: [], open: 2 });
    expect(stitch([square(0, 0, 2), [null]])).toMatchObject({ rings: [square(0, 0, 2)], open: 1 });
  });
});

describe("cutting to the window", () => {
  it("keeps a ring inside as it is and drops one outside", () => {
    expect(cutRing(square(2, 2, 3), BOX)?.length).toBe(5);
    expect(cutRing(square(12, 2, 3), BOX)).toBeNull();
    expect(cutRing(square(10, 2, 3), BOX)).toBeNull();
  });
  it("gives the whole window for an area around it", () => {
    expect(Math.abs(area2(cutRing(square(-50, -50, 200), BOX)!))).toBe(200);
  });
  it("cuts at the border, holes included, by even-odd", () => {
    const rings = [square(-5, 0, 10), square(-2, 3, 4)].map((r) => cutRing(r, BOX)!);
    expect(size(rings)).toBeCloseTo(50 - 8, 0);
    for (const p of rings.flat()) expect(p[0] >= 0 && p[0] <= 10 && p[1] >= 0 && p[1] <= 10).toBe(true);
  });
  it("cuts a ring that leaves and comes back without losing either part", () => {
    const u: Line = [[8, 1], [14, 1], [14, 9], [8, 9], [8, 7], [12, 7], [12, 3], [8, 3], [8, 1]];
    expect(size([cutRing(u, BOX)!])).toBeCloseTo(8, 0);
  });
  it("cuts a line into its pieces, in its own direction", () => {
    expect(cutLine([[-5, 5], [15, 5]], BOX)).toEqual([[[0, 5], [10, 5]]]);
    expect(cutLine([[5, 5], [5, 15], [7, 15], [7, 5]], BOX)).toEqual([[[5, 5], [5, 10]], [[7, 10], [7, 5]]]);
    expect(cutLine([[-5, -5], [-5, 15]], BOX)).toEqual([]);
  });
});

it("finds a point inside a ring that is hollow in the middle", () => {
  const c: Line = [[0, 0], [9, 0], [9, 1], [1, 1], [1, 8], [9, 8], [9, 9], [0, 9], [0, 0]];
  expect(within(pointInside(c)!, [c])).toBe(true);
});

it("leaves out what a river's middle line runs through water", () => {
  const lake = [square(4, 4, 2), square(4.5, 4.5, 1)];
  expect(outsideOf([[0, 5], [10, 5]], [lake])).toEqual([[[0, 5], [4, 5]], [[4.5, 5], [5.5, 5]], [[6, 5], [10, 5]]]);
  expect(outsideOf([[4.1, 4.1], [4.4, 4.1]], [lake])).toEqual([]);
});

describe("the sea", () => {
  // Coastlines have the land on their left and the water on their right.
  const rings = (ways: Line[]) => {
    const sea = seaOf(ways, BOX);
    if ("why" in sea) throw new Error(sea.why);
    return sea.rings;
  };
  it("lies right of a straight coast, whichever way that one runs", () => {
    const north = rings([[[4, -5], [4, 15]]]);
    expect([within([7, 5], north), within([2, 5], north), size(north)]).toEqual([true, false, 60]);
    const south = rings([[[4, 15], [4, -5]]]);
    expect([within([7, 5], south), within([2, 5], south), size(south)]).toEqual([false, true, 40]);
  });
  it("joins a coast of several ways, given in any order", () => {
    expect(size(rings([[[4, 6], [4, 15]], [[4, -5], [4, 2]], [[4, 2], [4, 6]]]))).toBe(60);
  });
  it("leaves an island dry, beside a coast and alone in the window", () => {
    expect(size(rings([[[4, -5], [4, 15]], square(6, 4, 2)]))).toBeCloseTo(56, 0);
    const alone = rings([square(4, 4, 2)]);
    expect([within([5, 5], alone), within([1, 1], alone)]).toEqual([false, true]);
    // Larger than the window's edge: cut, and still an island.
    expect(size(rings([square(5, 2, 20)]))).toBeCloseTo(60, 0);
  });
  it("fills an enclosed sea and nothing around it", () => {
    const pool = rings([[...square(4, 4, 2)].reverse()]);
    expect([within([5, 5], pool), within([1, 1], pool)]).toEqual([true, false]);
  });
  it("lies between two coasts, and on both sides of a spit", () => {
    // A strait: land west of x = 3 and east of x = 7.
    expect(size(rings([[[3, -1], [3, 11]], [[7, 11], [7, -1]]]))).toBeCloseTo(40, 0);
    // A spit of land between x = 3 and x = 7.
    const spit = rings([[[3, 11], [3, -1]], [[7, -1], [7, 11]]]);
    expect(size(spit)).toBeCloseTo(60, 0);
    expect(within([5, 5], spit)).toBe(false);
  });
  it("says nothing where no coast comes into the window", () => {
    expect(rings([])).toEqual([]);
    expect(rings([[[20, 0], [20, 10]]])).toEqual([]);
  });
  it("refuses to guess when the coast stops, turns against itself or forks", () => {
    expect(seaOf([[[4, -5], [4, 5]]], BOX)).toEqual({ why: expect.stringContaining("stops") });
    expect(seaOf([[[3, -1], [3, 11]], [[7, -1], [7, 11]]], BOX)).toEqual({ why: expect.stringContaining("contradict") });
    expect(seaOf([[[4, -5], [4, 15]], square(1, 4, 2)], BOX)).toEqual({ why: expect.stringContaining("contradict") });
    expect(seaOf([[[4, -5], [4, 5]], [[4, 5], [4, 15]], [[4, 5], [15, 5]]], BOX)).toHaveProperty("why");
  });
});
