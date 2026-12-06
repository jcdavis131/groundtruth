import { afterEach, describe, expect, it, vi } from "vitest";
import { useGlobe } from "@/lib/store/globe";
import { refreshLiveWorld, startLiveWorld } from "./actions";
import { parseSceneWindow, type SceneTerrain, type WorldScene } from "./scene";
import { useLiveWorldSession } from "./session";
import { useWorldModel } from "./store";
import { unavailableTerrain } from "./terrain";
import { buildingReceipt } from "./buildingReceipt";
import { SCENE_BUILDINGS_BACKUP_NOTE, SCENE_BUILDINGS_CACHED_NOTE, SCENE_BUILDINGS_SOURCE_PREFIX, SCENE_BUILDINGS_UNAVAILABLE_NOTE } from "./sceneNotices";

vi.mock("@/lib/globe/cesium", () => ({ getViewer: () => ({ camera: { cancelFlight() {} } }) }));
vi.mock("@/lib/globe/camera", () => ({ flyTo: vi.fn(), stopFollowing: vi.fn() }));
vi.mock("@/lib/globe/clock", () => ({ goLive: () => useGlobe.getState().setClock({ offsetMs: 0, multiplier: 1, animate: true, timeMachine: false }) }));

const scene: WorldScene = {
  schema: "arxiviq.scene/1", origin: { lon: -98.34, lat: 29.28 }, radiusM: 1000,
  bbox: [-98.36, 29.27, -98.32, 29.29], fetchedAt: 1000,
  source: { name: "OSM", publisher: "OpenStreetMap contributors", url: "https://www.openstreetmap.org/", license: "https://www.openstreetmap.org/copyright", observedAt: null },
  roads: [{ id: "road", nodeIds: [1, 2], coordinates: [[-98.341, 29.28], [-98.339, 29.28]], highway: "residential", oneway: "both", bridge: false, level: null }], buildings: [], notes: [], complete: false,
};
const window = parseSceneWindow(new URLSearchParams({ lon: "-98.34", lat: "29.28", radius: "1000" }));
if (!("window" in window)) throw new Error("Invalid test region");
const measured: WorldScene = {
  ...scene, ...window.window, schema: "arxiviq.scene/2",
  roads: scene.roads.map((road) => ({ ...road, widthM: null, widthSource: "unknown", tunnel: false })),
};
const terrain: SceneTerrain = {
  ...unavailableTerrain(measured, 1000, "The fixture terrain is available."), status: "ready", fetchedAt: 1000,
  grid: { width: 2, height: 2, bbox: measured.bbox, elevationsM: [180, 181, 182, 183] },
  geoid: { model: "GEOID18", offsetsM: [-25, -25, -25, -25], errorM: 0.1, fetchedAt: 1000, sourceUrl: "https://www.ngs.noaa.gov/web_services/geoid.shtml" },
};

function openAtFixture() {
  useGlobe.getState().setView({ ...useGlobe.getState().view, ...scene.origin });
  startLiveWorld();
}

