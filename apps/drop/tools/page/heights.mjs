// Ground heights when their first source is away: the visitor lands all the same, and is told whose heights these are.
import assert from "node:assert/strict";

export default ({ test, visit, isTiles }) => {
  test("USGS down at the start: the visit lands on the worldwide heights, and says so", async () => {
    const v = await visit({ answer: (url) => (url.pathname === "/api/world/terrain" ? { status: 502, body: "{}" } : null) });
    await v.page.waitForFunction(() => window.page.stats().cells === 5);
    assert.ok((await v.log(() => window.log.added)).every((a) => a.terrain > 1000), "every block stands on measured ground");
    assert.ok(!await v.page.locator("#flat").isVisible());
    assert.match(await v.page.locator("#credit").textContent(), /Ground: Terrain Tiles/);
    await v.page.keyboard.press("KeyI");
    const info = await v.page.locator("#info").innerText();
    assert.match(info, /Terrain Tiles \(AWS Open Data/);
    assert.match(info, /No heights came from USGS in time when this visit began, so the whole visit uses these/);
    assert.ok(!info.includes("USGS 3DEP"), "no credit for what is not there");
    assert.equal(v.seen.filter((p) => isTiles(p)).length, 5);
    await v.close();
  });
  test("the visitor's own line away at the start: the visit stands on USGS all the same, and nobody is blamed", async () => {
    // Nothing gets out until the page asks for the worldwide heights the second time.
    const v = await visit({ wait: false, before: () => {
      const ask = window.fetch;
      [window.away, window.asked] = [true, 0];
      window.fetch = (...a) => {
        const url = String(a[0]);
        if (url.includes("part=ground") && ++window.asked === 2) window.away = false;
        return window.away && /\/api\/|nationalmap/.test(url) ? Promise.reject(new TypeError("no line")) : ask(...a);
      };
    } });
    await v.page.locator("#retry").waitFor({ state: "visible" });
    await v.page.waitForFunction(() => !window.away);
    await v.page.locator("#retry").click();
    await v.page.waitForFunction(() => window.page.stats().cells === 5);
    assert.match(await v.page.locator("#credit").textContent(), /Ground: USGS 3DEP/);
    await v.page.keyboard.press("KeyI");
    assert.doesNotMatch(await v.page.locator("#info").innerText(), /No heights came|Terrain Tiles \(AWS/);
    await v.close();
  });
  test("Honolulu asks USGS for its heights, and nobody for a photo", async () => {
    const v = await visit({ search: "?lat=21.3069&lon=-157.8583", before: () => { const ask = window.fetch; window.usgs = 0; window.fetch = (...a) => { if (String(a[0]).includes("elevation.nationalmap.gov")) window.usgs++; return ask(...a); }; } });
    await v.page.waitForFunction(() => window.page.stats().cells === 5);
    assert.ok(await v.log(() => window.usgs) > 0);
    assert.equal(await v.page.locator("#step-photo span").textContent(), "None outside the lower 48 US states: the ground is coloured from the map");
    assert.deepEqual(v.seen.filter((u) => /op=naip|collection=naip|\/world\/terrain/.test(u)), []);
    await v.close();
  });
  test("with USGS there, nothing is said about it", async () => {
    const v = await visit();
    assert.match(await v.page.locator("#credit").textContent(), /Ground: USGS 3DEP/);
    await v.page.keyboard.press("KeyI");
    assert.doesNotMatch(await v.page.locator("#info").innerText(), /did not answer/);
    await v.close();
  });
};
