// From map elements to the scene of /api/world/cell (arxiviq.scene/3). Roads, heights and what counts as a sound
// outline follow the rules of /api/world/scene, by the same functions. Buildings and roads come whole; areas and
// waterways are cut to the window.

import type { SceneBuilding, ScenePoint, SceneRoad } from "@/lib/liveWorld/scene";
import { buildingHeight, mappedHeight, METRES_PER_LEVEL, OSM_LICENSE, publicRoad, roadDirection, roadLevel, roadMeasurements, usableRing } from "@/lib/liveWorld/sceneSource";
import { source } from "@/lib/provenance/sources";
import { windowOf, type Box, type CellId } from "./grid";
import type { MapElement } from "./osm";
import { area2, closed, cutLine, cutRing, outsideOf, pointInside, seaOf, stitch, within, type Line } from "./rings";

export type AreaKind = "water" | "grass" | "wood" | "sand" | "paved";
export interface SceneArea { id: string; kind: AreaKind; rings: Line[] }
export interface SceneLine { id: string; kind: "river" | "stream" | "canal"; coordinates: Line; widthM: number | null }
/** A piece of a building with a height of its own: a tower, a dome, a hall between them. Heights count from the ground at the building. */
export interface BuildingPart extends Pick<SceneBuilding, "rings" | "heightM" | "heightSource"> { /** Its lower edge; it stands on the ground without one. */ fromM?: number }
export interface CellBuilding extends SceneBuilding { /** A roof on posts, open at the sides: a canopy, a shelter at a stop, a covered walk. Not said of anything else. */ kind?: "roof"; fromM?: number; parts?: BuildingPart[]; /** The parts are all of it: the outline is not drawn. */ partsCover?: true }
/** 0 unknown, 1 broad, 2 needle, 3 palm. */
type Leaf = 0 | 1 | 2 | 3;
export type SceneTree = [lon: number, lat: number, heightM: number | null, crownM: number | null, leaf: Leaf];

export interface CellScene {
  schema: "arxiviq.scene/3";
  cell: CellId;
  /** The window, not the cell. */
  bbox: Box;
  fetchedAt: number;
  source: { name: string; publisher: string; url: string; license: string; observedAt: string };
  roads: SceneRoad[];
  buildings: CellBuilding[];
  areas: SceneArea[];
  lines: SceneLine[];
  trees: SceneTree[];
  signals: [lon: number, lat: number, node: number][];
  lamps: ScenePoint[];
  complete: boolean;
  notes: string[];
}

/** The most a scene may weigh as text. The host refuses a function's reply above 4.5 MB. */
export const MAX_SCENE_BYTES = 3_500_000;

type Tags = Record<string, string>;
const yes = (v: string | undefined) => v !== undefined && v !== "" && v !== "no";
const NO_BUILDING = new Set(["", "no", "construction", "demolished", "ruins"]);
const hidden = (t: Tags) => t.location === "underground";
/** Where a building or a part of one begins, when that is above the ground. */
function lowerEdge(t: Tags): { fromM?: number } {
  const level = /^\d{1,3}$/.test(t["building:min_level"] ?? "") ? Number(t["building:min_level"]) * METRES_PER_LEVEL : 0;
  const fromM = mappedHeight(t.min_height) ?? level;
  return fromM > 0 ? { fromM } : {};
}
/** A station under the street is mapped as a building too, but nobody can see it. */
const isBuilding = (t: Tags) => t.building !== undefined && !NO_BUILDING.has(t.building) && !hidden(t);
/**
 * Buildings whose outline would be drawn as something they are known not to be. A bridge would stand as a house across its
 * own street; one between two houses has a lower edge. A ruin would be a whole house with windows: most of those without a
 * height are columns and pieces of wall, and which of the others still stand is not mapped. They come only by their parts.
 */
const isUnsaid = (t: Tags) => (t.building === "bridge" && !lowerEdge(t).fromM) || (yes(t.ruins) && !buildingHeight(t).heightM);
/** Those of them that are in a scene. */
const unsaid = new WeakSet<CellBuilding>();
const isPart = (t: Tags) => yes(t["building:part"]) && !yes(t.building) && !hidden(t);

