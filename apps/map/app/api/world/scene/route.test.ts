import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SCENE_LAST_GOOD_MS, SCENE_TTL_MS } from "@/lib/liveWorld/sceneSource";
import { SCENE_BACKUP_NOTE, SCENE_BUILDINGS_UNAVAILABLE_NOTE, SCENE_CACHED_NOTE } from "@/lib/liveWorld/sceneNotices";
import type { WorldScene } from "@/lib/liveWorld/scene";
import type { Enveloped } from "@/lib/provenance/types";
import { GET, OPTIONS } from "./route";

vi.mock("@/lib/server/upstream", async (importOriginal) => {
  const helpers = await importOriginal<typeof import("@/lib/server/upstream")>();
  return { ...helpers, polite: <T,>(_name: string, _interval: number, _backoff: number, run: () => Promise<T>) => run() };
});

const CLOCK = Date.parse("2026-12-05T15:20:00Z");
const OSM_AT = "2026-12-05T15:19:12Z";
const BUILDINGS_AT = "2026-12-05T15:19:20Z";
const fixture = {
  version: 0.6,
  osm3s: { timestamp_osm_base: OSM_AT },
  elements: [
    { type: "way", id: 10001, nodes: [1, 2],
      tags: { highway: "residential", name: "fixture road name", oneway: "-1", "width:carriageway": "6 m", tunnel: "yes" },
      geometry: [{ lon: -85.76, lat: 38.28 }, { lon: -85.77, lat: 38.28 }] },
    { type: "way", id: 10002, nodes: [3, 4, 5, 3],
      tags: { building: "yes", "building:levels": "2", "addr:street": "fixture address", owner: "fixture owner", "contact:email": "fixture contact" },
      geometry: [{ lon: -85.76, lat: 38.28 }, { lon: -85.77, lat: 38.28 }, { lon: -85.77, lat: 38.29 }, { lon: -85.76, lat: 38.28 }] },
  ],
};

const request = (query: string) => new Request(`http://localhost/api/world/scene?${query}`);
const fetcher = vi.fn<typeof fetch>();
const sourceResponse = (_url: unknown, init?: RequestInit) => {
  const buildings = (init?.body as URLSearchParams).get("data")?.includes("if:is_closed()");
  return Response.json({ ...fixture, osm3s: { timestamp_osm_base: buildings ? BUILDINGS_AT : OSM_AT },
    elements: [fixture.elements[buildings ? 1 : 0]] });
};

