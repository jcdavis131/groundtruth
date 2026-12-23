// Everything that crosses the network: streets and ground heights for a cell, aerial photos, weather, and the wasm file.
// No page elements are touched here. Clocks, waits, fetch and the cache can be passed in, so tests need no real time.

const DAY = 86_400_000;
export const CACHE_DAYS = 7;
export const CACHE_CELLS = 60;
/** Goes before every stored key. Change it when what is stored, or what the engine makes of it, changes. */
const CACHE_FORM = "1|";
/** The site's terrain route only covers this window (west, south, east, north); outside it "unavailable" is final. */
const HEIGHTS_BOX = [-125, 24, -66, 50];
const TILES = "https://planetarycomputer.microsoft.com/api/data/v1/item/tiles/WebMercatorQuad";
/** USGS answers browsers directly. Asking it here leaves the site's own route, which rests for a minute after any refusal, as the second way. */
const USGS = "https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage";
const GRID = 129;
const PHOTO_CREDIT = "USDA Farm Service Agency, National Agriculture Imagery Program (NAIP), via Microsoft Planetary Computer";
/** NAIP photos are cut on this grid of degrees, with a margin of about 300 m. */
const QUAD = 0.0625;

/** kind: busy (429 or a long Retry-After), offline, timeout, server (5xx), rejected (other 4xx), bad-reply. */
export class NetError extends Error {
  constructor(kind, message, { status = 0, retryAfterMs = 0, cause } = {}) {
    super(message, { cause });
    this.name = "NetError";
    this.kind = kind;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

/** Retry-After in ms: seconds or an HTTP date; 0 when absent or unreadable. */
export function retryAfterMs(value, now) {
  if (!value) return 0;
  if (/^\s*\d+(\.\d+)?\s*$/.test(value)) return Number(value) * 1000;
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - now) : 0;
}

export function sleep(ms, signal) {
  return new Promise((ok, no) => {
    if (signal?.aborted) return no(signal.reason);
    const stop = () => { clearTimeout(timer); no(signal.reason); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort", stop); ok(); }, ms);
    signal?.addEventListener("abort", stop, { once: true });
  });
}

/** At most `limit` holders at once, first come first served; a cancelled waiter leaves the line. */
export function gate(limit) {
  let held = 0;
  const line = [];
  // A waiter takes over the leaver's place, so a newcomer cannot slip in between.
  const release = () => { const next = line.shift(); if (next) next(); else held--; };
  return async (signal) => {
    signal?.throwIfAborted();
    if (held >= limit) {
      await new Promise((ok, no) => {
        const go = () => { signal?.removeEventListener("abort", leave); ok(); };
        const leave = () => { line.splice(line.indexOf(go), 1); no(signal.reason); };
        line.push(go);
        signal?.addEventListener("abort", leave, { once: true });
      });
    } else held++;
    let done = false;
    return () => { if (!done) { done = true; release(); } };
  };
}

const asked = (request) => new Promise((ok, no) => { request.onsuccess = () => ok(request.result); request.onerror = () => no(request.error); });

/** Cell replies in IndexedDB; the oldest go once there are more than `cap`. */
export function browserCache({ name = "drop-cells", cap = CACHE_CELLS } = {}) {
  let opening;
  const open = () => (opening ??= new Promise((ok, no) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => request.result.createObjectStore("cells", { keyPath: "key" }).createIndex("at", "at");
    request.onsuccess = () => { request.result.onversionchange = () => request.result.close(); ok(request.result); };
    request.onerror = () => no(request.error);
  }));
  const store = async (mode) => (await open()).transaction("cells", mode).objectStore("cells");
  return {
    get: async (key) => asked((await store("readonly")).get(key)),
    async put(entry) {
      const cells = await store("readwrite");
      cells.put(entry);
      const extra = (await asked(cells.count())) - cap;
      if (extra > 0) for (const key of await asked(cells.index("at").getAllKeys(null, extra))) cells.delete(key);
      await new Promise((ok, no) => { cells.transaction.oncomplete = ok; cells.transaction.onerror = cells.transaction.onabort = () => no(cells.transaction.error); });
    },
    remove: async (key) => asked((await store("readwrite")).delete(key)),
    count: async () => asked((await store("readonly")).count()),
  };
}

/** Used where the browser has no IndexedDB, for this visit only. */
export function memoryCache(cap = 12) {
  const kept = new Map();
  return {
    get: async (key) => kept.get(key),
    async put(entry) {
      kept.delete(entry.key);
      kept.set(entry.key, entry);
      while (kept.size > cap) kept.delete(kept.keys().next().value);
    },
    remove: async (key) => { kept.delete(key); },
    count: async () => kept.size,
  };
}

/** WMO weather code to plain words and to what the picture needs. Visibility is our estimate from the code. */
export function readWeather(point, source) {
  const code = point.weatherCode;
  const has = (...ranges) => code != null && ranges.some(([a, b]) => code >= a && code <= b);
  const rain = has([51, 67], [80, 82], [95, 99]);
  const snow = has([71, 77], [85, 86]);
  const fog = has([45, 48]);
  const heavy = has([65, 65], [67, 67], [75, 75], [82, 82], [86, 86], [95, 99]);
  const cloudFromCode = code == null ? null : code === 0 ? 0 : code === 1 ? 0.25 : code === 2 ? 0.5 : 1;
  const cloud = point.cloudCoverPct != null ? point.cloudCoverPct / 100 : cloudFromCode;
  const words = fog ? "Fog" : has([95, 99]) ? "Thunderstorm" : snow ? "Snow" : has([51, 57]) ? "Drizzle" : rain ? (heavy ? "Heavy rain" : "Rain")
    : cloud == null ? (point.conditions || "Weather") : cloud < 0.15 ? "Clear" : cloud < 0.6 ? "Partly cloudy" : cloud < 0.9 ? "Mostly cloudy" : "Overcast";
  return {
    cloud: Math.min(1, Math.max(0, cloud ?? 0.3)), cloudKnown: cloud != null,
    wet: rain ? (heavy ? 1 : 0.7) : (point.precipMm ?? 0) > 0 && !snow ? 0.5 : 0,
    visibilityM: fog ? 700 : snow ? 3000 : rain ? (heavy ? 4000 : 9000) : 30_000,
    wind: point.windMs ?? 0, tempC: point.tempC, words, time: point.time,
    source: source === "open-meteo" ? "Open-Meteo" : point.source || source || "source not named", station: point.station ?? null,
  };
}

const tileX = (lon, n) => ((lon + 180) / 360) * n;
const tileY = (lat, n) => { const s = Math.sin((lat * Math.PI) / 180); return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n; };
const lonOf = (x, n) => (x / n) * 360 - 180;
const latOf = (y, n) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;

/** Where each map tile lands on a `size` pixel square over [w, s, e, n], row 0 at the north edge. */
export function tilePlan([w, s, e, n], size, z) {
  const count = 2 ** z;
  const [x0, x1, y0, y1] = [tileX(w, count), tileX(e, count), tileY(n, count), tileY(s, count)];
  const px = (x) => Math.round(((x - x0) / (x1 - x0)) * size);
  const py = (y) => Math.round(((y - y0) / (y1 - y0)) * size);
  const plan = [];
  for (let y = Math.floor(y0); y < y1; y++) {
    for (let x = Math.floor(x0); x < x1; x++) {
      plan.push({ x, y, z, lon: lonOf(x + 0.5, count), lat: latOf(y + 0.5, count), left: px(x), top: py(y), width: px(x + 1) - px(x), height: py(y + 1) - py(y) });
    }
  }
  return plan;
}

/** The wasm file, also when the server names its type wrongly. */
export async function loadWasm(url, imports = {}, get = (u) => fetch(u)) {
  let reply;
  try { reply = await get(url); } catch (cause) { throw new NetError("offline", "The city engine did not load. Check the connection and try again.", { cause }); }
  if (!reply.ok) throw new NetError("server", `The city engine did not load (${reply.status}).`, { status: reply.status });
  // Streaming refuses the type with anything after it, such as a charset.
  if (/^\s*application\/wasm\s*$/i.test(reply.headers.get("content-type") ?? "")) return (await WebAssembly.instantiateStreaming(reply, imports)).instance;
  return (await WebAssembly.instantiate(await reply.arrayBuffer(), imports)).instance;
}

const text = new TextDecoder();
const between = (s, pattern) => pattern.exec(s)?.[1] ?? null;

function readScene(bytes) {
  const s = text.decode(bytes);
  if (!s.includes('"schema":"arxiviq.scene/')) throw new NetError("bad-reply", "The street source sent something that is not a scene.");
  return {
    osmDate: between(s, /"observedAt":"([^"]+)"/),
    // Buildings can come from a copy of the map with a date of its own.
    buildingsDate: between(s, /OSM database date (\d{4}-\d\d-\d\dT[\d:]+Z)/),
    fetchedAt: Number(between(s, /"fetchedAt":(\d+)/)) || null,
    noRoads: /"roads":\s*\[\s*\]/.test(s),
    noBuildings: /"buildings":\s*\[\s*\]/.test(s),
    // The site sends at most 1,200 buildings and 800 streets a reply.
    cutShort: s.includes("hit a feature or vertex limit"),
    buildingsFailed: s.includes("Building footprints are unavailable for this scene"),
  };
}

