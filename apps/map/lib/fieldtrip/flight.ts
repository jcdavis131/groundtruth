"use client";

import { flyTo } from "@/lib/globe/camera";
import { getViewer } from "@/lib/globe/cesium";

let sequence = 0;
let ownedFlight: number | null = null;

/** Cesium cancels the preceding flight when another action takes the camera. */
export function flyToFieldPoint(lon: number, lat: number) {
  if (!getViewer()) return;
  const token = ++sequence;
  ownedFlight = token;
  const release = () => { if (ownedFlight === token) ownedFlight = null; };
  const reduced = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  flyTo(lon, lat, {
    height: 20_000, pitchDeg: -70, durationS: reduced ? 0 : 1.4,
    onComplete: release, onCancel: release,
  });
}

/** Never interrupt a Home, search or other flight that replaced this trip's. */
export function cancelFieldTripFlight() {
  if (ownedFlight === null) return;
  ownedFlight = null;
  getViewer()?.camera.cancelFlight();
}