beforeEach(() => {
  fetcher.mockReset();
  fetcher.mockImplementation(async (url, init) => sourceResponse(url, init));
  vi.stubGlobal("fetch", fetcher);
  vi.stubEnv("VERCEL", "");
  vi.stubEnv("BREAKWATER_DROP_IN", "city");
  vi.setSystemTime(CLOCK);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("GET /api/world/scene", () => {
  it("tells the CDN nothing in a build without Drop in", async () => {
    vi.stubEnv("BREAKWATER_DROP_IN", "page");
    const response = await GET(request("lon=-85.7655&lat=38.2805"));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.has("vercel-cdn-cache-control")).toBe(false);
  });

  it("returns one anonymous licensed scene while coalescing identical requests", async () => {
    const req = () => request("lon=-85.7645&lat=38.2805");
    const [response, simultaneous] = await Promise.all([GET(req()), GET(req())]);
    expect(response.status).toBe(200);
    expect(simultaneous.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("vercel-cdn-cache-control")).toBe("max-age=900");
    vi.setSystemTime(CLOCK + 600_000);
    expect((await GET(req())).headers.get("vercel-cdn-cache-control")).toBe("max-age=300");
    vi.setSystemTime(CLOCK);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    const json = await response.text();
    expect(json).not.toMatch(/fixture road name|fixture address|fixture owner|fixture contact|addr:|contact:email/);
    const { data, provenance, generatedAt } = JSON.parse(json) as Enveloped<WorldScene>;
    expect(data).toMatchObject({
      schema: "arxiviq.scene/2", origin: { lon: -85.7645, lat: 38.2805 }, radiusM: 1000, fetchedAt: CLOCK, complete: false,
      source: { publisher: "OpenStreetMap contributors", observedAt: OSM_AT, license: "https://www.openstreetmap.org/copyright" },
      roads: [{ nodeIds: [1, 2], oneway: "reverse", widthM: 6, widthSource: "osm-width:carriageway", tunnel: true }],
      buildings: [{ heightM: 6, heightSource: "levels" }],
    });
    expect(provenance).toMatchObject([
      { source: { id: "openstreetmap", licenseId: "ODbL-1.0" }, kind: "published", seriesId: "roads", releasedAt: OSM_AT, retrievedAt: new Date(CLOCK).toISOString() },
      { kind: "published", seriesId: "buildings", releasedAt: BUILDINGS_AT, retrievedAt: new Date(CLOCK).toISOString() },
      { kind: "estimate", method: expect.stringContaining("3 metres"), inputs: [{ sourceId: "openstreetmap", releasedAt: BUILDINGS_AT }] },
    ]);
    expect(generatedAt).toBe(new Date(CLOCK).toISOString());
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe(provenance[0].upstreamUrl);
    expect(init).toMatchObject({ method: "POST", redirect: "error", cache: "no-store" });
    expect(init?.body).toBeInstanceOf(URLSearchParams);
    expect((init?.body as URLSearchParams).get("data")).toContain("out geom");
    expect((init?.body as URLSearchParams).get("data")).not.toContain("is_closed()");
    expect((fetcher.mock.calls[1][1]?.body as URLSearchParams).get("data")).toContain("is_closed()");

    vi.setSystemTime(CLOCK + 30_000);
    const again = await (await GET(req())).json() as Enveloped<WorldScene>;
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(again.data.fetchedAt).toBe(CLOCK);
    expect(again.generatedAt).toBe(new Date(CLOCK + 30_000).toISOString());
  });

  it("rejects invalid coordinates and offers the shared CORS preflight", async () => {
    const bad = await GET(request("lon=179.999&lat=0&radius=500"));
    expect(bad.status).toBe(400);
    expect(bad.headers.get("access-control-allow-origin")).toBe("*");
    expect(await bad.json()).toMatchObject({ error: expect.stringContaining("antimeridian") });
    const cors = OPTIONS();
    expect(cors.status).toBe(204);
    expect(cors.headers.get("access-control-allow-methods")).toBe("GET, OPTIONS");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    ["runtime error: Query timed out at line 3", 504, "timed out"],
    ["runtime error: fixture publisher detail", 502, "incomplete"],
  ] as const)("rejects a partial publisher response with status %s → %d", async (remark, status, message) => {
    fetcher.mockImplementation(async () => Response.json({ ...fixture, remark }));
    const result = await GET(request("lon=-82&lat=38.28&radius=250"));
    expect(result.status).toBe(status);
    expect(result.headers.get("access-control-allow-origin")).toBe("*");
    const json = await result.text();
    expect(json).toContain(message);
    expect(json).not.toContain("fixture publisher detail");
    expect(json).not.toContain("roads");
  });

  it("retains a dated scene through provider failures and accepts a subsequent real refresh", async () => {
    const req = () => request("lon=-83&lat=38.28&radius=500");
    const before = await (await GET(req())).json() as Enveloped<WorldScene>;
    expect(before.data.fetchedAt).toBe(CLOCK);

    const later = CLOCK + SCENE_TTL_MS + 1;
    vi.setSystemTime(later);
    fetcher.mockResolvedValueOnce(Response.json({ elements: [] }))
      .mockResolvedValueOnce(Response.json({ elements: [] }));
    const retained = await GET(req());
    expect(retained.status).toBe(200);
    expect(retained.headers.has("vercel-cdn-cache-control")).toBe(false);
    const stale = await retained.json() as Enveloped<WorldScene>;
    expect(stale.data.fetchedAt).toBe(CLOCK);
    expect(stale.data.notes).toContain(SCENE_CACHED_NOTE);
    expect(stale.provenance[0].retrievedAt).toBe(new Date(CLOCK).toISOString());
    expect(stale.generatedAt).toBe(new Date(later).toISOString());

    const after = await (await GET(req())).json() as Enveloped<WorldScene>;
    expect(after.data.fetchedAt).toBe(later);
    expect(after.data.source.observedAt).toBe(OSM_AT);
    expect(after.data.notes).not.toContain(SCENE_CACHED_NOTE);
    expect(fetcher).toHaveBeenCalledTimes(6);
  });

  it("rejects retained geometry older than 24 hours if both providers fail", async () => {
    const req = () => request("lon=-84&lat=38.28&radius=500");
    expect((await GET(req())).status).toBe(200);
    vi.setSystemTime(CLOCK + SCENE_LAST_GOOD_MS);
    fetcher.mockImplementation(async () => new Response("private upstream error", { status: 503 }));
    const response = await GET(req());
    expect(response.status).toBe(502);
    expect(response.headers.has("vercel-cdn-cache-control")).toBe(false);
    expect(await response.text()).not.toMatch(/roads|private upstream error/);
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it("returns backup roads with the actual provider receipt when primary roads fail", async () => {
    fetcher.mockResolvedValueOnce(new Response("gateway failure", { status: 504 }));
    const response = await GET(request("lon=-81&lat=38.28&radius=250"));
    expect(response.status).toBe(200);
    const { data, provenance } = await response.json() as Enveloped<WorldScene>;
    expect(data.roads).toHaveLength(1);
    expect(data.notes).toContain(SCENE_BACKUP_NOTE);
    expect(data.source.observedAt).toBe(OSM_AT);
    expect(provenance[0]).toMatchObject({ seriesId: "roads", upstreamUrl: "https://ovp.dresel.systems/api-na/interpreter", releasedAt: OSM_AT });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("keeps validated roads when optional building data is malformed", async () => {
    fetcher.mockImplementationOnce(async (url, init) => sourceResponse(url, init))
      .mockResolvedValueOnce(Response.json({ elements: [] }))
      .mockResolvedValueOnce(Response.json({ elements: [] }));
    const response = await GET(request("lon=-80&lat=38.28&radius=250"));
    expect(response.status).toBe(200);
    expect(response.headers.has("vercel-cdn-cache-control")).toBe(false);
    const { data, provenance } = await response.json() as Enveloped<WorldScene>;
    expect(data.roads).toHaveLength(1);
    expect(data.buildings).toEqual([]);
    expect(data.complete).toBe(false);
    expect(data.notes).toContain(SCENE_BUILDINGS_UNAVAILABLE_NOTE);
    expect(provenance).toHaveLength(1);
    expect(provenance[0].seriesId).toBe("roads");
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("returns independent backup footprints alongside healthy primary roads", async () => {
    fetcher.mockImplementationOnce(async (url, init) => sourceResponse(url, init))
      .mockResolvedValueOnce(Response.json({ elements: [] }));
    const response = await GET(request("lon=-79&lat=38.28&radius=250"));
    expect(response.status).toBe(200);
    const { data, provenance } = await response.json() as Enveloped<WorldScene>;
    expect(data.roads).toHaveLength(1);
    expect(data.buildings).toHaveLength(1);
    expect(provenance[0]).toMatchObject({ seriesId: "roads", upstreamUrl: "https://maps.vk.com/osm/tools/overpass/api/interpreter" });
    expect(provenance[1]).toMatchObject({ seriesId: "buildings", upstreamUrl: "https://ovp.dresel.systems/api-na/interpreter", releasedAt: BUILDINGS_AT });
    expect(data.notes).not.toContain(SCENE_BUILDINGS_UNAVAILABLE_NOTE);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
});
