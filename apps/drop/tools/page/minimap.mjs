// The mini-map in the corner of a desktop: the streets that the 3D view stands on, north up, with the player in the middle.
import assert from "node:assert/strict";

export default ({ test, visit, until, replies, isStreets }) => {
  const desktop = { width: 1366, height: 768 };
  /** Counts the work, because the box may be hidden while work goes on behind it: blocks read (and in which picture), the map put on the screen, tiles painted. */
  const counted = () => {
    window.work = { reads: 0, drawings: 0, painted: 0, lines: 0 };
    window.readIn = [];
    const [read, fill] = [JSON.parse, CanvasRenderingContext2D.prototype.fillRect];
    JSON.parse = function (...a) { if (/minimap\.js/.test(new Error().stack)) { window.work.reads++; window.readIn.push(window.page?.stats().frames); } return read.apply(this, a); };
    const stroke = CanvasRenderingContext2D.prototype.stroke;
    CanvasRenderingContext2D.prototype.stroke = function (...a) { window.work.lines++; return stroke.apply(this, a); };
    CanvasRenderingContext2D.prototype.fillRect = function (...a) { window.work[this.canvas.id === "minimap-view" ? "drawings" : "painted"]++; return fill.apply(this, a); };
  };
  const work = (page) => page.evaluate(() => ({ ...window.work }));
  const pictures = async (page, n) => { const from = await page.evaluate(() => window.page.stats().frames); await page.waitForFunction((to) => window.page.stats().frames >= to, from + n); };
  /** What the map shows: its share of street-coloured pixels, where around its middle the amber mark is (ahead of the player, right, behind, left), and for each place on earth whether a street is there, two pixels more or less. */
  const map = (page, places = []) => page.evaluate((places) => {
    const { width, height } = document.querySelector("#minimap-view");
    const { data } = document.querySelector("#minimap-view").getContext("2d").getImageData(0, 0, width, height);
    const at = (x, y) => { const i = 4 * (Math.round(y) * width + Math.round(x)); return [data[i], data[i + 1], data[i + 2], data[i + 3]]; };
    const street = ([r, g, b]) => r > 185 && g > 180 && b > 165;
    const amber = ([r, g, b]) => r > 220 && g > 140 && g < 210 && b < 130;
    let [streets, blank] = [0, 0];
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const p = at(x, y);
      if (!p[3]) blank++;
      if (street(p)) streets++;
    }
    const { facing } = window.page.stats();
    const mark = [0, 90, 180, 270].map((turn) => { const a = ((facing + turn) * Math.PI) / 180; return amber(at(width / 2 + 8 * Math.sin(a), height / 2 - 8 * Math.cos(a))); });
    const { lat, lon } = window.page.status();
    const scale = width / (document.querySelector("#minimap").getAttribute("aria-expanded") === "true" ? 1000 : 500);
    const spots = places.map(([lo, la]) => [width / 2 + (lo - lon) * 111_320 * Math.cos((lat * Math.PI) / 180) * scale, height / 2 - (la - lat) * 110_540 * scale])
      .map(([x, y]) => (x < 4 || y < 4 || x > width - 4 || y > height - 4 || Math.hypot(x - width / 2, y - height / 2) < 30 || (x > width - 50 && y < 50) ? null
        : [0, 1, 2, -1, -2].some((i) => [0, 1, 2, -1, -2].some((j) => street(at(x + i, y + j))))));
    return { streets: streets / (width * height), blank, mark, facing, spots };
  }, places);
  const shown = (page) => until(async () => (await map(page)).streets > 0.02, "streets on the mini-map");
  const share = (spots) => { const seen = spots.filter((s) => s !== null); return { of: seen.length, hit: seen.filter(Boolean).length / seen.length }; };
  /** Waits until a street is on the map at nearly all of these places that lie inside it. */
  const there = async (page, places, least, what) => {
    let last;
    await until(async () => { last = share((await map(page, places)).spots); return last.of >= least && last.hit > 0.95; }, what).catch((e) => { throw new Error(`${e.message}: ${last.hit} of ${last.of}`); });
  };
  /** The middle of every longer piece of street in the saved reply. */
  const middles = JSON.parse(replies.scene).data.roads.flatMap((r) => r.coordinates.slice(1).map((b, i) => [r.coordinates[i], b]))
    .filter(([a, b]) => Math.hypot((a[0] - b[0]) * 96_000, (a[1] - b[1]) * 110_540) > 20).map(([a, b]) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
  /** Another scene for each block, made of its column and row. */
  const blocks = (make) => (url) => (isStreets(url.href) ? { status: 200, contentType: "application/json", body: JSON.stringify({ data: { ...JSON.parse(replies.scene).data, buildings: [], ...make(Number(url.searchParams.get("cx")), Number(url.searchParams.get("cy"))) } }) } : null);

  test("the streets around the player are on it, in their places, north up", async () => {
    const v = await visit({ size: desktop });
    const { lat, lon } = await v.log(() => window.page.status());
    for (const wide of [false, true]) {
      if (wide) await v.page.locator("#minimap").click();
      await there(v.page, middles, wide ? 100 : 10, `the streets of the reply on the ${wide ? "opened" : "small"} map`);
      for (const [name, turned] of [["north is down", ([x, y]) => [x, 2 * lat - y]], ["east is left", ([x, y]) => [2 * lon - x, y]]]) {
        const wrong = share((await map(v.page, middles.map(turned))).spots);
        assert.ok(wrong.hit < 0.8, `this would not notice that ${name}: ${wrong.hit}`);
      }
    }
    await v.page.locator("#minimap").click();
    await there(v.page, middles, 10, "the small map again");
    assert.deepEqual(v.trouble, []);
    await v.close();
  });
  test("it moves with the player, and shows every block that stands", async () => {
    // One street from south to north in each block, 80 m east of its west side for even columns and 160 m for odd ones, and in another place in each of three rows.
    const [DX, DY] = [0.0104, 0.009];
    const street = (cx, cy) => (cx + (cx % 2 ? 0.16 : 0.08) + (cy % 3) * 0.05) * DX;
    const v = await visit({ size: desktop, answer: blocks((cx, cy) => ({ roads: [{ highway: "primary", coordinates: [[street(cx, cy), (cy + 0.02) * DY], [street(cx, cy), (cy + 0.98) * DY]] }] })) });
    const [cx, cy] = (await v.log(() => window.log.added[0].key)).split(",").map(Number);
    const along = (x, y) => [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9].map((part) => [street(x, y), (y + part) * DY]);
    await v.page.locator("#minimap").click();
    await there(v.page, along(cx + 1, cy), 3, "the street of the block in the east");
    await there(v.page, along(cx, cy - 1), 3, "the street of the block in the south");
    await v.page.evaluate(() => { window.fakeJump = 130; });
    await there(v.page, along(cx + 1, cy), 3, "the same street, nearer now");
    await v.page.evaluate(() => { window.fakeJump = 6000; });
    await until(async () => (await v.log(() => window.page.status())).lon > (cx + 5) * DX, "the jump");
    const far = Math.floor((await v.log(() => window.page.status())).lon / DX);
    await there(v.page, [...along(far, cy), ...along(far + 1, cy)], 3, "the streets six blocks on");
    await v.page.evaluate(() => { window.fakeNorth = 4000; });
    await until(async () => (await v.log(() => window.page.status())).lat > (cy + 3) * DY, "the jump to the north");
    const up = Math.floor((await v.log(() => window.page.status())).lat / DY);
    await there(v.page, [...along(far, up), ...along(far + 1, up)], 3, "the streets four blocks further north");
    await v.close();
  });
  test("the mark in the middle points where the player looks", async () => {
    for (const heading of [0, 90, 215]) {
      const v = await visit({ size: desktop, search: `?lat=30.2672&lon=-97.7431&heading=${heading}` });
      await shown(v.page);
      const { mark, facing } = await map(v.page);
      assert.ok(Math.abs(((facing - heading + 540) % 360) - 180) < 1, `the player looks to ${heading}, the page says ${facing}`);
      assert.deepEqual(mark, [true, false, false, false], `the tip of the mark is ahead when the player looks to ${heading}`);
      await v.close();
    }
  });
  test("where it is hidden no map is read or drawn", async () => {
    const phone = await visit({ size: { width: 390, height: 844 }, context: { hasTouch: true, isMobile: true }, before: counted });
    await phone.page.waitForFunction(() => window.page.stats().cells === 5);
    await pictures(phone.page, 20);
    assert.ok(!await phone.page.locator("#minimap").isVisible());
    assert.deepEqual(await work(phone.page), { reads: 0, drawings: 0, painted: 0, lines: 0 });
    assert.equal((await map(phone.page)).blank, 352 * 352);
    await phone.close();
    // A narrow window on a desktop. Made wide, the map is there.
    const both = await visit({ size: { width: 700, height: 768 }, before: counted });
    await both.page.waitForFunction(() => window.page.stats().cells === 5);
    await pictures(both.page, 20);
    assert.deepEqual(await work(both.page), { reads: 0, drawings: 0, painted: 0, lines: 0 }, "nothing behind a narrow window");
    await both.page.setViewportSize(desktop);
    await shown(both.page);
    // A laptop with a touch screen: the first touch brings the controls for the thumbs, and the map makes way.
    await both.page.evaluate(() => { document.querySelector("#view").dispatchEvent(new PointerEvent("pointerdown", { pointerType: "touch", pointerId: 9, clientX: 700, clientY: 300, bubbles: true })); });
    await until(async () => !await both.page.locator("#minimap").isVisible(), "the map to make way");
    await pictures(both.page, 3);
    const before = await work(both.page);
    await pictures(both.page, 20);
    assert.deepEqual(await work(both.page), before, "nothing more is drawn behind it");
    await both.close();
  });
  test("a block is read once, one in a picture, and painted once: a player who stands still costs next to nothing", async () => {
    const poor = JSON.parse(replies.scene);
    poor.data.roads = [];
    poor.data.buildings = [];
    poor.data.notes = [...poor.data.notes, "Building footprints are unavailable for this scene."];
    let better = false;
    const v = await visit({ size: desktop, before: counted, answer: (url) => (isStreets(url.href) && !better ? { status: 200, contentType: "application/json", body: JSON.stringify(poor) } : null) });
    await until(async () => (await work(v.page)).reads === 5, "five blocks to be read");
    assert.ok((await map(v.page)).streets < 0.01, "no streets were sent, so none are drawn");
    const readIn = await v.log(() => window.readIn);
    assert.equal(new Set(readIn).size, 5, `one block in a picture: ${readIn}`);
    let [was, calm] = [-1, 0];
    await until(async () => { const { painted } = await work(v.page); calm = painted === was ? calm + 1 : 0; was = painted; return calm > 5; }, "the painting to end");
    const quiet = await v.page.evaluate(async () => {
      const [from, began] = [{ ...window.work }, performance.now()];
      while (window.work.drawings < from.drawings + 5) await new Promise(requestAnimationFrame);
      return { painted: window.work.painted - from.painted, reads: window.work.reads - from.reads, lines: (window.work.lines - from.lines) / (window.work.drawings - from.drawings), each: (performance.now() - began) / 5 };
    });
    assert.deepEqual([quiet.painted, quiet.reads, quiet.lines], [0, 0, 1], "only the arrow is drawn again");
    assert.ok(quiet.each > 75, `ten times a second at most: every ${quiet.each} ms`);
    better = true;
    await v.page.waitForFunction(() => window.log.added.length > 5, null, { timeout: 60_000 });
    await shown(v.page);
    await v.close();
  });
  test("it is still there after the graphics card dropped the picture", async () => {
    const v = await visit({ size: desktop });
    await shown(v.page);
    await v.page.evaluate(() => { window.ext = document.querySelector("#view").getContext("webgl2").getExtension("WEBGL_lose_context"); window.lost = false; document.querySelector("#view").addEventListener("webglcontextlost", () => { window.lost = true; }); window.ext.loseContext(); });
    await v.page.waitForFunction(() => window.lost);
    await v.page.evaluate(() => { document.querySelector("#minimap-view").getContext("2d").reset(); window.ext.restoreContext(); });
    await shown(v.page);
    await v.close();
  });

  /** Draws made-up blocks around 30° north, 97° west with the page's own map, without the game. Gives the colour at each place of 352 x 352, the whole picture as a number, and the reds in the corner with the N, darkest first. */
  const paint = async (cases) => {
    const v = await visit({ size: desktop });
    const seen = await v.page.evaluate(async (cases) => {
      const { createMinimap, mapFeatures } = await import("./minimap.js");
      const out = {};
      for (const [name, blocks, places] of cases) {
        const canvas = Object.assign(document.createElement("canvas"), { width: 352, height: 352 });
        const draw = createMinimap(canvas);
        const cells = blocks.map((data) => mapFeatures(new TextEncoder().encode(typeof data === "string" ? data : JSON.stringify({ data }))));
        for (let i = 0; i < 99 && draw({ lat: 30, lon: -97, facing: 0, radiusM: 250, cells }).behind; i++);
        const ctx = canvas.getContext("2d");
        out[name] = { at: (places ?? []).map(([x, y]) => ctx.getImageData(x, y, 1, 1).data.join()), all: ctx.getImageData(0, 0, 352, 352).data.reduce((sum, c) => (sum * 31 + c) >>> 0, 0), corner: [...ctx.getImageData(312, 8, 36, 28).data].filter((c, i) => i % 4 === 0).sort((a, b) => a - b) };
      }
      return out;
    }, cases);
    await v.close();
    return seen;
  };
  const [lat, lon] = [30, -97];
  const square = (d, x = 0) => [[lon + x - d, lat - d], [lon + x + d, lat - d], [lon + x + d, lat + d], [lon + x - d, lat + d], [lon + x - d, lat - d]];
  const road = (coordinates, more = {}) => ({ highway: "primary", coordinates, ...more });
  const across = [[lon - 0.02, lat], [lon + 0.02, lat]];
  // North of the arrow, near a corner, and on the street from west to east.
  const [NEAR, CORNER, WEST] = [[176, 130], [20, 320], [60, 176]];

  test("an island stays land, a yard and a clearing stay open, and a lake is not under the park around it", async () => {
    const [sea, park, lake] = [{ areas: [{ kind: "water", rings: [square(0.02), square(0.001)] }] }, { areas: [{ kind: "grass", rings: [square(0.02)] }] }, { areas: [{ kind: "water", rings: [square(0.001)] }] }];
    const at = [NEAR, CORNER];
    const seen = await paint([["bare", [{}], at], ["sea", [sea], at], ["park", [park], at], ["yard", [{ buildings: [{ rings: [square(0.02), square(0.001)] }] }], at], ["clearing", [{ areas: [{ kind: "wood", rings: [square(0.02), square(0.001)] }] }], at],
      ["one", [{ areas: [...lake.areas, ...park.areas] }], at], ["two", [lake, park], at], ["island", [sea, park], at]]);
    const [ground, water, green] = [seen.bare.at[0], seen.sea.at[1], seen.park.at[0]];
    assert.equal(new Set([ground, water, green]).size, 3);
    assert.equal(seen.sea.at[0], ground, "the island is land");
    assert.equal(seen.yard.at[0], ground, "the yard is open");
    assert.notEqual(seen.yard.at[1], ground);
    assert.deepEqual(seen.clearing.at, [ground, green], "the clearing is open");
    assert.deepEqual([seen.one.at, seen.two.at], [[water, green], [water, green]], "the lake lies on the park, whichever is sent first");
    assert.deepEqual(seen.island.at, [green, water], "a park on the island");
  });
  test("what only crosses the map is drawn, what lies beside it is not, and streets stand out", async () => {
    const seen = await paint([["bare", [{}], [NEAR]], ["street", [{ roads: [road(across)] }], [WEST, NEAR]], ["lake", [{ areas: [{ kind: "water", rings: [square(0.02)] }] }], [NEAR]], ["river", [{ lines: [{ kind: "river", coordinates: across }] }], [WEST]], ["bridge", [{ roads: [road([[lon - 0.001, lat - 0.02], [lon - 0.001, lat + 0.02]])], lines: [{ kind: "river", coordinates: across }] }], [[108, 176]]],
      ["house", [{ roads: [road(across)], buildings: [{ rings: [square(0.02)] }] }], [WEST, NEAR]], ["beside", [{ roads: [road(across.map(([x, y]) => [x, y + 0.02]))], areas: [{ kind: "water", rings: [square(0.02, 0.06)] }] }]]]);
    const rgb = (text) => text.split(",").map(Number);
    const [ground, street, wall, wet] = [seen.bare.at[0], seen.street.at[0], seen.house.at[1], seen.lake.at[0]].map(rgb);
    assert.ok(street[0] > 185 && street[2] > 165, `a light street: ${street}`);
    assert.equal(seen.house.at[0], seen.street.at[0], "a street over a house is as light as any");
    assert.ok(wall[0] > ground[0] + 30 && wall[0] < street[0] - 100, `a quiet house: ${wall}, on ground ${ground}`);
    assert.ok(wet[2] > wet[0] + 40, `blue water: ${wet}`);
    assert.equal(seen.river.at[0], seen.lake.at[0], "a river that is mapped as a line");
    assert.equal(seen.bridge.at[0], seen.street.at[0], "a street goes over the river");
    assert.equal(seen.beside.all, seen.bare.all);
  });
  test("a street under the ground is left out, as in the 3D view", async () => {
    const seen = await paint([["bare", [{}]], ["under", [{ roads: [road(across, { tunnel: true })] }]], ["over", [{ roads: [road(across, { tunnel: false, bridge: true })] }]]]);
    assert.equal(seen.under.all, seen.bare.all);
    assert.notEqual(seen.over.all, seen.bare.all);
  });
  test("one broken shape does not take the others with it, and a broken reply is an empty map", async () => {
    const [good, house, brook] = [road(across), { rings: [square(0.0005, 0.001)] }, { kind: "stream", coordinates: [[lon - 0.02, lat + 0.001], [lon + 0.02, lat + 0.001]] }];
    const odd = { toString: 1 };
    const seen = await paint([["bare", [{}]], ["good", [{ roads: [good], buildings: [house], lines: [brook] }]], ["bad", [{ roads: [good, null, road(null), road([null, null]), road([[lon, null], [lon, lat]]), road([[lon, lat]]), road([])], buildings: [house, null, {}, { rings: [null] }, { rings: [[]] }, { rings: [square(0.02), [null, null, null]] }], areas: 7, lines: [brook, { coordinates: "x" }] }]],
      ["names", [{ roads: [good, road(across, { highway: odd }), road(across.map(([x, y]) => ({ 0: x, 1: y + 0.0005 })))], buildings: [house], lines: [brook, { ...brook, kind: undefined, highway: odd }] }]], ["area", [{ areas: [{ kind: "grass", rings: [square(0.001)] }] }]], ["odd area", [{ areas: [{ kind: odd, rings: [square(0.001)] }] }]],
      ["html", ["<html>"]], ["null", ["null"]], ["number", ["7"]]]);
    assert.equal(seen.bad.all, seen.good.all);
    assert.notEqual(seen.good.all, seen.bare.all);
    assert.equal(seen.names.all, seen.good.all, "a name that is no word");
    assert.equal(seen["odd area"].all, seen.area.all);
    for (const name of ["html", "null", "number"]) assert.equal(seen[name].all, seen.bare.all, name);
  });
  test("the N can be read on a light street", async () => {
    const wide = Array.from({ length: 60 }, (_, i) => road(across.map(([x, y]) => [x, y + 0.0024 - i * 0.00002])));
    const seen = await paint([["bare", [{}]], ["light", [{ roads: wide }]]]);
    assert.ok(seen.bare.corner.at(-1) > 200, `a light letter: ${seen.bare.corner.at(-1)}`);
    assert.ok(seen.light.corner[0] < 80, `a dark edge around it: ${seen.light.corner[0]}`);
  });

  /** Runs `make` in the page with the map's own code and a few helpers: `blocks` of streets around 30° north, 97° west or elsewhere, a `map` to draw on, and `look`, which draws until nothing is missing and gives the picture as a number. */
  const bench = async (make, before) => {
    const v = await visit({ size: desktop, before });
    const seen = await v.page.evaluate(`(async () => {
      const { createMinimap, mapFeatures } = await import("./minimap.js");
      const map = () => { const canvas = Object.assign(document.createElement("canvas"), { width: 352, height: 352 }); return { canvas, draw: createMinimap(canvas) }; };
      const read = (data) => mapFeatures(new TextEncoder().encode(JSON.stringify({ data })));
      /** Streets every 0.0007 degrees both ways, so that every place looks a little different, and a lake. */
      const blocks = (lat, lon, more = 0) => [-1, 0, 1].flatMap((y) => [-1, 0, 1].map((x) => { const [w, s] = [lon + x * 0.01, lat + y * 0.009]; return read({ roads: Array.from({ length: 13 }, (_, i) => [{ highway: ["primary", "service", "residential"][(i + x + 3 + more) % 3], coordinates: [[w + i * 0.0007, s], [w + i * 0.0007 + 0.0002, s + 0.009]] }, { highway: "tertiary", coordinates: [[w, s + i * 0.0007], [w + 0.01, s + i * 0.0007 + 0.0001 * y]] }]).flat(), areas: [{ kind: "water", rings: [[[w + 0.002, s + 0.002], [w + 0.005, s + 0.002], [w + 0.004, s + 0.005], [w + 0.002, s + 0.002]]] }] }); }));
      const pixels = (m) => m.canvas.getContext("2d").getImageData(0, 0, 352, 352).data;
      const sum = (m) => pixels(m).reduce((all, c) => (all * 31 + c) >>> 0, 0);
      const look = (m, at) => { let calls = 0; while (m.draw({ facing: 0, radiusM: 250, ...at }).behind) if (++calls > 99) throw new Error("it never ends"); return sum(m); };
      return (${make})({ map, read, blocks, pixels, sum, look });
    })()`);
    await v.close();
    return seen;
  };
  test("a map that has been about for a while shows what a new one would show", async () => {
    const seen = await bench(({ map, blocks, look }) => {
      const old = map();
      const out = [];
      // Near 0 degrees east one step of latitude, or the other size, asks for tiles of the same numbers.
      for (const [lat, lon] of [[30.0245, 0.5], [0.001, 0.001]]) {
        const [cells, others] = [blocks(lat, lon), blocks(lat, lon, 1)];
        for (const [name, at] of [["at first", { lat, lon, cells }], ["100 m north", { lat: lat + 0.0009, lon, cells }], ["200 m east", { lat, lon: lon + 0.002, cells }], ["opened", { lat, lon, cells, radiusM: 500 }], ["small again", { lat, lon, cells }], ["other blocks", { lat, lon, cells: others }], ["one gone", { lat, lon, cells: others.slice(1) }], ["other blocks, opened", { lat, lon, cells: others, radiusM: 500 }]]) out.push([`${lat}: ${name}`, look(old, at), look(map(), at)]);
      }
      return out;
    });
    for (const [name, old, fresh] of seen) assert.equal(old, fresh, name);
    assert.ok(new Set(seen.map(([, , fresh]) => fresh)).size >= 14, "the places differ");
  });
  test("over a step of latitude the old map stays until the new one is there", async () => {
    const seen = await bench(({ map, blocks, look, pixels, sum }) => {
      const [m, cells, out] = [map(), blocks(30.0249, -97), []];
      look(m, { lat: 30.0249, lon: -97, cells, radiusM: 500 });
      const dark = () => { const data = pixels(m); let n = 0; for (let i = 0; i < data.length; i += 4) if (data[i] === 26 && data[i + 1] === 27 && data[i + 2] === 29) n++; return n / (data.length / 4); };
      out.push(dark());
      // A clock on which every tile takes long: one tile in a call.
      let t = 0;
      performance.now = () => (t += 3);
      for (let i = 0; i < 99; i++) { const { behind } = m.draw({ lat: 30.0251, lon: -97, facing: 0, radiusM: 500, cells }); out.push(dark()); if (!behind) break; }
      delete performance.now;
      const same = sum(m) === look(map(), { lat: 30.0251, lon: -97, cells, radiusM: 500 });
      // The old map goes on moving with the player while it stands in: 38 m east here, and it looks like the new one there.
      const going = map();
      look(going, { lat: 30.0249, lon: -97, cells, radiusM: 500 });
      const before = pixels(going);
      performance.now = () => (t += 3);
      going.draw({ lat: 30.0251, lon: -97, facing: 0, radiusM: 500, cells });
      const { behind: missing } = going.draw({ lat: 30.0251, lon: -96.9996, facing: 0, radiusM: 500, cells });
      delete performance.now;
      const during = pixels(going);
      look(going, { lat: 30.0251, lon: -96.9996, cells, radiusM: 500 });
      const after = pixels(going);
      const apart = (a, b) => { let n = 0; for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) > 60) n++; return n / (a.length / 4); };
      // Opened in the same moment: there is no old map of that size, so the new tiles show as they come.
      const both = map();
      look(both, { lat: 30.0249, lon: -97, cells });
      performance.now = () => (t += 3);
      both.draw({ lat: 30.0251, lon: -97, facing: 0, radiusM: 500, cells });
      delete performance.now;
      const light = () => { const data = pixels(both); let n = 0; for (let i = 0; i < data.length; i += 4) if (data[i] > 200 && data[i + 2] > 180) n++; return n; };
      return { dark: out, same, opened: light(), missing, moved: apart(during, after), still: apart(before, after) };
    });
    assert.ok(seen.missing > 0 && seen.moved < 0.1 && seen.still > 3 * seen.moved, `tiles missing ${seen.missing}, unlike the new map: moved along ${seen.moved.toFixed(3)}, if it stood still ${seen.still.toFixed(3)}`);
    assert.ok(seen.opened > 200, `streets on the first tile: ${seen.opened}`);
    assert.ok(seen.dark.length > 9, `it takes several calls: ${seen.dark.length}`);
    for (const d of seen.dark) assert.ok(Math.abs(d - seen.dark[0]) < 0.02, `bare ground: ${seen.dark.map((x) => x.toFixed(2))}`);
    assert.ok(seen.same);
  });
  test("one tile in a call where painting is slow, and tiles left far behind are given up", async () => {
    const seen = await bench(({ map, blocks, look }) => {
      const cells = blocks(30, -97);
      const at = { lat: 30, lon: -97, facing: 0, radiusM: 250, cells };
      const out = {};
      for (const [name, step] of [["slow", 3], ["quick", 0]]) {
        let [t, m, calls] = [0, map(), []];
        performance.now = () => (t += step);
        for (let i = 0; i < 99; i++) { calls.push(m.draw(at)); if (!calls.at(-1).behind) break; }
        delete performance.now;
        out[name] = calls;
      }
      const m = map();
      look(m, at);
      const quiet = m.draw(at);
      for (let i = 0; i < 60; i++) look(m, { ...at, lon: -97 + i * 0.004 });
      out.back = [quiet, m.draw(at)].map((r) => r.painted + r.behind);
      return out;
    });
    assert.ok(seen.slow.length >= 9 && seen.slow.every((r) => r.painted === 1), JSON.stringify(seen.slow));
    assert.equal(seen.quick[0].painted, seen.slow.length, "all in one call");
    assert.deepEqual([seen.back[0], seen.back[1] >= 9], [0, true], `painted anew after 23 km: ${seen.back[1]}`);
  });
  test("a street lies where it belongs far north, and on both sides of a tile's edge", async () => {
    const seen = await bench(({ map, read, look, pixels }) => {
      const at = (m, x, y) => pixels(m)[4 * (y * 352 + x)];
      // 60.49 north, 240 m east of the player: 169 pixels from the middle.
      const [lat, m] = [60.49, map()];
      const lon = 25 + 240 / (111_320 * Math.cos((lat * Math.PI) / 180));
      look(m, { lat, lon: 25, cells: [read({ roads: [{ highway: "primary", coordinates: [[lon, lat - 0.01], [lon, lat + 0.01]] }] })] });
      const north = [340, 343, 346, 350].map((x) => at(m, x, 100));
      // The middle of a wide street one and a half pixels west of where a tile begins.
      const kx = 111_320 * Math.cos((30 * Math.PI) / 180) * 0.704;
      const edge = Math.round((-97 * kx) / 128) * 128;
      const left = Math.round(-97 * kx - 176);
      const street = (edge - 1.5) / kx;
      const e = map();
      look(e, { lat: 30, lon: -97, cells: [read({ roads: [{ highway: "motorway", coordinates: [[street, 29.99], [street, 30.01]] }] })] });
      return { north, edge: [-5, -2, 0, 3].map((x) => at(e, edge - left + x, 100)) };
    });
    assert.deepEqual(seen.north.map((c) => c > 185), [false, true, true, false], `${seen.north}`);
    assert.deepEqual(seen.edge.map((c) => c > 185), [false, true, true, false], `${seen.edge}`);
  });
  test("reading and painting the map does not blur the city", async () => {
    // Pictures 16 ms apart by their own clock, and 120 ms after one in which the map read a block or painted a tile. The page is not the only one who asks for the next picture, so the clock moves once for each, not once for each question.
    const v = await visit({ size: desktop, before: () => {
      const [ask, read, fill] = [window.requestAnimationFrame.bind(window), JSON.parse, CanvasRenderingContext2D.prototype.fillRect];
      let [at, seen, busy] = [0, 0, false];
      window.busy = 0;
      const mark = () => { if (!busy) window.busy++; busy = true; };
      window.requestAnimationFrame = (f) => ask((t) => { if (t !== seen) { at = (at || t) + (busy || window.slow ? 120 : 16); busy = false; seen = t; } f(at); });
      JSON.parse = function (...a) { if (/minimap\.js/.test(new Error().stack)) mark(); return read.apply(this, a); };
      CanvasRenderingContext2D.prototype.fillRect = function (...a) { if (this.canvas.id !== "minimap-view") mark(); return fill.apply(this, a); };
    } });
    await shown(v.page);
    await v.page.waitForFunction(() => window.page.stats().cells === 5);
    await pictures(v.page, 40);
    assert.ok(await v.log(() => window.busy) >= 8, `busy pictures: ${await v.log(() => window.busy)}`);
    assert.equal(await v.log(() => window.page.stats().scale), 1);
    // Drawing a map on which nothing is new does count: a computer that is slow by itself gets a smaller picture.
    const before = await v.page.evaluate(() => { window.slow = true; return window.busy; });
    await v.page.waitForFunction(() => window.page.stats().scale < 1);
    assert.ok(await v.log(() => window.busy) - before < 5, "hardly anything was read or painted meanwhile");
    await v.close();
  });
};
