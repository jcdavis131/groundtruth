#!/usr/bin/env node
// Parallel hill-climbing harness for globe pilot policies.
// KEEP IN SYNC with lib/globe/pilots.ts (profiles + policy equations);
// lib/globe/pilots.test.ts asserts the profile params match.
// Candidates are perturbed on TRAIN seeds, the train-best is scored on
// disjoint HOLDOUT seeds, and nothing is ever auto-promoted: the report
// is evidence for a human decision. Reproducible:
//   node scripts/globe-pilots.cjs --seed 7
'use strict';
const PROFILES = [
  { name: 'Learner', targetSpeed: 11, delayTicks: 18, drift: false, lookahead: 26 },
  { name: 'Courier', targetSpeed: 24, delayTicks: 8, drift: false, lookahead: 34 },
  { name: 'Drifter', targetSpeed: 23, delayTicks: 6, drift: true, lookahead: 30 },
  { name: 'Scout', targetSpeed: 16, delayTicks: 10, drift: false, lookahead: 44 },
  { name: 'Racer', targetSpeed: 32, delayTicks: 4, drift: true, lookahead: 52 },
  { name: 'Skipper', targetSpeed: 21, delayTicks: 12, drift: false, lookahead: 38 },
  { name: 'Rescue', targetSpeed: 14, delayTicks: 14, drift: false, lookahead: 30 },
];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const approach = (v, t, d) => v + clamp(t - v, -d, d);
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const angleDiff = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
// Mirror of decide() in pilots.ts (no neighbours in solo scenarios).
function decide(p, s, target) {
  const desired = Math.atan2(target.x - s.x, -(target.z - s.z));
  const diff = angleDiff(desired, s.heading);
  const sharp = Math.abs(diff) > 0.85;
  const cruise = p.targetSpeed * (sharp ? 0.45 : 1);
  return {
    gas: s.speed < cruise ? clamp((cruise - s.speed) / 6 + 0.35, 0, 1) : 0,
    brake: s.speed > cruise + 4 ? 0.7 : 0,
    turn: clamp(diff * 1.6, -1, 1),
    handbrake: p.drift && sharp && s.speed > 12,
  };
}
// Mirror of stepDrive() in drive.ts.
function step(s, input) {
  const dt = 1 / 60;
  const steer = approach(s.steer, clamp(input.turn, -1, 1), (input.turn ? 4.3 : 6.5) * dt);
  const target = input.handbrake ? 0 : input.brake ? -9 * input.brake : input.gas * 44;
  const accel = input.handbrake ? 20 : input.brake && s.speed > 0 ? 18 : input.gas && s.speed < 0 ? 15 : input.brake ? 6 : input.gas ? 12 : 2.4;
  const speed = approach(s.speed, target, accel * dt);
  const yaw = (input.handbrake ? 2.5 : 2.0 / (1 + Math.abs(speed) * 0.028)) * steer * clamp(speed / 6, -1, 1);
  const heading = s.heading + yaw * dt;
  const diff = angleDiff(heading, s.travel);
  const travel = s.travel + diff * Math.min(1, (input.handbrake ? 0.055 : 0.38) * dt * 60);
  return { x: s.x + Math.sin(travel) * speed * dt, z: s.z - Math.cos(travel) * speed * dt, heading, travel, speed, steer };
}
function ringWaypoint(r) {
  const angle = r() * Math.PI * 2, radius = 120 + r() * 160;
  return { x: Math.sin(angle) * radius, z: -Math.cos(angle) * radius };
}
/** One seeded 60 s scenario: score = waypoints*100 + metres/10 - stuck ticks/10. */
function scenario(profile, seed) {
  const r = rng(seed);
  let s = { x: 0, z: 0, heading: r() * Math.PI * 2, travel: 0, speed: 0, steer: 0 };
  s.travel = s.heading;
  let target = ringWaypoint(r), queue = [], reached = 0, metres = 0, stuck = 0, escape = 0;
  for (let tick = 0; tick < 3600; tick++) {
    let input = decide(profile, s, target);
    if (escape > 0) { escape--; input = { gas: 0, brake: 1, turn: -input.turn, handbrake: false }; }
    else if (Math.abs(s.speed) < 0.6 && input.gas > 0.2) { if (++stuck > 90) { escape = 45; stuck = 0; } }
    else stuck = 0;
    queue.push(input);
    input = queue.length > profile.delayTicks ? queue.shift() : { gas: 0, brake: 0, turn: 0, handbrake: false };
    const px = s.x, pz = s.z;
    s = step(s, input);
    metres += Math.hypot(s.x - px, s.z - pz);
    if (Math.hypot(target.x - s.x, target.z - s.z) < profile.lookahead) { reached++; target = ringWaypoint(r); }
  }
  return reached * 100 + metres / 10;
}
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
async function main() {
  const arg = process.argv.indexOf('--seed');
  const seed = arg >= 0 ? Number(process.argv[arg + 1]) || 7 : 7;
  const trainSeeds = Array.from({ length: 6 }, (_, i) => seed * 1000 + i);
  const holdoutSeeds = Array.from({ length: 6 }, (_, i) => seed * 1000 + 500 + i); // disjoint
  // Candidate perturbations, evaluated in parallel chunks.
  const perturbations = [
    {}, { targetSpeed: 1.15 }, { targetSpeed: 0.85 },
    { delayTicks: -2 }, { lookahead: 1.3 }, { lookahead: 0.7 },
    { targetSpeed: 1.15, delayTicks: -2 },
  ];
  const apply = (p, d) => ({
    ...p,
    targetSpeed: d.targetSpeed ? Math.round(p.targetSpeed * d.targetSpeed * 10) / 10 : p.targetSpeed,
    delayTicks: Math.max(0, p.delayTicks + (d.delayTicks || 0)),
    lookahead: d.lookahead ? Math.round(p.lookahead * d.lookahead) : p.lookahead,
  });
  const pilots = await Promise.all(PROFILES.map(async (p) => {
    const scored = await Promise.all(perturbations.map(async (d) => {
      const cand = apply(p, d);
      return { delta: d, params: cand, train: mean(trainSeeds.map((s) => scenario(cand, s))) };
    }));
    scored.sort((a, b) => b.train - a.train);
    const best = scored[0];
    return {
      pilot: p.name,
      base: { params: p, train: mean(trainSeeds.map((s) => scenario(p, s))), holdout: mean(holdoutSeeds.map((s) => scenario(p, s))) },
      candidate: { delta: best.delta, params: best.params, train: best.train, holdout: mean(holdoutSeeds.map((s) => scenario(best.params, s))) },
      promoted: false,
    };
  }));
  console.log(JSON.stringify({ seed, trainSeeds, holdoutSeeds, promoted: false, note: 'Report only. No automatic promotion; a human adopts params after reviewing holdout.', pilots }, null, 2));
}
main();
