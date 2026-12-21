import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { IDLE_INPUT, initialDriveState } from "./drive";
import { spectate, takeover } from "./pilots";
import {
  avoidanceInput, buildRoadGraph, buildTrafficWorld, buildWallGrid,
  channelEnu, createTrafficFleet, nearestWallDistance, resolveWalls,
  route, stepBoat, stepTraffic, gatedHumanInput, isOutsideCoverage, recoverVehicle, releaseTraffic, COVERAGE_RADIUS_M, CHANNEL_HALF_WIDTH, HUDSON_CHANNEL, boatCap, boatLane, coverageFraction, type MidtownScene,
} from "./traffic";

const scene = JSON.parse(
  readFileSync(new URL("../../public/practice/midtown.json", import.meta.url), "utf8"),
) as MidtownScene;

describe("NYC traffic", () => {
  it("graph route respects oneway direction", () => {
    const s: MidtownScene = {
      origin: { lon: 0, lat: 0 }, buildings: [],
      roads: [{ coordinates: [[0, 0], [0.001, 0], [0.002, 0]], oneway: "forward" }],
    };
    const g = buildRoadGraph(s);
    expect(route(g, 0, 2)).toEqual([0, 1, 2]);
    expect(route(g, 2, 0)).toEqual([]); // no wrong-way route
  });

  it("wall collision pushes out with impact impulse", () => {
    const s: MidtownScene = {
      origin: { lon: 0, lat: 0 }, roads: [],
      buildings: [{ rings: [[[0.0001, -0.001], [0.0001, 0.001], [0.001, 0.001], [0.001, -0.001], [0.0001, -0.001]]] }],
    };
    const grid = buildWallGrid(s);
    const state = { ...initialDriveState(Math.PI / 2), x: 10.4, z: 0, speed: 14, travel: Math.PI / 2 };
    const { state: out, impact } = resolveWalls(state, grid);
    expect(impact).toBeGreaterThan(5);
    expect(nearestWallDistance(grid, out.x, out.z)).toBeGreaterThanOrEqual(1.1);
    expect(Math.abs(out.speed)).toBeLessThan(14);
  });

  it("proactive braking for vehicle ahead; deadlock lower id yields", () => {
    const world = buildTrafficWorld(scene);
    const tf = createTrafficFleet(world, 7);
    const a = tf.vehicles[1], b = tf.vehicles[2];
    a.state = { ...initialDriveState(0), x: 0, z: 0, speed: 12 };
    b.state = { ...initialDriveState(0), x: 0, z: -9, speed: 2 };
    const input = avoidanceInput(a, { gas: 1, brake: 0, turn: 0, handbrake: false }, tf.vehicles);
    expect(input.gas).toBe(0);
    expect(input.brake).toBeGreaterThan(0.25);
    // Head-on, both stopped: lower id reverses, higher proceeds.
    a.state = { ...initialDriveState(0), x: 0, z: 0, speed: 0 };
    b.state = { ...initialDriveState(Math.PI), x: 0, z: -8, speed: 0, travel: Math.PI };
    expect(avoidanceInput(a, { gas: 1, brake: 0, turn: 0, handbrake: false }, tf.vehicles).brake).toBe(1);
    expect(avoidanceInput(b, { gas: 1, brake: 0, turn: 0, handbrake: false }, tf.vehicles).gas).toBe(1);
  });

  it("boat channel constraint, inertia and drag", () => {
    const channel = channelEnu();
    let s = { ...initialDriveState(Math.PI / 2), x: channel[2].x, z: channel[2].z, speed: 0 };
    for (let i = 0; i < 600; i++) s = stepBoat(s, { gas: 1, brake: 0, turn: 1, handbrake: false }, channel);
    expect(s.speed).toBeLessThanOrEqual(12);
    expect(s.speed).toBeGreaterThan(3); // inertia: reached way, drag-capped
    // Lateral distance to centreline stays within the safe channel.
    const d = Math.min(...channel.map((p) => Math.hypot(p.x - s.x, p.z - s.z)));
    expect(d).toBeLessThan(CHANNEL_HALF_WIDTH + 260); // segment spacing allowance
    let coast = { ...s, speed: 10 };
    for (let i = 0; i < 600; i++) coast = stepBoat(coast, IDLE_INPUT, channel);
    expect(Math.abs(coast.speed)).toBeLessThan(2); // drag stops it
  });

  it("deterministic 600-tick sim: no NaN, pilots stay out of buildings, boats on channel", () => {
    const run = () => {
      const world = buildTrafficWorld(scene);
      const tf = createTrafficFleet(world, 7);
      let minWall = Infinity;
      for (let t = 0; t < 600; t++) {
        stepTraffic(tf, world, IDLE_INPUT);
        for (const v of tf.vehicles) {
          expect(Number.isFinite(v.state.x + v.state.z + v.state.speed)).toBe(true);
          if (v.id < 6) minWall = Math.min(minWall, nearestWallDistance(world.walls, v.state.x, v.state.z));
        }
      }
      return { tf, minWall };
    };
    const a = run(), b = run();
    expect(a.minWall).toBeGreaterThan(0.85); // circle radius 1.15, grid tolerance
    expect(a.tf.vehicles.map((v) => [v.state.x.toFixed(3), v.state.z.toFixed(3)]))
      .toEqual(b.tf.vehicles.map((v) => [v.state.x.toFixed(3), v.state.z.toFixed(3)]));
    const moved = a.tf.vehicles.slice(1).filter((v) => Math.abs(v.state.speed) > 0.1 || v.reached > 0);
    expect(moved.length).toBeGreaterThanOrEqual(5);
  });

  it("stall escape: blocked pilot reverses and repaths, no indefinite stall", () => {
    const world = buildTrafficWorld(scene);
    const tf = createTrafficFleet(world, 3);
    const v = tf.vehicles[1];
    v.state = { ...v.state, speed: 0 };
    // Pin speed each tick by zeroing after step would fight physics;
    // instead assert escape triggers when stuck counter saturates.
    v.stuckTicks = 101;
    stepTraffic(tf, world, IDLE_INPUT);
    // Either escaping now or already moving again — never stuck forever.
    expect(v.escapeTicks > 0 || Math.abs(v.state.speed) > 0).toBe(true);
  });
});

