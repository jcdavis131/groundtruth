// How much of the ground lies under roofs around a spot: where the map names no surface, that weighs the dice between paving and thin grass.
import assert from "node:assert/strict";
import { TOWN, lots, roofed, whole } from "../../../map/public/drop/look/mesh.js";
import { createLook } from "../../../map/public/drop/look.js";

const SIDE = 1024, BOX = [0, 0, SIDE, SIDE];
/** Roofs on the 2 m grid of the page, wherever `on` says so for the middle of a square. */
function roofs(on, x = 0, y = 0, w = SIDE / 2, h = SIDE / 2) {
  const z = new Uint16Array(w * h);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) if (on((x + i) * 2 + 1, (y + j) * 2 + 1)) z[j * w + i] = 90;
  return { x, y, w, h, z };
}
/** The share at a place, 0 to 1, as the shader reads it: spots lie on the very edges of the block, the first row in the north. */
function at(town, x, y, box = BOX) {
  const u = (x - box[0]) / (box[2] - box[0]) * (TOWN - 1), v = (box[3] - y) / (box[3] - box[1]) * (TOWN - 1), i = Math.min(TOWN - 2, Math.max(0, Math.floor(u))), j = Math.min(TOWN - 2, Math.max(0, Math.floor(v))), a = u - i, b = v - j, k = j * TOWN + i;
  return ((town[k] * (1 - a) + town[k + 1] * a) * (1 - b) + (town[k + TOWN] * (1 - a) + town[k + TOWN + 1] * a) * b) / 255;
}
/** A block as the page keeps it, and what a block says with these others standing. */
const block = (box, roof) => ({ box, lots: whole(lots(roof)) }), alone = (roof, box) => roofed(box, [block(box, roof)]);
/** Roofs all over a box, or none. */
const all = (box, on) => roofs(on, box[0] / 2, box[1] / 2, (box[2] - box[0]) / 2, (box[3] - box[1]) / 2);
const near = (a, b, by, what) => assert.ok(Math.abs(a - b) <= by, `${what}: ${a.toFixed(3)}, not ${b}`);
/** Rows of houses, 8 m deep with 12 m between them: two fifths of the ground. */
const rows = (x, y) => (y + 10_000) % 20 < 8;