function readTerrain(bytes) {
  const s = text.decode(bytes);
  if (!s.includes('"schema":"arxiviq.terrain/')) throw new NetError("bad-reply", "The height source sent something that is not terrain.");
  const none = s.includes("did not return bare-earth elevation samples");
  return { state: none ? "none" : between(s, /"status":"(ready|partial|stale|unavailable)"/) ?? "unavailable", fetchedAt: Number(between(s, /"fetchedAt":(\d+)/)) || null,
    notCovered: s.includes("is available for bounded windows in the contiguous United States") };
}

/** The USGS picture of `radius` metres around a place, with a margin, as 32-bit heights in metres above NAVD88. */
export function heightsAddress(base, { lat, lon, radius }) {
  const dy = (radius * 1.03) / 111_000;
  const dx = dy / Math.cos((lat * Math.PI) / 180);
  const q = new URLSearchParams({
    f: "image", format: "tiff", pixelType: "F32", bboxSR: "4326", imageSR: "4326", bbox: [lon - dx, lat - dy, lon + dx, lat + dy].map((v) => v.toFixed(6)).join(","),
    size: `${GRID},${GRID}`, renderingRule: '{"rasterFunction":"None"}', compression: "None", adjustAspectRatio: "false", interpolation: "RSP_BilinearInterpolation",
  });
  return `${base}?${q}`;
}

