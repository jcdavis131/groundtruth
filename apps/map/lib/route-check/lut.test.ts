// One consistent grade for map screenshots (cheat-sheet §13, Prompt 3):
// identity at defaults, clamped output, deterministic regeneration, and
// the params recorded with the LUT so a graded image carries its recipe.
import { describe, expect, it } from "vitest";
import { buildLut, gradePixel, GRADE_DEFAULT } from "./lut";

describe("gradePixel / buildLut", () => {
  it("is identity at defaults", () => {
    expect(gradePixel([12, 128, 250])).toEqual([12, 128, 250]);
    expect(gradePixel([0, 0, 0])).toEqual([0, 0, 0]);
    expect(gradePixel([255, 255, 255])).toEqual([255, 255, 255]);
  });

  it("clamps output and desaturates to luma at saturation 0", () => {
    expect(gradePixel([250, 250, 250], { gain: 2 })).toEqual([255, 255, 255]);
    const grey = gradePixel([200, 40, 40], { saturation: 0 });
    expect(grey[0]).toBe(grey[1]);
    expect(grey[1]).toBe(grey[2]);
  });

  it("builds size^3 deterministic entries with params recorded", () => {
    const a = buildLut(4, { gamma: 1.1 });
    const b = buildLut(4, { gamma: 1.1 });
    expect(a.entries).toHaveLength(64);
    expect(a.entries).toEqual(b.entries);
    expect(a.params).toEqual({ ...GRADE_DEFAULT, gamma: 1.1 });
    for (const entry of a.entries)
      for (const channel of entry) {
        expect(channel).toBeGreaterThanOrEqual(0);
        expect(channel).toBeLessThanOrEqual(1);
      }
  });
});
