import { readFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { jsonError, UpstreamError } from "@/lib/server/upstream";
import { readMapReply } from "@/lib/world/cell/osm";
import { buildScene, fitScene } from "@/lib/world/cell/scene";
import { PAGE_PATH } from "../lib/dropin/setting";
import { EXPECTED_TOOL_NAMES } from "../lib/mcp/expectedTools.mjs";
import lock from "../lib/mcp/server.lock.json";
import { WORLD_OUTPUT_SCHEMA } from "../lib/mcp/worldSchema";
import { createNet, memoryCache } from "../public/drop/net.js";
import { cookieHeaderFor, diffShape, liveCheck, shapeOf } from "./live-check.mjs";

// Drop in on the made-up site: the page's own files, a cell from the service's own scene builder, and a ground and a
// weather reply in the form of their routes. A test changes one answer by its address; a list is given out in turn.
interface Answer { status?: number; type?: string; headers?: Record<string, string>; body?: string | Uint8Array; never?: boolean }
const file = (path: string) => readFileSync(new URL(`../public/drop/${path}`, import.meta.url));
const json = (data: unknown, status = 200, headers = {}): Answer => ({ status, type: "application/json", body: JSON.stringify(data), headers });
const CELL = "/api/world/cell?cx=-9399&cy=3363";
const GROUND = `${CELL}&part=ground`;
const WEATHER = "/api/weather?lats=30.27&lons=-97.74";
const recorded = readMapReply(JSON.parse(readFileSync(new URL("../lib/world/cell/__tests__/austin.json", import.meta.url), "utf8")));
const scene = JSON.parse(fitScene(buildScene({ cx: -9399, cy: 3363 }, recorded.elements, { observedAt: recorded.observedAt, at: 1_798_000_000_000, broken: 0 }))!);
const ground = { schema: "arxiviq.terrain/1", status: "ready", grid: { width: 2, height: 2, bbox: [-97.75, 30.267, -97.74, 30.276], elevationsM: [150.2, 151, 149.8, 150] } };
const reading = (more = {}) => ({ time: new Date(Date.now() - 600_000).toISOString(), tempC: 21, windMs: 3, weatherCode: 1, ...more });
const weather = (point: object, source = "open-meteo") => json({ source, cacheAge: 0, data: { points: [point], count: 1 } });
const DROP = (): Record<string, Answer | Answer[]> => ({
  "/drop": { status: 307, headers: { location: PAGE_PATH } },
  "/drop/index.html": { type: "text/html; charset=utf-8", body: file("index.html") },
  "/drop/main.js": { type: "application/javascript; charset=utf-8", body: file("main.js") },
  "/drop/drop.wasm": { type: "application/wasm", body: file("drop.wasm") },
  [CELL]: json({ data: scene }),
  [GROUND]: json({ data: ground }),
  [WEATHER]: weather(reading()),
});

// A stubbed preview: a node http server that answers what the check asks for.
// Every knob below breaks exactly one of its answers.
interface Knobs {
  tools?: string[];
  alwaysLoad?: string[];
  h1?: boolean;
  instructions?: string | null;
  worldStatus?: string;
  worldItems?: number;
  worldReply?: object;
  worldSchema?: object;
  serverVersion?: string;
  worldError?: unknown;
  rpcOverrides?: Record<string, object>;
  rpcRedirect?: string;
  requireCookie?: string;
  requireBypass?: string;
  frontRedirectTo?: string;
  drop?: Record<string, Answer | Answer[]>;
}

const WORLD = (items: number, status: string) => ({
  schemaVersion: "world/2",
  topics: {
    identity: { items: Array.from({ length: items }, (_, i) => ({ fact: `f${i}` })) },
    hazards: { items: [{ fact: "h" }], missing: [{ code: "not_published" }] },
  },
  coverageStatus: { status, basis: ["x"] },
});

function stub(k: Knobs = {}) {
  const seen: http.IncomingHttpHeaders[] = [];
  const asked: string[] = [];
  const drop = { ...DROP(), ...k.drop };
  const server = http.createServer((req, res) => {
    seen.push(req.headers);
    asked.push(`${req.method} ${req.url}`);
    if (k.requireCookie && !String(req.headers.cookie ?? "").includes(k.requireCookie)) { res.writeHead(401).end("no"); return; }
    if (k.requireBypass && req.headers["x-vercel-protection-bypass"] !== k.requireBypass) { res.writeHead(401).end("no"); return; }
    if (req.method === "GET" && req.url === "/") {
      // A protected preview with no credentials: Vercel answers 302 to its login page.
      if (k.frontRedirectTo) { res.writeHead(302, { location: k.frontRedirectTo, "content-type": "text/html" }).end("<html><body><h1>Redirecting</h1></body></html>"); return; }
      res.writeHead(200, { "content-type": "text/html" }).end(k.h1 === false ? "<html><body><p>hi</p></body></html>" : "<html><body><h1><button>Embedding Atlas</button></h1></body></html>");
      return;
    }
    const known = drop[req.url!];
    if (req.method === "GET" && known) {
      const a = Array.isArray(known) ? (known.length > 1 ? known.shift()! : known[0]) : known;
      if (!a.never) res.writeHead(a.status ?? 200, { ...(a.type ? { "content-type": a.type } : {}), ...a.headers }).end(a.body);
      return;
    }
    if (k.rpcRedirect) { res.writeHead(307, { location: k.rpcRedirect }).end(); return; }
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const m = JSON.parse(body || "{}");
      const ok = (result: unknown) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result, ...k.rpcOverrides?.[m.method] }));
      if (m.method === "initialize") {
        const r: Record<string, unknown> = { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "eye", version: k.serverVersion ?? lock.history.at(-1)!.serverVersion } };
        if (k.instructions !== null) r.instructions = k.instructions ?? "eye is a read-only map.";
        ok(r);
      } else if (m.method === "tools/list") {
        const names = k.tools ?? [...EXPECTED_TOOL_NAMES];
        ok({ tools: names.map((n) => ({ name: n, inputSchema: { type: "object" }, ...((k.alwaysLoad ?? ["world_context"]).includes(n) ? { _meta: { "anthropic/alwaysLoad": true } } : {}), ...(n === "world_context" && k.worldSchema ? { outputSchema: k.worldSchema } : {}) })) });
      } else if (m.method === "tools/call") {
        const reply = k.worldReply ?? WORLD(k.worldItems ?? 3, k.worldStatus ?? "partial");
        ok({ content: [{ type: "text", text: JSON.stringify(reply) }], structuredContent: reply, isError: Object.hasOwn(k, "worldError") ? k.worldError : false });
      } else res.writeHead(400).end("{}");
    });
  });
  return new Promise<{ origin: string; seen: http.IncomingHttpHeaders[]; asked: string[]; close: () => Promise<void> }>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve({ origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, asked, close: () => new Promise((r) => { server.close(() => r()); server.closeAllConnections(); }) })),
  );
}

