import { expect, it } from "vitest";
import { FRESH, hear, type DropUi } from "@/lib/drop/store";
import { cityShows } from "./Carry";

const after = (...news: Parameters<typeof hear>[1][]) => news.reduce<DropUi>((s, n) => ({ ...s, ...hear(s, n, 0) }), FRESH);

it("lets go of the map's picture only when the city moves, is there, or will not come", () => {
  expect(cityShows(FRESH)).toBe(false);
  expect(cityShows(after(["progress", { engine: 1 }], ["phase", { phase: "loading", step: "place" }]))).toBe(false);
  const asking: Parameters<typeof hear>[1][] = [["phase", { phase: "dive", us: true }], ["dive", { line: "Asking for the map of this place", above: 300, cells: 0, late: 1 }]];
  expect(cityShows(after(...asking))).toBe(false);
  expect(cityShows(after(...asking, ["dive", { line: null, above: 290, cells: 1, late: 2 }]))).toBe(true);
  expect(cityShows(after(["phase", { phase: "play", street: null, empty: false }]))).toBe(true);
  expect(cityShows(after(["broken", { text: "x" }]))).toBe(true);
  expect(cityShows(after(["lost", {}]))).toBe(true);
});