const HARD = /^(paved|asphalt|concrete|paving_stones|sett|acrylic|tartan|rubber|metal|wood)/;
/** Named one by one: a bay, a glacier or a coastline is natural too, and no lawn. */
const GREEN = {
  natural: new Set(["scrub", "grassland", "heath"]),
  landuse: new Set(["grass", "meadow", "recreation_ground", "village_green", "cemetery", "flowerbed"]),
  leisure: new Set(["park", "garden", "golf_course"]),
};
const HARD_SPORT = /^(basketball|tennis|padel|pickleball|handball|skateboard|netball|table_tennis|roller)/;

/** What an area makes of the ground, or null when it says nothing about what one sees there. */
export function areaKind(t: Tags): AreaKind | null {
  if (yes(t.tunnel) || yes(t.covered) || yes(t.indoor) || t.location === "underground") return null;
  if (t.natural === "water" || t.waterway === "riverbank" || t.waterway === "dock" || t.landuse === "basin" || t.landuse === "reservoir") return "water";
  // On a bridge or in a cellar it is not the ground.
  if (yes(t.bridge) || (roadLevel(t.layer) ?? 0) < 0) return null;
  if (t.leisure === "pitch" || t.leisure === "playground") {
    if (t.surface === "sand") return "sand";
    if (HARD.test(t.surface ?? "")) return "paved";
    if (t.surface === "grass") return "grass";
    if (t.leisure === "playground") return null;
    return HARD_SPORT.test(t.sport ?? "") ? "paved" : "grass";
  }
  if (t.natural === "sand" || t.natural === "beach" || t.natural === "shingle") return "sand";
  if (t.natural === "wood" || t.landuse === "forest") return "wood";
  if (t.place === "square" || t.parking || t.aeroway === "apron" || ((t.highway === "pedestrian" || t.highway === "footway") && (t.area === "yes" || t.type === "multipolygon"))) return "paved";
  return GREEN.natural.has(t.natural) || GREEN.landuse.has(t.landuse) || GREEN.leisure.has(t.leisure) ? "grass" : null;
}

const NEEDLE = /^(pinus|picea|abies|cedrus|larix|taxus|cupressus|sequoia|sequoiadendron|metasequoia|pseudotsuga|thuja|juniperus|araucaria|cryptomeria|taxodium)\b/i;
const PALM = /^(phoenix|washingtonia|sabal|roystonea|cocos|syagrus|trachycarpus|chamaerops|livistona|archontophoenix|butia|brahea|wodyetia|jubaea)\b/i;
function leafOf(t: Tags): Leaf {
  const name = t.genus ?? t.species ?? t.taxon ?? "";
  if (t.leaf_type === "palm" || PALM.test(name)) return 3;
  if (t.leaf_type === "needleleaved" || NEEDLE.test(name)) return 2;
  return t.leaf_type === "broadleaved" ? 1 : 0;
}

/** Metres out of a plain OpenStreetMap length, by the rule for road widths; at most 100. */
const metres = (value: string | undefined) => roadMeasurements({ width: value }).widthM;

const WATERWAYS = new Set(["river", "stream", "canal"]);
const numbered = (id: string, k: number) => (k ? `${id}:${k}` : id);

const boxOf = (ring: Line): Box => ring.reduce<Box>(([w, s, e, n], [x, y]) => [Math.min(w, x), Math.min(s, y), Math.max(e, x), Math.max(n, y)], [180, 90, -180, -90]);
const inBox = ([x, y]: ScenePoint, [w, s, e, n]: Box) => x >= w && x <= e && y >= s && y <= n;
/** Points to try along each side of a building, to see how much of it its parts cover. */
const TRIES = 32;
/** From here on the parts are all of a building. The map's own rule is "all of it"; people leave a porch or a crack. */
const COVERED = 0.9;
/** One of the parts is this much of the building's height, or they are not all of it: often only a base is mapped, or a car park below a tower. */
const AS_HIGH = 0.9;