// A second server standing in for vercel.com/login: 200 and an <h1>.
function loginPage() {
  const server = http.createServer((_req, res) => { res.writeHead(200, { "content-type": "text/html" }).end("<html><body><h1>Log in to Vercel</h1></body></html>"); });
  return new Promise<{ origin: string; close: () => Promise<void> }>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve({ origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => new Promise((r) => server.close(() => r())) })),
  );
}

const baseline = shapeOf(WORLD(3, "partial"));
const closers: Array<() => Promise<void>> = [];
afterEach(async () => { while (closers.length) await closers.pop()!(); });
async function run(k: Knobs = {}, extra: Record<string, unknown> = {}) {
  const s = await stub(k);
  closers.push(s.close);
  const out = await liveCheck({ origin: s.origin, baseline, log: () => {}, ...extra });
  return { ...out, seen: s.seen, asked: s.asked };
}

describe("live-check against a stubbed preview", () => {
  it("passes on the full tool set and prints an assertion count", async () => {
    const r = await run();
    expect(r.failures).toEqual([]);
    expect(r.assertions.length).toBeGreaterThanOrEqual(8);
    expect(r.exitCode).toBe(0);
  });

  it("fails when one tool name is missing, and names it", async () => {
    const r = await run({ tools: EXPECTED_TOOL_NAMES.filter((n) => n !== "place_fabric") });
    expect(r.exitCode).toBe(1);
    expect(r.failures.join("\n")).toContain("place_fabric");
  });

  it("fails on an unexpected extra tool", async () => {
    const r = await run({ tools: [...EXPECTED_TOOL_NAMES, "surprise_tool"] });
    expect(r.exitCode).toBe(1);
    expect(r.failures.join("\n")).toContain("surprise_tool");
  });

  it("fails when alwaysLoad is on another tool or missing from world_context", async () => {
    expect((await run({ alwaysLoad: ["world_context", "pulse"] })).exitCode).toBe(1);
    expect((await run({ alwaysLoad: [] })).exitCode).toBe(1);
  });

  it("fails without the front-door h1 and without initialize instructions", async () => {
    expect((await run({ h1: false })).failures.join("\n")).toMatch(/h1/);
    expect((await run({ instructions: null })).failures.join("\n")).toMatch(/instructions/);
  });

  it("does not follow a redirect on /: a 302 to a page with an <h1> fails both front-door assertions and names the Location host", async () => {
    const login = await loginPage();
    closers.push(login.close);
    const r = await run({ frontRedirectTo: login.origin + "/login" });
    const front = r.assertions.filter((a: { name: string }) => a.name.startsWith("front door"));
    expect(front.map((a: { ok: boolean }) => a.ok)).toEqual([false, false]);
    expect(front[0].detail).toMatch(/302/);
    expect(r.exitCode).toBe(1);
    expect(r.failures.join("\n")).toContain(new URL(login.origin).host);
  });

  it("fails when the world_context shape moves from the baseline", async () => {
    expect((await run({ worldItems: 2 })).failures.join("\n")).toMatch(/identity/);
    expect((await run({ worldStatus: "complete" })).failures.join("\n")).toMatch(/coverageStatus/);
  });

  it("sends the cookie jar and the bypass header when given, and fails on a 401 without them", async () => {
    const jar = ".127.0.0.1\tTRUE\t/\tFALSE\t0\t_vercel_jwt\tabc123\n";
    const ok = await run({ requireCookie: "_vercel_jwt=abc123" }, { cookieHeader: cookieHeaderFor(jar, "127.0.0.1") });
    expect(ok.exitCode).toBe(0);
    expect((await run({ requireCookie: "_vercel_jwt=abc123" })).exitCode).toBe(1);
    const b = await run({ requireBypass: "s3" }, { bypassSecret: "s3" });
    expect(b.exitCode).toBe(0);
  });
});

