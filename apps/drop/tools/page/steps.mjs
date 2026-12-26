// A block of the city is made in short pieces between the pictures, and nothing of it is seen before it is whole.
import assert from "node:assert/strict";

export default ({ test, visit, until, replies, isStreets }) => {
  const all = (page) => page.waitForFunction(() => window.page.stats().cells === 5 && window.log.cells.size === 5);
  /** Three blocks east and back again, in metres. */
  const AWAY = 3 * 0.0104 * 96_000;
  const jump = (page, metres) => page.evaluate((m) => { window.fakeJump = m; }, metres);
  const pictures = async (page, n) => { const from = await page.evaluate(() => window.page.stats().frames); await page.waitForFunction((to) => window.page.stats().frames >= to, from + n); };
  const lose = async (page) => {
    await page.evaluate(() => { window.ext = document.querySelector("#view").getContext("webgl2").getExtension("WEBGL_lose_context"); window.log.cells.clear(); window.ext.loseContext(); });
    await until(async () => /Bringing it back/.test(await page.locator("#notice").innerText()), "the message about the lost picture");
    await page.evaluate(() => { window.fakeHold = window.fakeHoldLook = false; window.ext.restoreContext(); });
    await page.waitForFunction(() => window.log.looks === 2);
  };

  test("the first block is made at once, the others a little between two pictures", async () => {
    const v = await visit({ before: () => { window.fakeSteps = 12; window.fakeTakes = 6; window.fakeSlow = 3; } });
    await all(v.page);
    await pictures(v.page, 3);
    const done = await v.log(() => window.log.done);
    const each = done.map((n, i) => n - (done[i - 1] ?? 0)).filter((n) => n > 0);
    // Thirteen steps in the engine and six in the renderer a block.
    assert.equal(each[0], 19, "nobody sees a picture yet: the first block in one go");
    assert.equal(each.reduce((a, b) => a + b, 0), 5 * 19);
    // Four milliseconds a picture at steps of three.
    assert.ok(Math.max(...each.slice(1)) <= 2, `steps from picture to picture: ${each}`);
    assert.equal(await v.log(() => window.log.bad), 0);
    assert.deepEqual(v.trouble, []);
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
