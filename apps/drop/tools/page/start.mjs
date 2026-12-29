// What a visitor reads when a file of the page gets lost on the way, and that a slow line or a hidden page never brings it up.
// These tests open the real index.html with its own engine and renderer, from a small server that can lose, cut, hold or drip each file.
import assert from "node:assert/strict";
import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { POLICY } from "../serve.mjs";

const map = fileURLToPath(new URL("../../../map/", import.meta.url));
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".wasm": "application/wasm", ".css": "text/css" };
const LOST = "The page did not start. Check the connection, then reload.";
/** For tests that wait for the landing: the picture is drawn in software. */
const LITTLE = { width: 480, height: 270 };
const PLACE = "?lat=30.2672&lon=-97.7431";
const LOOK = ["look.js", ...["gl", "glsl-common", "glsl-facade", "glsl-nature", "glsl-rest", "glsl-surface", "lamp", "maps", "mesh", "nature", "planter", "sky"].map((name) => `look/${name}.js`)];

// What can become of a file.
const missing = (res) => res.writeHead(404, { "content-security-policy": POLICY }).end("Not found");
const broken = (res, head, body) => { res.writeHead(200, head); res.write(body.subarray(0, body.length >> 1), () => res.destroy()); };
const short = (res, head, body) => { const half = body.subarray(0, body.length >> 1); res.writeHead(200, { ...head, "content-length": half.length }).end(half); };
const silent = () => {};
const halfThenSilent = (res, head, body) => { res.writeHead(200, head); res.write(body.subarray(0, body.length >> 1)); };

