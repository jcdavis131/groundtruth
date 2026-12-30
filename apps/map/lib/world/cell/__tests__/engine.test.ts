// @vitest-environment node
// The two halves of a Drop in city, together. A recorded map answer goes through this service's scene builder, and the
// text it makes goes into the engine the page loads (public/drop/drop.wasm). Either half can be changed alone and still
// pass its own tests, and the engine takes most missing fields for "nothing here": visitors would find an empty street.
//
// What the engine must tell is worked out from the recorded answer, from the map's own tags and places. No result is
// copied from the engine and no field is read out of the scene, so a name changed in one half only is seen. The last
// test proves that for every field, and lists those it cannot see. Not covered: the ground heights (part=ground), a
// tree's crown and leaf, and what the page itself takes from the reply (public/drop/net.js, minimap.js).
//
// Every recorded street in the open must be drawn, so a recording may hold only streets the service sends. It leaves
// out those with a limit in access, vehicle, motor_vehicle or motorcar, or with a rule for some hours (a tag that ends
// in :conditional). Cut a recording with every tag that ../osm.ts reads, or such a street looks like an open one.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { METRES_PER_LEVEL } from "@/lib/liveWorld/sceneSource";
import { cellBox, type CellId } from "../grid";
import { readMapReply } from "../osm";
import { pointInside, within, type Line } from "../rings";
import { buildScene, fitScene } from "../scene";

type Point = Line[number];
interface Spot { lat: number; lon: number }
interface Recorded { type: string; id: number; tags: Record<string, string>; lat: number; lon: number; geometry?: Spot[]; members?: { role: string; geometry: Spot[] }[] }

const load = (file: string) => JSON.parse(readFileSync(join(__dirname, file), "utf8")) as { elements: Recorded[] };
const CITIES = [
  { name: "Austin: streets and houses", cell: { cx: -9399, cy: 3363 }, answer: load("austin.json") },
  { name: "Paris: bridges, a river, a pond, a courtyard, trees, lamps and signals", cell: { cx: 170, cy: 5428 }, answer: load("paris.json") },
  { name: "Hong Kong: a tower made of parts, a house that begins above the ground, a tower with one more on its roof", cell: { cx: 11768, cy: 2475 }, answer: load("central.json") },
  { name: "Shibuya: a high road, a passage through a house, wood and sand", cell: { cx: 12585, cy: 3962 }, answer: load("shibuya.json") },
];

/** The service's half: its reply for a recorded answer, without the receipts. */
function reply(cell: CellId, answer: unknown): string {
  const { elements, observedAt, broken } = readMapReply(answer);
  return `{"data":${fitScene(buildScene(cell, elements, { observedAt, at: Date.parse(observedAt), broken }))}}`;
}

interface Exports extends Record<string, unknown> {
  memory: WebAssembly.Memory;
  open(lat: number, lon: number, heading: number, unix: number): number;
  alloc(bytes: number): number;
  cell_begin(cx: number, cy: number, scene: number, sceneBytes: number, terrain: number, terrainBytes: number): void;
  /** 0: there is more to do, 1: the cell stands, -1: it cannot be read. */
  cell_step(): number;
  request(cx: number, cy: number): number;
  mesh(): number;
  props(): number;
  cover(): number;
  status(): void;
  message_ptr(): number;
  message_len(): number;
}

// What the engine's numbers stand for: apps/drop/INTERFACES.md and CELL3.md.
const DRAWN = { street: 1, roof: 4, water: 6 };
const STANDS = { tree: [30, 31, 32], signal: [40], lamp: [41] };
const COVER = { grass: 0, wood: 1, sand: 2, paved: 3 };
const RANK: Record<string, number> = { motorway: 0, primary: 1, secondary: 2, tertiary: 2, residential: 3, unclassified: 3 };

const engine = new WebAssembly.Module(readFileSync(join(__dirname, "../../../../public/drop/drop.wasm")));

