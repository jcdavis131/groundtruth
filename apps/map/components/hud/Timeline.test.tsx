import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ clock: { offsetMs: 0, animate: true, multiplier: 1, timeMachine: false } }));
vi.mock("@/lib/store/globe", () => ({ useGlobe: (select: (value: typeof state) => unknown) => select(state) }));
vi.mock("./TimeScrubber", () => ({ default: () => <div>Historical controls</div> }));
import Timeline from "./Timeline";

describe("one clock owner at a time", () => {
  afterEach(() => { state.clock.timeMachine = false; });

  it("keeps ordinary replay controls available inside the collapsed disclosure", () => {
    const html = renderToStaticMarkup(<Timeline />);
    expect(html).toContain('aria-label="Mission time offset"');
    expect(html).toContain('aria-label="Clock speed"');
    expect(html).toContain('aria-label="Pause clock"');
    expect(html).toMatch(/id="map-time-controls" hidden/);
  });

  it("removes generic rate, time-offset and play actions while history owns the clock", () => {
    state.clock.timeMachine = true;
    const html = renderToStaticMarkup(<Timeline compact />);
    expect(html).toContain("Historical playback");
    expect(html).toContain("Historical controls");
    expect(html).not.toContain('aria-label="Mission time offset"');
    expect(html).not.toContain('aria-label="Clock speed"');
    expect(html).not.toContain('aria-label="Pause clock"');
    expect(html).not.toContain('aria-label="Run clock"');
  });
});
