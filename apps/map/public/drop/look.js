// The renderer: createLook(gl, options), as frozen in INTERFACES.md. WebGL2 only, no libraries.
// options: quality "low" | "medium" | "high"; vertexStride (36: uni-city ends each Vertex with a spare word);
//          onRestored(keys) after a lost context came back: geometry returns by itself, aerial photos at full size must be set again.
import { createSky, SKY_W, SKY_H } from "./look/sky.js";
import { GRID, streets, roofs, tile } from "./look/mesh.js";
import { createCityMap, createLampMap, noisePixels, CITY, LAMPS, LAMP_M, LAMP_HEIGHT, NOISE } from "./look/maps.js";
import { start, ready, texture, seen } from "./look/gl.js";
import { lampModel } from "./look/lamp.js";
import { SURFACE_VS, SURFACE_FS, DEPTH_VS, DEPTH_FS } from "./look/glsl-surface.js";
import * as S from "./look/glsl-rest.js";

const QUALITY = {
  low: { scale: 0.75, shadow: 1024, rooms: 0, pcf: 1, steps: 5, grow: "1.9", samples: 0, photo: 1024, lampReach: 220 },
  medium: { scale: 1, shadow: 2048, rooms: 1, pcf: 9, steps: 7, grow: "1.6", samples: 4, photo: 2048, lampReach: 380 },
  high: { scale: 1, shadow: 2048, rooms: 2, pcf: 9, steps: 9, grow: "1.45", samples: 4, photo: 2048, lampReach: 520 },
};
const UNITS = { tNoise: 0, tSky: 1, tShadow: 2, tCity: 3, tLamps: 4, tAerial: 5, tA: 6, tB: 7 };
const MAX_MOVERS = 1024, LEVELS = 4, SMALL = 256;
const number = (v, otherwise) => (typeof v === "number" && v === v ? v : otherwise);
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export function createLook(gl, options = {}) {
  const quality = QUALITY[options.quality] ?? QUALITY.medium, stride = options.vertexStride ?? 36, step = stride / 4;
  const canvas = gl.canvas, cells = new Map(), sky = createSky(), cityMap = createCityMap(), lampMap = createLampMap(), noise = noisePixels(), post = lampModel();
  const F = new Float32Array(144), VP = F.subarray(0, 16), SM = F.subarray(32, 48), W = 0.2126, LUMA = [W, 0.7152, 0.0722], tmp3 = new Float32Array(3), amb = new Float32Array(18), sum = new Float32Array(3);
  const counts = { drawCalls: 0, triangles: 0, textureBytes: 0, bufferBytes: 0, lamps: 0, floatTarget: false };
  const order = new Array(256), near = new Float32Array(256), sorted = new Uint8Array(MAX_MOVERS * 32), sorted32 = new Uint32Array(sorted.buffer);
  const mCount = new Int32Array(256), mOff = new Int32Array(256), DOWN = new Float32Array(4), models = new Map();
  let modelList = [], from = null, fromF = null, from32 = null, slot = 0;
  const put = (a, b, c, d) => { F[slot] = a; F[slot + 1] = b; F[slot + 2] = c; F[slot + 3] = d; slot += 4; };
  let g = null, lost = gl.isContextLost(), models0 = [], stars0 = null, mapAt = null, lampAt = null, lampCount = 0, mapsDirty = true, cellList = [], movers = 0, disposed = false;

  function build() {
    gl.getExtension("EXT_texture_filter_anisotropic");
    const hdr = !!(gl.getExtension("EXT_color_buffer_float") || gl.getExtension("EXT_color_buffer_half_float"));
    const defs = `${hdr ? "#define HDR\n" : ""}${quality.samples ? "" : "#define FXAA\n"}#define ROOMS ${quality.rooms}\n#define PCF ${quality.pcf}\n#define FAR_STEPS ${quality.steps}\n#define FAR_GROW ${quality.grow}\n#define SHADOW_SIZE ${quality.shadow}.0\n`;
    const begun = {
      surface: start(gl, defs, SURFACE_VS, SURFACE_FS), depth: start(gl, defs, DEPTH_VS, DEPTH_FS), sky: start(gl, defs, S.SKY_VS, S.SKY_FS), stars: start(gl, defs, S.STAR_VS, S.STAR_FS),
      mover: start(gl, defs, S.MOVER_VS, S.MOVER_FS), moverDepth: start(gl, defs + "#define DEPTH\n", S.MOVER_VS, DEPTH_FS), blob: start(gl, defs, S.BLOB_VS, S.BLOB_FS),
      down: start(gl, defs, S.FULL_VS, S.DOWN_FS), up: start(gl, defs, S.FULL_VS, S.UP_FS), last: start(gl, defs, S.FULL_VS, S.LAST_FS),
    };
    g = { hdr, prog: {}, multi: gl.getExtension("WEBGL_multi_draw"), aniso: gl.getExtension("EXT_texture_filter_anisotropic"), w: 0, h: 0, empty: gl.createVertexArray() };
    counts.floatTarget = hdr;
    for (const k in begun) g.prog[k] = ready(gl, k, begun[k], UNITS);
    g.noise = texture(gl, 0, gl.LINEAR_MIPMAP_LINEAR, gl.REPEAT);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, NOISE, NOISE, 0, gl.RGBA, gl.UNSIGNED_BYTE, noise); gl.generateMipmap(gl.TEXTURE_2D);
    if (g.aniso) gl.texParameterf(gl.TEXTURE_2D, g.aniso.TEXTURE_MAX_ANISOTROPY_EXT, 4);
    g.sky = texture(gl, 1, gl.LINEAR, gl.CLAMP_TO_EDGE); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, SKY_W, SKY_H); g.skyFresh = false;
    g.shadow = texture(gl, 2, gl.LINEAR, gl.CLAMP_TO_EDGE); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, quality.shadow, quality.shadow);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
    g.shadowTo = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, g.shadowTo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, g.shadow, 0); gl.drawBuffers([gl.NONE]); gl.readBuffer(gl.NONE);
    g.city = texture(gl, 3, gl.LINEAR, gl.CLAMP_TO_EDGE); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, CITY, CITY);
    g.lamps = texture(gl, 4, gl.LINEAR, gl.CLAMP_TO_EDGE); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, LAMPS, LAMPS);
    g.none = texture(gl, 5, gl.LINEAR, gl.CLAMP_TO_EDGE); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([90, 88, 82, 255]));
    g.frame = gl.createBuffer(); gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, g.frame); gl.bufferData(gl.UNIFORM_BUFFER, F.byteLength, gl.DYNAMIC_DRAW);
    g.movers = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, g.movers); gl.bufferData(gl.ARRAY_BUFFER, sorted.byteLength, gl.DYNAMIC_DRAW);
    g.lampPosts = gl.createBuffer();
    models.clear(); for (const m of models0) addModel(m); addModel(post, g.lampPosts);
    g.blob = gl.createVertexArray(); gl.bindVertexArray(g.blob); instances(g.movers); gl.bindVertexArray(null);
    if (stars0) sendStars();
    for (const c of cells.values()) { sendCell(c); if (c.small) sendAerial(c, c.small); }
    mapsDirty = true; measure();
  }

  function instances(buffer) {
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    for (const [at, size, type, norm, off] of [[4, 3, gl.FLOAT, false, 0], [5, 3, gl.FLOAT, false, 12], [6, 4, gl.UNSIGNED_BYTE, true, 24], [7, 1, gl.FLOAT, false, 28]]) {
      gl.enableVertexAttribArray(at); gl.vertexAttribPointer(at, size, type, norm, 32, off); gl.vertexAttribDivisor(at, 1);
    }
  }
  function indexed(vao, vertices, indices) {
    const vb = gl.createBuffer(), ib = gl.createBuffer();
    gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    return [vb, ib];
  }
  function addModel(m, own) {
    const vao = gl.createVertexArray(), buffers = indexed(vao, m.vertices, m.indices), axle = new Float32Array(8), seenAt = new Float32Array(8);
    for (const [at, size, type, norm, off] of [[0, 3, gl.FLOAT, false, 0], [1, 4, gl.BYTE, true, 12], [2, 4, gl.UNSIGNED_BYTE, true, 16], [3, 2, gl.FLOAT, false, 20]]) { gl.enableVertexAttribArray(at); gl.vertexAttribPointer(at, size, type, norm, 28, off); }
    instances(own ?? g.movers); gl.bindVertexArray(null);
    const v = new Float32Array(m.vertices.buffer, m.vertices.byteOffset, m.vertices.byteLength >> 2);
    for (let p = 0; p < v.length; p += 7) { const id = Math.min(7, Math.round(v[p + 5])); axle[id] += v[p + 1]; seenAt[id]++; }
    for (let i = 0; i < 8; i++) if (seenAt[i]) axle[i] /= seenAt[i];
    models.set(m.kind, { kind: m.kind, vao, buffers, count: m.indices.length, axle, bytes: m.vertices.byteLength + m.indices.byteLength }); modelList = [...models.values()];
  }
  function sendCell(c) {
    c.vao = gl.createVertexArray(); c.buffers = indexed(c.vao, c.bytes, c.indices);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, stride, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribIPointer(2, 4, gl.BYTE, stride, 20);
    gl.enableVertexAttribArray(3); gl.vertexAttribIPointer(3, 4, gl.UNSIGNED_SHORT, stride, 24);
    c.depthVao = gl.createVertexArray(); gl.bindVertexArray(c.depthVao); gl.bindBuffer(gl.ARRAY_BUFFER, c.buffers[0]); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, c.buffers[1]);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0); gl.bindVertexArray(null);
  }
  function dropCell(c) { if (!g || lost || gl.isContextLost()) return; gl.deleteVertexArray(c.vao); gl.deleteVertexArray(c.depthVao); c.buffers.forEach((b) => gl.deleteBuffer(b)); if (c.photo) gl.deleteTexture(c.photo); }
  function sendAerial(c, image) {
    if (c.photo) gl.deleteTexture(c.photo);
    c.photo = texture(gl, 5, gl.LINEAR_MIPMAP_LINEAR, gl.CLAMP_TO_EDGE); c.photoSize = image.width;
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, image); gl.generateMipmap(gl.TEXTURE_2D);
    if (g.aniso) gl.texParameterf(gl.TEXTURE_2D, g.aniso.TEXTURE_MAX_ANISOTROPY_EXT, quality.rooms ? 8 : 2);
    c.photoBytes = Math.round(image.width * image.height * 5.34);
  }
  function sendStars() {
    if (g.stars) { gl.deleteVertexArray(g.stars); gl.deleteBuffer(g.starBuffer); }
    g.stars = gl.createVertexArray(); g.starBuffer = gl.createBuffer(); gl.bindVertexArray(g.stars); gl.bindBuffer(gl.ARRAY_BUFFER, g.starBuffer); gl.bufferData(gl.ARRAY_BUFFER, stars0, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 20, 0); gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 20, 12); gl.bindVertexArray(null);
  }
  function measure() {
    let t = NOISE * NOISE * 5.34 + SKY_W * SKY_H * 8 + quality.shadow ** 2 * 4 + CITY * CITY * 4 + LAMPS * LAMPS * 4, b = sorted.byteLength + F.byteLength;
    if (g?.w) t += g.w * g.h * (g.hdr ? 8 : 4) * (1.35 + (g.samples ? g.samples * 1.5 : 0.5));
    for (const c of cells.values()) { t += c.photo ? c.photoBytes : 0; b += c.bytes.byteLength + c.indices.byteLength; }
    for (const m of models.values()) b += m.bytes;
    if (stars0) b += stars0.byteLength;
    counts.textureBytes = Math.round(t); counts.bufferBytes = b + lampCount * 32; counts.lamps = lampCount;
  }

  function targets(w, h) {
    if (g.w === w && g.h === h) return;
    if (g.free) g.free();
    g.w = w; g.h = h;
    const tex = [], fbo = [], rb = [], form = g.hdr ? gl.RGBA16F : gl.RGBA8;
    const target = (tw, th) => {
      const t = texture(gl, 6, gl.LINEAR, gl.CLAMP_TO_EDGE); gl.texStorage2D(gl.TEXTURE_2D, 1, form, tw, th);
      const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
      tex.push(t); fbo.push(f); return { t, f, w: tw, h: th };
    };
    const buffer = (format, at, n) => { const r = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, r); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, n, format, w, h); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, at, gl.RENDERBUFFER, r); rb.push(r); };
    g.flat = target(w, h);
    const most = quality.samples ? gl.getInternalformatParameter(gl.RENDERBUFFER, form, gl.SAMPLES)?.[0] ?? 0 : 0;
    g.samples = Math.min(quality.samples, most);
    if (g.samples > 1) { g.main = gl.createFramebuffer(); fbo.push(g.main); gl.bindFramebuffer(gl.FRAMEBUFFER, g.main); buffer(form, gl.COLOR_ATTACHMENT0, g.samples); buffer(gl.DEPTH_COMPONENT24, gl.DEPTH_ATTACHMENT, g.samples); }
    else { g.main = g.flat.f; gl.bindFramebuffer(gl.FRAMEBUFFER, g.main); buffer(gl.DEPTH_COMPONENT24, gl.DEPTH_ATTACHMENT, 0); }
    const state = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    if (state !== gl.FRAMEBUFFER_COMPLETE && !gl.isContextLost()) throw new Error(`picture target incomplete: ${state}`);
    g.down = []; g.up = [];
    for (let i = 0; i < LEVELS; i++) { const tw = Math.max(1, w >> (i + 1)), th = Math.max(1, h >> (i + 1)); g.down.push(target(tw, th)); if (i < LEVELS - 1) g.up.push(target(tw, th)); }
    g.free = () => { tex.forEach((t) => gl.deleteTexture(t)); fbo.forEach((f) => gl.deleteFramebuffer(f)); rb.forEach((r) => gl.deleteRenderbuffer(r)); };
    measure();
  }

  function maps(x, y) {
    if (mapsDirty || !mapAt || Math.max(Math.abs(x - mapAt[0]), Math.abs(y - mapAt[1])) > 120) {
      mapAt = [x, y]; cityMap.build(x, y, cellList);
      gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, g.city); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, CITY, CITY, gl.RGBA, gl.UNSIGNED_BYTE, cityMap.pixels);
    }
    if (mapsDirty || !lampAt || Math.max(Math.abs(x - lampAt[0]), Math.abs(y - lampAt[1])) > 24) {
      lampAt = [x, y]; lampMap.build(x, y, cellList);
      gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, g.lamps); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, LAMPS, LAMPS, gl.RGBA, gl.UNSIGNED_BYTE, lampMap.pixels);
      const reach = quality.lampReach, all = [];
      for (const { lamps } of cellList) for (let l = 0; l < lamps.length; l += 4) if (Math.hypot(lamps[l] - x, lamps[l + 1] - y) < reach) all.push(lamps[l], lamps[l + 1], lamps[l + 2], lamps[l + 3], 0, 20, 0, 0);
      lampCount = all.length / 8; gl.bindBuffer(gl.ARRAY_BUFFER, g.lampPosts); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(all), gl.DYNAMIC_DRAW); measure();
    }
    mapsDirty = false;
  }

  function light(u, weather) {
    const alt = u[23], sa = u[22], cloud = Math.min(1, Math.max(0, number(weather?.cloud, 0.2))), wet = Math.min(1, Math.max(0, number(weather?.wet, 0))), vis = Math.max(150, number(weather?.visibilityM, 16000));
    if (sky.update(sa, Math.min(vis, 16000), !g.skyFresh) || !g.skyFresh) {
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, g.sky); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, SKY_W, SKY_H, gl.RGBA, gl.HALF_FLOAT, sky.pixels); g.skyFresh = true;
    }
    sky.ambient(u[20], u[21], amb);
    const night = 1 - smooth(-0.14, 0.03, alt), through = 1 - 0.93 * smooth(0.45, 1, cloud);
    const n = Math.hypot(u[62], u[66], u[70]) || 1, lx = -u[62] / n, ly = -u[66] / n, lz = -u[70] / n;
    const bySun = sa > -0.02 || u[26] < 0.02, o = bySun ? 20 : 24, fits = lx * u[o] + ly * u[o + 1] + lz * Math.max(u[o + 2], 0.06) > 0.97;
    if (bySun) sky.sunlight(sa, tmp3);
    else { const m = 0.075 * u[27] * smooth(0, 0.2, u[26]); tmp3[0] = m * 0.80; tmp3[1] = m * 0.92; tmp3[2] = m * 1.12; }
    const any = tmp3[0] + tmp3[1] + tmp3[2] > 1e-5;
    let up = 0;
    for (let k = 0; k < 3; k++) sum[k] = amb[12 + k] + tmp3[k] * Math.max(0, bySun ? sa : u[26]) * 0.45;
    const grey = (sum[0] * W + sum[1] * 0.7152 + sum[2] * 0.0722) / Math.PI, over = cloud * cloud;
    for (let k = 0; k < 16; k++) { F[k] = u[k]; F[16 + k] = u[40 + k]; F[32 + k] = u[60 + k]; }
    // The matrix moves in steps of a 2048 map; a coarser map needs its own whole steps or its edges crawl.
    const half1 = quality.shadow / 2; for (let k = 44; k < 46; k++) F[k] = Math.floor(F[k] * half1 + 0.25) / half1;
    for (let c = 0; c < 3; c++) { for (let r = 0; r < 3; r++) F[48 + c * 4 + r] = u[28 + c * 3 + r]; F[51 + c * 4] = 0; } F[60] = F[61] = F[62] = 0; F[63] = 1;
    slot = 64;
    put(u[16], u[17], u[18], u[19]); put(u[20], u[21], u[22], alt); put(u[o], u[o + 1], u[o + 2], fits && any ? 1 : 0);
    put(tmp3[0] * through, tmp3[1] * through, tmp3[2] * through, any ? through : 0); put(u[24], u[25], u[26], u[27]);
    let bounce = 0;
    for (let k = 0; k < 6; k++, slot += 4) {
      const side = k === 5 ? 0 : k === 4 ? 1 : 0.5, d = k === 5 ? 0.20 : k === 4 ? 0 : 0.10;
      for (let c = 0; c < 3; c++) {
        const ground = d * (amb[12 + c] + tmp3[c] * through * Math.max(0, u[o + 2]));
        F[slot + c] = (amb[k * 3 + c] * (1 - over) + grey * Math.PI * side * over) + ground;
        if (k === 4) up += F[slot + c] * LUMA[c];
      }
    }
    const sunFlat = (tmp3[0] * W + tmp3[1] * 0.7152 + tmp3[2] * 0.0722) * through, all = up + sunFlat * Math.max(0.12, bySun ? sa : u[26]) + 0.30 * night;
    bounce = 0.11 * up + 0.075 * sunFlat + 0.010 * night;
    const eff = vis < 16000 ? vis * (1 + 1.5 * (vis / 16000) ** 4) : 40000;
    put((3.5 / Math.pow(all, 0.86)) * (options.exposure ?? 1), night, cloud, wet); put(3.912 / eff, Math.min(30, Math.max(0, number(weather?.wind, 3))), night, smooth(0.09, -0.02, alt) || (alt < -0.02 ? 1 : 0));
    put(cityMap.x, cityMap.y, 1 / (CITY * GRID), 1); put(lampMap.x, lampMap.y, 1 / (LAMPS * LAMP_M), LAMP_HEIGHT); put(g.w, g.h, 1 / g.w, 1 / g.h);
    put(bounce * 1.08, bounce, bounce * 0.86, 0); put(grey * 0.98, grey, grey * 1.03, bySun && any && alt > -0.02 ? 1 : 0);
    gl.bindBuffer(gl.UNIFORM_BUFFER, g.frame); gl.bufferSubData(gl.UNIFORM_BUFFER, 0, F);
    return any && fits;
  }

  // Draws the visible tiles of one cell, near ones first: one call with WEBGL_multi_draw, else one call over their span.
  function tiles(c, m, casters, ex, ey) {
    let n = 0;
    for (const t of c.tiles) {
      if (casters && !t.caster || !seen(m, t.box, casters)) continue;
      const b = t.box, dx = Math.max(b[0] - ex, 0, ex - b[3]), dy = Math.max(b[1] - ey, 0, ey - b[4]), d = dx * dx + dy * dy + (t.caster ? 0 : 1);
      let k = n++;
      while (k > 0 && near[k - 1] > d) { near[k] = near[k - 1]; order[k] = order[k - 1]; k--; }
      near[k] = d; order[k] = t;
    }
    if (!n) return;
    counts.drawCalls++;
    if (g.multi) {
      for (let k = 0; k < n; k++) { mCount[k] = order[k].count; mOff[k] = order[k].first * 4; counts.triangles += order[k].count / 3; }
      g.multi.multiDrawElementsWEBGL(gl.TRIANGLES, mCount, 0, gl.UNSIGNED_INT, mOff, 0, n);
    } else {
      let a = Infinity, b = 0; for (let k = 0; k < n; k++) { a = Math.min(a, order[k].first); b = Math.max(b, order[k].first + order[k].count); }
      gl.drawElements(gl.TRIANGLES, b - a, gl.UNSIGNED_INT, a * 4); counts.triangles += (b - a) / 3;
    }
  }

  const kindStart = new Int32Array(33), kindCount = new Int32Array(33), kindOf = (f, i) => { const k = Math.round(f[i * 8 + 5]); return k >= 0 && k < 32 ? k : 32; };
  function sortMovers(bytes, n) {
    n = Math.min(n | 0, MAX_MOVERS, bytes ? (bytes.byteLength / 32) | 0 : 0); movers = 0; kindCount.fill(0);
    if (!n) return;
    if (bytes.byteOffset & 3) bytes = bytes.slice();
    // Colours are not numbers: whole words are copied, because a float copy may change bits that look like NaN.
    if (from?.buffer !== bytes.buffer || from.byteOffset !== bytes.byteOffset || from.byteLength !== bytes.byteLength) { from = bytes; fromF = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 2); from32 = new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 2); }
    const f = fromF;
    for (let i = 0; i < n; i++) { const k = kindOf(f, i); if (models.has(k) && k !== 20) { kindCount[k]++; movers++; } }
    for (let k = 0, at = 0; k < 32; k++) { kindStart[k] = at; at += kindCount[k]; kindCount[k] = 0; }
    for (let i = 0; i < n; i++) { const k = kindOf(f, i); if (!models.has(k) || k === 20) continue; const to = (kindStart[k] + kindCount[k]++) * 8; for (let q = 0; q < 8; q++) sorted32[to + q] = from32[i * 8 + q]; }
    gl.bindBuffer(gl.ARRAY_BUFFER, g.movers); gl.bufferSubData(gl.ARRAY_BUFFER, 0, sorted, 0, movers * 32);
  }
  function drawMovers(prog) {
    gl.useProgram(prog.p);
    for (const m of modelList) {
      const kind = m.kind, n = kind === 20 ? lampCount : kindCount[kind];
      if (!n) continue;
      gl.bindVertexArray(m.vao); gl.uniform1fv(prog.at.uAxle, m.axle);
      if (kind !== 20) { const o = kindStart[kind] * 32; gl.bindBuffer(gl.ARRAY_BUFFER, g.movers); gl.vertexAttribPointer(4, 3, gl.FLOAT, false, 32, o); gl.vertexAttribPointer(5, 3, gl.FLOAT, false, 32, o + 12); gl.vertexAttribPointer(6, 4, gl.UNSIGNED_BYTE, true, 32, o + 24); gl.vertexAttribPointer(7, 1, gl.FLOAT, false, 32, o + 28); }
      gl.drawElementsInstanced(gl.TRIANGLES, m.count, gl.UNSIGNED_INT, 0, n); counts.drawCalls++; counts.triangles += (m.count / 3) * n;
    }
  }
  const bind = (unit, t) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); };
  function pass(prog, to, w, h, a, b, x, y, z, v) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, to); gl.viewport(0, 0, w, h); gl.useProgram(prog.p); bind(6, a); if (b) bind(7, b);
    DOWN[0] = x; DOWN[1] = y; DOWN[2] = z; DOWN[3] = v; gl.uniform4fv(prog.at.uStep, DOWN); gl.drawArrays(gl.TRIANGLES, 0, 3); counts.drawCalls++; counts.triangles++;
  }

  function draw({ u, movers: bytes, moverCount = 0, weather, width, height }) {
    if (lost || disposed || gl.isContextLost() || !(width > 0 && height > 0)) return;
    if (!g) build();
    counts.drawCalls = 0; counts.triangles = 0;
    targets(Math.max(2, Math.round(width * quality.scale)), Math.max(2, Math.round(height * quality.scale)));
    maps(u[16], u[17]);
    const shadows = light(u, weather), P = g.prog, sm = SM, vp = VP;
    sortMovers(bytes, moverCount);
    gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE); gl.disable(gl.SCISSOR_TEST); gl.disable(gl.STENCIL_TEST); gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.depthFunc(gl.LEQUAL); gl.colorMask(true, true, true, true);
    bind(2, null); bind(0, g.noise); bind(1, g.sky); bind(3, g.city); bind(4, g.lamps);
    gl.bindFramebuffer(gl.FRAMEBUFFER, g.shadowTo); gl.viewport(0, 0, quality.shadow, quality.shadow); gl.clearDepth(1); gl.clear(gl.DEPTH_BUFFER_BIT);
    if (shadows) {
      gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1.6, 2); gl.useProgram(P.depth.p);
      for (const c of cellList) { gl.bindVertexArray(c.depthVao); tiles(c, sm, true, u[56], u[57]); }
      drawMovers(P.moverDepth); gl.disable(gl.POLYGON_OFFSET_FILL);
    }
    bind(2, g.shadow);
    gl.bindFramebuffer(gl.FRAMEBUFFER, g.main); gl.viewport(0, 0, g.w, g.h); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    drawMovers(P.mover);
    gl.useProgram(P.surface.p);
    for (const c of cellList) { const b = c.bounds, dx = Math.max(b[0] - u[16], 0, u[16] - b[2]), dy = Math.max(b[1] - u[17], 0, u[17] - b[3]); c.far = dx * dx + dy * dy; }
    for (let i = 1; i < cellList.length; i++) { const c = cellList[i]; let k = i; while (k > 0 && cellList[k - 1].far > c.far) { cellList[k] = cellList[k - 1]; k--; } cellList[k] = c; }
    for (const c of cellList) {
      bind(5, c.photo ?? g.none); gl.uniform4fv(P.surface.at.uBox, c.box); gl.uniform2f(P.surface.at.uPhoto, c.photo ? 1 : 0, c.photoSize || 1);
      gl.bindVertexArray(c.vao); tiles(c, vp, false, u[16], u[17]);
    }
    gl.useProgram(P.sky.p); gl.bindVertexArray(g.empty); gl.drawArrays(gl.TRIANGLES, 0, 3); counts.drawCalls++; counts.triangles++;
    gl.enable(gl.BLEND); gl.depthMask(false);
    if (g.stars && F[64 + 4 * 11 + 1] > 0.05) { gl.blendFunc(gl.ONE, gl.ONE); gl.useProgram(P.stars.p); gl.bindVertexArray(g.stars); gl.drawArrays(gl.POINTS, 0, stars0.length / 5); counts.drawCalls++; }
    if (movers) { gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE); gl.useProgram(P.blob.p); gl.bindVertexArray(g.blob); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, movers); counts.drawCalls++; counts.triangles += movers * 2; }
    gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST);
    if (g.samples > 1) { gl.bindFramebuffer(gl.READ_FRAMEBUFFER, g.main); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, g.flat.f); gl.blitFramebuffer(0, 0, g.w, g.h, 0, 0, g.w, g.h, gl.COLOR_BUFFER_BIT, gl.NEAREST); }
    gl.bindVertexArray(g.empty);
    let from = g.flat;
    for (let i = 0; i < LEVELS; i++) { const d = g.down[i]; pass(P.down, d.f, d.w, d.h, from.t, null, 1 / from.w, 1 / from.h, i ? 0 : 1, 0); from = d; }
    for (let i = LEVELS - 2; i >= 0; i--) { const d = g.up[i]; pass(P.up, d.f, d.w, d.h, from.t, g.down[i].t, 1 / from.w, 1 / from.h, 0.8, 0); from = d; }
    pass(P.last, null, width, height, g.flat.t, from.t, 1 / g.w, 1 / g.h, 0.10, 0);
    gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.bindVertexArray(null); bind(6, null); bind(7, null);
  }

  const onLost = (e) => { e.preventDefault(); lost = true; };
  const onBack = () => { if (disposed) return; lost = false; g = null; mapAt = lampAt = null; for (const c of cells.values()) c.photo = null; build(); options.onRestored?.([...cells.keys()]); };
  canvas?.addEventListener?.("webglcontextlost", onLost); canvas?.addEventListener?.("webglcontextrestored", onBack);
  if (!lost) build();

  const look = {
    addCell(key, { vertices, indices, box }) {
      if (vertices.byteLength % stride) throw new Error(`cell ${key}: ${vertices.byteLength} vertex bytes are not a whole number of ${stride}-byte vertices`);
      const bytes = vertices.slice(), f = new Float32Array(bytes.buffer), u16 = new Uint16Array(bytes.buffer), i8 = new Int8Array(bytes.buffer), n = f.length / step;
      if (indices.length % 3) throw new Error(`cell ${key}: ${indices.length} indices are not whole triangles`);
      for (let v = 0; v < n; v++) for (let k = 0; k < 5; k++) if (!Number.isFinite(f[v * step + k])) throw new Error(`cell ${key}: vertex ${v} has no finite place`);
      for (let i = 0; i < indices.length; i++) if (indices[i] >= n) throw new Error(`cell ${key}: index ${indices[i]} of ${n} vertices`);
      look.removeCell(key);
      const roof = roofs(f, u16, i8, step, indices), under = (x, y) => { const i = Math.floor(x / GRID) - roof.x, j = Math.floor(y / GRID) - roof.y; return i >= 0 && j >= 0 && i < roof.w && j < roof.h && roof.z[j * roof.w + i] > 0; };
      const lamps = streets(f, u16, i8, step, indices, under), cut = tile(f, i8, step, indices), bounds = [Infinity, Infinity, -Infinity, -Infinity];
      for (const { box: b } of cut.tiles) { bounds[0] = Math.min(bounds[0], b[0]); bounds[1] = Math.min(bounds[1], b[1]); bounds[2] = Math.max(bounds[2], b[3]); bounds[3] = Math.max(bounds[3], b[4]); }
      const c = { key, bytes, indices: cut.indices, tiles: cut.tiles, box: new Float32Array(box ?? [0, 0, 1, 1]), roof, lamps, bounds, far: 0, photo: null, photoSize: 0, photoBytes: 0, small: null };
      cells.set(key, c); cellList = [...cells.values()]; mapsDirty = true;
      if (g && !lost) { sendCell(c); measure(); }
    },
    setAerial(key, image) {
      const c = cells.get(key); if (!c || !image?.width) return false;
      const fit = (n) => { const k = new OffscreenCanvas(n, n); k.getContext("2d").drawImage(image, 0, 0, n, n); return k; };
      c.small = fit(SMALL);
      if (g && !lost) { sendAerial(c, image.width > quality.photo ? fit(quality.photo) : image); measure(); }
      return true;
    },
    removeCell(key) { const c = cells.get(key); if (!c) return; dropCell(c); cells.delete(key); cellList = [...cells.values()]; mapsDirty = true; measure(); },
    setModels(list) {
      models0 = list.map((m) => ({ kind: m.kind, vertices: m.vertices.slice(), indices: m.indices.slice() }));
      if (!g || lost || gl.isContextLost()) return;
      for (const m of models.values()) { gl.deleteVertexArray(m.vao); m.buffers.forEach((b) => gl.deleteBuffer(b)); }
      models.clear(); for (const m of models0) addModel(m); addModel(post, g.lampPosts); measure();
    },
    setStars(data) { stars0 = data.slice(); if (g && !lost) { sendStars(); measure(); } },
    draw,
    stats: () => counts,
    dispose() {
      if (disposed) return; disposed = true;
      canvas?.removeEventListener?.("webglcontextlost", onLost); canvas?.removeEventListener?.("webglcontextrestored", onBack);
      if (!g || lost || gl.isContextLost()) return;
      for (const c of cells.values()) dropCell(c);
      for (const m of models.values()) { gl.deleteVertexArray(m.vao); m.buffers.forEach((b) => gl.deleteBuffer(b)); }
      g.free?.(); for (const p of Object.values(g.prog)) gl.deleteProgram(p.p);
      for (const t of [g.noise, g.sky, g.shadow, g.city, g.lamps, g.none]) gl.deleteTexture(t);
      for (const b of [g.frame, g.movers, g.lampPosts, g.starBuffer]) if (b) gl.deleteBuffer(b);
      for (const v of [g.empty, g.blob, g.stars]) if (v) gl.deleteVertexArray(v);
      gl.deleteFramebuffer(g.shadowTo); cells.clear(); cellList = []; g = null;
    },
  };
  return look;
}
