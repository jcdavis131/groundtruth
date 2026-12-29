// The welcome page as a crawler and a no-JavaScript phone get it: the real
// promise, the dated proof line, a working search form, doors to real
// routes, and the papercraft artwork labelled as generated, never as data.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PROMISE, PROOF_LINE } from "@/lib/seo/base";
import WelcomePage, { metadata } from "./page";

describe("the welcome page in the server HTML", () => {
  const html = renderToStaticMarkup(<WelcomePage />);

  it("carries the promise and the dated proof line, verbatim", () => {
    expect(html).toContain(PROMISE);
    expect(html).toContain(PROOF_LINE);
    expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
  });

  it("labels the artwork as generated, not data", () => {
    expect(html).toMatch(/Generated papercraft artwork/);
    expect(html).toMatch(/not data/);
    expect(html).toContain("papercraft-observatory");
  });

  it("search is a real form that works without JavaScript", () => {
    expect(html).toMatch(/<form[^>]*role="search"[^>]*action="\/catalog"/);
    expect(html).toMatch(/<input[^>]*type="search"[^>]*name="q"/);
  });

  it("every door is a real route", () => {
    for (const href of ["/", "/catalog", "/place", "/lineage"]) {
      expect(html).toContain(`href="${href}"`);
    }
  });

  it("metadata names the page and its canonical", () => {
    expect(metadata.title).toBe("Welcome");
    expect(metadata.description).toBe(PROMISE);
    expect(metadata.alternates?.canonical).toMatch(/\/welcome$/);
  });
});
