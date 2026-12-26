// The mini-map in the corner of a desktop: the streets that the 3D view stands on, north up, with the player in the middle.
import assert from "node:assert/strict";

export default ({ test, visit, until, replies, isStreets }) => {
  const desktop = { width: 1366, height: 768 };
  /** Counts the work, because the box may be hidden while work goes on behind it: blocks read (and in which picture), the map put on the screen, tiles painted. */
  const counted = () => {
    window.work = { reads: 0, drawings: 0, painted: 0 };
    window.readIn = [];
    const [read, fill] = [JSON.parse, CanvasRenderingContext2D.prototype.fillRect];
    JSON.parse = function (...a) { if (/minimap\.js/.test(new Error().stack)) { window.work.reads++; window.readIn.push(window.page?.stats().frames); } return read.apply(this, a); };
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
    // One street from south to north in each block, 80 m east of its west side for even columns and 160 m for odd ones.
    const [DX, DY] = [0.0104, 0.009];
    const street = (cx, cy) => (cx + (cx % 2 ? 0.16 : 0.08)) * DX;
    const v = await visit({ size: desktop, answer: blocks((cx, cy) => ({ roads: [{ highway: "primary", coordinates: [[street(cx), (cy + 0.02) * DY], [street(cx), (cy + 0.98) * DY]] }] })) });
    const [cx, cy] = (await v.log(() => window.log.added[0].key)).split(",").map(Number);
    const along = (x, y) => [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9].map((part) => [street(x), (y + part) * DY]);
    await v.page.locator("#minimap").click();
    await there(v.page, along(cx + 1, cy), 3, "the street of the block in the east");
    await there(v.page, along(cx, cy - 1), 3, "the street of the block in the south");
    await v.page.evaluate(() => { window.fakeJump = 130; });
    await there(v.page, along(cx + 1, cy), 3, "the same street, nearer now");
    await v.page.evaluate(() => { window.fakeJump = 6000; });
    await until(async () => (await v.log(() => window.page.status())).lon > (cx + 5) * DX, "the jump");
    const far = Math.floor((await v.log(() => window.page.status())).lon / DX);
    await there(v.page, [...along(far, cy), ...along(far + 1, cy)], 3, "the streets six blocks on");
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
    assert.deepEqual(await work(phone.page), { reads: 0, drawings: 0, painted: 0 });
    assert.equal((await map(phone.page)).blank, 352 * 352);
    await phone.close();
    // A narrow window on a desktop. Made wide, the map is there.
    const both = await visit({ size: { width: 700, height: 768 }, before: counted });
    await both.page.waitForFunction(() => window.page.stats().cells === 5);
    await pictures(both.page, 20);
    assert.deepEqual(await work(both.page), { reads: 0, drawings: 0, painted: 0 }, "nothing behind a narrow window");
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
      return { painted: window.work.painted - from.painted, reads: window.work.reads - from.reads, each: (performance.now() - began) / 5 };
    });
    assert.deepEqual([quiet.painted, quiet.reads], [0, 0]);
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
        for (let i = 0; i < 99 && draw({ lat: 30, lon: -97, facing: 0, radiusM: 250, cells }); i++);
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
    const seen = await paint([["bare", [{}], [NEAR]], ["street", [{ roads: [road(across)] }], [WEST, NEAR]], ["lake", [{ areas: [{ kind: "water", rings: [square(0.02)] }] }], [NEAR]], ["river", [{ lines: [{ kind: "river", coordinates: across }] }], [WEST]],
      ["house", [{ roads: [road(across)], buildings: [{ rings: [square(0.02)] }] }], [WEST, NEAR]], ["beside", [{ roads: [road(across.map(([x, y]) => [x, y + 0.02]))], areas: [{ kind: "water", rings: [square(0.02, 0.06)] }] }]]]);
    const rgb = (text) => text.split(",").map(Number);
    const [ground, street, wall, wet] = [seen.bare.at[0], seen.street.at[0], seen.house.at[1], seen.lake.at[0]].map(rgb);
    assert.ok(street[0] > 185 && street[2] > 165, `a light street: ${street}`);
    assert.equal(seen.house.at[0], seen.street.at[0], "a street over a house is as light as any");
    assert.ok(wall[0] > ground[0] + 30 && wall[0] < street[0] - 100, `a quiet house: ${wall}, on ground ${ground}`);
    assert.ok(wet[2] > wet[0] + 40, `blue water: ${wet}`);
    assert.equal(seen.river.at[0], seen.lake.at[0], "a river that is mapped as a line");
    assert.equal(seen.beside.all, seen.bare.all);
  });
  test("a street under the ground is left out, as in the 3D view", async () => {
    const seen = await paint([["bare", [{}]], ["under", [{ roads: [road(across, { tunnel: true })] }]], ["over", [{ roads: [road(across, { tunnel: false, bridge: true })] }]]]);
    assert.equal(seen.under.all, seen.bare.all);
    assert.notEqual(seen.over.all, seen.bare.all);
  });
  test("one broken shape does not take the others with it, and a broken reply is an empty map", async () => {
    const good = road(across);
    const seen = await paint([["bare", [{}]], ["good", [{ roads: [good] }]], ["bad", [{ roads: [good, null, road(null), road([null, null]), road([[lon, null], [lon, lat]]), road([[lon, lat]]), road([])], buildings: [null, {}, { rings: [null] }, { rings: [[]] }, { rings: [square(0.02), [null, null, null]] }], areas: 7, lines: [{ coordinates: "x" }] }]],
      ["html", ["<html>"]], ["null", ["null"]], ["number", ["7"]]]);
    assert.equal(seen.bad.all, seen.good.all);
    assert.notEqual(seen.good.all, seen.bare.all);
    for (const name of ["html", "null", "number"]) assert.equal(seen[name].all, seen.bare.all, name);
  });
  test("the N can be read on a light street", async () => {
    const wide = Array.from({ length: 60 }, (_, i) => road(across.map(([x, y]) => [x, y + 0.0024 - i * 0.00002])));
    const seen = await paint([["bare", [{}]], ["light", [{ roads: wide }]]]);
    assert.ok(seen.bare.corner.at(-1) > 200, `a light letter: ${seen.bare.corner.at(-1)}`);
    assert.ok(seen.light.corner[0] < 80, `a dark edge around it: ${seen.light.corner[0]}`);
  });
};
