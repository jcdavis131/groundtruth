// The skyline of /api/world/block: what stands high in a square of 2 km, small enough to send for a whole horizon.
// The question, a reading of the answer, and the cut into squares.
//
// The city page draws a tower from the same tags whether it is near or far, so that nothing changes shape when the
// near square takes over. So the tags go along as they are mapped, and so do the low parts of a high building: only
// with all of its parts can the page know which of them replace the outline.

import { FAR_GROUP, FAR_M, toUtm, type Box, type FarGroupId } from "./grid";
import { degrees, GREAT, greatQuery, MapError, readMapReply, widened, type MapElement, type MapReply } from "./osm";
import type { Decks, FarDeck } from "./span";

const QUERY_SECONDS = 25;
const QUERY_MEMORY = 128 * 1024 * 1024;
/** What reaches this high is seen over the roofs: about nine floors. */
export const TALL_M = 28;
/** A building over the edge of a group is asked for with its parts this far beyond it. */
export const FAR_EDGE_M = 150;
/** The most one square may weigh as text, a fifth of that packed. The fullest one measured, west of Grand Central in Manhattan, has 545,000. */
export const MAX_FAR_BYTES = 900_000;

const HIGH = '[height~"^ *(2[89]|[3-9][0-9]|[1-9][0-9][0-9])"]';
/** Uses with higher floors: eight of them reach TALL_M, of others nine. */
const OFFICES = "^(office|commercial|retail|hotel|public|government|hospital)$";
const WANTED = [
  `wr[building][building!~"^(no|demolished|razed|proposed)$"]${HIGH}`,
  'wr[building][building!~"^(no|demolished|razed|proposed)$"]["building:levels"~"^ *(9|[1-9][0-9]|1[0-9][0-9])([^0-9]|$)"]',
  `wr[building~"${OFFICES}"]["building:levels"~"^ *8([^0-9]|$)"]`,
  'wr["building:part"]["building:part"!="no"]',
  `wr[man_made~"^(tower|mast|chimney|communications_tower|lighthouse|water_tower|silo|storage_tank|obelisk|cooling_tower)$"]${HIGH}`,
  `wr["bridge:support"]${HIGH}`,
];

/** Shores: the horizon shows water as water. A pond is too small to be seen as one. */
const SHORES = ["way[natural=coastline]", "way[natural=water]#(if:length()>600)", "way[waterway=dock]#(if:length()>600)", `rel[natural=water]#(if:count_members()<${GREAT})`];

/**
 * What a bridge hangs on can lie far beyond the group, and a chain that is cut would seem to end there. A foot bridge
 * is seen from afar only if it is long.
 */
const SPANS_M = 1_500;
const SPANS = [
  'way[highway~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|busway)(_link)?$"][bridge][bridge!=no]',
  'way[railway~"^(rail|light_rail|subway|tram|monorail)$"][bridge][bridge!=no]',
  'way[highway~"^(footway|cycleway|pedestrian|path)$"][bridge][bridge!=no]#(if:length()>150)',
];

/** One street goes first: a map that knows a street here and no tower is believed at once. A bridge can cross open water. */
export function buildFarQuery(box: Box): string {
  const at = degrees(box);
  const each = (list: string[], where: string) => list.map((q) => (q.includes("#") ? `${q.replace("#", where)};` : `${q}${where};`)).join("");
  return `[out:json][timeout:${QUERY_SECONDS}][maxsize:${QUERY_MEMORY}];way[highway~"^(motorway|trunk|primary|secondary|tertiary|residential)$"][!bridge][!tunnel]${at};out ids 1;(${each([...WANTED, ...SHORES], at)}${each(SPANS, degrees(widened(box, SPANS_M)))});out geom qt;${greatQuery(box)}`;
}

export interface FarReply extends MapReply { /** The map knows this place, so "nothing high" is an answer. */ witness: boolean; /** It knows a shore, or something that stands on land: so what is not water is dry. */ land: boolean }

