import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PLACES } from "@/lib/dropin/places";
import { begin, choose, IDLE, land, miss, useDropIn } from "@/lib/dropin/store";
import { useGlobe } from "@/lib/store/globe";
import { useHere } from "@/lib/whatshere/here";
import WhatsHerePanel from "@/components/hud/WhatsHerePanel";
import DropIn, { aimFor, enterAction, giveFocusBack, keyAction } from "./DropIn";
import DropInButton from "./DropInButton";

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
    vi.stubEnv("BREAKWATER_DROP_IN", "1");
    show(useGlobe, { ready: true });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    for (const back of undo.splice(0).reverse()) back();
  });

  it("are not there when the setting is off, in the menu, on the map or in What's here", () => {
    show(useHere, { pick: { ...SPOT, seq: 1, parts: {} } });
    expect(renderToStaticMarkup(<WhatsHerePanel />)).toContain("Drop in here");
    vi.stubEnv("BREAKWATER_DROP_IN", "");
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

  it("offers nothing past 80 degrees, and says where it stops", () => {
    vi.stubEnv("BREAKWATER_DROP_IN", "page");
    expect(renderToStaticMarkup(<DropInButton spot={{ lat: 30.2672, lon: -97.7431 }} />)).toContain("Drop in here");
    expect(renderToStaticMarkup(<DropInButton spot={{ lat: 51.5136, lon: -0.089 }} />)).toContain("Drop in here");
    expect(renderToStaticMarkup(<DropInButton spot={{ lat: 85, lon: -0.089 }} />)).toBe("");
    show(useDropIn, miss(begin(IDLE, "mouse", "/")));
    expect(bar()).toContain("past 80° north or south, or on the 180° line");
  });

  it("waits for the globe", () => {
    expect(renderToStaticMarkup(<DropInButton />)).not.toContain("disabled=");
    show(useGlobe, { ready: false });
    expect(renderToStaticMarkup(<DropInButton />)).toContain("disabled=");
  });

  it("shows nothing until it is started", () => {
    expect(bar()).toBe("");
  });

  it("asks for a spot, with a target and a button only where there is no mouse", () => {
    show(useDropIn, begin(IDLE, "mouse", "/"));
    expect(bar()).toContain("Pick a spot to play");
    expect(bar()).toContain("Cancel");
    expect(bar()).not.toContain("Drop in here");
    expect(bar()).not.toContain("data-drop-target");
    for (const aim of ["touch", "keys"] as const) {
      show(useDropIn, { aim });
      expect(bar()).toContain("Drop in here");
      expect(bar()).toContain("data-drop-target");
    }
  });

  it("offers the starting places while a spot is being picked, each a full touch target", () => {
    show(useDropIn, begin(IDLE, "touch", "/"));
    // The separate game has its own start.
    expect(bar()).not.toContain("Or start here");
    vi.stubEnv("BREAKWATER_DROP_IN", "page");
    const html = bar();
    expect(html).toContain('role="group" aria-label="Or start here"');
    for (const { city } of PLACES) expect(html).toMatch(new RegExp(`<button type="button" title="[^"]+" class="[^"]*min-h-11 [^"]*focus-visible:[^"]*">${city}</button>`));
    // The drive on the globe reads its link when the page loads: a plain link, not a button.
    expect(html).toMatch(/New York<\/button><a href="\/\?play=hudson" title="[^"]+" class="[^"]*min-h-11 [^"]*focus-visible:[^"]*">Hudson<\/a><button/);
    show(useDropIn, choose(begin(IDLE, "touch", "/"), SPOT));
    expect(bar()).not.toContain("Or start here");
  });

  it("reads the instruction out where the focus lands: the bar, or the button for the keyboard", () => {
    show(useDropIn, begin(IDLE, "keys", "/"));
    expect(bar()).toMatch(/<section[^>]*aria-describedby="drop-in-status"/);
    expect(bar()).toMatch(/<button[^>]*aria-describedby="drop-in-status"[^>]*>Drop in here/);
    expect(bar()).toMatch(/<div id="drop-in-status" role="status">.*Pick a spot to play.*Arrow keys move the map/);
  });

  it("says when a click missed the globe, and what it is doing on the way", () => {
    const aiming = begin(IDLE, "mouse", "/");
    show(useDropIn, miss(aiming));
    expect(bar()).toContain("That is not on the globe");
    const diving = choose(aiming, SPOT);
    show(useDropIn, diving);
    expect(bar()).toContain("Dropping in");
    show(useDropIn, land(diving));
    expect(bar()).toContain("Opening the street");
    expect(bar()).toContain("Cancel");
  });

  it("aims by touch on a touch screen, by keys after a key press, else by mouse", () => {
    expect(aimFor(true, 1)).toBe("touch");
    expect(aimFor(true, 0)).toBe("touch");
    expect(aimFor(false, 0)).toBe("keys");
    expect(aimFor(false, 1)).toBe("mouse");
  });

  it("gives the focus back to the first that takes it, and to nobody when the visitor has moved on", () => {
    let at = "body";
    const lost = () => at === "body";
    const control = (name: string, takes: boolean) => ({ focus: vi.fn(() => { if (takes) at = name; }) });
    const [gone, map, tools] = [control("opener", false), control("map", true), control("tools", true)];
    giveFocusBack([gone, null, map, tools], lost);
    expect(at).toBe("map");
    expect(gone.focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(tools.focus).not.toHaveBeenCalled();
    at = "search";
    giveFocusBack([map], lost);
    expect(at).toBe("search");
  });

  it("reads the arrows, plus and minus, and leaves shortcuts alone", () => {
    const key = (k: string, mod = {}) => keyAction({ key: k, ctrlKey: false, metaKey: false, altKey: false, ...mod });
    expect(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "+", "=", "-"].map((k) => key(k))).toEqual(["up", "down", "left", "right", "in", "in", "out"]);
    expect(key("a")).toBeNull();
    expect(key("-", { ctrlKey: true })).toBeNull();
    expect(key("ArrowLeft", { altKey: true })).toBeNull();
  });

  it("drops in on a fresh Enter, never on one still held from the search list", () => {
    // The focus is on an element of this kind.
    const on = (tag: string) => ({ closest: (selector: string) => (selector.split(", ").includes(tag) ? {} : null) }) as unknown as Element;
    const enter = (repeat: boolean, tag: string, aim: "keys" | "mouse" | "touch" = "keys") => enterAction({ key: "Enter", repeat }, on(tag), aim);
    expect(enter(false, "section")).toBe("drop");
    expect(enter(false, "button")).toBeNull(); // the button's own click does it
    expect(enter(false, "a")).toBeNull(); // the link to Hudson opens by itself
    for (const tag of ["section", "button", "a"]) expect(enter(true, tag)).toBe("ignore");
    expect(enter(false, "section", "mouse")).toBeNull();
    expect(enterAction({ key: "a", repeat: true }, on("section"), "keys")).toBeNull();
  });
});
