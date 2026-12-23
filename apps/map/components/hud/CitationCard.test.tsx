import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import CitationCard, { citationText } from "./CitationCard";

describe("citation handover", () => {
  it("names the record, its source and its date", () => {
    const text = citationText({
      name: "Travis County",
      layerLabel: "Counties",
      kind: "county",
      source: "US Census Bureau",
      observedAt: Date.UTC(2026, 11, 23, 10, 30),
    });
    expect(text).toContain("Travis County (Counties, county) — Embedding Atlas");
    expect(text).toContain("Source: US Census Bureau");
    expect(text).toContain("Seen: 2026-12-23 10:30 UTC");
    expect(text).toMatch(/Missing means missing/);
  });

  it("missing source and date stay missing, never invented", () => {
    const text = citationText({ name: "Unnamed", layerLabel: "Places" });
    expect(text).toContain("Source: not named on this record.");
    expect(text).toContain("Seen: no date on this record.");
  });

  it("a simulated record says so", () => {
    expect(citationText({ name: "X", layerLabel: "Y", simulated: true })).toMatch(/Simulated/);
  });

  it("renders copy, share and next-place actions", () => {
    const html = renderToStaticMarkup(
      <CitationCard record={{ name: "Austin", layerLabel: "Places", source: "US Census Bureau" }} />,
    );
    expect(html).toContain("Copy citation");
    expect(html).toContain("Share view");
    expect(html).toContain("Next place");
    expect(html).toContain("Published by");
  });
});
