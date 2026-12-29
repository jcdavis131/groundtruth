// The renderer: createLook(gl, options), as frozen in INTERFACES.md. WebGL2 only, no libraries.
// options: quality "low" | "medium" | "high"; vertexStride (36, as uni-city's Vertex);
//          reducedMotion: still trees and slow water unless draw() says otherwise;
//          keep: false gives a cell's vertices back once the graphics card has them; after a lost context the caller then adds its cells again;
//          onRestored(keys) after a lost context came back: geometry returns by itself, aerial photos at full size must be set again.
import { createSky, SKY_W, SKY_H } from "./look/sky.js";
import { GRID, TOWN, streets, roofs, lots, beside, roofed, tile, whole } from "./look/mesh.js";
import { createCityMap, createLampMap, noisePixels, CITY, LAMPS, LAMP_M, LAMP_HEIGHT, NOISE } from "./look/maps.js";
import { start, ready, texture, seen } from "./look/gl.js";
import { lampModel } from "./look/lamp.js";
import { planterModel } from "./look/planter.js";
import { SURFACE_VS, SURFACE_FS, DEPTH_VS, DEPTH_FS } from "./look/glsl-surface.js";
import * as S from "./look/glsl-rest.js";
import * as T from "./look/glsl-nature.js";
import { wavePixels, leafPixels, leafy, lensOf, sortProps, crownPixels, isTree, WAVES, LEAVES, CROWN, BROAD, SIGNAL, LAMP } from "./look/nature.js";

