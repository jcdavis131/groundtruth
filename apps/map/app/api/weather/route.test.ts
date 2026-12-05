import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET } from "./route";

vi.mock("@/lib/server/cache", () => ({
  cached: async <T,>(_key: string, _ttl: number, produce: () => Promise<T>) => ({ value: await produce(), age: 0, hit: false }),
}));

afterEach(() => vi.unstubAllGlobals());

describe("/api/weather", () => {
  it("requests absolute observation times and relays them independently of the browser's timezone", async () => {
    // Open-Meteo current data at 38.28,-85.76 on 2026-12-05.
    const loaded = { latitude: 38.28746, longitude: -85.75417, timezone: "GMT", utc_offset_seconds: 0, current: {
      time: 1796484600, interval: 900, temperature_2m: 17, weather_code: 3, wind_speed_10m: 2.3, wind_direction_10m: 222,
    } };
    const fetch = vi.fn().mockResolvedValue(Response.json(loaded));
    vi.stubGlobal("fetch", fetch);
    const response = await GET(new NextRequest("http://localhost/api/weather?lats=38.28&lons=-85.76"));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { count: 1, points: [{
      lat: 38.28746, lon: -85.75417, time: "2026-12-05T15:30:00.000Z", tempC: 17, weatherCode: 3, windMs: 2.3, windDirDeg: 222,
    }] } });
    const params = new URL(String(fetch.mock.calls[0][0])).searchParams;
    expect(params.get("timezone")).toBe("GMT");
    expect(params.get("timeformat")).toBe("unixtime");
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
});
