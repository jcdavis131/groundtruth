// OpenStreetMap for /api/world/cell: the question, and a strict reading of the answer.

import type { Fields } from "@/lib/liveWorld/sceneSource";
import { HIGHWAYS } from "@/lib/liveWorld/sceneSource";
import type { ScenePoint } from "@/lib/liveWorld/scene";
import type { Box } from "./grid";

/** Overpass' own limits, sent with the question: seconds, and bytes of its memory. */
const QUERY_SECONDS = 25;
const QUERY_MEMORY = 128 * 1024 * 1024;
/** An area with more member ways than this (the largest lakes) is not fetched, but its number is, so that it can be said. */
const MOST_MEMBERS = 2_000;

const NATURAL = "^(water|wood|scrub|grassland|heath|sand|beach|shingle)$";
const LANDUSE = "^(grass|forest|meadow|recreation_ground|village_green|cemetery|flowerbed|basin|reservoir)$";
const LEISURE = "^(park|garden|pitch|playground|golf_course)$";

// Only what the reply has a place for. Paths, rails and the like would double the answer. Building parts are few in most
// places, and what makes a landmark look like itself where they are many.
// The box is searched once for ways (w) and once for areas made of several ways (r); the rest picks from those.
const AREAS = [
  `rel.r[natural~"${NATURAL}"];rel.r[waterway~"^(riverbank|dock)$"];`,
  `rel.r[landuse~"${LANDUSE}"];rel.r[leisure~"${LEISURE}"];rel.r[highway=pedestrian];rel.r[place=square];`,
].join("");
const WANTED = [
  `way.w[highway~"^(${HIGHWAYS.join("|")})$"][area!=yes];`,
  'way.w[building][building!~"^(no|construction|demolished|ruins)$"];',
  'rel.r[building][building!~"^(no|construction|demolished|ruins)$"];',
  'way.w["building:part"]["building:part"!~"^(no|construction|demolished|ruins)$"];rel.r["building:part"]["building:part"!~"^(no|construction|demolished|ruins)$"];',
  'node[natural=tree];node[highway~"^(traffic_signals|street_lamp)$"];',
  `way.w[natural~"${NATURAL}"];way.w[natural=coastline];`,
  'way.w[waterway~"^(river|stream|canal|riverbank|dock)$"];',
  `way.w[landuse~"${LANDUSE}"];way.w[leisure~"${LEISURE}"];`,
  'way.w[place=square];way.w[highway~"^(pedestrian|footway)$"][area=yes];way.w[amenity=parking];way.w[aeroway=apron];',
].join("");

export function buildMapQuery([w, s, e, n]: Box): string {
  return `[out:json][timeout:${QUERY_SECONDS}][maxsize:${QUERY_MEMORY}][bbox:${[s, w, n, e].map((v) => v.toFixed(7)).join(",")}];`
    + `way->.w;rel[type=multipolygon]->.r;(${AREAS})->.a;(${WANTED}rel.a(if:count_members()<=${MOST_MEMBERS}););out geom qt;rel.a(if:count_members()>${MOST_MEMBERS});out ids;`;
}

/**
 * The tags the scene is made from. They stay in this process: the reply has no place for a tag, and names,
 * addresses, owners and what a house is used for are not read at all.
 */
const TAGS = new Set([
  "type", "area", "layer", "location", "bridge", "tunnel", "covered", "indoor", "height", "width", "width:carriageway", "building", "building:levels",
  "building:part", "min_height", "building:min_level", "roof:shape", "roof:height", "roof:levels",
  "highway", "junction", "oneway", "oneway:motorcar", "oneway:motor_vehicle", "access", "vehicle", "motor_vehicle", "motorcar",
  "access:conditional", "vehicle:conditional", "motor_vehicle:conditional", "motorcar:conditional", "oneway:conditional", "oneway:motor_vehicle:conditional", "oneway:motorcar:conditional",
  "natural", "waterway", "landuse", "leisure", "place", "aeroway", "surface", "sport", "leaf_type", "genus", "species", "taxon", "diameter_crown",
]);
const MAX_TAG = 120;

