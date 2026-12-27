// The dead ends: a picture that is gone, a connection that is gone, a source that asked us to wait, an old browser, a block that cannot be built.
// Each is told in a plain sentence, with a button that does something where a button can help.
import assert from "node:assert/strict";
import { launch } from "../browser.mjs";

const NO_PICTURE = "The picture stopped and did not come back. Reload the page.";
const NO_LINE = "There is no connection. The city goes on when it is back.";
const AHEAD = "Part of the city ahead did not load. Trying again.";
const NO_HEIGHTS = "Some ground heights are not answering, so part of the city is missing. Trying again.";
const NO_MAP = "There is no map of part of the area ahead.";
const NOT_BUILT = "Part of the city ahead could not be built. Trying again.";
const NOT_BUILT_HERE = "This part of the city could not be built. Trying again.";
const NOT_DRAWN = "The city could not be drawn here. Try again, or open the page in another browser.";
const CANNOT_RUN = "This browser cannot run the city. Update it, or open this page in another browser.";
const NOT_LOADED = "The city engine did not load. Check the connection and try again.";

export default ({ test, browser, origin, visit, until, isStreets, isTiles, isOld }) => {
  /** A visit whose clock runs by itself and can be moved on: the waits of the page are long. */
  async function clocked(options = {}) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, ...options.context });
    await ctx.clock.install();
    const v = await visit({ ...options, share: ctx });
    const open = new Map();
    away.set(v.page, open);
    v.page.on("request", (r) => open.set(r, Date.now()));
    for (const over of ["requestfinished", "requestfailed"]) v.page.on(over, (r) => open.delete(r));
    return v;
  }
  /** Until the page has dealt with what has reached it, and begun the wait that follows from it: a few turns of its own, however long they take there. */
  const heard = (page) => page.evaluate(() => new Promise((done) => {
    const { port1, port2 } = new MessageChannel();
    let turns = 0;
    port1.onmessage = () => { if (++turns < 5) port2.postMessage(0); else { port1.close(); done(); } };
    port2.postMessage(0);
  }));
  /** For each clocked page the requests that have no answer yet, and since when. */
  const away = new WeakMap();
  /** Requests that a test never answers. */
  const silent = new WeakSet();
  const five = (page) => page.waitForFunction(() => window.page.stats().cells === 5);
  /** Takes the picture away, and is back when the page has heard of it. The browser tells it a moment later: whoever moves the clock on in between moves it before the page's 8 seconds begin. */
  const lose = (page) => page.evaluate(() => new Promise((told) => {
    const view = document.querySelector("#view");
    window.ext ??= view.getContext("webgl2").getExtension("WEBGL_lose_context");
    window.log.cells.clear();
    view.addEventListener("webglcontextlost", () => told(), { once: true });
    window.ext.loseContext();
  }));
  const giveBack = (page) => page.evaluate(() => window.ext.restoreContext());
  const message = (page) => page.locator("#arrival-message").textContent();
  /** The words on the notice and the hint, "" for the one that is not up. */
  const notes = (page) => page.evaluate(() => ["notice", "hint"].map((id) => { const e = document.getElementById(id); return e.hidden || e.classList.contains("gone") ? "" : e.firstElementChild.textContent; }));
  /** The button that belongs to the sentence about the connection, and to no other. */
  const tryNow = (page) => page.locator("#notice").getByRole("button", { name: "Try now" });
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
  test("a picture that stays away on a small phone: an open panel makes way for the Reload", async () => {
    const v = await clocked({ context: { viewport: { width: 320, height: 568 }, hasTouch: true, isMobile: true } });
    const { page } = v;
    await five(page);
    for (const panel of ["time", "info", "help"]) {
      await page.locator(`#${panel}-button`).click();
      await page.locator(`#${panel}`).waitFor({ state: "visible" });
      await lose(page);
      await page.clock.fastForward(9000);
      await until(async () => (await notes(page))[1] === NO_PICTURE, "the sentence");
      assert.ok(await page.locator(`#${panel}`).isHidden(), `${panel} still lies over it`);
      assert.ok(await page.locator("#hint-do").evaluate((b) => { const r = b.getBoundingClientRect(); return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === b; }), "a finger reaches Reload");
      assert.equal(await page.evaluate(() => document.activeElement.id), "view", "the keys move the visitor again");
      await giveBack(page);
      await until(async () => (await notes(page))[1] === "", "the picture to be back");
    }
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
  test("a picture that comes back after 10 seconds on the start card: the card says what became of it meanwhile, and its Try again lands", async () => {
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
    await giveBack(page);
    await until(async () => /^The streets here did not load\./.test(await message(page)), "the card to say what failed");
    assert.equal(await page.locator("#live").textContent(), "The picture is back.");
    await ticks(page, 12);
    assert.equal(asked, 2, "a source in trouble is asked again when the visitor says so, not because the picture went");
    up = true;
    await page.getByRole("button", { name: "Try again" }).click();
    await page.waitForFunction(() => window.page.stats().arrived, null, { timeout: 15_000 });
    assert.equal(await message(page), "");
    assert.equal(await page.locator("#step-streets").getAttribute("data-state"), "done");
    await v.close();
  });
  test("a start card that had failed before the picture went is put back as it was, and nothing is asked for by itself", async () => {
    const card = (page) => page.evaluate(() => [document.querySelector("#arrival-message"), ...document.querySelectorAll("#arrival-buttons > :not([hidden])")].map((e) => e.textContent));
    for (const [name, answer, flat] of [
      ["streets that refuse", (url) => (isStreets(url.href) || isOld(url.href) ? { status: 500, body: "{}" } : null), false],
      ["heights that refuse", (url) => (url.pathname === "/api/world/terrain" || isTiles(url.href) ? { status: 500, body: "{}" } : null), true],
      ["streets that rest", (url) => (isStreets(url.href) ? waiting(300) : null), false],
    ]) {
      const v = await clocked({ wait: false, answer });
      const { page, seen } = v;
      await passes(page, () => page.locator("#retry").isVisible(), "the card to fail");
      const asked = () => seen.filter((u) => answer(new URL(u, page.url()))).length;
      const [before, sent] = [await card(page), asked()];
      assert.equal(before.length, flat ? 4 : 3);
      for (let i = 0; i < 3; i++) {
        await lose(page);
        await until(async () => /Bringing it back/.test((await notes(page))[0]), "the loss to be noticed");
        await page.clock.fastForward(10_000);
        await until(async () => (await message(page)) === NO_PICTURE, "the sentence");
        await giveBack(page);
        await until(async () => (await message(page)) === before[0], `${name}: the card as it was`);
        await ticks(page, 12);
      }
      assert.equal(asked(), sent, `${name}: asked again by itself`);
      const after = await card(page);
      if (name === "streets that rest") {
        // Three times ten seconds without a picture: the wait went on meanwhile.
        const left = /^Try again in (\d):(\d\d)$/.exec(after[1]);
        assert.ok(left && left[1] * 60 + Number(left[2]) <= 270, `the time that is really left, not "${after[1]}"`);
        assert.ok(await page.locator("#retry").isDisabled());
      } else assert.deepEqual(after, before);
      await v.close();
    }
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
    await giveBack(page);
    await until(async () => (await notes(page))[1] === "", "the picture to be back");
    // Seen when it was lost, hidden and shown again within the 8 seconds: those from before count no more.
    await lose(page);
    await until(async () => /Bringing it back/.test((await notes(page))[0]), "the message about the lost picture");
    await page.clock.fastForward(4000);
    await hide(true);
    await hide(false);
    await page.clock.fastForward(5000);
    await page.waitForTimeout(100);
    assert.notEqual((await notes(page))[1], NO_PICTURE, "nine seconds after the loss, five after the page was shown");
    await page.clock.fastForward(4000);
    await until(async () => (await notes(page))[1] === NO_PICTURE, "the sentence");
    await v.close();
  });

  /** Lands, takes the connection away and walks on to five new cells, which fail. `line.up` is the connection, `line.sick` a street service that only answers with errors, `line.silent` services that never answer. `line.sent` counts the requests for streets, `line.asked` those that got through, `line.failed` the times that a cell gave up, `line.most` the street requests at once. `underWay`: the first requests have had the connection for so many seconds, without an answer, when it goes. `late`: the browser's flag changes and the requests break a moment before the page hears "offline". */
  async function cutOff(only = () => true, underWay = 0, late = false) {
    const v = await clocked();
    const { page, ctx } = v;
    const line = { up: false, sick: false, silent: false, lateMs: 0, ranOn: null, sent: 0, failed: 0, asked: 0, open: 0, most: 0 };
    const unanswered = new Set();
    await five(page);
    await page.route((url) => (url.pathname.startsWith("/api/world/") || url.hostname === "elevation.nationalmap.gov") && only(url.href), async (route) => {
      const others = line.failed;
      if (isStreets(route.request().url())) line.sent++;
      // The older route is the last thing a cell tries, and it never has an answer here.
      if (isOld(route.request().url())) line.failed++;
      if (!line.up) {
        // One answer that takes its time, in a round that is nearly over: the others' waits must not run on meanwhile.
        if (line.lateMs && others === 14) {
          const [ms, clock] = [line.lateMs, () => page.evaluate(() => Date.now())];
          line.lateMs = 0;
          const from = await clock();
          await new Promise((r) => setTimeout(r, ms));
          line.ranOn = await clock() - from;
        }
        return route.abort("internetdisconnected");
      }
      if (isStreets(route.request().url())) line.asked++;
      if (line.silent) { silent.add(route.request()); return unanswered.add(route); }
      if (!isStreets(route.request().url())) return route.fallback();
      if (line.sick) return route.fulfill({ status: 500, body: "{}" });
      line.most = Math.max(line.most, ++line.open);
      await new Promise((r) => setTimeout(r, 150));
      line.open--;
      return route.fallback();
    });
    const turn = async (up) => {
      line.up = up;
      const breaks = () => Promise.all([...unanswered].map((route) => { unanswered.delete(route); return route.abort("internetdisconnected").catch(() => {}); }));
      if (late) {
        await page.evaluate((on) => Object.defineProperty(navigator, "onLine", { value: on, configurable: true }), up);
        if (!up) { await breaks(); await page.waitForTimeout(60); }
        if (up || late !== "never") await page.evaluate((on) => { dispatchEvent(new Event(on ? "online" : "offline")); }, up);
        return;
      }
      await ctx.setOffline(!up);
      await page.waitForFunction((on) => navigator.onLine === on, up);
      if (!up) breaks();
    };
    if (!underWay) await turn(false);
    await page.evaluate(() => { window.fakeJump = 5000; });
    if (underWay) {
      Object.assign(line, { up: true, silent: true });
      await ticks(page, underWay);
      await turn(false);
      Object.assign(line, { silent: false, asked: 0 });
    }
    return { ...v, line, turn };
  }
  /** Stops the clock. Two seconds ahead: a slow machine needs a while between reading the clock and stopping it. */
  const stand = async (page) => page.clock.pauseAt(await page.evaluate(() => Date.now() + 2000));
  /** Stops the clock and lets one second of it pass. */
  const standing = async (page) => { await stand(page); await page.clock.runFor(1000); await page.waitForTimeout(300); };
  /**
   * Every cell has failed three times, so its own next try is a minute away; after four times it is two minutes, after five four. The clock then stands, and in one second of it nothing is sent.
   * It stands before that, too, and only goes on in steps: the first cell's minute is running while the last one still fails, and a slow computer took most of it.
   */
  async function givenUp({ page, line }, times = 3) {
    await stand(page);
    await passes(page, () => line.failed > 5 * (times - 1), "the last round to begin", 3000);
    await passes(page, () => line.failed === 5 * times, "five cells to fail so often");
    await until(async () => (await notes(page))[0] === NO_LINE, "the sentence about the connection");
    const { sent } = line;
    await standing(page);
    assert.equal(line.sent, sent, "no cell tries by itself in this very second");
  }
  /**
   * Moves the clock on in small steps until `ok`: the page has things to do between its waits. It stands while an answer is
   * on its way, for up to 15 seconds, or one cell's own minute is over before the last one has failed. A request that is never
   * answered holds it up for no more than one second.
   */
  const passes = async (page, ok, what, stepMs = 1000) => until(async () => {
    while ([...away.get(page) ?? []].some(([request, since]) => Date.now() - since < (silent.has(request) ? 1000 : 15_000))) await page.waitForTimeout(5);
    if (await ok()) return true;
    await heard(page);
    await page.clock.fastForward(stepMs);
    return false;
  }, what, 30_000);

  test("no connection is told, and once it is back the cells that failed are asked for within a second, two at a time", async () => {
    const v = await cutOff();
    const { page, line } = v;
    await givenUp(v);
    await v.turn(true);
    await page.clock.runFor(1000);
    await until(() => line.asked > 0, "the cells to be asked for again, with the clock standing at one second", 4000);
    assert.equal((await notes(page))[0], AHEAD, "the connection is back, the city is not yet");
    assert.ok(!(await tryNow(page).isVisible()));
    await page.clock.resume();
    await five(page);
    assert.equal(line.most, 2, "as many street requests at once as ever, and no more");
    await until(async () => (await notes(page))[0] === "", "the words to go once every cell is there");
    await v.close();
  });
  test("no connection: the button asks at once, also where the browser does not notice that the line is back", async () => {
    const v = await cutOff();
    const { page, line } = v;
    await givenUp(v);
    line.up = true;
    await tryNow(page).click();
    await page.clock.runFor(1000);
    await until(() => line.asked > 0, "the cells to be asked for again", 4000);
    assert.equal((await notes(page))[0], AHEAD, "somebody pressed, and the page says that it tries");
    await v.close();
  });
  test("a connection that was back for a moment: the cells are asked for again the next time too", async () => {
    const v = await cutOff();
    const { page, line } = v;
    await givenUp(v, 4);
    await v.turn(true);
    await v.turn(false);
    await page.clock.resume();
    await passes(page, () => line.failed === 25, "each cell to fail once more, long before its own next try");
    assert.equal(line.asked, 0);
    await until(async () => (await notes(page))[0] === NO_LINE, "the sentence about the connection");
    await standing(page);
    await v.turn(true);
    await page.clock.runFor(1000);
    await until(() => line.asked > 0, "the cells to be asked for again", 4000);
    await v.close();
  });
  /** The connection is there for some seconds of the page's clock, then not. */
  const visitOfLine = async ({ page, turn }, on, off) => { await turn(true); await ticks(page, on); await turn(false); await ticks(page, off); };
  const ticks = async (page, seconds) => { for (let s = 0; s < seconds; s++) { await page.clock.fastForward(1000); await page.waitForTimeout(25); } };
  test("a connection that was back for three seconds, with a request under way: at the next return all cells are there soon", async () => {
    // What was under way at the first loss is no hurried try, however long it had the connection.
    const v = await cutOff(undefined, 8);
    const { page, line } = v;
    await givenUp(v, 4);
    await page.clock.resume();
    // Slower than three seconds, as an ordinary answer can be.
    line.silent = true;
    await visitOfLine(v, 3, 20);
    assert.ok(line.asked > 0, "a request got through");
    line.silent = false;
    await v.turn(true);
    const then = await page.evaluate(() => Date.now());
    await passes(page, () => page.evaluate(() => window.page.stats().cells === 5), "all cells");
    const took = (await page.evaluate(() => Date.now()) - then) / 1000;
    assert.ok(took < 45, `${took} seconds, and at the cells' own pace it would be a minute and a half`);
    await v.close();
  });
  const staysSilent = (late) => async () => {
    // One try for each of the five cells, and a second one when the first had the connection for a moment only. A few may ask once more after the tunnel that cut them.
    for (const [on, off, most] of [[3, 9, 10 + 4], [7, 9, 5 + 4]]) {
      const v = await cutOff(undefined, 0, late);
      const { page, line } = v;
      // From here the clock is moved by hand alone: the cells' own next tries, four minutes after the fifth, stay out of the count.
      await givenUp(v, 5);
      line.silent = true;
      await v.turn(true);
      await ticks(page, on);
      assert.equal((await notes(page))[0], AHEAD, "nothing has come yet, and the page says so");
      await v.turn(false);
      await ticks(page, off);
      for (let i = 0; i < 5; i++) await visitOfLine(v, on, off);
      const { asked } = line;
      assert.ok(asked > 0 && asked <= most, `${on} s with a connection and ${off} s without: ${asked} requests for the streets of five cells`);
      for (let i = 0; i < 4; i++) await visitOfLine(v, on, off);
      assert.equal(line.asked, asked, `${on} s with a connection and ${off} s without: hurried without an end`);
      await v.close();
    }
  };
  test("a connection that comes and goes does not hurry a service that stays silent again and again, and the page says what is missing", staysSilent(false));
  test("nor when its requests break a moment before the page hears that the connection is gone", staysSilent(true));
  test("nor when the page never hears that the connection is gone", staysSilent("never"));
  test("the sentence about the connection, once closed, comes back with its button at the next loss", async () => {
    const v = await cutOff();
    const { page, line } = v;
    line.lateMs = 2000;
    await givenUp(v);
    assert.equal(line.ranOn, 0, "the clock stood while an answer was on its way");
    await page.locator("#notice-close").click();
    assert.equal((await notes(page))[0], "");
    await page.clock.resume();
    await passes(page, () => line.failed === 20, "the cells to fail once more", 3000);
    await page.waitForTimeout(200);
    assert.equal((await notes(page))[0], "", "closed is closed while this loss lasts");
    line.silent = true;
    await v.turn(true);
    await ticks(page, 2);
    await v.turn(false);
    await passes(page, async () => (await notes(page))[0] === NO_LINE, "the sentence at the second loss");
    assert.ok(await tryNow(page).isVisible());
    await v.close();
  });
  test("a connection that comes and goes brings a service in trouble one round for each cell, and no second one", async () => {
    const v = await cutOff();
    const { page, line } = v;
    await givenUp(v, 4);
    line.sick = true;
    await v.turn(true);
    await page.clock.resume();
    await passes(page, () => line.failed === 25, "one round for each cell");
    assert.equal(line.asked, 5 * 3, "three tries for each");
    await until(async () => (await notes(page))[0] === AHEAD, "the sentence about the service");
    assert.ok(!(await tryNow(page).isVisible()));
    await v.turn(false);
    const clock = () => page.evaluate(() => Date.now());
    const then = await clock();
    await passes(page, () => line.failed === 30, "the next tries of the cells, without a connection", 3000);
    assert.ok(await clock() - then < 200_000, "two minutes after the fourth, as if there had been no round between: the fifth would have put them off for four");
    await until(async () => (await notes(page))[0] === NO_LINE, "the sentence about the connection");
    // A person may still ask, and the button does something.
    const { sent } = line;
    await tryNow(page).click();
    await until(() => line.sent > sent, "the button to ask");
    await passes(page, () => line.failed === 35, "the cells to fail again");
    await until(async () => (await notes(page))[0] === NO_LINE, "the sentence about the connection");
    await standing(page);
    await v.turn(true);
    await page.clock.runFor(1000);
    await page.waitForTimeout(300);
    assert.equal(line.asked, 5 * 3, "the service would be asked at every tunnel");
    assert.equal((await notes(page))[0], AHEAD, "the connection is back, the city is not");
    await v.close();
  });
  test("a cell that a service had refused before the connection went again has had its round", async () => {
    const v = await cutOff();
    const { page, line } = v;
    await givenUp(v, 5);
    line.sick = true;
    const got = [];
    page.on("request", (r) => { if (line.up && isStreets(r.url())) got.push(r.url()); });
    await v.turn(true);
    await page.clock.resume();
    // Two cells at a time: a second try of both means that both have had an answer.
    await passes(page, () => line.asked >= 4, "two tries of two cells", 500);
    await v.turn(false);
    const first = new Set(got.splice(0));
    assert.equal(first.size, 2);
    await passes(page, () => line.failed === 30, "all five to fail once more");
    await standing(page);
    await v.turn(true);
    await page.clock.resume();
    await passes(page, () => line.failed === 33, "a round for the three that never got through");
    assert.deepEqual([new Set(got).size, got.filter((url) => first.has(url)).length], [3, 0]);
    await v.close();
  });
  test("requests that are refused while the connection is there are not called no connection, and no news of a connection hurries them", async () => {
    // When the page asked for which address, by its own clock.
    const v = await clocked({ before: () => { window.asked = []; const real = window.fetch; window.fetch = (url, ...rest) => { window.asked.push([String(url?.url ?? url), performance.now()]); return real(url, ...rest); }; } });
    const { page } = v;
    const got = { failed: 0 };
    await five(page);
    const from = await page.evaluate(() => window.asked.length);
    await page.route((url) => isStreets(url.href) || isOld(url.href), (route) => { if (isOld(route.request().url())) got.failed++; return route.abort("connectionrefused"); });
    await page.evaluate(() => { window.fakeJump = 5000; });
    await passes(page, () => got.failed === 15, "five cells to fail three times", 3000);
    assert.ok(await page.evaluate(() => navigator.onLine));
    await until(async () => (await notes(page))[0] === AHEAD, "the sentence, and not the one about the connection");
    assert.ok(!(await tryNow(page).isVisible()), "a button here would send people to a server in trouble");
    await standing(page);
    const news = await page.evaluate(() => { window.dispatchEvent(new Event("online")); return window.asked.length; });
    await page.clock.runFor(1000);
    await page.waitForTimeout(300);
    // On a busy machine one block may be further than the others, and its own time may come in this very second.
    const asked = await page.evaluate(() => window.asked);
    const early = asked.slice(news).filter(([url, at], i) => {
      if (!isStreets(url)) return false;
      const before = asked.slice(from, news + i).filter(([u]) => u === url);
      // Three requests make one try. A block waits for a quarter of a minute after its first, and twice as long after each that follows.
      return before.length > 0 && before.length % 3 === 0 && at - before.at(-1)[1] < 15_000 * 2 ** (before.length / 3 - 1);
    });
    assert.deepEqual(early, [], "asked before their own time");
    await v.close();
  });
  /** Walks on to five new cells, two of which get `answer` for each request that `counts` picks. For a minute and a half the browser says every ten seconds that it is online. Gives back the number of such requests for cells in trouble, of which one round for all of them has `each`. */
  async function flickers({ answer = null, engine = false, words, each, counts = isStreets }) {
    let trouble = false;
    const sick = new Set();
    const v = await clocked({ answer: (url) => {
      if (!trouble || !answer || !counts(url.pathname + url.search)) return null;
      if (sick.size < 2) sick.add(url.pathname + url.search);
      return sick.has(url.pathname + url.search) ? answer : null;
    } });
    const { page, seen } = v;
    await five(page);
    trouble = true;
    // The engine's word stands, whatever the connection is like at that moment.
    if (engine) await page.evaluate(() => { window.log.fail = 1e9; Object.defineProperty(navigator, "onLine", { value: false }); });
    const before = seen.length;
    const asked = () => seen.slice(before).filter((u) => (engine ? counts(u) : sick.has(u))).length;
    await page.evaluate(() => { window.fakeJump = 5000; });
    for (let s = 0; s < 90; s += 2) {
      if (s % 10 === 0) await page.evaluate(() => { window.dispatchEvent(new Event("online")); });
      await page.clock.fastForward(2000);
      await page.waitForTimeout(25);
    }
    await passes(page, async () => asked() >= each && (await notes(page))[0] === words, "the cells to fail, and the sentence");
    assert.ok(!(await tryNow(page).isVisible()), "Try now is for a lost connection alone");
    await v.close();
    return asked();
  }
  /** At its own pace a cell has three rounds in a minute and a half at the most: after 0, 15 and 45 seconds. */
  const ownPace = async (trouble) => { const asked = await flickers(trouble); assert.ok(asked <= 3 * trouble.each, `${asked} requests, and at the page's own pace no more than ${3 * trouble.each}`); };
  test("streets that a service refuses are not asked for more often because the browser says again and again that it is online", async () => {
    await ownPace({ answer: { status: 500, body: "{}" }, words: AHEAD, each: 2 * 3 });
    await ownPace({ answer: { status: 502, headers: { "retry-after": "8" }, body: "{}" }, words: AHEAD, each: 2 * 3 });
  });
  test("nor are heights that do not answer", async () => {
    await ownPace({ answer: { status: 502, body: "{}" }, words: NO_HEIGHTS, each: 2 * 2, counts: (u) => u.startsWith("/api/world/terrain") });
  });
  test("nor a cell that the engine refuses, and a place without a map is never asked for again", async () => {
    // All five new cells fail, and one of them is underfoot.
    await ownPace({ engine: true, words: NOT_BUILT_HERE, each: 5 });
    assert.equal(await flickers({ answer: { status: 400, body: "{}" }, words: NO_MAP, each: 2 }), 2);
  });
  test("no connection is also the reason when only the ground heights are still missing", async () => {
    const v = await cutOff((url) => !isStreets(url));
    await passes(v.page, async () => (await notes(v.page))[0] !== "", "a sentence");
    assert.equal((await notes(v.page))[0], NO_LINE);
    await v.close();
  });
  /** Five new cells fail with a wait that a service named; the page's own next tries would come sooner. `asked(urls)` counts the requests that a cell would send too early. */
  async function keepsWaiting(answer, asked, tries) {
    let trouble = false;
    const v = await clocked({ answer: (url) => (trouble ? answer(url) : null) });
    const { page } = v;
    const sent = [];
    page.on("request", (r) => sent.push(r.url()));
    await five(page);
    trouble = true;
    sent.length = 0;
    // The answers arrive, and the connection is gone when the cells give up.
    await page.evaluate(() => { Object.defineProperty(navigator, "onLine", { value: false, configurable: true }); window.fakeJump = 5000; });
    await passes(page, () => asked(sent) === tries, "every try of the five new cells");
    await until(async () => (await notes(page))[0] === NO_LINE, "the sentence");
    await page.waitForTimeout(300);
    const before = asked(sent);
    await tryNow(page).click();
    await page.clock.runFor(1000);
    await page.evaluate(() => { delete navigator.onLine; window.dispatchEvent(new Event("online")); });
    await page.clock.runFor(4000);
    await page.waitForTimeout(300);
    assert.equal(asked(sent), before, "asked before the time the service named");
    assert.equal((await notes(page))[0], AHEAD, "the connection is back, the city is not");
    trouble = false;
    await page.clock.fastForward(100_000);
    await five(page);
    await v.close();
  }
  test("a cell whose service asked for a wait still waits when the connection comes back, and when somebody presses", async () => {
    await keepsWaiting((url) => (isStreets(url.href) ? { status: 502, body: "{}" } : isOld(url.href) ? waiting(100) : null), (sent) => sent.filter(isStreets).length, 5 * 3);
  });
  test("so does a cell whose heights asked for a wait", async () => {
    // The site's route names the wait; USGS itself, which has no part in it, would be asked too.
    await keepsWaiting((url) => (url.pathname === "/api/world/terrain" ? waiting(100) : null), (sent) => sent.filter((u) => u.includes("nationalmap.gov")).length, 5 * 2);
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
    await retry.click();
    await until(() => retry.isDisabled(), "the service to ask for a second wait");
    assert.equal(await page.locator("#live").textContent(), "", "nobody is told to press a button that is off");
    await page.clock.fastForward(302_000);
    await until(() => retry.isEnabled(), "the button to work again");
    assert.equal(await page.locator("#live").textContent(), "You can try again now.", "said again");
    up = true;
    await retry.click();
    await page.waitForFunction(() => window.page.stats().arrived, null, { timeout: 15_000 });
    await v.close();
  });
  test("a wait for the heights leaves flat ground open, and an engine that stops meanwhile can be tried again at once", async () => {
    const v = await clocked({ wait: false, answer: (url) => (url.pathname === "/api/world/terrain" || isTiles(url.href) ? waiting(300) : null) });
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
  async function bare(from, engine = null, before = null) {
    const page = await from.newPage();
    if (before) await page.addInitScript(before);
    await page.route(/\/api\/|microsoft\.com|nationalmap\.gov/, (route) => route.fulfill({ status: 400, body: "{}" }));
    if (engine) await page.route(/\.wasm/, engine);
    await page.goto(`${origin}/drop/index.html?lat=30.2672&lon=-97.7431`);
    return page;
  }
  test("a browser that cannot run the engine is told so, and not to try again", async () => {
    const old = await launch(["--proxy-server=http://127.0.0.1:9", "--js-flags=--no-enable-sse4-1"]);
    try {
      const page = await bare(old);
      await until(async () => (await message(page)) !== "", "a sentence");
      assert.match(await page.evaluate(() => fetch("./drop.wasm").then((r) => r.arrayBuffer()).then((b) => WebAssembly.compile(b)).then(() => "read", (e) => e.name)), /CompileError/, "this Chrome still reads the engine: the switch that takes its vectors away has a new name");
      assert.equal(await message(page), CANNOT_RUN);
      assert.ok(!(await page.locator("#retry").isVisible()), "it could never help");
      assert.ok(await page.locator("#arrival [data-back]").isVisible());
    } finally { await old.close(); }
    // Switched off, as some do for safety: the browser may be new, so nobody calls it old.
    const page = await bare(browser, null, () => { delete globalThis.WebAssembly; });
    await until(async () => (await message(page)) !== "", "a sentence");
    assert.equal(await message(page), CANNOT_RUN);
    assert.ok(!(await page.locator("#retry").isVisible()));
    await page.close();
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
    // Not the cell the player stands in: that one has a sentence of its own.
    await page.evaluate(() => { window.log.fail = 1; window.fakeSpare = true; window.fakeJump = 5000; });
    await until(async () => (await notes(page))[0] === NOT_BUILT, "the sentence");
    assert.ok(!(await tryNow(page).isVisible()));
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
