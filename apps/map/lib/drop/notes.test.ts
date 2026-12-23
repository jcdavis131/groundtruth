import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { follow, nearNotes, readNotes, stillHere } from "./notes";

const a = { title: "Texas State Capitol", lat: 30.2747, lon: -97.7404, extract: "The capitol.", url: "https://en.wikipedia.org/wiki/Texas_State_Capitol" };

describe("notes on real buildings", () => {
  it("keeps articles with a place and a proper link", () => {
    expect(readNotes({ source: "Wikipedia", cacheAge: 0, data: [a, { ...a, lat: undefined }, { ...a, url: "javascript:alert(1)" }, { ...a, url: "https://evil.test/wikipedia.org/" }, null] })).toEqual([
      { title: a.title, lat: a.lat, lon: a.lon, text: "The capitol.", url: a.url },
    ]);
    expect(() => readNotes({ error: "x" })).toThrow();
  });
  it("sorts by distance and says where", () => {
    const l = nearNotes([{ ...a, text: "" }, { ...a, title: "East", text: "", lat: 30.27, lon: -97.739 }], { lat: 30.27, lon: -97.7404 });
    expect(l.map((n) => [n.title, Math.round(n.d / 10) * 10, Math.round(n.bearing)])).toEqual([["East", 130, 90], ["Texas State Capitol", 520, 0]]);
    expect(nearNotes([{ ...a, text: "" }], { lat: 31, lon: -97 })).toEqual([]);
  });
});

describe("asking again on the way", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  /** Ten minutes along a street, told five times a second. Returns the metres between the questions. */
  async function drive(kmh: number, rule: Parameters<typeof follow>[1]) {
    const asked: number[] = [];
    const f = follow(async (at) => { asked.push((at.lat - 46.948) * 111_195); }, rule);
    for (let t = 0; t <= 600; t += 0.2) {
      f.at({ lat: 46.948 + (t * kmh) / 3.6 / 111_195, lon: 7.447 });
      await vi.advanceTimersByTimeAsync(200);
    }
    f.stop();
    return asked;
  }
  it.each([5, 20, 30, 50, 72, 150])("at %i km/h the place is asked for again and again, and never in a hurry", async (kmh) => {
    for (const rule of [{ beyondM: 500, restMs: 20_000, firstMs: 0 }, { beyondM: 400, restMs: 15_000, firstMs: 1500 }]) {
      const asked = await drive(kmh, rule);
      const metres = (kmh / 3.6) * 600;
      expect(asked.length).toBeGreaterThan(Math.min(metres / rule.beyondM, 600_000 / rule.restMs) * 0.7);
      expect(asked.length).toBeLessThanOrEqual(600_000 / rule.restMs + 1);
      // The words are never older than the way of one rest, or the distance that calls for new ones.
      const gaps = asked.slice(1).map((m, i) => m - asked[i]);
      expect(Math.max(...gaps, 0)).toBeLessThan(Math.max(rule.beyondM, (kmh / 3.6) * (rule.restMs / 1000)) + 200);
    }
  });
  it("asks once while standing, drops what is under way when it is stopped, and looks again when an answer took long", async () => {
    const signals: AbortSignal[] = [];
    let answer = () => {};
    const f = follow((_, signal) => { signals.push(signal); return new Promise<void>((r) => { answer = r; }); }, { beyondM: 400, restMs: 15_000, firstMs: 0 });
    f.at({ lat: 1, lon: 1 });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(signals).toHaveLength(1);
    // They walk on while the answer is under way, and then stand still: nobody tells the place again.
    f.at({ lat: 1.01, lon: 1 });
    answer();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(signals).toHaveLength(2);
    f.stop();
    expect(signals[1].aborted).toBe(true);
  });
  it("asks again, ever more seldom, when nobody answered somebody who stands still", async () => {
    const asked: number[] = [];
    const start = Date.now();
    let up = false;
    const f = follow(async () => { asked.push((Date.now() - start) / 1000); return up; }, { beyondM: 500, restMs: 20_000, firstMs: 0 });
    f.at({ lat: 1, lon: 1 });
    await vi.advanceTimersByTimeAsync(600_000);
    expect(asked.slice(0, 5)).toEqual([0, 20, 60, 140, 260]);
    expect(asked.length).toBeLessThan(9);
    up = true;
    await vi.advanceTimersByTimeAsync(600_000);
    const all = asked.length;
    await vi.advanceTimersByTimeAsync(600_000);
    expect(asked.length).toBe(all);
    f.stop();
  });
  it("forgets the words of a city that was left behind", () => {
    const got = { at: { lat: 46.948, lon: 7.447 } };
    expect(stillHere(got, { lat: 46.95, lon: 7.447 })).toBe(true);
    expect(stillHere(got, { lat: 51.5, lon: -0.12 })).toBe(false);
    expect(stillHere(null, { lat: 1, lon: 1 })).toBe(false);
  });
});
