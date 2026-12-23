import { expect, it } from "vitest";
import { PLACES } from "./places";
import { validSpot } from "./cityUrl";
import { blocksAround } from "./cityWarm";

it("starts in Austin at Congress and 6th, then a dozen other cities, each a real place the block service covers", () => {
  expect(PLACES[0]).toMatchObject({ city: "Austin", lat: 30.26826, lon: -97.74286 });
  expect(PLACES).toHaveLength(13);
  expect(new Set(PLACES.map((p) => p.city)).size).toBe(13);
  for (const p of PLACES) {
    expect(validSpot(p)).toBe(true);
    expect(p.hd).toBeGreaterThanOrEqual(0);
    expect(p.hd).toBeLessThan(360);
    expect(blocksAround(p)).toHaveLength(9);
  }
});
