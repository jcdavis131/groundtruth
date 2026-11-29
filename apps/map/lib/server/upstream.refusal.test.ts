// What upstream() writes to the log when a publisher answers 429: the limit
// headers it sent and this process's own call count, and nothing a key could
// ride in on. The refusal still throws exactly as before.
import { afterEach, describe, expect, it, vi } from "vitest";
import { refusalLine, upstream, UpstreamError } from "./upstream";

function answerWith(status: number, headers: Record<string, string>, body = "{}"): void {
  vi.stubGlobal("fetch", async () => new Response(body, { status, headers }));
}

describe("a refused publisher call", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("logs the publisher's limit headers and still throws the same error", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    answerWith(429, { "retry-after": "1800", "x-ratelimit-limit": "50", "x-ratelimit-remaining": "0" }, '{"error":{"code":"OVER_RATE_LIMIT"}}');
    const err = await upstream("refusal-test-a", "https://a.pub.example/items?f=json").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UpstreamError);
    expect((err as UpstreamError).status).toBe(429);
    expect((err as UpstreamError).message).toContain("OVER_RATE_LIMIT");
    expect(warn).toHaveBeenCalledTimes(1);
    const line = String(warn.mock.calls[0][0]);
    expect(line).toMatch(/^upstream\.refused name=refusal-test-a status=429 host=a\.pub\.example /);
    expect(line).toContain("retry-after=1800");
    expect(line).toContain("x-ratelimit-limit=50");
    expect(line).toContain("x-ratelimit-remaining=0");
    expect(line).toContain("this-process-sent-to-host-1h=1");
  });

  it("names the host only: no path, no query, so no key", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    answerWith(429, {});
    await upstream("refusal-test-b", "https://pub.example/area/csv/PATHKEY123/x?api_key=QUERYKEY456").catch(() => {});
    const line = String(warn.mock.calls[0][0]);
    expect(line).not.toContain("PATHKEY123");
    expect(line).not.toContain("QUERYKEY456");
    expect(line).not.toContain("/area");
    expect(line).toContain("no-limit-headers");
  });

  it("counts this process's calls to the host in the last hour: the answered ones, and other names on the same host", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    answerWith(200, {});
    await upstream("refusal-test-c", "https://c.pub.example/a");
    await upstream("refusal-test-c-other-name", "https://c.pub.example/b");
    await upstream("refusal-test-c", "https://elsewhere.example/a");
    expect(warn).not.toHaveBeenCalled();
    answerWith(429, {});
    await upstream("refusal-test-c", "https://c.pub.example/c").catch(() => {});
    expect(String(warn.mock.calls[0][0])).toContain("this-process-sent-to-host-1h=3");
  });

  it("says nothing for other failures", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    answerWith(503, { "retry-after": "5" });
    await upstream("refusal-test-d", "https://pub.example/a").catch(() => {});
    expect(warn).not.toHaveBeenCalled();
  });

  it("keeps a header value to plain characters and 80 of them, and survives a response with no headers", () => {
    const res = new Response("", { status: 429, headers: { "retry-after": "12 <b>x</b>" + "9".repeat(200) } });
    const line = refusalLine("refusal-test-e", "not a url", res);
    expect(line).toContain("host=unparsed-url");
    expect(line).not.toMatch(/[<>]/);
    const value = /retry-after=(\S+)/.exec(line)![1];
    expect(value.length).toBeLessThanOrEqual(80);
    const bare = { status: 429 } as unknown as Response;
    expect(refusalLine("refusal-test-e", "https://pub.example/a", bare)).toContain("no-limit-headers");
  });
});
