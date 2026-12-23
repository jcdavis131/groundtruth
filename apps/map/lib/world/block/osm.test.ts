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
    // A box for all (`[bbox:]`) would cut the wider one of the great waters as well, so each statement has its own.
    expect(q).not.toContain("[bbox:");
    expect(q).toMatch(/nwr\[building\]\[[^\]]+\]\(30\.\d{6},-97\.\d{6},30\.\d{6},-97\.\d{6}\);/);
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

describe("the coast", () => {
  const COAST = { natural: "coastline" };
  const line = (id: number, ...l: [number, number][]) => way(id, COAST, l.map(([x, y]) => p(x, y)));
  const cut = (list: unknown[], bx = 0, by = 0) => cutMap(readMapReply(reply(list)).elements, { epsg: G.epsg, bx: G.gx * 2 + bx, by: G.gy * 2 + by }).elements;
  it("is asked for as far round the group as the great waters", () => {
    const wide = /way\[natural=coastline\]\((30\.\d+),(-97\.\d+),(30\.\d+),(-97\.\d+)\);/.exec(buildMapQuery(boxAround(G.epsg, X0, Y0, 800)))!.slice(1).map(Number);
    const [w, s, e, n] = boxAround(G.epsg, X0, Y0, 800);
    expect((s - wide[0]) * 110_900).toBeGreaterThan(1200);
    expect((wide[2] - n) * 110_900).toBeGreaterThan(1200);
    expect(wide[1]).toBeLessThan(w);
    expect(wide[3]).toBeGreaterThan(e);
  });
  // Seen at the mouth of the East River: the one line that touched a square ended 56 m outside it, the next one was
  // left out because it only touched the neighbour, and the river bed was dry.
  it("comes with the lines beside a square, so that none ends before the next one goes on", () => {
    expect(ids(cut([line(1, [-300, 200], [200, 200], [200, 440]), line(2, [200, 440], [900, 440]), line(3, [1700, 200], [1700, 900]), line(4, [-300, 440], [-300, 441])]))).toEqual(["w1", "w2", "w4"]);
  });
  it("is sent only as far as a square needs it", () => {
    const long = line(1, ...Array.from({ length: 101 }, (_, i): [number, number] => [-20_100 + i * 400, 100]));
    const [e] = cut([long]);
    expect(e.type === "way" && e.geometry.length).toBe(9);
    expect(e.type === "way" && e.geometry[0]).toEqual(long.geometry[47]);
    const island = way(2, COAST, ring(100, 100, 900));
    expect(cut([island])).toMatchObject([{ geometry: island.geometry }]);
  });
  it("leaves a line that is something else as well whole", () => {
    const pier = way(1, { ...COAST, man_made: "pier" }, [p(-9000, 100), p(-8000, 100), p(200, 100)]);
    expect(cut([pier])).toMatchObject([{ geometry: pier.geometry }]);
  });
});

