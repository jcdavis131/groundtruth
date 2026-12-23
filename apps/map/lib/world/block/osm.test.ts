import { describe, expect, it } from "vitest";
import { BLOCK_M, boxAround, fromUtm, type GroupId } from "./grid";
import { buildMapQuery, cutMap, MapError, readMapReply, type MapElement } from "./osm";

const G: GroupId = { epsg: 32614, gx: 776, gy: 4186 };
const X0 = G.gx * 800, Y0 = G.gy * 800;
const AT = "2026-12-23T07:00:00Z";
/** A point given in metres from the group's south-west corner. */
const p = (x: number, y: number) => { const [lon, lat] = fromUtm(X0 + x, Y0 + y, G.epsg); return { lat: Number(lat.toFixed(7)), lon: Number(lon.toFixed(7)) }; };
const ring = (x: number, y: number, w: number, h = w) => [p(x, y), p(x + w, y), p(x + w, y + h), p(x, y + h), p(x, y)];
const reply = (elements: unknown[], extra: object = {}) => ({ version: 0.6, osm3s: { timestamp_osm_base: AT }, elements, ...extra });
const way = (id: number, tags: object, geometry: unknown[]) => ({ type: "way", id, bounds: {}, nodes: [1, 2], tags, geometry });
const ids = (l: MapElement[]) => l.map((e) => `${e.type[0]}${e.id}`);

describe("buildMapQuery", () => {
  it("asks for what a street needs, in one box, with the publisher's own limits", () => {
    const q = buildMapQuery(boxAround(G.epsg, X0, Y0, 800));
    for (const s of ["building:part", "nwr[building]", "natural=tree", "waterway", "highway", "street_lamp", "coastline", "out geom qt", "[timeout:", "[maxsize:"]) expect(q).toContain(s);
    // What the city engine asked for itself while each visitor's browser still went to the map services.
    for (const s of ["subway", "monorail", "quay", "lighthouse", "storage_tank", "place=square", "fountain", "dock", "basin", "reservoir", "allotments", "track", "mud", "shingle"]) expect(q).toContain(s);
    expect(q).toMatch(/\[bbox:30\.\d{6},-97\.\d{6},30\.\d{6},-97\.\d{6}\]/);
  });
});

describe("readMapReply", () => {
  it("keeps the tags that tell a square, a bank and a cutting", () => {
    const tags = { place: "square", embankment: "yes", cutting: "yes" };
    expect(readMapReply(reply([way(1, { ...tags, phone: "1" }, ring(0, 0, 9))])).elements[0].tags).toEqual(tags);
  });
  it("keeps the element shape and drops what the city does not use", () => {
    const { elements, observedAt } = readMapReply(reply([
      way(1, { building: "yes", height: "12", "addr:housenumber": "5", "contact:phone": "+1", owner: "x", name: "Cafe" , amenity: "cafe" }, ring(10, 10, 20)),
      { type: "node", id: 2, ...p(5, 5), tags: { natural: "tree", species: "Quercus", note: "by me" } },
      { type: "relation", id: 3, bounds: {}, tags: { type: "multipolygon", building: "yes" }, members: [
        { type: "way", ref: 9, role: "outer", geometry: ring(100, 100, 50) }, { type: "node", ref: 8, role: "entrance", ...p(1, 1) }] },
    ]));
    expect(observedAt).toBe(AT);
    expect(elements[0]).toEqual({ type: "way", id: 1, tags: { building: "yes", height: "12", name: "Cafe", amenity: "cafe" }, geometry: ring(10, 10, 20) });
    expect(elements[1]).toEqual({ type: "node", id: 2, ...p(5, 5), tags: { natural: "tree", species: "Quercus" } });
    expect(elements[2]).toEqual({ type: "relation", id: 3, tags: { type: "multipolygon", building: "yes" }, members: [{ type: "way", ref: 9, role: "outer", geometry: ring(100, 100, 50) }] });
  });
  it("does not pass on the name of a home, which can be a person's", () => {
    const { elements } = readMapReply(reply([
      way(1, { building: "house", name: "The Smiths" }, ring(0, 0, 9)), way(2, { building: "house", name: "Old Mill", historic: "yes" }, ring(0, 0, 9)),
    ]));
    expect(elements.map((e) => e.tags.name)).toEqual([undefined, "Old Mill"]);
  });
  it.each([
    ["a time limit remark", reply([], { remark: "runtime error: Query timed out in \"query\" at line 1 after 26 seconds." }), true],
    ["a memory remark", reply([], { remark: "runtime error: Query run out of memory using about 128 MB of RAM." }), true],
    ["any other remark", reply([way(1, { building: "yes" }, ring(0, 0, 9))], { remark: "runtime error: open64: 2 No such file" }), false],
    ["no date", { elements: [] }, false], ["no elements", { osm3s: { timestamp_osm_base: AT } }, false], ["a page", "<html>", false],
  ])("refuses %s", (_what, body, big) => {
    try {
      readMapReply(body);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(MapError);
      expect((e as MapError).tooBig).toBe(big);
    }
  });
  it("skips one broken element without losing the rest, but refuses a reply that is all broken", () => {
    const good = way(1, { building: "yes" }, ring(0, 0, 9));
    expect(ids(readMapReply(reply([way(2, { building: "yes" }, [{ lat: 1 }]), good, { type: "area", id: 4 }])).elements)).toEqual(["w1"]);
    expect(() => readMapReply(reply([way(2, { building: "yes" }, [])]))).toThrow(MapError);
  });
});

