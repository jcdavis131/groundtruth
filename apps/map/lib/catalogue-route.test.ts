// @vitest-environment node
// Catalogue (2026-12-31): the UI label says "Catalogue", the document
// route is /catalog, and /catalogue answered 404 live. Both spellings
// now land on the same cited record; the canonical stays /catalog.
import { describe, expect, it } from "vitest";
import config from "../next.config";
import sitemap from "../app/sitemap";

describe("catalogue route", () => {
  it("lands both British spellings on the catalog document", async () => {
    const all = (await config.redirects?.()) ?? [];
    for (const source of ["/catalogue", "/catalogue/index.html"]) {
      expect(all.filter((r) => r.source === source)).toEqual([
        { source, destination: "/catalog", permanent: false },
      ]);
    }
  });

  it("keeps /catalog as the only canonical in the sitemap", () => {
    const paths = sitemap().map((entry) => new URL(entry.url).pathname);
    expect(paths.filter((path) => path === "/catalog")).toEqual(["/catalog"]);
    expect(paths.some((path) => path.startsWith("/catalogue"))).toBe(false);
  });
});