/** Reads the one kind of TIFF asked for above: a single uncompressed band of 32-bit floats, north up, in degrees. Anything else is refused. */
export function readTiff(bytes) {
  const no = (why) => { throw new NetError("bad-reply", `The USGS heights could not be read: ${why}.`); };
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  try {
    const little = v.getUint16(0) === 0x4949;
    if ((!little && v.getUint16(0) !== 0x4d4d) || v.getUint16(2, little) !== 42) no("not a TIFF");
    const at = v.getUint32(4, little);
    const SIZE = { 2: 1, 3: 2, 4: 4, 12: 8 };
    const tags = new Map();
    if (v.getUint16(at, little) > 128) no("its list of contents");
    for (let i = 0; i < v.getUint16(at, little); i++) {
      const e = at + 2 + i * 12;
      const [tag, type, count] = [v.getUint16(e, little), v.getUint16(e + 2, little), v.getUint32(e + 4, little)];
      if (!SIZE[type] || count > 4096) continue;
      const from = SIZE[type] * count <= 4 ? e + 8 : v.getUint32(e + 8, little);
      tags.set(tag, Array.from({ length: count }, (_, k) => { const o = from + k * SIZE[type]; return type === 2 ? v.getUint8(o) : type === 3 ? v.getUint16(o, little) : type === 4 ? v.getUint32(o, little) : v.getFloat64(o, little); }));
    }
    const one = (tag, other) => tags.get(tag)?.[0] ?? other;
    const [width, height] = [one(256), one(257)];
    if (!(width >= 2 && width <= 1024 && height >= 2 && height <= 1024)) no("its size");
    if (one(258) !== 32 || one(339) !== 3 || one(259, 1) !== 1 || one(277, 1) !== 1 || one(317, 1) !== 1) no("its number format");
    const [tileW, tileH] = [one(322, width), one(323, one(278, height))];
    const starts = tags.get(324) ?? tags.get(273);
    const across = Math.ceil(width / tileW);
    if (!starts || starts.length < across * Math.ceil(height / tileH)) no("its blocks");
    const lengths = tags.get(325) ?? tags.get(279);
    if (!lengths || lengths.length < starts.length) no("its blocks");
    // A block with no place in the file is one USGS has nothing for.
    const empty = starts.map((start, i) => start === 0 || lengths[i] === 0);
    if (starts.some((start, i) => !empty[i] && (start < 8 || start + lengths[i] > v.byteLength))) no("its blocks");
    const nothing = Number.parseFloat(String.fromCharCode(...(tags.get(42113) ?? [])));
    const heights = new Array(width * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const block = Math.floor(y / tileH) * across + Math.floor(x / tileW);
        const inside = ((y % tileH) * tileW + (x % tileW)) * 4;
        if (empty[block]) { heights[y * width + x] = null; continue; }
        if (inside + 4 > lengths[block]) no("its blocks");
        const o = starts[block] + inside;
        const h = v.getFloat32(o, little);
        // Nothing on land is outside these; the file's own "no data" is about -3.4e38.
        heights[y * width + x] = h === nothing || !(h > -500 && h < 9000) ? null : Math.round(h * 100) / 100;
      }
    }
    const [tie, step] = [tags.get(33922), tags.get(33550)];
    if (!tie || !step || !(step[0] > 0 && step[1] > 0)) no("its place");
    // Key 1025: 1 when a pixel is an area, so that its sample is half a pixel in.
    const keys = tags.get(34735) ?? [];
    let half = 0.5;
    for (let i = 4; i + 3 < keys.length; i += 4) if (keys[i] === 1025 && keys[i + 3] === 2) half = 0;
    const [west, north] = [tie[3] + (half - tie[0]) * step[0], tie[4] - (half - tie[1]) * step[1]];
    return { width, height, bbox: [west, north - (height - 1) * step[1], west + (width - 1) * step[0], north], elevationsM: heights };
  } catch (error) {
    return error instanceof NetError ? (() => { throw error; })() : no("it is cut short");
  }
}

