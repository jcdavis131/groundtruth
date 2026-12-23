import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FRESH, useDropUi, type DropUi, type Panel } from "@/lib/drop/store";
import type { DropState } from "@/lib/drop/engine";
import Arriving from "./Arriving";
import Hud from "./Hud";
import Panels from "./Panels";

const nothing = () => {};
const state: DropState = { mode: "walk", kmh: 0, first: true, offer: "", note: "", street: "Congress Avenue", lat: 30.27, lon: -97.74, x: 0, y: 0, heading: 16, above: 1.7, loaded: 1, empty: false, level: "measured" };
// On the server zustand reads the first state, so that is the one these tests fill.
const show = (s: Partial<DropUi>) => void Object.assign(useDropUi.getInitialState(), FRESH, s);
afterEach(() => show({}));

const hud = (touch = false) => renderToStaticMarkup(<Hud touch={touch} back={nothing} open={nothing} pause={nothing} restart={nothing} game={null} />);

describe("the city's interface", () => {
  it("always credits the map and says that fronts are invented", () => {
    show({ phase: "play", state });
    for (const touch of [false, true]) {
      expect(hud(touch)).toContain("© OpenStreetMap contributors");
      expect(hud(touch)).toContain("fronts invented");
    }
  });
  it("has a sign, a way back and a name on every button", () => {
    show({ phase: "play", state });
    const html = hud();
    expect(html).toContain("Congress Avenue");
    expect(html).toContain('aria-label="Back to the globe"');
    for (const [, tag, inside] of html.matchAll(/<button([^>]*)>(.*?)<\/button>/g)) expect(/aria-label="[^"]+"/.test(tag) || inside.replace(/<[^>]+>/g, "").trim()).toBeTruthy();
  });
  it("keeps the tools out of the way of the travel bar in a small flat window", () => {
    show({ phase: "play", state });
    const html = hud();
    const tools = /<nav[^>]*class="([^"]*)"/.exec(html)?.[1] ?? "";
    // A column only where the window is taller than it is wide: in a flat one it would reach down into the bar.
    expect(tools).toContain("max-sm:portrait:flex-col");
    expect(tools).not.toMatch(/(^| )max-sm:flex-col/);
    // One row there: the keys' letters stay away.
    expect(html).toMatch(/Helicopter<span aria-hidden="true" class="max-sm:hidden">/);
  });
  it("keeps the place when the card is lost", () => {
    show({ phase: "play", state, lost: true });
    expect(hud()).toContain("Start again here");
  });
  it.each(["search", "notes", "settings", "help", "credits", "map"] as Panel[])("opens %s", (panel) => {
    show({ phase: "play", state, panel, credits: [{ text: "OpenStreetMap contributors", url: "https://www.openstreetmap.org/copyright" }] });
    vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "" }));
    vi.stubGlobal("document", { documentElement: { classList: { contains: () => false } } });
    const html = renderToStaticMarkup(<Panels game={null} notes={[]} notesFailed={false} touch={false} open={nothing} back={nothing} quality="high" restart={nothing} />);
    vi.unstubAllGlobals();
    expect(html).toContain('role="dialog"');
    expect(html).toMatch(/aria-label="Close /);
  });
  it("says why there is no city, and what to do", () => {
    show({ phase: "failed", failure: "This browser has no WebGL 2, which the city needs to draw." });
    const html = renderToStaticMarkup(<Arriving back={nothing} skip={nothing} retry={nothing} />);
    for (const s of ["The city did not open", "no WebGL 2", "Try again", "Back to the globe"]) expect(html).toContain(s);
  });
  it("lets nobody wait against their will", () => {
    show({ phase: "dive", line: "Asking for the map of this place" });
    expect(renderToStaticMarkup(<Arriving back={nothing} skip={nothing} retry={nothing} />)).toContain("Do not wait, land now");
  });
});
