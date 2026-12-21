"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { build } = require("../../public/practice/graph.js");
const sim = require("../../public/practice/motion.js");
const world = require("../../public/practice/world.js");
const gs = require("../../public/practice/temporal.js");
const graph = build(require("../../public/practice/midtown.json"));
const city = sim.course(graph.route(graph.nearest(-437.8, 290.4), graph.nearest(229.3, -351.3)));
const harbor = sim.harbor();
const cityPages = world.index(graph);
const dot = (a,b) => a.reduce((v,x,i) => v + x*b[i], 0);
const close = (a,b) => assert.ok(Math.abs(a-b) < 1e-6, a + " differs from " + b);
const route = points => sim.course(points.map(([x,z]) => ({x,z})));
const road = (x,z) => ({points:[{x:x-2,z}, {x:x+2,z}]});

// Stand in for createBuffer/deleteBuffer. Measure actual uploaded Float32Array
// lengths, including the peak during replacement, independently of page metadata.
function track(pages, limit = world.LIMIT) {
  const live = new Set();
  let bytes = 0, uploads = 0, drops = 0, peak = 0, count = 0;
  const stream = world.stream(pages, vertices => {
    assert.ok(vertices instanceof Float32Array);
    assert.ok(vertices.byteLength > 0 && vertices.length % (3*world.STRIDE) === 0);
    const handle = {vertices};
    live.add(handle);
    uploads++;
    bytes += vertices.byteLength;
    assert.ok(bytes <= limit && live.size <= 96, "evict before uploading replacements");
    peak = Math.max(peak, bytes);
    count = Math.max(count, live.size);
    return handle;
  }, handle => {
    assert.ok(live.delete(handle), "buffer released exactly once");
    drops++;
    bytes -= handle.vertices.byteLength;
  }, limit);
  function step(path, run) {
    const before = uploads;
    const state = stream.step(path, run);
    assert.ok(uploads-before <= 6, "bounded uploads per step");
    assert.equal(state.bytes, bytes);
    assert.equal(state.buffers.length, live.size);
    assert.equal(new Set(state.buffers).size, live.size);
    assert.ok(state.buffers.every(b => live.has(b)));
    assert.ok(state.pending >= 0 && state.pending + live.size <= 96);
    return state;
  }
  function clear() {
    stream.clear();
    stream.clear();
    assert.equal(live.size, 0);
    assert.equal(bytes, 0);
    assert.equal(uploads, drops);
  }
  return {step, clear, stats:() => ({peak, count, uploads, drops})};
}

test("Midtown road and facade meshes have deterministic vertices and exact physical byte counts", () => {
  assert.equal(world.STRIDE, 9);
  assert.equal(world.LIMIT, 16*1024*1024);
  const lengths = [0,0,0];
  for (const page of cityPages) {
    assert.ok(page.edges.length >= 1 && page.edges.length <= 1024);
    const vertices = world.mesh(page);
    assert.deepEqual(vertices, world.mesh(page));
    assert.equal(vertices.byteLength, page.bytes);
    assert.equal(vertices.length, page.edges.length * 6 * world.STRIDE);
    assert.ok(vertices.every(Number.isFinite));
    for (const {a,b,width} of page.edges) lengths[width ? 1 : 2] += sim.distance(a,b);
  }
  for (const [kind, items] of [[1,graph.roads], [2,graph.buildings]]) {
    let original = 0;
    for (const {points} of items) {
      for (let i=1; i<points.length; i++) original += sim.distance(points[i-1], points[i]);
    }
    close(lengths[kind], original);
  }
  assert.deepEqual(world.index(null), []);
});

