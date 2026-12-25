import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import Insights, { Findings, type BriefFinding } from "./InsightsPanel";

const finding = (id: string, severity: BriefFinding["severity"]): BriefFinding => ({ id, severity, sentence: `Sentence ${id}.`, arithmetic: [`${id} = 1 + 1`], citation: `Source ${id}`, period: "2026-11" });
const words = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
const brief = (findings: BriefFinding[]) => ({ scopeName: "Travis County, TX", generatedAt: "2026-12-25T17:00:00Z", findings });

describe("the insights in the market report", () => {
  it("start with the three gravest, and offer the others with their arithmetic", () => {
    const html = renderToStaticMarkup(<Findings brief={brief([finding("a", "note"), finding("b", "watch"), finding("c", "note"), finding("d", "alert"), finding("e", "note")])} />);
    expect(words(html)).toBe("Alert 2026-11 Sentence d. Watch 2026-11 Sentence b. Note 2026-11 Sentence a. How they are worked out, and 2 more");
    expect(html).toMatch(/<button type="button" aria-expanded="false" aria-controls="insights-list" class="[^"]*min-h-11/);
    expect(html).not.toMatch(/text-\[(8|9|10)/);
  });

  it("say so when the brief has none", () => {
    expect(words(renderToStaticMarkup(<Findings brief={brief([])} />))).toBe("No findings for Travis County, TX in the latest brief.");
  });

  it("have a place of their own while they are asked for", () => {
    expect(renderToStaticMarkup(<Insights />)).toContain('<section aria-label="Insights"');
  });

  it("are the first lines of the report", () => {
    // The report itself is drawn from what the globe has loaded, which a test has not.
    const report = readFileSync(new URL("./MarketReportPanel.tsx", import.meta.url), "utf8");
    expect(report.indexOf("<Insights />")).toBeGreaterThan(report.indexOf("{report && ("));
    expect(report.indexOf("<Insights />")).toBeLessThan(report.indexOf("Momentum index"));
  });
});
