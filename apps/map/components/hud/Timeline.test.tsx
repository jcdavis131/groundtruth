import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClockBar, ClockState } from "@/lib/store/globe";

const state = vi.hoisted(() => ({
  clock: { offsetMs: 0, animate: true, multiplier: 1, timeMachine: false } as ClockState,
  clockBar: "hidden" as ClockBar,
  setClockBar: (clockBar: ClockBar) => { state.clockBar = clockBar; },
}));
vi.mock("@/lib/store/globe", () => ({ useGlobe: Object.assign((select: (value: typeof state) => unknown) => select(state), { getState: () => state }) }));
vi.mock("@/lib/globe/clock", async (load) => ({
  ...(await load<typeof import("@/lib/globe/clock")>()),
  goLive: () => { state.clock = { offsetMs: 0, animate: true, multiplier: 1, timeMachine: false }; },
}));
vi.mock("@/lib/hooks/useNow", () => ({ useNow: () => Date.UTC(2026, 11, 25, 18) }));
vi.mock("./TimeScrubber", () => ({ default: () => <div>Historical controls</div> }));
import Timeline, { atLiveTime, closeClock, openClock, returnToLive } from "./Timeline";

const LIVE = { offsetMs: 0, animate: true, multiplier: 1, timeMachine: false };
const html = (compact = false) => renderToStaticMarkup(<Timeline compact={compact} />);

beforeEach(() => {
  state.clock = { ...LIVE };
  state.clockBar = "hidden";
});

describe("the clock comes when it is asked for, or when the map is not at live time", () => {
  let focused: string | null;
  let unseen: string | null;
  beforeEach(() => {
    focused = unseen = null;
    vi.stubGlobal("document", { getElementById: (id: string) => ({ focus: () => { focused = id; }, getClientRects: () => ({ length: id === unseen ? 0 : 1 }) }) });
    vi.stubGlobal("requestAnimationFrame", (run: () => void) => run());
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("is not on the first screen", () => {
    expect(html()).toBe("");
    expect(html(true)).toBe("");
  });

  it("opens with its controls and takes the focus", () => {
    openClock();
    expect(html()).not.toMatch(/id="map-time-controls" hidden/);
    expect(focused).toBe("map-time-toggle");
    for (const compact of [true, false]) expect(html(compact)).toContain('id="map-time-toggle"');
  });

  it("gives the focus to its X where there is no room for the controls", () => {
    unseen = "map-time-toggle";
    openClock();
    expect(focused).toBe("map-time-close");
    for (const compact of [true, false]) expect(html(compact)).toMatch(/id="map-time-close"[^>]*aria-label="Close the clock"/);
  });

  it("is never wider than its place", () => {
    openClock();
    expect(/<div[^>]*class="(map-timeline[^"]*)"/.exec(html())![1].split(" ")).toContain("max-w-full");
  });

  it.each<[string, Partial<ClockState>]>([
    ["another time", { offsetMs: -6 * 3_600_000 }],
    ["another speed", { multiplier: 60 }],
    ["a stopped clock", { animate: false }],
    ["the time machine", { timeMachine: true }],
  ])("shows itself with %s, folded", (_, patch) => {
    state.clock = { ...LIVE, ...patch };
    expect(atLiveTime(state.clock)).toBe(false);
    expect(html(true)).toMatch(/id="map-time-controls" hidden/);
  });

  it("takes a map less than a minute behind for live", () => {
    expect(atLiveTime({ ...LIVE, offsetMs: -59_000 })).toBe(true);
    expect(atLiveTime({ ...LIVE, offsetMs: 61_000 })).toBe(false);
  });

  it("closes for good: the map is back at live time and the focus at Tools", () => {
    openClock();
    state.clock = { ...LIVE, offsetMs: 3_600_000 };
    expect(html()).toContain('aria-label="Close the clock and return to live time"');
    closeClock();
    expect(html()).toBe("");
    expect(focused).toBe("map-tools-trigger");
  });

  it("says the hours up to a day from now, and beyond that the date", () => {
    const words = () => /data-state="off"[^>]*>(.*?)<button/.exec(html(true))![1].replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
    state.clock = { ...LIVE, offsetMs: -6 * 3_600_000 };
    expect(words()).toBe("12:00:00Z −6h00m");
    state.clock = { ...LIVE, offsetMs: -132 * 86_400_000 };
    expect(words()).toBe("2026-08-15 18:00:00Z");
  });

  it("Live leaves a clock that was asked for, and takes away one that showed itself", () => {
    openClock();
    state.clock = { ...LIVE, multiplier: 600 };
    returnToLive();
    expect(focused).toBe("map-time-toggle");
    expect(html()).toContain('aria-label="Close the clock"');
    state.clockBar = "hidden";
    returnToLive();
    expect(focused).toBe("map-tools-trigger");
    expect(html()).toBe("");
  });
});

describe("one clock owner at a time", () => {
  it("keeps ordinary replay controls available inside the collapsed disclosure", () => {
    state.clockBar = "bar";
    expect(html()).toContain('aria-label="Mission time offset"');
    expect(html()).toContain('aria-label="Clock speed"');
    expect(html()).toContain('aria-label="Pause clock"');
    expect(html()).toMatch(/id="map-time-controls" hidden/);
  });

  it("removes generic rate, time-offset and play actions while history owns the clock", () => {
    state.clock = { ...LIVE, timeMachine: true };
    const shown = html(true);
    expect(shown).toContain("Historical playback");
    expect(shown).toContain("Historical controls");
    expect(shown).not.toContain('aria-label="Mission time offset"');
    expect(shown).not.toContain('aria-label="Clock speed"');
    expect(shown).not.toContain('aria-label="Pause clock"');
    expect(shown).not.toContain('aria-label="Run clock"');
  });
});
