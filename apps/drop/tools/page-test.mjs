// Tests of web/net.js, input.js, main.js and index.html. The engine and the renderer are small fakes here.
//   bash tools/one.sh node tools/page-test.mjs [net|page] [part of a name]     screenshots go to out/page/
import assert from "node:assert/strict";
import http from "node:http";
import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { launch } from "./browser.mjs";
import { POLICY, serve } from "./serve.mjs";
import { createNet, gate, loadWasm, memoryCache, NetError, readWeather, retryAfterMs, tilePlan } from "../../map/public/drop/net.js";
import { deadzone } from "../../map/public/drop/input.js";
import { atSunHour, createScaler, mapAddress, pointName, readAddress, sunHour } from "../../map/public/drop/main.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const saved = (name) => readFile(join(root, "tests-data/austin", name));
const scene = await saved("scene.json");
const terrain = await saved("terrain.json");
const photo = await saved("naip_17_29948_53964@2x.jpg");
const gone = JSON.stringify({ data: { schema: "arxiviq.terrain/1", status: "unavailable", grid: null, notes: ["x"] } });
const DAY = 86_400_000;
const [only, named = ""] = process.argv.slice(2);
const tests = [];
const test = (group, name, run) => { if ((!only || only === group) && name.includes(named)) tests.push([`${group}: ${name}`, run]); };
const until = async (ok, what, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await ok()) return; await new Promise((r) => setTimeout(r, 25)); } assert.fail(`waited too long for ${what}`); };

