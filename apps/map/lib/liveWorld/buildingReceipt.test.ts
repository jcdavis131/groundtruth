import { describe, expect, it } from "vitest";
import { buildingReceipt, reconcileSceneParts } from "./buildingReceipt";
import type { WorldScene } from "./scene";
import { SCENE_BUILDINGS_BACKUP_NOTE, SCENE_BUILDINGS_CACHED_NOTE, SCENE_BUILDINGS_SOURCE_PREFIX, SCENE_BUILDINGS_UNAVAILABLE_NOTE, SCENE_CACHED_NOTE } from "./sceneNotices";

const NOW = Date.parse("2026-12-06T04:00:00Z");
const OLD = NOW - 60_000;
function receipt(at = OLD, provider = "Dresel Systems", date = "2026-12-05T21:22:02Z") {
  return `${SCENE_BUILDINGS_SOURCE_PREFIX}${provider}; OSM database date ${date}; retrieved ${new Date(at).toISOString()}.`;
}
function scene(at = OLD, buildingAt = OLD): WorldScene {
  return {
    schema: "arxiviq.scene/2", origin: { lon: -85, lat: 38 }, bbox: [-85.01, 37.99, -84.99, 38.01], radiusM: 1000,
    fetchedAt: at, source: { name: "OSM", publisher: "OpenStreetMap contributors", license: "https://www.openstreetmap.org/copyright", url: "https://www.openstreetmap.org/", observedAt: "2026-12-06T03:00:00Z" },
    roads: [{ id: "road", nodeIds: [1, 2], coordinates: [[-85.001, 38], [-85, 38]], highway: "residential", oneway: "both", bridge: false, level: null, tunnel: false, widthM: null, widthSource: "unknown" }],
    buildings: [{ id: "building", rings: [[[-85, 38], [-84.999, 38], [-85, 38.001], [-85, 38]]], heightM: null, heightSource: "unknown" }],
    complete: false, notes: [receipt(buildingAt), SCENE_BUILDINGS_BACKUP_NOTE],
  };
}

describe("independent building receipt", () => {
  it("reads building dates and provider separately from road metadata", () => {
    expect(buildingReceipt(scene())).toEqual({ provider: "Dresel Systems", fetchedAt: OLD, observedAt: "2026-12-05T21:22:02Z" });
    expect(buildingReceipt({ ...scene(), notes: [receipt(OLD, "VK", "unavailable")] })).toEqual({ provider: "VK", fetchedAt: OLD, observedAt: null });
  });

  it.each([
    [], [receipt(), receipt()], [receipt().replace("Dresel Systems", "Unverified")],
    [receipt().replace("2026-12-05", "2026-02-30")], [receipt().replace("retrieved 2026-", "retrieved nope-2026-")],
  ].map((notes) => ({ notes })))("ignores absent or malformed receipt notes $notes", ({ notes }) => {
    expect(buildingReceipt({ ...scene(), notes })).toBeNull();
  });
});

describe("scene part reconciliation", () => {
  it("retains sourced footprints when newer roads arrive without buildings", () => {
    const previous = scene();
    const incoming = { ...scene(NOW), buildings: [], notes: [SCENE_BUILDINGS_UNAVAILABLE_NOTE] };
    const result = reconcileSceneParts(incoming, previous, NOW);
    expect(result.fetchedAt).toBe(NOW);
    expect(result.roads).toBe(incoming.roads);
    expect(result.buildings).toEqual(previous.buildings);
    expect(buildingReceipt(result)?.fetchedAt).toBe(OLD);
    expect(result.notes).toContain(SCENE_BUILDINGS_CACHED_NOTE);
    expect(result.notes).not.toContain(SCENE_BUILDINGS_UNAVAILABLE_NOTE);
    expect(result.notes).not.toContain(SCENE_CACHED_NOTE);
  });

  it("accepts newer buildings even when the road cache reply is older", () => {
    const previous = scene(NOW, OLD);
    const incoming = scene(OLD, NOW);
    incoming.buildings[0].heightM = 18;
    incoming.buildings[0].heightSource = "published";
    incoming.notes = [receipt(NOW, "VK"), SCENE_CACHED_NOTE];
    const result = reconcileSceneParts(incoming, previous, NOW);
    expect(result.roads).toBe(previous.roads);
    expect(result.fetchedAt).toBe(NOW);
    expect(result.buildings[0].heightM).toBe(18);
    expect(buildingReceipt(result)?.provider).toBe("VK");
    expect(result.notes).not.toContain(SCENE_BUILDINGS_BACKUP_NOTE);
    expect(result.notes).not.toContain(SCENE_CACHED_NOTE);
  });

  it("lets a newer dated empty building reply replace older footprints", () => {
    const incoming = { ...scene(NOW, NOW), buildings: [] };
    expect(reconcileSceneParts(incoming, scene(), NOW)).toBe(incoming);
  });

  it.each([NOW - 24 * 60 * 60_000, NOW + 1])("does not retain expired or future footprint receipts %i", (at) => {
    const incoming = { ...scene(NOW), buildings: [], notes: [SCENE_BUILDINGS_UNAVAILABLE_NOTE] };
    expect(reconcileSceneParts(incoming, scene(OLD, at), NOW)).toBe(incoming);
  });

  it("never borrows footprints from another query box", () => {
    const incoming = { ...scene(NOW), buildings: [], notes: [SCENE_BUILDINGS_UNAVAILABLE_NOTE], radiusM: 500 };
    expect(reconcileSceneParts(incoming, scene(), NOW)).toBe(incoming);
  });

  it("drops expired footprints on an unavailable reply even when incoming roads are older", () => {
    const previous = scene(NOW, NOW - 24 * 60 * 60_000);
    const incoming = { ...scene(OLD), buildings: [], notes: [SCENE_BUILDINGS_UNAVAILABLE_NOTE] };
    const result = reconcileSceneParts(incoming, previous, NOW);
    expect(result.roads).toBe(previous.roads);
    expect(result.fetchedAt).toBe(NOW);
    expect(result.buildings).toEqual([]);
    expect(result.notes).toContain(SCENE_BUILDINGS_UNAVAILABLE_NOTE);
    expect(buildingReceipt(result)).toBeNull();
  });

  it("reapplies road ID and shared vertex limits before forwarding mixed parts", () => {
    const previous = scene();
    const incoming = { ...scene(NOW), buildings: [], notes: [SCENE_BUILDINGS_UNAVAILABLE_NOTE] };
    incoming.roads[0].id = previous.buildings[0].id;
    expect(reconcileSceneParts(incoming, previous, NOW).buildings).toEqual([]);
    incoming.roads[0].id = "road";
    incoming.roads[0].coordinates = Array.from({ length: 23_998 }, () => [-85, 38]);
    const result = reconcileSceneParts(incoming, previous, NOW);
    expect(result.buildings).toEqual([]);
    expect(result.notes.join(" ")).toContain("shared scene geometry limit");
  });
});
