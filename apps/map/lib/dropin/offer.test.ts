import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAscend } from "@/lib/fabric/strataClient";
import { useTeleport } from "@/lib/live/teleportStore";
import { useDrive } from "@/lib/store/drive";
import { useGlobe } from "@/lib/store/globe";
import { dropCell, sceneAddress } from "./city";
import { followCamera, useOffer } from "./offer";
import { dropInUrl } from "./url";
import { STILL_MS } from "./warm";

const RAD = Math.PI / 180;
const camera = vi.hoisted(() => ({ surface: null as [number, number] | null, ellipsoid: null as [number, number] | null, under: [0, 0] as [number, number], shown: true, tiles3d: null as [number, number] | null, height: 0, heading: 0, up: true, tiles: new Set<(left: number) => void>() }));

vi.mock("@/lib/globe/cesium", () => {
  const rad = ([lon, lat]: [number, number]) => ({ longitude: (lon * Math.PI) / 180, latitude: (lat * Math.PI) / 180 });
  const globe = {
    ellipsoid: {},
    get show() { return camera.shown; },
    pick: () => camera.surface ?? undefined,
    tileLoadProgressEvent: { addEventListener: (f: (left: number) => void) => { camera.tiles.add(f); return () => camera.tiles.delete(f); } },
  };
  return {
    getCesium: () => ({
      Math: { toDegrees: (r: number) => (r * 180) / Math.PI },
      Cartesian2: class {},
      Cartographic: { fromCartesian: (p: [number, number]) => rad(p) },
    }),
    getViewer: () => camera.up ? {
      scene: { globe, canvas: { clientWidth: 800, clientHeight: 600 }, pickPositionSupported: true, pickPosition: () => camera.tiles3d ?? undefined },
      camera: {
        getPickRay: () => ({}),
        pickEllipsoid: () => camera.ellipsoid ?? undefined,
        get positionCartographic() { return { ...rad(camera.under), height: camera.height }; },
        get heading() { return camera.heading * RAD; },
      },
    } : null,
  };
});

const asked = vi.fn((url: string, init: RequestInit) => { void url; void init; return Promise.resolve(new Response("{}")); });
const move = (patch: Partial<typeof camera>) => {
  Object.assign(camera, patch);
  useGlobe.getState().setView({ ...useGlobe.getState().view });
};
let stop = () => {};

