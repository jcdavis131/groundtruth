import * as C from "cesium";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildDriveGraph } from "./drive";
import type { SceneTerrain, WorldScene } from "./scene";
import { sampleTerrain, unavailableTerrain } from "./terrain";
import { measuredGround, measuredRoads, reconcileRoadCenterlines, sceneRoads } from "./terrainRender";

const origin = { lon: -98, lat: 29 };
const bounds: [number, number, number, number] = [-98.001, 28.999, -97.999, 29.001];
const ground: SceneTerrain = {
  ...unavailableTerrain({ origin, radiusM: 1000 }, 1000, "Fixture"), status: "ready", fetchedAt: 1000,
  grid: { width: 2, height: 2, bbox: bounds, elevationsM: [100, 105, 105, 130] },
  geoid: { model: "GEOID18", offsetsM: [-30, -30, -30, -30], errorM: 0.03, fetchedAt: 1000, sourceUrl: "https://www.ngs.noaa.gov/web_services/geoid.shtml" },
};

function geometry(primitive: C.Primitive) {
  return (primitive.geometryInstances as C.GeometryInstance).geometry as C.Geometry;
}

function xyz(mesh: C.Geometry, index: number) {
  const values = mesh.attributes.position!.values;
  const i = index * 3;
  return new C.Cartesian3(values[i], values[i + 1], values[i + 2]);
}

describe("measured Cesium geometry", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("uses the same diagonal and ellipsoid height as the drive sampler on a nonplanar cell", () => {
    const surface = measuredGround(C, ground)!;
    try {
      const mesh = geometry(surface);
      expect([...mesh.indices!]).toEqual([0, 2, 3, 0, 3, 1]);
      const midpoint = C.Cartesian3.midpoint(xyz(mesh, 0), xyz(mesh, 3), new C.Cartesian3());
      const meshHeight = C.Cartographic.fromCartesian(midpoint).height;
      const sampled = sampleTerrain(ground, origin.lon, origin.lat)!;
      expect(sampled.ellipsoidHeightM).toBeCloseTo(85, 5);
      expect(meshHeight).toBeCloseTo(sampled.ellipsoidHeightM, 2);
    } finally {
      surface.destroy();
    }
    const missing: SceneTerrain = { ...ground, status: "partial", grid: { ...ground.grid!, elevationsM: [null, 105, 105, 130] } };
    expect(measuredGround(C, missing)).toBeNull();
  });

  it("creates metre-width pavement only when the source gives a width", () => {
    const flat: SceneTerrain = { ...ground, grid: { ...ground.grid!, elevationsM: [10, 10, 10, 10] } };
    const scene: WorldScene = {
      schema: "arxiviq.scene/2", origin, bbox: bounds, radiusM: 1000, fetchedAt: 1000,
      roads: [{ id: "street", nodeIds: [1, 2], coordinates: [[-98.0001, 29], [-97.9999, 29]], highway: "residential", oneway: "both", widthM: 4, widthSource: "osm-width", bridge: false, tunnel: false, level: null }],
      terrain: flat, buildings: [], complete: true, notes: [],
      source: { name: "OSM", publisher: "OpenStreetMap contributors", url: "https://www.openstreetmap.org/", license: "https://www.openstreetmap.org/copyright", observedAt: null },
    };
    const graph = buildDriveGraph(scene);
    const roads = sceneRoads(scene, graph);
    expect(roads).toHaveLength(1);
    const pavement = measuredRoads(C, flat, roads)!;
    try {
      const mesh = geometry(pavement);
      const edges = [0, 1].map((index) => C.Cartographic.fromCartesian(xyz(mesh, index)));
      const width = new C.EllipsoidGeodesic(edges[0], edges[1]).surfaceDistance;
      expect(width).toBeCloseTo(4, 5);
      expect(C.Cartographic.fromCartesian(xyz(mesh, 0)).height).toBeCloseTo(-19.8, 4);
    } finally {
      pavement.destroy();
    }
    expect(measuredRoads(C, flat, sceneRoads({ ...scene, roads: [{ ...scene.roads[0], widthM: null, widthSource: "unknown" }] }, graph))).toBeNull();
  });

  it("reconciles and destroys a collection with multiple width-unknown roads", () => {
    // Cesium's material type inference checks DOM media constructors.
    for (const name of ["HTMLCanvasElement", "HTMLImageElement", "ImageBitmap", "OffscreenCanvas"] as const) {
      if (!globalThis[name]) vi.stubGlobal(name, class {});
    }
    const scene: WorldScene = {
      schema: "arxiviq.scene/2", origin, bbox: bounds, radiusM: 1000, fetchedAt: 1000, terrain: ground,
      roads: [29, 29.0001].map((lat, i) => ({
        id: `street:${i}`, nodeIds: [i * 2 + 1, i * 2 + 2], coordinates: [[-98.0001, lat], [-97.9999, lat]],
        highway: "residential", oneway: "both", widthM: null, widthSource: "unknown", bridge: false, tunnel: false, level: null,
      })),
      buildings: [], complete: true, notes: [],
      source: { name: "OSM", publisher: "OpenStreetMap contributors", url: "https://www.openstreetmap.org/", license: "https://www.openstreetmap.org/copyright", observedAt: null },
    };
    const roads = sceneRoads(scene, buildDriveGraph(scene));
    const surfaces = new C.PrimitiveCollection();
    const centerlines = surfaces.add(new C.PolylineCollection());
    reconcileRoadCenterlines(C, centerlines, ground, roads);
    expect(centerlines.length).toBe(2);
    expect(centerlines.get(0).material).not.toBe(centerlines.get(1).material);
    reconcileRoadCenterlines(C, centerlines, ground, roads);
    expect(centerlines.length).toBe(2);
    surfaces.destroy();
    expect(centerlines.isDestroyed()).toBe(true);
  });
});
