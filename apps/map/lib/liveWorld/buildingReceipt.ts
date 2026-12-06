import type { WorldScene } from "./scene";
import { SCENE_BUILDINGS_CACHED_NOTE, SCENE_BUILDINGS_SOURCE_PREFIX, SCENE_BUILDINGS_UNAVAILABLE_NOTE } from "./sceneNotices";

export interface BuildingReceipt {
  provider: "VK" | "Dresel Systems";
  observedAt: string | null;
  fetchedAt: number;
}

function timestamp(value: string): number | null {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === (value.includes(".") ? value : value.replace(/Z$/, ".000Z")) ? ms : null;
}

/** Read the bounded receipt carried by scene/2 without changing the native wire shape. */
export function buildingReceipt(scene: WorldScene): BuildingReceipt | null {
  const notes = scene.notes.filter((note) => note.startsWith(SCENE_BUILDINGS_SOURCE_PREFIX));
  if (notes.length !== 1 || notes[0].length > 250) return null;
  const value = notes[0].slice(SCENE_BUILDINGS_SOURCE_PREFIX.length);
  const match = /^(VK|Dresel Systems); OSM database date ([^;]+); retrieved ([^.]+(?:\.\d{3})?Z)\.$/.exec(value);
  if (!match) return null;
  const observedAt = match[2] === "unavailable" ? null : match[2];
  const fetchedAt = timestamp(match[3]);
  if (fetchedAt === null || (observedAt !== null && timestamp(observedAt) === null)) return null;
  return { provider: match[1] as BuildingReceipt["provider"], observedAt, fetchedAt };
}

const BUILDING_LAST_GOOD_MS = 24 * 60 * 60_000;
const MERGED_VERTEX_LIMIT = 24_000;
const MERGED_LIMIT_NOTE = "Some building footprints were omitted to preserve the shared scene geometry limit.";

function buildingNote(note: string) {
  return note.startsWith("Building ") || note.startsWith("Footprints ") || note.startsWith("No supported building ") || note === MERGED_LIMIT_NOTE;
}

/** Choose road and footprint receipts independently when cache responses arrive out of order. */
export function reconcileSceneParts(incoming: WorldScene, previous: WorldScene | null, now = Date.now()): WorldScene {
  if (!previous || incoming.schema !== "arxiviq.scene/2" || previous.schema !== incoming.schema ||
      incoming.origin.lon !== previous.origin.lon || incoming.origin.lat !== previous.origin.lat ||
      incoming.radiusM !== previous.radiusM || incoming.bbox.join(",") !== previous.bbox.join(",")) return incoming;
  const roads = incoming.fetchedAt < previous.fetchedAt ? previous : incoming;
  const current = buildingReceipt(incoming);
  const old = buildingReceipt(previous);
  const reusable = old && old.fetchedAt <= now && now - old.fetchedAt < BUILDING_LAST_GOOD_MS;
  const missing = incoming.notes.includes(SCENE_BUILDINGS_UNAVAILABLE_NOTE);
  const retain = Boolean(reusable && (missing || (current && old.fetchedAt > current.fetchedAt)));
  // Legacy scenes without independent receipts retain their original whole-scene ordering.
  const footprints = retain ? previous : (current || missing || roads === incoming ? incoming : roads);
  if (roads === footprints && !retain) return roads;

  const notes = [...roads.notes.filter((note) => !buildingNote(note)), ...footprints.notes.filter(buildingNote)];
  if (retain && !notes.includes(SCENE_BUILDINGS_CACHED_NOTE)) notes.push(SCENE_BUILDINGS_CACHED_NOTE);
  const ids = new Set(roads.roads.map((road) => road.id));
  let vertices = roads.roads.reduce((count, road) => count + road.coordinates.length, 0);
  const buildings = footprints.buildings.filter((building) => {
    const count = building.rings.reduce((sum, ring) => sum + ring.length, 0);
    if (ids.has(building.id) || vertices + count > MERGED_VERTEX_LIMIT) return false;
    ids.add(building.id);
    vertices += count;
    return true;
  });
  if (buildings.length < footprints.buildings.length) notes.push(MERGED_LIMIT_NOTE);
  return { ...roads, buildings, notes: [...new Set(notes)], complete: false };
}
