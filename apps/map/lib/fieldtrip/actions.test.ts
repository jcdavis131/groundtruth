import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LayerFeature } from "@/lib/layers/types";

const mocks = vi.hoisted(() => ({
  features: [] as LayerFeature[],
  fly: vi.fn(), cancel: vi.fn(), stopTeleport: vi.fn(), viewer: true,
}));
vi.mock("@/lib/globe/registry", () => ({ allFeatures: () => mocks.features }));
vi.mock("@/lib/globe/camera", () => ({ flyTo: mocks.fly }));
vi.mock("@/lib/globe/cesium", () => ({ getViewer: () => mocks.viewer ? { camera: { cancelFlight: mocks.cancel } } : null }));
vi.mock("@/lib/live/teleportStore", () => ({ useTeleport: { getState: () => ({ stop: mocks.stopTeleport }) } }));
import { startFieldTrip, advanceFieldTrip, closeFieldTrip, focusFieldStop, showFieldStopOnMap } from "./actions";
import { useFieldTrip } from "./store";
import { useGlobe } from "@/lib/store/globe";
import { usePlay } from "@/lib/play/store";
import { useMobile, openPanels, closeAllPanels } from "@/lib/mobile/store";

function point(id: string, lon: number): LayerFeature {
  return { type: "Feature", geometry: { type: "Point", coordinates: [lon, 30] }, properties: { id, name: `Gauge ${id}`, source: "USGS", layer: "water" } };
}

describe("native field-trip actions", () => {
  afterEach(() => vi.unstubAllGlobals());
  beforeEach(() => {
    closeAllPanels();
    mocks.viewer = true;
    mocks.features = [point("a", -97), point("b", -97.01), point("c", -97.02)];
    vi.clearAllMocks();
    vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) });
  });

  it("parks competing modes and opens a real source snapshot in the mobile sheet", () => {
    usePlay.getState().setMode("command");
    useGlobe.getState().setTour({ active: true });
    useMobile.getState().setLayersOpen(true);
    startFieldTrip({ lon: -97, lat: 30 });
    expect(usePlay.getState().mode).toBe("off");
    expect(useGlobe.getState().tour.active).toBe(false);
    expect(mocks.stopTeleport).toHaveBeenCalledOnce();
    expect(openPanels()).toEqual(["fieldtrip", "info"]);
    expect(useGlobe.getState().selectedFeature?.properties.source).toBe("USGS");
    expect(mocks.fly).toHaveBeenCalledWith(-97, 30, expect.objectContaining({ durationS: 1.4 }));
  });

  it("uses the actual camera target by default and honors reduced motion", () => {
    useGlobe.getState().setView({ lon: -97.02, lat: 30, height: 20000, heading: 0, pitch: -70 });
    vi.stubGlobal("window", { matchMedia: () => ({ matches: true }) });
    startFieldTrip();
    expect(useFieldTrip.getState().stops[0].id).toBe("c");
    expect(mocks.fly).toHaveBeenLastCalledWith(-97.02, 30, expect.objectContaining({ durationS: 0 }));
  });

  it("finishes three records once and does not start another flight after completion", () => {
    startFieldTrip({ lon: -97, lat: 30 });
    advanceFieldTrip(); advanceFieldTrip(); advanceFieldTrip(); advanceFieldTrip();
    expect(useFieldTrip.getState().visited).toHaveLength(3);
    expect(mocks.fly).toHaveBeenCalledTimes(3);
    closeFieldTrip();
    expect(mocks.cancel).toHaveBeenCalledOnce();
    focusFieldStop();
    expect(mocks.fly).toHaveBeenCalledTimes(3);
  });

  it("keeps an empty trip honest and the mobile sheet can close it", () => {
    mocks.features = [];
    startFieldTrip({ lon: -97, lat: 30 });
    expect(openPanels()).toContain("fieldtrip");
    expect(useFieldTrip.getState().stops).toEqual([]);
    expect(mocks.fly).not.toHaveBeenCalled();
    closeAllPanels();
    expect(openPanels()).toEqual([]);
    expect(useFieldTrip.getState().open).toBe(false);
  });

  it("does not create a trip before the globe is available", () => {
    mocks.viewer = false;
    startFieldTrip({ lon: -97, lat: 30 });
    expect(useFieldTrip.getState().open).toBe(false);
    expect(mocks.fly).not.toHaveBeenCalled();
  });

  it("cancels an in-flight trip when the mobile sheet closes", () => {
    startFieldTrip({ lon: -97, lat: 30 });
    closeAllPanels();
    expect(mocks.cancel).toHaveBeenCalledOnce();
    expect(useFieldTrip.getState().open).toBe(false);
  });

  it("does not cancel another camera flight after Cesium releases trip ownership", () => {
    startFieldTrip({ lon: -97, lat: 30 });
    const options = mocks.fly.mock.calls[0][2];
    options.onCancel(); // A Home/search flight replaces this trip's flight.
    closeFieldTrip();
    expect(mocks.cancel).not.toHaveBeenCalled();
  });

  it("releases completed flights and ignores a previous stop's late callback", () => {
    startFieldTrip({ lon: -97, lat: 30 });
    const first = mocks.fly.mock.calls[0][2];
    advanceFieldTrip();
    first.onCancel();
    closeFieldTrip();
    expect(mocks.cancel).toHaveBeenCalledOnce();
    mocks.cancel.mockClear();
    startFieldTrip({ lon: -97, lat: 30 });
    mocks.fly.mock.calls.at(-1)![2].onComplete();
    closeFieldTrip();
    expect(mocks.cancel).not.toHaveBeenCalled();
  });

  it("reveals the stop above the phone sheet and focuses the record on inspection", () => {
    startFieldTrip({ lon: -97, lat: 30 });
    showFieldStopOnMap();
    expect(useMobile.getState().sheet).toBe("peek");
    const dossier = { dataset: { recordKey: "water:a" }, focus: vi.fn(), scrollIntoView: vi.fn() };
    vi.stubGlobal("document", { getElementById: () => dossier });
    vi.stubGlobal("requestAnimationFrame", (cb: () => void) => { cb(); return 1; });
    focusFieldStop();
    expect(useMobile.getState().sheet).toBe("tall");
    expect(dossier.focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(dossier.scrollIntoView).toHaveBeenCalledWith({ block: "start", behavior: "auto" });
  });
});
