// @vitest-environment node
// Phase 1 preservation contract (2026-12-31): the document surfaces are the
// first migration candidate, so their public addresses and provenance
// promises are frozen here before any shell changes. This test changes no
// behaviour; it fails if a future stack change drops a hub, lists a brief
// in the sitemap, breaks a saved-link redirect, or weakens the cited/dated
// promise. Architecture remains a hypothesis until Cameron approves a phase.
import { describe, expect, it } from "vitest";
import config from "../next.config";
import sitemap from "../app/sitemap";
import { absoluteUrl, PROMISE, PROOF_LINE } from "./seo/base";

describe("document route preservation", () => {
  it("keeps every document hub in the top sitemap, exactly once", () => {
    const paths = sitemap().map((entry) => new URL(entry.url).pathname);
    for (const hub of ["/", "/welcome", "/place", "/metro", "/state", "/catalog", "/lineage"]) {
      expect(paths.filter((path) => path === hub)).toEqual([hub]);
    }
  });

  it("never lists a brief URL in the top sitemap", () => {
    // Briefs are discovered from their place page; a noindex brief in a
    // sitemap teaches crawlers to distrust the file (app/sitemap.ts).
    const paths = sitemap().map((entry) => new URL(entry.url).pathname);
    expect(paths.some((path) => path.includes("/brief"))).toBe(false);
  });

  it("keeps saved-link redirects for practice, drop and santa", async () => {
    const all = (await config.redirects?.()) ?? [];
    const expected: Record<string, string> = {
      "/practice": "/practice/index.html",
      "/santa": "/?santa=1",
      "/santa/index.html": "/?santa=1",
    };
    for (const [source, destination] of Object.entries(expected)) {
      expect(all.filter((r) => r.source === source)).toEqual([
        { source, destination, permanent: false },
      ]);
    }
    // /drop always lands on the static page (PAGE_PATH in lib/dropin/setting.ts);
    // BREAKWATER_ORIGIN only gates /breakwater, never this destination.
    expect(all.filter((r) => r.source === "/drop")).toEqual([
      { source: "/drop", destination: "/drop/index.html", permanent: false },
    ]);
  });

  it("keeps the cited, dated provenance promise intact", () => {
    expect(PROMISE).toContain("cited, dated public record");
    expect(PROMISE).toContain("where it comes from");
    expect(PROMISE).toContain("when it was read");
    expect(PROMISE).toContain("what it leaves out");
    expect(PROOF_LINE).toContain("Sources are named on every record");
    expect(PROOF_LINE).toContain("missing means missing");
  });

  it("never rewrites a citation URL when building absolute URLs", () => {
    const citation = "https://example.gov/records/123?release=2026";
    expect(absoluteUrl(citation)).toBe(citation);
    expect(absoluteUrl("/place/48453")).toMatch(/\/place\/48453$/);
    expect(absoluteUrl("place/48453")).toMatch(/\/place\/48453$/);
  });
});
