// Limits added after the 2026-12 API audit: the shared cache is bounded, a
// rate gate refuses rather than queueing past the function's time budget,
// credential-dependent cache keys carry a one-way tag, and data-driven links
// only accept http(s).
import { describe, expect, it } from "vitest";
import { cached, cacheHas, cacheStats, MAX_CACHE_ENTRIES } from "./cache";
import { keyTag } from "./keyTag";
import { MAX_GATE_WAIT_MS, polite, UpstreamError } from "./upstream";
import { safeHref } from "@/lib/safeHref";

describe("cache bound", () => {
  it("never holds more than MAX_CACHE_ENTRIES, evicting the least recently used", async () => {
    await cached("hardening:keep", 60_000, async () => "kept");
    for (let i = 0; i < MAX_CACHE_ENTRIES + 50; i++) {
      await cached(`hardening:k${i}`, 60_000, async () => i);
      // Touch the kept key now and then so it stays recently used.
      if (i % 500 === 0) await cached("hardening:keep", 60_000, async () => "kept");
    }
    expect(cacheStats().entries).toBeLessThanOrEqual(MAX_CACHE_ENTRIES);
    expect(cacheHas("hardening:k0")).toBe(false);
    expect(cacheHas(`hardening:k${MAX_CACHE_ENTRIES + 49}`)).toBe(true);
    expect(cacheHas("hardening:keep")).toBe(true);
  });
});

describe("rate gate queue cap", () => {
  it("refuses with a 429 instead of booking a slot past MAX_GATE_WAIT_MS", async () => {
    const interval = MAX_GATE_WAIT_MS + 5_000;
    await expect(polite("hardening-gate", interval, 1_000, async () => "first")).resolves.toBe("first");
    const second = polite("hardening-gate", interval, 1_000, async () => "second");
    await expect(second).rejects.toBeInstanceOf(UpstreamError);
    await expect(second).rejects.toMatchObject({ status: 429 });
  });
});

describe("keyTag", () => {
  it("is stable, one-way and distinct per credential", () => {
    expect(keyTag("a")).toBe(keyTag("a"));
    expect(keyTag("a")).not.toBe(keyTag("b"));
    expect(keyTag("id", "secret")).not.toBe(keyTag("id", "other"));
    expect(keyTag("super-secret-key")).not.toContain("secret");
  });
});

describe("safeHref", () => {
  it("passes http(s) URLs and drops every other scheme", () => {
    expect(safeHref("https://api.nasa.gov/x")).toBe("https://api.nasa.gov/x");
    expect(safeHref(" http://example.com ")).toBe("http://example.com");
    expect(safeHref("javascript:alert(1)")).toBeUndefined();
    expect(safeHref("JaVaScRiPt:alert(1)")).toBeUndefined();
    expect(safeHref("data:text/html,x")).toBeUndefined();
    expect(safeHref("/relative")).toBeUndefined();
    expect(safeHref(undefined)).toBeUndefined();
  });
});
