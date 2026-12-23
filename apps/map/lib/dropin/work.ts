"use client";
// Drop in, in a build with the page for any city: what the button, the click, the keys and the landing
// do, for both pages. ./actions does the same in every other build. The states are in ./store, the
// way of the camera in ./path, the links in ./cityUrl, what is fetched meanwhile in ./cityWarm, the Back
// button in ./back, the setting in ./setting.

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
import { armBack, disarmBack } from "./back";
import { daybreak } from "./light";
import { divePath, Fall, LAST_FALL, type CameraView } from "./path";
import { opensCity } from "./city";
import { spotAt, toSpot } from "./ground";
import { CITY_PATH, cityOn } from "./setting";
import { aimWith, begin, cancel, choose, fail, hold, IDLE, land, miss, useDropIn, type Aim } from "./store";
import { cityUrl, linkSpot, overview, readDropLink, validSpot, type Arrival, type Spot } from "./cityUrl";
import { dropInUrl } from "./url";
import { afterHover, warmBlocks, warmCode, warmGround, warmHover } from "./cityWarm";

/** Where the dive ends: this high above the spot, looking down at it. */
export const DIVE_HEIGHT_M = 300;
const DIVE_PITCH_DEG = -55;
/** Below this the last view is fixed: the ground is known well enough, and the city page can start on it. */
const FIX_BELOW_M = 3000;
/** A better height of the ground that differs by less than this share of the camera's height is taken up softly, on the way. */
const SOFT = 0.03;
/** The city's link names the ground's height; it is written anew only when that was wrong by more than this. */
const GROUND_OFF_M = 10;
/** A city that takes longer than this is waited for on its own page, which can say what is missing. */
const PATIENCE_S = 9;
/** The last picture should be sharp, but a slow image server does not keep anybody in the air. */
const SHARP_S = 1.5;
/** Pointing at a spot from higher up says little about where someone will land. */
const HOVER_BELOW_M = 8000;

