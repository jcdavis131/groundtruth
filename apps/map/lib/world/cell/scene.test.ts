import { describe, expect, it } from "vitest";
import { parseSceneGeometry } from "@/lib/liveWorld/sceneSource";
import austin from "./__tests__/austin.json";
import { cellBox, windowOf, type Box } from "./grid";
import { readMapReply } from "./osm";
import { within } from "./rings";
import { areaKind, buildScene, fitScene, MAX_SCENE_BYTES } from "./scene";

const CELL = { cx: -9399, cy: 3363 };
const AT = "2026-12-23T07:00:00Z";
const [W, S, E, N] = cellBox(CELL);
/** A point of the cell, from 0 to 1 eastwards and northwards. */
const p = (x: number, y: number) => ({ lat: Number((S + y * (N - S)).toFixed(7)), lon: Number((W + x * (E - W)).toFixed(7)) });
type P = ReturnType<typeof p>;
const at = ({ lon, lat }: P) => [lon, lat];
const box = (x: number, y: number, size: number) => [p(x, y), p(x + size, y), p(x + size, y + size), p(x, y + size), p(x, y)];
let node = 1;
const way = (id: number, tags: object, geometry: P[]) => {
  const nodes = geometry.map(() => node++);
  if (geometry.length > 3 && geometry[0].lat === geometry.at(-1)!.lat && geometry[0].lon === geometry.at(-1)!.lon) nodes[nodes.length - 1] = nodes[0];
  return { type: "way", id, nodes, tags, geometry };
};
const rel = (id: number, tags: object, members: [string, (P | null)[]][], first = id * 100) => ({ type: "relation", id, tags: { type: "multipolygon", ...tags }, members: members.map(([role, geometry], i) => ({ type: "way", ref: first + i, role, geometry })) });
const scene = (...elements: unknown[]) => {
  const r = readMapReply({ osm3s: { timestamp_osm_base: AT }, elements });
  return buildScene(CELL, r.elements, { observedAt: r.observedAt, at: 5, broken: r.broken });
};

describe("against the converter of /api/world/scene", () => {
  it("gives the same roads and the same buildings for the same piece of Austin", () => {
    const old = parseSceneGeometry(austin, 5);
    const now = scene(...austin.elements);
    expect([old.roads.length, old.buildings.length]).toEqual([15, 33]);
    expect(now.roads).toEqual(old.roads);
    expect(now.buildings).toEqual(old.buildings);
  });
});

describe("roads", () => {
  it("come whole and keep the numbers of their nodes, so that junctions stay joined", () => {
    const a = { ...way(1, { highway: "residential", oneway: "-1", layer: "1", bridge: "yes", width: "7.5" }, [p(-3, 0.5), p(0.5, 0.5)]), nodes: [11, 12] };
    const b = { ...way(2, { highway: "primary" }, [p(0.5, 0.5), p(0.5, 4)]), nodes: [12, 13] };
    const { roads } = scene(a, b);
    expect(roads).toMatchObject([{ id: "osm:way:1", nodeIds: [11, 12], coordinates: [at(p(-3, 0.5)), at(p(0.5, 0.5))], oneway: "reverse", bridge: true, level: 1, widthM: 7.5 }, { id: "osm:way:2", nodeIds: [12, 13] }]);
  });
  it("meet in one place also when the map moved between two questions", () => {
    const a = { ...way(1, { highway: "residential" }, [p(0.1, 0.5), p(0.5, 0.5)]), nodes: [11, 12] };
    const b = { ...way(2, { highway: "primary" }, [p(0.5001, 0.5), p(0.5, 0.9)]), nodes: [12, 13] };
    expect(scene(a, b).roads[1].coordinates[0]).toEqual(at(p(0.5, 0.5)));
  });
});

