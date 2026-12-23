import { describe, expect, it } from "vitest";
import { firstRun, nextRun, runKey } from "./run";
import type { Entry } from "./entry";

const entry = { spot: { lat: 30.268, lon: -97.743 }, arrival: { h: 300, hd: 45, p: -55 } } as Entry;

describe("another start of the engine", () => {
  it("has a canvas of its own, also at the same place: the old one's context may be lost", () => {
    const keys = [firstRun(entry)];
    // The card was lost while the city was loading: there is no engine to ask for a place.
    for (let i = 0; i < 3; i++) keys.push(nextRun(keys[i], null));
    expect(new Set(keys.map(runKey)).size).toBe(4);
    expect(keys[3]).toMatchObject({ spot: entry.spot, arrival: entry.arrival, quality: null });
  });
  it("goes where the player was going, and keeps the quality they chose", () => {
    const low = nextRun(firstRun(entry), null, "low");
    expect(nextRun(low, { lat: 51.51, lon: -0.1347, hd: 90 })).toEqual({ n: 2, spot: { lat: 51.51, lon: -0.1347 }, arrival: { h: 160, hd: 90, p: -50 }, quality: "low" });
  });
});
