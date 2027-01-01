// Rows of Overture Maps as the elements that ./scene.ts builds from. Overture gives OpenStreetMap out again as files, among
// the data of other makers, which stay out here. A street there is one row for many streets of the map, and what holds for a
// part of it comes with that part's place.
// Nothing calls this file yet: reading the rows out of Overture's files is a step of its own.

import { createHash } from "node:crypto";
import type { ScenePoint } from "@/lib/liveWorld/scene";
import { HIGHWAYS, type Fields } from "@/lib/liveWorld/sceneSource";
import { round7, windowOf, type Box, type CellId } from "./grid";
import { readMapReply, type MapReply } from "./osm";
import { area2, cutLine, type Line } from "./rings";
import { buildScene, type CellScene } from "./scene";

// ------------------------------------------------------------------------------------------- a row

/** From where to where on a street, as shares of its length. None or empty: all of it. */
interface Part { between?: number[] | null }
type List<T> = T[] | null;

/**
 * One row, by Overture's published schema (docs.overturemaps.org/schema, read on 24 December 2026), in the columns used here.
 * Whoever reads the files fills exactly this. A column may be missing, null or an empty list, and a yes may be a 1.
 */
export interface OvertureRow {
  id: string;
  type: "segment" | "building" | "water" | "land_use" | "land" | "infrastructure";
  geometry: { type: "Point"; coordinates: number[] } | { type: "LineString"; coordinates: number[][] } | { type: "Polygon"; coordinates: number[][][] } | { type: "MultiPolygon"; coordinates: number[][][][] };
  /** Who says it. With a `property`, such as "/properties/height" or "/geometry", only that; else the whole row. `record_id`: "w123@4". */
  sources: List<Part & { property?: string | null; dataset: string; record_id?: string | null }>;
  subtype?: string | null;
  class?: string | null;
  subclass?: string | null;
  road_flags?: List<Part & { values: List<string> }>;
  level_rules?: List<Part & { value: number }>;
  width_rules?: List<Part & { value: number }>;
  subclass_rules?: List<Part & { value: string }>;
  access_restrictions?: List<Part & {
    access_type: string;
    when?: { heading?: string | null; during?: string | null; mode?: List<string>; using?: List<string>; recognized?: List<string>; vehicle?: List<{ dimension?: string | null }> } | null;
  }>;
  height?: number | null;
  num_floors?: number | null;
  is_underground?: boolean | 0 | 1 | null;
  /** The map's own tags. Streets and buildings have none. */
  source_tags?: Record<string, string> | null;
}

const DEPTH = ["Point", "LineString", "Polygon", "MultiPolygon"];
const SHAPES = new Map<unknown, string[]>([["segment", ["LineString"]], ["building", ["Polygon", "MultiPolygon"]], ["water", DEPTH], ["land_use", DEPTH], ["land", DEPTH], ["infrastructure", DEPTH]]);

const record = (v: unknown): Fields | null => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Fields) : null);
const text = (v: unknown) => (typeof v === "string" && v ? v : null);
const number = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const list = <T>(v: unknown, read: (item: Fields) => T): T[] => (Array.isArray(v) ? v.map(record).filter((r) => r !== null).map(read) : []);
const words = (v: unknown): string[] => (Array.isArray(v) ? v.filter((w) => typeof w === "string") : []);
const part = ({ between: b }: Fields): [number, number] => (Array.isArray(b) && b.length === 2 && b.every((v) => number(v) !== null) ? [b[0], b[1]] : [0, 1]);
/** Points, lines and rings down to `depth` lists, or null when a place in them is none or a line jumps over the 180 degree line. */
function places(v: unknown, depth: number): unknown[] | null {
  if (!Array.isArray(v)) return null;
  if (!depth) return number(v[0]) !== null && number(v[1]) !== null && Math.abs(v[0]) <= 180 && Math.abs(v[1]) <= 90 ? [v[0], v[1]] : null;
  const inner = v.map((item) => places(item, depth - 1));
  if (inner.length < (depth === 1 ? 2 : 1) || inner.some((item) => item === null)) return null;
  return depth === 1 && (inner as Line).some((p, i, line) => i > 0 && Math.abs(p[0] - line[i - 1][0]) > 180) ? null : inner;
}

