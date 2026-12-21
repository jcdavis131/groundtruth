"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { build } = require("../../public/practice/graph.js");
const { course, harbor, start, queue, tick, score, recording } = require("../../public/practice/motion.js");
const city = build(require("../../public/practice/midtown.json"));
const drive = course(city.route(city.nearest(314.4, 60.5), city.nearest(-399.7, 221.6)));
const slalom = harbor();
const pt = (x, z = 0, h = null) => ({x, z, h});
const close = (a, b, tolerance = 1e-6) =>
  assert.ok(Math.abs(a - b) <= tolerance, a + " differs from " + b);

test("absent, degenerate, nonfinite and out-of-bounds paths cannot start", () => {
  for (const bad of [null, [], [pt(1)], [pt(0),pt(0)], [pt(5),pt(NaN)],
    [pt(0),pt(44.99)], [pt(0),pt(25001)]]) {
    assert.throws(() => course(bad), /path|segment|route/);
  }
  for (const length of [45,25000]) assert.equal(course([pt(0),pt(length)]).length, length);
});

test("distance interpolation, ground profile, grade changes and clipped endpoints", () => {
  const path = course([pt(0,0,5),pt(30,0,8),pt(30,40,4)]);
  assert.deepEqual([path.length,path.chord,path.up,path.down], [70,50,3,4]);
  assert.deepEqual(path.at(-2), {...pt(0,0,5),angle:0});
  assert.deepEqual(path.at(15), {...pt(15,0,6.5),angle:0});
  assert.deepEqual(path.at(50), {...pt(30,20,6),angle:Math.PI / 2});
  assert.deepEqual(path.at(75), {...pt(30,40,4),angle:Math.PI / 2});
  assert.equal(path.profile.length,91);
  close(path.profile[45],7.5);
  const unknown = course([pt(0,0,3),pt(50)]);
  assert.equal(unknown.up,null);
  assert.equal(unknown.down,null);
  assert.ok(unknown.profile.every(value => value === null));
});

test("south-positive turns have the right sign and ignore near-straight heading wrap", () => {
  assert.deepEqual(drive.turns.map(t => t.side), ["left","right"]);
  assert.deepEqual(drive.turns.map(t => Math.round(t.s)), [273,763]);
  assert.deepEqual(slalom.turns.map(t => t.side), ["right","left","right","left","right"]);
  assert.equal(course([pt(50,-1),pt(0),pt(-50,-1)]).turns.length,0);
  assert.deepEqual(course([pt(0),pt(40),pt(40,10),pt(80,10)]).turns.map(t => t.s),[40]);
  close(drive.up - drive.down, drive.points.at(-1).h - drive.points[0].h);
  assert.ok(drive.profile.every(Number.isFinite));
  assert.equal(slalom.up,null);
});

test("no idle time before start, valid queue replacement and brake takes precedence", () => {
  const run = start(drive);
  tick(run,drive,false,true);
  assert.deepEqual(run,start(drive));
  queue(run,drive,"invalid");
  assert.equal(run.queued,null);
  queue(run,drive,"right");
  queue(run,drive,"left");
  assert.equal(run.queued,"left");
  tick(run,drive,true,false);
  assert.ok(run.s > 0 && run.v > 0);
  assert.equal(run.phase,"running");
  const s = run.s;
  tick(run,drive,true,true);
  assert.equal(run.v,0);
  assert.equal(run.s,s);
  assert.equal(recording(run,drive,"atlas").complete,false);
});

test("a single gate charges for direction and speed independently and consumes its queue", () => {
  const path = course([pt(0),pt(170),pt(170,60)]);
  for (const [choice,fast,expected] of [["right",false,0],["right",true,3],
    [null,false,4],["left",false,4],["left",true,7]]) {
    const run = start(path);
    queue(run,path,choice);
    while (run.s < 180 && run.ticks < 2000) tick(run,path,fast || run.v < 16,false);
    assert.equal(run.events.length,1);
    assert.equal(run.events[0].choice,choice);
    assert.equal(run.queued,null);
    assert.equal(run.penalty,expected);
    assert.equal(run.good,expected === 0 ? 1 : 0);
    close(score(run),run.ticks / 60 + expected);
  }
});

function finish(path,fast) {
  const run = start(path);
  for (let i = 0; i < 5000 && run.phase !== "finished"; i++) {
    const gate = path.turns[run.next];
    if (gate && !run.queued) queue(run,path,gate.side);
    tick(run,path,fast || run.v < 18,false);
  }
  assert.equal(run.phase,"finished");
  assert.equal(run.s,path.length);
  assert.equal(run.next,path.turns.length);
  assert.equal(run.events.length,path.turns.length);
  const ticks = run.ticks;
  tick(run,path,true,false);
  assert.equal(run.ticks,ticks);
  return run;
}

for (const [path,vehicle,source,cap] of [[drive,"car","midtown",40],[slalom,"boat","harbor",35]]) {
  test(vehicle + " full course is deterministic, obeys its speed cap and exports local motion", () => {
    const fast = finish(path,true);
    assert.deepEqual(finish(path,true),fast);
    assert.equal(fast.peak,cap);
    assert.equal(fast.penalty,3 * path.turns.length);
    const clean = finish(path,false);
    assert.equal(clean.penalty,0);
    assert.equal(clean.good,path.turns.length);
    const trace = JSON.parse(JSON.stringify(recording(fast,path,source)));
    assert.deepEqual([trace.schema,trace.vehicle,trace.source,trace.complete,trace.hz],
      ["arxiviq.practice/1",vehicle,source,true,60]);
    assert.deepEqual(trace.axes,["east_m","south_m","east_mps","south_mps"]);
    assert.equal(trace.samples.length,fast.ticks + 1);
    assert.equal(trace.timeSeconds,fast.ticks / 60);
    assert.equal(trace.totalM,trace.distanceM);
    assert.equal(trace.penaltySeconds,fast.penalty);
    assert.deepEqual(trace.samples[0].slice(2),[0,0]);
    for (const field of ["scene","points","origin","lat","lon"]) assert.ok(!(field in trace));
    for (let i = 1; i < trace.samples.length; i++) {
      const [x,z,vx,vz] = trace.samples[i], [x0,z0] = trace.samples[i - 1];
      // Positions are rounded to 5 decimals, velocities to 4.
      close(vx,(x - x0) * trace.hz,.000651);
      close(vz,(z - z0) * trace.hz,.000651);
      assert.ok(Math.hypot(vx,vz) <= cap + .000071);
    }
    close(trace.samples.at(-1)[0],path.points.at(-1).x,.0000051);
    close(trace.samples.at(-1)[1],path.points.at(-1).z,.0000051);
  });
}

test("15-minute stop bounds incomplete recordings and freezes the clock", () => {
  const run = start(drive);
  for (let i = 0; i < 54002; i++) tick(run,drive,true,true);
  assert.equal(run.phase,"limit");
  assert.equal(run.ticks,54000);
  assert.equal(run.samples.length,54001);
  assert.equal(recording(run,drive,"import").complete,false);
  queue(run,drive,"left");
  assert.equal(run.queued,null);
});
