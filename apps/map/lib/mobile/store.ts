// Shared layer visibility and phone sheet state. Every open phone panel shares
// one bottom sheet, so this store tracks their owners and can close them together.

import { create } from "zustand";
import { useGlobe } from "@/lib/store/globe";
import { useIndicators } from "@/lib/indicators/store";
import { useReleases } from "@/lib/releases/store";
import { useWatchlists } from "@/lib/watch/store";
import { useScreener } from "@/lib/screener/store";
import { useStrata } from "@/lib/fabric/strataStore";
import { measureOpen } from "@/lib/globe/measure";
import { areaRing, useArea } from "@/lib/aoi/store";
import { useHere } from "@/lib/whatshere/here";
import { useFieldTrip } from "@/lib/fieldtrip/store";
import { cancelFieldTripFlight } from "@/lib/fieldtrip/flight";
import { useLiveWorldSession } from "@/lib/liveWorld/session";

/** Peek shows the sheet's header row (the strata rail's focused construct); half and tall show the panels. */
export type SheetHeight = "peek" | "half" | "tall";

/** Pixel heights of the CSS stops, capped by the room left after the phone toolbar, timeline and nav. */
export function sheetStops(vh: number, availableHeight = Math.max(200, vh - 190)): Record<SheetHeight, number> {
  const tall = Math.max(0, availableHeight);
  return { peek: Math.min(124, tall), half: Math.min(vh * 0.48, 480, tall), tall };
}

interface SnapOptions {
  availableHeight?: number;
  preferred?: SheetHeight;
  startHeight?: number;
}

/** Where a drag that ended at `h` pixels settles: the nearest stop, or null (close) when dragged far below peek. */
export function snapSheet(h: number, vh: number, { availableHeight, preferred = "peek", startHeight }: SnapOptions = {}): SheetHeight | null {
  const stops = sheetStops(vh, availableHeight);
  if (h < Math.min(stops.peek, startHeight ?? stops.peek) - 56) return null;
  // Two or more stops can share a height when the timeline or a short viewport takes up room.
  let best = preferred;
  for (const stop of ["peek", "half", "tall"] as const) {
    if (Math.abs(stops[stop] - h) < Math.abs(stops[best] - h)) best = stop;
  }
  return best;
}

interface MobileState {
  /** The signal-layers list is open in the sheet. */
  layersOpen: boolean;
  setLayersOpen: (open: boolean) => void;
  toggleLayers: () => void;
  /** Sheet height; the handle toggles it and dragging it snaps between the three. */
  sheet: SheetHeight;
  setSheet: (h: SheetHeight) => void;
  toggleSheet: () => void;
}

export const useMobile = create<MobileState>()((set) => ({
  layersOpen: false,
  setLayersOpen: (layersOpen) => set({ layersOpen }),
  toggleLayers: () => set((s) => ({ layersOpen: !s.layersOpen })),
  sheet: "half",
  setSheet: (sheet) => set({ sheet }),
  toggleSheet: () => set((s) => ({ sheet: s.sheet === "tall" ? "half" : "tall" })),
}));

/** Which panels are open right now, read from every store that owns one. */
export function openPanels(): string[] {
  const g = useGlobe.getState();
  const out: string[] = [];
  if (useLiveWorldSession.getState().open) out.push("live-world");
  if (useFieldTrip.getState().open) out.push("fieldtrip");
  if (useMobile.getState().layersOpen) out.push("layers");
  if (g.layers.constructs && useStrata.getState().railOpen) out.push("strata");
  if (g.waterReportOpen) out.push("water");
  if (g.marketReportOpen) out.push("market");
  if (g.spaceWeatherOpen) out.push("space");
  if (measureOpen(g.measure)) out.push("measure");
  if (useArea.getState().open && areaRing(g.measure.shape)) out.push("area");
  if (useHere.getState().pick) out.push("here");
  if (useIndicators.getState().open) out.push("indicators");
  if (useReleases.getState().releasesOpen) out.push("releases");
  if (useWatchlists.getState().open) out.push("watch");
  if (useScreener.getState().open) out.push("screener");
  if (g.selected) out.push("info");
  return out;
}

/** Every open panel stands in one column, so a new one can open below its edge: bring it to the top. */
export function panelInSight(id: string): void {
  requestAnimationFrame(() => document.querySelector(`[data-panel="${id}"]`)?.scrollIntoView({ block: "start" }));
}

/** The list of boundaries goes, and lets go of the place it was opened for, unless two places are being compared. */
export function closeBoundaries(): void {
  const strata = useStrata.getState();
  strata.setRailOpen(false);
  if (!strata.compare) strata.setPin(null);
}

/** Close every panel and drop the selection; the sheet disappears. */
export function closeAllPanels(): void {
  useLiveWorldSession.getState().close();
  if (useFieldTrip.getState().open) cancelFieldTripFlight();
  useFieldTrip.getState().close();
  useMobile.getState().setLayersOpen(false);
  closeBoundaries();
  const g = useGlobe.getState();
  g.setWaterReportOpen(false);
  g.setMarketReportOpen(false);
  g.setSpaceWeatherOpen(false);
  g.setMeasure({ mode: "off", shape: null, elevation: null });
  useArea.getState().setOpen(false);
  useHere.getState().set(null);
  g.select(null);
  useIndicators.getState().setOpen(false);
  useReleases.getState().setReleasesOpen(false);
  useWatchlists.getState().setOpen(false);
  useScreener.getState().setOpen(false);
}

/**
 * Subscribe to the open state of every panel. Returns the list of open panel
 * ids; the sheet renders when it is non-empty.
 */
export function useOpenPanels(): string[] {
  const liveWorld = useLiveWorldSession((s) => s.open);
  const fieldtrip = useFieldTrip((s) => s.open);
  const layers = useMobile((s) => s.layersOpen);
  const constructsOn = useGlobe((s) => s.layers.constructs);
  const railOpen = useStrata((s) => s.railOpen);
  const strata = constructsOn && railOpen;
  const water = useGlobe((s) => s.waterReportOpen);
  const market = useGlobe((s) => s.marketReportOpen);
  const space = useGlobe((s) => s.spaceWeatherOpen);
  const measure = useGlobe((s) => measureOpen(s.measure));
  const areaShape = useGlobe((s) => !!areaRing(s.measure.shape));
  const areaOpen = useArea((s) => s.open);
  const area = areaOpen && areaShape;
  const here = useHere((s) => !!s.pick);
  const selected = useGlobe((s) => s.selected);
  const ind = useIndicators((s) => s.open);
  const rel = useReleases((s) => s.releasesOpen);
  const watch = useWatchlists((s) => s.open);
  const screen = useScreener((s) => s.open);
  const out: string[] = [];
  if (liveWorld) out.push("live-world");
  if (fieldtrip) out.push("fieldtrip");
  if (layers) out.push("layers");
  if (strata) out.push("strata");
  if (water) out.push("water");
  if (market) out.push("market");
  if (space) out.push("space");
  if (measure) out.push("measure");
  if (area) out.push("area");
  if (here) out.push("here");
  if (ind) out.push("indicators");
  if (rel) out.push("releases");
  if (watch) out.push("watch");
  if (screen) out.push("screener");
  if (selected) out.push("info");
  return out;
}
