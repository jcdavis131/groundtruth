import { beforeEach, describe, expect, it } from "vitest";
import { closeAllPanels, openPanels } from "@/lib/mobile/store";
import { useGlobe } from "@/lib/store/globe";
import type { LayerFeature } from "@/lib/layers/types";
import { useWatchlists } from "@/lib/watch/store";
import { openGuidePanel } from "./guideActions";

describe("walkthrough panel handoff", () => {
  beforeEach(() => {
    closeAllPanels();
    useWatchlists.setState({ watchlists: [], activeId: null });
  });

  it("keeps the selected gauge available for Add selected while moving reports out of the way", () => {
    const gauge: LayerFeature = { type: "Feature", geometry: { type: "Point", coordinates: [-98.49, 29.42] }, properties: { layer: "water", id: "usgs:USGS-08178000", name: "San Antonio River", source: "USGS" } };
    useGlobe.getState().select({ layer: "water", id: gauge.properties.id }, gauge);
    useGlobe.getState().setWaterReportOpen(true);
    openGuidePanel("watch");
    expect(openPanels()).toEqual(["watch", "info"]);
    expect(useGlobe.getState().selected).toEqual({ layer: "water", id: gauge.properties.id });
    expect(useGlobe.getState().selectedFeature).toBe(gauge);
    useWatchlists.getState().create("Water research");
    expect(useWatchlists.getState().addSelection()).toEqual({ ok: true });
    expect(useWatchlists.getState().watchlists[0].items[0]).toMatchObject({ kind: "gauge", id: "USGS-08178000" });
  });

  it("opens the requested report when there is no selection", () => {
    useGlobe.getState().setWaterReportOpen(true);
    openGuidePanel("market");
    expect(openPanels()).toEqual(["market"]);
  });

  it("keeps the phone sheet beneath Explore so closing the dialog returns to the guide", () => {
    useGlobe.getState().setWaterReportOpen(true);
    openGuidePanel("explore");
    expect(useGlobe.getState().exploreOpen).toBe(true);
    expect(openPanels()).toEqual(["water"]);
    useGlobe.getState().setExploreOpen(false);
  });
});
