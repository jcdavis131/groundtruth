// The dead ends: a picture that is gone, a connection that is gone, a source that asked us to wait, an old browser, a block that cannot be built.
// Each is told in a plain sentence, with a button that does something where a button can help.
import assert from "node:assert/strict";
import { launch } from "../browser.mjs";

const NO_PICTURE = "The picture stopped and did not come back. Reload the page.";
const NO_LINE = "There is no connection. The city goes on when it is back.";
const NOT_BUILT = "Part of the city ahead could not be built. Trying again.";
const NOT_DRAWN = "The city could not be drawn here. Try again, or open the page in another browser.";
const TOO_OLD = "This browser is too old to draw the city. Update it, or open this page in another browser.";
const NOT_LOADED = "The city engine did not load. Check the connection and try again.";

export default ({ test, browser, origin, visit, until, isStreets, isOld }) => {
  /** A visit whose clock runs by itself and can be moved on: the waits of the page are long. */
  async function clocked(options = {}) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    await ctx.clock.install();
    return visit({ ...options, share: ctx });
  }
  const five = (page) => page.waitForFunction(() => window.page.stats().cells === 5);
  const lose = (page) => page.evaluate(() => { window.ext ??= document.querySelector("#view").getContext("webgl2").getExtension("WEBGL_lose_context"); window.log.cells.clear(); window.ext.loseContext(); });
  const giveBack = (page) => page.evaluate(() => window.ext.restoreContext());
  const message = (page) => page.locator("#arrival-message").textContent();
  /** The words on the notice and the hint, "" for the one that is not up. */
  const notes = (page) => page.evaluate(() => ["notice", "hint"].map((id) => { const e = document.getElementById(id); return e.hidden || e.classList.contains("gone") ? "" : e.firstElementChild.textContent; }));
  const goesOn = async (page) => { const was = await page.evaluate(() => window.page.stats().frames); await page.waitForFunction((n) => window.page.stats().frames > n + 3, was); };
  /** Presses the button and waits for the page to be a new one. */
  const reloads = async (page, button) => { await page.evaluate(() => { window.before = true; }); await button.click(); await page.waitForFunction(() => !window.before && document.querySelector("#arrival"), null, { timeout: 15_000 }); };
  const waiting = (seconds) => ({ status: 503, headers: { "retry-after": String(seconds) }, contentType: "application/json", body: '{"error":"The public map services are resting."}' });

  test("a picture that stays away while playing is told after 8 seconds, with a Reload that reloads", async () => {
    const v = await clocked();
    const { page } = v;
    const locked = () => page.evaluate(() => document.pointerLockElement?.id === "view");
    await five(page);
    await page.locator("#view").click();
    await until(locked, "the page to hold the mouse");
    await lose(page);
    await until(async () => /Bringing it back/.test((await notes(page))[0]), "the message about the lost picture");
    await page.clock.fastForward(6000);
    assert.doesNotMatch((await notes(page)).join(), /did not come back/, "not before its time");
    await page.clock.fastForward(3000);
    await until(async () => (await notes(page))[1] === NO_PICTURE, "the sentence");
    assert.equal((await notes(page))[0], "", "one message at a time");
    assert.equal(await page.locator("#live").textContent(), NO_PICTURE, "said aloud too");
    await until(async () => !(await locked()), "the mouse to be free for the button");
    // Nothing else may take the only way out away.
    await page.evaluate(() => document.querySelector("#view").requestPointerLock());
    await until(locked, "the mouse to be held again");
    assert.equal((await notes(page))[1], NO_PICTURE, "still there after the mouse was caught again");
    await page.keyboard.press("KeyT");
    await page.locator("#hour").press("ArrowRight");
    const reload = page.locator("#hint").getByRole("button", { name: "Reload" });
    assert.equal((await notes(page))[1], NO_PICTURE, "still there after the time of day was changed");
    await reloads(page, reload);
    assert.deepEqual(v.trouble, []);
    await v.close();
  });
  test("a picture that stays away is told on the start card too, with a Reload that reloads", async () => {
    const v = await clocked({ wait: false, answer: (url) => (isStreets(url.href) ? waiting(30) : null) });
    const { page } = v;
    await page.waitForFunction(() => window.page?.stats().frames > 0);
    await lose(page);
    await page.clock.fastForward(9000);
    await until(async () => (await message(page)) === NO_PICTURE, "the sentence");
    const reload = page.locator("#arrival").getByRole("button", { name: "Reload" });
    assert.ok(await reload.isVisible());
    await reloads(page, reload);
    await v.close();
  });
  test("a picture lost while the engine still loads is told, and comes back", async () => {
    const v = await clocked({ wait: false, realLook: true, before: () => {
      const get = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (...a) { const gl = get.apply(this, a); if (this.id === "view" && !window.ext) { window.ext = gl.getExtension("WEBGL_lose_context"); window.ext.loseContext(); } return gl; };
    } });
    const { page } = v;
    await page.waitForFunction(() => window.page);
    await page.clock.fastForward(9000);
    await until(async () => (await message(page)) === NO_PICTURE, "the sentence");
    await giveBack(page);
    await page.waitForFunction(() => window.page.stats().arrived, null, { timeout: 20_000 });
    await v.close();
  });
  test("a picture that comes back but cannot be drawn again gets the same way out", async () => {
    const v = await visit();
    const { page } = v;
    await five(page);
    await page.evaluate(() => { document.querySelector("#view").getContext("webgl2").createProgram = () => { throw new Error("0:7: words of the driver"); }; });
    await lose(page);
    await until(async () => /Bringing it back/.test((await notes(page))[0]), "the message about the lost picture");
    await giveBack(page);
    await until(async () => (await notes(page))[1] === NO_PICTURE, "the sentence");
    assert.ok(await page.locator("#hint").getByRole("button", { name: "Reload" }).isVisible());
    assert.deepEqual(v.trouble.map((t) => /words of the driver/.test(t)), [true], "the details are for the console");
    await v.close();
  });
  test("a picture that comes back after 3 seconds: the game goes on and nothing is left to read", async () => {
    const v = await clocked();
    const { page } = v;
    await five(page);
    await lose(page);
    await page.clock.fastForward(3000);
    await giveBack(page);
    await page.waitForFunction(() => window.log.cells.size === 5);
    await page.clock.fastForward(20_000);
    await goesOn(page);
    assert.equal((await notes(page))[0], "");
    assert.notEqual((await notes(page))[1], NO_PICTURE);
    assert.deepEqual(v.trouble, []);
    await v.close();
  });
  test("a picture that comes back after 10 seconds takes the sentence away, and the game goes on", async () => {
    const v = await clocked();
    const { page } = v;
    await five(page);
    await lose(page);
    await page.clock.fastForward(10_000);
    await until(async () => (await notes(page))[1] === NO_PICTURE, "the sentence");
    await giveBack(page);
    await page.waitForFunction(() => window.log.cells.size === 5);
    await goesOn(page);
    assert.deepEqual(await notes(page), ["", ""]);
    assert.notEqual(await page.locator("#live").textContent(), NO_PICTURE);
    assert.deepEqual(v.trouble, []);
    await v.close();
  });
  test("a picture that comes back after 10 seconds on the start card: the card is as before and the visitor lands", async () => {
    let [up, asked] = [false, 0];
    const v = await clocked({ wait: false, answer: (url) => (!isStreets(url.href) || up ? null : asked++ ? { status: 400, contentType: "application/json", body: "{}" } : waiting(5)) });
    const { page } = v;
    await page.waitForFunction(() => /Trying again/.test(document.querySelector("#step-streets").innerText));
    await lose(page);
    await page.clock.fastForward(10_000);
    // The streets fail while the picture is away: that must neither cover the sentence nor cost the visitor the way on.
    await until(() => asked === 2, "the streets to fail");
    await until(async () => (await message(page)) === NO_PICTURE, "the sentence");
    assert.ok(await page.locator("#arrival").getByRole("button", { name: "Reload" }).isVisible());
    up = true;
    await giveBack(page);
    await page.waitForFunction(() => window.page.stats().arrived, null, { timeout: 15_000 });
    assert.equal(await message(page), "");
    assert.equal(await page.locator("#step-streets").getAttribute("data-state"), "done");
    await v.close();
  });
  test("a hidden page is not judged: its 8 seconds begin when it is shown again", async () => {
    const v = await clocked();
    const { page } = v;
    const hide = (on) => page.evaluate((h) => { Object.defineProperty(document, "hidden", { value: h, configurable: true }); document.dispatchEvent(new Event("visibilitychange")); }, on);
    await five(page);
    await hide(true);
    await lose(page);
    await page.clock.fastForward(60_000);
    await hide(false);
    await page.clock.fastForward(5000);
    assert.notEqual((await notes(page))[1], NO_PICTURE, "phones give the picture back only now");
    await page.clock.fastForward(4000);
    await until(async () => (await notes(page))[1] === NO_PICTURE, "the sentence");
    await v.close();
  });

  /** Lands, takes the connection away and walks on to five new cells, which fail. `line.up` is the connection, `line.sent` counts the requests for streets, `line.failed` the times that a cell gave up, `line.most` the street requests at once. */
  async function cutOff(only = () => true) {
    const v = await clocked();
    const { page, ctx } = v;
    const line = { up: false, sent: 0, failed: 0, asked: 0, open: 0, most: 0 };
    await five(page);
    await page.route((url) => (url.pathname.startsWith("/api/world/") || url.hostname === "elevation.nationalmap.gov") && only(url.href), async (route) => {
      if (isStreets(route.request().url())) line.sent++;
      // The older route is the last thing a cell tries.
      if (!line.up) { if (isOld(route.request().url())) line.failed++; return route.abort("internetdisconnected"); }
      if (!isStreets(route.request().url())) return route.fallback();
      line.asked++;
      line.most = Math.max(line.most, ++line.open);
      await new Promise((r) => setTimeout(r, 150));
      line.open--;
      return route.fallback();
    });
    await ctx.setOffline(true);
    await page.evaluate(() => { window.fakeJump = 5000; });
    return { ...v, line, back: async () => { line.up = true; await ctx.setOffline(false); } };
  }
  /** Every cell has failed three times, so its own next try is a minute away. The clock then stands, and in one second of it nothing is sent. */
  async function givenUp({ page, line }) {
    await passes(page, () => line.failed === 15, "five cells to fail three times", 3000);
    await until(async () => (await notes(page))[0] === NO_LINE, "the sentence about the connection");
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 100));
    const { sent } = line;
    await page.clock.runFor(1000);
    await page.waitForTimeout(300);
    assert.equal(line.sent, sent, "no cell tries by itself in this very second");
  }
  /** Moves the clock on in small steps until `ok`: the page has things to do between its waits. */
  const passes = async (page, ok, what, stepMs = 1000) => until(async () => { if (await ok()) return true; await page.clock.fastForward(stepMs); return false; }, what, 30_000);

  test("no connection is told, and once it is back the cells that failed are asked for within a second, two at a time", async () => {
    const v = await cutOff();
    const { page, line } = v;
    await givenUp(v);
    await v.back();
    await page.waitForFunction(() => navigator.onLine);
    await page.clock.runFor(1000);
    await until(() => line.asked > 0, "the cells to be asked for again, with the clock standing at one second", 4000);
    assert.equal((await notes(page))[0], "", "the connection is back, so nobody says otherwise");
    await page.clock.resume();
    await five(page);
    assert.equal(line.most, 2, "as many street requests at once as ever, and no more");
    assert.equal((await notes(page))[0], "");
    await v.close();
  });
  test("no connection: the button asks at once, also where the browser does not notice that the line is back", async () => {
    const v = await cutOff();
    const { page, line } = v;
    await givenUp(v);
    line.up = true;
    await page.locator("#notice").getByRole("button", { name: "Try now" }).click();
    await page.clock.runFor(1000);
    await until(() => line.asked > 0, "the cells to be asked for again", 4000);
    assert.equal((await notes(page))[0], "");
    await v.close();
  });
  test("no connection is also the reason when only the ground heights are still missing", async () => {
    const v = await cutOff((url) => !isStreets(url));
    await passes(v.page, async () => (await notes(v.page))[0] !== "", "a sentence");
    assert.equal((await notes(v.page))[0], NO_LINE);
    await v.close();
  });
  test("a cell whose service asked for a wait still waits when the connection comes back, and other trouble is not called no connection", async () => {
    let trouble = false;
    const v = await clocked({ answer: (url) => (!trouble ? null : isStreets(url.href) ? { status: 502, body: "{}" } : isOld(url.href) ? waiting(100) : null) });
    const { page, seen } = v;
    await five(page);
    trouble = true;
    await page.evaluate(() => { window.fakeJump = 5000; });
    const asked = () => seen.filter((u) => isStreets(u)).length;
    await passes(page, () => asked() === 5 + 5 * 3, "three tries for each of the five new cells");
    await until(async () => (await notes(page))[0] === "Part of the city ahead did not load. Trying again.", "the sentence");
    const before = asked();
    await v.ctx.setOffline(true);
    await v.ctx.setOffline(false);
    await page.waitForFunction(() => navigator.onLine);
    await page.clock.runFor(5000);
    await page.waitForTimeout(300);
    assert.equal(asked(), before, "asked before the time the service named");
    trouble = false;
    await page.clock.fastForward(100_000);
    await five(page);
    await v.close();
  });

  test("Try again is off while the source asked for a wait, counts it down, and then works", async () => {
    let up = false;
    const v = await clocked({ wait: false, answer: (url) => (isStreets(url.href) && !up ? waiting(300) : null) });
    const { page } = v;
    const retry = page.locator("#retry");
    await retry.waitFor({ state: "visible" });
    assert.equal(await message(page), "The streets here did not load. The public map services are resting.");
    assert.ok(await retry.isDisabled(), "a press would send nothing");
    assert.match(await retry.textContent(), /^Try again in (5:00|4:5\d)$/);
    // Off must look off: the button beside it is not amber either.
    const colour = (q) => page.evaluate((s) => getComputedStyle(document.querySelector(s)).backgroundColor, q);
    assert.equal(await colour("#retry"), await colour("#arrival [data-back]"));
    await page.clock.fastForward(240_000);
    await until(async () => /^Try again in (1:00|0:\d\d)$/.test(await retry.textContent()), "the time to be counted down");
    assert.ok(await retry.isDisabled());
    await page.clock.fastForward(62_000);
    await until(() => retry.isEnabled(), "the button to work");
    assert.equal(await retry.textContent(), "Try again");
    assert.equal(await page.locator("#live").textContent(), "You can try again now.");
    up = true;
    await retry.click();
    await page.waitForFunction(() => window.page.stats().arrived, null, { timeout: 15_000 });
    await v.close();
  });
  test("a wait for the heights leaves flat ground open, and an engine that stops meanwhile can be tried again at once", async () => {
    const v = await clocked({ wait: false, answer: (url) => (url.pathname === "/api/world/terrain" ? waiting(300) : null) });
    const { page } = v;
    await passes(page, () => page.locator("#flat").isVisible(), "the choice of flat ground");
    assert.ok(await page.locator("#retry").isDisabled());
    assert.match(await page.locator("#retry").textContent(), /^Try again in \d:\d\d$/);
    assert.ok(await page.locator("#flat").isEnabled());
    await page.evaluate(() => { window.fakeTrap = true; });
    await until(async () => (await message(page)) === "The city engine stopped.", "the engine to stop");
    await page.clock.fastForward(3000);
    assert.ok(await page.locator("#retry").isEnabled());
    assert.equal(await page.locator("#retry").textContent(), "Try again");
    await v.close();
  });

  /** The page as it is served, with the real engine file unless `engine` answers for it, in this browser or another. */
  async function bare(from, engine = null) {
    const page = await from.newPage();
    await page.route(/\/api\/|microsoft\.com|nationalmap\.gov/, (route) => route.fulfill({ status: 400, body: "{}" }));
    if (engine) await page.route(/\.wasm/, engine);
    await page.goto(`${origin}/drop/index.html?lat=30.2672&lon=-97.7431`);
    return page;
  }
  test("a browser without the vector instructions is told that it is too old, and not to try again", async () => {
    const old = await launch(["--proxy-server=http://127.0.0.1:9", "--js-flags=--no-enable-sse4-1"]);
    try {
      const page = await bare(old);
      await until(async () => (await message(page)) !== "", "a sentence");
      assert.match(await page.evaluate(() => fetch("./drop.wasm").then((r) => r.arrayBuffer()).then((b) => WebAssembly.compile(b)).then(() => "read", (e) => e.name)), /CompileError/, "this Chrome still reads the engine: the switch that takes its vectors away has a new name");
      assert.equal(await message(page), TOO_OLD);
      assert.ok(!(await page.locator("#retry").isVisible()), "it could never help");
      assert.ok(await page.locator("#arrival [data-back]").isVisible());
    } finally { await old.close(); }
  });
  test("an engine file that did not arrive whole, or not at all, keeps its sentence and its Try again", async () => {
    for (const engine of [(route) => route.abort(), (route) => route.fulfill({ status: 200, contentType: "application/wasm", body: Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 1, 0x60]) })]) {
      const page = await bare(browser, engine);
      await page.locator("#retry").waitFor({ state: "visible" });
      assert.equal(await message(page), NOT_LOADED);
      assert.equal(await page.locator("#retry").textContent(), "Try again");
      await page.close();
    }
  });
  test("a shader that the driver refuses is told in a plain sentence, and its details go to the console alone", async () => {
    const v = await visit({ wait: false, realLook: true, before: () => {
      const give = WebGL2RenderingContext.prototype.shaderSource;
      WebGL2RenderingContext.prototype.shaderSource = function (shader, text) { give.call(this, shader, text.replace("void main", "wrongword main")); };
    } });
    const { page } = v;
    await page.locator("#retry").waitFor({ state: "visible" });
    assert.equal(await message(page), NOT_DRAWN);
    assert.doesNotMatch(await page.locator("body").innerText(), /wrongword|ERROR:/);
    assert.ok(v.trouble.some((t) => /wrongword/.test(t)), `the console says why: ${v.trouble}`);
    await reloads(page, page.locator("#retry"));
    await v.close();
  });
  test("a cell that the engine refuses is told, the rest of the city goes on, and the words go once it stands", async () => {
    const v = await clocked();
    const { page } = v;
    await five(page);
    await page.evaluate(() => { window.log.fail = 1; window.fakeJump = 5000; });
    await until(async () => (await notes(page))[0] === NOT_BUILT, "the sentence");
    await page.waitForFunction(() => window.page.stats().cells === 4);
    assert.ok(v.trouble.length === 1 && /bad cell/.test(v.trouble[0]), "the engine's own words are for the console");
    await passes(page, () => page.evaluate(() => window.page.stats().cells === 5), "the refused cell to be tried again");
    await until(async () => (await notes(page))[0] === "", "the words to go");
    await v.close();
  });

  test("the graphics card's copy of a cell is the only one, and after a loss the cells are made again from the engine", async () => {
    const v = await visit({ realLook: true, search: "?lat=51.5&lon=-0.1", before: () => {
      // A cell has 108 bytes of vertices here, and its indices follow them. Held weakly, so that only the page can keep them.
      window.sent = [];
      let cell = false;
      const give = WebGL2RenderingContext.prototype.bufferData;
      WebGL2RenderingContext.prototype.bufferData = function (...a) { const first = a[1]?.byteLength === 108; if (first || cell) window.sent.push([a[1].byteLength, new WeakRef(a[1])]); cell = first; return give.apply(this, a); };
    } });
    const { page } = v;
    const cdp = await v.ctx.newCDPSession(page);
    const held = async () => { await cdp.send("HeapProfiler.collectGarbage"); return page.evaluate(() => window.sent.reduce((sum, [bytes, at]) => sum + (at.deref() ? bytes : 0), 0)); };
    const stats = () => page.evaluate(() => { const { bufferBytes, keptBytes, cells } = window.page.stats(); return { bufferBytes, keptBytes, cells }; });
    const cells = () => page.evaluate(() => window.sent.filter(([bytes]) => bytes === 108).length);
    await five(page);
    assert.equal(await cells(), 5);
    let left = -1;
    await until(async () => (left = await held()) === 0, "the copies to be given back").catch(() => assert.fail(`${left} bytes of cells are held a second time`));
    const before = await stats();
    assert.equal(before.keptBytes, 0, "the renderer counts none either");
    const added = await page.evaluate(() => window.log.added.length);
    await lose(page);
    await until(async () => /Bringing it back/.test((await notes(page))[0]), "the message about the lost picture");
    await giveBack(page);
    await page.waitForFunction((n) => window.log.added.length === n + 5, added);
    await goesOn(page);
    assert.deepEqual(await stats(), before, "the same cells, counted by the new renderer");
    assert.equal(await cells(), 10);
    await until(async () => (await held()) === 0, "the new copies to be given back too");
    assert.ok(await page.evaluate(() => window.page.stats().drawCalls) > 0);
    assert.deepEqual(v.trouble, []);
    await v.close();
  });
  test("the renderer by itself: with keep off it names the cells to add again, and as before it brings them back alone", async () => {
    const page = await browser.newPage();
    await page.goto(`${origin}/drop/sources.txt`);
    const said = await page.evaluate(async () => {
      const { createLook } = await import("/drop/look.js");
      const said = [];
      for (const keep of [false, undefined]) {
        const gl = document.createElement("canvas").getContext("webgl2");
        const ext = gl.getExtension("WEBGL_lose_context");
        const heard = (name) => new Promise((ok) => gl.canvas.addEventListener(name, () => setTimeout(ok), { once: true }));
        let back = null;
        const look = createLook(gl, { quality: "low", keep, onRestored: (keys) => { back = keys; } });
        const vertices = new Uint8Array(108);
        new Float32Array(vertices.buffer).set([0, 0, 0], 0);
        new Float32Array(vertices.buffer).set([9, 0, 0], 9);
        new Float32Array(vertices.buffer).set([0, 9, 0], 18);
        const mesh = { vertices, indices: new Uint32Array([0, 1, 2]), box: [0, 0, 9, 9] };
        const none = look.stats().bufferBytes;
        look.addCell("a", mesh);
        const [one, kept] = [look.stats().bufferBytes - none, look.stats().keptBytes];
        const lost = heard("webglcontextlost");
        ext.loseContext();
        await lost;
        // Added while the picture is away: nothing has gone to the card, so this one is still held.
        look.addCell("b", mesh);
        const here = heard("webglcontextrestored");
        ext.restoreContext();
        await here;
        said.push({ one, kept, back, after: (look.stats().bufferBytes - none) / one, keptAfter: look.stats().keptBytes, error: gl.getError() });
        look.dispose();
      }
      return said;
    });
    assert.deepEqual(said, [
      { one: 120, kept: 0, back: ["a", "b"], after: 1, keptAfter: 0, error: 0 },
      { one: 120, kept: 120, back: ["a", "b"], after: 2, keptAfter: 240, error: 0 },
    ]);
    await page.close();
  });
};