/** The one place where the spellings of different readers become one: no list is empty, no part is all, 1 is true. Null: unreadable. */
export function readRow(raw: unknown) {
  const r = record(raw);
  const shape = record(r?.geometry);
  const form = text(shape?.type);
  if (!r || !text(r.id)?.trim() || !form || !SHAPES.get(r.type)?.includes(form)) return null;
  const coordinates = places(shape!.coordinates, DEPTH.indexOf(form));
  return coordinates && {
    id: r.id as string, type: r.type as OvertureRow["type"], geometry: { type: form, coordinates } as OvertureRow["geometry"],
    sources: list(r.sources, (s) => ({ property: text(s.property), dataset: text(s.dataset), record_id: text(s.record_id), between: part(s) })),
    subtype: text(r.subtype), class: text(r.class), subclass: text(r.subclass),
    road_flags: list(r.road_flags, (f) => ({ values: words(f.values), between: part(f) })),
    level_rules: list(r.level_rules, (l) => ({ value: number(l.value), between: part(l) })),
    width_rules: list(r.width_rules, (w) => ({ value: number(w.value), between: part(w) })),
    subclass_rules: list(r.subclass_rules, (s) => ({ value: text(s.value), between: part(s) })),
    access_restrictions: list(r.access_restrictions, (a) => {
      const when = record(a.when) ?? {};
      return {
        access_type: text(a.access_type), between: part(a),
        when: { heading: text(when.heading), during: text(when.during), mode: words(when.mode), using: words(when.using), recognized: words(when.recognized), vehicle: list(when.vehicle, (v) => ({ dimension: text(v.dimension) })) },
      };
    }),
    height: number(r.height), num_floors: number(r.num_floors), is_underground: r.is_underground === true || r.is_underground === 1,
    source_tags: record(r.source_tags) ?? {},
  };
}
type Row = NonNullable<ReturnType<typeof readRow>>;

// --------------------------------------------------------------------------------------- its numbers

/** Above every number of OpenStreetMap (about 1.4e10 in 2026), and up to twice this a number is still exact. */
const OURS = 2 ** 52;
/** From Overture's own id and the place on it: the same in every cell and every reading. The engine keeps one street of a number. */
const numberOf = (id: string, from = 0) => OURS + parseInt(createHash("sha256").update(`${id} ${from}`).digest("hex").slice(0, 13), 16);
/** From the place alone, so that two cells agree on it without asking. Two places share one only when they lie 6.7 degrees apart. */
const nodeOf = ([lon, lat]: ScenePoint) => OURS + wrap(lon) * 2 ** 26 + wrap(lat);
const wrap = (degrees: number) => { const v = Math.round(degrees * 1e7) % 2 ** 26; return v < 0 ? v + 2 ** 26 : v; };

// -------------------------------------------------------------------------------- whose word a row is

type Source = Row["sources"][number];
const whole = (s: Source) => !s.property;
/** Which one fact a source is for: "height" of "/properties/height". */
const fact = (s: Source) => s.property?.split("/").pop();
/** Who made the thing: the sources of the whole row, and those of its shape. */
const makers = (row: Row) => row.sources.filter((s) => whole(s) || fact(s) === "geometry");
const ofMap = (sources: Source[]) => sources.some(whole) && sources.every((s) => s.dataset === "OpenStreetMap");
const mapId = (row: Row) => row.sources.find(whole)?.record_id;
/** A height or a count of floors that another maker measured is not the map's. */
const said = (row: Row, what: "height" | "num_floors") => row[what] !== null && row.sources.every((s) => fact(s) !== what || s.dataset === "OpenStreetMap");

// ------------------------------------------------------------------------------------------- streets

interface Piece { id: number; line: Line; metres: number; tags: Record<string, string> }

/** Metres from the start to each point, on the ellipsoid: on a ball the places miss their points by up to 6 m in Tokyo. */
function metresAlong(line: Line): number[] {
  const phi = (line[0][1] * Math.PI) / 180;
  const [x, y] = [111_412.84 * Math.cos(phi) - 93.5 * Math.cos(3 * phi), 111_132.95 - 559.82 * Math.cos(2 * phi) + 1.17 * Math.cos(4 * phi)];
  let sum = 0;
  return line.map((p, i) => (sum += i ? Math.hypot((p[0] - line[i - 1][0]) * x, (p[1] - line[i - 1][1]) * y) : 0));
}

