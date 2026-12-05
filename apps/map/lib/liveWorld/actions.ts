"use client";

import { closeFieldTrip } from "@/lib/fieldtrip/actions";
import { downloadText } from "@/lib/explore/export";
import { getViewer } from "@/lib/globe/cesium";
import { flyTo, stopFollowing } from "@/lib/globe/camera";
import { goLive } from "@/lib/globe/clock";
import { useTeleport } from "@/lib/live/teleportStore";
import { useMobile } from "@/lib/mobile/store";
import { usePlay } from "@/lib/play/store";
import { useGlobe } from "@/lib/store/globe";
import { closeHere } from "@/lib/whatshere/here";
import type { WorldRegion } from "./contract";
import { DEFAULT_SCENE_RADIUS_M, type WorldScene } from "./scene";
import { useLiveWorldSession } from "./session";
import { useWorldModel } from "./store";

const SCENE_REFRESH_MS = 30 * 60_000;
const SCENE_TIMEOUT_MS = 55_000;
let request: AbortController | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let releaseSession: (() => void) | null = null;
let areaFlight = false;

function releaseRequests() {
  request?.abort();
  request = null;
  if (refreshTimer !== null) clearTimeout(refreshTimer);
  refreshTimer = null;
  releaseSession?.();
  releaseSession = null;
  if (areaFlight) getViewer()?.camera.cancelFlight();
  areaFlight = false;
}

function sameRegion(scene: WorldScene, region: WorldRegion) {
  return Math.abs(scene.origin.lon - region.lon) < 0.0001 && Math.abs(scene.origin.lat - region.lat) < 0.0001 && scene.radiusM === region.radiusM;
}

function reducedMotion() {
  return typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
}

export function frameLiveWorld() {
  const state = useLiveWorldSession.getState();
  if (!state.region) return;
  state.setFollowing(false);
  const viewer = getViewer();
  if (!viewer) return;
  viewer.camera.cancelFlight();
  areaFlight = true;
  const release = () => { areaFlight = false; };
  flyTo(state.region.lon, state.region.lat, { height: state.region.radiusM * 1.9, pitchDeg: -80, durationS: reducedMotion() ? 0 : 0.7, onComplete: release, onCancel: release });
}

export async function refreshLiveWorld(): Promise<void> {
  const session = useLiveWorldSession.getState();
  const region = session.region;
  if (!session.open || !region || request || !useWorldModel.getState().active) return;
  if (refreshTimer !== null) clearTimeout(refreshTimer);
  refreshTimer = null;
  session.markRequested();
  const current = new AbortController();
  request = current;
  const timeout = setTimeout(() => current.abort(), SCENE_TIMEOUT_MS);
  const params = new URLSearchParams({ lon: String(region.lon), lat: String(region.lat), radius: String(region.radiusM) });
  try {
    const response = await fetch(`/api/world/scene?${params}`, { signal: current.signal });
    if (!response.ok) {
      if (request !== current) return;
      const message = response.status === 400 ? "A scene is unavailable at this location. Move the map and start another scene." : `The road and building source did not answer (${response.status}).`;
      session.markFailed(message);
      return;
    }
    const { data } = await response.json() as { data?: WorldScene };
    if (request !== current) return;
    if (!data || data.schema !== "arxiviq.scene/1" || !sameRegion(data, region) || !Array.isArray(data.roads) || !Array.isArray(data.buildings)) {
      session.markFailed("The scene response did not match this area.");
      return;
    }
    if (!session.acceptScene(data)) {
      // A cached older scene can arrive after a newer accepted scene. Put
      // the refresh indicator back without changing the model or play state.
      if (session.scene) useLiveWorldSession.setState({ request: session.request === "stale" ? "stale" : "ready", message: session.message });
      else session.markFailed("The scene response could not be accepted for this area.");
    }
  } catch {
    if (request !== current) return;
    session.markFailed(current.signal.aborted ? "The road and building request timed out." : "The road and building source did not answer.");
  } finally {
    clearTimeout(timeout);
    if (request === current) {
      request = null;
      if (useLiveWorldSession.getState().open) refreshTimer = setTimeout(() => { void refreshLiveWorld(); }, SCENE_REFRESH_MS);
    }
  }
}

export function startLiveWorld() {
  const viewer = getViewer();
  if (!viewer) return;
  const state = useGlobe.getState();
  const { lon, lat } = state.view;
  const region = { lon: Number(lon.toFixed(5)), lat: Number(lat.toFixed(5)), radiusM: DEFAULT_SCENE_RADIUS_M };
  useLiveWorldSession.getState().close();
  closeFieldTrip();
  useTeleport.getState().stop();
  usePlay.getState().setMode("off");
  state.setTour({ active: false, paused: false });
  state.setMeasure({ mode: "off" });
  if (state.clock.timeMachine || state.clock.offsetMs !== 0 || state.clock.multiplier !== 1 || !state.clock.animate) goLive();
  state.setLayer("weather", true);
  state.setExploreOpen(false);
  closeHere();
  stopFollowing();
  viewer.camera.cancelFlight();
  useMobile.getState().setLayersOpen(false);
  useMobile.getState().setSheet("half");
  const reduced = reducedMotion();
  useLiveWorldSession.getState().begin(region, !reduced);
  releaseSession = useLiveWorldSession.subscribe(({ open }) => { if (!open) releaseRequests(); });
  if (reduced && useWorldModel.getState().active) frameLiveWorld();
  void refreshLiveWorld();
  if (typeof requestAnimationFrame !== "undefined") requestAnimationFrame(() => {
    if (useLiveWorldSession.getState().open) document.getElementById("live-world-title")?.focus({ preventScroll: true });
  });
}

export function closeLiveWorld() {
  if (!useLiveWorldSession.getState().open) return;
  useLiveWorldSession.getState().close();
  if (typeof document !== "undefined") document.getElementById("map-tools-trigger")?.focus();
}

export function downloadLiveWorld() {
  const frame = useWorldModel.getState().frame;
  if (!frame || typeof document === "undefined") return;
  downloadText("arxiviq-live-world.json", JSON.stringify(frame, null, 2), "application/json");
}