/** Parts reach over the outline here and there. The page's engine takes none that goes on for more than 20 m. */
const REACH_M = 19;
/** Whole parts only: with less between its edges there is nothing to draw. Without a height it is as high as the building, if it stands. */
const solid = (q: BuildingPart) => (q.heightM === null ? !q.fromM : q.heightM - (q.fromM ?? 0) > 0.11);

/** The page's engine draws an outline when it can draw none of its parts: those below 0.05 m² or from 1,000 m up. So a ruin or a bridge needs one that is clearly neither. */
const LEAST_M2 = 0.1;
const MOST_M = 1000;

/**
 * Every part goes to the smallest building that holds it. What lies in none is left out and counted: nothing says what it
 * is a part of. The `unsaid` take only parts that say how high they are, and are never drawn from their outline.
 */
function giveParts(buildings: CellBuilding[], parts: readonly BuildingPart[], window: Box): number {
  const homes = buildings.map((building) => ({ building, box: boxOf(building.rings[0]), size: Math.abs(area2(building.rings[0])), parts: [] as BuildingPart[] })).sort((a, b) => a.size - b.size);
  const cos = Math.cos((window[1] * Math.PI) / 180), y = REACH_M / 111_320, x = y / cos;
  let strays = 0;
  for (const part of parts) {
    const p = pointInside(part.rings[0], part.rings.slice(1));
    const [w, s, e, n] = boxOf(part.rings[0]);
    const tells = part.heightM !== null && part.heightM < MOST_M && (Math.abs(area2(part.rings[0])) / 2) * 111_320 ** 2 * cos > LEAST_M2;
    const home = p && homes.find(({ box: b, building }) => (tells || !unsaid.has(building)) && w >= b[0] - x && s >= b[1] - y && e <= b[2] + x && n <= b[3] + y && inBox(p, b) && within(p, building.rings));
    if (home) home.parts.push(part);
    else strays++;
  }
  for (const { building, box: [w, s, e, n], parts: own } of homes) {
    if (!own.length) continue;
    building.parts = own;
    if (unsaid.has(building)) {
      building.partsCover = true;
      continue;
    }
    if (building.heightM && own.every((q) => q.heightM !== null && q.heightM < AS_HIGH * building.heightM!)) continue;
    // Past the window's edge parts can be missing, and what hangs in the air alone holds nothing up.
    if (w < window[0] || s < window[1] || e > window[2] || n > window[3] || !own.some((q) => (q.fromM ?? 0) <= (building.fromM ?? 0))) continue;
    const near = own.map((q) => ({ box: boxOf(q.rings[0]), rings: q.rings }));
    let [all, covered] = [0, 0];
    for (let k = 0; k < TRIES * TRIES; k++) {
      const p: ScenePoint = [w + ((k % TRIES) + 0.5) / TRIES * (e - w), s + (Math.floor(k / TRIES) + 0.5) / TRIES * (n - s)];
      if (!within(p, building.rings)) continue;
      all++;
      if (near.some((q) => inBox(p, q.box) && within(p, q.rings))) covered++;
    }
    if (all && covered >= COVERED * all) building.partsCover = true;
  }
  return strays;
}

export interface MapFacts { observedAt: string; at: number; broken: number }

