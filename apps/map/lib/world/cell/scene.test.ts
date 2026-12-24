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
  it("gives no text rather than half a city", () => {
    expect(fitScene(full, 500)).toBeNull();
  });
});
