import { describe, expect, it } from "vitest";
import { dropCell } from "@/lib/dropin/city";
import { cellBox, parseCellRequest, quarters, stepOf, windowOf } from "./grid";

const ask = (q: string) => parseCellRequest(new URLSearchParams(q));

describe("the cells", () => {
  it.each([
    ["Austin", -97.7429, 30.2682, -9399, 3363], ["Mexico City", -99.1332, 19.4326, -10436, 2159], ["Venice", 12.3379, 45.4339, 963, 5048],
    ["Buenos Aires", -58.3816, -34.6037, -5357, -3845], ["Reykjavik", -21.9426, 64.1466, -1066, 7127],
  ])("are the ones the page counts: %s", (_name, lon, lat, cx, cy) => {
    expect(dropCell([lon, lat])).toMatchObject({ cx, cy });
    const [w, s, e, n] = cellBox({ cx, cy });
    expect(w <= lon && lon < e && s <= lat && lat < n).toBe(true);
  });

  it("agree with the page's own formula in every row, both sides of the equator and of Greenwich", () => {
    for (let cy = -8888; cy <= 8888; cy += 7) {
      for (const cx of [-1201, -1, 0, 1, 977]) {
        const [w, s, e, n] = cellBox({ cx, cy });
        const got = dropCell([(w + e) / 2, (s + n) / 2]);
        expect([got.cx, got.cy]).toEqual([cx, cy]);
        expect(got.lon).toBeCloseTo((cx + 0.5) * stepOf(cy), 5);
      }
    }
  });

  it("have a window 66 m wider on each side, in at most 7 decimals, and four quarters that fill it", () => {
    const [w, s, e, n] = cellBox({ cx: -9399, cy: 3363 });
    const box = windowOf({ cx: -9399, cy: 3363 });
    expect(box[1]).toBeCloseTo(s - 0.0006, 7);
    expect(box[3]).toBeCloseTo(n + 0.0006, 7);
    const wide = 0.0006 / Math.cos((3363.5 * 0.009 * Math.PI) / 180);
    expect(box[0]).toBeCloseTo(w - wide, 7);
    expect(box[2]).toBeCloseTo(e + wide, 7);
    for (const v of box) expect(v).toBe(Number(v.toFixed(7)));
    const parts = quarters(box);
    const [x, y] = [parts[0][2], parts[0][3]];
    expect(parts).toEqual([[box[0], box[1], x, y], [x, box[1], box[2], y], [box[0], y, x, box[3]], [x, y, box[2], box[3]]]);
  });
});

describe("parseCellRequest", () => {
  it("reads a cell and its two parts", () => {
    expect(ask("cx=-6218&cy=4528")).toEqual({ cell: { cx: -6218, cy: 4528 }, part: "scene" });
    expect(ask("cy=0&part=ground&cx=0")).toEqual({ cell: { cx: 0, cy: 0 }, part: "ground" });
  });
  it.each([
    "", "cx=1", "cy=1", "cx=1&cy=", "cx=01&cy=1", "cx=%2B1&cy=1", "cx=1.0&cy=1", "cx=1e2&cy=1", "cx=-0&cy=1", "cx=1&cy=1&cy=1", "cx=1&cy=1&part=", "cx=1&cy=1&part=scene",
    "cx=1&cy=1&part=ground&part=ground", "cx=1&cy=1&lat=30", "lat=30&lon=-97", "cx=1&cy=1&url=https%3A%2F%2Fexample.com", "cx=1&cy=1&_=1", "cx=9999999&cy=1",
  ])("refuses %s", (q) => expect(ask(q)).toHaveProperty("error"));
  it("ends at 80 degrees and before the 180 degree line", () => {
    expect(ask("cx=0&cy=8888")).toHaveProperty("cell");
    expect(ask("cx=0&cy=8889")).toHaveProperty("error");
    expect(ask("cx=0&cy=-8889")).toHaveProperty("cell");
    expect(ask("cx=0&cy=-8890")).toHaveProperty("error");
    // At the equator a column is 0.009 degrees: 20,000 of them end exactly on the line.
    expect(ask("cx=19998&cy=0")).toHaveProperty("cell");
    expect(ask("cx=19999&cy=0")).toHaveProperty("error");
    expect(ask("cx=-19999&cy=0")).toHaveProperty("cell");
    expect(ask("cx=-20000&cy=0")).toHaveProperty("error");
    expect(ask("cx=90000&cy=0")).toHaveProperty("error");
  });
});
