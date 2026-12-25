import { describe, expect, it, vi } from "vitest";

const clock = vi.hoisted(() => ({ currentTime: "a day in August", multiplier: 60, shouldAnimate: false }));
vi.mock("./cesium", () => ({ getViewer: () => ({ clock }), getCesium: () => ({ JulianDate: { now: () => "now" } }) }));
vi.mock("./registry", () => ({ allRenderers: () => [] }));
import { useGlobe } from "@/lib/store/globe";
import { useReleases } from "@/lib/releases/store";
import { goLive } from "./clock";

describe("live time", () => {
  it("lets go of the release's day that set the clock, wherever it is asked for, so a shared link does not set it again", () => {
    useReleases.getState().setVintage("2026-08-15");
    useGlobe.getState().setClock({ offsetMs: -132 * 86_400_000, multiplier: 60, animate: false, timeMachine: true });
    goLive();
    expect(clock).toEqual({ currentTime: "now", multiplier: 1, shouldAnimate: true });
    expect(useGlobe.getState().clock).toMatchObject({ offsetMs: 0, multiplier: 1, animate: true, timeMachine: false });
    expect(useReleases.getState().vintage).toBeNull();
  });
});
