import { afterEach, describe, expect, it, vi } from "vitest";
import { fontWait } from "./labelFont";

const never = new Promise<never>(() => {});
const set = (over: object) => ({ check: () => false, load: () => never, ready: never, ...over }) as unknown as FontFaceSet;

describe("waiting for the label font", () => {
  afterEach(() => vi.useRealTimers());

  it("does not wait for a font that is there, or where there is no font set", () => {
    expect(fontWait("13px X", set({ check: () => true }))).toBeNull();
    expect(fontWait("13px X", undefined)).toBeNull();
  });

  it("ends when the font has loaded", async () => {
    await expect(fontWait("13px X", set({ load: async () => [] }))).resolves.toBeUndefined();
  });

  it("does not give up on the real face when the stand-in fails", async () => {
    let ready = (): void => {};
    let over = false;
    const wait = fontWait("13px X", set({ load: async () => Promise.reject(new Error("no local face")), ready: new Promise<void>((r) => (ready = r)) }))!.then(() => (over = true));
    await new Promise((r) => setTimeout(r, 0));
    expect(over).toBe(false);
    ready();
    await wait;
    expect(over).toBe(true);
  });

  it("ends after the cap, so labels are never lost to a slow font", async () => {
    vi.useFakeTimers();
    const wait = fontWait("13px X", set({}), 3000);
    await vi.advanceTimersByTimeAsync(3000);
    await expect(wait).resolves.toBeUndefined();
  });
});