/** A whole, dated answer, or a MapError. `box`: what was asked for. */
export function readFarReply(raw: unknown, box?: Box): FarReply {
  const list = (raw as { elements?: unknown } | null)?.elements;
  const bare = (e: unknown) => (e as { type?: unknown } | null)?.type === "way" && !("geometry" in (e as object));
  if (!Array.isArray(list)) throw new MapError("The map service sent an undated or empty answer.");
  const { observedAt, elements, unsaid } = readMapReply({ ...(raw as object), elements: list.filter((e) => !bare(e)) }, box);
  return { observedAt, elements, unsaid, witness: elements.length > 0 || list.some(bare), land: list.some(bare) || elements.some(({ tags: t }) => t.building || t["building:part"] || t.natural || t.waterway) };
}

/** What the look and the height of a tower come from. No names: they are not drawn, and a home's can be a person's. */
const TAGS = [
  "building", "building:part", "height", "min_height", "building:levels", "building:min_level", "level", "roof:shape", "roof:height", "roof:material", "roof:colour",
  "building:material", "building:colour", "start_date", "amenity", "shop", "tourism", "man_made", "bridge:support",
];

/**
 * One building, part or tower. Lines are whole decimetres: the first point from the square's south-west corner, each
 * next one from the point before. `line`: a closed outline without its last point. `outer`, `inner`: the lines of a
 * relation, which its reader has to join.
 */
export interface FarThing { id: string; tags: Record<string, string>; line?: number[]; outer?: number[][]; inner?: number[][]; path?: FarDeck["path"]; wet?: FarDeck["wet"] }
export interface FarSquare {
  things: FarThing[];
  /** Buildings left out because the square was too full, and how high the highest of them is, in metres. */
  dropped: number;
  below: number;
}

