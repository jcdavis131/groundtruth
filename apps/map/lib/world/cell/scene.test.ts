import { describe, expect, it } from "vitest";
import { parseSceneGeometry } from "@/lib/liveWorld/sceneSource";
import austin from "./__tests__/austin.json";
import { cellBox, windowOf, type Box } from "./grid";
import { readMapReply } from "./osm";
import { within } from "./rings";
import { areaKind, buildScene, fitScene, MAX_SCENE_BYTES, STEPPED } from "./scene";
import { CELL_STEPS } from "./parts";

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
});

describe("building parts", () => {
  const hall = way(1, { building: "yes" }, box(0.2, 0.2, 0.1));
  const part = (id: number, tags: object, geometry: P[]) => way(id, { "building:part": "yes", ...tags }, geometry);
  it("go to their building, which they replace only when they cover it", () => {
    const low = part(2, { height: "10" }, box(0.2, 0.2, 0.1));
    const tower = part(3, { height: "50", min_height: "10" }, box(0.22, 0.22, 0.03));
    const s = scene(hall, low, tower);
    expect(s.buildings).toHaveLength(1);
    expect(s.buildings[0]).toMatchObject({ id: "osm:way:1", heightM: null, partsCover: true });
    expect(s.buildings[0].parts!.map(({ heightM, fromM }) => [heightM, fromM])).toEqual([[10, undefined], [50, 10]]);
    const bare = scene(hall, tower).buildings[0];
    expect([bare.parts!.length, bare.partsCover]).toEqual([1, undefined]);
    // Two that lie over each other are as large as the outline together, and leave half of it open.
    const half = [p(0.2, 0.2), p(0.25, 0.2), p(0.25, 0.3), p(0.2, 0.3), p(0.2, 0.2)];
    expect(scene(hall, part(2, { height: "10" }, half), part(3, { height: "20" }, half)).buildings[0].partsCover).toBeUndefined();
    expect(s.notes).toEqual([]);
  });
  it("choose the smallest outline, but none much smaller than themselves", () => {
    const kiosk = way(5, { building: "kiosk" }, box(0.245, 0.245, 0.01));
    const s = scene(way(9, { building: "yes" }, box(0, 0, 0.6)), kiosk, hall, part(2, { height: "10" }, box(0.2, 0.2, 0.1)));
    expect(s.buildings.filter((b) => b.parts).map((b) => b.id)).toEqual(["osm:way:1"]);
  });
  it("without a building, or far beyond it, are buildings of their own", () => {
    const s = scene(hall, part(2, { height: "9", min_height: "6" }, box(0.7, 0.7, 0.1)), part(3, { "building:levels": "2" }, [p(0.2, 0.2), p(0.35, 0.2), p(0.35, 0.3), p(0.2, 0.3), p(0.2, 0.2)]));
    expect(s.buildings.map(({ id, heightM, heightSource, fromM, parts }) => [id, heightM, heightSource, fromM, parts])).toEqual([
      ["osm:way:1", null, "unknown", undefined, undefined], ["osm:way:2", 9, "published", 6, undefined], ["osm:way:3", 6, "levels", undefined, undefined]]);
  });
  it("come from relations with their courtyards, once", () => {
    const outer = box(0.2, 0.2, 0.1);
    const s = scene(hall, part(500, { height: "8" }, outer), rel(5, { "building:part": "yes", height: "8" }, [["outer", outer], ["inner", box(0.24, 0.24, 0.02)]]));
    expect(s.buildings[0].parts!.map((q) => q.rings.length)).toEqual([2]);
  });
  it("take storeys where no height is mapped, and say so", () => {
    const [q] = scene(hall, part(2, { "building:levels": "4", "building:min_level": "1", "roof:levels": "1" }, box(0.2, 0.2, 0.1))).buildings[0].parts!;
    expect(q).toMatchObject({ heightM: 15, fromM: 3, heightSource: "levels" });
  });
  it("that cannot be drawn are counted, and plans and cellars are not asked about", () => {
    const s = scene(hall, part(2, { min_height: "5" }, box(0.2, 0.2, 0.1)), part(3, { height: "5", min_height: "5" }, box(0.2, 0.2, 0.1)), part(4, { height: "1100" }, box(0.2, 0.2, 0.1)),
      part(5, { "building:part": "no" }, box(0.2, 0.2, 0.1)), part(6, { location: "underground" }, box(0.2, 0.2, 0.1)));
    expect(s.buildings[0].parts).toBeUndefined();
    expect(s.notes).toEqual(["3 mapped shapes with unusable geometry are left out."]);
  });
  it("leave a building in the air with its lower edge", () => {
    expect(scene(way(1, { building: "yes", height: "12", min_height: "5" }, box(0.2, 0.2, 0.1))).buildings[0]).toMatchObject({ heightM: 12, fromM: 5 });
  });
});