describe("buildings", () => {
  it("get their courtyards from a relation, members in any direction, and come once", () => {
    const outer = box(0.2, 0.2, 0.2);
    const s = scene(
      way(500, { building: "yes" }, outer), way(9, { building: "yes" }, box(0.7, 0.7, 0.1)),
      rel(5, { building: "yes", height: "20" }, [["outer", outer], ["inner", box(0.25, 0.25, 0.1).slice(0, 3)], ["inner", box(0.25, 0.25, 0.1).slice(2).reverse()], ["outer", box(0.5, 0.5, 0.1)]]),
    );
    expect(s.buildings.map((b) => [b.id, b.rings.length, b.heightM])).toEqual([["osm:relation:5", 2, 20], ["osm:relation:5:1", 1, 20], ["osm:way:9", 1, null]]);
    expect(s).toMatchObject({ complete: true, notes: [] });
  });
  it("fall back to their own outline when the relation does not close", () => {
    const s = scene(way(500, { building: "yes" }, box(0.2, 0.2, 0.2)), rel(5, { building: "yes" }, [["outer", box(0.2, 0.2, 0.2)], ["outer", [p(0.6, 0.6), null, p(0.7, 0.7)]]]));
    expect(s.buildings.map((b) => b.id)).toContain("osm:way:500");
    expect(s.notes.join()).toContain("unusable geometry");
  });
  it("are not taken from plans, ruins or groups", () => {
    const tags = ["no", "construction", "demolished", "ruins"].map((building, i) => way(i + 1, { building }, box(0.1 + i / 10, 0.1, 0.05)));
    const site = { ...rel(8, { building: "yes" }, [["outer", box(0.5, 0.5, 0.1)]]), tags: { type: "site", building: "yes" } };
    expect(scene(...tags, site, way(20, { building: "yes", location: "underground" }, box(0.8, 0.1, 0.1))).buildings).toEqual([]);
  });
  it("say when they are only a roof, and no other kind", () => {
    const s = scene(rel(5, { building: "roof", height: "6" }, [["outer", box(0.1, 0.1, 0.1)], ["outer", box(0.1, 0.3, 0.1)]]), way(1, { building: "roof", layer: "1" }, box(0.3, 0.1, 0.1)), way(2, { building: "yes", "building:part": "roof" }, box(0.5, 0.1, 0.1)), way(3, { building: "garage" }, box(0.7, 0.1, 0.1)));
    expect(s.buildings.map((b) => [b.id, b.heightM, "kind" in b && b.kind])).toEqual([["osm:relation:5", 6, "roof"], ["osm:relation:5:1", 6, "roof"], ["osm:way:1", null, "roof"], ["osm:way:2", null, false], ["osm:way:3", null, false]]);
  });
});

