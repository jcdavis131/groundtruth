import { describe, expect, it } from "vitest";
import { fromUtm, type FarGroupId } from "./grid";
import type { MapElement } from "./osm";
import { shoresOf, WET_M, WET_N, type Wet } from "./shore";

const G: FarGroupId = { epsg: 32756, gx: 83, gy: 1563 };
const p = (x: number, y: number) => { const [lon, lat] = fromUtm(G.gx * 4000 + x, G.gy * 4000 + y, G.epsg); return { lat, lon }; };
const ring = (x: number, y: number, w: number, h = w) => [p(x, y), p(x + w, y), p(x + w, y + h), p(x, y + h), p(x, y)];
const WHOLE = { x: -150, y: -150, size: 4300 };
const way = (tags: Record<string, string>, geometry: ReturnType<typeof ring>): MapElement => ({ type: "way", id: 1, tags, geometry });
const WATER = { natural: "water" }, COAST = { natural: "coastline" };
const wetSquares = (...a: Parameters<typeof shoresOf>) => shoresOf(...a).squares;
/** Is the point wet, in metres from the group's corner? */
const at = (squares: (Wet | null)[], x: number, y: number, what: keyof Wet = "bits") => {
  const [i, j] = [Math.min(1, Math.floor(x / 2000)), Math.min(1, Math.floor(y / 2000))];
  const k = Math.round((y - j * 2000) / WET_M) * WET_N + Math.round((x - i * 2000) / WET_M);
  const bits = Buffer.from(squares[j * 2 + i]![what], "base64");
  return bits.length ? !!(bits[k >> 3] & (1 << (k & 7))) : false;
};