export function buildScene(cell: CellId, elements: readonly MapElement[], facts: MapFacts): CellScene {
  const box = windowOf(cell);
  const [w, s, e, n] = box;
  const src = source("openstreetmap");
  const scene: CellScene = {
    schema: "arxiviq.scene/3", cell, bbox: box, fetchedAt: facts.at,
    source: { name: src.name, publisher: src.publisher, url: src.url, license: OSM_LICENSE, observedAt: facts.observedAt },
    roads: [], buildings: [], areas: [], lines: [], trees: [], signals: [], lamps: [], complete: true, notes: [],
  };
  let unsound = facts.broken;
  let openWater = 0;
  let huge = 0;
  const coast: Line[] = [];
  const rivers: SceneLine[] = [];
  const nodes = new Map<number, ScenePoint>();
  /** Outlines that a relation has already given, with their courtyards: of buildings, and of parts. */
  const [taken, takenParts] = [new Set<number>(), new Set<number>()];
  const parts: BuildingPart[] = [];
  const building = (b: CellBuilding, t: Tags) => {
    scene.buildings.push(b);
    if (t.building === "roof") b.kind = "roof";
    if (isUnsaid(t)) unsaid.add(b);
  };

  const area = (id: string, kind: AreaKind, rings: readonly Line[]) => {
    const cut = rings.map((r) => cutRing(r, box)).filter((r) => r !== null);
    if (cut.length) scene.areas.push({ id, kind, rings: cut });
  };
  const sound = (ring: Line) => usableRing(ring.map((_, i) => (i === ring.length - 1 ? 1 : i + 1)), ring);

  for (const el of elements) {
    if (el.type !== "relation") continue;
    if (!el.members.length) {
      huge++;
      continue;
    }
    // A "site" or "building" relation only groups things that are there on their own.
    if (el.tags.type !== "multipolygon") continue;
    const id = `osm:relation:${el.id}`;
    const part = isPart(el.tags);
    if (part || isBuilding(el.tags)) {
      const outer = stitch(el.members.filter((m) => m.role !== "inner").map((m) => m.line));
      const inner = stitch(el.members.filter((m) => m.role === "inner").map((m) => m.line));
      const outlines = outer.rings.filter(sound).map((ring) => [ring]);
      const yards = inner.rings.filter(sound);
      unsound += outer.open + inner.open + outer.rings.length - outlines.length + inner.rings.length - yards.length;
      for (const yard of yards) {
        const p = pointInside(yard);
        const home = p && outlines.find(([ring]) => within(p, [ring]));
        if (home) home.push(yard);
        else unsound++;
      }
      const high = { ...buildingHeight(el.tags), ...lowerEdge(el.tags) };
      if (part) parts.push(...outlines.map((rings) => ({ rings, ...high })));
      else outlines.forEach((rings, k) => building({ id: numbered(id, k), rings, ...high }, el.tags));
      // An outline that could not be joined may still be there as a way of its own, and that of a ruin or a bridge may say more than the whole.
      if (outlines.length && !outer.open && (part || !isUnsaid(el.tags))) for (const m of el.members) if (m.role !== "inner") (part ? takenParts : taken).add(m.ref);
      continue;
    }
    const kind = areaKind(el.tags);
    if (!kind) continue;
    // Even-odd over all rings: which one is an island and which an outline need not be known.
    const { rings, open } = stitch(el.members.map((m) => m.line));
    if (!open) area(id, kind, rings);
    else if (kind === "water") openWater++;
    else unsound++;
  }

  for (const el of elements) {
    if (el.type === "relation") continue;
    const t = el.tags;
    if (el.type === "node") {
      const [lon, lat] = el.at;
      if (lon < w || lon > e || lat < s || lat > n) continue;
      if (t.natural === "tree") scene.trees.push([lon, lat, metres(t.height), metres(t.diameter_crown), leafOf(t)]);
      else if (t.highway === "traffic_signals") scene.signals.push([lon, lat, el.id]);
      else if (t.highway === "street_lamp") scene.lamps.push([lon, lat]);
      continue;
    }
    const id = `osm:way:${el.id}`;
    if (publicRoad(t)) {
      const oneway = roadDirection(t);
      if (!oneway) {
        unsound++;
        continue;
      }
      // One junction, one place, also when the map was edited between the questions for two parts of a cell.
      const coordinates = el.line.map((p, i) => nodes.get(el.nodes[i]) ?? (nodes.set(el.nodes[i], p), p));
      scene.roads.push({ id, nodeIds: el.nodes, coordinates, highway: t.highway, oneway, bridge: yes(t.bridge), level: roadLevel(t.layer), ...roadMeasurements(t) });
      continue;
    }
    const part = isPart(t);
    if (part || isBuilding(t)) {
      if ((part ? takenParts : taken).has(el.id)) continue;
      const shape = { rings: [el.line], ...buildingHeight(t), ...lowerEdge(t) };
      if (!usableRing(el.nodes, el.line)) unsound++;
      else if (part) parts.push(shape);
      else building({ id, ...shape }, t);
      continue;
    }
    if (t.natural === "coastline") coast.push(el.line);
    if (WATERWAYS.has(t.waterway) && !yes(t.tunnel) && !yes(t.covered) && t.location !== "underground") {
      cutLine(el.line, box).forEach((coordinates, k) => rivers.push({ id: numbered(id, k), kind: t.waterway as SceneLine["kind"], coordinates, widthM: metres(t.width) }));
      continue;
    }
    const kind = closed(el.line) ? areaKind(t) : null;
    if (kind) area(id, kind, [el.line]);
  }

  const usable = parts.filter(solid);
  const strays = giveParts(scene.buildings, usable, box);
  const all = scene.buildings.length;
  scene.buildings = scene.buildings.filter((b) => b.parts || !unsaid.has(b));
  const untold = all - scene.buildings.length;

  const sea = seaOf(coast, box);
  if ("why" in sea) {
    scene.complete = false;
    scene.notes.push(`The sea is left out: the coastline is mapped here, but ${sea.why}.`);
  } else if (sea.rings.length) scene.areas.push({ id: "osm:coastline", kind: "water", rings: sea.rings });
  else if (!scene.roads.length && !scene.buildings.length) scene.notes.push("No street, building or coast is mapped here. If this is open water, the map does not say so.");

  const water = scene.areas.filter((a) => a.kind === "water").map((a) => a.rings);
  for (const river of rivers) {
    const id = river.id;
    outsideOf(river.coordinates, water).forEach((coordinates, k) => scene.lines.push({ ...river, id: k ? `${id}:in:${k}` : id, coordinates }));
  }
  if (openWater || huge) scene.complete = false;
  if (openWater) scene.notes.push(`${openWater} water areas are left out: their shores do not close on the map.`);
  if (huge) scene.notes.push(`${huge} very large areas, which can be water, are left out.`);
  if (untold) scene.notes.push(`${untold} ruins and bridges that are mapped as buildings are left out: they do not say how high they are or begin.`);
  if (usable.length < parts.length) scene.notes.push(`${parts.length - usable.length} mapped parts of buildings are left out: they say no height between their lower and upper edge.`);
  if (strays) scene.notes.push(`${strays} mapped parts of buildings lie in no mapped building and are left out.`);
  if (unsound) scene.notes.push(`${unsound} mapped shapes with unusable geometry are left out.`);
  return scene;
}

