// OpenStreetMap for the squares of /api/world/block: the question, a strict reading of the answer, and
// the cut into squares. Elements stay in Overpass' own shape, so a program that reads an Overpass reply
// reads these too.
//
// Great waters. Sydney Harbour or Lake Michigan is one relation of hundreds or thousands of lines, too large to
// send whole. Only its lines within WIDE_M of the box are asked for, and one fact beside them: does the middle of
// the box lie in it? From there on every crossing of a line changes sides, so each square can be told whether its
// own middle is in the water (`inside`), and its reader can fill the water without the rest of the shore.

import { BLOCK_M, fromUtm, turn, type BlockId, type Box } from "./grid";

/** Overpass' own limits, sent with the question: seconds, and bytes of its memory. */
const QUERY_SECONDS = 25;
const QUERY_MEMORY = 128 * 1024 * 1024;
/** The most a square may weigh as text. The host refuses a function's reply above 4.5 MB. */
export const MAX_MAP_BYTES = 3_500_000;
const MAX_TAG = 120;
/** From this many members on, a water comes by its lines near the box and not whole. */
export const GREAT = 200;
/** How far round the box those lines are asked for, and how much of that each square gets: a bridge has to know the water it crosses. The coast is treated the same. */
const WIDE_M = 1_250;
const ROUND_M = 1_200;

// What a city is built from: all that the city page draws, so that no visitor's browser has to ask a map
// service itself. Shore, piers, runways and bare ground are for the sea, the air and the open land.
const WANTED = [
  'nwr[building][building!~"^(no|demolished|razed|proposed)$"];',
  'wr["building:part"]["building:part"!="no"];',
  'way[highway][highway!~"^(proposed|razed|abandoned|corridor|elevator)$"];',
  'way[railway~"^(rail|light_rail|tram|subway|narrow_gauge|monorail|funicular)$"][tunnel!=yes];',
  "node[natural=tree];",
  'way[natural~"^(water|tree_row|wood|scrub|grassland|heath|bare_rock|glacier|sand|beach|shingle|scree|mud|wetland|cliff)$"];',
  `rel[natural~"^(water|wood|sand|beach|wetland|scrub)$"](if:count_members()<${GREAT});`,
  'way[waterway~"^(river|stream|canal|riverbank|dock)$"];',
  'wr[landuse~"^(grass|forest|meadow|recreation_ground|village_green|cemetery|farmland|orchard|vineyard|allotments|flowerbed|basin|reservoir)$"];',
  'wr[leisure~"^(park|garden|pitch|playground|golf_course|swimming_pool|track)$"];',
  'wr[man_made~"^(pier|breakwater|groyne|quay|bridge|tower|mast|communications_tower|obelisk|cooling_tower|chimney|water_tower|lighthouse|silo|storage_tank)$"];',
  'wr[place=square];way[amenity~"^(parking|fountain)$"];way[aeroway~"^(runway|taxiway|apron)$"];',
  'node[highway~"^(street_lamp|traffic_signals|stop|bus_stop)$"];',
];

export const degrees = ([w, s, e, n]: Box) => `(${[s, w, n, e].map((v) => v.toFixed(6)).join(",")})`;
const middleOf = ([w, s, e, n]: Box): Point => ({ lat: (s + n) / 2, lon: turn(w + turn(e - w) / 2) });
export function widened([w, s, e, n]: Box, m: number): Box {
  const [v, u] = [m / 110_500, m / (111_300 * Math.cos((Math.max(Math.abs(s), Math.abs(n)) * Math.PI) / 180))];
  return [turn(w - u), s - v, turn(e + u), n + v];
}

/**
 * The great waters of a box: which of them its middle lies in, and their lines up to `around` metres outside it. The
 * admin areas are asked for as a witness, because a service without areas says nothing about the water either. Goes last
 * in a question: each water by its tags and then its lines, so that the order tells which line is whose.
 */
export function greatQuery(box: Box, around = 0): string {
  const wide = degrees(widened(box, around));
  const mid = middleOf(box);
  return `is_in(${mid.lat.toFixed(6)},${mid.lon.toFixed(6)})->.c;area.c[natural=water];out tags;area.c[admin_level~"^[2-4]$"];out ids;`
    + `rel[natural=water](if:count_members()>=${GREAT})${wide}->.r;foreach.r->.x(.x out tags;way(r.x)${wide};out geom;);`;
}

