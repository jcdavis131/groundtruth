"use client";
// Drop in on the map in a build with the page for any city: the button, then "Where to?" with a target and a few places to start, then the
// fall with everything else out of the picture. ./Door takes it in place of ./DropIn.

import { useEffect, useRef } from "react";
import { aimMoved, cancelDropIn, confirmCentre, dropInAt, notePointer, nudge, reducedMotion, restoreDropIn } from "@/lib/dropin/work";
import { PLACES } from "@/lib/dropin/places";
import { useOffer } from "@/lib/dropin/offer";
import { cityOn } from "@/lib/dropin/setting";
import { useDropIn, type Aim, type DropInState } from "@/lib/dropin/store";
import { goIn, useZoomIn, watchZoom, withdraw } from "@/lib/dropin/zoomIn";
import { useDesk } from "@/lib/desk/store";
import { useAscend } from "@/lib/fabric/strataClient";
import { useStrata } from "@/lib/fabric/strataStore";
import { useFieldTrip } from "@/lib/fieldtrip/store";
import { getViewer } from "@/lib/globe/cesium";
import { useLiveWorldSession } from "@/lib/liveWorld/session";
import { useOpenPanels } from "@/lib/mobile/store";
import { useTeleport } from "@/lib/live/teleportStore";
import { usePlay } from "@/lib/play/store";
import { useDrive } from "@/lib/store/drive";
import { useGlobe } from "@/lib/store/globe";
import DropInButton from "./DropInButton";

/** The target, drawn dark under light so it shows on snow and on night. */
const RINGS = `<g fill="none" stroke-linecap="round"><g stroke="#000" stroke-opacity=".65" stroke-width="4"><circle cx="20" cy="20" r="11"/><path d="M20 3v9M20 28v9M3 20h9M28 20h9"/></g><g stroke="#fff" stroke-width="2"><circle cx="20" cy="20" r="11"/><path d="M20 3v9M20 28v9M3 20h9M28 20h9"/></g></g><circle cx="20" cy="20" r="2.5" fill="#ff8a3d" stroke="#000" stroke-opacity=".65"/>`;
const CURSOR = `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40">${RINGS}</svg>`)}") 20 20, crosshair`;

// In a low window (a phone held sideways) the open bar is one row: two would lie on the target in the middle.
const LOW = {
  bar: "[@media(max-height:520px)]:flex [@media(max-height:520px)]:items-center [@media(max-height:520px)]:gap-3 [@media(max-height:520px)]:py-1.5",
  top: "[@media(max-height:520px)]:contents",
  status: "[@media(max-height:520px)]:max-w-[180px] [@media(max-height:520px)]:shrink-0 [@media(max-height:520px)]:leading-4",
  places: "[@media(max-height:520px)]:order-1 [@media(max-height:520px)]:m-0 [@media(max-height:520px)]:min-w-0 [@media(max-height:520px)]:flex-1 [@media(max-height:520px)]:flex-nowrap [@media(max-height:520px)]:overflow-x-auto [@media(max-height:520px)]:p-0.5 [@media(max-height:520px)]:[scrollbar-width:none]",
  buttons: "[@media(max-height:520px)]:order-2 [@media(max-height:520px)]:m-0",
};

const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

const KEYS: Record<string, Parameters<typeof nudge>[0]> = {
  ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right", "+": "in", "=": "in", "-": "out", _: "out",
};

export function keyAction(e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey">): Parameters<typeof nudge>[0] | null {
  return e.ctrlKey || e.metaKey || e.altKey ? null : (KEYS[e.key] ?? null);
}

const HINT: Record<Aim, string> = {
  mouse: "Click anywhere, land or sea.",
  touch: "Move the map until the target is on your spot.",
  keys: "Arrow keys move the map. Plus and minus zoom.",
};

const PROBLEM = {
  missed: "That is not on the globe. Try again.",
  failed: "The city did not open. Try again in a moment, or somewhere else.",
};

