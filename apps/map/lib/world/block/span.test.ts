import { describe, expect, it } from "vitest";
import { fromUtm, type FarGroupId } from "./grid";
import type { MapElement } from "./osm";
import { decksOf } from "./span";

const G: FarGroupId = { epsg: 32756, gx: 83, gy: 1563 };
const p = (x: number, y: number) => { const [lon, lat] = fromUtm(G.gx * 4000 + x, G.gy * 4000 + y, G.epsg); return { lat, lon }; };
const way = (id: number, line: [number, number][], tags: Record<string, string> = {}): MapElement => ({ type: "way", id, tags: { highway: "primary", bridge: "yes", ...tags }, geometry: line.map(([x, y]) => p(x, y)) });
/** A strait from south to north between x = 1700 and 2300, with a tide. */
const strait = (x: number) => (x > 1700 && x < 2300 ? 2 : 0) as 0 | 1 | 2;
const ids = (list: MapElement[], at: (x: number, y: number) => 0 | 1 | 2 = strait) => decksOf(list, G, at).squares.map((s) => s.map((d) => d.id));

describe("decksOf", () => {
  it("sends a bridge over wide water to every square it passes through, with all it hangs on", () => {
    // Three ways end to end: a ramp, the span, a ramp. Heights can only be told from all of them together.
    const bridge = [way(1, [[1400, 1000], [1690, 1000]]), way(2, [[1690, 1000], [2310, 1000]]), way(3, [[2310, 1000], [2600, 1000]])];
    expect(ids(bridge)).toEqual([["w1", "w2", "w3"], ["w1", "w2", "w3"], [], []]);
    const [, span] = decksOf(bridge, G, strait).squares[1];
    expect(span.wet).toEqual([[expect.closeTo(10, -1), expect.closeTo(610, -1), 1]]);
    expect(span.path.slice(0, 2)).toEqual([-3100, 10000]); // from the east square's own corner
  });
  it("leaves out what crosses no water, too little of it, or is no bridge", () => {
    expect(ids([way(1, [[100, 100], [900, 100]]), way(2, [[1690, 500], [2310, 500]], { bridge: "no" }), way(3, [[1000, 700], [1720, 700]])])).toEqual([[], [], [], []]);
    expect(ids([way(1, [[1690, 500], [2310, 500]])], () => 0)).toEqual([[], [], [], []]);
  });
  it("follows an elevated road only a little way onto the land", () => {
    const road = Array.from({ length: 8 }, (_, i) => way(10 + i, [[2310 + i * 300, 1000], [2610 + i * 300, 1000]]));
    const [, east] = ids([way(2, [[1690, 1000], [2310, 1000]]), ...road]);
    expect(east).toEqual(["w2", "w10", "w11"]);
  });
  it("takes railways and long foot bridges, and keeps no name", () => {
    const [west] = decksOf([way(5, [[1690, 300], [2310, 300]], { highway: "", railway: "rail", name: "Some Line" })], G, strait).squares;
    expect(west).toMatchObject([{ id: "w5", tags: { railway: "rail", bridge: "yes" } }]);
    expect(JSON.stringify(west)).not.toContain("Some Line");
  });
  it("knows what stands at one of these bridges", () => {
    const { stands } = decksOf([way(2, [[1690, 1000], [2310, 1000]])], G, strait);
    expect([stands([1900, 1020], 10), stands([1900, 1100], 10), stands([1300, 1000], 10)]).toEqual([true, false, false]);
  });
});
