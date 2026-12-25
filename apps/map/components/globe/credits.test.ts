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

  it("can be read: 11 px, bright on a dark edge", () => {
    expect(rule(".map-credits .cesium-widget-credits")).toMatch(/font-size: 11px;[\s\S]*rgba\(255, 255, 255, 0\.85\);\s*text-shadow:/);
  });

  it("stand over the bar of a phone, and higher while the voice bar or the clock is there", () => {
    expect(rule("main:has(.mobile-nav) .map-credits")).toMatch(/bottom: calc\(68px \+ var\(--over-voice, 0px\) \+ var\(--over-clock, 0px\)/);
    expect(rule("main:has(.mobile-nav):has(.map-voice) .map-credits")).toContain("--over-voice: 60px");
    expect(rule("main:has(.mobile-nav):has(.map-timeline) .map-credits")).toContain("--over-clock: 66px");
  });
});