function words({ phase, aim, missed, failed, late }: DropInState): { title: string; hint: string } {
  if (phase === "diving") return { title: late ? "Waiting for the city" : "Dropping in", hint: "" };
  if (phase === "leaving") return { title: "Dropping in", hint: "" };
  return { title: "Where to?", hint: failed ? PROBLEM.failed : missed ? PROBLEM.missed : HINT[aim] };
}

/** On a phone the clock makes room, so that the target in the middle stays in sight. */
const ROOM = ".mobile-stack:has([data-drop-in]) > .map-timeline { display: none }";
/** On the way down the picture belongs to the city: everything but the bar and the map's credits steps aside. */
const CLEAR = `:is([data-hud-occluder]:not([data-drop-in]):not(.mobile-stack), .mobile-stack > :not([data-drop-in]), .hud-corner, .frame-tick, .reticle, .vignette, .scanlines) { opacity: 0 !important; visibility: hidden !important; transition: opacity .35s, visibility 0s .35s; }`;

/** Another mode that takes the click or the camera ends this one, as starting this one ends them. */
function watchOthers(): () => void {
  const offs = [
    usePlay.subscribe((s) => { if (s.mode !== "off") cancelDropIn(); }),
    useFieldTrip.subscribe((s) => { if (s.open) cancelDropIn(); }),
    useTeleport.subscribe((s) => { if (s.active) cancelDropIn(); }),
    useAscend.subscribe((s) => { if (s.active) cancelDropIn(); }),
    useLiveWorldSession.subscribe((s) => { if (s.open) cancelDropIn(); }),
    useDesk.subscribe((s) => { if (s.mode === "desk") cancelDropIn(); }),
    useDrive.subscribe((s) => { if (s.active) cancelDropIn(); }),
    useStrata.subscribe((s) => { if (s.picking) cancelDropIn(); }),
    useGlobe.subscribe((s) => { if (s.tour.active || s.measure.mode !== "off") cancelDropIn(); }),
  ];
  return () => { for (const off of offs) off(); };
}

export default function DropIn({ mobile }: { mobile: boolean }) {
  const embed = useGlobe((s) => s.embed);
  return cityOn() && !embed ? <DropInLayer mobile={mobile} /> : null;
}