/** A real HTTP server whose answers come from `answer(path, n)`: [status, body, headers, delayMs]. */
async function fakeServer(answer) {
  const seen = [];
  const now = { open: 0, most: 0 };
  const server = http.createServer(async (req, res) => {
    const path = req.url;
    seen.push(path);
    const busy = path.includes("/scene");
    if (busy) now.most = Math.max(now.most, ++now.open);
    let ended = false;
    const end = () => { if (busy && !ended) { ended = true; now.open--; } };
    res.on("close", end);
    const [status, body, headers = {}, delay = 0] = answer(path, seen.filter((p) => p === path).length);
    if (delay) await new Promise((r) => setTimeout(r, delay));
    end();
    res.writeHead(status, headers).end(body);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { api: `http://127.0.0.1:${server.address().port}`, seen, now, close: () => { server.closeAllConnections(); server.close(); } };
}
/** A net whose clock only moves when it waits. */
function quick(api, more = {}) {
  const waits = [];
  const time = { ms: 1_800_000_000_000 };
  const events = [];
  const net = createNet({ api, heightsUrl: null, wait: async (ms, signal) => { signal?.throwIfAborted(); waits.push(ms); time.ms += ms; }, now: () => time.ms, random: () => 0.5, cache: memoryCache(), onProgress: (e) => events.push(e), ...more });
  return { net, waits, time, events };
}
const normal = (path) => [200, path.includes("/scene") ? scene : terrain];
const spot = { lat: 30.2715, lon: -97.7444, radius: 560 };

test("net", "small functions", () => {
  assert.equal(retryAfterMs("7", 0), 7000);
  assert.equal(retryAfterMs("Thu, 01 Jan 1970 00:00:09 GMT", 4000), 5000);
  assert.equal(retryAfterMs("soon", 0), 0);
  assert.equal(retryAfterMs(null, 0), 0);
  assert.equal(deadzone(0.1), 0);
  assert.equal(deadzone(-1), -1);
  assert.ok(Math.abs(deadzone(0.575) - 0.5) < 1e-9);
  assert.equal(pointName(-44), "north-west");
  assert.equal(pointName(359), "north");
  const noon = 1_800_000_000;
  assert.ok(Math.abs(sunHour(atSunHour(noon, -97.7, 18.5), -97.7) - 18.5) < 1e-6);
  assert.ok(Math.abs(atSunHour(noon, -97.7, 18.5) - noon) < 86_400);
});
test("net", "address: refuses bad places and outside return paths", () => {
  assert.equal(readAddress(""), null);
  assert.equal(readAddress("?lat=&lon=3"), null);
  assert.equal(readAddress("?lat=95&lon=3"), null);
  assert.ok(Number.isNaN(readAddress("?lat=30&lon=-97").heading));
  assert.equal(readAddress("?lat=30&lon=-97&heading=90").heading, 90);
  for (const bad of ["//evil.example", "https://evil.example/", "/\\evil.example", "javascript:1"]) assert.equal(readAddress(`?lat=1&lon=1&from=${encodeURIComponent(bad)}`).from, null, bad);
  const back = mapAddress({ lat: 30.26721, lon: -97.74309, heading: 359.8, from: "/?layers=water&lat=1" });
  assert.equal(back, "/?layers=water&lat=30.26721&lon=-97.74309&h=2500&hd=0&p=-55");
});
test("net", "address: odd headings and return paths that turn into another site", () => {
  assert.equal(mapAddress({ lat: 30, lon: -97, heading: NaN }), "/?lat=30.00000&lon=-97.00000&h=2500&hd=0&p=-55");
  assert.ok(Math.abs(readAddress("?lat=30&lon=-97&heading=1e300").heading) < 360, "must fit the engine's f32");
  assert.ok(Number.isNaN(readAddress("?lat=30&lon=-97&heading=Infinity").heading));
  for (const from of ["/.//evil.example", "/a/..//evil.example/x", "/%2e//evil.example"]) {
    const link = mapAddress(readAddress(`?lat=30&lon=-97&from=${encodeURIComponent(from)}`));
    assert.equal(new URL(link, "https://www.arxiviq.com/drop/").host, "www.arxiviq.com", `${from} became ${link}`);
  }
});
test("net", "passes both replies through byte for byte and reads their facts", async () => {
  const s = await fakeServer(normal);
  try {
    const got = await quick(s.api).net.cell(spot);
    assert.ok(Buffer.from(got.scene).equals(scene) && Buffer.from(got.terrain).equals(terrain));
    assert.equal(got.about.osmDate, "2026-12-23T07:53:52Z");
    assert.equal(got.about.heights, "ready");
    assert.equal(got.about.noBuildings, false);
    assert.equal(got.terrainNote, "");
    assert.deepEqual(s.seen.sort(), ["/api/world/scene?lat=30.2715&lon=-97.7444&radius=560", "/api/world/terrain?lat=30.2715&lon=-97.7444&radius=560"]);
  } finally { s.close(); }
});
test("net", "429: never asks again before Retry-After, and others hold back too", async () => {
  const s = await fakeServer((path, n) => (path.includes("/scene") && n === 1 ? [429, '{"error":"slow down"}', { "retry-after": "12" }] : normal(path)));
  try {
    const { net, waits, events } = quick(s.api);
    await net.cell(spot);
    assert.ok(waits.some((w) => w >= 12_000), `waits ${waits}`);
    const wait = events.find((e) => e.state === "wait");
    assert.equal(wait.kind, "busy");
    assert.equal(wait.message, "slow down");
  } finally { s.close(); }
});
test("net", "a very long Retry-After is handed to the caller, and the source is left alone until then", async () => {
  const s = await fakeServer((path) => (path.includes("/scene") ? [429, "", { "retry-after": "600" }] : normal(path)));
  try {
    const { net, time } = quick(s.api);
    await assert.rejects(net.cell(spot), (e) => e instanceof NetError && e.kind === "busy" && e.retryAfterMs === 600_000);
    const asked = s.seen.filter((p) => p.includes("/scene")).length;
    await assert.rejects(net.cell({ ...spot, lat: 31 }), (e) => e.kind === "busy" && e.retryAfterMs > 590_000);
    assert.equal(s.seen.filter((p) => p.includes("/scene")).length, asked);
    time.ms += 600_001;
    await assert.rejects(net.cell(spot));
    assert.equal(s.seen.filter((p) => p.includes("/scene")).length, asked + 1);
  } finally { s.close(); }
});
test("net", "Retry-After also holds back those already standing in line", async () => {
  // One is asking and five stand in line when the refusal comes.
  const s = await fakeServer((path) => (path.includes("/scene") ? [429, "", { "retry-after": "30" }, 20] : normal(path)));
  try {
    const { net, waits } = quick(s.api, { attempts: 1, wait: async (ms, signal) => { waits.push(ms); await new Promise((ok, no) => signal.addEventListener("abort", () => no(signal.reason), { once: true })); } });
    const stop = new AbortController();
    const asks = [1, 2, 3, 4, 5, 6].map((i) => net.cell({ ...spot, lat: 30 + i / 100 }, stop.signal).catch((e) => e));
    await asks[0];
    await new Promise((r) => setTimeout(r, 200));
    const scenes = s.seen.filter((p) => p.includes("/scene")).length;
    stop.abort();
    await Promise.all(asks);
    assert.equal(scenes, 1);
    assert.equal(waits.filter((w) => w > 29_000 && w <= 30_000).length, 5);
  } finally { s.close(); }
});
test("net", "`fresh` passes the cache by and mends it", async () => {
  const s = await fakeServer((path, n) => (path.includes("/scene") && n === 1 ? [200, '{"data":{"schema":"arxiviq.scene/2","roads":[{'] : normal(path)));
  try {
    const { net } = quick(s.api);
    const broken = await net.cell(spot);
    assert.ok(broken.scene.length < 100);
    await broken.keep();
    const mended = await net.cell({ ...spot, fresh: true });
    assert.equal(mended.scene.length, scene.length);
    await mended.keep();
    const kept = await net.cell(spot);
    assert.ok(kept.about.cached && kept.scene.length === scene.length);
  } finally { s.close(); }
});
test("net", "heights: a cell across the edge of the covered window is outside, not a fault", async () => {
  const edge = JSON.stringify({ data: { schema: "arxiviq.terrain/1", status: "unavailable", grid: null, notes: ["Measured terrain is available for bounded windows in the contiguous United States."] } });
  const s = await fakeServer((path) => (path.includes("/terrain") ? [200, edge] : [200, scene]));
  try {
    assert.equal((await quick(s.api).net.cell({ lat: 49.999, lon: -97, radius: 560 })).about.heights, "outside");
    assert.equal(s.seen.filter((p) => p.includes("/terrain")).length, 1);
  } finally { s.close(); }
});
test("net", "502: waits grow, then a typed error with the server's words", async () => {
  const s = await fakeServer((path) => (path.includes("/scene") ? [502, '{"error":"OpenStreetMap could not load this scene."}'] : normal(path)));
  try {
    const { net, events } = quick(s.api);
    await assert.rejects(net.cell(spot), (e) => e.kind === "server" && e.status === 502 && e.message === "OpenStreetMap could not load this scene.");
    const waits = events.filter((e) => e.state === "wait" && e.step === "streets").map((e) => e.waitMs);
    assert.deepEqual(waits, [1500, 3000, 6000, 12_000]);
  } finally { s.close(); }
});
test("net", "502 twice then an answer", async () => {
  const s = await fakeServer((path, n) => (path.includes("/scene") && n < 3 ? [502, "<html>bad gateway</html>"] : normal(path)));
  try { assert.equal((await quick(s.api).net.cell(spot)).scene.length, scene.length); } finally { s.close(); }
});
test("net", "400 is not asked twice; a broken reply is", async () => {
  const s = await fakeServer((path, n) => (path.includes("lat=1&") ? [400, '{"error":"no"}'] : path.includes("/scene") && n === 1 ? [200, "<html>maintenance</html>"] : normal(path)));
  try {
    const { net } = quick(s.api);
    await assert.rejects(net.cell({ lat: 1, lon: 1, radius: 560 }), (e) => e.kind === "rejected" && e.status === 400);
    assert.equal(s.seen.filter((p) => p.includes("/scene")).length, 1);
    assert.equal((await net.cell(spot)).scene.length, scene.length);
  } finally { s.close(); }
});
test("net", "slow: a timeout is a typed error, no connection is another", async () => {
  const s = await fakeServer(() => [200, scene, {}, 400]);
  try { await assert.rejects(quick(s.api, { timeoutMs: 40, attempts: 2 }).net.cell(spot), (e) => e.kind === "timeout"); } finally { s.close(); }
  await assert.rejects(quick("http://127.0.0.1:9", { attempts: 2 }).net.cell(spot), (e) => e.kind === "offline");
});
test("net", "at most one scene at once, also as places free up", async () => {
  const s = await fakeServer((path) => [...normal(path), {}, 25]);
  try {
    const { net } = quick(s.api);
    await Promise.all([1, 2, 3, 4, 5, 6].map((i) => net.cell({ ...spot, lat: 30 + i / 100 })));
    assert.equal(s.now.most, 1);
  } finally { s.close(); }
  // A newcomer that arrives in the very moment of a release must still queue.
  const enter = gate(1);
  let [inside, most] = [0, 0];
  const visit = async () => { const leave = await enter(); most = Math.max(most, ++inside); await null; inside--; leave(); };
  await Promise.all([visit(), visit().then(visit), visit(), Promise.resolve().then(visit)]);
  assert.equal(most, 1);
});
test("net", "cancel: stops the request, frees its place, and is no NetError", async () => {
  const s = await fakeServer((path) => (path.includes("lat=30.2715") ? [200, scene, {}, 3000] : normal(path)));
  try {
    const { net, events } = quick(s.api);
    const stops = [1, 2, 3].map(() => new AbortController());
    const asks = stops.map((c, i) => net.cell({ ...spot, lon: -97 - i }, c.signal));
    await until(() => s.now.open === 1, "an open scene");
    const began = Date.now();
    for (const c of stops) c.abort();
    for (const a of asks) await assert.rejects(a, (e) => e.name === "AbortError");
    await until(() => s.now.open === 0, "the sockets to close");
    await net.cell({ ...spot, lat: 31 });
    assert.ok(Date.now() - began < 1500);
    assert.equal(events.filter((e) => e.state === "failed").length, 0);
  } finally { s.close(); }
});
test("net", "heights: missing outside the US is final, missing inside is trouble", async () => {
  const s = await fakeServer((path) => (path.includes("/terrain") ? [200, gone] : [200, scene]));
  try {
    const { net } = quick(s.api);
    const abroad = await net.cell({ lat: 51.5, lon: -0.1, radius: 560 });
    assert.equal(abroad.terrain, null);
    assert.equal(abroad.about.heights, "outside");
    assert.match(abroad.terrainNote, /contiguous United States/);
    assert.equal(s.seen.filter((p) => p.includes("/terrain")).length, 1);
    const home = await net.cell(spot);
    assert.equal(home.about.heights, "failed");
    assert.equal(s.seen.filter((p) => p.includes("/terrain")).length, 5);
    const flat = await net.cell({ ...spot, lat: 33, flat: true });
    assert.equal(flat.about.heights, "flat");
    assert.equal(s.seen.filter((p) => p.includes("/terrain")).length, 5);
  } finally { s.close(); }
});
test("net", "cache: second visit asks nothing, 7 days later it does; failed heights are asked for alone", async () => {
  let up = false;
  const s = await fakeServer((path) => (path.includes("/terrain") && !up ? [503, ""] : normal(path)));
  try {
    const { net, time } = quick(s.api);
    const visit = async () => { const got = await net.cell(spot); await got.keep(); return got; };
    assert.equal((await visit()).about.heights, "failed");
    up = true;
    const before = s.seen.length;
    const again = await visit();
    assert.equal(again.about.heights, "ready");
    assert.ok(Buffer.from(again.scene).equals(scene));
    assert.deepEqual(s.seen.slice(before).map((p) => p.split("?")[0]), ["/api/world/terrain"]);
    const third = await visit();
    assert.equal(s.seen.length, before + 1);
    assert.ok(third.about.cached && Buffer.from(third.terrain).equals(terrain));
    time.ms += 7 * DAY - 60_000;
    await visit();
    assert.equal(s.seen.length, before + 1);
    time.ms += 120_000;
    await visit();
    assert.equal(s.seen.length, before + 3);
  } finally { s.close(); }
});
test("net", "cache: a scene that lost its buildings is not kept", async () => {
  const poor = scene.toString().replace("Building coverage is partial.", "Building footprints are unavailable for this scene; the road network is retained.");
  const s = await fakeServer((path) => (path.includes("/scene") ? [200, poor] : [200, terrain]));
  try {
    const { net } = quick(s.api);
    const got = await net.cell(spot);
    assert.ok(got.about.buildingsFailed);
    await got.keep();
    await net.cell(spot);
    assert.equal(s.seen.filter((p) => p.includes("/scene")).length, 2);
  } finally { s.close(); }
});
/** The TIFF that USGS sends: 129 x 129 floats in tiles of 128. */
function tiff(lat, lon, reach, height, { cut = 0, bits = 32 } = {}) {
  const [size, tile] = [129, 128];
  const step = [(2 * reach) / Math.cos((lat * Math.PI) / 180) / size, (2 * reach) / size, 0];
  const entries = [[256, 3, [size]], [257, 3, [size]], [258, 3, [bits]], [259, 3, [1]], [277, 3, [1]], [322, 3, [tile]], [323, 3, [tile]], [324, 4, [2048, 2048 + 65536, 2048 + 131072, 2048 + 196608]], [325, 4, [65536, 65536, 65536, 65536]], [339, 3, [3]],
    [33550, 12, step], [33922, 12, [0, 0, 0, lon - (step[0] * size) / 2, lat + reach, 0]], [34735, 3, [1, 1, 0, 1, 1025, 0, 1, 1]], [42112, 2, [...Buffer.from("<x/>\0")]], [42113, 2, [...Buffer.from("-9999\0")]]];
  const b = Buffer.alloc(2048 + 4 * 65536);
  b.write("II"); b.writeUInt16LE(42, 2); b.writeUInt32LE(8, 4); b.writeUInt16LE(entries.length, 8);
  let free = 10 + entries.length * 12 + 4;
  entries.forEach(([tag, type, values], i) => {
    const e = 10 + i * 12;
    const width = { 2: 1, 3: 2, 4: 4, 12: 8 }[type];
    b.writeUInt16LE(tag, e); b.writeUInt16LE(type, e + 2); b.writeUInt32LE(values.length, e + 4);
    let at = e + 8;
    if (width * values.length > 4) { at = free; free += width * values.length; b.writeUInt32LE(at, e + 8); }
    for (const v of values) { if (type === 2) b.writeUInt8(v, at); else if (type === 3) b.writeUInt16LE(v, at); else if (type === 4) b.writeUInt32LE(v, at); else b.writeDoubleLE(v, at); at += width; }
  });
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) b.writeFloatLE(height(x, y), 2048 + ((y >> 7) * 2 + (x >> 7)) * 65536 + ((y & 127) * tile + (x & 127)) * 4);
  return cut ? b.subarray(0, cut) : b;
}
const reach = (560 * 1.03) / 111_000;
test("net", "heights straight from USGS: every sample in its place, gaps as null", async () => {
  const picture = tiff(spot.lat, spot.lon, reach, (x, y) => (x === 5 && y === 7 ? -9999 : 100 + x + y / 100));
  const s = await fakeServer((path) => (path.startsWith("/usgs") ? [200, picture] : normal(path)));
  try {
    const got = await quick(s.api, { heightsUrl: `${s.api}/usgs` }).net.cell(spot);
    const { data } = JSON.parse(Buffer.from(got.terrain));
    assert.deepEqual([data.schema, data.status, data.grid.width, data.grid.height, got.about.heights], ["arxiviq.terrain/1", "partial", 129, 129, "partial"]);
    assert.equal(data.grid.elevationsM[7 * 129 + 5], null);
    assert.equal(data.grid.elevationsM[128 * 129 + 128], 229.28);
    assert.equal(data.grid.elevationsM[3 * 129 + 128], 228.03);
    const [w, so, e, n] = data.grid.bbox;
    assert.ok(Math.abs((w + e) / 2 - spot.lon) < 1e-9 && Math.abs((so + n) / 2 - spot.lat) < 1e-9);
    // Samples sit half a pixel in from the picture's edge.
    assert.ok(Math.abs(n - (spot.lat + reach * (1 - 1 / 129))) < 1e-9);
    assert.equal(s.seen.filter((p) => p.includes("/api/world/terrain")).length, 0);
  } finally { s.close(); }
});
test("net", "heights: when USGS drops the line or sends rubbish, the site's route answers", async () => {
  for (const bad of [[502, ""], [200, "<html>"], [200, tiff(spot.lat, spot.lon, reach, () => 1, { cut: 9000 })], [200, tiff(spot.lat, spot.lon, reach, () => 1, { bits: 16 })], [200, tiff(40, -100, reach, () => 1)]]) {
    const s = await fakeServer((path) => (path.startsWith("/usgs") ? bad : normal(path)));
    try {
      const got = await quick(s.api, { heightsUrl: `${s.api}/usgs` }).net.cell(spot);
      assert.equal(got.about.heights, "ready");
      assert.ok(Buffer.from(got.terrain).equals(terrain));
      assert.equal(s.seen.filter((p) => p.startsWith("/usgs")).length, 3);
    } finally { s.close(); }
  }
});
test("net", "open water: real USGS replies with no heights are an answer, kept, and drawn level with the shore", async () => {
  const usgs = (name) => readFile(join(root, "tests-data/usgs", name));
  const [sea, shore] = [await usgs("sea.tif"), await usgs("shore.tif")];
  const s = await fakeServer((path) => (path.startsWith("/usgs") ? [200, path.includes("-80.13") ? shore : sea] : normal(path)));
  try {
    const { net } = quick(s.api, { heightsUrl: `${s.api}/usgs` });
    const out = { lat: 25.7895, lon: -80.105, radius: 560 };
    const heights = (got) => JSON.parse(Buffer.from(got.terrain)).data.grid;
    const first = await net.cell(out);
    assert.equal(first.about.heights, "none");
    assert.match(first.terrainNote, /open water/);
    assert.deepEqual(new Set(heights(first).elevationsM), new Set([0]), "sea level while nothing near is measured");
    assert.equal(s.seen.filter((p) => !p.includes("/scene")).length, 1, "asked once, and not of the site too");
    await first.keep();
    const beach = await net.cell({ ...out, lon: -80.125 });
    const { elevationsM, width, height } = heights(beach);
    assert.equal(beach.about.heights, "partial");
    for (let y = 0; y < height; y++) assert.equal(elevationsM[y * width + width - 1], null, `the east edge, row ${y}`);
    const low = Math.min(...elevationsM.filter((h) => h !== null));
    assert.ok(low > -10 && Math.max(...elevationsM) < 100, `${low}`);
    const before = s.seen.length;
    const again = await net.cell(out);
    assert.equal(s.seen.length, before, "kept");
    assert.deepEqual([again.about.cached, again.about.heights], [true, "none"]);
    assert.deepEqual(new Set(heights(again).elevationsM), new Set([low]));
    const [w, so, e, n] = heights(again).bbox;
    assert.ok(w < out.lon - 0.0052 && e > out.lon + 0.0052 && so < out.lat - 0.0045 && n > out.lat + 0.0045, "covers the cell");
  } finally { s.close(); }
});
test("net", "open water: the site's own words for it are an answer too", async () => {
  const none = gone.replace('"x"', '"USGS 3DEP did not return bare-earth elevation samples for this area."');
  const s = await fakeServer((path) => (path.includes("/terrain") ? [200, none] : normal(path)));
  try {
    assert.equal((await quick(s.api).net.cell(spot)).about.heights, "none");
    assert.equal(s.seen.filter((p) => p.includes("/terrain")).length, 1);
  } finally { s.close(); }
});
test("net", "heights: two sources that hang end at one deadline", async () => {
  const s = await fakeServer((path) => [...normal(path), {}, path.includes("/scene") ? 0 : 5000]);
  try {
    const began = Date.now();
    const got = await quick(s.api, { heightsUrl: `${s.api}/usgs`, heightsMs: 300 }).net.cell(spot);
    assert.equal(got.about.heights, "failed");
    assert.match(got.terrainNote, /took too long/);
    assert.ok(Date.now() - began < 2000);
  } finally { s.close(); }
});
test("net", "heights: when USGS hangs the site still gets its turn, and the next cells do not wait for USGS", async () => {
  const s = await fakeServer((path) => (path.startsWith("/usgs") ? [200, "", {}, 5000] : [...normal(path), {}, 100]));
  try {
    const { net, time } = quick(s.api, { heightsUrl: `${s.api}/usgs`, heightsMs: 1000 });
    const usgs = () => s.seen.filter((p) => p.startsWith("/usgs")).length;
    const began = Date.now();
    assert.equal((await net.cell(spot)).about.heights, "ready");
    assert.ok(Date.now() - began < 900);
    assert.equal((await net.cell({ ...spot, lat: 30.28 })).about.heights, "ready");
    assert.equal(usgs(), 1);
    time.ms += 61_000;
    await net.cell({ ...spot, lat: 30.29 });
    assert.equal(usgs(), 2, "asked again after a minute");
  } finally { s.close(); }
});
test("net", "heights: a second try joins the request in flight, and cancelling the last one stops it", async () => {
  let [up, gone] = [false, 0];
  const s = await fakeServer((path) => (path.includes("/scene") ? (up ? [200, scene] : [400, "{}"]) : [200, terrain, {}, 400]));
  try {
    const { net } = quick(s.api);
    await assert.rejects(net.cell(spot), (e) => e.kind === "rejected");
    up = true;
    assert.equal((await net.cell(spot)).about.heights, "ready");
    assert.equal(s.seen.filter((p) => p.includes("/terrain")).length, 1);
  } finally { s.close(); }
  const held = http.createServer((req, res) => { if (req.url.includes("/scene")) res.end(scene); else res.on("close", () => gone++); });
  await new Promise((r) => held.listen(0, "127.0.0.1", r));
  try {
    const { net } = quick(`http://127.0.0.1:${held.address().port}`);
    const stops = [new AbortController(), new AbortController()];
    const asks = stops.map((c) => net.cell(spot, c.signal));
    asks.forEach((a) => a.catch(() => {}));
    await new Promise((r) => setTimeout(r, 200));
    stops[0].abort();
    await assert.rejects(asks[0], (e) => e.name === "AbortError");
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(gone, 0, "the other one still waits for it");
    stops[1].abort();
    await assert.rejects(asks[1], (e) => e.name === "AbortError");
    await until(() => gone === 1, "the request to stop");
  } finally { held.closeAllConnections(); held.close(); }
});
test("net", "a reply is stored only when told to, and can be taken out", async () => {
  const s = await fakeServer(normal);
  try {
    const { net } = quick(s.api);
    const got = await net.cell(spot);
    assert.equal((await net.cell(spot)).about.cached, false);
    await got.keep();
    assert.equal((await net.cell(spot)).about.cached, true);
    await net.drop([spot]);
    assert.equal((await net.cell(spot)).about.cached, false);
  } finally { s.close(); }
});
test("net", "503: every cell waits, and heights that came are not asked for again", async () => {
  const s = await fakeServer((path, n) => (path.includes("/scene") && n <= 2 ? [503, '{"error":"busy"}'] : normal(path)));
  try {
    const { net, waits, events } = quick(s.api, { attempts: 1 });
    await assert.rejects(net.cell(spot), (e) => e.kind === "busy" && e.retryAfterMs === 8000);
    await until(() => events.some((e) => e.step === "heights" && e.state === "done"), "the heights to land");
    await assert.rejects(net.cell(spot), (e) => e.kind === "busy");
    assert.ok(waits.some((w) => w > 7000), `waits ${waits}`);
    assert.equal((await net.cell(spot)).scene.length, scene.length);
    assert.equal(s.seen.filter((p) => p.includes("/terrain")).length, 1);
    assert.equal(events.filter((e) => e.state === "wait").length, 0);
  } finally { s.close(); }
});
test("net", "photo tiles cover the box with no gaps, north first", () => {
  const plan = tilePlan([-97.75, 30.267, -97.7396, 30.276], 2048, 17);
  const area = plan.reduce((sum, t) => sum + (Math.min(2048, t.left + t.width) - Math.max(0, t.left)) * (Math.min(2048, t.top + t.height) - Math.max(0, t.top)), 0);
  assert.equal(area, 2048 * 2048);
  assert.ok(plan.some((t) => t.x === 29948 && t.y === 53964));
  assert.ok(plan[0].lat > plan.at(-1).lat && plan[0].top <= 0);
  // The place itself lands where its latitude says.
  const [t] = plan.filter((q) => q.left > 0 && q.top > 0);
  assert.ok(Math.abs((t.left + t.width / 2) / 2048 - (t.lon + 97.75) / 0.0104) < 0.001);
  assert.ok(Math.abs((t.top + t.height / 2) / 2048 - (30.276 - t.lat) / 0.009) < 0.001);
});
test("net", "weather in plain words, unknown stays unknown", async () => {
  const s = await fakeServer(() => [200, JSON.stringify({ source: "open-meteo", data: { points: [{ time: "2026-12-23T08:00:00.000Z", tempC: 15.3, precipMm: 0, weatherCode: 1, cloudCoverPct: 46, windMs: 4.94 }] } })]);
  try {
    const sky = await quick(s.api).net.weather(30.2672, -97.7431);
    assert.deepEqual([s.seen[0], sky.words, sky.cloud, sky.wet, sky.source], ["/api/weather?lats=30.27&lons=-97.74", "Partly cloudy", 0.46, 0, "Open-Meteo"]);
  } finally { s.close(); }
  const rain = readWeather({ weatherCode: 65, cloudCoverPct: 100 }, "open-meteo");
  assert.deepEqual([rain.words, rain.wet], ["Heavy rain", 1]);
  const station = readWeather({ weatherCode: null, cloudCoverPct: null, conditions: "Haze", source: "NOAA National Weather Service", station: "KAUS" }, "nws");
  assert.deepEqual([station.words, station.cloudKnown, station.source], ["Haze", false, "NOAA National Weather Service"]);
});
test("net", "wasm loads with the right type and with a wrong one; a missing file is an error", async () => {
  const empty = Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]);
  for (const type of ["application/wasm", "application/wasm; charset=utf-8", "application/octet-stream", "text/plain"]) {
    const s = await fakeServer(() => [200, empty, { "content-type": type }]);
    try { assert.ok((await loadWasm(`${s.api}/drop.wasm`)) instanceof WebAssembly.Instance, type); } finally { s.close(); }
  }
  const s = await fakeServer(() => [404, "no"]);
  try { await assert.rejects(loadWasm(`${s.api}/drop.wasm`), (e) => e.status === 404); } finally { s.close(); }
});
test("net", "drawing scale: falls when slow, returns when fine, does not bounce, ignores a stall", () => {
  const s = createScaler();
  for (let i = 0; i < 300; i++) s.feed(16.7);
  assert.equal(s.scale, 1);
  s.feed(4000);
  assert.equal(s.scale, 1);
  // A machine that manages 60 a second up to a scale of 0.8.
  const machine = () => (s.scale > 0.8 ? 33 : 16.7);
  let changes = 0;
  let before = s.scale;
  let slow = 0;
  for (let ms = 0; ms < 120_000;) { const t = machine(); ms += t; if (t > 20) slow += t; s.feed(t); if (s.scale !== before) { changes++; before = s.scale; } }
  assert.ok(s.scale <= 0.8 && s.scale > 0.55, `scale ${s.scale}`);
  assert.ok(changes <= 14 && slow < 6000, `${changes} changes, ${slow} ms slow in two minutes`);
  for (let i = 0; i < 2000; i++) s.feed(90);
  assert.equal(s.scale, 0.5);
});
test("net", "drawing scale: a screen held to 30 a second stays sharp, real slowness still counts", () => {
  const s = createScaler();
  for (let i = 0; i < 1800; i++) s.feed(33.3);
  assert.equal(s.scale, 1);
  for (let i = 0; i < 100; i++) s.feed(60);
  assert.ok(s.scale < 0.9, `scale ${s.scale}`);
  // Back at 60 a second the old limit holds again.
  const t = createScaler();
  for (let i = 0; i < 300; i++) t.feed(33.3);
  for (let i = 0; i < 600; i++) t.feed(16.7);
  for (let ms = 0; ms < 3000; ms += 33) t.feed(t.scale > 0.8 ? 33 : 16.7);
  assert.ok(t.scale <= 0.8, `scale ${t.scale}`);
});

