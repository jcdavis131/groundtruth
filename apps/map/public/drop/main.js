// Joins the engine (drop.wasm), the renderer (look.js), the network and the controls, and runs the frame loop.
import { createNet, loadWasm, NetError } from "./net.js";
import { createInput } from "./input.js";
import { createMinimap, mapFeatures } from "./minimap.js";
import { drivesLeft, paintsYellow } from "./side.js";

const ABI = 3;
/** Milliseconds of loading work in one picture while playing: a quarter of what the picture took without it, so that a slow device
 *  gets its blocks in time too. A piece is only begun within them, so it can take a little longer. */
export const pieceMs = (ms) => Math.min(25, Math.max(4, ms / 4));
/** Which drawing quality this machine gets. A coarse pointer or little memory is a phone: low, as before.
 *  A capable desktop gets high, which no machine was ever given: sharper aerial photo, bigger shadow map,
 *  more trees and lamps. The frame scaler still shrinks the picture if the machine cannot keep up.
 *  `deviceMemory` is unknown outside Chromium; unknown is not little. A card that cannot hold a
 *  4096 picture cannot hold the high photo or shadow map either, and one under 2048 not even medium's.
 *  A software renderer (a virtual machine, a blocklisted card) is a weak machine however fine its
 *  pointer is: high there is a slideshow, so it is capped at medium. */
export function pickQuality({ coarse = false, deviceMemory = 8, maxTexture = 8192, renderer = "" } = {}) {
  if (coarse || deviceMemory <= 4 || maxTexture < 2048) return "low";
  if (maxTexture < 4096 || /swiftshader|llvmpipe|software|basic render/i.test(renderer)) return "medium";
  return "high";
}
/** Replies of blocks given up half made: that many are held on to, for whoever turns round once more. */
const HELD = 6;
/** Milliseconds of a picture for the renderer's two small maps of the surroundings, which follow the player. */
const MAPS_MS = 2;
/** Cars and people, then broad, needle and palm trees, a signal and a street lamp. */
const MODELS = [0, 1, 2, 3, 4, 10, 30, 31, 32, 40, 41];
const WORDS = ["Walking", "Driving", "Flying"];
const MPH = 2.236936;
const EXAMPLE = "?lat=30.2672&lon=-97.7431";
/** The smallest program with a 128-bit vector in it: the engine file is full of them. */
const VECTORS = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);
const NO_LINE = "There is no connection. The city goes on when it is back.";
const AHEAD = "Part of the city ahead did not load. Trying again.";
const NO_MAP = "There is no map of part of the area ahead.";
const NOT_BUILT = "Part of the city ahead could not be built. Trying again.";
const LOADING = "The next part of the city is still loading.";
const NO_STREETS = "No public streets for cars are mapped here. Streets and paths for people on foot are not drawn yet.";
const NO_PICTURE = "The picture stopped and did not come back. Reload the page.";
const $ = (id) => document.getElementById(id);

/** The place in the address, or null. Heading in degrees (`hd`, the map's own name for it, or `heading`), NaN for "along the street". `from` is only ever a path on this site. */
export function readAddress(search) {
  const q = new URLSearchParams(search);
  const number = (name) => { const v = q.get(name); return v == null || v.trim() === "" ? NaN : Number(v); };
  const [lat, lon] = [number("lat"), number("lon")];
  if (!(Math.abs(lat) <= 80 && Math.abs(lon) <= 180)) return null;
  const from = q.get("from");
  return { lat, lon, heading: number(q.has("heading") ? "heading" : "hd") % 360, from: from && /^\/(?![/\\])[^\\\s]*$/.test(from) ? from : null };
}

/** The globe's own address form (lib/globe/share.ts there): place, camera height, heading and tilt. */
export function mapAddress({ lat, lon, heading, from = null }) {
  const url = new URL(from ?? "/", "https://x.invalid");
  const set = (k, v) => url.searchParams.set(k, v);
  set("lat", lat.toFixed(5));
  set("lon", lon.toFixed(5));
  set("h", "2500");
  set("hd", String(Math.round((((heading || 0) % 360) + 360) % 360) % 360));
  set("p", "-55");
  // Dots in a path can fold into "//", which would name another site.
  return url.pathname.replace(/^\/+/, "/") + url.search;
}

