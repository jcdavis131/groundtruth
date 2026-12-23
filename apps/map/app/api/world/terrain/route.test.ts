import { writeArrayBuffer } from "geotiff";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TERRAIN_LIMITS, TERRAIN_TTL_MS } from "@/lib/liveWorld/terrainSource";
import { isSceneTerrain, sampleTerrain, type SceneTerrain } from "@/lib/liveWorld/terrain";
import type { Enveloped } from "@/lib/provenance/types";
import { GET, OPTIONS } from "./route";

vi.mock("@/lib/server/upstream", async (importOriginal) => {
  const upstream = await importOriginal<typeof import("@/lib/server/upstream")>();
  return { ...upstream, polite: <T,>(_name: string, _interval: number, _backoff: number, run: () => Promise<T>) => run() };
});

const CLOCK = Date.parse("2026-12-05T15:20:00Z");
const fetcher = vi.fn<typeof fetch>();
const request = (query: string) => new Request(`http://localhost/api/world/terrain?${query}`);
const region = (lon: number) => GET(request(`lon=${lon}&lat=38.2805&radius=1000`));

function rasterResponse(post: URLSearchParams, missing = false): Response {
  const [west, south, east, north] = post.get("bbox")!.split(",").map(Number);
  const size = 129;
  const values = new Float32Array(size * size).fill(120);
  if (missing) values[0] = -9999;
  return new Response(writeArrayBuffer(values, {
    width: size, height: size, GTRasterTypeGeoKey: 1, GeographicTypeGeoKey: 4326, GTModelTypeGeoKey: 2,
    ModelTiepoint: [0, 0, 0, west, north, 0], ModelPixelScale: [(east - west) / size, (north - south) / size, 0],
    GDAL_NODATA: "-9999",
  }));
}

function noaaResponse(url: URL): Response {
  const lon = Number(url.searchParams.get("lon")), lat = Number(url.searchParams.get("lat"));
  return Response.json({ lon, lat, geoidModel: "GEOID18", units: "m", geoidHeight: -33, error: 0.03 });
}

const sources: typeof fetch = async (url, init) => {
  return init?.method === "POST" ? rasterResponse(init.body as URLSearchParams) : noaaResponse(new URL(String(url)));
};