/** Each statement names its box: one box for the whole question would also cut the wider one of the great waters. */
export function buildMapQuery(box: Box): string {
  const at = degrees(box);
  return [
    `[out:json][timeout:${QUERY_SECONDS}][maxsize:${QUERY_MEMORY}];(${WANTED.map((q) => q.replace(/(\(if:[^;]*)?;/g, (_, only = "") => `${at}${only};`)).join("")}way[natural=coastline]${degrees(widened(box, WIDE_M))};);out geom qt;`,
    greatQuery(box, WIDE_M),
  ].join("");
}

/** The tags a street scene is drawn from. Everything else stays behind: addresses, owners, contacts, notes. */
const TAGS = new Set([
  "type", "area", "layer", "level", "location", "bridge", "bridge:structure", "tunnel", "covered", "indoor", "name", "ref", "height", "est_height", "min_height", "width", "start_date",
  "building", "building:part", "building:levels", "building:levels:underground", "building:min_level", "building:material", "building:colour", "building:color", "building:cladding", "building:facade:material",
  "building:facade:colour", "building:architecture", "building:use", "building:flats", "building:height", "building:age", "residential", "house", "roof:shape", "roof:height", "roof:levels", "roof:angle",
  "roof:direction", "roof:orientation", "roof:material", "roof:colour", "amenity", "shop", "office", "craft", "tourism", "cuisine", "healthcare", "religion", "denomination", "historic", "heritage",
  "highway", "footway", "cycleway", "cycleway:left", "cycleway:right", "cycleway:both", "path", "steps", "step_count", "incline", "handrail", "service", "lanes", "lanes:forward", "lanes:backward", "turn:lanes",
  "turn:lanes:forward", "turn:lanes:backward", "placement", "oneway", "junction", "maxspeed", "surface", "smoothness", "tracktype", "sidewalk", "sidewalk:left", "sidewalk:right", "sidewalk:both", "kerb",
  "crossing", "crossing:markings", "crossing:island", "traffic_calming", "traffic_signals", "traffic_signals:direction", "direction", "parking", "parking:left", "parking:right", "parking:both", "parking:lane:left",
  "parking:lane:right", "parking:lane:both", "busway", "lit", "shelter", "bench", "bus", "tram", "access", "motor_vehicle", "vehicle", "motorcar", "foot", "bicycle", "horse", "boat", "motorboat", "ship",
  "railway", "gauge", "electrified", "usage", "tracks", "natural", "water", "waterway", "intermittent", "seasonal", "tidal", "salt", "wetland", "depth", "landuse", "leisure", "sport", "golf", "garden:type", "crop",
  "trees", "species", "species:en", "genus", "taxon", "leaf_type", "leaf_cycle", "diameter_crown", "circumference", "denotation", "lamp_type", "lamp_mount", "support", "light:colour", "light:count",
  "man_made", "bridge:support", "place", "embankment", "cutting", "floating", "aeroway", "runway", "capacity", "wikidata", "wikipedia",
]);
const HOMES = new Set(["house", "detached", "semidetached_house", "semi", "terrace", "bungalow", "farm", "cabin", "static_caravan", "residential", "houseboat"]);
const PUBLIC = ["amenity", "shop", "office", "craft", "tourism", "historic", "heritage", "leisure", "healthcare", "wikidata"];

interface Point { lat: number; lon: number }
/** `null`: here a line of a great water is cut. */
export interface MapMember { type: "way"; ref: number; role: string; geometry: (Point | null)[] }
export type MapElement = { id: number; tags: Record<string, string> } & (
  | ({ type: "node" } & Point)
  | { type: "way"; geometry: Point[]; inside?: boolean; at?: Point }
  | { type: "relation"; members: MapMember[]; inside?: boolean; at?: Point }
);
/** `inside`, only on great waters: whether the point `at` lies in it; in a square's reply, whether the square's middle does. */
export interface MapReply {
  observedAt: string;
  elements: MapElement[];
  /** Great waters left out because nobody could say on which side of their shore the water is. */
  unsaid: number;
}

/** The map service answered, but not with a usable city. `tooBig`: ask for less, not elsewhere. */
export class MapError extends Error {
  constructor(message: string, readonly tooBig = false) {
    super(message);
  }
}

