// The two small maps, of roof heights and of lamp light, are made over many pictures. The real renderer on a stand-in for the graphics card, without a browser.
import assert from "node:assert/strict";
import { createLook } from "../../../map/public/drop/look.js";

const [CITY_BYTES, LAMP_BYTES, STRIDE] = [512 * 512 * 4, 128 * 128 * 4, 36];
/** Takes every call. Remembers the pixels of the two maps as last sent, and in `drawn` where the roof map lay and which pixels it had, picture by picture. */
function card() {
  const names = new Map();
  const seen = { city: null, lamps: null, sent: 0, corner: "", drawn: [] };
  const own = {
    canvas: { addEventListener() {}, removeEventListener() {} },
    isContextLost: () => false, getExtension: (name) => (name === "WEBGL_multi_draw" ? null : {}), getShaderParameter: () => true, getInternalformatParameter: () => [4], getUniformLocation: () => ({}), getUniformBlockIndex: () => 0,
    getProgramParameter: (_, name) => (name === all.ACTIVE_UNIFORMS ? 0 : true), checkFramebufferStatus: () => all.FRAMEBUFFER_COMPLETE, getShaderInfoLog: () => "", getProgramInfoLog: () => "",
    texSubImage2D: (...a) => { const d = a.at(-1); if (d?.byteLength === CITY_BYTES) { seen.city = d.slice(); seen.sent++; } else if (d?.byteLength === LAMP_BYTES) seen.lamps = d.slice(); },
    bufferSubData: (_, at, data) => {
      // Corner of the map, one over its width, 1: a row of the numbers that go with every picture.
      if (data instanceof Float32Array) for (let i = 0; i + 3 < data.length; i += 4) if (data[i + 2] === 1 / 1024 && data[i + 3] === 1) { seen.corner = `${data[i]},${data[i + 1]}`; seen.drawn.push([seen.corner, seen.sent]); return; }
    },
  };
  const all = new Proxy(own, { get: (t, name) => {
    if (name in t || typeof name !== "string") return t[name];
    if (/^[A-Z0-9_]+$/.test(name)) { if (!names.has(name)) names.set(name, 30_000 + names.size); return names.get(name); }
    return name.startsWith("create") ? () => ({}) : () => {};
  } });
  return { gl: all, seen };
}
/** One flat roof, `tall` metres high, and one lamp beside it. */
function block(x, y, tall) {
  const bytes = new ArrayBuffer(4 * STRIDE), f = new Float32Array(bytes), i8 = new Int8Array(bytes), u16 = new Uint16Array(bytes);
  [[x, y], [x + 60, y], [x + 60, y + 60], [x, y + 60]].forEach(([a, b], k) => { f.set([a, b, tall, a, b], k * 9); i8.set([0, 0, 127, 4], k * STRIDE + 20); u16.set([1, tall * 10], k * 18 + 12); });
  const props = new Float32Array(8);
  // Kind 41 is a lamp.
  props.set([x - 5, y + 30, 0, 0, 1, 41, 0, 1]);
  return { vertices: new Uint8Array(bytes), indices: new Uint32Array([0, 1, 2, 0, 2, 3]), box: [x, y, x + 60, y + 60], props: new Uint8Array(props.buffer) };
}
function scene() {
  const { gl, seen } = card(), look = createLook(gl, { quality: "low", vertexStride: STRIDE, keep: false });
  /** One picture from (x, y); `spare: 0` is one step of the maps a picture, without it they are made at once. */
  const draw = (x, y, spare) => { const u = new Float32Array(80); u[16] = u[56] = x; u[17] = u[57] = y; u[18] = 30; u[0] = u[5] = u[10] = u[15] = 1; look.draw({ u, movers: null, moverCount: 0, weather: { cloud: 0.3, wet: 0, visibilityM: 30_000, wind: 0 }, width: 32, height: 18, detail: 1, calm: true, spare }); };
  return { look, seen, draw };
}
/** What the maps are when they are made at once, seen from (x, y). */
function atOnce(blocks, x, y) {
  const s = scene();
  for (const [key, b] of Object.entries(blocks)) s.look.addCell(key, b);
  s.draw(x, y);
  return s.seen;
}
const same = (a, b) => Buffer.compare(a, b) === 0;
const [WEST, EAST] = [-10, 10];
const two = { a: block(-90, -30, 12), b: block(30, -30, 24) };
/** Pixels with anything in one channel. */
const lit = (pixels, channel) => pixels.filter((v, i) => i % 4 === channel && v).length;

export default ({ test }) => {
  test("a block is in the small maps though the order of drawing turns round while they are made", () => {
    const want = atOnce(two, WEST, 0), half = atOnce({ a: two.a }, WEST, 0);
    assert.ok(lit(want.city, 0) > 1.9 * lit(half.city, 0) && lit(half.city, 0) > 800 && lit(want.lamps, 2) > lit(half.lamps, 2), "either block shows in both maps");
    for (let turn = 1; turn <= 24; turn++) {
      const { look, seen, draw } = scene();
      look.addCell("a", two.a); look.addCell("b", two.b);
      draw(WEST, 0);
      // The same block once more: the maps are made anew, beginning in the next picture.
      look.addCell("a", two.a);
      for (let k = 0; k < turn; k++) draw(WEST, 0, 0);
      // Now the other block is the nearer one, and is drawn first. The lamp map follows from 24 m on, the other from 120: neither is due.
      for (let k = 0; k < 60; k++) draw(EAST, 0, 0);
      assert.ok(same(seen.city, want.city), `roofs, order turned after ${turn} pictures`);
      assert.ok(same(seen.lamps, want.lamps), `lamps, order turned after ${turn} pictures`);
    }
  });

  test("a block that comes while the small maps are being made is in them at the end", () => {
    const c = block(-30, 60, 40), want = atOnce({ ...two, c }, WEST, 0);
    for (let when = 1; when <= 24; when++) {
      const { look, seen, draw } = scene();
      look.addCell("a", two.a);
      draw(WEST, 0);
      look.addCell("b", two.b);
      for (let k = 0; k < when; k++) draw(WEST, 0, 0);
      look.addCell("c", c);
      for (let k = 0; k < 80; k++) draw(WEST, 0, 0);
      assert.ok(same(seen.city, want.city) && same(seen.lamps, want.lamps), `it came after ${when} pictures`);
    }
  });

  test("the roof map moves together with its pixels", () => {
    const { look, seen, draw } = scene();
    look.addCell("a", two.a); look.addCell("b", two.b);
    draw(0, 0);
    seen.drawn.length = 0;
    for (let k = 0; k < 60; k++) draw(300, 0, 0);
    const [corners, sent] = [0, 1].map((i) => seen.drawn.map((d) => d[i]));
    assert.equal(new Set(corners).size, 2, "it has moved once");
    assert.ok(corners.lastIndexOf(corners[0]) >= 5, "over several pictures");
    assert.deepEqual(corners.map((c) => c === corners[0]), sent.map((n) => n === sent[0]), "corner and pixels change in the same picture");
  });
};
