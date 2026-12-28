// Core Web Vitals budget checker (cheat-sheet §14, Prompt 3).
//
// Pure budget arithmetic only. It proves nothing about the served route:
// numbers fed to it must come from a preview deployment or field data and
// be labelled lab/field by the caller. Never claim CWV from a local dev
// build. Wiring to a CI/lab script against a preview URL is the deferred
// step (see README.md in this folder); the JS figure is a local budget,
// not a web standard.

export interface CwvBudget {
  lcpMs: number;
  inpMs: number;
  cls: number;
  /** Local budget, labelled as such — not a web standard. */
  jsKb: number;
}

export const CWV_BUDGET: CwvBudget = { lcpMs: 2500, inpMs: 200, cls: 0.1, jsKb: 350 };

export interface CwvMeasurement {
  lcpMs: number;
  inpMs: number;
  cls: number;
  jsKb: number;
}

export interface CwvRow {
  metric: "LCP" | "INP" | "CLS" | "JS";
  value: number;
  budget: number;
  unit: string;
  pass: boolean;
  headroom: number;
}

export function checkCwv(
  m: CwvMeasurement,
  budget: CwvBudget = CWV_BUDGET,
): { rows: CwvRow[]; pass: boolean } {
  const rows: CwvRow[] = (
    [
      { metric: "LCP", value: m.lcpMs, budget: budget.lcpMs, unit: "ms" },
      { metric: "INP", value: m.inpMs, budget: budget.inpMs, unit: "ms" },
      { metric: "CLS", value: m.cls, budget: budget.cls, unit: "" },
      { metric: "JS", value: m.jsKb, budget: budget.jsKb, unit: "KB" },
    ] as const
  ).map((r) => ({
    ...r,
    pass: r.value <= r.budget,
    headroom: +(r.budget - r.value).toFixed(r.metric === "CLS" ? 3 : 0),
  }));
  return { rows, pass: rows.every((r) => r.pass) };
}