function metres(v: string | undefined): number | null {
  const m = /^\s*(\d+(?:\.\d+)?)\s*(m|metres|meters|ft|feet|')?/.exec(v ?? "");
  return m ? Number(m[1]) * (m[2] && /^(ft|feet|')$/.test(m[2]) ? 0.3048 : 1) : null;
}
/** How high it reaches as far as the map says; the city page works it out the same way. */
function reach(t: Record<string, string>): number {
  const height = metres(t.height);
  if (height !== null && height > 1 && height < 900) return height;
  const floors = /^\s*\d+(\.\d+)?\s*$/.test(t["building:levels"] ?? "") ? Number(t["building:levels"]) : 0;
  if (!floors || floors >= 200) return 0;
  return floors * (new RegExp(OFFICES).test(t.building ?? "") ? 3.9 : 3.2) + (floors > 10 ? 4 : 0.6);
}

/** The lines of a relation that make its outline. "part" and "label" are other things that belong to it. */
const outline = (e: MapElement & { type: "relation" }) => e.members.filter((m) => m.geometry.length > 1 && m.role !== "part" && m.role !== "label");

type Flat = [number, number];
interface Shape { e: MapElement; lines: Flat[][]; mid: Flat; m2: number; high: number; part: boolean }

const twiceArea = (l: Flat[]) => l.reduce((s, [x, y], i) => { const [u, v] = l[(i + 1) % l.length]; return s + x * v - u * y; }, 0);
function holds(lines: Flat[][], [x, y]: Flat): boolean {
  let inside = false;
  for (const l of lines) {
    for (let i = 1; i < l.length; i++) {
      const [[x0, y0], [x1, y1]] = [l[i - 1], l[i]];
      if (y0 > y !== y1 > y && x < x0 + ((y - y0) / (y1 - y0)) * (x1 - x0)) inside = !inside;
    }
  }
  return inside;
}

/** The four squares of a group, south-west, south-east, north-west, north-east. `decks`: its bridges; what holds up any other one stays out. */
export function cutFar(elements: MapElement[], g: FarGroupId, maxBytes = MAX_FAR_BYTES, decks?: Decks): { squares: FarSquare[] } {
  const side = FAR_GROUP * FAR_M;
  const [x0, y0] = [g.gx * side, g.gy * side];
  const shapes = elements.flatMap((e): Shape[] => {
    const t = e.tags;
    if (e.type === "node" || t.location === "underground") return [];
    const flat = (l: ({ lat: number; lon: number } | null)[]) => l.flatMap((q): Flat[] => { if (!q) return []; const [x, y] = toUtm(q.lon, q.lat, g.epsg); return [[x - x0, y - y0]]; });
    const lines = e.type === "way" ? [flat(e.geometry)] : outline(e).map((m) => flat(m.geometry));
    if (!lines.length || (e.type === "way" && (lines[0].length < 4 || e.geometry[0].lat !== e.geometry.at(-1)!.lat || e.geometry[0].lon !== e.geometry.at(-1)!.lon))) return [];
    const all = lines.flat();
    const [xs, ys] = [all.map((q) => q[0]), all.map((q) => q[1])];
    const [w, s, o, n] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    const m2 = e.type === "way" ? Math.abs(twiceArea(lines[0])) / 2 : (o - w) * (n - s);
    if (t["bridge:support"] && !decks?.stands([(w + o) / 2, (s + n) / 2], Math.hypot(o - w, n - s) / 2)) return [];
    return m2 < 2 ? [] : [{ e, lines, mid: [(w + o) / 2, (s + n) / 2], m2, high: reach(t), part: !t.building && !!t["building:part"] }];
  });
  // A building and its parts stay together, in the square of the building's middle.
  const units = shapes.filter((s) => !s.part && s.high >= TALL_M).sort((a, b) => a.m2 - b.m2).map((own) => ({ own, parts: [] as Shape[], high: own.high }));
  const tiles = new Map<string, typeof units>();
  const TILE = 100;
  for (const u of units) {
    const [xs, ys] = [u.own.lines.flat().map((q) => q[0]), u.own.lines.flat().map((q) => q[1])];
    for (let i = Math.floor(Math.min(...xs) / TILE); i <= Math.floor(Math.max(...xs) / TILE); i++) {
      for (let j = Math.floor(Math.min(...ys) / TILE); j <= Math.floor(Math.max(...ys) / TILE); j++) {
        const k = `${i},${j}`;
        const l = tiles.get(k);
        if (l) l.push(u);
        else tiles.set(k, [u]);
      }
    }
  }
  for (const s of shapes.filter((q) => q.part)) {
    const home = tiles.get(`${Math.floor(s.mid[0] / TILE)},${Math.floor(s.mid[1] / TILE)}`)?.find((u) => holds(u.own.lines, s.mid));
    if (home) {
      home.parts.push(s);
      home.high = Math.max(home.high, s.high);
    } else if (s.high >= TALL_M) units.push({ own: s, parts: [], high: s.high });
  }
  units.sort((a, b) => b.high - a.high || b.own.m2 - a.own.m2 || a.own.e.id - b.own.e.id);

  const squares = Array.from({ length: FAR_GROUP ** 2 }, (_, q): FarSquare & { left: number } => ({ things: [], dropped: 0, below: 0, left: maxBytes - 2 - (decks ? Buffer.byteLength(JSON.stringify(decks.squares[q])) : 0) }));
  for (const u of units) {
    const [i, j] = u.own.mid.map((v) => Math.floor(v / FAR_M));
    if (i < 0 || j < 0 || i >= FAR_GROUP || j >= FAR_GROUP) continue;
    const square = squares[j * FAR_GROUP + i];
    const things = [u.own, ...u.parts].map(({ e, lines }): FarThing => {
      const small = (l: Flat[]) => {
        let [px, py] = [i * FAR_M * 10, j * FAR_M * 10];
        return l.flatMap(([x, y]) => {
          const [dx, dy] = [Math.round(x * 10) - px, Math.round(y * 10) - py];
          [px, py] = [px + dx, py + dy];
          return [dx, dy];
        });
      };
      const tags = Object.fromEntries(TAGS.flatMap((k) => (e.tags[k] ? [[k, e.tags[k]]] : [])));
      if (e.type !== "relation") return { id: `w${e.id}`, tags, line: small(lines[0].slice(0, -1)) };
      const kept = outline(e);
      const by = (inner: boolean) => lines.filter((_, k) => (kept[k].role === "inner") === inner).map(small);
      return { id: `r${e.id}`, tags, outer: by(false), inner: by(true) };
    });
    const bytes = things.reduce((s, t) => s + Buffer.byteLength(JSON.stringify(t)) + 1, 0);
    // Once one had to go, all lower ones go too: a skyline without its low towers is truer than one with gaps.
    if (square.dropped || bytes > square.left) {
      square.dropped++;
      square.below ||= Math.ceil(u.high);
      continue;
    }
    square.left -= bytes;
    square.things.push(...things);
  }
  return { squares: squares.map(({ left: _, ...s }, q) => ({ ...s, things: [...s.things, ...(decks?.squares[q] ?? [])] })) };
}
