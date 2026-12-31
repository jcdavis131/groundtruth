import { describe, expect, it } from "vitest";
import { civicLoadedBox } from "@/lib/layers/civicBox";
import type { FetchContext, FetchResult, LayerFeature, LayerId } from "@/lib/layers/types";
import { meshcoreFixtureLayer, meshtasticFixtureLayer } from "@/lib/layers/mesh";
import { worldQueryView } from "./project";
import { reconcileWorldLayer, type LayerPublication } from "./reconcile";
import { worldLayerInventory } from "./roles";

const region = { lon: -97.75, lat: 30.3, radiusM: 1000 };
const view = worldQueryView(region);
const now = Date.UTC(2026, 11, 6, 12);
const aircraftBox = civicLoadedBox("aircraft", [-98.4, 29.6, -97.0, 31.0], "aircraft");

function layer(id: LayerId) {
  return worldLayerInventory().find((candidate) => candidate.id === id)!;
}

function point(id: LayerId, lon = region.lon): LayerFeature {
  return {
    type: "Feature", geometry: { type: "Point", coordinates: [lon, region.lat, 0] },
    properties: { layer: id, id: "publisher-id", name: "Example", source: id === "aircraft" ? "adsb.lol" : "Open-Meteo", observedAt: now - 6000 },
  };
}

function answer(features: LayerFeature[], options: Partial<FetchResult> = {}): FetchResult {
  return {
    collection: { type: "FeatureCollection", features }, source: "adsb.lol", fetchedAt: now - 1000, viewKey: "near", fetchView: view,
    ...options,
  };
}

function publication(id: LayerId, result: FetchResult | undefined, options: Partial<LayerPublication> = {}): LayerPublication {
  return { id, result, generation: 1, enabled: true, historical: false, loading: false, error: false, placeholder: false, viewKey: "near", ...options };
}

