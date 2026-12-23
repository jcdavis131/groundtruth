import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LayerFeature } from "@/lib/layers/types";

type Heard = () => void;
type P3 = [lon: number, lat: number, height: number];
const mocks = vi.hoisted(() => ({
  viewer: null as unknown,
  flyTo: vi.fn(),
  stopTeleport: vi.fn(),
  blocks: vi.fn(),
  code: vi.fn(),
  hover: vi.fn(),
  tiles: vi.fn(),
  arm: vi.fn(),
  disarm: vi.fn(async () => {}),
}));
const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;
vi.mock("@/lib/globe/cesium", () => ({
  getViewer: () => mocks.viewer,
  getCesium: () => ({
    Math: { toRadians: rad, toDegrees: deg },
    Cartesian2: class { constructor(public x: number, public y: number) {} },
    Cartesian3: {
      fromDegrees: (lon: number, lat: number, h: number) => [lon, lat, h],
      clone: (p: P3) => [...p],
      distance: (a: P3, b: P3) => Math.hypot((a[0] - b[0]) * 1e5, (a[1] - b[1]) * 1e5, a[2] - b[2]),
    },
    Cartographic: {
      fromDegrees: (lon: number, lat: number) => ({ longitude: rad(lon), latitude: rad(lat) }),
      fromCartesian: ([lon, lat]: number[]) => ({ longitude: rad(lon), latitude: rad(lat) }),
    },
  }),
}));
vi.mock("@/lib/globe/camera", () => ({ flyTo: mocks.flyTo, stopFollowing: vi.fn() }));
vi.mock("@/lib/globe/registry", () => ({ getRenderer: () => undefined, allFeatures: () => [], allRenderers: () => [] }));
vi.mock("@/lib/live/teleportStore", () => ({ useTeleport: { getState: () => ({ stop: mocks.stopTeleport }) } }));
vi.mock("./cityWarm", () => ({ warmBlocks: mocks.blocks, warmCode: mocks.code, warmHover: mocks.hover, warmGround: mocks.tiles, afterHover: vi.fn() }));
vi.mock("./back", () => ({ armBack: mocks.arm, disarmBack: mocks.disarm }));

import { aimMoved, beenToCity, cancelDropIn, cityBefore, confirmCentre, diveEnd, dropInAt, dropInBusy, dropInClick, notePointer, nudge, openShared, restoreDropIn, RETURN_KEY, startAbove, startDropIn, takeReturnView } from "./work";
import { IDLE, useDropIn } from "./store";
import { useGlobe } from "@/lib/store/globe";
import { usePlay } from "@/lib/play/store";
import { useHere } from "@/lib/whatshere/here";
import { useStrata } from "@/lib/fabric/strataStore";

// The same latitude as New York, in Italy, and New York itself: the two pages open on either side.
const HERE = { lat: 40.75856, lon: 14.01447 };
const NYC = { lat: 40.75856, lon: -73.98553 };
let hit: [number, number] | null = [HERE.lon, HERE.lat];
let reduced = false;
let clock = 0;
let ground: number | undefined = 0;
const assign = vi.fn();
const replaceState = vi.fn();
const stop = vi.fn();
const zoomIn = vi.fn();
const zoomOut = vi.fn();
const setView = vi.fn();
const store = new Map<string, string>();

