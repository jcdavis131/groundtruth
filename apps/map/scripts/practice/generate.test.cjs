"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { create, validate } = require("../../public/practice/generate.js");
const { build } = require("../../public/practice/graph.js");
const { terrain, ...scene } = require("../../public/practice/midtown.json");

const area = {...scene.origin, radius:scene.radiusM};
const smaller = {...area, radius:500};
const instant = ms => new Date(ms).toISOString();
const ground = {
  data:scene, generatedAt:instant(scene.fetchedAt),
  provenance:[
    {kind:"published", source:{id:"openstreetmap", ...scene.source}, seriesId:"roads",
      retrievedAt:instant(scene.fetchedAt), releasedAt:scene.source.observedAt},
    {kind:"published", source:{id:"openstreetmap", ...scene.source}, seriesId:"buildings",
      retrievedAt:"2026-12-21T03:14:21.751Z", releasedAt:"2026-12-21T03:12:47Z"},
    {kind:"estimate", method:"Height from building levels"},
  ],
};
const elevation = {
  data:terrain, generatedAt:instant(terrain.checkedAt),
  provenance:[
    {kind:"published", source:{id:"usgs-3dep", ...terrain.source}, retrievedAt:instant(terrain.fetchedAt)},
    {kind:"published", source:{id:"noaa-geoid18", publisher:"NOAA National Geodetic Survey"},
      seriesId:"GEOID18", retrievedAt:instant(terrain.geoid.fetchedAt)},
    {kind:"estimate", method:"Ellipsoid height from GEOID18"},
  ],
};

// Reduced copies for transport tests. The full fixture goes through the real graph builder below.
function fixture() {
  return structuredClone({
    scene:{...ground, data:{...scene, roads:scene.roads.slice(0, 2), buildings:scene.buildings.slice(0, 1), notes:[]}},
    terrain:{...elevation, data:{...terrain, grid:{...terrain.grid, width:2, height:2, elevationsM:[1, 2, 3, 4]}}},
  });
}
function stub(data = fixture()) {
  const calls = [];
  function fetcher(url, options) {
    calls.push({url, options});
    const part = url.startsWith("/api/world/scene?") ? "scene" : "terrain";
    const value = data[part];
    return typeof value === "function" ? value(options.signal) : Response.json(value);
  }
  return {client:create(fetcher), calls};
}

test("normalize decimal input and reject unsafe windows before sending anything", async () => {
  const {client, calls} = stub();
  assert.deepEqual(validate({lat:" 40.75856 ", lon:"-73.98553", radius:"1e3"}), area);
  assert.deepEqual(validate({lat:0, lon:0, radius:"250"}), {lat:0, lon:0, radius:250});
  assert.equal(validate({...area, radius:1500}).radius, 1500);
  for (const invalid of [null, {}, {lat:""}, {lon:false}, {lon:"0x10"}, {radius:[]}, {lat:Infinity},
    {lon:NaN}, {lat:85}, {lat:-84.9999}, {lon:179.999}, {lon:-179.999}, {radius:249}, {radius:1501},
    {radius:"1000&lat=88"}, {lat:"1".repeat(33)}]) {
    const input = invalid && Object.keys(invalid).length ? {...area, ...invalid} : invalid;
    assert.throws(() => validate(input));
    await assert.rejects(client.load(input));
  }
  assert.equal(calls.length, 0);
});

test("Midtown round-trips through live envelopes and the existing practice graph", async () => {
  const {client, calls} = stub({scene:ground, terrain:elevation});
  assert.equal(calls.length, 0);
  const result = await client.load({...area, recording:"private", provider:"https://invalid.example/"});
  assert.equal(calls.length, 2);
  for (const [index, part] of ["scene", "terrain"].entries()) {
    const {url, options} = calls[index];
    assert.equal(url, "/api/world/" + part + "?lat=40.75856&lon=-73.98553&radius=1000");
    assert.equal(options.mode, "same-origin");
    assert.equal(options.credentials, "omit");
    assert.equal(options.referrerPolicy, "no-referrer");
    assert.equal(options.redirect, "error");
    assert.equal(options.cache, "no-store");
  }
  assert.deepEqual(result.scene, {...scene, terrain});
  assert.ok(build(result.scene).nodes.length > 2);
  assert.deepEqual(result.receipts.map(r => r.seriesId), ["roads", "buildings", "terrain", "GEOID18"]);
  assert.equal(result.receipts[0].retrievedAt, instant(scene.fetchedAt));
  assert.equal(result.receipts[1].retrievedAt, ground.provenance[1].retrievedAt);
  assert.equal(result.receipts[1].releasedAt, ground.provenance[1].releasedAt);
  assert.equal(result.receipts[2].releasedAt, null);
  assert.match(result.warnings.join(" "), /omitted/);
});