describe("wetSquares", () => {
  it("fills a lake that came whole, leaves its island dry, and gives neighbours the same border", () => {
    const lake: MapElement = { type: "relation", id: 1, tags: WATER, members: [{ type: "way", ref: 1, role: "outer", geometry: ring(1000, 1010, 2000, 500) }, { type: "way", ref: 2, role: "inner", geometry: ring(1500, 1110, 200) }] };
    const s = wetSquares([lake], G, WHOLE, true);
    expect([at(s, 1200, 1200), at(s, 1600, 1200), at(s, 2600, 1200), at(s, 900, 1200), at(s, 1200, 1600)]).toEqual([true, false, true, false, false]);
    expect(s.slice(2).map((q) => q!.bits)).toEqual(["", ""]);
    const [west, east] = [0, 1].map((q) => Buffer.from(s[q]!.bits, "base64"));
    for (let j = 0; j < WET_N; j++) { const [a, b] = [j * WET_N + WET_N - 1, j * WET_N]; expect((west[a >> 3] >> (a & 7)) & 1).toBe((east[b >> 3] >> (b & 7)) & 1); }
  });
  it("takes the side of a great water from the middle, whatever part of its shore came", () => {
    const shore = (inside: boolean): MapElement => ({ type: "relation", id: 1, tags: WATER, inside, at: p(2000, 2000), members: [{ type: "way", ref: 1, role: "", geometry: [p(3010, -900), p(3010, 5000)] }] });
    const [wet, dry] = [true, false].map((v) => wetSquares([shore(v)], G, WHOLE, true));
    expect([at(wet, 100, 100), at(wet, 3900, 3900), at(dry, 100, 100), at(dry, 3900, 3900)]).toEqual([true, false, false, true]);
    expect(at(wetSquares([{ type: "relation", id: 1, tags: WATER, inside: true, at: p(2000, 2000), members: [] }], G, WHOLE, true), 700, 3100)).toBe(true);
  });
  it("puts the sea on the right of a coast, round islands too", () => {
    const south = way(COAST, [p(5000, 1010), p(-900, 1010)]); // to the west, land to its left: in the south
    const island = way(COAST, ring(2010, 3010, 300));
    const s = wetSquares([south, island], G, WHOLE, true);
    expect([at(s, 300, 500), at(s, 300, 1500), at(s, 3500, 3900), at(s, 2150, 3150)]).toEqual([false, true, true, false]);
  });
  it("tells water with a tide from a lake", () => {
    const pond = (tags: Record<string, string>, x: number) => way({ ...WATER, ...tags }, ring(x, 1010, 200));
    const s = wetSquares([way(COAST, [p(5000, 510), p(-900, 510)].reverse()), pond({ water: "lake" }, 210), pond({ tidal: "yes", water: "river" }, 610), pond({ water: "harbour" }, 1010), pond({ water: "harbour", tidal: "no" }, 1410)], G, WHOLE, true);
    expect([210, 610, 1010, 1410].map((x) => at(s, x + 90, 1100))).toEqual([true, true, true, true]);
    expect([210, 610, 1010, 1410].map((x) => at(s, x + 90, 1100, "tide"))).toEqual([false, true, true, false]);
    expect([at(s, 100, 200, "tide"), at(s, 100, 900, "tide")]).toEqual([true, false]);
  });
  it("can be asked for one square of the four", () => {
    const s = wetSquares([way(COAST, [p(5000, 3010), p(1500, 3010)])], G, { x: 1850, y: 1850, size: 2300 }, true);
    expect([at(s, 3000, 2500), at(s, 3000, 3500)]).toEqual([false, true]);
  });
  it("says that it does not know, rather than dry", () => {
    expect(wetSquares([], G, WHOLE, false)).toEqual([null, null, null, null]);
    expect(wetSquares([], G, WHOLE, true)).toEqual(Array(4).fill({ bits: "", tide: "" }));
  });
  it("leaves out a water whose outline is not closed, rather than flood a strip to the edge, and says in which squares", () => {
    const dock = way({ waterway: "dock" }, ring(600, 1010, 300, 600).slice(0, 4)); // the last side is missing
    const broken: MapElement = { type: "relation", id: 2, tags: WATER, members: [{ type: "way", ref: 1, role: "outer", geometry: ring(2500, 2510, 500).slice(0, 4) }, { type: "way", ref: 2, role: "outer", geometry: [p(2500, 3010), p(2500, 2610)] }] };
    const r = shoresOf([dock, broken, way(WATER, ring(100, 1010, 200))], G, WHOLE, true);
    expect([at(r.squares, 700, 1200), at(r.squares, 1500, 1200), at(r.squares, 2700, 2700), at(r.squares, 3500, 2700)]).toEqual([false, false, false, false]);
    expect(at(r.squares, 200, 1100)).toBe(true);
    expect([r.open, r.torn]).toEqual([[1, 0, 0, 1], false]);
  });
  it("closes a small gap that a mapper left", () => {
    const lake: MapElement = { type: "relation", id: 2, tags: WATER, members: [{ type: "way", ref: 1, role: "outer", geometry: ring(500, 510, 800).slice(0, 4) }, { type: "way", ref: 2, role: "outer", geometry: [p(500, 1310), p(500, 540)] }] };
    const r = shoresOf([lake], G, WHOLE, true);
    expect([at(r.squares, 900, 900), at(r.squares, 1500, 525), at(r.squares, 1700, 900)]).toEqual([true, false, false]);
    expect(r.open).toEqual([0, 0, 0, 0]);
  });
  it("does not know the water where the coast itself is broken, and mends a small break", () => {
    const coast = (gap: number) => [way(COAST, [p(5000, 1010), p(2000 + gap, 1010)]), way(COAST, [p(2000, 1010), p(-900, 1010)])];
    expect(shoresOf(coast(600), G, WHOLE, true)).toMatchObject({ squares: [null, null, null, null], torn: true });
    const mended = shoresOf(coast(30), G, WHOLE, true);
    expect(mended.torn).toBe(false);
    expect([at(mended.squares, 2010, 500), at(mended.squares, 2010, 1500), at(mended.squares, 3900, 1500)]).toEqual([false, true, true]);
    // A great shore, of which only the lines near by are sent.
    const great: MapElement = { type: "relation", id: 1, tags: WATER, inside: true, at: p(2000, 2000), members: [{ type: "way", ref: 1, role: "", geometry: [p(3010, -900), p(3010, 1500)] }] };
    expect(shoresOf([great], G, WHOLE, true)).toMatchObject({ squares: [null, null, null, null], torn: true });
  });
  it("tells wet, tidal and dry at a point, beyond the edge as at the edge", () => {
    const r = shoresOf([way(COAST, [p(5000, 1010), p(-900, 1010)]), way({ ...WATER, water: "lake" }, ring(300, 210, 300))], G, WHOLE, true);
    expect([r.at(400, 400), r.at(400, 3000), r.at(1500, 500), r.at(1500, 5200), r.at(-700, 500)]).toEqual([1, 2, 0, 2, 0]);
  });
});