/** The engine's half: what it says and draws after reading a reply, on flat ground, or its words when it cannot read it. */
function read(cell: CellId, text: string) {
  const e = new WebAssembly.Instance(engine, {}).exports as unknown as Exports;
  const [w, s, east, n] = cellBox(cell);
  const message = () => new TextDecoder().decode(new Uint8Array(e.memory.buffer, e.message_ptr() >>> 0, e.message_len()));
  const words = (at: number, count: number) => [...new Uint32Array(e.memory.buffer, at >>> 0, count)];
  e.open((s + n) / 2, (w + east) / 2, NaN, 1_798_000_000);
  const bytes = new TextEncoder().encode(text);
  const at = e.alloc(bytes.length) >>> 0;
  new Uint8Array(e.memory.buffer).set(bytes, at);
  e.cell_begin(cell.cx, cell.cy, at, bytes.length, 0, 0);
  let made = 0;
  while (!made) made = e.cell_step();
  if (made < 0) return message();

  // West, south, east and north of the cell in metres; degrees run evenly between them.
  const [x0, y0, x1, y1] = [...new Float64Array(e.memory.buffer, e.request(cell.cx, cell.cy) >>> 0, 11)].slice(7);
  const local = ([lon, lat]: Point) => [x0 + ((lon - w) / (east - w)) * (x1 - x0), y0 + ((lat - s) / (n - s)) * (y1 - y0)];
  const [[vertices, , indices, count], [props, standing], [cover, side]] = [words(e.mesh(), 4), words(e.props(), 2), words(e.cover(), 2)];
  e.status();
  const status = JSON.parse(message()) as { buildings: number; heightsKnown: number };
  const view = new DataView(e.memory.buffer);
  const corner = (k: number) => {
    const v = vertices + 36 * view.getUint32(indices + 4 * k, true);
    return { x: view.getFloat32(v, true), y: view.getFloat32(v + 4, true), z: view.getFloat32(v + 8, true), kind: view.getInt8(v + 23), data: [24, 26, 28].map((i) => view.getUint16(v + i, true)) };
  };
  const faces = Array.from({ length: count / 3 }, (_, t) => [corner(3 * t), corner(3 * t + 1), corner(3 * t + 2)]).filter((f) => Object.values(DRAWN).includes(f[0].kind));
  const objects = Array.from({ length: standing }, (_, k) => [0, 4, 16, 20].map((i) => view.getFloat32(props + 32 * k + i, true)));
  return {
    status,
    /** The faces of one kind over or under a point, seen from above or from below: how high, and the engine's notes on them. */
    drawn(kind: number, p: Point, fromBelow = false) {
      const [x, y] = local(p);
      const over = (f: typeof faces[number]) => [0, 1, 2].every((i) => {
        const [a, b] = [f[i], f[(i + 1) % 3]];
        return ((b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x)) * (fromBelow ? -1 : 1) >= 0;
      });
      return faces.filter((f) => f[0].kind === kind && over(f)).map((f) => ({ high: Math.max(...f.map((c) => c.z)), data: f[0].data }));
    },
    /** Heights of what stands within so many metres of a point. */
    standing(kinds: number[], p: Point, reach: number) {
      const [x, y] = local(p);
      return objects.filter((q) => kinds.includes(q[3]) && Math.hypot(q[0] - x, q[1] - y) < reach).map((q) => q[2]);
    },
    /** How much of the ground at a point is covered with this, 0 to 1. */
    covered(channel: number, [lon, lat]: Point) {
      const [i, j] = [Math.floor(((lon - w) / (east - w)) * side), Math.floor(((n - lat) / (n - s)) * side)];
      return side ? view.getUint8(cover + 4 * (j * side + i) + channel) / 255 : 0;
    },
  };
}

