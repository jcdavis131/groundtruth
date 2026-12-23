import { describe, expect, it } from "vitest";
import { begin, choose, fail, hold, IDLE, land, miss } from "./store";

const SPOT = { lat: 40.75856, lon: -73.98553 };
const aiming = begin(IDLE, "mouse", "/?lat=1");
const diving = choose(aiming, SPOT);
const leaving = land(diving);

// The rest of the states is in ./store.test.ts.
describe("the states of a dive to the city page", () => {
  it("holds only on the way down, and lets go of it on landing", () => {
    const late = hold(diving, true);
    expect(late.late).toBe(true);
    expect(hold(late, true)).toBe(late);
    expect(land(late)).toMatchObject({ phase: "leaving", late: false });
    for (const s of [IDLE, aiming, leaving]) expect(hold(s, true)).toBe(s);
  });

  it("lets the visitor pick again when there is no city page to go to", () => {
    expect(fail(diving)).toMatchObject({ phase: "aiming", spot: null, failed: true, back: "/?lat=1" });
    expect(choose(fail(diving), SPOT)).toMatchObject({ phase: "diving", failed: false });
    expect(miss(fail(diving))).toMatchObject({ missed: true, failed: false });
    for (const s of [IDLE, aiming, leaving]) expect(fail(s)).toBe(s);
  });
});
