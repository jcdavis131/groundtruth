import { describe, expect, it } from "vitest";
import { InputLatch } from "./input-latch";

describe("InputLatch", () => {
  it("tap shorter than a tick still applies for at least one tick", () => {
    const l = new InputLatch();
    l.press(1, { gas: 1 });
    l.release(1, 1000);
    expect(l.current(1000).gas).toBe(1); // latched before any tick
    l.consumeTick();
    expect(l.current(1100).gas).toBe(1); // still within 150 ms
    expect(l.current(1200).gas).toBe(0); // expired after 150 ms + tick
  });

  it("latch waits for a tick even past 150 ms, hard cap prevents sticking", () => {
    const l = new InputLatch();
    l.press(1, { brake: 1 });
    l.release(1, 0);
    expect(l.current(500).brake).toBe(1); // no tick consumed yet
    l.consumeTick();
    expect(l.current(500).brake).toBe(0);
    l.press(2, { gas: 1 });
    l.release(2, 0);
    expect(l.current(5000).gas).toBe(0); // hard cap
  });

  it("per-pointer release isolation: lifting one finger keeps the other", () => {
    const l = new InputLatch();
    l.press(1, { gas: 1 });
    l.press(2, { turn: -1 });
    l.release(1, 1000);
    l.consumeTick();
    const now = l.current(2000);
    expect(now.gas).toBe(0);
    expect(now.turn).toBe(-1); // second finger still held
  });

  it("clear (blur/switch) drops held and latched inputs", () => {
    const l = new InputLatch();
    l.press(1, { gas: 1 });
    l.press(2, { turn: 1 });
    l.release(2, 100);
    l.clear();
    expect(l.current(100)).toEqual({ gas: 0, brake: 0, turn: 0, handbrake: false });
  });
});
