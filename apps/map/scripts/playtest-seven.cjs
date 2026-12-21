#!/usr/bin/env node
// Node 24: node scripts/playtest-seven.cjs [seed]. One isolated NYC world per role.
// Input, movement and focus proxies only. No browser, rendering, phone or human data.
'use strict';
const assert = require('node:assert/strict');
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const roles = ['first-time', 'reckless', 'explorer', 'cinematographer', 'mobile', 'speedrunner', 'designer'];
const round = n => Math.round(n * 100) / 100;
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

async function scenario({ role, seed }) {
  // Resolve the application's extensionless TS imports without copying the physics.
  require('node:module').registerHooks({
    resolve(spec, context, next) {
      const result = next(/^\.\/(drive|pilots|traffic)$/.test(spec) ? spec + '.ts' : spec, context);
      if (/\/lib\/globe\/(drive|pilots|traffic)\.ts$/.test(result.url)) result.format = 'module-typescript';
      return result;
    },
  });
  const { IDLE_INPUT: idle, mergeInputs, nextDriveCamera } = await import('../lib/globe/drive.ts');
  const { spectate, takeover, release } = await import('../lib/globe/pilots.ts');
  const { buildTrafficWorld, createTrafficFleet, stepTraffic, nearestWallDistance, releaseTraffic, gatedHumanInput } =
    await import('../lib/globe/traffic.ts');
  const scene = require('../public/practice/midtown.json');
  const world = buildTrafficWorld(scene);
  const f = createTrafficFleet(world, seed);
  const cars = f.vehicles;
  const gas = { ...idle, gas: 1 };
  const step = (ticks = 1, input = idle) => {
    for (let i = 0; i < ticks; i++) {
      stepTraffic(f, world, input);
      for (const v of cars) {
        const { x, z, speed, heading, travel } = v.state;
        assert(Number.isFinite(x + z + speed + heading + travel), 'invalid pose for ' + v.name);
      }
    }
  };
  switch (role) {
    case 'first-time': {
      assert.equal(cars.length, 8);
      assert.equal(new Set(cars.map(v => v.name)).size, 8);
      const clearance = Math.min(...cars.slice(0, 6).map(({ state: s }) =>
        nearestWallDistance(world.walls, s.x, s.z)));
      assert(clearance >= 1.15, 'spawn touches a wall');
      const start = { ...cars[0].state };
      step(60, gas);
      const moved = distance(start, cars[0].state);
      assert(moved > 1, 'throttle failed to move player');
      return { spawnWallClearanceM: round(clearance), firstSecondM: round(moved) };
    }
    case 'reckless': {
      // Isolate a head-on impact from intersections and AI steering on the first tick.
      const [a, b] = cars;
      const { x, z } = a.state;
      for (const [v, sign] of [[a, 1], [b, -1]]) {
        const heading = sign * Math.PI / 2;
        Object.assign(v.state, { x: x - sign * 2.4, z, speed: 24, heading, travel: heading });
      }
      step();
      const separation = distance(a.state, b.state);
      assert(f.impacts > 0 && separation >= 4.4 - 1e-6, 'pair overlap after impact');
      assert(Math.abs(a.state.speed) + Math.abs(b.state.speed) < 48, 'no energy lost');
      const vx = v => v.state.speed * Math.sin(v.state.travel);
      const closing = vx(a) - vx(b);
      assert(closing <= 0, 'still closing after head-on');
      assert.equal(f.impactMask & 3, 3);
      return { separationM: round(separation), postImpactClosingMps: round(closing),
        warning: closing > 0 ? 'velocity still closing after impact' : null };
    }
    case 'explorer': {
      const racer = cars.find(v => v.name === 'Racer');
      takeover(f, racer.id);
      const edge = () => Math.max(Math.abs(racer.state.x), Math.abs(racer.state.z)) - scene.radiusM;
      let firstExit = null;
      for (let i = 0; i < 7200; i++) {
        step(1, gas);
        if (edge() > 0 && firstExit === null) firstExit = f.tick;
      }
      const atRelease = edge();
      releaseTraffic(f, world);
      step(7200);
      return { firstExitTick: firstExit, coverageHalfWidthM: scene.radiusM,
        beyondAtReleaseM: round(Math.max(0, atRelease)), beyondAfter120sM: round(Math.max(0, edge())),
        warning: edge() > 0 ? 'outside scene two minutes after AI resumed' : null };
    }
    case 'cinematographer': {
      let camera = 'chase', maxJump = 0;
      for (const id of [5, 6, 7, 1, 0, 3]) {
        step(60);
        const before = cars[f.spectate].state;
        spectate(f, id);
        camera = nextDriveCamera(camera);
        assert.equal(f.spectate, id);
        assert.equal(f.controlled, 0);
        maxJump = Math.max(maxJump, distance(before, cars[id].state));
      }
      assert.equal(camera, 'chase');
      return { targetChanges: 6, maxTargetJumpM: round(maxJump) };
    }
    case 'mobile': {
      const combined = mergeInputs(gas, { ...idle, turn: 1 });
      assert.equal(combined.turn, 1);
      const s = cars[0].state;
      const heading = s.heading;
      step(30, combined);
      const turn = cars[0].state.heading - heading;
      assert(turn > 0 && cars[0].state.speed > 0);
      step(20, gas);
      assert.equal(cars[0].state.steer, 0);
      return { combinedInputTurnRad: round(turn), speedAfterSteeringReleaseMps: round(cars[0].state.speed) };
    }
    case 'speedrunner': {
      let split = 0;
      for (let i = 0; i < 70; i++) {
        const id = i % 7 + 1;
        const pose = { ...cars[id].state };
        takeover(f, id);
        assert.deepEqual(cars[id].state, pose);
        assert.equal(f.controlled, id);
        step(1, gas);
        spectate(f, id % 7 + 1);
        if (f.controlled !== f.spectate) { split++; assert.equal(gatedHumanInput(f, gas).gas, 0); }
        release(f);
        assert.equal(f.controlled, 0);
        assert.equal(f.spectate, 0);
        step();
      }
      return { cycles: 70, distinctViewAndControlAfterSpectate: split };
    }
    case 'designer': {
      const start = cars.map(v => ({ ...v.state }));
      step(10800);
      const pilots = cars.slice(1).map(v => ({ name: v.name, displacementM: round(distance(start[v.id], v.state)),
        roadGoals: v.id <= 5 ? v.reached : null }));
      return { seconds: 180, impactCounter: f.impacts, pilots };
    }
  }
}

function launch(role, seed) {
  return new Promise(resolve => {
    const worker = new Worker(__filename, { workerData: { role, seed } });
    let metrics, error;
    worker.once('message', m => { metrics = m; });
    worker.once('error', e => { error = e.message; });
    worker.once('exit', code => resolve(code || !metrics
      ? { role, passed: false, error: error || 'worker exited ' + code }
      : { role, passed: true, metrics }));
  });
}
if (isMainThread) {
  const seed = Number(process.argv[2] ?? 7);
  assert(Number.isSafeInteger(seed) && seed >= 0 && seed <= 0xffffffff, 'expected uint32 seed');
  Promise.all(roles.map(role => launch(role, seed))).then(cases => {
    console.log(JSON.stringify({ scope: 'NYC simulation only, 60 Hz', seed, cases }, null, 2));
    if (cases.some(c => !c.passed)) process.exitCode = 1;
  });
} else {
  scenario(workerData).then(result => parentPort.postMessage(result));
}
