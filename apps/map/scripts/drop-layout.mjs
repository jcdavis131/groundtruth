// The city page's interface at phone, tablet and small window sizes, in a real browser against a running
// server built or started with DROP_IN=1 (default http://localhost:3100). Opens and closes every panel, and
// measures: nothing lies on anything else, every button can be reached, no keyboard letter on a touch
// screen, the sign is not cut off, and the page does not shift.
//
//   node scripts/drop-layout.mjs [outDir]     exit code 1 when something is wrong
//
// The engine is replaced by a few lines that say what an engine says, so no graphics card and no map
// service is needed. Needs `playwright-core` and a Chromium, as scripts/hud-shots.mjs does (GEV_SHOT_BROWSER,
// GEV_SHOT_BASE; DROP_LAYOUT_ONLY=750x342,... for some sizes only).
import { createRequire } from "node:module";

const { chromium } = createRequire(process.env.PLAYWRIGHT_FROM || import.meta.url)("playwright-core");
const out = process.argv[2];
const base = process.env.GEV_SHOT_BASE || "http://localhost:3100";
const only = process.env.DROP_LAYOUT_ONLY?.split(",");

const SIZES = [
  [750, 342, true], [844, 390, true], [360, 640, true], [390, 844, true], [768, 1024, true], [1024, 768, true],
  [760, 480, false], [500, 400, false], [420, 700, false], [1280, 720, false], [568, 320, true],
].filter(([w, h]) => !only || only.includes(`${w}x${h}`));

const HILLS = "No height service answers, so the ground is level for now. It takes its shape as soon as one does.";

/** Stands in for public/city/drop.js. The round buttons lie where vendor/movers/src/input.rs puts them. */
const ENGINE = `
export async function mountDrop(canvas, o) {
  const at = { mode: "walk", kmh: 0, first: true, offer: "", note: "", gait: "ground", street: "Lal Bahadur Shastri Marg", lat: 19.0728, lon: 72.8826, x: 0, y: 0, heading: 47, above: 1.7, loaded: 1, empty: false, level: "first" };
  const pad = () => {
    const w = innerWidth, h = innerHeight, u = Math.min(46, Math.max(30, Math.min(w, h) / 9)), r = w - 14, b = h - 14;
    const c = (t, x, y, k) => [t, r - x * u, b - y * u, k * u, 0];
    const walk = [c("Jump", 1.3, 1.3, 1), c("Run", 3.5, 1.1, .8), c("Enter", 1.2, 3.5, .8), c("Kite", 3.3, 3.1, .7), c("Down", 5.4, 1, .65)];
    const car = [c("Gas", 1.3, 1.5, 1.15), c("Brake", 3.8, 1.2, .95), c("Drift", 3.1, 3.3, .8), c("Exit", 1.1, 3.9, .7)];
    o.say("touch", { buttons: [...(at.mode === "walk" ? walk : car), ["View", r - .8 * u, 14 + .75 * u, .62 * u, 0]] });
  };
  const tell = (s) => { Object.assign(at, s); o.say("state", { ...at }); if (o.phone) pad(); };
  window.engine = { tell, say: o.say };
  o.say("progress", { engine: 1 });
  o.say("credits", { credits: [{ text: "OpenStreetMap contributors", url: "https://www.openstreetmap.org/copyright" }, { text: "Terrain Tiles", url: "https://registry.opendata.aws/terrain-tiles/" }], invented: "", us: false });
  o.say("sky", { sun: { azimuth: 90, altitude: 40 }, weather: null, time: Date.now(), mode: "day", moved: true, lat: at.lat, lon: at.lon });
  o.say("phase", { phase: "play", street: at.street, empty: false });
  tell({});
  return {
    go: async () => true, hop: async () => true, act() {}, unstick() {}, skip() {}, sources() {}, calm() {}, time() {}, close() {},
    travel(how) { tell({ mode: how === 2 ? "car" : how === 4 ? "plane" : "walk", offer: how === 2 ? "Stop and get out" : how === 4 ? "Jump with parachute" : "", kmh: how ? 48 : 0, height: how === 4 ? 210 : undefined }); return true; },
    pause(on) { o.say("paused", { paused: on }); },
    plan: () => ({ cells: [], at: [0, 0], heading: 47, ll: () => [at.lat, at.lon], xy: () => [0, 0], aircraft: [] }),
    pose: () => ({ lat: at.lat, lon: at.lon, hd: 47 }), project: () => null, stats: () => ({}),
    lookingAt: () => ({ id: "w1", name: "Brihanmumbai Municipal Corporation Building", top: 71, base: 0, src: "floors", year: 1893, d: 40 }),
  };
}`;