describe("Hudson channel + pair impulse regressions", () => {
  it("channel runs NE mid-river, not into New Jersey", () => {
    for (let i = 1; i < HUDSON_CHANNEL.length; i++) {
      expect(HUDSON_CHANNEL[i][0]).toBeGreaterThan(HUDSON_CHANNEL[i - 1][0]); // east as lat rises
      expect(HUDSON_CHANNEL[i][1]).toBeGreaterThan(HUDSON_CHANNEL[i - 1][1]);
    }
    expect(HUDSON_CHANNEL[0]).toEqual([-74.018, 40.745]);
    expect(HUDSON_CHANNEL[HUDSON_CHANNEL.length - 1]).toEqual([-74.0026, 40.772]);
  });
  it("head-on pair: signed normal impulse, tangent preserved, coincident separated", () => {
    const world = buildTrafficWorld(scene);
    const tf = createTrafficFleet(world, 7);
    const a = tf.vehicles[1], b = tf.vehicles[2];
    // Head-on along x: a eastbound +10, b westbound +10 (travel pi/2 vs -pi/2)
    a.state = { ...initialDriveState(Math.PI / 2), x: 0, z: -4000, speed: 10, travel: Math.PI / 2 };
    b.state = { ...initialDriveState(-Math.PI / 2), x: 3, z: -4000, speed: 10, travel: -Math.PI / 2 };
    stepTraffic(tf, world, IDLE_INPUT);
    // Closing impulse must not average to shared forward speed: both slowed/reversed along normal
    expect(Math.abs(a.state.speed)).toBeLessThan(10);
    expect(Math.abs(b.state.speed)).toBeLessThan(10);
    expect(Math.hypot(b.state.x - a.state.x, b.state.z - a.state.z)).toBeGreaterThanOrEqual(4.3);
    // Coincident centres fully separate
    a.state = { ...a.state, x: 0, z: -4000, speed: 0 };
    b.state = { ...b.state, x: 0, z: -4000, speed: 0 };
    stepTraffic(tf, world, IDLE_INPUT);
    expect(Math.hypot(b.state.x - a.state.x, b.state.z - a.state.z)).toBeGreaterThanOrEqual(4.3);
  });
  it("boats each cover >1km in 5 minutes on channel", () => {
    const world = buildTrafficWorld(scene);
    const tf = createTrafficFleet(world, 7);
    const dist = new Map<number, number>([[6, 0], [7, 0]]);
    const prev = new Map(tf.vehicles.filter((v) => v.id >= 6).map((v) => [v.id, { x: v.state.x, z: v.state.z }]));
    for (let t = 0; t < 18000; t++) {
      stepTraffic(tf, world, IDLE_INPUT);
      for (const v of tf.vehicles.filter((v) => v.id >= 6)) {
        const p = prev.get(v.id)!;
        dist.set(v.id, dist.get(v.id)! + Math.hypot(v.state.x - p.x, v.state.z - p.z));
        prev.set(v.id, { x: v.state.x, z: v.state.z });
      }
    }
    expect(dist.get(6)!).toBeGreaterThan(1000);
    expect(dist.get(7)!).toBeGreaterThan(1000);
  }, 60000);
});