beforeEach(() => {
  vi.useFakeTimers();
  asked.mockClear();
  vi.stubGlobal("fetch", asked);
  vi.stubGlobal("document", { visibilityState: "visible" });
  vi.stubGlobal("navigator", {});
  Object.assign(camera, { surface: [-97.7431, 30.2672], ellipsoid: [-97.7431, 30.29], under: [-97.7431, 30.25], height: 5_000, heading: 90, up: true, shown: true, tiles3d: null });
});
afterEach(() => {
  stop();
  useDrive.getState().stop();
  useTeleport.setState({ active: false });
  useAscend.setState({ active: false });
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("following the globe's camera", () => {
  it("offers the point on the drawn surface, then the ellipsoid, then the ground below", () => {
    stop = followCamera();
    const lat = () => { const { offer } = useOffer.getState(); return offer.state === "ready" ? offer.target[1].toFixed(5) : offer.state; };
    expect(lat()).toBe("30.26720");
    move({ surface: null });
    expect(lat()).toBe("30.29000");
    move({ ellipsoid: null });
    expect(lat()).toBe("30.25000");
    move({ height: 3_000_000 });
    expect(lat()).toBe("too-high");
  });

  it("reads the 3D tiles while they stand in for the globe", () => {
    Object.assign(camera, { shown: false, tiles3d: [-97.75, 30.26], surface: null });
    stop = followCamera();
    expect(useOffer.getState().offer).toMatchObject({ target: [-97.75, 30.26].map((x) => expect.closeTo(x, 9)) });
  });

  it("asks for no streets when the build opens the separate game", async () => {
    vi.stubEnv("BREAKWATER_DROP_IN", "1");
    stop = followCamera();
    await vi.advanceTimersByTimeAsync(STILL_MS);
    vi.unstubAllEnvs();
    expect(useOffer.getState().offer.state).toBe("ready");
    expect(asked).not.toHaveBeenCalled();
  });

  it("does nothing until there is a globe, and takes the offer back when stopped", () => {
    camera.up = false;
    stop = followCamera();
    expect(useOffer.getState().offer.state).toBe("no-view");
    move({ up: true });
    expect(useOffer.getState().offer.state).toBe("ready");
    stop();
    expect(useOffer.getState().offer.state).toBe("no-view");
    move({ height: 4_000 });
    expect(useOffer.getState().offer.state).toBe("no-view");
  });

  it("warms a low, still view and not a high one that is still on offer", async () => {
    camera.height = 60_000;
    stop = followCamera();
    expect(useOffer.getState().offer.state).toBe("ready");
    await vi.advanceTimersByTimeAsync(STILL_MS);
    expect(asked).not.toHaveBeenCalled();
    move({ height: 5_000 });
    await vi.advanceTimersByTimeAsync(STILL_MS);
    expect(asked.mock.calls.map(([url]) => url)).toEqual([
      "/api/world/scene?lat=30.2715&lon=-97.7444&radius=560",
    ]);
  });

  it("asks for the cell the opened page will use, not the one the exact point is in", async () => {
    camera.surface = camera.under = [-101.11200125148147, 47.142143047480914];
    stop = followCamera();
    await vi.advanceTimersByTimeAsync(STILL_MS);
    const { offer } = useOffer.getState();
    const [lon, lat] = offer.state === "ready" ? offer.target : [NaN, NaN];
    const params = new URL(dropInUrl({ lat, lon }, { h: 300, hd: 0, p: -55 }, "/")!, "https://x.test").searchParams;
    const page = dropCell([Number(params.get("lon")), Number(params.get("lat"))]);
    expect(asked.mock.calls.map(([url]) => url)).toEqual([sceneAddress(page)]);
  });

  it("follows the ground when it sharpens under a camera that has stopped", () => {
    stop = followCamera();
    camera.surface = [-97.75, 30.26];
    for (const tell of camera.tiles) tell(3);
    expect(useOffer.getState().offer).toMatchObject({ target: [-97.7431, 30.2672].map((x) => expect.closeTo(x, 9)) });
    for (const tell of camera.tiles) tell(0);
    expect(useOffer.getState().offer).toMatchObject({ target: [-97.75, 30.26].map((x) => expect.closeTo(x, 9)) });
    move({ height: 4_000 });
    expect(camera.tiles.size).toBe(1);
    stop();
    expect(camera.tiles.size).toBe(0);
  });

  it("does not take arriving tiles for a moving camera", async () => {
    stop = followCamera();
    for (let i = 0; i < 4; i++) {
      await vi.advanceTimersByTimeAsync(STILL_MS / 4);
      for (const tell of camera.tiles) tell(0);
    }
    expect(asked).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["driving", () => useDrive.getState().start()],
    ["ascending", () => useAscend.setState({ active: true })],
    ["teleporting", () => useTeleport.setState({ active: true })],
  ])("stops waiting when %s takes the camera", async (_mode, begin) => {
    stop = followCamera();
    begin();
    await vi.advanceTimersByTimeAsync(STILL_MS);
    expect(asked).not.toHaveBeenCalled();
  });

  it("stays quiet when the browser asks to save data", async () => {
    vi.stubGlobal("navigator", { connection: { saveData: true, effectiveType: "4g" } });
    stop = followCamera();
    await vi.advanceTimersByTimeAsync(STILL_MS);
    expect(asked).not.toHaveBeenCalled();
  });
});