/** Metres as this recording has them, or storeys. */
const metres = (high: string | undefined, levels: string | undefined) => (high ? Number(high) : Number(levels ?? 0) * METRES_PER_LEVEL);
const lineOf = (spots: Spot[]): Line => spots.map((q) => [q.lon, q.lat]);
const middles = (l: Line) => l.slice(1).map((q, i): Point => [(q[0] + l[i][0]) / 2, (q[1] + l[i][1]) / 2]);

/** Everything the engine tells or draws otherwise than the map has it. */
function faults({ cell, answer }: { cell: CellId; answer: { elements: Recorded[] } }, text: string): string[] {
  const seen = read(cell, text);
  if (typeof seen === "string") return [`not read: ${seen}`];
  const [w, s, e, n] = cellBox(cell);
  const here = ([lon, lat]: Point) => lon > w && lon < e && lat > s && lat < n;
  const wrong: string[] = [];
  const want = (ok: boolean, what: string) => { if (!ok) wrong.push(what); };
  let [houses, told] = [0, 0];
  const pieces = answer.elements.filter((el) => el.tags["building:part"]).map((el) => ({ el, at: pointInside(lineOf(el.geometry!))! }));
  for (const el of answer.elements) {
    const t = el.tags;
    if (t["building:part"]) continue; // looked at with its building
    const name = `${el.type} ${el.id}`;
    const at: Point = [el.lon, el.lat];
    const parts = (role: string) => (el.members ?? []).filter((m) => m.role === role).map((m) => lineOf(m.geometry));
    const line = el.geometry ? lineOf(el.geometry) : parts("outer")[0];
    if (t.natural === "tree") want(seen.standing(STANDS.tree, at, 3).some((high) => Math.abs(high - Number(t.height)) < 0.1), `${name}: a tree of ${t.height} m`);
    else if (t.highway === "street_lamp") want(seen.standing(STANDS.lamp, at, 3).length > 0, `${name}: a lamp`);
    else if (t.highway === "traffic_signals") want(seen.standing(STANDS.signal, at, 30).length > 0, `${name}: a signal at the crossing`);
    else if (t.building) {
      const corners = line.slice(1);
      if (!here([0, 1].map((i) => corners.reduce((sum, c) => sum + c[i], 0) / corners.length) as Point)) continue; // the next cell's
      houses++;
      const [high, from] = [metres(t.height, t["building:levels"]), metres(t.min_height, t["building:min_level"])];
      const own = pieces.filter((q) => within(q.at, [line]));
      if (high || own.length) told++; // every recorded part has its height
      for (const { el: { id, tags }, at: spot } of own) {
        const [top, low] = [metres(tags.height, tags["building:levels"]), metres(tags.min_height, tags["building:min_level"])];
        want(seen.drawn(DRAWN.roof, spot).some((r) => Math.abs(r.high - top) < 0.1), `part ${id}: a roof at ${top} m`);
        want(!low || seen.drawn(DRAWN.roof, spot, true).some((r) => Math.abs(r.high - low) < 0.1), `part ${id}: an underside at ${low} m`);
      }
      if (own.length && !high) {
        want(seen.drawn(DRAWN.roof, own[0].at).every((r) => own.some(({ el: { tags } }) => Math.abs(r.high - metres(tags.height, tags["building:levels"])) < 0.1)), `${name}: no block around its parts`);
        continue;
      }
      const roofs = seen.drawn(DRAWN.roof, pointInside(line)!);
      want(!from || seen.drawn(DRAWN.roof, pointInside(line)!, true).some((r) => Math.abs(r.high - from) < 0.1), `${name}: an underside at ${from} m`);
      want(roofs.some((r) => !high || Math.abs(r.high - high) < 0.1), `${name}: a roof${high ? ` at ${high} m` : ""}`);
      for (const court of parts("inner")) want(!seen.drawn(DRAWN.roof, pointInside(court)!).length, `${name}: an open courtyard`);
    } else if (t.highway && !t.area) {
      const spots = middles(line).filter(here).map((m) => seen.drawn(DRAWN.street, m));
      if (t.tunnel) { want(!spots.flat().length, `${name}: nothing in the open, it is a passage`); continue; }
      const own = spots.map((faces) => faces.filter(({ data: [rank, half, way] }) =>
        rank === (RANK[t.highway] ?? 3) && way === (t.oneway === "yes" ? 2 : 1) && (!t.width || half === Number(t.width) * 50)));
      want(own.length > 0 && own.every((faces) => faces.length > 0), `${name}: a street, ${t.highway}, one-way ${t.oneway ?? "no"}, ${t.width ?? "any"} m wide`);
      // Every road under a high one leaves room for a lorry of 4 m. On layer 1 the recording holds low ends of a bridge too.
      if (t.bridge) want(Math.max(0, ...own.flat().map((f) => f.high)) > (Number(t.layer) > 1 ? 4 * Number(t.layer) : 0.5), `${name}: a bridge on layer ${t.layer}`);
    } else if (t.waterway) want(middles(line).filter(here).every((m) => seen.drawn(DRAWN.water, m).length > 0), `${name}: a river`);
    else if (t.natural === "water") want(seen.drawn(DRAWN.water, pointInside(line)!).length > 0, `${name}: a pond`);
    else {
      const ground = t.surface === "sand" ? "sand" : t.highway ? "paved" : t.landuse === "forest" ? "wood" : "grass";
      want(seen.covered(COVER[ground], pointInside(line)!) > 0.5, `${name}: ${ground}`);
    }
  }
  want(seen.status.buildings === houses, `${houses} houses, not ${seen.status.buildings}`);
  want(seen.status.heightsKnown === told, `${told} houses of a known height, not ${seen.status.heightsKnown}`);
  return wrong;
}

