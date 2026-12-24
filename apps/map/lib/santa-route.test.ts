// @vitest-environment node
// Santa tracker (2026-12-24): /santa must land on the static page like
// /practice, and the page must label its source honestly — Google Santa
// Tracker's published route, interpolated marker, modelled fallback named.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import config from "../next.config";

const root = join(__dirname, "..");

describe("santa route", () => {
  it("redirects /santa to the static page", async () => {
    expect(await config.redirects?.()).toContainEqual({
      source: "/santa",
      destination: "/santa/index.html",
      permanent: false,
    });
  });
  it("anchors relative assets under /santa/ and labels its source", () => {
    const html = readFileSync(join(root, "public/santa/index.html"), "utf8");
    expect(html).toContain('<base href="/santa/">');
    expect(html).toContain("Google Santa Tracker");
    expect(html).toContain("not a GPS feed");
    expect(html).toContain("MODELLED ROUTE");
    expect(html).toContain("Austin is not a published stop");
  });
});
