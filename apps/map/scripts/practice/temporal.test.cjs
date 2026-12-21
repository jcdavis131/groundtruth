"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const file = require.resolve("../../public/practice/temporal.js");
const {compile, project} = require(file);

const camera = {
  eye:[0,0,0], right:[1,0,0], up:[0,1,0], forward:[0,0,1],
  focal:100, cx:100, cy:80, width:200, height:160, near:1, far:100
};
const point = (overrides = {}) => ({
  p:[0,0,10], v:[0,0,0], s:[2,1,0.5], q:[0,0,0,1],
  color:[255,121,15], opacity:0.8, t0:0, t1:4, ...overrides
});
const raw = (records = [point()]) => ({
  format:"arxiviq.gaussian-clip/1", kind:"synthetic", license:"CC0-1.0",
  source:"Test fixture", duration:4, records
});
const close = (actual, expected, tolerance = 1e-8) =>
  assert.ok(Math.abs(actual-expected) <= tolerance, actual + " differs from " + expected);

test("plain script and CommonJS share the same self-contained JSON contract", () => {
  const source = require("node:fs").readFileSync(file, "utf8");
  const api = require("node:vm").runInNewContext(source + "\nTemporalGS");
  const input = raw();
  assert.deepEqual(JSON.parse(JSON.stringify(api.project(api.compile(input), 0, camera))),
    project(compile(input), 0, camera));
  for (const kind of ["captured", "authored", "synthetic"]) {
    const clip = compile({...input, kind});
    assert.deepEqual(clip, {kind, count:1, duration:4, source:input.source, license:input.license});
    assert.ok(Object.isFrozen(clip));
  }
  const clip = compile(input);
  const [e] = project(clip, 0, camera);
  assert.deepEqual(e, {x:100, y:80, z:10, rx:20, ry:10, angle:0, color:[255,121,15], alpha:0.8});
  input.records[0].color[2] = 255;
  input.records[0].p[2] = -2;
  e.color[1] = 0;
  assert.deepEqual(project(clip, 0, camera)[0].color, [255,121,15]);
  assert.throws(() => project({...clip}, 0, camera), /compile/);
});

test("input requires bounded JSON, declared origin and inert license labels", () => {
  for (const invalid of [null, [], 2, "clip", {}, {format:"arxiviq.gaussian-clip/2"}])
    assert.throws(() => compile(invalid), /format/);
  for (const bad of [
    {format:"arxiviq.gaussian-clip/2"}, {url:"https://example.invalid"},
    {source:" "}, {license:""}, {source:"x".repeat(161)}, {license:"x".repeat(97)},
    {source:"<img>"}, {source:"https://example.invalid"}, {source:"file:x"}, {source:"a\nb"},
    {source:"javascript:foo"}, {kind:"unknown"}, {kind:1}, {duration:0},
    {duration:NaN}, {duration:Infinity}, {duration:"4"}, {duration:601},
    {records:[]}, {records:{}}, {records:new Array(1)}, {records:Array(4097).fill(point())}
  ]) assert.throws(() => compile({...raw(), ...bad}), /Invalid Gaussian/);
  for (const key of Object.keys(raw())) {
    const input = raw();
    delete input[key];
    assert.throws(() => compile(input));
  }
});

test("invalid motion, color, quaternion, scale and lifetimes fail before projection", () => {
  for (const invalid of [
    {p:[0,0]}, {p:[0,0,Infinity]}, {p:[0,0,100001]}, {p:[99999,0,0],v:[1,0,0]},
    {v:[-1001,0,0]}, {v:new Array(3)}, {v:[0,0,null]}, {s:[0,1,1]}, {s:[0.00001,1,1]},
    {s:[1,1001,1]}, {q:[0,0,0,0]}, {q:[1,1,0,0]}, {q:[1,NaN,0,0]},
    {color:[255,0,256]}, {color:[255,0,-1]}, {color:[255,0,1.3]}, {color:"#ff0011"},
    {opacity:1.01}, {opacity:-1}, {opacity:"0.5"}, {t1:4.1}, {t0:-1}, {t1:0}, {t0:3,t1:2},
    {fade:2.01}, {fade:-1}, {fade:null}, {t0:NaN}, {asset:"external"}
  ]) assert.throws(() => compile(raw([point(invalid)])), /Invalid Gaussian/);
  for (const key of Object.keys(point())) {
    const input = point();
    delete input[key];
    assert.throws(() => compile(raw([input])));
  }
});