function DropInLayer({ mobile }: { mobile: boolean }) {
  const state = useDropIn();
  const { phase, aim } = state;
  const active = phase !== "idle";
  const aiming = phase === "aiming";
  const centred = aiming && aim !== "mouse";
  const bar = useRef<HTMLElement>(null);
  const confirm = useRef<HTMLButtonElement>(null);

  // The browser's Back button can bring this page back as it was left, mid-hand-off.
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => { if (e.persisted) restoreDropIn(); };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);

  useEffect(() => (active ? watchOthers() : undefined), [active]);

  // Zooming on past the map's lowest height is a way in too.
  const ready = useGlobe((s) => s.ready);
  useEffect(() => {
    const viewer = ready ? getViewer() : null;
    return viewer ? watchZoom(viewer) : undefined;
  }, [ready]);

  // Focus comes to the bar, and goes back to where it was (or to Tools) on cancel.
  useEffect(() => {
    if (!active) return;
    const opener = document.activeElement as HTMLElement | null;
    bar.current?.focus({ preventScroll: true });
    return () => {
      // Only if the focus went away with the bar: someone who moved on keeps their place.
      if (document.activeElement && document.activeElement !== document.body) return;
      opener?.focus({ preventScroll: true });
      if (document.activeElement !== opener) document.getElementById("map-tools-trigger")?.focus({ preventScroll: true });
    };
  }, [active]);
  useEffect(() => {
    if (aiming && aim === "keys") confirm.current?.focus({ preventScroll: true });
  }, [aiming, aim]);
  // The dive takes the button under the focus away; the focus stays on the bar, by Cancel.
  useEffect(() => {
    if (active && !aiming && document.activeElement === document.body) bar.current?.focus({ preventScroll: true });
  }, [active, aiming]);

  useEffect(() => {
    const viewer = getViewer();
    if (!active || !viewer) return;
    const { canvas } = viewer.scene;
    canvas.style.cursor = aiming ? CURSOR : "progress";
    const onDown = (e: PointerEvent) => notePointer(e.pointerType);
    // What the visitor points at, low over a city, is probably where they land.
    const onMove = (e: PointerEvent) => { if (e.pointerType === "mouse" && !e.buttons) aimMoved({ x: e.offsetX, y: e.offsetY }); };
    const offRest = viewer.camera.moveEnd.addEventListener(() => { if (useDropIn.getState().aim !== "mouse") aimMoved(); });
    canvas.addEventListener("pointerdown", onDown, true);
    canvas.addEventListener("pointermove", onMove);
    return () => {
      canvas.style.cursor = "";
      offRest();
      canvas.removeEventListener("pointerdown", onDown, true);
      canvas.removeEventListener("pointermove", onMove);
    };
  }, [active, aiming]);

  useEffect(() => {
    if (!aiming) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      // Keys belong to the map only while the focus is on it, on the bar or nowhere.
      const at = e.target as HTMLElement;
      if (at !== document.body && !at.closest?.("canvas, [data-drop-in]")) return;
      const action = keyAction(e);
      if (action) nudge(action);
      else if (e.key === "Enter" && at.tagName !== "BUTTON" && useDropIn.getState().aim !== "mouse") confirmCentre();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [aiming]);

  if (!active) return <><ZoomInLine mobile={mobile} /><StartButton mobile={mobile} /></>;
  const { title, hint } = words(state);
  const button = `inline-flex min-h-11 items-center justify-center whitespace-nowrap rounded-md border px-4 text-[13px] font-medium ${FOCUS}`;
  return (
    <>
      <style>{aiming ? ROOM : CLEAR}</style>
      {centred && (
        <div data-drop-target aria-hidden="true" className="pointer-events-none fixed inset-0 z-20 grid place-items-center">
          <svg viewBox="0 0 40 40" className="size-16" dangerouslySetInnerHTML={{ __html: RINGS }} />
        </div>
      )}
      <section
        ref={bar}
        data-drop-in
        data-hud-occluder
        aria-label="Drop in"
        aria-describedby="drop-in-status"
        tabIndex={-1}
        className={`hud-panel pointer-events-auto z-40 p-3 outline-none ${aiming ? LOW.bar : "flex items-center justify-between gap-6 py-1.5 pr-1.5"} ${mobile ? "" : `absolute bottom-[76px] left-1/2 -translate-x-1/2 ${aiming ? "w-[660px] max-w-[calc(100vw-24px)]" : "w-[280px]"}`}`}
        // The city page's own line grows out of this one where the browser fades between pages.
        style={phase === "leaving" ? { viewTransitionName: "line" } : undefined}
      >
        <div className={aiming && !mobile ? `flex items-center justify-between gap-4 ${LOW.top}` : "contents"}>
          <div id="drop-in-status" role="status" className={aiming ? LOW.status : ""}>
            <p className={`hud-display font-semibold text-foreground ${aiming ? "text-base" : "text-[13px]"}`}>{title}</p>
            {hint && <p className="mt-0.5 text-[13px] text-muted-foreground">{hint}</p>}
          </div>
          <div className={aiming ? `flex shrink-0 gap-2 ${mobile ? "mt-2 [&>*]:flex-1" : ""} ${LOW.buttons}` : ""}>
            {centred && (
              <button ref={confirm} type="button" aria-describedby="drop-in-status" onClick={confirmCentre} className={`${button} border-primary bg-primary text-primary-foreground hover:bg-primary/90`}>
                Drop in here
              </button>
            )}
            <button type="button" onClick={cancelDropIn} className={`${button} text-foreground hover:bg-accent ${aiming ? "border-border" : "border-transparent"}`}>
              Cancel{!mobile && <span className="hud-kbd ml-2" aria-hidden="true">Esc</span>}
            </button>
          </div>
        </div>
        {aiming && (
          <div role="group" aria-label="Or start here" className={`mt-2.5 flex gap-1.5 ${mobile ? "-mx-3 overflow-x-auto px-3 py-0.5 [scrollbar-width:none]" : "flex-wrap"} ${LOW.places}`}>
            {PLACES.map((p, i) => (
              <button
                key={p.city}
                type="button"
                title={p.at}
                onClick={() => dropInAt(p, p.hd)}
                className={`shrink-0 whitespace-nowrap rounded-md border px-3 text-[13px] text-foreground ${mobile ? "min-h-11" : "min-h-8"} ${i ? "border-border hover:bg-accent" : "border-primary/60 bg-primary/10 font-semibold hover:bg-primary/20"} ${FOCUS}`}
              >
                {p.city}
                {i === 0 && <span className="ml-2 font-normal text-muted-foreground">{p.at}</span>}
              </button>
            ))}
          </div>
        )}
      </section>
    </>
  );
}