export interface MapMember { ref: number; role: string; line: (ScenePoint | null)[] }
export type MapElement = { id: number; tags: Record<string, string> } & (
  | { type: "node"; at: ScenePoint }
  | { type: "way"; nodes: number[]; line: ScenePoint[] }
  /** Without members: too large to fetch. */
  | { type: "relation"; members: MapMember[] }
);
/** `broken`: elements that could not be read. */
export interface MapReply { observedAt: string; elements: MapElement[]; broken: number }

/** The map service answered, but not with a usable city. `tooBig`: ask for less, not elsewhere. `slow`: or it has too much to do. */
export class MapError extends Error {
  constructor(message: string, readonly tooBig = false, readonly slow = false) {
    super(message);
  }
}

const record = (v: unknown): Fields | null => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Fields) : null);
const whole = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;
const point = (v: unknown): ScenePoint | null => {
  const r = record(v);
  return r && typeof r.lat === "number" && typeof r.lon === "number" && Math.abs(r.lat) <= 90 && Math.abs(r.lon) <= 180 ? [r.lon, r.lat] : null;
};

function keptTags(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(record(raw) ?? {})) if (TAGS.has(k) && typeof v === "string") out[k] = v.slice(0, MAX_TAG);
  // The one use that says what the ground is; a garage or a cellar says nothing about it.
  const { amenity, parking } = record(raw) ?? {};
  if (amenity === "parking" && (parking === undefined || parking === "surface" || parking === "street_side")) out.parking = "surface";
  return out;
}

function element(raw: unknown): MapElement | null {
  const e = record(raw);
  if (!e || !whole(e.id)) return null;
  const { id } = e;
  const tags = keptTags(e.tags);
  if (e.type === "node") {
    const at = point(e);
    return at && { type: "node", id, at, tags };
  }
  if (e.type === "way") {
    const { nodes, geometry } = e;
    if (!Array.isArray(nodes) || !Array.isArray(geometry) || nodes.length !== geometry.length || nodes.length < 2 || !nodes.every(whole)) return null;
    const line = geometry.map(point);
    return line.every((q) => q !== null) ? { type: "way", id, tags, nodes, line } : null;
  }
  if (e.type !== "relation") return null;
  if (e.members === undefined && e.tags === undefined) return { type: "relation", id, tags, members: [] };
  if (!Array.isArray(e.members)) return null;
  const members: MapMember[] = [];
  for (const m of e.members.map(record)) {
    // A member without its shape is kept as a gap: the ring it belongs to must not close without it.
    if (m?.type === "way" && whole(m.ref)) members.push({ ref: m.ref, role: typeof m.role === "string" ? m.role.slice(0, 20) : "", line: Array.isArray(m.geometry) ? m.geometry.map(point) : [null] });
  }
  return members.length ? { type: "relation", id, tags, members } : null;
}

/** A whole, dated answer, or a MapError. An answer that stopped half way is never taken for a small city. */
export function readMapReply(raw: unknown): MapReply {
  const body = record(raw);
  if (!body) throw new MapError("The map service did not send map data.");
  if (body.remark !== undefined) {
    const slow = typeof body.remark === "string" && /timed?\s*out/i.test(body.remark);
    const tooBig = slow || (typeof body.remark === "string" && /out of memory/i.test(body.remark));
    throw new MapError(tooBig ? "The map service ran out of time on this cell." : "The map service sent an incomplete answer.", tooBig, slow);
  }
  const observedAt = record(body.osm3s)?.timestamp_osm_base;
  if (typeof observedAt !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(observedAt) || !Array.isArray(body.elements)) throw new MapError("The map service sent an undated or empty answer.");
  const elements = body.elements.map(element).filter((e) => e !== null);
  if (body.elements.length && !elements.length) throw new MapError("The map service sent nothing readable.");
  return { observedAt, elements, broken: body.elements.length - elements.length };
}

/** The answers for the parts of a cell as one: what lies in two parts comes once. */
export function mergeElements(parts: readonly MapElement[][]): MapElement[] {
  const all = new Map<string, MapElement>();
  for (const e of parts.flat()) if (!all.has(`${e.type}/${e.id}`)) all.set(`${e.type}/${e.id}`, e);
  return [...all.values()];
}