const CAR = new Set(["vehicle", "motor_vehicle", "car"]);
/**
 * What the rules say to cars, as the map's own tags. What only some may do, or only at times, is not open: ./scene.ts leaves it
 * out. It also takes a motorway or its link road that says nothing for one-way, as the map does.
 */
function access(rules: Row["access_restrictions"]): Record<string, string> {
  const tags: Record<string, string> = {};
  const closed = new Set<string>();
  for (const { access_type: type, when } of rules) {
    if (when.vehicle.length || (when.mode.length && !when.mode.some((m) => CAR.has(m)))) continue;
    if (when.during) tags[when.heading ? "oneway:conditional" : "access:conditional"] = when.during;
    else if (when.heading) {
      if (type === "denied") closed.add(when.heading);
    } else tags.access = type === "denied" ? "no" : when.using.length || when.recognized.length ? "private" : "yes";
  }
  if (closed.size > 1) tags.access = "no";
  else if (closed.size) tags.oneway = closed.has("backward") ? "yes" : "-1";
  return tags;
}

/** A street as pieces on which nothing changes, end to end over the whole line. `others`: pieces that are not OpenStreetMap's. */
function piecesOf(row: Row): { pieces: Piece[]; others: number } {
  const line = [...(row.geometry.coordinates as Line)];
  const along = metresAlong(line);
  const all = along[along.length - 1];
  const rules = [makers(row), row.road_flags, row.level_rules, row.width_rules, row.subclass_rules, row.access_restrictions].flat();
  const cuts = [0];
  // Two changes within a metre are one, or a piece would be shorter than the street is wide.
  for (const cut of rules.flatMap((r) => r.between).sort((a, b) => a - b)) if ((cut - cuts[cuts.length - 1]) * all > 1 && (1 - cut) * all > 1) cuts.push(cut);
  const at = cuts.map((cut) => {
    // At the point that is meant. Where there is none within 10 cm, the place itself becomes one.
    const k = along.findIndex((m) => m > cut * all - 0.1);
    if (cut && along[k] > cut * all + 0.1) {
      const t = (cut * all - along[k - 1]) / (along[k] - along[k - 1]);
      line.splice(k, 0, [0, 1].map((i) => round7(line[k - 1][i] + t * (line[k][i] - line[k - 1][i]))) as ScenePoint);
      along.splice(k, 0, cut * all);
    }
    return k;
  });
  let others = 0;
  const pieces: Piece[] = [];
  cuts.forEach((cut, i) => {
    const middle = (cut + (cuts[i + 1] ?? 1)) / 2;
    const here = <T extends { between: number[] }>(list: T[]) => list.filter(({ between: [a, b] }) => a <= middle && middle <= b);
    if (!ofMap(here(makers(row)))) return void others++;
    const flags = here(row.road_flags).flatMap((f) => f.values);
    const link = flags.includes("is_link") || (here(row.subclass_rules)[0]?.value ?? row.subclass) === "link";
    const highway = link && HIGHWAYS.includes(`${row.class}_link`) ? `${row.class}_link` : String(row.class);
    if (!HIGHWAYS.includes(highway) || flags.includes("is_under_construction") || flags.includes("is_abandoned")) return;
    const tags: Record<string, string> = { highway, ...access(here(row.access_restrictions)) };
    if (flags.includes("is_bridge")) tags.bridge = "yes";
    if (flags.includes("is_tunnel")) tags.tunnel = "yes";
    const [level, width] = [here(row.level_rules)[0]?.value, here(row.width_rules)[0]?.value];
    if (level) tags.layer = String(level);
    if (width) tags.width = String(width);
    const end = at[i + 1] ?? line.length - 1;
    pieces.push({ id: numberOf(row.id, cut), line: line.slice(at[i], end + 1), metres: along[end] - along[at[i]], tags });
  });
  return { pieces, others };
}

