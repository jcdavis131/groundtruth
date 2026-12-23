import { describe, expect, it } from "vitest";
import { boxAround, fromUtm, type FarGroupId } from "./grid";
import { buildFarQuery, cutFar, readFarReply, TALL_M, type FarThing } from "./far";
import { MapError } from "./osm";
import { shoresOf } from "./shore";
import { decksOf } from "./span";

const G: FarGroupId = { epsg: 32618, gx: 146, gy: 1126 };
const X0 = G.gx * 4000, Y0 = G.gy * 4000;
const AT = "2026-12-23T07:00:00Z";
const p = (x: number, y: number) => { const [lon, lat] = fromUtm(X0 + x, Y0 + y, G.epsg); return { lat: Number(lat.toFixed(7)), lon: Number(lon.toFixed(7)) }; };
const ring = (x: number, y: number, w: number, h = w) => [p(x, y), p(x + w, y), p(x + w, y + h), p(x, y + h), p(x, y)];
const reply = (elements: unknown[], extra: object = {}) => ({ osm3s: { timestamp_osm_base: AT }, elements, ...extra });
const way = (id: number, tags: object, geometry: unknown[]) => ({ type: "way", id, nodes: [1], tags, geometry });
const STREET = { type: "way", id: 9 };
const cut = (list: unknown[], most?: number) => cutFar(readFarReply(reply([STREET, ...list])).elements, G, most);
const ids = (l: FarThing[]) => l.map((t) => t.id);
/** Points in metres from the square's corner. */
const points = (line: number[]) => { let [x, y] = [0, 0]; return Array.from({ length: line.length / 2 }, (_, i) => [(x += line[2 * i]) / 10, (y += line[2 * i + 1]) / 10]); };