describe("layer response reconciliation", () => {
  it("updates a stable aircraft position and removes it only after a current, comparable empty answer", () => {
    const first = reconcileWorldLayer(layer("aircraft"), publication("aircraft", answer([point("aircraft"), aircraftBox])), region, now).layer;
    expect(first).toMatchObject({ status: "loaded", source: "adsb.lol", coverage: { kind: "circle", complete: true } });
    expect(first.objects).toHaveLength(1);
    const moved = reconcileWorldLayer(first, publication("aircraft", answer([point("aircraft", -97.747), aircraftBox], { fetchedAt: now + 10_000 })), region, now + 11_000).layer;
    expect(moved.objects).toHaveLength(1);
    expect(moved.objects[0].id).toBe(first.objects[0].id);
    expect(moved.objects[0].geometry).not.toEqual(first.objects[0].geometry);
    const empty = reconcileWorldLayer(moved, publication("aircraft", answer([aircraftBox], { fetchedAt: now + 12_000 })), region, now + 13_000).layer;
    expect(empty).toMatchObject({ count: 0, objects: [], status: "empty" });
  });

  it("keeps earlier observations through incomplete, settling, placeholder and failed answers", () => {
    const first = reconcileWorldLayer(layer("aircraft"), publication("aircraft", answer([point("aircraft"), aircraftBox])), region, now).layer;
    const notAuthoritative: [FetchResult | undefined, Partial<LayerPublication>, string][] = [
      [answer([aircraftBox], { note: "record limit hit", fetchedAt: now }), {}, "partial"],
      [answer([aircraftBox], { settling: true, fetchedAt: now }), {}, "partial"],
      [answer([aircraftBox]), { placeholder: true, loading: true }, "stale"],
      [undefined, { error: true }, "error"],
    ];
    for (const [result, state, expected] of notAuthoritative) {
      const held = reconcileWorldLayer(first, publication("aircraft", result, state), region, now + 2000).layer;
      expect(held).toMatchObject({ status: expected, coverage: { complete: false } });
      expect(held.objects).toEqual([{ ...first.objects[0], stale: true }]);
    }
  });

  it("rejects placeholders with even the same coarse key and results with coverage outside the scene", () => {
    const elsewhere = answer([point("aircraft"), aircraftBox], { fetchView: { ...view, lon: -98.75 } });
    expect(reconcileWorldLayer(layer("aircraft"), publication("aircraft", elsewhere), region, now).layer)
      .toMatchObject({ status: "stale", count: null, objects: [], coverage: { kind: "unknown" } });
    const elsewhereBox = civicLoadedBox("schools", [-99, 30, -98, 31], "schools");
    const outside = answer([elsewhereBox], { source: "NCES EDGE" });
    expect(reconcileWorldLayer(layer("schools"), publication("schools", outside), region, now).layer)
      .toMatchObject({ status: "partial", objects: [], coverage: { complete: false } });
  });

  it("distinguishes disabled, history, missing replies and a fresh successful zero", () => {
    const fresh = answer([], { source: "USGS all_day", viewKey: "static" });
    const test = (change: Partial<LayerPublication>) => reconcileWorldLayer(
      layer("earthquakes"), publication("earthquakes", fresh, { viewKey: "static", ...change }), region, now,
    ).layer;
    expect(test({})).toMatchObject({ status: "empty", count: 0, coverage: { kind: "world", complete: true } });
    expect(test({ enabled: false })).toMatchObject({ status: "disabled", count: null, fetchedAt: null });
    expect(test({ historical: true })).toMatchObject({ status: "historical", count: null, fetchedAt: null });
    expect(test({ result: undefined, loading: true })).toMatchObject({ status: "loading", count: null, fetchedAt: null });
    expect(test({ result: undefined, error: true })).toMatchObject({ status: "error", count: null, fetchedAt: null });
    const gated = answer([], { source: "County and state parcel services", note: "descend below 2 km for lots" });
    expect(reconcileWorldLayer(layer("parcels"), publication("parcels", gated), region, now).layer)
      .toMatchObject({ status: "unavailable", count: null });
  });

  it.each([
    { id: "aircraft" as const, source: "adsb.lol", coverage: [aircraftBox], settling: true, status: "partial" },
    { id: "ships" as const, source: "AISStream", coverage: [], settling: false, status: "loaded" },
  ])("keeps fresh $id positions before held stale records when the layer reaches capacity", ({ id, source, coverage, settling, status }) => {
    const actor = (recordId: string, lon: number) => {
      const f = point(id, lon);
      return { ...f, properties: { ...f.properties, source, id: recordId } };
    };
    const points = Array.from({ length: 64 }, (_, i) => actor(`first:${i}`, region.lon + i * 0.00001));
    const first = reconcileWorldLayer(layer(id), publication(id, answer([...points, ...coverage], { source })), region, now).layer;
    expect(first.objects).toHaveLength(64);
    expect(first.objectsTruncated).toBe(false);

    const moved = actor("first:0", region.lon + 0.0001);
    const arrived = actor("new:0", region.lon + 0.0002);
    const next = publication(id, answer([moved, arrived, ...coverage], { source, settling, fetchedAt: now }));
    const fresh = reconcileWorldLayer(layer(id), next, region, now).layer.objects;
    const updates = reconcileWorldLayer(first, next, region, now).layer;

    expect(updates).toMatchObject({ status, objectsTruncated: true });
    expect(updates.objects).toHaveLength(64);
    expect(fresh[0].id).toBe(first.objects[0].id);
    expect(fresh[0].geometry).not.toEqual(first.objects[0].geometry);
    expect(first.objects.some((object) => object.id === fresh[1].id)).toBe(false);
    expect(updates.objects.slice(0, 2)).toEqual(fresh);
    expect(updates.objects.slice(2)).toEqual(first.objects.slice(1, 63).map((object) => ({ ...object, stale: true })));
  });
});

