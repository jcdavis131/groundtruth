// @vitest-environment node
// Rows of Overture Maps, which gives OpenStreetMap out as files among the data of other makers, through ../overture.ts, the
// scene builder and the engine the page loads (public/drop/drop.wasm). What must be drawn is worked out here from the recorded
// rows, or from what the map service gave for the same streets and houses. Each rule has a control: the same check on the thing
// done wrong.
//
// Not covered. Overture's own "id": the recordings hold a stand-in. A street of another maker with a class for cars: every
// recorded one is "unknown", so its class is changed here. Written by hand, because no recorded row has it: the sea, an
// island, a street closed forwards or allowed one way, a motorway without a rule, and another maker's word for one fact of a
// thing of the map other than its height.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { cellBox, round7, windowOf, type Box, type CellId } from "../grid";
import { readMapReply } from "../osm";
import { overtureScene, readOverture, readRow, streetBox, type OvertureRow } from "../overture";
import { cutLine, pointInside, type Line } from "../rings";
import { buildScene, fitScene, type CellScene } from "../scene";

type Point = Line[number];
type Raw = OvertureRow & { sources: NonNullable<OvertureRow["sources"]> };
interface Way { type: string; id: number; tags: Record<string, string>; geometry: { lat: number; lon: number }[] }
interface Recording { release: string; mapDate: string; rows: Raw[]; osm?: { elements: Way[] } }

const load = (file: string) => JSON.parse(readFileSync(join(__dirname, file), "utf8"));
const city = (name: string, cx: number, cy: number) => {
  const recording = load(`overture-${name}.json`) as Recording;
  return { name, cell: { cx, cy }, rows: recording.rows, truth: (recording.osm ?? load(`${name}.json`)) as { elements: Way[] } };
};
const AUSTIN = city("austin", -9399, 3363);
const PARIS = city("paris", 170, 5428);
const SHIBUYA = city("shibuya", 12585, 3962);
const NAIROBI = city("nairobi", 4091, -143);
const CITIES = [AUSTIN, PARIS, SHIBUYA, NAIROBI];
const BORDER = load("overture-border.json") as Recording;
const FROM = { release: BORDER.release, mapDate: BORDER.mapDate };
const AT = Date.parse("2026-12-24T22:00:00Z");
const LIMIT = 30_000;

const sceneOf = (cell: CellId, rows: readonly unknown[]) => overtureScene(cell, rows, FROM, AT);

// ------------------------------------------------------------------------------------------- the engine

interface Exports extends Record<string, unknown> {
  memory: WebAssembly.Memory;
  open(lat: number, lon: number, heading: number, unix: number): number;
  alloc(bytes: number): number;
  cell_add(cx: number, cy: number, scene: number, sceneBytes: number, terrain: number, terrainBytes: number): number;
  request(cx: number, cy: number): number;
  mesh(): number;
  props(): number;
  status(): void;
  message_ptr(): number;
  message_len(): number;
}
const engine = new WebAssembly.Module(readFileSync(join(__dirname, "../../../../public/drop/drop.wasm")));
const STREET = 1;
const ROOF = 4;
const SIGNAL = 40;

/** An engine that keeps the cells it was given, as the page's does. `ground`: heights by longitude and latitude, else flat. */
function visit(first: CellId, ground?: (lon: number, lat: number) => number) {
  const e = new WebAssembly.Instance(engine, {}).exports as unknown as Exports;
  const message = () => new TextDecoder().decode(new Uint8Array(e.memory.buffer, e.message_ptr() >>> 0, e.message_len()));
  const put = (text: string) => {
    const bytes = new TextEncoder().encode(text);
    const at = e.alloc(bytes.length) >>> 0;
    new Uint8Array(e.memory.buffer).set(bytes, at);
    return [at, bytes.length] as const;
  };
  const [west, south, east, north] = cellBox(first);
  e.open((south + north) / 2, (west + east) / 2, NaN, 1_798_000_000);
  return (cell: CellId, scene: CellScene) => {
    const side = Array.from({ length: 21 }, (_, i) => i / 20);
    const [l, b, r, t] = windowOf(cell);
    const grid = ground && { width: 21, height: 21, bbox: [l, b, r, t], elevationsM: side.flatMap((v) => side.map((u) => ground(l + u * (r - l), t - v * (t - b)))) };
    const heights = grid ? put(JSON.stringify({ data: { schema: "arxiviq.terrain/1", status: "ready", grid } })) : [0, 0] as const;
    if (e.cell_add(cell.cx, cell.cy, ...put(`{"data":${fitScene(scene)}}`), ...heights)) throw new Error(message());
    const [w, s, x, n] = cellBox(cell);
    const [x0, y0, x1, y1] = [...new Float64Array(e.memory.buffer, e.request(cell.cx, cell.cy) >>> 0, 11)].slice(7);
    const local = ([lon, lat]: Point) => [x0 + ((lon - w) / (x - w)) * (x1 - x0), y0 + ((lat - s) / (n - s)) * (y1 - y0)];
    const [vertices, , indices, count] = new Uint32Array(e.memory.buffer, e.mesh() >>> 0, 4);
    const [props, standing] = new Uint32Array(e.memory.buffer, e.props() >>> 0, 2);
    e.status();
    const status = JSON.parse(message()) as { buildings: number; heightsKnown: number };
    const view = new DataView(e.memory.buffer);
    const corner = (k: number) => {
      const v = vertices + 36 * view.getUint32(indices + 4 * k, true);
      return { x: view.getFloat32(v, true), y: view.getFloat32(v + 4, true), z: view.getFloat32(v + 8, true), along: view.getFloat32(v + 12, true), kind: view.getInt8(v + 23), way: view.getUint16(v + 28, true) };
    };
    const faces = Array.from({ length: count / 3 }, (_, k) => [corner(3 * k), corner(3 * k + 1), corner(3 * k + 2)]).filter((f) => f[0].kind === STREET || f[0].kind === ROOF);
    const over = (kind: number, p: Point) => {
      const [px, py] = local(p);
      return faces.filter((f) => f[0].kind === kind && [0, 1, 2].every((i) => (f[(i + 1) % 3].x - f[i].x) * (py - f[i].y) - (f[(i + 1) % 3].y - f[i].y) * (px - f[i].x) >= -1e-3));
    };
    return {
      status, faces, north: y1, inside: ([lon, lat]: Point) => lon > w && lon < x && lat > s && lat < n,
      signals: Array.from({ length: standing }, (_, k) => view.getFloat32(props + 32 * k + 20, true)).filter((kind) => kind === SIGNAL).length,
      over: (kind: number, p: Point) => over(kind, p).length > 0,
      /** How cars go between two points of a street: with the line, against it, both ways, or no such street. */
      traffic(a: Point, b: Point): string[] {
        const [from, to] = [local(a), local(b)];
        return over(STREET, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]).map(([p, q, r]) => {
          if (p.way === 1) return "both";
          // "along" grows in the direction of travel: its slope over the face, against the direction of the line.
          const [ux, uy, vx, vy, u, v] = [q.x - p.x, q.y - p.y, r.x - p.x, r.y - p.y, q.along - p.along, r.along - p.along];
          const turn = ux * vy - uy * vx;
          return ((u * vy - v * uy) * (to[0] - from[0]) + (v * ux - u * vx) * (to[1] - from[1])) / turn > 0 ? "with" : "against";
        });
      },
    };
  };
}
const draw = (cell: CellId, scene: CellScene) => visit(cell)(cell, scene);

