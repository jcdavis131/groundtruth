import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import Insights, { briefScope, Findings, insightsText, type BriefFinding } from "./InsightsPanel";

const finding = (id: string, severity: BriefFinding["severity"]): BriefFinding => ({ id, severity, sentence: `Sentence ${id}.`, arithmetic: [`${id} = 1 + 1`], citation: `Source ${id}`, period: "2026-11" });
const words = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
const brief = (findings: BriefFinding[]) => ({ scopeName: "Travis County, TX", generatedAt: "2026-12-25T17:00:00Z", findings });

describe("the insights in the market report", () => {
  it("start with the three gravest, and offer the others with their arithmetic", () => {
    const html = renderToStaticMarkup(<Findings brief={brief([finding("a", "note"), finding("b", "watch"), finding("c", "note"), finding("d", "alert"), finding("e", "note")])} />);
    expect(words(html)).toBe("Alert 2026-11 Sentence d. Watch 2026-11 Sentence b. Note 2026-11 Sentence a. How they are worked out, and 2 more");
    expect(html).toMatch(/<button type="button" aria-expanded="false" aria-controls="[^"]+" class="[^"]*min-h-11/);
    expect(html).not.toMatch(/text-\[(8|9|10)/);
  });

  it("say so when the brief has none", () => {
    expect(words(renderToStaticMarkup(<Findings brief={brief([])} />))).toBe("No findings for Travis County, TX in the latest brief.");
  });

  it("are asked for the place the report is about, and for nothing outside the United States", () => {
    expect(briefScope({ level: "county", geoid: "48453" })).toBe("county:48453");
    expect(briefScope({ level: "state", geoid: "48" })).toBe("state:TX");
    // The brief knows no territory but Puerto Rico.
    expect(briefScope({ level: "state", geoid: "66" })).toBeNull();
    const drawn = (area: Parameters<typeof Insights>[0]["area"]) => words(renderToStaticMarkup(<Insights area={area} onBrief={() => {}} />));
    expect(drawn({ level: "county", geoid: "48453", name: "Travis, TX" })).toBe("Insights · Travis, TX Asking for the findings…");
    expect(drawn(null)).toBe("");
  });

  it("go with the report when it is copied as text, all of them", () => {
    expect(insightsText(brief([finding("a", "note"), finding("d", "alert")]))).toBe(
      "INSIGHTS · Travis County, TX · brief generated 2026-12-25T17:00:00Z\n  Alert: Sentence d. (2026-11) Basis: Source d\n  Note: Sentence a. (2026-11) Basis: Source a",
    );
    expect(insightsText(brief([]))).toContain("No findings.");
  });

  it("go with the report when it is copied, saved and computed again", () => {
    const report = readFileSync(new URL("./MarketReportPanel.tsx", import.meta.url), "utf8");
    expect(report).toContain("${marketReportText(report)}\\n\\n${insightsText(brief)}");
    expect(report).toContain("JSON.stringify({ ...report, insights: brief }");
    expect(report).toMatch(/<Insights area=\{report\.area\} asked=\{asked\}/);
  });

  it("are the first lines of the report", () => {
    // The report itself is drawn from what the globe has loaded, which a test has not.
    const report = readFileSync(new URL("./MarketReportPanel.tsx", import.meta.url), "utf8");
    expect(report.indexOf("<Insights area={report.area}")).toBeGreaterThan(report.indexOf("{report && ("));
    expect(report.indexOf("<Insights area={report.area}")).toBeLessThan(report.indexOf("Momentum index"));
  });
});