describe("pointed and round roofs", () => {
  // In a cell of a kilometre, so 0.02 is 20 m.
  const roof = (tags: object, ring = box(0.2, 0.2, 0.02)) => scene(way(1, { building: "yes", height: "30", ...tags }, ring));
  const wide = (r: { rings: number[][][] }) => Math.max(...r.rings[0].map((q) => q[0])) - Math.min(...r.rings[0].map((q) => q[0]));
  it.each(["pyramidal", "cone", "dome", "onion"])("%s: steps without a gap from the eaves to the top, inside the outline", (shape) => {
    const s = roof({ "roof:shape": shape, "roof:height": "12" });
    const [b] = s.buildings;
    expect([b.partsCover, b.heightM, s.notes]).toEqual([true, 30, [STEPPED]]);
    const [walls, ...steps] = b.parts!;
    expect([walls.heightM, walls.fromM, steps.length]).toEqual([18, undefined, 12]);
    steps.forEach((q, i) => expect([q.fromM, q.heightM]).toEqual([18 + i, 19 + i]));
    for (const q of steps) expect(wide(q)).toBeLessThanOrEqual(wide(b) * 1.0001);
    expect(wide(steps.at(-1)!)).toBeLessThan(wide(b) * (shape === "dome" ? 0.35 : 0.1));
    const [x, y] = [0, 1].map((k) => (Math.max(...steps[5].rings[0].map((q) => q[k])) + Math.min(...steps[5].rings[0].map((q) => q[k]))) / 2);
    expect([x, y]).toEqual([expect.closeTo(p(0.21, 0).lon, 6), expect.closeTo(p(0, 0.21).lat, 6)]);
  });
  it("guess the height of a dome only, and say so", () => {
    const s = roof({ "roof:shape": "dome" });
    expect(s.notes).toHaveLength(2);
    expect(s.buildings[0].parts![0].heightM).toBeCloseTo(30 - 20 / Math.sqrt(Math.PI), 0);
    expect(roof({ "roof:shape": "pyramidal" }).buildings[0].parts).toBeUndefined();
  });
  it("stay flat for other shapes, hooked outlines and roofs without a height to end at", () => {
    const hook = [p(0.2, 0.2), p(0.24, 0.2), p(0.24, 0.21), p(0.21, 0.21), p(0.21, 0.24), p(0.2, 0.24), p(0.2, 0.2)];
    for (const s of [roof({ "roof:shape": "round", "roof:height": "5" }), roof({ "roof:shape": "gabled", "roof:height": "5" }), roof({ "roof:shape": "constructor", "roof:height": "5" }),
      roof({ "roof:shape": "dome" }, hook), roof({ "roof:shape": "dome", height: "" })]) expect([s.buildings[0].parts, s.notes]).toEqual([undefined, []]);
  });
  it("are thicker above 24 m, and end where a cell has too many", () => {
    expect(roof({ "roof:shape": "cone", "roof:height": "29" }).buildings[0].parts).toHaveLength(25);
    const many = Array.from({ length: 80 }, (_, i) => way(i + 1, { building: "yes", height: String(20 + i), "roof:shape": "cone", "roof:height": "12" }, box((i % 10) / 11, Math.floor(i / 10) / 11, 0.02)));
    const s = scene(...many);
    const stepped = s.buildings.filter((b) => b.parts);
    expect(stepped).toHaveLength(Math.floor(CELL_STEPS / 12));
    expect(Math.min(...stepped.map((b) => b.heightM!))).toBe(100 - stepped.length);
    expect(s.notes.at(-1)).toContain("14 pointed or round roofs are drawn flat");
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
    way(1, { highway: "primary" }, [p(0, 0), p(1, 1)]), way(2, { building: "yes" }, box(0.1, 0.1, 0.1)), way(3, { natural: "water" }, box(0.3, 0.1, 0.1)),
    ...["park", "garden"].map((leisure, i) => way(10 + i, { leisure }, box(0.1 + i / 5, 0.5, 0.1))), way(20, { natural: "wood" }, box(0.5, 0.5, 0.1)), way(21, { natural: "sand" }, box(0.7, 0.5, 0.1)), way(22, { place: "square" }, box(0.1, 0.8, 0.1)),
    { type: "node", id: 30, ...p(0.5, 0.1), tags: { natural: "tree" } }, { type: "node", id: 31, ...p(0.5, 0.1), tags: { highway: "street_lamp" } },
  );
  const whole = JSON.stringify(full);
  it("leaves a scene alone that fits", () => {
    expect(fitScene(full)).toBe(whole);
    expect(full.complete).toBe(true);
    expect(MAX_SCENE_BYTES).toBeLessThan(4_500_000);
  });
  it("gives up lamps, trees, grass, wood, sand and paved ground, in that order, and never streets, buildings or water", () => {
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
      expect(s.notes.at(-1)).toContain("too full for one reply");
      seen.push([s.lamps.length && "lamps", s.trees.length && "trees", ...new Set(s.areas.map((a: { kind: string }) => a.kind))].filter(Boolean).sort().join(" "));
    }
    // One item weighs less than the note about it, so the first steps here come together.
    const order = ["grass paved sand trees water wood", "grass paved sand water wood", "paved sand water wood", "paved sand water", "paved water", "water"];
    expect(seen.length).toBeGreaterThan(1);
    expect(seen).toEqual(order.filter((k) => seen.includes(k)));
    expect(seen.at(-1)).toBe("water");
  });
  it("gives up building parts before anything else, and keeps the outlines", () => {
    const s = scene(way(1, { building: "yes" }, box(0.1, 0.1, 0.1)), ...Array.from({ length: 20 }, (_, i) => way(2 + i, { "building:part": "yes", height: String(9 + i) }, box(0.1, 0.1, 0.1))), { type: "node", id: 31, ...p(0.5, 0.1), tags: { highway: "street_lamp" } });
    const less = JSON.parse(fitScene(s, JSON.stringify(s).length - 1)!);
    expect(less.buildings).toEqual([{ id: "osm:way:1", rings: s.buildings[0].rings, heightM: null, heightSource: "unknown" }]);
    expect([less.lamps.length, less.complete, less.notes]).toEqual([1, false, ["Left out, because this cell is too full for one reply: building parts."]]);
  });
  it("gives no text rather than half a city", () => {
    expect(fitScene(full, 500)).toBeNull();
  });
});
