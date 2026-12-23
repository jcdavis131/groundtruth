"use client";
// Drop in: what the button, the click, the keys and the landing do. The states are in ./store,
// the link in ./url, the setting in ./setting.

import type * as CesiumNS from "cesium";
import { featurePoint } from "@/lib/aoi/geometry";
import { useDesk } from "@/lib/desk/store";
import { useAscend } from "@/lib/fabric/strataClient";
import { useStrata } from "@/lib/fabric/strataStore";
import { closeFieldTrip } from "@/lib/fieldtrip/actions";
import { flyTo, stopFollowing } from "@/lib/globe/camera";
import { getCesium, getViewer } from "@/lib/globe/cesium";
import { destination } from "@/lib/globe/geo";
import { getRenderer } from "@/lib/globe/registry";
import { currentShare, parseShare, shareQuery } from "@/lib/globe/share";
import { useLiveWorldSession } from "@/lib/liveWorld/session";
import { useTeleport } from "@/lib/live/teleportStore";
import { useMobile } from "@/lib/mobile/store";
import { usePlay } from "@/lib/play/store";
import { useGlobe } from "@/lib/store/globe";
import { useHere } from "@/lib/whatshere/here";
import { dropInOn } from "./setting";
import { aimWith, begin, cancel, choose, IDLE, land, miss, useDropIn, type Aim } from "./store";
import { dropInUrl, validSpot, type Spot } from "./url";

/** Where the dive ends: this high above the spot, looking down at it. */
export const DIVE_HEIGHT_M = 300;
const DIVE_PITCH_DEG = -55;
const DIVE_S = 2.6;

