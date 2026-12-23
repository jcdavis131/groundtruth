// The whole way: opens the map over a city, presses "Drop in", and waits to stand on the street.
//   node tools/globe-test.mjs <map address> <out dir> [lat] [lon] [width] [height]
import { mkdirSync } from "node:fs";
import { launch } from "./browser.mjs";
const [base, out, lat = "30.2672", lon = "-97.7431", width = "1280", height = "720"] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const browser = await launch();
const page = await (await browser.newContext({ viewport: { width: Number(width), height: Number(height) }, deviceScaleFactor: 1 })).newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const note = {};
const shot = (name) => page.screenshot({ path: `${out}/${name}.png`, timeout: 120_000 });
let code = 1;
try {
  let t = Date.now();
  const took = () => { const ms = Date.now() - t; t = Date.now(); return ms; };
  await page.goto(`${base}/?lat=${lat}&lon=${lon}&h=6000&p=-60`, { waitUntil: "domcontentloaded", timeout: 240_000 });
  const button = page.getByRole("button", { name: /^Drop in: / });
  // A first visit opens with a welcome box, and nothing behind it can be reached until it is closed.
  const close = page.getByRole("dialog").getByRole("button", { name: /close/i }).first();
  await close.or(button).first().waitFor({ timeout: 60_000 });
  if (await close.isVisible()) await close.click({ timeout: 30_000 });
  await button.waitFor({ timeout: 60_000 });
  note.buttonMs = took();
  await page.waitForTimeout(8000);
  await shot("1-globe");
  await button.click({ timeout: 30_000 });
  await page.getByText("Dropping in").first().waitFor({ timeout: 60_000 }).catch(() => { note.sawDive = false; });
  await page.waitForURL(/\/drop\/index\.html/, { timeout: 240_000 });
  note.diveMs = took();
  note.address = page.url().replace(base, "");
  await page.waitForFunction(() => document.querySelector("#arrival.gone"), null, { timeout: 180_000 });
  note.streetMs = took();
  await page.waitForTimeout(25_000);
  await shot("2-street");
  // The page's own way back has to land on the view the visitor left.
  note.back = await page.locator("#bar a[data-back]").getAttribute("href");
  await page.goBack({ waitUntil: "domcontentloaded", timeout: 240_000 });
  note.afterBack = page.url().replace(base, "");
  code = errors.length ? 1 : 0;
} catch (error) { note.failure = error.message.slice(0, 500); await shot("failure").catch(() => {}); }
console.log(JSON.stringify({ ...note, errors }, null, 1));
await browser.close();
process.exit(code);
