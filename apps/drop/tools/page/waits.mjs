// The page says why one cannot go on: the edge of what has loaded, a place without streets for cars. And weather that does not answer is left in peace.
import assert from "node:assert/strict";

const LOADING = "The next part of the city is still loading.";
const AHEAD = "Part of the city ahead did not load. Trying again.";
const NO_MAP = "There is no map of part of the area ahead.";
const NO_STREETS = "No public streets for cars are mapped here. Streets and paths for people on foot are not drawn yet.";

export default ({ test, browser, visit, until, replies, isStreets, isOld }) => {
  /** The words on the notice and the hint, "" for the one that is not up. */
  const notes = (page) => page.evaluate(() => ["notice", "hint"].map((id) => { const e = document.getElementById(id); return e.hidden || e.classList.contains("gone") ? "" : e.firstElementChild.textContent; }));
  const [DX, DY] = [0.0104, 0.009];
  const start = [Math.floor(-97.7431 / DX), Math.floor(30.2672 / DY)];
  const column = (url) => Number(url.searchParams.get("cx"));
  const east = (url) => isStreets(url.href) && column(url) > start[0];
  /** Puts the player that many metres west of the east side of the first block. */
  const toEdge = (page, metres) => page.evaluate(([side, m]) => { window.fakeJump = (side - window.page.status().lon) * 96_000 - m; }, [(start[0] + 1) * DX, metres]);
  const pictures = async (page, n) => { const from = await page.evaluate(() => window.page.stats().frames); await page.waitForFunction((to) => window.page.stats().frames >= to, from + n); };
  /** The clock of the page is moved on past the words of the landing. */
  const visitAt = async (options = {}) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, ...options.context });
    await ctx.clock.install();
    const v = await visit({ search: "?lat=30.2672&lon=-97.7431&heading=90", ...options, share: ctx });
    await until(async () => { await v.page.clock.fastForward(1000); return !(await notes(v.page))[1]; }, "the words of the landing to go", 30_000);
    return v;
  };

  test("at the edge of what has loaded the page says so to whoever wants to go on, and stops when the next part stands", async () => {
    let open = null;
    const gate = new Promise((ok) => { open = ok; });
    // Whoever walks against the edge is moved to and fro by a few millimetres there.
    const v = await visitAt({ before: () => { window.fakeWobble = true; }, answer: (url) => (east(url) ? gate.then(() => null) : null) });
    const { page } = v;
    await page.waitForFunction(() => window.page.stats().cells >= 4);
    await toEdge(page, 40);
    await page.keyboard.down("w");
    await pictures(page, 30);
    assert.deepEqual(await notes(page), ["", ""], "not in the middle of a block");
    await page.keyboard.up("w");
    await toEdge(page, 0.2);
    await pictures(page, 30);
    assert.deepEqual(await notes(page), ["", ""], "not to somebody who stands still");
    await page.keyboard.down("w");
    await until(async () => (await notes(page))[1] === LOADING, "the sentence");
    assert.equal(await page.locator("#live").textContent(), LOADING, "said aloud too");
    // Longer than the four seconds a hint stays up, of which each picture counts a tenth at most: it must not go and come back, and be read out again each time.
    await page.evaluate(() => {
      window.went = 0;
      const box = document.getElementById("hint");
      new MutationObserver(() => { window.went += box.classList.contains("gone") ? 1 : 0; }).observe(box, { attributes: true, attributeFilter: ["class"] });
    });
    for (let i = 0; i < 60; i++) { await page.clock.fastForward(200); await pictures(page, 1); }
    assert.equal(await page.evaluate(() => window.went), 0, "steady as long as somebody tries to go on");
    await page.clock.fastForward(20_000);
    await pictures(page, 30);
    assert.equal((await notes(page))[1], LOADING, "as long as somebody tries to go on");
    // On a phone held sideways the sentence stands clear of the line with the sources.
    await page.setViewportSize({ width: 740, height: 360 });
    const [bottom, top] = await page.evaluate(() => { document.body.classList.add("touching"); const box = (id) => document.getElementById(id).getBoundingClientRect(); const edges = [box("hint").bottom, box("credit").top]; document.body.classList.remove("touching"); return edges; });
    assert.ok(bottom <= top, `the sentence ends at ${bottom}, the sources begin at ${top}`);
    await page.setViewportSize({ width: 1280, height: 720 });
    // By the page's own clock: how long the sentence is still up after the block stands.
    await page.evaluate((block) => {
      const look = () => {
        const now = performance.now();
        if (window.log.cells.has(block)) window.stoodAt ??= now;
        if (document.querySelector("#hint").classList.contains("gone")) window.goneAt ??= now; else requestAnimationFrame(look);
      };
      look();
    }, `${start[0] + 1},${start[1]}`);
    open();
    await page.waitForFunction(() => window.goneAt, null, { timeout: 15_000 });
    const left = await page.evaluate(() => window.goneAt - window.stoodAt);
    assert.ok(left < 1500, `gone at once, not after ${Math.round(left)} ms`);
    await pictures(page, 30);
    assert.deepEqual(await notes(page), ["", ""]);
    await until(async () => (await page.locator("#live").textContent()) === "", "the spoken line to be free, or the same words would not be read out again");
    assert.ok((await page.evaluate(() => [...window.log.cells.keys()])).includes(`${start[0] + 1},${start[1]}`), "because the block stands");
    assert.deepEqual(v.trouble, []);
    await v.close();
  });
  test("the page says so at every side, on foot, by car and in the air, and to somebody who only moves sideways", async () => {
    const v = await visitAt({ answer: (url) => (isStreets(url.href) && (column(url) !== start[0] || Number(url.searchParams.get("cy")) !== start[1]) ? new Promise(() => {}) : null) });
    const { page } = v;
    /** Puts the player that near to the north (1) or south side (0) of the first block, in the middle of it. */
    const toSide = (north) => page.evaluate(([mid, side, back]) => {
      const { lat, lon } = window.page.status();
      window.fakeJump = (mid - lon) * 96_000;
      window.fakeNorth = (side - lat) * 111_000 + back;
    }, [(start[0] + 0.5) * DX, (start[1] + north) * DY, north ? -0.2 : 0.2]);
    const told = async (key, what) => {
      await page.keyboard.down(key);
      await until(async () => (await notes(page))[1] === LOADING, `the sentence ${what}`);
      await page.keyboard.up(key);
      await page.evaluate(() => { window.fakeJump = -300; });
      await until(async () => !(await notes(page))[1], `the sentence to go ${what}`);
    };
    // The player looks east.
    for (const [mode, what] of [[1, "in a car"], [2, "in the air"], [0, "on foot"]]) {
      await page.evaluate((m) => { window.fakeMode = m; }, mode);
      await page.waitForFunction((word) => document.querySelector("#mode").textContent === word, ["Walking", "Driving", "Flying"][mode]);
      await toEdge(page, 0.2);
      await pictures(page, 2);
      await told("w", what);
    }
    await toSide(1);
    await pictures(page, 2);
    await told("a", "at the north side, going left");
    await toSide(0);
    await pictures(page, 2);
    await told("d", "at the south side, going right");
    await v.close();
  });
  test("somebody who turns round at the edge and walks away is not told again", async () => {
    // Almost along the edge, so that half a metre takes two seconds: whoever is told while leaving is told here.
    const v = await visitAt({ search: "?lat=30.2672&lon=-97.7431&heading=190", answer: (url) => (east(url) ? new Promise(() => {}) : null) });
    const { page } = v;
    await toEdge(page, 0.05);
    await page.keyboard.down("s");
    await until(async () => (await notes(page))[1] === LOADING, "the sentence");
    await page.keyboard.up("s");
    await until(async () => { await page.clock.fastForward(1000); return !(await notes(page))[1]; }, "the sentence to go");
    await page.evaluate(() => {
      window.back = 0;
      const box = document.getElementById("hint");
      new MutationObserver(() => { window.back += box.classList.contains("gone") ? 0 : 1; }).observe(box, { attributes: true, attributeFilter: ["class"] });
      window.from = window.page.status().lon;
    });
    await page.keyboard.down("w");
    await page.waitForFunction(() => (window.from - window.page.status().lon) * 96_000 > 0.6);
    assert.equal(await page.evaluate(() => window.back), 0);
    await v.close();
  });
  test("without a connection the edge says that, not that the city is loading", async () => {
    const v = await visitAt({ answer: (url) => (east(url) ? new Promise(() => {}) : null) });
    const { page } = v;
    await v.ctx.setOffline(true);
    await toEdge(page, 0.2);
    await page.keyboard.down("w");
    await until(async () => (await notes(page)).some((words) => /no connection/i.test(words)), "the words about the connection");
    if ((await notes(page))[0]) await page.locator("#notice-close").click();
    await until(async () => /no connection/i.test((await notes(page))[1]), "the hint about the connection");
    await v.close();
  });
  test("a part that could not be built is called that at the edge too", async () => {
    const words = "Part of the city ahead could not be built. Trying again.";
    let open = null;
    const gate = new Promise((ok) => { open = ok; });
    const v = await visitAt({ answer: (url) => (east(url) ? gate.then(() => null) : null) });
    const { page } = v;
    await page.waitForFunction(() => window.page.stats().cells >= 4);
    await page.evaluate(() => { window.log.fail = 99; });
    open();
    await until(async () => (await notes(page))[0] === words, "the notice");
    await page.locator("#notice-close").click();
    await toEdge(page, 0.2);
    await page.keyboard.down("w");
    await until(async () => (await notes(page))[1] === words, "the hint");
    await v.close();
  });
  test("the block underfoot is not called \"ahead\" when it cannot be built again", async () => {
    const poor = replies.scene.toString().replace("Building coverage is partial.", "Building footprints are unavailable for this scene; the road network is retained.");
    let [own, open] = [0, null];
    const gate = new Promise((ok) => { open = ok; });
    const v = await visitAt({ answer: (url) => (isStreets(url.href) && column(url) === start[0] && Number(url.searchParams.get("cy")) === start[1] ? (own++ < 1 ? { status: 200, body: poor } : gate.then(() => null)) : null) });
    const { page } = v;
    await page.waitForFunction(() => window.log.cells.size === 5);
    await until(async () => { await page.clock.fastForward(1000); return own === 2; }, "the block to be asked for again", 30_000);
    // The engine has it already, and the renderer does not take it. What the engine itself refuses leaves the old block where it is.
    await page.evaluate(() => { window.fakeBreak = 1; });
    open();
    await until(async () => (await notes(page))[0] === "This part of the city could not be built. Trying again.", "the notice");
    await until(async () => { await page.clock.fastForward(1000); return page.evaluate(() => window.log.cells.size === 5); }, "the block to come back", 30_000);
    await v.close();
  });
  test("a part that failed is not called loading, a part without a map is called that, and one sentence is enough", async () => {
    for (const [status, words] of [[502, AHEAD], [400, NO_MAP]]) {
      const v = await visitAt({ answer: (url) => (east(url) ? { status, contentType: "application/json", body: "{}" } : isOld(url.href) ? { status: 500, body: "{}" } : null) });
      const { page } = v;
      await until(async () => { await page.clock.fastForward(2000); return (await notes(page))[0] === words; }, `the notice after ${status}`);
      await toEdge(page, 0.2);
      await page.keyboard.down("w");
      await pictures(page, 30);
      assert.deepEqual(await notes(page), [words, ""], "the notice says it already");
      await page.locator("#notice-close").click();
      await until(async () => (await notes(page))[1] === words, `the hint after ${status}, because the notice was closed`);
      assert.equal((await notes(page))[0], "", "what somebody closed stays closed");
      await toEdge(page, 60);
      await until(async () => !(await notes(page))[1], "the hint to go away from the edge");
      await v.close();
    }
  });
  test("the words of the landing and the only way on are not taken away at the edge", async () => {
    const v = await visit({ search: "?lat=30.2672&lon=-97.7431&heading=90", answer: (url) => (east(url) ? new Promise(() => {}) : null) });
    const { page } = v;
    const landing = (await notes(page))[1];
    assert.match(landing, /W A S D/);
    await toEdge(page, 0.2);
    await page.keyboard.down("w");
    await pictures(page, 20);
    assert.equal((await notes(page))[1], landing);
    // Setting the hour puts those words away: then there is room.
    await page.evaluate(() => { const hour = document.querySelector("#hour"); hour.value = "10"; hour.dispatchEvent(new Event("input")); });
    await until(async () => (await notes(page))[1] === LOADING, "the sentence");
    await v.close();
  });
  test("a place with houses and no streets for cars says that paths for people on foot are not drawn", async () => {
    const data = JSON.parse(replies.scene).data;
    const send = (more) => (url) => (isStreets(url.href) ? { status: 200, contentType: "application/json", body: JSON.stringify({ data: { ...data, ...more(column(url) - start[0]) } }) } : null);
    const v = await visitAt({ answer: send((east) => (east === 1 ? { roads: [] } : {})) });
    const { page } = v;
    await page.waitForFunction(() => window.page.stats().cells === 5);
    await pictures(page, 20);
    assert.deepEqual(await notes(page), ["", ""], "not while another block has none");
    // Another message is not pushed aside.
    await page.evaluate(() => { const box = document.querySelector("#notice"); box.firstElementChild.textContent = "Something else."; box.hidden = false; });
    await toEdge(page, -100);
    await pictures(page, 20);
    assert.equal((await notes(page))[0], "Something else.");
    await page.evaluate(() => { document.querySelector("#notice").hidden = true; });
    await until(async () => (await notes(page))[0] === NO_STREETS, "the sentence");
    // What has taken its place meanwhile stays.
    await page.evaluate(() => { document.querySelector("#notice").firstElementChild.textContent = "Something else."; });
    await page.clock.fastForward(20_000);
    await pictures(page, 3);
    assert.equal((await notes(page))[0], "Something else.");
    await page.evaluate(() => { document.querySelector("#notice").hidden = true; });
    await toEdge(page, 100);
    await pictures(page, 20);
    await toEdge(page, -100);
    await pictures(page, 30);
    assert.deepEqual(await notes(page), ["", ""], "once a visit");
    await v.close();
    const none = await visitAt({ answer: send(() => ({ roads: [], buildings: [] })) });
    await pictures(none.page, 20);
    assert.notEqual((await notes(none.page))[0], NO_STREETS, "nor where there are no houses either");
    await none.page.evaluate(() => { document.querySelector("#notice").hidden = true; });
    await pictures(none.page, 30);
    assert.deepEqual(await notes(none.page), ["", ""], "also when the notice about that is closed");
    await none.close();
  });
  test("weather that only the lost line kept away comes soon after the line is back", async () => {
    let down = true;
    const v = await visitAt({ answer: (url) => (url.pathname === "/api/weather" && down ? new Promise(() => {}) : null) });
    const { page, seen } = v;
    let answer = null;
    const held = new Promise((ok) => { answer = ok; });
    await page.route((url) => url.pathname === "/api/weather", (route) => { seen.push("asked"); return down ? route.abort("internetdisconnected") : held.then(() => route.fallback()); });
    const asked = () => seen.filter((path) => path === "asked").length;
    // The first question hangs until the page gives it up; from then on the line breaks every one.
    await until(async () => { await page.clock.fastForward(20_000); await pictures(page, 2); return asked() >= 4; }, "some failed questions", 60_000);
    down = false;
    const before = asked();
    await page.evaluate(() => dispatchEvent(new Event("online")));
    await page.clock.fastForward(20_000);
    await pictures(page, 3);
    assert.equal(asked(), before, "a line that comes and goes does not set the pace either");
    for (let i = 0; i < 4 && asked() === before; i++) { await page.clock.fastForward(20_000); await pictures(page, 3); }
    assert.equal(asked(), before + 1, "soon after a minute, not after eight");
    // The line goes and comes once more while the question is under way.
    await page.evaluate(() => dispatchEvent(new Event("online")));
    answer();
    await until(async () => /°F/.test(await page.locator("#sky").textContent()), "the weather");
    for (let i = 0; i < 12; i++) { await page.clock.fastForward(20_000); await pictures(page, 2); }
    assert.equal(asked(), before + 1, "good weather is kept for ten minutes");
    await v.close();
  });
  test("weather that fails is asked for again after growing waits, at most six times in the first hour, and as before once it answers", async () => {
    let well = false;
    let rest = "600";
    const refuse = () => { const headers = rest ? { "retry-after": rest } : {}; rest = ""; return { status: 503, headers, contentType: "application/json", body: "{}" }; };
    const v = await visitAt({ answer: (url) => (url.pathname === "/api/weather" ? (well ? null : refuse()) : null) });
    const { page, seen } = v;
    const asked = () => seen.filter((path) => path.startsWith("/api/weather")).length;
    const minute = () => page.evaluate(() => performance.now() / 60_000);
    /** Moves the clock on in steps of 20 seconds, with pictures in between, and gives the minutes of the visit at which weather was asked for. */
    const upTo = async (end) => {
      const at = [];
      while (await minute() < end) {
        const before = asked();
        await page.clock.fastForward(20_000);
        await pictures(page, 2);
        if (asked() > before) at.push(await minute());
      }
      return at;
    };
    const during = async (minutes) => upTo(await minute() + minutes);
    await until(() => asked() === 1, "the first question");
    const first = await upTo(60);
    assert.ok(first[0] >= 10 && first[0] < 12, `the service asked for ten minutes of peace, and is asked again soon after: at minute ${first[0]}`);
    assert.ok(first.length >= 3, `asked again at ${first.map((m) => m.toFixed(1))} minutes`);
    assert.ok(asked() <= 7, `${asked() - 1} times again in the first hour`);
    for (let i = 2; i < first.length; i++) assert.ok(first[i] - first[i - 1] > 1.5 * (first[i - 1] - first[i - 2]), `growing waits: ${first}`);
    const pressed = asked();
    await page.evaluate(() => dispatchEvent(new Event("online")));
    await during(3);
    assert.equal(asked(), pressed, "a line that comes back does not hurry a service in trouble");
    well = true;
    // In small steps: the ten minutes begin when it answers.
    await until(async () => { await during(0.3); return /°F/.test(await page.locator("#sky").textContent()); }, "the weather");
    const before = asked();
    await during(8);
    assert.equal(asked(), before, "good weather is kept for ten minutes");
    await during(4);
    assert.equal(asked(), before + 1);
    // A second bad spell begins with short waits again.
    well = false;
    await until(async () => { await during(0.4); return asked() === before + 2; }, "the next question", 30_000);
    await during(2);
    assert.ok(asked() >= before + 3, "asked again after a minute or so");
    await v.close();
  });
};