const QUALITY = {
  low: { scale: 0.75, shadow: 1024, rooms: 0, pcf: 1, steps: 5, grow: "1.9", samples: 0, photo: 1024, lampReach: 220, whole: 26, most: 36, sprays: 110, card: 128, cards: 650, signals: 260 },
  medium: { scale: 1, shadow: 2048, rooms: 1, pcf: 9, steps: 7, grow: "1.6", samples: 4, photo: 2048, lampReach: 380, whole: 48, most: 110, sprays: 150, card: 256, cards: 1300, signals: 420 },
  high: { scale: 1, shadow: 4096, rooms: 2, pcf: 9, steps: 9, grow: "1.45", samples: 4, photo: 4096, lampReach: 520, whole: 64, most: 150, sprays: 220, card: 256, cards: 1900, signals: 520 },
};
const UNITS = { tNoise: 0, tSky: 1, tShadow: 2, tCity: 3, tLamps: 4, tAerial: 5, tA: 6, tB: 7, tCover: 8, tCrown: 9, tWave: 10, tLeaf: 11, tCard: 12, tCardN: 13, tTown: 14 };
/** The baked views of a tree: looking down by 0, 45 and 90 degrees; sine, cosine, half width, half height in tree units. */
const VIEWS = [0, 1, 2].map((k) => { const s = Math.sin(k * Math.PI / 4), c = Math.cos(k * Math.PI / 4); return [s, c, 1.22, 0.60 * c + 1.22 * s]; }), CARDS = new Float32Array(VIEWS.flat());
const REGATHER = 6;                               // metres the eye may move before the whole trees are chosen again
const TREES = 144;                                // where `trees` lies in the frame block, in numbers
const MAX_MOVERS = 1024, LEVELS = 4, SMALL = 256;
const BUS = 3, BUS_LEFT = 4;
const number = (v, otherwise) => (typeof v === "number" && v === v ? v : otherwise);
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export function createLook(gl, options = {}) {
  const quality = QUALITY[options.quality] ?? QUALITY.medium, stride = options.vertexStride ?? 36, step = stride / 4;
  const canvas = gl.canvas, cells = new Map(), sky = createSky(), cityMap = createCityMap(), lampMap = createLampMap(), noise = noisePixels(), waves = wavePixels(), leafSize = quality.rooms ? LEAVES : 256, leaves = leafPixels(leafSize), post = lampModel(), planter = planterModel();
  const F = new Float32Array(160), VP = F.subarray(0, 16), SM = F.subarray(32, 48), W = 0.2126, LUMA = [W, 0.7152, 0.0722], tmp3 = new Float32Array(3), amb = new Float32Array(18), sum = new Float32Array(3);
  const counts = { drawCalls: 0, triangles: 0, textureBytes: 0, bufferBytes: 0, keptBytes: 0, lamps: 0, planters: 0, trees: 0, wholeTrees: 0, signals: 0, floatTarget: false };
  const order = new Array(256), near = new Float32Array(256), sorted = new Uint8Array(MAX_MOVERS * 32), sorted32 = new Uint32Array(sorted.buffer);
  const mCount = new Int32Array(256), mOff = new Int32Array(256), DOWN = new Float32Array(4), models = new Map();
  let plants = new Map(), nearAt = null, nearRing = 0, nearDetail = 0, arm, modelList = [], from = null, fromF = null, from32 = null, slot = 0;
  const put = (a, b, c, d) => { F[slot] = a; F[slot + 1] = b; F[slot + 2] = c; F[slot + 3] = d; slot += 4; };
  let g = null, lost = gl.isContextLost(), models0 = [], stars0 = null, mapAt = null, lampAt = null, lampCount = 0, planterCount = 0, mapsDirty = true, cellList = [], movers = 0, disposed = false;

  function build() {
    gl.getExtension("EXT_texture_filter_anisotropic");
    const hdr = !!(gl.getExtension("EXT_color_buffer_float") || gl.getExtension("EXT_color_buffer_half_float"));
    const defs = `${hdr ? "#define HDR\n" : ""}${quality.samples ? "" : "#define FXAA\n"}#define ROOMS ${quality.rooms}\n#define PCF ${quality.pcf}\n#define FAR_STEPS ${quality.steps}\n#define FAR_GROW ${quality.grow}\n#define SHADOW_SIZE ${quality.shadow}.0\n`;
    const cover = quality.samples ? `#define COVERAGE\n${defs}` : defs;
    const begun = {
      tree: start(gl, cover, T.TREE_VS, T.TREE_FS), bake: start(gl, `#define BAKE\n${defs}`, T.TREE_VS, T.TREE_FS), card: start(gl, cover, T.CARD_VS, T.CARD_FS), cardDepth: start(gl, `#define DEPTH\n${defs}`, T.CARD_VS, T.CARD_DEPTH_FS),
      prop: start(gl, defs, T.PROP_VS, T.PROP_FS), propDepth: start(gl, `#define DEPTH\n${defs}`, T.PROP_VS, DEPTH_FS),
      surface: start(gl, defs, SURFACE_VS, SURFACE_FS), depth: start(gl, defs, DEPTH_VS, DEPTH_FS), sky: start(gl, defs, S.SKY_VS, S.SKY_FS), stars: start(gl, defs, S.STAR_VS, S.STAR_FS),
      mover: start(gl, defs, S.MOVER_VS, S.MOVER_FS), moverDepth: start(gl, defs + "#define DEPTH\n", S.MOVER_VS, DEPTH_FS), blob: start(gl, defs, S.BLOB_VS, S.BLOB_FS),
      down: start(gl, defs, S.FULL_VS, S.DOWN_FS), up: start(gl, defs, S.FULL_VS, S.UP_FS), last: start(gl, defs, S.FULL_VS, S.LAST_FS),
    };
    g = { hdr, prog: {}, multi: gl.getExtension("WEBGL_multi_draw"), aniso: gl.getExtension("EXT_texture_filter_anisotropic"), w: 0, h: 0, empty: gl.createVertexArray() };
    g.anisoMax = g.aniso ? gl.getParameter(g.aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT) : 1;
    counts.floatTarget = hdr;
    for (const k in begun) g.prog[k] = ready(gl, k, begun[k], UNITS);
    g.noise = texture(gl, 0, gl.LINEAR_MIPMAP_LINEAR, gl.REPEAT);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, NOISE, NOISE, 0, gl.RGBA, gl.UNSIGNED_BYTE, noise); gl.generateMipmap(gl.TEXTURE_2D);
    if (g.aniso) gl.texParameterf(gl.TEXTURE_2D, g.aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(4, g.anisoMax));
    g.sky = texture(gl, 1, gl.LINEAR, gl.CLAMP_TO_EDGE); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, SKY_W, SKY_H); g.skyFresh = false;
    g.shadow = texture(gl, 2, gl.LINEAR, gl.CLAMP_TO_EDGE); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, quality.shadow, quality.shadow);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
    g.shadowTo = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, g.shadowTo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, g.shadow, 0); gl.drawBuffers([gl.NONE]); gl.readBuffer(gl.NONE);
    g.city = texture(gl, 3, gl.LINEAR, gl.CLAMP_TO_EDGE); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, CITY, CITY);
    g.lamps = texture(gl, 4, gl.LINEAR, gl.CLAMP_TO_EDGE); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, LAMPS, LAMPS);
    g.none = texture(gl, 5, gl.LINEAR, gl.CLAMP_TO_EDGE); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([90, 88, 82, 255]));
    g.black = texture(gl, 8, gl.LINEAR, gl.CLAMP_TO_EDGE); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    g.wave = texture(gl, 10, gl.LINEAR_MIPMAP_LINEAR, gl.REPEAT); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, WAVES, WAVES, 0, gl.RGBA, gl.UNSIGNED_BYTE, waves); gl.generateMipmap(gl.TEXTURE_2D);
    if (g.aniso) gl.texParameterf(gl.TEXTURE_2D, g.aniso.TEXTURE_MAX_ANISOTROPY_EXT, quality.rooms > 1 ? Math.min(16, g.anisoMax) : quality.rooms ? Math.min(8, g.anisoMax) : 2);
    g.leaf = layers(11, leafSize, 2, leaves); g.nearTrees = gl.createBuffer(); nearAt = null;
    g.frame = gl.createBuffer(); gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, g.frame); gl.bufferData(gl.UNIFORM_BUFFER, F.byteLength, gl.DYNAMIC_DRAW);
    g.movers = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, g.movers); gl.bufferData(gl.ARRAY_BUFFER, sorted.byteLength, gl.DYNAMIC_DRAW);
    g.lampPosts = gl.createBuffer(); g.planterPosts = gl.createBuffer();
    models.clear(); plants.clear(); addModels();
    g.blob = gl.createVertexArray(); gl.bindVertexArray(g.blob); instances(g.movers); gl.bindVertexArray(null);
    if (stars0) sendStars();
    for (const c of cells.values()) { sendCell(c); if (c.small) sendAerial(c, c.small); }
    mapsDirty = true; measure();
  }

  /** A stack of `n` square pictures with their smaller copies; without pixels it is left to be drawn into. */
  function layers(unit, size, n, pixels) {
    const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D_ARRAY, t); gl.texStorage3D(gl.TEXTURE_2D_ARRAY, Math.log2(size) + 1, gl.RGBA8, size, size, n);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D_ARRAY, k, v);
    if (pixels) { gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, 0, size, size, n, gl.RGBA, gl.UNSIGNED_BYTE, pixels); gl.generateMipmap(gl.TEXTURE_2D_ARRAY); }
    return t;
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
  /** Cars, people, invented lamps and planters go to `models`; trees, signals and mapped lamps to `plants`, which movers can never name. */
  function addModels() {
    for (const m of models0) if (m.kind < BROAD) addModel(m); addModel(post, g.lampPosts); addModel(planter, g.planterPosts);
    for (const m of models0) if (m.kind >= BROAD) addPlant(m);
    const lamp = models0.find((m) => m.kind === LAMP); arm = lamp ? lensOf(lamp) : undefined;
    bakeCards(); nearAt = null; mapsDirty = true;
  }
  function dropModels() {
    for (const m of [...models.values(), ...plants.values()]) { gl.deleteVertexArray(m.vao); m.buffers.forEach((b) => gl.deleteBuffer(b)); }
    for (const t of [g.card, g.cardN]) if (t) gl.deleteTexture(t);
    g.card = g.cardN = null; models.clear(); plants.clear();
  }
  function addPlant(m) {
    const grown = isTree(m.kind) ? leafy(m, quality.sprays) : m, vao = gl.createVertexArray(), buffers = indexed(vao, grown.vertices, grown.indices);
    for (const [at, size, type, norm, off] of [[0, 3, gl.FLOAT, false, 0], [1, 4, gl.BYTE, true, 12], [2, 4, gl.UNSIGNED_BYTE, true, 16], [3, 2, gl.FLOAT, false, 20]]) { gl.enableVertexAttribArray(at); gl.vertexAttribPointer(at, size, type, norm, 28, off); }
    if (isTree(m.kind)) instances(g.nearTrees);
    gl.bindVertexArray(null); plants.set(m.kind, { kind: m.kind, vao, buffers, count: grown.indices.length, bytes: grown.vertices.byteLength + grown.indices.byteLength });
  }
  /** Draws each kind of tree from three heights into the pictures on the far cards. */
  function bakeCards() {
    const kinds = [...plants.values()].filter((m) => isTree(m.kind)), N = quality.card; if (!kinds.length) return;
    g.card = layers(12, N, 9); g.cardN = layers(13, N, 9); gl.activeTexture(gl.TEXTURE12); gl.bindTexture(gl.TEXTURE_2D_ARRAY, null); gl.activeTexture(gl.TEXTURE13); gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    const f = gl.createFramebuffer(), d = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, d); gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, N, N);
    gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, d);
    gl.useProgram(g.prog.bake.p); gl.activeTexture(gl.TEXTURE11); gl.bindTexture(gl.TEXTURE_2D_ARRAY, g.leaf);
    gl.viewport(0, 0, N, N); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE); gl.disable(gl.SCISSOR_TEST); gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.colorMask(true, true, true, true); gl.clearColor(0, 0, 0, 0); gl.clearDepth(1);
    for (const m of kinds) for (let v = 0; v < 3; v++) {
      const at = (m.kind - BROAD) * 3 + v; gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, g.card, 0, at); gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, g.cardN, 0, at);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.uniform4fv(g.prog.bake.at.uView, VIEWS[v]); gl.uniform1f(g.prog.bake.at.uKind, m.kind); gl.bindVertexArray(m.vao); gl.drawElementsInstanced(gl.TRIANGLES, m.count, gl.UNSIGNED_INT, 0, 1);
    }
    gl.bindVertexArray(null); gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(f); gl.deleteRenderbuffer(d);
    for (const [unit, t] of [[12, g.card], [13, g.cardN]]) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D_ARRAY, t); gl.generateMipmap(gl.TEXTURE_2D_ARRAY); }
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
    gl.enableVertexAttribArray(4); gl.vertexAttribIPointer(4, 1, gl.UNSIGNED_INT, stride, 32);
    c.depthVao = gl.createVertexArray(); gl.bindVertexArray(c.depthVao); gl.bindBuffer(gl.ARRAY_BUFFER, c.buffers[0]); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, c.buffers[1]);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0); gl.bindVertexArray(null);
    c.wild = c.crowns = c.town = c.propVao = c.propBuffer = null; gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    if (c.cover) { c.wild = texture(gl, 8, gl.LINEAR_MIPMAP_LINEAR, gl.CLAMP_TO_EDGE); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, c.cover.side, c.cover.side, 0, gl.RGBA, gl.UNSIGNED_BYTE, c.cover.pixels); gl.generateMipmap(gl.TEXTURE_2D); }
    if (c.props) { c.propBuffer = gl.createBuffer(); c.propVao = gl.createVertexArray(); gl.bindVertexArray(c.propVao); gl.bindBuffer(gl.ARRAY_BUFFER, c.propBuffer); gl.bufferData(gl.ARRAY_BUFFER, c.props.bytes, gl.STATIC_DRAW); instances(c.propBuffer); gl.bindVertexArray(null); }
    if (c.shade) { c.crowns = texture(gl, 9, gl.LINEAR, gl.CLAMP_TO_EDGE); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, CROWN, CROWN, 0, gl.RED, gl.UNSIGNED_BYTE, c.shade); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4); }
    sendTown(c);
    if (options.keep === false) c.bytes = c.indices = null;
  }
  function sendTown(c) {
    if (c.town) gl.deleteTexture(c.town);
    c.town = c.share && texture(gl, 14, gl.LINEAR, gl.CLAMP_TO_EDGE);
    if (c.town) gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, TOWN, TOWN, 0, gl.RED, gl.UNSIGNED_BYTE, c.share);
  }
  /** A block has come or gone: whatever stands beside it is to count the roofs around anew. */
  const due = new Set(), recount = (box) => { for (const c of cellList) if (beside(c.box, box)) due.add(c); };
  /** One block a picture, or all at once where `ms` sets no limit. */
  function towns(ms = Infinity) {
    for (const c of due) {
      due.delete(c);
      if (cells.get(c.key) !== c) continue;
      c.share = roofed(c.box, cellList); sendTown(c); measure();
      if (ms < Infinity) return;
    }
  }
  function dropCell(c) { if (!g || lost || gl.isContextLost()) return; gl.deleteVertexArray(c.vao); gl.deleteVertexArray(c.depthVao); c.buffers.forEach((b) => gl.deleteBuffer(b)); for (const t of [c.photo, c.wild, c.crowns, c.town]) if (t) gl.deleteTexture(t); if (c.propVao) { gl.deleteVertexArray(c.propVao); gl.deleteBuffer(c.propBuffer); } }
  function sendAerial(c, image) {
    if (c.photo) gl.deleteTexture(c.photo);
    c.photo = texture(gl, 5, gl.LINEAR_MIPMAP_LINEAR, gl.CLAMP_TO_EDGE); c.photoSize = image.width;
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, image); gl.generateMipmap(gl.TEXTURE_2D);
    // Ground and roofs are seen at a slant: anisotropy is what keeps the photo sharp down the street.
    if (g.aniso) gl.texParameterf(gl.TEXTURE_2D, g.aniso.TEXTURE_MAX_ANISOTROPY_EXT, quality.rooms > 1 ? Math.min(16, g.anisoMax) : quality.rooms ? Math.min(8, g.anisoMax) : 2);
    c.photoBytes = Math.round(image.width * image.height * 5.34);
  }
  function sendStars() {
    if (g.stars) { gl.deleteVertexArray(g.stars); gl.deleteBuffer(g.starBuffer); }
    g.stars = gl.createVertexArray(); g.starBuffer = gl.createBuffer(); gl.bindVertexArray(g.stars); gl.bindBuffer(gl.ARRAY_BUFFER, g.starBuffer); gl.bufferData(gl.ARRAY_BUFFER, stars0, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 20, 0); gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 20, 12); gl.bindVertexArray(null);
  }
  function measure() {
    let t = NOISE * NOISE * 5.34 + SKY_W * SKY_H * 8 + quality.shadow ** 2 * 4 + CITY * CITY * 4 + LAMPS * LAMPS * 4 + WAVES * WAVES * 5.34 + leafSize * leafSize * 10.7 + (g?.card ? quality.card ** 2 * 9 * 10.7 : 0), b = sorted.byteLength + F.byteLength, kept = 0;
    if (g?.w) t += g.w * g.h * (g.hdr ? 8 : 4) * (1.35 + (g.samples ? g.samples * 1.5 : 0.5));
    for (const c of cells.values()) { t += (c.photo ? c.photoBytes : 0) + (c.wild ? c.cover.side ** 2 * 5.34 : 0) + (c.crowns ? CROWN * CROWN : 0) + (c.town ? TOWN * TOWN : 0); b += c.size + (c.props?.bytes.byteLength ?? 0); if (c.bytes) kept += c.size; }
    for (const m of [...models.values(), ...plants.values()]) b += m.bytes;
    if (stars0) b += stars0.byteLength;
    counts.textureBytes = Math.round(t); counts.bufferBytes = b + (lampCount + planterCount) * 32; counts.keptBytes = kept; counts.lamps = lampCount; counts.planters = planterCount;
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

  /** The two small maps follow the eye and the cells, in steps; what is drawn meanwhile uses them as they were. */
  let following = null;
  const beyond = (at, x, y, most) => !at || Math.max(Math.abs(x - at[0]), Math.abs(y - at[1])) > most;
  function* follow(x, y) {
    // A list of its own: draw() sorts `cellList` anew in every picture, and one cell would be taken twice and another left out.
    const all = mapsDirty, list = [...cellList]; mapsDirty = false;
    if (all || beyond(mapAt, x, y, 120)) {
      mapAt = [x, y]; yield* cityMap.build(x, y, list);
      gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, g.city); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, CITY, CITY, gl.RGBA, gl.UNSIGNED_BYTE, cityMap.pixels);
      yield;
    }
    if (all || beyond(lampAt, x, y, 24)) {
      lampAt = [x, y]; yield* lampMap.build(x, y, list, arm);
      gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, g.lamps); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, LAMPS, LAMPS, gl.RGBA, gl.UNSIGNED_BYTE, lampMap.pixels);
      const reach = quality.lampReach, posts = [], planters = [];
      for (const { lamps, mapped } of list) if (!mapped) for (let l = 0; l < lamps.length; l += 4) if (Math.hypot(lamps[l] - x, lamps[l + 1] - y) < reach) {
        posts.push(lamps[l], lamps[l + 1], lamps[l + 2], lamps[l + 3], 0, 20, 0, 0);
        // Invented planters beside some invented lamps, on the pavement side and a little along the
        // street. Which lamps get one is fixed by where they stand, so they do not come and go.
        const h = Math.abs(Math.sin(lamps[l] * 12.9898 + lamps[l + 1] * 78.233) * 43758.5453) % 1;
        if (h < 0.45) continue;
        const [sh, ch] = [Math.sin(lamps[l + 3]), Math.cos(lamps[l + 3])], along = h < 0.72 ? 3.2 : -3.2;
        planters.push(lamps[l] + ch * along - sh * 0.9, lamps[l + 1] - sh * along - ch * 0.9, lamps[l + 2], lamps[l + 3] + h * 0.6, 0, 21, 0, 0);
      }
      lampCount = posts.length / 8; gl.bindBuffer(gl.ARRAY_BUFFER, g.lampPosts); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(posts), gl.DYNAMIC_DRAW);
      planterCount = planters.length / 8; gl.bindBuffer(gl.ARRAY_BUFFER, g.planterPosts); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(planters), gl.DYNAMIC_DRAW); measure();
    }
  }
  /** `ms`: how long the maps may take in this picture. Without it, and the first time, they are made at once. */
  function maps(x, y, ms = Infinity) {
    if (!mapAt || !lampAt || ms === Infinity) {
      if (following) whole(following);
      following = null;
      return whole(follow(x, y));
    }
    if (!following && !mapsDirty && !beyond(mapAt, x, y, 120) && !beyond(lampAt, x, y, 24)) return;
    const end = performance.now() + ms;
    following ??= follow(x, y);
    do if (following.next().done) { following = null; return; } while (performance.now() < end);
  }

  /** Picks the trees near enough to be drawn whole, at most `quality.most` of them, and sorts them by kind. */
  const picked = [], wholeCount = [0, 0, 0], wholeStart = [0, 0, 0];
  function gather(x, y, z, detail) {
    if (nearAt && Math.hypot(x - nearAt[0], y - nearAt[1], z - nearAt[2]) < REGATHER && Math.abs(detail - nearDetail) < 0.1) return;
    nearAt = [x, y, z]; nearDetail = detail; picked.length = 0; wholeCount.fill(0);
    const ring = quality.whole * (0.55 + 0.45 * detail), reach = ring + REGATHER, most = Math.round(quality.most * (0.4 + 0.6 * detail)); nearRing = ring;
    for (const c of cellList) {
      if (!c.props?.trees || Math.max(c.props.box[0] - x, x - c.props.box[3], c.props.box[1] - y, y - c.props.box[4]) > reach) continue;
      for (const p of c.props.plots) {
        if (p.where >= 1000 || Math.max(p.box[0] - x, x - p.box[3], p.box[1] - y, y - p.box[4]) > reach) continue;
        for (let t = p.first; t < p.first + p.count; t++) { const f = c.props.f, d = Math.hypot(f[t * 8] - x, f[t * 8 + 1] - y, f[t * 8 + 2] - z); if (d < reach) picked.push([d, c.props, t]); }
      }
    }
    if (picked.length > most) { picked.sort((a, b) => a[0] - b[0]); nearRing = Math.max(1, Math.min(ring, picked[most][0] - REGATHER)); picked.length = most; }
    const kind = ([, p, t]) => Math.round(p.f[t * 8 + 5]) - BROAD, out = new Uint32Array(picked.length * 8);
    for (const q of picked) wholeCount[kind(q)]++;
    for (let k = 0, at = 0; k < 3; k++) { wholeStart[k] = at; at += wholeCount[k]; wholeCount[k] = 0; }
    for (const q of picked) { const k = kind(q), words = new Uint32Array(q[1].f.buffer, q[2] * 32, 8); out.set(words, (wholeStart[k] + wholeCount[k]++) * 8); }
    gl.bindBuffer(gl.ARRAY_BUFFER, g.nearTrees); gl.bufferData(gl.ARRAY_BUFFER, out, gl.DYNAMIC_DRAW);
  }
  /** Points the bound array's instance attributes at the instance `first`. */
  function shiftTo(buffer, first) { const o = first * 32; gl.bindBuffer(gl.ARRAY_BUFFER, buffer); gl.vertexAttribPointer(4, 3, gl.FLOAT, false, 32, o); gl.vertexAttribPointer(5, 3, gl.FLOAT, false, 32, o + 12); gl.vertexAttribPointer(6, 4, gl.UNSIGNED_BYTE, true, 32, o + 24); gl.vertexAttribPointer(7, 1, gl.FLOAT, false, 32, o + 28); }

  function wholeTrees() {
    const P = g.prog.tree; let used = false; counts.wholeTrees = 0;
    for (let k = 0; k < 3; k++) {
      const m = plants.get(BROAD + k), n = wholeCount[k]; if (!m || !n) continue;
      if (!used) { gl.useProgram(P.p); used = true; } gl.uniform1f(P.at.uKind, m.kind); gl.bindVertexArray(m.vao); shiftTo(g.nearTrees, wholeStart[k]);
      gl.drawElementsInstanced(gl.TRIANGLES, m.count, gl.UNSIGNED_INT, 0, n); counts.drawCalls++; counts.triangles += (m.count / 3) * n; counts.wholeTrees += n;
    }
  }
  const away = (b, x, y) => Math.hypot(Math.max(b[0] - x, 0, x - b[3]), Math.max(b[1] - y, 0, y - b[4]));
  /** One call a cell: the run from its first to its last plot of trees in view. */
  function cards(prog, m, shadow, x, y, range) {
    if (!g.card) return; let used = false;
    for (const c of cellList) {
      if (!c.props?.trees || away(c.props.box, x, y) > range || !seen(m, c.props.box, shadow)) continue;
      let a = Infinity, b = 0;
      for (const p of c.props.plots) if (p.where < 1000 && away(p.box, x, y) < range && seen(m, p.box, shadow)) { a = Math.min(a, p.first); b = Math.max(b, p.first + p.count); }
      if (a >= b) continue;
      if (!used) { gl.useProgram(prog.p); gl.uniform4fv(prog.at.uCards, CARDS); used = true; }
      gl.bindVertexArray(c.propVao); shiftTo(c.propBuffer, a); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, b - a); counts.drawCalls++; counts.triangles += (b - a) * 2; if (!shadow) counts.trees += b - a;
    }
  }
  /** Signals and mapped lamps: one call a cell and kind. */
  function posts(prog, m, shadow, x, y) {
    let used = false;
    for (const [kind, name, range] of [[SIGNAL, "signals", quality.signals], [LAMP, "lamps", quality.lampReach]]) {
      const model = plants.get(kind); if (!model) continue;
      for (const c of cellList) {
        const n = c.props?.[name]; if (!n || away(c.props.box, x, y) > range) continue;
        const p = c.props.plots.find((q) => q.where === (kind === SIGNAL ? 1000 : 1001)); if (away(p.box, x, y) > range || !seen(m, p.box, shadow)) continue;
        if (!used) { gl.useProgram(prog.p); used = true; } gl.uniform1f(prog.at.uReach, range); gl.bindVertexArray(model.vao); for (let k = 4; k < 8; k++) { gl.enableVertexAttribArray(k); gl.vertexAttribDivisor(k, 1); } shiftTo(c.propBuffer, p.first);
        gl.drawElementsInstanced(gl.TRIANGLES, model.count, gl.UNSIGNED_INT, 0, n); counts.drawCalls++; counts.triangles += (model.count / 3) * n; if (!shadow && kind === SIGNAL) counts.signals += n;
      }
    }
  }

  function light(u, weather, detail, calm) {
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
    // Someone who asked for less motion gets still trees and a slow, low swell.
    const blow = Math.min(18, Math.max(0, number(weather?.wind, 3)));
    put(u[19] * (calm ? 0.12 : 1), (0.030 + 0.0125 * blow) * (calm ? 0.5 : 1), 0, 0); put(0.8, 0.6, calm ? 0 : 0.0035 + 0.0022 * blow, detail);
    put(nearRing, Math.min(12, nearRing * 0.3), Math.min(quality.cards * (0.4 + 0.6 * detail), eff * 0.9), 0);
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

  const kindStart = new Int32Array(33), kindCount = new Int32Array(33), kinds = new Uint8Array(MAX_MOVERS), kindOf = (f, i) => { const k = Math.round(f[i * 8 + 5]); return k >= 0 && k < 32 ? k : 32; };
  /** Which shape a mover gets, 32 for none. A bus has its doors at the kerb: where everybody drives on the left it is another shape, by the block it is in. */
  const shapeOf = (f, i) => {
    const k = kindOf(f, i); if (!models.has(k) || k === 20 || k === 21) return 32;
    if (k !== BUS || !models.has(BUS_LEFT)) return k;
    const x = f[i * 8], y = f[i * 8 + 1];
    for (const c of cellList) if (c.left && x >= c.box[0] && y >= c.box[1] && x < c.box[2] && y < c.box[3]) return BUS_LEFT;
    return k;
  };
  function sortMovers(bytes, n) {
    n = Math.min(n | 0, MAX_MOVERS, bytes ? (bytes.byteLength / 32) | 0 : 0); movers = 0; kindCount.fill(0);
    if (!n) return;
    if (bytes.byteOffset & 3) bytes = bytes.slice();
    // Colours are not numbers: whole words are copied, because a float copy may change bits that look like NaN.
    if (from?.buffer !== bytes.buffer || from.byteOffset !== bytes.byteOffset || from.byteLength !== bytes.byteLength) { from = bytes; fromF = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 2); from32 = new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 2); }
    const f = fromF;
    for (let i = 0; i < n; i++) { const k = kinds[i] = shapeOf(f, i); if (k < 32) { kindCount[k]++; movers++; } }
    for (let k = 0, at = 0; k < 32; k++) { kindStart[k] = at; at += kindCount[k]; kindCount[k] = 0; }
    for (let i = 0; i < n; i++) { const k = kinds[i]; if (k > 31) continue; const to = (kindStart[k] + kindCount[k]++) * 8; for (let q = 0; q < 8; q++) sorted32[to + q] = from32[i * 8 + q]; }
    gl.bindBuffer(gl.ARRAY_BUFFER, g.movers); gl.bufferSubData(gl.ARRAY_BUFFER, 0, sorted, 0, movers * 32);
  }
  function drawMovers(prog) {
    gl.useProgram(prog.p);
    for (const m of modelList) {
      const kind = m.kind, n = kind === 20 ? lampCount : kind === 21 ? planterCount : kindCount[kind];
      if (!n) continue;
      gl.bindVertexArray(m.vao); gl.uniform1fv(prog.at.uAxle, m.axle);
      if (kind !== 20 && kind !== 21) { const o = kindStart[kind] * 32; gl.bindBuffer(gl.ARRAY_BUFFER, g.movers); gl.vertexAttribPointer(4, 3, gl.FLOAT, false, 32, o); gl.vertexAttribPointer(5, 3, gl.FLOAT, false, 32, o + 12); gl.vertexAttribPointer(6, 4, gl.UNSIGNED_BYTE, true, 32, o + 24); gl.vertexAttribPointer(7, 1, gl.FLOAT, false, 32, o + 28); }
      gl.drawElementsInstanced(gl.TRIANGLES, m.count, gl.UNSIGNED_INT, 0, n); counts.drawCalls++; counts.triangles += (m.count / 3) * n;
    }
  }
  const bind = (unit, t) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); };
  function pass(prog, to, w, h, a, b, x, y, z, v) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, to); gl.viewport(0, 0, w, h); gl.useProgram(prog.p); bind(6, a); if (b) bind(7, b);
    DOWN[0] = x; DOWN[1] = y; DOWN[2] = z; DOWN[3] = v; gl.uniform4fv(prog.at.uStep, DOWN); gl.drawArrays(gl.TRIANGLES, 0, 3); counts.drawCalls++; counts.triangles++;
  }

  /** `detail` 0..1: how much the machine manages (fewer far trees below 1); `calm`: less motion. Both may be left out. */
  function draw({ u, movers: bytes, moverCount = 0, weather, width, height, detail = 1, calm = options.reducedMotion ?? false, spare }) {
    if (lost || disposed || gl.isContextLost() || !(width > 0 && height > 0)) return;
    if (!g) build();
    counts.drawCalls = counts.triangles = counts.trees = counts.wholeTrees = counts.signals = 0; detail = Math.min(1, Math.max(0.2, number(detail, 1)));
    targets(Math.max(2, Math.round(width * quality.scale)), Math.max(2, Math.round(height * quality.scale)));
    maps(u[16], u[17], spare); towns(spare); gather(u[16], u[17], u[18], detail);
    const shadows = light(u, weather, detail, calm), P = g.prog, sm = SM, vp = VP;
    sortMovers(bytes, moverCount);
    gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE); gl.disable(gl.SCISSOR_TEST); gl.disable(gl.STENCIL_TEST); gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.depthFunc(gl.LEQUAL); gl.colorMask(true, true, true, true);
    bind(2, null); bind(0, g.noise); bind(1, g.sky); bind(3, g.city); bind(4, g.lamps); bind(8, null); bind(9, null); bind(10, g.wave);
    for (const [unit, t] of [[11, g.leaf], [12, g.card], [13, g.cardN]]) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D_ARRAY, t ?? null); }
    gl.bindFramebuffer(gl.FRAMEBUFFER, g.shadowTo); gl.viewport(0, 0, quality.shadow, quality.shadow); gl.clearDepth(1); gl.clear(gl.DEPTH_BUFFER_BIT);
    if (shadows) {
      gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1.6, 2); gl.useProgram(P.depth.p);
      for (const c of cellList) { gl.bindVertexArray(c.depthVao); tiles(c, sm, true, u[56], u[57]); }
      drawMovers(P.moverDepth); cards(P.cardDepth, sm, true, u[56], u[57], 130); posts(P.propDepth, sm, true, u[56], u[57]); gl.disable(gl.POLYGON_OFFSET_FILL);
    }
    bind(2, g.shadow);
    gl.bindFramebuffer(gl.FRAMEBUFFER, g.main); gl.viewport(0, 0, g.w, g.h); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    drawMovers(P.mover);
    gl.useProgram(P.surface.p);
    for (const c of cellList) { const b = c.bounds, dx = Math.max(b[0] - u[16], 0, u[16] - b[2]), dy = Math.max(b[1] - u[17], 0, u[17] - b[3]); c.far = dx * dx + dy * dy; }
    for (let i = 1; i < cellList.length; i++) { const c = cellList[i]; let k = i; while (k > 0 && cellList[k - 1].far > c.far) { cellList[k] = cellList[k - 1]; k--; } cellList[k] = c; }
    for (const c of cellList) {
      bind(5, c.photo ?? g.none); gl.uniform4fv(P.surface.at.uBox, c.box); gl.uniform2f(P.surface.at.uPhoto, c.photo ? 1 : 0, c.photoSize || 1); gl.uniform2f(P.surface.at.uStreet, c.left ? 1 : 0, c.white ? 1 : 0);
      bind(8, c.wild ?? g.black); bind(9, c.crowns ?? g.black); bind(14, c.town ?? g.black); gl.uniform2f(P.surface.at.uWild, c.wild ? 1 : 0, c.crowns ? 1 : 0);
      gl.bindVertexArray(c.vao); tiles(c, vp, false, u[16], u[17]);
    }
    posts(P.prop, vp, false, u[16], u[17]);
    if (g.samples > 1) gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    wholeTrees(); cards(P.card, vp, false, u[16], u[17], F[TREES + 2]); gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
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
  const onBack = () => { if (disposed) return; lost = false; g = null; mapAt = lampAt = following = null; const keys = [...cells.keys()]; for (const c of cells.values()) { c.photo = c.wild = c.crowns = null; if (!c.bytes) cells.delete(c.key); } cellList = [...cells.values()]; build(); options.onRestored?.(keys); };
  canvas?.addEventListener?.("webglcontextlost", onLost); canvas?.addEventListener?.("webglcontextrestored", onBack);
  if (!lost) build();

  function* take(key, { vertices, indices, box, props = null, cover = null, street = null }) {
    if (vertices.byteLength % stride) throw new Error(`cell ${key}: ${vertices.byteLength} vertex bytes are not a whole number of ${stride}-byte vertices`);
    if (indices.length % 3) throw new Error(`cell ${key}: ${indices.length} indices are not whole triangles`);
    const bytes = vertices.slice(), f = new Float32Array(bytes.buffer), u16 = new Uint16Array(bytes.buffer), i8 = new Int8Array(bytes.buffer), n = f.length / step, ix = indices.slice(), given = props?.slice();
    // An empty cover picture means nothing is mapped: then it is not kept at all.
    const ground = cover?.side > 0 && cover.pixels.length === cover.side ** 2 * 4 && cover.pixels.some((v) => v) ? { side: cover.side, pixels: cover.pixels.slice() } : null;
    yield;
    for (let v = 0; v < n; v++) { if (v % 60_000 === 59_999) yield; for (let k = 0; k < 5; k++) if (!Number.isFinite(f[v * step + k])) throw new Error(`cell ${key}: vertex ${v} has no finite place`); }
    yield;
    for (let i = 0; i < ix.length; i++) if (ix[i] >= n) throw new Error(`cell ${key}: index ${ix[i]} of ${n} vertices`);
    const roof = yield* roofs(f, u16, i8, step, ix), under = (x, y) => { const i = Math.floor(x / GRID) - roof.x, j = Math.floor(y / GRID) - roof.y; return i >= 0 && j >= 0 && i < roof.w && j < roof.h && roof.z[j * roof.w + i] > 0; };
    const lamps = yield* streets(f, u16, i8, step, ix, under), cut = yield* tile(f, i8, step, ix), bounds = [Infinity, Infinity, -Infinity, -Infinity];
    for (const { box: b } of cut.tiles) { bounds[0] = Math.min(bounds[0], b[0]); bounds[1] = Math.min(bounds[1], b[1]); bounds[2] = Math.max(bounds[2], b[3]); bounds[3] = Math.max(bounds[3], b[4]); }
    const c = { key, bytes, indices: cut.indices, size: bytes.byteLength + cut.indices.byteLength, tiles: cut.tiles, box: new Float32Array(box ?? [0, 0, 1, 1]), left: !!street?.left, white: !!street?.white, roof, lots: null, lamps, mapped: false, bounds, far: 0, props: null, cover: ground, shade: null, wild: null, crowns: null, share: null, town: null, photo: null, photoSize: 0, photoBytes: 0, small: null };
    yield;
    c.lots = yield* lots(roof);
    yield;
    c.props = sortProps(given, c.box);
    yield;
    if (c.props?.trees) c.shade = crownPixels(c.props, c.box);
    if (c.props?.lamps) { const f = c.props.f, first = c.props.trees + c.props.signals; c.mapped = true; c.lamps = new Float32Array(c.props.lamps * 4); for (let k = 0; k < c.props.lamps; k++) for (let q = 0; q < 4; q++) c.lamps[k * 4 + q] = f[(first + k) * 8 + q]; }
    yield;
    const before = cells.get(key); if (before) dropCell(before);
    cells.set(key, c); nearAt = null; cellList = [...cells.values()]; mapsDirty = true;
    recount(c.box); due.delete(c); c.share = roofed(c.box, cellList);
    if (g && !lost) { sendCell(c); measure(); }
  }

  const look = {
    /** Takes in a cell, in place of the one with its key. */
    addCell(key, cell) { whole(take(key, cell)); },
    /** The same in steps, for a page that goes on drawing: call `next()` until it is done. Only the first step reads what is given;
     *  the cell is drawn, and the one before it gone, after the last. Leaving off in the middle leaves nothing behind. */
    takeCell: (key, cell) => take(key, cell),
    setAerial(key, image) {
      const c = cells.get(key); if (!c || !image?.width) return false;
      const fit = (n) => { const k = new OffscreenCanvas(n, n); k.getContext("2d").drawImage(image, 0, 0, n, n); return k; };
      c.small = fit(SMALL);
      if (g && !lost) { sendAerial(c, image.width > quality.photo ? fit(quality.photo) : image); measure(); }
      return true;
    },
    removeCell(key) { const c = cells.get(key); if (!c) return; dropCell(c); cells.delete(key); cellList = [...cells.values()]; mapsDirty = true; nearAt = null; recount(c.box); measure(); },
    setModels(list) {
      models0 = list.map((m) => ({ kind: m.kind, vertices: m.vertices.slice(), indices: m.indices.slice() }));
      if (!g || lost || gl.isContextLost()) return;
      dropModels(); addModels(); measure();
    },
    setStars(data) { stars0 = data.slice(); if (g && !lost) { sendStars(); measure(); } },
    draw,
    stats: () => counts,
    dispose() {
      if (disposed) return; disposed = true;
      canvas?.removeEventListener?.("webglcontextlost", onLost); canvas?.removeEventListener?.("webglcontextrestored", onBack);
      if (!g || lost || gl.isContextLost()) return;
      for (const c of cells.values()) dropCell(c);
      dropModels(); g.free?.(); for (const p of Object.values(g.prog)) gl.deleteProgram(p.p);
      for (const t of [g.noise, g.sky, g.shadow, g.city, g.lamps, g.none, g.black, g.wave, g.leaf]) gl.deleteTexture(t);
      for (const b of [g.frame, g.movers, g.lampPosts, g.planterPosts, g.nearTrees, g.starBuffer]) if (b) gl.deleteBuffer(b);
      for (const v of [g.empty, g.blob, g.stars]) if (v) gl.deleteVertexArray(v);
      gl.deleteFramebuffer(g.shadowTo); cells.clear(); cellList = []; g = null;
    },
  };
  return look;
}
