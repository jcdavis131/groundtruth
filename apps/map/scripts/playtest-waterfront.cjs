#!/usr/bin/env node
// Node 24. One shared simulation with seven active pilots, then manual control checks.
// This measures the simulation only. No browser or rendering performance is inferred.
'use strict';
const assert = require('node:assert/strict');
require('node:module').registerHooks({
  resolve(spec, context, next) {
    const result = next(/^\.\/(drive|pilots|traffic|vehicle-art|hudson|hudson-passage|hudson-depth|hudson-scene)$/.test(spec) ? spec + '.ts' : spec, context);
    if (/\/lib\/globe\/(drive|pilots|traffic|vehicle-art|hudson|hudson-passage|hudson-depth|hudson-scene)\.ts$/.test(result.url)) result.format = 'module-typescript';
    return result;
  },
});
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
function lateral(p, line) {
  let best = Infinity;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i], dx = b.x - a.x, dz = b.z - a.z;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / (dx * dx + dz * dz)));
    best = Math.min(best, Math.hypot(p.x - a.x - t * dx, p.z - a.z - t * dz));
  }
  return best;
}

async function main() {
  const { IDLE_INPUT: idle, enuToLonLat } = await import('../lib/globe/drive.ts');
  const { spectate, takeover, decide } = await import('../lib/globe/pilots.ts');
  const { route, buildTrafficWorld, createWaterfrontWorld, createWaterfrontFleet, stepTraffic, recoverVehicle,
    isOutsideCoverage, nearestWallDistance, releaseTraffic, switchTrafficDriver, CHANNEL_HALF_WIDTH } = await import('../lib/globe/traffic.ts');
  const { hudsonExtent, sliceAt, projectedSigma, applyRelief } = await import('../lib/globe/hudson.ts');
  const { harborCamera, makeCloud } = await import('../lib/globe/hudson-depth.ts');
  for (const [w,h] of [[390,844],[1365,936],[844,390]]) {
    const cam = harborCamera({x:0,z:0},w,h,184);
    const p = cam.project(0,0);
    assert(Math.abs(p.x-w*.5)<1e-6 && Math.abs(p.z-h*.61)<1e-6);
    for (const [x,z] of [[-23,31],[7.4,-2]]) {
      const q = cam.project(x,z), a = cam.project(x+.001,z), b = cam.project(x,z+.001);
      for (const error of [(a.x-q.x)*1000-q.xx,(b.x-q.x)*1000-q.xz,
        (a.z-q.z)*1000-q.zx,(b.z-q.z)*1000-q.zz]) assert(Math.abs(error)<.001);
    }
    assert(Object.values(cam.project(cam.eyeX,cam.eyeZ,cam.eyeY)).every(Number.isFinite));
  }
  const grid = new Uint8ClampedArray(4*5*5);
  grid.set([255,0,0,1],4*6);
  grid.set([16,0,0,255],4*12);
  const {cloud,ranges} = makeCloud({x:0,z:0,width:5,height:5},grid,5,5);
  assert(cloud.length>4 && cloud.every(Number.isFinite));
  assert(Math.max(...cloud)===16,'AA edge spikes');
  assert(ranges.every((r,i)=>i===0||r.depth<=ranges[i-1].depth));
  const scan = new Uint8ClampedArray(4*5*5);
  for (const i of [6,7,8,11,13,16,17,18]) scan.set([8,255,0,255],4*i);
  grid.fill(0, 4*6, 4*7);
  assert.equal(applyRelief(grid,scan,5,5),0,'no new edges from sparse returns');
  assert.equal(grid[4*12],16,'keep unobserved footprint');
  scan.set([87,255,0,255],4*12);
  applyRelief(grid,scan,5,5);
  assert.equal(grid[4*12],16,'isolated lidar spike');
  scan.set([9,255,0,255],4*12);
  applyRelief(grid,scan,5,5);
  assert.equal(grid[4*12],9,'observed lidar cell');
  const sample = sliceAt(1,1,0,0,0,2,3,-1);
  assert.deepEqual(sample, {x:2,y:3,z:-1,alpha:Math.exp(-.5)});
  assert(Math.abs(projectedSigma(1,1)-1)<1e-6);
  const seconds = Number(process.argv[2] ?? 180);
  assert(Number.isInteger(seconds) && seconds >= 180 && seconds <= 3600);
  const base = buildTrafficWorld(require('../public/practice/midtown.json'));
  const { buildings } = require('../public/practice/hudson-buildings.json');
  assert(buildings.length > 0, 'Missing city building geometry');
  const world = createWaterfrontWorld(base, buildings), fleet = createWaterfrontFleet(world);
  const box = hudsonExtent(world.origin);
  assert(world.walls.segments.length>0);
  for (const v of fleet.vehicles) {
    assert(v.state.x>box.x && v.state.x<box.x+box.width);
    assert(v.state.z>box.z && v.state.z<box.z+box.height);
  }
  assert.equal(base.waterfront, undefined);
  assert.notEqual(base.channel, world.channel);
  assert.equal(fleet.vehicles.length, 8);
  const { loop } = world.waterfront;
  const road = [...loop, loop[0]].map(id => world.graph.nodes[id]);
  for (let i = 0; i < loop.length; i++) assert(road[i].edges.some(e => e.to === loop[(i + 1) % loop.length]));
  const stats = fleet.vehicles.map(v => ({ name: v.name, meters: 0, lateralMaxM: 0 }));
  const last = fleet.vehicles.map(v => v.state);
  for (let tick = 0; tick < seconds * 60; tick++) {
    stepTraffic(fleet, world, idle);
    for (const v of fleet.vehicles) {
      const { x, z, speed, heading } = v.state;
      assert(Number.isFinite(x + z + speed + heading) && !isOutsideCoverage(world, v), v.name);
      const moved = distance(last[v.id], v.state);
      assert(moved < 0.5, v.name + ' jumped or recovered');
      last[v.id] = v.state;
      const s = stats[v.id];
      s.meters += moved;
      const [lon, lat] = enuToLonLat(world.origin.lon, world.origin.lat, x, z);
      assert(lon >= -74.0068 && lon <= -73.9938 && lat >= 40.7647 && lat <= 40.7720, v.name + ' left district');
      if (v.id < 6) assert(nearestWallDistance(world.walls, x, z) >= 1.15);
      if (v.id) {
        s.lateralMaxM = Math.max(s.lateralMaxM, lateral(v.state, v.id < 6 ? road : world.channel));
        assert(s.lateralMaxM <= (v.id < 6 ? 6.2 : CHANNEL_HALF_WIDTH), v.name + ' off route');
      }
    }
  }
  assert.equal(fleet.impacts, 0);
  const pilots = stats.slice(1).map(({ name, meters, lateralMaxM }, i) => {
    assert(meters > seconds * 5, name + ' stalled');
    const laps = i < 5 ? fleet.vehicles[i + 1].reached : null;
    if (i < 5) assert(laps >= 2, name + ' failed to lap');
    return { name, meters: Math.round(meters), lateralMaxM: +lateralMaxM.toFixed(2), laps };
  });

  const f = createWaterfrontFleet(world);
  const human = f.vehicles[0], start = { ...human.state }, gas = { ...idle, gas: 1 };
  for (let i = 0; i < 60; i++) stepTraffic(f, world, gas);
  const firstSecondM = distance(start, human.state);
  assert(firstSecondM > 1);
  human.state.x += 1000;
  recoverVehicle(f, world, human);
  assert.deepEqual(human.state, start);
  for (const v of f.vehicles.slice(1)) {
    spectate(f, v.id);
    assert.equal(f.spectate, v.id);
    assert.equal(f.controlled, 0);
    const before = { ...v.state };
    takeover(f, v.id);
    assert.deepEqual(v.state, before);
    assert.equal(f.controlled, v.id);
    for (let i = 0; i < 60; i++) stepTraffic(f, world, gas);
    assert(distance(before, v.state) > 1);
    releaseTraffic(f, world);
    assert.equal(f.controlled, 0);
    assert.equal(f.spectate, 0);
    takeover(f, v.id);
    v.state.x += 2000;
    assert(isOutsideCoverage(world, v));
    releaseTraffic(f, world);
    assert(!isOutsideCoverage(world, v));
  }
  // With real footprints the first release clears on its own. The second
  // used to trap Learner against a wall for the entire 105-second run.
  for (const trigger of [260, 510]) {
    const retry = createWaterfrontFleet(world), learner = retry.vehicles[1];
    for (let i = 0; i < trigger; i++) stepTraffic(retry, world, idle);
    takeover(retry, 1);
    for (let k = 0; k < 135; k++) stepTraffic(retry, world,
      { ...gas, turn: k < 32 ? 0.55 : 0, handbrake: k > 75 && k < 84 });
    const before = { ...learner.state }, laps = learner.reached;
    releaseTraffic(retry, world);
    assert.deepEqual(learner.state, before);
    let jumps = 0;
    for (let i = 0; i < 105 * 60; i++) {
      const prev = learner.state;
      stepTraffic(retry, world, idle);
      if (distance(prev, learner.state) > 2) jumps++;
    }
    assert(learner.reached > laps, 'Learner failed to rejoin after handoff');
    assert(jumps <= (trigger === 510 ? 1 : 0), 'unnecessary recovery');
  }
  // Fleet → Drive without a separate Release used to strand Drifter.
  {
    const tf = createWaterfrontFleet(world), car = tf.vehicles[3], boat = tf.vehicles[6];
    for (let i = 0; i < 960; i++) stepTraffic(tf, world, idle);
    switchTrafficDriver(tf, world, car.id);
    for (let i = 0; i < 135; i++) stepTraffic(tf, world,
      { ...gas, turn: i < 32 ? 0.55 : 0, handbrake: i > 75 && i < 84 });
    const laps = car.reached, before = { ...boat.state };
    switchTrafficDriver(tf, world, boat.id);
    assert.equal(tf.controlled, boat.id);
    assert.equal(tf.spectate, boat.id);
    assert.deepEqual(boat.state, before);
    for (let i = 0; i < 105 * 60; i++) stepTraffic(tf, world, idle);
    assert(car.reached > laps, 'Drifter failed to rejoin after direct switch to Skipper');
    switchTrafficDriver(tf, world, 0);
    assert.equal(tf.controlled, 0);
    assert.equal(tf.spectate, 0);
  }
  // Play alongside the fleet, then leave our car on the circuit while boating.
  // Exercise one reproducible handoff by default or sweep 30 stop points.
  const stops = process.argv.includes('--parked') ? Array.from({ length: 30 }, (_, i) => 840 + 144 * i) : [840];
  if (process.argv.includes('--parked')) stops.push(4140, 4689, 5130);
  for (const stop of stops) {
    const tf = createWaterfrontFleet(world), human = tf.vehicles[0], pilots = tf.vehicles.slice(1, 6);
    const approach = route(world.graph, world.waterfront.entry, loop[3]).slice(1);
    const path = [...approach, ...loop.slice(4), ...loop.slice(0, 4)];
    let i = 0;
    for (let tick = 0; tick < stop; tick++) {
      while (distance(human.state, world.graph.nodes[path[i]]) < 8) {
        if (++i === path.length) i = approach.length;
      }
      const input = decide({ targetSpeed: 8, drift: false }, human.state, world.graph.nodes[path[i]],
        tf.vehicles.slice(1).map(v => v.state));
      stepTraffic(tf, world, input);
    }
    const laps = pilots.map(v => v.reached);
    switchTrafficDriver(tf, world, 6);
    for (let tick = 0; tick < 150 * 60; tick++) {
      stepTraffic(tf, world, tick < 300 ? gas : idle);
      assert.equal(tf.impactMask & 0x3f, 0, 'Car impact after parking at tick ' + stop);
    }
    assert(pilots.every((v, i) => v.reached > laps[i]), 'Traffic stalled after parking at tick ' + stop);
  }
  console.log(JSON.stringify({parkingStops:stops.length,carRejoins:5*stops.length}));
  // Regression: turn off the marked circuit, then give the car back to AI.
  // Some cars used to hit the same facade until the end of the run.
  if (process.argv.includes('--rejoin')) {
    let trials = 0, recoveries = 0;
    for (let id = 1; id <= 5; id++) for (const trigger of [200, 450, 900, 1450, 2800, 4100, 4900]) {
      const tf = createWaterfrontFleet(world), v = tf.vehicles[id];
      for (let n = 0; n < trigger; n++) stepTraffic(tf, world, idle);
      spectate(tf, id);
      for (let n = 0; n < 60; n++) stepTraffic(tf, world, idle);
      takeover(tf, id);
      for (let n = 0; n < 135; n++) {
        stepTraffic(tf, world, { ...gas, turn: n < 32 ? 0.55 : 0, handbrake: n > 75 && n < 84 });
      }
      const laps = v.reached;
      releaseTraffic(tf, world);
      let jumps = 0;
      for (let n = 0; n < 105 * 60; n++) {
        const prev = v.state;
        stepTraffic(tf, world, idle);
        if (distance(prev, v.state) > 2) jumps++;
      }
      assert(v.reached > laps && jumps <= 1, v.name + ' failed to rejoin at ' + trigger);
      recoveries += jumps;
      trials++;
    }
    console.log(JSON.stringify({ trials, recoveries }));
  }
  console.log(JSON.stringify({ mode: 'waterfront-simulation', seconds, ticks: fleet.tick,
    impacts: fleet.impacts, pilots, humanFirstSecondM: +firstSecondM.toFixed(2), handoffs: 7 }, null, 2));
}
main().catch(e => { console.error(e); process.exitCode = 1; });