const PANELS = [["Map", "Map"], ["Search a place", "Go anywhere"], ["What is around", "What is around you"], ["Settings", "Settings"], ["Keys and help", "Keys and help"], ["What is real?", "What is real?"], ["Sources", "Sources"]];

/** Runs in the page: what lies on what, what cannot be reached, what a finger cannot use, what is cut off. */
function look(touch) {
  const wrong = [];
  const seen = (e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 2 && r.height > 2 && s.visibility !== "hidden" && !e.closest(".sr-only") && s.opacity !== "0"; };
  const main = document.querySelector("main");
  const say = (e) => (e.getAttribute("aria-label") || e.textContent).trim().slice(0, 40);
  const boxes = [...main.querySelectorAll(".hud-panel, footer")].filter((e) => seen(e) && !e.parentElement.closest(".hud-panel")).map((e) => [say(e), e.getBoundingClientRect()]);
  const pad = [...main.querySelectorAll('[aria-hidden="true"] > span.rounded-full')].filter(seen).map((e) => [`round button ${say(e)}`, e.getBoundingClientRect()]);
  const modal = [...main.querySelectorAll("[role=dialog]")].some((e) => ["Paused", "Stopped"].includes(e.getAttribute("aria-label")));
  const all = modal ? [] : [...boxes, ...pad];
  for (const [n, r] of all) if (r.left < -0.5 || r.top < -0.5 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5) wrong.push(`"${n}" leaves the window`);
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
    const [a, b] = [all[i][1], all[j][1]];
    const w = Math.min(a.right, b.right) - Math.max(a.left, b.left), h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    // Two circles touch at the corners of their squares: that is not an overlap.
    if (w > 1 && h > 1 && !(i >= boxes.length && j >= boxes.length)) wrong.push(`"${all[i][0]}" lies on "${all[j][0]}" by ${Math.round(w)}x${Math.round(h)}`);
  }
  for (const e of modal ? [] : main.querySelectorAll("button, a, input")) {
    if (!seen(e)) continue;
    const r = e.getBoundingClientRect(), box = e.closest(".overflow-y-auto")?.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    if (box && (y < box.top || y > box.bottom)) continue; // to be scrolled to
    const on = document.elementFromPoint(x, y);
    if (!on || !(e.contains(on) || on.contains(e))) wrong.push(`"${say(e)}" cannot be pressed: ${on ? `"${say(on)}"` : "nothing"} is there`);
  }
  if (touch) {
    for (const k of main.querySelectorAll("kbd")) if (seen(k)) wrong.push(`a keyboard letter ${k.textContent} on a touch screen`);
    if (/\b[Pp]ress [A-Z]\b/.test(main.innerText)) wrong.push(`"${main.innerText.match(/\b[Pp]ress [A-Z]\b/)[0]}" on a touch screen`);
  }
  for (const e of main.querySelectorAll("[data-sign] *")) if (e.childElementCount === 0 || e.tagName === "P") {
    if (/facing|Marg/.test(e.textContent) && (e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== "inline" || e.scrollHeight > e.clientHeight + 2 && getComputedStyle(e).display !== "inline") && !e.dataset.mayCut) wrong.push(`the sign cuts off "${e.textContent}"`);
  }
  for (const e of [document.scrollingElement, document.body, main]) if (e.scrollTop || e.scrollLeft) wrong.push(`<${e.tagName.toLowerCase()}> has shifted by ${e.scrollLeft},${e.scrollTop}`);
  const top = main.getBoundingClientRect().top;
  if (top) wrong.push(`the page has shifted by ${top}`);
  return wrong;
}