describe("the service's scene in the page's engine", () => {
  it.each(CITIES)("$name", (city) => {
    expect(faults(city, reply(city.cell, city.answer))).toEqual([]);
  }, 20_000);

  /** These may be renamed without this test seeing it. A new field in the failure below needs a recording that shows it, or a line here. */
  const UNSEEN = [
    // The engine does not read them.
    "areas.id", "bbox", "cell", "cell.cx", "cell.cy", "fetchedAt", "lines.id", "notes", "roads.widthSource",
    "source.license", "source.name", "source.publisher", "source.url",
    // It reads them and tells nobody. The page looks for "observedAt", "fetchedAt" and "complete" in the text itself.
    "complete", "source", "source.observedAt",
    // It says "unknown" only where heightM is empty as well.
    "buildings.heightSource", "buildings.parts.heightSource",
    // No recorded river has its width on the map.
    "lines.widthM",
  ];

  it("misses every field that one half names differently, but for the listed ones", () => {
    type Json = Record<string, unknown>;
    const scenes = CITIES.map((city) => (JSON.parse(reply(city.cell, city.answer)) as { data: Json }).data);
    const rows = (v: unknown) => (Array.isArray(v) ? v : [v]).filter((r): r is Json => !!r && typeof r === "object" && !Array.isArray(r));
    const namesIn = (o: Json): string[] => Object.entries(o).flatMap(([k, v]) => [k, ...rows(v).flatMap((r) => namesIn(r).map((f) => `${k}.${f}`))]);
    const names = new Set(scenes.flatMap(namesIn));
    /** The same reply with one field called differently, however deep it lies. */
    const renamed = (o: Json, [name, ...rest]: string[]): Json => Object.fromEntries(Object.entries(o).map(([k, v]) => k !== name ? [k, v] : !rest.length ? [`${k}X`, v]
      : [k, Array.isArray(v) ? v.map((r: Json) => renamed(r, rest)) : renamed(v as Json, rest)]));
    const missed = [...names].filter((name) => CITIES.every((city, i) => !faults(city, JSON.stringify({ data: renamed(scenes[i], name.split(".")) })).length));
    expect(missed.sort()).toEqual(UNSEEN.sort());
  }, 60_000);
});