/** Area against that of a circle as long. In one cell each of Austin, Paris, Shibuya and Nairobi the five roundabouts had 0.987 and more, all else 0.942 and less. */
const ROUND = 0.96;
/** Metres once around. */
const LONGEST = 700;
/**
 * Where the street rows of a cell must be read from: every street that touches this box. It reaches 350 m past the window, for
 * no ring is wider than half its length. With the streets of the window alone a roundabout on the border of two cells is a ring
 * in one and an open arc in the other: cars go round it here and both ways there.
 */
export function streetBox(cell: CellId): Box {
  const [w, s, e, n] = windowOf(cell);
  const up = LONGEST / 2 / 110_500;
  const wide = up / Math.cos(((Math.max(-s, n) + up) * Math.PI) / 180);
  return [w - wide, s - up, e + wide, n + up];
}
/**
 * Overture does not say what is a roundabout, and often not that cars go one way there. The map draws one in the direction of
 * travel, often in many pieces. So: follow the pieces from end to start, always taking the tightest turn. What closes into a
 * circle is a roundabout when other streets meet it at three places or more: a loop at the end of a street is none. `beyond`:
 * pieces that only help to find one. Returns how many of the others' were found that did not say their direction.
 */
function roundabouts(pieces: Piece[], beyond: Piece[]): number {
  const all = [...pieces, ...beyond];
  const open = all.filter((p) => p.tags.oneway !== "-1");
  const from = new Map<number, Piece[]>();
  const users = new Map<number, Set<Piece>>();
  for (const p of open) from.set(nodeOf(p.line[0]), [...(from.get(nodeOf(p.line[0])) ?? []), p]);
  for (const p of all) for (const n of p.line.map(nodeOf)) users.set(n, (users.get(n) ?? new Set()).add(p));
  const angle = ([a, b]: ScenePoint[]) => Math.atan2(b[1] - a[1], (b[0] - a[0]) * Math.cos((a[1] * Math.PI) / 180));
  let found = 0;
  for (const first of open) for (const side of [1, -1]) {
    if (first.tags.oneway) continue;
    const ring = [first];
    const line = [...first.line];
    let round = first.metres;
    const home = nodeOf(first.line[0]);
    while (nodeOf(line[line.length - 1]) !== home && round < LONGEST) {
      const ahead = angle(line.slice(-2));
      const turn = (p: Piece) => side * Math.atan2(Math.sin(angle(p.line) - ahead), Math.cos(angle(p.line) - ahead));
      const next = (from.get(nodeOf(line[line.length - 1])) ?? []).filter((p) => !ring.includes(p)).sort((a, b) => turn(b) - turn(a))[0];
      if (!next) break;
      ring.push(next);
      line.push(...next.line.slice(1));
      round += next.metres;
    }
    if (nodeOf(line[line.length - 1]) !== home) continue;
    const flat = line.map(([lon, lat]): ScenePoint => [(lon - line[0][0]) * 111_320 * Math.cos((line[0][1] * Math.PI) / 180), (lat - line[0][1]) * 111_132]);
    const met = new Set(line.map(nodeOf).filter((n) => [...users.get(n)!].some((p) => !ring.includes(p))));
    if (round > LONGEST || (side * 2 * Math.PI * area2(flat)) / round ** 2 < ROUND || met.size < 3) continue;
    for (const p of ring) p.tags.oneway = "yes";
    if (ring.some((p) => pieces.includes(p))) found++;
  }
  return found;
}

// ------------------------------------------------------------------------------------ all else, and the whole

const shapeOf = (line: Line) => ({ nodes: line.map(nodeOf), geometry: line.map(([lon, lat]) => ({ lon, lat })) });

/** What is no street, in the form of the map service's answer, so that ./osm.ts reads it by the same rules. */
function thing(row: Row, tags: Fields): Fields {
  const [, kind, digits] = /^([nwr])(\d+)/.exec(mapId(row) ?? "") ?? [];
  const id = Number(digits) || numberOf(row.id);
  const { type, coordinates } = row.geometry;
  // The engine finds the street that a signal stands on by the number of its place. Two things on one place share it, and both stay.
  if (type === "Point") return { type: "node", id: nodeOf(coordinates as ScenePoint), lon: coordinates[0], lat: coordinates[1], tags };
  if (type === "LineString") return { type: "way", id, tags, ...shapeOf(coordinates as Line) };
  const outlines = (type === "Polygon" ? [coordinates] : coordinates) as Line[][];
  if (kind !== "r" && outlines.length === 1 && outlines[0].length === 1) return { type: "way", id, tags, ...shapeOf(outlines[0][0]) };
  const members = outlines.flatMap((rings) => rings.map((ring, i) => ({ type: "way", ref: nodeOf(ring[0]), role: i ? "inner" : "outer", geometry: shapeOf(ring).geometry })));
  return { type: "relation", id, tags: { ...tags, type: "multipolygon" }, members };
}

