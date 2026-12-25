// @vitest-environment node
// Santa (2026-12-24): there is one tracker, the one on the globe. /santa and
// the address it used to lead to both open it; saved links keep working.
// The earlier static page stays in the repo and must keep labelling its
// source honestly — Google Santa Tracker's published route, interpolated
// marker, modelled fallback named.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import config from "../next.config";

const root = join(__dirname, "..");

describe("santa route", () => {
  it("opens the tracker on the globe, also from the old page's own address", async () => {
    const all = (await config.redirects?.()) ?? [];
    for (const source of ["/santa", "/santa/index.html"]) {
      expect(all.filter((r) => r.source === source)).toEqual([
        { source, destination: "/?santa=1", permanent: false },
      ]);
    }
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