// ---- In the browser ----

/** Runs in the page: an engine with the real export names, whose memory grows at the worst moments, and a plain renderer. */
function fakes() {
  const memory = new WebAssembly.Memory({ initial: 4 });
  const log = { steps: [], added: [], removed: [], times: [], opened: 0, fail: window.fakeFail ?? 0, looks: 0, cells: new Map(), photos: [], freed: 0, stars: 0, models: 0, bad: 0 };
  let top = 1024;
  const grow = () => memory.grow(1);
  const bump = (len) => { const at = (top + 15) & ~15; top = at + len; while (top > memory.buffer.byteLength) grow(); return at; };
  const [FRAME, WORDS, TEXT] = [bump(400), bump(400), bump(2000)];
  let [len, heading, pitch, unix, x, y, mode, speed, loaded, lat0, lon0, clock] = [0, 0.6, 0, 0, 0, 0, 0, 0, new Set(), 0, 0, 0];
  const say = (s) => { const b = new TextEncoder().encode(s); new Uint8Array(memory.buffer).set(b, TEXT); len = b.length; };
  const ints = (list) => { new Int32Array(memory.buffer).set(list, WORDS >> 2); return WORDS; };
  const [DY, DX] = [0.009, 0.0104];
  const cell = () => [Math.floor((lon0 + x / 96_000) / DX), Math.floor((lat0 + y / 111_000) / DY)];
  const box = (cx, cy) => [(cx * DX - lon0) * 96_000, (cy * DY - lat0) * 111_000, ((cx + 1) * DX - lon0) * 96_000, ((cy + 1) * DY - lat0) * 111_000];
  // One triangle: 36 bytes a vertex in a cell, 28 in a model.
  const triangle = (bytes) => { const at = bump(bytes + 12); new Float32Array(memory.buffer, at, bytes / 4).fill(0.5); new Uint32Array(memory.buffer, at + bytes, 3).set([0, 1, 2]); return ints([at, bytes, at + bytes, 3]); };
  const wasm = {
    memory, abi: () => 1, alloc: (n) => { const at = bump(n); grow(); return at; }, release: () => { log.freed++; }, message_ptr: () => TEXT, message_len: () => len,
    open: (lat, lon, h, t) => { [lat0, lon0, unix] = [lat, lon, t]; if (Number.isFinite(h)) heading = (h * Math.PI) / 180; log.opened++; return 0; },
    set_time: (t) => { unix = t; clock = 0; log.times.push(t); },
    wanted: () => { const [cx, cy] = cell(); const list = []; for (const [i, j] of [[0, 0], [1, 0], [0, 1], [-1, 0], [0, -1]]) if (!loaded.has(`${cx + i},${cy + j}`)) list.push(cx + i, cy + j); return ints([list.length / 2, ...list]); },
    to_drop: () => { const [cx, cy] = cell(); const far = [...loaded].map((k) => k.split(",").map(Number)).filter(([a, b]) => Math.abs(a - cx) > 2 || Math.abs(b - cy) > 2); return ints([far.length, ...far.flat()]); },
    request: (cx, cy) => { const r = (v) => Math.round(v * 1e5) / 1e5; new Float64Array(memory.buffer).set([r((cy + 0.5) * DY), r((cx + 0.5) * DX), 560, cx * DX, cy * DY, (cx + 1) * DX, (cy + 1) * DY, ...box(cx, cy)], WORDS >> 3); return WORDS; },
    cell_add: (cx, cy, s, sn, t, tn) => {
      if (log.fail-- > 0) { say("bad cell"); return 1; }
      const u8 = new Uint8Array(memory.buffer);
      log.added.push({ key: `${cx},${cy}`, scene: sn, terrain: tn, ends: [u8[s], u8[s + sn - 1], tn ? u8[t + tn - 1] : 0] });
      loaded.add(`${cx},${cy}`);
      return 0;
    },
    mesh: () => triangle(108), mesh_done: () => {}, cell_remove: (cx, cy) => { log.removed.push(`${cx},${cy}`); loaded.delete(`${cx},${cy}`); }, model: () => triangle(84),
    step: (dt, buttons, ahead, side, yaw, look, up) => {
      if (window.fakeTrap) throw new WebAssembly.RuntimeError("unreachable");
      if (buttons || ahead || side || yaw || look || up) log.steps.push([buttons, ahead, side, yaw, look, up]);
      clock += dt;
      if (window.fakeJump) { x += window.fakeJump; window.fakeJump = 0; }
      if (!loaded.size) return;
      heading += yaw; pitch += look; speed = ahead * (buttons & 1 ? 5 : 1.5); if (window.fakeMode !== undefined) mode = window.fakeMode;
      x += Math.sin(heading) * speed * dt; y += Math.cos(heading) * speed * dt;
    },
    frame: (aspect) => {
      if (Math.random() < 0.05) grow();
      const [sh, ch, sp, cp] = [Math.sin(heading), Math.cos(heading), Math.sin(pitch), Math.cos(pitch)];
      const u = new Float32Array(memory.buffer, FRAME, 80);
      u.fill(0);
      [u[3], u[7], u[11]] = [sh * cp, ch * cp, sp];
      [u[56], u[57], u[39]] = [x, y, mode];
      u[79] = aspect; u[78] = pitch; u[77] = heading;
      return FRAME;
    },
    movers: () => { const at = WORDS + 200; new Uint32Array(memory.buffer).set([FRAME, 2], at >> 2); return at; },
    stars: () => { const at = bump(40); const w = WORDS + 240; new Uint32Array(memory.buffer).set([at, 2], w >> 2); return w; },
    status: () => grow() && say(JSON.stringify({ placed: loaded.size > 0, mode: ["walk", "drive", "fly"][mode], speed, heading, lat: lat0 + y / 111_000, lon: lon0 + x / 96_000, z: 150, cells: loaded.size, heightsKnown: 322, buildings: 721, nearCar: Boolean(window.fakeCar), sunAltitude: window.fakeSun ?? 30, unix: Math.round(unix + clock) })),
  };
  const createLook = (gl) => {
    log.looks++;
    const shader = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
    const p = gl.createProgram();
    gl.attachShader(p, shader(gl.VERTEX_SHADER, "#version 300 es\nout vec2 q;void main(){q=vec2((gl_VertexID<<1)&2,gl_VertexID&2)*2.-1.;gl_Position=vec4(q,0,1);}"));
    // A bright sky and pale ground: the hardest background for the panels to be read on.
    gl.attachShader(p, shader(gl.FRAGMENT_SHADER, "#version 300 es\nprecision highp float;in vec2 q;uniform vec3 v;out vec4 o;void main(){float y=q.y+v.x*2.;float d=1./max(.02,-y);vec2 g=vec2(q.x*d*v.z+v.y*4.,d);float l=step(.94,fract(g.x))+step(.94,fract(g.y));o=y>0.?mix(vec4(.93,.95,.97,1),vec4(.45,.66,.9,1),min(1.,y)):vec4(vec3(.74,.72,.68)-.12*l*exp(-d*.1),1);}"));
    gl.linkProgram(p);
    const at = gl.getUniformLocation(p, "v");
    return {
      setModels: (m) => { log.models = m.length; if (m.some((q) => q.vertices.length !== 84)) log.bad++; }, setStars: (s) => { log.stars = s.length; },
      addCell: (key, m) => { if (m.vertices.length !== 108 || m.indices.length !== 3 || m.indices[2] !== 2 || m.box.length !== 4) log.bad++; log.cells.set(key, true); },
      setAerial: (key, picture) => { if (!log.cells.has(key)) log.bad++; log.photos.push([key, picture.width]); }, removeCell: (key) => log.cells.delete(key),
      draw: (s) => {
        if (s.u.length !== 80 || !(s.u[79] > 0) || s.movers.length !== s.moverCount * 32) log.bad++;
        log.weather = s.weather;
        gl.viewport(0, 0, s.width, s.height); gl.useProgram(p); gl.uniform3f(at, s.u[78], s.u[77], s.width / s.height); gl.drawArrays(gl.TRIANGLES, 0, 3);
      },
      stats: () => ({ drawCalls: 1, triangles: 1, textureBytes: 0, bufferBytes: 0 }), dispose() { log.disposed = (log.disposed ?? 0) + 1; },
    };
  };
  return { wasm, createLook, log };
}

