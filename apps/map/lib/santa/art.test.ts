import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GIFTS, TEAM, WAVE, type Sheet } from "./art";

const file = (s: Sheet) => join(__dirname, "../../public", s.src);

/** The size written in a .webp file with transparency (the VP8X chunk holds each side minus one). */
function size(path: string) {
  const b = readFileSync(path);
  expect(b.toString("latin1", 12, 16)).toBe("VP8X");
  return { w: b.readUIntLE(24, 3) + 1, h: b.readUIntLE(27, 3) + 1 };
}

describe("Santa's sheets", () => {
  it.each([["team", TEAM, 1], ["wave", WAVE, 1], ["gifts", GIFTS, GIFTS.kinds]] as const)("%s: the file is as large as art.ts says", (_, s, rows) => {
    expect(size(file(s))).toEqual({ w: s.w * s.cols, h: s.h * Math.ceil(s.frames / s.cols) * rows });
  });

  it("a phone can hold them: under 16.7 million pixels each, and under 2.5 MB together", () => {
    for (const s of [TEAM, WAVE, GIFTS]) expect(size(file(s)).w * size(file(s)).h).toBeLessThan(16_777_216);
    expect([TEAM, WAVE, GIFTS].reduce((sum, s) => sum + statSync(file(s)).size, 0)).toBeLessThan(2_500_000);
  });

  it("every point lies in the picture, and the waving part too", () => {
    expect(TEAM.noses).toHaveLength(TEAM.frames);
    expect(WAVE.frames).toBe(TEAM.frames);
    for (const [x, y] of [...TEAM.noses, TEAM.anchor]) {
      expect(x > 0 && x < TEAM.w && y > 0 && y < TEAM.h).toBe(true);
    }
    expect(WAVE.x + WAVE.w).toBeLessThanOrEqual(TEAM.w);
    expect(WAVE.y + WAVE.h).toBeLessThanOrEqual(TEAM.h);
  });
});
