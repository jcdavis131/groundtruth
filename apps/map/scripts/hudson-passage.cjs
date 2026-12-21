#!/usr/bin/env node
// Node 24. Historical vessel replay only. No DOM, network or player inputs.
'use strict';
const assert = require('node:assert/strict');
require('node:module').registerHooks({
  resolve(spec, context, next) {
    const result = next(/^\.\/(drive|pilots|traffic)$/.test(spec) ? spec + '.ts' : spec, context);
    if (/\/lib\/globe\/(drive|pilots|traffic|hudson-passage)\.ts$/.test(result.url)) result.format = 'module-typescript';
    return result;
  },
});
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
async function main() {
  const { NYC_ORIGIN, lonLatToEnu } = await import('../lib/globe/traffic.ts');
  const { createPassage, PASSAGE_OBSERVATIONS: rows } = await import('../lib/globe/hudson-passage.ts');
  const { at, path, duration } = createPassage(NYC_ORIGIN);
  assert.equal(rows.length, 38);
  assert.equal(path.length, rows.length);
  assert.equal(duration, 89.773006);
  assert.equal(at(0).alpha, 0);
  assert.equal(at(1).alpha, .5);
  assert.equal(at(duration - 1).alpha, .5);
  assert.equal(at(duration).alpha, 0);
  for (const t of [-1, NaN, Infinity, duration + .1, duration + 1.9]) assert.equal(at(t), null);
  assert.deepEqual(at(duration + 2), at(0));
  assert.throws(() => createPassage(NYC_ORIGIN, []), RangeError);
  assert.throws(() => createPassage(NYC_ORIGIN, [rows[0], rows[0]]), RangeError);
  const frozen = at(43);
  at(17);
  assert.deepEqual(at(43), frozen);
  const errors = [];
  let meters = 0;
  for (const [i, [t, lon, lat, knots, deg]] of rows.entries()) {
    assert(lon >= -74.0068 && lon <= -73.9938 && lat >= 40.7647 && lat <= 40.772);
    const p = lonLatToEnu(NYC_ORIGIN, lon, lat);
    const sample = at(t);
    assert.deepEqual(path[i], p);
    assert(distance(sample, p) < 1e-8);
    assert(Math.abs(sample.heading - deg * Math.PI / 180) < 1e-8);
    assert(Math.abs(sample.speed - knots * 1852 / 3600) < 1e-8);
    if (i) {
      const dt = t - rows[i - 1][0];
      assert(dt > 1 && dt < 9);
      meters += distance(p, path[i - 1]);
    }
    if (i > 0 && i < rows.length - 1) {
      // Remove the entire report, including its course and speed.
      const heldOut = createPassage(NYC_ORIGIN, rows.filter((_, j) => i !== j));
      errors.push(distance(p, heldOut.at(t)));
    }
  }
  assert(meters > 580 && meters < 590);
  let prev = at(0);
  for (let tick = 1; tick / 60 <= duration; tick++) {
    const p = at(tick / 60);
    assert(Object.values(p).every(Number.isFinite));
    assert(p.alpha >= 0 && p.alpha <= 1 && p.speed > 0);
    assert(distance(prev, p) <= 0.4 && p.z > prev.z);
    prev = p;
  }
  const rms = Math.sqrt(errors.reduce((sum, e) => sum + e * e, 0) / errors.length);
  assert.equal(errors.length, 36);
  assert(rms < 1.4 && Math.max(...errors) < 3.5);
  console.log(JSON.stringify({ observations: rows.length, duration, meters, heldOut: errors.length,
    rmsM: rms, maxM: Math.max(...errors) }));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
