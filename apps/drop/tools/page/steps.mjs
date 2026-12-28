// A block of the city is made in short pieces between the pictures, and nothing of it is seen before it is whole.
import assert from "node:assert/strict";
import { pieceMs } from "../../../map/public/drop/main.js";

export default ({ test, browser, visit, until, replies, isStreets }) => {
  const all = (page) => page.waitForFunction(() => window.page.stats().cells === 5 && window.log.cells.size === 5);
  /** Three blocks east and back again, in metres. */
  const AWAY = 3 * 0.0104 * 96_000;
  const jump = (page, metres) => page.evaluate((m) => { window.fakeJump = m; }, metres);
  const pictures = async (page, n) => { const from = await page.evaluate(() => window.page.stats().frames); await page.waitForFunction((to) => window.page.stats().frames >= to, from + n); };
  const lose = async (page) => {
    const looks = await page.evaluate(() => window.log.looks);
    await page.evaluate(() => { window.ext = document.querySelector("#view").getContext("webgl2").getExtension("WEBGL_lose_context"); window.log.cells.clear(); window.ext.loseContext(); });
    await until(async () => /Bringing it back/.test(await page.locator("#notice").innerText()), "the message about the lost picture");
    await page.evaluate(() => { window.fakeHold = window.fakeHoldLook = false; window.ext.restoreContext(); });
    await page.waitForFunction((n) => window.log.looks === n + 1, looks);
  };

  /** Its clock is the test's: what the page tries again after a quarter of a minute comes at once. */
  const clocked = async (options = {}) => {
    const ctx = options.share ?? await browser.newContext({ viewport: { width: 1280, height: 720 } });
    await ctx.clock.install();
    return visit({ ...options, share: ctx });
  };
  const passes = (page, ok, what) => until(async () => { if (await ok()) return true; await page.clock.fastForward(1000); return false; }, what, 30_000);

  /** Runs in the page: the time of every picture as the page itself is told it, and how many steps were done by then. */
  const watch = () => {
    window.turns = [];
    const turn = (now) => { requestAnimationFrame(turn); if (window.log) window.turns.push([now, window.log.stepped + window.log.pieces]); };
    requestAnimationFrame(turn);
  };
  /** From picture to picture: how long it took, and the steps that were done after it. */
  const between = async (page) => {
    const turns = await page.evaluate(() => window.turns);
    return turns.slice(1, -1).map(([now, steps], i) => ({ ms: now - turns[i][0], steps: turns[i + 2][1] - steps, before: steps - turns[i][1] }));
  };

  test("the first block is made at once, the others a little between two pictures", async () => {
    const v = await visit({ before: `window.fakeSteps = 12; window.fakeTakes = 6; window.fakeSlow = 3; (${watch})()` });
    await all(v.page);
    await pictures(v.page, 3);
    const each = await between(v.page), busy = each.filter((e) => e.steps > 0);
    // Thirteen steps in the engine and six in the renderer a block.
    assert.equal(busy[0].steps, 19, "nobody sees a picture yet: the first block in one go");
    assert.equal(busy.reduce((sum, e) => sum + e.steps, 0), 5 * 19);
    // Three milliseconds a step or more. A step may begin as long as the time of its picture is not over; one more, as the page may see a picture sooner than `watch` or later.
    for (const e of busy.slice(1)) assert.ok(e.steps <= Math.floor(pieceMs(e.ms - 3 * e.before) / 3) + 2, JSON.stringify(busy));
    // Before the landing the renderer's small maps are made in one go, afterwards in pieces too.
    const spares = await v.log(() => window.log.spares);
    assert.deepEqual([spares[0], spares.at(-1), new Set(spares).size], [Infinity, 2, 2]);
    assert.equal(await v.log(() => window.log.bad), 0);
    assert.deepEqual(v.trouble, []);
    await v.close();
  });

  /** Runs in the page: every picture takes `window.turnMs` there, and between two of them its clock moves with its own work alone. A busy machine makes no difference then. */
  const told = () => {
    const real = window.requestAnimationFrame.bind(window);
    let [seen, picture, clock] = [-1, 0, performance.now()];
    performance.now = () => (clock += 0.01);
    window.requestAnimationFrame = (f) => real((now) => {
      if (now !== seen) [seen, picture] = [now, picture ? picture + window.turnMs : clock];
      clock = Math.max(clock, picture);
      f(picture);
    });
  };

  test("the work on a block does not make its own share of the next picture larger", async () => {
    const v = await visit({ before: `window.turnMs = 80; window.fakeSteps = 120; window.fakeSlow = 1; (${told})()` });
    await all(v.page);
    const done = await v.log(() => window.log.done);
    const steps = done.slice(1).map((n, i) => n - done[i]);
    // The first block is made in one go. A step takes a millisecond, so a picture's steps are its milliseconds too.
    const later = steps.slice(steps.findIndex((n) => n > 100) + 1);
    assert.ok(later.filter((n) => n >= 15).length > 10, `pictures with a full share: ${later}`);
    later.forEach((n, i) => { const before = later[i - 1] ?? 0; assert.ok(n <= Math.ceil(pieceMs(80 - before)), `${n} steps after ${before}: ${later}`); });
    assert.deepEqual(v.trouble, []);
    await v.close();
  });

  test("who draws slowly gets more of a block with each picture", async () => {
    const v = await visit({ before: `window.fakeSteps = 30; window.fakeSlow = 3; window.fakeDraw = 60; (${watch})()` });
    const { page } = v;
    await all(page);
    const busy = (await between(page)).filter((e) => e.steps > 0).slice(1);
    assert.ok(Math.max(...busy.map((e) => e.steps)) >= 4, `15 ms at 3 ms a step: ${busy.map((e) => e.steps)}`);
    assert.deepEqual(v.trouble, []);
    await v.close();
  });

  test("once nothing is loading any more, slow drawing makes the picture coarser again", async () => {
    const v = await visit({ before: `window.fakeSlow = 3; window.turnMs = 1000 / 60; (${told})()` });
    const { page } = v;
    await all(page);
    assert.equal(await page.evaluate(() => window.page.stats().scale), 1);
    // 33 ms less the last piece of work would pass for a turn missed because of it.
    await page.evaluate(() => { window.turnMs = 1000 / 30; });
    await page.waitForFunction(() => window.page.stats().scale < 1, null, { timeout: 15_000 });
    assert.deepEqual(v.trouble, []);
    await v.close();
  });

  test("the block the engine wants most is made first, whichever reply came first", async () => {
    const v = await visit();
    const { page } = v;
    await all(page);
    await page.evaluate(() => { window.fakeHold = true; });
    const before = v.seen.filter(isStreets).length;
    await jump(page, AWAY);
    await until(() => v.seen.filter(isStreets).length === before + 5, "five replies");
    await page.waitForFunction(() => window.log.stepped > 0);
    await pictures(page, 40);
    // The player has turned round: what was wanted last is now wanted first.
    const was = await page.evaluate(() => { window.log.added.length = 0; window.fakeBack = true; return window.log.wanted[0]; });
    await page.waitForFunction((was) => window.log.wanted.length === 5 && window.log.wanted[0] !== was, was);
    const order = await v.log(() => { const now = window.log.wanted; window.fakeHold = false; return now; });
    await page.waitForFunction(() => window.log.added.length === 5);
    const made = await v.log(() => window.log.added.map((a) => a.key));
    // One was half made already, and is finished.
    assert.deepEqual(made.slice(1), order.filter((k) => k !== made[0]));
    assert.deepEqual(v.trouble, []);
    await v.close();
  });

  test("the replies of the last six blocks given up half made are not asked for again, unless the engine refuses them", async () => {
    const v = await clocked();
    const { page } = v;
    await all(page);
    await page.evaluate(() => { window.fakeHold = true; });
    const asked = () => v.seen.filter(isStreets).length;
    /** Goes there and stays until the replies have come, with none of the blocks made. */
    const go = async (metres, sum, what) => {
      await jump(page, metres);
      await until(() => asked() >= sum, `${sum} questions ${what}, not ${asked()}`);
      await pictures(page, 60);
      assert.equal(asked(), sum, what);
    };
    await go(AWAY, 10, "for a new place");
    await go(AWAY, 15, "for the next");
    // Ten were given up by now, and the last six are held: one of them is from there.
    await go(-AWAY, 19, "back at the first");
    // The one of these five that was not asked for a second time is the held one. The engine refuses it once.
    const names = v.seen.filter(isStreets).map((u) => { const q = new URL(u, "http://x").searchParams; return `${q.get("cx")},${q.get("cy")}`; });
    const held = names.slice(5, 10).filter((name) => !names.slice(15).includes(name));
    assert.equal(held.length, 1);
    await page.evaluate((refused) => { window.fakeRefuse = refused; window.fakeHold = false; }, `${held[0]}:${replies.scene.length}`);
    await until(() => v.trouble.length, "the engine to refuse it");
    await page.evaluate(() => { window.fakeRefuse = ""; });
    await passes(page, () => page.evaluate(() => window.page.status().cells === 5 && window.log.cells.size === 5), "all blocks");
    assert.equal(asked(), 20, "a refused one is not taken out of the hand again");
    assert.equal(await v.log(() => window.log.bad), 0);
    assert.ok(v.trouble.length === 1 && /bad cell/.test(v.trouble[0]));
    await v.close();
  });

  for (const [where, hold] of [["engine", "fakeHold"], ["renderer", "fakeHoldLook"]]) {
    test(`a block that nobody wants any more is given up in the ${where}, and the next ones come`, async () => {
      const v = await visit();
      const { page } = v;
      await all(page);
      const home = await v.log(() => window.log.added.map((a) => a.key).sort());
      await page.evaluate((h) => { window.log.done.length = 0; window[h] = true; }, hold);
      await jump(page, AWAY);
      // Work goes on at a block over there that never ends.
      await page.waitForFunction(() => window.log.done.length > 40 && window.log.done.at(-1) > window.log.done.at(-20));
      const begun = await v.log(() => window.log.added.slice(5).map((a) => a.key));
      assert.equal(begun.length, hold === "fakeHold" ? 0 : 1, "one at a time");
      assert.ok(begun.every((k) => !home.includes(k)));
      assert.deepEqual(await v.log(() => [...window.log.cells.keys()].filter((k) => window.log.added.slice(5).some((a) => a.key === k))), [], "not drawn before it is whole");
      await jump(page, -AWAY);
      if (hold === "fakeHold") await page.waitForFunction(() => window.log.givenUp.length === 1);
      await page.evaluate((h) => { window[h] = false; }, hold);
      await page.waitForFunction((keys) => keys.every((k) => window.log.cells.has(k)), home);
      const [given, drawn] = await v.log(() => [window.log.givenUp, [...window.log.cells.keys()]]);
      assert.ok(given.every((k) => !drawn.includes(k)));
      assert.equal(await v.log(() => window.log.bad), 0);
      assert.deepEqual(v.trouble, []);
      await v.close();
    });

    test(`a picture lost while a block is in the ${where} comes back with every block`, async () => {
      const v = await visit({ before: hold === "fakeHold" ? () => { window.fakeSteps = 40; window.fakeSlow = 3; } : () => { window.fakeTakes = 40; window.fakeSlow = 3; } });
      const { page } = v;
      await page.waitForFunction((h) => window.page.stats().cells >= 2 && window.log.done.at(-1) > window.log.done.at(-3) && (window[h] = true), hold);
      await pictures(page, 5);
      await lose(page);
      await all(page);
      assert.equal(await v.log(() => window.log.bad), 0);
      assert.deepEqual(v.trouble, []);
      await v.close();
    });
  }

  test("who travels on while the blocks come back after a lost picture leaves none of the old ones behind", async () => {
    const v = await visit();
    const { page } = v;
    await all(page);
    const home = await v.log(() => window.log.added.map((a) => a.key));
    // Slow enough for the page to notice the way travelled between one block and the next.
    await page.evaluate((m) => { window.fakeDraw = 200; const cells = window.log.cells; const set = cells.set.bind(cells); cells.set = (k, v) => { if (!window.gone) { window.gone = true; window.fakeJump = m; } return set(k, v); }; }, 2 * AWAY);
    await lose(page);
    await page.waitForFunction((keys) => window.page.status().cells === 5 && keys.every((k) => !window.log.cells.has(k)) && window.log.cells.size === 5, home, { timeout: 20_000 });
    assert.deepEqual(v.trouble, []);
    await v.close();
  });

  test("a block that is loaded again stays as it is until the new one is whole", async () => {
    const poor = replies.scene.toString().replace("Building coverage is partial.", "Building footprints are unavailable for this scene; the road network is retained.");
    let n = 0;
    const v = await visit({ answer: (url) => (isStreets(url.href) && n++ < 1 ? { status: 200, body: poor } : null) });
    const { page } = v;
    await all(page);
    const [key, stepped] = await page.evaluate(() => { window.fakeHold = true; return [window.log.added[0].key, window.log.stepped]; });
    await page.waitForFunction((s) => window.log.stepped > s + 20, stepped, { timeout: 25_000 });
    // Drawn, and never taken out of the engine.
    assert.deepEqual(await page.evaluate((k) => [window.log.cells.has(k), window.log.removed, window.page.status().cells], key), [true, [], 5], "the old one stands");
    await page.evaluate(() => { window.fakeHold = false; });
    await page.waitForFunction((k) => window.log.added.filter((a) => a.key === k).length === 2, key);
    await all(page);
    assert.deepEqual(v.trouble, []);
    await v.close();
  });

  test("a better reply waits until every missing block is made", async () => {
    const poor = replies.scene.toString().replace("Building coverage is partial.", "Building footprints are unavailable for this scene; the road network is retained.");
    let [n, open] = [0, null];
    const gate = new Promise((ok) => { open = ok; });
    // The first block comes without its buildings. The sixth question is for a better reply, which takes its time.
    const v = await clocked({ answer: (url) => (!isStreets(url.href) || ![1, 6].includes(++n) ? null : n === 1 ? { status: 200, body: poor } : gate.then(() => null)) });
    const { page } = v;
    await all(page);
    const key = await page.evaluate(() => { const [first] = window.log.added; window.log.added.length = 0; return first.key; });
    await passes(page, () => n === 6, "the better reply to be asked for");
    // One block on: three are missing now, and the poor one still stands. No jumps of the clock from here on, or the block that is held would never let go.
    await page.evaluate(() => { window.fakeHold = true; });
    await jump(page, AWAY / 3);
    await until(() => n === 9, "the missing ones to be asked for");
    await page.waitForFunction(() => window.log.stepped > 0);
    open();
    await pictures(page, 40);
    await page.evaluate(() => { window.fakeHold = false; });
    await page.waitForFunction(() => window.log.added.length === 4);
    const made = await v.log(() => window.log.added.map((a) => a.key));
    assert.equal(made.indexOf(key), 3, `${key} after the missing ones: ${made}`);
    assert.deepEqual(v.trouble, []);
    await v.close();
  });

  test("a better reply that the engine does not take leaves the block as it is, and is asked for once more", async () => {
    const poor = replies.scene.toString().replace("Building coverage is partial.", "Building footprints are unavailable for this scene; the road network is retained.");
    let n = 0;
    const v = await clocked({ answer: (url) => (isStreets(url.href) && n++ < 1 ? { status: 200, body: poor } : null) });
    const { page } = v;
    await all(page);
    const key = await page.evaluate(() => { window.log.fail = 1; return window.log.added[0].key; });
    const times = () => page.evaluate((k) => window.log.added.filter((a) => a.key === k).length, key);
    await passes(page, () => v.trouble.length, "the engine to refuse it");
    await pictures(page, 5);
    assert.deepEqual(await page.evaluate((k) => [window.log.cells.has(k), window.log.removed, window.page.status().cells, window.page.stats().cells], key), [true, [], 5, 5], "the old one stands");
    assert.doesNotMatch(await page.locator("#notice").innerText(), /could not be built/, "nothing is missing");
    assert.equal(await times(), 1);
    // The picture is lost now: the old block has to come back with the reply it was made of.
    await lose(page);
    await all(page);
    assert.equal(await page.evaluate((k) => window.log.added.findLast((a) => a.key === k).scene, key), Buffer.byteLength(poor));
    await passes(page, async () => (await page.evaluate((k) => window.log.added.findLast((a) => a.key === k).scene, key)) === replies.scene.length, "the better one");
    assert.deepEqual(await v.log(() => window.log.removed), []);
    assert.ok(v.trouble.length === 1 && /bad cell/.test(v.trouble[0]));
    await v.close();
  });

  test("a photo that waits is shown between two blocks, not after the last of them", async () => {
    let open = null;
    const gate = new Promise((ok) => { open = ok; });
    const v = await visit({ before: () => { window.fakeSteps = 40; window.fakeSlow = 3; }, answer: (url) => (url.search.includes("item=") ? gate.then(() => null) : null) });
    const { page } = v;
    // In the middle of a block.
    await page.waitForFunction(() => window.log?.done.length >= 1 && window.log.stepped + window.log.pieces > window.log.done.at(-1) + 3 && (window.fakeHold = true));
    const made = await page.evaluate(() => window.log.added.length);
    assert.ok(made < 4, "two blocks at least are still to come");
    open();
    // The words about its date come when the photo is there, shown or not.
    await page.keyboard.press("KeyI");
    await until(async () => /^Taken/.test(await page.locator("#photo-date").innerText()), "the photo to be there");
    await until(() => v.seen.filter((u) => isStreets(u)).length === 5, "every block to be asked for");
    await pictures(page, 20);
    assert.equal(await v.log(() => window.log.photos.length), 0, "not in the middle of a block");
    await page.evaluate(() => { window.fakeHold = false; });
    await all(page);
    assert.equal((await v.log(() => window.log.photoAfter))[0], made + 1);
    assert.deepEqual(v.trouble, []);
    await v.close();
  });

  test("a picture lost while a better reply is being made brings the old block back, also when the better one is refused then", async () => {
    const poor = replies.scene.toString().replace("Building coverage is partial.", "Building footprints are unavailable for this scene; the road network is retained.");
    let [n, open] = [0, null];
    const gate = new Promise((ok) => { open = ok; });
    const v = await clocked({ answer: (url) => {
      if (!isStreets(url.href)) return null;
      if (n++ < 1) return { status: 200, body: poor };
      return n > 5 ? gate.then(() => null) : null;
    } });
    const { page } = v;
    await all(page);
    await passes(page, () => n > 5, "the better one to be asked for");
    // No jumps of the clock from here on: it stands still during one, and a piece of work would never see its time used up.
    const stepped = await page.evaluate((good) => { window.fakeRefuse = `${window.log.added[0].key}:${good}`; window.fakeHold = true; return window.log.stepped; }, replies.scene.length);
    open();
    await page.waitForFunction((s) => window.log.stepped > s, stepped);
    await lose(page);
    await until(() => v.trouble.length, "the engine to refuse it");
    await all(page);
    assert.ok(v.trouble.length === 1 && /bad cell/.test(v.trouble[0]));
    // Five at first, and the same five once more after the lost picture.
    assert.deepEqual(await v.log(() => [window.log.removed, window.log.added.length]), [[], 10]);
    await v.close();
  });

  test("a block that could not be built is told by where one stands now, not by where one stood then", async () => {
    const v = await clocked({ search: "?lat=30.2672&lon=-97.7431&heading=90" });
    const { page } = v;
    await all(page);
    await passes(page, () => page.evaluate(() => document.querySelector("#hint").classList.contains("gone")), "the words of the landing to go");
    // The nearest one east of the player's own.
    await page.evaluate(() => { window.log.fail = 1; window.fakeSpare = true; window.fakeJump = 998; });
    await until(async () => /^Part of the city ahead could not be built/.test(await page.locator("#notice").innerText()), "the message");
    const [cx, cy] = await page.evaluate(() => window.log.wanted[0].split(",").map(Number));
    await page.locator("#notice button", { hasText: "Close" }).click();
    await page.evaluate(([lat, lon]) => { const s = window.page.status(); window.fakeJump = (lon - s.lon) * 96_000; window.fakeNorth = (lat - s.lat) * 111_000; }, [(cy + 0.5) * 0.009, (cx + 0.5) * 0.0104]);
    await page.keyboard.down("w");
    await until(async () => /This part of the city could not be built/.test(await page.locator("#hint").innerText()), "the sentence for somebody inside");
    await page.keyboard.up("w");
    await v.close();
  });

  test("a kept reply that the engine does not take is asked for past the store", async () => {
    const first = await visit();
    await all(first.page);
    const v = await clocked({ share: first.ctx, before: () => { window.fakeFail = 1; window.fakeSpare = true; } });
    const { page } = v;
    await page.waitForFunction(() => window.page.stats().cells === 4 && window.log.fail === 0);
    assert.equal(v.seen.filter(isStreets).length, 0, "all from the store");
    await passes(page, () => page.evaluate(() => window.page.stats().cells === 5), "the block");
    assert.equal(v.seen.filter(isStreets).length, 1);
    await v.close();
  });

  test("a block that the renderer cannot take again after a lost picture is taken out, said and tried once more", async () => {
    const v = await clocked();
    const { page } = v;
    await all(page);
    // The one underfoot comes first.
    const key = await page.evaluate(() => { window.log.removed.length = 0; window.fakeBreak = 1; return window.log.added[0].key; });
    await lose(page);
    await page.waitForFunction(() => window.log.cells.size === 4);
    await until(async () => (await page.locator("#notice").innerText()).startsWith("This part of the city could not be built. Trying again."), "the message", 5000);
    assert.deepEqual(await page.evaluate(() => [window.log.removed, window.page.status().cells]), [[key], 4], "not solid either");
    await passes(page, () => page.evaluate((k) => window.log.cells.has(k), key), "it to be made again");
    await all(page);
    await until(async () => !(await page.locator("#notice").isVisible()), "the message to go");
    assert.ok(v.trouble.length === 1 && /no room on the card/.test(v.trouble[0]), `in the console for whoever looks for it: ${v.trouble}`);
    await v.close();
  });

  test("two blocks that the renderer cannot take again: the words are about the one underfoot", async () => {
    const v = await clocked();
    const { page } = v;
    await all(page);
    await page.evaluate(() => { window.fakeBreak = 2; });
    await lose(page);
    await page.waitForFunction(() => window.log.cells.size === 3 && !window.fakeBreak);
    assert.match(await page.locator("#notice").innerText(), /^This part of the city could not be built\. Trying again\./, "not only something ahead");
    // Then the one underfoot is built, and the other one is refused once more.
    await page.evaluate(() => { window.fakeBreaks = [0, 1]; });
    await passes(page, async () => /^Part of the city .*could not be built/.test(await page.locator("#notice").innerText()), "words about the other one");
    assert.equal(await page.evaluate(() => window.log.cells.size), 4);
    await v.close();
  });

  test("three blocks that the renderer cannot take again, but not in a row: the page goes on", async () => {
    const v = await clocked();
    const { page } = v;
    const goesOn = async (left, why) => {
      await page.waitForFunction((n) => window.log.cells.size === n && !window.fakeBreaks.length, left);
      await pictures(page, 3);
      assert.ok(!await page.getByRole("button", { name: "Reload" }).isVisible(), why);
    };
    await all(page);
    await page.evaluate(() => { window.fakeBreaks = [1, 0, 1, 0, 1]; });
    await lose(page);
    await goesOn(2, "others were built in between");
    await passes(page, () => page.evaluate(() => window.log.cells.size === 5), "all of them to be made again");
    // The last two of one round and the first of the next.
    await page.evaluate(() => { window.fakeBreaks = [0, 0, 0, 1, 1]; });
    await lose(page);
    await goesOn(3, "two in a row");
    await page.evaluate(() => { window.fakeBreaks = [1, 0, 0]; });
    await lose(page);
    await goesOn(2, "the picture was lost in between");
    await v.close();
  });

  test("three blocks in a row that the renderer cannot take again: the page says that it has stopped, with a Reload", async () => {
    const v = await clocked();
    const { page } = v;
    await all(page);
    await page.evaluate(() => { window.fakeBreak = 3; });
    await lose(page);
    await page.getByRole("button", { name: "Reload" }).waitFor({ state: "visible", timeout: 5000 });
    assert.match(await page.locator("#hint").innerText(), /The city engine stopped/);
    assert.ok(!await page.locator("#notice").isVisible(), "nothing is being tried again any more");
    await v.close();
  });

  test("a better reply that the renderer cannot take: the old block goes too, and both come back as one", async () => {
    const poor = replies.scene.toString().replace("Building coverage is partial.", "Building footprints are unavailable for this scene; the road network is retained.");
    let n = 0;
    const v = await clocked({ answer: (url) => (isStreets(url.href) && n++ < 1 ? { status: 200, body: poor } : null) });
    const { page } = v;
    await all(page);
    const key = await page.evaluate(() => { window.log.removed.length = 0; window.fakeBreak = 1; return window.log.added[0].key; });
    await passes(page, () => v.trouble.length, "the renderer to fail");
    assert.deepEqual(await page.evaluate((k) => [window.log.cells.has(k), window.log.removed, window.page.status().cells], key), [false, [key], 4], "neither drawn nor solid");
    assert.match(await page.locator("#notice").innerText(), /could not be built/);
    await passes(page, () => page.evaluate((k) => window.log.cells.has(k), key), "it to be made again");
    assert.equal(await page.evaluate((k) => window.log.added.findLast((a) => a.key === k).scene, key), replies.scene.length, "the better one");
    await all(page);
    assert.ok(v.trouble.length === 1 && /no room on the card/.test(v.trouble[0]), `${v.trouble}`);
    await v.close();
  });

  test("a block that the renderer cannot take is taken out again, said and tried once more", async () => {
    const v = await visit();
    const { page } = v;
    await all(page);
    await page.evaluate(() => { window.log.added.length = window.log.removed.length = 0; window.fakeBreak = 1; });
    await jump(page, AWAY);
    await until(async () => /could not be built/.test(await page.locator("#notice").innerText()), "the message");
    const key = await v.log(() => window.log.added[0].key);
    assert.ok(await page.evaluate((k) => window.log.removed.includes(k) && !window.log.cells.has(k), key));
    await page.waitForFunction((k) => window.log.added.filter((a) => a.key === k).length === 2 && window.log.cells.has(k), key, { timeout: 40_000 });
    assert.ok(v.trouble.length && v.trouble.every((t) => /no room on the card/.test(t)), "in the console for whoever looks for it");
    await v.close();
  });
};
