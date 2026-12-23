import { describe, expect, it } from "vitest";
import { aimWith, begin, cancel, choose, fail, hold, IDLE, land, miss, type DropInState } from "./store";

const SPOT = { lat: 40.75856, lon: -73.98553 };
const aiming = begin(IDLE, "mouse", "/?lat=1");
const diving = choose(aiming, SPOT);
const leaving = land(diving);

describe("drop-in states", () => {
  it("goes from aiming to diving to leaving", () => {
    expect(IDLE.phase).toBe("idle");
    expect(aiming).toMatchObject({ phase: "aiming", aim: "mouse", spot: null, back: "/?lat=1" });
    expect(diving).toMatchObject({ phase: "diving", spot: SPOT, back: "/?lat=1" });
    expect(leaving).toMatchObject({ phase: "leaving", spot: SPOT });
  });

  it("goes straight to diving when the place is already known", () => {
    expect(choose(IDLE, SPOT, "/?lat=2")).toMatchObject({ phase: "diving", spot: SPOT, back: "/?lat=2" });
  });

  it("stays put on a bad spot, and says so while aiming", () => {
    for (const bad of [null, { lat: NaN, lon: 0 }, { lat: 91, lon: 0 }, { lat: 0, lon: 200 }]) {
      const s = choose(aiming, bad);
      expect(s).toMatchObject({ phase: "aiming", spot: null, trouble: "missed" });
      expect(choose(IDLE, bad)).toBe(IDLE);
    }
    expect(choose(miss(aiming), SPOT)).toMatchObject({ phase: "diving", trouble: null });
  });

  it("takes one spot only: a second click during the dive changes nothing", () => {
    const other = { lat: 1, lon: 1 };
    expect(choose(diving, other)).toBe(diving);
    expect(choose(leaving, other)).toBe(leaving);
  });

  it("holds only on the way down, and lets go of it on landing", () => {
    const late = hold(diving, true);
    expect(late.late).toBe(true);
    expect(hold(late, true)).toBe(late);
    expect(land(late)).toMatchObject({ phase: "leaving", late: false });
    for (const s of [IDLE, aiming, leaving]) expect(hold(s, true)).toBe(s);
  });

  it("lets the visitor pick again when there is no city page to go to", () => {
    expect(fail(diving)).toMatchObject({ phase: "aiming", spot: null, trouble: "failed", back: "/?lat=1" });
    expect(choose(fail(diving), SPOT)).toMatchObject({ phase: "diving", trouble: null });
    for (const s of [IDLE, aiming, leaving]) expect(fail(s)).toBe(s);
  });

  it("lands only from a dive, so a cancelled dive never opens the game", () => {
    expect(land(cancel())).toBe(IDLE);
    expect(land(aiming)).toBe(aiming);
    expect(land(leaving)).toBe(leaving);
  });

  it("cancels from anywhere", () => {
    expect(cancel()).toBe(IDLE);
  });

  it("changes the way of aiming only while aiming, and starts only from idle", () => {
    expect(aimWith(aiming, "keys").aim).toBe("keys");
    expect(aimWith(aiming, "mouse")).toBe(aiming);
    for (const s of [IDLE, diving, leaving] as DropInState[]) expect(aimWith(s, "touch")).toBe(s);
    for (const s of [aiming, diving, leaving]) expect(begin(s, "touch", "/")).toBe(s);
  });
});