describe("parts of buildings", () => {
  const part = (id: number, tags: object, ring: P[]) => way(id, { "building:part": "yes", ...tags }, ring);
  const strip = (x: number, y: number, wide: number, deep: number) => [p(x, y), p(x + wide, y), p(x + wide, y + deep), p(x, y + deep), p(x, y)];
  const only = (...elements: unknown[]) => scene(...elements).buildings[0];

  it("come with their edges above the ground, in metres or storeys, and stand in for the outline when they are all of it", () => {
    const b = only(way(1, { building: "yes", height: "90" }, box(0.2, 0.2, 0.2)), part(2, { "building:levels": "4" }, box(0.2, 0.2, 0.2)), part(3, { height: "90 m", min_height: "12", "building:min_level": "2" }, box(0.25, 0.25, 0.1)), part(4, { height: "20", "building:min_level": "4" }, box(0.21, 0.21, 0.02)), part(5, {}, box(0.36, 0.36, 0.02)));
    expect(b).toMatchObject({ id: "osm:way:1", heightM: 90, partsCover: true });
    expect(b.parts!.map(({ rings, ...q }) => [rings[0][0], q])).toEqual([
      [at(p(0.2, 0.2)), { heightM: 12, heightSource: "levels" }], [at(p(0.25, 0.25)), { heightM: 90, heightSource: "published", fromM: 12 }],
      [at(p(0.21, 0.21)), { heightM: 20, heightSource: "published", fromM: 12 }], [at(p(0.36, 0.36)), { heightM: null, heightSource: "unknown" }],
    ]);
  });
  it("leave the outline standing below nine tenths of it", () => {
    const cover = (wide: number) => only(way(1, { building: "yes" }, box(0.2, 0.2, 0.2)), part(2, { height: "9" }, strip(0.2, 0.2, wide, 0.2))).partsCover;
    expect([cover(0.17), cover(0.19)]).toEqual([undefined, true]);
  });
  it("leave the outline standing when all of them hang higher than the building begins", () => {
    const b = (tags: object, from: string) => only(way(1, { building: "yes", height: "30", ...tags }, box(0.2, 0.2, 0.2)), part(2, { height: "28", min_height: from }, box(0.2, 0.2, 0.2)));
    expect(b({}, "22")).not.toHaveProperty("partsCover");
    expect(b({ min_height: "16" }, "16")).toMatchObject({ fromM: 16, partsCover: true });
  });
  it("leave the outline standing when none of them is about as high as the building is mapped", () => {
    // A tower of which only the base is mapped as a part, or a car park that reaches a little beyond it.
    const b = (tags: object, ...heights: (object | undefined)[]) => only(way(1, { building: "yes", ...tags }, box(0.2, 0.2, 0.2)), ...heights.map((t, i) => part(2 + i, t ?? {}, box(0.2, 0.2, 0.2))));
    expect(b({ "building:levels": "37" }, { "building:levels": "7" })).toMatchObject({ heightM: 111, parts: [{ heightM: 21 }] });
    const covered = (...of: Parameters<typeof b>) => b(...of).partsCover;
    expect([covered({ height: "100" }, { height: "21" }), covered({ height: "100" }, { height: "21" }, { height: "89" }), covered({ height: "100" }, { height: "21" }, { height: "91" }), covered({ height: "100" }, { height: "130" })]).toEqual([undefined, undefined, true, true]);
    // Heights worked out from storeys count like told ones, on both sides.
    expect([covered({ "building:levels": "37" }, { "building:levels": "7" }), covered({ height: "111" }, { "building:levels": "7" }), covered({ "building:levels": "37" }, { "building:levels": "36" })]).toEqual([undefined, undefined, true]);
    // A part without a height is as high as the building; and a building without one says nothing against its parts.
    expect([covered({ height: "100" }, { height: "21" }, undefined), covered({}, { height: "4" })]).toEqual([true, true]);
  });
  it("leave the outline standing past the window's edge, where some may be missing", () => {
    for (const [x, y] of [[-0.2, 0.4], [0.95, 0.4], [0.4, -0.2], [0.4, 0.95]]) {
      const b = only(way(1, { building: "yes" }, box(x, y, 0.25)), part(2, { height: "9" }, box(x, y, 0.25)));
      expect(b).toMatchObject({ parts: [{ heightM: 9 }] });
      expect(b, `${x}, ${y}`).not.toHaveProperty("partsCover");
    }
  });
  it("go to the smallest building that holds them, and to none when they lie in none", () => {
    const s = scene(way(1, { building: "yes" }, box(0.2, 0.2, 0.4)), way(2, { building: "yes" }, box(0.3, 0.3, 0.1)), part(3, { height: "9" }, box(0.32, 0.32, 0.05)), part(4, { height: "8" }, box(0.5, 0.5, 0.05)), part(5, { height: "7" }, box(0.8, 0.8, 0.05)));
    expect(s.buildings.map((b) => [b.id, b.parts?.map((q) => q.heightM)])).toEqual([["osm:way:1", [8]], ["osm:way:2", [9]]]);
    expect(s.notes).toEqual(["1 mapped parts of buildings lie in no mapped building and are left out."]);
  });
  it("are not a small building's when they reach far beyond it, even if they lie over it", () => {
    // A base under two houses, mapped with the wider one: the middle of the base lies in the small house.
    const base = part(3, { height: "9" }, box(0.3, 0.3, 0.3)), small = way(1, { building: "yes" }, box(0.42, 0.42, 0.06));
    const s = scene(small, way(2, { building: "yes" }, box(0.28, 0.28, 0.34)), base);
    expect(s.buildings.map((b) => [b.id, b.parts?.length, b.partsCover])).toEqual([["osm:way:1", undefined, undefined], ["osm:way:2", 1, undefined]]);
    const alone = scene(small, base);
    expect(alone.buildings[0]).not.toHaveProperty("parts");
    expect(alone.notes).toEqual(["1 mapped parts of buildings lie in no mapped building and are left out."]);
    // The cell is about a kilometre wide: 0.01 of it is some 10 m, 0.03 some 30 m.
    const beyond = (more: number) => [strip(0.3, 0.3, 0.1 + more, 0.1), strip(0.3 - more, 0.3, 0.1 + more, 0.1), strip(0.3, 0.3, 0.1, 0.1 + more), strip(0.3, 0.3 - more, 0.1, 0.1 + more)]
      .map((ring) => only(way(1, { building: "yes" }, box(0.3, 0.3, 0.1)), part(2, { height: "9" }, ring)).parts?.length);
    expect([beyond(0.01), beyond(0.03)]).toEqual([[1, 1, 1, 1], [undefined, undefined, undefined, undefined]]);
    // 18 m and 20 m, eastwards as well as northwards.
    const [east, north] = [111_320 * Math.cos((S * Math.PI) / 180) * (E - W), 111_320 * (N - S)];
    const by = (m: number) => [strip(0.3, 0.3, 0.1 + m / east, 0.1), strip(0.3, 0.3, 0.1, 0.1 + m / north)].map((ring) => only(way(1, { building: "yes" }, box(0.3, 0.3, 0.1)), part(2, { height: "9" }, ring)).parts?.length);
    expect([by(18), by(20)]).toEqual([[1, 1], [undefined, undefined]]);
  });
  it("are left out, and cover nothing, when their edges leave nothing between them", () => {
    const s = scene(way(1, { building: "yes" }, box(0.2, 0.2, 0.2)), part(2, { height: "9" }, strip(0.2, 0.2, 0.1, 0.2)), part(3, { "building:levels": "3", "building:min_level": "3" }, strip(0.3, 0.2, 0.1, 0.2)), part(4, { "building:min_level": "1" }, box(0.3, 0.2, 0.05)), part(5, { height: "4.1", min_height: "4" }, box(0.3, 0.3, 0.05)));
    expect(s.buildings[0].parts!.map((q) => q.heightM)).toEqual([9]);
    expect(s.buildings[0]).not.toHaveProperty("partsCover");
    expect(s.notes).toEqual(["3 mapped parts of buildings are left out: they say no height between their lower and upper edge."]);
  });
  it("round a courtyard belong to the building, not to what stands in the yard", () => {
    const [outer, yard] = [box(0.2, 0.2, 0.4), box(0.3, 0.3, 0.2)];
    const s = scene(rel(1, { building: "yes" }, [["outer", outer], ["inner", yard]]), way(2, { building: "yes" }, box(0.35, 0.35, 0.1)), rel(3, { "building:part": "yes", height: "9" }, [["outer", outer], ["inner", yard]]));
    expect(s.buildings.map((b) => [b.id, b.parts?.length, b.partsCover])).toEqual([["osm:relation:1", 1, true], ["osm:way:2", undefined, undefined]]);
  });
  it("in a courtyard are not the building's, and their own courtyards are not covered", () => {
    const [outer, yard] = [box(0.2, 0.2, 0.4), box(0.3, 0.3, 0.2)];
    const s = scene(rel(1, { building: "yes" }, [["outer", outer], ["inner", yard]]), part(2, { height: "9" }, box(0.35, 0.35, 0.05)));
    expect([s.buildings[0].parts, s.notes]).toEqual([undefined, ["1 mapped parts of buildings lie in no mapped building and are left out."]]);
    const open = scene(way(1, { building: "yes" }, outer), rel(3, { "building:part": "yes", height: "9" }, [["outer", outer], ["inner", yard]]));
    expect([open.buildings[0].parts?.[0].rings.length, open.buildings[0].partsCover]).toEqual([2, undefined]);
  });
  it("made of several outlines all come", () => {
    const s = scene(way(1, { building: "yes" }, box(0.2, 0.2, 0.3)), rel(2, { "building:part": "yes", height: "9" }, [["outer", box(0.2, 0.2, 0.1)], ["outer", box(0.35, 0.35, 0.1)]]));
    expect(s.buildings[0].parts!.map((q) => q.rings[0][0])).toEqual([at(p(0.2, 0.2)), at(p(0.35, 0.35))]);
  });
  it("are no ground, also when a lawn is mapped on them", () => {
    const s = scene(way(1, { building: "yes" }, box(0.2, 0.2, 0.3)), part(2, { height: "9", leisure: "garden" }, box(0.2, 0.2, 0.1)));
    expect([s.areas, s.buildings[0].parts?.length]).toEqual([[], 1]);
  });
  it("begin at the ground when their lowest storey is no number", () => {
    const from = (level: string) => only(way(1, { building: "yes" }, box(0.2, 0.2, 0.3)), part(2, { height: "9", "building:min_level": level }, box(0.2, 0.2, 0.1))).parts![0].fromM;
    expect([from("2"), from("0;1"), from("-1"), from("1.5"), from("ground")]).toEqual([6, undefined, undefined, undefined, undefined]);
  });
  it("made of several ways hang where they are mapped, and so do buildings", () => {
    const s = scene(rel(1, { building: "yes", height: "40", min_height: "8" }, [["outer", box(0.2, 0.2, 0.2)]]), rel(2, { "building:part": "yes", height: "40", "building:min_level": "4" }, [["outer", box(0.2, 0.2, 0.2)]]));
    expect(s.buildings[0]).toMatchObject({ fromM: 8, parts: [{ heightM: 40, fromM: 12 }] });
  });
  it("are never what is mapped as a building at the same time", () => {
    const s = scene(way(1, { building: "yes" }, box(0.2, 0.2, 0.3)), way(2, { building: "yes", "building:part": "yes", height: "9" }, box(0.3, 0.3, 0.1)));
    expect(s.buildings.map((b) => [b.id, b.heightM, b.parts])).toEqual([["osm:way:1", null, undefined], ["osm:way:2", 9, undefined]]);
  });
  it("may share their edge with the building, in either way round", () => {
    const outer = box(0.2, 0.2, 0.2);
    // The building's own way is the edge of a part made of members: the building stays. And the other way round the part stays.
    const s = scene(way(500, { building: "yes" }, outer), rel(5, { "building:part": "yes", height: "9" }, [["outer", outer]]), way(600, { "building:part": "yes", height: "7" }, box(0.6, 0.6, 0.1)), rel(6, { building: "yes" }, [["outer", box(0.6, 0.6, 0.1)]]));
    expect(s.buildings.map((b) => [b.id, b.parts?.map((q) => q.heightM)])).toEqual([["osm:relation:6", [7]], ["osm:way:500", [9]]]);
    const twice = scene(way(1, { building: "yes" }, outer), way(700, { "building:part": "yes", height: "9" }, outer), rel(7, { "building:part": "yes", height: "9" }, [["outer", outer]]));
    expect(twice.buildings[0].parts).toHaveLength(1);
    // A part that is mapped as a ruin takes its own ways with it too, whether it says a height or not.
    const ruin = scene(way(1, { building: "yes" }, outer), way(700, { "building:part": "yes", height: "9" }, outer), rel(7, { "building:part": "yes", ruins: "yes" }, [["outer", outer]]));
    expect(ruin.buildings[0].parts?.map((q) => q.heightM)).toEqual([null]);
  });
  it("are not taken from below the street, from a no, or from a shape that crosses itself", () => {
    const s = scene(way(1, { building: "yes" }, box(0.2, 0.2, 0.2)), part(2, { location: "underground" }, box(0.2, 0.2, 0.1)), way(3, { "building:part": "no" }, box(0.2, 0.2, 0.1)), part(4, {}, [p(0.2, 0.2), p(0.3, 0.3), p(0.3, 0.2), p(0.2, 0.3), p(0.2, 0.2)]));
    expect(s.buildings).toEqual([{ id: "osm:way:1", rings: [box(0.2, 0.2, 0.2).map(at)], heightM: null, heightSource: "unknown" }]);
    expect(s.notes).toEqual(["1 mapped shapes with unusable geometry are left out."]);
  });
});