type Fields = Record<string, unknown>;
const record = (v: unknown): Fields | null => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Fields) : null);
const point = (v: unknown): Point | null => {
  const r = record(v);
  return r && typeof r.lat === "number" && typeof r.lon === "number" && Math.abs(r.lat) <= 90 && Math.abs(r.lon) <= 180 ? { lat: r.lat, lon: r.lon } : null;
};

function keptTags(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(record(raw) ?? {})) if (TAGS.has(k) && typeof v === "string") out[k] = v.slice(0, MAX_TAG);
  // A home's name can be a family's. A public place's name is on its sign.
  if (out.name && HOMES.has(out.building) && !PUBLIC.some((k) => k in out)) delete out.name;
  return out;
}

function element(raw: unknown): MapElement | null {
  const e = record(raw);
  if (!e || typeof e.id !== "number" || !Number.isSafeInteger(e.id)) return null;
  const { id } = e;
  const tags = keptTags(e.tags);
  if (e.type === "node") {
    const at = point(e);
    return at && { type: "node", id, ...at, tags };
  }
  if (e.type === "way") {
    if (!Array.isArray(e.geometry) || e.geometry.length < 2) return null;
    const geometry = e.geometry.map(point);
    return geometry.every((q) => q !== null) ? { type: "way", id, tags, geometry } : null;
  }
  if (e.type !== "relation" || !Array.isArray(e.members)) return null;
  const members: MapMember[] = [];
  for (const m of e.members.map(record)) {
    if (m?.type === "way" && typeof m.ref === "number" && Array.isArray(m.geometry)) {
      members.push({ type: "way", ref: m.ref, role: typeof m.role === "string" ? m.role.slice(0, 20) : "", geometry: m.geometry.map(point) });
    }
  }
  return members.length ? { type: "relation", id, tags, members } : null;
}

/** Numbers of Overpass' areas: made from ways, from relations. */
const [WAY_AREA, RELATION_AREA] = [2_400_000_000, 3_600_000_000];

/** Does the straight way from `a` to `b` cross the lines an odd number of times? */
function odd(lines: Iterable<(Flat | null)[]>, [ax, ay]: Flat, [bx, by]: Flat): boolean {
  let out = false;
  for (const line of lines) {
    let last: Flat | null = null;
    for (const q of line) {
      if (q && last) {
        const [[px, py], [qx, qy]] = [last, q];
        const left = (x: number, y: number) => (bx - ax) * (y - ay) - (by - ay) * (x - ax) > 0;
        const above = (x: number, y: number) => (qx - px) * (y - py) - (qy - py) * (x - px) > 0;
        if (left(px, py) !== left(qx, qy) && above(ax, ay) !== above(bx, by)) out = !out;
      }
      last = q;
    }
  }
  return out;
}
type Flat = [number, number];

/**
 * The great waters of an answer: what stands after the first relation without members, and the areas the box's
 * middle lies in. A service makes an area of every whole water with a name, so if it has areas and names none, the
 * middle is dry. Houses and streets check that, because a shore with one broken line has no area; where the service
 * says "in the water", nothing overrules it, for there are sheds on piers.
 */
function greatWaters(list: Fields[], known: MapElement[], box: Box): { waters: MapElement[]; unsaid: number } {
  const at = middleOf(box);
  const wet = new Map<number, Record<string, string>>();
  let witness = false;
  const found: { id: number; tags: Record<string, string>; members: MapMember[] }[] = [];
  for (const e of list) {
    if (typeof e.id !== "number" || !Number.isSafeInteger(e.id)) continue;
    if (e.type === "area") {
      const tags = keptTags(e.tags);
      if (tags.natural === "water") wet.set(e.id, tags);
      else witness = true;
    } else if (e.type === "relation") found.push({ id: e.id, tags: keptTags(e.tags), members: [] });
    else {
      const way = element(e);
      if (way?.type === "way") found.at(-1)?.members.push({ type: "way", ref: way.id, role: "", geometry: way.geometry });
    }
  }
  witness ||= wet.size > 0;
  const flat = (p: Point): Flat => [turn(p.lon - at.lon), p.lat];
  const dry = known.flatMap((e): Flat[] => {
    const { building, highway, bridge, tunnel } = e.tags;
    if (e.type === "node" || !(building || (highway && !bridge && !tunnel))) return [];
    const line = e.type === "way" ? e.geometry : (e.members[0]?.geometry ?? []);
    const p = line[building ? 0 : line.length >> 1];
    return p ? [flat(p)] : [];
  });
  const waters: MapElement[] = [];
  let unsaid = 0;
  for (const { id, tags, members } of found) {
    let inside: boolean | null = wet.delete(RELATION_AREA + id) || (witness && tags.name ? false : null);
    if (!inside && dry.length >= 5) {
      const lines = members.map((m) => m.geometry.map((q) => q && flat(q)));
      // Seen from a dry middle, whoever is an odd number of shores away stands in the water.
      const across = dry.filter((p) => odd(lines, flat(at), p)).length;
      if (inside === null || across * 2 > dry.length) inside = across * 2 > dry.length;
    }
    if (inside === null) unsaid++;
    else waters.push({ type: "relation", id, tags, members, inside, at });
  }
  const came = new Set(known.map((e) => `${e.type} ${e.id}`));
  for (const [area, tags] of wet) {
    const [type, id] = area >= RELATION_AREA ? (["relation", area - RELATION_AREA] as const) : (["way", area - WAY_AREA] as const);
    if (came.has(`${type} ${id}`)) continue;
    // Water all round: no line of it came, and none is needed.
    waters.push(type === "way" ? { type, id, tags, geometry: [], inside: true, at } : { type, id, tags, members: [], inside: true, at });
  }
  return { waters, unsaid };
}

