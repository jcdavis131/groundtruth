import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseSceneWindow } from "./scene";
import { SCENE_BACKUP_NOTE, SCENE_BUILDINGS_BACKUP_NOTE, SCENE_BUILDINGS_CACHED_NOTE, SCENE_BUILDINGS_SOURCE_PREFIX, SCENE_BUILDINGS_UNAVAILABLE_NOTE, SCENE_CACHED_NOTE } from "./sceneNotices";

const persistence = vi.hoisted(() => ({
  entries: new Map<string, { value: unknown; storedAt: number }>(),
  writes: 0,
  wrongSizeOrWriteFailure: false,
  failPart: null as "roads" | "buildings" | null,
  background: [] as Promise<unknown>[],
}));

vi.mock("next/cache", () => ({
  unstable_cache: (produce: (...args: unknown[]) => Promise<unknown>, keyParts: string[], options: { revalidate: number }) =>
    async (...args: unknown[]) => {
      const key = JSON.stringify([keyParts, args]);
      async function store() {
        const value = await produce(...args);
        if (persistence.wrongSizeOrWriteFailure || (value as { part: string }).part === persistence.failPart) throw new Error("Fixture cache write failure");
        persistence.entries.set(key, { value: structuredClone(value), storedAt: Date.now() });
        persistence.writes++;
        return value;
      }
      const previous = persistence.entries.get(key);
      if (!previous) return store();
      if (Date.now() - previous.storedAt >= options.revalidate * 1000) persistence.background.push(store().catch(() => {}));
      return structuredClone(previous.value);
    },
}));

const NOW = Date.parse("2026-12-06T03:00:00Z");
const ROAD_DATE = "2026-12-06T02:45:00Z";
const BUILDING_DATE = "2026-12-06T02:47:00Z";
const MIRROR_DATE = "2026-12-04T21:21:30Z";
const VK = "https://maps.vk.com/osm/tools/overpass/api/interpreter";
const DRESEL = "https://ovp.dresel.systems/api-na/interpreter";

function area(lon = -85.7645, lat = 38.2805) {
  const result = parseSceneWindow(new URLSearchParams({ lon: String(lon), lat: String(lat), radius: "1000" }));
  if (!("window" in result)) throw new Error("Invalid test window");
  return result.window;
}

function roadReply(date = ROAD_DATE) {
  return Response.json({ osm3s: { timestamp_osm_base: date }, elements: [{
    type: "way", id: 101, nodes: [1, 2], tags: { highway: "residential", width: "7.5 m" },
    geometry: [{ lon: -85.77, lat: 38.28 }, { lon: -85.76, lat: 38.28 }],
  }] });
}

function buildingReply(date = BUILDING_DATE, id = 102) {
  return Response.json({ osm3s: { timestamp_osm_base: date }, elements: [{
    type: "way", id, nodes: [3, 4, 5, 3], tags: { building: "yes", "building:levels": "2" },
    geometry: [{ lon: -85.77, lat: 38.28 }, { lon: -85.76, lat: 38.29 }, { lon: -85.75, lat: 38.28 }, { lon: -85.77, lat: 38.28 }],
  }] });
}

function isBuilding(init?: RequestInit) {
  return (init?.body as URLSearchParams | undefined)?.get("data")?.includes("is_closed()") ?? false;
}

const fetcher = vi.fn<typeof fetch>();
let service: typeof import("./sceneSource");