describe("buildFarQuery", () => {
  it("asks for what stands high, for the parts of it, and for one street as a witness", () => {
    const q = buildFarQuery(boxAround(G.epsg, X0, Y0, 4000));
    for (const s of ["out ids 1;", "building:levels", "building:part", "lighthouse", "chimney", "communications_tower", "bridge:support", "out geom qt;", "[timeout:", "[maxsize:"]) expect(q).toContain(s);
    for (const s of ["natural=coastline", "natural=water", "is_in(", "foreach"]) expect(q).toContain(s);
    for (const s of ["natural=tree", "amenity", "landuse", "node["]) expect(q).not.toContain(s);
    const tall = new RegExp(/\[height~"([^"]+)"\]/.exec(q)![1]);
    for (const h of ["28", "29.5", "30", "381", "443.2", " 45 m", "100 ft"]) expect(tall.test(h), h).toBe(true);
    for (const h of ["3", "12.5", "27", "2.8", "8 m"]) expect(tall.test(h), h).toBe(false);
    // Eight floors of an office reach 28 m, eight of homes do not: tallM is a promise.
    const eight = /wr\[building~"([^"]+)"\]\["building:levels"~"([^"]+)"\]/.exec(q)!;
    expect(["office", "hotel", "yes", "apartments"].map((b) => new RegExp(eight[1]).test(b))).toEqual([true, true, false, false]);
    expect(["8", " 8", "8;9", "7", "80"].map((l) => new RegExp(eight[2]).test(l))).toEqual([true, true, true, false, false]);
  });
  it("does not take a bridge for a street on land", () => {
    expect(buildFarQuery(boxAround(G.epsg, X0, Y0, 4000))).toMatch(/way\[highway~"[^"]+"\]\[!bridge\]\[!tunnel\]\([^)]+\);out ids 1;/);
    const pylon = way(1, { "bridge:support": "pylon", height: "83" }, ring(10, 10, 9));
    const bridge = way(2, { highway: "primary", bridge: "yes" }, [p(0, 0), p(900, 0)]);
    expect(readFarReply(reply([pylon, bridge]))).toMatchObject({ witness: true, land: false });
    for (const e of [STREET, way(3, { building: "yes", height: "50" }, ring(10, 10, 50)), way(4, { natural: "coastline" }, [p(0, 0), p(900, 0)]), way(5, { natural: "water" }, ring(10, 10, 500))]) expect(readFarReply(reply([e]))).toMatchObject({ witness: true, land: true });
  });
});

describe("readFarReply", () => {
  it("knows an empty place from a silent map", () => {
    expect(readFarReply(reply([STREET]))).toMatchObject({ observedAt: AT, elements: [], witness: true });
    expect(readFarReply(reply([]))).toMatchObject({ elements: [], witness: false });
    expect(() => readFarReply(reply([STREET], { remark: "runtime error: Query timed out in \"query\"" }))).toThrow(MapError);
    expect(() => readFarReply({ elements: [] })).toThrow(MapError);
  });
});

describe("cutFar", () => {
  it("gives each square its own towers in decimetres, and no names", () => {
    const { squares } = cut([
      way(1, { building: "office", height: "120", name: "One Tower", "addr:street": "x", start_date: "1931", wikidata: "Q1" }, ring(100, 200, 40, 30)),
      way(2, { building: "yes", "building:levels": "30" }, ring(2100, 200, 40)),
      way(3, { building: "yes", height: "30 ft" }, ring(300, 300, 40)), // 9 m
      way(4, { building: "yes", height: "95 ft" }, ring(400, 300, 40)), // 29 m
      way(5, { building: "yes", height: "300" }, ring(4100, 100, 40)), // the next group's
    ]);
    expect(squares.map((s) => ids(s.things))).toEqual([["w1", "w4"], ["w2"], [], []]);
    expect(squares[0].things[0]).toEqual({ id: "w1", tags: { building: "office", height: "120", start_date: "1931" }, line: [1000, 2000, 400, 0, 0, 300, -400, 0] });
    expect(points(squares[1].things[0].line!)).toEqual([[100, 200], [140, 200], [140, 240], [100, 240]]);
    expect(TALL_M).toBe(28);
  });
  it("keeps a tall building together with all its parts, also over the edge of a square, and no other low part", () => {
    const { squares } = cut([
      way(1, { building: "yes", height: "200" }, ring(1900, 100, 150, 60)), // its middle lies in the west square
      way(2, { "building:part": "yes", height: "20" }, ring(2010, 100, 40, 60)), // its podium, in the east one
      way(3, { "building:part": "yes", height: "200", min_height: "20" }, ring(1900, 100, 100, 60)),
      way(4, { "building:part": "yes", height: "12" }, ring(500, 500, 30)), // of some low house
      way(5, { "building:part": "yes", height: "60" }, ring(600, 500, 30)), // its house has no height of its own
      way(6, { "building:part": "yes" }, ring(1920, 110, 9)), // no height said, still a part of the tower
    ]);
    expect(ids(squares[0].things).sort()).toEqual(["w1", "w2", "w3", "w5", "w6"]);
    expect(squares[1].things).toEqual([]);
  });
  it("keeps the lines of a relation apart, outer and inner", () => {
    const { squares } = cut([{ type: "relation", id: 7, tags: { type: "multipolygon", building: "yes", height: "90" }, members: [
      { type: "way", ref: 1, role: "outer", geometry: ring(10, 10, 50).slice(0, 3) }, { type: "way", ref: 2, role: "outer", geometry: ring(10, 10, 50).slice(2) }, { type: "way", ref: 3, role: "inner", geometry: ring(20, 20, 10) }] }]);
    const [t] = squares[0].things;
    expect([t.outer!.length, t.inner!.length, t.line]).toEqual([2, 1, undefined]);
    expect(points(t.outer![1])).toEqual([[60, 60], [10, 60], [10, 10]]);
    expect(points(t.inner![0])).toHaveLength(5);
  });
  it("leaves out the members of a relation that are not its outline, as the near square's reader does", () => {
    const { squares } = cut([{ type: "relation", id: 7, tags: { type: "building", building: "yes", height: "90" }, members: [
      { type: "way", ref: 1, role: "outline", geometry: ring(10, 10, 50) }, { type: "way", ref: 2, role: "part", geometry: ring(10, 10, 20) }, { type: "way", ref: 3, role: "label", geometry: ring(15, 15, 5) }] },
      { type: "relation", id: 8, tags: { type: "building", building: "yes", height: "90" }, members: [{ type: "way", ref: 2, role: "part", geometry: ring(300, 10, 20) }] }]);
    expect(ids(squares[0].things)).toEqual(["r7"]);
    expect([squares[0].things[0].outer!.length, squares[0].things[0].inner]).toEqual([1, []]);
  });
  it("drops the lowest buildings first when a square is too full, whole buildings only, and says how high the highest was", () => {
    const many = Array.from({ length: 60 }, (_, i) => [
      way(100 + i, { building: "yes", height: String(40 + i) }, ring(20 + (i % 10) * 100, 20 + Math.floor(i / 10) * 100, 50)),
      way(200 + i, { "building:part": "yes", height: "8" }, ring(20 + (i % 10) * 100, 20 + Math.floor(i / 10) * 100, 20)),
    ]).flat();
    const [s] = cut(many, 4_000).squares;
    expect(JSON.stringify(s.things).length).toBeLessThanOrEqual(4_000);
    const [walls, parts] = [ids(s.things).filter((i) => i.startsWith("w1")), ids(s.things).filter((i) => i.startsWith("w2"))];
    expect(walls.map((i) => Number(i.slice(1)) - 100).sort()).toEqual(parts.map((i) => Number(i.slice(1)) - 200).sort());
    expect(walls).toContain("w159");
    expect(s.dropped).toBe(60 - walls.length);
    expect(s.below).toBe(39 + s.dropped);
  });
  it("holds the fullest square there is", () => {
    // Midtown Manhattan has 2,771 outlines in one square; theirs are longer than these.
    const l = Array.from({ length: 3_000 }, (_, i) => way(1000 + i, { building: "office", height: "60", "building:material": "limestone", "building:levels": "15", start_date: "1928" }, ring((i % 60) * 32, Math.floor(i / 60) * 38, 20)));
    const [s] = cut(l).squares;
    expect([s.things.length, s.dropped]).toEqual([3_000, 0]);
  });
  it("leaves out what is under the ground or no building at all", () => {
    expect(cut([way(1, { building: "yes", height: "50", location: "underground" }, ring(10, 10, 50)), way(2, { "bridge:support": "pier", height: "4" }, ring(10, 10, 50)), way(3, { building: "yes", height: "50" }, ring(10, 10, 50).slice(0, 3))]).squares[0].things).toEqual([]);
    expect(ids(cut([way(2, { man_made: "chimney", height: "110" }, ring(90, 10, 9))]).squares[0].things)).toEqual(["w2"]);
  });
  it("draws a bridge's pylon only with the bridge", () => {
    const pylon = way(1, { "bridge:support": "pylon", height: "83" }, ring(1000, 990, 9));
    const deck = (y: number) => way(2, { highway: "primary", bridge: "yes", layer: "1", name: "Long Bridge" }, [p(500, y), p(1500, y)]);
    const river = way(3, { natural: "water" }, ring(800, -500, 500, 4000));
    const things = (list: unknown[]) => { const { elements } = readFarReply(reply([STREET, ...list])); return cutFar(elements, G, undefined, decksOf(elements, G, shoresOf(elements, G, { x: -150, y: -150, size: 4300 }, true).at)).squares[0].things; };
    expect(ids(things([pylon, river]))).toEqual([]);
    expect(ids(things([pylon, deck(1200), river]))).toEqual(["w2"]); // another bridge's
    const [tower, span] = things([pylon, deck(1000), river]);
    expect([tower.id, span.id]).toEqual(["w1", "w2"]);
    expect(span).toEqual({ id: "w2", tags: { highway: "primary", bridge: "yes", layer: "1" }, path: [5000, 10000, 10000, 0], wet: [[expect.closeTo(300, -1.4), expect.closeTo(800, -1.4), 0]] });
  });
});