export default ({ test }) => {
  test("the share of roofs is the same in the middle of a town as in the corner of its block", () => {
    const town = alone(roofs(rows), BOX);
    assert.equal(town.length, TOWN * TOWN);
    for (const [x, y] of [[512, 512], [3, 3], [1021, 3], [3, 1021], [1021, 1021], [3, 500]]) near(at(town, x, y), 0.4, 0.03, `at ${x}, ${y}`);
  });

  test("town in the north-west alone counts there, fades within some 150 m and is nothing far away", () => {
    const town = alone(roofs((x, y) => x < 512 && y > 512 && rows(x, y)), BOX);
    near(at(town, 200, 824), 0.4, 0.03, "in it");
    near(at(town, 512, 824), 0.2, 0.04, "at its edge");
    near(at(town, 612, 824), 0.028, 0.012, "100 m from it");
    assert.equal(at(town, 700, 824), 0, "190 m from it");
    for (const [x, y] of [[200, 200], [824, 824], [824, 200]]) assert.equal(at(town, x, y), 0, `the other quarters, ${x}, ${y}`);
  });

  test("the reach is in metres, whatever the size of the block", () => {
    const small = alone(roofs((x, y) => x < 100 && rows(x, y), 0, 0, 200, 200), [0, 0, 400, 400]), wide = alone(roofs((x, y) => x < 100 && rows(x, y)), BOX);
    for (const x of [20, 100, 150, 200]) near(at(small, x, 200, [0, 0, 400, 400]), at(wide, x, 512), 0.03, `${x} m from the edge`);
    // One way longer than the other, as blocks are.
    const oblong = alone(roofs((x, y) => y < 100, 0, 0, 512, 200), [0, 0, SIDE, 400]);
    near(at(oblong, 512, 150, [0, 0, SIDE, 400]), 0.25, 0.05, "50 m north of a town that ends at 100 m");
  });

  test("a lone farm is no town, and a block without a roof has no picture", () => {
    const farm = alone(roofs((x, y) => Math.abs(x - 512) < 15 && Math.abs(y - 512) < 15), BOX);
    assert.ok(Math.max(...farm) / 255 < 0.05, `${Math.max(...farm) / 255}`);
    assert.equal(alone(roofs(() => false), BOX), null);
    assert.equal(alone({ x: 0, y: 0, w: 0, h: 0, z: new Uint16Array(0) }, BOX), null);
  });

  test("roofs that stick out of the block or lie beside it do not count and break nothing", () => {
    const wide = alone(roofs(rows, -40, -40, SIDE / 2 + 80, SIDE / 2 + 80), BOX);
    for (const [x, y] of [[512, 512], [3, 3], [1021, 1021]]) near(at(wide, x, y), 0.4, 0.03, `at ${x}, ${y}`);
    assert.equal(alone(roofs(() => true, 900, 900, 50, 50), BOX), null);
  });

  test("a roof counts in the lot of the world that it stands in, wherever its block begins", () => {
    for (const [x, y, w, h] of [[43, -61, 200, 300], [-8, 8, 16, 8], [-513, 1027, 131, 129], [5, 3, 2, 2]]) {
      const roof = roofs((east, north) => (Math.floor(east / 14) * 7 + Math.floor(north / 10) * 3) % 5 < 2, x, y, w, h), told = whole(lots(roof)), n = new Map();
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) if (roof.z[j * w + i]) { const k = `${Math.floor((x + i) / 8)},${Math.floor((y + j) / 8)}`; n.set(k, (n.get(k) ?? 0) + 1); }
      told.n.forEach((v, k) => assert.equal(v, n.get(`${told.x + k % told.w},${told.y + Math.floor(k / told.w)}`) ?? 0));
      assert.equal(told.n.reduce((a, v) => a + v, 0), [...n.values()].reduce((a, v) => a + v, 0), "no roof is lost");
    }
  });

  test("a box that is none, or has no width, gives no picture", () => {
    for (const box of [[0, 0, 0, 0], [0, 0, NaN, 1], [5, 5, 1, 1], [0, 0, Infinity, 10]]) assert.equal(alone(roofs(rows), box), null, String(box));
  });

  // Two blocks meet: whatever stands on either side, they must say the same there, or the ground changes along a ruler.
  test("at a border two blocks say the same, dense beside empty, on all four sides and at a corner", () => {
    const most = (a, b, spots) => Math.max(...spots.map(([x, y]) => Math.abs(at(a.town, x, y, a.box) - at(b.town, x, y, b.box))));
    const say = (list) => list.map((b) => ({ box: b.box, town: roofed(b.box, list) ?? new Uint8Array(TOWN * TOWN) })), along = (n, f) => Array.from({ length: n }, (_, k) => f(k / (n - 1)));
    // North and south neighbours have other widths and other edges: the grid of blocks is laid row by row.
    const places = { east: [SIDE, 0, 2 * SIDE, SIDE], west: [-SIDE, 0, 0, SIDE], north: [-300, SIDE, 710, 2 * SIDE], south: [-300, -SIDE, 710, 0] };
    for (const [side, box] of Object.entries(places)) for (const full of [0, 1]) {
      const [me, other] = say([block(BOX, all(BOX, full ? rows : () => false)), block(box, all(box, full ? () => false : rows))]);
      const spots = side === "east" ? along(300, (t) => [SIDE, t * SIDE]) : side === "west" ? along(300, (t) => [0, t * SIDE]) : along(300, (t) => [t * 710, side === "north" ? SIDE : 0]);
      assert.ok(most(me, other, spots) < 0.006, `${side}, ${most(me, other, spots)}`);
      const mid = side === "east" ? [SIDE, 512] : side === "west" ? [0, 512] : [200, side === "north" ? SIDE : 0];
      near(at(me.town, ...mid), 0.2, 0.03, `half of what is around, ${side}`);
      // Orientation: the empty one of the two has roofs on that side alone.
      const bare = full ? other : me, [w, s, e, n] = bare.box, far = { east: [w + 5, 512], west: [e - 5, 512], north: [200, s + 5], south: [200, n - 5] }[full ? { east: "west", west: "east", north: "south", south: "north" }[side] : side];
      assert.equal(at(bare.town, ...far, bare.box), 0, `the far side of the empty block, ${side}`);
    }
    // Where three meet, one of them a town.
    const three = say([block(BOX, all(BOX, rows)), block(places.east, all(places.east, () => false)), block([600, SIDE, 1640, 2 * SIDE], all([600, SIDE, 1640, 2 * SIDE], () => false))]);
    for (const [a, b] of [[0, 1], [0, 2], [1, 2]]) assert.ok(most(three[a], three[b], [[SIDE, SIDE]]) < 0.006, `corner, ${a} and ${b}`);
  });

  test("ground that no block covers yet does not count as open", () => {
    const west = block(BOX, all(BOX, rows)), box = [SIDE, 0, 2 * SIDE, SIDE];
    near(at(roofed(BOX, [west]), SIDE, 512), 0.4, 0.03, "nothing beyond it");
    near(at(roofed(BOX, [west, block(box, all(box, () => false))]), SIDE, 512), 0.2, 0.03, "a field beyond it");
    near(at(roofed(BOX, [west, block(box, all(box, rows))]), SIDE, 512), 0.4, 0.03, "a town beyond it");
  });

  const card = () => {
    const sent = [], names = new Map(); let on = null;
    const own = {
      canvas: { addEventListener() {}, removeEventListener() {} }, isContextLost: () => false, getExtension: (n) => (n === "WEBGL_multi_draw" ? null : {}), getShaderParameter: () => true, getInternalformatParameter: () => [4], getUniformLocation: () => ({}), getUniformBlockIndex: () => 0,
      getProgramParameter: (_, name) => (name === gl.ACTIVE_UNIFORMS ? 0 : true), checkFramebufferStatus: () => gl.FRAMEBUFFER_COMPLETE, getShaderInfoLog: () => "", getProgramInfoLog: () => "",
      bindTexture: (_, t) => { on = t; }, deleteTexture: (t) => { if (t) t.gone = true; },
      texImage2D: (...a) => { const d = a.at(-1); if (d?.byteLength === TOWN * TOWN) { on.town = d.slice(); sent.push(on); } },
    };
    const gl = new Proxy(own, { get: (t, name) => {
      if (name in t || typeof name !== "string") return t[name];
      if (/^[A-Z0-9_]+$/.test(name)) { if (!names.has(name)) names.set(name, 30_000 + names.size); return names.get(name); }
      return name.startsWith("create") ? () => ({}) : () => {};
    } });
    const look = createLook(gl, { quality: "low", vertexStride: 36, keep: false });
    /** A block with one great roof, or with bare ground alone. */
    const mesh = (box, kind = 4) => {
      const bytes = new ArrayBuffer(4 * 36), f = new Float32Array(bytes), i8 = new Int8Array(bytes), u16 = new Uint16Array(bytes), [w, s, e, n] = box;
      [[w + 50, s + 50], [e - 50, s + 50], [e - 50, n - 50], [w + 50, n - 50]].forEach(([a, b], k) => { f.set([a, b, 9, a, b], k * 9); i8.set([0, 0, 127, kind], k * 36 + 20); u16.set([1, 90], k * 18 + 12); });
      return { vertices: new Uint8Array(bytes), indices: new Uint32Array([0, 1, 2, 0, 2, 3]), box };
    };
    /** What stands on the card now, block by block: which one a picture belongs to is told by what it says. */
    const draw = (x, y, spare = 2) => { const u = new Float32Array(80); u[16] = u[56] = x; u[17] = u[57] = y; u[18] = 30; u[0] = u[5] = u[10] = u[15] = 1; look.draw({ u, movers: null, moverCount: 0, weather: { cloud: 0.3, wet: 0, visibilityM: 20_000, wind: 3 }, width: 64, height: 64, spare }); };
    return { look, sent, mesh, draw, standing: () => [...new Set(sent)].filter((t) => !t.gone).map((t) => Buffer.from(t.town).toString("base64")).sort() };
  };
  const EAST = [SIDE, 0, 2 * SIDE, SIDE], FAR = [3 * SIDE, 0, 4 * SIDE, SIDE];

  test("a block's picture is sent when it comes and when a neighbour comes or goes, and never for a look around", () => {
    const { look, sent, mesh, draw } = card();
    look.addCell("a", mesh(BOX));
    const after = (n, what) => { for (const [x, y] of [[500, 500], [600, 500], [1100, 500], [1700, 500], [500, 500]]) draw(x, y); assert.equal(sent.length, n, what); };
    after(1, "looking around");
    near(at(sent[0].town, 500, 500), 1, 0.01, "in the middle of the great roof");
    look.addCell("far", mesh(FAR)); after(2, "one far away changes nothing here");
    look.addCell("b", mesh(EAST, 0)); assert.equal(sent.length, 3, "the new one stands with its own at once"); after(4, "and the one beside it follows");
    look.removeCell("b"); after(5, "the one that stays");
    look.removeCell("far"); after(5, "nothing beside it");
  });

  test("however many blocks come or go at once, one is counted anew in a picture", () => {
    const { look, sent, mesh, draw } = card();
    for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) look.addCell(`${i},${j}`, mesh([i * SIDE, j * SIDE, (i + 1) * SIDE, (j + 1) * SIDE]));
    assert.equal(sent.length, 9);
    for (let n = 1; n <= 12; n++) { draw(1500, 1500); assert.equal(sent.length, 9 + Math.min(n, 8), `picture ${n}`); }
    look.removeCell("1,1"); look.removeCell("0,1");
    for (let n = 1; n <= 12; n++) { draw(1500, 1500); assert.equal(sent.length, 17 + Math.min(n, 7), `picture ${n} after two left`); }
    look.addCell("1,1", mesh([SIDE, SIDE, 2 * SIDE, 2 * SIDE])); draw(1500, 1500, Infinity);
    assert.equal(sent.length, 24 + 1 + 7, "the new one, and all seven others at once where nothing sets a limit");
  });

  test("what stands in the end does not depend on who came first, nor on who was there before", () => {
    const NORTH = [-300, SIDE, 710, 2 * SIDE], boxes = { a: BOX, b: EAST, c: NORTH }, ends = [];
    for (const order of ["abc", "cab", "bca", "abca", "acbdD"]) {
      const { look, mesh, draw, standing } = card();
      for (const k of order) if (k === "D") look.removeCell("d"); else look.addCell(k, k === "d" ? mesh([-SIDE, 0, 0, SIDE], 0) : mesh(boxes[k], k === "b" ? 0 : 4));
      for (let n = 0; n < 9; n++) draw(500, 500);
      ends.push(standing());
    }
    for (const e of ends) assert.deepEqual(e, ends[0]);
    assert.equal(ends[0].length, 3);
  });

  test("a block that is given up half-way leaves its neighbours as they were", () => {
    const { look, sent, mesh, draw } = card(), draws = () => { for (let k = 0; k < 9; k++) draw(500, 500); return sent.length; };
    look.addCell("a", mesh(BOX));
    const steps = look.takeCell("b", mesh(EAST)); let n = 0; while (!steps.next().done) n++;
    assert.equal(draws(), 3);
    look.removeCell("b"); assert.equal(draws(), 4);
    const again = look.takeCell("b", mesh(EAST)); for (let k = 0; k < n; k++) again.next(); again.return();
    assert.equal(draws(), 4);
  });
};
