import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useStrata } from "@/lib/fabric/strataStore";
import { closeAllPanels, closeBoundaries, openPanels } from "@/lib/mobile/store";
import { useGlobe } from "@/lib/store/globe";
import { useHere } from "@/lib/whatshere/here";
import WhatsHerePanel, { showBoundaries } from "./WhatsHerePanel";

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
