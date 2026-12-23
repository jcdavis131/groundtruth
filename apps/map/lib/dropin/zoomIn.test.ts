import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ dropInAt: vi.fn(), cancelDropIn: vi.fn(), blocks: vi.fn(async () => true), code: vi.fn(async () => true), ground: 0, busy: false, reduced: false, spot: { lat: 47.2, lon: -1.5 } as object | null }));
vi.mock("./work", () => ({
  dropInAt: mocks.dropInAt, cancelDropIn: mocks.cancelDropIn, dropInBusy: () => mocks.busy, groundM: () => mocks.ground,
  reducedMotion: () => mocks.reduced,
}));
vi.mock("./ground", () => ({ spotAt: () => mocks.spot }));
vi.mock("./cityWarm", () => ({ warmBlocks: mocks.blocks, warmCode: mocks.code }));
vi.mock("@/lib/live/teleportStore", () => ({ useTeleport: { getState: () => ({ active: false }) } }));

import { useGlobe } from "@/lib/store/globe";
import { GAP_MS, IDLE_MS, MIN_MS } from "./push";
import { IDLE, useDropIn } from "./store";
import { goIn, useZoomIn, watchZoom } from "./zoomIn";

const SPOT = { lat: 47.2, lon: -1.5 };
const camera = { height: 121, latitude: 0.8, longitude: 0 };
type Handler = (e: object) => void;
let on: Record<string, Handler>;
/** What is heard on the window: the keys, and the wheel over the line. */
let wide: Record<string, Handler>;
let stop: () => void;
const listens = (to: () => Record<string, Handler>) => ({
  addEventListener: (k: string, f: Handler) => {
    const first = to()[k];
    to()[k] = first ? (e) => { first(e); f(e); } : f;
  },
  removeEventListener: (k: string) => { delete to()[k]; },
});
const body = { tagName: "BODY" };

function start() {
  on = {};
  wide = {};
  const canvas = { getBoundingClientRect: () => ({ left: 0, top: 0 }), ...listens(() => on) };
  const zoom = (by: number) => { camera.height -= by; };
  stop = watchZoom({ camera: { positionCartographic: camera, heading: 0, cancelFlight: () => {}, zoomIn: zoom, zoomOut: (by: number) => zoom(-by) }, scene: { canvas, screenSpaceCameraController: { minimumZoomDistance: 120 } } } as never);
}
/** One gesture of the wheel. Returns whether the map was kept from the last step. */
async function wheel(steps: number, dir = -1) {
  const prevent = vi.fn();
  for (let i = 0; i < steps; i++) {
    prevent.mockClear();
    on.wheel({ timeStamp: performance.now(), deltaY: 100 * dir, deltaMode: 0, ctrlKey: false, clientX: 5, clientY: 5, preventDefault: prevent, stopImmediatePropagation: () => {} });
    await vi.advanceTimersByTimeAsync(60);
  }
  await vi.advanceTimersByTimeAsync(GAP_MS + 100);
  return prevent.mock.calls.length > 0;
}
/** One press of a key, then `rest` ms. Returns whether the page kept it from the browser. */
async function press(key: string, rest: number, more: object = {}) {
  const prevent = vi.fn();
  wide.keydown({ key, timeStamp: performance.now(), target: body, preventDefault: prevent, ...more });
  await vi.advanceTimersByTimeAsync(rest);
  return prevent.mock.calls.length > 0;
}
const offer = () => useZoomIn.getState().offer;