describe("cutMap", () => {
  const cut = (list: unknown[], qx = 0, qy = 0) => cutMap(readMapReply(reply(list)).elements, { epsg: G.epsg, bx: G.gx * 2 + qx, by: G.gy * 2 + qy });
  it("gives a square every element that touches it, whole", () => {
    const list = [
      way(1, { building: "yes" }, ring(10, 10, 20)), // inside the south-west square
      way(2, { building: "yes" }, ring(390, 10, 20)), // over its east edge
      way(3, { highway: "residential" }, [p(-500, 200), p(1500, 200)]), // through both, no corner inside
      way(4, { highway: "service" }, [p(300, 950), p(950, 300)]), // boxes overlap, but it passes outside
      way(5, { natural: "water" }, ring(-300, -300, 2000)), // the square lies wholly inside it
      { type: "node", id: 6, ...p(600, 200), tags: { natural: "tree" } },
      { type: "relation", id: 7, tags: { natural: "water" }, members: [{ type: "way", ref: 1, role: "outer", geometry: ring(-300, -300, 2000) }, { type: "way", ref: 2, role: "inner", geometry: ring(-50, -50, 500) }] },
    ];
    expect(ids(cut(list).elements)).toEqual(["w1", "w2", "w3", "w5"]);
    expect(ids(cut(list, 1, 0).elements)).toEqual(["w2", "w3", "w5", "n6", "r7"]);
    expect(cut(list).elements[1]).toMatchObject({ geometry: ring(390, 10, 20) });
  });
  it("keeps what a street stands on when the reply would be too large, and says so", () => {
    const many = [
      ...Array.from({ length: 200 }, (_, i) => ({ type: "node", id: 1000 + i, ...p(5 + i, 5), tags: { natural: "tree" } })),
      way(1, { building: "yes" }, ring(10, 10, 20)), way(2, { highway: "primary" }, [p(0, 0), p(400, 400)]),
    ];
    const els = readMapReply(reply(many)).elements;
    const all = cutMap(els, { epsg: G.epsg, bx: 1552, by: 8372 });
    expect(all.dropped).toBe(0);
    const some = cutMap(els, { epsg: G.epsg, bx: 1552, by: 8372 }, 4000);
    expect(ids(some.elements)).toEqual(expect.arrayContaining(["w1", "w2"]));
    expect(some.dropped).toBeGreaterThan(100);
    expect(JSON.stringify(some.elements).length).toBeLessThanOrEqual(4000);
  });
  it("works across the 180 degree line", () => {
    const g = { epsg: 32601, bx: Math.floor(180_000 / BLOCK_M), by: Math.floor(8_000_000 / 400) - 20 };
    const near = (x: number, y: number) => { const [lon, lat] = fromUtm(g.bx * 400 + x, g.by * 400 + y, g.epsg); return { lat, lon }; };
    const el = readMapReply(reply([way(1, { highway: "track" }, [near(10, 10), near(-200_000, 10)]), way(2, { highway: "track" }, [near(-10, 10), near(-200_000, 10)])])).elements;
    expect(ids(cutMap(el, g).elements)).toEqual(["w1"]);
  });
});
