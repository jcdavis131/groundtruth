// The mini-map in the corner of a desktop: the streets that the 3D view stands on, north up, with the player in the middle.
import assert from "node:assert/strict";

export default ({ test, visit, until, replies }) => {
  const desktop = { width: 1366, height: 768 };
  /** Every string that minimap.js reads as map data, and every drawing, is counted: the box may be hidden while work goes on behind it. */
  const counted = () => {
    window.work = { reads: 0, drawings: 0 };
    const [read, fill] = [JSON.parse, CanvasRenderingContext2D.prototype.fillRect];
    JSON.parse = function (...a) { if (/minimap\.js/.test(new Error().stack)) window.work.reads++; return read.apply(this, a); };
    CanvasRenderingContext2D.prototype.fillRect = function (...a) { if (this.canvas.id === "minimap-view" && this.canvas.width === a[2]) window.work.drawings++; return fill.apply(this, a); };
  };
  const work = (page) => page.evaluate(() => ({ ...window.work }));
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
  /** The middle of every longer piece of street in the saved reply, and the same places with north and south, and with east and west, the wrong way round. */
  const middles = JSON.parse(replies.scene).data.roads.flatMap((r) => r.coordinates.slice(1).map((b, i) => [r.coordinates[i], b]))
    .filter(([a, b]) => Math.hypot((a[0] - b[0]) * 96_000, (a[1] - b[1]) * 110_540) > 20).map(([a, b]) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);

  test("the streets around the player are on it, in their places, north up", async () => {
    const v = await visit({ size: desktop });
    await shown(v.page);
    await v.page.waitForFunction(() => window.page.stats().cells === 5);
    const { lat, lon } = await v.log(() => window.page.status());
    for (const wide of [false, true]) {
      if (wide) { await v.page.locator("#minimap").click(); await v.page.waitForTimeout(400); }
      const there = share((await map(v.page, middles)).spots);
      assert.ok(there.of >= 10 && there.hit > 0.95, `${wide ? "opened" : "small"}: ${there.hit} of ${there.of} streets are where the reply says`);
      for (const [name, turned] of [["north is down", ([x, y]) => [x, 2 * lat - y]], ["east is left", ([x, y]) => [2 * lon - x, y]]]) {
        const wrong = share((await map(v.page, middles.map(turned))).spots);
        assert.ok(wrong.hit < 0.8, `this would not notice that ${name}: ${wrong.hit}`);
      }
    }
    assert.deepEqual(v.trouble, []);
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
    await phone.page.waitForFunction(() => window.page.stats().cells === 5 && window.page.stats().frames > 40);
    assert.ok(!await phone.page.locator("#minimap").isVisible());
    assert.deepEqual(await work(phone.page), { reads: 0, drawings: 0 });
    assert.equal((await map(phone.page)).blank, 352 * 352);
    await phone.close();
    // A laptop with a touch screen: the first touch brings the controls for the thumbs, and the map makes way.
    const both = await visit({ size: desktop, before: counted });
    await shown(both.page);
    await both.page.evaluate(() => { document.querySelector("#view").dispatchEvent(new PointerEvent("pointerdown", { pointerType: "touch", pointerId: 9, clientX: 700, clientY: 300, bubbles: true })); });
    await until(async () => !await both.page.locator("#minimap").isVisible(), "the map to make way");
    await both.page.waitForTimeout(200);
    const before = await work(both.page);
    await both.page.waitForTimeout(600);
    assert.deepEqual(await work(both.page), before, "nothing more is drawn behind it");
    await both.close();
  });
  test("each cell is read once, and again only when it is swapped for a better one", async () => {
    const poor = JSON.parse(replies.scene);
    poor.data.roads = [];
    poor.data.buildings = [];
    poor.data.notes = [...poor.data.notes, "Building footprints are unavailable for this scene."];
    let better = false;
    const v = await visit({ size: desktop, before: counted, answer: (url) => (/\/api\/world\/cell/.test(url.pathname) && !url.search.includes("part=ground") && !better ? { status: 200, contentType: "application/json", body: JSON.stringify(poor) } : null) });
    await v.page.waitForFunction(() => window.page.stats().cells === 5);
    await until(async () => (await work(v.page)).reads === 5, "five cells to be read");
    assert.ok((await map(v.page)).streets < 0.01, "no streets were sent, so none are drawn");
    await v.page.waitForTimeout(500);
    assert.equal((await work(v.page)).reads, 5);
    better = true;
    await v.page.waitForFunction(() => window.log.added.length > 5, null, { timeout: 60_000 });
    await shown(v.page);
    await v.close();
  });
  test("it is still there after the graphics card dropped the picture", async () => {
    const v = await visit({ size: desktop });
    await shown(v.page);
    await v.page.evaluate(() => { window.ext = document.querySelector("#view").getContext("webgl2").getExtension("WEBGL_lose_context"); window.ext.loseContext(); });
    await v.page.waitForTimeout(300);
    await v.page.evaluate(() => { document.querySelector("#minimap-view").getContext("2d").reset(); window.ext.restoreContext(); });
    await shown(v.page);
    await v.close();
  });
  test("an island stays land, a yard stays open, and a lake is not under the park around it", async () => {
    const v = await visit({ size: desktop });
    const seen = await v.page.evaluate(async () => {
      const { drawMinimap, mapFeatures } = await import("./minimap.js");
      const ctx = Object.assign(document.createElement("canvas"), { width: 352, height: 352 }).getContext("2d");
      const [lat, lon] = [30, -97];
      const square = (d) => [[lon - d, lat - d], [lon + d, lat - d], [lon + d, lat + d], [lon - d, lat + d], [lon - d, lat - d]];
      // North of the arrow (the island, the yard) and near the corner of the map (around it).
      const draw = (...cells) => {
        drawMinimap(ctx, { width: 352, height: 352, lat, lon, cells: cells.map((data) => mapFeatures(new TextEncoder().encode(JSON.stringify({ data })))) });
        return [[176, 130], [20, 320]].map(([x, y]) => ctx.getImageData(x, y, 1, 1).data.join());
      };
      const [sea, park, lake] = [{ areas: [{ kind: "water", rings: [square(0.02), square(0.001)] }] }, { areas: [{ kind: "grass", rings: [square(0.02)] }] }, { areas: [{ kind: "water", rings: [square(0.001)] }] }];
      return { bare: draw({}), sea: draw(sea), park: draw(park), yard: draw({ buildings: [{ rings: [square(0.02), square(0.001)] }] }), one: draw({ areas: [...lake.areas, ...park.areas] }), two: draw(lake, park), island: draw(sea, park) };
    });
    const [ground, water, green] = [seen.bare[0], seen.sea[1], seen.park[0]];
    assert.equal(new Set([ground, water, green]).size, 3);
    assert.equal(seen.sea[0], ground, "the island is land");
    assert.equal(seen.yard[0], ground, "the yard is open");
    assert.notEqual(seen.yard[1], ground);
    assert.deepEqual([seen.one, seen.two], [[water, green], [water, green]], "the lake lies on the park, whichever is sent first");
    assert.deepEqual(seen.island, [green, water], "a park on the island");
    await v.close();
  });
  test("a street, a lake or a house that only crosses the map is drawn, one beside it is not, and streets stand out", async () => {
    const v = await visit({ size: desktop });
    const drew = await v.page.evaluate(async () => {
      const { drawMinimap, mapFeatures } = await import("./minimap.js");
      const ctx = Object.assign(document.createElement("canvas"), { width: 352, height: 352 }).getContext("2d");
      const [lat, lon] = [30, -97];
      const far = 0.02;
      const draw = (data) => { const map = mapFeatures(new TextEncoder().encode(JSON.stringify({ data }))); return drawMinimap(ctx, { width: 352, height: 352, lat, lon, cells: [map] }); };
      const road = (...coordinates) => ({ roads: [{ highway: "primary", coordinates }] });
      const lake = (x) => ({ areas: [{ kind: "water", rings: [[[lon + x - far, lat - far], [lon + x + far, lat - far], [lon + x + far, lat + far], [lon + x - far, lat + far], [lon + x - far, lat - far]]] }] });
      const across = draw(road([lon - far, lat], [lon + far, lat]));
      const pixel = [...ctx.getImageData(60, 176, 1, 1).data];
      const over = draw(lake(0));
      const wet = [...ctx.getImageData(60, 60, 1, 1).data];
      const house = draw({ ...road([lon - far, lat], [lon + far, lat]), buildings: [{ rings: lake(0).areas[0].rings }] });
      const [wall, front] = [[...ctx.getImageData(60, 60, 1, 1).data], [...ctx.getImageData(60, 176, 1, 1).data]];
      const ground = (draw({}), [...ctx.getImageData(60, 60, 1, 1).data]);
      return { house, wall, front, ground, across, pixel, over, wet, beside: draw(road([lon - far, lat + far], [lon + far, lat + far])), dry: draw(lake(3 * far)), nothing: draw({}), rubbish: drawMinimap(ctx, { width: 352, height: 352, lat, lon, cells: [mapFeatures(new TextEncoder().encode("<html>"))] }) };
    });
    assert.deepEqual([drew.house, drew.across, drew.over, drew.beside, drew.dry, drew.nothing, drew.rubbish], [2, 1, 1, 0, 0, 0, 0]);
    assert.ok(drew.pixel[0] > 185 && drew.pixel[2] > 165, `a light street: ${drew.pixel}`);
    assert.deepEqual(drew.front, drew.pixel, "a street over a house is as light as any");
    assert.ok(drew.wall[0] > drew.ground[0] + 30 && drew.wall[0] < drew.pixel[0] - 100, `a quiet house: ${drew.wall}, on ground ${drew.ground}`);
    assert.ok(drew.wet[2] > drew.wet[0] + 40, `blue water: ${drew.wet}`);
    await v.close();
  });
};
