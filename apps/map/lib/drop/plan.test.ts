import { describe, expect, it } from "vitest";
import type { PlanSquare, Point } from "./engine";
import { labels, toPlace, toScreen, zoomed } from "./plan";

const v = { x: 100, y: 50, scale: 2 };

const square = (streets: [string, Point[], boolean?][]): PlanSquare => ({
  key: "0_0", version: 1, cx: 0, cy: 0, buildings: [], water: [], parks: [],
  streets: streets.map(([name, line, cars = true]) => ({ name, line, cars, cls: "residential", w: 8, level: 0 })),
});

describe("the map in the city", () => {
  it("has north up and goes there and back", () => {
    expect(toScreen(v, 200, 100, [100, 50])).toEqual([100, 50]);
    expect(toScreen(v, 200, 100, [100, 60])).toEqual([100, 30]);
    expect(toPlace(v, 200, 100, ...toScreen(v, 200, 100, [123, -4]))).toEqual([123, -4]);
  });
  it("zooms round the pointer and within bounds", () => {
    const under = toPlace(v, 200, 100, 30, 80);
    const z = zoomed(v, 200, 100, 1.5, 30, 80);
    const after = toPlace(z, 200, 100, 30, 80);
    expect(after[0]).toBeCloseTo(under[0]);
    expect(after[1]).toBeCloseTo(under[1]);
    expect(zoomed(v, 200, 100, 1e6).scale).toBe(6);
    expect(zoomed(v, 200, 100, 1e-6).scale).toBe(0.08);
  });
  it("names each street once, readable, and not over another", () => {
    const l = labels([square([
      ["Main Street", [[60, 50], [90, 50]]],
      ["Main Street", [[150, 50], [90, 50]]],
      ["Side Street", [[100, 80], [100, 26]]],
      ["Footpath", [[60, 30], [140, 30]], false],
      ["Far Road", [[900, 50], [990, 50]]],
    ])], v, 400, 300, () => 40);
    expect(l.map((q) => q.text).sort()).toEqual(["Main Street", "Side Street"]);
    for (const q of l) expect(Math.abs(q.turn)).toBeLessThanOrEqual(Math.PI / 2);
    const close = labels([square([["A Street", [[60, 50], [140, 50]]], ["B Street", [[60, 52], [130, 52]]]])], v, 400, 300, () => 60);
    expect(close.map((q) => q.text)).toEqual(["A Street"]);
  });
});