test("positions are anchored at birth, with smooth edges and half-open lifetimes", () => {
  const clip = compile(raw([point({p:[1,1,10], v:[1,2,0], t0:1, t1:3, fade:0.5})]));
  for (const t of [-1, 0, 0.99, 1, 3, 4, 100]) assert.deepEqual(project(clip, t, camera), []);
  close(project(clip, 1.125, camera)[0].alpha, 0.125);
  close(project(clip, 2.75, camera)[0].alpha, 0.4);
  const [{x,y,alpha}] = project(clip, 2, camera);
  assert.deepEqual([x,y,alpha], [120,50,0.8]);
  const short = compile(raw([point({t0:0.124, t1:0.125}), point({t0:0.125, t1:0.126})]));
  for (const t of [0.124, 0.125]) assert.equal(project(short, t, camera).length, 1);
  assert.deepEqual(project(short, 0.126, camera), []);
});

test("full clip and sparse buckets match direct visibility across all 128 words", () => {
  const records = Array.from({length:4096}, (_, i) => {
    const t0 = i % 4 ? (i * 13.231) % 598 : 0;
    return point({t0, t1:t0 ? t0+1.25 : 600, color:[i >>> 8, i & 255, 0]});
  });
  const clip = compile({...raw(records), duration:600});
  for (const t of [0, 4.6875, 5.123, 102.375, 599.999, 600]) {
    const expected = records.filter(g => g.t0 <= t && t < g.t1).map(g => g.color);
    assert.deepEqual(project(clip, t, camera).map(g => g.color), expected);
  }
  const all = compile(raw(Array(4096).fill(point())));
  assert.equal(project(all, 0, camera).length, 4096);
});

test("frustum culling preserves three-sigma overlaps and sorts far-to-near", () => {
  const records = [1, -2, 0, 0.99, 15, 100, 101, 2].map(z => point({p:[0,0,z]}));
  records.push(point({p:[15,0,10]}), point({p:[17,0,10]}), point({opacity:0}));
  const view = project(compile(raw(records)), 0, camera);
  assert.deepEqual(view.map(e => e.z), [100,15,10,2,1]);
  assert.equal(view[2].x, 250);
  const clip = compile(raw());
  for (const bad of [{eye:[0,null,0]}, {right:[0,1,0]}, {up:[0,0.9,0]}, {forward:[0,0,-2]},
    {width:0}, {height:Infinity}, {cx:NaN}, {cy:null}, {near:0}, {far:1}, {focal:0}])
    assert.throws(() => project(clip, 1, {...camera,...bad}));
  assert.throws(() => project(clip, Infinity, camera));
});

test("anisotropy rotates in screen coordinates and very thin axes stay positive", () => {
  const q = [0,0,Math.sin(Math.PI/8),Math.cos(Math.PI/8)];
  const [e] = project(compile(raw([point({q, s:[1000,0.0001,1]})])), 0, camera);
  close(e.angle, -Math.PI/4);
  close(e.rx, 10000);
  close(e.ry, 0.001);
});

test("full perspective covariance agrees with independent finite differences", () => {
  // Rotate principal directions about Y. Roll the camera, translate the eye
  // and put the mean off-axis so the Z derivative changes both screen axes.
  const a = 0.8, c = Math.cos(a), s = Math.sin(a);
  const g = point({p:[3,1,12], q:[0,Math.sin(a/2),0,Math.cos(a/2)], s:[2,0.75,3]});
  const view = {...camera, eye:[1,-1,2], right:[0.8,0.6,0], up:[-0.6,0.8,0]};
  const screen = ([x,y,z]) => [100+100*(0.8*(x-1)+0.6*(y+1))/(z-2),
    80-100*(-0.6*(x-1)+0.8*(y+1))/(z-2)];
  const [e] = project(compile(raw([g])), 0, view);
  const h = 1e-5, basis = [[c,0,-s],[0,1,0],[s,0,c]];
  const jac = basis.map((axis, i) => {
    const move = d => screen(g.p.map((n, j) => n + d*g.s[i]*axis[j]));
    const plus = move(h), minus = move(-h);
    return plus.map((n, j) => (n-minus[j])/(2*h));
  });
  const cov = (i, j) => jac.reduce((sum, pair) => sum + pair[i]*pair[j], 0);
  const u = Math.cos(e.angle), v = Math.sin(e.angle);
  close(e.x, screen(g.p)[0]);
  close(e.y, screen(g.p)[1]);
  close(e.rx**2*u*u + e.ry**2*v*v, cov(0,0), 1e-6);
  close((e.rx**2 - e.ry**2)*u*v, cov(0,1), 1e-6);
  close(e.ry**2*u*u + e.rx**2*v*v, cov(1,1), 1e-6);
});
