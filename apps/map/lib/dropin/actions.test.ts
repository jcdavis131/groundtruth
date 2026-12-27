import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LayerFeature } from "@/lib/layers/types";

interface Flight {
  duration: number;
  destination: [number, number, number];
  orientation: { heading: number; pitch: number };
  complete: () => void;
  cancel: () => void;
}
const mocks = vi.hoisted(() => ({
  viewer: null as unknown,
  flyTo: vi.fn(),
  stopTeleport: vi.fn(),
  sampleTerrain: vi.fn(),
}));
const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;
vi.mock("@/lib/globe/cesium", () => ({
  getViewer: () => mocks.viewer,
  getCesium: () => ({
    Math: { toRadians: rad, toDegrees: deg },
    sampleTerrain: mocks.sampleTerrain,
    Cartesian2: class { constructor(public x: number, public y: number) {} },
    Cartesian3: { fromDegrees: (lon: number, lat: number, h: number) => [lon, lat, h] },
    Cartographic: {
      fromDegrees: (lon: number, lat: number) => ({ longitude: rad(lon), latitude: rad(lat) }),
      fromCartesian: ([lon, lat]: number[]) => ({ longitude: rad(lon), latitude: rad(lat) }),
    },
    EasingFunction: { QUADRATIC_IN_OUT: "inout" },
  }),
}));
vi.mock("@/lib/globe/camera", () => ({ flyTo: mocks.flyTo, stopFollowing: vi.fn() }));
vi.mock("@/lib/globe/registry", () => ({ getRenderer: () => undefined, allFeatures: () => [], allRenderers: () => [] }));
vi.mock("@/lib/live/teleportStore", () => ({ useTeleport: { getState: () => ({ stop: mocks.stopTeleport }) } }));

import { cancelDropIn, confirmCentre, divePose, dropInAt, dropInBusy, dropInClick, dropInFocus, notePointer, nudge, restoreDropIn, startDropIn } from "./actions";
import { IDLE, useDropIn } from "./store";
import { useFieldTrip } from "@/lib/fieldtrip/store";
import { useGlobe } from "@/lib/store/globe";
import { useHere } from "@/lib/whatshere/here";
import { useStrata } from "@/lib/fabric/strataStore";

const NYC = { lat: 40.75856, lon: -73.98553 };
let flights: Flight[] = [];
let hit: [number, number] | null = [NYC.lon, NYC.lat];
let reduced = false;
const assign = vi.fn();
const replaceState = vi.fn();
const stop = vi.fn();
const setView = vi.fn();
const zoomIn = vi.fn();
const zoomOut = vi.fn();
const cancelFlight = vi.fn(() => flights.at(-1)?.cancel());

function globe(height = 0) {
  return {
    camera: {
      heading: rad(45), pitch: rad(-80), positionCartographic: { height: 60_000, longitude: 0, latitude: 0 },
      setView, zoomIn, zoomOut, getPickRay: () => ({}), pickEllipsoid: () => hit, cancelFlight,
      flyTo: (f: Flight) => { flights.push(f); if (f.duration === 0) f.complete(); },
    },
    scene: { canvas: { clientWidth: 800, clientHeight: 600 }, globe: { show: true, pick: () => hit, ellipsoid: {}, getHeight: () => height } },
  };
}

