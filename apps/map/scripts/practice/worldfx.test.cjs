"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const {build} = require("../../public/practice/graph.js");
const {course, harbor} = require("../../public/practice/motion.js");
const {project} = require("../../public/practice/temporal.js");
const {demo, read, load} = require("../../public/practice/worldfx.js");
const graph = build(require("../../public/practice/midtown.json"));
const drive = course(graph.route(graph.nearest(314.4,60.5), graph.nearest(-399.7,221.6)));
const slalom = harbor();
const close = (a,b) => assert.ok(Math.abs(a-b) < 1e-8, a + " differs from " + b);

for (const [name, map, path, offset] of [["road",graph,drive,5], ["harbor",null,slalom,8]]) {
  test(name + " synthetic pulses follow the flat route and are visible at rest", async () => {
    const manifest = demo(map, path);
    assert.deepEqual(manifest, demo(map, path));
    assert.deepEqual(manifest.origin, map?.scene.origin ?? null);
    const clip = read(JSON.parse(JSON.stringify(manifest)), map);
    assert.equal(clip.kind, "synthetic");
    assert.equal(clip.duration, 4);
    assert.deepEqual(await load(new Blob([JSON.stringify(manifest)]), map), clip);
    const {records} = manifest.clip;
    assert.equal(clip.count, records.length);
    assert.ok(records.some(g => g.v[1] > 0));
    for (const g of records) {
      assert.ok(g.p[1] >= 0 && g.p[1] < 1);
      assert.ok(g.v[1] >= 0 && g.v[0] === 0 && g.v[2] === 0);
      if (g.v[1]) assert.ok(g.fade > 0 && g.t1 < clip.duration);
    }
    const positions = new Set(records.map(g => g.p[0] + "," + g.p[2]));
    const gates = Math.floor((Math.min(path.length,1000)-15)/40)+1;
    assert.equal(positions.size, gates*2);
    for (let i = 0; i < gates; i++) {
      const {x,z,angle} = path.at(15 + i*40);
      for (const side of [-1,1]) {
        const east = x - side*offset*Math.sin(angle), south = z + side*offset*Math.cos(angle);
        assert.ok(positions.has(east + "," + south));
      }
    }
    const {x,z,angle} = path.at(0);
    const camera = {eye:[x,1.5,z], right:[-Math.sin(angle),0,Math.cos(angle)],
      up:[0,1,0], forward:[Math.cos(angle),0,Math.sin(angle)],
      width:800, height:600, cx:400, cy:300, focal:400, near:0.1, far:35};
    const start = project(clip, 0, camera);
    assert.ok(start.some(e => e.color[0] === 255 && e.x < 400));
    assert.ok(start.some(e => e.color[1] === 255 && e.x > 400));
    assert.ok(project(clip, 0.5, camera).length > start.length);
    assert.deepEqual(project(clip, clip.duration-0.001, camera), start);
  });
}

test("road effects stop within the first kilometre and ignore terrain heights", () => {
  const path = course([{x:0,z:0,h:110},{x:2000,z:0,h:240}]);
  const manifest = demo(graph, path);
  const xs = [...new Set(manifest.clip.records.map(g => g.p[0]))];
  assert.equal(xs.length, 25);
  xs.forEach((x,i) => close(x, 15 + 40*i));
  assert.ok(manifest.clip.records.every(g => g.p[1] < 1));
  assert.notEqual(manifest.origin, graph.scene.origin);
  assert.throws(() => demo(graph, {at:()=>({}),length:65}), /position/);
  assert.throws(() => demo(graph, null), /route/);
});

test("exact coordinate frame and map origin are checked before compiling", () => {
  const road = demo(graph, drive), sea = demo(null, slalom);
  const {lon,lat} = road.origin;
  read({...road, origin:{lon:lon+1e-6,lat:lat-1e-6}}, graph);
  for (const origin of [null, {}, {lon}, {lon,lat,alt:0}, {lon:lon+1.1e-6,lat},
    {lon,lat:lat-1.01e-6}, {lon:String(lon),lat}, {lon,lat:NaN}, [lon,lat]])
    assert.throws(() => read({...road, origin}, graph), /origin/);
  assert.throws(() => read(road, null), /origin/);
  assert.throws(() => read(sea, graph), /origin/);
  assert.throws(() => read(sea, undefined), /origin/);
  assert.throws(() => read(road, {scene:{origin:{lon:185,lat}}}), /origin/);
  for (const bad of [{schema:"arxiviq.world-effects/2"}, {units:"ft"}, {timeBase:"wall-clock"},
    {axes:"east/up/north"}, {datum:"NAVD88"}, {url:"https://example.invalid"}])
    assert.throws(() => read({...road,...bad}, graph), /practice plane/);
  for (const key of Object.keys(road)) {
    const input = {...road};
    delete input[key];
    assert.throws(() => read(input, graph));
  }
  assert.throws(() => read({...road, clip:{...road.clip, kind:"unknown"}}, graph), /kind/);
});

test("file loads are bounded before reading and repeat manifest validation", async () => {
  const json = JSON.stringify(demo(null, slalom)), limit = 2*1024*1024;
  let reads = 0;
  for (const size of [-1,0,1.5,NaN,Infinity,limit+1])
    await assert.rejects(load({size,text(){ reads++; return json; }}, null), /2 MiB/);
  assert.equal(reads, 0);
  await assert.rejects(load(new Blob(["{"]), null), /invalid JSON/);
  await assert.rejects(load(new Blob([json]), graph), /origin/);
  await assert.rejects(load({size:1,text:()=> "é".repeat(limit/2+1)}, null), /2 MiB/);
  const exact = new Blob([json, " ".repeat(limit-Buffer.byteLength(json))]);
  assert.equal(exact.size, limit);
  assert.equal((await load(exact, null)).kind, "synthetic");
});

test("classic browser scripts share the compiled clip with the projector", () => {
  const vm = require("node:vm"), fs = require("node:fs");
  const context = vm.createContext({path:slalom});
  for (const name of ["temporal","worldfx"])
    vm.runInContext(fs.readFileSync(require.resolve("../../public/practice/"+name+".js"), "utf8"), context);
  const kind = vm.runInContext("WorldFX.read(WorldFX.demo(null, path), null).kind", context);
  assert.equal(kind, "synthetic");
});