/** As much of a globe as a dive needs: a camera and two moments in every picture. */
function globe(at: P3 = [14, 40.7, 60_000], pitch = -80) {
  const event = () => {
    const heard = new Set<Heard>();
    return { heard, addEventListener: (f: Heard) => { heard.add(f); return () => heard.delete(f); } };
  };
  const camera = {
    heading: rad(45), pitch: rad(pitch), positionWC: at as P3,
    frustum: { fovy: rad(36) },
    get positionCartographic() { return { longitude: rad(this.positionWC[0]), latitude: rad(this.positionWC[1]), height: this.positionWC[2] }; },
    setView: (v: { destination: P3; orientation: { heading: number; pitch: number } }) => {
      setView(v);
      camera.positionWC = v.destination;
      camera.heading = v.orientation.heading;
      camera.pitch = v.orientation.pitch;
    },
    zoomIn, zoomOut, getPickRay: () => ({}), pickEllipsoid: () => hit, cancelFlight: vi.fn(),
  };
  return {
    camera,
    /** A picture asked for between two. */
    render: () => { picture(); },
    imageryLayers: { length: 0 },
    scene: {
      canvas: { clientWidth: 800, clientHeight: 600 },
      globe: { show: true, tilesLoaded: true, pick: () => hit, ellipsoid: { minimumRadius: 6.36e6 }, lightingFadeOutDistance: 1.2e5, lightingFadeInDistance: 3.5e5, getHeight: () => ground },
      screenSpaceCameraController: { enableInputs: true, enableCollisionDetection: true },
      preUpdate: event(), postRender: event(),
    },
  };
}
let g: ReturnType<typeof globe>;

/** Ground the globe swaps in while it draws the next picture: nobody can know of it before that. */
let swap: number | undefined;

/** One picture as the globe draws it: the camera's turn, the drawing, then what looks at the result. */
function picture() {
  for (const f of [...g.scene.preUpdate.heard]) f();
  if (swap !== undefined) ground = swap;
  swap = undefined;
  for (const f of [...g.scene.postRender.heard]) f();
}

/** Lets the globe draw for so many seconds; stops early when `until` says so. `seen` is what the screen then shows. */
async function draw(seconds: number, until: () => boolean = () => false, seen: () => void = () => {}) {
  for (let t = 0; t < seconds && !until(); t += 1 / 30) {
    clock += 1000 / 30;
    picture();
    await Promise.resolve();
    seen();
  }
  for (let i = 0; i < 5; i++) await Promise.resolve();
}
const left = () => assign.mock.calls.length > 0;
const opened = () => new URL(assign.mock.calls[0][0], "https://map.example");