/** A whole, dated answer, or a MapError. An answer that stopped half way is never taken for a small city. `box`: what was asked for. */
export function readMapReply(raw: unknown, box?: Box): MapReply {
  const body = record(raw);
  if (!body) throw new MapError("The map service did not send map data.");
  if (body.remark !== undefined) {
    const tooBig = typeof body.remark === "string" && /timed?\s*out|out of memory/i.test(body.remark);
    throw new MapError(tooBig ? "The map service ran out of time on this square." : "The map service sent an incomplete answer.", tooBig);
  }
  const observedAt = record(body.osm3s)?.timestamp_osm_base;
  if (typeof observedAt !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(observedAt) || !Array.isArray(body.elements)) throw new MapError("The map service sent an undated or empty answer.");
  const all = body.elements.map(record).filter((e) => e !== null);
  const great = all.findIndex((e) => e.type === "area" || (e.type === "relation" && !e.members && !!e.tags));
  const plain = great < 0 ? all : all.slice(0, great);
  const elements = plain.map(element).filter((e) => e !== null);
  if ((great < 0 ? body.elements : plain).length && !elements.length) throw new MapError("The map service sent nothing readable.");
  const { waters, unsaid } = box && great >= 0 ? greatWaters(all.slice(great), elements, box) : { waters: [], unsaid: 0 };
  return { observedAt, elements: [...elements, ...waters], unsaid };
}

/** Keeps first: what one stands on and walks into; last: what a square can lose without a hole. */
function rank(e: MapElement): number {
  const t = e.tags;
  if (t.building || t["building:part"]) return 0;
  if (t.highway && e.type !== "node") return 1;
  if (t.natural === "water" || t.natural === "coastline" || t.waterway || t.railway || t.man_made || t.aeroway) return 2;
  return e.type === "node" ? 4 : 3;
}

