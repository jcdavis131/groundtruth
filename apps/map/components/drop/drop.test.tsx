import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FRESH, useDropUi, type DropUi, type Panel } from "@/lib/drop/store";
import type { DropState } from "@/lib/drop/engine";
import { sayLine, troubleLine } from "@/lib/drop/words";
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
  it("shows no keyboard letter on a touch screen, and says how to look at what is real without one", () => {
    show({ phase: "play", state: { ...state, mode: "car", offer: "Stop and get out" } });
    expect(hud(false)).toContain(">Q</kbd>");
    expect(hud(true)).toContain("Stop and get out");
    expect(hud(true)).not.toContain("<kbd");
    show({ phase: "play", state, panel: "credits" });
    const sheet = (touch: boolean) => renderToStaticMarkup(<Panels game={null} notes={[]} notesFailed={false} touch={touch} open={nothing} back={nothing} quality="high" restart={nothing} />);
    expect(sheet(false)).toContain("Press E");
    expect(sheet(true)).not.toMatch(/Press [A-Z]/);
  });
  it("closes what it opens, also what is real", () => {
    show({ phase: "play", state, sources: true });
    for (const touch of [false, true]) expect(hud(touch)).toContain('aria-label="Close what is real?"');
  });
  it("says first that it is offline, whatever the engine has to say", () => {
    const engine = "Slowing down: the next streets are not here yet";
    expect(sayLine({ online: false, engine, trouble: troubleLine([], 1, 0, false), note: null })).toMatch(/offline/);
    expect(sayLine({ online: true, engine, trouble: null, note: "a note" })).toBe(engine);
    expect(sayLine({ online: true, engine: "", trouble: null, note: "a note" })).toBe("a note");
  });
  it("says that the ground is made level, for as long as it is", () => {
    show({ phase: "play", state: { ...state, level: "level" } });
    expect(hud()).toContain("ground made level");
    show({ phase: "play", state });
    expect(hud()).not.toContain("ground made level");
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
