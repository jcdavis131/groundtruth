// The preview pass as a script. Against one origin (a Vercel preview, or any
// deployment) it checks, and counts each check as an assertion:
//   1. the front door: GET / answers 200 itself (a redirect is not followed: it
//      fails and names the host it points to) and the server HTML has an <h1>
//   2. POST /api/mcp initialize carries non-empty `instructions`
//   3. tools/list names exactly EXPECTED_TOOL_NAMES (lib/mcp/expectedTools.mjs),
//      and `_meta["anthropic/alwaysLoad"]` is true on world_context only
//   4. tools/call world_context {fips: "01097"} passes the selected check.
//      Preview mode compares the strict baseline shape. Production mode
//      verifies the locked schema, county response and reported coverage.
//   5. Drop in, in production mode only: /drop leads to the page, main.js,
//      drop.wasm, one kept cell with its streets, its ground, the weather
// It prints "live-check: N assertions, M failed" and exits 1 on any failure.
// A Drop in service that says "not now" is told as busy: a line of its own and
// a count at the end of the last line, neither passed nor failed.
// Before the checks it prints one run-id line, "live-check-run: <origin>
// ref=<ref|none> at=<ISO time>", which a merge's ledger row records.
//
//   node scripts/live-check.mjs <origin> [--cookie-jar <file>] [--bypass-header]
//        [--baseline <file | origin> | --record-baseline <file> | --production-contract]
//        [--ref <deployment id | head sha>]
//
// --cookie-jar     a Netscape cookie-jar file (curl -c); its cookies for the
//                  origin's host ride on every request (the share-link cookie).
// --bypass-header  sends x-vercel-protection-bypass with the value of the
//                  VERCEL_AUTOMATION_BYPASS_SECRET env var (never a flag value,
//                  so the secret stays out of the process list and the log).
// --baseline       where "master's reply" comes from: a JSON shape file (default
//                  scripts/live-check.baseline.01097.json) or, if it starts with
//                  http, an origin whose world_context reply is fetched live now
//                  (production serves master).
// --record-baseline  fetch world_context from <origin> and write its shape to
//                  the file, with the origin and time, then exit.
// --production-contract checks the current county reply against the locked
//                  contract and requires the map app's installed dependencies.
// --ref            what this run checked, printed in the run-id line (the
//                  preview's deployment id, dpl_..., or the PR head sha);
//                  "none" when not given.
//
// Preview mode runs with Node alone. See docs/PREVIEW-CHECK.md for both modes.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EXPECTED_TOOL_NAMES } from "../lib/mcp/expectedTools.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_BASELINE = path.join(HERE, "live-check.baseline.01097.json");
const UA = "groundtruth-live-check/1 (preview pass; https://github.com/jcdavis131/groundtruth)";
const FIPS = "01097";
// The MCP route can run for 60 seconds on the deployment.
const PRODUCTION_TIMEOUT_MS = 75_000;

// Drop in. The page is PAGE_PATH in lib/dropin/setting.ts; the cell and the weather are the ones of its own example
// place, asked in the page's own words (public/drop/net.js). The site keeps that cell for a week, then serves the old
// one while it makes a new one: a run costs the volunteers' map servers at most one cell, less than one visitor does.
const DROP_PAGE = "/drop/index.html";
const DROP_CELL = "/api/world/cell?cx=-9399&cy=3363";
const DROP_WEATHER = "/api/weather?lats=30.27&lons=-97.74";
const DROP_FILE_MS = 15_000;
/** The cell service repeats a failure for at least 8 s (FAILED_MS in lib/world/cell/service.ts), whatever time it names. */
const DROP_LEAST_WAIT_MS = 9_000;
/** The cell route may run for 60 seconds. */
const DROP_SERVICE_MS = 62_000;
/** For all of Drop in: with the old checks at their slowest the job still ends by itself, within its ten minutes. */
const DROP_TOTAL_MS = 200_000;
const DROP_LONGEST_WAIT_MS = 30_000;
const OLDEST_WEATHER_MS = 3 * 3_600_000;