/** What may go when a scene is too heavy, first to last. Streets, water and buildings with an outline to draw are not on the list. */
const SPARE: [string, (s: CellScene) => CellScene][] = [
  ["street lamps", (s) => ({ ...s, lamps: [] })],
  ["trees", (s) => ({ ...s, trees: [] })],
  ["the parts of buildings, with the ruins and bridges that only they describe", (s) => ({ ...s, buildings: s.buildings.filter((b) => !unsaid.has(b)).map(({ parts: _parts, partsCover: _all, ...b }) => b) })],
  ...(["grass", "wood", "sand", "paved"] as const).map((kind): [string, (s: CellScene) => CellScene] => [
    { grass: "green areas", wood: "woods", sand: "sand", paved: "paved areas" }[kind], (s) => ({ ...s, areas: s.areas.filter((a) => a.kind !== kind) }),
  ]),
];

/** The scene as text, without what it cannot carry. `null`: streets, buildings and water alone are too much. */
export function fitScene(scene: CellScene, most = MAX_SCENE_BYTES): string | null {
  let text = JSON.stringify(scene);
  const gone: string[] = [];
  let left = scene;
  for (const [name, without] of SPARE) {
    if (Buffer.byteLength(text) <= most) return text;
    left = without(left);
    gone.push(name);
    text = JSON.stringify({ ...left, complete: false, notes: [...scene.notes, `Left out, because this cell is too full for one reply: ${gone.join(", ")}.`] });
  }
  return Buffer.byteLength(text) <= most ? text : null;
}