describe("dropping in", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    store.clear();
    hit = [HERE.lon, HERE.lat];
    reduced = false;
    ground = 0;
    swap = undefined;
    clock = 1000;
    store.clear();
    mocks.viewer = g = globe();
    mocks.blocks.mockResolvedValue(true);
    mocks.code.mockResolvedValue(true);
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    useDropIn.setState(IDLE);
    useGlobe.getState().select(null);
    useHere.getState().set(null);
    useGlobe.getState().setView({ lon: 14, lat: 40.7, height: 60_000, heading: 45, pitch: -80 });
    vi.stubEnv("BREAKWATER_DROP_IN", "city");
    vi.stubGlobal("window", {
      matchMedia: () => ({ matches: reduced }), location: { assign, search: "", origin: "https://map.example" }, history: { state: { a: 1 }, replaceState }, stop,
      sessionStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) },
    });
    notePointer("mouse");
  });
  afterEach(() => {
    cancelDropIn();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("does nothing at all in a build without the city page", () => {
    vi.stubEnv("BREAKWATER_DROP_IN", "page");
    store.set(RETURN_KEY, JSON.stringify({ ...HERE, h: 200, hd: 0, p: -50 }));
    startDropIn("mouse");
    dropInAt(HERE);
    aimMoved({ x: 1, y: 1 });
    expect(openShared("?lat=1&lon=2&drop=1")).toBe(false);
    expect(takeReturnView()).toBe(false);
    expect(useDropIn.getState()).toEqual(IDLE);
    expect(dropInBusy()).toBe(false);
    expect(dropInClick({ x: 1, y: 1 })).toBe(false);
    for (const f of [setView, mocks.blocks, mocks.code, mocks.hover, mocks.arm]) expect(f).not.toHaveBeenCalled();
  });

  it("leaves clicks to the map until it is started", () => {
    expect(dropInClick({ x: 1, y: 1 })).toBe(false);
  });

  it("falls to 300 m over the clicked spot, then opens the city on exactly that view, with the way back", async () => {
    startDropIn("mouse");
    expect(dropInBusy()).toBe(true);
    // The page's files start while the visitor is still choosing.
    expect(mocks.code).toHaveBeenCalled();
    expect(dropInClick({ x: 10, y: 10 })).toBe(true);
    expect(mocks.blocks).toHaveBeenCalledWith(expect.objectContaining(HERE), expect.anything());
    await draw(1);
    expect(left()).toBe(false);
    expect(g.scene.screenSpaceCameraController.enableInputs).toBe(false);
    // The map moves during the dive; the way back is the view the visitor left.
    useGlobe.getState().setView({ ...HERE, height: 310, heading: 45, pitch: -55 });
    await draw(20, left);
    expect(useDropIn.getState().phase).toBe("leaving");
    expect(assign).toHaveBeenCalledOnce();
    const url = opened();
    expect(url.pathname).toBe("/city");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ lat: "40.75856", lon: "14.01447", h: "300", hd: "45", p: "-55", fv: "36", gz: "0", ve: "0.28" });
    // Backed off by 300 / tan 55 along the heading.
    expect(Number(url.searchParams.get("ce"))).toBeCloseTo(-148.6, 0);
    expect(Number(url.searchParams.get("cn"))).toBeCloseTo(-148.6, 0);
    // The last picture is the one the link describes.
    const last = diveEnd(HERE, 45, 0);
    expect(g.camera.positionWC).toEqual([last.lon, last.lat, last.height]);
    expect(deg(g.camera.pitch)).toBeCloseTo(-55, 9);
    expect(url.searchParams.get("from")).toMatch(/^\/\?lat=40\.7000&lon=14\.0000&h=60000&hd=45&p=-80/);
    // The browser's Back button lands on the same view, in one step.
    expect(mocks.arm).toHaveBeenCalledWith(url.searchParams.get("from"), expect.any(Function));
    expect(mocks.disarm).toHaveBeenCalled();
    expect(replaceState).toHaveBeenLastCalledWith({ a: 1 }, "", url.searchParams.get("from"));
  });

  it("opens the live page for a spot in the US, asks for nothing of the city there, and does not wait", async () => {
    for (const f of [mocks.blocks, mocks.code]) f.mockReturnValue(new Promise(() => {}));
    dropInAt(NYC);
    await draw(20, left);
    expect(assign).toHaveBeenCalledOnce();
    expect(opened().pathname).toBe("/drop/index.html");
    // What that page's own way in gives it, no more (./url).
    expect(Object.fromEntries(opened().searchParams)).toEqual({ lat: "40.75856", lon: "-73.98553", h: "300", hd: "45", p: "-55", from: expect.stringMatching(/^\/\?lat=/) });
    for (const f of [mocks.blocks, mocks.code]) expect(f).not.toHaveBeenCalled();
    expect(useDropIn.getState().phase).toBe("leaving");
  });

  it("only ever falls, and never stands still on the way", async () => {
    dropInAt(HERE);
    await draw(20, left);
    const heights = setView.mock.calls.map(([v]) => v.destination[2]);
    expect(heights.length).toBeGreaterThan(60);
    for (let i = 3; i < heights.length; i++) expect(heights[i]).toBeLessThan(heights[i - 1]);
  });

  it("glides on above a city that is late, says so, and goes down when it comes", async () => {
    let come: (ok: boolean) => void = () => {};
    mocks.blocks.mockReturnValue(new Promise((done) => { come = done; }));
    dropInAt(HERE);
    await draw(8);
    expect(left()).toBe(false);
    expect(useDropIn.getState()).toMatchObject({ phase: "diving", late: true });
    const high = g.camera.positionWC[2];
    await draw(1);
    expect(g.camera.positionWC[2]).toBeLessThan(high);
    expect(g.camera.positionWC[2]).toBeGreaterThan(300);
    come(true);
    await draw(4, left);
    expect(left()).toBe(true);
  });

  it("does not wait for ever: the city's page can say itself what is missing", async () => {
    mocks.blocks.mockReturnValue(new Promise(() => {}));
    dropInAt(HERE);
    await draw(25, left);
    expect(left()).toBe(true);
  });

  it("waits a moment for a sharp picture, not longer", async () => {
    g.scene.globe.tilesLoaded = false;
    dropInAt(HERE);
    await draw(20, left);
    const slow = clock;
    expect(left()).toBe(true);
    expect(useDropIn.getState().late).toBe(false);
    expect(slow).toBeLessThan(1000 + 12_000);
  });

  it("stays on the map and says so when there is no city page to go to", async () => {
    mocks.code.mockResolvedValue(false);
    dropInAt(HERE);
    await draw(3);
    expect(useDropIn.getState()).toMatchObject({ phase: "aiming", failed: true });
    expect(g.scene.screenSpaceCameraController.enableInputs).toBe(true);
    expect(left()).toBe(false);
  });

  it("jumps instead of falling under reduced motion", async () => {
    reduced = true;
    startDropIn("mouse");
    dropInClick({ x: 10, y: 10 });
    await draw(1, left);
    expect(new Set(setView.mock.calls.map(([v]) => v.destination[2]))).toEqual(new Set([300]));
    expect(left()).toBe(true);
    expect(opened().searchParams.has("ve")).toBe(false);
  });

  it("stands on the ground it finds, also when that is only known on the way", async () => {
    dropInAt(HERE);
    await draw(1);
    ground = 1600;
    await draw(20, left);
    expect(g.camera.positionWC[2]).toBeCloseTo(1900, 6);
    expect(opened().searchParams.get("h")).toBe("300");
    expect(opened().searchParams.get("gz")).toBe("1600");
  });

  // Austin and Bern: the ground's height is unknown (or a coarse guess) at first, and known at some moment of the way.
  it.each([[160, undefined], [540, undefined], [540, 0], [540, 300], [540, 900]])("is never under ground of %s m that was first taken for %s, however late the height comes", async (real, first) => {
    for (const from of [[HERE.lon, HERE.lat, 60_000], [HERE.lon, HERE.lat, 2500]] as P3[])
      for (let late = 0.25; late < 9; late += 0.25) {
        mocks.viewer = g = globe(from);
        assign.mockClear();
        ground = first;
        dropInAt(HERE);
        await draw(late, left);
        if (left()) {
          cancelDropIn();
          break;
        }
        ground = real;
        setView.mockClear();
        await draw(20, left);
        const lowest = Math.min(...setView.mock.calls.map(([v]) => v.destination[2]));
        expect(lowest, `known after ${late} s`).toBeGreaterThanOrEqual(real + 299);
        // The city starts on the very view the map ends with, and knows the ground the map drew.
        expect(g.camera.positionWC[2]).toBeCloseTo(real + 300, 6);
        expect(Math.abs(Number(opened().searchParams.get("gz")) - real)).toBeLessThanOrEqual(10);
        cancelDropIn();
      }
  });

  it("shows no picture from below when better heights come with that very picture", async () => {
    for (const late of [1.5, 2, 2.5, 2.75, 3, 3.25]) {
      mocks.viewer = g = globe([HERE.lon, HERE.lat, 60_000]);
      assign.mockClear();
      ground = 0;
      dropInAt(HERE);
      await draw(late, left);
      expect(left(), `after ${late} s`).toBe(false);
      swap = 1664;
      let shown = 0;
      await draw(20, left, () => {
        shown++;
        expect(g.camera.positionWC[2], `after ${late} s`).toBeGreaterThan(ground! + 299);
      });
      expect(shown).toBeGreaterThan(0);
      expect(opened().searchParams.get("gz")).toBe("1664");
      cancelDropIn();
    }
  });

  it("asks for no picture of its own while the ground stays below the camera", async () => {
    const render = vi.spyOn(g, "render");
    dropInAt(HERE);
    await draw(3);
    swap = 160;
    await draw(20, left);
    expect(left()).toBe(true);
    expect(render).not.toHaveBeenCalled();
  });

  it("takes up a small correction of the ground on the way, without a jolt, and a large one at once", async () => {
    const step = async (by: number) => {
      mocks.viewer = g = globe([HERE.lon, HERE.lat, 60_000]);
      ground = 100;
      dropInAt(HERE);
      await draw(3);
      const high = g.camera.positionWC[2];
      await draw(1 / 30);
      const next = g.camera.positionWC[2];
      ground = 100 + by * next;
      await draw(1 / 30);
      const jolt = (g.camera.positionWC[2] - next - (next - high)) / (by * next);
      cancelDropIn();
      return jolt;
    };
    expect(Math.abs(await step(0.02))).toBeLessThan(0.3);
    expect(await step(0.2)).toBeGreaterThan(0.9);
  });

  it("opens the city only from a picture that stands on the ground the link names", async () => {
    // The ground moves in the very picture the camera lands with.
    dropInAt(HERE);
    await draw(20, () => g.camera.positionWC[2] < 305);
    const until = clock;
    cancelDropIn();
    let checked = 0;
    for (let early = 0; early < 12; early++) {
      mocks.viewer = g = globe();
      assign.mockClear();
      ground = 0;
      const t0 = clock;
      dropInAt(HERE);
      await draw(20, () => left() || clock - t0 >= until - 1000 - early * 34 + 100);
      if (left()) {
        cancelDropIn();
        continue;
      }
      swap = 40;
      await draw(5, left);
      expect(g.camera.positionWC[2] - ground!, `${early} pictures early`).toBeCloseTo(300, 6);
      expect(opened().searchParams.get("gz")).toBe("40");
      checked++;
      cancelDropIn();
    }
    expect(checked).toBeGreaterThan(5);
  });

  it("goes on down from where a low camera is, not up to 300 m first", async () => {
    mocks.viewer = g = globe([HERE.lon, HERE.lat, 125], -50);
    dropInAt(HERE);
    // The map keeps its camera above 120 m, and would lift this one.
    expect(g.scene.screenSpaceCameraController.enableCollisionDetection).toBe(false);
    await draw(10, left);
    expect(Math.max(...setView.mock.calls.map(([v]) => v.destination[2]))).toBeLessThan(140);
    expect(opened().searchParams.get("h")).toBe("100");
  });

  it("ends looking the way a place asks for", async () => {
    dropInAt(HERE, 209);
    await draw(20, left);
    expect(opened().searchParams.get("hd")).toBe("209");
  });

  it("a click beside the globe asks again and never opens the city", () => {
    hit = null;
    startDropIn("mouse");
    expect(dropInClick({ x: 1, y: 1 })).toBe(true);
    confirmCentre();
    expect(useDropIn.getState()).toMatchObject({ phase: "aiming", missed: true });
    dropInAt({ lat: NaN, lon: 0 });
    expect(setView).not.toHaveBeenCalled();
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

  it("opens a shared link in space and falls from there; Back then stays on the map", async () => {
    expect(openShared("?lat=30.26826&lon=-97.74286&h=1500&hd=16&p=-55&drop=1")).toBe(true);
    await draw(0.5);
    expect(g.camera.positionWC[2]).toBe(60_000);
    await draw(20, left);
    const q = opened().searchParams;
    expect(q.get("lat")).toBe("30.26826");
    expect(q.get("hd")).toBe("16");
    expect(q.get("from")).toBe("/?lat=30.26826&lon=-97.74286&h=1500&hd=16&p=-55");
    expect(openShared("?lat=1&lon=2")).toBe(false);
  });

  it("fetches the square under the pointer ahead only while a spot is being picked, and only low down", () => {
    aimMoved({ x: 5, y: 5 });
    startDropIn("mouse");
    aimMoved({ x: 5, y: 5 });
    expect(mocks.hover).not.toHaveBeenCalled();
    g.camera.positionWC = [14, 40.7, 3000];
    aimMoved({ x: 5, y: 5 });
    aimMoved();
    expect(mocks.hover).toHaveBeenCalledTimes(2);
    expect(mocks.hover.mock.calls[0][0]()).toEqual({ lat: expect.closeTo(HERE.lat, 9), lon: expect.closeTo(HERE.lon, 9) });
    cancelDropIn();
    expect(mocks.hover.mock.calls[0][0]()).toBeNull();
  });

  it("fetches nothing ahead for a pointer over the US", () => {
    mocks.viewer = g = globe([-74, 40.7, 4000]);
    startDropIn("mouse");
    aimMoved({ x: 1, y: 1 });
    const find = mocks.hover.mock.calls[0][0] as () => unknown;
    expect(find()).toMatchObject({ lat: expect.closeTo(HERE.lat, 9) });
    hit = [NYC.lon, NYC.lat];
    expect(find()).toBeNull();
  });

  it("a finger's tap brings the spot under the target; the button drops in at the centre", () => {
    startDropIn("touch");
    notePointer("touch");
    expect(dropInClick({ x: 10, y: 10 })).toBe(true);
    expect(useDropIn.getState().phase).toBe("aiming");
    expect(mocks.flyTo).toHaveBeenCalledWith(expect.closeTo(HERE.lon, 9), expect.closeTo(HERE.lat, 9), expect.objectContaining({ height: 60_000 }));
    confirmCentre();
    expect(useDropIn.getState()).toMatchObject({ phase: "diving" });
  });

  it("arrow keys move the map the way the screen points, and only while aiming", () => {
    mocks.viewer = g = globe([0, 0, 60_000]);
    nudge("up");
    expect(setView).not.toHaveBeenCalled();
    startDropIn("mouse");
    // The camera looks north-east, so up is north-east and right is south-east.
    nudge("up");
    let [lon, lat] = setView.mock.lastCall![0].destination;
    expect([lon > 0, lat > 0]).toEqual([true, true]);
    g.camera.positionWC = [0, 0, 60_000];
    nudge("right");
    [lon, lat] = setView.mock.lastCall![0].destination;
    expect([lon > 0, lat < 0]).toEqual([true, true]);
    expect(useDropIn.getState().aim).toBe("keys");
    nudge("in");
    nudge("out");
    expect([zoomIn.mock.calls.length, zoomOut.mock.calls.length]).toEqual([1, 1]);
  });

  it("Escape and Back each end a dive at once and give the map back", async () => {
    const ways = [cancelDropIn, () => mocks.arm.mock.lastCall![1]()];
    for (const way of ways) {
      dropInAt(HERE);
      await draw(1);
      const signal = mocks.blocks.mock.lastCall![1] as AbortSignal;
      expect(useDropIn.getState().phase).toBe("diving");
      way();
      expect(useDropIn.getState()).toEqual(IDLE);
      expect(signal.aborted).toBe(true);
      expect(g.scene.screenSpaceCameraController.enableInputs).toBe(true);
      expect(g.scene.screenSpaceCameraController.enableCollisionDetection).toBe(true);
      expect(g.scene.globe.lightingFadeOutDistance).toBe(1.2e5);
      expect(g.scene.preUpdate.heard.size + g.scene.postRender.heard.size).toBe(0);
      await draw(10);
      expect(left()).toBe(false);
    }
  });

  it("stands down when something else takes the camera", async () => {
    dropInAt(HERE);
    await draw(0.5);
    g.camera.positionWC = [10, 10, 5e6];
    await draw(0.1);
    expect(useDropIn.getState()).toEqual(IDLE);
    expect(g.camera.positionWC).toEqual([10, 10, 5e6]);
  });

  it("cancelling while the page opens stops it", async () => {
    dropInAt(HERE);
    await draw(20, left);
    cancelDropIn();
    expect(stop).toHaveBeenCalledOnce();
    expect(useDropIn.getState()).toEqual(IDLE);
    expect(g.scene.screenSpaceCameraController.enableInputs).toBe(true);
  });

  it("does not open the page any more when Escape comes in the last moment", async () => {
    let go = () => {};
    mocks.disarm.mockImplementationOnce(() => new Promise<void>((done) => { go = done; }));
    dropInAt(HERE);
    await draw(20, () => useDropIn.getState().phase === "leaving");
    cancelDropIn();
    go();
    await draw(0.1);
    expect(left()).toBe(false);
  });

  it("puts the map back when the browser restores the page it left", async () => {
    dropInAt(HERE);
    await draw(20, left);
    restoreDropIn();
    expect(useDropIn.getState()).toEqual(IDLE);
    expect(g.scene.screenSpaceCameraController.enableInputs).toBe(true);
    expect(mocks.flyTo).toHaveBeenCalledWith(14, 40.7, expect.objectContaining({ height: 60_000, headingDeg: 45, pitchDeg: -80, durationS: 0 }));
    mocks.flyTo.mockClear();
    restoreDropIn();
    expect(mocks.flyTo).not.toHaveBeenCalled();
  });

  it("stands where the city's own rise ended, once, and only on a view that is one", async () => {
    dropInAt(HERE);
    await draw(20, left);
    store.set(RETURN_KEY, JSON.stringify({ ...HERE, h: 260, hd: 33, p: -50 }));
    restoreDropIn();
    expect(setView.mock.lastCall![0].destination).toEqual([HERE.lon, HERE.lat, 260]);
    expect(mocks.flyTo).not.toHaveBeenCalled();
    expect(takeReturnView()).toBe(false);
    for (const bad of ["{", "null", "{}", JSON.stringify({ ...HERE, h: -5, hd: 0, p: 0 }), JSON.stringify({ lat: 99, lon: 0, h: 5, hd: 0, p: 0 })]) {
      store.set(RETURN_KEY, bad);
      expect(takeReturnView()).toBe(false);
      expect(store.has(RETURN_KEY)).toBe(false);
    }
  });

  it("opens low above the city this page was opened from, and only from this site's own", () => {
    vi.stubGlobal("document", { referrer: `https://map.example/city?lat=${HERE.lat}&lon=${HERE.lon}&h=300` });
    expect(cityBefore()).toEqual(HERE);
    startAbove(HERE);
    expect(setView.mock.lastCall![0].destination[2]).toBe(1200);
    for (const referrer of ["", "https://map.example/", "https://other.example/city?lat=1&lon=2", "https://map.example/city"]) {
      vi.stubGlobal("document", { referrer });
      expect(cityBefore()).toBeNull();
    }
  });

  it("knows after the browser's own Back that the tab was in a city, so nobody is asked who they are over it", async () => {
    expect(beenToCity()).toBe(false);
    dropInAt(HERE);
    await draw(20, left);
    restoreDropIn();
    vi.stubGlobal("document", { referrer: "" });
    expect(cityBefore()).toBeNull();
    expect(beenToCity()).toBe(true);
  });

  it("parks the other modes that own a click", () => {
    usePlay.getState().setMode("command");
    useGlobe.getState().setTour({ active: true });
    useStrata.setState({ picking: true });
    startDropIn("mouse");
    expect(usePlay.getState().mode).toBe("off");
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
    dropInAt(HERE);
    expect(useDropIn.getState()).toEqual(IDLE);
  });
});
