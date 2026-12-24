import { expect, it } from "vitest";
import { canDropAt } from "./city";
import { PLACES } from "./places";

it("starts in Austin at Congress and 6th, then a dozen other cities, each a place Drop in opens", () => {
  expect(PLACES[0]).toMatchObject({ city: "Austin", lat: 30.26826, lon: -97.74286 });
  expect(PLACES).toHaveLength(13);
  expect(new Set(PLACES.map((p) => p.city)).size).toBe(13);
  for (const p of PLACES) {
    expect(canDropAt(p)).toBe(true);
    expect(p.hd).toBeGreaterThanOrEqual(0);
    expect(p.hd).toBeLessThan(360);
  }
});