describe("spectate gating + coverage recovery", () => {
  it("spectating another vehicle zeroes human input; return restores", () => {
    const world = buildTrafficWorld(scene);
    const tf = createTrafficFleet(world, 7);
    const gas = { gas: 1, brake: 0, turn: 0.5, handbrake: false };
    takeover(tf, 5); // Racer
    expect(gatedHumanInput(tf, gas)).toEqual(gas);
    spectate(tf, 6); // watch Skipper: must not drive Racer blind
    expect(gatedHumanInput(tf, gas)).toEqual(IDLE_INPUT);
    const before = { ...tf.vehicles[5].state };
    for (let t = 0; t < 120; t++) stepTraffic(tf, world, gas);
    expect(Math.abs(tf.vehicles[5].state.speed)).toBeLessThan(0.5);
    expect(Math.hypot(tf.vehicles[5].state.x - before.x, tf.vehicles[5].state.z - before.z)).toBeLessThan(2);
    spectate(tf, tf.controlled); // Return
    expect(gatedHumanInput(tf, gas)).toEqual(gas);
  });
  it("coverage check + recovery: car to road, boat to channel, zero speed", () => {
    const world = buildTrafficWorld(scene);
    const tf = createTrafficFleet(world, 7);
    const car = tf.vehicles[1];
    car.state = { ...car.state, x: 3000, z: 0, speed: 20 };
    expect(isOutsideCoverage(world, car)).toBe(true);
    recoverVehicle(tf, world, car);
    expect(isOutsideCoverage(world, car)).toBe(false);
    expect(car.state.speed).toBe(0);
    expect(tf.routes.get(car.id)!.path.length).toBeGreaterThan(1);
    const boat = tf.vehicles[6];
    boat.state = { ...boat.state, x: 5000, z: 5000, speed: 9 };
    expect(isOutsideCoverage(world, boat)).toBe(true);
    recoverVehicle(tf, world, boat);
    expect(isOutsideCoverage(world, boat)).toBe(false);
    expect(boat.state.speed).toBe(0);
  });
  it("release recovers OOB NPC; step guard recovers far-OOB NPC", () => {
    const world = buildTrafficWorld(scene);
    const tf = createTrafficFleet(world, 7);
    takeover(tf, 5);
    tf.vehicles[5].state = { ...tf.vehicles[5].state, x: COVERAGE_RADIUS_M + 800, z: 0, speed: 25 };
    releaseTraffic(tf, world);
    expect(tf.controlled).toBe(0);
    expect(isOutsideCoverage(world, tf.vehicles[5])).toBe(false);
    tf.vehicles[2].state = { ...tf.vehicles[2].state, x: -4000, z: 0, speed: 10 };
    stepTraffic(tf, world, IDLE_INPUT);
    expect(isOutsideCoverage(world, tf.vehicles[2])).toBe(false);
  });
});

describe("hill-climb batch 1 tuning", () => {
  it("Learner completes goals within 180 s (seed 7)", () => {
    const world = buildTrafficWorld(scene);
    const tf = createTrafficFleet(world, 7);
    for (let t = 0; t < 180 * 60; t++) stepTraffic(tf, world, IDLE_INPUT);
    expect(tf.vehicles[1].reached).toBeGreaterThanOrEqual(1);
  }, 60000);
  it("boats have distinct lanes, caps and travel", () => {
    expect(boatLane(6)).not.toBe(boatLane(7));
    expect(boatCap(6)).toBeLessThan(boatCap(7));
    const world = buildTrafficWorld(scene);
    const tf = createTrafficFleet(world, 7);
    const dist = [0, 0], prev = [6, 7].map((id) => ({ ...tf.vehicles[id].state }));
    for (let t = 0; t < 180 * 60; t++) {
      stepTraffic(tf, world, IDLE_INPUT);
      [6, 7].forEach((id, i) => {
        dist[i] += Math.hypot(tf.vehicles[id].state.x - prev[i].x, tf.vehicles[id].state.z - prev[i].z);
        prev[i] = { ...tf.vehicles[id].state };
      });
    }
    expect(Math.abs(dist[0] - dist[1])).toBeGreaterThan(40); // no longer metronomes
    expect(dist[0]).toBeGreaterThan(500);
  }, 60000);
  it("coverageFraction warns at 80% before outside", () => {
    const world = buildTrafficWorld(scene);
    const tf = createTrafficFleet(world, 7);
    const v = tf.vehicles[0];
    v.state = { ...v.state, x: COVERAGE_RADIUS_M * 0.85, z: 0 };
    expect(coverageFraction(world, v)).toBeGreaterThanOrEqual(0.8);
    expect(isOutsideCoverage(world, v)).toBe(false);
    v.state = { ...v.state, x: COVERAGE_RADIUS_M * 1.05 };
    expect(isOutsideCoverage(world, v)).toBe(true);
  });
});
