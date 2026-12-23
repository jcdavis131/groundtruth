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
    p = notches(p, 2, 50 * 80 + GAP_MS + 1);
    expect(p.amount).toBeLessThan(1);
    p = notches(p, 1, 50 * 80 + GAP_MS + 161);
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
