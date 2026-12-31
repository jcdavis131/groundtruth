// The front door as a phone and a crawler get it before JavaScript: the same
// regexes the panel's acceptance check (front-door-check.mjs) runs against the
// served HTML, here against the server render of the chrome and the metadata.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import manifest from "@/app/manifest";
import { BASE_DESCRIPTION, BASE_METADATA, PROMISE, PROOF_LINE } from "@/lib/seo/base";
import { CatalogLink, EXAMPLE_QUERIES, ExampleChips, SiteSearch } from "./FrontDoor";
import MobileTopBar from "./MobileTopBar";
import TitleCard from "./TitleCard";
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
    // The bar is the site's name and the search. It has no button, so no Play and no choice of a field.
    expect(html).not.toMatch(/\bplay\b/i);
    expect(bar(html)).toEqual([]);
    expect(html).not.toContain("aria-current");
  });

  it("on a phone the search text is whole from 320 px up", () => {
    const html = renderToStaticMarkup(<MobileTopBar />);
    // Measured in Chromium in the page's own type: the name with its lamp, and the search text in both of its sizes.
    // The rest is the bar's edges and gap and the search field's own edges.
    const NAME = 80;
    const search = (screen: number) => (screen < 340 ? 80 + 156 : 88 + 167);
    for (const screen of [320, 340, 360, 375, 390, 412, 430]) expect(screen - NAME, `the search text at ${screen}`).toBeGreaterThanOrEqual(search(screen));
    expect(html).toContain('<div class="flex h-11 shrink-0 items-center gap-2 px-1.5 lg:px-2">');
    // The lamp speaks of the globe, not of the page, so it is not in its heading.
    expect(html).toMatch(/<h1 [^>]*>arxiviq<\/h1>/);
    // The narrower search field this counts on, on the smallest screens only.
    expect(html).toMatch(/<input[^>]*max-\[339px\]:pr-2 max-\[339px\]:pl-8 max-\[339px\]:placeholder:text-sm/);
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
    expect(bar(html)).toEqual(["Layers", "Reports", "Explore", "Share", "Tools"]);
    // The dated example record is on the loading card.
    expect(html).not.toContain(PROOF_LINE);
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
    expect(renderToStaticMarkup(<TitleCard />)).toContain(PROOF_LINE);
    expect(PROOF_LINE).toMatch(/Open-Meteo Marine/);
    expect(PROOF_LINE).toMatch(/as of \d{1,2} \w{3} \d{4}/);
    expect(PROOF_LINE).toMatch(/missing means missing/i);
    expect(PROOF_LINE).not.toMatch(/\blive\b/i);
  });

  it("the hero reads as a record before it reads as loading", () => {
    // Server HTML order is the reading order: name, promise, dated proof,
    // and only then the boot status. The type roles ride on classes
    // (globals.css: Hanken name, Newsreader promise, Plex Mono proof and
    // status), so no copy is set under 11 px by a utility class.
    const html = renderToStaticMarkup(<TitleCard />);
    const at = (s: string) => html.indexOf(s);
    expect(at("Embedding Atlas")).toBeGreaterThanOrEqual(0);
    expect(at(PROMISE)).toBeGreaterThan(at("Embedding Atlas"));
    expect(at(PROOF_LINE)).toBeGreaterThan(at(PROMISE));
    expect(at("Acquiring globe")).toBeGreaterThan(at(PROOF_LINE));
    expect(html).toContain("title-card-sheet");
    expect(html).toContain("title-card-promise");
    expect(html).toContain("title-card-proof");
    expect(html).toContain("title-card-status");
    expect(html).not.toMatch(/text-\[(?:[0-9]|10)(?:\.\d+)?px\]/);
    expect(html).not.toContain("blink");
  });
});

describe("example chips", () => {
  it("fit a phone 360 pixels wide, so the row does not scroll sideways", () => {
    const row = renderToStaticMarkup(<MobileTopBar />).split('aria-label="Example searches"')[0].split("<div class=").at(-1)!;
    const step = (classes: string, name: string) => Number(new RegExp(`(?:^|[ "])${name}-([\\d.]+)[ "]`).exec(classes)?.[1]) * 4;
    // globals.css gives every .hud-btn 12 px at each side, outside the layers: a px-* class loses to it.
    const inner = 12;
    // "Try" and the two names, measured in Chromium in the page's own type; 1 px of border at each side of a box.
    const WORDS = 241;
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
    expect(EXAMPLE_QUERIES).toEqual(["Austin, Texas", "Chicago, Illinois"]);
    expect(renderToStaticMarkup(<ExampleChips />)).not.toMatch(/earthquake/i);
  });
});
