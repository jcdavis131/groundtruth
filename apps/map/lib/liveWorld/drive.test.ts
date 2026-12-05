import { describe, expect, it } from "vitest";
import { buildDriveGraph, driveHandling, drivePose, retainDrive, spawnDrive, stepDrive, type DriveInput, type DriveState } from "./drive";
import type { SceneRoad, SceneTerrain, WorldScene } from "./scene";
import { unavailableTerrain } from "./terrain";

const driveInput: DriveInput = { throttle: true, reverse: false, brake: false };
const reverseInput: DriveInput = { throttle: false, reverse: true, brake: false };

function road(id: string, nodeIds: number[], coordinates: SceneRoad["coordinates"], oneway: SceneRoad["oneway"] = "both", bridge = false): SceneRoad {
  return { id, nodeIds, coordinates, oneway, bridge, level: bridge ? 1 : null, highway: "residential" };
}

function scene(...roads: SceneRoad[]): WorldScene {
  return { schema: "arxiviq.scene/1", origin: { lon: 0, lat: 0 }, radiusM: 1000, bbox: [-0.01, -0.01, 0.01, 0.01], fetchedAt: 1000, source: { name: "OSM", publisher: "OpenStreetMap contributors", url: "https://www.openstreetmap.org/", license: "https://www.openstreetmap.org/copyright", observedAt: null }, roads, buildings: [], complete: false, notes: [] };
}

const eastward = road("main", [11, 12], [[-0.0001, 0], [0.0001, 0]], "forward");

describe("sourced drive graph", () => {
  it("uses shared source nodes and never joins crossings or coincident unmatched nodes", () => {
    const graph = buildDriveGraph(scene(
      eastward,
      road("bridge", [20, 21], [[0, -0.0002], [0, 0.0002]], "both", true),
      road("surface", [31, 32], [[0.0001, 0], [0.0002, 0]], "forward"),
      road("connected", [12, 40], [[0.0001, 0], [0.0001, 0.0002]], "forward"),
    ));
    expect(graph.edges.size).toBe(5);
    expect(graph.outgoing.get("osm-node:12")?.map((edge) => edge.roadId)).toEqual(["connected"]);
    expect(graph.outgoing.get("osm-node:31")?.map((edge) => edge.roadId)).toEqual(["surface"]);
    expect([...graph.edges.values()].filter((edge) => edge.bridge)).toHaveLength(2);
  });

  it("preserves reverse-way direction and clips outside nodes to disconnected rim endpoints", () => {
    const graph = buildDriveGraph(scene(road("rev", [1, 2], [[-0.03, 0], [0.03, 0]], "reverse")));
    const [edge] = [...graph.edges.values()];
    expect(graph.edges.size).toBe(1);
    expect(edge.from.east).toBeCloseTo(1000, 5);
    expect(edge.to.east).toBeCloseTo(-1000, 5);
    expect(edge.headingDeg).toBeCloseTo(270);
    expect(edge.from.key).not.toBe("osm-node:2");
    expect(graph.outgoing.get(edge.to.key)).toBeUndefined();
  });

  it("chooses a stable start regardless of road response order", () => {
    const another = road("branch", [12, 14], [[0.0001, 0], [0.0001, -0.0004]]);
    expect(spawnDrive(buildDriveGraph(scene(eastward, another)))).toEqual(spawnDrive(buildDriveGraph(scene(another, eastward))));
    expect(spawnDrive(buildDriveGraph(scene()))).toBeNull();
  });

  it("drives only measured surface segments and derives negative ellipsoid height and grade from the grid", () => {
    const surface = road("surface", [1, 2], [[-0.004, 0.001], [-0.001, 0.001]], "forward");
    const measured = scene(
      surface,
      { ...surface, id: "bridge", bridge: true },
      { ...surface, id: "tunnel", tunnel: true },
      { ...surface, id: "stacked", level: 2 },
      road("no-elevation", [3, 4], [[0.003, -0.001], [0.006, -0.001]], "forward"),
    );
    const terrain: SceneTerrain = {
      ...unavailableTerrain(measured, 1000, "Fixture"), status: "partial", fetchedAt: 1000,
      grid: { width: 3, height: 3, bbox: measured.bbox, elevationsM: [10, 20, 30, 10, 20, 30, 10, 20, null] },
      geoid: { model: "GEOID18", offsetsM: [-33, -33, -33, -33], errorM: 0.03, fetchedAt: 1000, sourceUrl: "https://www.ngs.noaa.gov/web_services/geoid.shtml" },
    };
    const graph = buildDriveGraph({ ...measured, schema: "arxiviq.scene/2", terrain });
    expect([...graph.edges.values()].map((edge) => edge.roadId)).toEqual(["surface"]);
    const pose = drivePose(graph, spawnDrive(graph)!);
    expect(pose?.ellipsoidHeightM).toBeCloseTo(-14.15);
    expect(pose?.pitchDeg).toBeGreaterThan(0.4);
    expect(buildDriveGraph({ ...measured, schema: "arxiviq.scene/2" }).edges.size).toBe(0);
  });

  it("withholds a road on a known sample row until it adjoins a rendered terrain face", () => {
    const row = road("row", [1, 2], [[-0.004, 0], [-0.001, 0]], "forward");
    const measured: WorldScene = { ...scene(row), schema: "arxiviq.scene/2" };
    const terrain: SceneTerrain = {
      ...unavailableTerrain(measured, 1000, "Fixture"), status: "partial", fetchedAt: 1000,
      grid: { width: 3, height: 3, bbox: measured.bbox, elevationsM: [null, null, null, 10, 20, 30, null, null, null] },
      geoid: { model: "GEOID18", offsetsM: [-33, -33, -33, -33], errorM: 0.03, fetchedAt: 1000, sourceUrl: "https://www.ngs.noaa.gov/web_services/geoid.shtml" },
    };
    expect(buildDriveGraph({ ...measured, terrain }).edges.size).toBe(0);
    const withFace: SceneTerrain = { ...terrain, grid: { ...terrain.grid!, elevationsM: [10, 20, 30, 10, 20, 30, null, null, null] } };
    expect(buildDriveGraph({ ...measured, terrain: withFace }).edges.size).toBe(1);
  });
});