it("lets a bridge mapped as a building stand only where it says how high it begins, and a ruin only where it says how high it is", () => {
  const list: [object, boolean][] = [
    [{ building: "bridge" }, false], [{ building: "bridge", height: "9" }, false], [{ building: "bridge", height: "9", min_height: "5" }, true], [{ building: "bridge", "building:min_level": "2" }, true],
    [{ building: "yes", ruins: "yes" }, false], [{ building: "temple", ruins: "column" }, false], [{ building: "yes", ruins: "yes", min_height: "5" }, false], [{ building: "yes", ruins: "yes", height: "15" }, true], [{ building: "tower", ruins: "yes", "building:levels": "3" }, true], [{ building: "yes", ruins: "no" }, true],
  ];
  for (const [tags, stands] of list) for (const one of [way(1, tags, box(0.2, 0.2, 0.2)), rel(1, tags as Record<string, string>, [["outer", box(0.2, 0.2, 0.2)]])]) {
    const s = scene(one);
    expect(s.buildings.length, JSON.stringify(tags)).toBe(Number(stands));
    expect(s.notes.filter((n) => n.includes("ruins")), JSON.stringify(tags)).toEqual(stands ? [] : ["1 ruins and bridges that are mapped as buildings are left out: they do not say how high they are or begin."]);
  }
});