/** Hours by the sun at a longitude, 0..24. */
export const sunHour = (unix, lon) => (((unix / 3600 + lon / 15) % 24) + 24) % 24;
/** The moment, on the same sun day, when it is `hour` there. */
export const atSunHour = (unix, lon, hour) => unix + (hour - sunHour(unix, lon)) * 3600;
const clock = (hour) => { const m = Math.floor(hour * 60 + 1e-6) % 1440; return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`; };

const POINTS = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"];
export const pointName = (degrees) => POINTS[Math.round((((degrees % 360) + 360) % 360) / 45) % 8];

/**
 * Picks the drawing scale from the time between frames. Slow for about half a second: smaller.
 * Steady for four seconds: larger, but a size that proved too slow is not tried again for 30 seconds, then a minute, and so on.
 * Frames held near 30 a second whatever the size (a phone saving power) are no reason to blur the picture: the size goes back.
 */
export function createScaler({ min = 0.5, max = 1, slowMs = 21, fineMs = 17.8 } = {}) {
  let [scale, average, slow, fine, ceiling, ceilingLeft, hold] = [max, 16.7, 0, 0, Infinity, 0, 30_000];
  let [limit, before, averageBefore] = [slowMs, 0, 0];
  return {
    get scale() { return scale; },
    /** `ms` from picture to picture, `work` of it spent on loading. That is not the drawing's fault: such a picture counts only when it was slow without it too. */
    feed(ms, work = 0) {
      ms -= work;
      // Work can cost one more turn of a common screen, 17 ms, than it takes itself.
      if (!(ms > 0) || ms > 250 || (work && ms <= limit + 17)) return scale;
      average += (ms - average) * 0.1;
      if (ceilingLeft > 0 && (ceilingLeft -= ms) <= 0) ceiling = Infinity;
      slow = average > limit ? slow + ms : 0;
      fine = average < fineMs ? fine + ms : 0;
      if (slow > 500 && before && average > 28 && average < 36 && average > averageBefore * 0.9) {
        [scale, limit, ceiling, ceilingLeft, before] = [before, 40, Infinity, 0, 0];
        [slow, fine] = [0, 0];
      } else if (slow > 500 && scale > min) {
        [before, averageBefore] = [scale, average];
        [ceiling, ceilingLeft, hold] = [scale, hold, Math.min(480_000, hold * 2)];
        scale = Math.max(min, scale * Math.min(0.9, Math.max(0.6, Math.sqrt(16.7 / average))));
        [slow, fine, average] = [0, 0, 16.7];
      } else if (fine > 4000) {
        const next = Math.min(max, scale * 1.12);
        [fine, limit, before] = [0, slowMs, 0];
        if (next < ceiling) scale = next;
      }
      return scale;
    },
  };
}

/** Plain calls over the wasm exports. Every view is made again once the memory has grown or moved. */
export function createEngine(wasm) {
  const text = new TextDecoder();
  let [buffer, u8, i32, u32, f32, f64] = [null];
  const fresh = () => {
    if (wasm.memory.buffer !== buffer) {
      buffer = wasm.memory.buffer;
      [u8, i32, u32, f32, f64] = [new Uint8Array(buffer), new Int32Array(buffer), new Uint32Array(buffer), new Float32Array(buffer), new Float64Array(buffer)];
      uniforms = movers = null;
    }
  };
  let [uniforms, movers, uniformsAt, moversAt, moverBytes] = [null, null, -1, -1, -1];
  const message = () => { const [ptr, len] = [wasm.message_ptr() >>> 0, wasm.message_len()]; fresh(); return text.decode(u8.subarray(ptr, ptr + len)); };
  const keys = (ptr) => {
    fresh();
    const at = ptr >>> 2;
    const found = [];
    for (let i = 0; i < i32[at]; i++) found.push([i32[at + 1 + i * 2], i32[at + 2 + i * 2]]);
    return found;
  };
  const put = (bytes) => { const ptr = wasm.alloc(bytes.length) >>> 0; fresh(); u8.set(bytes, ptr); return ptr; };
  const words = (ptr, n) => { fresh(); return Array.from(u32.subarray(ptr >>> 2, (ptr >>> 2) + n)); };
  const shape = ([v, bytes, i, count]) => ({ vertices: u8.subarray(v, v + bytes), indices: u32.subarray(i >>> 2, (i >>> 2) + count) });
  const mesh = (ptr) => shape(words(ptr, 4));
  /** What the last cell is drawn from. Each call may move the memory, so the views are made after all of them. */
  const layers = () => {
    const body = words(wasm.mesh(), 4);
    const [props, count] = words(wasm.props(), 2);
    const [cover, side] = words(wasm.cover(), 2);
    fresh();
    return { ...shape(body), props: u8.subarray(props, props + count * 32), cover: side ? { side, pixels: u8.subarray(cover, cover + side * side * 4) } : null };
  };
  if (wasm.abi() !== ABI) throw new Error("The page and its engine are from different versions. Reload the page.");
  return {
    open(lat, lon, heading, unix) { if (wasm.open(lat, lon, heading, unix)) throw new Error(message()); },
    setTime: (unix) => wasm.set_time(unix),
    wanted: () => keys(wasm.wanted()),
    toDrop: () => keys(wasm.to_drop()),
    request(cx, cy) {
      const at = wasm.request(cx, cy) >>> 3;
      fresh();
      const v = Array.from(f64.subarray(at, at + 11));
      return { lat: v[0], lon: v[1], radius: v[2], bounds: v.slice(3, 7), box: v.slice(7, 11) };
    },
    /** Hands over the replies for a cell that `stepCell` then makes; one still being made is given up. */
    beginCell(cx, cy, scene, terrain, left) {
      wasm.keep_left?.(left ? 1 : 0);
      const a = put(scene);
      const b = terrain ? put(terrain) : 0;
      wasm.cell_begin(cx, cy, a, scene.length, b, terrain ? terrain.length : 0);
      wasm.release(a, scene.length);
      if (terrain) wasm.release(b, terrain.length);
    },
    /** A few milliseconds of that work. True once the cell stands, in place of the one before it.
     *  `use` gets views into the engine's memory then; they are only good until it returns. */
    stepCell(use) {
      const state = wasm.cell_step();
      if (state < 0) throw new Error(message());
      if (!state) return false;
      try { use(layers()); } finally { wasm.mesh_done(); }
      return true;
    },
    removeCell: (cx, cy) => wasm.cell_remove(cx, cy),
    models: () => MODELS.map((kind) => { const m = mesh(wasm.model(kind)); return { kind, vertices: m.vertices.slice(), indices: m.indices.slice() }; }),
    stars() { const at = wasm.stars() >>> 2; fresh(); const [ptr, count] = [u32[at], u32[at + 1]]; return new Float32Array(buffer.slice(ptr, ptr + count * 20)); },
    status() { wasm.status(); return JSON.parse(message()); },
    /** Moves the world on and fills `into` with what the renderer draws from. */
    advance(dt, input, aspect, into) {
      wasm.step(dt, input.buttons, input.ahead, input.side, input.yaw, input.pitch, input.up);
      const u = wasm.frame(aspect) >>> 0;
      const m = wasm.movers() >>> 2;
      fresh();
      if (!uniforms || u !== uniformsAt) { uniforms = new Float32Array(buffer, u, 80); uniformsAt = u; }
      const [ptr, count] = [u32[m], u32[m + 1]];
      if (!movers || ptr !== moversAt || count * 32 !== moverBytes) { [moversAt, moverBytes] = [ptr, count * 32]; movers = new Uint8Array(buffer, count ? ptr : 0, moverBytes); }
      into.u = uniforms;
      // Kept as numbers: the view dies when a later call grows the memory.
      into.x = uniforms[56];
      into.y = uniforms[57];
      into.mode = uniforms[39];
      into.movers = movers;
      into.moverCount = count;
    },
  };
}

const later = (kind) => Math.min(300_000, 15_000 * 2 ** kind);
const day = (ms) => new Date(ms).toISOString().slice(0, 10);
/** "2024-07-02", or "2024-07-02 to 2024-08-21" where the pieces differ. */
const span = (days) => { const all = [...days].sort(); return all[0] === all.at(-1) ? all[0] : `${all[0]} to ${all.at(-1)}`; };
const say = (node, words) => { if (node.textContent !== words) node.textContent = words; };

/** Starts the page. The engine, renderer and network can be passed in by tests. */
export async function start({ search = location.search, wasm = null, createLook = null, net = null } = {}) {
  const view = $("view");
  const calm = matchMedia("(prefers-reduced-motion: reduce)");
  const small = matchMedia("(pointer: coarse)").matches || (navigator.deviceMemory ?? 8) <= 4;
  const place = readAddress(search);
  const back = (at) => { for (const a of document.querySelectorAll("[data-back]")) a.href = mapAddress(at); };
  const tell = (words) => say($("live"), words);

  // Arrival view
  const arrival = { over: false };
  const step = (name, state, words) => {
    const item = $(`step-${name}`);
    item.dataset.state = state;
    say(item.lastElementChild, words);
  };
  const reload = () => location.reload();
  let countdown = 0;
  /** `until`: the moment up to which the source asked us to wait, so the button would send nothing before it. */
  const stopped = (words, { retry = null, flat = null, label = "Try again", until = 0 } = {}) => {
    clearInterval(countdown);
    say($("arrival-message"), words);
    for (const [id, act] of [["retry", retry], ["flat", flat]]) {
      $(id).hidden = !act;
      $(id).onclick = act && (() => { stopped(""); act(); });
    }
    const wait = () => {
      const left = Math.max(0, Math.ceil((until - Date.now()) / 1000));
      $("retry").disabled = left > 0;
      say($("retry"), left ? `${label} in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}` : label);
      return left;
    };
    if (!wait()) return;
    // "You can try again now." may still stand there from the wait before.
    tell("");
    countdown = setInterval(() => { if (!wait()) { clearInterval(countdown); tell("You can try again now."); } }, 1000);
  };
  const over = (error, retry = reload) => {
    for (const li of document.querySelectorAll("#steps li")) if (li.dataset.state !== "done") { li.dataset.state = "failed"; say(li.lastElementChild, "Not loaded"); }
    stopped(error, { retry });
    return null;
  };

  if (!place) {
    $("steps").hidden = true;
    say($("arrival-place"), "No place chosen");
    say($("arrival-message"), "The address needs a latitude and a longitude. Choose a place on the map, or start in Austin, Texas.");
    const austin = Object.assign(document.createElement("a"), { className: "key strong", href: EXAMPLE, textContent: "Drop into Austin" });
    $("arrival-buttons").prepend(austin);
    return null;
  }
  back(place);
  say($("arrival-place"), `${Math.abs(place.lat).toFixed(4)}° ${place.lat < 0 ? "south" : "north"}, ${Math.abs(place.lon).toFixed(4)}° ${place.lon < 0 ? "west" : "east"}`);
  for (const name of ["streets", "heights", "photo"]) step(name, "wait", "Waiting for the engine");

  const gl = view.getContext("webgl2", { alpha: false, antialias: false, powerPreference: "high-performance" });
  if (!gl) return over("This browser cannot draw the city: it has no WebGL 2, or graphics are switched off in its settings.");
  const debug = gl.getExtension("WEBGL_debug_renderer_info");
  const quality = pickQuality({ coarse: matchMedia("(pointer: coarse)").matches, deviceMemory: navigator.deviceMemory ?? 8, maxTexture: gl.getParameter(gl.MAX_TEXTURE_SIZE), renderer: debug ? String(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)) : "" });
  // From the start: a picture lost without this is never given back.
  view.addEventListener("webglcontextlost", (event) => event.preventDefault());

  let engine;
  let look;
  const newLook = () => {
    // The engine keeps every cell, so the renderer need not.
    const made = createLook(gl, { quality, reducedMotion: calm.matches, keep: false });
    made.setModels(engine.models());
    made.setStars(engine.stars());
    return made;
  };
  try {
    const [exports, make] = await Promise.all([
      wasm ?? loadWasm(new URL("./drop.wasm", import.meta.url)).then((i) => i.exports),
      createLook ?? import("./look.js").then((m) => m.createLook),
    ]);
    createLook = make;
    engine = createEngine(exports);
    engine.open(place.lat, place.lon, place.heading, Date.now() / 1000);
  } catch (error) {
    console.error(error);
    if (!(error instanceof NetError) && !globalThis.WebAssembly?.validate(VECTORS)) return over("This browser cannot run the city. Update it, or open this page in another browser.", null);
    // Our own errors are plain sentences; the browser's are not.
    return over(error instanceof NetError || error.name === "Error" ? error.message : "The city engine did not load. Check the connection and try again.");
  }
  try {
    look = newLook();
  } catch (error) {
    // The driver's own words help nobody but us.
    console.error(error);
    return over("The city could not be drawn here. Try again, or open the page in another browser.");
  }

  // Cells: key "cx,cy" -> its record, from first asked for to dropped.
  const cells = new Map();
  let centre = null;
  let flat = false;
  let redo = [];
  /** How many of them the renderer has refused one after another. */
  let refused = 0;
  const facts = { osm: new Set(), heights: null, heightGaps: false, unmeasured: false, cutShort: false, thinned: false, photo: new Set(), sky: null };
  const count = (state) => { let n = 0; for (const c of cells.values()) if (c.state === state) n++; return n; };

  const progress = (p) => {
    // An answer that is a refusal: the connection is not the only trouble of this cell.
    if (p.status && cells.has(p.key)) cells.get(p.key).met = true;
    if (arrival.over) return;
    // The photo has no key; until the centre is in, only its photo is asked for.
    if (p.key && centre && p.key !== centre.key) return;
    if (!["streets", "heights", "photo"].includes(p.step)) return;
    const source = p.step === "photo" ? "USDA photos" : p.source === "tiles" ? "the worldwide height tiles" : "USGS";
    if (p.state === "start") step(p.step, "busy", p.step === "streets" ? "Asking OpenStreetMap. A place nobody has visited lately can take half a minute." : `Asking ${source}`);
    if (p.state === "part") step(p.step, "busy", `${p.done} of ${p.total} pieces`);
    if (p.state === "wait") step(p.step, "busy", `${p.kind === "busy" ? "The source is busy" : p.kind === "offline" ? "No connection" : p.kind === "timeout" ? "No answer yet" : "The source had an error"}. Trying again in ${Math.max(1, Math.round(p.waitMs / 1000))} s (try ${p.attempt + 1} of ${p.tries})`);
    if (p.state === "failed") step(p.step, "failed", p.message);
    if (p.state === "done") step(p.step, "done", p.outside ? "None outside the lower 48 US states: the ground is coloured from the map" : p.none ? "None here, as over open water: drawn flat" : p.cached ? "Kept from your last visit" : p.missing ? "Loaded, with gaps" : "Loaded");
  };
  net ??= createNet({ api: "", onProgress: progress });

  /** A hurried try that a lost connection cut off is counted: a silent service has no refusal to count. After a moment only it may come once more, a longer one may not. */
  const spend = (cell) => { cell.spent += performance.now() - cell.began > 5000 ? 2 : 1; };
  /** The next try, later each time. `held`: the earliest that a new connection may bring it. Only a try that was `cut` off is hurried: a service in trouble is not. */
  function putOff(cell, waitMs = 0, cut = navigator.onLine === false) {
    const now = performance.now();
    cell.state = "failed";
    // A hurried try comes on top: the cell's own next one stays where it was.
    cell.again = Math.max(now + waitMs, cell.own > now ? cell.own : now + later(cell.tries++));
    cell.held = cut ? now + waitMs : cell.again;
    if (cell.own && (cell.met || !cut)) cell.spent = 2;
    // The requests can break a moment before the page hears "offline".
    else if (cell.own && cell.line) spend(cell);
    [cell.own, cell.met] = [0, false];
  }
  /** The connection is back, or somebody says so. stream() asks, two at a time as ever. */
  function askAgain(pressed) {
    // A line that comes and goes must not set the pace for a service in trouble.
    for (const cell of cells.values()) if (cell.state === "failed" && cell.held < cell.again && (pressed || cell.spent < 2)) [cell.own, cell.again] = [cell.again, cell.held];
    const note = $("notice");
    if (note.hidden || note.firstElementChild.textContent !== NO_LINE) return;
    note.hidden = true;
    // Goes by itself once the cells are there.
    notice(AHEAD, true);
  }
  addEventListener("online", () => {
    // The next loss is news again.
    closed.delete(NO_LINE);
    for (const cell of cells.values()) if (cell.state === "asking") cell.line = true;
    askAgain(false);
    // It was the line, not the weather service: no long wait, but no more than one question a minute either.
    if (skyCut) skyAgain = Math.min(skyAgain, skyAt + 60_000);
  });
  addEventListener("offline", () => {
    for (const cell of cells.values()) if (cell.state === "asking") {
      if (cell.own) spend(cell);
      // Counted: putOff() does not count it again.
      cell.line = false;
    }
  });

  const asked = ({ cx, cy, lat, lon, radius }) => ({ cx, cy, lat, lon, radius });
  /** Good replies that no block was made of in the end, by the name of the block, oldest first. */
  const held = new Map();
  async function load(cell) {
    cell.state = "asking";
    cell.began = performance.now();
    // There is a connection during this try, and its loss is not counted yet.
    cell.line = navigator.onLine !== false;
    cell.stop = new AbortController();
    try {
      const reply = held.get(cell.key) ?? await net.cell({ ...asked(cell), flat, fresh: cell.fresh }, cell.stop.signal);
      held.delete(cell.key);
      cell.fresh = false;
      if (reply.about.heights === "failed") {
        cell.reply = null;
        // The first cell fixes the height of the whole visit, so it is never guessed.
        if (!arrival.over) return stopCentre(cell, "Streets are in, but ground heights did not answer.", true, reply.about.retryAfterMs);
        // Without heights this cell would sit at the wrong level beside its neighbours: ask again later.
        putOff(cell, reply.about.retryAfterMs);
        return trouble(cell, "Some ground heights are not answering, so part of the city is missing. Trying again.");
      }
      cell.reply = reply;
      cell.state = "ready";
    } catch (error) {
      if (cell.stop.signal.aborted) return;
      if (!(error instanceof NetError)) console.error(error);
      const words = error instanceof NetError ? error.message : "The streets could not be read.";
      if (cell === centre && !arrival.over) return stopCentre(cell, `The streets here did not load. ${words}`, false, error.retryAfterMs);
      putOff(cell, error.retryAfterMs);
      if (error.status === 400) {
        // The site will say the same every time.
        cell.held = cell.again = Infinity;
        // Not on its way any more, so it holds up no passing message.
        cell.tries = 0;
        cell.why = NO_MAP;
        return notice(NO_MAP);
      }
      trouble(cell, AHEAD);
    }
  }
  async function renew(cell) {
    cell.renewing = true;
    cell.stop = new AbortController();
    try {
      const reply = await net.cell({ ...asked(cell), flat, fresh: cell.fresh, plainToo: false }, cell.stop.signal);
      // Taken only when it is better than what stands there.
      if (!reply.about.buildingsFailed && (reply.terrain || !cell.reply.terrain)) [cell.newer, cell.state, cell.fresh] = [reply, "ready", false];
    } catch (error) {
      if (cell.stop.signal.aborted) return;
      if (!(error instanceof NetError)) console.error(error);
      cell.again = Math.max(cell.again, performance.now() + (error.retryAfterMs ?? 0));
    } finally { cell.renewing = false; }
    if (cell.state === "in") cell.again = Math.max(cell.again, performance.now() + later(cell.tries++));
  }
  /** What the start card says about a centre that has stopped. */
  let card = [];
  function stopCentre(cell, words, canBeFlat, waitMs = 0) {
    cell.state = "stopped";
    if (!canBeFlat && $("step-heights").dataset.state === "busy") step("heights", "wait", "Waiting for the streets");
    const go = () => { cell.state = "new"; };
    card = [words, { retry: go, until: Date.now() + waitMs, flat: canBeFlat ? () => { flat = true; step("heights", "done", "Left out: the ground is flat"); notice("Ground heights did not load, so the ground is flat here."); go(); } : null }];
    // The lost picture comes first: this is said once it is back.
    if (!gone) stopped(...card);
  }

  async function loadPhoto(cell, size) {
    cell.photo = "asking";
    cell.photoStop = new AbortController();
    try {
      const picture = await net.aerial(cell.bounds, cell.photoStop.signal, { size });
      cell.picture = picture;
      cell.photoSize = size;
      cell.photo = "ready";
      for (const date of picture.dates) facts.photo.add(date);
    } catch (error) {
      if (cell.photoStop.signal.aborted) { cell.photo = "none"; return; }
      cell.photo = error.status === 404 ? "never" : "failed";
      cell.photoAgain = performance.now() + Math.max(error.retryAfterMs ?? 0, later(cell.photoTries++));
      if (!(error instanceof NetError)) console.error(error);
      if (!facts.photo.size) facts.photoTrouble = error.message;
    }
  }

  /** The cell being made and the way it goes on. One at a time; it is not drawn before it is whole. */
  let making = null;
  /** First in the engine, then in the renderer, which copies what it is given in its first step. */
  function* make(cell, reply = cell.newer ?? cell.reply) {
    engine.beginCell(cell.cx, cell.cy, reply.scene, reply.terrain, cell.street.left);
    let taking = null;
    const take = (mesh) => {
      // The engine has it now, in place of the one before.
      [cell.standing, cell.map] = [true, null];
      if (reply === cell.newer) [cell.reply, cell.newer] = [reply, null];
      taking = look.takeCell(cell.key, { ...mesh, box: cell.box, street: cell.street });
      taking.next();
    };
    while (!engine.stepCell(take)) yield;
    do yield; while (!taking.next().done);
    if (cell.photo === "in") [cell.photo, cell.photoSize] = ["none", 0];
  }
  /** Goes on with the cell being made, for `ms` or to its end. */
  function goOn(ms = Infinity) {
    const { cell, steps } = making;
    const end = performance.now() + ms;
    try {
      while (!steps.next().done) if (performance.now() >= end) return;
      making = null;
      cell.reply.keep?.();
      cell.state = "in";
      cell.lacking = Boolean(cell.reply.about.buildingsFailed || cell.reply.about.plain);
      cell.again = performance.now() + later(cell.tries);
      learn(cell.reply.about);
      if (cell === centre && !arrival.over) land(cell);
    } catch (error) {
      making = null;
      if (!cell.newer) return notBuilt(cell, error);
      console.error(error);
      // The engine did not take the better reply, so the block it was meant for still stands, and stays.
      [cell.fresh, cell.newer, cell.state, cell.again] = [true, null, "in", performance.now() + later(cell.tries++)];
    }
  }
  /** The engine or the renderer did not take a block: it leaves both, and is tried again later. */
  function notBuilt(cell, error) {
    console.error(error);
    // A better reply may be on its way for it.
    cell.stop?.abort();
    // The reply may be in the cache by now: the next try must not get it from there.
    [cell.fresh, cell.reply, cell.newer] = [true, null, null];
    if (cell.standing) { cell.standing = false; engine.removeCell(cell.cx, cell.cy); look.removeCell(cell.key); }
    if (cell === centre && !arrival.over) return stopCentre(cell, `This place could not be built. ${error.message}`, false);
    putOff(cell, 0, false);
    cell.why = NOT_BUILT;
    // Of several, the one underfoot matters most.
    notice(whyNot([...cells.values()].find((c) => c.why === NOT_BUILT && !c.standing && inside(c.box)) ?? cell), true);
  }
  /** The cell to make next: of those whose reply is there the one the engine wants most, and what stands already and comes anew after them. */
  function nextToMake() {
    const ready = [...cells.values()].filter((cell) => cell.state === "ready" && (arrival.over || cell === centre));
    if (ready.length < 2) return ready[0];
    for (const [cx, cy] of engine.wanted()) for (const cell of ready) if (cell.cx === cx && cell.cy === cy) return cell;
    return ready[0];
  }
  /** The loading work of one picture, `ms` of it: "piece" for one that was kept short, "whole" for a long call, or none. */
  function heavyWork(ms) {
    if (redo.length) {
      const cell = redo.pop();
      try {
        if (cell.standing) for (const steps = make(cell, cell.reply); !steps.next().done;);
        refused = 0;
      } catch (error) {
        // A renderer that takes nothing any more is no matter for one block: the page stops and offers a Reload.
        if (++refused >= 3) throw error;
        notBuilt(cell, error);
      }
      return "whole";
    }
    if (!making) {
      // A photo that waits is shown between two blocks, not after the last of them.
      for (const cell of cells.values()) {
        if (cell.photo === "ready" && cell.state === "in") { showPhoto(cell); return "whole"; }
      }
      const cell = nextToMake();
      if (cell) {
        cell.state = "making";
        making = { cell, steps: make(cell) };
      }
    }
    if (making) {
      // Nobody sees a picture yet: the first cell may take its time once.
      const whole = !arrival.over;
      goOn(whole ? Infinity : ms);
      return whole ? "whole" : "piece";
    }
    return "";
  }
  function showPhoto(cell) {
    look.setAerial(cell.key, cell.picture.bitmap);
    cell.picture.bitmap.close?.();
    cell.picture = null;
    cell.photo = "in";
  }

  function forget(cell) {
    if (making?.cell === cell) making = null;
    if (cell.state === "ready" || cell.state === "making") {
      held.set(cell.key, cell.newer ?? cell.reply);
      if (held.size > HELD) held.delete(held.keys().next().value);
    }
    cell.stop?.abort();
    cell.photoStop?.abort();
    cell.picture?.bitmap.close?.();
    // It may still be in `redo`.
    cell.standing = false;
    cells.delete(cell.key);
  }

  const [fullPhoto, farPhoto] = quality === "high" ? [4096, 1024] : quality === "medium" ? [2048, 1024] : [1024, 512];
  function stream(now) {
    for (const [cx, cy] of engine.toDrop()) {
      const cell = cells.get(`${cx},${cy}`);
      engine.removeCell(cx, cy);
      if (cell) { look.removeCell(cell.key); forget(cell); }
    }
    const wanted = engine.wanted();
    const names = new Set(wanted.map(([cx, cy]) => `${cx},${cy}`));
    for (const cell of [...cells.values()]) if (!cell.standing && cell !== centre && !names.has(cell.key)) {
      if (making?.cell === cell) engine.removeCell(cell.cx, cell.cy);
      forget(cell);
    }
    // Streets that came without their buildings, or without water and trees: ask again, and swap the cell when they arrive.
    for (const cell of cells.values()) if (arrival.over && cell.state === "in" && cell.lacking && !cell.renewing && now >= cell.again && count("asking") < 2) renew(cell);
    for (const [cx, cy] of wanted) {
      const key = `${cx},${cy}`;
      let cell = cells.get(key);
      if (!cell) {
        const r = engine.request(cx, cy);
        // No reply says on which side everybody drives, nor how the road is painted: the place does.
        const street = { left: drivesLeft(r.lat, r.lon), white: !paintsYellow(r.lat, r.lon) };
        cell = { key, cx, cy, ...r, street, state: "new", tries: 0, again: 0, held: 0, own: 0, met: false, spent: 0, began: 0, line: false, photo: "none", photoTries: 0, photoAgain: 0, photoSize: 0, why: "", standing: false, lacking: false, renewing: false, fresh: false, newer: null };
        cells.set(key, cell);
        centre ??= cell;
      }
      if (!arrival.over && cell !== centre) break;
      if (cell.state === "failed" && now >= cell.again) cell.state = "new";
      if (cell.state === "new" && count("asking") < 2) load(cell);
    }
    if (passing && ![...cells.values()].some((c) => (c.tries > 0 && c.state !== "in") || c.lacking)) { passing = false; $("notice").hidden = true; }
    let asking = 0;
    for (const cell of cells.values()) if (cell.photo === "asking") asking++;
    if (asking) return;
    // The cell underfoot gets the sharp photo, the rest a lighter one.
    let best = null;
    for (const cell of cells.values()) {
      if (!arrival.over ? cell !== centre : cell.state !== "in") continue;
      if (cell.photo === "failed" && now >= cell.photoAgain) cell.photo = "none";
      const here = cell === centre && !arrival.over || inside(cell.box);
      const size = here ? fullPhoto : farPhoto;
      const due = cell.photo === "none" || (cell.photo === "in" && here && cell.photoSize < size);
      if (due && (!best || here)) best = { cell, size };
    }
    if (best) loadPhoto(best.cell, best.size);
  }
  const inside = ([w, s, e, n]) => scene.x >= w && scene.x < e && scene.y >= s && scene.y < n;

  function learn(about) {
    for (const date of [about.osmDate, about.buildingsDate]) if (date) facts.osm.add(date.slice(0, 10));
    if (about.heights === "partial") facts.heightGaps = true;
    if (about.heights === "none") facts.unmeasured = true;
    if (about.cutShort && !facts.cutShort) { facts.cutShort = true; brief("This place has more buildings or streets than the source sends at once, so some mapped ones are missing."); }
    if (!facts.heights || !["flat", "none"].includes(about.heights)) facts.heights = about;
    say($("credit-ground"), facts.heights.ground === "tiles" ? " \u00b7 Ground: Terrain Tiles" : facts.heights.ground === "usgs" ? " \u00b7 Ground: USGS 3DEP" : "");
    if (about.thinned) facts.thinned = true;
    if (about.buildingsFailed) notice("Some building outlines have not loaded yet. Asking again.", true);
    else if (about.plain && !about.cutShort) notice("Water, green areas, trees and signals have not loaded yet. Asking again.", true);
    else if (about.noRoads && about.noBuildings && !arrival.over) notice("No streets or buildings are mapped here.");
  }

  // Messages
  const closed = new Set();
  let passing = false;
  /** Stays until closed, or for a passing trouble until it is over. The same words are not shown again once closed. */
  const notice = (words, forNow = false) => {
    if (closed.has(words)) return;
    passing = forNow;
    say($("notice").firstElementChild, words);
    tryNow.hidden = words !== NO_LINE;
    $("notice").hidden = false;
  };
  /** News, not a trouble: goes by itself after 12 seconds. */
  const brief = (words) => { notice(words); setTimeout(() => { if ($("notice").firstElementChild.textContent === words) $("notice").hidden = true; }, 12_000); };
  const whyNot = (cell) => (cell.why === NOT_BUILT && inside(cell.box) ? "This part of the city could not be built. Trying again." : cell.why);
  /** `why` is told again at the edge of this block, should the notice be closed by then. */
  const trouble = (cell, words) => { cell.why = words; notice(navigator.onLine === false ? NO_LINE : words, true); };
  // Not every browser notices that the connection is back.
  const tryNow = Object.assign(document.createElement("button"), { className: "key", textContent: "Try now", hidden: true, onclick: () => { askAgain(true); view.focus({ preventScroll: true }); } });
  $("notice-close").before(tryNow, " ");
  $("notice-close").onclick = () => {
    closed.add($("notice").firstElementChild.textContent);
    $("notice").hidden = true; view.focus({ preventScroll: true });
  };
  let hintLeft = 0;
  const hint = (words, seconds, label = "", act = null) => {
    // One without an end holds the only way on: no other takes its place.
    if (hintLeft === Infinity && seconds !== Infinity) return;
    say($("hint").firstElementChild, words);
    $("hint-do").hidden = !act;
    say($("hint-do"), label);
    $("hint-do").onclick = act;
    $("hint").classList.remove("gone");
    hintLeft = seconds;
  };
  $("hint").classList.add("gone");

  // The engine lets nobody off the loaded city. On foot, by car and in the air one is stopped within 3 cm of its edge; on foot one may still slide along it.
  const EDGE_M = 0.5;
  let [pushing, atEdge, edgeGap, edgeWords, toldStreets] = [false, 0, 0, "", false];
  /** Tells whoever tries to go on why they cannot, for as long as they try. */
  function tellEdge() {
    const gap = ([w, s, e, n]) => Math.hypot(Math.max(w - scene.x, 0, scene.x - e), Math.max(s - scene.y, 0, scene.y - n));
    const cell = [...cells.values()].find((c) => !c.standing && gap(c.box) < EDGE_M);
    const box = $("hint");
    const other = !box.classList.contains("gone") && box.firstElementChild.textContent !== edgeWords;
    const shown = !box.classList.contains("gone") && !other;
    if (!cell && shown) box.classList.add("gone");
    // Not to somebody who has turned round and walks away.
    const left = cell ? gap(cell.box) : 0;
    atEdge = cell && pushing && left <= edgeGap + 0.01 ? atEdge + 1 : 0;
    edgeGap = left;
    // Taken out of the spoken line, or the next edge would be a silent one: unchanged words are not read out again.
    if (!atEdge && !shown && edgeWords && $("live").textContent === edgeWords) tell("");
    // Another hint, such as the keys at the landing, is read first.
    if (atEdge < 2 || other) return;
    const words = navigator.onLine === false && cell.why !== NO_MAP ? NO_LINE : whyNot(cell) || LOADING;
    // The notice may say it already.
    if (!$("notice").hidden && $("notice").firstElementChild.textContent === words) { if (shown) box.classList.add("gone"); return; }
    if (!shown || words !== edgeWords) tell(words);
    edgeWords = words;
    hint(words, 4);
  }
  /** Venice: houses, squares and water, and not one street that the map part asks for. Once a visit, and never in the place of another message. */
  function tellStreets() {
    if (toldStreets || !$("notice").hidden) return;
    const about = [...cells.values()].find((c) => c.standing && inside(c.box))?.reply?.about;
    if (!about?.noRoads || about.noBuildings || about.buildingsFailed) return;
    toldStreets = true;
    brief(NO_STREETS);
  }

  function land() {
    arrival.over = true;
    // Nobody who asked for less motion is flown down from the sky.
    if (calm.matches) for (let i = 0; i < 48; i++) engine.advance(0.1, still, wide / Math.max(1, high), scene);
    document.body.classList.remove("arriving");
    $("arrival").classList.add("gone");
    $("arrival").inert = true;
    view.focus({ preventScroll: true });
    tell("You are on the street.");
    const s = engine.status();
    const dark = s.sunAltitude < -4;
    const keys = touching ? "Left stick walks. Drag anywhere else to look." : "W A S D to walk. Click to look around with the mouse, Esc lets go. H shows all controls.";
    if (dark) hint(`It is night here now. ${keys}`, 14, "Show it by day", () => { setHour(10); view.focus({ preventScroll: true }); });
    else hint(keys, 9);
  }

  // Panels
  const panels = ["time", "info", "help"];
  const show = (name) => {
    for (const p of panels) {
      const open = p === name;
      if ($(p).hidden === !open) continue;
      $(p).hidden = !open;
      $(`${p}-button`).setAttribute("aria-expanded", String(open));
    }
    if (!name) return;
    input.free();
    if (name === "info") fillInfo();
    ($(name).querySelector("input") ?? $(name).querySelector("button")).focus({ preventScroll: true });
  };
  const shut = () => { if (panels.some((p) => !$(p).hidden)) { show(null); view.focus({ preventScroll: true }); } };
  const toggle = (name) => { const open = !$(name).hidden; show(open ? null : name); if (open) view.focus({ preventScroll: true }); };
  for (const p of panels) {
    $(`${p}-button`).onclick = () => toggle(p);
    $(p).querySelector("[data-close]").onclick = () => { show(null); $(`${p}-button`).focus({ preventScroll: true }); };
  }

  let touching = false;
  const touch = () => { if (touching) return; touching = true; $("touch").hidden = false; document.body.classList.add("touching"); };
  if (matchMedia("(hover: none) and (pointer: coarse)").matches) touch();
  const pads = Object.fromEntries([...document.querySelectorAll("#pads button")].map((b) => [b.dataset.do, b]));
  const input = createInput({
    view, stick: $("stick"), knob: $("knob"), buttons: Object.values(pads), onTouch: touch,
    onKey: (name) => { if (name !== "escape") { if (arrival.over) toggle(name); } else shut(); },
    onLock: (locked) => { if (locked) hint("Move the mouse to look. Esc lets go of it.", 4); },
  });

  document.addEventListener("keydown", (event) => document.body.classList.toggle("tabbing", event.key === "Tab"));

  // Time of day
  let live = true;
  const here = { lat: place.lat, lon: place.lon, heading: place.heading || 0, unix: Date.now() / 1000 };
  function setHour(hour) {
    live = false;
    // Whole seconds, rounded up, or 18:30 would read 18:29.
    here.unix = Math.ceil(atSunHour(here.unix, here.lon, hour));
    engine.setTime(here.unix);
    showTime();
    if (hintLeft !== Infinity) $("hint").classList.add("gone");
  }
  $("hour").oninput = () => setHour(Number($("hour").value));
  $("live-button").onclick = () => { live = true; here.unix = Date.now() / 1000; engine.setTime(here.unix); showTime(); $("hour").focus(); };
  function showTime() {
    const hour = sunHour(here.unix, here.lon);
    say($("clock"), clock(hour));
    say($("clock-note"), live ? "sun time" : "changed by you");
    $("now").classList.toggle("changed", !live);
    say($("hour-text"), clock(hour));
    if (document.activeElement !== $("hour") || live) $("hour").value = String(hour);
    $("hour").setAttribute("aria-valuetext", `${clock(hour)}${live ? ", live" : ", changed by you"}`);
    say($("time-state"), live ? "Live: the sky is as it is there now." : "Changed by you: this is not the sky there now.");
    $("live-button").disabled = live;
  }

  // Weather
  let [skyAt, skyAgain, skyTries, skyCut] = [-Infinity, -Infinity, 0, false];
  async function loadSky() {
    skyAt = performance.now();
    skyAgain = skyAt + 600_000;
    try {
      const sky = await net.weather(here.lat, here.lon, undefined, skyTries ? 1 : 2);
      // Set again: a line that came back meanwhile may have shortened the wait.
      [skyTries, skyCut, skyAgain] = [0, false, skyAt + 600_000];
      facts.sky = sky;
      Object.assign(scene.weather, { cloud: sky.cloud, wet: sky.wet, visibilityM: sky.visibilityM, wind: sky.wind });
      say($("sky"), `${sky.words}${sky.tempC == null ? "" : `, ${Math.round(sky.tempC * 1.8 + 32)} °F (${Math.round(sky.tempC)} °C)`}`);
      say($("sky-source"), `Weather: ${sky.source}`);
    } catch (error) {
      if (!(error instanceof NetError)) console.error(error);
      // The whole site shares one free allowance: after 1, 2, 4, 8, 16 and then every 30 minutes, not every minute.
      skyAgain = performance.now() + Math.max(error.retryAfterMs ?? 0, Math.min(1_800_000, 60_000 * 2 ** skyTries++));
      skyCut = error.kind === "offline";
      // An older report stays up with its own time in the info panel.
      if (!facts.sky) { say($("sky"), "Weather not available"); say($("sky-source"), "Sky drawn partly cloudy"); }
    }
  }

  const told = { sky: undefined, live: true };
  function fillInfo() {
    say($("osm-date"), facts.osm.size ? `Map data ${facts.osm.size > 1 ? "dated" : "as of"} ${span(facts.osm)}.` : "The source gave no date.");
    say($("osm-gaps"), `Not everything is mapped, least of all single trees. Mapped, but not drawn yet: foot and bike paths, streets closed to cars, service roads and private roads.${facts.cutShort ? " Here some mapped buildings or streets are left out too: the older source sends at most 1,200 buildings and 800 streets for a block of about 1 km." : ""}${facts.thinned ? " This place holds more than one reply carries, so some mapped lamps, trees or green areas are left out." : ""}${[...cells.values()].some((c) => c.standing && c.reply?.about.plain) ? " Water, green areas, trees and signals are missing in part of what you see: their source did not answer." : ""}`);
    const h = facts.heights;
    const measured = h && ["ready", "partial", "stale"].includes(h.heights);
    $("heights-usgs").hidden = !(measured && h.ground === "usgs");
    $("heights-tiles").hidden = !(measured && h.ground === "tiles");
    say($("heights-date"), !h ? "Not loaded yet." : h.heights === "none" ? "USGS has none here, as over open water. The ground is drawn flat at sea level." : h.heights === "flat" ? "Did not load. The ground is flat." : `Read ${h.heightsFetchedAt ? day(h.heightsFetchedAt) : "on an unknown date"}; survey dates are not ${h.ground === "tiles" ? "given" : "published"}.${h.usgsDown ? " No heights came from USGS in time when this visit began, so the whole visit uses these." : ""}${facts.heightGaps ? " Some heights are missing." : ""}${facts.unmeasured ? " Where USGS has none, as over open water, the ground is drawn flat, level with the lowest ground measured nearby, or at sea level when none was measured yet." : ""}`);
    const p = facts.photo.size > 0;
    $("photo-source").hidden = !p && Boolean(facts.photoTrouble);
    say($("photo-date"), p ? `Taken ${span(facts.photo)}.` : facts.photoTrouble ? `No photo: ${facts.photoTrouble}` : "Not loaded yet.");
    const box = $("weather-source");
    const s = facts.sky;
    if (told.sky === s && told.live === live) { /* unchanged: leave its link alone */ } else if (!s) say(box, "Not available. The sky is drawn partly cloudy.");
    else {
      const name = s.source === "Open-Meteo" ? Object.assign(document.createElement("a"), { href: "https://open-meteo.com/", target: "_blank", rel: "noopener", textContent: "Open-Meteo" }) : s.station ? `${s.source}, station ${s.station}` : s.source;
      box.replaceChildren(name, `${s.source === "Open-Meteo" ? ", CC BY 4.0" : ""}. ${s.time ? `${s.time.slice(0, 10)} ${s.time.slice(11, 16)} UTC` : "No time given"}.${s.cloudKnown ? "" : " Cloud not reported; drawn partly cloudy."}${live ? "" : " It is not changed with the time you chose."}`);
    }
    [told.sky, told.live] = [s, live];
    const b = engine.status();
    say($("heights-known"), b.buildings ? `Mapped, as metres or as a number of floors, for ${b.heightsKnown.toLocaleString("en-US")} of the ${b.buildings.toLocaleString("en-US")} buildings loaded.` : "No buildings are loaded here.");
  }

  // Compass strip, 1.6 px to a degree, wide enough to turn past either end.
  const NAMES = { 0: "N", 45: "NE", 90: "E", 135: "SE", 180: "S", 225: "SW", 270: "W", 315: "NW" };
  for (let d = -90; d <= 450; d += 45) {
    const mark = document.createElement("span");
    const name = NAMES[((d % 360) + 360) % 360];
    mark.textContent = name;
    if (name.length === 1) mark.className = "main";
    mark.style.left = `${d * 1.6}px`;
    $("strip").append(mark);
  }

  let [hudAt, mode, savedAt, liveAt] = [0, 0, 0, 0];
  function showHud(now) {
    if (now - hudAt < 200) return;
    hudAt = now;
    const s = engine.status();
    [here.lat, here.lon, here.unix, here.heading] = [s.lat, s.lon, s.unix, facing];
    showTime();
    mode = scene.mode;
    input.mode = mode;
    say($("mode"), WORDS[mode]);
    say($("speed"), String(Math.round(Math.abs(s.speed) * MPH)));
    $("compass").setAttribute("aria-label", `Compass: facing ${pointName(facing)}`);
    say(pads.hold, mode === 2 ? "Up" : mode === 1 ? "Brake" : "Jump");
    pads.sink.hidden = mode !== 2;
    pads.run.hidden = mode === 1;
    say(pads.action, mode === 1 ? "Get out" : "Car");
    pads.action.classList.toggle("ready", s.nearCar);
    $("near").hidden = touching || !s.nearCar;
    tellEdge();
    tellStreets();
    if (!$("info").hidden) fillInfo();
    if (now - savedAt > 5000) {
      savedAt = now;
      back({ ...here, from: place.from });
      const url = new URL(location.href);
      url.searchParams.set("lat", here.lat.toFixed(5));
      url.searchParams.set("lon", here.lon.toFixed(5));
      url.searchParams.set("heading", String(Math.round(facing) % 360));
      if (url.href !== location.href) history.replaceState(null, "", url);
    }
    // Steps are cut short after a stall, so the engine's clock falls behind a little.
    if (live && now - liveAt > 60_000) { liveAt = now; engine.setTime(Date.now() / 1000); }
  }
  let [facing, stripAt] = [0, NaN];
  function turnCompass() {
    // Row four of the view-projection points where the camera looks.
    facing = ((Math.atan2(scene.u[3], scene.u[7]) * 180) / Math.PI + 360) % 360;
    const at = Math.round(facing * 16) / 10;
    if (at !== stripAt) { stripAt = at; $("strip").style.transform = `translateX(${-at}px)`; }
  }

  // Mini-map (desktop only in CSS): redrawn at 10 a second from the cells already loaded.
  const minimap = $("minimap");
  let minimapAt = 0;
  minimap.onclick = () => {
    const wide = minimap.getAttribute("aria-expanded") !== "true";
    minimap.setAttribute("aria-expanded", String(wide));
    minimap.setAttribute("aria-label", `Mini-map: streets around you, north up. Activate to ${wide ? "narrow" : "widen"} it.`);
    minimapAt = 0;
    view.focus({ preventScroll: true });
  };
  const showMap = createMinimap($("minimap-view"));
  /** True after loading work: a block read or a piece of the map painted. */
  function drawMap(now) {
    // Not offsetParent: that is null for everything that is placed "fixed", shown or not.
    if (now < minimapAt || touching || !minimap.clientWidth) return false;
    // Read only where the map is shown, and one cell a picture.
    const unread = [...cells.values()].find((c) => c.standing && c.reply && !c.map);
    if (unread) { unread.map = mapFeatures(unread.reply.scene); return true; }
    const wide = minimap.getAttribute("aria-expanded") === "true";
    const { painted, behind } = showMap({ lat: here.lat, lon: here.lon, facing, radiusM: wide ? 500 : 250, cells: [...cells.values()].filter((c) => c.standing && c.map).map((c) => c.map) });
    minimapAt = behind ? 0 : now + 100;
    return painted > 0;
  }

  // Frame loop
  const still = { buttons: 0, ahead: 0, side: 0, yaw: 0, pitch: 0, up: 0 };
  const scene = { u: null, x: NaN, y: NaN, mode: 0, movers: null, moverCount: 0, weather: { cloud: 0.3, wet: 0, visibilityM: 30_000, wind: 0 }, width: 0, height: 0, detail: 1, calm: false };
  const scaler = createScaler({ min: small ? 0.45 : 0.4 });
  let [last, streamAt, skip, spent, handle, frames, lost, faults, dead] = [performance.now(), 0, 0, 0, 0, 0, false, 0, false];
  /** `gone`: the picture stayed away and the visitor has been told so. */
  let [gone, lostTimer] = [false, 0];

  let [wide, high] = [view.clientWidth, view.clientHeight];
  new ResizeObserver(() => { [wide, high] = [view.clientWidth, view.clientHeight]; }).observe(view);
  function fit() {
    const ratio = Math.min(devicePixelRatio || 1, small ? 1.5 : 2) * scaler.scale;
    // Steps of 8 pixels, so a small change of scale does not make new buffers.
    const [w, h] = [Math.max(16, Math.round((wide * ratio) / 8) * 8), Math.max(16, Math.round((high * ratio) / 8) * 8)];
    if (view.width !== w || view.height !== h) { view.width = w; view.height = h; }
    scene.width = w;
    scene.height = h;
    // A machine that has to draw smaller also draws fewer far trees.
    scene.detail = scaler.scale * (small ? 0.6 : 1);
    scene.calm = calm.matches;
  }

  function tick(now) {
    handle = requestAnimationFrame(tick);
    try {
      frame(now);
      faults = 0;
    } catch (error) {
      console.error(error);
      // An engine that has trapped fails at every call from then on.
      if (++faults >= 3 || refused >= 3) giveUp();
    }
  }
  function giveUp() {
    dead = true;
    pause();
    // One of these replies may be what stopped it: a reload must not read them back.
    net.drop?.([...cells.values()]);
    for (const cell of cells.values()) forget(cell);
    const words = "The city engine stopped.";
    if (!arrival.over) return over(words);
    reloadOnly(words);
  }
  /** The one way on, while playing. A mouse the page holds could not press it, and on a small screen a panel would lie over it. */
  function reloadOnly(words) {
    input.free();
    shut();
    // It may still say that something is being tried again.
    $("notice").hidden = true;
    tell(words);
    hint(words, Infinity, "Reload", reload);
  }
  function frame(now) {
    const ms = now - last;
    last = now;
    const dt = Math.min(0.1, Math.max(0, ms / 1000));
    if (skip > 0) skip--; else scaler.feed(ms, spent);
    const piece = pieceMs(ms - spent);
    spent = 0;
    fit();
    // Read while waiting too, so that keys pressed then are not acted on at landing.
    const given = input.read(dt);
    engine.advance(dt, arrival.over ? given : still, wide / Math.max(1, high), scene);
    pushing = Boolean(given.ahead || given.side);
    scene.spare = arrival.over ? MAPS_MS : Infinity;
    // Drawn before any other engine call: those may grow the memory and empty the views in `scene`.
    look.draw(scene);
    if (arrival.over) { turnCompass(); showHud(now); if (drawMap(now)) skip = 2; }
    frames++;
    const before = performance.now();
    const work = heavyWork(piece);
    if (work === "whole") skip = 2; else if (work) spent = performance.now() - before;
    if (now - streamAt > 250) { streamAt = now; stream(now); }
    if (now > skyAgain) loadSky();
    if (hintLeft > 0 && (hintLeft -= dt) <= 0) $("hint").classList.add("gone");
  }
  const run = () => { if (!handle && !lost && !dead && !document.hidden) { last = performance.now(); skip = 2; handle = requestAnimationFrame(tick); } };
  const pause = () => { cancelAnimationFrame(handle); handle = 0; };
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return pause();
    if (live && !dead) engine.setTime(Date.now() / 1000);
    if (lost && !gone) awaitPicture();
    run();
  });
  function dropped() {
    lost = true;
    pause();
    look.dispose();
    notice("The graphics card dropped the picture. Bringing it back.");
    awaitPicture();
  }
  function awaitPicture() { clearTimeout(lostTimer); lostTimer = setTimeout(noPicture, 8000); }
  function noPicture() {
    // Phones give a hidden page its picture back only when it is shown again: the wait begins anew then.
    if (dead || document.hidden) return;
    gone = true;
    if (!arrival.over) return stopped(NO_PICTURE, { retry: reload, label: "Reload" });
    reloadOnly(NO_PICTURE);
  }
  view.addEventListener("webglcontextlost", dropped);
  view.addEventListener("webglcontextrestored", () => {
    clearTimeout(lostTimer);
    try {
      look = newLook();
    } catch (error) {
      console.error(error);
      return noPicture();
    }
    if (gone) {
      gone = false;
      hintLeft = 0;
      $("hint").classList.add("gone");
      // A source in trouble is asked again when the visitor says so, not because the picture went.
      if (!arrival.over) stopped(...(centre?.state === "stopped" ? card : [""]));
      tell("The picture is back.");
    }
    // The engine still has every cell; only the graphics copies are gone. They return one a frame, the one underfoot first.
    // The one that was being made begins again: part of it was meant for the lost picture.
    if (making) { making.cell.state = "ready"; making = null; }
    redo = [...cells.values()].filter((c) => c.standing).sort((a, b) => inside(a.box) - inside(b.box));
    refused = 0;
    for (const c of cells.values()) if (c.photo === "in") { c.photo = "none"; c.photoSize = 0; }
    lost = false;
    $("notice").hidden = true;
    run();
  });
  if (gl.isContextLost()) dropped();
  run();

  return { stats: () => ({ frames, quality, scale: scaler.scale, width: view.width, height: view.height, cells: count("in"), arrived: arrival.over, live, facing, ...look.stats() }), status: () => engine.status(), input };
}
