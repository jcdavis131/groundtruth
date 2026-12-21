#!/usr/bin/env node
// Node 24. Run from apps/map with node scripts/playtest-parked-nyc.cjs.
'use strict';
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

// At the NYC spawn Courier used to oscillate behind the parked player.
// A following pilot then swerved into a building. Check both travel and
// contacts so slowing the queue to a standstill cannot count as a pass.
for (const [seed, follower, minGoals] of [[196, 'Drifter', 2], [77, 'Racer', 2], [4, 'Learner', 1]]) {
  const run = JSON.parse(execFileSync(process.execPath, [
    path.join(__dirname, 'globe-workers.cjs'), 'nyc', String(seed), '180',
  ], { encoding: 'utf8' }));
  const get = name => run.vehicles.find(v => v.name === name);
  assert.equal(run.impacts, 0, 'Contact on seed ' + seed);
  assert(run.minWallDistanceM >= 2, 'Wall clearance on seed ' + seed);
  assert.equal(get('You').meters, 0, 'Player displaced on seed ' + seed);
  assert(get('Courier').meters >= 2100, 'Blocked queue on seed ' + seed);
  assert(get(follower).reached >= minGoals, 'Lost progress on seed ' + seed);
  console.log(JSON.stringify({ seed, impacts: run.impacts, minWallDistanceM: run.minWallDistanceM,
    courier: get('Courier'), pilot: get(follower) }));
}