export function reducedMotion(): boolean {
  return typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

const phase = () => useDropIn.getState().phase;

/** True while drop-in owns the globe's clicks. */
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

/** Height of the ground (or of the 3D tiles that stand for it), as far as it has loaded. */
export function groundM({ scene }: CesiumNS.Viewer, spot: Spot | CesiumNS.Cartographic): number | undefined {
  const at = "lon" in spot ? getCesium().Cartographic.fromDegrees(spot.lon, spot.lat) : spot;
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
  if (!cityOn() || !getViewer() || dropInBusy()) return;
  const spot = knownSpot();
  if (spot) {
    dropInAt(spot);
    return;
  }
  // Read before anything is parked, so the way back is the view the visitor left.
  const back = backPath();
  parkOthers();
  useDropIn.setState((s) => begin(s, aim, back));
  armBack(back, leaveByBack);
  void warmCode();
}

function backPath(): string {
  return `/${shareQuery(currentShare())}`;
}

/** Dive to a spot and open its page there (./city says which), looking along `headingDeg` if given. A bad spot changes nothing. */
export function dropInAt(spot: Spot | null, headingDeg?: number): void {
  if (!cityOn() || !getViewer()) return;
  const before = useDropIn.getState();
  const next = choose(before, spot, before.phase === "idle" ? backPath() : before.back);
  if (next === before) return;
  if (next.phase === "diving" && before.phase === "idle") parkOthers();
  useDropIn.setState(next);
  if (next.phase !== "diving") return;
  armBack(next.back, leaveByBack);
  dive(next.spot!, headingDeg);
}

/** A shared link opens in space and drops in by itself. True when it took the opening move. */
export function openShared(search: string): boolean {
  const spot = cityOn() && getViewer() ? readDropLink(search) : null;
  if (!spot || dropInBusy()) return false;
  // Back from the city leads to the map right above it.
  const back = overview(spot, spot.hd);
  useDropIn.setState(choose(IDLE, { lat: spot.lat, lon: spot.lon }, back));
  armBack(back, leaveByBack);
  dive(spot, spot.hd, 1.2);
  return true;
}

/** The pointer moved over the globe, or the map under the target: the square there may be wanted next. */
export function aimMoved(position?: { x: number; y: number }): void {
  const viewer = getViewer();
  if (!viewer || phase() !== "aiming") return;
  const { camera, scene: { canvas } } = viewer;
  if (camera.positionCartographic.height > HOVER_BELOW_M) return;
  const at = position ?? { x: canvas.clientWidth / 2, y: canvas.clientHeight / 2 };
  warmHover(() => {
    const spot = phase() === "aiming" ? spotAt(new (getCesium().Cartesian2)(at.x, at.y)) : null;
    return spot && opensCity(spot) ? spot : null;
  });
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

/** The view a dive ends with: `h` metres above the ground, backed off so that the spot is in the middle. */
export function diveEnd(spot: Spot, headingDeg: number, ground: number, h = DIVE_HEIGHT_M): CameraView {
  const [lon, lat] = destination(spot.lat, spot.lon, (headingDeg + 180) % 360, h / Math.tan((-DIVE_PITCH_DEG * Math.PI) / 180));
  return { lon, lat: Math.max(-89.9, Math.min(89.9, lat)), height: ground + h, heading: headingDeg, pitch: DIVE_PITCH_DEG };
}

/** Everything a dive holds on to, given back in one place however it ends. */
let current: { end: () => void } | null = null;

function endDive() {
  current?.end();
  current = null;
  afterHover();
}

function dive(asked: Spot, headingDeg?: number, after = 0) {
  endDive();
  const viewer = getViewer()!;
  const C = getCesium();
  const { camera, scene } = viewer;
  const spot = linkSpot(asked);
  const city = opensCity(spot);
  const at = camera.positionCartographic;
  const from: CameraView = {
    lat: C.Math.toDegrees(at.latitude),
    lon: C.Math.toDegrees(at.longitude),
    height: at.height,
    heading: C.Math.toDegrees(camera.heading),
    pitch: Math.max(-90, Math.min(0, C.Math.toDegrees(camera.pitch))),
  };
  const heading = (((headingDeg ?? from.heading) % 360) + 360) % 360;
  // The heights of the ground may come late, or roughly first and right later: `follow` keeps this up to date.
  let ground = Math.max(0, groundM(viewer, spot) ?? 0);
  // Someone who is lower already goes on down from there, never up again.
  const h = Math.min(DIVE_HEIGHT_M, Math.max(60, (from.height - ground) * 0.8));
  const path = divePath(from, diveEnd(spot, heading, ground, h), ground);
  const fall = new Fall(path);
  const jump = reducedMotion();
  if (jump) fall.t = 1;

  const stop = new AbortController();
  const mine = { end };
  current = mine;
  let ready = false;
  let gone = false;
  let page: boolean | null = null;
  let url: string | null = null;
  let told = 0;
  let waited = 0;
  let last = performance.now();
  let stood: CesiumNS.Cartesian3 | null = null;
  if (city) {
    void warmBlocks(spot, stop.signal).then((ok) => {
      ready = ok;
      // Without its square the city page still opens: it can say what is missing, and ask again.
      gone = !ok;
    });
    void warmCode().then((ok) => { page = ok; });
  } else ready = page = true; // The page for the US asks for its streets itself (./offer has warmed them).
  warmGround(spot, stop.signal);
  const light = daybreak(viewer);

  const inputs = scene.screenSpaceCameraController;
  const { enableInputs, enableCollisionDetection } = inputs;
  inputs.enableInputs = false;
  // It keeps the camera above the map's lowest height, which this passes on purpose; the way is clear of the ground by itself.
  inputs.enableCollisionDetection = false;
  camera.cancelFlight();
  const offs = [scene.preUpdate.addEventListener(move), scene.postRender.addEventListener(look)];

  function end() {
    stop.abort();
    for (const off of offs) off();
    Object.assign(inputs, { enableInputs, enableCollisionDetection });
    light.end();
    prepare(null);
  }

  const come = () => (ready && (scene.globe.tilesLoaded || waited > SHARP_S)) || gone || waited > PATIENCE_S;

  /** The ground as the map draws it now. True when the way was made with another height; from here on it has this one. */
  function follow(): boolean {
    const now = Math.max(0, groundM(viewer, spot) ?? ground);
    const by = Math.abs(now - ground);
    if (by < 0.5) return false;
    path.raise(now, fall.t, by > SOFT * (path.pose(fall.t).height - ground));
    ground = now;
    return true;
  }

  /** Before each picture: the camera goes on. */
  function move() {
    const now = performance.now();
    const dt = Math.max(0, now - last) / 1000;
    last = now;
    // Someone else moved it since: they have it.
    if (stood && C.Cartesian3.distance(stood, camera.positionWC) > 0.5) {
      cancelDropIn();
      return;
    }
    if (after > 0) after -= Math.min(dt, 0.1);
    else if (!jump) fall.step(dt, page !== false && come());
    const waiting = jump ? !come() : fall.holding;
    if (waiting) waited += Math.min(dt, 1);
    useDropIn.setState((s) => hold(s, waiting && !ready && waited > 0.6));
    follow();
    const v = path.pose(fall.t);
    camera.setView({
      destination: C.Cartesian3.fromDegrees(v.lon, v.lat, v.height),
      orientation: { heading: C.Math.toRadians(v.heading), pitch: C.Math.toRadians(v.pitch), roll: 0 },
    });
    light.at(v.height - ground);
    stood = C.Cartesian3.clone(camera.positionWC, stood ?? undefined);
  }

  /** After each picture: its colours can be read now, and only now. */
  function look() {
    // A picture in which the ground has just moved is not the last one: the camera goes with it in the next.
    const moved = follow();
    // Higher ground can come in while a picture is drawn, and rise over the camera. That one is never shown:
    // another, from above, takes its place before the browser puts anything on the screen.
    if (moved && camera.positionCartographic.height < ground) {
      queueMicrotask(() => { if (current === mine) viewer.render(); });
      return;
    }
    if (url ? Math.abs(ground - told) > GROUND_OFF_M : path.pose(fall.t).height - ground < FIX_BELOW_M) {
      const { back } = useDropIn.getState();
      told = ground;
      if (city) {
        url = cityUrl(spot, handover(viewer, spot, diveEnd(spot, heading, ground, h), ground), back);
        prepare(url);
      } else url = dropInUrl(spot, { h, hd: heading, p: DIVE_PITCH_DEG }, back);
    }
    if (page === false) {
      // Nothing to go to: say so on the map, and let the visitor pick again.
      endDive();
      useDropIn.setState(fail);
    } else if (url && !moved && fall.landed && (!jump || come())) {
      const state = land(useDropIn.getState());
      if (state.phase !== "leaving") return;
      useDropIn.setState(state);
      for (const off of offs) off();
      void leave(url, state.back, () => current === mine);
    }
  }
}

/** The last view measured from the spot, and how bright the picture is. */
function handover(viewer: CesiumNS.Viewer, spot: Spot, v: CameraView, ground: number): Arrival {
  const C = getCesium();
  const lat = C.Math.toRadians(spot.lat);
  // Metres per degree on WGS84, exact to millimetres over the few hundred there are.
  const north = 111_132.954 - 559.822 * Math.cos(2 * lat) + 1.175 * Math.cos(4 * lat);
  const east = 111_412.84 * Math.cos(lat) - 93.5 * Math.cos(3 * lat);
  return {
    h: v.height - ground,
    hd: v.heading,
    p: v.pitch,
    ce: ((((v.lon - spot.lon) % 360) + 540) % 360 - 180) * east,
    cn: (v.lat - spot.lat) * north,
    fv: C.Math.toDegrees((viewer.camera.frustum as CesiumNS.PerspectiveFrustum).fovy ?? NaN),
    gz: ground,
    ex: meanColour(viewer),
    ve: reducedMotion() ? undefined : LAST_FALL,
  };
}

/** The picture's average colour, rrggbb. Nothing is read while Google's tiles are on: their terms forbid keeping anything. */
function meanColour({ scene }: CesiumNS.Viewer): string | undefined {
  if (!scene.globe.show) return undefined;
  try {
    const small = document.createElement("canvas");
    small.width = small.height = 16;
    const g = small.getContext("2d", { willReadFrequently: true })!;
    g.imageSmoothingQuality = "high";
    g.drawImage(scene.canvas, 0, 0, 16, 16);
    const px = g.getImageData(0, 0, 16, 16).data;
    const sum = [0, 0, 0];
    for (let i = 0; i < px.length; i++) if (i % 4 < 3) sum[i % 4] += px[i];
    return sum.map((v) => Math.round(v / 256).toString(16).padStart(2, "0")).join("");
  } catch {
    return undefined;
  }
}

const AHEAD = "drop-in-ahead";
const FADE = "drop-in-fade";

/**
 * Readies the step from one page to the other while the camera is still falling. Two things, each for
 * the browsers that know it: the city page is opened out of sight (speculation rules), so that at the
 * end it only has to be shown; and this page's last picture may stay until the city has drawn its
 * first (cross-document view transitions; components/dropin/Carry.tsx is the other half). The style
 * has to be there some time before the step, and only for this one, so no other link on the site
 * changes. With null all of it is taken back.
 */
function prepare(url: string | null) {
  if (typeof document === "undefined") return;
  for (const id of [AHEAD, FADE]) document.getElementById(id)?.remove();
  if (!url) return;
  const fade = document.createElement("style");
  fade.id = FADE;
  fade.textContent = "@view-transition { navigation: auto }";
  document.head.append(fade);
  if (!HTMLScriptElement.supports?.("speculationrules")) return;
  // Opened ahead, the city runs beside the globe for a second or two: only where there is memory for both.
  const { deviceMemory = 0 } = navigator as { deviceMemory?: number };
  const how = deviceMemory >= 8 && !matchMedia("(pointer: coarse)").matches ? "prerender" : "prefetch";
  const rules = document.createElement("script");
  rules.id = AHEAD;
  rules.type = "speculationrules";
  rules.textContent = JSON.stringify({ [how]: [{ urls: [url], eagerness: "immediate" }] });
  document.head.append(rules);
}

async function leave(url: string, back: string, wanted: () => boolean) {
  // Back from the city returns to the view the visitor left, in one step.
  await disarmBack();
  if (!wanted() || phase() !== "leaving") return;
  setAddress(back);
  // A full page load: the city is its own document, without the map behind it.
  try {
    window.sessionStorage.setItem(BEEN_KEY, "1");
  } catch {
    /* no storage: a first visitor may be asked who they are on the way back */
  }
  window.location.assign(url);
}

function setAddress(path: string) {
  try {
    window.history.replaceState(window.history.state, "", path);
  } catch {
    /* some embedders forbid it */
  }
}

/** Escape and the Cancel button. Safe in any state. The camera stays where it is. */
export function cancelDropIn(): void {
  const was = phase();
  if (was === "idle") return;
  stopDropIn(was);
  void disarmBack().then(() => { if (phase() === "idle") setAddress(backPath()); });
}

/** The browser's Back button: the same, and the step it took was ours. */
function leaveByBack() {
  const was = phase();
  if (was !== "idle") stopDropIn(was);
}

function stopDropIn(was: ReturnType<typeof phase>) {
  endDive();
  useDropIn.setState(cancel());
  if (was === "leaving") window.stop();
}

/** The city leaves the camera it came back up to here, for this tab only. */
export const RETURN_KEY = "drop-in-return";
/** Set for this tab once it has left for a city. */
export const BEEN_KEY = "drop-in-been";

/**
 * Whether this tab comes from a city: by the city's own way back, or by the browser's Back button,
 * which brings the referrer of the first visit and so none of the city's.
 */
export function beenToCity(): boolean {
  try {
    return cityBefore() !== null || window.sessionStorage.getItem(BEEN_KEY) !== null;
  } catch {
    return false;
  }
}

/** The spot of the city this page was opened from by its way back, or null. */
export function cityBefore(): Spot | null {
  try {
    const { origin, pathname, searchParams: q } = new URL(document.referrer);
    if (!cityOn() || origin !== window.location.origin || pathname !== CITY_PATH) return null;
    const spot = { lat: Number(q.get("lat") ?? NaN), lon: Number(q.get("lon") ?? NaN) };
    return validSpot(spot) ? spot : null;
  } catch {
    return null;
  }
}

/** Back from a city the map opens low above it, and rises from there. */
export function startAbove(spot: Spot): void {
  const C = getCesium();
  const v = diveEnd(spot, 0, 0, 1200);
  getViewer()!.camera.setView({
    destination: C.Cartesian3.fromDegrees(v.lon, v.lat, v.height),
    orientation: { heading: 0, pitch: C.Math.toRadians(v.pitch), roll: 0 },
  });
}

/** Stands the camera where the city's own rise ended. False when the visitor did not come from there. */
export function takeReturnView(): boolean {
  const viewer = getViewer();
  let raw: string | null = null;
  try {
    raw = window.sessionStorage.getItem(RETURN_KEY);
    window.sessionStorage.removeItem(RETURN_KEY);
  } catch {
    /* no storage, no return view */
  }
  if (!raw || !viewer || !cityOn()) return false;
  try {
    const v = JSON.parse(raw) as { lat: number; lon: number; h: number; hd: number; p: number };
    if (!validSpot(v) || ![v.h, v.hd, v.p].every(Number.isFinite) || v.h < 0 || v.h > 1e5) return false;
    const C = getCesium();
    stopFollowing();
    viewer.camera.setView({
      destination: C.Cartesian3.fromDegrees(v.lon, v.lat, v.h),
      orientation: { heading: C.Math.toRadians(v.hd), pitch: C.Math.toRadians(Math.max(-90, Math.min(0, v.p))), roll: 0 },
    });
    return true;
  } catch {
    return false;
  }
}

/** The browser brought this page back from its cache: put the map where the city or the address bar says it is. */
export function restoreDropIn(): void {
  const { phase: was, back } = useDropIn.getState();
  if (was === "idle") return;
  endDive();
  useDropIn.setState(cancel());
  if (takeReturnView()) return;
  const s = parseShare(back.slice(1));
  if (s.lat != null && s.lon != null) flyTo(s.lon, s.lat, { height: s.h, pitchDeg: s.p, headingDeg: s.hd ?? 0, durationS: 0 });
}
