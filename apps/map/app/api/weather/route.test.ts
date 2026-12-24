import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { viewKey, type FetchContext } from "@/lib/layers/types";
import { weatherLayer } from "@/lib/layers/weather";
import { visitorName } from "@/lib/world/cell/service";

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

/** The question a page asks, from one address. */
const ask = (lats: number[], lons: number[], address?: string) =>
  GET(new NextRequest(`http://localhost/api/weather?lats=${lats.map((x) => x.toFixed(2))}&lons=${lons.map((x) => x.toFixed(2))}`,
    address ? { headers: { "x-vercel-forwarded-for": address } } : undefined));
let question = 0;
/** A question of the largest size, for 36 places nobody has asked for unless `n` says which. */
const largest = (address?: string, n = question++) =>
  ask(Array.from({ length: 36 }, (_, i) => i), Array.from({ length: 36 }, () => (n % 18_000) / 100), address);
const kept = (response: Response) => response.headers.get("cache-control");
const placesIn = (url: string) => new URL(url).searchParams.get("latitude")!.split(",").length;

/** Open-Meteo in good health: one reading for each place, timed at the last quarter of an hour. */
const healthy = async (input: string) => Response.json(Array.from({ length: placesIn(input) }, (_, i) => ({
  latitude: i, longitude: 0, current: { time: Math.floor(Date.now() / 900_000) * 900, temperature_2m: 16 },
})));

describe("/api/weather at the edge", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(CHECKED);
  });

  it("lets the edge keep a whole answer for the rest of its ten minutes here, so the two ages never add up", async () => {
    const fetch = vi.fn(healthy);
    vi.stubGlobal("fetch", fetch);
    expect(kept(await ask([38.28, 38.3], [-85.76, -85.7]))).toBe("public, max-age=0, s-maxage=600, stale-while-revalidate=60");
    vi.setSystemTime(CHECKED + 240_000);
    expect(kept(await ask([38.28, 38.3], [-85.76, -85.7]))).toBe("public, max-age=0, s-maxage=360, stale-while-revalidate=60");
    vi.setSystemTime(CHECKED + 599_500);
    expect(kept(await ask([38.28, 38.3], [-85.76, -85.7]))).toBe("no-store");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("never lets a reading grow older than 45 minutes at the edge", async () => {
    vi.stubGlobal("fetch", vi.fn(() => openMeteo("2026-12-05T15:12:00Z")));
    // Read 43 min 54 s after its time: 66 s are left, and none for handing it out late.
    expect(kept(await GET(request()))).toBe("public, max-age=0, s-maxage=66, stale-while-revalidate=0");
  });

  it("keeps the NOAA station's answer for two minutes at most", async () => {
    const fetch = vi.fn().mockImplementationOnce(quota).mockImplementation(freshNws);
    vi.stubGlobal("fetch", fetch);
    const first = GET(request());
    await vi.advanceTimersByTimeAsync(1000);
    expect(await (await first).clone().json()).toMatchObject({ source: "nws-api" });
    expect(kept(await first)).toBe("public, max-age=0, s-maxage=120, stale-while-revalidate=60");
    await vi.advanceTimersByTimeAsync(60_000);
    const later = kept(await GET(request()));
    expect(Number(/s-maxage=(\d+)/.exec(later!)![1])).toBeLessThanOrEqual(60);
  });

  it.each([
    ["a place is missing", [{ time: 1, temperature_2m: 3 }]],
    ["a place has no time", [{ time: 1, temperature_2m: 3 }, { temperature_2m: 4 }]],
    ["a place has a time and no reading", [{ time: 1, temperature_2m: 3 }, { time: 1 }]],
  ])("does not let the edge keep an answer in which %s", async (_, current) => {
    const time = Date.parse("2026-12-05T15:45:00Z") / 1000;
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(current.map((c) => ({ latitude: 38, longitude: -86, current: "time" in c ? { ...c, time } : c })))));
    const response = await ask([38.1, 38.2], [-86, -86]);
    expect(response.status).toBe(200);
    expect(kept(response)).toBe("no-store");
  });

  it("does not let the edge keep an error, nor an old answer handed out because the refresh failed", async () => {
    expect(kept(await ask([1, 2], [1]))).toBe("no-store");
    expect(kept(await ask(Array(37).fill(1), Array(37).fill(1)))).toBe("no-store");
    vi.stubGlobal("fetch", vi.fn().mockImplementationOnce(() => openMeteo("2026-12-05T15:45:00Z"))
      .mockImplementation(async () => Response.json({ reason: "service down" }, { status: 503 })));
    await GET(request());
    vi.setSystemTime(CHECKED + 600_001);
    const old = await GET(request());
    expect([old.status, kept(old)]).toEqual([200, "no-store"]);
    await vi.advanceTimersByTimeAsync(1000);
    const failed = await ask([10], [10]);
    expect([failed.status, kept(failed)]).toEqual([502, "no-store"]);
  });
});

