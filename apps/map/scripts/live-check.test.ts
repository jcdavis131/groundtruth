import http from "node:http";
import type { AddressInfo } from "node:net";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { EXPECTED_TOOL_NAMES } from "../lib/mcp/expectedTools.mjs";
import lock from "../lib/mcp/server.lock.json";
import { WORLD_OUTPUT_SCHEMA } from "../lib/mcp/worldSchema";
import { cookieHeaderFor, diffShape, liveCheck, shapeOf } from "./live-check.mjs";

// A stubbed preview: a node http server that answers the four things the check
// asks for. Every knob below breaks exactly one of them.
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
  const server = http.createServer((req, res) => {
    seen.push(req.headers);
    if (k.requireCookie && !String(req.headers.cookie ?? "").includes(k.requireCookie)) { res.writeHead(401).end("no"); return; }
    if (k.requireBypass && req.headers["x-vercel-protection-bypass"] !== k.requireBypass) { res.writeHead(401).end("no"); return; }
    if (req.method === "GET" && req.url === "/") {
      // A protected preview with no credentials: Vercel answers 302 to its login page.
      if (k.frontRedirectTo) { res.writeHead(302, { location: k.frontRedirectTo, "content-type": "text/html" }).end("<html><body><h1>Redirecting</h1></body></html>"); return; }
      res.writeHead(200, { "content-type": "text/html" }).end(k.h1 === false ? "<html><body><p>hi</p></body></html>" : "<html><body><h1><button>Embedding Atlas</button></h1></body></html>");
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
  return new Promise<{ origin: string; seen: http.IncomingHttpHeaders[]; close: () => Promise<void> }>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve({ origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, close: () => new Promise((r) => server.close(() => r())) })),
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
  return { ...out, seen: s.seen };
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
    expect(accepted.assertions).toHaveLength(10);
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
    expect(output.stdout).toMatch(/live-check: 10 assertions, 0 failed/);
    expect(output.stdout).toContain("cut_by_max_records");
    const red = await stub({ worldReply: countyReply(), worldSchema: WORLD_OUTPUT_SCHEMA, serverVersion: "0.0.0" });
    closers.push(red.close);
    await expect(execute(process.execPath, [script, red.origin, "--production-contract"])).rejects.toMatchObject({
      code: 1, stdout: expect.stringContaining("live-check: 10 assertions, 1 failed"),
    });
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
