import { afterEach, describe, expect, it, vi } from "vitest";
import { useGlobe } from "@/lib/store/globe";
import { refreshLiveWorld, startLiveWorld } from "./actions";
import type { WorldScene } from "./scene";
import { useLiveWorldSession } from "./session";

vi.mock("@/lib/globe/cesium", () => ({ getViewer: () => ({ camera: { cancelFlight() {} } }) }));
vi.mock("@/lib/globe/camera", () => ({ flyTo: vi.fn(), stopFollowing: vi.fn() }));
vi.mock("@/lib/globe/clock", () => ({ goLive: () => useGlobe.getState().setClock({ offsetMs: 0, multiplier: 1, animate: true, timeMachine: false }) }));

const scene: WorldScene = {
  schema: "arxiviq.scene/1", origin: { lon: -98.34, lat: 29.28 }, radiusM: 1000,
  bbox: [-98.36, 29.27, -98.32, 29.29], fetchedAt: 1000,
  source: { name: "OSM", publisher: "OpenStreetMap contributors", url: "https://www.openstreetmap.org/", license: "https://www.openstreetmap.org/copyright", observedAt: null },
  roads: [{ id: "road", nodeIds: [1, 2], coordinates: [[-98.341, 29.28], [-98.339, 29.28]], highway: "residential", oneway: "both", bridge: false, level: null }], buildings: [], notes: [], complete: false,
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
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ data: scene })).mockResolvedValueOnce(new Response(null, { status: 502 }));
    vi.stubGlobal("fetch", fetch);
    useGlobe.getState().setClock({ timeMachine: true, offsetMs: -1000 });
    openAtFixture();
    await vi.waitFor(() => expect(useLiveWorldSession.getState().request).toBe("ready"));
    expect(fetch.mock.calls[0][0]).toBe("/api/world/scene?lon=-98.34&lat=29.28&radius=1000");
    expect(useGlobe.getState().layers.weather).toBe(true);
    expect(useGlobe.getState().clock).toMatchObject({ timeMachine: false, offsetMs: 0 });
    expect(useLiveWorldSession.getState().drive).not.toBeNull();

    await refreshLiveWorld();

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(useLiveWorldSession.getState()).toMatchObject({ request: "stale", scene, message: "The road and building source did not answer (502)." });
  });

  it("aborts when closing through the session store and discards an old response", async () => {
    let resolveOld!: (response: Response) => void;
    const fetch = vi.fn()
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveOld = resolve; }))
      .mockResolvedValueOnce(Response.json({ data: { ...scene, fetchedAt: 2000 } }));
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