describe("zooming in past the map's floor", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    Object.assign(mocks, { ground: 0, busy: false, reduced: false, spot: SPOT });
    camera.height = 121;
    useDropIn.setState(IDLE);
    vi.stubEnv("BREAKWATER_DROP_IN", "city");
    vi.stubGlobal("window", listens(() => wide));
    vi.stubGlobal("document", { body });
    start();
  });
  afterEach(() => {
    stop();
    useGlobe.setState({ embed: false, following: false, searchOpen: false });
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("listens to nothing when the setting is off", () => {
    stop();
    vi.stubEnv("BREAKWATER_DROP_IN", "page");
    start();
    expect([on, wide]).toEqual([{}, {}]);
  });

  it("is a way in over the US too, without a question to the city's own service", async () => {
    mocks.spot = { lat: 30.2672, lon: -97.7431 };
    await wheel(10);
    expect(offer()).not.toBeNull();
    goIn();
    expect(mocks.dropInAt).toHaveBeenCalledWith(mocks.spot);
    expect([mocks.blocks.mock.calls, mocks.code.mock.calls]).toEqual([[], []]);
  });

  it("asks for nothing and says nothing above the floor", async () => {
    camera.height = 200;
    for (let i = 0; i < 5; i++) expect(await wheel(10)).toBe(false);
    expect(offer()).toBeNull();
    expect(mocks.blocks).not.toHaveBeenCalled();
  });

  it("goes by when the hand moved: one scroll stays one, however late a busy page hears of it", async () => {
    camera.height = 200;
    for (let i = 0; i < 40; i++) {
      if (i > 5) camera.height = 121;
      on.wheel({ timeStamp: 1000 + i * 40, deltaY: -100, deltaMode: 0, ctrlKey: false, clientX: 5, clientY: 5, preventDefault: () => {}, stopImmediatePropagation: () => {} });
      await vi.advanceTimersByTimeAsync(900);
    }
    expect(offer()).toBeNull();
  });

  it("measures the floor from the ground, not from the sea", async () => {
    camera.height = 1721;
    await wheel(3);
    expect(offer()).toBeNull();
    mocks.ground = 1600;
    await wheel(3);
    expect(offer()).not.toBeNull();
  });

  it("says what is coming first, holds the map still, then falls on the second push", async () => {
    expect(await wheel(8)).toBe(true);
    expect(offer()).toMatchObject({ spot: SPOT });
    expect(offer()!.push).toBeCloseTo(0.6, 9);
    expect(mocks.blocks).toHaveBeenCalledOnce();
    expect(mocks.code).toHaveBeenCalledOnce();
    expect(mocks.dropInAt).not.toHaveBeenCalled();
    // Three quick notches are not enough for the second one, four are.
    await wheel(3);
    expect(mocks.dropInAt).not.toHaveBeenCalled();
    await wheel(4);
    expect(mocks.dropInAt).toHaveBeenCalledExactlyOnceWith(SPOT);
    expect(offer()).toBeNull();
  });

  it("offers nothing beside the globe", async () => {
    mocks.spot = null;
    await wheel(8);
    await wheel(8);
    expect(offer()).toBeNull();
    expect(mocks.dropInAt).not.toHaveBeenCalled();
  });

  it("one step out, a mouse press or doing nothing takes it all back and stops the work", async () => {
    for (const end of [() => wheel(1, 1), () => on.pointerdown({ pointerType: "mouse" }), () => vi.advanceTimersByTimeAsync(IDLE_MS)]) {
      mocks.blocks.mockClear();
      await wheel(8);
      const signal = (mocks.blocks.mock.calls as unknown[][])[0][1] as AbortSignal;
      expect(signal.aborted).toBe(false);
      await end();
      expect(offer()).toBeNull();
      expect(signal.aborted).toBe(true);
      // The next push starts from nothing.
      await wheel(3);
      expect(mocks.dropInAt).not.toHaveBeenCalled();
      await wheel(1, 1);
    }
  });

  it("zooming out on the way down cancels; while a spot is being picked it is the map's", async () => {
    mocks.busy = true;
    useDropIn.setState({ ...IDLE, phase: "aiming" });
    await wheel(2, 1);
    expect(mocks.cancelDropIn).not.toHaveBeenCalled();
    useDropIn.setState({ ...IDLE, phase: "diving" });
    await wheel(2);
    expect(mocks.cancelDropIn).not.toHaveBeenCalled();
    await wheel(1, 1);
    expect(mocks.cancelDropIn).toHaveBeenCalledOnce();
  });

  it("stays out of an embedded map and of anything else that owns the camera", async () => {
    for (const owner of [{ embed: true }, { following: true }]) {
      useGlobe.setState({ embed: false, following: false, ...owner });
      await wheel(8);
      await wheel(8);
      expect(offer()).toBeNull();
    }
    expect(mocks.blocks).not.toHaveBeenCalled();
  });

  it("under reduced motion the push only offers; the button goes", async () => {
    mocks.reduced = true;
    await wheel(8);
    await wheel(8);
    expect(offer()).toMatchObject({ push: 1 });
    expect(mocks.dropInAt).not.toHaveBeenCalled();
    goIn();
    expect(mocks.dropInAt).toHaveBeenCalledOnce();
  });

  it("two pinches do what two pushes of the wheel do, and one finger moving the map takes it back", async () => {
    const at = (id: number, x: number) => ({ timeStamp: performance.now(), pointerId: id, pointerType: "touch", clientX: x, clientY: 0 });
    const pinch = async (to: number[]) => {
      on.pointerdown(at(1, 0));
      on.pointerdown(at(2, 60));
      for (const x of to) {
        on.pointermove(at(2, x));
        await vi.advanceTimersByTimeAsync(30);
      }
      on.pointerup(at(1, 0));
      on.pointerup(at(2, 0));
      await vi.advanceTimersByTimeAsync(400);
    };
    await pinch([60, 120, 240, 400]);
    expect(offer()).toMatchObject({ spot: SPOT });
    on.pointerdown(at(1, 0));
    on.pointermove(at(1, 40));
    on.pointerup(at(1, 40));
    expect(offer()).toBeNull();
    await pinch([60, 120, 240, 400]);
    await pinch([60, 120, 240, 400]);
    expect(mocks.dropInAt).toHaveBeenCalledOnce();
  });

  it("one pinch is one push, however long the fingers rest in it and whichever way they start", async () => {
    const at = (id: number, x: number) => ({ timeStamp: performance.now(), pointerId: id, pointerType: "touch", clientX: x, clientY: 0 });
    for (const rest of [300, 700, 2500]) for (const to of [[60, 120, 240, 400, 600, 900], [60, 57, 120, 240, 400, 600, 900]]) {
      on.pointerdown(at(1, 0));
      on.pointerdown(at(2, 60));
      for (const x of to) {
        on.pointermove(at(2, x));
        await vi.advanceTimersByTimeAsync(rest);
      }
      on.pointerup(at(1, 0));
      on.pointerup(at(2, 0));
      expect(offer(), `${rest} ms, ${to}`).toMatchObject({ push: expect.closeTo(0.6, 9) });
      expect(mocks.dropInAt, `${rest} ms, ${to}`).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(IDLE_MS);
    }
  });

  it("a wheel turned slowly at the floor only ever shows the line", async () => {
    for (const apart of [300, 400, 550, 700, 1000, 2000]) {
      for (let i = 0; i < 40; i++) {
        on.wheel({ timeStamp: performance.now(), deltaY: -100, deltaMode: 0, ctrlKey: false, clientX: 5, clientY: 5, preventDefault: () => {}, stopImmediatePropagation: () => {} });
        await vi.advanceTimersByTimeAsync(apart);
      }
      expect(offer(), `${apart} ms apart`).toMatchObject({ spot: SPOT });
      expect(mocks.dropInAt, `${apart} ms apart`).not.toHaveBeenCalled();
      await wheel(1, 1);
    }
  });

  it("nor does one turned as a hand turns it, now a little faster, now a little slower", async () => {
    // The two rhythms with which the reviewer of 2026-12-23 fell into Porto and Sydney.
    for (const gaps of [[520, 430, 610, 480, 560, 700, 450, 530, 640], [700, 520, 480, 830, 560, 450, 590, 760]]) {
      for (let i = 0; i < 40; i++) {
        on.wheel({ timeStamp: performance.now(), deltaY: -100, deltaMode: 0, ctrlKey: false, clientX: 5, clientY: 5, preventDefault: () => {}, stopImmediatePropagation: () => {} });
        await vi.advanceTimersByTimeAsync(gaps[i % gaps.length]);
      }
      expect(offer()).toMatchObject({ spot: SPOT });
      expect(mocks.dropInAt).not.toHaveBeenCalled();
      await wheel(1, 1);
    }
  });

  it("Escape takes the line back, once, and what is left of that zoom brings no new one", async () => {
    const escape = (more: object = {}) => {
      const prevent = vi.fn();
      wide.keydown({ key: "Escape", timeStamp: performance.now(), target: body, preventDefault: prevent, ...more });
      return prevent.mock.calls.length > 0;
    };
    const notch = () => on.wheel({ timeStamp: performance.now(), deltaY: -100, deltaMode: 0, ctrlKey: false, clientX: 5, clientY: 5, preventDefault: () => {}, stopImmediatePropagation: () => {} });
    expect(escape()).toBe(false);
    await press("+", 100);
    expect(offer()).not.toBeNull();
    // A field, a dialog or another mode keeps its own Escape.
    expect(escape({ target: { closest: () => null } })).toBe(false);
    expect(offer()).not.toBeNull();
    expect(escape()).toBe(true);
    expect(offer()).toBeNull();
    expect(escape()).toBe(false);
    await vi.advanceTimersByTimeAsync(GAP_MS + 100);
    notch();
    expect(offer()).not.toBeNull();
    escape();
    for (let i = 0; i < 8; i++) { await vi.advanceTimersByTimeAsync(40); notch(); }
    expect(offer()).toBeNull();
    // The same after a dive that Escape called off in the middle of a zoom.
    mocks.busy = true;
    await vi.advanceTimersByTimeAsync(GAP_MS + 100);
    notch();
    mocks.busy = false;
    await vi.advanceTimersByTimeAsync(40);
    notch();
    expect(offer()).toBeNull();
    await vi.advanceTimersByTimeAsync(GAP_MS + 100);
    notch();
    expect(offer()).not.toBeNull();
  });

  it("so does a mouse whose every notch is a long way", async () => {
    for (const px of [280, 300, 400]) {
      for (let i = 0; i < 20; i++) {
        on.wheel({ timeStamp: performance.now(), deltaY: -px, deltaMode: 0, ctrlKey: false, clientX: 5, clientY: 5, preventDefault: () => {}, stopImmediatePropagation: () => {} });
        await vi.advanceTimersByTimeAsync(900);
      }
      expect(offer(), `${px} px`).toMatchObject({ spot: SPOT });
      expect(mocks.dropInAt, `${px} px`).not.toHaveBeenCalled();
      await wheel(1, 1);
    }
  });

  it("the wheel over the line itself is still the map's, and anywhere else on the page it is not", async () => {
    const over = async (inLine: boolean) => {
      for (let i = 0; i < 4; i++) {
        wide.wheel({ target: { closest: () => (inLine ? {} : null) }, timeStamp: performance.now(), deltaY: -100, deltaMode: 0, ctrlKey: false, clientX: 5, clientY: 5, preventDefault: () => {}, stopImmediatePropagation: () => {} });
        await vi.advanceTimersByTimeAsync(60);
      }
      await vi.advanceTimersByTimeAsync(MIN_MS);
    };
    await wheel(5);
    await over(false);
    expect(mocks.dropInAt).not.toHaveBeenCalled();
    await over(true);
    expect(mocks.dropInAt).toHaveBeenCalledExactlyOnceWith(SPOT);
  });

  it("plus goes down to the floor and no further, then shows the line; minus takes it back", async () => {
    camera.height = 5000;
    // Pressed on and on it is one gesture, spent on the way down, like one long scroll.
    for (let i = 0; i < 60; i++) expect(await press("+", 200)).toBe(true);
    expect(camera.height).toBeCloseTo(120, 6);
    expect(offer()).toBeNull();
    await vi.advanceTimersByTimeAsync(GAP_MS);
    await press("+", 1000);
    expect(offer()).toMatchObject({ spot: SPOT, push: 0 });
    await press("-", 1000);
    expect(offer()).toBeNull();
    expect(camera.height).toBeCloseTo(168, 6);
    await press("=", 1000);
    await press("+", 1000);
    expect(offer()).toMatchObject({ spot: SPOT });
  });

  it("no key press ever goes in: tapped at any pace, in bursts or held down on any keyboard; the button does", async () => {
    for (const apart of [150, 400, 610, 700, 1000, 1500, 3000]) {
      for (let i = 0; i < 20; i++) await press("+", apart);
      expect(offer(), `${apart} ms apart`).toMatchObject({ spot: SPOT });
      await press("-", 1000);
      camera.height = 121;
    }
    for (let i = 0; i < 60; i++) await press("+", i % 5 === 4 ? 900 : 80);
    // Held down: the wait before a keyboard repeats, and between repeats, is the visitor's own setting.
    for (const [first, then] of [[250, 30], [500, 30], [660, 30], [1000, 100], [2000, 700]]) {
      await press("+", first);
      for (let i = 0; i < 80; i++) await press("+", then, { repeat: true });
      await vi.advanceTimersByTimeAsync(GAP_MS + 100);
    }
    expect(mocks.dropInAt).not.toHaveBeenCalled();
    goIn();
    expect(mocks.dropInAt).toHaveBeenCalledExactlyOnceWith(SPOT);
  });

  it("the wheel after the keys still takes two zooms of its own", async () => {
    for (let i = 0; i < 5; i++) await press("+", 700);
    await wheel(8);
    await press("+", 700);
    expect(mocks.dropInAt).not.toHaveBeenCalled();
    await wheel(8);
    expect(mocks.dropInAt).toHaveBeenCalledExactlyOnceWith(SPOT);
  });

  it("the line a key brought waits for the keyboard to reach its button, until the map is elsewhere", async () => {
    await press("+", 700);
    await vi.advanceTimersByTimeAsync(10 * IDLE_MS);
    expect(offer()).toMatchObject({ spot: SPOT });
    for (const [go, back] of [[() => { camera.height = 5000; }, () => { camera.height = 121; }], [() => useGlobe.setState({ searchOpen: true }), () => useGlobe.setState({ searchOpen: false })]]) {
      go();
      await vi.advanceTimersByTimeAsync(IDLE_MS);
      expect(offer()).toBeNull();
      back();
      await press("+", 700);
      expect(offer()).toMatchObject({ spot: SPOT });
    }
    await press("-", 10);
    expect(offer()).toBeNull();
  });

  it("the line the wheel brought stays while the focus is on one of its buttons", async () => {
    await wheel(3);
    const focus = { activeElement: { closest: (s: string) => (s === "[data-zoom-in]" ? {} : null) } as object | null };
    vi.stubGlobal("document", Object.assign(focus, { body }));
    await vi.advanceTimersByTimeAsync(3 * IDLE_MS);
    expect(offer()).toMatchObject({ spot: SPOT });
    focus.activeElement = null;
    await vi.advanceTimersByTimeAsync(IDLE_MS);
    expect(offer()).toBeNull();
  });

  it("leaves the keys to whatever has the focus, to the browser and to another mode", async () => {
    const button = { tagName: "BUTTON", closest: () => null };
    for (const more of [{ target: button }, { ctrlKey: true }, { metaKey: true }, { defaultPrevented: true }]) expect(await press("+", 1000, more)).toBe(false);
    expect(await press("a", 1000)).toBe(false);
    useDropIn.setState({ ...IDLE, phase: "aiming" });
    expect(await press("+", 1000)).toBe(false);
    useDropIn.setState(IDLE);
    useGlobe.setState({ following: true });
    expect(await press("+", 1000)).toBe(false);
    expect(offer()).toBeNull();
    expect(camera.height).toBe(121);
  });

  it("minus on the way down cancels, as zooming out does", async () => {
    mocks.busy = true;
    useDropIn.setState({ ...IDLE, phase: "diving" });
    await press("+", 10);
    expect(mocks.cancelDropIn).not.toHaveBeenCalled();
    await press("-", 10, { target: { tagName: "SECTION", closest: () => ({}) } });
    expect(mocks.cancelDropIn).toHaveBeenCalledOnce();
    expect(camera.height).toBe(121);
  });
});