const citedItem = (fact: string, value: string | number, sourceId = "fema-nri") => ({
  fact, value, sourceId, publisher: "Publisher", upstreamUrl: "https://example.gov/data",
  retrievedAt: "2026-11-30T00:00:00Z", link: "https://www.arxiviq.com/api/data", note: "no record-level URL: summary",
});
const cut = { status: "partial", basis: [{ code: "cut_by_max_records", text: "3 of 4 shown" }] };
const absent = {
  items: [],
  missing: [{ code: "not_in_release", action: "abstain", what: "publisher reading", reason: "no row in the current release" }],
  coverageStatus: { status: "partial", basis: [{ code: "not_in_release", text: "publisher reading: no row" }] },
};
type Section = { items: object[]; missing?: object[]; coverageStatus?: { status: string; basis: { code: string; text: string }[] } };
function countyReply() {
  const topics: Record<string, Section> = {
    identity: { items: [{ ...citedItem("county", "Mobile County, AL", "census-tigerweb"), code: "01097" }] },
    fabric: structuredClone(absent),
    hazards: { items: [citedItem("FEMA NRI expected annual loss", 1)], coverageStatus: structuredClone(cut) },
    economy: { items: [citedItem("jobs", 1000, "bls-qcew")] },
    vulnerability: { items: [citedItem("index", 0.5, "cdc-svi")] },
    institutions: structuredClone(absent),
    water: structuredClone(absent),
    freshness: { items: [citedItem("next scheduled release", "Monthly release")] },
  };
  return {
    schemaVersion: "world/2", place: { kind: "county", countyFips: "01097" }, topics,
    limits: { maxBytes: 40_000, maxRecords: 3 }, note: "A county reply.", coverageStatus: structuredClone(cut),
  };
}

const execute = promisify(execFile);
const script = fileURLToPath(new URL("./live-check.mjs", import.meta.url));