describe("water with hundreds of members", () => {
  // A harbour 3 km long over the north half of the group, with an island in the north-east square. The service gives
  // its shore line by line, no line whole round the water, and says separately what the group's middle lies in.
  const box = boxAround(G.epsg, X0, Y0, 800);
  const harbour = { type: "relation", id: 70, tags: { type: "multipolygon", natural: "water", name: "Long Harbour" } };
  const south = way(71, {}, [p(-1600, 500), p(200, 500), p(700, 500), p(2600, 500)]);
  const north = way(72, {}, [p(2600, 1400), p(-1600, 1400)]);
  const island = way(73, { natural: "coastline" }, ring(650, 650, 60));
  const AREA = { type: "area", id: 3_600_000_070, tags: harbour.tags };
  const COUNTRY = { type: "area", id: 3_600_099_999 };
  const houses = Array.from({ length: 6 }, (_, i) => way(80 + i, { building: "yes" }, ring(100 + i * 50, 100, 20)));
  const shore = [harbour, south, north, island];
  const read = (list: unknown[]) => readMapReply(reply(list), box);
  const square = (list: unknown[], qx: number, qy: number) => cutMap(read(list).elements, { epsg: G.epsg, bx: G.gx * 2 + qx, by: G.gy * 2 + qy }).elements;
  type Wet = MapElement & { type: "relation" };
  const water = (l: MapElement[], id = 70) => l.find((e) => e.id === id && e.type === "relation") as Wet | undefined;

  it("is asked for by its lines round the group, with what the middle lies in", () => {
    const q = buildMapQuery(box);
    expect(q).toContain("(if:count_members()<200)");
    const wide = /rel\[natural=water\]\(if:count_members\(\)>=200\)\(([-\d.,]+)\)->\.r;foreach\.r->\.x\(\.x out tags;way\(r\.x\)\(\1\);out geom;\);/.exec(q)!;
    const [s, w, n, e] = wide[1].split(",").map(Number);
    const [w0, s0, e0, n0] = box;
    for (const d of [(s0 - s) * 111_000, (n - n0) * 111_000, (w0 - w) * 96_000, (e - e0) * 96_000]) expect(d).toBeGreaterThan(1_230);
    expect(q).toMatch(/is_in\(30\.\d{6},-97\.\d{6}\)->\.c;area\.c\[natural=water\];out tags;area\.c\[admin_level~"\^\[2-4\]\$"\];out ids;/);
    expect(q.indexOf("foreach")).toBeGreaterThan(q.indexOf("is_in"));
  });
  it("tells each square on which side of the shore its own middle is", () => {
    for (const [said, list] of [["wet middle not told", [...houses, COUNTRY, harbour, way(71, {}, [p(-1600, 300), p(2600, 300)]), north, island]], ["dry middle", [...houses, COUNTRY, ...shore]]] as const) {
      // In the first list the shore runs at 300 m, so the group's middle (400, 400) is in the water, which the houses prove.
      expect(water(square(list as unknown[], 0, 0))?.inside, said).toBe(false);
      expect(water(square(list as unknown[], 0, 1))?.inside, said).toBe(true);
      expect(water(square(list as unknown[], 1, 1))?.inside, said).toBe(true);
    }
  });
  it("believes the service when it says that the middle is in the water", () => {
    const list = [AREA, COUNTRY, harbour, way(71, {}, [p(-1600, 300), p(2600, 300)]), north];
    expect([water(square(list, 0, 0))?.inside, water(square(list, 0, 1))?.inside]).toEqual([false, true]);
    // Sheds on a pier do not turn harbour and town round.
    const sheds = Array.from({ length: 9 }, (_, i) => way(90 + i, { building: "yes" }, ring(100 + i * 50, 500, 20)));
    expect(water(square([...sheds, ...list], 0, 1))?.inside).toBe(true);
  });
  it("sends the lines near the square, broken where they are cut, and the same points to both neighbours", () => {
    const far = way(74, {}, [p(-9_000, 700), p(-8_000, 700), p(-7_000, 700)]);
    const long = way(71, {}, [p(-9_000, 500), p(-1_100, 500), p(200, 500), p(700, 500), p(9_000, 500), p(9_900, 500)]);
    const [a, b] = [0, 1].map((qx) => water(square([...houses, COUNTRY, harbour, long, far, north], qx, 1))!);
    expect(a.members.map((m) => m.ref)).toEqual([71, 72]);
    // Whole segments: the first and the last point of a cut line lie outside the kept box.
    expect(a.members[0].geometry).toEqual([p(-9_000, 500), p(-1_100, 500), p(200, 500), p(700, 500), p(9_000, 500)]);
    expect(b.members[0].geometry).toEqual(a.members[0].geometry.slice(1));
    const back = way(71, {}, [p(200, 500), p(700, 500), p(9_000, 500), p(9_000, 5_000), p(-9_000, 5_000), p(-9_000, 700), p(200, 700)]);
    expect(water(square([...houses, COUNTRY, harbour, back], 0, 1))!.members[0].geometry).toEqual([p(200, 500), p(700, 500), p(9_000, 500), null, p(-9_000, 700), p(200, 700)]);
  });
  it("gives a square in the middle of the water the water, though no line of it is near", () => {
    const open = { type: "area", id: 3_600_000_070, tags: harbour.tags };
    const lake = { type: "area", id: 2_400_000_055, tags: { natural: "water", name: "Lake", owner: "x" } };
    const l = square([lake, open, COUNTRY], 1, 0);
    expect(l).toEqual([
      { type: "way", id: 55, tags: { natural: "water", name: "Lake" }, geometry: [], inside: true },
      { type: "relation", id: 70, tags: harbour.tags, members: [], inside: true },
    ]);
  });
  it("does not say twice what came whole", () => {
    const pond = way(55, { natural: "water" }, ring(-100, -100, 1_000));
    const l = square([pond, { type: "area", id: 2_400_000_055, tags: { natural: "water" } }, COUNTRY], 0, 0);
    expect(l).toHaveLength(1);
    expect(l[0]).not.toHaveProperty("inside");
  });
  it("leaves the water out, and says so, when nobody knows the side", () => {
    const r = read(shore); // no areas in this service, no houses
    expect(r.unsaid).toBe(1);
    expect(r.elements).toEqual([]);
    expect(read([...houses, ...shore]).unsaid).toBe(0);
    // An area can be missing because a line is broken anywhere on the shore: the silence of a service that has areas proves nothing.
    expect(read([...houses.slice(0, 4), COUNTRY, ...shore]).unsaid).toBe(1);
    expect(read([...houses.slice(0, 5), COUNTRY, ...shore]).unsaid).toBe(0);
    // Without a name the service makes no area, so its silence says nothing.
    const { name: _, ...tags } = harbour.tags;
    expect(read([COUNTRY, { ...harbour, tags }, south, north]).unsaid).toBe(1);
  });
  it("is dropped after trees when the reply is too large", () => {
    const trees = Array.from({ length: 200 }, (_, i) => ({ type: "node", id: 1_000 + i, ...p(10 + i, 450), tags: { natural: "tree" } }));
    const { elements } = readMapReply(reply([...trees, ...houses, COUNTRY, ...shore]), box);
    const c = cutMap(elements, { epsg: G.epsg, bx: G.gx * 2, by: G.gy * 2 + 1 }, 2_000);
    expect(c.dropped).toBeGreaterThan(100);
    expect(water(c.elements)?.inside).toBe(true);
  });
});