test("east/up/south camera keeps the driver upright and culls a synthetic probe behind the eye", () => {
  const east = route([[0,0],[500,0]]);
  const south = route([[0,0],[0,500]]);
  for (const path of [east, south, city, harbor]) {
    for (const s of [0, path.length/2, path.length]) {
      const camera = world.camera(path, {s}, 1280, 720);
      const {right,up,forward,eye,cx,cy} = camera;
      assert.deepEqual([cx,cy], [640,360]);
      assert.ok(up[1] > 0 && forward[1] < 0);
      close(eye[1], path.boat ? 5.5 : 4.5);
      for (const axis of [right,up,forward]) close(dot(axis,axis), 1);
      for (const [a,b] of [[right,up],[right,forward],[up,forward]]) close(dot(a,b), 0);
      if (path === east) { close(right[2], 1); assert.ok(forward[0] > 0); }
      if (path === south) { close(right[0], -1); assert.ok(forward[2] > 0); }
      const probe = (depth,dx,dy) => ({
        p:eye.map((x,i) => x + depth*forward[i] + dx*right[i] + dy*up[i]),
        v:[0,0,0], q:[0,0,0,1], s:[0.1,0.1,0.1], opacity:1, color:[10,20,30], t0:0, t1:1,
      });
      const clip = gs.compile({format:"arxiviq.gaussian-clip/1", duration:1, kind:"synthetic",
        source:"Camera probes", license:"Test fixture", records:[probe(10,1,1),probe(-10,0,0)]});
      const seen = gs.project(clip, 0, camera);
      assert.equal(seen.length, 1);
      close(seen[0].x, cx + camera.focal/10);
      close(seen[0].y, cy - camera.focal/10);
    }
  }
});

test("predict the turn along the course, skip the area behind, release old buffers before replacement", () => {
  const turn = route([[0,0],[10,0],[10,900]]);
  const pages = world.index({buildings:[], roads:[road(48,48), road(48,432), road(48,-432), road(432,48), road(48,912)]});
  const stream = track(pages, 2*pages[0].bytes);
  const still = stream.step(turn, {s:0, v:0});
  assert.equal(still.buffers.length, 1);
  const ahead = stream.step(turn, {s:0, v:40});
  assert.equal(ahead.buffers.length, 2);
  assert.equal(ahead.buffers[0], still.buffers[0]);
  assert.deepEqual(ahead.buffers[1].vertices, world.mesh(pages.find(p => p.z === 432)));
  for (let i=0; i<10; i++) stream.step(turn, {s:0, v:40});
  assert.equal(stream.stats().uploads, 2);
  const end = stream.step(turn, {s:turn.length, v:40});
  assert.equal(end.evictions, 2);
  assert.equal(end.buffers.length, 1);
  assert.deepEqual(end.buffers[0].vertices, world.mesh(pages.find(p => p.z === 912)));
  stream.clear();
  assert.equal(stream.step(turn, {s:0, v:0}).buffers.length, 1);
  stream.clear();
});

test("a 1,600 m road stays present at both endpoints even when its midpoint is out of range", () => {
  const path = route([[0,0],[1600,0]]);
  const pages = world.index({roads:[{points:path.points}], buildings:[]});
  const stream = track(pages);
  for (const s of [0, 800, 1600, 0]) {
    const state = stream.step(path, {s, v:0});
    assert.ok(state.buffers.length > 0, "missing long road at " + s + " m");
  }
  assert.equal(stream.stats().uploads, 1, "do not upload the same long edge twice");
  stream.clear();
});

test("dense cells split at 1,024 edges, respect the byte budget and stop at 96 resident pages", () => {
  const dense = world.index({buildings:[], roads:Array.from({length:2050}, () => road(48,48))});
  assert.deepEqual(dense.map(p => p.edges.length), [1024,1024,2]);
  const path = route([[0,0],[500,0]]);
  const run = {s:0, v:0};
  const tight = track(dense, dense[0].bytes);
  assert.equal(tight.step(path, run).buffers.length, 1);
  assert.equal(tight.stats().peak, dense[0].bytes);
  tight.clear();
  const tiny = track(dense, dense[2].bytes - 1);
  assert.equal(tiny.step(path, run).buffers.length, 0);
  tiny.clear();
  // More candidate pages than the active cap without allocating a huge map fixture.
  const many = track(Array.from({length:120}, () => ({...dense[2]})));
  const initial = many.step(path, run);
  assert.equal(initial.buffers.length, 6);
  assert.equal(initial.pending, 90);
  for (let i=0; i<20; i++) many.step(path, run);
  assert.equal(many.stats().uploads, 96);
  assert.equal(many.step(path, run).pending, 0);
  many.clear();
});

