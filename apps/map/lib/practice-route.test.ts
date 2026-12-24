// @vitest-environment node
// Regression (dogfood 2026-12-23 P0): /practice was a dead page — the
// trailing-slash redirect stripped to /practice and relative assets 404'd;
// and the field picker auto-opened over the primary search input.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import config from "../next.config";

const root = join(__dirname, "..");

describe("practice route", () => {
  it("redirects /practice to the static page", async () => {
    expect(await config.redirects?.()).toContainEqual({
      source: "/practice",
      destination: "/practice/index.html",
      permanent: false,
    });
  });
  it("anchors relative assets under /practice/ from any URL form", () => {
    const html = readFileSync(join(root, "public/practice/index.html"), "utf8");
    expect(html).toContain('<base href="/practice/">');
  });
});

describe("first-visit picker", () => {
  it("never auto-opens over search", () => {
    const cockpit = readFileSync(join(root, "components/hud/Cockpit.tsx"), "utf8");
    expect(cockpit).not.toContain("setPickerOpen(true)");
  });
});