/** Which of Overture's monthly releases, and the day of the map in it. Its release notes give both. */
export interface Release { release: string; mapDate: string }
export interface OvertureReply extends MapReply { notes: string[] }

const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;

/** `box`: a street that does not touch it stays out, as at the map service. It only helps to find the roundabouts. */
export function readOverture(raw: readonly unknown[], { release, mapDate }: Release, box?: Box): OvertureReply {
  const rows = new Map<string, Row>();
  let broken = 0;
  for (const row of raw.map(readRow)) if (row) rows.set(`${row.type} ${row.id}`, row); else broken++;
  const pieces: Piece[] = [];
  const beyond: Piece[] = [];
  const things = new Map<string, Fields>();
  const others = { houses: 0, streets: 0 };
  for (const row of rows.values()) {
    if (row.type === "segment") {
      if (row.subtype !== "road") continue;
      const street = piecesOf(row);
      const near = !box || cutLine(row.geometry.coordinates as Line, box).length > 0;
      (near ? pieces : beyond).push(...street.pieces);
      if (near) others.streets += street.others;
    } else if (!ofMap(makers(row))) {
      if (row.type === "building") others.houses++;
    } else if (row.type === "building") {
      const tags: Fields = { building: "yes" };
      if (said(row, "height")) tags.height = String(Math.round(row.height! * 1e4) / 1e4);
      if (said(row, "num_floors")) tags["building:levels"] = String(row.num_floors);
      if (row.is_underground) tags.location = "underground";
      things.set(row.id, thing(row, tags));
    } else {
      const tags: Fields = row.class === "ocean" ? { natural: "water" } : { ...row.source_tags };
      // The sea comes as an area. A coast beside it would be closed to a second sea, with the wrong shore where only an island has one.
      if (tags.natural === "coastline") delete tags.natural;
      // A house has a row of its own, and so has the street on a bridge. One thing of the map can come as two kinds of ground.
      if ((tags.building ?? "no") === "no" && !HIGHWAYS.includes(tags.highway as string)) things.set(`${mapId(row) ?? row.id} ${row.geometry.type}`, thing(row, tags));
    }
  }
  const turned = roundabouts(pieces, beyond);
  const elements = [...pieces.map(({ id, tags, line }) => ({ type: "way", id, tags, ...shapeOf(line) })), ...things.values()];
  const reply = readMapReply({ osm3s: { timestamp_osm_base: `${mapDate}T00:00:00Z` }, elements });
  const notes = [
    `This is the map as it was on ${mapDate}, by way of Overture Maps (release ${release}). What was built or changed since is not in it.`,
    "That way loses some of the map: streets closed to cars, or closed at certain hours, can show as open, one-way streets and roundabouts as two-way, a two-way motorway or its link road as one-way, and paved squares can be missing.",
  ];
  if (others.houses || others.streets) notes.push(`Left out, because they are not from OpenStreetMap: ${count(others.houses, "house")}, such as outlines drawn by machines, and ${count(others.streets, "street piece")}.`);
  if (turned) notes.push(`The direction of ${count(turned, "roundabout")} is worked out from the shape: Overture does not give it.`);
  return { ...reply, broken: broken + reply.broken, notes };
}

/** The scene of a cell from Overture's rows: the streets of its streetBox, all else of its window. The notes join the scene's own, as ./service.ts does for an old copy of the map. */
export function overtureScene(cell: CellId, rows: readonly unknown[], from: Release, at: number): CellScene {
  const { elements, observedAt, broken, notes } = readOverture(rows, from, windowOf(cell));
  const scene = buildScene(cell, elements, { observedAt, at, broken });
  scene.notes.push(...notes);
  return scene;
}
