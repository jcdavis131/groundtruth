// How long the publisher gate (polite() in ./upstream) stays shut after a 429:
// the caller's own back-off, or the publisher's Retry-After when that is
// longer, up to RETRY_AFTER_CAP_MS. Every case counts the calls that reach the
// publisher, so a gate that opens early shows up as a second call.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { polite, RETRY_AFTER_CAP_MS, retryAfterMs, upstream, UpstreamError, upstreamJson } from "./upstream";

const BACKOFF_MS = 30_000;
const T0 = Date.parse("2026-11-30T02:00:00Z");

let reached = 0;
let answer: () => Response;

function refuse(headers: Record<string, string>): void {
  answer = () => new Response("{}", { status: 429, headers });
}

/** One call through a gate; resolves to "sent" or to the error the caller got. */
async function ask(gate: string): Promise<unknown> {
  const p = polite(gate, 100, BACKOFF_MS, () => upstreamJson("pub", "https://retry.pub.example/q")).catch((e: unknown) => e);
  await vi.advanceTimersByTimeAsync(200);
  return p;
}

describe("the gate after a refusal", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    reached = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        reached++;
        return answer();
      }),
    );
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("stays shut for the publisher's Retry-After when that is longer than its own back-off", async () => {
    refuse({ "retry-after": "138" });
    expect(await ask("ra-long")).toBeInstanceOf(UpstreamError);
    expect(reached).toBe(1);
    answer = () => Response.json({ ok: true });
    // Past the 30 s back-off, inside the 138 s the publisher asked for: turned away without a call.
    await vi.advanceTimersByTimeAsync(31_000);
    const early = await ask("ra-long");
    expect(early).toBeInstanceOf(UpstreamError);
    expect((early as UpstreamError).status).toBe(429);
    expect(reached, "a call was sent 31 s into a 138 s Retry-After").toBe(1);
    await vi.advanceTimersByTimeAsync(100_000);
    expect(await ask("ra-long"), "131 s in, still inside 138 s").toBeInstanceOf(UpstreamError);
    expect(reached).toBe(1);
    await vi.advanceTimersByTimeAsync(8_000);
    expect(await ask("ra-long")).toEqual({ ok: true });
    expect(reached).toBe(2);
  });

  it("reads an HTTP-date Retry-After the same way", async () => {
    refuse({ "retry-after": new Date(T0 + 138_000).toUTCString() });
    await ask("ra-date");
    answer = () => Response.json({ ok: true });
    await vi.advanceTimersByTimeAsync(100_000);
    expect(await ask("ra-date")).toBeInstanceOf(UpstreamError);
    expect(reached).toBe(1);
    await vi.advanceTimersByTimeAsync(40_000);
    expect(await ask("ra-date")).toEqual({ ok: true });
  });

  for (const [what, headers] of [
    ["no Retry-After", {}],
    ["a Retry-After that is not a time", { "retry-after": "soon" }],
    ["a Retry-After shorter than the back-off", { "retry-after": "5" }],
    ["a negative Retry-After", { "retry-after": "-600" }],
    ["a fractional Retry-After", { "retry-after": "600.5" }],
  ] as Array<[string, Record<string, string>]>) {
    it(`keeps its own 30 s back-off on ${what}`, async () => {
      const gate = "ra-own-" + what;
      refuse(headers);
      await ask(gate);
      answer = () => Response.json({ ok: true });
      await vi.advanceTimersByTimeAsync(20_000);
      expect(await ask(gate), "20 s in: the gate's own back-off still holds").toBeInstanceOf(UpstreamError);
      expect(reached).toBe(1);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await ask(gate), "30 s in: open again").toEqual({ ok: true });
      expect(reached).toBe(2);
    });
  }

  it("does not let a publisher hold the gate shut past the cap", async () => {
    refuse({ "retry-after": "86400" });
    await ask("ra-cap");
    answer = () => Response.json({ ok: true });
    await vi.advanceTimersByTimeAsync(RETRY_AFTER_CAP_MS - 5_000);
    expect(await ask("ra-cap")).toBeInstanceOf(UpstreamError);
    expect(reached).toBe(1);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(await ask("ra-cap")).toEqual({ ok: true });
  });

  it("holds 15 minutes as the cap", () => {
    expect(RETRY_AFTER_CAP_MS).toBe(900_000);
  });

  it("is not reopened early by a later refusal that names a shorter wait, or none", async () => {
    // Two calls in flight on one gate: the first is refused with 138 s, the second, answering a second later, with no Retry-After.
    const replies: Array<(r: Response) => void> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        reached++;
        return new Promise<Response>((resolve) => replies.push(resolve));
      }),
    );
    const call = () => polite("ra-overlap", 100, BACKOFF_MS, () => upstreamJson("pub", "https://retry.pub.example/q")).catch((e: unknown) => e);
    const a = call();
    const b = call();
    await vi.advanceTimersByTimeAsync(200);
    expect(reached).toBe(2);
    replies[0](new Response("{}", { status: 429, headers: { "retry-after": "138" } }));
    await vi.advanceTimersByTimeAsync(1_000);
    replies[1](new Response("{}", { status: 429 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(await a).toBeInstanceOf(UpstreamError);
    expect(await b).toBeInstanceOf(UpstreamError);
    // 31 s after the second refusal its own 30 s has passed; the first refusal's 138 s has not.
    await vi.advanceTimersByTimeAsync(31_000);
    const third = call();
    await vi.advanceTimersByTimeAsync(200);
    expect(reached, "the later refusal moved the gate back inside the publisher's 138 s").toBe(2);
    expect(await third).toBeInstanceOf(UpstreamError);
  });

  it("leaves a status the gate does not back off on alone, whatever its Retry-After", async () => {
    answer = () => new Response("{}", { status: 503, headers: { "retry-after": "600" } });
    const first = await ask("ra-503");
    expect((first as UpstreamError).status).toBe(503);
    expect((first as UpstreamError).retryAfterMs).toBe(600_000);
    answer = () => Response.json({ ok: true });
    expect(await ask("ra-503")).toEqual({ ok: true });
    expect(reached).toBe(2);
  });

  it("carries the wait on the error and not in its message", async () => {
    refuse({ "retry-after": "138" });
    const err = (await upstream("pub", "https://retry.pub.example/q").catch((e: unknown) => e)) as UpstreamError;
    expect(err.retryAfterMs).toBe(138_000);
    expect(err.message).toBe("pub 429: {}");
  });
});

describe("retryAfterMs", () => {
  const res = (v: string | null) => ({ headers: { get: () => v } }) as unknown as Response;
  it("reads whole seconds and HTTP dates, and nothing else", () => {
    expect(retryAfterMs(res("138"), T0)).toBe(138_000);
    expect(retryAfterMs(res(" 169 "), T0)).toBe(169_000);
    expect(retryAfterMs(res(new Date(T0 + 60_000).toUTCString()), T0)).toBe(60_000);
    expect(retryAfterMs(res(new Date(T0 - 60_000).toUTCString()), T0)).toBeUndefined();
    for (const bad of [null, "", "0", "-3", "5.5", "1e3", "soon", "9".repeat(12), "12/01/2094", "2094-01-01T00:00:00Z"]) expect(retryAfterMs(res(bad), T0), String(bad)).toBeUndefined();
    expect(retryAfterMs({} as Response, T0)).toBeUndefined();
    const thrower = { headers: { get: () => { throw new Error("no headers for you"); } } } as unknown as Response;
    expect(retryAfterMs(thrower, T0)).toBeUndefined();
  });
});
