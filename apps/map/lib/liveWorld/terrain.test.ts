import { describe, expect, it } from "vitest";
import { canDriveRoad, hasTerrainSurface, isSceneTerrain, sampleTerrain, terrainGeometryKey, terrainPoint, unavailableTerrain, type SceneTerrain } from "./terrain";

const terrain: SceneTerrain = {
  ...unavailableTerrain({ origin: { lon: -85, lat: 38 }, radiusM: 1000 }, 3000, "Fixture"),
  status: "ready",
  fetchedAt: 1000,
  grid: { width: 2, height: 2, bbox: [-85.01, 37.99, -84.99, 38.01], elevationsM: [-10, 10, 20, 40] },
  geoid: { model: "GEOID18", offsetsM: [-40, -30, -32, -20], errorM: 0.05, sourceUrl: "https://example.com", fetchedAt: 2000 },
};

describe("measured terrain sampling", () => {
  it("uses north-first rows and adds separately interpolated GEOID18 offsets", () => {
    expect(isSceneTerrain(terrain)).toBe(true);
    expect(terrainPoint(terrain, 0, 0)).toEqual([-85.01, 38.01, -42]);
    expect(terrainPoint(terrain, 1, 0)).toEqual([-85.01, 37.99, -20]);
    expect(sampleTerrain(terrain, -84.99, 37.99)).toEqual({ elevationM: 40, ellipsoidHeightM: 10 });
    const center = sampleTerrain(terrain, -85, 38);
    expect(center?.elevationM).toBeCloseTo(15);
    expect(center?.ellipsoidHeightM).toBeCloseTo(-15.5);
  });

  it("preserves holes and refuses extrapolation, retaining known exact vertices and edges", () => {
    const partial: SceneTerrain = { ...terrain, status: "partial", grid: { ...terrain.grid!, elevationsM: [-10, null, 20, 40] } };
    expect(isSceneTerrain(partial)).toBe(true);
    expect(terrainPoint(partial, 0, 1)).toBeNull();
    expect(terrainPoint(partial, -1, 1)).toBeNull();
    expect(sampleTerrain(partial, -85, 38)).toBeNull();
    expect(sampleTerrain(partial, -85.005, 37.995)).toBeNull();
    expect(sampleTerrain(partial, -85.0100000001, 38)).toBeNull();
    expect(sampleTerrain(partial, NaN, 38)).toBeNull();
    expect(sampleTerrain(partial, -85.01, 38.01)?.elevationM).toBe(-10);
    expect(sampleTerrain(partial, -85.01, 38)?.elevationM).toBeCloseTo(5);
    expect(sampleTerrain(undefined, -85, 38)).toBeNull();
  });

  it("distinguishes a known sample edge from an edge adjoining a complete terrain cell", () => {
    const edgeOnly: SceneTerrain = { ...terrain, status: "partial", grid: { ...terrain.grid!, elevationsM: [12, 15, null, null] } };
    expect(sampleTerrain(edgeOnly, -85, 38.01)?.elevationM).toBeCloseTo(13.5);
    expect(hasTerrainSurface(edgeOnly, -85, 38.01)).toBe(false);
    expect(hasTerrainSurface(terrain, -85, 38.01)).toBe(true);

    const adjacent: SceneTerrain = { ...terrain, status: "partial", grid: { ...terrain.grid!, width: 3, elevationsM: [10, 11, null, 10, 11, null] } };
    expect(hasTerrainSurface(adjacent, -85, 38)).toBe(true);
    expect(hasTerrainSurface(adjacent, -84.999, 38)).toBe(false);
  });

  it("follows the two northwest-to-southeast mesh faces across a nonplanar cell", () => {
    const slope: SceneTerrain = { ...terrain, grid: { ...terrain.grid!, elevationsM: [0, 100, 200, 40] } };
    expect(sampleTerrain(slope, -85, 38)?.elevationM).toBeCloseTo(20);
    expect(sampleTerrain(slope, -84.995, 38.005)?.elevationM).toBeCloseTo(60);
    expect(sampleTerrain(slope, -85.005, 37.995)?.elevationM).toBeCloseTo(110);
  });

  it("keys geometry on actual grid and offset data without refresh metadata", () => {
    const stale = { ...terrain, status: "stale", checkedAt: 10_000, notes: ["Retained"], geoid: { ...terrain.geoid!, fetchedAt: 3000 } } as const;
    expect(terrainGeometryKey({ ...stale, notes: [...stale.notes] })).toBe(terrainGeometryKey(terrain));
    expect(terrainGeometryKey({ ...terrain, grid: { ...terrain.grid!, elevationsM: [0, 10, 20, 40] } })).not.toBe(terrainGeometryKey(terrain));
    expect(terrainGeometryKey({ ...terrain, geoid: { ...terrain.geoid!, offsetsM: [0, -30, -32, -20] } })).not.toBe(terrainGeometryKey(terrain));
  });

  it("validates state, raster size, geoid and retrieval times before accepting route data", () => {
    const unavailable = unavailableTerrain(terrain, 1000, "No coverage.");
    expect(isSceneTerrain(unavailable)).toBe(true);
    expect(isSceneTerrain({ ...unavailable, grid: terrain.grid })).toBe(false);
    expect(isSceneTerrain({ ...terrain, status: "partial" })).toBe(false);
    expect(isSceneTerrain({ ...terrain, checkedAt: 1999 })).toBe(false);
    expect(isSceneTerrain({ ...terrain, fetchedAt: 0 })).toBe(false);
    expect(isSceneTerrain({ ...terrain, source: { ...terrain.source, observedAt: "2026-12-05" } })).toBe(false);
    expect(isSceneTerrain({ ...terrain, grid: { ...terrain.grid!, width: 130 } })).toBe(false);
    expect(isSceneTerrain({ ...terrain, grid: { ...terrain.grid!, bbox: [-180, -90, 180, 90] } })).toBe(false);
    expect(isSceneTerrain({ ...terrain, grid: { ...terrain.grid!, elevationsM: [0, 1, 2, Infinity] } })).toBe(false);
    expect(isSceneTerrain({ ...terrain, geoid: { ...terrain.geoid!, offsetsM: [0, 1, 2, 151] } })).toBe(false);
    expect(isSceneTerrain({ ...terrain, geoid: { ...terrain.geoid!, model: "GEOID12B" } })).toBe(false);
  });

  it("excludes bridge, tunnel and non-ground-layer roads from the drive surface", () => {
    const ground = { bridge: false, level: null };
    expect(canDriveRoad(ground)).toBe(true);
    expect(canDriveRoad({ ...ground, level: 0 })).toBe(true);
    expect(canDriveRoad({ ...ground, bridge: true })).toBe(false);
    expect(canDriveRoad({ ...ground, tunnel: true })).toBe(false);
    expect(canDriveRoad({ ...ground, level: -1 })).toBe(false);
  });
});
