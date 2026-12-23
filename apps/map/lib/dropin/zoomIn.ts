"use client";
// Zooming in as the way into the city: at the lowest height the map allows, a further deliberate
// zoom starts on the place in the background, says so in one quiet line and, if the visitor keeps
// going, falls on into the city there. ./push.ts decides what is deliberate.

import type * as CesiumNS from "cesium";
import { create } from "zustand";
import { useDesk } from "@/lib/desk/store";
import { useAscend } from "@/lib/fabric/strataClient";
import { useStrata } from "@/lib/fabric/strataStore";
import { useFieldTrip } from "@/lib/fieldtrip/store";
import { useLiveWorldSession } from "@/lib/liveWorld/session";
import { useTeleport } from "@/lib/live/teleportStore";
import { usePlay } from "@/lib/play/store";
import { useDrive } from "@/lib/store/drive";
import { useGlobe } from "@/lib/store/globe";
import { cancelDropIn, dropInAt, dropInBusy, groundM, reducedMotion } from "./work";
import { spotAt } from "./ground";
import { IDLE_MS, MIN_MS, PINCH_PX, pushIn, REST, wheelPx, type Push } from "./push";
import { opensCity } from "./city";
import { cityOn } from "./setting";
import { useDropIn } from "./store";
import type { Spot } from "./cityUrl";
import { warmBlocks, warmCode } from "./cityWarm";

export interface Offer {
  spot: Spot;
  /** 0 to 1: how far the visitor has pushed. 0 when only keys have, which never go in. */
  push: number;
}

/** The line on screen, or null. Nothing here takes a click, a key or the camera from the map. */
export const useZoomIn = create<{ offer: Offer | null }>()(() => ({ offer: null }));

let push: Push = REST;
let work: AbortController | null = null;
let idle: ReturnType<typeof setTimeout> | undefined;
let soon: ReturnType<typeof setTimeout> | undefined;

/** Anything else that owns the camera, the click or the wheel comes first. */
function mapIsFree(): boolean {
  const g = useGlobe.getState();
  return !(
    g.embed || g.following || g.tour.active || g.measure.mode !== "off" || g.settingsOpen || g.searchOpen ||
    usePlay.getState().mode !== "off" || useFieldTrip.getState().open || useTeleport.getState().active ||
    useAscend.getState().active || useLiveWorldSession.getState().open || useDrive.getState().active ||
    useStrata.getState().picking || useDesk.getState().mode === "desk"
  );
}

/** At the lowest the map lets the camera go: zooming in further does nothing. */
export function atFloor(viewer: CesiumNS.Viewer): boolean {
  const { positionCartographic: at } = viewer.camera;
  const lowest = viewer.scene.screenSpaceCameraController.minimumZoomDistance;
  // Most of the time this is all it takes; the ground is only asked for near it.
  if (at.height > 9_000 + lowest) return false;
  return at.height - Math.max(0, groundM(viewer, at) ?? 0) <= lowest * 1.2;
}

/** Takes the offer back and stops the work behind it. A zoom that is still under way is spent and brings no new one. */
export function withdraw(): void {
  push = { ...REST, last: push.last };
  clearTimeout(idle);
  clearTimeout(soon);
  work?.abort();
  work = null;
  if (useZoomIn.getState().offer) useZoomIn.setState({ offer: null });
}

/**
 * Nothing more came. The line stays for the keyboard, which needs time to reach its buttons: while only keys have been
 * at work or the focus is on one of them, and the map is still where it was brought.
 */
function rest(viewer: CesiumNS.Viewer) {
  clearTimeout(idle);
  idle = setTimeout(() => {
    const keyboard = push.amount === 0 || document.activeElement?.closest?.("[data-zoom-in]");
    if (keyboard && mapIsFree() && atFloor(viewer)) rest(viewer);
    else withdraw();
  }, IDLE_MS);
}

