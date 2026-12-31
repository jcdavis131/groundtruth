import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useStrata } from "@/lib/fabric/strataStore";
import { closeAllPanels, closeBoundaries, openPanels } from "@/lib/mobile/store";
import { useGlobe } from "@/lib/store/globe";
import { useHere } from "@/lib/whatshere/here";
import { leaveBoundaries } from "./StrataRail";
import WhatsHerePanel, { goTo, showBoundaries } from "./WhatsHerePanel";

describe("the boundaries of a place", () => {
  const first = useHere.getInitialState();
  const was = { ...first };
  afterEach(() => {
    Object.assign(first, was);
    useStrata.setState({ pin: null, railOpen: true });
    useGlobe.getState().setLayer("constructs", false);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("are one full button away in What's here", () => {
    Object.assign(first, { pick: { lat: 30.2672, lon: -97.7431, seq: 1, parts: {} } });
    expect(renderToStaticMarkup(<WhatsHerePanel />)).toMatch(/<button type="button" class="[^"]*min-h-11[^"]*">.{0,900}Show these boundaries<\/button>/);
  });

  it("stand under the facts about the place, and nothing there is set smaller than 11 px", () => {
    const place = { loading: false, data: [{ kind: "city or town", name: "Austin city" }, { kind: "county", name: "Travis County" }] };
    Object.assign(first, { pick: { lat: 30.2672, lon: -97.7431, seq: 1, parts: { place } } });
    const html = renderToStaticMarkup(<WhatsHerePanel />);
    expect(html).not.toMatch(/text-\[(8\.5|9|10)px\]/);
    const [fact, source, action] = ["Austin city", "Census TIGERweb", "Fly here"].map((text) => html.indexOf(text));
    expect(fact).toBeGreaterThan(-1);
    expect(source).toBeGreaterThan(fact);
    expect(action).toBeGreaterThan(source);
  });

  it("open for the point that was asked about, stay with it, and take the focus", () => {
    vi.useFakeTimers();
    const focus = vi.fn();
    vi.stubGlobal("document", { getElementById: (id: string) => (id === "boundaries" ? { focus } : null) });
    useStrata.getState().setRailOpen(false);
    expect(openPanels()).not.toContain("strata");
    showBoundaries({ lon: -97.74312, lat: 30.26718 });
    expect(openPanels()).toContain("strata");
    expect(useStrata.getState().pin).toEqual({ lon: -97.743, lat: 30.267 });
    vi.runAllTimers();
    expect(focus).toHaveBeenCalledOnce();
  });

  it("go with their X, which gives the focus to Reports", () => {
    const focus = vi.fn();
    vi.stubGlobal("document", { getElementById: (id: string) => (id === "map-role-trigger" ? { focus } : null) });
    useStrata.setState({ pin: { lon: -97.743, lat: 30.267 }, railOpen: true });
    leaveBoundaries();
    expect(useStrata.getState()).toMatchObject({ pin: null, railOpen: false });
    expect(focus).toHaveBeenCalledOnce();
    expect(readFileSync(new URL("./StrataRail.tsx", import.meta.url), "utf8")).toContain('onClick={leaveBoundaries} aria-label="Close boundaries"');
  });

  it.each([["its X", closeBoundaries], ["closing every panel", closeAllPanels]])("%s lets go of the place, but not while two places are compared", (_, close) => {
    const place = { lon: -97.743, lat: 30.267 };
    useStrata.setState({ pin: place, railOpen: true });
    close();
    expect(useStrata.getState()).toMatchObject({ pin: null, railOpen: false });
    useStrata.setState({ pin: place, railOpen: true, compare: { lon: -95, lat: 29 } });
    close();
    expect(useStrata.getState()).toMatchObject({ pin: place, railOpen: false });
    useStrata.setState({ compare: null });
  });
});

describe("a report of a place", () => {
  it.each([["market", ["realestate", "commerce", "trade"]], ["water", ["water", "groundwater"]]] as const)("opens %s with the layers it is made of", (report, layers) => {
    for (const id of layers) useGlobe.getState().setLayer(id, false);
    vi.stubGlobal("requestAnimationFrame", () => 0);
    goTo({ lon: -97.7431, lat: 30.2672 }, report);
    expect(openPanels()).toContain(report);
    expect(layers.map((id) => useGlobe.getState().layers[id])).toEqual(layers.map(() => true));
    vi.unstubAllGlobals();
    closeAllPanels();
    for (const id of layers) useGlobe.getState().setLayer(id, false);
  });

  it("does so from every button in the panels", () => {
    for (const file of ["./WhatsHerePanel.tsx", "./ConstructAside.tsx"]) {
      expect(readFileSync(new URL(file, import.meta.url), "utf8")).not.toMatch(/set(Market|Water)ReportOpen\(true\)/);
    }
    expect(readFileSync(new URL("./ConstructAside.tsx", import.meta.url), "utf8")).toMatch(/onClick=\{\(\) => setPanel\("market", true\)\}/);
  });
});