let browser;
let site;
/** A page with its own store, the site's replies faked at the network edge, and every policy break or script error recorded. */
async function visit({ realLook = false, size = { width: 1280, height: 720 }, search = "?lat=30.2672&lon=-97.7431", answer = null, sky = true, context = {}, before = null, share = null, wait = true } = {}) {
  const ctx = share ?? await browser.newContext({ viewport: size, ...context });
  const page = await ctx.newPage();
  const seen = [];
  const trouble = [];
  page.on("pageerror", (e) => trouble.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) trouble.push(m.text()); });
  const items = JSON.stringify({ data: { years: [{ year: 2022, items: [{ id: "old", date: "2022-06-08" }] }, { year: 2024, items: [{ id: "tx_new", date: "2024-08-21" }] }] } });
  await page.route((url) => url.pathname.startsWith("/api/") || url.hostname.endsWith("microsoft.com") || url.hostname === "elevation.nationalmap.gov" || url.pathname.endsWith("/test.html"), async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/test.html")) {
      const html = (await readFile(join(root, "../map/public/drop/index.html"), "utf8")).replace(/import \{ start \}[\s\S]*?start\(\);/, `import { start } from "./main.js"; const f = (${fakes})(); window.log = f.log; window.page = await start(${realLook ? "{ wasm: f.wasm }" : "f"});`);
      return route.fulfill({ status: 200, contentType: "text/html", headers: { "content-security-policy": POLICY }, body: html });
    }
    // USGS says no here, so that these tests see the site's own route; the net tests cover the direct way.
    if (url.hostname === "elevation.nationalmap.gov") return route.fulfill({ status: 404, headers: { "access-control-allow-origin": "*" }, body: "" }).catch(() => {});
    seen.push(url.pathname + url.search);
    const own = answer?.(url, seen);
    if (own) return route.fulfill(own).catch(() => {});
    const json = (body) => route.fulfill({ status: 200, contentType: "application/json", body }).catch(() => {});
    if (url.pathname === "/api/world/scene") return json(scene);
    if (url.pathname === "/api/world/terrain") return json(terrain);
    if (url.pathname === "/api/terrain") return json(items);
    if (url.pathname === "/api/weather") return sky ? json(JSON.stringify({ source: "open-meteo", data: { points: [{ time: "2026-12-23T08:00:00.000Z", tempC: 15.3, precipMm: 0, weatherCode: 1, cloudCoverPct: 46, windMs: 4.9 }] } })) : route.fulfill({ status: 400, body: "{}" });
    return route.fulfill({ status: 200, contentType: "image/jpeg", headers: { "access-control-allow-origin": "*" }, body: photo }).catch(() => {});
  });
  if (before) await page.addInitScript(before);
  await page.goto(`http://127.0.0.1:${site.port}/drop/test.html${search}`);
  if (wait) await page.waitForFunction(() => window.page?.stats().arrived, null, { timeout: 15_000 }).catch(async (e) => { throw new Error(`never arrived: ${trouble.join(" | ")} | ${await page.locator("#arrival").innerText()}`, { cause: e }); });
  return { page, ctx, seen, trouble, log: (f) => page.evaluate(f), close: () => ctx.close() };
}
const steps = (page) => page.evaluate(() => window.log.steps.splice(0));
const shot = (page, name) => page.screenshot({ path: join(root, "out/page", `${name}.png`) });