for (const [vehicle,path] of [["car",city],["boat",harbor]]) {
  test(vehicle + " snapshots preserve all samples, gates and score over a full 60 Hz run", () => {
    const shown = sim.start(path), baseline = sim.start(path);
    const stream = track(path.boat ? world.index(null) : cityPages);
    const profile = path.profile.slice();
    while (baseline.phase !== "finished" && baseline.ticks < 10000) {
      for (const run of [baseline,shown]) {
        sim.queue(run,path,path.turns[run.next]?.side);
        sim.tick(run,path,true,false);
      }
      if (shown.ticks % 60 === 1 || shown.phase === "finished") {
        const snapshot = Object.freeze({...shown});
        world.camera(path,snapshot,390,844);
        stream.step(path,snapshot);
        const vertices = world.dynamic(path,snapshot);
        assert.ok(vertices.length > 0 && vertices.every(Number.isFinite));
        assert.equal(vertices.length % (world.STRIDE * 3), 0);
        assert.deepEqual(vertices, world.dynamic(path,snapshot));
      }
    }
    assert.equal(baseline.phase, "finished");
    assert.deepEqual(shown, baseline);
    assert.equal(sim.score(shown), sim.score(baseline));
    assert.deepEqual(path.profile, profile);
    if (path.boat) assert.equal(stream.stats().uploads, 0);
    stream.clear();
  });
}

// Harbor has dynamic buoys, no OSM. Add explicitly synthetic shoreline markers
// only in the streaming stress test so the boat exercises paging and eviction.
function shoreline() {
  const buildings = [];
  for (let d=0; d<harbor.length; d+=25) {
    const {x,z,angle} = harbor.at(d);
    for (const side of [-1,1]) {
      const a = {x:x-30*side*Math.sin(angle), z:z+30*side*Math.cos(angle)};
      buildings.push({heightM:1, points:[a, {x:a.x+8*Math.cos(angle), z:a.z+8*Math.sin(angle)}]});
    }
  }
  return world.index({roads:[], buildings});
}

for (const [name,path,pages,speed] of [["Midtown",city,cityPages,40],["synthetic harbor shore",harbor,shoreline(),35]]) {
  test(name + " bounded streaming at a sustained " + speed + " m/s", t => {
    const stream = track(pages);
    const ticks = Math.ceil(path.length*60/speed);
    let state, backlog = 0;
    for (let tick=0; tick<=ticks; tick++) {
      const s = Math.min(path.length, tick*speed/60);
      state = stream.step(path, {s, v:speed});
      assert.ok(state.buffers.length > 0);
      if (state.pending) backlog++;
    }
    assert.equal(state.pending, 0);
    assert.equal(state.evictions, stream.stats().drops);
    assert.ok(state.evictions > 0);
    assert.ok(backlog < (ticks+1)/10);
    const {peak,count,uploads,drops} = stream.stats();
    t.diagnostic([ticks+1 + " steps", peak + " peak static vertex bytes", count + " peak pages",
      uploads + " uploads", drops + " evictions", backlog + " steps with pending pages"].join(", "));
    stream.clear();
  });
}

test("3D ghost uses the same score and finish clamp as the map", () => {
  const run=sim.start(harbor);
  const plain=world.dynamic(harbor,run);
  run.ghost=Array.from({length:311},(_,x)=>({x,z:0}));
  assert.deepEqual(world.dynamic(harbor,run),plain);
  run.phase="running";run.ticks=60;
  for (const penalty of [0,3,7]) {
    run.penalty=penalty;
    const index=Math.min(run.ghost.length-1,Math.floor(sim.score(run)*60));
    const single={...run,ghost:[run.ghost[index]]};
    assert.deepEqual(world.dynamic(harbor,run),world.dynamic(harbor,single));
  }
});