/** Go when the push is full and the line has been up long enough to read. */
function maybeGo() {
  // Under reduced motion a zoom never moves the page on by itself: the line has a button.
  if (!useZoomIn.getState().offer || push.amount < 1 || reducedMotion()) return;
  const wait = MIN_MS - (performance.now() - push.since!);
  clearTimeout(soon);
  if (wait > 0) soon = setTimeout(maybeGo, wait);
  else goIn();
}

/** The line's own button, and the end of a full push. */
export function goIn(): void {
  const spot = useZoomIn.getState().offer?.spot;
  if (!spot) return;
  withdraw();
  dropInAt(spot);
}

function zoomedIn(viewer: CesiumNS.Viewer, px: number, t: number, at: { x: number; y: number }, fresh?: boolean): boolean {
  push = pushIn(push, px, t, () => mapIsFree() && atFloor(viewer), fresh);
  if (push.since == null) {
    if (useZoomIn.getState().offer) withdraw();
    return false;
  }
  const { offer } = useZoomIn.getState();
  if (offer) useZoomIn.setState({ offer: { ...offer, push: push.amount } });
  else {
    const spot = spotAt(at);
    if (!spot) return false;
    useZoomIn.setState({ offer: { spot, push: push.amount } });
    work = new AbortController();
    if (opensCity(spot)) {
      void warmBlocks(spot, work.signal);
      void warmCode();
    }
  }
  rest(viewer);
  maybeGo();
  return true;
}

/**
 * One zoom step at a point of the canvas, positive for in. `t` is when the hand moved, not when a busy page got
 * round to it, or a slow computer would cut one long scroll into many. True: the map must not have it too.
 */
function zoomed(viewer: CesiumNS.Viewer, px: number, t: number, at: { x: number; y: number }, fresh?: boolean): boolean {
  if (dropInBusy()) {
    // On the way in, zooming out is as good as Escape. While a spot is being picked it is the map's.
    if (px < 0 && useDropIn.getState().phase !== "aiming") cancelDropIn();
    // What is left of this zoom when the dive is called off is spent.
    push = { ...REST, last: t };
    return false;
  }
  if (px > 0) return zoomedIn(viewer, px, t, at, fresh);
  withdraw();
  return false;
}

/**
 * Plus and minus zoom the map, and at its lowest height plus shows the line. It never goes in, tapped or held: how fast
 * someone taps, and how soon a held key repeats, says nothing about what they want. The line's button goes in. The keys
 * belong to the map only while the focus is on it, on Drop in's own lines or nowhere.
 */
