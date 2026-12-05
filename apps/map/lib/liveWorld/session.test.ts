import { afterEach, describe, expect, it } from "vitest";
import type { SceneTerrain, WorldScene } from "./scene";
import { liveVehicleHeight, useLiveWorldSession } from "./session";
import { useWorldModel } from "./store";
import { sampleTerrain, unavailableTerrain } from "./terrain";

const origin = { lon: -98, lat: 29, radiusM: 1000 };
const bbox: WorldScene["bbox"] = [-98.011, 28.99, -97.989, 29.01];
const terrain: SceneTerrain = {
  ...unavailableTerrain({ origin, radiusM: 1000 }, 1000, "Fixture"), status: "ready", fetchedAt: 1000,
  grid: { width: 2, height: 2, bbox, elevationsM: [30, 30, 30, 30] },
  geoid: { model: "GEOID18", offsetsM: [-20, -20, -20, -20], errorM: 0.03, fetchedAt: 1000, sourceUrl: "https://www.ngs.noaa.gov/web_services/geoid.shtml" },
};
const scene: WorldScene = {
  schema: "arxiviq.scene/2", origin, radiusM: 1000, bbox, terrain, fetchedAt: 1000,
  source: { name: "OSM", publisher: "OpenStreetMap contributors", url: "https://www.openstreetmap.org/", license: "https://www.openstreetmap.org/copyright", observedAt: null },
  roads: [{ id: "one", nodeIds: [1, 2], coordinates: [[-98.002, 29], [-97.998, 29]], highway: "residential", oneway: "forward", bridge: false, tunnel: false, level: null, widthM: null, widthSource: "unknown" }],
  buildings: [], complete: false, notes: [],
};