describe("live-check against a stubbed production contract", () => {
  async function production(reply: object = countyReply(), knobs: Knobs = {}) {
    return run({ worldReply: reply, worldSchema: WORLD_OUTPUT_SCHEMA, ...knobs }, { productionContract: true });
  }

  it("accepts variable live counts, a sourced zero and optional coverage while preview comparison stays strict", async () => {
    const earlier = countyReply();
    const current = countyReply();
    earlier.topics.freshness.coverageStatus = structuredClone(cut);
    current.topics.hazards.items.push(citedItem("NWS alerts touching the box", 0, "nws-api"));
    expect((await production(earlier)).failures).toEqual([]);
    const accepted = await production(current);
    expect(accepted.assertions).toHaveLength(16);
    expect(accepted.exitCode).toBe(0);
    const strict = await run({ worldReply: current }, { baseline: shapeOf(earlier) });
    expect(strict.failures.join("\n")).toMatch(/hazards.*2 items.*freshness.*keys/);
  });

  it("rejects a missing or changed advertised schema and the wrong server version", async () => {
    expect((await production(undefined, { worldSchema: undefined })).failures.join()).toContain("outputSchema does not match");
    expect((await production(undefined, { worldSchema: { ...WORLD_OUTPUT_SCHEMA, title: "Changed" } })).failures.join()).toContain("outputSchema does not match");
    expect((await production(undefined, { serverVersion: "0.0.0" })).failures.join()).toContain("MCP server version");
  });

  it("checks the requested county, world version and Census identity", async () => {
    const wrongCounty = countyReply();
    wrongCounty.place.countyFips = "01099";
    expect((await production(wrongCounty)).failures.join()).toContain("expected county FIPS 01097");
    const wrongType = countyReply();
    wrongType.place.kind = "state";
    expect((await production(wrongType)).failures.join()).toContain("expected county FIPS 01097");
    const wrongWorld = { ...countyReply(), schemaVersion: "world/99" };
    expect((await production(wrongWorld)).failures.join()).toContain("schemaVersion");
    const noCountyIdentity = countyReply();
    noCountyIdentity.topics.identity.items = [citedItem("county", "Mobile County, AL")];
    expect((await production(noCountyIdentity)).failures.join()).toContain("missing sourced Census county identity");
  });

  it("rejects missing topics, missing item arrays and items without receipts", async () => {
    const noTopic = countyReply();
    delete noTopic.topics.hazards;
    expect((await production(noTopic)).failures.join()).toContain("missing topic hazards");
    const noArray = countyReply();
    expect((await production({ ...noArray, topics: { ...noArray.topics, hazards: {} } })).failures.join()).toContain("items");
    const noReceipt = countyReply();
    noReceipt.topics.hazards.items = [{ fact: "hazard", value: 1 }];
    expect((await production(noReceipt)).failures.join()).toContain("sourceId");
  });

  it("requires substantive data and an explanation for empty sections", async () => {
    const empty = countyReply();
    empty.topics.hazards = { items: [] };
    expect((await production(empty)).failures.join()).toContain("topic hazards is empty without a coverage explanation");
    empty.topics.hazards.coverageStatus = { status: "partial", basis: [{ code: "stale", text: "older than cadence" }] };
    expect((await production(empty)).failures.join()).toContain("topic hazards is empty without a coverage explanation");
    const truncated = { ...empty, truncated: { droppedItems: 1 } };
    expect((await production(truncated)).failures.join()).toContain("topic hazards is empty without a coverage explanation");
    truncated.coverageStatus.basis.push({ code: "cut_by_byte_cap", text: "reply capped at 40000 bytes" });
    expect((await production(truncated)).exitCode).toBe(0);
    truncated.topics.water = { items: [] };
    const tooFewDropped = await production(truncated);
    expect(tooFewDropped.failures.join()).toContain("topic hazards is empty without a coverage explanation");
    expect(tooFewDropped.failures.join()).toContain("topic water is empty without a coverage explanation");
    truncated.truncated.droppedItems = 2;
    expect((await production(truncated)).exitCode).toBe(0);
    const bare = countyReply();
    for (const name of Object.keys(bare.topics)) {
      if (name !== "identity" && name !== "freshness") bare.topics[name] = structuredClone(absent);
    }
    expect((await production(bare)).failures.join()).toContain("no substantive sourced data");
    bare.topics.hazards.items.push(citedItem("blank claim", "  "));
    bare.topics.hazards.items.push({ ...citedItem("catalogue claim", 1, "eye-catalog"), kind: "about-eye" });
    expect((await production(bare)).failures.join()).toContain("no substantive sourced data");
    bare.topics.hazards.items.push(citedItem("answered earthquake count", 0, "usgs-earthquakes"));
    expect((await production(bare)).exitCode).toBe(0);
  });

  it("requires consistent typed coverage including missing-code basis and top-level coverage", async () => {
    const fakeComplete = countyReply();
    fakeComplete.topics.fabric.coverageStatus!.status = "complete";
    expect((await production(fakeComplete)).failures.join()).toContain("coverageStatus/status");
    const missingWithoutCoverage = countyReply();
    delete missingWithoutCoverage.topics.fabric.coverageStatus;
    expect((await production(missingWithoutCoverage)).failures.join()).toContain("coverageStatus");
    const mismatched = countyReply();
    mismatched.topics.fabric.coverageStatus = structuredClone(cut);
    expect((await production(mismatched)).failures.join()).toContain("basis omits missing code not_in_release");
    const noSummary: Partial<ReturnType<typeof countyReply>> = countyReply();
    delete noSummary.coverageStatus;
    expect((await production(noSummary)).failures.join()).toContain("lacks reply coverageStatus");
    const truncated = { ...noSummary, truncated: { droppedItems: 1 } };
    expect((await production(truncated)).failures.join()).toContain("coverageStatus");
    const invalidAbsence = countyReply();
    invalidAbsence.topics.fabric.missing = [{ ...absent.missing[0], action: "retry" }];
    expect((await production(invalidAbsence)).failures.join()).toContain("action");
  });

  it.each([["failed", "retry"], ["timeout", "retry"], ["no_citation", "none"], ["not_loaded", "narrow"]])("flags operational %s in missing or either coverage basis", async (code, action) => {
    const topicMissing = countyReply();
    topicMissing.topics.hazards.missing = [{ code, action, what: "hazard source", reason: "unavailable" }];
    topicMissing.topics.hazards.coverageStatus = { status: "partial", basis: [{ code, text: "hazard source" }] };
    expect((await production(topicMissing)).failures.join()).toContain(`topic hazards reports ${code}`);
    delete topicMissing.topics.hazards.missing;
    expect((await production(topicMissing)).failures.join()).toContain(`topic hazards reports ${code}`);
    const globalBasis = countyReply();
    globalBasis.coverageStatus.basis.push({ code, text: "global upstream failure" });
    expect((await production(globalBasis)).failures.join()).toContain(`reply coverage reports ${code}`);
  });

  it("rejects error envelopes even if isError is false", async () => {
    expect((await production(undefined, { worldError: true })).failures.join()).toContain("isError");
    const error = { error: "unavailable", code: "internal_error", category: "server", retryable: true, remediation: "retry" };
    expect((await production(error)).failures.join()).toContain("without an error envelope");
  });

  it.each([0, null, "", "false"])("rejects non-boolean isError %j in production", async (worldError) => {
    const result = await production(undefined, { worldError });
    expect(result.exitCode).toBe(1);
    expect(result.failures.join()).toContain("isError must be a boolean when present");
  });

  it("accepts an omitted isError in production and preserves preview handling of a falsy flag", async () => {
    expect((await production(undefined, { worldError: undefined })).exitCode).toBe(0);
    expect((await run({ worldError: 0 })).exitCode).toBe(0);
  });

  it.each([
    ["initialize", { jsonrpc: "1.0" }],
    ["tools/list", { id: 999 }],
    ["tools/call", { error: { code: -32603, message: "ambiguous reply" } }],
  ] as const)("rejects invalid JSON-RPC success envelopes for %s", async (method, overrides) => {
    const failed = await production(undefined, { rpcOverrides: { [method]: overrides } });
    expect(failed.exitCode).toBe(1);
    expect(failed.failures.join()).toContain("invalid JSON-RPC success envelope");
  });

  it("checks the requested deployment without following MCP redirects", async () => {
    const otherHost = await stub({ worldReply: countyReply(), worldSchema: WORLD_OUTPUT_SCHEMA });
    closers.push(otherHost.close);
    const failed = await production(undefined, { rpcRedirect: `${otherHost.origin}/api/mcp` });
    expect(failed.exitCode).toBe(1);
    expect(failed.failures.join()).toContain("HTTP 307");
    expect(otherHost.seen).toHaveLength(0);
  });

  it("requires structuredContent even when the legacy JSON text is valid", async () => {
    const reply = countyReply();
    const rpcOverrides = { "tools/call": { result: { content: [{ type: "text", text: JSON.stringify(reply) }] } } };
    expect((await production(reply, { rpcOverrides })).failures.join()).toContain("missing structuredContent object");
    expect((await run({ rpcOverrides }, { baseline: shapeOf(reply) })).exitCode).toBe(0);
  });

  it("rejects duplicate tool names in production", async () => {
    const names = [...EXPECTED_TOOL_NAMES, "place_fabric"];
    const result = await production(undefined, { tools: names });
    expect(result.exitCode).toBe(1);
    expect(result.failures.join()).toContain("duplicates: place_fabric");
  });

  it.each(["--baseline", "--record-baseline"])("rejects %s in production mode before making requests", async (flag) => {
    await expect(execute(process.execPath, [script, "http://127.0.0.1:9", "--production-contract", flag, "unused.json"])).rejects.toMatchObject({
      code: 2, stderr: expect.stringContaining("cannot be combined"),
    });
  });

  it("runs the production CLI and propagates green and red native exits", async () => {
    const green = await stub({ worldReply: countyReply(), worldSchema: WORLD_OUTPUT_SCHEMA });
    closers.push(green.close);
    const output = await execute(process.execPath, [script, green.origin, "--production-contract"]);
    expect(output.stdout).toMatch(/live-check: 16 assertions, 0 failed/);
    expect(output.stdout).toContain("cut_by_max_records");
    const red = await stub({ worldReply: countyReply(), worldSchema: WORLD_OUTPUT_SCHEMA, serverVersion: "0.0.0" });
    closers.push(red.close);
    await expect(execute(process.execPath, [script, red.origin, "--production-contract"])).rejects.toMatchObject({
      code: 1, stdout: expect.stringContaining("live-check: 16 assertions, 1 failed"),
    });
  });
});

