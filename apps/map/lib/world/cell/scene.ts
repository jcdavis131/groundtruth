// From map elements to the scene of /api/world/cell (arxiviq.scene/3). Roads, heights and what counts as a sound
// outline follow the rules of /api/world/scene, by the same functions. Buildings and roads come whole; areas and
// waterways are cut to the window.

import type { SceneBuilding, ScenePoint, SceneRoad } from "@/lib/liveWorld/scene";
import { buildingHeight, OSM_LICENSE, publicRoad, roadDirection, roadLevel, roadMeasurements, usableRing } from "@/lib/liveWorld/sceneSource";
import { source } from "@/lib/provenance/sources";
import { windowOf, type Box, type CellId } from "./grid";
import type { MapElement } from "./osm";
import { CELL_STEPS, covers, drawPart, edgesOf, homesOf, roofSteps, type Edges, type MappedPart, type Roof, type ScenePart } from "./parts";
import { closed, cutLine, cutRing, outsideOf, pointInside, seaOf, stitch, within, type Line } from "./rings";

export type AreaKind = "water" | "grass" | "wood" | "sand" | "paved";
export interface SceneArea { id: string; kind: AreaKind; rings: Line[] }
export interface SceneLine { id: string; kind: "river" | "stream" | "canal"; coordinates: Line; widthM: number | null }
/** 0 unknown, 1 broad, 2 needle, 3 palm. */
type Leaf = 0 | 1 | 2 | 3;
export type SceneTree = [lon: number, lat: number, heightM: number | null, crownM: number | null, leaf: Leaf];

/** What the map tells in parts, or in the air, has some of these; see apps/drop/CELL3.md. */
export interface CellBuilding extends SceneBuilding { fromM?: number; parts?: ScenePart[]; partsCover?: true }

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
/** A station under the street is mapped as a building too, but nobody can see it. */
const isBuilding = (t: Tags) => t.building !== undefined && !NO_BUILDING.has(t.building) && t.location !== "underground";
/** What is a building of its own as well is taken as that. */
const isPart = (t: Tags) => !isBuilding(t) && t["building:part"] !== undefined && !NO_BUILDING.has(t["building:part"]) && t.location !== "underground";
export const STEPPED = "Pointed and round roofs are drawn in steps: the map has their kind and height, not the curve.";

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
  /** Outlines that a relation has already given, with their courtyards. */
  const taken = new Set<number>();
  const takenParts = new Set<number>();
  const parts: MappedPart[] = [];
  /** The tags of each building, in the order of `scene.buildings`. */
  const tagsOf: Tags[] = [];
  const build = (id: string, rings: Line[], t: Tags) => {
    scene.buildings.push({ id, rings, ...buildingHeight(t) });
    tagsOf.push(t);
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
    const whole = isBuilding(el.tags);
    if (whole || isPart(el.tags)) {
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
      outlines.forEach((rings, k) => (whole ? build(numbered(id, k), rings, el.tags) : parts.push({ id: numbered(id, k), rings, tags: el.tags })));
      // An outline that could not be joined may still be there as a way of its own.
      if (outlines.length && !outer.open) for (const m of el.members) if (m.role !== "inner") (whole ? taken : takenParts).add(m.ref);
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
    if (isBuilding(t)) {
      if (taken.has(el.id)) continue;
      if (usableRing(el.nodes, el.line)) build(id, [el.line], t);
      else unsound++;
      continue;
    }
    if (isPart(t)) {
      if (takenParts.has(el.id)) continue;
      if (usableRing(el.nodes, el.line)) parts.push({ id, rings: [el.line], tags: t });
      else unsound++;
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

  unsound += raise(scene, tagsOf, parts);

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
  if (unsound) scene.notes.push(`${unsound} mapped shapes with unusable geometry are left out.`);
  return scene;
}

/** Gives the buildings their parts, pointed and round roofs and lower edges. Returns how many parts cannot be drawn. */
function raise(scene: CellScene, tagsOf: Tags[], mapped: readonly MappedPart[]): number {
  let lost = 0;
  /** Everything with a height, by the number of its building. A building without parts can still have a roof. */
  const all: { home: number; rings: Line[]; tags: Tags; edges: Edges; own: boolean; roof: Roof | null }[] = [];
  const homes = homesOf(mapped, scene.buildings);
  const told = new Set(homes);
  scene.buildings.forEach((b, home) => {
    const edges = edgesOf(tagsOf[home]);
    if (!edges) return;
    if (edges.from) b.fromM = edges.from;
    if (!told.has(home)) all.push({ home, rings: b.rings, tags: tagsOf[home], edges, own: true, roof: null });
  });
  mapped.forEach(({ id, rings, tags }, i) => {
    const edges = edgesOf(tags);
    if (!edges) {
      lost++;
      return;
    }
    let home = homes[i];
    if (home === null) {
      // The engine knows no part without a building, so this one is a building of its own.
      const { heightSource } = buildingHeight(tags);
      home = scene.buildings.push({ id, rings, heightM: edges.top, heightSource, ...(edges.from ? { fromM: edges.from } : {}) }) - 1;
      all.push({ home, rings, tags, edges, own: true, roof: null });
    } else all.push({ home, rings, tags, edges, own: false, roof: null });
  });

  let left = CELL_STEPS;
  let [stepped, guessed, flat] = [false, false, 0];
  for (const one of [...all].sort((a, b) => (b.edges.top ?? 0) - (a.edges.top ?? 0))) {
    const roof = roofSteps(one.rings, one.tags, one.edges);
    if (!roof) continue;
    if (roof.steps.length > left) {
      flat++;
      continue;
    }
    left -= roof.steps.length;
    one.roof = roof;
    stepped = true;
    guessed ||= roof.guessed;
  }

  const under = new Map<number, Line[][]>();
  for (const { home, rings, edges, own, roof } of all) {
    if (own && !roof) continue;
    const b = scene.buildings[home];
    (b.parts ??= []).push(...drawPart(rings, edges, roof));
    under.set(home, [...(under.get(home) ?? []), rings]);
  }
  for (const [home, rings] of under) if (covers(scene.buildings[home].rings, rings)) scene.buildings[home].partsCover = true;
  if (stepped) scene.notes.push(STEPPED);
  if (guessed) scene.notes.push("Domes without a mapped height of their own are drawn half as high as they are wide.");
  if (flat) scene.notes.push(`${flat} pointed or round roofs are drawn flat, because this cell has too many of them.`);
  return lost;
}

/** What may go when a scene is too heavy, first to last. Streets, buildings and water are not on the list. */
const SPARE: [string, (s: CellScene) => CellScene][] = [
  ["building parts", (s) => ({ ...s, buildings: s.buildings.map((b) => ({ ...b, parts: undefined, partsCover: undefined })) })],
  ["street lamps", (s) => ({ ...s, lamps: [] })],
  ["trees", (s) => ({ ...s, trees: [] })],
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
    const less = without(left);
    // Only what was there is named.
    if (JSON.stringify(less) === JSON.stringify(left)) continue;
    left = less;
    gone.push(name);
    text = JSON.stringify({ ...left, complete: false, notes: [...scene.notes, `Left out, because this cell is too full for one reply: ${gone.join(", ")}.`] });
  }
  return Buffer.byteLength(text) <= most ? text : null;
}
