import { describe, expect, it } from "vitest";
import { windowOf } from "./grid";
import { buildMapQuery, MapError, mergeElements, readMapReply } from "./osm";

const AT = "2026-12-23T07:00:00Z";
const line = [{ lat: 1, lon: 2 }, { lat: 1, lon: 3 }, { lat: 2, lon: 3 }];
const reply = (elements: unknown[], extra: object = {}) => ({ version: 0.6, osm3s: { timestamp_osm_base: AT }, elements, ...extra });
const way = (id: number, tags: object, geometry: unknown[] = line) => ({ type: "way", id, bounds: {}, nodes: geometry.map((_, i) => i + 1), tags, geometry });

describe("buildMapQuery", () => {
  const q = buildMapQuery(windowOf({ cx: -9399, cy: 3363 }));
  it("asks one box, with the publisher's own limits, for what the scene has a place for", () => {
    expect(q).toMatch(/\[bbox:30\.\d{7},-97\.\d{7},30\.\d{7},-97\.\d{7}\]/);
    for (const s of ["[timeout:25]", "[maxsize:", "motorway_link", "living_street", "natural=tree", "street_lamp", "traffic_signals", "coastline", "waterway", "amenity=parking", "rel[type=multipolygon]", 'way.w["building:part"]["building:part"!=no];', 'rel.r["building:part"]["building:part"!=no];', "out geom qt"]) expect(q).toContain(s);
  });
  it("does not ask for what would only be thrown away", () => {
    for (const s of ["footway)$\"];", "cycleway", "railway", "barrier", "power", "bench"]) expect(q).not.toContain(s);
  });
});

describe("readMapReply", () => {
  it("keeps node numbers and shapes, and of the tags only those the scene is made from", () => {
    const { elements, observedAt, broken } = readMapReply(reply([
      way(1, { building: "yes", height: "12", "addr:housenumber": "5", "contact:phone": "+1", owner: "x", name: "Cafe", amenity: "cafe" }),
      { type: "node", id: 2, lat: 5, lon: 6, tags: { natural: "tree", species: "Quercus", note: "by me" } },
      { type: "relation", id: 3, tags: { type: "multipolygon", building: "yes", name: "x" }, members: [
        { type: "way", ref: 9, role: "outer", geometry: [line[0], null, line[1]] }, { type: "way", ref: 10, role: "inner" }, { type: "node", ref: 8, role: "entrance", lat: 1, lon: 1 }] },
      { type: "relation", id: 4 },
    ]));
    expect([observedAt, broken]).toEqual([AT, 0]);
    expect(elements).toEqual([
      { type: "way", id: 1, tags: { building: "yes", height: "12" }, nodes: [1, 2, 3], line: [[2, 1], [3, 1], [3, 2]] },
      { type: "node", id: 2, at: [6, 5], tags: { natural: "tree", species: "Quercus" } },
      { type: "relation", id: 3, tags: { type: "multipolygon", building: "yes" }, members: [{ ref: 9, role: "outer", line: [[2, 1], null, [3, 1]] }, { ref: 10, role: "inner", line: [null] }] },
      { type: "relation", id: 4, tags: {}, members: [] },
    ]);
  });
  it("tells an open car park from a garage", () => {
    const tags = (t: object) => readMapReply(reply([way(1, { amenity: "parking", ...t })])).elements[0].tags;
    expect(tags({})).toEqual({ parking: "surface" });
    expect(tags({ parking: "underground" })).toEqual({});
  });
  it.each([
    ["a time limit remark", reply([], { remark: "runtime error: Query timed out in \"query\" at line 1 after 26 seconds." }), true],
    ["a memory remark", reply([], { remark: "runtime error: Query run out of memory using about 128 MB of RAM." }), true],
    ["any other remark", reply([way(1, { building: "yes" })], { remark: "runtime error: open64: 2 No such file" }), false],
    ["no date", { elements: [] }, false], ["a strange date", { osm3s: { timestamp_osm_base: "today" }, elements: [] }, false],
    ["no elements", { osm3s: { timestamp_osm_base: AT } }, false], ["a page", "<html>", false], ["a list", [], false],
    ["only broken elements", reply([way(2, { building: "yes" }, [])]), false],
  ])("refuses %s", (_what, body, big) => {
    try {
      readMapReply(body);
    } catch (e) {
      expect(e).toBeInstanceOf(MapError);
      return expect((e as MapError).tooBig).toBe(big);
    }
    expect.unreachable();
  });
  it("skips a broken element, counts it and keeps the rest", () => {
    const short = { ...way(2, { building: "yes" }), nodes: [1] };
    const r = readMapReply(reply([way(3, { building: "yes" }, [{ lat: 1 }, { lat: 2 }]), way(1, { building: "yes" }), { type: "area", id: 4 }, short, { type: "node", id: 5, lat: 95, lon: 0 }]));
    expect(r.elements.map((e) => e.id)).toEqual([1]);
    expect(r.broken).toBe(4);
  });
});

it("merges the parts of a cell without counting anything twice", () => {
  const part = (...l: unknown[]) => readMapReply(reply(l)).elements;
  const node = (id: number) => ({ type: "node", id, lat: 1, lon: 1, tags: { natural: "tree" } });
  expect(mergeElements([part(way(1, {}), node(1)), part(way(1, {}), way(2, {})), part(node(1), node(3))]).map((e) => `${e.type[0]}${e.id}`)).toEqual(["w1", "n1", "w2", "n3"]);
});
