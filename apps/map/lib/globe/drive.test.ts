import { describe, expect, it } from "vitest";
import { enuToLonLat, gamepadToInput, initialDriveState, keysToInput, nextDriveCamera, stepDrive } from "./drive";

const run = (input: Parameters<typeof stepDrive>[1], ticks: number, heading = 0) => {
  let s = initialDriveState(heading);
  for (let i = 0; i < ticks; i++) s = stepDrive(s, input);
  return s;
};

describe("globe free-drive physics", () => {
  it("accelerates north and brakes to reverse", () => {
    const fwd = run({ gas: 1, brake: 0, turn: 0, handbrake: false }, 180);
    expect(fwd.speed).toBeGreaterThan(25);
    expect(fwd.z).toBeLessThan(-45); // north is -z
    expect(Math.abs(fwd.x)).toBeLessThan(0.01);
    const rev = run({ gas: 0, brake: 1, turn: 0, handbrake: false }, 180);
    expect(rev.speed).toBeLessThan(-5);
    expect(rev.z).toBeGreaterThan(5);
  });
  it("steers only while moving and drifts wider with handbrake", () => {
    const still = run({ gas: 0, brake: 0, turn: 1, handbrake: false }, 60);
    expect(still.heading).toBe(0);
    const grip = run({ gas: 1, brake: 0, turn: 1, handbrake: false }, 240);
    let drift = run({ gas: 1, brake: 0, turn: 0, handbrake: false }, 180);
    for (let i = 0; i < 45; i++) drift = stepDrive(drift, { gas: 1, brake: 0, turn: 1, handbrake: true });
    expect(grip.heading).toBeGreaterThan(0.5);
    // Handbrake: heading rotates but travel lags further behind.
    expect(Math.abs(drift.heading - drift.travel)).toBeGreaterThan(Math.abs(grip.heading - grip.travel));
  });
  it("maps keys and gamepad with deadzone", () => {
    expect(keysToInput(new Set(["KeyW", "KeyA", "Space"]))).toEqual({ gas: 1, brake: 0, turn: -1, handbrake: true });
    expect(gamepadToInput({ axes: [0.05], buttons: [] }).turn).toBe(0);
    const pad = gamepadToInput({ axes: [1], buttons: Array.from({ length: 8 }, (_, i) => ({ value: i === 7 ? 0.8 : 0 })) });
    expect(pad.turn).toBeCloseTo(1);
    expect(pad.gas).toBeCloseTo(0.8);
    expect(gamepadToInput(null).gas).toBe(0);
  });
  it("converts ENU offsets and cycles cameras", () => {
    const [lon, lat] = enuToLonLat(-97.7, 30.28, 1113.2, -1113.2);
    expect(lat).toBeCloseTo(30.29, 3);
    expect(lon).toBeGreaterThan(-97.7);
    expect(nextDriveCamera("chase")).toBe("hood");
    expect(nextDriveCamera("top")).toBe("chase");
  });
});