// ------------------------------------------------------------------------- the rows, read without ../overture.ts

const CAR = /^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street)$/;
const lineOf = (r: Raw) => r.geometry.coordinates as Line;
const ringOf = (r: Raw) => (r.geometry.type === "Polygon" ? r.geometry.coordinates[0] : []) as Line;
const osm = (r: Raw) => r.sources.every((s) => s.property || s.dataset === "OpenStreetMap");
const streets = (rows: Raw[]) => rows.filter((r) => r.type === "segment" && CAR.test(r.class ?? "") && osm(r));
const metres = (a: Point, b: Point) => Math.hypot((b[0] - a[0]) * 111_320 * Math.cos((a[1] * Math.PI) / 180), (b[1] - a[1]) * 110_900);
const lengthOf = (line: Line) => line.slice(1).reduce((sum, q, i) => sum + metres(line[i], q), 0);
/** What a street's rules say at a place on it, 0 to 1. */
const holds = <T extends { between?: number[] | null }>(rules: T[] | null | undefined, at: number) => (rules ?? []).filter(({ between }) => !between?.length || (between[0] <= at && at <= between[1]));

/** Steps of two metres or less on every car street of the rows: the ends, the point between them, the metres and the place on the street. */
const walk = (rows: Raw[]) => streets(rows).flatMap((row) => {
  const line = lineOf(row);
  const all = lengthOf(line);
  let gone = 0;
  return line.slice(1).flatMap((q, i) => {
    const long = metres(line[i], q);
    const n = Math.ceil(long / 2);
    const place = (t: number): Point => [line[i][0] + (q[0] - line[i][0]) * t, line[i][1] + (q[1] - line[i][1]) * t];
    const steps = Array.from({ length: n }, (_, k) => (k + 0.5) / n).map((t) => ({ row, long: long / n, at: (gone + t * long) / all, p: place(t), ends: [place(t - 0.5 / n), place(t + 0.5 / n)] as const }));
    gone += long;
    return steps;
  });
});
/** Metres of open street inside the cell: in the rows, and under a street the engine drew. */
function drawnMetres({ cell, rows }: { cell: CellId; rows: Raw[] }, scene: CellScene) {
  const seen = draw(cell, scene);
  const open = walk(rows).filter(({ p, row, at }) => seen.inside(p) && !holds(row.road_flags, at).some((f) => f.values?.includes("is_tunnel")));
  const sum = (steps: typeof open) => Math.round(steps.reduce((m, step) => m + step.long, 0));
  return { listed: sum(open), drawn: sum(open.filter(({ p }) => seen.over(STREET, p))) };
}
/** The mapping as it was measured first: every piece gets the number of its OpenStreetMap street. */
function oldNumbers(scene: CellScene, rows: Raw[]): CellScene {
  const steps = walk(rows);
  const wayAt = (p: Point) => {
    const { row, at } = steps.reduce((best, step) => (metres(step.p, p) < metres(best.p, p) ? step : best));
    return /^w(\d+)/.exec(holds(row.sources, at).map((s) => s.record_id ?? "").find((id) => id.startsWith("w")) ?? "")![1];
  };
  return { ...scene, roads: scene.roads.map((r) => ({ ...r, id: `osm:way:${wayAt([(r.coordinates[0][0] + r.coordinates[1][0]) / 2, (r.coordinates[0][1] + r.coordinates[1][1]) / 2])}` })) };
}

/** Streets on which the engine's cars go otherwise than the map service's answer says, and how many steps of the rows' streets were compared. */
function wrongWays({ cell, rows, truth }: { cell: CellId; rows: Raw[]; truth: { elements: Way[] } }, scene: CellScene) {
  const seen = draw(cell, scene);
  const recorded = new Set(streets(rows).flatMap((r) => lineOf(r).slice(1).flatMap((q, i) => [`${lineOf(r)[i]} ${q}`, `${q} ${lineOf(r)[i]}`])));
  const points = streets(rows).flatMap(lineOf);
  const crossings = points.filter((p, i) => points.findIndex((q) => String(q) === String(p)) < i);
  const wrong = new Set<number>();
  let compared = 0;
  for (const way of truth.elements) {
    if (!CAR.test(way.tags.highway?.replace("_link", "")) || way.tags.tunnel) continue;
    const says = way.tags.oneway === "yes" || way.tags.junction === "roundabout" ? "with" : way.tags.oneway === "-1" ? "against" : "both";
    const line = way.geometry.map((q): Point => [q.lon, q.lat]);
    line.slice(1).forEach((b, i) => {
      // Next to a crossing the end of the other street can lie on top.
      const middle: Point = [(line[i][0] + b[0]) / 2, (line[i][1] + b[1]) / 2];
      if (!recorded.has(`${line[i]} ${b}`) || !seen.inside(middle) || crossings.some((p) => metres(p, middle) < 8)) return;
      compared++;
      if (!seen.traffic(line[i], b).includes(says)) wrong.add(way.id);
    });
  }
  return { wrong: [...wrong], compared };
}