test("join duplicate requests, isolate cached objects, expire in a minute and force refresh", async t => {
  let time = Date.now();
  t.mock.method(Date, "now", () => time);
  const {client, calls} = stub();
  const first = client.load(area);
  assert.equal(first, client.load({...area, radius:"1000"}));
  assert.equal(first, client.load(area, true));
  (await first).scene.roads.length = 0;
  assert.equal((await client.load(area)).scene.roads.length, 2);
  assert.equal(calls.length, 2);
  await client.load(area, true);
  assert.equal(calls.length, 4);
  time += 60000;
  await client.load(area);
  assert.equal(calls.length, 6);
});

test("cancel superseded reads even when transport ignores abort, protect the new entry", async () => {
  const data = fixture();
  let resolve;
  const delayed = new Promise(done => { resolve = done; });
  const {client, calls} = stub({scene:() => delayed, terrain:() => delayed});
  const pending = client.load(area);
  client.cancel();
  client.cancel();
  await assert.rejects(pending, {name:"AbortError"});
  assert.ok(calls.every(c => c.options.signal.aborted));

  const changes = fixture(), next = stub(changes);
  changes.scene = () => delayed;
  const old = next.client.load(area);
  data.scene.data.radiusM = 500;
  data.scene.data.bbox = [-73.9915042, 40.7540351, -73.9795558, 40.7630849];
  changes.scene = data.scene;
  const current = next.client.load(smaller);
  await assert.rejects(old, {name:"AbortError"});
  assert.equal((await current).scene.radiusM, 500);
  resolve(Response.json(ground));
  assert.equal((await next.client.load(smaller)).scene.radiusM, 500);
  assert.equal(next.calls.length, 4);
});

test("fatal scene errors stop pending terrain and never leak upstream messages or URLs", async () => {
  for (const failure of [
    () => { throw new Error("private-coordinate"); },
    () => new Response("private-coordinate", {status:429}),
    () => new Response("private-coordinate", {status:502}),
    () => new Response("private-coordinate", {headers:{"Content-Type":"application/json"}}),
    () => Response.json(ground, {headers:{"Content-Length":"99999999"}}),
    () => Response.json({private:"private-coordinate".repeat(240000)}),
  ]) {
    const {client, calls} = stub({scene:failure, terrain:() => new Promise(() => {})});
    await assert.rejects(client.load(area), e => e.message.length <= 128 && !e.message.includes("private"));
    assert.equal(calls[1].options.signal.aborted, true);
  }
});

test("reject mismatched, over-limit, uncredited and non-surface scene responses", async () => {
  for (const mutate of [
    x => x.data.schema = "arxiviq.scene/1", x => x.data.origin.lon++, x => x.data.radiusM++,
    x => x.data.bbox[2]++, x => x.data.terrain = {}, x => x.data.roads = [],
    x => delete x.data.fetchedAt, x => x.data.source.license = "", x => x.data.roads[0].highway = "",
    x => x.data.buildings[0].rings[0].pop(), x => x.data.buildings[0].heightM = -1,
    x => x.data.roads.forEach(r => r.bridge = true), x => x.data.roads[0].nodeIds.pop(),
    x => x.data.roads[0].coordinates[0][0] = 181, x => x.data.roads[0].oneway = "sideways",
    x => x.data.roads = Array(801).fill(x.data.roads[0]), x => x.data.buildings[0].rings = [],
    x => x.provenance.splice(0, 1), x => x.provenance.splice(1, 1), x => x.provenance.push(x.provenance[0]),
    x => x.provenance[0].source.id = "other", x => x.provenance[0].retrievedAt = "2025-01-01T00:00:00Z",
  ]) {
    const data = fixture();
    mutate(data.scene);
    await assert.rejects(stub(data).client.load(area));
  }
});

