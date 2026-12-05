import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FetchResult, LayerFeature } from "@/lib/layers/types";
import { refineWater } from "@/lib/layers/water";
import { worldQueryView } from "./project";
import type { LayerPublication } from "./reconcile";
import type { WorldScene } from "./scene";
import { readLiveWorldWeather, useWorldModel } from "./store";

const sceneRegion = { lon: -97.75, lat: 30.3, radiusM: 1000 };
const now = Date.UTC(2026, 11, 6, 12);
const get = useWorldModel.getState;

function publish(id: LayerPublication["id"], result: FetchResult, change: Partial<LayerPublication> = {}) {
  get().publishLayer({
    id, generation: get().generation, enabled: true, historical: false, placeholder: false, loading: false, error: false,
    viewKey: result.viewKey ?? "near", result, ...change,
  });
}

function scene(): WorldScene {
  return {
    schema: "arxiviq.scene/1", origin: { lon: sceneRegion.lon, lat: sceneRegion.lat }, radiusM: sceneRegion.radiusM,
    bbox: worldQueryView(sceneRegion).bbox!, fetchedAt: now,
    source: { name: "OpenStreetMap", publisher: "OpenStreetMap contributors", url: "https://www.openstreetmap.org/copyright", license: "ODbL", observedAt: null },
    roads: [{ id: "way:7", nodeIds: [1, 2], coordinates: [[-97.75, 30.3], [-97.747, 30.301]], highway: "residential", oneway: "both", bridge: false, level: null }],
    buildings: [], complete: false, notes: [],
  };
}

function weather(kind: string, speed: number): FetchResult {
  return {
    collection: { type: "FeatureCollection", features: [{
      type: "Feature", geometry: { type: "Point", coordinates: [sceneRegion.lon, sceneRegion.lat, 0] },
      properties: {
        id: "wx:30.30,-97.75", name: "17°C", layer: "weather", source: "Open-Meteo", kind,
        speed, heading: 130, observedAt: Date.now() - 2500, extra: { tempC: 17, windMs: speed, windDirTo: 130 },
      },
    }] }, source: "Open-Meteo", fetchedAt: Date.now(), viewKey: "near", fetchView: worldQueryView(sceneRegion),
  };
}

describe("live world exchange store", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(now); get().stop(); get().start(sceneRegion); });
  afterEach(() => { get().stop(); vi.useRealTimers(); });

  it("updates environment independently of the sourced scene and exposes a versioned JSON frame", () => {
    const base = scene();
    get().setScene(base);
    const revision = get().frame!.revision;
    publish("weather", weather("clear", 5));
    const first = get().frame!;
    expect(first).toMatchObject({ schema: "arxiviq.live-world/1", projection: { nativeAxes: "east/up/-north" } });
    expect(first.revision).toBeGreaterThan(revision);
    expect(first.environment.weather).toMatchObject({ kind: "clear", windSpeedMps: 5, observedAt: now - 2500 });
    vi.advanceTimersByTime(60_000);
    publish("weather", weather("rain", 18));
    const second = get().frame!;
    expect(second.scene).toBe(base);
    expect(second.revision).toBeGreaterThan(first.revision);
    expect(second.environment.weather).toMatchObject({ kind: "rain", windSpeedMps: 18, fetchedAt: now + 60_000 });
    expect(JSON.parse(JSON.stringify(second))).toEqual(second);
    publish("weather", weather("rain", 18), { error: true });
    expect(get().frame?.environment.weather).toBeNull();
  });

  it("publishes the production water refiner's response before projecting objects", () => {
    const river: LayerFeature = {
      type: "Feature", geometry: { type: "LineString", coordinates: [[-97.754, 30.3], [-97.746, 30.3]] },
      properties: { id: "river-15", name: "River", kind: "river", layer: "water", source: "Natural Earth" },
    };
    const data: FetchResult = {
      collection: { type: "FeatureCollection", features: [river] }, source: "Natural Earth",
      fetchedAt: now, viewKey: "near", fetchView: worldQueryView(sceneRegion),
    };
    const refined = (hydro: boolean) => refineWater(data, { layersOn: { hydro }, answering: { hydro }, holds: () => false });
    publish("water", refined(true));
    expect(get().frame?.layers.find(({ id }) => id === "water")?.objects).toEqual([]);
    publish("water", refined(false));
    expect(get().frame?.layers.find(({ id }) => id === "water")?.objects).toHaveLength(1);
  });

  it("ignores old generations, rejects misplaced scene geometry, and increments revisions across worlds", () => {
    const gen = get().generation;
    const lastRevision = get().frame!.revision;
    get().start({ ...sceneRegion, lon: -100 });
    const another = get().frame;
    get().setScene(scene());
    publish("weather", weather("storm", 70), { generation: gen });
    expect(get().frame).toBe(another);
    expect(another!.revision).toBeGreaterThan(lastRevision);
    expect(another?.scene).toBeNull();
    expect(another?.environment.weather).toBeNull();
    get().stop();
    expect(get()).toMatchObject({ active: false, frame: null, region: null });
  });

  it("expires a held weather value at consumption time without additional network work", () => {
    publish("weather", weather("rain", 14));
    expect(readLiveWorldWeather(now + 10 * 60_000)?.kind).toBe("rain");
    expect(readLiveWorldWeather(now + 20 * 60_000 + 1)).toBeNull();
    expect(get().frame?.environment.weather?.kind).toBe("rain");
  });
});