/** Elements that touch a square, whole, and how many were left out to stay under `maxBytes`. */
export function cutMap(elements: MapElement[], b: BlockId, maxBytes = MAX_MAP_BYTES): { elements: MapElement[]; dropped: number } {
  // Degrees to square coordinates, -1..1 across the square. A plane fits one square and its surroundings
  // to a hair; far away it bends, where only the side of the square a line passes on matters.
  const [cx, cy] = [(b.bx + 0.5) * BLOCK_M, (b.by + 0.5) * BLOCK_M];
  const [lon0, lat0] = fromUtm(cx, cy, b.epsg);
  const [lonE, latE] = fromUtm(cx + BLOCK_M / 2, cy, b.epsg);
  const [lonN, latN] = fromUtm(cx, cy + BLOCK_M / 2, b.epsg);
  const [a, c, d, f] = [turn(lonE - lon0), latE - lat0, turn(lonN - lon0), latN - lat0];
  const det = a * f - d * c;
  const local = (p: Point): Flat => {
    const [u, v] = [turn(p.lon - lon0), p.lat - lat0];
    return [(u * f - v * d) / det, (v * a - u * c) / det];
  };
  const EDGE = 1 + 1e-6;
  const AROUND = 1 + (2 * ROUND_M) / BLOCK_M;
  /** Does the segment enter the square? Clips it against the four sides. */
  const enters = ([x0, y0]: Flat, [x1, y1]: Flat, edge = EDGE) => {
    let [lo, hi] = [0, 1];
    for (const [s, ds] of [[x0, x1 - x0], [y0, y1 - y0]]) {
      if (ds === 0) {
        if (Math.abs(s) > edge) return false;
        continue;
      }
      const [p, q] = [(-edge - s) / ds, (edge - s) / ds];
      lo = Math.max(lo, Math.min(p, q));
      hi = Math.min(hi, Math.max(p, q));
      if (lo > hi) return false;
    }
    return true;
  };
  const touches = (e: MapElement) => {
    if (e.type === "node") {
      const [x, y] = local(e);
      return Math.abs(x) <= EDGE && Math.abs(y) <= EDGE;
    }
    const lines = e.type === "way" ? [e.geometry] : e.members.map((m) => m.geometry);
    let around = false;
    for (const line of lines) {
      let last: [number, number] | null = null;
      for (const q of line) {
        const at = q && local(q);
        if (at && last) {
          if (enters(last, at)) return true;
          // Counts crossings of the ray to the east from the middle: odd means the square lies inside.
          if (last[1] > 0 !== at[1] > 0 && last[0] + ((0 - last[1]) / (at[1] - last[1])) * (at[0] - last[0]) > 0) around = !around;
        }
        last = at;
      }
    }
    if (!around) return false;
    if (e.type === "relation") return true;
    const [first, end] = [e.geometry[0], e.geometry.at(-1)!];
    return first.lat === end.lat && first.lon === end.lon;
  };
  /** A great water as this square needs it: its lines nearby, and whether the square's own middle lies in it. */
  const nearby = (e: MapElement): MapElement | null => {
    if (e.type === "node" || !e.at) return null;
    const lines = e.type === "way" ? [e.geometry.map(local)] : e.members.map((m) => m.geometry.map((q) => q && local(q)));
    const { at, ...rest } = e;
    const inside = !!e.inside !== odd(lines, local(at), [0, 0]);
    if (rest.type === "way") return inside ? { ...rest, inside } : null;
    const members = rest.members.flatMap((m, k): MapMember[] => {
      const geometry: (Point | null)[] = [];
      let cut = false;
      for (let i = 1; i < m.geometry.length; i++) {
        const [a, b] = [lines[k][i - 1], lines[k][i]];
        if (!a || !b || !enters(a, b, AROUND)) cut = true;
        else {
          if (cut && geometry.length) geometry.push(null);
          if (cut || !geometry.length) geometry.push(m.geometry[i - 1]);
          geometry.push(m.geometry[i]);
          cut = false;
        }
      }
      return geometry.length ? [{ ...m, geometry }] : [];
    });
    return inside || members.length ? { ...rest, members, inside } : null;
  };
  /**
   * The coast as this square needs it: also the lines beside it, for a line that ends just outside says nothing about
   * the water without the one that goes on from there; and of each only the stretch from where it comes near to where it leaves.
   */
  const coast = (e: MapElement & { type: "way" }): MapElement[] => {
    const l = e.geometry.map(local);
    const near = l.flatMap((q, i) => (i && enters(l[i - 1], q, AROUND) ? [i] : []));
    return near.length ? [{ ...e, geometry: e.geometry.slice(near[0] - 1, near.at(-1)! + 1) }] : [];
  };
  const mine = elements.flatMap((e) => {
    if (e.type !== "node" && e.at) return nearby(e) ?? [];
    if (e.type === "way" && e.tags.natural === "coastline" && !e.tags.man_made) return coast(e);
    return touches(e) ? e : [];
  });
  const sizes = mine.map((e) => Buffer.byteLength(JSON.stringify(e)) + 1);
  let left = maxBytes - 2 - sizes.reduce((s, n) => s + n, 0);
  if (left >= 0) return { elements: mine, dropped: 0 };
  const out = new Set<number>();
  for (const i of mine.map((_, i) => i).sort((p, q) => rank(mine[q]) - rank(mine[p]) || sizes[q] - sizes[p])) {
    if (left >= 0) break;
    out.add(i);
    left += sizes[i];
  }
  return { elements: mine.filter((_, i) => !out.has(i)), dropped: out.size };
}
