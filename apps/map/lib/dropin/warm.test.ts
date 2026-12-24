import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dropCell } from "./city";
import { createWarmer, linkAllowsWarming, STILL_MS, WARM_MOST } from "./warm";

const AUSTIN = dropCell([-97.7431, 30.2672]);
const CHICAGO = dropCell([-87.636, 41.879]);

function setup({ allowed = true, status = 200, hang = false } = {}) {
  const calls: { url: string; signal: AbortSignal }[] = [];
  const link = { allowed };
  const warmer = createWarmer({
    allowed: () => link.allowed,
    fetch: (url, init) => {
      const signal = init.signal as AbortSignal;
      calls.push({ url, signal });
      if (!hang) return Promise.resolve(new Response("{}", { status }));
      return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
    },
  });
  return { calls, link, warmer };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("warming the cell under a still camera", () => {
  it("asks for the streets once the camera has been still", async () => {
    const { calls, warmer } = setup();
    warmer.look(AUSTIN);
    await vi.advanceTimersByTimeAsync(STILL_MS - 1);
    expect(calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls.map((c) => c.url)).toEqual([
      "/api/world/cell?cx=-9399&cy=3363",
    ]);
  });

  it("starts the wait again on every movement", async () => {
    const { calls, warmer } = setup();
    for (let i = 0; i < 10; i++) {
      warmer.look(AUSTIN);
      await vi.advanceTimersByTimeAsync(STILL_MS - 100);
    }
    expect(calls).toHaveLength(0);
  });

  it("asks once per cell, however often the camera comes back", async () => {
    const { calls, warmer } = setup();
    for (const cell of [AUSTIN, CHICAGO, AUSTIN, null, AUSTIN, CHICAGO]) {
      warmer.look(cell);
      await vi.advanceTimersByTimeAsync(STILL_MS);
    }
    expect(calls).toHaveLength(2);
  });

  it("cancels when the camera leaves the cell or rises, not when it shifts inside it", async () => {
    for (const next of [CHICAGO, null]) {
      const { calls, warmer } = setup({ hang: true });
      warmer.look(AUSTIN);
      await vi.advanceTimersByTimeAsync(STILL_MS);
      warmer.look({ ...AUSTIN });
      expect(calls.map((c) => c.signal.aborted)).toEqual([false]);
      warmer.look(next);
      expect(calls.map((c) => c.signal.aborted)).toEqual([true]);
    }
  });

  it("asks for a few cells a visit and no more", async () => {
    const { calls, warmer } = setup();
    for (let i = 0; i < 20; i++) {
      warmer.look({ ...AUSTIN, cx: AUSTIN.cx + i });
      await vi.advanceTimersByTimeAsync(STILL_MS);
    }
    expect(calls).toHaveLength(WARM_MOST);
  });

  it("drops a pending wait and a running request when stopped", async () => {
    const waiting = setup();
    waiting.warmer.look(AUSTIN);
    waiting.warmer.stop();
    await vi.advanceTimersByTimeAsync(STILL_MS);
    expect(waiting.calls).toHaveLength(0);

    const running = setup({ hang: true });
    running.warmer.look(AUSTIN);
    await vi.advanceTimersByTimeAsync(STILL_MS);
    running.warmer.stop();
    expect(running.calls.every((c) => c.signal.aborted)).toBe(true);
  });

  it("asks nothing while the link or a hidden tab forbids it, and does not count that as asked", async () => {
    const { calls, link, warmer } = setup({ allowed: false });
    warmer.look(AUSTIN);
    await vi.advanceTimersByTimeAsync(STILL_MS);
    expect(calls).toHaveLength(0);
    link.allowed = true;
    warmer.look(AUSTIN);
    await vi.advanceTimersByTimeAsync(STILL_MS);
    expect(calls).toHaveLength(1);
  });

  it.each([429, 503])("stops for good after the service answers %s", async (status) => {
    const { calls, warmer } = setup({ status });
    warmer.look(AUSTIN);
    await vi.advanceTimersByTimeAsync(STILL_MS);
    warmer.look(CHICAGO);
    await vi.advanceTimersByTimeAsync(STILL_MS);
    expect(calls).toHaveLength(1);
  });
});

describe("the link", () => {
  it("is used unless the browser says to save data or that it is slow", () => {
    expect(linkAllowsWarming(undefined)).toBe(true);
    expect(linkAllowsWarming({})).toBe(true);
    expect(linkAllowsWarming({ effectiveType: "4g", saveData: false })).toBe(true);
    expect(linkAllowsWarming({ effectiveType: "4g", saveData: true })).toBe(false);
    for (const effectiveType of ["slow-2g", "2g", "3g"]) expect(linkAllowsWarming({ effectiveType })).toBe(false);
  });
});