/** Cookie header value for `host` from a Netscape cookie-jar text; "" when none match. */
export function cookieHeaderFor(jar, host) {
  const out = [];
  for (let line of jar.split(/\r?\n/)) {
    if (line.startsWith("#HttpOnly_")) line = line.slice("#HttpOnly_".length);
    else if (!line.trim() || line.startsWith("#")) continue;
    const f = line.split("\t");
    if (f.length < 7) continue;
    const dom = f[0].replace(/^\./, "").toLowerCase();
    const h = host.toLowerCase();
    if (h === dom || h.endsWith("." + dom)) out.push(`${f[5]}=${f[6]}`);
  }
  return out.join("; ");
}

/** The structure of a world_context reply: keys, each topic's keys and item count, coverageStatus. */
export function shapeOf(reply) {
  const topics = {};
  for (const [k, v] of Object.entries(reply.topics ?? {})) {
    if (v && typeof v === "object" && !Array.isArray(v) && Array.isArray(v.items)) {
      topics[k] = { keys: Object.keys(v).sort(), items: v.items.length };
    }
  }
  return {
    keys: Object.keys(reply).sort(),
    topics,
    coverageStatus: reply.coverageStatus && typeof reply.coverageStatus === "object" ? reply.coverageStatus.status ?? null : null,
  };
}

/** Differences between a baseline shape and a candidate shape, as sentences; [] when equal. */
export function diffShape(base, cand) {
  const d = [];
  for (const k of base.keys) if (!cand.keys.includes(k)) d.push(`top-level key "${k}" missing from the reply`);
  for (const k of cand.keys) if (!base.keys.includes(k)) d.push(`top-level key "${k}" is not in the baseline`);
  for (const [t, b] of Object.entries(base.topics)) {
    const c = cand.topics[t];
    if (!c) { d.push(`topic ${t}: absent from the reply`); continue; }
    if (b.items !== c.items) d.push(`topic ${t}: ${c.items} items, baseline ${b.items}`);
    if (b.keys.join() !== c.keys.join()) d.push(`topic ${t}: keys [${c.keys}] vs baseline [${b.keys}]`);
  }
  for (const t of Object.keys(cand.topics)) if (!base.topics[t]) d.push(`topic ${t}: not in the baseline`);
  if ((base.coverageStatus ?? null) !== (cand.coverageStatus ?? null)) d.push(`coverageStatus ${cand.coverageStatus} vs baseline ${base.coverageStatus}`);
  return d;
}

/** Where a 3xx points, for the failure text: "redirects to <host>". */
function redirectTarget(location, origin) {
  if (!location) return "(a redirect with no Location header)";
  try { return "redirects to " + new URL(location, origin).host; } catch { return "redirects to " + location; }
}