describe("live driving session", () => {
  afterEach(() => useLiveWorldSession.getState().close());

  function open() {
    useLiveWorldSession.getState().begin(origin, false);
    useLiveWorldSession.getState().acceptScene(scene);
    return useLiveWorldSession.getState;
  }

  it("keeps geographic position and progress during an ordinary source refresh", () => {
    const current = open();
    current().hold("throttle", "test", true);
    current().advance(0.1, null);
    const { pose, drive } = current();
    current().markRequested();
    current().acceptScene({ ...scene, fetchedAt: 2000 });
    expect(current().pose).toEqual(pose);
    expect(current().drive).toBe(drive);
    expect(useWorldModel.getState().frame?.scene?.fetchedAt).toBe(2000);
    current().advance(0.1, { kind: "rain", windSpeedMps: null, windToDeg: null });
    expect(current().drive!.distanceM).toBeGreaterThan(drive!.distanceM);
  });

  it("does not change the frame or driving state for an older or mismatched scene", () => {
    const current = open();
    current().hold("throttle", "test", true);
    current().advance(0.1, null);
    const newer = { ...scene, fetchedAt: 2000 };
    expect(current().acceptScene(newer)).toBe(true);
    const before = current();
    const model = useWorldModel.getState().frame;
    expect(before.scene).toBe(newer);
    expect(before.drive?.distanceM).toBeGreaterThan(0);
    for (const rejected of [
      { ...scene, roads: [] },
      { ...newer, fetchedAt: 3000, roads: [], origin: { lon: 1, lat: 1 } },
      { ...newer, fetchedAt: 3000, roads: [], schema: "wrong" as WorldScene["schema"] },
    ]) {
      expect(current().acceptScene(rejected)).toBe(false);
      expect(current()).toBe(before);
      expect(useWorldModel.getState().frame).toBe(model);
    }
  });

  it("keeps both consumers unchanged when preparing malformed geometry fails", () => {
    const current = open();
    const before = current();
    const frame = useWorldModel.getState().frame;
    const malformed = { ...scene, fetchedAt: 2000, roads: [null] } as unknown as WorldScene;
    expect(() => current().acceptScene(malformed)).toThrow();
    expect(current()).toBe(before);
    expect(useWorldModel.getState().frame).toBe(frame);
  });

  it("freezes on pause and clears simultaneous keyboard and touch input", () => {
    const current = open();
    current().hold("throttle", "keyboard", true);
    current().hold("throttle", "touch", true);
    current().hold("throttle", "touch", false);
    expect(current().pending.throttle).toEqual(["keyboard"]);
    current().advance(0.1, null);
    const before = current().drive!;
    current().setPaused(true);
    current().advance(10, null);
    expect(current().pending.throttle).toEqual([]);
    expect(current().drive).toMatchObject({ distanceM: before.distanceM, seconds: before.seconds });
  });

  it("keeps stale geography on request failure and pauses without teleporting when a road disappears", () => {
    const current = open();
    const { pose, drive } = current();
    current().markFailed("unavailable");
    expect(current()).toMatchObject({ scene, request: "stale", drive });
    current().acceptScene({ ...scene, roads: [], fetchedAt: 2000 });
    expect(current()).toMatchObject({ pose, roadLost: true, paused: true, drive });
    current().setPaused(false);
    expect(current().paused).toBe(true);
    current().close();
    expect(current()).toMatchObject({ open: false, drive: null, scene: null });
    expect(useWorldModel.getState().active).toBe(false);
  });

  it("updates ground height with stable progress and recovers the same route after a coverage gap", () => {
    const current = useLiveWorldSession.getState;
    current().begin(origin, true);
    expect(current().acceptScene(scene)).toBe(true);
    current().hold("throttle", "test", true);
    current().advance(0.1, null);
    const { drive, graph } = current();
    expect(current().pose?.ellipsoidHeightM).toBe(10);

    current().acceptScene({ ...scene, terrain: { ...terrain, status: "stale", checkedAt: 2000 } });
    expect(current().graph).toBe(graph);
    const updated: WorldScene = {
      ...scene,
      terrain: { ...terrain, checkedAt: 3000, grid: { ...terrain.grid!, elevationsM: [36, 36, 36, 36] } },
    };
    current().acceptScene(updated);
    expect(current().drive).toBe(drive);
    expect(current().pose?.ellipsoidHeightM).toBe(16);

    current().acceptScene({ ...scene, terrain: unavailableTerrain(scene, 4000, "Lost coverage") });
    expect(current()).toMatchObject({ drive, paused: true, roadLost: true });
    expect(current().graph?.edges.size).toBe(0);
    current().acceptScene(updated);
    expect(current()).toMatchObject({ drive, paused: true, roadLost: false });
    expect(current().pose?.ellipsoidHeightM).toBe(16);
  });

  it("exports legacy roads and discards driving input until measured ground is available", () => {
    const current = useLiveWorldSession.getState;
    const legacy: WorldScene = { ...scene, schema: "arxiviq.scene/1", terrain: undefined };
    current().begin(origin, true);
    expect(current().acceptScene(legacy)).toBe(true);
    current().hold("throttle", "key:KeyW", true);
    current().advance(0.1, null);
    expect(useWorldModel.getState().frame?.scene).toBe(legacy);
    expect(current()).toMatchObject({ drive: null, pose: null, pending: { throttle: [] } });

    expect(current().acceptScene(scene)).toBe(true);
    current().advance(0.1, null);
    expect(current().drive?.distanceM).toBe(0);
    current().hold("throttle", "key:KeyW", true);
    current().advance(0.1, null);
    expect(current().drive?.distanceM).toBeGreaterThan(0);
  });

  it("hides a retained car when its known sample row has no terrain faces", () => {
    const current = open();
    const pose = current().pose!;
    expect(liveVehicleHeight(current())).toBe(10);
    const rowOnly: SceneTerrain = {
      ...terrain, status: "partial", checkedAt: 2000,
      grid: { ...terrain.grid!, height: 3, elevationsM: [null, null, 30, 30, null, null] },
    };
    expect(sampleTerrain(rowOnly, pose.lon, pose.lat)?.ellipsoidHeightM).toBe(10);
    expect(current().acceptScene({ ...scene, terrain: rowOnly })).toBe(true);
    expect(current().roadLost).toBe(true);
    expect(current().pose).toBe(pose);
    expect(liveVehicleHeight(current())).toBeNull();

    expect(current().acceptScene(scene)).toBe(true);
    expect(liveVehicleHeight(current())).toBe(10);
  });
});
