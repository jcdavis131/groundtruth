import { beforeEach, describe, expect, it } from "vitest";
import { closeAllPanels, openPanels, sheetStops, snapSheet, useMobile } from "./store";
import { useStrata } from "@/lib/fabric/strataStore";
import { useGlobe } from "@/lib/store/globe";
import { useIndicators } from "@/lib/indicators/store";
import { useReleases } from "@/lib/releases/store";
import { useWatchlists } from "@/lib/watch/store";
import { useScreener } from "@/lib/screener/store";
import { usePlay } from "@/lib/play/store";
import { useLiveWorldSession } from "@/lib/liveWorld/session";
import { useWorldModel } from "@/lib/liveWorld/store";

describe("mobile panel bookkeeping", () => {
  beforeEach(() => closeAllPanels());

  it("starts with nothing open", () => {
    expect(openPanels()).toEqual([]);
  });

  it("lists every open panel across the stores", () => {
    useMobile.getState().setLayersOpen(true);
    useGlobe.getState().setMarketReportOpen(true);
    useGlobe.getState().setSpaceWeatherOpen(true);
    useGlobe.getState().setMeasure({ mode: "distance" });
    useIndicators.getState().setOpen(true);
    useReleases.getState().setReleasesOpen(true);
    useWatchlists.getState().setOpen(true);
    useScreener.getState().setOpen(true);
    useGlobe.getState().select({ layer: "water", id: "x" });
    expect(openPanels()).toEqual(["layers", "market", "space", "measure", "indicators", "releases", "watch", "screener", "info"]);
  });

  it("closeAllPanels clears all of them and the selection", () => {
    useMobile.getState().setLayersOpen(true);
    useGlobe.getState().setWaterReportOpen(true);
    // A kept shape holds the measure panel open even with no tool on.
    useGlobe.getState().setMeasure({ mode: "off", shape: { kind: "line", points: [[0, 0], [1, 1]] } });
    useGlobe.getState().select({ layer: "water", id: "x" });
    closeAllPanels();
    expect(openPanels()).toEqual([]);
    expect(useGlobe.getState().selected).toBeNull();
    expect(useGlobe.getState().measure).toEqual({ mode: "off", shape: null, elevation: null });
  });

  it("toggles the sheet height", () => {
    expect(useMobile.getState().sheet).toBe("half");
    useMobile.getState().toggleSheet();
    expect(useMobile.getState().sheet).toBe("tall");
    useMobile.getState().toggleSheet();
    expect(useMobile.getState().sheet).toBe("half");
  });

  it("makes insights and either play panel visible when opened alone, and closes them", () => {
    useGlobe.getState().setInsightsOpen(true);
    expect(openPanels()).toEqual(["insights"]);
    closeAllPanels();
    expect(openPanels()).toEqual([]);
    for (const mode of ["command", "fisherman"] as const) {
      usePlay.getState().setMode(mode);
      expect(openPanels()).toEqual([mode]);
      closeAllPanels();
      expect(usePlay.getState().mode).toBe("off");
      expect(openPanels()).toEqual([]);
    }
  });

  it("opens the live world sheet and stops its model when every panel is dismissed", () => {
    useLiveWorldSession.getState().begin({ lon: -85.7645, lat: 38.2805, radiusM: 1000 }, false);
    expect(openPanels()).toEqual(["live-world"]);
    expect(useWorldModel.getState().active).toBe(true);
    closeAllPanels();
    expect(openPanels()).toEqual([]);
    expect(useLiveWorldSession.getState().open).toBe(false);
    expect(useWorldModel.getState().active).toBe(false);
  });
});

describe("sheet stops", () => {
  it("snaps a drag to the nearest of peek, half and tall, or closes it", () => {
    const vh = 844;
    const stops = sheetStops(vh);
    expect(stops.peek).toBeLessThan(stops.half);
    expect(stops.half).toBeLessThan(stops.tall);
    expect(snapSheet(130, vh)).toBe("peek");
    expect(snapSheet(stops.half + 20, vh)).toBe("half");
    expect(snapSheet(vh, vh)).toBe("tall");
    expect(snapSheet(20, vh)).toBeNull();
  });

  it("uses the actual free space when half and tall coincide", () => {
    expect(sheetStops(844, 320)).toEqual({ peek: 124, half: 320, tall: 320 });
    expect(snapSheet(314, 844, { availableHeight: 320, preferred: "tall", startHeight: 320 })).toBe("tall");
    expect(snapSheet(326, 844, { availableHeight: 320, preferred: "half", startHeight: 320 })).toBe("half");
    expect(snapSheet(136, 844, { availableHeight: 320, preferred: "tall", startHeight: 320 })).toBe("peek");
  });

  it("keeps the chosen stop on a short screen and closes only after a deliberate downward drag", () => {
    const availableHeight = 74;
    expect(sheetStops(340, availableHeight)).toEqual({ peek: 74, half: 74, tall: 74 });
    const options = { availableHeight, preferred: "half", startHeight: 74 } as const;
    expect(snapSheet(63, 340, options)).toBe("half");
    expect(snapSheet(17, 340, options)).toBeNull();
  });

  it("does not close a sheet whose content starts shorter than the peek stop unless dragged far enough", () => {
    const options = { availableHeight: 300, preferred: "peek", startHeight: 72 } as const;
    expect(snapSheet(65, 700, options)).toBe("peek");
    expect(snapSheet(15, 700, options)).toBeNull();
  });
  it("lists the strata rail while the constructs layer is on", () => {
    closeAllPanels();
    useGlobe.getState().setLayer("constructs", true);
    useStrata.getState().setRailOpen(true);
    expect(openPanels()).toEqual(["strata"]);
    closeAllPanels();
    expect(openPanels()).toEqual([]);
    useGlobe.getState().setLayer("constructs", false);
  });
});
