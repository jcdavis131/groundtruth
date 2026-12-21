import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { initialDriveState } from "./drive";
import {
  PILOT_PROFILES, createFleet, decide, release, spectate, stepFleet, takeover,
} from "./pilots";

const idle = { gas: 0, brake: 0, turn: 0, handbrake: false };

describe("globe pilots", () => {
  it("seven named distinct profiles", () => {
    expect(PILOT_PROFILES.map((p) => p.name)).toEqual(
      ["Learner", "Courier", "Drifter", "Scout", "Racer", "Skipper", "Rescue"]);
    expect(new Set(PILOT_PROFILES.map((p) => p.color)).size).toBe(7);
    expect(new Set(PILOT_PROFILES.map((p) => p.targetSpeed)).size).toBeGreaterThan(5);
  });
  it("policy steers toward target and accelerates", () => {
    const s = initialDriveState(0); // facing north
    const east = decide(PILOT_PROFILES[1], s, { x: 200, z: 0 }, []);
    expect(east.turn).toBeGreaterThan(0.5);
    const ahead = decide(PILOT_PROFILES[1], { ...s, speed: 5 }, { x: 0, z: -200 }, []);
    expect(Math.abs(ahead.turn)).toBeLessThan(0.1);
    expect(ahead.gas).toBeGreaterThan(0);
  });
  it("separation pushes away from a neighbour ahead", () => {
    const s = { ...initialDriveState(0), speed: 10 };
    const neighbour = { ...initialDriveState(0), x: 2, z: -8, speed: 10 };
    const withN = decide(PILOT_PROFILES[1], s, { x: 0, z: -200 }, [neighbour]);
    const without = decide(PILOT_PROFILES[1], s, { x: 0, z: -200 }, []);
    expect(withN.turn).toBeLessThan(without.turn); // veers left, away
  });
  it("seeded fleet run is deterministic and pilots move", () => {
    const run = () => {
      const f = createFleet(7, 0.3);
      for (let i = 0; i < 600; i++) stepFleet(f, idle);
      return f.vehicles.map((v) => [v.state.x.toFixed(3), v.state.z.toFixed(3), v.reached]);
    };
    expect(run()).toEqual(run());
    const f = createFleet(7, 0);
    for (let i = 0; i < 600; i++) stepFleet(f, idle);
    expect(f.vehicles).toHaveLength(8);
    expect(f.vehicles.slice(1).every((v) => Math.hypot(v.state.x, v.state.z) > 5)).toBe(true);
  });
  it("takeover pauses AI, release resumes, spectate is independent", () => {
    const f = createFleet(3, 0);
    takeover(f, 5); // Racer
    expect(f.controlled).toBe(5);
    expect(f.spectate).toBe(5);
    const before = { ...f.vehicles[5].state };
    for (let i = 0; i < 120; i++) stepFleet(f, { gas: 1, brake: 0, turn: 0, handbrake: false });
    expect(Math.hypot(f.vehicles[5].state.x - before.x, f.vehicles[5].state.z - before.z)).toBeGreaterThan(3);
    spectate(f, 2);
    expect(f.controlled).toBe(5); // spectating doesn't steal control
    release(f);
    expect(f.controlled).toBe(0);
    expect(f.spectate).toBe(0);
  });
  it("harness mirrors profile params and holdout is disjoint", () => {
    const harness = readFileSync(new URL("../../scripts/globe-pilots.cjs", import.meta.url), "utf8");
    for (const p of PILOT_PROFILES) {
      expect(harness).toContain(`name: '${p.name}', targetSpeed: ${p.targetSpeed}, delayTicks: ${p.delayTicks}`);
    }
    expect(harness).toContain("promoted: false");
    expect(harness).toContain("+ 500 + i"); // holdout offset, disjoint from train
  });
});

describe("DriveMode Cesium pose regression", () => {
  it("never passes entity.position (a Property) to headingPitchRollQuaternion", async () => {
    const fs = await import("node:fs");
    const src = fs.readFileSync(new URL("../../components/globe/DriveMode.tsx", import.meta.url), "utf8");
    expect(src).toContain("const pos = Cesium.Cartesian3.fromDegrees(lon, lat, rig.groundH + up);");
    expect(src).not.toMatch(/headingPitchRollQuaternion\(\s*entity\.position/);
    expect(src).toContain("viewer.terrainProvider?.availability");
  });
});
