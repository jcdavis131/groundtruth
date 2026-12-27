// How much of the ground lies under roofs around a spot: where the map names no surface, that weighs the dice between paving and thin grass.
import assert from "node:assert/strict";
import { TOWN, roofed, whole } from "../../../map/public/drop/look/mesh.js";
import { createLook } from "../../../map/public/drop/look.js";

const SIDE = 1024, BOX = [0, 0, SIDE, SIDE];
/** Roofs on the 2 m grid of the page, wherever `on` says so for the middle of a square. */
function roofs(on, x = 0, y = 0, w = SIDE / 2, h = SIDE / 2) {
  const z = new Uint16Array(w * h);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) if (on((x + i) * 2 + 1, (y + j) * 2 + 1)) z[j * w + i] = 90;
  return { x, y, w, h, z };
}
/** The share at a place, 0 to 1. Row 0 lies at the north edge. */
const at = (town, x, y) => town[Math.floor((SIDE - y) / SIDE * TOWN) * TOWN + Math.floor(x / SIDE * TOWN)] / 255;
const near = (a, b, by, what) => assert.ok(Math.abs(a - b) <= by, `${what}: ${a.toFixed(3)}, not ${b}`);
/** Rows of houses, 8 m deep with 12 m between them: two fifths of the ground. */
const rows = (x, y) => y % 20 < 8;

export default ({ test }) => {
  test("the share of roofs is the same in the middle of a town as in the corner of its block", () => {
    const town = whole(roofed(roofs(rows), BOX));
    assert.equal(town.length, TOWN * TOWN);
    for (const [x, y] of [[512, 512], [3, 3], [1021, 3], [3, 1021], [1021, 1021], [3, 500]]) near(at(town, x, y), 0.4, 0.03, `at ${x}, ${y}`);
  });

  test("town in the north-west alone counts there, fades within some 150 m and is nothing far away", () => {
    const town = whole(roofed(roofs((x, y) => x < 512 && y > 512 && rows(x, y)), BOX));
    near(at(town, 200, 824), 0.4, 0.03, "in it");
    near(at(town, 512, 824), 0.2, 0.04, "at its edge");
    near(at(town, 612, 824), 0.028, 0.012, "100 m from it");
    assert.equal(at(town, 700, 824), 0, "190 m from it");
    for (const [x, y] of [[200, 200], [824, 824], [824, 200]]) assert.equal(at(town, x, y), 0, `the other quarters, ${x}, ${y}`);
  });

  test("the reach is in metres, whatever the size of the block", () => {
    const small = whole(roofed(roofs((x, y) => x < 100 && rows(x, y), 0, 0, 200, 200), [0, 0, 400, 400])), wide = whole(roofed(roofs((x, y) => x < 100 && rows(x, y)), BOX));
    for (const x of [20, 100, 150, 200]) near(small[32 * TOWN + Math.floor(x / 400 * TOWN)] / 255, at(wide, x, 512), 0.03, `${x} m from the edge`);
    // One way longer than the other, as blocks are.
    const oblong = whole(roofed(roofs((x, y) => y < 100, 0, 0, 512, 200), [0, 0, SIDE, 400]));
    near(oblong[Math.floor((400 - 150) / 400 * TOWN) * TOWN + 32] / 255, 0.25, 0.05, "50 m north of a town that ends at 100 m");
  });

  test("a lone farm is no town, and a block without a roof has no picture", () => {
    const farm = whole(roofed(roofs((x, y) => Math.abs(x - 512) < 15 && Math.abs(y - 512) < 15), BOX));
    assert.ok(Math.max(...farm) / 255 < 0.05, `${Math.max(...farm) / 255}`);
    assert.equal(whole(roofed(roofs(() => false), BOX)), null);
    assert.equal(whole(roofed({ x: 0, y: 0, w: 0, h: 0, z: new Uint16Array(0) }, BOX)), null);
  });

  test("roofs that stick out of the block or lie beside it do not count and break nothing", () => {
    const wide = whole(roofed(roofs(rows, -40, -40, SIDE / 2 + 80, SIDE / 2 + 80), BOX));
    for (const [x, y] of [[512, 512], [3, 3], [1021, 1021]]) near(at(wide, x, y), 0.4, 0.03, `at ${x}, ${y}`);
    assert.equal(whole(roofed(roofs(() => true, 900, 900, 50, 50), BOX)), null);
  });

  test("a box that is none, or has no width, gives no picture", () => {
    for (const box of [[0, 0, 0, 0], [0, 0, NaN, 1], [5, 5, 1, 1], [0, 0, Infinity, 10]]) assert.equal(whole(roofed(roofs(rows), box)), null, String(box));
  });

  test("the share belongs to the block: it is sent once and never again, wherever the eye goes", () => {
    const sent = [], names = new Map();
    const own = {
      canvas: { addEventListener() {}, removeEventListener() {} }, isContextLost: () => false, getExtension: (n) => (n === "WEBGL_multi_draw" ? null : {}), getShaderParameter: () => true, getInternalformatParameter: () => [4], getUniformLocation: () => ({}), getUniformBlockIndex: () => 0,
      getProgramParameter: (_, name) => (name === all.ACTIVE_UNIFORMS ? 0 : true), checkFramebufferStatus: () => all.FRAMEBUFFER_COMPLETE, getShaderInfoLog: () => "", getProgramInfoLog: () => "",
      texImage2D: (...a) => { const d = a.at(-1); if (d?.byteLength === TOWN * TOWN) sent.push(d.slice()); },
    };
    const all = new Proxy(own, { get: (t, name) => {
      if (name in t || typeof name !== "string") return t[name];
      if (/^[A-Z0-9_]+$/.test(name)) { if (!names.has(name)) names.set(name, 30_000 + names.size); return names.get(name); }
      return name.startsWith("create") ? () => ({}) : () => {};
    } });
    const look = createLook(all, { quality: "low", vertexStride: 36, keep: false }), bytes = new ArrayBuffer(4 * 36), f = new Float32Array(bytes), i8 = new Int8Array(bytes), u16 = new Uint16Array(bytes);
    [[100, 100], [900, 100], [900, 900], [100, 900]].forEach(([a, b], k) => { f.set([a, b, 9, a, b], k * 9); i8.set([0, 0, 127, 4], k * 36 + 20); u16.set([1, 90], k * 18 + 12); });
    look.addCell("a", { vertices: new Uint8Array(bytes), indices: new Uint32Array([0, 1, 2, 0, 2, 3]), box: BOX });
    const draw = (x, y) => { const u = new Float32Array(80); u[16] = u[56] = x; u[17] = u[57] = y; u[18] = 30; u[0] = u[5] = u[10] = u[15] = 1; look.draw({ u, movers: null, moverCount: 0, weather: { cloud: 0.3, wet: 0, visibility: 20_000, wind: 3 } }); };
    for (const [x, y] of [[500, 500], [600, 500], [1100, 500], [1700, 500], [500, 500]]) draw(x, y);
    assert.equal(sent.length, 1);
    near(at(sent[0], 500, 500), 1, 0.01, "in the middle of the great roof");
  });
};
