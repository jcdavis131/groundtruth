// What the Tools menu holds, in order, under the bar it opens from. Its popup draws into a portal, which
// server markup leaves out, so the popover is a stand-in that draws in place.
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTeleport } from "@/lib/live/teleportStore";
import { PERSONAS } from "@/lib/personas/registry";
import { useLens } from "@/lib/personas/store";
import { useGlobe } from "@/lib/store/globe";
import MobileNav from "./MobileNav";
import TopBar from "./TopBar";

vi.mock("@base-ui/react/popover", () => {
  const Pass = ({ children }: { children?: ReactNode }) => children;
  return { Popover: { Root: Pass, Trigger: Pass, Portal: Pass, Positioner: Pass, Popup: Pass, Title: Pass } };
});

// Static markup reads a zustand store's first state, so a test writes there and puts it back.
const undo: Array<() => void> = [];
function show<T extends object>(store: { getInitialState: () => T }, patch: Partial<T>) {
  const first = store.getInitialState();
  const was = { ...first };
  undo.push(() => Object.assign(first, was));
  Object.assign(first, patch);
}

const bar = (mobile: boolean) => renderToStaticMarkup(mobile ? <MobileNav /> : <TopBar />);
const sections = (mobile: boolean) => bar(mobile).split("<section").slice(1).map((s) => s.split("</section>")[0]);
/** The words of every entry, a list for each section. */
const menu = (mobile: boolean) =>
  sections(mobile).map((s) => [...s.matchAll(/<(button|a|p)[ >].*?<\/\1>/g)].map(([entry]) => entry.replace(/<[^>]*>/g, "")));

const REPORTS = ["Boundary stack", "Market report", "Signals", "Screener", "Releases", "Watchlists", "Space weather", "Insights"];
const PLACES = ["Drop in", "Enter live world", "Practice course", "Home view", "Measure", "Time", "Start teleporting"];
const REST = ["Toggle theme", "Settings and keys", "Catalogue", "About &amp; data sources"];
const selected = () => show(useGlobe, { selected: { layer: "water", id: "a" } });
const teleporting = () => show(useTeleport, { active: true });

describe("the Tools menu", () => {
  beforeEach(() => { vi.stubEnv("BREAKWATER_DROP_IN", "page"); });
  afterEach(() => {
    vi.unstubAllEnvs();
    for (const back of undo.splice(0).reverse()) back();
  });

  it("starts with Drop in after the reports, and has no other modes than these", () => {
    expect(menu(false)).toEqual([REPORTS, PLACES, ["Voice control", "Desk workspace", ...REST]]);
  });

  it("is the same on a phone, with Share for the desk, which a phone does not have", () => {
    expect(menu(true)).toEqual([REPORTS, PLACES, ["Voice control", "Share map", ...REST]]);
  });

  it.each([null, ...PERSONAS.map((p) => p.id)])("leaves out the report the bar shows, and only that one (field: %s)", (personaId) => {
    show(useLens, { personaId });
    for (const mobile of [true, false]) {
      const shown = /id="map-role-trigger"[^>]*title="([^"]*)"|title="([^"]*)"[^>]*id="map-role-trigger"/.exec(bar(mobile));
      const report = shown?.[1] ?? shown?.[2];
      const listed = menu(mobile)[0].filter((entry) => entry !== "Insights");
      expect(listed).not.toContain(report);
      expect([report, ...listed].sort()).toEqual(["Boundary stack", "Market report", "Releases", "Screener", "Signals", "Space weather", "Watchlists", "Water report"]);
    }
  });

  it("offers Clear selection while something is selected, also when its record is not loaded, and not otherwise", () => {
    expect(menu(true).flat()).not.toContain("Clear selection");
    selected();
    expect(useGlobe.getInitialState().selectedFeature).toBeNull();
    for (const mobile of [true, false]) expect(menu(mobile)[1]).toEqual(["Drop in here", ...PLACES.slice(1), "Clear selection"]);
  });

  it("puts the ways on and out of a teleport where its start was", () => {
    teleporting();
    expect(menu(true)[1]).toEqual([...PLACES.slice(0, -1), "Next teleport stop", "Stop teleporting"]);
  });

  // Entries fill two columns. One left over at the end takes the whole row, so no cell stays empty.
  it.each<[string, number[], () => void]>([
    ["nothing selected", [0, 1, 0], () => {}],
    ["a selection", [0, 0, 0], selected],
    ["a teleport", [0, 0, 0], teleporting],
    ["a teleport and its selection", [0, 1, 0], () => { selected(); teleporting(); }],
    ["a build without Drop in", [0, 0, 0], () => vi.stubEnv("BREAKWATER_DROP_IN", "")],
  ])("fills its two columns with %s", (_, left, set) => {
    set();
    for (const mobile of [true, false]) {
      expect(menu(mobile).map((entries) => entries.length % 2)).toEqual(left);
      for (const s of sections(mobile)) expect(s).toMatch(/^[^>]*grid-cols-2[^>]*:last-child:nth-child\(odd\)\]:col-span-2/);
      expect(sections(mobile).join("").match(/col-span-2/g)).toHaveLength(3);
    }
  });
});
