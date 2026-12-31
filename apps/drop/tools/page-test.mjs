// Tests of web/net.js, input.js, main.js and index.html. The engine and the renderer are small fakes here.
//   bash tools/one.sh node tools/page-test.mjs [net|page] [part of a name]     screenshots go to out/page/
// More tests of the page are in tools/page/, one file for each piece of work: see the README there.
import assert from "node:assert/strict";
import http from "node:http";
import { mkdir, readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { launch } from "./browser.mjs";
import { POLICY, serve } from "./serve.mjs";
import { createNet, gate, loadWasm, memoryCache, NetError, readWeather, retryAfterMs, tilePlan } from "../../map/public/drop/net.js";
import { deadzone } from "../../map/public/drop/input.js";
import { atSunHour, createScaler, mapAddress, pickQuality, pieceMs, pointName, readAddress, sunHour } from "../../map/public/drop/main.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const saved = (name) => readFile(join(root, "tests-data/austin", name));
const terrain = await saved("terrain.json");
/** The saved block as the new route sends it. The old route's own reply is `oldScene`. */
const oldScene = await saved("scene.json");
const scene = (() => {
  const reply = JSON.parse(oldScene);
  const { roads, buildings, fetchedAt, notes, source } = reply.data;
  const at = (lon, lat, r) => [[[lon - r, lat - r], [lon + r, lat - r], [lon + r, lat + r], [lon - r, lat + r], [lon - r, lat - r]]];
  reply.data = { schema: "arxiviq.scene/3", cell: { cx: -9399, cy: 3363 }, bbox: [-97.7502, 30.2664, -97.7384, 30.2766], fetchedAt, source, roads, buildings,
    areas: [{ id: "osm:way:1", kind: "water", rings: at(-97.745, 30.27, 0.0005) }, { id: "osm:way:2", kind: "grass", rings: at(-97.742, 30.272, 0.0004) }],
    lines: [{ id: "osm:way:3", kind: "stream", coordinates: [[-97.745, 30.27], [-97.744, 30.273]], widthM: null }],
    trees: [[-97.7441, 30.2712, null, null, 1]], signals: [[-97.7443, 30.2714, 42]], lamps: [[-97.7442, 30.2713]], complete: true, notes };
  return Buffer.from(JSON.stringify(reply));
})();
/** Heights as `part=ground` sends them: 117 x 117 samples. */
const tiles = Buffer.from(JSON.stringify({ data: { schema: "arxiviq.terrain/1", status: "ready", verticalDatum: "mixed, near mean sea level", fetchedAt: 1_800_000_000_000, grid: { width: 117, height: 117, bbox: [-0.115, 51.49, -0.095, 51.51], elevationsM: Array.from({ length: 117 * 117 }, (_, i) => 12 + (i % 7) / 10) } } }));
/** The full street reply, as opposed to `part=ground` and to the older route, which must not be asked unless a test says so. */
const isStreets = (path) => /\/api\/world\/cell\?(?!.*part=ground)/.test(path);
const isTiles = (path) => /\/api\/world\/cell\?.*part=ground/.test(path);
const isOld = (path) => path.includes("/api/world/scene");
/** The fixed grid of INTERFACES.md. */
const cellAt = (lat, lon) => { const cy = Math.floor(lat / 0.009); return { cx: Math.floor(lon / Number((0.009 / Math.cos(((cy + 0.5) * 0.009 * Math.PI) / 180)).toFixed(4))), cy }; };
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
    const busy = isStreets(path);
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
  const inner = createNet({ api, heightsUrl: null, wait: async (ms, signal) => { signal?.throwIfAborted(); waits.push(ms); time.ms += ms; }, now: () => time.ms, random: () => 0.5, cache: memoryCache(), onProgress: (e) => events.push(e), ...more });
  // The page names each cell by its place in the grid; these tests by latitude and longitude.
  const net = { ...inner, cell: (place, signal) => inner.cell({ ...cellAt(place.lat, place.lon), ...place }, signal), drop: (places) => inner.drop(places.map((q) => ({ ...cellAt(q.lat, q.lon), ...q }))) };
  return { net, waits, time, events };
}
const normal = (path) => (isStreets(path) ? [200, scene] : isTiles(path) ? [200, tiles] : isOld(path) ? [500, "the old route was asked"] : [200, terrain]);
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
    assert.deepEqual([got.about.plain, got.about.ground, got.about.thinned, got.about.cutShort], [false, "usgs", false, false]);
    assert.deepEqual(s.seen.sort(), ["/api/world/cell?cx=-9399&cy=3363", "/api/world/terrain?lat=30.2715&lon=-97.7444&radius=560"]);
  } finally { s.close(); }
});
test("net", "429: never asks again before Retry-After, and others hold back too", async () => {
  const s = await fakeServer((path, n) => (isStreets(path) && n === 1 ? [429, '{"error":"slow down"}', { "retry-after": "12" }] : normal(path)));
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
  const s = await fakeServer((path) => (isStreets(path) ? [429, "", { "retry-after": "600" }] : normal(path)));
  try {
    const { net, time } = quick(s.api);
    await assert.rejects(net.cell(spot), (e) => e instanceof NetError && e.kind === "busy" && e.retryAfterMs === 600_000);
    const asked = s.seen.filter((p) => isStreets(p)).length;
    await assert.rejects(net.cell({ ...spot, lat: 31 }), (e) => e.kind === "busy" && e.retryAfterMs > 590_000);
    assert.equal(s.seen.filter((p) => isStreets(p)).length, asked);
    time.ms += 600_001;
    await assert.rejects(net.cell(spot));
    assert.equal(s.seen.filter((p) => isStreets(p)).length, asked + 1);
  } finally { s.close(); }
});
test("net", "Retry-After also holds back those already standing in line", async () => {
  // Two are asking and four stand in line when the refusal comes.
  const s = await fakeServer((path) => (isStreets(path) ? [429, "", { "retry-after": "30" }, 20] : normal(path)));
  try {
    const { net, waits } = quick(s.api, { attempts: 1, wait: async (ms, signal) => { waits.push(ms); await new Promise((ok, no) => signal.addEventListener("abort", () => no(signal.reason), { once: true })); } });
    const stop = new AbortController();
    const asks = [1, 2, 3, 4, 5, 6].map((i) => net.cell({ ...spot, lat: 30 + i / 100 }, stop.signal).catch((e) => e));
    await asks[0];
    await new Promise((r) => setTimeout(r, 200));
    const scenes = s.seen.filter((p) => isStreets(p)).length;
    stop.abort();
    await Promise.all(asks);
    assert.equal(scenes, 2);
    assert.equal(waits.filter((w) => w > 29_000 && w <= 30_000).length, 4);
  } finally { s.close(); }
});
test("net", "`fresh` passes the cache by and mends it", async () => {
  const s = await fakeServer((path, n) => (isStreets(path) && n === 1 ? [200, '{"data":{"schema":"arxiviq.scene/2","roads":[{'] : normal(path)));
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
test("net", "heights: a first cell across the edge of the covered window takes the worldwide heights, and is no fault", async () => {
  const edge = JSON.stringify({ data: { schema: "arxiviq.terrain/1", status: "unavailable", grid: null, notes: ["Measured terrain is available for bounded windows in the contiguous United States."] } });
  const s = await fakeServer((path) => (path.includes("/terrain") ? [200, edge] : normal(path)));
  try {
    const got = await quick(s.api).net.cell({ lat: 49.999, lon: -97, radius: 560 });
    assert.deepEqual([got.about.heights, got.about.ground], ["ready", "tiles"]);
    assert.equal(s.seen.filter((p) => p.includes("/terrain")).length, 1);
  } finally { s.close(); }
});
test("net", "502: waits grow, then a typed error with the server's words", async () => {
  const s = await fakeServer((path) => (isStreets(path) ? [502, '{"error":"OpenStreetMap could not load this scene."}'] : normal(path)));
  try {
    const { net, events } = quick(s.api);
    await assert.rejects(net.cell(spot), (e) => e.kind === "server" && e.status === 502 && e.message === "OpenStreetMap could not load this scene.");
    const waits = events.filter((e) => e.state === "wait" && e.step === "streets").map((e) => e.waitMs);
    assert.deepEqual(waits, [1500, 3000]);
    assert.deepEqual([s.seen.filter(isStreets).length, s.seen.filter(isOld).length], [3, 1], "three tries, then the old route once");
  } finally { s.close(); }
});
test("net", "502 twice then an answer", async () => {
  const s = await fakeServer((path, n) => (isStreets(path) && n < 3 ? [502, "<html>bad gateway</html>"] : normal(path)));
  try {
    const got = await quick(s.api).net.cell(spot);
    assert.deepEqual([got.scene.length, got.about.plain, s.seen.filter(isOld).length], [scene.length, false, 0]);
  } finally { s.close(); }
});
test("net", "400 is not asked twice; a broken reply is", async () => {
  const s = await fakeServer((path, n) => (path.includes("cy=111") && isStreets(path) ? [400, '{"error":"no"}'] : isStreets(path) && n === 1 ? [200, "<html>maintenance</html>"] : normal(path)));
  try {
    const { net } = quick(s.api);
    await assert.rejects(net.cell({ lat: 1, lon: 1, radius: 560 }), (e) => e.kind === "rejected" && e.status === 400);
    assert.equal(s.seen.filter((p) => isStreets(p)).length, 1);
    assert.equal((await net.cell(spot)).scene.length, scene.length);
    assert.equal(s.seen.filter(isOld).length, 0, "neither is a reason for the old route");
  } finally { s.close(); }
});
test("net", "slow: a timeout is a typed error, no connection is another", async () => {
  const s = await fakeServer(() => [200, scene, {}, 400]);
  try { await assert.rejects(quick(s.api, { timeoutMs: 40, attempts: 2 }).net.cell(spot), (e) => e.kind === "timeout"); } finally { s.close(); }
  await assert.rejects(quick("http://127.0.0.1:9", { attempts: 2 }).net.cell(spot), (e) => e.kind === "offline");
});
test("net", "at most two cells at once, also as places free up", async () => {
  const s = await fakeServer((path) => [...normal(path), {}, 25]);
  try {
    const { net } = quick(s.api);
    await Promise.all([1, 2, 3, 4, 5, 6].map((i) => net.cell({ ...spot, lat: 30 + i / 100 })));
    assert.equal(s.now.most, 2);
  } finally { s.close(); }
  // A newcomer that arrives in the very moment of a release must still queue.
  const enter = gate(1);
  let [inside, most] = [0, 0];
  const visit = async () => { const leave = await enter(); most = Math.max(most, ++inside); await null; inside--; leave(); };
  await Promise.all([visit(), visit().then(visit), visit(), Promise.resolve().then(visit)]);
  assert.equal(most, 1);
});
test("net", "cancel: stops the request, frees its place, and is no NetError", async () => {
  const s = await fakeServer((path) => (/lat=30\.2715|cy=3363/.test(path) ? [200, scene, {}, 3000] : normal(path)));
  try {
    const { net, events } = quick(s.api);
    const stops = [1, 2, 3].map(() => new AbortController());
    const asks = stops.map((c, i) => net.cell({ ...spot, lon: -97 - i }, c.signal));
    await until(() => s.now.open === 2, "two open cells");
    const began = Date.now();
    for (const c of stops) c.abort();
    for (const a of asks) await assert.rejects(a, (e) => e.name === "AbortError");
    await until(() => s.now.open === 0, "the sockets to close");
    await net.cell({ ...spot, lat: 31 });
    assert.ok(Date.now() - began < 1500);
    assert.equal(events.filter((e) => e.state === "failed").length, 0);
  } finally { s.close(); }
});
test("net", "heights: abroad they come from the worldwide source, and at home when a visit begins without USGS", async () => {
  const s = await fakeServer((path) => (path.includes("/terrain") ? [200, gone] : normal(path)));
  try {
    const abroad = await quick(s.api).net.cell({ lat: 51.5, lon: -0.1, radius: 560 });
    assert.ok(Buffer.from(abroad.terrain).equals(tiles));
    assert.deepEqual([abroad.about.heights, abroad.about.ground, abroad.about.usgsDown, abroad.terrainNote], ["ready", "tiles", false, ""]);
    assert.equal(s.seen.filter((p) => p.includes("/terrain")).length, 0);
    const { net } = quick(s.api);
    const home = await net.cell(spot);
    assert.deepEqual([home.about.heights, home.about.ground], ["ready", "tiles"]);
    assert.equal(s.seen.filter((p) => p.includes("/terrain")).length, 4);
    assert.equal(s.seen.filter(isTiles).length, 2);
    const flat = await net.cell({ ...spot, lat: 33, flat: true });
    assert.equal(flat.about.heights, "flat");
    assert.equal(s.seen.filter((p) => p.includes("/terrain")).length, 4);
  } finally { s.close(); }
});
test("net", "cache: second visit asks nothing, 7 days later it does; failed heights are asked for alone", async () => {
  let up = false;
  const s = await fakeServer((path) => ((path.includes("/terrain") || isTiles(path)) && !up ? [503, ""] : normal(path)));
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
    assert.equal(s.seen.filter(isOld).length, 0);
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
  const s = await fakeServer((path) => (isStreets(path) ? [200, poor] : normal(path)));
  try {
    const { net } = quick(s.api);
    const got = await net.cell(spot);
    assert.ok(got.about.buildingsFailed);
    await got.keep();
    await net.cell(spot);
    assert.equal(s.seen.filter((p) => isStreets(p)).length, 2);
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
/** Everything between here and USGS keeps what comes with status 200 for hours, by its address: the browser and USGS's own CDN. */
const keeping = () => {
  const kept = new Map();
  return async (url, options) => {
    if (!url.includes("/usgs")) return fetch(url, options);
    if (!kept.has(url)) { const reply = await fetch(url, options); if (!reply.ok) return reply; kept.set(url, await reply.arrayBuffer()); }
    return new Response(kept.get(url).slice(0));
  };
};
/** As it came on 2026-12-31, with status 200, `image/tiff` and `max-age=43200`. */
const refused = '{"error":{"code":400,"extendedCode":-2147024809,"message":"Invalid or missing input parameters.","details":["The requested image exceeds the size limit."]}}';
const abroad = { lat: 21.3069, lon: -157.8583, radius: 560 };
const asksOf = (s) => s.seen.filter((p) => p.startsWith("/usgs")).map((p) => { const u = new URL(p, "http://x"), again = u.searchParams.get("again"); u.searchParams.delete("again"); return { place: u.search, again }; });
test("net", "heights: an error of USGS that is kept on the way can be got past", async () => {
  // Honolulu has no second way. In the lower 48 states the site's route is asked to the last first, and here it answers 502.
  for (const at of [spot, abroad]) {
    let well = false;
    const s = await fakeServer((path) => { const now = well; if (path.startsWith("/usgs")) well = true; return path.startsWith("/usgs") ? [200, now ? tiff(at.lat, at.lon, reach, () => 7) : refused] : path.includes("/terrain") ? [502, ""] : normal(path); });
    try {
      const line = keeping();
      const got = await quick(s.api, { heightsUrl: `${s.api}/usgs`, fetch: line }).net.cell(at);
      assert.deepEqual([got.about.ground, got.about.heights, got.about.usgsDown], ["usgs", "ready", false]);
      const asks = asksOf(s);
      assert.deepEqual([asks.length, asks[0].again, asks[1].place], [2, null, asks[0].place], "the same place, under another address");
      assert.ok(asks[1].again);
      // The next visitor meets the kept error and gets past it as well.
      assert.equal((await quick(s.api, { heightsUrl: `${s.api}/usgs`, fetch: line, now: () => 1_800_000_500_000 }).net.cell(at)).about.ground, "usgs");
    } finally { s.close(); }
  }
});
test("net", "heights: where the site's route is a second way, it is asked before USGS is asked under a new address", async () => {
  // A new address is slow to answer (12 to 19 s seen), and the route never meets a kept error: it has all its askings first.
  const s = await fakeServer((path) => (path.startsWith("/usgs") ? [200, refused] : normal(path)));
  try {
    const line = (url, options) => { if (url.includes("/terrain")) s.seen.push("asked the route"); return fetch(url, options); };
    assert.equal((await quick(s.api, { heightsUrl: `${s.api}/usgs`, fetch: line }).net.cell(spot)).about.heights, "ready", "from the site's route");
    assert.deepEqual(asksOf(s).map((a) => a.again), [null, null, null]);
    assert.equal(s.seen.filter((p) => p === "asked the route").length, 1);
  } finally { s.close(); }
});
test("net", "heights: without a second way USGS is asked under its plain address first, and again after a line that broke", async () => {
  const s = await fakeServer((path) => (path.startsWith("/usgs") ? [200, refused] : normal(path)));
  try {
    await quick(s.api, { heightsUrl: `${s.api}/usgs` }).net.cell(abroad);
    assert.deepEqual(asksOf(s).map((a) => a.again === null), [true, false, false, false, false, false]);
    assert.equal(new Set(asksOf(s).map((a) => a.again)).size, 6, "no two under one address");
  } finally { s.close(); }
  // An error with a status of its own keeps the address: it is taken not to be kept for hours (none was looked at), and a CDN that holds it for a few seconds spares a server in trouble.
  const u = await fakeServer((path) => (path.startsWith("/usgs") ? [502, ""] : normal(path)));
  try {
    await quick(u.api, { heightsUrl: `${u.api}/usgs` }).net.cell(abroad);
    assert.deepEqual(asksOf(u).map((a) => a.again), [null, null, null, null, null, null]);
  } finally { u.close(); }
  // Nothing was kept of an answer that never came, and a good one may lie ready by now.
  let broken = 2;
  const t = await fakeServer((path) => (path.startsWith("/usgs") ? [200, tiff(abroad.lat, abroad.lon, reach, () => 7)] : normal(path)));
  try {
    const line = (url, options) => { if (url.includes("/usgs")) t.seen.push(new URL(url).pathname + new URL(url).search); if (url.includes("/usgs") && broken-- > 0) throw new TypeError("Failed to fetch"); return fetch(url, options); };
    assert.equal((await quick(t.api, { heightsUrl: `${t.api}/usgs`, fetch: line }).net.cell(abroad)).about.ground, "usgs");
    assert.deepEqual(asksOf(t).map((a) => a.again), [null, null, null, null], "three tries, and the third one reached the server");
  } finally { t.close(); }
});
test("net", "heights: USGS is asked under a new address once the site's route has had its last asking", async () => {
  const s = await fakeServer((path) => (path.startsWith("/usgs") ? [200, refused] : path.includes("/terrain") ? [502, ""] : normal(path)));
  try {
    await quick(s.api, { heightsUrl: `${s.api}/usgs` }).net.cell(spot);
    const asks = asksOf(s);
    assert.deepEqual([asks.length, asks.filter((a) => a.again === null).length, new Set(asks.map((a) => a.again)).size], [9, 6, 4]);
  } finally { s.close(); }
  // An error that says it is one brings no further turn.
  const u = await fakeServer((path) => (path.startsWith("/usgs") || path.includes("/terrain") ? [502, ""] : normal(path)));
  try {
    await quick(u.api, { heightsUrl: `${u.api}/usgs` }).net.cell(spot);
    assert.equal(asksOf(u).length, 6);
  } finally { u.close(); }
});
test("net", "heights: a route that fails once still has its second asking in time", async () => {
  // New addresses are slow: had USGS been asked under them first, the route's second asking would come too late.
  let failed = false;
  const s = await fakeServer((path) => {
    if (path.startsWith("/usgs")) return [200, refused];
    if (path.includes("/terrain") && !failed) { failed = true; return [502, ""]; }
    return normal(path);
  });
  try {
    assert.equal((await quick(s.api, { heightsUrl: `${s.api}/usgs` }).net.cell(spot)).about.ground, "usgs");
    assert.deepEqual(asksOf(s).map((a) => a.again), [null, null, null, null, null, null]);
  } finally { s.close(); }
});
test("net", "heights: a later block asks its route before it asks USGS under a new address", async () => {
  // The first block's route fails, so that block goes on to a new address.
  let route = false;
  const s = await fakeServer((path) => {
    if (path.startsWith("/usgs")) return [200, path.includes("again=") ? tiff(spot.lat, spot.lon, reach, () => 7) : refused];
    return path.includes("/terrain") && !route ? [502, ""] : normal(path);
  });
  try {
    const { net } = quick(s.api, { heightsUrl: `${s.api}/usgs` });
    assert.equal((await net.cell(spot)).about.ground, "usgs");
    route = true;
    s.seen.length = 0;
    await net.cell({ ...spot, lat: spot.lat + 0.009 });
    assert.deepEqual(asksOf(s).map((a) => a.again), [null, null, null]);
  } finally { s.close(); }
});
test("net", "heights: a turn under new addresses that gets nothing changes nothing for what comes after", async () => {
  // The site's route is down. One block gets an error, and its new address does not answer in time.
  const good = (path) => {
    const [west, south, east, north] = new URL(path, "http://x").searchParams.get("bbox").split(",").map(Number);
    return tiff((south + north) / 2, (west + east) / 2, (north - south) / 2, () => 7);
  };
  let bad = false;
  const s = await fakeServer((path) => {
    if (path.startsWith("/usgs")) return !bad ? [200, good(path)] : path.includes("again=") ? [200, "", {}, 5000] : [200, refused];
    return path.includes("/terrain") ? [502, ""] : normal(path);
  });
  try {
    const { net } = quick(s.api, { heightsUrl: `${s.api}/usgs`, heightsMs: 1600 });
    assert.equal((await net.cell(spot)).about.ground, "usgs");
    bad = true;
    const stuck = await net.cell({ ...spot, lat: spot.lat + 0.009 });
    assert.equal(stuck.about.heights, "failed");
    assert.ok(asksOf(s).some((a) => a.again !== null), "a new address was asked");
    assert.match(stuck.terrainNote, /502/, "it ends on the route's error, as without that turn");
    bad = false;
    s.seen.length = 0;
    assert.equal((await net.cell({ ...spot, lat: spot.lat + 0.018 })).about.heights, "ready");
    assert.deepEqual(asksOf(s).map((a) => a.again), [null], "USGS is not left alone for it");
  } finally { s.close(); }
});
test("net", "heights: no turn under new addresses once USGS hangs or the time is up", async () => {
  // The first turn gets error pictures, so a new address would be next. Then either USGS stops answering, or the route's last asking outlasts the time.
  for (const hangs of ["usgs", "route"]) {
    const s = await fakeServer((path, n) => {
      if (path.startsWith("/usgs")) return hangs === "usgs" && n > 3 ? [200, "", {}, 5000] : [200, refused];
      if (!path.includes("/terrain")) return normal(path);
      return [502, "", {}, hangs === "route" && n > 1 ? 5000 : 0];
    });
    try {
      const got = await quick(s.api, { heightsUrl: `${s.api}/usgs`, heightsMs: 1600 }).net.cell(spot);
      assert.equal(got.about.ground, "tiles", hangs);
      assert.deepEqual([...new Set(asksOf(s).map((a) => a.again))], [null], hangs);
    } finally { s.close(); }
  }
});
test("net", "heights: the block after a kept error is asked under its plain address", async () => {
  const s = await fakeServer((path) => (path.startsWith("/usgs") ? [200, path.includes("again=") ? tiff(abroad.lat, abroad.lon, reach, () => 7) : refused] : normal(path)));
  try {
    const { net } = quick(s.api, { heightsUrl: `${s.api}/usgs` });
    assert.equal((await net.cell(abroad)).about.ground, "usgs");
    s.seen.length = 0;
    await net.cell({ ...abroad, lat: abroad.lat + 0.009 });
    assert.equal(asksOf(s)[0].again, null);
  } finally { s.close(); }
});
test("net", "open water: real USGS replies with no heights are an answer, kept, and drawn level with the shore", async () => {
  const usgs = (name) => readFile(join(root, "tests-data/usgs", name));
  const [sea, shore] = [await usgs("sea.tif"), await usgs("shore.tif")];
  const s = await fakeServer((path) => (path.startsWith("/usgs") ? [200, path.includes("-80.13") ? shore : sea] : normal(path)));
  try {
    const { net } = quick(s.api, { heightsUrl: `${s.api}/usgs` });
    const out = { lat: 25.7895, lon: -80.105, radius: 560 };
    const heights = (got) => JSON.parse(Buffer.from(got.terrain)).data.grid;
    const beach = await net.cell({ ...out, lon: -80.125 });
    const { elevationsM, width, height } = heights(beach);
    assert.equal(beach.about.heights, "partial");
    for (let y = 0; y < height; y++) assert.equal(elevationsM[y * width + width - 1], null, `the east edge, row ${y}`);
    const low = Math.min(...elevationsM.filter((h) => h !== null));
    assert.ok(low > -10 && Math.max(...elevationsM) < 100, `${low}`);
    const asked = s.seen.filter((p) => !isStreets(p)).length;
    const first = await net.cell(out);
    assert.equal(first.about.heights, "none");
    assert.match(first.terrainNote, /open water/);
    assert.deepEqual(new Set(heights(first).elevationsM), new Set([low]), "level with the shore");
    assert.equal(s.seen.filter((p) => !isStreets(p)).length, asked + 1, "asked once, and not of the site or the other source too");
    await first.keep();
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
  const s = await fakeServer((path) => (path.includes("/terrain") && !path.includes("lat=30.2715") ? [200, none] : normal(path)));
  try {
    const { net } = quick(s.api);
    assert.equal((await net.cell(spot)).about.heights, "ready");
    assert.equal((await net.cell({ ...spot, lat: 30.2805 })).about.heights, "none");
    assert.equal(s.seen.filter((p) => p.includes("/terrain")).length, 2);
    assert.equal(s.seen.filter(isTiles).length, 0);
  } finally { s.close(); }
});
test("net", "heights: two sources that hang end at one deadline", async () => {
  const s = await fakeServer((path) => [...normal(path), {}, isStreets(path) ? 0 : 5000]);
  try {
    const began = Date.now();
    const got = await quick(s.api, { heightsUrl: `${s.api}/usgs`, heightsMs: 300 }).net.cell(spot);
    assert.equal(got.about.heights, "failed");
    assert.match(got.terrainNote, /took too long/);
    assert.ok(Date.now() - began < 2000);
  } finally { s.close(); }
});
test("net", "heights: when USGS hangs the site still gets its turn, and the next cells do not wait for USGS", async () => {
  const s = await fakeServer((path) => (path.startsWith("/usgs") ? [200, "", {}, 5000] : [...normal(path), {}, 50]));
  try {
    const { net, time } = quick(s.api, { heightsUrl: `${s.api}/usgs`, heightsMs: 1600 });
    const usgs = () => s.seen.filter((p) => p.startsWith("/usgs")).length;
    const began = Date.now();
    const first = await net.cell(spot);
    assert.deepEqual([first.about.heights, first.about.ground], ["ready", "usgs"]);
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
  const s = await fakeServer((path) => (isStreets(path) && !up ? [400, "{}"] : [...normal(path), {}, isStreets(path) ? 0 : 400]));
  try {
    const { net } = quick(s.api);
    await assert.rejects(net.cell(spot), (e) => e.kind === "rejected");
    up = true;
    assert.equal((await net.cell(spot)).about.heights, "ready");
    assert.equal(s.seen.filter((p) => p.includes("/terrain")).length, 1);
  } finally { s.close(); }
  const held = http.createServer((req, res) => { if (isStreets(req.url)) res.end(scene); else res.on("close", () => gone++); });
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
  const s = await fakeServer((path, n) => (isStreets(path) && n <= 2 ? [503, '{"error":"busy"}'] : normal(path)));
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
const kinds = (seen) => [seen.filter(isStreets).length, seen.filter(isOld).length];
test("net", "the older street route: once, only when the new one fails for another reason than 400, 429 or 503, marked plain and not kept", async () => {
  for (const [status, tries] of [[404, 1], [500, 3], [502, 3], [504, 3]]) {
    const s = await fakeServer((path) => (isStreets(path) ? [status, "{}"] : isOld(path) ? [200, oldScene] : normal(path)));
    try {
      const { net, events } = quick(s.api);
      const got = await net.cell(spot);
      assert.ok(got.about.plain && Buffer.from(got.scene).equals(oldScene), `${status}`);
      assert.deepEqual(kinds(s.seen), [tries, 1], `${status}`);
      assert.equal(s.seen.filter(isOld)[0], "/api/world/scene?lat=30.2715&lon=-97.7444&radius=560");
      assert.equal(events.filter((e) => e.step === "streets" && e.state === "failed").length, 0);
      await got.keep();
      const again = await net.cell(spot);
      assert.deepEqual([again.about.cached, kinds(s.seen)], [false, [tries * 2, 2]], "not kept, in the store or as a half");
      await assert.rejects(net.cell({ ...spot, plainToo: false }), (e) => e.status === status);
      assert.equal(kinds(s.seen)[1], 2, "`plainToo: false` never asks it");
    } finally { s.close(); }
  }
  for (const status of [400, 429, 503]) {
    const s = await fakeServer((path) => (isStreets(path) ? [status, "{}"] : isOld(path) ? [200, oldScene] : normal(path)));
    try {
      await assert.rejects(quick(s.api).net.cell(spot), (e) => e.status === status);
      assert.deepEqual(kinds(s.seen), [status === 400 ? 1 : 5, 0], `${status}`);
    } finally { s.close(); }
  }
});
test("net", "one ground source a visit: begun abroad it stays worldwide, also where USGS has heights", async () => {
  const s = await fakeServer(normal);
  try {
    const { net } = quick(s.api, { heightsUrl: `${s.api}/usgs` });
    const got = await Promise.all([net.cell({ lat: 49.2827, lon: -125.2, radius: 560 }), net.cell(spot), net.cell({ ...spot, lat: 30.2805 })]);
    assert.deepEqual(got.map((g) => g.about.ground), ["tiles", "tiles", "tiles"], "also for cells asked in the same moment");
    assert.equal(s.seen.filter((p) => p.startsWith("/usgs") || p.includes("/terrain")).length, 0);
  } finally { s.close(); }
});
test("net", "one ground source a visit: begun on USGS it never takes the other, not even over the border or in trouble", async () => {
  let [down, over] = [false, false];
  const s = await fakeServer((path) => (path.startsWith("/usgs") ? (down ? [502, ""] : over ? [200, tiff(51, -97, reach, () => -9999)] : [200, tiff(spot.lat, spot.lon, reach, (x) => 100 + x)]) : path.includes("/terrain") && down ? [502, ""] : normal(path)));
  try {
    const { net, events } = quick(s.api, { heightsUrl: `${s.api}/usgs` });
    assert.deepEqual([(await net.cell(spot)).about.ground, events.find((e) => e.step === "heights").source], ["usgs", "usgs"]);
    over = true;
    const abroad = await net.cell({ lat: 51, lon: -97, radius: 560 });
    assert.deepEqual([abroad.about.heights, abroad.about.ground], ["none", "usgs"]);
    assert.equal(JSON.parse(Buffer.from(abroad.terrain)).data.grid.elevationsM[0], 100, "level with the lowest ground measured nearby");
    down = true;
    assert.equal((await net.cell({ ...spot, lat: 30.2805 })).about.heights, "failed");
    assert.equal(s.seen.filter(isTiles).length, 0);
  } finally { s.close(); }
});
test("net", "arrival: when USGS refuses, the whole visit takes the worldwide heights, and the next visit asks USGS again", async () => {
  let down = true;
  const s = await fakeServer((path) => (path.startsWith("/usgs") || path.includes("/terrain") ? (down ? [502, ""] : [200, tiff(spot.lat, spot.lon, reach, () => 7)]) : normal(path)));
  const cache = memoryCache(20);
  const usgs = () => s.seen.filter((p) => p.startsWith("/usgs") || p.includes("/terrain")).length;
  try {
    const { net, events } = quick(s.api, { heightsUrl: `${s.api}/usgs`, cache });
    const both = await Promise.all([net.cell(spot), net.cell({ ...spot, lat: 30.2805 })]);
    assert.deepEqual(both.map((g) => [g.about.ground, g.about.heights, g.about.usgsDown]), [["tiles", "ready", true], ["tiles", "ready", true]]);
    assert.ok(Buffer.from(both[0].terrain).equals(Buffer.from(tiles)));
    assert.deepEqual(events.filter((e) => e.step === "heights" && ["start", "failed", "done"].includes(e.state)).map((e) => [e.state, e.source]), [["start", "usgs"], ["start", "tiles"], ["done", "tiles"], ["start", "tiles"], ["done", "tiles"]], "no failure is told, because there are heights");
    const asked = usgs();
    down = false;
    assert.equal((await net.cell({ ...spot, lat: 30.29 })).about.ground, "tiles");
    assert.equal(usgs(), asked, "a visit stays with its source");
    for (const g of both) await g.keep();
    const next = await quick(s.api, { heightsUrl: `${s.api}/usgs`, cache }).net.cell(spot);
    assert.deepEqual([next.about.ground, next.about.cached, next.about.usgsDown], ["usgs", true, false]);
  } finally { s.close(); }
});
test("net", "arrival: when USGS hangs, the worldwide heights are there after less than half the time", async () => {
  const s = await fakeServer((path) => (path.startsWith("/usgs") || path.includes("/terrain") ? [200, "", {}, 5000] : normal(path)));
  try {
    const { net } = quick(s.api, { heightsUrl: `${s.api}/usgs`, heightsMs: 4000 });
    const began = Date.now();
    const got = await net.cell(spot);
    assert.deepEqual([got.about.ground, got.about.heights], ["tiles", "ready"]);
    const took = Date.now() - began;
    assert.ok(took > 1200 && took < 2000, `${took} ms`);
    assert.deepEqual([s.seen.filter((p) => p.startsWith("/usgs")).length, s.seen.filter((p) => p.includes("/terrain")).length], [1, 1], "the site gets its turn, too");
  } finally { s.close(); }
});
test("net", "arrival: with no heights from either source it is told once, and the choice stays open", async () => {
  const s = await fakeServer((path) => (isStreets(path) ? normal(path) : [502, ""]));
  try {
    const { net, events } = quick(s.api, { heightsUrl: `${s.api}/usgs` });
    const got = await net.cell(spot);
    assert.deepEqual([got.about.heights, got.terrain], ["failed", null]);
    assert.equal(events.filter((e) => e.step === "heights" && e.state === "failed").length, 1);
  } finally { s.close(); }
});
test("net", "arrival: a visitor's own line that was away is not taken for a USGS that is down", async () => {
  // The line goes with the first question to USGS, or before anything was asked, and is back at the second one for the worldwide heights.
  for (const [name, lat, lon] of [["Austin", spot.lat, spot.lon], ["Honolulu", 21.3069, -157.8583]]) for (const early of [true, false]) for (const well of [true, false]) {
    const s = await fakeServer((path) => (path.startsWith("/usgs") ? (well ? [200, tiff(lat, lon, reach, () => 7)] : [502, ""]) : path.includes("/terrain") ? [502, ""] : normal(path)));
    let [away, asked] = [early, 0];
    const line = async (url, init) => {
      if (url.includes("/usgs") && !asked) away = true;
      if (isTiles(url) && ++asked === 2) away = false;
      if (away && (early || !isStreets(url))) throw new TypeError("no line");
      return fetch(url, init);
    };
    try {
      const { net } = quick(s.api, { heightsUrl: `${s.api}/usgs`, fetch: line });
      let got = null;
      for (let i = 0; !got && i < 50; i++) got = await net.cell({ lat, lon, radius: 560 }).catch((e) => { if (e.kind !== "offline") throw e; return null; });
      assert.deepEqual([got?.about.ground, got?.about.heights, got?.about.usgsDown], well ? ["usgs", "ready", false] : ["tiles", "ready", true], `${name}, ${early ? "from the start" : "later"}, USGS ${well ? "well" : "down"}`);
    } finally { s.close(); }
  }
});
test("net", "arrival: a second look at USGS only when this site was away too, and then a short one", async () => {
  const [lat, lon] = [21.3069, -157.8583];
  /** `first`, `then`: what USGS does, "off" (no connection), "hangs", "refuses", "none" (it has no heights there) or "well". `site`: does this site drop the first question for heights? `photo`: does the photo host refuse to connect meanwhile? */
  const visit = async ({ first, then, site, photo, at = [lat, lon] }) => {
    const s = await fakeServer((path) => (path.startsWith("/usgs") ? [200, tiff(...at, reach, () => (path.includes("none=") ? -9999 : 7))] : path.startsWith("/api/terrain") ? [200, JSON.stringify({ data: { years: [{ year: 2022, items: [{ id: "x" }] }] } })] : path.includes("/terrain") ? [200, terrain, {}, 5000] : normal(path)));
    const [order, spans] = [[], []];
    let [dropped, tilesDone] = [false, false];
    const line = async (url, init) => {
      if (url.includes("/usgs")) {
        order.push("usgs");
        const does = tilesDone ? then : first;
        if (does === "off") throw new TypeError("no line");
        if (does === "refuses") return new Response("", { status: 502 });
        if (does === "none") url += "&none=1";
        if (does === "hangs") {
          const from = performance.now();
          await new Promise((_, no) => init.signal.addEventListener("abort", () => { spans.push(performance.now() - from); no(init.signal.reason); }, { once: true }));
        }
      }
      if (/^https:/.test(url)) { order.push("photo"); throw new TypeError("blocked"); }
      if (isTiles(url)) {
        order.push("tiles");
        if (site && !dropped) { dropped = true; throw new TypeError("no line"); }
        const reply = await fetch(url, init);
        tilesDone = true;
        return reply;
      }
      return fetch(url, init);
    };
    try {
      const { net } = quick(s.api, { heightsUrl: `${s.api}/usgs`, heightsMs: 4000, fetch: line });
      const cell = net.cell({ lat: at[0], lon: at[1], radius: 560 });
      if (photo) {
        globalThis.OffscreenCanvas = class { getContext() { return {}; } };
        try { await assert.rejects(net.aerial([at[1] - 0.001, at[0] - 0.001, at[1] + 0.001, at[0] + 0.001])); } finally { delete globalThis.OffscreenCanvas; }
        assert.ok(order.includes("photo") && !order.includes("tiles"), "the photo was refused while USGS hung");
      }
      const { about, terrain: ground } = await cell;
      const made = JSON.parse(Buffer.from(ground)).data.grid.elevationsM.every((h) => h === 7) ? "usgs" : Buffer.from(ground).equals(Buffer.from(tiles)) ? "tiles" : "neither";
      assert.equal(made, about.ground, "the ground is made of what the page names");
      return { got: [about.ground, about.heights, about.usgsDown], after: order.slice(order.lastIndexOf("tiles") + 1).filter((what) => what === "usgs").length, spans };
    } finally { s.close(); }
  };
  const off = await visit({ first: "off", then: "well" });
  assert.deepEqual([off.got, off.after], [["tiles", "ready", true], 0], "no connection to USGS alone is not the visitor's line");
  const blocked = await visit({ first: "hangs", then: "well", photo: true, at: [spot.lat, spot.lon] });
  assert.deepEqual([blocked.got, blocked.after], [["tiles", "ready", true], 0], "nor is a photo host that is blocked");
  const back = await visit({ first: "hangs", then: "well", site: true });
  assert.deepEqual([back.got, back.after], [["usgs", "ready", false], 1], "it hung with the line, and is asked again at once");
  const refused = await visit({ first: "refuses", then: "well", site: true });
  assert.deepEqual([refused.got, refused.after], [["tiles", "ready", true], 0], "a USGS that refuses was heard: that is no lost line");
  const none = await visit({ first: "hangs", then: "none", site: true });
  assert.deepEqual([none.got, none.after], [["tiles", "ready", false], 1], "USGS answers and has nothing there: nobody is told that it was silent");
  const gone = await visit({ first: "hangs", then: "hangs", site: true, at: [spot.lat, spot.lon] });
  assert.deepEqual([gone.got, gone.spans.length], [["tiles", "ready", true], 2]);
  assert.ok(gone.spans[1] < gone.spans[0] / 2, `the second look is short: ${gone.spans.map(Math.round)}`);
});
test("net", "arrival: USGS has three quarters of the time at the start, and all of it once the visit stands on it", async () => {
  let slow = 2150;
  const s = await fakeServer((path) => (path.startsWith("/usgs") ? [200, tiff(spot.lat, spot.lon, reach, () => 7), {}, slow] : path.includes("/terrain") ? (slow === 2150 ? [502, ""] : [200, terrain, {}, 600]) : normal(path)));
  try {
    const first = await quick(s.api, { heightsUrl: `${s.api}/usgs`, heightsMs: 8000 }).net.cell(spot);
    assert.deepEqual([first.about.ground, first.about.heights], ["usgs", "ready"]);
    const { net } = quick(s.api, { heightsUrl: `${s.api}/usgs`, heightsMs: 2000 });
    slow = 0;
    await net.cell(spot);
    slow = 5000;
    const later = await net.cell({ ...spot, lat: 30.2805 });
    assert.deepEqual([later.about.ground, later.about.heights], ["usgs", "ready"], "0.8 s for USGS and then 0.6 s for the site's route");
  } finally { s.close(); }
});
test("net", "outside the lower 48 states a visit waits for USGS for a sixth of the time at the start, and later blocks for all of it", async () => {
  const [lat, lon] = [64.8401, -147.72];
  let slow = 5000;
  let at = [lat, lon];
  const s = await fakeServer((path) => (path.startsWith("/usgs") ? [200, tiff(...at, reach, () => 7), {}, slow] : normal(path)));
  try {
    const began = Date.now();
    const first = await quick(s.api, { heightsUrl: `${s.api}/usgs`, heightsMs: 4000 }).net.cell({ lat, lon, radius: 560 });
    const took = Date.now() - began;
    assert.deepEqual([first.about.ground, first.about.heights, first.about.usgsDown], ["tiles", "ready", true]);
    assert.ok(took > 500 && took < 1150, `${took} ms, where the lower 48 states have 1600`);
    const { net } = quick(s.api, { heightsUrl: `${s.api}/usgs`, heightsMs: 4000 });
    slow = 0;
    assert.equal((await net.cell({ lat, lon, radius: 560 })).about.ground, "usgs");
    // 22 s of 50, as measured. There is no second way here, so nothing is gained by giving up sooner.
    slow = 1760;
    for (const north of [0.01, 0.02]) {
      at = [lat + north, lon];
      const later = await net.cell({ lat: at[0], lon, radius: 560 });
      assert.deepEqual([later.about.ground, later.about.heights], ["usgs", "ready"], `block ${north}`);
    }
  } finally { s.close(); }
});
test("net", "outside the lower 48 states a hang is not held against USGS when somebody tries again", async () => {
  const [lat, lon] = [21.3069, -157.8583];
  let [line, hangs] = [false, true];
  const s = await fakeServer((path) => (path.startsWith("/usgs") ? [200, tiff(lat, lon, reach, () => 7)] : normal(path)));
  let asked = 0;
  const get = async (url, init) => {
    if (url.includes("/usgs")) { asked++; if (hangs) await new Promise((_, no) => init.signal.addEventListener("abort", () => no(init.signal.reason), { once: true })); }
    if (!line && isTiles(url)) throw new TypeError("no line");
    return fetch(url, init);
  };
  const visit = () => quick(s.api, { heightsUrl: `${s.api}/usgs`, heightsMs: 3000, fetch: get });
  try {
    const { net, time } = visit();
    assert.equal((await net.cell({ lat, lon, radius: 560 })).about.heights, "failed");
    [line, hangs] = [true, false];
    time.ms += 1000;
    const again = await net.cell({ lat, lon, radius: 560 });
    assert.deepEqual([again.about.ground, again.about.usgsDown], ["usgs", false]);
    // The line was away before this question, not during it: now the silence is that of USGS.
    [line, hangs] = [false, true];
    const other = visit();
    assert.equal((await other.net.cell({ lat, lon, radius: 560 })).about.heights, "failed");
    line = true;
    other.time.ms += 1000;
    asked = 0;
    const down = await other.net.cell({ lat, lon, radius: 560 });
    assert.deepEqual([down.about.ground, down.about.usgsDown, asked], ["tiles", true, 1]);
  } finally { s.close(); }
});
test("net", "outside the lower 48 states USGS gets a second turn after a refusal, and none after it hangs", async () => {
  const [lat, lon] = [21.3069, -157.8583];
  let bad = [502, ""];
  const s = await fakeServer((path) => (path.startsWith("/usgs") ? (asksOf(s).length <= 3 ? bad : [200, tiff(lat, lon, reach, () => 7)]) : normal(path)));
  const visit = async () => { s.seen.length = 0; const got = await quick(s.api, { heightsUrl: `${s.api}/usgs`, heightsMs: 4000 }).net.cell({ lat, lon, radius: 560 }); return [got.about.ground, s.seen.filter((p) => p.startsWith("/usgs")).length]; };
  try {
    assert.deepEqual(await visit(), ["usgs", 4]);
    bad = [200, "", {}, 5000];
    assert.deepEqual(await visit(), ["tiles", 1]);
  } finally { s.close(); }
});
test("net", "a visit on USGS asks USGS itself for the blocks across the border", async () => {
  for (const [name, here, there] of [["Alaska to Yukon", [62.6147, -141.0075], [62.6175, -140.998]], ["over 50 N", [49.995, -97.2], [50.005, -97.2]]]) {
    let at = here;
    const s = await fakeServer((path) => (path.startsWith("/usgs") ? [200, tiff(...at, reach, () => 7)] : normal(path)));
    try {
      const { net } = quick(s.api, { heightsUrl: `${s.api}/usgs` });
      assert.equal((await net.cell({ lat: here[0], lon: here[1], radius: 560 })).about.ground, "usgs", name);
      at = there;
      const got = await net.cell({ lat: there[0], lon: there[1], radius: 560 });
      assert.deepEqual([got.about.ground, got.about.heights], ["usgs", "ready"], name);
      assert.deepEqual([s.seen.filter((p) => p.startsWith("/usgs")).length, s.seen.filter((p) => p.includes("/terrain")).length], [2, 0], name);
    } finally { s.close(); }
  }
});
test("net", "a USGS that hangs just inside the border is left alone just outside it, too", async () => {
  const s = await fakeServer((path) => (path.startsWith("/usgs") ? [200, "", {}, 5000] : normal(path)));
  try {
    const { net } = quick(s.api, { heightsUrl: `${s.api}/usgs`, heightsMs: 3000 });
    const asked = () => s.seen.filter((p) => p.startsWith("/usgs")).length;
    assert.deepEqual([(await net.cell({ lat: 49.995, lon: -97, radius: 560 })).about.ground, asked()], ["usgs", 1], "by way of the site");
    const began = Date.now();
    assert.equal((await net.cell({ lat: 50.005, lon: -97, radius: 560 })).about.heights, "failed", "the site has no way to USGS there");
    assert.ok(Date.now() - began < 1000, `${Date.now() - began} ms`);
    assert.equal(asked(), 1);
  } finally { s.close(); }
});
test("net", "Hawaii, Alaska and Puerto Rico get their heights from USGS, and the worldwide ones when it is down", async () => {
  for (const [name, lat, lon] of [["Honolulu", 21.3069, -157.8583], ["Hilo", 19.7241, -155.0868], ["Lihue", 21.9811, -159.3711], ["Utqiagvik", 71.2906, -156.7887], ["Anchorage", 61.2176, -149.8997], ["Juneau", 58.3019, -134.4197], ["Unalaska", 53.874, -166.534], ["Ketchikan", 55.3422, -131.6461], ["Shemya", 52.7236, 174.1007], ["San Juan", 18.4655, -66.1057], ["Charlotte Amalie", 18.3419, -64.9307]]) {
    let down = false;
    const s = await fakeServer((path) => (path.startsWith("/usgs") ? (down ? [502, ""] : [200, tiff(lat, lon, reach, () => 7)]) : normal(path)));
    try {
      const place = { lat, lon, radius: 560 };
      const got = await quick(s.api, { heightsUrl: `${s.api}/usgs` }).net.cell(place);
      assert.deepEqual([got.about.ground, got.about.heights], ["usgs", "ready"], name);
      assert.equal(s.seen.filter((p) => p.startsWith("/usgs")).length, 1, name);
      down = true;
      const cache = memoryCache();
      const second = await quick(s.api, { heightsUrl: `${s.api}/usgs`, cache }).net.cell(place);
      assert.deepEqual([second.about.ground, second.about.heights], ["tiles", "ready"], name);
      await second.keep();
      down = false;
      const third = await quick(s.api, { heightsUrl: `${s.api}/usgs`, cache }).net.cell(place);
      assert.deepEqual([third.about.ground, third.about.cached], ["usgs", true], `${name}: kept worldwide heights do not decide the next visit`);
      assert.equal(s.seen.filter((p) => p.includes("/terrain")).length, 0, `${name}: the site's own way to USGS covers only the lower 48 states`);
    } finally { s.close(); }
  }
});
test("net", "London, Honolulu's sea, Tokyo and Hyder do not ask USGS; Toronto and Tijuana ask as before", async () => {
  const s = await fakeServer((path) => (path.startsWith("/usgs") ? [502, ""] : normal(path)));
  const first = async (lat, lon) => { const from = s.seen.length; await quick(s.api, { heightsUrl: `${s.api}/usgs` }).net.cell({ lat, lon, radius: 560 }); return s.seen.slice(from).some((p) => p.startsWith("/usgs")); };
  try {
    assert.deepEqual([await first(51.5, -0.1), await first(15, -157.8), await first(35.68, 139.76)], [false, false, false]);
    assert.equal(await first(55.9167, -130.025), false, "Hyder: USGS has nothing for the town it belongs to, across the line");
    assert.deepEqual([await first(43.6532, -79.3832), await first(32.5149, -117.0382)], [true, true]);
  } finally { s.close(); }
});
test("net", "one ground source a visit: USGS with nothing at the first cell gives the whole visit to the other", async () => {
  const sea = await readFile(join(root, "tests-data/usgs/sea.tif"));
  const s = await fakeServer((path) => (path.startsWith("/usgs") ? [200, sea] : normal(path)));
  try {
    const { net, events } = quick(s.api, { heightsUrl: `${s.api}/usgs` });
    const out = { lat: 25.7895, lon: -80.105, radius: 560 };
    const both = await Promise.all([net.cell(out), net.cell({ ...out, lon: -80.125 })]);
    assert.deepEqual(both.map((g) => [g.about.ground, g.about.heights, g.about.usgsDown]), [["tiles", "ready", false], ["tiles", "ready", false]]);
    assert.deepEqual([s.seen.filter((p) => p.startsWith("/usgs")).length, s.seen.filter(isTiles).length, s.seen.filter((p) => p.includes("/terrain")).length], [1, 2, 0]);
    assert.deepEqual(events.filter((e) => e.step === "heights" && e.state === "start").map((e) => e.source), ["usgs", "tiles", "tiles"]);
    // The next visit there opens from the store without asking USGS again.
    for (const g of both) await g.keep();
  } finally { s.close(); }
});
test("net", "one ground source a visit: a first cell that fails or is cancelled leaves the choice open", async () => {
  let up = false;
  const s = await fakeServer((path) => (path.includes("/terrain") || isTiles(path) ? (up ? [200, path.includes("/terrain") ? terrain : tiles] : [400, "{}", {}, 100]) : normal(path)));
  try {
    const { net } = quick(s.api);
    const stop = new AbortController();
    const abroad = net.cell({ lat: 51.5, lon: -0.1, radius: 560 }, stop.signal);
    const home = net.cell(spot);
    setTimeout(() => stop.abort(), 60);
    await assert.rejects(abroad, (e) => e.name === "AbortError");
    assert.equal((await home).about.heights, "failed");
    up = true;
    const again = await net.cell(spot);
    assert.deepEqual([again.about.heights, again.about.ground], ["ready", "usgs"]);
  } finally { s.close(); }
});
test("net", "kept heights serve only a visit on their own source", async () => {
  const s = await fakeServer(normal);
  const cache = memoryCache(20);
  const asks = async (place, net) => { const before = s.seen.length; const got = await net.cell(place); await got.keep(); return [got.about.ground, got.about.cached, ...s.seen.slice(before).map((p) => (isTiles(p) ? "tiles" : p.split("?")[0]))]; };
  const london = { lat: 51.5, lon: -0.1, radius: 560 };
  try {
    const first = quick(s.api, { cache }).net;
    assert.deepEqual((await asks(spot, first)).slice(0, 2), ["usgs", false]);
    assert.deepEqual(await asks(spot, quick(s.api, { cache }).net), ["usgs", true], "asked nothing");
    const abroad = quick(s.api, { cache }).net;
    await asks(london, abroad);
    assert.deepEqual(await asks(spot, abroad), ["tiles", true, "tiles"], "streets from the store, heights anew");
    assert.deepEqual(await asks(spot, abroad), ["tiles", true]);
    // Begun here, a visit is on USGS, whatever an earlier one left in the store.
    assert.deepEqual(await asks(spot, quick(s.api, { cache }).net), ["usgs", true, "/api/world/terrain"]);
    assert.deepEqual(await asks(london, quick(s.api, { cache }).net), ["tiles", true]);
  } finally { s.close(); }
});
test("net", "kept word that USGS has nothing here does not hold a new visit to USGS", async () => {
  const none = gone.replace('"x"', '"USGS 3DEP did not return bare-earth elevation samples for this area."');
  let dry = false;
  const s = await fakeServer((path) => (dry && path.includes("/terrain") ? [200, none] : normal(path)));
  const cache = memoryCache(20);
  const next = { ...spot, lon: spot.lon + 0.0104 };
  try {
    // One visit begins on land and walks out to where USGS has nothing.
    const one = quick(s.api, { cache }).net;
    await one.cell(spot);
    dry = true;
    const sea = await one.cell(next);
    assert.deepEqual([sea.about.ground, sea.about.heights], ["usgs", "none"]);
    await sea.keep();
    // The next visit begins there: as with an empty store, it takes the other source.
    const got = await quick(s.api, { cache }).net.cell(next);
    assert.deepEqual([got.about.ground, got.about.cached], ["tiles", true]);
  } finally { s.close(); }
});
test("net", "a copy older than a week is taken out when it is met", async () => {
  const s = await fakeServer(normal);
  const cache = memoryCache(20);
  try {
    const { net, time } = quick(s.api, { cache });
    await (await net.cell(spot)).keep();
    assert.equal(await cache.count(), 1);
    time.ms += 8 * 86_400_000;
    await net.cell(spot);
    assert.equal(await cache.count(), 0);
  } finally { s.close(); }
});
test("net", "the store: a place with no USGS heights opens from it, and copies of the older form are cleaned out", async () => {
  const none = gone.replace('"x"', '"USGS 3DEP did not return bare-earth elevation samples for this area."');
  const s = await fakeServer((path) => (path.includes("/terrain") ? [200, none] : normal(path)));
  const cache = memoryCache(20);
  const old = `1|${spot.lat},${spot.lon},${spot.radius}`;
  await cache.put({ key: old, at: 1_800_000_000_000, scene: oldScene.buffer.slice(0), streets: {}, terrain: null, heights: null });
  try {
    const got = await quick(s.api, { cache }).net.cell(spot);
    assert.equal(got.about.cached, false, "an old copy never comes back");
    await got.keep();
    assert.deepEqual([await cache.get(old), await cache.count(), (await cache.get("4|-9399,3363")).streets.plain], [undefined, 1, false]);
    const before = s.seen.length;
    const again = await quick(s.api, { cache }).net.cell(spot);
    assert.deepEqual([again.about.ground, again.about.cached, s.seen.length], ["tiles", true, before]);
  } finally { s.close(); }
});
test("net", "aerial photos: not one request outside the lower 48 states, in it as before", async () => {
  const s = await fakeServer(() => [400, "{}"]);
  try {
    const { net, events } = quick(s.api);
    for (const [lon, lat] of [[-0.1, 51.5], [139.7, 35.6], [-157.85, 21.3], [-149.9, 61.2], [-66.1, 18.4], [-97, 50.2]]) await assert.rejects(net.aerial([lon, lat, lon + 0.01, lat + 0.009]), (e) => e.status === 404 && /lower 48/.test(e.message));
    assert.deepEqual([s.seen, events.map((e) => `${e.state} ${e.outside}`)], [[], Array(6).fill("done true")]);
    // Node has no canvas; one that takes a drawing is enough here.
    globalThis.OffscreenCanvas = class { getContext() { return {}; } };
    try { await assert.rejects(net.aerial([-97.75, 30.267, -97.7396, 30.276])); } finally { delete globalThis.OffscreenCanvas; }
    assert.ok(s.seen.length > 0 && s.seen.every((p) => p.includes("op=naip")));
  } finally { s.close(); }
});
test("net", "a full reply that had to leave things out says so", async () => {
  const s = await fakeServer((path) => (isStreets(path) ? [200, scene.toString().replace('"complete":true', '"complete":false')] : normal(path)));
  try { assert.equal((await quick(s.api).net.cell(spot)).about.thinned, true); } finally { s.close(); }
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
test("net", "drawing scale: loading work is not held against it, slow drawing beside it is", () => {
  const s = createScaler();
  for (let i = 0; i < 600; i++) s.feed(33, 14);
  assert.equal(s.scale, 1, "19 ms without the work");
  // Neither the work itself nor the turn of the screen that it cost.
  for (let i = 0; i < 600; i++) assert.equal(s.feed(50, 20), 1, `30 ms without the work, picture ${i}`);
  for (let i = 0; i < 60; i++) s.feed(60, 5);
  assert.ok(s.scale < 1, "55 ms without the work");
  // Held to 30 a second and sharp all the same: there, too, work may cost one turn of the screen, and slowness beyond that counts.
  const t = createScaler();
  for (let i = 0; i < 1800; i++) t.feed(33.3);
  for (let i = 0; i < 600; i++) assert.equal(t.feed(50, i % 2 ? 4 : 12), 1, `46 or 38 ms without the work, picture ${i}`);
  for (let i = 0; i < 60; i++) t.feed(80, 5);
  assert.ok(t.scale < 1, "75 ms without the work");
});
test("net", "drawing quality: a capable desktop gets high, a phone low, a small card caps it", () => {
  assert.equal(pickQuality({ coarse: false, deviceMemory: 8, maxTexture: 16384 }), "high");
  assert.equal(pickQuality({ coarse: false, deviceMemory: undefined, maxTexture: 8192 }), "high", "unknown memory is not little");
  assert.equal(pickQuality({ coarse: true, deviceMemory: 8, maxTexture: 16384 }), "low");
  assert.equal(pickQuality({ coarse: false, deviceMemory: 4, maxTexture: 16384 }), "low");
  assert.equal(pickQuality({ coarse: false, deviceMemory: 8, maxTexture: 2048 }), "medium");
  assert.equal(pickQuality({ coarse: false, deviceMemory: 8, maxTexture: 1024 }), "low");
  assert.equal(pickQuality({ coarse: false, deviceMemory: 8, maxTexture: 16384, renderer: "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device))" }), "medium", "a software renderer is a weak machine");
  assert.equal(pickQuality({ coarse: false, deviceMemory: 8, maxTexture: 16384, renderer: "ANGLE (Apple, ANGLE Metal Renderer: Apple M3)" }), "high");
});
test("net", "loading work in a picture: a quarter of what it took without, 4 ms at least and 25 at most", () => {
  assert.deepEqual([-3, 0, 12.7, 16, 40, 95, 100, 2000].map(pieceMs), [4, 4, 4, 4, 10, 23.75, 25, 25]);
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
  const log = { steps: [], added: [], removed: [], givenUp: [], stepped: 0, pieces: 0, done: [], times: [], opened: 0, wanted: [], spares: [], looked: 0, swayed: 0, fail: window.fakeFail ?? 0, looks: 0, cells: new Map(), side: "right", streets: new Map(), photos: [], photoAfter: [], freed: 0, stars: 0, models: 0, bad: 0 };
  /** A step that takes time, as the real ones do. */
  const toil = () => { for (const end = performance.now() + (window.fakeSlow ?? 0); performance.now() < end;); };
  let [top, given] = [1024, 0];
  const grow = () => memory.grow(1);
  const bump = (len) => { const at = (top + 15) & ~15; top = at + len; while (top > memory.buffer.byteLength) grow(); return at; };
  const [FRAME, WORDS, TEXT] = [bump(400), bump(400), bump(2000)];
  let [len, heading, pitch, unix, x, y, mode, speed, loaded, lat0, lon0, clock, coming] = [0, 0.6, 0, 0, 0, 0, 0, 0, new Set(), 0, 0, 0, null];
  log.stands = loaded;
  const say = (s) => { const b = new TextEncoder().encode(s); new Uint8Array(memory.buffer).set(b, TEXT); len = b.length; };
  const ints = (list) => { new Int32Array(memory.buffer).set(list, WORDS >> 2); return WORDS; };
  const [DY, DX] = [0.009, 0.0104];
  const cell = () => [Math.floor((lon0 + x / 96_000) / DX), Math.floor((lat0 + y / 111_000) / DY)];
  const box = (cx, cy) => [(cx * DX - lon0) * 96_000, (cy * DY - lat0) * 111_000, ((cx + 1) * DX - lon0) * 96_000, ((cy + 1) * DY - lat0) * 111_000];
  // One triangle: 36 bytes a vertex in a cell, 28 in a model.
  const triangle = (bytes) => { const at = bump(bytes + 12); new Float32Array(memory.buffer, at, bytes / 4).fill(0.5); new Uint32Array(memory.buffer, at + bytes, 3).set([0, 1, 2]); return ints([at, bytes, at + bytes, 3]); };
  // Two trees, a signal and a lamp; the memory grows in the middle of handing them over.
  const props = () => { const at = bump(4 * 32); const f = new Float32Array(memory.buffer, at, 32); f.fill(0); [30, 31, 40, 41].forEach((kind, i) => f.set([i * 9, 12, 0, 0, kind < 40 ? 8 : 1, kind, 0, kind < 40 ? 3 : 1], i * 8)); grow(); return ints([at, 4]); };
  const cover = () => { const at = bump(256 * 256 * 4); new Uint8Array(memory.buffer, at, 256 * 256 * 4).fill(200); grow(); return ints([at, 256]); };
  // As in the engine, what a mesh was made of is gone after `mesh_done`: a renderer that copies it later finds nothing.
  const wasm = {
    memory, abi: () => 3, props, cover, alloc: (n) => { const at = bump(n); grow(); return at; }, release: () => { log.freed++; }, message_ptr: () => TEXT, message_len: () => len,
    open: (lat, lon, h, t) => { [lat0, lon0, unix] = [lat, lon, t]; if (Number.isFinite(h)) heading = (h * Math.PI) / 180; log.opened++; return 0; },
    set_time: (t) => { unix = t; clock = 0; log.times.push(t); },
    wanted: () => { const [cx, cy] = cell(); const list = []; for (const [i, j] of [[0, 0], [1, 0], [0, 1], [-1, 0], [0, -1]]) if (!loaded.has(`${cx + i},${cy + j}`)) list.push([cx + i, cy + j]); if (window.fakeBack) list.reverse(); log.wanted = list.map(String); return ints([list.length, ...list.flat()]); },
    to_drop: () => { const [cx, cy] = cell(); const far = [...loaded].map((k) => k.split(",").map(Number)).filter(([a, b]) => Math.abs(a - cx) > 2 || Math.abs(b - cy) > 2); return ints([far.length, ...far.flat()]); },
    request: (cx, cy) => { const r = (v) => Math.round(v * 1e5) / 1e5; new Float64Array(memory.buffer).set([r((cy + 0.5) * DY), r((cx + 0.5) * DX), 560, cx * DX, cy * DY, (cx + 1) * DX, (cy + 1) * DY, ...box(cx, cy)], WORDS >> 3); return WORDS; },
    // For every block begun from then on.
    keep_left: (left) => { log.side = left ? "left" : "right"; },
    // As in the engine: the city knows nothing of the block being made, and a second one takes its place.
    cell_begin: (cx, cy, s, sn, t, tn) => {
      const u8 = new Uint8Array(memory.buffer);
      coming = { key: `${cx},${cy}`, side: log.side, left: window.fakeSteps ?? 3, scene: sn, terrain: tn, ends: [u8[s], u8[s + sn - 1], tn ? u8[t + tn - 1] : 0] };
    },
    cell_step: () => {
      if (!coming) { say("no block is being made"); return -1; }
      log.stepped++; toil();
      if (window.fakeHold || coming.left-- > 0) return 0;
      const { left, ...made } = coming; coming = null;
      // One certain reply for one certain block, by its length.
      if (window.fakeRefuse === `${made.key}:${made.scene}`) { say("bad cell"); return -1; }
      if (log.fail > 0 && !(window.fakeSpare && made.key === cell().join(","))) { log.fail--; say("bad cell"); return -1; }
      log.added.push(made); loaded.add(made.key);
      return 1;
    },
    mesh: () => { given = top = Math.min(top, 1 << 24); return triangle(108); }, mesh_done: () => { new Uint8Array(memory.buffer, given, top - given).fill(0); }, cell_remove: (cx, cy) => { const key = `${cx},${cy}`; log.removed.push(key); loaded.delete(key); if (coming?.key === key) { coming = null; log.givenUp.push(key); } }, model: () => triangle(84),
    step: (dt, buttons, ahead, side, yaw, look, up) => {
      if (window.fakeTrap) throw new WebAssembly.RuntimeError("unreachable");
      if (buttons || ahead || side || yaw || look || up) log.steps.push([buttons, ahead, side, yaw, look, up]);
      clock += dt;
      if (window.fakeJump) { x += window.fakeJump; window.fakeJump = 0; }
      if (window.fakeNorth) { y += window.fakeNorth; window.fakeNorth = 0; }
      if (!loaded.size) return;
      heading += yaw; pitch += look; speed = ahead * (buttons & 1 ? 5 : 1.5); if (window.fakeMode !== undefined) mode = window.fakeMode;
      const [before, stood] = [[x, y], loaded.has(cell().join())];
      x += Math.sin(heading) * speed * dt; y += Math.cos(heading) * speed * dt;
      // Like the real one: nobody walks off the loaded blocks. Only `fakeJump` does.
      if (stood && !loaded.has(cell().join())) {
        [x, y] = before; speed = 0;
        // It holds them to a few millimetres, not to the same spot: `fakeWobble` is back and forth from one look of the page to the next.
        if (window.fakeWobble && log.looked !== log.swayed) { log.swayed = log.looked; x += log.looked % 2 ? -0.004 : 0.004; if (!loaded.has(cell().join())) [x] = before; }
      }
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
    status: () => ++log.looked && grow() && say(JSON.stringify({ placed: loaded.size > 0, mode: ["walk", "drive", "fly"][mode], speed, heading, lat: lat0 + y / 111_000, lon: lon0 + x / 96_000, z: 150, cells: loaded.size, heightsKnown: 322, buildings: 721, nearCar: Boolean(window.fakeCar), sunAltitude: window.fakeSun ?? 30, unix: Math.round(unix + clock) })),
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
      setModels: (m) => { log.models = m.length; log.kinds = m.map((q) => q.kind); if (m.some((q) => q.vertices.length !== 84)) log.bad++; }, setStars: (s) => { log.stars = s.length; },
      // Only the first step may read what it is given; the block is drawn after the last.
      *takeCell(key, m) {
        if (m.vertices.length !== 108 || m.indices.length !== 3 || m.indices[2] !== 2 || m.box.length !== 4) log.bad++; if (m.props.length !== 128 || new Float32Array(m.props.slice().buffer)[8 + 5] !== 31 || m.cover?.side !== 256 || m.cover.pixels.length !== 262144 || m.cover.pixels[262143] !== 200) log.bad++;
        // One entry for each block that comes: whether it is refused.
        const no = window.fakeBreaks?.shift();
        for (let i = window.fakeTakes ?? 2; i > 0 || window.fakeHoldLook; i--) {
          yield;
          log.pieces++; toil();
          if (window.fakeBreak > 0) { window.fakeBreak--; throw new Error("no room on the card"); }
          if (no) throw new Error("no room on the card");
        }
        log.cells.set(key, true); log.streets.set(key, m.street);
      },
      setAerial: (key, picture) => { if (!log.cells.has(key)) log.bad++; log.photos.push([key, picture.width]); log.photoAfter.push(log.added.length); }, removeCell: (key) => log.cells.delete(key),
      draw: (s) => {
        if (s.u.length !== 80 || !(s.u[79] > 0) || s.movers.length !== s.moverCount * 32) log.bad++;
        log.done.push(log.stepped + log.pieces); log.spares.push(s.spare);
        for (const end = performance.now() + (window.fakeDraw ?? 0); performance.now() < end;);
        log.weather = s.weather; log.detail = s.detail; log.calm = s.calm;
        gl.viewport(0, 0, s.width, s.height); gl.useProgram(p); gl.uniform3f(at, s.u[78], s.u[77], s.width / s.height); gl.drawArrays(gl.TRIANGLES, 0, 3);
      },
      stats: () => ({ drawCalls: 1, triangles: 1, textureBytes: 0, bufferBytes: 0 }), dispose() { log.disposed = (log.disposed ?? 0) + 1; },
    };
  };
  return { wasm, createLook, log };
}

let browser;
let site;
/** The browser reaches this machine alone; all else goes to a port where nothing listens. A request that a test forgot to answer must not reach a real service. */
const NOWHERE = "--proxy-server=http://127.0.0.1:9";
/** An error in the console, other than the browser's own line about a request that was refused: these tests refuse many. */
const isTrouble = (m) => m.type() === "error" && !/Failed to load resource/.test(m.text());
/** A page with its own store, the site's replies faked at the network edge, and every policy break or script error recorded. */
async function visit({ realLook = false, size = { width: 1280, height: 720 }, search = "?lat=30.2672&lon=-97.7431", answer = null, sky = true, context = {}, before = null, share = null, wait = true } = {}) {
  const ctx = share ?? await browser.newContext({ viewport: size, ...context });
  const page = await ctx.newPage();
  const seen = [];
  const trouble = [];
  page.on("pageerror", (e) => trouble.push(e.message));
  page.on("console", (m) => { if (isTrouble(m)) trouble.push(m.text()); });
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
    const own = await answer?.(url, seen);
    if (own) return route.fulfill(own).catch(() => {});
    const json = (body) => route.fulfill({ status: 200, contentType: "application/json", body }).catch(() => {});
    if (isStreets(url.href)) return json(scene);
    if (isTiles(url.href)) return json(tiles);
    if (isOld(url.href)) return route.fulfill({ status: 500, body: "{}" }).catch(() => {});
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
/** Waits for three more pictures. Input is read once a picture, and a slow machine needs longer for one than any fixed time. */
const drawn = async (page) => page.waitForFunction((n) => window.page.stats().frames >= n, 3 + await page.evaluate(() => window.page.stats().frames));
/** On foot (0), in a car (1) or in the air (2); the page tells its controls a few times a second. */
const goBy = async (page, mode) => { await page.evaluate((m) => { window.fakeMode = m; }, mode); await page.waitForFunction((word) => document.querySelector("#mode").textContent === word, ["Walking", "Driving", "Flying"][mode]); };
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
  assert.deepEqual([got.stars, got.models, got.freed], [10, 11, 10]);
  for (const a of got.added) assert.deepEqual([a.scene, a.terrain, a.ends], [scene.length, terrain.length, [scene[0], scene.at(-1), terrain.at(-1)]]);
  assert.equal(new Set(got.added.map((a) => a.key)).size, 5);
  // These tests draw in software, which is capped at medium; a desktop with a real card gets high and 4096.
  assert.deepEqual(got.photos[0], [got.added[0].key, 2048], "the cell underfoot first, and sharp");
  assert.equal(await v.page.evaluate(() => window.page.stats().quality), "medium");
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
test("page", "the browser's store: when the disk is full the older half makes way", async () => {
  // The limit is set before the store is first used: the browser remembers for a while how much room there was.
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const origin = `http://127.0.0.1:${site.port}`;
  await page.goto(`${origin}/drop/sources.txt`);
  await (await ctx.newCDPSession(page)).send("Storage.overrideQuotaForOrigin", { origin, quotaSize: 6_000_000 });
  const got = await page.evaluate(async () => {
    const { browserCache } = await import("/drop/net.js");
    const store = browserCache({ name: "full-test", cap: 60 });
    const scene = () => { const b = new Uint8Array(1_000_000); for (let i = 0; i < b.length; i += 65536) crypto.getRandomValues(b.subarray(i, i + 65536)); return b.buffer; };
    const troubles = [];
    for (let i = 0; i < 12; i++) try { await store.put({ key: `k${i}`, at: 1000 + i, scene: scene() }); } catch (error) { troubles.push(`${i} ${error?.name}`); }
    return { troubles, count: await store.count(), last: Boolean(await store.get("k11")), first: Boolean(await store.get("k0")) };
  });
  assert.deepEqual([got.troubles, got.last, got.first], [[], true, false], JSON.stringify(got));
  assert.ok(got.count < 12);
  await ctx.close();
});
test("page", "a place the site refuses is asked for once and said so", async () => {
  let refused = 0;
  let first = true;
  const v = await visit({ answer: (url) => { if (!isStreets(url.href)) return null; if (first) { first = false; return null; } refused++; return { status: 400, contentType: "application/json", body: '{"error":"no"}' }; } });
  await v.page.waitForFunction(() => /no map of part/.test(document.querySelector("#notice").innerText));
  await v.page.waitForTimeout(6000);
  assert.ok(refused <= 4, `${refused} requests for four cells`);
  await v.close();
});
test("page", "the browser's store: copies of the older form go, the rest stay", async () => {
  const v = await visit();
  await v.page.waitForFunction(() => window.page.stats().cells === 5);
  const left = await v.page.evaluate(async () => {
    const { browserCache, createNet } = await import("./net.js");
    const cache = browserCache({ name: "form-test" });
    for (const key of ["1|30.2715,-97.7444,560", "0|x", "2|1,2", "3|1,2", "4|1,2", "5|1,2", "k"]) await cache.put({ key, at: 1, scene: new ArrayBuffer(8) });
    const net = createNet({ cache, fetch: async () => new Response("{}", { status: 400 }) });
    await net.cell({ cx: 0, cy: 0, lat: 0.0045, lon: 0.0045, radius: 560 }).catch(() => {});
    return [await cache.count(), Boolean(await cache.get("4|1,2"))];
  });
  assert.deepEqual(left, [1, true]);
  await v.close();
});
test("page", "a block is asked past the browser's own copy, which may be of an older form or broken", async () => {
  // A true server and no `route`: with that Playwright turns the browser's own copies off.
  const lasts = { "cache-control": "public, max-age=3600" };
  const say = (n) => JSON.stringify({ data: { ...JSON.parse(scene).data, notes: [`answer ${n}`] } });
  const s = await fakeServer((path, n) => (path === "/" ? [200, "<!doctype html>", { "content-type": "text/html" }] : path === "/net.js" ? [200, code, { "content-type": "text/javascript" }] : isStreets(path) ? [200, say(n), lasts] : isTiles(path) ? [200, tiles, lasts] : [404, ""]));
  const code = await readFile(join(root, "../map/public/drop/net.js"));
  const ctx = await browser.newContext();
  try {
    const page = await ctx.newPage();
    await page.goto(`${s.api}/`);
    const got = await page.evaluate(async () => {
      const { createNet, memoryCache } = await import("./net.js");
      const place = { cx: 5, cy: 5, lat: 0.0495, lon: 0.0495, radius: 560 };
      const streets = async (net, more) => { const r = await net.cell({ ...place, ...more }); await r.keep(); return JSON.parse(new TextDecoder().decode(r.scene)).data.notes[0]; };
      const net = createNet({ heightsUrl: null, cache: memoryCache() });
      const said = [await streets(net), await streets(net), await streets(net, { fresh: true }), await streets(createNet({ heightsUrl: null, cache: memoryCache() }))];
      // The browser does hold a copy: whoever asks plainly gets it.
      const plain = await (await fetch("/api/world/cell?cx=5&cy=5")).json();
      return [...said, plain.data.notes[0]];
    });
    assert.deepEqual(got, ["answer 1", "answer 1", "answer 2", "answer 3", "answer 3"]);
    assert.deepEqual([s.seen.filter(isStreets).length, s.seen.filter(isTiles).length], [3, 3]);
  } finally { await ctx.close(); s.close(); }
});
test("page", "without the new route the city still opens, says what is missing, and is swapped when the route answers", async () => {
  let up = false;
  const v = await visit({ answer: (url) => (isStreets(url.href) && !up ? { status: 404, body: "{}" } : isOld(url.href) ? { status: 200, contentType: "application/json", body: oldScene } : null) });
  assert.match(await v.page.locator("#notice").innerText(), /Water, green areas, trees and signals have not loaded yet/);
  await v.page.keyboard.press("KeyI");
  assert.match(await v.page.locator("#info").innerText(), /missing in part of what you see/);
  up = true;
  const first = await v.log(() => window.log.added[0].key);
  await v.page.waitForFunction((k) => window.log.added.filter((a) => a.key === k).length === 2, first, { timeout: 25_000 });
  assert.deepEqual(await v.log(() => [window.log.added.find((a, i, all) => i > 0 && a.key === all[0].key).scene, window.log.bad]), [scene.length, 0]);
  await until(async () => !(await v.page.locator("#notice").isVisible()), "the notice to go", 20_000);
  assert.doesNotMatch(await v.page.locator("#info").innerText(), /missing in part of what you see/);
  assert.deepEqual(v.trouble, []);
  await v.close();
});
for (const version of [1, 2, 4]) test("page", `an engine of version ${version} is refused in plain words`, async () => {
  const page = await browser.newPage();
  await page.route(/\/test\.html/, async (route) => route.fulfill({ contentType: "text/html", body: (await readFile(join(root, "../map/public/drop/index.html"), "utf8")).replace("start();\n", `const f = (${fakes})(); f.wasm.abi = () => ${version}; start(f);\n`) }));
  await page.goto(`http://127.0.0.1:${site.port}/drop/test.html?lat=30.2672&lon=-97.7431`);
  await page.locator("#retry").waitFor({ state: "visible" });
  assert.match(await page.locator("#arrival-message").textContent(), /different versions\. Reload the page/);
  await page.close();
});
test("page", "phones: every sheet can be opened, scrolled to its end and closed with a thumb, whatever else is on screen", async () => {
  for (const [width, height] of [[360, 640], [390, 844]]) {
    const v = await visit({ size: { width, height }, context: { hasTouch: true, isMobile: true, deviceScaleFactor: 2 }, before: () => { window.fakeSun = -30; } });
    const { page } = v;
    // The worst case: a message and a hint with a button are up as well.
    await page.evaluate(() => { const n = document.querySelector("#notice"); n.firstElementChild.textContent = "Some ground heights are not answering, so part of the city is missing. Trying again."; n.hidden = false; document.querySelector("#hint").classList.remove("gone"); });
    await page.waitForTimeout(1000);
    /** What a finger at the middle of this element would touch. */
    const reach = (selector) => page.evaluate((q) => { const e = document.querySelector(q); const r = e.getBoundingClientRect(); const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return { hit: e === hit || e.contains(hit), over: hit?.id || hit?.className, w: r.width, h: r.height, inside: r.x >= 0 && r.y >= 0 && r.right <= innerWidth && r.bottom <= innerHeight }; }, selector);
    for (const name of ["time", "info", "help"]) {
      const button = await reach(`#${name}-button`);
      assert.ok(button.hit && button.inside, `${width}: the ${name} button: ${JSON.stringify(button)}`);
      await page.locator(`#${name}-button`).tap();
      assert.ok(await page.locator(`#${name}`).isVisible());
      await page.waitForTimeout(60);
      if (name === "info") await shot(page, `phone-${width}-info`);
      const close = await reach(`#${name} [data-close]`);
      assert.ok(close.hit && close.inside && close.w >= 44 && close.h >= 44, `${width}: closing ${name}: ${JSON.stringify(close)}`);
      const end = await page.evaluate((n) => { const b = document.querySelector(`#${n} .body`); b.scrollTop = 1e6; const r = b.lastElementChild.getBoundingClientRect(); const hit = document.elementFromPoint(r.x + 8, r.bottom - 6); return { seen: r.bottom <= innerHeight, clear: b.contains(hit), over: hit?.id || hit?.className }; }, name);
      assert.ok(end.seen && end.clear, `${width}: the end of ${name}: ${JSON.stringify(end)}`);
      assert.ok((await reach(`#${name} [data-close]`)).hit, `${width}: closing ${name} from its end`);
      await page.locator(`#${name} [data-close]`).tap();
      assert.ok(!(await page.locator(`#${name}`).isVisible()), `${width}: ${name} is closed`);
    }
    const message = await reach("#notice-close");
    assert.ok(message.hit && message.inside, `${width}: closing the message: ${JSON.stringify(message)}`);
    await page.locator("#notice-close").tap();
    assert.ok(!(await page.locator("#notice").isVisible()));
    await tidy(page, width, height);
    assert.deepEqual(v.trouble, []);
    await v.close();
    // The arrival sheet with everything it can hold: all its buttons can be reached.
    const stuck = await visit({ wait: false, size: { width, height }, context: { hasTouch: true, isMobile: true, deviceScaleFactor: 2 }, answer: (url) => (url.pathname === "/api/world/terrain" || isTiles(url.href) ? { status: 400, body: "{}" } : null) });
    await stuck.page.locator("#flat").waitFor({ state: "visible" });
    for (const q of ["#retry", "#flat", "#arrival [data-back]"]) {
      const found = await stuck.page.evaluate((s) => { const e = document.querySelector(s); e.scrollIntoView(); const r = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) && r.bottom <= innerHeight && r.right <= innerWidth; }, q);
      assert.ok(found, `${width}: ${q} on the arrival sheet`);
    }
    await stuck.page.locator("#flat").tap();
    await stuck.page.waitForFunction(() => window.page?.stats().arrived);
    await stuck.close();
  }
});
test("page", "a weak machine is told to draw less, and less motion reaches the renderer", async () => {
  const strong = await visit();
  assert.deepEqual(await strong.log(() => [window.log.detail === window.page.stats().scale, window.log.calm]), [true, false]);
  await strong.page.emulateMedia({ reducedMotion: "reduce" });
  await strong.page.waitForFunction(() => window.log.calm === true);
  await strong.close();
  const phone = await visit({ context: { hasTouch: true, isMobile: true } });
  assert.ok(await phone.log(() => Math.abs(window.log.detail - window.page.stats().scale * 0.6) < 1e-6));
  await phone.close();
});
test("page", "keys", async () => {
  const v = await visit();
  const { page } = v;
  const hold = async (...keys) => { await steps(page); for (const k of keys) await page.keyboard.down(k); await drawn(page); const s = await steps(page); for (const k of keys) await page.keyboard.up(k); await page.waitForTimeout(80); return s.at(-1); };
  assert.deepEqual((await hold("KeyW", "KeyD")).slice(0, 3), [0, 1, 1]);
  assert.deepEqual((await hold("ArrowDown", "Shift")).slice(0, 2), [1, -1]);
  assert.deepEqual((await hold("Space")).filter((_, i) => i === 0 || i === 5), [6, 1]);
  assert.ok((await hold("ArrowRight"))[3] > 0, "right arrow turns right on foot");
  await goBy(page, 1);
  assert.deepEqual((await hold("ArrowRight")).slice(2, 4), [1, 0], "and steers in a car");
  assert.equal(await page.locator("#mode").textContent(), "Driving");
  await steps(page);
  for (const [key, bit] of [["KeyE", 8], ["KeyC", 16], ["KeyF", 32]]) {
    await page.keyboard.press(key, { delay: 120 });
    await drawn(page);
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
  await drawn(v.page);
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
  await drawn(v.page);
  assert.deepEqual((await steps(v.page)).at(-1), [0, 1, 0, 0, 0, 0]);
  await v.page.evaluate(() => { window.pad.axes[1] = 0; window.pad.buttons[2].pressed = true; });
  await drawn(v.page);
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
  await drawn(page);
  const s = await steps(page);
  assert.ok(s.at(-1)[1] > 0.95 && Math.abs(s.at(-1)[2]) < 0.02, `stick ${s.at(-1)}`);
  assert.ok(s.reduce((t, r) => t + r[3], 0) > 0.15, "the other finger turns");
  await touch("touchEnd", []);
  await drawn(page);
  await steps(page);
  await page.locator('[data-do="action"]').tap();
  await drawn(page);
  assert.deepEqual((await steps(page)).map((r) => r[0]), [8]);
  await page.locator('[data-do="run"]').tap();
  assert.equal(await page.locator('[data-do="run"]').getAttribute("aria-pressed"), "true");
  await goBy(page, 2);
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
  const v = await visit({ wait: false, answer: (url) => (isStreets(url.href) && !up ? { status: 400, contentType: "application/json", body: '{"error":"A scene is unavailable at this location."}' } : null) });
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
  const v = await visit({ wait: false, answer: (url) => (url.pathname === "/api/world/terrain" || isTiles(url.href) ? { status: 400, body: "{}" } : null) });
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
  const [first] = v.seen.filter((u) => isStreets(u));
  assert.equal(v.seen.filter((u) => u === first).length, 2);
  await v.close();
});
test("page", "an engine that stops says so, before and after landing", async () => {
  for (const landed of [false, true]) {
    const v = await visit({ wait: landed, answer: landed ? null : (url) => (isStreets(url.href) ? { status: 503, headers: { "retry-after": "30" }, body: "{}" } : null) });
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
  assert.equal(again.seen.filter((u) => isStreets(u)).length, 5);
  await v.close();
});
test("page", "a place with more than the source sends at once says so", async () => {
  const cut = oldScene.toString().replace("Building coverage is partial.", "The scene hit a feature or vertex limit. Some mapped ways are omitted.");
  assert.notEqual(cut, oldScene.toString());
  const v = await visit({ answer: (url) => (isStreets(url.href) ? { status: 404, body: "{}" } : isOld(url.href) ? { status: 200, contentType: "application/json", body: cut } : null) });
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
  const v = await visit({ wait: false, answer: (url) => (isStreets(url.href) && n++ < 1 ? { status: 503, headers: { "retry-after": "1" }, body: "{}" } : null) });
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
  await goBy(page, 2);
  const cdp = await v.ctx.newCDPSession(page);
  const b = await page.locator('[data-do="sink"]').boundingBox();
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: b.x + 20, y: b.y + 20 }] });
  await drawn(page);
  assert.equal((await steps(page)).at(-1)[5], -1);
  await goBy(page, 0);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await goBy(page, 2);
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
test("page", "outside the US: worldwide heights, no photo asked for, and both told", async () => {
  const v = await visit({ search: "?lat=51.5&lon=-0.1" });
  await v.page.waitForFunction(() => window.page.stats().cells === 5);
  assert.equal(await v.page.locator("#step-photo span").textContent(), "None outside the lower 48 US states: the ground is coloured from the map");
  assert.ok(!(await v.page.locator("#notice").isVisible()), "nothing is missing");
  assert.match(await v.page.locator("#credit").innerText(), /OpenStreetMap contributors · Ground: Terrain Tiles/);
  await v.page.keyboard.press("KeyI");
  const info = await v.page.locator("#info").innerText();
  assert.match(info, /Terrain Tiles \(AWS Open Data; sources credited by Tilezen Joerd\)/);
  assert.match(info, /No photo: USDA photographs only the lower 48 US states/);
  assert.ok(!info.includes("USGS 3DEP"), "no credit for what is not there");
  assert.deepEqual(v.seen.filter((u) => /op=naip|collection=naip|\/terrain\?lat|scene/.test(u)), []);
  assert.ok((await v.log(() => window.log.added)).every((a) => a.terrain > 10_000));
  assert.deepEqual(v.trouble, []);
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
  await page.waitForFunction(() => window.page.stats().cells === 5 && window.log.photos.length >= 5);
  await page.evaluate(() => { const gl = document.querySelector("#view").getContext("webgl2"); window.ext = gl.getExtension("WEBGL_lose_context"); window.log.cells.clear(); window.log.photos.length = 0; window.ext.loseContext(); });
  await until(async () => /Bringing it back/.test(await page.locator("#notice").innerText()), "the message about the lost picture");
  const stood = await v.log(() => window.page.stats().frames);
  await page.waitForTimeout(150);
  assert.equal(await v.log(() => window.page.stats().frames), stood);
  await page.evaluate(() => window.ext.restoreContext());
  await page.waitForFunction(() => window.log.looks === 2 && window.log.cells.size === 5 && window.log.photos.length >= 5);
  assert.equal(await v.log(() => window.log.bad), 0);
  assert.equal(await v.log(() => window.log.disposed), 1, "the old renderer does not come back beside the new one");
  assert.deepEqual(await v.log(() => [window.log.removed.length, window.page.status().cells]), [0, 5], "each cell stands until its new self does, and there is never more than one of it");
  assert.deepEqual(v.trouble, []);
  await v.close();
});
test("page", "buildings that failed are asked for again and the cell is swapped", async () => {
  const poor = scene.toString().replace("Building coverage is partial.", "Building footprints are unavailable for this scene; the road network is retained.");
  let n = 0;
  const v = await visit({ answer: (url) => (isStreets(url.href) && n++ < 1 ? { status: 200, body: poor } : null) });
  await v.page.waitForFunction(() => window.page.stats().cells === 5);
  assert.match(await v.page.locator("#notice").innerText(), /outlines have not loaded yet/);
  const key = await v.log(() => window.log.added[0].key);
  await v.page.waitForFunction((k) => window.log.added.filter((a) => a.key === k).length === 2, key, { timeout: 25_000 });
  await v.page.waitForFunction((k) => window.log.photos.filter((p) => p[0] === k).length === 2, key);
  // The poor one stood until the full one did, so nothing was ever taken away.
  assert.deepEqual(await v.log(() => [window.log.removed, window.page.status().cells, window.log.bad]), [[], 5, 0]);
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
  const v = await visit({ answer: (url) => (isStreets(url.href) && slow.n++ % 5 === 4 ? { status: 502, body: "{}" } : null) });
  for (let i = 0; i < 30; i++) { await v.page.evaluate((m) => { window.fakeJump = m; }, i % 7 === 6 ? -3000 : 900); await v.page.waitForTimeout(140); }
  await v.page.waitForFunction(() => window.page.stats().cells === window.log.cells.size && window.page.status().cells === window.log.cells.size && window.log.cells.size >= 5, null, { timeout: 25_000 });
  // By name, not by counting: a block that is given up while it is being built is taken out without ever having been put in.
  const got = await v.log(() => ({ bad: window.log.bad, drawn: [...window.log.cells.keys()].sort(), stands: [...window.log.stands].sort() }));
  assert.equal(got.bad, 0);
  assert.deepEqual(got.drawn, got.stands);
  assert.ok(got.drawn.length <= 25);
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
  // The engine's trees and signals have come through to the drawing.
  await v.page.waitForFunction(() => { const s = window.page.stats(); return s.trees + s.wholeTrees > 0 && s.signals > 0; }, null, { timeout: 15_000 }).catch(async () => assert.fail(JSON.stringify(await v.page.evaluate(() => window.page.stats()))));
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
  const v = await visit({ wait: false, answer: (url) => (isStreets(url.href) && n++ < 1 ? { status: 503, headers: { "retry-after": "2" }, contentType: "application/json", body: '{"error":"busy"}' } : null) });
  await v.page.waitForFunction(() => /Trying again in 2 s \(try 2 of 5\)/.test(document.querySelector("#step-streets").innerText));
  await shot(v.page, "desktop-arrival");
  await v.page.setViewportSize({ width: 390, height: 844 });
  await shot(v.page, "phone-arrival");
  await v.page.waitForFunction(() => window.page?.stats().arrived, null, { timeout: 9000 });
  await v.close();
});

/** Takes in the tests of tools/page/*.mjs. A file that cannot be loaded, or not in 20 seconds, or that brings none, is a failed test; so is anything else in that folder. */
async function pageFiles() {
  const helpers = { browser, origin: `http://127.0.0.1:${site.port}`, visit, until, drawn, goBy, steps, shot, tidy, isStreets, isTiles, isOld, replies: { scene, oldScene, terrain, tiles, photo } };
  for (const file of (await readdir(join(root, "tools/page"))).filter((name) => name !== "README.md" && !name.startsWith(".")).sort()) {
    let brought = 0;
    try {
      assert.ok(file.endsWith(".mjs"), "only .mjs files are run here, and none from a folder inside this one");
      const { default: add } = await within(20_000, import(pathToFileURL(join(root, "tools/page", file))));
      assert.equal(typeof add, "function", "it has no `export default` function that takes the helpers");
      await within(20_000, add({ ...helpers, test: (name, run) => { brought++; test("page", `${file.slice(0, -4)}: ${name}`, run); } }));
      assert.ok(brought, "it brings no test");
    } catch (error) { tests.push([`page: tools/page/${file} cannot be used`, () => { throw error; }]); }
  }
}
/** A page that hangs never answers again, and a test file that imports this one waits for itself. Both end all the same, with a name in the log. */
const within = (ms, work) => { let timer; return Promise.race([work, new Promise((_, no) => { timer = setTimeout(() => no(new Error(`not done after ${ms / 1000} s`)), ms); })]).finally(() => clearTimeout(timer)); };
/** What stood on each open page when a test failed, and the page's own errors: on GitHub the log is all there is to see. */
async function tellPages() {
  for (const page of browser?.contexts().flatMap((c) => c.pages()) ?? []) {
    const words = await within(3000, page.locator("body").innerText()).catch(() => "(it does not answer)");
    const errors = [...await page.pageErrors(), ...(await page.consoleMessages()).filter(isTrouble).map((m) => m.text())];
    console.log(`     page   ${page.url()}\n     shows  ${words.replace(/\s+/g, " ").slice(0, 700)}\n     errors ${[...new Set(errors.map((e) => e.stack ?? e))].slice(0, 5).join("\n            ") || "none"}`);
  }
}

await mkdir(join(root, "out/page"), { recursive: true });
let failed = 0;
try {
  if (only !== "net") { browser = await launch([NOWHERE]); console.log(`in Chrome ${browser.version()}`); site = await serve(); await pageFiles(); }
  for (const [name, run] of tests) {
    const began = Date.now();
    try { await within(120_000, run()); console.log(`ok   ${name} (${Date.now() - began} ms)`); }
    catch (error) { failed++; console.log(`FAIL ${name}\n${error.stack}`); await tellPages().catch((e) => console.log(e.message)); for (const c of browser?.contexts() ?? []) await c.close(); }
  }
} finally {
  await browser?.close();
  site?.close();
}
console.log(`${tests.length - failed} passed, ${failed} failed, 0 skipped`);
if (!tests.length) console.log(`No test is called "${process.argv.slice(2).join(" ")}", so nothing was tested.`);
process.exitCode = failed || !tests.length ? 1 : 0;