// ----------------------------------------------------------------------------------------------- the tests

describe("a row of Overture", () => {
  it("is the same in both spellings: true or 1, an empty list or none", () => {
    const row = streets(PARIS.rows).find((r) => r.road_flags)!;
    const house = PARIS.rows.find((r) => r.type === "building")!;
    const nothing = [undefined, null, []];
    for (const none of nothing) {
      expect(readRow({ ...row, width_rules: none, level_rules: none, road_flags: [{ values: ["is_bridge"], between: none }] }))
        .toEqual(readRow({ ...row, width_rules: undefined, level_rules: undefined, road_flags: [{ values: ["is_bridge"] }] }));
      expect(readRow({ ...row, access_restrictions: [{ access_type: "denied", between: none, when: { heading: "backward", mode: none, using: none, recognized: none, vehicle: none } }] }))
        .toEqual(readRow({ ...row, access_restrictions: [{ access_type: "denied", when: { heading: "backward" } }] }));
    }
    for (const [is_underground, houses] of [[true, 0], [1, 0], [false, 1], [0, 1], [null, 1], [undefined, 1]] as const) expect(sceneOf(PARIS.cell, [{ ...house, is_underground }]).buildings).toHaveLength(houses);
    // What is in the one form already stays as it is.
    for (const r of [...PARIS.rows, ...BORDER.rows]) expect(readRow(readRow(r))).toEqual(readRow(r));
  });

  it("that cannot be read is counted, and what comes twice counts once", () => {
    const [row] = streets(AUSTIN.rows);
    const broken = [{ ...row, id: undefined }, { ...row, geometry: null }, { ...row, geometry: { type: "LineString", coordinates: [[1, 2]] } }, null, "a street"];
    expect(readOverture([row, row, ...broken], FROM)).toMatchObject({ broken: broken.length, elements: readOverture([row], FROM).elements });
    const tree = PARIS.rows.find((r) => r.source_tags?.natural === "tree")!;
    expect(sceneOf(PARIS.cell, [tree, { ...tree, id: "as another kind", type: "infrastructure" }]).trees).toHaveLength(1);
    expect(readOverture([], FROM)).toMatchObject({ broken: 0, elements: [], observedAt: "2026-12-04T00:00:00Z" });
  });
});

describe("a column that holds something else", () => {
  /** JSON can hold this, and String() of it throws. */
  const NO_TEXT = { toString: 1 };

  it("throws nothing, in any row", () => {
    const rows = CITIES.flatMap((place) => place.rows);
    for (const column of new Set(rows.flatMap((r) => Object.keys(r)))) {
      for (const wrong of [undefined, null, [], {}, 0, 1, "", "constructor", [null], [{}], [[]], NO_TEXT, [NO_TEXT]]) expect(() => readOverture(rows.map((r) => ({ ...r, [column]: wrong })), FROM), `${column}: ${JSON.stringify(wrong)}`).not.toThrow();
    }
  });

  it("is counted as a row that cannot be read, or is no tag, where only a word can stand", () => {
    const rows = CITIES.flatMap((place) => place.rows);
    expect(readOverture(rows.map((r) => ({ ...r, geometry: { ...r.geometry, type: NO_TEXT } })), FROM)).toMatchObject({ broken: rows.length, elements: [] });
    const tagged = rows.filter((r) => r.source_tags);
    const odd = readOverture(tagged.map((r) => ({ ...r, source_tags: Object.fromEntries(Object.keys(r.source_tags!).map((k) => [k, NO_TEXT])) })), FROM);
    expect(odd.broken).toBe(0);
    expect(odd.elements.flatMap((e) => Object.keys(e.tags)).filter((k) => k !== "type")).toEqual([]);
  });
});

