import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { armBack, disarmBack, leaveFor } from "./back";

/** A tab's history, as far as this needs one. */
function tab() {
  const stack: Array<{ state: unknown; url: string }> = [{ state: null, url: "/before" }, { state: { __NA: true }, url: "/" }];
  let at = 1;
  const heard = new Set<(e: { state: unknown }) => void>();
  const hides = new Set<() => void>();
  const go = (n: number) => {
    at += n;
    queueMicrotask(() => { for (const f of [...heard]) f({ state: stack[at].state }); });
  };
  return {
    stack, go, heard, hides,
    get at() { return at; },
    window: {
      history: {
        get state() { return stack[at].state; },
        replaceState: (state: unknown, _: string, url: string) => { stack[at] = { state, url }; },
        pushState: (state: unknown, _: string, url: string) => { stack.splice(++at, Infinity, { state, url }); },
        back: () => go(-1),
      },
      location: {
        assign: (url: string) => { stack.splice(++at, Infinity, { state: null, url }); },
        replace: (url: string) => { stack[at] = { state: null, url }; },
      },
      addEventListener: (k: string, f: () => void) => (k === "pagehide" ? hides : heard).add(f),
      removeEventListener: (k: string, f: () => void) => (k === "pagehide" ? hides : heard).delete(f),
    },
  };
}

let t: ReturnType<typeof tab>;
beforeEach(() => {
  t = tab();
  vi.stubGlobal("window", t.window);
});
afterEach(async () => {
  await disarmBack();
  vi.unstubAllGlobals();
});

describe("Back while Drop in is on", () => {
  it("ends Drop in and stays on the map", async () => {
    const ended = vi.fn();
    armBack("/?lat=1", ended);
    expect(t.stack.map((s) => s.url)).toEqual(["/before", "/?lat=1", "/?lat=1"]);
    expect(t.stack[2].state).toEqual({ __NA: true, dropIn: 1 });
    t.go(-1);
    await Promise.resolve();
    expect(ended).toHaveBeenCalledOnce();
    expect(t.at).toBe(1);
    expect(t.heard.size).toBe(0);
    await disarmBack();
    expect(t.at).toBe(1);
  });

  it("is taken out before the city opens, and nothing ends by that", async () => {
    const ended = vi.fn();
    armBack("/?lat=1", ended);
    await disarmBack();
    expect(t.at).toBe(1);
    expect(t.stack[1]).toEqual({ state: { __NA: true }, url: "/?lat=1" });
    expect(ended).not.toHaveBeenCalled();
    expect(t.heard.size).toBe(0);
  });

  it("gives its place to the city, asks for no step back that could come too late, and Back leads to the map", () => {
    const back = vi.spyOn(t.window.history, "back");
    armBack("/?lat=1", () => {});
    leaveFor("/city?lat=1");
    expect(back).not.toHaveBeenCalled();
    expect(t.stack.map((s) => s.url)).toEqual(["/before", "/?lat=1", "/city?lat=1"]);
    expect(t.stack[1].state).toEqual({ __NA: true });
    // Gone, and nothing left over should the browser bring the page back as it was.
    for (const f of [...t.hides]) f();
    expect([t.heard.size, t.hides.size]).toEqual([0, 0]);
  });

  it("still ends Drop in while the city's page is on its way", async () => {
    const ended = vi.fn();
    t.window.location.replace = () => {};
    armBack("/?lat=1", ended);
    leaveFor("/city?lat=1");
    t.go(-1);
    await Promise.resolve();
    expect(ended).toHaveBeenCalledOnce();
    expect([t.heard.size, t.hides.size]).toEqual([0, 0]);
    armBack("/?lat=1", ended);
    leaveFor("/city?lat=1");
    await disarmBack();
    expect(t.at).toBe(1);
    expect(ended).toHaveBeenCalledOnce();
  });

  it("opens the city as one more step where there is none to give", () => {
    t.window.history.pushState = () => { throw new Error("no"); };
    armBack("/?lat=1", () => {});
    leaveFor("/city?lat=1");
    expect(t.stack.map((s) => s.url)).toEqual(["/before", "/?lat=1", "/city?lat=1"]);
  });

  it("asks for one step only, and never waits for ever", async () => {
    vi.useFakeTimers();
    armBack("/?lat=1", () => {});
    armBack("/?lat=2", () => {});
    expect(t.stack).toHaveLength(3);
    t.window.history.back = () => {};
    let done = false;
    void disarmBack().then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(1000);
    expect(done).toBe(true);
    vi.useRealTimers();
  });

  it("does without where the browser forbids it", async () => {
    t.window.history.pushState = () => { throw new Error("no"); };
    armBack("/?lat=1", () => {});
    expect(t.heard.size).toBe(0);
    await disarmBack();
    expect(t.at).toBe(1);
  });
});
