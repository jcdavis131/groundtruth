// The credits of the map's sources must be in sight: their licences ask for it. They were in the page and cut
// off to nothing, which no test of markup shows, so these read the rules that keep them on the screen.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const css = source("../../app/globals.css");
const rule = (selector: string) => css.split(`\n${selector} {`)[1]?.split("}")[0] ?? "";

describe("the credits of the map's sources", () => {
  it("have a box that does not cut them off", () => {
    const box = /ref=\{creditRef\}\s*className="([^"]*)"/.exec(source("./CesiumGlobe.tsx"))![1];
    expect(box.split(" ")).toContain("map-credits");
    expect(box).not.toMatch(/overflow|hidden|opacity/);
    expect(rule(".map-credits")).not.toMatch(/overflow|display/);
    expect(rule(".map-credits .cesium-widget-credits")).toMatch(/position: static;/);
  });

  it("stand over the vignette, which would darken them, and under every panel", () => {
    const layer = (path: string, of: RegExp) => Number(of.exec(source(path))![1]);
    const credits = layer("./CesiumGlobe.tsx", /map-credits absolute z-\[(\d+)\]/);
    expect(credits).toBeGreaterThan(layer("../hud/HudFrame.tsx", /absolute inset-0 z-(\d+)/));
    expect(credits).toBeLessThan(layer("../hud/TopBar.tsx", /top-0 z-(\d+)/));
  });

  it("can be read: 11 px, bright on a dark edge", () => {
    expect(rule(".map-credits .cesium-widget-credits")).toMatch(/font-size: 11px;[\s\S]*rgba\(255, 255, 255, 0\.85\);\s*text-shadow:/);
  });

  it("give a finger 44 px that nothing shares", () => {
    const touch = css.split("@media (pointer: coarse) {\n  .map-credits .cesium-credit-expand-link {")[1].split("}")[0];
    const [top, , bottom] = /padding: (\d+)px (\d+)px (\d+)px 0;/.exec(touch)!.slice(1).map(Number);
    expect(top + 14 + bottom).toBeGreaterThanOrEqual(44);
    // Pulled up it would lie under the logo, which its opacity draws on top.
    expect(touch).not.toMatch(/margin(-top)?: -/);
  });

  it("stand over the bar of a phone, and higher while the voice bar or the clock is there", () => {
    expect(rule("main:has(.mobile-nav) .map-credits")).toMatch(/bottom: calc\(68px \+ var\(--over-voice, 0px\) \+ var\(--over-clock, 0px\)/);
    expect(rule("main:has(.mobile-nav):has(.map-voice) .map-credits")).toContain("--over-voice: 60px");
    expect(rule("main:has(.mobile-nav):has(.map-timeline) .map-credits")).toContain("--over-clock: 66px");
  });

  it("stay free under the clock of the workspace, whose short row reaches their corner", () => {
    // Two lines of 14 px from 18 px above the edge; the row itself stands 12 px above it.
    const lift = (text = "") => Number(/margin-bottom: (\d+)px;/.exec(text)?.[1] ?? 0);
    expect(lift(rule("main:has(.desk-pane) .map-timeline")) + 12).toBeGreaterThanOrEqual(18 + 2 + 14 + 14);
    const touch = css.split("@media (pointer: coarse) {\n  main:has(.desk-pane) .map-timeline {")[1]?.split("}")[0];
    expect(lift(touch) + 12).toBeGreaterThanOrEqual(18 - 8 + 44 + 2 + 14);
    expect(rule("main:has(.desk-pane) .map-voice")).toContain("grid-column: 1 / -1;");
  });
});