describe("the city made of Overture's rows", () => {
  it.each([AUSTIN, PARIS, SHIBUYA])("has the houses, waters, grounds, trees and lamps of the map service: $name", ({ name, cell, rows }) => {
    const { elements, observedAt } = readMapReply(load(`${name}.json`));
    const outline = (rings: Line[]) => rings.map((r) => [...new Set(r.map(String))].sort().join(" "));
    const seen = (s: CellScene) => ({
      houses: s.buildings.map((b) => [b.id, b.heightM, ...outline(b.rings)].join()).sort(), areas: s.areas.map((a) => [a.id, a.kind, ...outline(a.rings)].join()).sort(),
      lines: s.lines, trees: s.trees.map(String).sort(), lamps: s.lamps.map(String).sort(), signals: s.signals.map(([lon, lat]) => `${lon} ${lat}`).sort(),
    });
    const ours = seen(sceneOf(cell, rows));
    const theirs = seen(buildScene(cell, elements, { observedAt, at: AT, broken: 0 }));
    expect(ours).toEqual(theirs);
    expect(Object.values(ours).flat().length).toBeGreaterThan(2);
  });

  it("has the car park on the ground, and not the one below it", () => {
    const lots = NAIROBI.truth.elements.filter((e) => e.tags.amenity === "parking");
    const [open, below] = [lots.find((e) => !e.tags.parking)!, lots.find((e) => e.tags.parking === "underground")!];
    const paved = (rows: Raw[]) => sceneOf(NAIROBI.cell, rows).areas.map((a) => [a.id, a.kind]).sort();
    expect(paved(NAIROBI.rows)).toEqual([[`osm:way:${open.id}`, "paved"]]);
    // Control: the one below, taken for one on the ground.
    expect(paved(NAIROBI.rows.map((r) => (r.source_tags?.parking ? { ...r, source_tags: { ...r.source_tags, parking: "surface" } } : r)))).toEqual([[`osm:way:${open.id}`, "paved"], [`osm:way:${below.id}`, "paved"]]);
  });

  it.each([AUSTIN, PARIS, SHIBUYA])("knows of each street what the map service says of it: $name", ({ name, cell, rows }) => {
    const { elements, observedAt } = readMapReply(load(`${name}.json`));
    const facts = (s: CellScene) => new Map(s.roads.flatMap((r) => r.coordinates.slice(1).map((q, i) => [`${r.coordinates[i]} ${q}`, { highway: r.highway, oneway: r.oneway, bridge: r.bridge, level: r.level, tunnel: r.tunnel, widthM: r.widthM }])));
    const [ours, theirs] = [facts(sceneOf(cell, rows)), facts(buildScene(cell, elements, { observedAt, at: AT, broken: 0 }))];
    // Each copy goes on outside the window as far as its own pieces reach.
    const [w, s, e, n] = windowOf(cell);
    const here = [...theirs.keys()].filter((step) => step.split(" ").map((p) => p.split(",").map(Number)).every(([lon, lat]) => lon > w && lon < e && lat > s && lat < n));
    expect(here.map((step) => ours.get(step))).toEqual(here.map((step) => theirs.get(step)));
    expect(here.length).toBeGreaterThan(5);
  });

  it.each(CITIES)("is drawn with every metre of street in the rows: $name", (place) => {
    const { listed, drawn } = drawnMetres(place, sceneOf(place.cell, place.rows));
    expect(listed).toBeGreaterThan(100);
    expect(drawn).toBe(listed);
  }, LIMIT);

  it("control: with the street's number on each of its pieces, the engine leaves streets out", () => {
    for (const place of [PARIS, NAIROBI]) {
      const { listed, drawn } = drawnMetres(place, oldNumbers(sceneOf(place.cell, place.rows), place.rows));
      expect(drawn / listed, place.name).toBeLessThan(0.95);
    }
  }, LIMIT);

  it("numbers places by where they are: exactly, above every OpenStreetMap number, no two alike", () => {
    const places = new Map<number, string>();
    const pieces = new Set<number>();
    for (const { rows } of [...CITIES, BORDER]) {
      const recorded = new Set(streets(rows).flatMap(lineOf).map(String));
      for (const road of readOverture(rows, FROM).elements) {
        if (road.type !== "way" || !road.tags.highway || road.tags.area) continue;
        // Streets are cut at points of the map, never beside them.
        expect(road.line.every((p) => recorded.has(String(p)))).toBe(true);
        expect(pieces.has(road.id)).toBe(false);
        pieces.add(road.id);
        // OpenStreetMap stood at about 1.4e10 in 2026. Ours begin at 2 ** 52, west of Greenwich and south of the equator too.
        expect([road.id, ...road.nodes].every((n) => Number.isSafeInteger(n) && n >= 2 ** 52)).toBe(true);
        road.nodes.forEach((n, i) => expect(places.get(n) ?? places.set(n, String(road.line[i])).get(n)).toBe(String(road.line[i])));
      }
    }
    expect(new Set(places.values()).size).toBe(places.size);
    expect(places.size).toBeGreaterThan(300);
  });

  it("does not give the number of a place a second time within 3.3 degrees", () => {
    // By hand: from one place 1, 2, 4 and so on units of the seventh digit to the east, and as many to the north.
    const far = Array.from({ length: 26 }, (_, k) => 2 ** k / 1e7);
    const line = [[0, 0], ...far.map((d) => [d, 0]), ...far.map((d) => [0, d])].map(([x, y]): Point => [round7(-97.74 + x), round7(30.27 + y)]);
    const nodes = readOverture([{ ...streets(AUSTIN.rows)[0], geometry: { type: "LineString", coordinates: line } }], FROM).elements.flatMap((e) => (e.type === "way" ? e.nodes : []));
    expect(new Set(nodes).size).toBe(53);
  });

  it("keeps all things that stand on one place, though the place has one number", () => {
    const at = PARIS.rows.filter((r) => r.source_tags?.natural === "tree" || r.source_tags?.highway === "street_lamp").map((r) => ({ ...r, geometry: { type: "Point", coordinates: [2.3408563, 48.8588896] } }));
    const { trees, lamps } = sceneOf(PARIS.cell, at);
    expect([trees.length, lamps.length]).toEqual([2, 2]);
    expect(new Set(readOverture(at, FROM).elements.map((e) => e.id)).size).toBe(1);
  });

  it("gives a street without a number, two on the same place and one near the 180 degree line numbers of their own", () => {
    const [row] = streets(AUSTIN.rows);
    const nameless = { ...row, sources: [{ dataset: "OpenStreetMap" }] };
    const roads = sceneOf(AUSTIN.cell, [row, { ...nameless, id: "another" }]).roads;
    expect([new Set(roads.map((r) => r.id)).size, new Set(roads.map((r) => String(r.nodeIds))).size]).toEqual([2, 1]);
    const east = (coordinates: Line) => sceneOf({ cx: 19_147, cy: -1866 }, [{ ...nameless, geometry: { type: "LineString", coordinates } }]);
    const [road] = east([[179.9871, -16.79], [179.99, -16.79], [180, -16.79]]).roads;
    expect(road.nodeIds.every(Number.isSafeInteger) && new Set(road.nodeIds).size).toBe(3);
    // A line that jumps to the other side would run around the world.
    expect(east([[179.99, -16.79], [-179.99, -16.79]])).toMatchObject({ roads: [], notes: expect.arrayContaining([expect.stringContaining("1 mapped shapes")]) });
  });

  it("puts signals at the crossing they stand on, for which they need the number of the street's point", () => {
    const scene = sceneOf(PARIS.cell, PARIS.rows);
    expect(scene.signals).toHaveLength(2);
    expect(draw(PARIS.cell, scene).signals).toBeGreaterThan(0);
    // Control: with the numbers that the signals have in OpenStreetMap.
    const numbers = PARIS.truth.elements.filter((el) => el.tags.highway === "traffic_signals").map((el) => el.id);
    expect(draw(PARIS.cell, { ...scene, signals: scene.signals.map(([lon, lat], i) => [lon, lat, numbers[i]]) }).signals).toBe(0);
  }, LIMIT);

  describe("where a bridge crosses from one cell into the next", () => {
    const [SOUTH, NORTH] = [{ cx: -9398, cy: 3362 }, { cx: -9398, cy: 3363 }];
    // Made up: a hillside. Each cell knows only its own ground, so they disagree about the far end of the bridge.
    const hill = (lon: number, lat: number) => 100 + (lat - 30.27) * 4_500 + (lon + 97.74) * 3_800;
    /** The largest step in the deck of a raised street at the border, in metres, and how many of its corners lie there. */
    const step = (scenes: CellScene[]) => {
      const add = visit(SOUTH, hill);
      const [south, north] = scenes.map((scene, i) => add([SOUTH, NORTH][i], scene));
      const edge = ({ faces }: typeof south) => new Map(faces.flat().filter((c) => c.kind === STREET && Math.abs(c.y - south.north) < 0.02).map((c) => [c.x.toFixed(1), c.z]));
      const [a, b] = [edge(south), edge(north)];
      const steps = [...a].filter(([x]) => b.has(x)).map(([x, z]) => Math.abs(z - b.get(x)!));
      return { corners: steps.length, step: Math.max(...steps) };
    };
    let scenes: CellScene[];
    beforeAll(async () => {
      // Two cells can be built by two servers, from rows in another order: the second gets a copy of the file that has seen nothing.
      vi.resetModules();
      const other = await import("../overture");
      scenes = [sceneOf(SOUTH, BORDER.rows), other.overtureScene(NORTH, [...BORDER.rows].reverse(), FROM, AT)];
    });
    const numbers = (s: CellScene) => s.roads.map((r) => [r.id, ...r.nodeIds].join()).sort();

    it("has a recorded bridge part that lies in both cells", () => {
      const [, , , border] = cellBox(SOUTH);
      const across = scenes[0].roads.filter((r) => r.bridge && r.coordinates.some((p) => p[1] < border) && r.coordinates.some((p) => p[1] > border));
      expect(across.map((r) => [r.highway, r.level])).toEqual([["motorway", 1], ["motorway", 1]]);
    });
    it("gives the bridge the same numbers in both, and the two halves of its deck meet", () => {
      expect(numbers(scenes[1])).toEqual(numbers(scenes[0]));
      const { corners, step: high } = step(scenes);
      expect(corners).toBeGreaterThanOrEqual(4);
      expect(high).toBeLessThan(0.1);
    }, LIMIT);
    it("control: with numbers from a counter in each cell, the deck breaks at the border", () => {
      const counted = scenes.map((scene, cell) => {
        const book = new Map<number, number>();
        const count = (n: number) => book.get(n) ?? book.set(n, book.size + 1 + cell * 7).get(n)!;
        return { ...scene, roads: scene.roads.map((r) => ({ ...r, nodeIds: r.nodeIds.map(count) })) };
      });
      expect(step(counted).step).toBeGreaterThan(1);
    }, LIMIT);
  });

  it.each(CITIES)("lets cars go the way the map service says, on one-way and other streets: $name", (place) => {
    const { wrong, compared } = wrongWays(place, sceneOf(place.cell, place.rows));
    expect(wrong).toEqual([]);
    expect(compared).toBeGreaterThan(5);
  }, LIMIT);

  it("control: one street turned on purpose is found", () => {
    const id = 15404286;
    const turn = (rule: string) => AUSTIN.rows.map((r) => (r.sources.some((s) => s.record_id?.startsWith(`w${id}@`)) ? { ...r, access_restrictions: r.access_restrictions!.map((a) => ({ ...a, when: { ...a.when!, heading: rule } })) } : r));
    expect(wrongWays(AUSTIN, sceneOf(AUSTIN.cell, turn("backward"))).wrong).toEqual([]);
    expect(wrongWays(AUSTIN, sceneOf(AUSTIN.cell, turn("forward"))).wrong).toEqual([id]);
  }, LIMIT);

  it("keeps a one-way rule to the part of the street that it is for", () => {
    const parts = streets(SHIBUYA.rows).filter((r) => r.access_restrictions?.some((a) => a.when?.heading && a.between));
    expect(parts.map((r) => r.access_restrictions!.map((a) => a.between!.map((v) => v.toFixed(2))))).toEqual([[["0.30", "1.00"]], [["0.00", "0.88"]]]);
    /** Metres on which the engine's cars go otherwise than the row says at that place, of the metres that are one-way and of the others. */
    const wrong = (rows: Raw[]) => {
      const seen = draw(SHIBUYA.cell, sceneOf(SHIBUYA.cell, rows));
      const steps = walk(parts).filter(({ p }) => seen.inside(p)).map((step) => ({ ...step, says: holds(step.row.access_restrictions, step.at).length ? "with" : "both" }));
      return ["with", "both"].map((says) => {
        const those = steps.filter((step) => step.says === says);
        expect(those.length).toBeGreaterThan(10);
        return Math.round(those.filter(({ ends: [a, b] }) => !seen.traffic(a, b).includes(says)).reduce((sum, step) => sum + step.long, 0));
      });
    };
    expect(wrong(SHIBUYA.rows)).toEqual([0, 0]);
    // Control: the same rules for the whole street.
    const spread = wrong(SHIBUYA.rows.map((r) => (parts.includes(r) ? { ...r, access_restrictions: r.access_restrictions!.map((a) => ({ ...a, between: null })) } : r)));
    expect(spread[0]).toBe(0);
    expect(spread[1]).toBeGreaterThan(30);
  }, LIMIT);

  it("shows a street only where anybody may drive at any hour", () => {
    const [row] = streets(AUSTIN.rows);
    const roads = (...access_restrictions: unknown[]) => sceneOf(AUSTIN.cell, [{ ...row, access_restrictions }]).roads.map((r) => r.oneway);
    expect(roads({ access_type: "denied", when: { heading: "backward" } }, { access_type: "allowed", when: { mode: ["motor_vehicle"] } })).toEqual(["forward"]);
    expect(roads({ access_type: "denied" }, { access_type: "allowed", when: { mode: ["motor_vehicle"] } })).toEqual(["both"]);
    for (const other of [{ mode: ["bicycle"], heading: "backward" }, { mode: ["hgv", "bus"] }, { vehicle: [{ dimension: "height" }] }]) expect(roads({ access_type: "denied", when: other })).toEqual(["both"]);
    for (const closed of [{ access_type: "denied" }, { access_type: "denied", when: { mode: ["car"] } }, { access_type: "allowed", when: { recognized: ["as_private"] } }, { access_type: "allowed", when: { using: ["at_destination"] } },
      { access_type: "denied", when: { during: "Mo-Fr 07:00-09:00" } }, { access_type: "denied", when: { heading: "backward", during: "Mo-Fr 07:00-09:00" } }]) expect(roads(closed)).toEqual([]);
    expect(roads({ access_type: "denied", when: { heading: "forward" } })).toEqual(["reverse"]);
    expect(roads({ access_type: "denied", when: { heading: "backward" } }, { access_type: "denied", when: { heading: "forward" } })).toEqual([]);
    // To be allowed one way is not to be denied the other.
    for (const heading of ["forward", "backward"]) expect(roads({ access_type: "allowed", when: { heading } })).toEqual(["both"]);
  });

  it("takes a motorway without a rule for one-way, as the map does, and no other street", () => {
    const [row] = streets(AUSTIN.rows);
    const way = (change: Partial<Raw>) => sceneOf(AUSTIN.cell, [{ ...row, access_restrictions: null, ...change }]).roads.map((r) => [r.highway, r.oneway]);
    expect([way({ class: "motorway" }), way({ class: "motorway", subclass: "link" }), way({ class: "trunk" })]).toEqual([[["motorway", "forward"]], [["motorway_link", "forward"]], [["trunk", "both"]]]);
  });

  it("cuts a street where something changes, knows a link road by each spelling, and shows none that is being built or given up", () => {
    const [row] = streets(AUSTIN.rows);
    const roads = (change: Partial<Raw>) => sceneOf(AUSTIN.cell, [{ ...row, ...change }]).roads;
    const [a, b, ...more] = roads({ road_flags: [{ values: ["is_tunnel"], between: [0.1, 0.55] }, { values: ["is_tunnel"], between: [0, 0.1] }] }).slice(1);
    expect([a.tunnel, b.tunnel, more.length, a.nodeIds.at(-1) === b.nodeIds[0]]).toEqual([true, false, 0, true]);
    expect(lengthOf(b.coordinates) / lengthOf(lineOf(row))).toBeCloseTo(0.45, 3);
    // The number hangs on where a piece begins, not on how many come before it.
    expect(roads({ road_flags: [{ values: ["is_tunnel"], between: [0, 0.55] }] })[1].id).toBe(b.id);
    for (const link of [{ subclass: "link" }, { subclass_rules: [{ value: "link" }] }, { road_flags: [{ values: ["is_link"] }] }]) expect(roads(link).map((r) => r.highway)).toEqual(["primary_link"]);
    for (const flag of ["is_under_construction", "is_abandoned"]) expect(roads({ road_flags: [{ values: [flag] }] })).toEqual([]);
  });

  describe("is OpenStreetMap's and nobody else's", () => {
    const { cell, rows } = AUSTIN;
    const houses = rows.filter((r) => r.type === "building");
    const made = houses.filter((r) => !osm(r));
    const tomtom = rows.filter((r) => r.type === "segment" && !osm(r));
    const borrowed = houses.filter((r) => osm(r) && r.sources.some((s) => s.property === "/properties/height" && s.dataset !== "OpenStreetMap"));
    const other = (row: Raw, change: Partial<Raw>) => rows.map((r) => (r === row ? { ...r, ...change } : r));
    const OSM = [{ dataset: "OpenStreetMap", record_id: "w1@1" }] as Raw["sources"];
    const middle = (r: Raw): Point => [(lineOf(r)[0][0] + lineOf(r)[1][0]) / 2, (lineOf(r)[0][1] + lineOf(r)[1][1]) / 2];

    it("leaves out houses drawn by machines, and says how many", () => {
      const seen = draw(cell, sceneOf(cell, rows));
      expect(made).toHaveLength(2);
      expect(seen.status.buildings).toBe(houses.filter((r) => osm(r) && seen.inside(middleOf(ringOf(r)))).length);
      for (const r of made) expect(seen.over(ROOF, pointInside(ringOf(r))!)).toBe(false);
      expect(sceneOf(cell, rows).notes.join(" ")).toContain("2 houses");
      // Control: let through, it stands there.
      expect(draw(cell, sceneOf(cell, other(made[0], { sources: OSM }))).over(ROOF, pointInside(ringOf(made[0]))!)).toBe(true);
    }, LIMIT);

    it("leaves out the street pieces of TomTom, and says how many", () => {
      expect(tomtom.map((r) => r.sources[0].dataset)).toEqual(["TomTom", "TomTom"]);
      expect(sceneOf(cell, rows).notes.join(" ")).toContain("2 street pieces");
      // Its class alone would hide it. As a street for cars it is hidden by its source, and control: let through, it is drawn.
      const as = (sources: Raw["sources"]) => draw(cell, sceneOf(cell, other(tomtom[0], { class: "residential", sources }))).over(STREET, middle(tomtom[0]));
      expect([as(tomtom[0].sources), as([...OSM, ...tomtom[0].sources]), as([]), as(OSM)]).toEqual([false, false, false, true]);
    }, LIMIT);

    it("leaves out what has its shape from another maker, whole or in part, and nothing for a fact that is not used", () => {
      const [street, house] = [streets(rows)[0], houses.find((r) => osm(r) && !borrowed.includes(r))!];
      const from = (row: Raw, ...sources: Raw["sources"]) => {
        const { roads, buildings, notes } = sceneOf(cell, [{ ...row, sources: [...row.sources, ...sources] }]);
        return [roads.length + buildings.length, /1 (house|street piece)\b/.exec(notes.join(" "))?.[0]];
      };
      const shape = { property: "/geometry", dataset: "TomTom" };
      expect([from(street, shape), from(house, shape)]).toEqual([[0, "1 street piece"], [0, "1 house"]]);
      expect(from(street, { ...shape, between: [0, 0.4] })).toEqual([1, "1 street piece"]);
      for (const fact of [{ ...shape, dataset: "OpenStreetMap" }, { ...shape, property: "/routes" }, { ...shape, property: "/properties/names" }]) expect([from(street, fact), from(house, fact)]).toEqual([[1, undefined], [1, undefined]]);
    });

    it("takes a height only where OpenStreetMap says it", () => {
      expect(borrowed.length).toBeGreaterThan(5);
      const known = (r: Raw) => Boolean(r.num_floors) || (r.height != null && !borrowed.includes(r));
      const seen = draw(cell, sceneOf(cell, rows));
      expect(seen.status.heightsKnown).toBe(houses.filter((r) => osm(r) && known(r) && seen.inside(middleOf(ringOf(r)))).length);
      // Control: a borrowed height taken for one of the map's.
      const one = borrowed.find((r) => !r.num_floors && seen.inside(middleOf(ringOf(r))))!;
      expect(draw(cell, sceneOf(cell, other(one, { sources: one.sources.slice(0, 1) }))).status.heightsKnown).toBe(seen.status.heightsKnown + 1);
    }, LIMIT);

    it("takes a count of floors by the same rule, and does not mind who says how high the roof is", () => {
      const house = houses.find((r) => osm(r) && !borrowed.includes(r))!;
      const says = (change: Partial<Raw>, ...facts: string[]) => {
        const [b] = sceneOf(cell, [{ ...house, height: null, num_floors: null, ...change, sources: [...house.sources, ...facts.map((property) => ({ property, dataset: "Microsoft ML Buildings" }))] }]).buildings;
        return [b.heightSource, b.heightM];
      };
      const floors = says({ num_floors: 4 });
      expect(floors).toEqual(["levels", expect.any(Number)]);
      expect(says({ num_floors: 4 }, "/properties/num_floors")).toEqual(["unknown", null]);
      expect(says({ num_floors: 4, height: 30 }, "/properties/height")).toEqual(floors);
      expect(says({ num_floors: 4, height: 30 }, "/properties/roof_height", "/properties/num_floors_underground")).toEqual(["published", 30]);
    });
  });

  describe("knows a roundabout by its ring", () => {
    const ring = new Set(NAIROBI.truth.elements.filter((w) => w.tags.junction === "roundabout").map((w) => w.id));
    const arcs = streets(NAIROBI.rows).filter((r) => r.sources.some((s) => ring.has(Number(/^w(\d+)/.exec(s.record_id ?? "")?.[1]))));
    const oneway = (rows: Raw[]) => sceneOf(NAIROBI.cell, rows).roads.filter((r) => r.oneway !== "both").length;
    const on = new Set(arcs.flatMap(lineOf).map(String));
    /** The pieces of the ring as a cell has them. */
    const round = (cell: CellId, rows: Raw[]) => sceneOf(cell, rows).roads.filter((r) => r.coordinates.every((p) => on.has(String(p)))).map((r) => ({ id: r.id, oneway: r.oneway })).sort((a, b) => (a.id < b.id ? -1 : 1));

    it("joins the pieces of eleven streets, none of which has a rule of its own", () => {
      expect([ring.size, arcs.length]).toEqual([11, 12]);
      expect(arcs.some((r) => r.access_restrictions)).toBe(false);
      expect(oneway(arcs)).toBe(0); // Without the streets that meet it, a ring is only a ring.
      expect(oneway(NAIROBI.rows)).toBeGreaterThanOrEqual(oneway(NAIROBI.rows.filter((r) => !arcs.includes(r))) + 12);
      expect(sceneOf(NAIROBI.cell, NAIROBI.rows).notes.join(" ")).toMatch(/1 roundabout\b/);
    });
    it("finds the small one in Austin, where cars go round against the clock", () => {
      const { roads } = sceneOf(AUSTIN.cell, AUSTIN.rows);
      const pieces = roads.filter((r) => r.coordinates.every((p) => metres(p, [-97.74813, 30.27367]) < 12));
      expect(pieces.map((r) => r.oneway)).toEqual(Array(8).fill("forward"));
    });
    it("control: each piece judged alone, or the ring with a gap in it, stays open both ways", () => {
      expect(arcs.flatMap((r) => sceneOf(NAIROBI.cell, [r]).roads).filter((r) => r.oneway !== "both")).toEqual([]);
      const rest = oneway(NAIROBI.rows.filter((r) => !arcs.includes(r)));
      for (const gap of arcs) expect(oneway(NAIROBI.rows.filter((r) => r !== gap))).toBe(rest);
    });
    it("needs other streets at three places of the ring: with fewer it is a loop that stays open both ways", () => {
      const arms = streets(NAIROBI.rows).filter((r) => !arcs.includes(r) && lineOf(r).some((p) => on.has(String(p))));
      const ways = new Map<number, string>();
      arms.forEach((_, i) => {
        const some = arms.slice(0, i + 1);
        const places = new Set(some.flatMap(lineOf).map(String).filter((p) => on.has(p))).size;
        ways.set(places, [...new Set(round(NAIROBI.cell, [...arcs, ...some]).map((r) => r.oneway))].join());
      });
      expect([...ways].slice(0, 4)).toEqual([[1, "both"], [2, "both"], [3, "forward"], [4, "forward"]]);
    });

    describe("on the border of two cells", () => {
      const NORTH = { cx: 4091, cy: -142 };
      const within = (box: Box) => streets(NAIROBI.rows).filter((r) => cutLine(lineOf(r), box).length);
      /** Metres of the ring inside a cell, and those of them on which the engine's cars go round and not both ways. */
      const cars = (cell: CellId, rows: Raw[]) => {
        const seen = draw(cell, sceneOf(cell, rows));
        const steps = walk(arcs).filter(({ p }) => seen.inside(p));
        const sum = (those: typeof steps) => Math.round(those.reduce((m, step) => m + step.long, 0));
        return { ring: sum(steps), round: sum(steps.filter(({ ends: [a, b] }) => seen.traffic(a, b).includes("with"))) };
      };

      it("finds it in both, when each has the streets of its streetBox", () => {
        const [south, north] = [NAIROBI.cell, NORTH].map((cell) => round(cell, within(streetBox(cell))));
        expect(south.length).toBeGreaterThan(12);
        expect(north).not.toHaveLength(0);
        expect(south).toEqual(expect.arrayContaining(north));
        expect(new Set(south.map((r) => r.oneway))).toEqual(new Set(["forward"]));
        for (const cell of [NAIROBI.cell, NORTH]) {
          const { ring, round: driven } = cars(cell, within(streetBox(cell)));
          expect(ring).toBeGreaterThan(100);
          expect(driven).toBe(ring);
        }
      }, LIMIT);
      it("takes no street that only the streetBox touches into the scene, and says nothing of it", () => {
        const WEST = { cx: 4090, cy: -143 };
        const found = (s: CellScene) => /\d+ roundabouts?\b/.exec(s.notes.join(" "))?.[0];
        for (const [cell, note] of [[NORTH, "1 roundabout"], [WEST, undefined]] as const) {
          const scene = sceneOf(cell, within(streetBox(cell)));
          expect(arcs.every((r) => cutLine(lineOf(r), streetBox(cell)).length)).toBe(true);
          expect(scene.roads.map((r) => r.id).sort()).toEqual(sceneOf(cell, within(windowOf(cell))).roads.map((r) => r.id).sort());
          expect(found(scene)).toBe(note);
        }
        const others = AUSTIN.rows.filter((r) => r.type === "segment" && !osm(r));
        expect([AUSTIN.cell, { ...AUSTIN.cell, cx: AUSTIN.cell.cx - 1 }].map((cell) => sceneOf(cell, others).notes.join(" ").includes("street piece"))).toEqual([true, false]);
      });
      it("control: from the streets of its window alone, the northern one has an open arc with cars both ways", () => {
        expect(new Set(round(NORTH, within(windowOf(NORTH))).map((r) => r.oneway))).toEqual(new Set(["both"]));
        const { ring, round: driven } = cars(NORTH, within(windowOf(NORTH)));
        expect(driven).toBeLessThan(ring / 2);
      }, LIMIT);
      it("reaches in every direction, on every latitude, half the length of the longest ring past the window", () => {
        for (const cell of [NORTH, AUSTIN.cell, { cx: 100, cy: 8850 }, { cx: 100, cy: -8850 }]) {
          const [[w, s, e, n], [west, south, east, north]] = [windowOf(cell), streetBox(cell)];
          for (const far of [metres([w, s], [west, s]), metres([w, n], [west, n]), metres([e, s], [east, s]), metres([e, n], [east, n]), metres([w, s], [w, south]), metres([w, n], [w, north])]) {
            expect(far).toBeGreaterThanOrEqual(350);
            expect(far).toBeLessThan(365);
          }
        }
      });
    });
  });

  it("takes the sea as the area it comes as, and makes no second one from the coast of an island", () => {
    const [w, s, e, n] = windowOf(AUSTIN.cell);
    const sea = { id: "sea", type: "water", subtype: "ocean", class: "ocean", geometry: { type: "Polygon", coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] }, sources: [{ property: "", dataset: "OpenStreetMap", record_id: null }] };
    const [x, y] = [(w + e) / 2, (s + n) / 2];
    const island = { ...sea, id: "island", type: "land", class: "island", source_tags: { natural: "coastline", place: "island" }, geometry: { type: "Polygon", coordinates: [[[x, y], [x, y + 0.001], [x + 0.001, y], [x, y]]] } };
    expect(sceneOf(AUSTIN.cell, [sea, island]).areas).toMatchObject([{ kind: "water", rings: [{ length: 5 }] }]);
    expect(sceneOf(AUSTIN.cell, [island]).areas).toEqual([]);
  });

  it("carries the date of the map and what is lost in its notes, the way the service tells of an old copy", () => {
    const told = (text: string) => {
      const { source, notes } = (JSON.parse(text) as CellScene);
      return [source.observedAt.startsWith("2026-12-04"), ...[/2026-12-04/, /2026-12-16\.0/, /Overture Maps/, /closed to cars/, /two-way/, /paved/].map((what) => notes.some((note) => what.test(note)))];
    };
    expect(told(fitScene(sceneOf(PARIS.cell, PARIS.rows))!)).toEqual(Array(7).fill(true));
    // Control: the same elements without the notes.
    const { elements, observedAt, broken } = readOverture(PARIS.rows, FROM);
    expect(told(fitScene(buildScene(PARIS.cell, elements, { observedAt, at: AT, broken }))!)).toEqual([true, ...Array(6).fill(false)]);
    // Word for word, so that none of the losses goes missing unseen.
    expect(sceneOf(PARIS.cell, PARIS.rows).notes).toEqual([
      "This is the map as it was on 2026-12-04, by way of Overture Maps (release 2026-12-16.0). What was built or changed since is not in it.",
      "That way loses some of the map: streets closed to cars, or closed at certain hours, can show as open, one-way streets and roundabouts as two-way, a two-way motorway or its link road as one-way, and paved squares can be missing.",
    ]);
  });
});

/** The mean of an outline's corners, by which the engine gives a house to a cell. */
function middleOf(ring: Line): Point {
  const corners = ring.slice(1);
  return [0, 1].map((i) => corners.reduce((sum, c) => sum + c[i], 0) / corners.length) as Point;
}
