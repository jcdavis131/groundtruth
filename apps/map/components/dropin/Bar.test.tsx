import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { begin, choose, fail, hold, IDLE, land, miss, useDropIn } from "@/lib/dropin/store";
import { useZoomIn } from "@/lib/dropin/zoomIn";
import { usePlay } from "@/lib/play/store";
import { useGlobe } from "@/lib/store/globe";
import { useHere } from "@/lib/whatshere/here";
import WhatsHerePanel from "@/components/hud/WhatsHerePanel";
import { aimFor } from "./aim";
import DropIn, { DropLinkButton, keyAction } from "./Bar";
import DropInButton from "./Button";

// What the panels of the map take is loaded late; here they get the real thing at once.
vi.mock("./DropIn", () => import("./Bar"));
vi.mock("./DropInButton", () => import("./Button"));

const SPOT = { lat: 40.75856, lon: -73.98553 };

// Static markup reads a zustand store's first state, so a test writes there and puts it back.
const undo: Array<() => void> = [];
function show<T extends object>(store: { getInitialState: () => T }, patch: Partial<T>) {
  const first = store.getInitialState();
  const was = { ...first };
  undo.push(() => Object.assign(first, was));
  Object.assign(first, patch);
}

const bar = () => renderToStaticMarkup(<DropIn mobile={false} />);

describe("the drop-in controls", () => {
  beforeEach(() => {
    vi.stubEnv("DROP_IN", "1");
    show(useGlobe, { ready: true });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    for (const back of undo.splice(0).reverse()) back();
  });

  it("are not there when the setting is off, in the menu, on the map or in What's here", () => {
    show(useHere, { pick: { ...SPOT, seq: 1, parts: {} } });
    expect(renderToStaticMarkup(<WhatsHerePanel />)).toContain("Drop in here");
    vi.stubEnv("DROP_IN", "");
    show(useDropIn, begin(IDLE, "touch", "/"));
    expect(renderToStaticMarkup(<DropInButton />)).toBe("");
    expect(renderToStaticMarkup(<WhatsHerePanel />)).not.toContain("Drop in");
    expect(bar()).toBe("");
  });

  it("offers Drop in, and Drop in here while a place is selected", () => {
    expect(renderToStaticMarkup(<DropInButton />)).toMatch(/<button type="button"[^>]*>.*Drop in<\/button>/);
    show(useGlobe, { selected: { layer: "water", id: "a" } });
    expect(renderToStaticMarkup(<DropInButton />)).toContain("Drop in here</button>");
  });

  it("waits for the globe", () => {
    expect(renderToStaticMarkup(<DropInButton />)).not.toContain("disabled=");
    show(useGlobe, { ready: false });
    expect(renderToStaticMarkup(<DropInButton />)).toContain("disabled=");
  });

  it("is one button on the map until it is started, and steps aside for whatever else has the map", () => {
    expect(bar()).toMatch(/^<button[^>]*>.*Drop in<\/button>$/);
    show(useGlobe, { tour: { ...useGlobe.getInitialState().tour, active: true } });
    expect(bar()).toBe("");
    undo.pop()!();
    show(usePlay, { mode: "command" });
    expect(bar()).toBe("");
    undo.pop()!();
    show(useGlobe, { embed: true });
    expect(bar()).toBe("");
  });

  it("offers Austin first and a dozen more cities while a spot is being picked", () => {
    show(useDropIn, begin(IDLE, "mouse", "/"));
    expect(bar()).toMatch(/Austin.*Congress and 6th.*New York.*Sydney/);
    show(useDropIn, choose(begin(IDLE, "mouse", "/"), SPOT));
    expect(bar()).not.toContain("Austin");
  });

  it("clears the picture on the way down, never while aiming", () => {
    show(useDropIn, begin(IDLE, "mouse", "/"));
    expect(bar()).not.toContain("opacity");
    show(useDropIn, choose(begin(IDLE, "mouse", "/"), SPOT));
    expect(bar()).toContain("opacity");
  });

  it("says what a further zoom does, with a way to go and a way to stay", () => {
    show(useZoomIn, { offer: { spot: SPOT, push: 0.6 } });
    expect(bar()).toMatch(/Zoom in once more to drop in.*Drop in<\/button>.*Stay<\/button>.*scaleX\(0\.6\)/);
    // The line lets the hand through to the map; its buttons do not.
    expect(bar()).toMatch(/<section data-zoom-in[^>]*pointer-events-none/);
    expect(bar().match(/<button[^>]*pointer-events-auto/g)).toHaveLength(2);
  });

  it("offers a link for others at a real place", () => {
    expect(renderToStaticMarkup(<DropLinkButton spot={SPOT} />)).toContain("Copy drop-in link");
    expect(renderToStaticMarkup(<DropLinkButton spot={{ lat: 95, lon: 0 }} />)).toBe("");
    vi.stubEnv("DROP_IN", "");
    expect(renderToStaticMarkup(<DropLinkButton spot={SPOT} />)).toBe("");
  });

  it("asks for a spot, with a target and a button only where there is no mouse", () => {
    show(useDropIn, begin(IDLE, "mouse", "/"));
    expect(bar()).toContain("Where to?");
    expect(bar()).toContain("Cancel");
    expect(bar()).not.toContain("Drop in here");
    expect(bar()).not.toContain("data-drop-target");
    for (const aim of ["touch", "keys"] as const) {
      show(useDropIn, { aim });
      expect(bar()).toContain("Drop in here");
      expect(bar()).toContain("data-drop-target");
    }
  });

  it("reads the instruction out where the focus lands: the bar, or the button for the keyboard", () => {
    show(useDropIn, begin(IDLE, "keys", "/"));
    expect(bar()).toMatch(/<section[^>]*aria-describedby="drop-in-status"/);
    expect(bar()).toMatch(/<button[^>]*aria-describedby="drop-in-status"[^>]*>Drop in here/);
    expect(bar()).toMatch(/<div id="drop-in-status" role="status">.*Where to\?.*Arrow keys move the map/);
  });

  it("says when a click missed the globe, and what it is doing on the way", () => {
    const aiming = begin(IDLE, "mouse", "/");
    show(useDropIn, miss(aiming));
    expect(bar()).toContain("That is not on the globe");
    const diving = choose(aiming, SPOT);
    show(useDropIn, diving);
    expect(bar()).toContain("Dropping in");
    show(useDropIn, hold(diving, true));
    expect(bar()).toContain("Waiting for the city");
    show(useDropIn, fail(diving));
    expect(bar()).toContain("The city did not open");
    show(useDropIn, land(diving));
    expect(bar()).toContain("Dropping in");
    expect(bar()).toContain("Cancel");
  });

  it("aims by touch on a touch screen, by keys after a key press, else by mouse", () => {
    expect(aimFor(true, 1)).toBe("touch");
    expect(aimFor(true, 0)).toBe("touch");
    expect(aimFor(false, 0)).toBe("keys");
    expect(aimFor(false, 1)).toBe("mouse");
  });

  it("reads the arrows, plus and minus, and leaves shortcuts alone", () => {
    const key = (k: string, mod = {}) => keyAction({ key: k, ctrlKey: false, metaKey: false, altKey: false, ...mod });
    expect(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "+", "=", "-"].map((k) => key(k))).toEqual(["up", "down", "left", "right", "in", "in", "out"]);
    expect(key("a")).toBeNull();
    expect(key("-", { ctrlKey: true })).toBeNull();
    expect(key("ArrowLeft", { altKey: true })).toBeNull();
  });
});