export default ({ test, browser, until, shot, isTiles, isStreets, replies }) => {
  /** `lose`: file name -> what becomes of it; it can be changed while the page is open. The page's clock only runs ahead when a test says so. */
  async function open({ lose = {}, search = PLACE, html = (text) => text, before = null, size = { width: 1366, height: 768 } } = {}) {
    const asked = [];
    const trouble = [];
    const server = http.createServer(async (req, res) => {
      const { pathname } = new URL(req.url, "http://x");
      const json = (body) => res.writeHead(200, { "content-type": "application/json" }).end(body);
      if (isTiles(req.url)) return json(replies.tiles);
      if (isStreets(req.url)) return json(replies.scene);
      if (pathname === "/api/world/terrain") return json(replies.terrain);
      if (pathname === "/api/terrain") return json('{"data":{"years":[]}}');
      if (pathname.startsWith("/api/")) return res.writeHead(400).end("{}");
      const file = pathname.slice("/drop/".length);
      asked.push(file);
      let body = await readFile(join(map, "public/drop", file)).catch(() => null);
      if (!body) return missing(res);
      if (file === "index.html") body = Buffer.from(html(body.toString()));
      const head = { "content-type": TYPES[extname(file)], "content-security-policy": POLICY, "content-length": body.length };
      if (lose[file]) return lose[file](res, head, body);
      res.writeHead(200, head).end(body);
    });
    await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
    const ctx = await browser.newContext({ viewport: size });
    // Goes with the page, also after a failed test: a server left open would keep the whole run from ending.
    ctx.on("close", () => { server.closeAllConnections(); server.close(); });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => trouble.push(e.message));
    await page.route((url) => url.hostname !== "127.0.0.1", (route) => route.fulfill({ status: 404, headers: { "access-control-allow-origin": "*" }, body: "" }));
    await page.addInitScript(() => {
      [window.pieces, window.everShown, window.filesIn] = [0, false, []];
      addEventListener("drop-bytes", () => { window.pieces++; });
      new PerformanceObserver((list) => { for (const e of list.getEntries()) window.filesIn.push(new URL(e.name).pathname.slice("/drop/".length)); }).observe({ type: "resource" });
      new MutationObserver(() => { if (document.querySelector("#lost:not([hidden]), #reload:not([hidden])")) window.everShown = true; }).observe(document, { subtree: true, childList: true, attributes: true });
    });
    if (before) await page.addInitScript(before);
    await page.clock.install();
    await page.goto(`http://127.0.0.1:${server.address().port}/drop/index.html${search}`, { waitUntil: "commit" });
    await page.locator("#arrival-buttons").waitFor();
    return {
      page, lose, asked, trouble, button: page.getByRole("button", { name: "Reload" }), close: () => ctx.close(),
      sheet: () => page.locator("#arrival").innerText(),
      /** Waits until the page itself can know that these files are in. */
      have: async (files) => {
        let out = files;
        const all = async () => { const there = await page.evaluate(() => window.filesIn); out = files.filter((file) => !there.includes(file)); return !out.length; };
        await until(all, "the files", 20_000).catch((cause) => { throw new Error(`these never came in: ${out.join(", ")}`, { cause }); });
      },
      /** Waits for a new piece of the engine. A page that does not count them is waited for once. */
      piece: async (since) => { if (!page.deaf) await page.waitForFunction((n) => window.pieces > n, since, { timeout: 5000 }).catch(() => { page.deaf = true; }); },
      hide: (on) => page.evaluate((hidden) => { Object.defineProperty(document, "hidden", { value: hidden, configurable: true }); document.dispatchEvent(new Event("visibilitychange")); }, on),
      went: () => page.waitForFunction(() => document.querySelector("#step-streets").dataset.state !== "wait", null, { timeout: 30_000 }),
      landed: () => page.locator("#arrival.gone").waitFor({ state: "attached", timeout: 60_000 }),
      everShown: () => page.evaluate(() => window.everShown),
    };
  }
  /** The sentence stands there, once, and the button loads the page again, which this time goes on. */
  async function told(v) {
    assert.equal(await v.page.getByText(LOST, { exact: true }).count(), 1);
    assert.ok(await v.page.getByText(LOST, { exact: true }).isVisible());
    assert.equal(await v.page.getByRole("alert").filter({ hasText: LOST }).count(), 1, "a screen reader says it by itself");
    assert.ok(!(await v.page.locator("#retry").isVisible()), "one button to try again, not two");
    const box = await v.button.boundingBox();
    assert.ok(box.width >= 44 && box.height >= 44, `the button is ${box.width} x ${box.height}`);
    for (const file of Object.keys(v.lose)) delete v.lose[file];
    await v.button.click();
    await until(() => v.asked.filter((file) => file === "index.html").length === 2, "the page to be asked for again");
  }
  /** Lets time pass in which nothing arrives, 30 s at most by the page's own clock, until the button is there. */
  async function silence(v) {
    const now = () => v.page.evaluate(() => Date.now());
    const began = await now();
    while (!(await v.button.isVisible())) {
      assert.ok(await now() - began <= 30_000, `after 30 s without a word from the network the sheet still says: ${(await v.sheet()).replace(/\s+/g, " ")}`);
      await v.page.clock.runFor(1000);
    }
  }
  const atOnce = (v) => v.button.waitFor({ timeout: 5000 }).catch(async () => assert.fail(`the sheet still says: ${(await v.sheet()).replace(/\s+/g, " ")}`));

  for (const file of ["main.js", "net.js", "minimap.js", "side.js"]) {
    for (const [what, fault] of [["answers 404", missing], ["breaks off half way", broken], ["comes cut in half", short]]) {
      test(`${file} ${what}: told at once, and Reload helps`, async () => {
        const v = await open({ lose: { [file]: fault } });
        await atOnce(v);
        // Nothing can come any more, so the words stay.
        await v.page.clock.runFor(5000);
        await told(v);
        await v.page.waitForFunction(() => document.querySelector("#arrival-place").textContent.startsWith("30.2672"));
        assert.ok(!(await v.button.isVisible()));
        await v.close();
      });
    }
  }
  for (const [file, others] of [["main.js", ["style.css"]], ["minimap.js", ["style.css", "main.js", "net.js", "input.js"]], ["look.js", ["style.css", "main.js", "net.js", "input.js", "minimap.js", "side.js", "drop.wasm"]]]) {
    test(`${file} never comes: told within 30 s, and Reload helps`, async () => {
      const v = await open({ lose: { [file]: silent } });
      await v.have(others);
      await silence(v);
      await told(v);
      await v.went();
      await v.close();
    });
  }
  const scripts = ["style.css", "main.js", "net.js", "input.js", "minimap.js", "side.js", ...LOOK];
  for (const [what, fault, pieces] of [["hangs without a byte", silent, false], ["stops half way", halfThenSilent, true]]) {
    test(`drop.wasm ${what}: told within 30 s, and Reload helps`, async () => {
      const v = await open({ lose: { "drop.wasm": fault } });
      await v.have(scripts);
      if (pieces) await v.piece(0);
      await silence(v);
      await told(v);
      await v.went();
      await v.close();
    });
  }
  for (const [when, options] of [
    ["before it names the place", { before: () => { window.matchMedia = () => { throw new Error("planted"); }; } }],
    ["before it asks for the engine", { before: () => { HTMLCanvasElement.prototype.getContext = () => { throw new Error("planted"); }; } }],
    ["with the engine there, as when an older index.html meets a newer main.js", { html: (text) => text.replace('id="notice-close"', "") }],
  ]) {
    test(`start() throws ${when}: told within 30 s`, async () => {
      const v = await open(options);
      await until(() => v.trouble.length, "start() to throw", 30_000);
      assert.match(v.trouble[0], /planted|properties of null/);
      await silence(v);
      await told(v);
      await v.close();
    });
  }

  test("drop.wasm on a slow line: 40 pieces, 15 s apart, and nobody is sent away", async () => {
    let line;
    const v = await open({ lose: { "drop.wasm": (res, head, body) => { res.writeHead(200, head); line = { res, body }; } } });
    await v.have(scripts);
    await until(() => line, "the engine to be asked for");
    const size = Math.ceil(line.body.length / 40);
    for (let at = 0; at < line.body.length; at += size) {
      const heard = await v.page.evaluate(() => window.pieces);
      line.res.write(line.body.subarray(at, at + size));
      await v.piece(heard);
      if (at + size < line.body.length) await v.page.clock.runFor(15_000);
      assert.equal(await v.everShown(), false, `after ${Math.min(line.body.length, at + size)} of ${line.body.length} bytes: ${await v.sheet()}`);
    }
    line.res.end();
    await v.went();
    assert.deepEqual([await v.everShown(), v.trouble], [false, []]);
    await v.close();
  });
  test("scripts on a slow line: one every 15 s, and nobody is sent away", async () => {
    const held = [];
    const names = scripts.filter((file) => file.endsWith(".js"));
    const v = await open({ lose: Object.fromEntries(names.map((file) => [file, (res, head, body) => held.push([file, () => res.writeHead(200, head).end(body)])])) });
    await v.have(["style.css"]);
    for (const _ of names) {
      await v.page.clock.runFor(15_000);
      await until(() => held.length, "the next script to be asked for");
      const [file, send] = held.shift();
      send();
      await v.have([file]);
      assert.equal(await v.everShown(), false, `${file}: ${await v.sheet()}`);
    }
    await v.went();
    assert.deepEqual([await v.everShown(), v.trouble], [false, []]);
    await v.close();
  });
  test("a download that goes on after a long silence is still taken, and the sentence goes", async () => {
    let rest;
    const v = await open({ size: LITTLE, lose: { "drop.wasm": (res, head, body) => { halfThenSilent(res, head, body); rest = () => res.end(body.subarray(body.length >> 1)); } } });
    await v.have(scripts);
    await v.piece(0);
    await silence(v);
    rest();
    await v.landed();
    assert.ok(!(await v.page.getByText(LOST).isVisible()) && !(await v.button.isVisible()));
    assert.equal(v.asked.filter((file) => file === "drop.wasm").length, 1);
    await v.close();
  });
  test("a line that breaks after a long silence leaves one sentence and one button", async () => {
    let cut;
    const v = await open({ lose: { "drop.wasm": (res, head, body) => { halfThenSilent(res, head, body); cut = () => res.destroy(); } } });
    await v.have(scripts);
    await v.piece(0);
    await silence(v);
    cut();
    await v.page.locator("#retry").waitFor();
    await v.button.waitFor({ state: "hidden" });
    assert.equal(await v.page.locator("#arrival-message").innerText(), "The city engine did not load. Check the connection and try again.");
    await v.page.clock.runFor(40_000);
    assert.ok(!(await v.page.getByText(LOST).isVisible()) && !(await v.button.isVisible()) && await v.page.locator("#retry").isVisible());
    await v.close();
  });
  test("a late main.js with no place in the address: its own words stand alone", async () => {
    let send;
    const v = await open({ search: "", lose: { "main.js": (res, head, body) => { send = () => res.writeHead(200, head).end(body); } } });
    await v.have(["style.css"]);
    await silence(v);
    send();
    await v.page.getByRole("link", { name: "Drop into Austin" }).waitFor();
    await v.button.waitFor({ state: "hidden" });
    await v.page.clock.runFor(40_000);
    assert.ok(!(await v.page.getByText(LOST).isVisible()) && !(await v.button.isVisible()));
    await v.close();
  });

  test("a normal start shows none of this", async () => {
    const v = await open({ size: LITTLE });
    await v.landed();
    assert.deepEqual([await v.everShown(), v.trouble], [false, []]);
    await v.close();
  });
  test("a stylesheet that takes its time does not hold up main.js", async () => {
    const v = await open({ lose: { "style.css": silent } });
    await until(() => ["style.css", "main.js"].every((file) => v.asked.includes(file)), "main.js to be asked for while style.css is under way");
    await v.close();
  });
  test("the browser gets its own reply to compile, which it can keep for the next visit, and not one put together here", async () => {
    const v = await open({ before: () => { const real = WebAssembly.instantiateStreaming; WebAssembly.instantiateStreaming = (reply, imports) => { window.compiled = reply.url; return real.call(WebAssembly, reply, imports); }; } });
    await v.went();
    assert.match(await v.page.evaluate(() => window.compiled), /\/drop\/drop\.wasm$/);
    await v.close();
  });
  test("a page put to sleep or hidden for a minute, twice while it loads, shows none of this", async () => {
    let [main, rest] = [null, null];
    const v = await open({ size: LITTLE, lose: { "main.js": (res, head, body) => { main = () => res.writeHead(200, head).end(body); },
      "drop.wasm": (res, head, body) => { halfThenSilent(res, head, body); rest = () => res.end(body.subarray(body.length >> 1)); } } });
    const minute = async () => {
      // Asleep: the clock is a minute on, and every timer rings once. Hidden: the timers go on ringing.
      await v.page.clock.fastForward(60_000);
      await v.hide(true);
      await v.page.clock.runFor(60_000);
      await v.hide(false);
      await v.page.clock.runFor(15_000);
      assert.equal(await v.everShown(), false, await v.sheet());
    };
    await v.have(["style.css"]);
    await minute();
    main();
    await v.have(scripts);
    await v.piece(0);
    await minute();
    rest();
    await v.landed();
    assert.deepEqual([await v.everShown(), v.trouble], [false, []]);
    await v.close();
  });
  test("once told, looking away and back does not take the sentence off", async () => {
    const v = await open({ lose: { "drop.wasm": silent } });
    await v.have(scripts);
    await silence(v);
    await v.hide(true);
    await v.page.clock.runFor(5000);
    await v.hide(false);
    assert.ok(await v.button.isVisible());
    await v.close();
  });

  test("the sentence and its button fit a phone and a desktop (picture)", async () => {
    for (const [name, width, height] of [["phone", 390, 844], ["desktop", 1366, 768], ["small", 320, 568]]) {
      for (const [when, lose] of [["script", { "net.js": missing }], ["engine", { "drop.wasm": silent }]]) {
        const v = await open({ size: { width, height }, lose });
        if (when === "engine") { await v.have(scripts); await silence(v); } else await atOnce(v);
        for (const part of [v.page.getByText(LOST), v.button, v.page.getByRole("link", { name: "Back to map" })]) {
          const box = await part.boundingBox();
          assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height, `${name}, ${when}: ${JSON.stringify(box)}`);
        }
        await shot(v.page, `${name}-lost-${when}`);
        await v.close();
      }
    }
  });
  test("the site allows the scripts that these tests allow, inline ones too", async () => {
    const site = /"(script-src [^"]+)"/.exec(await readFile(join(map, "next.config.ts"), "utf8"))[1];
    assert.equal(POLICY.split("; ").find((rule) => rule.startsWith("script-src ")), site);
    assert.ok(site.includes("'unsafe-inline'") && !/nonce-|sha256-/.test(site), "a nonce or a hash would switch 'unsafe-inline' off");
  });
};