/** Every control on screen is big enough, inside the screen and clear of the others. */
async function tidy(page, width, height) {
  const boxes = await page.evaluate(() => [...document.querySelectorAll("button, #bar a, #stick, #credit, #now, #going, #compass")].filter((e) => e.checkVisibility({ visibilityProperty: true }) && !e.closest("#notes, #arrival")).map((e) => { const r = e.getBoundingClientRect(); return { name: e.id || e.dataset.do || e.textContent.trim(), button: e.matches("button, a"), x: r.x, y: r.y, w: r.width, h: r.height }; }));
  for (const b of boxes) {
    if (b.button) assert.ok(b.w >= 44 && b.h >= 44, `${b.name} is ${b.w} x ${b.h}`);
    assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.w <= width && b.y + b.h <= height, `${b.name} leaves the screen`);
    for (const c of boxes) if (b !== c) assert.ok(b.x + b.w <= c.x || c.x + c.w <= b.x || b.y + b.h <= c.y || c.y + c.h <= b.y, `${b.name} covers ${c.name}`);
  }
}

test("page", "arrives, streams the neighbours, hands over exact bytes and survives memory growth", async () => {
  const v = await visit();
  await v.page.waitForFunction(() => window.log.photos.length >= 5 && window.page.stats().cells === 5, null, { timeout: 20_000 });
  const got = await v.log(() => ({ added: window.log.added, bad: window.log.bad, photos: window.log.photos, freed: window.log.freed, stars: window.log.stars, models: window.log.models, weather: window.log.weather }));
  assert.equal(got.bad, 0);
  assert.deepEqual([got.stars, got.models, got.freed], [10, 5, 10]);
  for (const a of got.added) assert.deepEqual([a.scene, a.terrain, a.ends], [scene.length, terrain.length, [scene[0], scene.at(-1), terrain.at(-1)]]);
  assert.equal(new Set(got.added.map((a) => a.key)).size, 5);
  assert.deepEqual(got.photos[0], [got.added[0].key, 2048], "the cell underfoot first, and sharp");
  assert.ok(got.photos.slice(1).every((p) => p[1] === 1024));
  assert.ok(v.seen.some((u) => u.includes("item=tx_new")) && !v.seen.some((u) => u.includes("item=old")), "newest photo");
  assert.deepEqual([got.weather.cloud, got.weather.wind], [0.46, 4.9]);
  assert.match(await v.page.locator("#sky").textContent(), /Partly cloudy, 60/);
  assert.deepEqual(v.trouble, []);
  await v.page.keyboard.press("KeyI");
  const info = await v.page.locator("#info").innerText();
  for (const words of ["2026-12-23", "Taken 2024-08-21", "322 of the 721", "Open-Meteo", "ESA Hipparcos", "Invented"]) assert.ok(info.includes(words), words);
  await shot(v.page, "desktop-info");
  await v.close();
});
test("page", "second visit opens from the cache, and the store holds 60 cells at most", async () => {
  const v = await visit();
  await v.page.waitForFunction(() => window.page.stats().cells === 5);
  const again = await visit({ share: v.ctx });
  await again.page.waitForFunction(() => window.page.stats().cells === 5);
  assert.deepEqual(again.seen.filter((u) => u.startsWith("/api/world/")), []);
  const kept = await again.page.evaluate(async () => {
    const { browserCache } = await import("./net.js");
    const store = browserCache({ name: "cap-test", cap: 60 });
    for (let i = 0; i < 64; i++) await store.put({ key: `k${i}`, at: 1000 + i, scene: new ArrayBuffer(8) });
    await store.put({ key: "k10", at: 5000, scene: new ArrayBuffer(8) });
    return [await store.count(), Boolean(await store.get("k3")), Boolean(await store.get("k4")), (await store.get("k10")).at];
  });
  assert.deepEqual(kept, [60, false, true, 5000]);
  await v.close();
});
test("page", "keys", async () => {
  const v = await visit();
  const { page } = v;
  const hold = async (...keys) => { await steps(page); for (const k of keys) await page.keyboard.down(k); await page.waitForTimeout(150); const s = await steps(page); for (const k of keys) await page.keyboard.up(k); await page.waitForTimeout(80); return s.at(-1); };
  assert.deepEqual((await hold("KeyW", "KeyD")).slice(0, 3), [0, 1, 1]);
  assert.deepEqual((await hold("ArrowDown", "Shift")).slice(0, 2), [1, -1]);
  assert.deepEqual((await hold("Space")).filter((_, i) => i === 0 || i === 5), [6, 1]);
  assert.ok((await hold("ArrowRight"))[3] > 0, "right arrow turns right on foot");
  await page.evaluate(() => { window.fakeMode = 1; });
  await page.waitForTimeout(300);
  assert.deepEqual((await hold("ArrowRight")).slice(2, 4), [1, 0], "and steers in a car");
  assert.equal(await page.locator("#mode").textContent(), "Driving");
  await steps(page);
  for (const [key, bit] of [["KeyE", 8], ["KeyC", 16], ["KeyF", 32]]) {
    await page.keyboard.press(key, { delay: 120 });
    await page.waitForTimeout(60);
    assert.deepEqual((await steps(page)).map((s) => s[0]), [bit], `${key} counts once however long it is held`);
  }
  await page.keyboard.press("KeyH");
  assert.ok(await page.locator("#help").isVisible());
  await shot(page, "desktop-keys");
  await page.keyboard.press("Escape");
  assert.ok(!(await page.locator("#help").isVisible()));
  // A lost window must not leave a key held down.
  await page.keyboard.down("KeyW");
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await page.waitForTimeout(80);
  await steps(page);
  await page.waitForTimeout(80);
  assert.deepEqual(await steps(page), []);
  await v.close();
});
test("page", "mouse: a drag looks, up is up", async () => {
  const v = await visit();
  await v.page.mouse.move(600, 300);
  await v.page.mouse.down();
  await steps(v.page);
  await v.page.mouse.move(700, 250, { steps: 4 });
  await v.page.waitForTimeout(150);
  const s = await steps(v.page);
  const sum = (i) => s.reduce((t, r) => t + r[i], 0);
  assert.ok(Math.abs(sum(3) - 100 * 0.0022 * 1.6) < 1e-6, `yaw ${sum(3)}`);
  assert.ok(Math.abs(sum(4) - 50 * 0.0022 * 1.6) < 1e-6, `pitch ${sum(4)}`);
  await v.page.mouse.up();
  await v.close();
});
test("page", "gamepad", async () => {
  const v = await visit({ before: () => {
    const pad = { connected: true, mapping: "standard", axes: [0, -1, 0.05, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) };
    window.pad = pad;
    Object.defineProperty(navigator, "getGamepads", { value: () => [null, pad] });
  } });
  await v.page.waitForTimeout(150);
  assert.deepEqual((await steps(v.page)).at(-1), [0, 1, 0, 0, 0, 0]);
  await v.page.evaluate(() => { window.pad.axes[1] = 0; window.pad.buttons[2].pressed = true; });
  await v.page.waitForTimeout(200);
  assert.equal((await steps(v.page)).filter((s) => s[0] === 8).length, 1);
  await v.close();
});
test("page", "phone: stick, look and buttons together; targets are at least 44 px and none overlap", async () => {
  const v = await visit({ size: { width: 390, height: 844 }, context: { hasTouch: true, isMobile: true, deviceScaleFactor: 2 } });
  const { page } = v;
  await page.waitForTimeout(1100);
  await shot(page, "phone-arrived");
  const cdp = await v.ctx.newCDPSession(page);
  const touch = (type, points) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  const box = await page.locator("#stick").boundingBox();
  const [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2];
  await touch("touchStart", [[cx, cy - 50]]);
  await touch("touchStart", [[cx, cy - 50], [300, 330]]);
  await steps(page);
  await touch("touchMove", [[cx, cy - 56], [340, 330]]);
  await page.waitForTimeout(150);
  const s = await steps(page);
  assert.ok(s.at(-1)[1] > 0.95 && Math.abs(s.at(-1)[2]) < 0.02, `stick ${s.at(-1)}`);
  assert.ok(s.reduce((t, r) => t + r[3], 0) > 0.15, "the other finger turns");
  await touch("touchEnd", []);
  await page.waitForTimeout(80);
  await steps(page);
  await page.locator('[data-do="action"]').tap();
  await page.waitForTimeout(80);
  assert.deepEqual((await steps(page)).map((r) => r[0]), [8]);
  await page.locator('[data-do="run"]').tap();
  assert.equal(await page.locator('[data-do="run"]').getAttribute("aria-pressed"), "true");
  await page.evaluate(() => { window.fakeMode = 2; });
  await page.waitForTimeout(350);
  assert.equal(await page.locator('[data-do="hold"]').textContent(), "Up");
  assert.ok(await page.locator('[data-do="sink"]').isVisible());
  await tidy(page, 390, 844);
  await shot(page, "phone-fly");
  await page.setViewportSize({ width: 844, height: 390 });
  await page.waitForTimeout(300);
  await tidy(page, 844, 390);
  await shot(page, "phone-landscape");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator("#info-button").tap();
  await shot(page, "phone-info");
  assert.deepEqual(v.trouble, []);
  await v.close();
});
test("page", "names, focus and contrast", async () => {
  const v = await visit();
  const { page } = v;
  await page.locator("#info-button").click();
  assert.equal(await page.locator("#info-button").getAttribute("aria-expanded"), "true");
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute("aria-label")), "Close what is real");
  assert.ok(await page.getByRole("dialog", { name: "What is real" }).isVisible());
  await page.keyboard.press("Enter");
  assert.equal(await page.evaluate(() => document.activeElement.id), "info-button", "focus goes back to the button");
  await page.locator("#time-button").click();
  assert.ok(await page.getByRole("slider", { name: /Hour by the sun/ }).isVisible());
  for (const [role, name] of [["button", "Time"], ["button", "What is real"], ["button", "Controls"], ["link", "Map"], ["link", "OpenStreetMap contributors"], ["img", /Compass: facing north-east/], ["application", /Street view/]]) assert.ok(await page.getByRole(role, { name }).first().isVisible(), `${role} ${name}`);
  const nameless = await page.evaluate(() => [...document.querySelectorAll("button:not([hidden]), a, input")].filter((e) => !(e.getAttribute("aria-label") || e.textContent.trim() || e.labels?.length)).map((e) => e.outerHTML));
  assert.deepEqual(nameless, []);
  // Text on every panel, with pure white behind the panel.
  const poor = await page.evaluate(() => {
    const parse = (c) => { const n = c.match(/[\d.]+/g).map(Number); return [n[0], n[1], n[2], n[3] ?? 1]; };
    const lum = (c) => c.slice(0, 3).map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
    const found = [];
    for (const e of document.querySelectorAll("#bar *, #now *, #going *, #credit *, #time *, #info *, #help *, #hint *")) {
      if (![...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) || e.matches(":disabled")) continue;
      let back = [255, 255, 255];
      const line = [];
      for (let p = e; p && p !== document.body; p = p.parentElement) line.unshift(parse(getComputedStyle(p).backgroundColor));
      for (const [r, g, b, a] of line) back = back.map((v, i) => v * (1 - a) + [r, g, b][i] * a);
      const [x, y] = [lum(parse(getComputedStyle(e).color)), lum(back)].sort((p, q) => q - p);
      const ratio = (x + 0.05) / (y + 0.05);
      if (ratio < 4.5) found.push(`${e.id || e.className || e.tagName} ${ratio.toFixed(2)}`);
    }
    return found;
  });
  assert.deepEqual(poor, []);
  await v.close();
});
test("page", "time of day is live, marked once changed, and can go back", async () => {
  const v = await visit({ before: () => { window.fakeSun = -30; } });
  const { page } = v;
  await until(async () => /night here now/.test(await page.locator("#hint").innerText()), "the night hint");
  await shot(page, "desktop-landing");
  await page.waitForTimeout(1200);
  await shot(page, "desktop-arrived");
  await page.keyboard.press("KeyT");
  await page.locator("#hour").fill("18.5");
  await page.waitForTimeout(300);
  const chosen = await v.log(() => window.log.times.at(-1));
  assert.ok(Math.abs(sunHour(chosen, -97.7431) - 18.5) < 0.01);
  assert.equal(await page.locator("#clock-note").textContent(), "changed by you");
  assert.match(await page.locator("#clock").textContent(), /^18:3/);
  assert.ok(await page.evaluate(() => document.querySelector("#hint").classList.contains("gone")), "'It is night here now' does not outlive the change");
  await shot(page, "desktop-time");
  await page.locator("#live-button").click();
  assert.ok(Math.abs((await v.log(() => window.log.times.at(-1))) - Date.now() / 1000) < 5);
  assert.equal(await page.locator("#clock-note").textContent(), "sun time");
  await v.close();
});
test("page", "streets that fail: plain words, a retry that works, a way back", async () => {
  let up = false;
  const v = await visit({ wait: false, answer: (url) => (url.pathname === "/api/world/scene" && !up ? { status: 400, contentType: "application/json", body: '{"error":"A scene is unavailable at this location."}' } : null) });
  const { page } = v;
  await page.locator("#retry").waitFor({ state: "visible" });
  assert.equal(await page.locator("#arrival-message").textContent(), "The streets here did not load. A scene is unavailable at this location.");
  assert.equal(await page.locator('#step-heights[data-state="busy"], #step-streets[data-state="busy"]').count(), 0, "nothing stopped still claims to be working");
  assert.match(await page.locator("#arrival [data-back]").getAttribute("href"), /^\/\?lat=30\.26720&lon=-97\.74310&h=2500/);
  assert.ok(await page.getByRole("link", { name: "OpenStreetMap contributors" }).isVisible());
  await shot(page, "desktop-failed");
  up = true;
  await page.locator("#retry").click();
  await page.waitForFunction(() => window.page.stats().arrived);
  await v.close();
});
test("page", "heights that fail at the start are never guessed: retry, or flat by choice", async () => {
  const v = await visit({ wait: false, answer: (url) => (url.pathname === "/api/world/terrain" ? { status: 400, body: "{}" } : null) });
  const { page } = v;
  await page.locator("#flat").waitFor({ state: "visible" });
  assert.equal(await v.log(() => window.log.added.length), 0);
  await page.locator("#flat").click();
  await page.waitForFunction(() => window.page?.stats().cells === 5);
  assert.ok((await v.log(() => window.log.added)).every((a) => a.terrain === 0));
  assert.match(await page.locator("#notice").innerText(), /ground is flat/);
  await v.close();
});
test("page", "a reply the engine cannot read is not served from the cache again", async () => {
  const v = await visit({ wait: false, before: () => { window.fakeFail = 1; } });
  await v.page.locator("#retry").waitFor({ state: "visible" });
  assert.equal(await v.page.locator("#arrival-message").textContent(), "This place could not be built. bad cell");
  await v.page.waitForTimeout(200);
  await v.page.locator("#retry").click();
  await v.page.waitForFunction(() => window.page.stats().arrived);
  const [first] = v.seen.filter((u) => u.startsWith("/api/world/scene"));
  assert.equal(v.seen.filter((u) => u === first).length, 2);
  await v.close();
});
test("page", "an engine that stops says so, before and after landing", async () => {
  for (const landed of [false, true]) {
    const v = await visit({ wait: landed, answer: landed ? null : (url) => (url.pathname === "/api/world/scene" ? { status: 503, headers: { "retry-after": "30" }, body: "{}" } : null) });
    if (!landed) await v.page.waitForFunction(() => window.page?.stats().frames > 0);
    await v.page.evaluate(() => { window.fakeTrap = true; });
    await v.page.getByRole("button", { name: landed ? "Reload" : "Try again" }).waitFor({ state: "visible", timeout: 3000 });
    assert.match(await v.page.locator(landed ? "#hint" : "#arrival-message").innerText(), /The city engine stopped/);
    const frames = await v.log(() => window.page.stats().frames);
    await v.page.waitForTimeout(150);
    assert.equal(await v.log(() => window.page.stats().frames), frames);
    await v.close();
  }
});
test("page", "replies that were loaded when the engine stopped are not read back", async () => {
  const v = await visit();
  await v.page.waitForFunction(() => window.page.stats().cells === 5);
  await v.page.evaluate(() => { window.fakeTrap = true; });
  await v.page.getByRole("button", { name: "Reload" }).waitFor({ state: "visible", timeout: 3000 });
  await v.page.waitForTimeout(200);
  const again = await visit({ share: v.ctx });
  await again.page.waitForFunction(() => window.page.stats().cells === 5);
  assert.equal(again.seen.filter((u) => u.startsWith("/api/world/scene")).length, 5);
  await v.close();
});
test("page", "a place with more than the source sends at once says so", async () => {
  const cut = scene.toString().replace("Building coverage is partial.", "The scene hit a feature or vertex limit. Some mapped ways are omitted.");
  assert.notEqual(cut, scene.toString());
  const v = await visit({ answer: (url) => (url.pathname === "/api/world/scene" ? { status: 200, contentType: "application/json", body: cut } : null) });
  assert.match(await v.page.locator("#notice").innerText(), /more buildings or streets than the source sends/);
  await v.page.keyboard.press("KeyI");
  assert.match(await v.page.locator("#info").innerText(), /at most 1,200 buildings and 800 streets/);
  await v.close();
});
test("page", "open water beside the street is flat ground, and told", async () => {
  const none = gone.replace('"x"', '"USGS 3DEP did not return bare-earth elevation samples for this area."');
  const first = [];
  const v = await visit({ answer: (url) => { if (url.pathname !== "/api/world/terrain") return null; if (!first.length) first.push(url.search); return url.search === first[0] ? null : { status: 200, contentType: "application/json", body: none }; } });
  await v.page.waitForFunction(() => window.page.stats().cells === 5);
  const added = await v.log(() => window.log.added.map((a) => a.terrain));
  assert.equal(added[0], terrain.length);
  assert.ok(added.slice(1).every((n) => n > 0 && n < 400), `${added}`);
  await v.page.keyboard.press("KeyI");
  assert.match(await v.page.locator("#info").innerText(), /open water, the ground is drawn flat/);
  assert.deepEqual(v.trouble, []);
  await v.close();
});
test("page", "keys pressed while waiting do nothing on landing", async () => {
  let n = 0;
  const v = await visit({ wait: false, answer: (url) => (url.pathname === "/api/world/scene" && n++ < 1 ? { status: 503, headers: { "retry-after": "1" }, body: "{}" } : null) });
  await v.page.waitForFunction(() => /Trying again/.test(document.querySelector("#step-streets").innerText));
  for (const k of ["KeyF", "KeyE", "KeyC"]) await v.page.keyboard.press(k);
  await v.page.waitForFunction(() => window.page?.stats().arrived, null, { timeout: 9000 });
  await v.page.waitForTimeout(150);
  assert.deepEqual(await steps(v.page), []);
  await v.close();
});
test("page", "a hidden tab stands still and takes the live time again when shown", async () => {
  const v = await visit();
  const hide = (on) => v.page.evaluate((h) => { Object.defineProperty(document, "hidden", { value: h, configurable: true }); document.dispatchEvent(new Event("visibilitychange")); return [window.page.stats().frames, window.log.times.length]; }, on);
  const [frames, times] = await hide(true);
  await v.page.waitForTimeout(200);
  assert.deepEqual(await hide(false), [frames, times + 1]);
  await v.page.waitForFunction((f) => window.page.stats().frames > f + 2, frames);
  await v.close();
});
test("page", "a held button that goes away is let go", async () => {
  const v = await visit({ size: { width: 390, height: 844 }, context: { hasTouch: true, isMobile: true } });
  const { page } = v;
  const mode = async (m) => { await page.evaluate((x) => { window.fakeMode = x; }, m); await page.waitForTimeout(350); };
  await mode(2);
  const cdp = await v.ctx.newCDPSession(page);
  const b = await page.locator('[data-do="sink"]').boundingBox();
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: b.x + 20, y: b.y + 20 }] });
  await page.waitForTimeout(100);
  assert.equal((await steps(page)).at(-1)[5], -1);
  await mode(0);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await mode(2);
  await steps(page);
  await page.waitForTimeout(100);
  assert.deepEqual(await steps(page), []);
  await v.close();
});
test("page", "dates and heights are told as they are: a span when they differ, floors named", async () => {
  let n = 0;
  const items = (id, date) => ({ status: 200, contentType: "application/json", body: JSON.stringify({ data: { years: [{ year: 2024, items: [{ id, date }] }] } }) });
  const v = await visit({ answer: (url) => (url.pathname === "/api/terrain" ? items(`i${n}`, n++ ? "2024-08-21" : "2024-07-02") : url.pathname === "/api/world/terrain" ? { status: 200, contentType: "application/json", body: terrain.toString().replace('"status":"ready"', '"status":"partial"') } : null), search: "?lat=30.2500&lon=-97.7500" });
  await v.page.waitForFunction(() => window.log.photos.length >= 5, null, { timeout: 20_000 });
  await v.page.keyboard.press("KeyI");
  const info = await v.page.locator("#info").innerText();
  assert.match(info, /Map data dated 2026-12-22 to 2026-12-23\./);
  assert.match(info, /Taken 2024-07-02 to 2024-08-21\./);
  assert.match(info, /as metres or as a number of floors, for 322 of the 721/);
  assert.match(info, /Some heights are missing/);
  await v.close();
});
test("page", "outside the US it says what is missing", async () => {
  const bare = JSON.stringify({ data: { schema: "arxiviq.scene/2", roads: [], buildings: [], notes: [] } });
  const v = await visit({ search: "?lat=51.5&lon=-0.1", answer: (url) => (url.pathname === "/api/world/terrain" ? { status: 200, body: gone } : url.pathname === "/api/world/scene" ? { status: 200, body: bare } : url.search.includes("op=naip") ? { status: 200, body: '{"data":{"years":[]}}' } : null) });
  assert.match(await v.page.locator("#notice").innerText(), /ground heights and buildings are missing here/);
  await v.page.waitForTimeout(400);
  await v.page.keyboard.press("KeyI");
  const info = await v.page.locator("#info").innerText();
  assert.match(info, /heights cover the contiguous US only/);
  assert.match(info, /No photo: There is no USDA aerial photo/);
  assert.ok(!info.includes("USGS 3DEP"), "no credit for what is not there");
  await v.close();
});
test("page", "photos: gaps at a sheet's edge are left clear, not failed", async () => {
  const v = await visit({ answer: (url) => (url.hostname.endsWith("microsoft.com") && /\/17\/\d+\/53964@/.test(url.pathname) ? { status: 424, headers: { "access-control-allow-origin": "*" }, body: "{}" } : null) });
  await v.page.waitForFunction(() => window.log.photos.length >= 1, null, { timeout: 15_000 });
  const row = v.seen.filter((u) => /\/17\/\d+\/53964@/.test(u));
  assert.equal(row.length, new Set(row).size, "a missing tile is asked for once");
  assert.ok(v.seen.filter((u) => u.includes("op=naip")).length <= 12);
  await v.close();
});
test("page", "a lost graphics context comes back with every cell", async () => {
  const v = await visit();
  const { page } = v;
  await page.waitForFunction(() => window.page.stats().cells === 5 && window.log.photos.length >= 5, null, { timeout: 20_000 });
  await page.evaluate(() => { const gl = document.querySelector("#view").getContext("webgl2"); window.ext = gl.getExtension("WEBGL_lose_context"); window.log.cells.clear(); window.log.photos.length = 0; window.ext.loseContext(); });
  await page.waitForTimeout(200);
  assert.match(await page.locator("#notice").innerText(), /Bringing it back/);
  const stood = await v.log(() => window.page.stats().frames);
  await page.waitForTimeout(150);
  assert.equal(await v.log(() => window.page.stats().frames), stood);
  await page.evaluate(() => window.ext.restoreContext());
  await page.waitForFunction(() => window.log.looks === 2 && window.log.cells.size === 5 && window.log.photos.length >= 5, null, { timeout: 15_000 });
  assert.equal(await v.log(() => window.log.bad), 0);
  assert.equal(await v.log(() => window.log.disposed), 1, "the old renderer does not come back beside the new one");
  assert.equal(await v.log(() => window.log.removed.length), 5, "never more cells in the engine than on the ground");
  assert.deepEqual(v.trouble, []);
  await v.close();
});
test("page", "buildings that failed are asked for again and the cell is swapped", async () => {
  const poor = scene.toString().replace("Building coverage is partial.", "Building footprints are unavailable for this scene; the road network is retained.");
  let n = 0;
  const v = await visit({ answer: (url) => (url.pathname === "/api/world/scene" && n++ < 1 ? { status: 200, body: poor } : null) });
  await v.page.waitForFunction(() => window.page.stats().cells === 5);
  assert.match(await v.page.locator("#notice").innerText(), /outlines have not loaded yet/);
  const key = await v.log(() => window.log.added[0].key);
  await v.page.waitForFunction((k) => window.log.added.filter((a) => a.key === k).length === 2, key, { timeout: 25_000 });
  await v.page.waitForFunction((k) => window.log.photos.filter((p) => p[0] === k).length === 2, key);
  assert.deepEqual(await v.log(() => [window.log.removed, window.log.bad]), [[key], 0]);
  assert.ok(!(await v.page.locator("#notice").isVisible()));
  await v.close();
});
test("page", "far cells are dropped, the address and the way back follow the walk", async () => {
  const v = await visit();
  await v.page.waitForFunction(() => window.page.stats().cells === 5);
  const first = await v.log(() => [...window.log.cells.keys()]);
  await v.page.evaluate(() => { window.fakeJump = 5000; });
  await v.page.waitForFunction(() => window.log.removed.length === 5 && window.page.stats().cells === 5, null, { timeout: 9000 });
  assert.deepEqual((await v.log(() => window.log.removed)).sort(), first.sort());
  assert.ok(!(await v.log(() => [...window.log.cells.keys()])).some((k) => first.includes(k)));
  await v.page.waitForFunction(() => new URL(location.href).searchParams.get("heading") === "34", null, { timeout: 9000 });
  assert.match(await v.page.locator("#bar .back").getAttribute("href"), /^\/\?lat=30\.267\d+&lon=-97\.69\d+&h=2500&hd=34&p=-55$/);
  await v.close();
});
test("page", "a long fast flight: requests are dropped on the way, and engine and renderer end with the same cells", async () => {
  const slow = { n: 0 };
  const v = await visit({ answer: (url) => (url.pathname === "/api/world/scene" && slow.n++ % 5 === 4 ? { status: 502, body: "{}" } : null) });
  for (let i = 0; i < 30; i++) { await v.page.evaluate((m) => { window.fakeJump = m; }, i % 7 === 6 ? -3000 : 900); await v.page.waitForTimeout(140); }
  await v.page.waitForFunction(() => window.page.stats().cells === window.log.cells.size && window.page.status().cells === window.log.cells.size && window.log.cells.size >= 5, null, { timeout: 25_000 });
  const got = await v.log(() => ({ bad: window.log.bad, cells: window.log.cells.size, balance: window.log.added.length - window.log.removed.length }));
  assert.deepEqual([got.bad, got.balance], [0, got.cells]);
  assert.ok(got.cells <= 25);
  assert.deepEqual(v.trouble, []);
  await v.close();
});
test("page", "the real index.html starts by itself in both places, and says so when the engine is missing", async () => {
  for (const path of ["/drop/index.html", "/index.html"]) {
    const page = await browser.newPage();
    const asked = [];
    await page.route(/\/api\/|\.wasm|look\.js/, (route) => {
      const { pathname } = new URL(route.request().url());
      asked.push(pathname);
      return pathname.endsWith(".js") ? route.fulfill({ contentType: "text/javascript", body: "export function createLook() {}" }) : route.fulfill({ status: 404, body: "" });
    });
    await page.goto(`http://127.0.0.1:${site.port}${path}?lat=30.2672&lon=-97.7431`);
    await page.locator("#retry").waitFor({ state: "visible" });
    assert.equal(await page.locator("#arrival-message").textContent(), "The city engine did not load (404).");
    assert.deepEqual(asked.sort(), ["drop.wasm", "look.js"].map((f) => path.replace("index.html", f)));
    await page.close();
  }
});
test("page", "files that do not arrive are told in plain words", async () => {
  for (const file of ["drop.wasm", "look.js"]) {
    const page = await browser.newPage();
    await page.route(/\/api\/|\.wasm|look\.js/, (route) => (route.request().url().endsWith(file) ? route.abort() : route.request().url().endsWith(".wasm") ? new Promise(() => {}) : route.fulfill({ contentType: "text/javascript", body: "export function createLook() {}" })));
    await page.goto(`http://127.0.0.1:${site.port}/index.html?lat=30.2672&lon=-97.7431`);
    await page.locator("#retry").waitFor({ state: "visible" });
    assert.match(await page.locator("#arrival-message").textContent(), /^The city engine did not load\. Check the connection/, file);
    await page.close();
  }
});
test("page", "the real renderer takes what main.js hands it", async () => {
  const v = await visit({ realLook: true });
  await v.page.waitForFunction(() => window.page.stats().cells === 5 && window.page.stats().textureBytes > 2048 * 2048 * 5, null, { timeout: 25_000 });
  assert.ok((await v.page.evaluate(() => window.page.stats().drawCalls)) > 0);
  assert.deepEqual(v.trouble, []);
  await v.close();
});
test("page", "no place in the address, and less motion", async () => {
  const none = await visit({ search: "", wait: false });
  await none.page.getByRole("link", { name: "Drop into Austin" }).waitFor();
  assert.deepEqual(none.seen, []);
  await none.close();
  const calm = await visit({ context: { reducedMotion: "reduce" } });
  assert.equal(await calm.page.evaluate(() => getComputedStyle(document.querySelector("#arrival")).transitionDuration), "0s");
  await calm.close();
});
test("page", "arrival tells the truth while it waits (picture)", async () => {
  let n = 0;
  const v = await visit({ wait: false, answer: (url) => (url.pathname === "/api/world/scene" && n++ < 1 ? { status: 503, headers: { "retry-after": "2" }, contentType: "application/json", body: '{"error":"busy"}' } : null) });
  await v.page.waitForFunction(() => /Trying again in 2 s \(try 2 of 5\)/.test(document.querySelector("#step-streets").innerText));
  await shot(v.page, "desktop-arrival");
  await v.page.setViewportSize({ width: 390, height: 844 });
  await shot(v.page, "phone-arrival");
  await v.page.waitForFunction(() => window.page?.stats().arrived, null, { timeout: 9000 });
  await v.close();
});

await mkdir(join(root, "out/page"), { recursive: true });
let failed = 0;
try {
  if (only !== "net") { browser = await launch(); site = await serve(); }
  for (const [name, run] of tests) {
    const began = Date.now();
    try { await run(); console.log(`ok   ${name} (${Date.now() - began} ms)`); }
    catch (error) { failed++; console.log(`FAIL ${name}\n${error.stack}`); for (const c of browser?.contexts() ?? []) await c.close(); }
  }
} finally {
  await browser?.close();
  site?.close();
}
console.log(`${tests.length - failed} passed, ${failed} failed, 0 skipped`);
process.exitCode = failed ? 1 : 0;
