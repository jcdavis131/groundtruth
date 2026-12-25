import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GIFTS, TEAM, WAVE, type Sheet } from "./art";
import { MAX_PITCH, placeAt } from "./fx";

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

  it("a phone can hold them: under 16.7 million pixels and 4,096 wide each, and under 2.5 MB together", () => {
    for (const s of [TEAM, WAVE, GIFTS]) {
      expect(size(file(s)).w * size(file(s)).h).toBeLessThan(16_777_216);
      expect(size(file(s)).w).toBeLessThanOrEqual(4096);
    }
    expect([TEAM, WAVE, GIFTS].reduce((sum, s) => sum + statSync(file(s)).size, 0)).toBeLessThan(2_500_000);
  });

  it("every point lies in the picture, and the waving part too", () => {
    expect(TEAM.noses).toHaveLength(TEAM.frames);
    expect(TEAM.lamps).toHaveLength(TEAM.frames);
    expect(WAVE.frames).toBe(TEAM.frames);
    for (const [x, y] of [...TEAM.noses, ...TEAM.lamps, TEAM.anchor, TEAM.trail]) {
      expect(x > 0 && x < TEAM.w && y > 0 && y < TEAM.h).toBe(true);
    }
    expect(WAVE.x + WAVE.w).toBeLessThanOrEqual(TEAM.w);
    expect(WAVE.y + WAVE.h).toBeLessThanOrEqual(TEAM.h);
  });

  it.each([320, 360, 390, 430])("on a phone %d wide Rudolph's nose is on the screen, however steep they fly", (w) => {
    const santa = w * 0.897;
    const place = placeAt({ w, h: 664 }, 364, santa, TEAM.anchor[0] / TEAM.w, true).x;
    for (const [x, y] of TEAM.noses) {
      const [ahead, up] = [(TEAM.anchor[0] - x) / TEAM.w, (TEAM.anchor[1] - y) / TEAM.w];
      for (const turn of [-1, 0, 1]) expect(place - santa * (ahead * Math.cos(MAX_PITCH) + up * turn * Math.sin(MAX_PITCH))).toBeGreaterThan(6);
    }
  });
});
