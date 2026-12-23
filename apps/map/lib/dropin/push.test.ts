import { describe, expect, it } from "vitest";
import { GAP_MS, GESTURE_SHARE, PUSH_PX, pushIn, REST, wheelPx, type Push } from "./push";

const yes = () => true;
const no = () => false;
/** n wheel notches 80 ms apart. */
function notches(p: Push, n: number, t: number, floor = yes): Push {
  for (let i = 0; i < n; i++) p = pushIn(p, 100, t + i * 80, floor);
  return p;
}

describe("a push into the city", () => {
  it("never counts above the floor, however long the zoom", () => {
    let p = REST;
    for (let g = 0; g < 20; g++) p = notches(p, 10, g * 2000, no);
    expect(p).toMatchObject({ amount: 0, since: null });
  });

  it("spends the scroll that arrives at the floor, momentum and all", () => {
    let height = 900;
    let p = REST;
    // One unbroken gesture: 60 events, most of them after the floor was reached.
    for (let i = 0; i < 60; i++) {
      height = Math.max(120, height * 0.8);
      p = pushIn(p, 100, i * 16, () => height <= 144);
    }
    expect(p).toMatchObject({ amount: 0, since: null });
  });

  it("one gesture is never enough; a second one is", () => {
    let p = notches(REST, 50, 0);
    expect(p.amount).toBeCloseTo(GESTURE_SHARE, 9);
    p = notches(p, 3, 50 * 80 + GAP_MS + 1);
    expect(p.amount).toBeLessThan(1);
    p = notches(p, 1, 50 * 80 + GAP_MS + 241);
    expect(p.amount).toBe(1);
    expect(p.since).toBe(0);
  });

  it("a wheel turned slowly, or one spinning freely, never goes in however long it goes on", () => {
    for (const apart of [260, 400, 550, 700, 1000, 2000]) {
      let p = REST;
      for (let i = 0; i < 60; i++) {
        p = pushIn(p, 100, i * apart, yes);
        expect(p.amount).toBeLessThan(0.75);
      }
      expect(p.amount).toBeGreaterThanOrEqual(GESTURE_SHARE);
      // And one that began above the floor stays spent while it goes on.
      if (apart > GAP_MS) continue;
      p = REST;
      for (let i = 0; i < 40; i++) p = pushIn(p, 100, i * apart, () => i > 5);
      expect(p.amount).toBe(0);
    }
  });

  it("a single notch never goes in, however far one notch goes on this mouse", () => {
    for (const px of [100, 280, 300, 333, 400, 700]) for (const apart of [601, 900, 2000]) {
      let p = REST;
      for (let i = 0; i < 40; i++) {
        p = pushIn(p, px, i * apart, yes);
        expect(p.amount, `${px} px, ${apart} ms apart`).toBeLessThan(0.75);
      }
      expect(p.since).toBe(0);
    }
  });

  it("an uneven slow hand never goes in: 4,000 of them, 40 notches each, whatever their pace", () => {
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let hand = 0; hand < 4000; hand++) {
      const mean = 320 + (hand % 15) * 40;
      let p = REST;
      let t = 0;
      for (let i = 0; i < 40; i++) {
        p = pushIn(p, 100, t, yes);
        t += mean * (0.65 + 0.7 * random());
      }
      expect(p.amount, `about ${mean} ms apart`).toBeLessThan(1);
    }
  });

  it("nor does one long notch that arrives in many small events", () => {
    for (const px of [200, 300, 400, 700]) for (const apart of [650, 900, 2000]) {
      let p = REST;
      for (let i = 0; i < 20; i++) for (let k = 0; k < 8; k++) {
        p = pushIn(p, px / 8, i * apart + k * 14, yes);
        expect(p.amount, `${px} px, ${apart} ms apart`).toBeLessThan(1);
      }
    }
  });

  it("a quick roll of four notches or a flick on a trackpad goes in once the line is there, after one notch too", () => {
    for (const apart of [50, 80, 120, 200]) {
      let p = pushIn(REST, 100, 0, yes);
      for (let i = 0; i < 4; i++) p = pushIn(p, 100, 2000 + i * apart, yes);
      expect(p.amount, `${apart} ms apart`).toBe(1);
      // Full stays full while the line has still to be read.
      expect(pushIn(p, 1, 2000 + 4 * apart + 500, yes).amount).toBe(1);
    }
    let p = pushIn(REST, 40, 0, yes);
    for (let i = 0; i < 25; i++) p = pushIn(p, 40 * 0.93 ** i, 2000 + i * 16, yes);
    expect(p.amount).toBe(1);
  });

  it("strokes half a second apart are one gesture, strokes 0.7 s apart are two", () => {
    const strokes = (rest: number) => {
      let p = REST;
      for (let i = 0; i < 10; i++) p = notches(p, 5, i * (4 * 80 + rest));
      return p.amount;
    };
    expect(strokes(500)).toBeCloseTo(0.6, 9);
    expect(strokes(700)).toBe(1);
  });

  it("starts over when the map has moved off the floor between gestures", () => {
    const p = pushIn(notches(REST, 4, 0), 100, 5000, no);
    expect(p).toMatchObject({ amount: 0, since: null });
  });

  it("a second pair of fingers is a new gesture at once", () => {
    const p = pushIn(pushIn(REST, PUSH_PX, 0, yes, true), PUSH_PX, 50, yes, true);
    expect(p.amount).toBe(1);
  });

  it("the same pair of fingers is one gesture, however long it rests", () => {
    let p = pushIn(REST, PUSH_PX, 0, yes, true);
    for (let i = 1; i < 5; i++) p = pushIn(p, PUSH_PX, i * 2000, yes, false);
    expect(p.amount).toBeCloseTo(GESTURE_SHARE, 9);
  });

  it("a key counts as being there, and as no part of the push", () => {
    let p = REST;
    for (let i = 0; i < 50; i++) p = pushIn(p, 0, i * 700, yes);
    expect(p).toMatchObject({ amount: 0, since: 0 });
    // Keys between two zooms of the wheel neither help nor harm.
    p = pushIn(notches(p, 5, 60_000), 0, 62_000, yes);
    expect(p.amount).toBeCloseTo(GESTURE_SHARE, 9);
  });

  it("reads wheels, lines, pages and a trackpad pinch on one scale", () => {
    const e = { deltaY: -100, deltaMode: 0, ctrlKey: false };
    expect(wheelPx(e)).toBe(100);
    expect(wheelPx({ ...e, deltaY: 100 })).toBe(-100);
    expect(wheelPx({ ...e, deltaY: -3, deltaMode: 1 })).toBe(99);
    expect(wheelPx({ ...e, deltaY: -5, ctrlKey: true })).toBe(40);
    // Ctrl with a mouse wheel is still a notch.
    expect(wheelPx({ ...e, ctrlKey: true })).toBe(100);
    expect(pushIn(REST, NaN, 0, yes)).toBe(REST);
  });
});
