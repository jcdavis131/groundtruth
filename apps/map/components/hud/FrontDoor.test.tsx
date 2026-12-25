// The front door as a phone and a crawler get it before JavaScript: the same
// regexes the panel's acceptance check (front-door-check.mjs) runs against the
// served HTML, here against the server render of the chrome and the metadata.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import manifest from "@/app/manifest";
import { BASE_DESCRIPTION, BASE_METADATA, PROMISE, PROOF_LINE } from "@/lib/seo/base";
import { CatalogLink, EXAMPLE_QUERIES, ExampleChips, SiteSearch } from "./FrontDoor";
import MobileTopBar from "./MobileTopBar";
import TopBar from "./TopBar";

const H1 = /<h1[\s>]/i;
const CATALOG = /href="\/catalog"/;
const SEARCH = /<input[^>]*type="search"|role="search"/i;
/** What the buttons in the bar say; the example searches are a row of their own. */
const bar = (html: string) =>
  [...html.split('aria-label="Example searches"')[0].matchAll(/<button.*?<\/button>/g)].map(([b]) => b.replace(/<[^>]*>/g, ""));

describe("the front door in the server HTML", () => {
  it("the search form is a real form that works without JavaScript", () => {
    const html = renderToStaticMarkup(<SiteSearch />);
    expect(html).toMatch(/<form[^>]*role="search"[^>]*action="\/catalog"/);
    expect(html).toMatch(/<input[^>]*type="search"[^>]*name="q"/);
    // 44 px tap target, and no type under 12 px.
    expect(html).toContain("h-11");
    expect(html).not.toMatch(/text-\[(?:[0-9]|1[01])(?:\.\d+)?px\]/);
    expect(renderToStaticMarkup(<CatalogLink />)).toMatch(CATALOG);
  });

  it("the phone header carries the h1, the search field and the catalogue link", () => {
    const html = renderToStaticMarkup(<MobileTopBar />);
    expect(html).toMatch(H1);
    expect(html).toMatch(SEARCH);
    expect(html).toMatch(CATALOG);
    expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
    // The bar is the field and the search: no Play button, and no choice of one beside it.
    expect(html).not.toMatch(/\bplay\b/i);
    expect(bar(html)).toHaveLength(1);
    expect(html).not.toContain("aria-current");
  });

  it("on a phone the search text is whole from 360 px up, and so is the field's name beside it", () => {
    const html = renderToStaticMarkup(<MobileTopBar />);
    const [least, kept, most] = (/max-w-\[clamp\((\d+)px,calc\(100vw-(\d+)px\),(\d+)px\)\]/.exec(html) ?? []).slice(1).map(Number);
    const field = (screen: number) => Math.min(Math.max(screen - kept, least), most);
    // Measured in Chromium in the page's own type. The rest is the bar's edges and gap and the search field's own edges.
    const [CHOOSE, LONGEST_FIELD] = [119, 132];
    const search = (screen: number) => (screen < 400 ? 80 + 156 : 88 + 167);
    for (const screen of [360, 375, 390, 412, 430]) {
      expect(field(screen), `Choose a field at ${screen}`).toBeGreaterThanOrEqual(CHOOSE);
      if (screen >= 375) expect(field(screen), `Water & ecology at ${screen}`).toBeGreaterThanOrEqual(LONGEST_FIELD);
      expect(screen - Math.min(field(screen), LONGEST_FIELD), `the search text at ${screen}`).toBeGreaterThanOrEqual(search(screen));
    }
    // The narrower search field this counts on, on small phones only.
    expect(html).toMatch(/<input[^>]*max-\[399px\]:pr-2 max-\[399px\]:pl-8 max-\[399px\]:placeholder:text-sm/);
  });

  it("the desktop header carries the h1, the search field and the catalogue link", () => {
    const html = renderToStaticMarkup(<TopBar />);
    expect(html).toMatch(H1);
    expect(html).toMatch(SEARCH);
    expect(html).toMatch(CATALOG);
    expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
    expect(html).not.toMatch(/\bplay\b/i);
    expect(html).not.toContain("aria-current");
    // Explore is one of the bar's plain buttons, in the phone's order.
    expect(bar(html).slice(1)).toEqual(["Layers", "Water", "Explore", "Share", "Tools"]);
  });
});

describe("the promise", () => {
  it("is the description everywhere and says what the Atlas is for", () => {
    expect(BASE_DESCRIPTION).toBe(PROMISE);
    expect(PROMISE).toMatch(/record/i);
    expect(PROMISE).toMatch(/cite|source/i);
    expect(PROMISE).toMatch(/place|county|US/);
    expect(BASE_METADATA.openGraph?.description).toBe(PROMISE);
    expect(BASE_METADATA.twitter?.description).toBe(PROMISE);
    expect(manifest().description).toBe(PROMISE);
    for (const s of [PROMISE, JSON.stringify(manifest())]) expect(s).not.toMatch(/spy satellite/i);
  });

  it("uses one name: no unexplained internal codename in the promise", () => {
    expect(PROMISE).not.toMatch(/\beye\b/i);
    expect(PROMISE).toMatch(/^Ask about a US place/);
  });

  it("the proof line is a real dated example, never a live claim", () => {
    expect(PROOF_LINE).toMatch(/Open-Meteo Marine/);
    expect(PROOF_LINE).toMatch(/as of \d{1,2} \w{3} \d{4}/);
    expect(PROOF_LINE).toMatch(/missing means missing/i);
    expect(PROOF_LINE).not.toMatch(/\blive\b/i);
  });
});

describe("example chips", () => {
  it("fit a phone 360 pixels wide, so the row does not scroll sideways", () => {
    const row = renderToStaticMarkup(<MobileTopBar />).split('aria-label="Example searches"')[0].split("<div class=").at(-1)!;
    const button = /<button[^>]*class="([^"]*)"/.exec(renderToStaticMarkup(<ExampleChips />))![1];
    const step = (classes: string, name: string) => Number(new RegExp(`(?:^|[ "])${name}-([\\d.]+)[ "]`).exec(classes)?.[1]) * 4;
    // globals.css gives every .hud-btn 12 px at each side, outside the layers: a plain px-* class loses to it.
    const inner = Number(/ max-\[399px\]:px-([\d.]+)!/.exec(button)?.[1] ?? 3) * 4;
    // "Try" and the two names, measured in Chromium in the page's own type; 1 px of border at each side of a box.
    const WORDS = 272;
    const wide = 2 * (1 + step(row, "px")) + WORDS + 2 * step(row, "gap") + 2 * 2 * (1 + inner);
    // The bar keeps 8 px free at both edges of the screen.
    expect(wide).toBeLessThanOrEqual(360 - 16);
  });

  it("offer real starting points as buttons", () => {
    const html = renderToStaticMarkup(<ExampleChips />);
    for (const q of EXAMPLE_QUERIES) expect(html).toContain(q);
    expect(html.match(/<button/g)).toHaveLength(EXAMPLE_QUERIES.length);
  });

  it("are places: a layer such as earthquakes is not one", () => {
    expect(EXAMPLE_QUERIES).toEqual(["Austin, Texas", "Travis County, Texas"]);
    expect(renderToStaticMarkup(<ExampleChips />)).not.toMatch(/earthquake/i);
  });
});
