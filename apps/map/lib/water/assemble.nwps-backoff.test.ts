// After NWPS answers 429 the `nwps` gate stays shut for NWPS_BACKOFF_MS (five
// minutes, the window NWPS's own refusal stated), not the 30 s it used to.
// Nothing is mocked but fetch and the clock: the real gate (polite) and the
// real cache run, and every case counts the calls that reach the publisher, so
// a gate that opens early shows up as a second call.
//
// Each case re-imports the module so it gets a fresh gate and a fresh cache.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bbox } from "./bbox";

const T0 = Date.parse("2026-11-30T21:00:00Z");
const BOX_A: Bbox = [-98.5, 29.5, -97, 31];
const BOX_B: Bbox = [-90.5, 34.5, -89, 36];
const BOX_C: Bbox = [-84.5, 38.5, -83, 40];
const BOX_D: Bbox = [-112.5, 40.5, -111, 42];

let reached = 0;
let answer: () => Response;
let mod: typeof import("./assemble");

const refuse = (): Response => new Response('{"message":"Too Many Requests"}', { status: 429 });
const gauges = (): Response => Response.json({ gauges: [{ lid: "ELMT2", name: "Elm Creek", latitude: 29.6, longitude: -98.3 }] });

/** One opNwps call; resolves to what it returned, or to the error the caller got. */
async function ask(bbox: Bbox): Promise<unknown> {
  const p = mod.opNwps(bbox).catch((e: unknown) => e);
  await vi.advanceTimersByTimeAsync(1_000);
  return p;
}

describe("the nwps gate after a refusal", () => {
  beforeEach(async () => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    reached = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown) => {
        if (!String(url).startsWith("https://api.water.noaa.gov/nwps/v1/gauges?")) throw new Error("unexpected call: " + String(url));
        reached++;
        return answer();
      }),
    );
    mod = await import("./assemble");
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("is five minutes", () => {
    expect(mod.NWPS_BACKOFF_MS).toBe(300_000);
  });

  it("sends nothing to NWPS for five minutes after a 429, then asks once", async () => {
    answer = refuse;
    const first = await ask(BOX_A);
    expect(first).toBeInstanceOf(Error);
    expect((first as { status?: number }).status).toBe(429);
    expect(reached).toBe(1);

    answer = gauges;
    // 31 s after the refusal: past the old 30 s back-off.
    await vi.advanceTimersByTimeAsync(30_000);
    const early = await ask(BOX_B);
    expect((early as { status?: number }).status).toBe(429);
    expect(reached, "a call was sent 31 s after NWPS refused").toBe(1);

    // 4 min 58 s after the refusal: still inside the window.
    await vi.advanceTimersByTimeAsync(266_000);
    const late = await ask(BOX_C);
    expect((late as { status?: number }).status).toBe(429);
    expect(reached, "a call was sent inside the five minutes").toBe(1);

    // 5 min 1 s after the refusal: the gate is open again.
    await vi.advanceTimersByTimeAsync(2_000);
    const after = (await ask(BOX_D)) as { data: Array<{ lid: string }> };
    expect(after.data.map((g) => g.lid)).toEqual(["ELMT2"]);
    expect(reached).toBe(2);
  });

  it("serves a box it already holds while the gate is shut, and turns away a box it does not", async () => {
    answer = gauges;
    const held = (await ask(BOX_A)) as { data: unknown[]; age: number };
    expect(held.data).toHaveLength(1);
    expect(reached).toBe(1);

    // 200 s later another box is refused: the gate shuts until 500 s.
    await vi.advanceTimersByTimeAsync(199_000);
    answer = refuse;
    expect((await ask(BOX_B)) as object).toBeInstanceOf(Error);
    expect(reached).toBe(2);

    // At 400 s the held box is past its 5 minute hold and the gate is shut:
    // the held copy is served, with its age, and NWPS is not asked.
    answer = gauges;
    await vi.advanceTimersByTimeAsync(199_000);
    const stale = (await ask(BOX_A)) as { data: unknown[]; age: number };
    expect(stale.data).toHaveLength(1);
    expect(stale.age).toBe(400_000);
    expect(reached).toBe(2);

    // A box never held gets the refusal.
    expect(((await ask(BOX_C)) as { status?: number }).status).toBe(429);
    expect(reached).toBe(2);
  });
});
