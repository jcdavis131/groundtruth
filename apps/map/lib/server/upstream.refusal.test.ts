// What upstream() writes to the log when a publisher answers 429: the limit
// headers it sent and this process's own call count, and nothing a key could
// ride in on. The refusal still throws exactly as before.
import { afterEach, describe, expect, it, vi } from "vitest";
import { refusalLine, sentMinutesHeld, upstream, UpstreamError } from "./upstream";

function answerWith(status: number, headers: Record<string, string>, body = "{}"): void {
  vi.stubGlobal("fetch", async () => new Response(body, { status, headers }));
}

/** A 429 whose `headers` is whatever the case hands in: not every stub or runtime gives a real Headers. */
function refusedWith(headers: unknown): Response {
  return { ok: false, status: 429, headers, text: async () => "" } as unknown as Response;
}

const count = (line: string) => Number(/this-process-sent-to-host-1h=(\d+)/.exec(line)![1]);

describe("a refused publisher call", () => {
  afterEach(() => {
    vi.useRealTimers();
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
    expect(line.startsWith("upstream.refused name=refusal-test-a status=429 host=a.pub.example ")).toBe(true);
    expect(line).toContain("retry-after=1800");
    expect(line).toContain("x-ratelimit-limit=50");
    expect(line).toContain("x-ratelimit-remaining=0");
    expect(count(line)).toBe(1);
  });

  it("names the host only: no path, no query, no userinfo, so no key", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    answerWith(429, {});
    await upstream("refusal-test-b", "https://b.pub.example/area/csv/PATHKEY123/x?api_key=QUERYKEY456").catch(() => {});
    const line = String(warn.mock.calls[0][0]);
    expect(line).not.toContain("PATHKEY123");
    expect(line).not.toContain("QUERYKEY456");
    expect(line).not.toContain("/area");
    expect(line).toContain("no-limit-headers");
    const withUser = refusalLine("refusal-test-b", "https://someone:USERKEY789@b.pub.example/a", refusedWith(undefined));
    expect(withUser).not.toContain("USERKEY789");
    expect(withUser).not.toContain("someone");
    expect(withUser).toContain(" host=b.pub.example ");
  });

  it("counts this process's calls to the host: the answered ones, and other names on the same host", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    answerWith(200, {});
    await upstream("refusal-test-c", "https://c.pub.example/a");
    await upstream("refusal-test-c-other-name", "https://c.pub.example/b");
    await upstream("refusal-test-c", "https://elsewhere.example/a");
    expect(warn).not.toHaveBeenCalled();
    answerWith(429, {});
    await upstream("refusal-test-c", "https://c.pub.example/c").catch(() => {});
    expect(count(String(warn.mock.calls[0][0]))).toBe(3);
  });

  it("counts the last hour only", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-29T10:00:30Z"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    answerWith(200, {});
    await upstream("refusal-test-h", "https://h.pub.example/a");
    await upstream("refusal-test-h", "https://h.pub.example/b");
    // 59 minutes on, both are still inside the hour.
    vi.setSystemTime(new Date("2026-11-29T10:59:30Z"));
    await upstream("refusal-test-h", "https://h.pub.example/c");
    expect(count(refusalLine("refusal-test-h", "https://h.pub.example/x", refusedWith(undefined)))).toBe(3);
    // 61 minutes after the first two, only the later call and the refused one remain.
    vi.setSystemTime(new Date("2026-11-29T11:01:30Z"));
    answerWith(429, {});
    await upstream("refusal-test-h", "https://h.pub.example/d").catch(() => {});
    expect(count(String(warn.mock.calls[0][0]))).toBe(2);
    // Asked about a moment two hours later, nothing is inside the hour.
    expect(count(refusalLine("refusal-test-h", "https://h.pub.example/x", refusedWith(undefined), Date.now() + 2 * 3600_000))).toBe(0);
  });

  it("holds at most 60 numbers for a host, however long it has been called", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const t0 = Date.parse("2026-11-29T10:00:30Z");
    answerWith(200, {});
    for (let minute = 0; minute < 130; minute++) {
      vi.setSystemTime(new Date(t0 + minute * 60_000));
      await upstream("refusal-test-p", "https://p.pub.example/a");
      await upstream("refusal-test-p", "https://p.pub.example/b");
      expect(sentMinutesHeld("p.pub.example")).toBeLessThanOrEqual(60);
    }
    expect(sentMinutesHeld("p.pub.example")).toBe(60);
    expect(count(refusalLine("refusal-test-p", "https://p.pub.example/x", refusedWith(undefined)))).toBe(120);
  });

  it("keeps a count for 256 hosts and drops the oldest past that", async () => {
    answerWith(200, {});
    await upstream("refusal-test-m", "https://first.many.example/a");
    expect(count(refusalLine("refusal-test-m", "https://first.many.example/a", refusedWith(undefined)))).toBe(1);
    for (let i = 0; i < 256; i++) await upstream("refusal-test-m", `https://h${i}.many.example/a`);
    expect(count(refusalLine("refusal-test-m", "https://first.many.example/a", refusedWith(undefined)))).toBe(0);
    expect(count(refusalLine("refusal-test-m", "https://h255.many.example/a", refusedWith(undefined)))).toBe(1);
  });

  it("says nothing for other failures", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    answerWith(503, { "retry-after": "5" });
    await upstream("refusal-test-d", "https://d.pub.example/a").catch(() => {});
    expect(warn).not.toHaveBeenCalled();
  });

  it("writes header values and the name as plain characters only, 80 and 60 at most", () => {
    const nasty = "12 /a?b&c=<d>\n\"e\"" + "9".repeat(200);
    const res = refusedWith({ get: (h: string) => (h === "retry-after" ? nasty : null) });
    const line = refusalLine("na me\n" + "x".repeat(100), "not a url", res);
    expect(line).toContain("host=unparsed-url");
    expect(line.split("\n")).toHaveLength(1);
    const value = /retry-after=(.*) this-process-sent/.exec(line)![1];
    expect(value).toMatch(/^[\w.,;:=-]{80}$/);
    expect(value.startsWith("12__a_b_c=_d___e_9")).toBe(true);
    const name = /name=(.*) status=/.exec(line)![1];
    expect(name).toMatch(/^[\w.,;:=-]{60}$/);
    expect(name.startsWith("na_me_x")).toBe(true);
  });

  it("still throws the 429 when the response's headers cannot be read", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const shapes: unknown[] = [
      undefined,
      {},
      { get: () => 7 },
      {
        get: () => {
          throw new Error("no headers for you");
        },
      },
    ];
    for (const headers of shapes) {
      vi.stubGlobal("fetch", async () => refusedWith(headers));
      const err = await upstream("refusal-test-e", "https://e.pub.example/a").catch((e: unknown) => e);
      expect(err).toBeInstanceOf(UpstreamError);
      expect((err as UpstreamError).status).toBe(429);
    }
    // The three readable shapes log a line with no headers; the one that throws logs nothing.
    expect(warn).toHaveBeenCalledTimes(3);
    for (const c of warn.mock.calls) expect(String(c[0])).toContain("no-limit-headers");
  });

  it("still throws the 429 when the log itself fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {
      throw new Error("log sink down");
    });
    answerWith(429, {});
    const err = await upstream("refusal-test-f", "https://f.pub.example/a").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UpstreamError);
  });
});