async function rpc(origin, headers, method, params, id, requireEnvelope = false) {
  const res = await fetch(origin + "/api/mcp", {
    method: "POST",
    ...(requireEnvelope ? { redirect: "manual", signal: AbortSignal.timeout(PRODUCTION_TIMEOUT_MS) } : {}),
    headers: { ...headers, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* the caller reports a non-JSON answer */ }
  if (requireEnvelope && json && (json.jsonrpc !== "2.0" || json.id !== id || Object.hasOwn(json, "error"))) {
    return { status: res.status, json: null, text, error: "invalid JSON-RPC success envelope" };
  }
  return { status: res.status, json, text };
}

async function worldReply(origin, headers, requireEnvelope = false) {
  const r = await rpc(origin, headers, "tools/call", { name: "world_context", arguments: { fips: FIPS } }, 4, requireEnvelope);
  const res = r.json?.result;
  if (requireEnvelope && res && Object.hasOwn(res, "isError") && typeof res.isError !== "boolean") {
    return { error: "world_context isError must be a boolean when present" };
  }
  if (r.status !== 200 || !res || res.isError) return { error: r.error ?? `HTTP ${r.status}${res?.isError ? ", isError: " + String(res.content?.[0]?.text).slice(0, 160) : ""}` };
  if (requireEnvelope) {
    const reply = res.structuredContent;
    return reply && typeof reply === "object" && !Array.isArray(reply) ? { reply } : { error: "missing structuredContent object in world_context" };
  }
  const reply = res.structuredContent ?? (() => { try { return JSON.parse(res.content[0].text); } catch { return null; } })();
  return reply ? { reply } : { error: "no structuredContent or JSON text in the reply" };
}

/** What a reply says went wrong: its status and, from a service, its own words, on one line. */
function said({ status, json, error }) {
  if (!status) return error;
  return `HTTP ${status}${typeof json?.error === "string" ? ": " + json.error.replace(/\s+/g, " ").slice(0, 160) : ""}`;
}

/**
 * Busy is not broken: a 429, the cell service's own 503 with a time to come back, or the 502 in which the weather
 * route passes on a 429 of Open-Meteo. A 503 without those words comes from the host and is a fault.
 */
const isBusy = ({ status, json }) => status === 429 || (status === 503 && json?.retryAfterS > 0) || (status === 502 && json?.status === 429);

/** Drop in, six checks. At most 8 requests: seven, and one repeat in the whole run for a request that failed. */
async function checkDropIn({ origin, headers, log, wait, check, tellBusy }) {
  const endsAt = Date.now() + DROP_TOTAL_MS;
  let repeats = 1;
  async function ask(path, mostMs) {
    for (;;) {
      const left = endsAt - Date.now();
      if (left <= 0) return { status: 0, error: "not asked, the time for these checks is used up" };
      let r;
      try {
        const res = await fetch(origin + path, { headers, redirect: "manual", signal: AbortSignal.timeout(Math.min(mostMs, left)) });
        const [type, bytes] = [res.headers.get("content-type") ?? "", new Uint8Array(await res.arrayBuffer())];
        r = { status: res.status, type, bytes, text: () => new TextDecoder().decode(bytes), location: res.headers.get("location"), json: null };
        if (/json/.test(type)) try { r.json = JSON.parse(r.text()); } catch { /* the check names what is missing */ }
      } catch (e) {
        r = { status: 0, error: String(e) };
      }
      // Asked sooner than this, a service would only say the same again.
      const waitMs = Math.max(DROP_LEAST_WAIT_MS, (Number(r.json?.retryAfterS) || 0) * 1000);
      if (!repeats || (r.status > 0 && r.status < 500) || isBusy(r) || waitMs > DROP_LONGEST_WAIT_MS) return r;
      repeats--;
      log(`drop in: ${path}: ${said(r)}; asked once more in ${waitMs / 1000} s`);
      await wait(waitMs);
    }
  }
  const file = async (name, path, faultOf) => {
    const r = await ask(path, DROP_FILE_MS);
    const fault = r.status === 200 ? faultOf(r) : said(r);
    check(name, !fault, fault);
  };
  // Only a service may say "not now". For a file that is a fault: nobody else has it.
  const service = async (name, path, faultOf) => {
    const r = await ask(path, DROP_SERVICE_MS);
    const fault = r.status === 200 ? faultOf(r) : said(r);
    if (isBusy(r)) tellBusy(name, fault);
    // The weather route turns to the US weather service only when Open-Meteo refuses. Told as passed, that would hide it.
    else if (!fault && r.json.source === "nws-api") tellBusy(name, "Open-Meteo refuses the site for now. The US weather service stands in here; nobody does outside the US");
    else check(name, !fault, fault);
  };

  const short = await ask("/drop", DROP_FILE_MS);
  const page = await ask(DROP_PAGE, DROP_FILE_MS);
  const to = short.status >= 300 && short.status < 400 && URL.canParse(short.location, origin + "/drop") ? new URL(short.location, origin + "/drop") : null;
  const lost = !to ? `/drop answers ${said(short)} and leads nowhere`
    : to.origin !== new URL(origin).origin || to.pathname !== DROP_PAGE ? `/drop leads to ${to}, not to ${DROP_PAGE}`
    : page.status !== 200 ? `${DROP_PAGE} answers ${said(page)}`
    : !page.text().includes("./main.js") ? `${DROP_PAGE} does not load main.js` : "";
  check("drop in: /drop leads to the page", !lost, lost);

  // A browser does not run a script that comes under another type.
  await file("drop in: main.js is there", "/drop/main.js", (r) =>
    !/^(text|application)\/javascript\b/i.test(r.type) ? `served as ${r.type || "nothing"}, not as JavaScript` : !r.text().includes("./drop.wasm") ? "it does not load drop.wasm" : "");
  await file("drop in: drop.wasm is there, as application/wasm", "/drop/drop.wasm", (r) =>
    !/^application\/wasm$/i.test(r.type) ? `served as ${r.type || "nothing"}, not as application/wasm` : !WebAssembly.validate(r.bytes) ? "it is not a whole wasm file" : "");

  await service("drop in: the kept cell -9399/3363 (Austin) has streets", DROP_CELL, ({ json }) =>
    !String(json?.data?.schema).startsWith("arxiviq.scene/") ? "the reply is not a city cell" : !(Array.isArray(json.data.roads) && json.data.roads.length) ? "it has no streets" : "");
  // The page's question for the ground outside the US. Inside, it asks USGS first and this only where USGS has nothing.
  await service("drop in: the ground of that cell has heights", `${DROP_CELL}&part=ground`, ({ json }) => {
    const heights = json?.data?.grid?.elevationsM;
    return String(json?.data?.schema).startsWith("arxiviq.terrain/") && Array.isArray(heights) && heights.length && heights.every(Number.isFinite) ? "" : "the reply has no ground heights, or not all";
  });
  await service("drop in: the weather there answers", DROP_WEATHER, ({ json }) => {
    const point = json?.data?.points?.[0];
    // A station that stands in for Open-Meteo may report the sky in words only (nwsPoint in app/api/weather/route.ts).
    const words = json?.source === "nws-api" && point?.conditions;
    if (!words && ![point?.tempC, point?.windMs, point?.weatherCode].some(Number.isFinite)) return "the reply has no reading";
    return Date.now() - Date.parse(point.time) <= OLDEST_WEATHER_MS ? "" : `the reading is of ${point.time}, too old for the weather of now`;
  });
}

/**
 * Run the checks. opts: origin, ref, baseline (a shape object), productionContract, cookieHeader, bypassSecret, log,
 * wait (ms, before a repeat). Returns { assertions, failures, busy, exitCode }.
 */
export async function liveCheck(opts) {
  const origin = opts.origin.replace(/\/+$/, "");
  const log = opts.log ?? console.log;
  const headers = { "user-agent": UA };
  if (opts.cookieHeader) headers.cookie = opts.cookieHeader;
  if (opts.bypassSecret) headers["x-vercel-protection-bypass"] = opts.bypassSecret;
  const assertions = [];
  const failures = [];
  const busy = [];
  const check = (name, ok, detail = "") => {
    assertions.push({ name, ok, detail });
    log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && detail ? ": " + detail : ""}`);
    if (!ok) failures.push(`${name}${detail ? ": " + detail : ""}`);
  };

  // The run id: the one line a merge's ledger row records.
  log(`live-check-run: ${origin} ref=${opts.ref || "none"} at=${new Date().toISOString()}`);

  // 1. front door
  try {
    // redirect: "manual". A protected preview with no credentials answers 302 to a
    // login page that has an <h1>; following it would report this origin as up.
    const r = await fetch(origin + "/", {
      headers: { ...headers, accept: "text/html" }, redirect: "manual",
      ...(opts.productionContract ? { signal: AbortSignal.timeout(PRODUCTION_TIMEOUT_MS) } : {}),
    });
    const html = await r.text();
    const moved = r.status >= 300 && r.status < 400;
    check("front door: GET / answers 200", r.status === 200, `HTTP ${r.status}${moved ? " " + redirectTarget(r.headers.get("location"), origin) : ""}`);
    check("front door: the server HTML has an <h1>", r.status === 200 && /<h1[\s>]/i.test(html), r.status === 200 ? "no <h1> in the HTML" : "page not served");
  } catch (e) {
    check("front door: GET / answers 200", false, String(e));
    check("front door: the server HTML has an <h1>", false, "page not fetched");
  }

  // 2. initialize
  let init;
  try { init = await rpc(origin, headers, "initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "live-check", version: "1" } }, 1, opts.productionContract); } catch (e) { init = { status: 0, json: null, error: String(e) }; }
  check("mcp: initialize answers 200 with a JSON-RPC result", init.status === 200 && !!init.json?.result, init.error ?? `HTTP ${init.status}`);
  const ins = init.json?.result?.instructions;
  check("mcp: initialize carries instructions", typeof ins === "string" && ins.trim().length > 0, "instructions missing or empty");

  // 3. tools/list
  let tools;
  try { tools = await rpc(origin, headers, "tools/list", {}, 2, opts.productionContract); } catch (e) { tools = { status: 0, json: null, error: String(e) }; }
  const list = tools.json?.result?.tools;
  const validList = Array.isArray(list) && list.every((tool) => typeof tool?.name === "string");
  check("mcp: tools/list answers 200 with a tools array", tools.status === 200 && validList, tools.error ?? `HTTP ${tools.status}${Array.isArray(list) && !validList ? ", malformed tool entry" : ""}`);
  if (validList) {
    const names = list.map((t) => t.name);
    const missing = EXPECTED_TOOL_NAMES.filter((n) => !names.includes(n));
    const extra = names.filter((n) => !EXPECTED_TOOL_NAMES.includes(n));
    const repeated = opts.productionContract ? names.filter((name, index) => names.indexOf(name) !== index) : [];
    check(`mcp: all ${EXPECTED_TOOL_NAMES.length} expected tool names are listed`, missing.length === 0, `missing: ${missing.join(", ")}`);
    check(opts.productionContract ? "mcp: each expected tool is listed without extras or duplicates" : "mcp: no tool outside EXPECTED_TOOL_NAMES is listed",
      extra.length === 0 && repeated.length === 0, repeated.length ? `duplicates: ${repeated.join(", ")}` : `unexpected: ${extra.join(", ")}`);
    const al = list.filter((t) => t._meta?.["anthropic/alwaysLoad"] === true).map((t) => t.name);
    check("mcp: alwaysLoad is on exactly world_context", al.length === 1 && al[0] === "world_context", `alwaysLoad on: [${al.join(", ")}]`);
  }

  // 4. world_context
  let w;
  try { w = await worldReply(origin, headers, opts.productionContract); } catch (e) { w = { error: String(e) }; }
  check(`world_context ${FIPS}: answers without isError`, !w.error, w.error);
  if (w.reply) {
    if (opts.productionContract) {
      const { productionWorldContract } = await import("./live-check-contract.mjs");
      const world = Array.isArray(list) ? list.filter((tool) => tool?.name === "world_context") : [];
      const { problems, coverage } = productionWorldContract({
        reply: w.reply,
        schema: world.length === 1 ? world[0].outputSchema : undefined,
        serverVersion: init.json?.result?.serverInfo?.version,
        fips: FIPS,
      });
      if (coverage.length) log(`world_context ${FIPS}: partial coverage: ${coverage.join("; ")}`);
      check(`world_context ${FIPS}: satisfies the locked production contract`, problems.length === 0, problems.join("; "));
    } else {
      const d = diffShape(opts.baseline, shapeOf(w.reply));
      check(`world_context ${FIPS}: same keys, item counts and coverageStatus as the baseline`, d.length === 0, d.join("; "));
    }
  }

  // 5. Drop in. Never on a preview: it has no kept cells, so each pull request would ask a volunteer's map server.
  if (opts.productionContract) {
    await checkDropIn({
      origin, headers, log, check, wait: opts.wait ?? ((ms) => new Promise((done) => setTimeout(done, ms))),
      tellBusy: (name, detail) => { busy.push(name); log(`busy ${name}: ${detail}`); },
    });
  }

  // The weekly workflow reads this line up to the bracket. Busy checks are in neither number.
  log(`live-check: ${assertions.length} assertions, ${failures.length} failed (${origin})${busy.length ? `, ${busy.length} busy (neither passed nor failed)` : ""}`);
  return { assertions, failures, busy, exitCode: failures.length ? 1 : 0 };
}

async function main(argv) {
  const args = argv.slice(2);
  const productionContract = args.includes("--production-contract");
  if (productionContract && (args.includes("--baseline") || args.includes("--record-baseline"))) {
    console.error("--production-contract cannot be combined with --baseline or --record-baseline");
    return 2;
  }
  const take = (flag) => { const i = args.indexOf(flag); if (i < 0) return undefined; const v = args[i + 1]; args.splice(i, 2); return v; };
  const jar = take("--cookie-jar");
  const baselineArg = take("--baseline");
  const record = take("--record-baseline");
  const ref = take("--ref");
  const useBypass = args.includes("--bypass-header");
  const origin = args.find((a) => /^https?:\/\//.test(a));
  if (!origin) { console.error("usage: node scripts/live-check.mjs <origin> [--cookie-jar <file>] [--bypass-header] [--baseline <file|origin> | --record-baseline <file> | --production-contract] [--ref <deployment id or head sha>]"); return 2; }
  const host = new URL(origin).hostname;
  const cookieHeader = jar ? cookieHeaderFor(fs.readFileSync(jar, "utf8"), host) : "";
  if (jar && !cookieHeader) console.error(`warning: the cookie jar has no cookie for ${host}`);
  const secret = process.env.VERCEL_AUTOMATION_BYPASS_SECRET?.trim();
  if (useBypass && !secret) { console.error("--bypass-header needs VERCEL_AUTOMATION_BYPASS_SECRET in the environment"); return 2; }
  const headersFor = (cookie, bypass) => ({ "user-agent": UA, ...(cookie ? { cookie } : {}), ...(bypass ? { "x-vercel-protection-bypass": bypass } : {}) });

  if (productionContract) {
    const r = await liveCheck({ origin, productionContract, cookieHeader, bypassSecret: useBypass ? secret : "", ref });
    return r.exitCode;
  }

  if (record) {
    const w = await worldReply(origin.replace(/\/+$/, ""), headersFor(cookieHeader, useBypass ? secret : ""));
    if (!w.reply) { console.error("could not record: " + w.error); return 1; }
    fs.writeFileSync(record, JSON.stringify({ recordedFrom: origin, recordedAt: new Date().toISOString(), fips: FIPS, shape: shapeOf(w.reply) }, null, 2) + "\n");
    console.log(`recorded the ${FIPS} shape from ${origin} to ${record}`);
    return 0;
  }

  let baseline;
  if (baselineArg && /^https?:\/\//.test(baselineArg)) {
    // Master's reply, live: the baseline origin (production) is not behind the preview's protection.
    const w = await worldReply(baselineArg.replace(/\/+$/, ""), headersFor("", ""));
    if (!w.reply) { console.error(`baseline origin ${baselineArg}: ${w.error}`); return 2; }
    baseline = shapeOf(w.reply);
  } else {
    const file = baselineArg ?? DEFAULT_BASELINE;
    if (!fs.existsSync(file)) { console.error(`no baseline at ${file}; pass --baseline <file|origin> or record one with --record-baseline`); return 2; }
    const j = JSON.parse(fs.readFileSync(file, "utf8"));
    baseline = j.shape ?? j;
  }
  const r = await liveCheck({ origin, baseline, cookieHeader, bypassSecret: useBypass ? secret : "", ref });
  return r.exitCode;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv).then((c) => { process.exitCode = c; }, (e) => { console.error(e); process.exitCode = 2; });
}
