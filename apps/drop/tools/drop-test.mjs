// Drops into real places in a real browser and plays: node tools/drop-test.mjs <out dir> <name:lat:lon[:hour]> ...
// Drawn in software, so it proves behaviour and pictures, never speed.
import { mkdirSync, writeFileSync } from "node:fs";
import { serve } from "./serve.mjs";
import { launch } from "./browser.mjs";
const [out, ...places] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const api = [];
const { port, close } = await serve({ log: (...a) => api.push(a.join(" ")) });
const browser = await launch();
let failed = 0;
for (const spec of places) {
  const [name, lat, lon, hour] = spec.split(":");
  const context = await browser.newContext({ viewport: { width: 1120, height: 630 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors = [];
  const refused = []; // sources that said no: the page must cope, and `direct` and api.log count them
  page.on("pageerror", (e) => errors.push(`page: ${e.message}`));
  page.on("console", (m) => { if (m.type() !== "error") return; const from = m.location().url ?? ""; ((/^Failed to load resource/.test(m.text()) && !from.includes("/drop/")) || /blocked by CORS policy/.test(m.text()) ? refused : errors).push(`console: ${m.text()}`); });
  const direct = {};
  page.on("response", (r) => { const u = new URL(r.url()); if (u.hostname !== "127.0.0.1") direct[`${r.status()} ${u.hostname}`] = (direct[`${r.status()} ${u.hostname}`] ?? 0) + 1; });
  page.on("requestfailed", (r) => { const u = new URL(r.url()); direct[`${r.failure()?.errorText} ${u.hostname}`] = (direct[`${r.failure()?.errorText} ${u.hostname}`] ?? 0) + 1; });
  const step = (what) => { note.reached = what; };
  const note = { name, lat, lon, errors };
  const shot = (what) => page.screenshot({ path: `${out}/${name}-${what}.png`, timeout: 60_000 });
  try {
    const t0 = Date.now();
    // The page's own handle, so that the test reads what the page reads.
    await page.route("**/index.html*", async (route) => {
      const reply = await route.fetch();
      const body = (await reply.text()).replace(/start\(\)/, "start().then((g) => (window.game = g))");
      await route.fulfill({ response: reply, body });
    });
    await page.goto(`http://127.0.0.1:${port}/drop/index.html?lat=${lat}&lon=${lon}`);
    await page.waitForFunction(() => window.game?.stats().arrived, null, { timeout: 90_000 });
    note.arrivedMs = Date.now() - t0;
    if (hour) await page.evaluate((h) => { const s = document.getElementById("hour"); s.value = h; s.dispatchEvent(new Event("input")); }, hour);
    const began = await page.evaluate(() => [game.stats().frames, performance.now()]);
    const frames = async (n) => { const from = await page.evaluate(() => game.stats().frames); await page.waitForFunction((k) => game.stats().frames >= k, from + n, { timeout: 240_000 }); };
    await frames(20);
    const later = await page.evaluate(() => [game.stats().frames, performance.now()]);
    note.softwareMsPerFrame = Math.round((later[1] - began[1]) / (later[0] - began[0]));
    step("frames");
    await page.waitForFunction(() => game.stats().textureBytes > 0, null, { timeout: 60_000 });
    step("photo");
    note.status = await page.evaluate(() => game.status());
    await shot("street");
    await page.keyboard.down("w"); await frames(25); await page.keyboard.up("w");
    const s = await page.evaluate(() => game.status());
    note.walkedM = Math.hypot((s.lat - note.status.lat) * 111320, (s.lon - note.status.lon) * 111320 * Math.cos(s.lat * Math.PI / 180));
    await page.keyboard.press("f"); await page.keyboard.down(" "); await frames(40); await page.keyboard.up(" ");
    await shot("above");
    note.stats = await page.evaluate(() => game.stats());
    if (note.walkedM < 1 || errors.length) failed++;
  } catch (error) { note.failure = error.message.slice(0, 400); failed++; await shot("failure").catch(() => {}); }
  note.stats ??= await page.evaluate(() => game.stats()).catch(() => null);
  note.direct = direct;
  console.log(JSON.stringify(note));
  await context.close();
}
writeFileSync(`${out}/api.log`, api.join("\n"));
await browser.close(); close();
process.exit(failed ? 1 : 0);