describe("dropping in", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    flights = [];
    hit = [NYC.lon, NYC.lat];
    reduced = false;
    mocks.viewer = globe();
    useDropIn.setState(IDLE);
    useGlobe.getState().select(null);
    useHere.getState().set(null);
    useGlobe.getState().setView({ lon: -74, lat: 40.7, height: 60_000, heading: 45, pitch: -80 });
    vi.stubEnv("BREAKWATER_DROP_IN", "1");
    vi.stubGlobal("window", { matchMedia: () => ({ matches: reduced }), location: { assign, search: "" }, history: { state: { a: 1 }, replaceState }, stop });
    notePointer("mouse");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("does nothing at all when the setting is off", () => {
    vi.stubEnv("BREAKWATER_DROP_IN", "");
    startDropIn("mouse");
    dropInAt(NYC);
    expect(useDropIn.getState()).toEqual(IDLE);
    expect(dropInBusy()).toBe(false);
    expect(dropInClick({ x: 1, y: 1 })).toBe(false);
    expect(flights).toHaveLength(0);
  });

  describe("to a place the map has not shown", () => {
    const BOULDER = { lat: 40.018, lon: -105.278 };
    const unseen = () => {
      const viewer = globe();
      viewer.scene.globe.getHeight = () => undefined as unknown as number;
      mocks.viewer = viewer;
    };
    afterEach(() => { vi.useRealTimers(); });

    it("reads the ground first, so the dive ends above it", async () => {
      unseen();
      mocks.sampleTerrain.mockResolvedValue([{ height: 1_650 }]);
      dropInAt(BOULDER);
      expect(dropInBusy()).toBe(true);
      await vi.waitFor(() => expect(flights).toHaveLength(1));
      expect(flights[0].destination[2]).toBe(divePose(BOULDER, 45, 1_650).height);
    });

    it("does not trust the coarse ground seen from far above", async () => {
      const viewer = globe(300);
      viewer.camera.positionCartographic.height = 9_000_000;
      mocks.viewer = viewer;
      mocks.sampleTerrain.mockResolvedValue([{ height: 1_650 }]);
      dropInAt(BOULDER);
      await vi.waitFor(() => expect(flights).toHaveLength(1));
      expect(flights[0].destination[2]).toBe(divePose(BOULDER, 45, 1_650).height);
    });

    it("goes by what is seen where photo tiles stand in for the globe", () => {
      const viewer = globe();
      viewer.camera.positionCartographic.height = 9_000_000;
      Object.assign(viewer.scene, { sampleHeight: () => 1_640, sampleHeightSupported: true });
      viewer.scene.globe.show = false;
      mocks.viewer = viewer;
      mocks.sampleTerrain.mockResolvedValue([{ height: 0 }]);
      dropInAt(BOULDER);
      expect(flights).toHaveLength(1);
      expect(flights[0].destination[2]).toBe(divePose(BOULDER, 45, 1_640).height);
    });

    it("dives all the same when the ground does not come", async () => {
      vi.useFakeTimers();
      unseen();
      mocks.sampleTerrain.mockReturnValue(new Promise(() => {}));
      dropInAt(BOULDER);
      await vi.advanceTimersByTimeAsync(1_400);
      expect(flights).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(200);
      expect(flights).toHaveLength(1);
    });

    it("stays put when the visitor cancels while it asks", async () => {
      unseen();
      let answer!: (v: unknown) => void;
      mocks.sampleTerrain.mockReturnValue(new Promise((done) => { answer = done; }));
      dropInAt(BOULDER);
      cancelDropIn();
      answer([{ height: 1_650 }]);
      await new Promise((r) => setTimeout(r, 0));
      expect(flights).toHaveLength(0);
      expect(useDropIn.getState()).toEqual(IDLE);
    });
  });

  it("opens the page this app serves, and anywhere but past 80 degrees and on the 180 degree line", () => {
    vi.stubEnv("BREAKWATER_DROP_IN", "page");
    dropInAt({ lat: 85, lon: -0.089 });
    expect(useDropIn.getState()).toEqual(IDLE);
    startDropIn("mouse");
    hit = [180, 51.5136];
    expect(dropInClick({ x: 10, y: 10 })).toBe(true);
    expect(useDropIn.getState()).toMatchObject({ phase: "aiming", missed: true });
    expect(flights).toHaveLength(0);
    hit = [-0.089, 51.5136];
    dropInClick({ x: 10, y: 10 });
    flights[0].complete();
    expect(assign.mock.calls[0][0]).toMatch(/^\/drop\/index\.html\?lat=51\.51360&lon=-0\.08900&/);
  });

  it("lets the visitor pick when the place on screen has no streets to open", () => {
    vi.stubEnv("BREAKWATER_DROP_IN", "page");
    useHere.getState().set({ lat: 88, lon: 2.3522 } as never);
    startDropIn("mouse");
    expect(useDropIn.getState().phase).toBe("aiming");
  });

  it("lets the visitor pick when asked to, whatever is on screen", () => {
    useHere.getState().set({ lon: 2.35, lat: 48.85, seq: 1, parts: {} });
    startDropIn("mouse", true);
    expect(useDropIn.getState().phase).toBe("aiming");
  });

  it("looks the way a starting place asks, else the way the map looks", () => {
    dropInAt(NYC, 300);
    expect(deg(flights[0].orientation.heading)).toBeCloseTo(300, 9);
    flights[0].complete();
    expect(new URL(assign.mock.calls[0][0], "https://map.example").searchParams.get("hd")).toBe("300");
    useDropIn.setState(IDLE);
    dropInAt(NYC);
    expect(deg(flights[1].orientation.heading)).toBeCloseTo(45, 9);
  });

  it("has the focus only while it is on", () => {
    const bar = {};
    vi.stubGlobal("document", { querySelector: (q: string) => (q === "[data-drop-in]" ? bar : null) });
    expect(dropInFocus()).toBeNull();
    startDropIn("keys");
    expect(dropInFocus()).toBe(bar);
  });

  it("leaves clicks to the map until it is started", () => {
    expect(dropInClick({ x: 1, y: 1 })).toBe(false);
  });

  it("dives to 300 m over the clicked spot, then opens the game with the way back", () => {
    startDropIn("mouse");
    expect(dropInBusy()).toBe(true);
    expect(dropInClick({ x: 10, y: 10 })).toBe(true);
    expect(flights).toHaveLength(1);
    expect(flights[0].destination[2]).toBe(300);
    expect(flights[0].duration).toBeGreaterThan(1);
    expect(assign).not.toHaveBeenCalled();
    // The map moves during the dive; the way back is the view the visitor left.
    useGlobe.getState().setView({ ...NYC, lon: -73.9, height: 310, heading: 45, pitch: -55 });
    flights[0].complete();
    expect(useDropIn.getState().phase).toBe("leaving");
    expect(assign).toHaveBeenCalledOnce();
    const url = new URL(assign.mock.calls[0][0], "https://map.example");
    expect(url.pathname).toBe("/breakwater/index.html");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ lat: "40.75856", lon: "-73.98553", h: "300", hd: "45", p: "-55" });
    expect(url.searchParams.get("from")).toMatch(/^\/\?lat=40\.7000&lon=-74\.0000&h=60000&hd=45&p=-80/);
    // The browser's Back button lands on the same view.
    expect(replaceState).toHaveBeenCalledWith({ a: 1 }, "", url.searchParams.get("from"));
  });

  it("jumps instead of flying under reduced motion", () => {
    reduced = true;
    startDropIn("mouse");
    dropInClick({ x: 10, y: 10 });
    expect(flights[0].duration).toBe(0);
    expect(assign).toHaveBeenCalledOnce();
  });

  it("stands the camera on the ground it finds, not on sea level", () => {
    mocks.viewer = globe(1600);
    dropInAt(NYC);
    expect(flights[0].destination[2]).toBe(1900);
    expect(divePose(NYC, 0, 1600).back).toBeCloseTo(300 / Math.tan(rad(55)), 6);
    expect(divePose({ lat: -48, lon: -123 }, 0, -4000).height).toBe(300);
    expect(divePose(NYC, 0, undefined).height).toBe(300);
  });

  it("a click beside the globe asks again and never opens the game", () => {
    hit = null;
    startDropIn("mouse");
    expect(dropInClick({ x: 1, y: 1 })).toBe(true);
    confirmCentre();
    expect(useDropIn.getState()).toMatchObject({ phase: "aiming", missed: true });
    expect(flights).toHaveLength(0);
    dropInAt({ lat: NaN, lon: 0 });
    expect(assign).not.toHaveBeenCalled();
  });

  it("goes straight down to a selected place, or to an open What's here point", () => {
    const f = { type: "Feature", geometry: { type: "Point", coordinates: [-97, 30] }, properties: { id: "a", name: "A", source: "USGS", layer: "water" } } as LayerFeature;
    useGlobe.getState().select({ layer: "water", id: "a" }, f);
    startDropIn("mouse");
    expect(useDropIn.getState()).toMatchObject({ phase: "diving", spot: { lon: -97, lat: 30 } });
    cancelDropIn();
    useGlobe.getState().select(null);
    useHere.getState().set({ lon: 2.35, lat: 48.85, seq: 1, parts: {} });
    startDropIn("mouse");
    expect(useDropIn.getState()).toMatchObject({ phase: "diving", spot: { lon: 2.35, lat: 48.85 } });
  });

  it("a finger's tap brings the spot under the target; the button drops in at the centre", () => {
    startDropIn("touch");
    notePointer("touch");
    expect(dropInClick({ x: 10, y: 10 })).toBe(true);
    expect(useDropIn.getState().phase).toBe("aiming");
    expect(mocks.flyTo).toHaveBeenCalledWith(expect.closeTo(NYC.lon, 9), expect.closeTo(NYC.lat, 9), expect.objectContaining({ height: 60_000 }));
    confirmCentre();
    expect(useDropIn.getState()).toMatchObject({ phase: "diving" });
  });

  it("arrow keys move the map the way the screen points, and only while aiming", () => {
    nudge("up");
    expect(setView).not.toHaveBeenCalled();
    startDropIn("mouse");
    // The camera looks north-east, so up is north-east and right is south-east.
    nudge("up");
    let [lon, lat] = setView.mock.lastCall![0].destination;
    expect([lon > 0, lat > 0]).toEqual([true, true]);
    nudge("right");
    [lon, lat] = setView.mock.lastCall![0].destination;
    expect([lon > 0, lat < 0]).toEqual([true, true]);
    expect(useDropIn.getState().aim).toBe("keys");
    nudge("in");
    nudge("out");
    expect([zoomIn.mock.calls.length, zoomOut.mock.calls.length]).toEqual([1, 1]);
  });

  it("cancels a dive: the flight stops and a late landing opens nothing", () => {
    dropInAt(NYC);
    cancelDropIn();
    expect(cancelFlight).toHaveBeenCalled();
    expect(useDropIn.getState()).toEqual(IDLE);
    flights[0].complete();
    expect(assign).not.toHaveBeenCalled();
    // A cancelled dive's callbacks do not touch the next one.
    dropInAt(NYC);
    flights[0].complete();
    flights[0].cancel();
    expect(useDropIn.getState().phase).toBe("diving");
    expect(assign).not.toHaveBeenCalled();
  });

  it("stands down when something else takes the camera", () => {
    dropInAt(NYC);
    flights[0].cancel();
    expect(useDropIn.getState()).toEqual(IDLE);
  });

  it("cancelling while the page loads stops the load", () => {
    dropInAt(NYC);
    flights[0].complete();
    cancelDropIn();
    expect(stop).toHaveBeenCalledOnce();
    expect(useDropIn.getState()).toEqual(IDLE);
  });

  it("puts the map back when the browser restores the page it left", () => {
    dropInAt(NYC);
    flights[0].complete();
    restoreDropIn();
    expect(useDropIn.getState()).toEqual(IDLE);
    expect(mocks.flyTo).toHaveBeenCalledWith(-74, 40.7, expect.objectContaining({ height: 60_000, headingDeg: 45, pitchDeg: -80, durationS: 0 }));
    mocks.flyTo.mockClear();
    restoreDropIn();
    expect(mocks.flyTo).not.toHaveBeenCalled();
  });

  it("parks the other modes that own a click", () => {
    useFieldTrip.getState().start({ lon: -97, lat: 30 }, []);
    useGlobe.getState().setTour({ active: true });
    useStrata.setState({ picking: true });
    startDropIn("mouse");
    expect(useFieldTrip.getState().open).toBe(false);
    expect(useGlobe.getState().tour.active).toBe(false);
    expect(useStrata.getState().picking).toBe(false);
    expect(mocks.stopTeleport).toHaveBeenCalled();
    cancelDropIn();
    useGlobe.getState().setMeasure({ mode: "distance" });
    startDropIn("mouse");
    expect(useGlobe.getState().measure.mode).toBe("off");
  });

  it("needs a globe", () => {
    mocks.viewer = null;
    startDropIn("mouse");
    dropInAt(NYC);
    expect(useDropIn.getState()).toEqual(IDLE);
  });
});