describe("bridges and ruins that do not say enough themselves", () => {
  const part = (id: number, tags: object, ring: P[]) => way(id, { "building:part": "yes", ...tags }, ring);
  const both = (tags: Record<string, string>) => [way(1, tags, box(0.2, 0.2, 0.2)), rel(1, tags, [["outer", box(0.2, 0.2, 0.2)]])];
  const LEFT = "1 ruins and bridges that are mapped as buildings are left out: they do not say how high they are or begin.";

  it("are drawn from the parts that say how high they are, and never from their outline", () => {
    // The Rialto Bridge is mapped like the first, Trajan's Column like the second.
    for (const tags of [{ building: "bridge", layer: "1" }, { building: "yes", ruins: "yes" }, { building: "bridge", height: "16" }] as Record<string, string>[]) for (const one of both(tags)) {
      const s = scene(one, part(2, { height: "9", min_height: "2" }, box(0.22, 0.22, 0.05)), part(3, { height: "14", min_height: "6" }, box(0.3, 0.3, 0.05)));
      expect(s.buildings, JSON.stringify(tags)).toMatchObject([{ id: `osm:${one.type}:1`, partsCover: true, parts: [{ heightM: 9, fromM: 2 }, { heightM: 14, fromM: 6 }] }]);
      expect(s.notes).toEqual([]);
    }
  });
  it("take no part without a height: it would be as high as something nobody knows", () => {
    for (const one of both({ building: "yes", ruins: "yes" })) {
      const none = scene(one, part(2, {}, box(0.22, 0.22, 0.05)));
      expect([none.buildings, none.notes.slice(-2)]).toEqual([[], [LEFT, "1 mapped parts of buildings lie in no mapped building and are left out."]]);
      const some = scene(one, part(2, {}, box(0.22, 0.22, 0.05)), part(3, { height: "5" }, box(0.3, 0.3, 0.05)));
      expect(some.buildings.map((b) => b.parts?.map((q) => q.heightM))).toEqual([[5]]);
      const around = scene(one, way(9, { building: "yes", height: "20" }, box(0.1, 0.1, 0.4)), part(2, {}, box(0.22, 0.22, 0.05)));
      expect(around.buildings.map((b) => [b.id, b.parts?.length])).toEqual([["osm:way:9", 1]]);
    }
  });
  it("are left out when all that has a height is too small or too high to be drawn, for then the outline would be", () => {
    // The engine draws nothing under 0.05 m2, the limit here is twice that: 0.00031 of the cell is a square of 31 cm, 0.00034 one of 34 cm.
    for (const one of both({ building: "yes", ruins: "yes" })) expect([0.00031, 0.00034].map((size) => scene(one, part(2, { height: "5" }, box(0.22, 0.22, size))).buildings.length)).toEqual([0, 1]);
    expect(["999", "1100"].map((height) => scene(way(1, { building: "bridge" }, box(0.2, 0.2, 0.2)), part(2, { height }, box(0.22, 0.22, 0.05))).buildings.length)).toEqual([1, 0]);
  });
  it("are drawn from their parts alone past the window's edge too, where other buildings keep their outline", () => {
    for (const [x, y] of [[-0.2, 0.4], [0.95, 0.4], [0.4, -0.2], [0.4, 0.95]]) for (const tags of [{ building: "bridge" }, { building: "yes", ruins: "yes" }]) {
      const s = scene(way(1, tags, box(x, y, 0.25)), part(2, { height: "9" }, box(x + 0.1, y + 0.1, 0.05)));
      expect(s.buildings, `${x}, ${y}`).toMatchObject([{ id: "osm:way:1", partsCover: true, parts: [{ heightM: 9 }] }]);
    }
  });
  it("made of several outlines are left out or drawn from parts one by one", () => {
    const s = scene(rel(1, { building: "yes", ruins: "yes" }, [["outer", box(0.2, 0.2, 0.1)], ["outer", box(0.4, 0.4, 0.1)], ["outer", box(0.6, 0.6, 0.1)]]), part(2, { height: "5" }, box(0.42, 0.42, 0.05)));
    expect(s.buildings).toMatchObject([{ rings: [box(0.4, 0.4, 0.1).map(at)], partsCover: true, parts: [{ heightM: 5 }] }]);
    expect(s.notes).toEqual([LEFT.replace("1", "2")]);
  });
  it("leave the ways of their outline alone, which can be buildings that do say it", () => {
    const outer = box(0.2, 0.2, 0.2);
    const s = scene(way(500, { building: "yes", ruins: "crepidoma", height: "0.3" }, outer), rel(5, { building: "yes", ruins: "yes" }, [["outer", outer]]));
    expect(s.buildings.map((b) => [b.id, b.heightM])).toEqual([["osm:way:500", 0.3]]);
  });
});

