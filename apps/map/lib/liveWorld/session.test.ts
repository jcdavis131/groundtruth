import { afterEach, describe, expect, it } from "vitest";
import type { WorldScene } from "./scene";
import { useLiveWorldSession } from "./session";
import { useWorldModel } from "./store";

const origin = { lon: 0, lat: 0, radiusM: 1000 };
const scene: WorldScene = {
  schema: "arxiviq.scene/1", origin, radiusM: 1000, bbox: [-0.01, -0.01, 0.01, 0.01], fetchedAt: 1000,
  source: { name: "OSM", publisher: "OpenStreetMap contributors", url: "https://www.openstreetmap.org/", license: "https://www.openstreetmap.org/copyright", observedAt: null },
  roads: [{ id: "one", nodeIds: [1, 2], coordinates: [[-0.002, 0], [0.002, 0]], highway: "residential", oneway: "forward", bridge: false, level: null }],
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
});