/** USGS heights in the layout of the site's own terrain route, which is what the engine reads. */
export function terrainFromTiff(bytes, { lat, lon, radius }, now) {
  const grid = readTiff(bytes);
  const [dy, [w, s, e, n]] = [radius / 111_400, grid.bbox];
  const dx = dy / Math.cos((lat * Math.PI) / 180);
  if (w > lon - dx || e < lon + dx || s > lat - dy || n < lat + dy) throw new NetError("bad-reply", "The USGS heights are of another place.");
  const missing = grid.elevationsM.reduce((sum, h) => sum + (h === null), 0);
  if (missing === grid.elevationsM.length) return { state: "none", fetchedAt: now, notCovered: false };
  const state = missing ? "partial" : "ready";
  return { state, fetchedAt: now, notCovered: false, bytes: new TextEncoder().encode(JSON.stringify({ data: { schema: "arxiviq.terrain/1", status: state, fetchedAt: now, grid } })) };
}

/**
 * onProgress({step: "streets"|"heights"|"photo"|"weather", state: "start"|"wait"|"done"|"failed", ...}).
 * cell() answers { scene, terrain, terrainNote, about }; about.heights is ready, partial, stale, outside or failed.
 */
export function createNet({
  api = "", onProgress = () => {}, fetch: get = (url, init) => fetch(url, init), wait = sleep, now = Date.now, random = Math.random,
  cache = globalThis.indexedDB ? browserCache() : memoryCache(), timeoutMs = 58_000, attempts = 5, firstWaitMs = 1500, longestWaitMs = 60_000,
  heightsUrl = USGS, heightsMs = 50_000,
} = {}) {
  // The site's street source works on one place at a time and refuses the rest.
  const sceneGate = gate(1);
  const heightGate = gate(2);
  const tileGate = gate(8);
  const skyGate = gate(1);
  /** After a Retry-After nobody asks that source again before this time. */
  const quietUntil = { streets: 0, heights: 0, usgs: 0, photo: 0, weather: 0 };
  /** One half of a cell whose other half has not come yet, so that the next try asks only for what is missing. */
  const halves = new Map();
  const keepHalf = (key, name, got) => {
    const both = halves.get(key) ?? {};
    halves.delete(key);
    halves.set(key, { ...both, [name]: got });
    while (halves.size > 16) halves.delete(halves.keys().next().value);
  };
  const quads = new Map();
  /** USGS did not answer in time: nobody asks it before this time. */
  let usgsHangs = 0;

  async function once(url, signal, within = timeoutMs) {
    const stop = new AbortController();
    const cancel = () => stop.abort(signal.reason);
    signal?.throwIfAborted();
    signal?.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(() => stop.abort(new NetError("timeout", "The source took too long to answer.")), Math.min(within, timeoutMs));
    try {
      const reply = await get(url, { signal: stop.signal });
      return { reply, body: new Uint8Array(await reply.arrayBuffer()) };
    } catch (error) {
      if (stop.signal.aborted) throw stop.signal.reason;
      throw new NetError("offline", "The connection failed.", { cause: error });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
    }
  }

  function refusal({ reply, body }) {
    let said = null;
    if (body.length < 4096) try { said = JSON.parse(text.decode(body)).error; } catch { said = null; }
    const { status } = reply;
    const kind = status === 429 || status === 503 ? "busy" : status >= 500 ? "server" : "rejected";
    return new NetError(kind, typeof said === "string" && said ? said : `The source answered with error ${status}.`, { status, retryAfterMs: retryAfterMs(reply.headers.get("retry-after"), now()) });
  }

  /** Asks until `read` accepts the reply. Waits grow, and are never shorter than the server's own Retry-After. */
  async function ask(url, { step, key, signal, through, read, tries = attempts, source = step, within }) {
    for (let attempt = 1; ; attempt++) {
      let leave;
      // Looked at again once inside: a refusal may have come while this one stood in line.
      for (;;) {
        const quiet = quietUntil[source] - now();
        if (quiet <= 0 && leave) break;
        leave?.();
        leave = null;
        if (quiet > longestWaitMs) throw new NetError("busy", "The source asked us to wait.", { retryAfterMs: quiet });
        if (quiet > 0) await wait(quiet, signal);
        leave = await through(signal);
      }
      let failure;
      try {
        const answer = await once(url, signal, within);
        if (!answer.reply.ok) throw refusal(answer);
        return { bytes: answer.body, ...read(answer.body) };
      } catch (error) {
        if (!(error instanceof NetError)) throw error;
        failure = error;
      } finally { leave(); }
      // The street source rests for up to a minute after a refusal but does not say so: every cell waits, not only this one.
      if (source === "streets" && failure.status === 503) failure.retryAfterMs ||= 8000 * attempt;
      if (failure.retryAfterMs) quietUntil[source] = Math.max(quietUntil[source], now() + failure.retryAfterMs);
      if (failure.kind === "rejected" || attempt >= tries || failure.retryAfterMs > longestWaitMs) throw failure;
      const ms = Math.max(failure.retryAfterMs, Math.min(20_000, firstWaitMs * 2 ** (attempt - 1)) * (0.8 + 0.4 * random()));
      onProgress({ step, key, state: "wait", attempt, tries, waitMs: ms, kind: failure.kind, status: failure.status, message: failure.message });
      await wait(ms, signal);
    }
  }

  async function streets(query, key, signal) {
    onProgress({ step: "streets", key, state: "start" });
    try {
      const got = await ask(`${api}/api/world/scene?${query}`, { step: "streets", key, signal, through: sceneGate, read: readScene });
      onProgress({ step: "streets", key, state: "done" });
      return got;
    } catch (error) {
      if (error instanceof NetError) onProgress({ step: "streets", key, state: "failed", kind: error.kind, status: error.status, message: error.message });
      throw error;
    }
  }

  /** Answers with a state: ready, partial, stale, none (USGS has no heights there), outside or failed. Never a NetError. */
  async function heights({ lat, lon, radius }, query, key, signal) {
    const [w, s, e, n] = HEIGHTS_BOX;
    const covered = lon > w && lon < e && lat > s && lat < n;
    onProgress({ step: "heights", key, state: "start" });
    // Two sources that both hang must not hold the visitor for minutes.
    const both = new AbortController();
    const cancel = () => both.abort(signal.reason);
    signal.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(() => both.abort(new NetError("timeout", "Ground heights took too long to answer.")), heightsMs);
    const read = (bytes) => {
      const got = readTerrain(bytes);
      if (got.state === "unavailable" && covered && !got.notCovered) throw new NetError("server", "USGS heights are not answering right now.");
      return got;
    };
    const place = { lat, lon, radius };
    const site = (tries) => ask(`${api}/api/world/terrain?${query}`, { step: "heights", key, signal: both.signal, through: heightGate, read, tries });
    // One turn at USGS, queue, waits and tries together, leaves the site's route most of the time. One that hangs is left alone for a minute.
    const direct = async () => {
      const turn = new AbortController();
      const end = () => turn.abort(both.signal.reason);
      both.signal.addEventListener("abort", end, { once: true });
      const bell = setTimeout(() => turn.abort(new NetError("timeout", "USGS took too long to answer.")), heightsMs * 0.4);
      try { return await usgs(turn.signal); } catch (error) {
        if (error instanceof NetError && error.kind === "timeout" && !both.signal.aborted) usgsHangs = now() + 60_000;
        throw error;
      } finally {
        clearTimeout(bell);
        both.signal.removeEventListener("abort", end);
      }
    };
    const usgs = (signal) => ask(heightsAddress(heightsUrl, place), { step: "heights", source: "usgs", key, signal, through: heightGate, read: (bytes) => terrainFromTiff(bytes, place, now()), tries: Math.min(3, attempts), within: 15_000 });
    const either = async () => {
      // USGS drops connections in bursts, so it gets a second turn after the site's route.
      for (const way of [direct, () => site(1), direct]) {
        if (now() < usgsHangs) break;
        try { return await way(); } catch (error) { if (!(error instanceof NetError) || both.signal.aborted) throw error; }
      }
      return site(now() < usgsHangs ? 3 : 1);
    };
    try {
      const got = await (covered && heightsUrl ? either() : site(Math.min(4, attempts)));
      const outside = got.state === "unavailable";
      const none = got.state === "none";
      onProgress({ step: "heights", key, state: "done", outside, none });
      return outside || none ? { bytes: null, state: none ? "none" : "outside", note: none ? "USGS has no ground heights here, as over open water." : "There are no measured ground heights here: the source covers the contiguous United States.", fetchedAt: got.fetchedAt }
        : { ...got, note: got.state === "partial" ? "Some ground heights are missing in this cell." : got.state === "stale" ? "Ground heights are from an earlier reply." : "" };
    } catch (error) {
      if (!(error instanceof NetError)) throw error;
      onProgress({ step: "heights", key, state: "failed", kind: error.kind, status: error.status, message: error.message });
      return { bytes: null, state: "failed", note: `Ground heights did not load: ${error.message}`, fetchedAt: null, retryAfterMs: error.retryAfterMs };
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
    }
  }

  /** Heights being fetched, by cell. A second try joins the first; when nobody waits and a caller cancels, the request stops. */
  const flights = new Map();
  function sharedHeights(place, query, key, signal) {
    let flight = flights.get(key);
    if (!flight) {
      const stop = new AbortController();
      flight = { stop, waiting: new Set() };
      const mine = flight;
      const landed = () => { if (flights.get(key) === mine) flights.delete(key); };
      flight.promise = heights(place, query, key, stop.signal).then((got) => { if (got.state !== "failed") keepHalf(key, "ground", got); return got; }).finally(landed);
      flight.landed = landed;
      flights.set(key, flight);
    }
    const { promise, stop, waiting, landed } = flight;
    const me = {};
    waiting.add(me);
    const got = new Promise((ok, no) => {
      const leave = () => {
        waiting.delete(me);
        if (!waiting.size) { landed(); stop.abort(signal.reason); }
        no(signal.reason);
      };
      signal?.addEventListener("abort", leave, { once: true });
      promise.then(ok, no).finally(() => signal?.removeEventListener("abort", leave));
    });
    got.catch(() => {});
    // Streets that fail leave the heights running for the next try, but no longer hold them.
    return { got, rest: () => waiting.delete(me) };
  }

  /** Lowest measured ground of the cells seen this visit. */
  const lows = new Map();
  function learnLow(place, key, bytes) {
    if (lows.has(key)) return;
    try {
      let low = Infinity;
      const reply = JSON.parse(text.decode(bytes));
      for (const h of (reply.data ?? reply).grid.elevationsM) if (h !== null && h < low) low = h;
      if (Number.isFinite(low)) lows.set(key, { ...place, low });
    } catch { /* the engine reports a reply it cannot read */ }
  }
  /** Flat ground where nothing is measured, level with the lowest ground of the nearest measured cell; sea level when there is none yet. */
  function levelGround({ lat, lon, radius }) {
    let [level, nearest] = [0, Infinity];
    const squeeze = Math.cos((lat * Math.PI) / 180);
    for (const c of lows.values()) { const d = Math.hypot(c.lat - lat, (c.lon - lon) * squeeze); if (d < nearest) [nearest, level] = [d, c.low]; }
    const dy = (radius * 1.03) / 111_000;
    const dx = dy / squeeze;
    const grid = { width: 2, height: 2, bbox: [lon - dx, lat - dy, lon + dx, lat + dy], elevationsM: [level, level, level, level] };
    return new TextEncoder().encode(JSON.stringify({ data: { schema: "arxiviq.terrain/1", status: "partial", grid } }));
  }

  /** `flat` leaves heights out altogether; `fresh` passes the cache by, for a kept reply that turned out to be broken. Streets that fail throw NetError; heights that fail come back as null with a note.
   * Call `keep()` on the answer once the engine has taken it: only then is it stored for later visits. */
  async function cell({ lat, lon, radius, flat = false, fresh = false }, signal) {
    signal?.throwIfAborted();
    const place = { lat, lon, radius };
    const key = `${lat},${lon},${radius}`;
    const query = `lat=${lat}&lon=${lon}&radius=${radius}`;
    let kept = null;
    if (!fresh) try { kept = await cache.get(CACHE_FORM + key); } catch (error) { onProgress({ step: "cache", key, state: "failed", message: String(error?.message ?? error) }); }
    signal?.throwIfAborted();
    if (kept && now() - kept.at > CACHE_DAYS * DAY) kept = null;
    if (fresh) halves.delete(key);
    const half = halves.get(key);
    const sceneFrom = () => { onProgress({ step: "streets", key, state: "done", cached: true }); return { bytes: new Uint8Array(kept.scene), ...kept.streets }; };
    const heightsFrom = () => { onProgress({ step: "heights", key, state: "done", cached: true, outside: kept.heights.state === "outside", none: kept.heights.state === "none" }); return { bytes: kept.terrain && new Uint8Array(kept.terrain), ...kept.heights }; };
    let shared = null;
    const ownHeights = () => { shared = sharedHeights(place, query, key, signal); return shared.got; };
    let scene;
    let ground;
    try {
      [scene, ground] = await Promise.all([
        kept ? sceneFrom() : half?.scene ?? streets(query, key, signal).then((got) => { if (!got.buildingsFailed) keepHalf(key, "scene", got); return got; }),
        flat ? { bytes: null, state: "flat", note: "Ground heights were left out.", fetchedAt: null } : kept?.heights ? heightsFrom() : half?.ground ?? ownHeights(),
      ]);
    } finally { shared?.rest(); }
    const settled = ["ready", "partial", "outside", "none"].includes(ground.state);
    const { bytes: sceneBytes, ...streetFacts } = scene;
    if (!streetFacts.buildingsFailed && ground.state !== "failed") halves.delete(key);
    const { bytes: groundBytes, ...groundFacts } = ground;
    if (groundBytes) learnLow(place, key, groundBytes);
    const keep = async () => {
      // A reply without its buildings is a bad day at the source, not something to keep for a week.
      if (streetFacts.buildingsFailed || (kept && (kept.heights || !settled))) return;
      const entry = { key: CACHE_FORM + key, at: kept?.at ?? now(), scene: sceneBytes.slice().buffer, streets: streetFacts, terrain: settled ? groundBytes?.slice().buffer ?? null : null, heights: settled ? groundFacts : null };
      try { await cache.put(entry); } catch (error) { onProgress({ step: "cache", key, state: "failed", message: String(error?.message ?? error) }); }
    };
    return { scene: sceneBytes, terrain: ground.state === "none" ? levelGround(place) : groundBytes, terrainNote: ground.note, keep, about: { ...streetFacts, cached: Boolean(kept), heights: ground.state, heightsFetchedAt: ground.fetchedAt, retryAfterMs: ground.retryAfterMs ?? 0 } };
  }
  /** Takes stored replies out, after an engine that stopped while they were loaded. */
  const drop = (places) => Promise.allSettled(places.map(({ lat, lon, radius }) => cache.remove(`${CACHE_FORM}${lat},${lon},${radius}`)));

  async function photoItem(lon, lat, signal) {
    const read = (bytes) => { try { return { years: JSON.parse(text.decode(bytes)).data.years }; } catch (cause) { throw new NetError("bad-reply", "The photo index could not be read.", { cause }); } };
    const { years } = await ask(`${api}/api/terrain?op=naip&lon=${lon.toFixed(3)}&lat=${lat.toFixed(3)}`, { step: "photo", signal, through: tileGate, read, tries: 3 });
    const newest = (Array.isArray(years) ? years : []).filter((y) => y.items?.length).sort((a, b) => b.year - a.year)[0];
    return newest ? newest.items[0] : null;
  }
  /** One index lookup per photo sheet, shared by the cells on it. */
  function sheet(lon, lat, signal) {
    const [i, j] = [Math.floor(lon / QUAD), Math.floor(lat / QUAD)];
    const name = `${i},${j}`;
    if (!quads.has(name)) {
      // Not tied to one caller's signal: other cells wait for the same answer.
      quads.set(name, photoItem((i + 0.5) * QUAD, (j + 0.5) * QUAD).catch((error) => { quads.delete(name); throw error; }));
    }
    return new Promise((ok, no) => {
      const stop = () => no(signal.reason);
      if (signal?.aborted) return stop();
      signal?.addEventListener("abort", stop, { once: true });
      quads.get(name).then(ok, no).finally(() => signal?.removeEventListener("abort", stop));
    });
  }

  /** null where this photo has no picture (the host answers 404 or 424 outside its edge). */
  async function photoTile(item, { x, y, z }, signal) {
    const url = `${TILES}/${z}/${x}/${y}@2x.jpg?collection=naip&item=${encodeURIComponent(item.id)}&assets=image&asset_bidx=image%7C1,2,3`;
    try {
      const { bytes } = await ask(url, { step: "photo", signal, through: tileGate, tries: 3, read: () => ({}) });
      return await createImageBitmap(new Blob([bytes], { type: "image/jpeg" }));
    } catch (error) {
      if (error instanceof NetError && (error.status === 404 || error.status === 424)) return null;
      throw error;
    }
  }

  /** A square picture of [w, s, e, n], row 0 at the north edge; clear where there is no photo. Below 2048 pixels the coarser tiles are enough. */
  async function aerial(bounds, signal, { size = 2048 } = {}) {
    const step = "photo";
    onProgress({ step, state: "start" });
    try {
      const plan = tilePlan(bounds, size, size >= 2048 ? 17 : 16);
      const canvas = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(size, size) : Object.assign(document.createElement("canvas"), { width: size, height: size });
      const pen = canvas.getContext("2d");
      const dates = new Set();
      let [done, missing] = [0, 0];
      let trouble = null;
      let seconds = 4;
      await Promise.all(plan.map(async (tile) => {
        let picture = null;
        try {
          let item = await sheet(tile.lon, tile.lat, signal);
          if (item) picture = await photoTile(item, tile, signal);
          // This sheet stops short of the tile: ask once more at the tile itself, a few times a cell at most.
          if (item && !picture && seconds-- > 0) {
            const own = await photoItem(tile.lon, tile.lat, signal);
            if (own && own.id !== item?.id) { item = own; picture = await photoTile(own, tile, signal); }
          }
          if (picture) dates.add(item.date);
        } catch (error) {
          if (signal?.aborted) throw signal.reason;
          trouble = error;
        }
        signal?.throwIfAborted();
        if (picture) { pen.drawImage(picture, tile.left, tile.top, tile.width, tile.height); picture.close(); } else missing++;
        onProgress({ step, state: "part", done: ++done, total: plan.length });
      }));
      if (missing === plan.length) throw trouble ?? new NetError("rejected", "There is no USDA aerial photo of this place.", { status: 404 });
      const days = [...dates].sort();
      onProgress({ step, state: "done", missing });
      return { bitmap: canvas.transferToImageBitmap ? canvas.transferToImageBitmap() : canvas, date: days.at(-1), dates: days, credit: PHOTO_CREDIT, missing, tiles: plan.length };
    } catch (error) {
      if (!signal?.aborted) onProgress({ step, state: "failed", kind: error.kind ?? "bad-reply", message: error.message });
      throw error;
    }
  }

  async function weather(lat, lon, signal) {
    const read = (bytes) => {
      let reply = null;
      try { reply = JSON.parse(text.decode(bytes)); } catch { reply = null; }
      const point = reply?.data?.points?.[0];
      if (!point) throw new NetError("bad-reply", "The weather reply could not be read.");
      return readWeather(point, reply.source);
    };
    const { bytes: _, ...sky } = await ask(`${api}/api/weather?lats=${lat.toFixed(2)}&lons=${lon.toFixed(2)}`, { step: "weather", signal, through: skyGate, read, tries: 3 });
    return sky;
  }

  return { cell, drop, aerial, weather };
}