describe("areas and waterways", () => {
  it("are told apart by what one sees on the ground", () => {
    const list: [object, string | null][] = [
      [{ natural: "water" }, "water"], [{ landuse: "basin" }, "water"], [{ leisure: "park" }, "grass"], [{ landuse: "forest" }, "wood"], [{ natural: "beach" }, "sand"], [{ place: "square" }, "paved"],
      [{ leisure: "pitch", sport: "tennis" }, "paved"], [{ leisure: "pitch", sport: "soccer" }, "grass"], [{ highway: "pedestrian", area: "yes" }, "paved"], [{ highway: "pedestrian" }, null],
      [{ natural: "water", tunnel: "yes" }, null], [{ leisure: "park", layer: "-1" }, null], [{ building: "yes" }, null],
      [{ natural: "heath" }, "grass"], [{ landuse: "meadow" }, "grass"], [{ natural: "coastline" }, null], [{ natural: "bay" }, null], [{ natural: "glacier" }, null], [{ landuse: "construction" }, null],
    ];
    for (const [tags, kind] of list) expect(areaKind(tags as Record<string, string>), JSON.stringify(tags)).toBe(kind);
  });
  it("end at the window, islands kept", () => {
    const s = scene(rel(7, { natural: "water" }, [["outer", box(-5, -5, 5.5)], ["inner", box(0.1, 0.1, 0.1)]]));
    const [w, sth, e, n]: Box = windowOf(CELL);
    expect(s.areas).toHaveLength(1);
    expect(s.areas[0]).toMatchObject({ id: "osm:relation:7", kind: "water" });
    for (const [x, y] of s.areas[0].rings.flat()) expect(x >= w && x <= e && y >= sth && y <= n).toBe(true);
    const wet = (x: number, y: number) => within([p(x, y).lon, p(x, y).lat], s.areas[0].rings);
    expect([wet(0.3, 0.3), wet(0.15, 0.15), wet(0.7, 0.3)]).toEqual([true, false, false]);
  });
  it("leave a lake out, and say so, when its shore does not close", () => {
    const s = scene(rel(7, { natural: "water" }, [["outer", box(0, 0, 0.5).slice(0, 3)]]), { type: "relation", id: 8 });
    expect(s).toMatchObject({ areas: [], complete: false });
    expect(s.notes.join(" ")).toMatch(/1 water areas are left out.*1 very large areas/);
  });
  it("have river lines only outside water and above ground", () => {
    const s = scene(way(1, { waterway: "river", width: "30" }, [p(0.1, 0.5), p(0.9, 0.5)]), way(2, { natural: "water" }, box(0.4, 0.4, 0.2)), way(3, { waterway: "stream", tunnel: "culvert" }, [p(0.1, 0.2), p(0.9, 0.2)]));
    expect(s.lines).toHaveLength(2);
    expect(new Set(s.lines.map((l) => l.id)).size).toBe(2);
    expect(s.lines[0]).toMatchObject({ kind: "river", widthM: 30, coordinates: [at(p(0.1, 0.5)), [expect.closeTo(p(0.4, 0.5).lon, 6), expect.closeTo(p(0.4, 0.5).lat, 6)]] });
  });
  it("make no lawn of an island whose coast is one closed way", () => {
    // Land on the left: anticlockwise round an island, clockwise round a lagoon.
    const island = scene(way(9, { natural: "coastline" }, box(0.3, 0.3, 0.3)));
    expect(island.areas.map((a) => [a.id, a.kind])).toEqual([["osm:coastline", "water"]]);
    const wet = (x: number, y: number) => within([p(x, y).lon, p(x, y).lat], island.areas[0].rings);
    expect([wet(0.45, 0.45), wet(0.1, 0.1)]).toEqual([false, true]);
    const lagoon = scene(way(9, { natural: "coastline" }, box(0.3, 0.3, 0.3).reverse()));
    expect(lagoon.areas.map((a) => a.kind)).not.toContain("grass");
  });
  it("take the sea from the coast, or say why it is missing", () => {
    const sea = scene(way(1, { natural: "coastline" }, [p(0.5, -2), p(0.5, 2)]));
    expect(sea).toMatchObject({ complete: true, areas: [{ id: "osm:coastline", kind: "water" }] });
    expect(within([p(0.8, 0.5).lon, p(0.8, 0.5).lat], sea.areas[0].rings)).toBe(true);
    const open = scene(way(1, { natural: "coastline" }, [p(0.5, -2), p(0.5, 0.5)]));
    expect(open).toMatchObject({ complete: false, areas: [] });
    expect(open.notes.join()).toContain("The sea is left out");
  });
});

