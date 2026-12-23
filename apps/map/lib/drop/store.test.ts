import { describe, expect, it } from "vitest";
import { FRESH, hear } from "./store";

describe("news from the engine", () => {
  it("goes from loading to playing", () => {
    let s = { ...FRESH, ...hear(FRESH, ["progress", { engine: 0.5 }], 0) };
    expect(s.progress).toBe(0.5);
    s = { ...s, ...hear(s, ["phase", { phase: "dive", us: true }], 1) };
    s = { ...s, ...hear(s, ["dive", { line: "Laying out the streets", above: 90, cells: 4, late: 3 }], 2) };
    expect([s.phase, s.line]).toEqual(["dive", "Laying out the streets"]);
    s = { ...s, ...hear(s, ["phase", { phase: "play", street: "Congress Avenue", found: true, empty: false }], 3) };
    expect([s.phase, s.line, s.note]).toEqual(["play", null, null]);
  });
  it("says once what a place lacks", () => {
    const far = { ...FRESH, us: false };
    expect(hear(far, ["phase", { phase: "play", street: null, found: true, empty: false }], 5).note?.text).toMatch(/coarse/);
  });
  it("keeps one trouble a service", () => {
    let s = { ...FRESH };
    for (let i = 0; i < 50; i++) s = { ...s, ...hear(s, ["trouble", { svc: i % 2 ? "nws" : "blocks", why: "x" }], i) };
    expect(s.troubles.map((t) => [t.svc, t.when]).sort()).toEqual([["blocks", 48], ["nws", 49]]);
  });
  it("tells a broken engine from a small fault", () => {
    expect(hear(FRESH, ["fault", { text: "x" }], 0)).toEqual({});
    expect(hear(FRESH, ["broken", { text: "x" }], 0).phase).toBe("failed");
  });
});