describe("live-check of Drop in, on the live site only", () => {
  const OLD = [
    "front door: GET / answers 200",
    "front door: the server HTML has an <h1>",
    "mcp: initialize answers 200 with a JSON-RPC result",
    "mcp: initialize carries instructions",
    "mcp: tools/list answers 200 with a tools array",
    `mcp: all ${EXPECTED_TOOL_NAMES.length} expected tool names are listed`,
    "mcp: each expected tool is listed without extras or duplicates",
    "mcp: alwaysLoad is on exactly world_context",
    "world_context 01097: answers without isError",
    "world_context 01097: satisfies the locked production contract",
  ];
  const NEW = {
    page: "drop in: /drop leads to the page",
    program: "drop in: main.js is there",
    engine: "drop in: drop.wasm is there, as application/wasm",
    cell: "drop in: the kept cell -9399/3363 (Austin) has streets",
    ground: "drop in: the ground of that cell has heights",
    weather: "drop in: the weather there answers",
  };
  const OLD_ASKED = ["GET /", "POST /api/mcp", "POST /api/mcp", "POST /api/mcp"];
  const NEW_ASKED = ["GET /drop", "GET /drop/index.html", "GET /drop/main.js", "GET /drop/drop.wasm", `GET ${CELL}`, `GET ${GROUND}`, `GET ${WEATHER}`];

  async function live(drop: Knobs["drop"] = {}, whileWaiting = () => {}) {
    const [lines, waits]: [string[], number[]] = [[], []];
    const r = await run({ worldReply: countyReply(), worldSchema: WORLD_OUTPUT_SCHEMA, drop },
      { productionContract: true, log: (l: string) => lines.push(l), wait: async (ms: number) => { waits.push(ms); whileWaiting(); } });
    return { ...r, lines, waits, names: r.assertions.map((a: { name: string }) => a.name), summary: lines.at(-1)! };
  }
  const refusal = (status: number, error: string, retryAfterS: number) => json({ error, retryAfterS }, status, { "retry-after": String(retryAfterS) });
  // What /api/weather makes of a refusal by Open-Meteo, by its own function.
  const quota = async () => {
    const reply = jsonError(new UpstreamError("open-meteo", 429, 'open-meteo 429: {"reason":"Daily API request limit exceeded. Please try again tomorrow.","error":true}'));
    return json(await reply.json(), reply.status);
  };

  it("comes after the old checks, which keep their order and wording, with one request for each of its files and replies", async () => {
    const r = await live();
    expect(r.failures).toEqual([]);
    expect(r.names).toEqual([...OLD, ...Object.values(NEW)]);
    expect(r.asked).toEqual([...OLD_ASKED, ...NEW_ASKED]);
    expect([r.busy, r.waits, r.exitCode]).toEqual([[], [], 0]);
    expect(r.summary).toMatch(/^live-check: 16 assertions, 0 failed \(http:\S+\)$/);
  });

  it("asks a preview nothing new: it has no kept cells, so each pull request would send a question to a volunteer's map server", async () => {
    const lines: string[] = [];
    const r = await run({}, { log: (l: string) => lines.push(l) });
    expect(r.exitCode).toBe(0);
    expect(r.asked).toEqual(OLD_ASKED);
    expect(lines.join("\n")).not.toMatch(/drop|busy/i);
    expect(lines.at(-1)).toMatch(/^live-check: 10 assertions, 0 failed \(http:\S+\)$/);
  });

  it("asks the words the page itself asks", async () => {
    const asked: string[] = [];
    const net = createNet({
      cache: memoryCache(), wait: async () => {},
      fetch: async (url: string) => {
        asked.push(url);
        if (url === CELL) return Response.json({ data: scene });
        if (url === GROUND) return Response.json({ data: ground });
        if (url === WEATHER) return Response.json({ source: "open-meteo", data: { points: [reading()] } });
        // In the US the page asks USGS first, then the site's route to it. Where they have nothing, and everywhere else, it asks for the ground of the cell.
        if (url.startsWith("/api/world/terrain?")) return Response.json({ data: { schema: "arxiviq.terrain/1", status: "unavailable", notes: ["USGS did not return bare-earth elevation samples"] } });
        return new Response(null, { status: 404 });
      },
    });
    const got = await net.cell({ cx: -9399, cy: 3363, lat: 30.2715, lon: -97.7444, radius: 560 });
    expect([got.about.noRoads, got.about.ground, got.about.heights]).toEqual([false, "tiles", "ready"]);
    // The page's own example, EXAMPLE in public/drop/main.js.
    expect((await net.weather(30.2672, -97.7431)).words).toBe("Partly cloudy");
    expect(asked).toEqual(expect.arrayContaining([CELL, GROUND, WEATHER]));
  });

  const notWasm = { type: "application/wasm" };
  const faults: [string, string, Record<string, Answer>, RegExp][] = [
    ["page", "/drop is gone", { "/drop": { status: 404 } }, /\/drop answers HTTP 404/],
    ["page", "/drop shows the page itself, where its links lead nowhere", { "/drop": { type: "text/html", body: file("index.html") } }, /\/drop answers HTTP 200/],
    ["page", "/drop leads elsewhere", { "/drop": { status: 307, headers: { location: "/breakwater/" } } }, /leads to \S+\/breakwater\/, not to \/drop\/index\.html/],
    ["page", "/drop leads to another site", { "/drop": { status: 307, headers: { location: "https://elsewhere.example/drop/index.html" } } }, /leads to https:\/\/elsewhere\.example/],
    ["page", "the page is gone", { "/drop/index.html": { status: 404 } }, /\/drop\/index\.html answers HTTP 404/],
    ["page", "the page is another one", { "/drop/index.html": { type: "text/html", body: "<h1>Hello</h1>" } }, /does not load main\.js/],
    ["page", "/drop leads to no address at all", { "/drop": { status: 307, headers: { location: "http://" } } }, /\/drop answers HTTP 307 and leads nowhere/],
    ["page", "the page is refused", { "/drop/index.html": { status: 429 } }, /\/drop\/index\.html answers HTTP 429/],
    ["program", "main.js is refused: only a service may be busy", { "/drop/main.js": { status: 429 } }, /HTTP 429/],
    ["engine", "drop.wasm is refused", { "/drop/drop.wasm": { status: 429 } }, /HTTP 429/],
    ["program", "main.js is gone", { "/drop/main.js": { status: 404 } }, /HTTP 404/],
    ["program", "main.js is a web page", { "/drop/main.js": { type: "text/html", body: file("main.js") } }, /served as text\/html/],
    ["program", "main.js is empty", { "/drop/main.js": { type: "application/javascript", body: "" } }, /does not load drop\.wasm/],
    ["engine", "drop.wasm is gone", { "/drop/drop.wasm": { status: 404 } }, /HTTP 404/],
    ["engine", "drop.wasm has another type", { "/drop/drop.wasm": { type: "application/octet-stream", body: file("drop.wasm") } }, /served as application\/octet-stream/],
    ["engine", "drop.wasm is something else", { "/drop/drop.wasm": { ...notWasm, body: "<h1>Hello</h1>" } }, /not a whole wasm file/],
    ["engine", "drop.wasm is cut short", { "/drop/drop.wasm": { ...notWasm, body: file("drop.wasm").subarray(0, 500_000) } }, /not a whole wasm file/],
    ["cell", "the cell is refused as a wrong question", { [CELL]: json({ error: "part can only be ground." }, 400) }, /HTTP 400: part can only be ground\./],
    ["cell", "the cell is empty", { [CELL]: json({ data: { ...scene, roads: [] } }) }, /no streets/],
    ["cell", "the cell is not a cell", { [CELL]: { type: "text/html", body: "<h1>Hello</h1>" } }, /not a city cell/],
    ["ground", "there is no ground", { [GROUND]: json({ data: { ...ground, status: "unavailable", grid: null } }) }, /no ground heights/],
    ["ground", "the ground has holes", { [GROUND]: json({ data: { ...ground, grid: { ...ground.grid, elevationsM: [1, null, 2, 3] } } }) }, /no ground heights/],
    ["ground", "the ground has no heights at all", { [GROUND]: json({ data: { ...ground, grid: { ...ground.grid, elevationsM: [] } } }) }, /no ground heights/],
    ["ground", "the ground is the cell", { [GROUND]: json({ data: scene }) }, /no ground heights/],
    ["weather", "the weather source is down", { [WEATHER]: json({ error: "open-meteo 500: oops", upstream: "open-meteo", status: 500 }, 502) }, /HTTP 502: open-meteo 500: oops/],
    ["weather", "the stand-in has no reading either", { [WEATHER]: weather({ time: null }, "nws-api") }, /no reading/],
    ["weather", "Open-Meteo sends words only, which it never does", { [WEATHER]: weather(reading({ tempC: null, windMs: null, weatherCode: null, conditions: "Cloudy" })) }, /no reading/],
    ["weather", "the weather is empty", { [WEATHER]: weather(reading({ tempC: null, windMs: null, weatherCode: null })) }, /no reading/],
    ["weather", "the weather is of yesterday", { [WEATHER]: weather(reading({ time: new Date(Date.now() - 86_400_000).toISOString() })) }, /of \S+Z, too old/],
  ];
  it.each(faults)("fails on the %s alone when %s, and says so", async (which, _what, drop, sentence) => {
    const r = await live(drop);
    expect(r.failures).toHaveLength(1);
    expect(r.failures[0].startsWith(`${NEW[which as keyof typeof NEW]}: `), r.failures[0]).toBe(true);
    expect(r.failures[0]).toMatch(sentence);
    expect(r.lines).toContain(`FAIL ${r.failures[0]}`);
    expect(r.names).toEqual([...OLD, ...Object.values(NEW)]);
    expect([r.busy, r.exitCode]).toEqual([[], 1]);
    expect(r.summary).toMatch(/^live-check: 16 assertions, 1 failed \(/);
  });

  const busy: [string, string, () => Promise<Record<string, Answer>>, RegExp][] = [
    ["cell", "this address had its share", async () => ({ [CELL]: refusal(429, "Too many new cells at once.", 40) }), /HTTP 429: Too many new cells at once\./],
    ["cell", "the map services rest", async () => ({ [CELL]: refusal(503, "The public map services are resting. Try again shortly.", 12) }), /HTTP 503: The public map services are resting/],
    ["ground", "too many grounds are on their way", async () => ({ [GROUND]: refusal(503, "Too many new cells are being built. Try again shortly.", 5) }), /HTTP 503: Too many new cells/],
    ["weather", "this address had its share", async () => ({ [WEATHER]: refusal(429, "Too many new places at once. Ask again in 9 s.", 9) }), /HTTP 429: Too many new places/],
    ["weather", "Open-Meteo refuses the site's address", async () => ({ [WEATHER]: await quota() }), /HTTP 502: open-meteo 429: .*Daily API request limit exceeded/],
    ["weather", "the US weather service stands in for Open-Meteo", async () => ({ [WEATHER]: weather(reading({ weatherCode: null, station: "KATT" }), "nws-api") }), /Open-Meteo refuses.*outside the US/],
    // nwsPoint in app/api/weather/route.ts lets a station through that reports the sky in words and measures nothing.
    ["weather", "the station that stands in reports only words", async () => ({ [WEATHER]: weather(reading({ tempC: null, windMs: null, weatherCode: null, station: "KATT", conditions: "Cloudy" }), "nws-api") }), /Open-Meteo refuses.*outside the US/],
  ];
  it.each(busy)("tells the %s as busy when %s: seen, not passed, not failed, not asked again", async (which, _what, drop, sentence) => {
    const r = await live(await drop());
    const name = NEW[which as keyof typeof NEW];
    expect([r.failures, r.exitCode]).toEqual([[], 0]);
    expect(r.busy).toEqual([name]);
    expect(r.names).toEqual([...OLD, ...Object.values(NEW)].filter((n) => n !== name));
    const line = r.lines.find((l) => l.startsWith("busy "))!;
    expect(line.startsWith(`busy ${name}: `), line).toBe(true);
    expect(line).toMatch(sentence);
    expect(r.asked).toEqual([...OLD_ASKED, ...NEW_ASKED]);
    expect(r.summary).toMatch(/^live-check: 15 assertions, 0 failed \(http:\S+\), 1 busy \(neither passed nor failed\)$/);
  });

  it("still fails for a real fault beside a busy service", async () => {
    const r = await live({ [CELL]: refusal(503, "The public map services are resting. Try again shortly.", 12), "/drop/main.js": { status: 404 } });
    expect([r.busy, r.failures, r.exitCode]).toEqual([[NEW.cell], [`${NEW.program}: HTTP 404`], 1]);
    expect(r.summary).toMatch(/^live-check: 15 assertions, 1 failed \(http:\S+\), 1 busy /);
  });

  it("does not take a 503 without the service's own words and time for busy: a stopped site answers so too", async () => {
    const r = await live({ [CELL]: { status: 503, type: "text/plain", body: "This deployment is temporarily paused" } });
    expect([r.busy, r.failures]).toEqual([[], [`${NEW.cell}: HTTP 503`]]);
  });

  it("asks once more in a whole run, after the time it was told, and passes when that answers", async () => {
    const slow = refusal(504, "The public map services were too slow for this cell.", 20);
    const saved = await live({ [CELL]: [slow, json({ data: scene })] });
    expect([saved.failures, saved.busy, saved.waits]).toEqual([[], [], [20_000]]);
    expect(saved.asked.slice(4)).toEqual([...NEW_ASKED.slice(0, 5), ...NEW_ASKED.slice(4)]);
    expect(saved.lines.join("\n")).toContain("HTTP 504: The public map services were too slow for this cell.");
    const lost = await live({ [CELL]: slow });
    expect(lost.failures).toEqual([`${NEW.cell}: HTTP 504: The public map services were too slow for this cell.`]);
    // The service keeps a failure for as long as it says, so asking sooner would only bring the same answer.
    const long = await live({ [CELL]: refusal(502, "The public map services could not answer for this cell.", 300) });
    expect([long.failures.length, long.waits, long.asked.length]).toEqual([1, [], 11]);
  });

  it("does not ask again while the cell service still repeats its old failure", async () => {
    // The ground names 5 seconds, but the service keeps every failure for FAILED_MS.
    const kept = Number(/^const FAILED_MS = ([\d_]+);/m.exec(readFileSync(new URL("../lib/world/cell/service.ts", import.meta.url), "utf8"))![1].replaceAll("_", ""));
    const r = await live({ [GROUND]: [refusal(502, "The terrain tiles for this cell did not load.", 5), json({ data: ground })] });
    expect([r.failures, r.waits.length]).toEqual([[], 1]);
    expect(r.waits[0]).toBeGreaterThan(kept);
  });

  it("sends at most 8 requests more, also when everything is down", async () => {
    const down = { status: 500 };
    const r = await live(Object.fromEntries(Object.keys(DROP()).map((path) => [path, down])));
    expect(r.failures.map((f: string) => f.slice(0, f.indexOf(": ", 9)))).toEqual(Object.values(NEW));
    expect(r.asked.length - OLD_ASKED.length).toBe(8);
    expect(r.waits).toEqual([9_000]);
  });

  it("gives every request a limit, and all of them fit into the job", async () => {
    const real = AbortSignal.timeout.bind(AbortSignal);
    const limits: number[] = [];
    // The time a service may take passes in a tenth of a second here.
    const spy = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => { limits.push(ms); return real(ms === 62_000 ? 100 : ms); });
    try {
      const r = await live({ [CELL]: { never: true } });
      expect(r.failures).toEqual([expect.stringMatching(/has streets: .*timeout/i)]);
      expect(r.asked.filter((a) => a === `GET ${CELL}`)).toHaveLength(2);
    } finally { spy.mockRestore(); }
    // Four old requests, then the seven of Drop in and the repeat.
    expect(limits).toEqual([75_000, 75_000, 75_000, 75_000, 15_000, 15_000, 15_000, 15_000, 62_000, 62_000, 62_000, 62_000]);
    const job = Number(/timeout-minutes: (\d+)/.exec(workflow)![1]) * 60_000;
    // Beside them: all of Drop in, the longest wait before the repeat, and a minute for the checkout and the packages.
    expect(4 * 75_000 + 200_000 + 30_000 + 60_000).toBeLessThanOrEqual(job);
  });

  it("stops asking when its time is used up, and fails for what it could not ask", async () => {
    let late = 0;
    const real = Date.now.bind(Date);
    const spy = vi.spyOn(Date, "now").mockImplementation(() => real() + late);
    try {
      const r = await live({ [CELL]: refusal(504, "Too slow.", 20) }, () => { late = 200_000; });
      expect(r.failures).toEqual([NEW.cell, NEW.ground, NEW.weather].map((name) => `${name}: not asked, the time for these checks is used up`));
      expect(r.asked.slice(4)).toEqual(NEW_ASKED.slice(0, 5));
    } finally { spy.mockRestore(); }
  });

  const workflow = readFileSync(new URL("../../../.github/workflows/live-check.yml", import.meta.url), "utf8");
  it("keeps the line the weekly workflow reads, with and without a busy service", async () => {
    const sum = new RegExp(/const sum = \/(.+)\/m\.exec/.exec(workflow)![1], "m");
    const read = (lines: string[]) => sum.exec(lines.join("\n"))?.slice(1, 3).map(Number);
    expect(read((await live()).lines)).toEqual([16, 0]);
    expect(read((await live({ [WEATHER]: await quota() })).lines)).toEqual([15, 0]);
    expect(read((await live({ [WEATHER]: await quota(), "/drop": { status: 404 } })).lines)).toEqual([15, 1]);
  });
});