function reducedMotion(): boolean {
  return typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

const phase = () => useDropIn.getState().phase;

/** True while drop-in owns the globe's clicks. Always false when the setting is off. */
export function dropInBusy(): boolean {
  return phase() !== "idle";
}

/** The place already on screen: the selected object where it is now, else an open What's here point. */
export function knownSpot(): Spot | null {
  const { selected, selectedFeature } = useGlobe.getState();
  if (selected) {
    const pos = getRenderer(selected.layer)?.getPosition(selected.id);
    if (pos) return toSpot(pos);
    const p = selectedFeature && featurePoint(selectedFeature);
    if (p && validSpot({ lon: p[0], lat: p[1] })) return { lon: p[0], lat: p[1] };
  }
  const here = useHere.getState().pick;
  return here ? { lat: here.lat, lon: here.lon } : null;
}

function toSpot(at: CesiumNS.Cartesian3): Spot | null {
  const C = getCesium();
  const c = C.Cartographic.fromCartesian(at);
  if (!c) return null;
  const spot = { lat: C.Math.toDegrees(c.latitude), lon: C.Math.toDegrees(c.longitude) };
  return validSpot(spot) ? spot : null;
}

/** The ground under a point of the canvas, or null beside the globe. */
function spotAt(position: { x: number; y: number }): Spot | null {
  const viewer = getViewer();
  if (!viewer) return null;
  const { camera, scene } = viewer;
  const at = position as CesiumNS.Cartesian2;
  // With Google's 3D tiles on the globe is hidden, and what the visitor sees is the tiles.
  const tiles = !scene.globe.show && scene.pickPositionSupported ? scene.pickPosition(at) : undefined;
  const ray = camera.getPickRay(at);
  const hit = tiles || (ray && scene.globe.pick(ray, scene)) || camera.pickEllipsoid(at, scene.globe.ellipsoid);
  return hit ? toSpot(hit) : null;
}

/** Height of the ground (or of the 3D tiles that stand for it), as far as it has loaded. */
function groundM({ scene }: CesiumNS.Viewer, spot: Spot): number | undefined {
  const at = getCesium().Cartographic.fromDegrees(spot.lon, spot.lat);
  if (scene.globe.show) return scene.globe.getHeight(at);
  return scene.sampleHeightSupported ? scene.sampleHeight(at) : undefined;
}

/** One thing owns the click and the camera at a time. */
function parkOthers() {
  const g = useGlobe.getState();
  useTeleport.getState().stop();
  useAscend.getState().stop();
  useLiveWorldSession.getState().close();
  closeFieldTrip();
  usePlay.getState().setMode("off");
  useStrata.getState().setPicking(false);
  if (g.tour.active) g.setTour({ active: false, paused: false });
  if (g.measure.mode !== "off") g.setMeasure({ mode: "off" });
  // The desk pane covers the middle of the globe, where the target is.
  if (useDesk.getState().mode === "desk") useDesk.getState().setMode("hud");
  if (useMobile.getState().sheet !== "peek") useMobile.getState().setSheet("peek");
  stopFollowing();
}

/** "Drop in": dive to the place already on screen, or let the visitor pick a spot. */
export function startDropIn(aim: Aim): void {
  if (!dropInOn() || !getViewer() || dropInBusy()) return;
  const spot = knownSpot();
  if (spot) {
    dropInAt(spot);
    return;
  }
  // Read before anything is parked, so the way back is the view the visitor left.
  const back = backPath();
  parkOthers();
  useDropIn.setState((s) => begin(s, aim, back));
}

function backPath(): string {
  return `/${shareQuery(currentShare())}`;
}

/** Dive to a spot and open the game there. A bad spot changes nothing. */
export function dropInAt(spot: Spot | null): void {
  if (!dropInOn() || !getViewer()) return;
  const before = useDropIn.getState();
  const next = choose(before, spot, before.phase === "idle" ? backPath() : before.back);
  if (next === before) return;
  if (next.phase === "diving" && before.phase === "idle") parkOthers();
  useDropIn.setState(next);
  if (next.phase === "diving") dive(next.spot!);
}

/** The button under the centre target. */
export function confirmCentre(): void {
  const canvas = getViewer()?.scene.canvas;
  if (!canvas || phase() !== "aiming") return;
  const C = getCesium();
  dropInAt(spotAt(new C.Cartesian2(canvas.clientWidth / 2, canvas.clientHeight / 2)));
}

let pointer = "mouse";

/** What last touched the globe: "mouse", "pen" or "touch" (a pointer event's own word). */
export function notePointer(type: string): void {
  pointer = type;
  useDropIn.setState((s) => (type === "touch" ? aimWith(s, "touch") : s));
}

/** A click on the globe. Returns true when drop-in took it; false leaves it to the map. */
export function dropInClick(position: { x: number; y: number }): boolean {
  if (!dropInBusy()) return false;
  if (phase() !== "aiming") return true;
  const spot = spotAt(position);
  if (!spot) useDropIn.setState(miss);
  // A finger covers the spot it taps, so a tap brings it under the target instead.
  else if (pointer === "touch") centreOn(spot);
  else dropInAt(spot);
  return true;
}

function centreOn(spot: Spot) {
  const camera = getViewer()?.camera;
  if (!camera) return;
  const C = getCesium();
  flyTo(spot.lon, spot.lat, {
    height: camera.positionCartographic.height,
    headingDeg: C.Math.toDegrees(camera.heading),
    // Near the horizon the camera would have to back off for miles.
    pitchDeg: Math.min(-25, C.Math.toDegrees(camera.pitch)),
    durationS: reducedMotion() ? 0 : 0.5,
  });
}

const BEARING = { up: 0, right: 90, down: 180, left: 270 };

/** Move the map under the centre target, a sixth of the camera's height at a time. */
export function nudge(key: "up" | "down" | "left" | "right" | "in" | "out"): void {
  const viewer = getViewer();
  if (!viewer || phase() !== "aiming") return;
  useDropIn.setState((s) => ({ ...aimWith(s, "keys"), missed: false }));
  viewer.camera.cancelFlight();
  const { camera } = viewer;
  const height = Math.max(100, camera.positionCartographic.height);
  if (key === "in") {
    if (height > 2 * DIVE_HEIGHT_M) camera.zoomIn(height * 0.25);
    return;
  }
  if (key === "out") {
    if (height < 2e7) camera.zoomOut(height * 0.3);
    return;
  }
  const C = getCesium();
  const { longitude, latitude } = camera.positionCartographic;
  const hd = C.Math.toDegrees(camera.heading);
  const [lon, lat] = destination(C.Math.toDegrees(latitude), C.Math.toDegrees(longitude), (hd + BEARING[key]) % 360, Math.min(1.2e6, height / 6));
  camera.setView({
    // Short of the poles, where "up" would turn round.
    destination: C.Cartesian3.fromDegrees(lon, Math.max(-85, Math.min(85, lat)), height),
    orientation: { heading: camera.heading, pitch: camera.pitch, roll: 0 },
  });
}

/** Camera position for a dive: DIVE_HEIGHT_M above the ground, backed off so the spot is in the middle. */
export function divePose(spot: Spot, headingDeg: number, ground: number | undefined) {
  const back = DIVE_HEIGHT_M / Math.tan((-DIVE_PITCH_DEG * Math.PI) / 180);
  const [lon, lat] = destination(spot.lat, spot.lon, (headingDeg + 180) % 360, back);
  return { lon, lat: Math.max(-89.9, Math.min(89.9, lat)), height: Math.max(0, ground ?? 0) + DIVE_HEIGHT_M, back };
}

let dives = 0;

function dive(spot: Spot) {
  const viewer = getViewer()!;
  const C = getCesium();
  const id = ++dives;
  const mine = (then: () => void) => () => {
    if (id === dives) then();
  };
  const hd = C.Math.toDegrees(viewer.camera.heading);
  const pose = divePose(spot, hd, groundM(viewer, spot));
  viewer.camera.flyTo({
    destination: C.Cartesian3.fromDegrees(pose.lon, pose.lat, pose.height),
    orientation: { heading: C.Math.toRadians(hd), pitch: C.Math.toRadians(DIVE_PITCH_DEG), roll: 0 },
    duration: reducedMotion() ? 0 : DIVE_S,
    easingFunction: C.EasingFunction.QUADRATIC_IN_OUT,
    complete: mine(() => {
      const state = land(useDropIn.getState());
      if (state.phase !== "leaving") return;
      const url = dropInUrl(state.spot, { h: DIVE_HEIGHT_M, hd, p: DIVE_PITCH_DEG }, state.back);
      useDropIn.setState(url ? state : IDLE);
      if (url) leave(url, state.back);
    }),
    // Another flight took the camera.
    cancel: mine(() => useDropIn.setState(cancel())),
  });
}

function leave(url: string, back: string) {
  try {
    // The browser's Back button returns to the view the visitor left, not to the end of the dive.
    window.history.replaceState(window.history.state, "", back);
  } catch {
    /* some embedders forbid it */
  }
  // A full page load: the game is another app, not a route of this one.
  window.location.assign(url);
}

/** Escape and the Cancel button. Safe in any state. */
export function cancelDropIn(): void {
  const was = phase();
  if (was === "idle") return;
  dives++;
  useDropIn.setState(cancel());
  if (was === "diving") getViewer()?.camera.cancelFlight();
  if (was === "leaving") window.stop();
}

/** The browser brought this page back from its cache: put the map where the address bar says it is. */
export function restoreDropIn(): void {
  const { phase: was, back } = useDropIn.getState();
  if (was === "idle") return;
  dives++;
  useDropIn.setState(cancel());
  const s = parseShare(back.slice(1));
  if (s.lat != null && s.lon != null) flyTo(s.lon, s.lat, { height: s.h, pitchDeg: s.p, headingDeg: s.hd ?? 0, durationS: 0 });
}
