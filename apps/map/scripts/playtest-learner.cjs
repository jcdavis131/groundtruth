#!/usr/bin/env node
// NYC corner clearance regression. Run from apps/map with Node 24.
'use strict';
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

// The original 19 m skip cut through an inside corner at tick 8331.
// Check additional approaches and a long reference run. Require actual
// short-hop completions so simply stopping the car cannot pass.
for (const [seed, seconds, minGoals] of [[249706700, 180, 2], [0, 180, 1], [1, 180, 1], [7, 600, 7]]) {
  const run = JSON.parse(execFileSync(process.execPath, [
    path.join(__dirname, 'globe-workers.cjs'), 'nyc', String(seed), String(seconds),
  ], { encoding: 'utf8' }));
  const learner = run.vehicles.find(v => v.name === 'Learner');
  assert.equal(run.impacts, 0, 'NYC collision on seed ' + seed);
  assert(run.minWallDistanceM >= 2, 'Insufficient clearance on seed ' + seed);
  assert(learner.reached >= minGoals, 'Lost short-hop progress on seed ' + seed);
  assert(learner.meters >= 7 * seconds, 'Insufficient travel on seed ' + seed);
  console.log(JSON.stringify({seed, seconds, impacts: run.impacts, minWallDistanceM: run.minWallDistanceM, learner}));
}
