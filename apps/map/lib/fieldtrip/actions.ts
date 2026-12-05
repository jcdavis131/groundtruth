"use client";

import { allFeatures } from "@/lib/globe/registry";
import { getViewer } from "@/lib/globe/cesium";
import { useGlobe } from "@/lib/store/globe";
import { usePlay } from "@/lib/play/store";
import { useTeleport } from "@/lib/live/teleportStore";
import { useMobile } from "@/lib/mobile/store";
import { closeHere } from "@/lib/whatshere/here";
import { buildFieldTrip, type FieldOrigin } from "./plan";
import { useFieldTrip } from "./store";
import { cancelFieldTripFlight, flyToFieldPoint } from "./flight";

/** A trip keeps the records loaded at departure, including their own dates. */
export function startFieldTrip(origin?: FieldOrigin) {
  if (!getViewer()) return;
  const g = useGlobe.getState();
  const point = origin ?? { lon: g.view.lon, lat: g.view.lat };
  const stops = buildFieldTrip(allFeatures(), point, g.status);
  useTeleport.getState().stop();
  usePlay.getState().setMode("off");
  g.setTour({ active: false, paused: false });
  g.setMeasure({ mode: "off" });
  g.setExploreOpen(false);
  closeHere();
  useMobile.getState().setLayersOpen(false);
  useMobile.getState().setSheet("half");
  g.select(null);
  useFieldTrip.getState().start(point, stops);
  showFieldStop();
  if (typeof requestAnimationFrame !== "undefined") requestAnimationFrame(() => {
    if (!useFieldTrip.getState().open) return;
    const heading = document.getElementById("field-trip-title");
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView({ block: "nearest", behavior: "auto" });
  });
}

/** Open the saved source dossier at its real coordinate; no simulated travel. */
function showFieldStop() {
  const trip = useFieldTrip.getState();
  const stop = trip.stops[trip.index];
  if (!trip.open || !stop || !getViewer()) return;
  useGlobe.getState().select({ layer: stop.layer, id: stop.id }, stop.feature);
  flyToFieldPoint(stop.lon, stop.lat);
}

export function focusFieldStop() {
  showFieldStop();
  const trip = useFieldTrip.getState();
  const stop = trip.stops[trip.index];
  if (!trip.open || !stop) return;
  useMobile.getState().setSheet("tall");
  requestAnimationFrame(() => {
    if (!useFieldTrip.getState().open) return;
    const dossier = document.getElementById("selected-record");
    if (dossier?.dataset.recordKey !== stop.key) return;
    dossier.focus({ preventScroll: true });
    dossier.scrollIntoView({ block: "start", behavior: "auto" });
  });
}

/** Collapse the phone sheet so the selected map stop is actually visible. */
export function showFieldStopOnMap() {
  useMobile.getState().setSheet("peek");
  showFieldStop();
  if (typeof requestAnimationFrame !== "undefined") requestAnimationFrame(() => {
    document.getElementById("mobile-panel-toggle")?.focus();
  });
}

export function advanceFieldTrip() {
  const trip = useFieldTrip.getState();
  if (!trip.open || !trip.stops.length || trip.visited.length === trip.stops.length) return;
  trip.advance();
  if (useFieldTrip.getState().visited.length < trip.stops.length) showFieldStop();
}

export function closeFieldTrip() {
  if (!useFieldTrip.getState().open) return;
  cancelFieldTripFlight();
  useFieldTrip.getState().close();
}