beforeEach(() => {
  vi.stubEnv("BREAKWATER_DROP_IN", "city");
  vi.setSystemTime(CLOCK);
  fetcher.mockReset();
  fetcher.mockImplementation(sources);
  vi.stubGlobal("fetch", fetcher);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("GET /api/world/terrain", () => {
  it("tells the CDN nothing in a build without Drop in", async () => {
    vi.stubEnv("BREAKWATER_DROP_IN", "page");
    const reply = await region(-86.3);
    expect((await reply.json() as Enveloped<SceneTerrain>).data.status).toBe("ready");
    expect(reply.headers.get("cache-control")).toBe("no-store");
    expect(reply.headers.has("vercel-cdn-cache-control")).toBe(false);
  });

  it("validates requests, provides CORS and avoids publisher calls outside coverage", async () => {
    const invalid = await GET(request("lat=40&lon=90&radius=0"));
    expect(invalid.status).toBe(400);
    expect(OPTIONS().status).toBe(204);
    const valid = await GET(request("lat=51&lon=-90"));
    expect(valid.status).toBe(200);
    expect(valid.headers.get("access-control-allow-origin")).toBe("*");
    expect(valid.headers.get("cache-control")).toBe("no-store");
    expect(valid.headers.has("vercel-cdn-cache-control")).toBe(false);
    const body = await valid.json() as Enveloped<SceneTerrain>;
    expect(body.data).toMatchObject({ status: "unavailable", grid: null, geoid: null, fetchedAt: null });
    expect(body.provenance).toEqual([]);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("deduplicates one F32 export and requests four ordered NOAA corners with bounded fixed publisher URLs", async () => {
    const [reply, same] = await Promise.all([region(-85.76), region(-85.76)]);
    const body = await reply.json() as Enveloped<SceneTerrain>;
    expect(reply.status).toBe(200);
    expect(reply.headers.get("cache-control")).toBe("no-store");
    expect(reply.headers.get("vercel-cdn-cache-control")).toBe("max-age=3600");
    expect(await same.json()).toEqual(body);
    expect(isSceneTerrain(body.data)).toBe(true);
    expect(body.data).toMatchObject({ schema: "arxiviq.terrain/1", status: "ready", fetchedAt: CLOCK, checkedAt: CLOCK,
      source: { observedAt: null }, grid: { width: 129, height: 129 }, geoid: { offsetsM: [-33, -33, -33, -33] } });
    expect(sampleTerrain(body.data, -85.76, 38.2805)).toEqual({ elevationM: 120, ellipsoidHeightM: 87 });
    expect(body.provenance.map(({ source, kind }) => [source.id, kind])).toEqual([
      ["usgs-3dep", "published"], ["noaa-geoid18", "published"], ["noaa-geoid18", "estimate"],
    ]);
    expect(body.provenance[2].inputs).toHaveLength(2);
    expect(body.provenance.every((receipt) => receipt.releasedAt === undefined)).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(5);
    const [[exportUrl, exportInit], ...cornerRequests] = fetcher.mock.calls;
    expect(String(exportUrl)).toBe("https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage");
    expect(exportInit).toMatchObject({ method: "POST", redirect: "error", cache: "no-store" });
    expect(Object.fromEntries(exportInit?.body as URLSearchParams)).toMatchObject({
      f: "image", size: "129,129", pixelType: "F32", format: "tiff", imageSR: "4326", bboxSR: "4326",
      adjustAspectRatio: "false", compression: "None", renderingRule: '{"rasterFunction":"None"}',
    });
    const [west, south, east, north] = body.data.grid!.bbox;
    const corners = [[west, south], [east, south], [west, north], [east, north]];
    cornerRequests.forEach(([target, init], i) => {
      const url = new URL(String(target));
      expect(url.origin + url.pathname).toBe("https://geodesy.noaa.gov/api/geoid/ght");
      expect(url.searchParams.get("model")).toBe("14");
      expect(Number(url.searchParams.get("lon"))).toBeCloseTo(corners[i][0], 7);
      expect(Number(url.searchParams.get("lat"))).toBeCloseTo(corners[i][1], 7);
      expect(init?.signal).toBe(exportInit?.signal);
    });
    await region(-85.76);
    expect(fetcher).toHaveBeenCalledTimes(5);
  });

  it("reports partial coverage for NoData and retains the last grid after an expired NOAA refresh fails", async () => {
    fetcher.mockImplementation((url, init) => init?.method === "POST"
      ? Promise.resolve(rasterResponse(init.body as URLSearchParams, true)) : sources(url, init));
    const first = await region(-85.6);
    expect(first.headers.has("vercel-cdn-cache-control")).toBe(false);
    const before = await first.json() as Enveloped<SceneTerrain>;
    expect(before.data.status).toBe("partial");
    expect(before.data.grid?.elevationsM[0]).toBeNull();
    const later = CLOCK + TERRAIN_TTL_MS + 1;
    vi.setSystemTime(later);
    fetcher.mockImplementation((url, init) => init?.method === "POST"
      ? sources(url, init) : Promise.resolve(Response.json({ units: "ft" })));
    const late = await region(-85.6);
    expect(late.headers.has("vercel-cdn-cache-control")).toBe(false);
    const failed = await late.json() as Enveloped<SceneTerrain>;
    expect(failed.data).toMatchObject({ status: "stale", grid: before.data.grid, geoid: before.data.geoid, fetchedAt: CLOCK, checkedAt: later });
    expect(failed.data.notes).toContainEqual(expect.stringContaining("earlier grid is retained"));
    const callsAfterFailure = fetcher.mock.calls.length;
    expect((await (await region(-85.6)).json()).data).toEqual(failed.data);
    expect(fetcher).toHaveBeenCalledTimes(callsAfterFailure);

    fetcher.mockImplementation(sources);
    vi.setSystemTime(later + 30_001);
    const refreshed = await (await region(-85.6)).json() as Enveloped<SceneTerrain>;
    expect(refreshed.data).toMatchObject({ status: "ready", fetchedAt: later + 30_001 });
    expect(refreshed.data.grid?.elevationsM[0]).toBe(120);
  });

  it("returns no grid on an initial NOAA failure and cancels its sibling corner requests", async () => {
    let geoidCalls = 0;
    const cancel = vi.fn();
    fetcher.mockImplementation(async (url, init) => {
      if (init?.method === "POST") return sources(url, init);
      if (++geoidCalls === 1) return new Response("ignored failure details", { status: 429 });
      return new Response(new ReadableStream({ cancel }));
    });
    const body = await (await region(-85.7)).json() as Enveloped<SceneTerrain>;
    expect(body.data).toMatchObject({ status: "unavailable", grid: null, geoid: null, fetchedAt: null });
    expect(cancel).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(body)).not.toContain("ignored failure details");
  });

  it("ends a stalled TIFF response at the shared 24-second deadline", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(CLOCK);
    const cancel = vi.fn();
    fetcher.mockResolvedValueOnce(new Response(new ReadableStream({ cancel })));
    const response = region(-85.9);
    await vi.advanceTimersByTimeAsync(24_000);
    const body = await (await response).json() as Enveloped<SceneTerrain>;
    expect(body.data).toMatchObject({ status: "unavailable", grid: null, geoid: null, checkedAt: CLOCK + 24_000,
      notes: [expect.stringContaining("request deadline")] });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("caps distinct in-flight terrain windows", async () => {
    const polls: (() => void)[] = [];
    fetcher.mockImplementation(async (url, init) => {
      if (init?.method === "POST") await new Promise<void>((resolve) => polls.push(resolve));
      return sources(url, init);
    });
    const windows = Array.from({ length: TERRAIN_LIMITS.pending }, (_, i) => region(-90 - i * 0.1));
    try {
      const busy = await (await region(-91)).json() as Enveloped<SceneTerrain>;
      expect(busy.data).toMatchObject({ status: "unavailable", notes: [expect.stringContaining("busy")] });
      expect(polls).toHaveLength(TERRAIN_LIMITS.pending);
    } finally {
      polls.forEach((release) => release());
      await Promise.all(windows);
    }
  });
});