describe("layer-specific world descriptors", () => {
  it("uses the nearest fresh weather sample and preserves unknown numeric values", () => {
    const far = point("weather", region.lon + 0.3);
    far.properties = { ...far.properties, kind: "rain", speed: 24, extra: { tempC: 31 } };
    const close = point("weather", region.lon + 0.02);
    close.properties = { ...close.properties, kind: "fog", extra: { tempC: 12 }, observedAt: now - 9000 };
    const data = answer([far, close], { source: "Open-Meteo" });
    const present = reconcileWorldLayer(layer("weather"), publication("weather", data), region, now);
    expect(present.weather).toMatchObject({
      kind: "fog", source: "Open-Meteo", observedAt: now - 9000, fetchedAt: now - 1000, temperatureC: 12,
      windSpeedMps: null, windToDeg: null,
    });
    expect(present.weather?.distanceM).toBeGreaterThan(region.radiusM);
    expect(present.layer.objects).toEqual([]);
    const old = { ...close, properties: { ...close.properties, observedAt: now - 3600_000 } };
    const stale = reconcileWorldLayer(layer("weather"), publication("weather", answer([old], { source: "Open-Meteo" })), region, now);
    expect(stale.weather).toBeNull();
    expect(reconcileWorldLayer(present.layer, publication("weather", data, { placeholder: true }), region, now).weather).toBeNull();
  });

  it("keeps only typed raster metadata and labels tile failures separately", () => {
    const image = answer([], { source: "Esri World Imagery Wayback", viewKey: "static", meta: {
      picture: true, count: 0, waybackDate: "2026-11-01", url: "https://tiles.example/a?api_key=fixture-secret",
    } });
    const fresh = reconcileWorldLayer(layer("wayback"), publication("wayback", image, { viewKey: "static" }), region, now).layer;
    expect(fresh).toMatchObject({ status: "loaded", count: null, objects: [], surface: { kind: "raster", releaseDate: "2026-11-01" } });
    expect(JSON.stringify(fresh)).not.toMatch(/api_key|fixture-secret/);
    expect(reconcileWorldLayer(fresh, publication("wayback", image, { viewKey: "static", tileError: true }), region, now).layer)
      .toMatchObject({ status: "error", surface: { tileHealth: "error" } });
  });

  it("reports the flow grid with a bounded sample window, its source time, and missing cells", () => {
    const nlat = 35, nlon = 72;
    const u = Array<number | null>(nlat * nlon).fill(null);
    const v = Array<number | null>(nlat * nlon).fill(null);
    u[23 * nlon + 16] = 1.5;
    v[23 * nlon + 16] = -2;
    const payload = answer([], { source: "Open-Meteo (GFS 10 m wind)", viewKey: "static", meta: { count: 1, grid: {
      source: "Open-Meteo (GFS 10 m wind)", asof: "2026-12-06T11:00:00Z", grid: { lat0: -85, lon0: -180, dlat: 5, dlon: 5, nlat, nlon },
      u, v, secret: "fixture-key",
    } } });
    const fresh = reconcileWorldLayer(layer("windflow"), publication("windflow", payload, { viewKey: "static" }), region, now).layer;
    expect(fresh.status).toBe("loaded");
    expect(fresh.flow?.cells).toHaveLength(9);
    expect(fresh.flow?.cells).toContainEqual(expect.objectContaining({ eastMps: 1.5, northMps: -2 }));
    expect(fresh.flow?.cells).toContainEqual(expect.objectContaining({ eastMps: null, northMps: null }));
    expect(fresh.flow?.observedAt).toBe(now - 3_600_000);
    expect(JSON.stringify(fresh)).not.toContain("fixture-key");
  });

  it("keeps both simulated mesh fixtures excluded, never error-held, active, disabled or empty", async () => {
    const ctx = { keys: {}, view: { lon: 0, lat: 0, height: 1, heading: 0, pitch: 0 }, now: 0, options: {} } as FetchContext;
    for (const fixture of [meshtasticFixtureLayer, meshcoreFixtureLayer]) {
      const frame = layer(fixture.id);
      expect(frame).toMatchObject({
        status: "excluded", count: null, objects: [],
        note: "Simulated fixture is excluded from public observations.",
      });
      expect(frame.label).toContain("SIMULATED");
      const result = await fixture.fetch(ctx);
      expect(result.fetchedAt).toBe(0);
      // Live-world active with the real fixture answer: no false timestamp error.
      expect(reconcileWorldLayer(frame, publication(fixture.id, result), region, now).layer)
        .toMatchObject({ status: "excluded", count: null, objects: [], fetchedAt: null });
      // Disabled in the globe: still excluded, not disabled or error.
      expect(reconcileWorldLayer(frame, publication(fixture.id, result, { enabled: false }), region, now).layer)
        .toMatchObject({ status: "excluded", count: null, objects: [] });
      // Empty answer: still excluded, not empty or error.
      const empty = answer([], { source: result.source, fetchedAt: 0, note: result.note });
      expect(reconcileWorldLayer(frame, publication(fixture.id, empty), region, now).layer)
        .toMatchObject({ status: "excluded", count: null, objects: [] });
    }
  });
});