it("places trees, signals and lamps inside the window only", () => {
  const point = (id: number, tags: object, q: P) => ({ type: "node", id, ...q, tags });
  const s = scene(point(1, { natural: "tree", height: "12", diameter_crown: "6", genus: "Pinus" }, p(0.5, 0.5)), point(2, { natural: "tree", leaf_type: "broadleaved" }, p(0.6, 0.5)), point(3, { natural: "tree" }, p(3, 0.5)),
    point(4, { highway: "traffic_signals" }, p(0.2, 0.2)), point(5, { highway: "street_lamp" }, p(0.3, 0.2)));
  expect(s.trees).toEqual([[...at(p(0.5, 0.5)), 12, 6, 2], [...at(p(0.6, 0.5)), null, null, 1]]);
  expect(s.signals).toEqual([[...at(p(0.2, 0.2)), 4]]);
  expect(s.lamps).toEqual([at(p(0.3, 0.2))]);
});

describe("fitScene", () => {
  const full = scene(
    way(1, { highway: "primary" }, [p(0, 0), p(1, 1)]), way(2, { building: "yes", min_height: "3" }, box(0.1, 0.1, 0.1)), way(3, { natural: "water" }, box(0.3, 0.1, 0.1)),
    way(4, { "building:part": "yes" }, box(0.1, 0.1, 0.1)), way(5, { "building:part": "yes", min_height: "3" }, box(0.1, 0.1, 0.1)),
    ...["park", "garden"].map((leisure, i) => way(10 + i, { leisure }, box(0.1 + i / 5, 0.5, 0.1))), way(20, { natural: "wood" }, box(0.5, 0.5, 0.1)), way(21, { natural: "sand" }, box(0.7, 0.5, 0.1)), way(22, { place: "square" }, box(0.1, 0.8, 0.1)),
    { type: "node", id: 30, ...p(0.5, 0.1), tags: { natural: "tree" } }, { type: "node", id: 31, ...p(0.5, 0.1), tags: { highway: "street_lamp" } },
  );
  const whole = JSON.stringify(full);
  it("leaves a scene alone that fits", () => {
    expect(fitScene(full)).toBe(whole);
    expect(full.complete).toBe(true);
    expect(MAX_SCENE_BYTES).toBeLessThan(4_500_000);
  });
  it("gives up lamps, trees, the parts of buildings, grass, wood, sand and paved ground, in that order, and never streets, buildings or water", () => {
    const seen: string[] = [];
    let last = whole.length;
    for (let most = whole.length; ; most--) {
      const text = fitScene(full, most);
      if (!text) break;
      expect(Buffer.byteLength(text)).toBeLessThanOrEqual(most);
      if (text.length === last) continue;
      last = text.length;
      const s = JSON.parse(text);
      expect([s.roads.length, s.buildings.length, s.complete]).toEqual([1, 1, false]);
      expect(s.buildings[0].fromM).toBe(3);
      expect("partsCover" in s.buildings[0]).toBe("parts" in s.buildings[0]);
      expect(s.notes.at(-1)).toContain("too full for one reply");
      seen.push([s.lamps.length && "lamps", s.trees.length && "trees", s.buildings[0].parts && "parts", ...new Set(s.areas.map((a: { kind: string }) => a.kind))].filter(Boolean).sort().join(" "));
    }
    // One item weighs less than the note about it, so the first steps here come together.
    const order = ["grass parts paved sand trees water wood", "grass parts paved sand water wood", "grass paved sand water wood", "paved sand water wood", "paved sand water", "paved water", "water"];
    expect(seen.length).toBeGreaterThan(1);
    expect(seen).toEqual(order.filter((k) => seen.includes(k)));
    expect(seen.at(-1)).toBe("water");
  });
  it("gives up a bridge or a ruin with its parts, when only they say what it is", () => {
    const parts = Array.from({ length: 20 }, (_, i) => way(10 + i, { "building:part": "yes", height: "9", min_height: "4" }, box(0.21 + i / 200, 0.21, 0.004)));
    const s = scene(way(1, { building: "bridge", height: "9" }, box(0.2, 0.2, 0.2)), way(2, { building: "yes", height: "9" }, box(0.6, 0.2, 0.1)), way(3, { "building:part": "yes", height: "9" }, box(0.6, 0.2, 0.1)), ...parts);
    expect(s.buildings.map((b) => [b.id, b.parts?.length, b.partsCover])).toEqual([["osm:way:1", 20, true], ["osm:way:2", 1, true]]);
    const less = JSON.parse(fitScene(s, 1500)!);
    expect(less.buildings).toEqual([{ id: "osm:way:2", rings: [box(0.6, 0.2, 0.1).map(at)], heightM: 9, heightSource: "published" }]);
    expect(less.notes.at(-1)).toContain("the parts of buildings, with the ruins and bridges that only they describe");
  });
  it("gives no text rather than half a city", () => {
    expect(fitScene(full, 500)).toBeNull();
  });
});
