// What the Reports and the Tools menu hold, in order, under the bar they open from. Its popup draws into a portal, which
// server markup leaves out, so the popover is a stand-in that draws in place.
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTeleport } from "@/lib/live/teleportStore";
import { useMobile } from "@/lib/mobile/store";
import { useGlobe } from "@/lib/store/globe";
import { closeHere, useHere } from "@/lib/whatshere/here";
import { menuOffset } from "./MapToolsMenu";
import MobileNav from "./MobileNav";
import { hereAtCentre } from "./ReportsMenu";
import TopBar from "./TopBar";

vi.mock("@base-ui/react/popover", () => {
  const Pass = ({ children }: { children?: ReactNode }) => children;
  const Trigger = ({ id, children }: { id: string; children?: ReactNode }) => <><i id={id} />{children}</>;
  return { Popover: { Root: Pass, Trigger, Portal: Pass, Positioner: Pass, Popup: Pass, Title: Pass } };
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
const sectionsAfter = (id: string, mobile: boolean) => bar(mobile).split(`id="${id}"`)[1].split(/id="map-(?:role|tools)-trigger"/)[0].split("<section").slice(1).map((s) => s.split("</section>")[0]);
const sections = (mobile: boolean) => sectionsAfter("map-tools-trigger", mobile);
/** The words of every entry, a list for each section. */
const menu = (mobile: boolean, of = sections(mobile)) =>
  of.map((s) => [...s.matchAll(/<(button|a|p)[ >].*?<\/\1>/g)].map(([entry]) => entry.replace(/<[^>]*>/g, "")));

const ANALYSIS = ["Boundary stack", "Insights"];
const PLACES = ["Drop in", "Enter live world", "Practice course", "Home view", "Measure", "Time", "Start teleporting"];
const REST = ["Toggle theme", "Settings and keys", "About &amp; data sources"];
const selected = () => show(useGlobe, { selected: { layer: "water", id: "a" } });
const teleporting = () => show(useTeleport, { active: true });

describe("the Tools menu", () => {
  beforeEach(() => { vi.stubEnv("BREAKWATER_DROP_IN", "page"); });
  afterEach(() => {
    vi.unstubAllEnvs();
    for (const back of undo.splice(0).reverse()) back();
  });

  it("starts with Drop in after the analysis, and has no other modes than these", () => {
    expect(menu(false)).toEqual([ANALYSIS, PLACES, ["Voice control", "Desk workspace", ...REST]]);
  });

  it("is the same on a phone, with Share for the desk, which a phone does not have", () => {
    expect(menu(true)).toEqual([ANALYSIS, PLACES, ["Voice control", "Share map", ...REST]]);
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
    ["nothing selected", [0, 1, 1], () => {}],
    ["a selection", [0, 0, 1], selected],
    ["a teleport", [0, 0, 1], teleporting],
    ["a teleport and its selection", [0, 1, 1], () => { selected(); teleporting(); }],
    ["a build without Drop in", [0, 0, 1], () => vi.stubEnv("BREAKWATER_DROP_IN", "")],
  ])("fills its two columns with %s", (_, left, set) => {
    set();
    for (const mobile of [true, false]) {
      expect(menu(mobile).map((entries) => entries.length % 2)).toEqual(left);
      for (const s of sections(mobile)) expect(s).toMatch(/^[^>]*grid-cols-2[^>]*:last-child:nth-child\(odd\)\]:col-span-2/);
      expect(sections(mobile).join("").match(/col-span-2/g)).toHaveLength(3);
    }
  });
});

describe("the Reports menu", () => {
  const reports = (mobile: boolean) => sectionsAfter("map-role-trigger", mobile);
  afterEach(() => {
    vi.unstubAllGlobals();
    for (const back of undo.splice(0).reverse()) back();
  });

  it("starts with the place in the middle of the map, each with a line that says what it holds", () => {
    for (const mobile of [true, false]) {
      expect(menu(mobile, reports(mobile))).toEqual([
        ["What&#x27;s here Place, ground height and geology at the centre", "Market report Home prices, rents and jobs near the centre", "Water report Rivers, wells and drought near the centre"],
        ["Signals", "Screener", "Releases", "Watchlists", "Space weather", "Catalogue"],
      ]);
    }
  });

  it("has a target of at least 44 px for each, and the Catalogue is a page of its own", () => {
    const rows = [...reports(true).join("").matchAll(/<(?:button|a) [^>]*class="([^"]*)"/g)].map((m) => m[1]);
    expect(rows).toHaveLength(9);
    for (const row of rows) expect(row).toMatch(/min-h-11/);
    expect(reports(true).join("")).toContain('<a href="/catalog"');
  });

  it("says which report is open", () => {
    show(useGlobe, { marketReportOpen: true });
    const pressed = [...reports(true).join("").matchAll(/<button [^>]*aria-pressed="true"[^>]*>.*?<\/button>/g)].map((m) => m[0].replace(/<[^>]*>/g, ""));
    expect(pressed).toEqual(["Market report Home prices, rents and jobs near the centre"]);
  });

  it("asks What's here about the middle of the map, and lifts a phone's low panel", async () => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", (url: string) => { asked.push(url); return Promise.reject(new Error("no network here")); });
    const { view } = useGlobe.getState();
    const { sheet } = useMobile.getState();
    try {
      useGlobe.setState({ view: { ...view, lon: -87.63, lat: 41.88 } });
      useMobile.getState().setSheet("peek");
      hereAtCentre(true);
      expect(useHere.getState().pick).toMatchObject({ lon: -87.63, lat: 41.88 });
      expect(useMobile.getState().sheet).toBe("half");
      useMobile.getState().setSheet("peek");
      hereAtCentre(false);
      expect(useMobile.getState().sheet).toBe("peek");
    } finally {
      useGlobe.setState({ view });
      useMobile.getState().setSheet(sheet);
      closeHere();
    }
  });

  it("opens above the Drop in button only while that stands right on the bar", () => {
    const page = (bar: number | null, button: { top: number; height: number } | null) => vi.stubGlobal("document", {
      querySelector: () => (bar == null ? null : { getBoundingClientRect: () => ({ top: bar }) }),
      getElementById: () => (button ? { getBoundingClientRect: () => button } : null),
    });
    page(855, { top: 799, height: 48 });
    expect(menuOffset()).toBe(64);
    page(855, { top: 381, height: 48 }); // over an open panel
    expect(menuOffset()).toBe(8);
    page(855, { top: 0, height: 0 }); // hidden
    expect(menuOffset()).toBe(8);
    page(855, null);
    expect(menuOffset()).toBe(8);
  });
});