const browser = await chromium.launch({ executablePath: process.env.GEV_SHOT_BROWSER || undefined, args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--no-sandbox"] });
let faults = 0;
for (const [width, height, touch] of SIZES) {
  const name = `${width}x${height}${touch ? "" : "-mouse"}`;
  const ctx = await browser.newContext({ viewport: { width, height }, isMobile: touch, hasTouch: touch, reducedMotion: "reduce" });
  const page = await ctx.newPage();
  page.setDefaultTimeout(6000);
  const errors = [];
  if (process.env.DROP_LAYOUT_SAY) page.on("console", (m) => m.type() === "error" && console.log(`     console: ${m.text().slice(0, 300)}`));
  page.on("pageerror", (e) => errors.push(e.message.slice(0, 200)));
  await page.route((u) => u.pathname.endsWith("/city/drop.js"), (r) => r.fulfill({ contentType: "text/javascript", body: ENGINE }));
  await page.route((u) => u.pathname.startsWith("/api/"), (r) => {
    const data = r.request().url().includes("geocode") ? [{ name: "Lal Bahadur Shastri Marg, Kurla West, L Ward, Mumbai, Mumbai Suburban, Maharashtra, 400070, India", lat: 19.07, lon: 72.88, type: "road" }] : [];
    return r.fulfill({ contentType: "application/json", body: JSON.stringify({ data }) });
  });
  await page.route((u) => !["localhost", "127.0.0.1"].includes(u.hostname) && u.protocol.startsWith("http"), (r) => r.abort());
  const wrong = [];
  const check = async (when) => { for (const w of await page.evaluate(look, touch)) wrong.push(`${when}: ${w}`); };
  const shot = async (n) => { if (out) await page.screenshot({ path: `${out}/${name}-${n}.png` }); };
  const press = (e) => (touch ? e.tap() : e.click());
  const attempt = async (what, run) => { try { await run(); return true; } catch (e) { wrong.push(`${what}: ${e.message.split("\n").find((l) => /intercepts|Timeout|outside/.test(l))?.trim() ?? e.message.split("\n")[0]}`); return false; } };
  // The badge of the development server is not part of the page.
  await page.addInitScript(() => addEventListener("DOMContentLoaded", () => { const s = document.createElement("style"); s.textContent = "nextjs-portal{display:none}"; document.head.append(s); }));
  await page.goto(`${base}/city?lat=19.0728&lon=72.8826&hd=47&h=300&p=-50`, { waitUntil: "load", timeout: 120_000 });
  await page.locator("nav[aria-label=City]").waitFor({ timeout: 60_000 });
  await page.waitForTimeout(2500); // the name of the district
  await check("on arrival");
  await shot("arrival");
  await page.evaluate((text) => window.engine.say("note", { text }), HILLS);
  await page.waitForTimeout(200);
  await check("with a message");
  await shot("message");
  for (const [button, title] of PANELS) {
    const opener = page.getByRole("button", { name: button, exact: true }).first();
    const panel = title === "What is real?" ? page.locator('section[aria-label="What is real?"]') : page.locator(`[role=dialog][aria-label="${title}"]`);
    if (!(await attempt(`open ${title}`, () => press(opener)))) continue;
    if (!(await attempt(`see ${title}`, () => panel.waitFor()))) continue;
    await page.waitForTimeout(250);
    await check(title);
    await shot(title.toLowerCase().replace(/\W+/g, "-"));
    if (await attempt(`close ${title}`, () => press(panel.getByRole("button", { name: /^Close / })))) await attempt(`${title} is gone`, () => panel.waitFor({ state: "detached" }));
    else await page.reload().then(() => page.locator("nav[aria-label=City]").waitFor());
    // And with the button it came from.
    if (await attempt(`open ${title} again`, () => press(opener)) && await attempt(`close ${title} with its own button`, () => press(opener))) await attempt(`${title} is gone again`, () => panel.waitFor({ state: "detached" }));
    else await page.reload().then(() => page.locator("nav[aria-label=City]").waitFor());
  }
  for (const [how, way] of [["Car", "drive"], ["Plane", "fly"]]) {
    await attempt(`travel by ${how}`, async () => {
      if (touch) await press(page.locator("button[aria-expanded]").first());
      await page.waitForTimeout(100);
      if (touch) await check("the travel menu");
      await press(page.getByRole("button", { name: new RegExp(`^${how}`) }).first());
    });
    await page.waitForTimeout(200);
    await check(way);
    await shot(way);
  }
  await ctx.setOffline(true);
  await page.evaluate(() => window.engine.tell({ note: "Slowing down: the next streets are not here yet" }));
  await page.waitForTimeout(1300);
  if (!/offline/i.test(await page.locator("[role=status]").first().innerText())) wrong.push("offline: the line says something else");
  await check("offline");
  await shot("offline");
  await ctx.setOffline(false);
  await page.evaluate(() => window.engine.tell({ note: "" }));
  await attempt("pause", () => press(page.getByRole("button", { name: "Pause", exact: true })));
  await page.waitForTimeout(150);
  await check("paused");
  await attempt("go on", () => press(page.locator("[role=dialog][aria-label=Paused]").getByRole("button", { name: "Go on" })));
  // A keyboard, a screen reader or a returning focus brings a control into view: the page must not move for it.
  await page.evaluate(() => { for (const e of document.querySelectorAll("main button, main a")) { e.focus(); e.scrollIntoView(); } });
  await check("after going through every control");
  const list = [...new Set(wrong), ...new Set(errors.map((e) => `page error: ${e}`))];
  faults += list.length;
  console.log(`${list.length ? "FAIL" : "ok  "} ${name}${list.map((l) => `\n     ${l}`).join("")}`);
  await ctx.close();
}
await browser.close();
console.log(faults ? `${faults} faults` : "every panel opens and closes, and nothing lies on anything");
process.exit(faults ? 1 : 0);