async function settle<T>(promise: Promise<T>) {
  await vi.runAllTimersAsync();
  return promise;
}

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubEnv("VERCEL", undefined);
  vi.stubGlobal("fetch", fetcher);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  fetcher.mockReset();
  fetcher.mockImplementation(async (_url, init) => isBuilding(init) ? buildingReply() : roadReply());
  persistence.entries.clear();
  persistence.writes = 0;
  persistence.wrongSizeOrWriteFailure = false;
  persistence.failPart = null;
  persistence.background.length = 0;
  service = await import("./sceneSource");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("live road provider failover", () => {
  it("recovers real footprints from the other provider when VK roads succeed and VK footprints time out", async () => {
    fetcher.mockImplementation(async (url, init) => {
      if (!isBuilding(init)) return roadReply();
      if (url === VK) return new Response(null, { status: 504 });
      return buildingReply(MIRROR_DATE);
    });
    const result = await settle(service.loadWorldScene(area()));
    expect(result.data.roads).toHaveLength(1);
    expect(result.data.buildings).toHaveLength(1);
    expect(fetcher.mock.calls.map(([url, init]) => [url, isBuilding(init)])).toEqual([[VK, false], [VK, true], [DRESEL, true]]);
    expect(result.provenance).toMatchObject([
      { upstreamUrl: VK, seriesId: "roads", releasedAt: ROAD_DATE },
      { upstreamUrl: DRESEL, seriesId: "buildings", releasedAt: MIRROR_DATE },
      { kind: "estimate", inputs: [{ upstreamRecordUrl: DRESEL, releasedAt: MIRROR_DATE }] },
    ]);
    expect(result.data.notes).not.toContain(SCENE_BUILDINGS_UNAVAILABLE_NOTE);
    expect(result.data.notes).toContain(SCENE_BUILDINGS_BACKUP_NOTE);
    expect(result.data.notes).not.toContain(SCENE_BACKUP_NOTE);
    expect(result.data.notes).toContain(`${SCENE_BUILDINGS_SOURCE_PREFIX}Dresel Systems; OSM database date ${MIRROR_DATE}; retrieved ${new Date(NOW + 2_000).toISOString()}.`);
  });

  it.each([429, 500, "invalid body", "transport", "stream deadline"] as const)("falls back after building failure %s", async (failure) => {
    const cancel = vi.fn();
    fetcher.mockImplementation(async (url, init) => {
      if (!isBuilding(init)) return roadReply();
      if (url === DRESEL) return buildingReply(MIRROR_DATE);
      if (typeof failure === "number") return new Response(null, { status: failure });
      if (failure === "transport") throw new TypeError("Fixture transport failure");
      if (failure === "stream deadline") return new Response(new ReadableStream({ cancel }));
      return new Response("<html>Invalid footprint payload</html>");
    });
    const result = await settle(service.loadWorldScene(area()));
    expect(result.data.buildings).toHaveLength(1);
    expect(result.provenance[1]).toMatchObject({ seriesId: "buildings", upstreamUrl: DRESEL, releasedAt: MIRROR_DATE });
    expect(fetcher.mock.calls.map(([url, init]) => [url, isBuilding(init)])).toEqual([[VK, false], [VK, true], [DRESEL, true]]);
    if (failure === "stream deadline") expect(cancel).toHaveBeenCalledOnce();
  });

  it("tries VK footprints after Dresel roads when the VK road failure left its provider available", async () => {
    fetcher.mockImplementation(async (url, init) => {
      if (isBuilding(init)) return url === VK ? buildingReply() : new Response(null, { status: 504 });
      return url === VK ? new Response("Invalid road payload") : roadReply(MIRROR_DATE);
    });
    const result = await settle(service.loadWorldScene(area()));
    expect(fetcher.mock.calls.map(([url, init]) => [url, isBuilding(init)])).toEqual([[VK, false], [DRESEL, false], [DRESEL, true], [VK, true]]);
    expect(result.data.notes).toContain(SCENE_BACKUP_NOTE);
    expect(result.data.notes).not.toContain(SCENE_BUILDINGS_BACKUP_NOTE);
    expect(result.provenance[1]).toMatchObject({ seriesId: "buildings", upstreamUrl: VK, releasedAt: BUILDING_DATE });
  });

  it("coalesces simultaneous loads and dates the two reads independently", async () => {
    const sceneWindow = area();
    const first = service.loadWorldScene(sceneWindow);
    const second = service.loadWorldScene(sceneWindow);
    const [a, b] = await settle(Promise.all([first, second]));
    expect(a.data).toEqual(b.data);
    expect(fetcher.mock.calls.map(([url, init]) => [url, isBuilding(init)])).toEqual([[VK, false], [VK, true]]);
    expect(a.data).toMatchObject({ fetchedAt: NOW, source: { observedAt: ROAD_DATE }, roads: [{ widthM: 7.5 }], buildings: [{ heightM: 6 }] });
    expect(a.provenance).toMatchObject([
      { upstreamUrl: VK, seriesId: "roads", retrievedAt: new Date(NOW).toISOString(), releasedAt: ROAD_DATE },
      { upstreamUrl: VK, seriesId: "buildings", retrievedAt: new Date(NOW + 2000).toISOString(), releasedAt: BUILDING_DATE },
      { kind: "estimate", inputs: [{ upstreamRecordUrl: VK, releasedAt: BUILDING_DATE }] },
    ]);
  });

  it.each(["504", "html", "transport"] as const)("uses validated North America geometry after primary %s and keeps its actual receipt", async (failure) => {
    fetcher.mockImplementation(async (url, init) => {
      if (url === VK) {
        if (failure === "504") return new Response("Publisher details", { status: 504 });
        if (failure === "html") return new Response("<html>Private publisher details</html>");
        throw new TypeError("Fixture transport failure");
      }
      return isBuilding(init) ? buildingReply(MIRROR_DATE) : roadReply(MIRROR_DATE);
    });
    const result = await settle(service.loadWorldScene(area()));
    expect(fetcher.mock.calls.map(([url, init]) => [url, isBuilding(init)])).toEqual([[VK, false], [DRESEL, false], [DRESEL, true]]);
    expect(result.data.notes).toContain(SCENE_BACKUP_NOTE);
    expect(result.data.notes.join(" ")).toContain(MIRROR_DATE);
    expect(result.data.source.observedAt).toBe(MIRROR_DATE);
    expect(result.provenance.slice(0, 2).every((item) => item.upstreamUrl === DRESEL)).toBe(true);
    expect(JSON.stringify(result)).not.toContain("Private publisher details");
  });

  it("retains validated roads after a malformed optional building response", async () => {
    fetcher.mockImplementation(async (_url, init) => isBuilding(init) ? new Response("Invalid optional footprints") : roadReply());
    const result = await settle(service.loadWorldScene(area()));
    expect(result.data.roads).toHaveLength(1);
    expect(result.data.buildings).toEqual([]);
    expect(result.data.notes).toContain(SCENE_BUILDINGS_UNAVAILABLE_NOTE);
    expect(result.provenance.map((item) => item.seriesId)).toEqual(["roads"]);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("keeps road IDs when a separate footprint snapshot contains a conflicting way ID", async () => {
    fetcher.mockImplementation(async (_url, init) => isBuilding(init) ? buildingReply(BUILDING_DATE, 101) : roadReply());
    const result = await settle(service.loadWorldScene(area()));
    expect(result.data.roads.map(({ id }) => id)).toEqual(["osm:way:101"]);
    expect(result.data.buildings).toEqual([]);
    expect(result.data.notes.join(" ")).toMatch(/Footprints with road way IDs/);
  });

  it("cools down footprint-only queries after 504 while continuing to load other regions' roads", async () => {
    fetcher.mockImplementation(async (_url, init) => isBuilding(init) ? new Response(null, { status: 504 }) : roadReply());
    const first = await settle(service.loadWorldScene(area()));
    const second = await settle(service.loadWorldScene(area(-85.85)));
    expect(first.data.notes).toContain(SCENE_BUILDINGS_UNAVAILABLE_NOTE);
    expect(second.data.notes).toContain(SCENE_BUILDINGS_UNAVAILABLE_NOTE);
    expect(second.data.roads).toHaveLength(1);
    expect(second.data.notes).not.toContain(SCENE_BACKUP_NOTE);
    expect(fetcher.mock.calls.map(([url, init]) => [url, isBuilding(init)])).toEqual([[VK, false], [VK, true], [DRESEL, true], [VK, false]]);
  });

  it("honors the shared provider cooldown when optional footprints return Retry-After", async () => {
    fetcher.mockImplementation(async (url, init) => {
      if (url === VK && isBuilding(init)) return new Response(null, { status: 503, headers: { "retry-after": "120" } });
      return isBuilding(init) ? buildingReply(MIRROR_DATE) : roadReply();
    });
    const first = await settle(service.loadWorldScene(area()));
    const second = await settle(service.loadWorldScene(area(-85.85)));
    expect(first.data.notes).toContain(SCENE_BUILDINGS_BACKUP_NOTE);
    expect(second.data.notes).toContain(SCENE_BACKUP_NOTE);
    expect(fetcher.mock.calls.map(([url, init]) => [url, isBuilding(init)])).toEqual([[VK, false], [VK, true], [DRESEL, true], [DRESEL, false], [DRESEL, true]]);
  });

  it.each([400, 422])("retains the bounded request error when the primary rejects it with %i", async (status) => {
    fetcher.mockResolvedValueOnce(new Response("Do not reveal this error", { status }));
    await settle(expect(service.loadWorldScene(area())).rejects.toMatchObject({ status: status === 400 ? 502 : 422 }));
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("does not contact the regional backup outside its supported window", async () => {
    fetcher.mockResolvedValueOnce(new Response(null, { status: 504 }));
    await settle(expect(service.loadWorldScene(area(2.35, 48.86))).rejects.toMatchObject({ status: 504 }));
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("keeps outside-CONUS footprints on the supported provider and preserves roads after failure", async () => {
    fetcher.mockImplementation(async (_url, init) => isBuilding(init) ? new Response(null, { status: 504 }) : roadReply());
    const result = await settle(service.loadWorldScene(area(2.35, 48.86)));
    expect(result.data.roads).toHaveLength(1);
    expect(result.data.notes).toContain(SCENE_BUILDINGS_UNAVAILABLE_NOTE);
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([VK, VK]);
  });

  it.each([400, 422])("preserves roads without blindly retrying a footprint request rejected with %i", async (status) => {
    fetcher.mockImplementation(async (_url, init) => isBuilding(init) ? new Response(null, { status }) : roadReply());
    const result = await settle(service.loadWorldScene(area()));
    expect(result.data.roads).toHaveLength(1);
    expect(result.data.notes).toContain(SCENE_BUILDINGS_UNAVAILABLE_NOTE);
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([VK, VK]);
  });

  it("treats a dated empty result as an actual source response", async () => {
    fetcher.mockResolvedValueOnce(Response.json({ osm3s: { timestamp_osm_base: ROAD_DATE }, elements: [] }));
    const result = await settle(service.loadWorldScene(area()));
    expect(result.data.roads).toHaveLength(0);
    expect(result.data.source.observedAt).toBe(ROAD_DATE);
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([VK, VK]);
  });

  it("records a dated empty footprint read and stops before another attempt", async () => {
    fetcher.mockImplementation(async (_url, init) => isBuilding(init)
      ? Response.json({ osm3s: { timestamp_osm_base: BUILDING_DATE }, elements: [] }) : roadReply());
    const result = await settle(service.loadWorldScene(area()));
    expect(result.data.buildings).toHaveLength(0);
    expect(result.data.notes).toContain("No supported building footprints were returned for this window.");
    expect(result.data.notes).not.toContain(SCENE_BUILDINGS_UNAVAILABLE_NOTE);
    expect(result.provenance[1]).toMatchObject({ seriesId: "buildings", releasedAt: BUILDING_DATE });
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([VK, VK]);
  });

  it("aborts a stalled primary stream, then uses the independent provider", async () => {
    const cancel = vi.fn();
    fetcher.mockResolvedValueOnce(new Response(new ReadableStream({ cancel })));
    const result = await settle(service.loadWorldScene(area()));
    expect(cancel).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(result.data.fetchedAt).toBe(NOW + 20_000);
    expect(result.data.notes).toContain(SCENE_BACKUP_NOTE);
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([VK, DRESEL, DRESEL]);
  });

  it("serializes a provider's reads and cancels an optional query while it waits in queue", async () => {
    const second = area(2.85, 48.86);
    let active = 0;
    let peak = 0;
    fetcher.mockImplementation(async (_url, init) => {
      active++;
      peak = Math.max(peak, active);
      if (!isBuilding(init) && fetcher.mock.calls.length === 2) await new Promise((resolve) => setTimeout(resolve, 12_000));
      active--;
      return isBuilding(init) ? buildingReply() : roadReply();
    });
    const first = service.loadWorldScene(area(2.35, 48.86));
    const slow = service.loadWorldScene(second);
    const [a, b] = await settle(Promise.all([first, slow]));
    expect(peak).toBe(1);
    expect(a.data.roads).toHaveLength(1);
    expect(a.data.notes).toContain(SCENE_BUILDINGS_UNAVAILABLE_NOTE);
    expect(b.data.buildings).toHaveLength(1);
    expect(fetcher.mock.calls.map(([url, init]) => [url, isBuilding(init)])).toEqual([[VK, false], [VK, false], [VK, true]]);
  });

  it("bounds distinct pending regions and never starts provider work for expired queue entries", async () => {
    const cancel = vi.fn();
    fetcher.mockResolvedValueOnce(new Response(new ReadableStream({ cancel })));
    const queued = Array.from({ length: 8 }, (_, i) => expect(service.loadWorldScene(area(2 + i, 48))).rejects.toMatchObject({ status: 504 }));
    await expect(service.loadWorldScene(area(10, 48))).rejects.toMatchObject({ status: 503 });
    await settle(Promise.all(queued));
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledOnce();
  });
});

describe("validated retained scene geometry", () => {
  it("retains an older durable footprint entry on a cold instance after newer roads are stored", async () => {
    vi.stubEnv("VERCEL", "1");
    const sceneWindow = area();
    const initial = await settle(service.loadWorldScene(sceneWindow));
    const footprintReceipt = initial.provenance.find((item) => item.seriesId === "buildings");
    const initialEntries = new Map(persistence.entries);
    vi.resetModules();
    service = await import("./sceneSource");
    const later = NOW + service.SCENE_TTL_MS + 10_000;
    vi.setSystemTime(later);
    fetcher.mockImplementation(async (_url, init) => isBuilding(init) ? new Response(null, { status: 504 }) : roadReply(BUILDING_DATE));
    await settle(service.loadWorldScene(sceneWindow));
    await Promise.all(persistence.background);
    expect(persistence.writes).toBe(3);
    expect(persistence.entries.size).toBe(2);
    expect([...persistence.entries].filter(([key, entry]) => entry === initialEntries.get(key))).toHaveLength(1);

    vi.resetModules();
    service = await import("./sceneSource");
    const result = await settle(service.loadWorldScene(sceneWindow));
    expect(result.data.fetchedAt).toBe(later);
    expect(result.data.buildings).toEqual(initial.data.buildings);
    expect(result.provenance.find((item) => item.seriesId === "buildings")).toEqual(footprintReceipt);
    expect(result.data.notes).toContain(SCENE_BUILDINGS_CACHED_NOTE);
    expect(result.data.notes).not.toContain(SCENE_CACHED_NOTE);
    expect(result.data.notes).not.toContain(SCENE_BUILDINGS_UNAVAILABLE_NOTE);
  });

  it("retains an older actual footprint receipt through a road refresh and expires the footprint independently", async () => {
    const sceneWindow = area();
    const initial = await settle(service.loadWorldScene(sceneWindow));
    const originalBuilding = initial.provenance.find((item) => item.seriesId === "buildings");
    vi.setSystemTime(NOW + service.SCENE_TTL_MS + 10_000);
    fetcher.mockImplementation(async (_url, init) => isBuilding(init) ? new Response(null, { status: 504 }) : roadReply(BUILDING_DATE));
    const retained = await settle(service.loadWorldScene(sceneWindow));
    expect(retained.data.fetchedAt).toBeGreaterThan(initial.data.fetchedAt);
    expect(retained.data.source.observedAt).toBe(BUILDING_DATE);
    expect(retained.data.buildings).toEqual(initial.data.buildings);
    expect(retained.provenance.find((item) => item.seriesId === "buildings")).toEqual(originalBuilding);
    expect(retained.data.notes).toContain(SCENE_BUILDINGS_CACHED_NOTE);
    expect(retained.data.notes).not.toContain(SCENE_CACHED_NOTE);
    expect(retained.data.notes).not.toContain(SCENE_BUILDINGS_UNAVAILABLE_NOTE);

    vi.setSystemTime(NOW + service.SCENE_LAST_GOOD_MS + 10_000);
    const older = await settle(service.loadWorldScene(sceneWindow));
    expect(older.data.roads).toHaveLength(1);
    expect(older.data.buildings).toEqual([]);
    expect(older.data.notes).toContain(SCENE_BUILDINGS_UNAVAILABLE_NOTE);
    expect(older.data.notes).not.toContain(SCENE_BUILDINGS_CACHED_NOTE);
    expect(older.provenance.map((item) => item.seriesId)).toEqual(["roads"]);
  });

  it("trims independently retained footprints against a newer road scene's total vertex cap", async () => {
    const sceneWindow = area();
    expect((await settle(service.loadWorldScene(sceneWindow))).data.buildings).toHaveLength(1);
    vi.setSystemTime(NOW + service.SCENE_TTL_MS + 10_000);
    const { vertices, wayVertices } = service.SCENE_LIMITS;
    const ways = Array.from({ length: Math.ceil((vertices - 2) / wayVertices) }, (_, i) => {
      const size = Math.min(wayVertices, vertices - 2 - i * wayVertices);
      return {
        type: "way", id: 301 + i, tags: { highway: "residential" },
        nodes: Array.from({ length: size }, (_, j) => 1000 * (i + 1) + j),
        geometry: Array.from({ length: size }, (_, j) => ({ lon: -85.77 + j / 100_000, lat: 38.28 })),
      };
    });
    fetcher.mockImplementation(async (_url, init) => isBuilding(init) ? new Response(null, { status: 504 })
      : Response.json({ osm3s: { timestamp_osm_base: ROAD_DATE }, elements: ways }));
    const result = await settle(service.loadWorldScene(sceneWindow));
    expect(result.data.roads.reduce((sum, road) => sum + road.coordinates.length, 0)).toBe(vertices - 2);
    expect(result.data.buildings).toHaveLength(0);
    expect(result.data.notes).toContain(SCENE_BUILDINGS_CACHED_NOTE);
    expect(result.data.notes.join(" ")).toMatch(/vertex limit/);
  });

  it("serves a same-window last good scene and rejects it after 24 hours", async () => {
    const sceneWindow = area();
    const initial = await settle(service.loadWorldScene(sceneWindow));
    fetcher.mockImplementation(async () => new Response(null, { status: 503 }));
    vi.setSystemTime(NOW + service.SCENE_TTL_MS + 10_000);
    const retained = await settle(service.loadWorldScene(sceneWindow));
    expect(retained.data).toMatchObject({ fetchedAt: initial.data.fetchedAt, source: initial.data.source, roads: initial.data.roads });
    expect(retained.data.notes).toContain(SCENE_CACHED_NOTE);
    expect(retained.provenance).toEqual(initial.provenance);
    await settle(expect(service.loadWorldScene(area(-85.85))).rejects.toMatchObject({ status: 502 }));

    vi.setSystemTime(NOW + service.SCENE_LAST_GOOD_MS);
    await settle(expect(service.loadWorldScene(sceneWindow)).rejects.toMatchObject({ status: 502 }));
  });

  it("uses persistent data across process resets, permits revalidation and rejects over-age data", async () => {
    vi.stubEnv("VERCEL", "1");
    const sceneWindow = area();
    const initial = await settle(service.loadWorldScene(sceneWindow));
    expect(persistence.writes).toBe(2);
    expect(persistence.entries.size).toBe(2);
    for (const key of persistence.entries.keys()) {
      expect(key).toMatch(/[a-f\d]{64}/);
      expect(key).not.toContain(String(sceneWindow.bbox[0]));
    }
    vi.resetModules();
    service = await import("./sceneSource");
    fetcher.mockClear();
    const fromCache = await settle(service.loadWorldScene(sceneWindow));
    expect(fromCache.data).toEqual(initial.data);
    expect(fetcher).not.toHaveBeenCalled();

    fetcher.mockImplementation(async () => new Response(null, { status: 503 }));
    vi.setSystemTime(NOW + service.SCENE_LAST_GOOD_MS + 100);
    await settle(expect(service.loadWorldScene(sceneWindow)).rejects.toThrow(/expired/));
    expect(persistence.background).toHaveLength(1);
    await Promise.all(persistence.background);
    expect(persistence.writes).toBe(2);
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([VK, DRESEL]);
  });

  it("joins a persistent entry's refresh after it expires and returns the new live read even if its write fails", async () => {
    vi.stubEnv("VERCEL", "1");
    const sceneWindow = area();
    const initial = await settle(service.loadWorldScene(sceneWindow));
    expect(initial.data.fetchedAt).toBe(NOW);
    vi.resetModules();
    service = await import("./sceneSource");
    fetcher.mockClear();
    const later = NOW + service.SCENE_LAST_GOOD_MS + 10_000;
    vi.setSystemTime(later);
    persistence.wrongSizeOrWriteFailure = true;
    const updated = await settle(service.loadWorldScene(sceneWindow));
    await Promise.all(persistence.background);
    expect(updated.data.fetchedAt).toBe(later);
    expect(updated.data.notes).not.toContain(SCENE_CACHED_NOTE);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(persistence.writes).toBe(2);
  });

  it("returns late roads under the production deadline even when the optional footprint stream stalls", async () => {
    vi.stubEnv("VERCEL", "1");
    const optionalCancel = vi.fn();
    fetcher.mockImplementation(async (url, init) => {
      if (url === VK) return new Response(new ReadableStream());
      if (isBuilding(init)) return new Response(new ReadableStream({ cancel: optionalCancel }));
      await new Promise((resolve) => setTimeout(resolve, 17_000));
      return roadReply(MIRROR_DATE);
    });
    const result = await settle(service.loadWorldScene(area()));
    expect(result.data.fetchedAt).toBe(NOW + 37_000);
    expect(Date.parse(result.generatedAt)).toBeLessThan(NOW + 44_000);
    expect(result.data.notes).toContain(SCENE_BUILDINGS_UNAVAILABLE_NOTE);
    expect(result.data.roads).toHaveLength(1);
    expect(optionalCancel).toHaveBeenCalledOnce();
    expect(persistence.writes).toBe(1);
  });

  it("returns validated live results if a durable write fails without a second provider load", async () => {
    vi.stubEnv("VERCEL", "1");
    persistence.wrongSizeOrWriteFailure = true;
    const result = await settle(service.loadWorldScene(area()));
    expect(result.data.roads).toHaveLength(1);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(persistence.writes).toBe(0);
    expect(console.warn).toHaveBeenCalledWith("world.scene cache=unavailable");
  });

  it("keeps a live footprint when only its own durable write fails", async () => {
    vi.stubEnv("VERCEL", "1");
    persistence.failPart = "buildings";
    const first = await settle(service.loadWorldScene(area()));
    const second = await settle(service.loadWorldScene(area()));
    expect(first.data.buildings).toHaveLength(1);
    expect(second.data).toEqual(first.data);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(persistence.writes).toBe(1);
    expect([...persistence.entries.values()].map(({ value }) => (value as { part: string }).part)).toEqual(["roads"]);
  });

  it("does not re-run a rejected source request as a cache infrastructure failure", async () => {
    vi.stubEnv("VERCEL", "1");
    fetcher.mockImplementation(async () => new Response(null, { status: 400 }));
    await settle(expect(service.loadWorldScene(area())).rejects.toThrow(/rejected the scene query/));
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(persistence.writes).toBe(0);
  });
});