describe("driving and weather", () => {
  it("takes a queued turn, then stops at the next dead end", () => {
    const left = road("left", [12, 13], [[0.0001, 0], [0.0001, 0.0001]], "forward");
    const right = road("right", [12, 14], [[0.0001, 0], [0.0001, -0.0001]], "forward");
    const graph = buildDriveGraph(scene(eastward, left, right));
    const start = spawnDrive(graph)!;
    let state: DriveState = { ...start, offsetM: graph.edges.get(start.edgeKey)!.lengthM - 0.1, speedMps: 6 };
    state = stepDrive(graph, state, { ...driveInput, turn: "left" }, 0.1, null);
    expect(graph.edges.get(state.edgeKey)?.roadId).toBe("left");
    expect(state.turn).toBeNull();
    for (let i = 0; i < 40; i++) state = stepDrive(graph, state, driveInput, 0.1, null);
    expect(state.blocked).toBe(true);
    expect(state.speedMps).toBe(0);
    expect(drivePose(graph, state)?.lat).toBeCloseTo(0.0001, 9);
  });

  it("backs up on a two-way segment while retaining its outward facing heading", () => {
    const graph = buildDriveGraph(scene({ ...eastward, oneway: "both" }));
    const start = spawnDrive(graph)!;
    const before = drivePose(graph, start)!;
    const after = stepDrive(graph, start, reverseInput, 0.1, null);
    expect(after.reversing).toBe(true);
    expect(after.distanceM).toBeGreaterThan(0);
    expect(drivePose(graph, after)?.headingDeg).toBe(before.headingDeg);
  });

  it("does not move against a one-way segment", () => {
    const graph = buildDriveGraph(scene(eastward));
    const start = spawnDrive(graph)!;
    expect(stepDrive(graph, start, reverseInput, 0.1, null)).toMatchObject({ edgeKey: start.edgeKey, offsetM: start.offsetM, speedMps: 0, blocked: true });
  });

  it("uses observed rain and wind in the same step and caps delayed frames", () => {
    const graph = buildDriveGraph(scene(eastward));
    const start = spawnDrive(graph)!;
    const clear = stepDrive(graph, start, driveInput, 0.1, null);
    const rain = stepDrive(graph, start, driveInput, 0.1, { kind: "rain", windSpeedMps: 12, windToDeg: 270 });
    expect(rain.speedMps).toBeLessThan(clear.speedMps);
    expect(rain.distanceM).toBeLessThan(clear.distanceM);
    expect(driveHandling({ kind: "clear", windSpeedMps: 12, windToDeg: 270 }, 90).cruiseMps).toBeLessThan(driveHandling(null, 90).cruiseMps);
    expect(stepDrive(graph, start, driveInput, 90, null)).toEqual(clear);
    expect(stepDrive(graph, start, driveInput, NaN, null)).toBe(start);
  });

  it("retains progress on a compatible topology and lets the session detect a removed road", () => {
    const original = buildDriveGraph(scene(eastward));
    const update = buildDriveGraph(scene({ ...eastward, coordinates: [[-0.0002, 0], [0.0002, 0]] }));
    const state = { ...spawnDrive(original)!, distanceM: 900, seconds: 42 };
    expect(retainDrive(state, original, update)).toMatchObject({ edgeKey: state.edgeKey, distanceM: 900, seconds: 42 });
    expect(retainDrive(state, original, buildDriveGraph(scene()))).toBeNull();
  });
});