describe("/api/weather for one visitor", () => {
  const FLOOD = "203.0.113.7";
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(CHECKED);
    vi.stubGlobal("fetch", vi.fn(healthy));
  });
  /** Takes all 7,200 places out of a purse at one moment. The answers come later, one every tenth of a second. */
  function empty(address: string) {
    for (let i = 0; i < 200; i++) void largest(address);
  }

  it("cuts off 600 of the largest questions from one address in a minute, and nobody else", async () => {
    let answered = 0;
    for (let i = 0; i < 600; i++) {
      const response = await largest(FLOOD);
      if (response.status === 200) answered++;
      else expect([response.status, kept(response)]).toEqual([429, "no-store"]);
      await vi.advanceTimersByTimeAsync(100);
    }
    // 7,200 places at once and 3 more a second.
    expect(answered).toBe(Math.floor((7_200 + 3 * 59.9) / 36));
    expect((await largest("198.51.100.4")).status).toBe(200);
  });

  it("says when to ask again, and answers then; a single place is let in long before a large question", async () => {
    empty(FLOOD);
    const refused = await largest(FLOOD);
    expect([refused.status, refused.headers.get("retry-after"), kept(refused)]).toEqual([429, "12", "no-store"]);
    expect(await refused.json()).toEqual({ error: "Too many new places at once. Ask again in 12 s.", retryAfterS: 12 });
    expect((await ask([51.5], [-0.12], FLOOD)).headers.get("retry-after")).toBe("1");
    await vi.advanceTimersByTimeAsync(12_000);
    const [large, single] = [largest(FLOOD), ask([51.5], [-0.12], FLOOD)];
    expect((await single).status).toBe(429);
    await vi.advanceTimersByTimeAsync(1000);
    const later = ask([51.5], [-0.12], FLOOD);
    expect((await largest(FLOOD)).status).toBe(429);
    await vi.advanceTimersByTimeAsync(20_000);
    expect([(await large).status, (await later).status]).toEqual([200, 200]);
  });

  it("gives kept answers for free, and leaves another visitor's same question alone", async () => {
    expect((await ask([51.5], [-0.12], FLOOD)).status).toBe(200);
    empty(FLOOD);
    expect((await largest(FLOOD)).status).toBe(429);
    expect((await ask([51.5], [-0.12], FLOOD)).status).toBe(200);
    const [mine, theirs] = [largest(FLOOD, 17_000), largest("198.51.100.4", 17_000)];
    await vi.advanceTimersByTimeAsync(20_000);
    expect([(await mine).status, (await theirs).status]).toEqual([429, 200]);
  });

  it.each([
    ["2001:db8:1:2::1", ["2001:0DB8:1:2:ffff:0:0:9", "2001:db8:1:3::1", "2001:db8:1::1", "2001:db8:1:2:3::"]],
    ["203.0.113.9", ["::ffff:203.0.113.9", "203.0.113.9, 10.0.0.1", "203.0.113.10"]],
  ])("takes for one visitor what the cell service takes for one: %s", async (used, others) => {
    empty(used);
    for (const other of others) {
      let refused = false;
      void largest(other).then((response) => { refused = response.status === 429; });
      // A refusal comes at once; whoever is let in stands in line at the gate or finds it full.
      await vi.advanceTimersByTimeAsync(0);
      expect(refused, other).toBe(visitorName(used) === visitorName(other.split(",")[0]));
    }
  });

  it("does not put everybody without an address into one purse", async () => {
    for (let i = 0; i < 260; i++) {
      expect((await largest()).status).toBe(200);
      await vi.advanceTimersByTimeAsync(100);
    }
  });

  it("remembers 5,000 visitors and forgets the one not seen for longest", async () => {
    empty(FLOOD);
    const crowd = (net: number, people: number) => {
      for (let i = 0; i < people; i++) void ask([i / 100], [net], `10.${net}.${i >> 8}.${i & 255}`);
    };
    crowd(1, 4_999);
    expect((await largest(FLOOD)).status).toBe(429);
    crowd(2, 5_000);
    // Forgotten, so let in; the queue at the gate is full by now and turns the question away.
    expect((await largest(FLOOD)).status).toBe(502);
  });

  it("takes nothing for a question that is turned away before it is sent", async () => {
    empty(FLOOD);
    void largest("198.51.100.4");
    // The queue at the gate is full: 250 questions, more than a purse holds, are turned away and cost nothing.
    for (let i = 0; i < 250; i++) expect((await largest("198.51.100.5")).status).toBe(502);
  });

  it("charges for a question that was sent, also when it failed", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ reason: "service down" }, { status: 503 })));
    const statuses: number[] = [];
    for (let i = 0; i < 205; i++) {
      statuses.push((await largest(FLOOD)).status);
      await vi.advanceTimersByTimeAsync(100);
    }
    expect([statuses[0], statuses[204]]).toEqual([502, 429]);
  });

  /**
   * The globe's own layer, asking this route from one address. LayerHost asks once the camera has been still for
   * 0.7 s, and only when viewKey changed.
   */
  function globe(publisher: (input: string) => Promise<Response>) {
    vi.stubGlobal("fetch", vi.fn(async (input: string) => input.startsWith("/api/weather")
      ? GET(new NextRequest(`http://localhost${input}`, { headers: { "x-vercel-forwarded-for": FLOOD } })) : publisher(input)));
    return (view: FetchContext["view"]) => weatherLayer.fetch({ keys: {}, view, now: Date.now(), options: {} });
  }
  const viewAfter = (move: number) =>
    ({ lon: ((move * 7.3) % 360) - 180, lat: ((move * 3.1) % 120) - 60, height: 2_000_000, heading: 0, pitch: -90 });

  it("never meets somebody who moves the globe while Open-Meteo refuses: its own words stay on the page", async () => {
    const show = globe(async (input) => input.startsWith(NWS) ? Response.json({}, { status: 404 }) : quota());
    for (let move = 0; move < 300; move++) {
      // The page tries a failed question once more (app/providers.tsx).
      for (let attempt = 0; attempt < 2; attempt++) await expect(show(viewAfter(move))).rejects.toThrow("Daily API request limit exceeded");
      await vi.advanceTimersByTimeAsync(2000);
    }
  }, 20_000);

  it("never meets somebody who moves the globe every other second for ten minutes", async () => {
    const show = globe(healthy);
    const seen = new Set<string>();
    for (let move = 0; move < 300; move++) {
      seen.add(viewKey(viewAfter(move)));
      expect((await show(viewAfter(move))).collection.features).toHaveLength(25);
      await vi.advanceTimersByTimeAsync(2000);
    }
    expect(seen.size).toBe(300);
    const asked = vi.mocked(fetch).mock.calls.map(([url]) => String(url)).filter((url) => url.startsWith("https:"));
    expect(asked.reduce((sum, url) => sum + placesIn(url), 0)).toBe(7_500);
  }, 20_000);
});