describe("live world scene requests", () => {
  afterEach(() => {
    useLiveWorldSession.getState().close();
    vi.unstubAllGlobals();
  });

  it("requests the fixed bounded area and keeps a usable scene on refresh failure", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ data: scene })).mockResolvedValueOnce(new Response(null, { status: 502 }))
      .mockResolvedValueOnce(new Response(null, { status: 502 })).mockResolvedValueOnce(new Response(null, { status: 502 }));
    vi.stubGlobal("fetch", fetch);
    useGlobe.getState().setClock({ timeMachine: true, offsetMs: -1000 });
    openAtFixture();
    await vi.waitFor(() => expect(useLiveWorldSession.getState().request).toBe("ready"));
    expect(fetch.mock.calls[0][0]).toBe("/api/world/scene?lon=-98.34&lat=29.28&radius=1000");
    expect(useGlobe.getState().layers.weather).toBe(true);
    expect(useGlobe.getState().clock).toMatchObject({ timeMachine: false, offsetMs: 0 });
    expect(useLiveWorldSession.getState().drive).toBeNull();

    await refreshLiveWorld();

    expect(fetch).toHaveBeenCalledTimes(4);
    expect(useLiveWorldSession.getState()).toMatchObject({ request: "stale", scene, message: "The road and building source did not answer (502)." });
  });

  it("joins both source responses in one exported scene and retains terrain on a failed refresh", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ data: measured })).mockResolvedValueOnce(Response.json({ data: terrain }))
      .mockResolvedValueOnce(Response.json({ data: { ...measured, fetchedAt: 2000 } })).mockRejectedValueOnce(new TypeError("network"));
    vi.stubGlobal("fetch", fetch);
    openAtFixture();
    await vi.waitFor(() => expect(useLiveWorldSession.getState().request).toBe("ready"));
    expect(fetch.mock.calls[1][0]).toBe("/api/world/terrain?lon=-98.34&lat=29.28&radius=1000");
    const first = useWorldModel.getState().frame!;
    const { graph, drive } = useLiveWorldSession.getState();
    expect(first.scene).toMatchObject({ schema: "arxiviq.scene/2", terrain });
    expect(drive).not.toBeNull();

    await refreshLiveWorld();

    const refreshed = useWorldModel.getState().frame!;
    expect(refreshed.revision).toBe(first.revision + 1);
    expect(refreshed.scene?.terrain).toMatchObject({ status: "stale", fetchedAt: terrain.fetchedAt, grid: terrain.grid, geoid: terrain.geoid });
    expect(refreshed.scene?.terrain?.checkedAt).toBeGreaterThan(terrain.checkedAt);
    expect(useLiveWorldSession.getState().graph).toBe(graph);
    expect(useLiveWorldSession.getState().drive).toBe(drive);
  });

  it("publishes unavailable coverage when the terrain grid belongs to a different window", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ data: measured }))
      .mockResolvedValueOnce(Response.json({ data: { ...terrain, grid: { ...terrain.grid, bbox: [-120, 24, -66, 45] } } }));
    vi.stubGlobal("fetch", fetch);
    openAtFixture();
    await vi.waitFor(() => expect(useLiveWorldSession.getState().request).toBe("ready"));
    expect(useLiveWorldSession.getState()).toMatchObject({ drive: null, scene: { terrain: { status: "unavailable", grid: null } } });
    expect(useWorldModel.getState().frame?.scene?.terrain?.status).toBe("unavailable");
  });

  it("forwards independent building recovery to the native frame without resetting the trip", async () => {
    const base = Date.now() - 10_000;
    const note = (at: number, provider: string) => `${SCENE_BUILDINGS_SOURCE_PREFIX}${provider}; OSM database date 2026-12-05T21:22:02Z; retrieved ${new Date(at).toISOString()}.`;
    const initial: WorldScene = {
      ...measured, fetchedAt: base + 5000,
      buildings: [{ id: "osm:way:102", rings: [[[-98.34, 29.28], [-98.339, 29.28], [-98.34, 29.281], [-98.34, 29.28]]], heightM: null, heightSource: "unknown" }],
      notes: [note(base + 1000, "Dresel Systems"), SCENE_BUILDINGS_BACKUP_NOTE],
    };
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ data: initial })).mockResolvedValueOnce(Response.json({ data: terrain }))
      .mockResolvedValueOnce(Response.json({ data: { ...initial, fetchedAt: base + 8000, buildings: [], notes: [SCENE_BUILDINGS_UNAVAILABLE_NOTE] } })).mockResolvedValueOnce(Response.json({ data: terrain }))
      .mockResolvedValueOnce(Response.json({ data: { ...initial, fetchedAt: base + 6000, buildings: initial.buildings.map((b) => ({ ...b, heightM: 18, heightSource: "published" })), notes: [note(base + 9000, "VK")] } })).mockResolvedValueOnce(Response.json({ data: terrain }));
    vi.stubGlobal("fetch", fetch);
    openAtFixture();
    await vi.waitFor(() => expect(useLiveWorldSession.getState().request).toBe("ready"));
    const { graph, drive } = useLiveWorldSession.getState();
    await refreshLiveWorld();
    expect(useWorldModel.getState().frame?.scene?.buildings).toEqual(initial.buildings);
    expect(useWorldModel.getState().frame?.scene?.notes).toContain(SCENE_BUILDINGS_CACHED_NOTE);
    expect(useLiveWorldSession.getState().scene?.fetchedAt).toBe(base + 8000);
    await refreshLiveWorld();
    const updated = useWorldModel.getState().frame!.scene!;
    expect(updated.fetchedAt).toBe(base + 8000);
    expect(updated.buildings[0]).toMatchObject({ heightM: 18, heightSource: "published" });
    expect(buildingReceipt(updated)).toMatchObject({ provider: "VK", fetchedAt: base + 9000 });
    expect(updated.notes).not.toContain(SCENE_BUILDINGS_CACHED_NOTE);
    expect(updated.notes).not.toContain(SCENE_BUILDINGS_BACKUP_NOTE);
    expect(useLiveWorldSession.getState().graph).toBe(graph);
    expect(useLiveWorldSession.getState().drive).toEqual(drive);
  });

  it("keeps the stale road status when a later cache response is older than the retained scene", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ data: { ...measured, fetchedAt: 2000 } })).mockResolvedValueOnce(Response.json({ data: terrain }))
      .mockResolvedValueOnce(new Response(null, { status: 502 })).mockResolvedValueOnce(Response.json({ data: terrain }))
      .mockResolvedValueOnce(Response.json({ data: measured })).mockResolvedValueOnce(Response.json({ data: { ...terrain, fetchedAt: 3000, checkedAt: 3000 } }))
      .mockResolvedValueOnce(Response.json({ data: { ...measured, fetchedAt: 4000 } })).mockResolvedValueOnce(Response.json({ data: terrain }));
    vi.stubGlobal("fetch", fetch);
    openAtFixture();
    await vi.waitFor(() => expect(useLiveWorldSession.getState().request).toBe("ready"));
    const drive = useLiveWorldSession.getState().drive;
    await refreshLiveWorld();
    expect(useLiveWorldSession.getState().request).toBe("stale");
    await refreshLiveWorld();
    expect(useLiveWorldSession.getState()).toMatchObject({ request: "stale", scene: { fetchedAt: 2000, terrain: { fetchedAt: 3000 } }, message: "The road and building source did not answer (502)." });
    expect(useLiveWorldSession.getState().drive).toEqual(drive);
    expect(useWorldModel.getState().frame?.scene?.notes).toContain("Geometry refresh failed; retaining the previous source scene.");
    await refreshLiveWorld();
    expect(useLiveWorldSession.getState()).toMatchObject({ request: "ready", message: null, scene: { fetchedAt: 4000 } });
  });

  it("aborts when closing through the session store and discards an old response", async () => {
    let resolveOld!: (response: Response) => void;
    const fetch = vi.fn()
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveOld = resolve; }))
      .mockResolvedValueOnce(new Response(null, { status: 502 }))
      .mockResolvedValueOnce(Response.json({ data: { ...scene, fetchedAt: 2000 } }))
      .mockResolvedValueOnce(new Response(null, { status: 502 }));
    vi.stubGlobal("fetch", fetch);
    openAtFixture();
    const signal = fetch.mock.calls[0][1].signal as AbortSignal;
    useLiveWorldSession.getState().close();
    expect(signal.aborted).toBe(true);
    openAtFixture();
    await vi.waitFor(() => expect(useLiveWorldSession.getState().scene?.fetchedAt).toBe(2000));
    resolveOld(Response.json({ data: scene }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(useLiveWorldSession.getState().scene?.fetchedAt).toBe(2000);
  });

  it("offers relocation without a source request outside the shared projection bounds", () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    useGlobe.getState().setView({ ...useGlobe.getState().view, lon: 0, lat: 89 });
    startLiveWorld();
    expect(useLiveWorldSession.getState()).toMatchObject({ open: true, request: "error", scene: null });
    expect(fetch).not.toHaveBeenCalled();
  });
});
