// What the Tools menu holds, in order. Its popup draws into a portal, which server markup leaves
// out, so the popover is a stand-in that draws in place.
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import MapToolsMenu from "./MapToolsMenu";

vi.mock("@base-ui/react/popover", () => {
  const Pass = ({ children }: { children?: ReactNode }) => children;
  return { Popover: { Root: Pass, Trigger: Pass, Portal: Pass, Positioner: Pass, Popup: Pass, Title: Pass } };
});

/** The words of every entry, a list for each section. */
const menu = (mobile: boolean) =>
  renderToStaticMarkup(<MapToolsMenu mobile={mobile} />).split("<section").slice(1)
    .map((section) => [...section.matchAll(/<(button|a|p)[ >].*?<\/\1>/g)].map(([entry]) => entry.replace(/<[^>]*>/g, "")));

const REPORTS = ["Boundary stack", "Water report", "Market report", "Signals", "Screener", "Releases", "Watchlists", "Space weather", "Insights", "Measure"];
const PLACES = ["Drop in", "Enter live world", "Practice course", "Home view", "Clear selection", "Start teleporting"];

describe("the Tools menu", () => {
  beforeEach(() => { vi.stubEnv("BREAKWATER_DROP_IN", "page"); });
  afterEach(() => { vi.unstubAllEnvs(); });

  it("starts with Drop in after the reports, and has no other modes than these", () => {
    expect(menu(false)).toEqual([REPORTS, PLACES, ["Voice control", "Desk workspace", "Toggle theme", "Settings and keys", "Catalogue", "About &amp; data sources"]]);
  });

  it("fills its two columns on a phone: the desk's line stands beside About, not in a row of its own", () => {
    const sections = menu(true);
    expect(sections).toEqual([REPORTS, PLACES, ["Voice control", "Share map", "Toggle theme", "Settings and keys", "Catalogue", "About &amp; data sources", "Desk workspace is available on desktop."]]);
    // Voice control is a full row; everything else takes one of the two columns.
    expect(sections.map((entries) => entries.filter((e) => e !== "Voice control").length % 2)).toEqual([0, 0, 0]);
  });
});
