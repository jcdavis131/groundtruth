// @vitest-environment node
// Computed WCAG AA ratios over the real tokens in app/globals.css, both
// themes (cheat-sheet §13, Prompt 2). No new CSS: if a token edit drops a
// text pair under 4.5:1, this fails instead of the claim being eyeballed.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkContrast, contrastRatio, cssVars, resolveVar, type ContrastPair } from "./contrast";

const css = readFileSync(join(__dirname, "..", "..", "app/globals.css"), "utf8");
const paper = cssVars(css, ":root");
// Night-board: .dark overrides, with --night-* values defined under :root.
const night = { ...paper, ...cssVars(css, ".dark") };

// Text pairs a reader actually meets: ink and muted on both surfaces,
// primary as text and as a filled button, and the status inks on the sheet.
const PAIRS: Array<[string, string]> = [
  ["--foreground", "--background"],
  ["--foreground", "--card"],
  ["--muted-foreground", "--background"],
  ["--muted-foreground", "--card"],
  ["--primary", "--background"],
  ["--primary", "--card"],
  ["--primary-foreground", "--primary"],
  ["--card-foreground", "--card"],
  ["--alert", "--card"],
  ["--warn", "--card"],
  ["--signal", "--card"],
  ["--destructive", "--card"],
  ["--signal-foreground", "--signal"],
];

function pairsFor(vars: Record<string, string>): { pairs: ContrastPair[]; backdrop: string } {
  const backdrop = resolveVar(vars, "--background");
  if (!backdrop) throw new Error("--background missing from globals.css");
  const pairs = PAIRS.map(([fg, bg]) => {
    const fgValue = resolveVar(vars, fg);
    const bgValue = resolveVar(vars, bg);
    if (!fgValue || !bgValue) throw new Error(`token missing from globals.css: ${fg} / ${bg}`);
    return { name: `${fg} on ${bg}`, fg: fgValue, bg: bgValue };
  });
  return { pairs, backdrop };
}

describe("Drafting Board tokens in app/globals.css", () => {
  it.each([
    ["paper (default)", paper],
    ["night-board (.dark)", night],
  ])("every text pair meets WCAG AA 4.5:1 — %s", (_theme, vars) => {
    const { pairs, backdrop } = pairsFor(vars);
    const results = checkContrast(pairs, backdrop);
    expect(results.filter((r) => !r.pass)).toEqual([]);
    expect(results).toHaveLength(PAIRS.length);
  });

  it("computes known ratios and composites translucent surfaces", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 1);
    expect(contrastRatio("#ffffff", "#ffffff")).toBeCloseTo(1, 5);
    // rgba(0,0,0,0.5) over white is the same grey as #808080-ish text.
    expect(contrastRatio("rgba(0, 0, 0, 0.5)", "#ffffff")).toBeCloseTo(
      contrastRatio("#808080", "#ffffff"),
      1,
    );
  });

  it("counterexample: a washed-out ink FAILS AA", () => {
    const [result] = checkContrast([{ name: "grey on paper", fg: "#9a958a", bg: "#c9c3b4" }]);
    expect(result.pass).toBe(false);
    expect(result.ratio).toBeLessThan(4.5);
  });
});