function onKey(viewer: CesiumNS.Viewer, e: KeyboardEvent): void {
  const step = e.key === "+" || e.key === "=" ? 1 : e.key === "-" || e.key === "_" ? -1 : 0;
  if (!step || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
  const on = e.target as HTMLElement;
  if (on !== document.body && !on.closest?.("canvas, [data-drop-in], [data-zoom-in]")) return;
  const { phase } = useDropIn.getState();
  // While a spot is being picked they are the bar's (components/dropin/DropIn.tsx).
  if (phase === "aiming" || !mapIsFree()) return;
  e.preventDefault();
  const { camera, scene: { canvas, screenSpaceCameraController: { minimumZoomDistance: lowest } } } = viewer;
  const { positionCartographic: at } = camera;
  const middle = { x: canvas.clientWidth / 2, y: canvas.clientHeight / 2 };
  if (step < 0) zoomed(viewer, step, e.timeStamp, middle);
  else if (phase === "idle" && zoomedIn(viewer, 0, e.timeStamp, middle)) return;
  if (phase !== "idle") return;
  const above = Math.max(1, at.height - Math.max(0, groundM(viewer, at) ?? 0));
  camera.cancelFlight();
  if (step < 0) {
    if (at.height < 2e7) camera.zoomOut(above * 0.4);
    // Tilted, a step along the view sinks by less than its length, so this never passes the floor.
  } else if (above > lowest) camera.zoomIn(Math.min(above * 0.3, above - lowest));
}

/** Escape takes the line back, before it means anything else on the map (components/hud/Cockpit.tsx). */
function onEscape(e: KeyboardEvent): void {
  if (e.key !== "Escape" || e.defaultPrevented || !useZoomIn.getState().offer || dropInBusy() || !mapIsFree()) return;
  const on = e.target as HTMLElement;
  if (on !== document.body && !on.closest?.("canvas, [data-drop-in], [data-zoom-in]")) return;
  e.preventDefault();
  withdraw();
}

/** Listens on the globe's canvas. Returns the way to stop. Does nothing at all when the setting is off. */
export function watchZoom(viewer: CesiumNS.Viewer): () => void {
  if (!cityOn()) return () => {};
  const { canvas } = viewer.scene;
  const fingers = new Map<number, { x: number; y: number }>();
  let span = 0;
  let turned = 0;
  let begun = false;
  const local = (x: number, y: number) => {
    const r = canvas.getBoundingClientRect();
    return { x: x - r.left, y: y - r.top };
  };
  const onWheel = (e: WheelEvent) => {
    const px = wheelPx(e);
    // A trackpad shivers a few pixels both ways.
    if (px < 0 && px > -4) return;
    if (zoomed(viewer, px, e.timeStamp, local(e.clientX, e.clientY))) {
      // Tilted, the map would creep forward along the ground here, away from the spot it means.
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  };
  // In a low window the line comes up under the hand: the wheel over it is still the map's.
  const onLine = (e: WheelEvent) => {
    if ((e.target as Element).closest?.("[data-zoom-in]")) onWheel(e);
  };
  const key = (e: KeyboardEvent) => onKey(viewer, e);
  const onDown = (e: PointerEvent) => {
    if (e.pointerType !== "touch") {
      withdraw();
      return;
    }
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    span = 0;
    turned = 0;
    begun = false;
  };
  const onMove = (e: PointerEvent) => {
    const f = fingers.get(e.pointerId);
    if (!f) return;
    if (fingers.size === 1) {
      // One finger moves the map; the shake of a finger set down first does not.
      if (Math.hypot(e.clientX - f.x, e.clientY - f.y) > 12) withdraw();
      return;
    }
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (fingers.size !== 2) return;
    const [a, b] = [...fingers.values()];
    const now = Math.hypot(a.x - b.x, a.y - b.y);
    if (span) {
      const step = Math.log2(now / span) * PINCH_PX;
      turned += step;
      if (step > 0 || turned < -25) {
        zoomed(viewer, step, e.timeStamp, local((a.x + b.x) / 2, (a.y + b.y) / 2), !begun);
        begun ||= step > 0;
      }
    }
    span = now;
  };
  const onUp = (e: PointerEvent) => {
    fingers.delete(e.pointerId);
    span = 0;
  };
  canvas.addEventListener("wheel", onWheel, { capture: true, passive: false });
  window.addEventListener("wheel", onLine, { capture: true, passive: false });
  window.addEventListener("keydown", key);
  window.addEventListener("keydown", onEscape, true);
  canvas.addEventListener("pointerdown", onDown, true);
  canvas.addEventListener("pointermove", onMove, true);
  for (const end of ["pointerup", "pointercancel"] as const) canvas.addEventListener(end, onUp, true);
  return () => {
    withdraw();
    push = REST;
    canvas.removeEventListener("wheel", onWheel, true);
    window.removeEventListener("wheel", onLine, true);
    window.removeEventListener("keydown", key);
    window.removeEventListener("keydown", onEscape, true);
    canvas.removeEventListener("pointerdown", onDown, true);
    canvas.removeEventListener("pointermove", onMove, true);
    for (const end of ["pointerup", "pointercancel"] as const) canvas.removeEventListener(end, onUp, true);
  };
}
