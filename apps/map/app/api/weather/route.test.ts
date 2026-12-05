import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

let GET: typeof import("./route").GET;
beforeEach(async () => {
  vi.resetModules();
  ({ GET } = await import("./route"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const LOUISVILLE = "http://localhost/api/weather?lats=38.28&lons=-85.76";
const STATIONS = "https://api.weather.gov/gridpoints/LMK/49,79/stations";
const NWS = "https://api.weather.gov";
const CHECKED = Date.parse("2026-12-05T15:55:54Z");
const quota = () => Response.json({ reason: "Daily API request limit exceeded. Please try again tomorrow." }, { status: 429 });
const request = () => new NextRequest(LOUISVILLE);
const openMeteo = (time: string) => Response.json({ latitude: 38.28, longitude: -85.76,
  current: { time: Date.parse(time) / 1000, temperature_2m: 16 } });

function observation(station: string, lon: number, lat: number, timestamp: string) {
  return {
    type: "Feature", geometry: { type: "Point", coordinates: [lon, lat] },
    properties: {
      station: `${NWS}/stations/${station}`, timestamp, textDescription: "Cloudy",
      temperature: { unitCode: "wmoUnit:degC", value: 16 },
      windSpeed: { unitCode: "wmoUnit:km_h-1", value: 5.544 },
      windDirection: { unitCode: "wmoUnit:degree_(angle)", value: 220 },
      relativeHumidity: { unitCode: "wmoUnit:percent", value: 100 },
      precipitationLastHour: { unitCode: "wmoUnit:mm", value: 1.8 },
      heatIndex: { unitCode: "unsupported", value: 88 },
      windChill: { unitCode: "wmoUnit:degC", value: null },
      cloudLayers: [{ amount: "OVC" }],
    },
  };
}

function freshNws(input: string) {
  if (input === `${NWS}/points/38.2800,-85.7600`) return Response.json({ properties: { observationStations: STATIONS } });
  if (input === `${STATIONS}?limit=3`) return Response.json({ features: [{ properties: { stationIdentifier: "KLOU" } }] });
  if (input === `${NWS}/stations/KLOU/observations/latest`) return Response.json(observation("KLOU", -85.67, 38.23, "2026-12-05T15:45:00Z"));
  throw new Error(`unexpected request ${input}`);
}

describe("/api/weather", () => {
  it("requests absolute observation times and relays them independently of the browser's timezone", async () => {
    // Open-Meteo current data at 38.28,-85.76 on 2026-12-05.
    const loaded = { latitude: 38.28746, longitude: -85.75417, timezone: "GMT", utc_offset_seconds: 0, current: {
      time: 1796484600, interval: 900, temperature_2m: 17, weather_code: 3, wind_speed_10m: 2.3, wind_direction_10m: 222,
    } };
    const fetch = vi.fn().mockResolvedValue(Response.json(loaded));
    vi.stubGlobal("fetch", fetch);
    const response = await GET(new NextRequest(LOUISVILLE));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { count: 1, points: [{
      lat: 38.28746, lon: -85.75417, time: "2026-12-05T15:30:00.000Z", tempC: 17, weatherCode: 3, windMs: 2.3, windDirDeg: 222,
    }] } });
    const params = new URL(String(fetch.mock.calls[0][0])).searchParams;
    expect(params.get("timezone")).toBe("GMT");
    expect(params.get("timeformat")).toBe("unixtime");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("leaves missing or malformed publisher times empty while relaying other measurements", async () => {
    const current = [{ temperature_2m: 3 }, { temperature_2m: 4, time: 9e14 }, { temperature_2m: 5, time: "2026-12-05T10:30" }];
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(current.map((sample, index) => ({
      latitude: 38.1 + index * 0.1, longitude: -86, current: sample,
    })))));
    const response = await GET(new NextRequest("http://localhost/api/weather?lats=38.1,38.2,38.3&lons=-86,-86,-86"));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { count: 3, points: [
      { time: null, tempC: 3 }, { time: null, tempC: 4 }, { time: null, tempC: 5 },
    ] } });
  });

  it("serves the nearest fresh NOAA station after a primary quota refusal without duplicating it across the grid", async () => {
    vi.spyOn(Date, "now").mockReturnValue(CHECKED);
    const fetch = vi.fn(async (input: string) => {
      const url = new URL(input);
      if (url.host === "api.open-meteo.com") return quota();
      if (url.pathname === "/points/38.2800,-85.7600") return Response.json({ properties: { observationStations: STATIONS } });
      if (url.href === `${STATIONS}?limit=3`) return Response.json({ features: [
        { properties: { stationIdentifier: "KJVY" } }, { properties: { stationIdentifier: "KLOU" } },
        { properties: { stationIdentifier: "KSDF" } }, { properties: { stationIdentifier: "EXTRA" } },
      ] });
      if (url.pathname === "/stations/KJVY/observations/latest") return Response.json(observation("KJVY", -85.73, 38.37, "2026-12-05T08:55:00-06:00"));
      if (url.pathname === "/stations/KLOU/observations/latest") return Response.json(observation("KLOU", -85.67, 38.23, "2026-12-05T09:45:00-06:00"));
      if (url.pathname === "/stations/KSDF/observations/latest") return Response.json(observation("KSDF", -85.73, 38.18, "2026-12-05T16:05:00Z"));
      throw new Error(`unexpected request ${input}`);
    });
    vi.stubGlobal("fetch", fetch);
    const url = "http://localhost/api/weather?lats=38.03,38.28,38.53&lons=-86.01,-85.76,-85.51";

    const response = await GET(new NextRequest(url));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      source: "nws-api", data: { count: 1, points: [{
        source: "NOAA National Weather Service", station: "KLOU", conditions: "Cloudy",
        lon: -85.67, lat: 38.23, time: "2026-12-05T15:45:00.000Z", tempC: 16, windMs: expect.closeTo(1.54, 10), windDirDeg: 220,
        humidityPct: 100, feelsLikeC: null, precipMm: null, weatherCode: null, cloudCoverPct: null,
      }] },
    });
    expect(fetch).toHaveBeenCalledTimes(6);

    await GET(new NextRequest(url));
    expect(fetch.mock.calls.filter(([request]) => new URL(request).host === "api.open-meteo.com")).toHaveLength(1);
  });

  it("returns the original quota outage when the coordinates are outside NOAA station coverage", async () => {
    const fetch = vi.fn().mockImplementationOnce(quota).mockResolvedValueOnce(Response.json({ title: "Not Found" }, { status: 404 }));
    vi.stubGlobal("fetch", fetch);
    const response = await GET(new NextRequest("http://localhost/api/weather?lats=51.50&lons=-0.12"));
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ upstream: "open-meteo", status: 429 });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("never follows a station-list response link to another host", async () => {
    const fetch = vi.fn().mockImplementationOnce(quota).mockResolvedValueOnce(Response.json({
      properties: { observationStations: "https://untrusted.example/gridpoints/LMK/49,79/stations" },
    }));
    vi.stubGlobal("fetch", fetch);
    const response = await GET(new NextRequest(LOUISVILLE));
    expect(response.status).toBe(502);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("keeps a non-quota primary failure on the original error path", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ reason: "service down" }, { status: 503 }));
    vi.stubGlobal("fetch", fetch);
    expect((await GET(new NextRequest(LOUISVILLE))).status).toBe(502);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("cancels a stalled successful NWS body, releases the cached producer, and serves a later request", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(CHECKED);
    const { cacheStats } = await import("@/lib/server/cache");
    let canceled = false;
    let fixture: ReadableStreamDefaultController<Uint8Array> | undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) { fixture = controller; },
      cancel() { canceled = true; },
    });
    const fetch = vi.fn().mockImplementationOnce(quota).mockResolvedValueOnce(new Response(body)).mockImplementation(freshNws);
    vi.stubGlobal("fetch", fetch);
    try {
      const pending = GET(request());
      await vi.advanceTimersByTimeAsync(8001);
      expect((await pending).status).toBe(502);
      expect.soft(canceled).toBe(true);
      expect(cacheStats().inflight).toBe(0);

      await vi.advanceTimersByTimeAsync(61_000);
      const retry = GET(request());
      await vi.advanceTimersByTimeAsync(1000);
      expect(await (await retry).json()).toMatchObject({ source: "nws-api", data: { count: 1 } });
    } finally {
      if (!canceled) fixture?.error(new Error("stalled fixture cleanup"));
    }
  });

  it("refuses an oversized streamed NWS response before using its station link", async () => {
    const huge = new Response(new TextEncoder().encode(JSON.stringify({
      properties: { observationStations: STATIONS }, padding: " ".repeat(512 * 1024),
    })));
    const fetch = vi.fn().mockImplementationOnce(quota).mockResolvedValueOnce(huge).mockImplementation(freshNws);
    vi.stubGlobal("fetch", fetch);
    expect((await GET(request())).status).toBe(502);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("uses fresh NOAA data for coalesced callers when quota would expose an expired Open-Meteo observation", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse("2026-12-05T14:45:00Z"));
    const fetch = vi.fn().mockImplementationOnce(() => openMeteo("2026-12-05T14:44:00Z"))
      .mockImplementationOnce(quota).mockImplementation(freshNws);
    vi.stubGlobal("fetch", fetch);
    expect(await (await GET(request())).json()).toMatchObject({ source: "open-meteo" });

    vi.setSystemTime(CHECKED);
    const pending = [GET(request()), GET(request())];
    await vi.advanceTimersByTimeAsync(1000);
    for (const response of await Promise.all(pending)) {
      expect(await response.json()).toMatchObject({ source: "nws-api", data: { count: 1, points: [{ time: "2026-12-05T15:45:00.000Z" }] } });
    }
    expect(fetch).toHaveBeenCalledTimes(5);
  });

  it("continues to use recent primary observations from the cache after quota blocks a refresh", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-05T15:44:00Z"));
    const fetch = vi.fn().mockImplementationOnce(() => openMeteo("2026-12-05T15:43:00Z")).mockImplementationOnce(quota);
    vi.stubGlobal("fetch", fetch);
    expect(await (await GET(request())).json()).toMatchObject({ source: "open-meteo" });
    clock.mockReturnValue(CHECKED);
    expect(await (await GET(request())).json()).toMatchObject({ source: "open-meteo", data: { points: [{ time: "2026-12-05T15:43:00.000Z" }] } });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("preserves the existing stale-cache behavior for an unrelated upstream failure", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-05T14:45:00Z"));
    const fetch = vi.fn().mockImplementationOnce(() => openMeteo("2026-12-05T14:44:00Z"))
      .mockResolvedValueOnce(Response.json({ reason: "service down" }, { status: 503 }));
    vi.stubGlobal("fetch", fetch);
    await GET(request());
    clock.mockReturnValue(CHECKED);
    expect(await (await GET(request())).json()).toMatchObject({ source: "open-meteo", data: { points: [{ time: "2026-12-05T14:44:00.000Z" }] } });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
