import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseSceneWindow } from "./scene";
import { SCENE_BACKUP_NOTE, SCENE_BUILDINGS_UNAVAILABLE_NOTE, SCENE_CACHED_NOTE } from "./sceneNotices";

const persistence = vi.hoisted(() => ({
  entries: new Map<string, { value: unknown; storedAt: number }>(),
  writes: 0,
  wrongSizeOrWriteFailure: false,
  background: [] as Promise<unknown>[],
}));

vi.mock("next/cache", () => ({
  unstable_cache: (produce: (...args: unknown[]) => Promise<unknown>, keyParts: string[], options: { revalidate: number }) =>
    async (...args: unknown[]) => {
      const key = JSON.stringify([keyParts, args]);
      async function store() {
        const value = await produce(...args);
        if (persistence.wrongSizeOrWriteFailure) throw new Error("Fixture cache write failure");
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
    expect(fetcher).toHaveBeenCalledTimes(2);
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
    expect(fetcher.mock.calls.map(([url, init]) => [url, isBuilding(init)])).toEqual([[VK, false], [VK, true], [VK, false]]);
  });

  it("honors the shared provider cooldown when optional footprints return Retry-After", async () => {
    fetcher.mockImplementation(async (url, init) => {
      if (url === VK && isBuilding(init)) return new Response(null, { status: 503, headers: { "retry-after": "120" } });
      return isBuilding(init) ? buildingReply(MIRROR_DATE) : roadReply();
    });
    const first = await settle(service.loadWorldScene(area()));
    const second = await settle(service.loadWorldScene(area(-85.85)));
    expect(first.data.notes).toContain(SCENE_BUILDINGS_UNAVAILABLE_NOTE);
    expect(second.data.notes).toContain(SCENE_BACKUP_NOTE);
    expect(fetcher.mock.calls.map(([url, init]) => [url, isBuilding(init)])).toEqual([[VK, false], [VK, true], [DRESEL, false], [DRESEL, true]]);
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

  it("treats a dated empty result as an actual source response", async () => {
    fetcher.mockResolvedValueOnce(Response.json({ osm3s: { timestamp_osm_base: ROAD_DATE }, elements: [] }));
    const result = await settle(service.loadWorldScene(area()));
    expect(result.data.roads).toHaveLength(0);
    expect(result.data.source.observedAt).toBe(ROAD_DATE);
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
    const second = area(-85.85);
    let active = 0;
    let peak = 0;
    fetcher.mockImplementation(async (_url, init) => {
      active++;
      peak = Math.max(peak, active);
      if (!isBuilding(init) && fetcher.mock.calls.length === 2) await new Promise((resolve) => setTimeout(resolve, 12_000));
      active--;
      return isBuilding(init) ? buildingReply() : roadReply();
    });
    const first = service.loadWorldScene(area());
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
    expect(persistence.writes).toBe(1);
    const [persistentKey] = persistence.entries.keys();
    expect(persistentKey).toMatch(/[a-f\d]{64}/);
    expect(persistentKey).not.toContain(String(sceneWindow.bbox[0]));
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
    expect(persistence.writes).toBe(1);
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
    const later = NOW + service.SCENE_LAST_GOOD_MS + 100;
    vi.setSystemTime(later);
    persistence.wrongSizeOrWriteFailure = true;
    const updated = await settle(service.loadWorldScene(sceneWindow));
    await Promise.all(persistence.background);
    expect(updated.data.fetchedAt).toBe(later);
    expect(updated.data.notes).not.toContain(SCENE_CACHED_NOTE);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(persistence.writes).toBe(1);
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

  it("does not re-run a rejected source request as a cache infrastructure failure", async () => {
    vi.stubEnv("VERCEL", "1");
    fetcher.mockImplementation(async () => new Response(null, { status: 400 }));
    await settle(expect(service.loadWorldScene(area())).rejects.toThrow(/rejected the scene query/));
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(persistence.writes).toBe(0);
  });
});
