import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import MobileTopBar from "@/components/hud/MobileTopBar";
import TopBar from "@/components/hud/TopBar";
import { dropOffer, type DropOffer } from "@/lib/dropin/city";
import { useOffer } from "@/lib/dropin/offer";
import { begin, IDLE, useDropIn } from "@/lib/dropin/store";
import { useAscend } from "@/lib/fabric/strataClient";
import { useTeleport } from "@/lib/live/teleportStore";
import { useMobile, type SheetHeight } from "@/lib/mobile/store";
import { useGlobe } from "@/lib/store/globe";
import CityButton, { OfferButton } from "./CityButton";

const ready = dropOffer({ centre: [-97.7431, 30.2672], under: [-97.7431, 30.2], height: 9_000 });
const high = dropOffer({ centre: [-97.7431, 30.2672], under: [-97.7431, 30.2], height: 14_000_000 });
const nowhere: DropOffer[] = [{ state: "outside" }, { state: "no-view" }];
const button = (offer: DropOffer, onDrop = vi.fn(), onPick = vi.fn()) => OfferButton({ offer, onDrop, onPick });

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

describe("the drop-in button", () => {
  it.each([["low over a city", ready], ["high over the globe", high]])("is a named 44 px button %s", (_, offer) => {
    const html = renderToStaticMarkup(button(offer));
    // The spoken name starts with the visible words, so voice control can press it.
    expect(html).toMatch(/aria-label="Drop in: [^"]+"/);
    expect(html).toMatch(/Drop in<\/button>$/);
    expect(html).toMatch(/<button [^>]*class="[^"]*min-h-11 min-w-\[148px\]/);
    expect(html).toContain("focus-visible:outline-2");
    // hud-enter is switched off under prefers-reduced-motion in globals.css; nothing else moves.
    expect(html).not.toMatch(/animate-|transition/);
  });

  it("drops in at the middle of the view when it is low over a place", () => {
    const [onDrop, onPick] = [vi.fn(), vi.fn()];
    button(ready, onDrop, onPick)!.props.onClick({ detail: 1 });
    expect(onDrop.mock.calls).toEqual([[{ lat: 30.2672, lon: -97.7431 }]]);
    expect(onPick).not.toHaveBeenCalled();
  });

  it("lets the visitor pick when it is high up, and tells a key press from a click", () => {
    const [onDrop, onPick] = [vi.fn(), vi.fn()];
    for (const detail of [1, 0]) button(high, onDrop, onPick)!.props.onClick({ detail });
    expect(onPick.mock.calls).toEqual([[1], [0]]);
    expect(onDrop).not.toHaveBeenCalled();
  });

  it("has the name under which the bar gives the focus back", () => {
    expect(renderToStaticMarkup(button(high))).toContain('id="drop-in-button"');
    expect(source("./DropIn.tsx")).toContain('document.getElementById("drop-in-button")');
  });

  it("gives way on a low screen to the card of a guided flight, whose marks the style rule knows", () => {
    const rule = /@media \(max-height: 620px\) \{[^{]*main:has\(([^)]*)\) \.mobile-stack \.map-drop-in \{\s*display: none;/.exec(source("../../app/globals.css"))![1];
    for (const [card, mark] of [["TourCaption", "data-tour-controls"], ["TeleportCaption", "data-teleport-controls"], ["AscendCaption", "data-ascend-controls"]]) {
      expect(rule).toContain(`[${mark}]`);
      expect(source(`../hud/${card}.tsx`)).toMatch(new RegExp(`<div\\s+${mark}\\s`));
    }
  });

  it("is absent where there is nothing to open", () => {
    for (const offer of nowhere) expect(button(offer)).toBeNull();
  });
});

describe("where the button stands", () => {
  // Static markup reads a zustand store's first state, so a test writes there and puts it back.
  const undo: Array<() => void> = [];
  function show<T extends object>(store: { getInitialState: () => T }, patch: Partial<T>) {
    const first = store.getInitialState();
    const was = { ...first };
    undo.push(() => Object.assign(first, was));
    Object.assign(first, patch);
  }
  const panel = (sheet: SheetHeight) => show(useMobile, { layersOpen: true, sheet });
  // next.config.ts sets this in a build.
  beforeEach(() => {
    vi.stubEnv("BREAKWATER_DROP_IN", "page");
    show(useOffer, { offer: high });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    for (const back of undo.splice(0).reverse()) back();
  });
  const drawn = (mobile: boolean) => renderToStaticMarkup(<CityButton mobile={mobile} />).includes("Drop in: ");

  it("is one button, and not in the bar at the top", () => {
    expect(drawn(true)).toBe(true);
    expect(drawn(false)).toBe(true);
    for (const bar of [<MobileTopBar key="phone" />, <TopBar key="desk" />]) expect(renderToStaticMarkup(bar)).not.toContain("Drop in: ");
  });

  it("goes away while the bar to pick a spot is there, and in a build without Drop in", () => {
    show(useDropIn, begin(IDLE, "touch", "/"));
    expect(drawn(true)).toBe(false);
    show(useDropIn, IDLE);
    expect(drawn(true)).toBe(true);
    vi.stubEnv("BREAKWATER_DROP_IN", "");
    expect(drawn(true)).toBe(false);
  });

  it("stands over a phone's open panels, and gives a tall one its room", () => {
    for (const sheet of ["peek", "half"] as const) {
      panel(sheet);
      expect(drawn(true), sheet).toBe(true);
    }
    show(useMobile, { sheet: "tall" });
    expect(drawn(true)).toBe(false);
    expect(drawn(false)).toBe(true);
    // The height of a sheet that is not there takes no room.
    show(useMobile, { layersOpen: false });
    expect(drawn(true)).toBe(true);
  });

  it.each<[string, () => void]>([
    ["a tour", () => show(useGlobe, { tour: { ...useGlobe.getInitialState().tour, active: true } })],
    ["a teleport", () => show(useTeleport, { active: true })],
    ["an ascent", () => show(useAscend, { active: true })],
  ])("stays during %s, but not where an open panel lifts it under the caption of a phone", (_, start) => {
    start();
    expect(drawn(true)).toBe(true);
    panel("half");
    expect(drawn(true)).toBe(false);
    expect(drawn(false)).toBe(true);
  });
});
