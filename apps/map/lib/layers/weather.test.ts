import { afterEach, describe, expect, it, vi } from "vitest";
import type { WeatherPoint } from "@/app/api/weather/route";
import type { FetchContext } from "./types";
import { weatherLayer } from "./weather";

const observationAt = "2026-12-05T15:45:00.000Z";
const ctx: FetchContext = {
  keys: {}, now: Date.parse("2026-12-05T15:55:54Z"), options: {},
  view: { lat: 38.28, lon: -85.76, height: 1000, heading: 0, pitch: -90 },
};
const station: WeatherPoint = {
  lat: 38.23, lon: -85.67, time: observationAt, source: "NOAA National Weather Service", station: "KLOU", conditions: "Cloudy",
  tempC: 16, feelsLikeC: null, humidityPct: 100, precipMm: null, weatherCode: null, cloudCoverPct: null, windMs: 1.54, windDirDeg: 220,
};

function answer(source: string, points: WeatherPoint[]) {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ source, data: { count: points.length, points } })));
}

afterEach(() => vi.unstubAllGlobals());

describe("weather layer", () => {
  it("preserves the fallback station point, publisher, UTC time and typed wind", async () => {
    answer("nws-api", [station]);
    const layer = await weatherLayer.fetch(ctx);
    expect(layer).toMatchObject({
      source: "NOAA National Weather Service", meta: { count: 1, partial: true },
      collection: { features: [{ geometry: { type: "Point", coordinates: [-85.67, 38.23, 0] }, properties: {
        id: "wx:nws:KLOU", source: "NOAA National Weather Service", kind: "overcast",
        heading: 40, speed: 1.54, observedAt: Date.parse(observationAt),
        details: { conditions: "Cloudy", station: "KLOU", observed: observationAt, precipitation: null, "cloud cover": null },
      } }] },
    });
  });

  it("keeps missing station conditions unknown and omits an ambiguous timestamp", async () => {
    answer("nws-api", [{ ...station, conditions: null, time: "2026-12-05T09:45", windMs: null, windDirDeg: null }]);
    const { collection } = await weatherLayer.fetch(ctx);
    const feature = collection.features[0];
    expect(feature.properties).toMatchObject({ source: station.source, kind: "unknown", details: { observed: null, conditions: "unknown", wind: null } });
    expect(feature.properties.observedAt).toBeUndefined();
    expect(feature.properties.speed).toBeUndefined();
  });

  it("keeps Open-Meteo's grid-point identity and published WMO weather", async () => {
    answer("open-meteo", [{ ...station, source: undefined, station: undefined, conditions: undefined, weatherCode: 61 }]);
    const layer = await weatherLayer.fetch(ctx);
    expect(layer).toMatchObject({
      source: "Open-Meteo", meta: { count: 1 },
      collection: { features: [{ properties: {
        id: "wx:38.23,-85.67", source: "Open-Meteo", kind: "rain", observedAt: Date.parse(observationAt),
      } }] },
    });
    expect(layer.meta).not.toHaveProperty("partial");
  });
});