describe("helpers", () => {
  it("reads a Netscape cookie jar for one host, HttpOnly lines included, skipping comments and other hosts", () => {
    const jar = ["# Netscape HTTP Cookie File", "#HttpOnly_.app.vercel.app\tTRUE\t/\tTRUE\t0\t_vercel_jwt\tj1", "other.com\tFALSE\t/\tFALSE\t0\tx\ty", "app.vercel.app\tFALSE\t/\tTRUE\t0\t_vercel_share\ts1"].join("\n");
    expect(cookieHeaderFor(jar, "app.vercel.app")).toBe("_vercel_jwt=j1; _vercel_share=s1");
  });
  it("diffShape names the topic whose item count moved", () => {
    expect(diffShape(baseline, shapeOf(WORLD(2, "partial")))).toEqual([expect.stringContaining("identity")]);
    expect(diffShape(baseline, baseline)).toEqual([]);
  });
  it("prints one run-id line: origin, ref and an ISO timestamp, before the summary", async () => {
    const lines: string[] = [];
    await run({}, { ref: "dpl_test123", log: (l: string) => lines.push(l) });
    const id = lines.find((l) => l.startsWith("live-check-run: "));
    expect(id).toMatch(/^live-check-run: http:\/\/127\.0\.0\.1:\d+ ref=dpl_test123 at=\d{4}-\d{2}-\d{2}T[\d:.]+Z$/);
    expect(lines.findIndex((l) => l.startsWith("live-check-run: "))).toBeLessThan(lines.findIndex((l) => l.startsWith("live-check: ")));
  });
  it("says ref=none when no --ref is given", async () => {
    const lines: string[] = [];
    await run({}, { log: (l: string) => lines.push(l) });
    expect(lines.find((l) => l.startsWith("live-check-run: "))).toMatch(/ ref=none at=/);
  });
});