/** The way in, on the map itself, while nothing else has the map. Over a US city there is one already, in the top bar (./CityButton). */
function StartButton({ mobile }: { mobile: boolean }) {
  const offered = useZoomIn((s) => s.offer != null);
  const over = useOffer((s) => s.offer.state === "ready");
  const touring = useGlobe((s) => s.tour.active || s.measure.mode !== "off");
  const playing = usePlay((s) => s.mode !== "off");
  const teleporting = useTeleport((s) => s.active);
  const ascending = useAscend((s) => s.active);
  const desk = useDesk((s) => s.mode === "desk");
  const panels = useOpenPanels().length > 0;
  if (offered || over || touring || playing || teleporting || ascending || desk || (mobile && panels)) return null;
  return (
    <DropInButton
      className={`pointer-events-auto z-30 inline-flex min-h-11 items-center justify-center gap-2 rounded-full border border-primary bg-primary px-5 text-[14px] font-semibold text-primary-foreground shadow-[0_10px_30px_-10px_rgba(0,0,0,.8)] hover:bg-primary/90 ${FOCUS} ${mobile ? "self-center" : "absolute bottom-[76px] left-1/2 -translate-x-1/2"}`}
    />
  );
}

/** Shows while someone zooms past the map's lowest height. It never takes the focus, a key or a click of the map's. */
function ZoomInLine({ mobile }: { mobile: boolean }) {
  const offer = useZoomIn((s) => s.offer);
  if (!offer) return null;
  // Only the buttons take the pointer: in a low window the line lies under the hand, and what the hand does is the map's.
  const button = `pointer-events-auto inline-flex min-h-11 shrink-0 items-center px-2 text-[13px] ${FOCUS}`;
  return (
    <section
      data-zoom-in
      data-hud-occluder
      aria-label="Zoom into the city"
      className={`hud-panel pointer-events-none z-40 flex items-center gap-2 overflow-hidden px-3 ${mobile ? "relative" : "absolute bottom-[76px] left-1/2 w-max max-w-[min(92vw,460px)] -translate-x-1/2"}`}
    >
      <p role="status" className="min-w-0 flex-1 py-2 pr-4 text-[13px] text-foreground">
        {/* Where zooming on does not go in, the button does. */}
        {offer.push > 0 && !reducedMotion() ? "Zoom in more to drop in" : "Drop into the city here?"}
      </p>
      <button type="button" onClick={goIn} className={`${button} font-medium text-primary hover:underline`}>Drop in</button>
      <button type="button" onClick={withdraw} className={`${button} text-muted-foreground hover:text-foreground`}>Stay</button>
      <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-0.5 origin-left bg-primary" style={{ transform: `scaleX(${offer.push})` }} />
    </section>
  );
}
