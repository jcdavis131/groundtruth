import { describe, expect, it, vi } from "vitest";
import { PRACTICE_SCENE_KEY, stashPracticeScene } from "./LiveWorldPanel";

describe("practice scene handoff", () => {
  it("stashes only a ready scene/2 object under the practice key", () => {
    const setItem = vi.fn();
    const scene = { schema: "arxiviq.scene/2", roads: [], buildings: [] };
    expect(stashPracticeScene(scene, { setItem })).toBe(true);
    expect(setItem).toHaveBeenCalledWith(PRACTICE_SCENE_KEY, JSON.stringify(scene));
  });

  it("refuses other schemas and recovers from storage failure", () => {
    const setItem = vi.fn(() => { throw new Error("quota"); });
    expect(stashPracticeScene({ schema: "arxiviq.scene/1" }, { setItem })).toBe(false);
    expect(setItem).not.toHaveBeenCalled();
    expect(stashPracticeScene({ schema: "arxiviq.scene/2" }, { setItem })).toBe(false);
  });
});
