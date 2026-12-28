// Budget arithmetic only — these numbers are fixtures, not measurements of
// the served route. Real rows come from a preview deployment or field data,
// labelled lab/field by whoever feeds them in (see cwv.ts).
import { describe, expect, it } from "vitest";
import { checkCwv, CWV_BUDGET } from "./cwv";

describe("checkCwv", () => {
  it("passes inside budget and reports headroom per metric", () => {
    const { rows, pass } = checkCwv({ lcpMs: 1800, inpMs: 120, cls: 0.04, jsKb: 300 });
    expect(pass).toBe(true);
    expect(rows.map((r) => r.metric)).toEqual(["LCP", "INP", "CLS", "JS"]);
    expect(rows.find((r) => r.metric === "LCP")?.headroom).toBe(700);
    expect(rows.find((r) => r.metric === "CLS")?.headroom).toBe(0.06);
  });

  it("fails any metric over budget, boundary inclusive", () => {
    expect(checkCwv({ lcpMs: CWV_BUDGET.lcpMs, inpMs: 200, cls: 0.1, jsKb: 350 }).pass).toBe(true);
    const over = checkCwv({ lcpMs: 2600, inpMs: 120, cls: 0.04, jsKb: 300 });
    expect(over.pass).toBe(false);
    expect(over.rows.find((r) => r.metric === "LCP")?.pass).toBe(false);
    expect(over.rows.find((r) => r.metric === "LCP")?.headroom).toBe(-100);
  });
});