test("missing or mismatched terrain leaves roads playable without invented elevation", async () => {
  for (const mutate of [
    data => data.terrain = () => new Response("unavailable", {status:503}),
    data => data.terrain.data.status = "unavailable", data => data.terrain.data.origin.lat++,
    data => data.terrain.data.grid.bbox[0] -= 0.1, data => data.terrain.data.grid.bbox[2] -= 0.01,
    data => data.terrain.data.grid.width = 130, data => data.terrain.data.grid.elevationsM[0] = 12001,
    data => data.terrain.data.grid.elevationsM.fill(null), data => data.terrain.data.verticalDatum = "other",
    data => data.terrain.data.geoid.offsetsM[0] = 151, data => data.terrain.provenance.shift(),
  ]) {
    const data = fixture();
    mutate(data);
    const {scene, receipts, warnings} = await stub(data).client.load(area);
    assert.equal(scene.terrain, undefined);
    assert.equal(build(scene).height(0, 0), null);
    assert.deepEqual(receipts.map(r => r.seriesId), ["roads", "buildings"]);
    assert.match(warnings.join(" "), /Terrain unavailable/);
  }
});

test("warn on dated, partial and backup geometry, preserve missing samples", async () => {
  const data = fixture();
  data.scene.data.notes = ["Roads use the North America backup map.", "Road geometry is retained from an earlier retrieval."];
  data.scene.data.buildings = [];
  data.scene.provenance.splice(1, 1);
  data.terrain.data.status = "stale";
  data.terrain.data.grid.elevationsM[0] = null;
  const result = await stub(data).client.load(area);
  assert.deepEqual(result.receipts.map(r => r.seriesId), ["roads", "terrain", "GEOID18"]);
  assert.equal(result.scene.terrain.grid.elevationsM[0], null);
  for (const pattern of [/earlier retrieval/, /backup/, /footprints/, /earlier elevation/, /missing/]) {
    assert.match(result.warnings.join(" "), pattern);
  }
});

test("timeout cancels only the slow layer, then bounds a stalled road request", async t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const data = fixture();
  data.terrain = () => new Promise(() => {});
  const {client} = stub(data);
  const usable = client.load(area);
  t.mock.timers.tick(35000);
  assert.equal((await usable).scene.terrain, undefined);
  data.scene = () => new Promise(() => {});
  const stalled = client.load(area, true);
  t.mock.timers.tick(55000);
  await assert.rejects(stalled, /timed out/);
});

test("optional terrain gets 1.5 seconds after roads, capped at 35 seconds total", async t => {
  t.mock.timers.enable({apis:["setTimeout","Date"]});
  for (const [roadDelay, grace] of [[12000,1500], [34500,500]]) {
    const data = fixture();
    let roads, lateFailure;
    const {client, calls} = stub({
      scene:() => new Promise(resolve => { roads = resolve; }),
      terrain:() => new Promise((_, reject) => { lateFailure = reject; }),
    });
    const pending = client.load(area);
    const terrainSignal = calls[1].options.signal;
    t.mock.timers.tick(roadDelay);
    assert.equal(terrainSignal.aborted, false);
    roads(Response.json(data.scene));
    await new Promise(setImmediate); // Drain the body read and validate the scene.
    t.mock.timers.tick(grace-1);
    assert.equal(terrainSignal.aborted, false);
    t.mock.timers.tick(1);
    assert.equal(terrainSignal.aborted, true);
    const result = await pending;
    assert.equal(result.scene.terrain, undefined);
    assert.match(result.warnings.join(" "), /Terrain unavailable/);
    lateFailure(new Error("late transport failure"));
    await new Promise(setImmediate);
    const now = Date.now();
    t.mock.timers.runAll();
    assert.equal(Date.now(), now, "no outstanding request timers");
  }
});

test("terrain arriving during the grace period is included, cancellation still wins", async t => {
  t.mock.timers.enable({apis:["setTimeout","Date"]});
  for (const cancel of [false,true]) {
    const data = fixture();
    let finish;
    const {client, calls} = stub({
      scene:data.scene, terrain:() => new Promise(resolve => { finish = resolve; }),
    });
    const pending = client.load(area);
    await new Promise(setImmediate);
    t.mock.timers.tick(1499);
    if (cancel) client.cancel();
    finish(Response.json(data.terrain));
    if (cancel) {
      await assert.rejects(pending, {name:"AbortError"});
      assert.equal(calls[1].options.signal.aborted, true);
    } else assert.deepEqual((await pending).scene.terrain, data.terrain.data);
    const now = Date.now();
    t.mock.timers.runAll();
    assert.equal(Date.now(), now, "grace and hard deadlines cleared");
  }
});
