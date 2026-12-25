"use client";
// The drop-in bar and target: "Pick a spot to play", then the dive, then the street's page.
// Renders nothing unless the build has it on and the visitor started it.

import { Fragment, useEffect, useRef } from "react";
import { cancelDropIn, confirmCentre, dropInAt, notePointer, nudge, restoreDropIn } from "@/lib/dropin/actions";
import { PLACES } from "@/lib/dropin/places";
import { dropInAnywhere, dropInOn } from "@/lib/dropin/setting";
import { useDropIn, type Aim, type DropInState } from "@/lib/dropin/store";
import { useDesk } from "@/lib/desk/store";
import { useAscend } from "@/lib/fabric/strataClient";
import { useStrata } from "@/lib/fabric/strataStore";
import { useFieldTrip } from "@/lib/fieldtrip/store";
import { getViewer } from "@/lib/globe/cesium";
import { useLiveWorldSession } from "@/lib/liveWorld/session";
import { useTeleport } from "@/lib/live/teleportStore";
import { useDrive } from "@/lib/store/drive";
import { useGlobe } from "@/lib/store/globe";

/** The target, drawn dark under light so it shows on snow and on night. */
const RINGS = `<g fill="none" stroke-linecap="round"><g stroke="#000" stroke-opacity=".65" stroke-width="4"><circle cx="20" cy="20" r="11"/><path d="M20 3v9M20 28v9M3 20h9M28 20h9"/></g><g stroke="#fff" stroke-width="2"><circle cx="20" cy="20" r="11"/><path d="M20 3v9M20 28v9M3 20h9M28 20h9"/></g></g><circle cx="20" cy="20" r="2.5" fill="#ff8a3d" stroke="#000" stroke-opacity=".65"/>`;
const CURSOR = `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40">${RINGS}</svg>`)}") 20 20, crosshair`;

/** Touch screens and the keyboard aim with the middle of the map; a click's `detail` is 0 when a key made it. */
export function aimFor(coarse: boolean, detail: number): Aim {
  if (coarse) return "touch";
  return detail === 0 ? "keys" : "mouse";
}

const KEYS: Record<string, Parameters<typeof nudge>[0]> = {
  ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right", "+": "in", "=": "in", "-": "out", _: "out",
};

export function keyAction(e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey">): Parameters<typeof nudge>[0] | null {
  return e.ctrlKey || e.metaKey || e.altKey ? null : (KEYS[e.key] ?? null);
}

/**
 * What Enter does while someone aims. Held down, it is still the press that chose Drop in from the search list:
 * it is used up here, or its repeats would press "Drop in here" before anyone had aimed. A button and the link
 * to Hudson do their own work with it.
 */
export function enterAction(e: Pick<KeyboardEvent, "key" | "repeat">, at: Pick<Element, "closest">, aim: Aim): "drop" | "ignore" | null {
  if (e.key !== "Enter") return null;
  if (e.repeat) return "ignore";
  return at.closest("a, button") || aim === "mouse" ? null : "drop";
}

/** To the first of these that takes it, and only if the focus went away with the bar: someone who moved on keeps their place. */
export function giveFocusBack(to: Array<Pick<HTMLElement, "focus"> | null>, lost: () => boolean): void {
  for (const element of to) if (lost()) element?.focus({ preventScroll: true });
}

/** The drive on the globe itself. It reads its link when the page loads, so this is a plain link: the page is loaded anew. */
const HUDSON = "/?play=hudson";

const HINT: Record<Aim, string> = {
  mouse: "Click anywhere, land or sea.",
  touch: "Move the map until the target is on your spot.",
  keys: "Arrow keys move the map. Plus and minus zoom.",
};

const MISSED = () => dropInAnywhere() ? "That is not on the globe. Try again." : "That is off the globe, past 80° north or south, or on the 180° line. Try another place.";

function words({ phase, aim, missed }: DropInState): { title: string; hint: string } {
  if (phase === "diving") return { title: "Dropping in", hint: "" };
  if (phase === "leaving") return { title: "Opening the street", hint: "" };
  return { title: "Pick a spot to play", hint: missed ? MISSED() : HINT[aim] };
}

/** Another mode that takes the click or the camera ends this one, as starting this one ends them. */
function watchOthers(): () => void {
  const offs = [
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
  return dropInOn() ? <DropInLayer mobile={mobile} /> : null;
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

  // Focus comes to the bar, and on cancel goes back to where it was. The button on the map is taken away while
  // the bar is there, and a menu closes, so what opened the bar may be gone: then to that button, or to Tools.
  useEffect(() => {
    if (!active) return;
    const opener = document.activeElement as HTMLElement | null;
    bar.current?.focus({ preventScroll: true });
    return () => {
      const lost = () => !document.activeElement || document.activeElement === document.body;
      giveFocusBack([opener, document.getElementById("drop-in-button"), document.getElementById("map-tools-trigger")], lost);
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
    const canvas = getViewer()?.scene.canvas;
    if (!active || !canvas) return;
    canvas.style.cursor = aiming ? CURSOR : "progress";
    const onDown = (e: PointerEvent) => notePointer(e.pointerType);
    canvas.addEventListener("pointerdown", onDown, true);
    return () => {
      canvas.style.cursor = "";
      canvas.removeEventListener("pointerdown", onDown, true);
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
      const enter = enterAction(e, at, useDropIn.getState().aim);
      if (action) nudge(action);
      else if (enter === "drop") confirmCentre();
      else if (!enter) return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [aiming]);

  if (!active) return null;
  const { title, hint } = words(state);
  const city = "inline-flex min-h-11 shrink-0 items-center whitespace-nowrap rounded-md border border-border px-3 text-[13px] text-foreground hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring";
  const button = "inline-flex min-h-11 flex-1 items-center justify-center whitespace-nowrap rounded-md border px-4 text-[13px] font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
  return (
    <>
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
        className={`hud-panel pointer-events-auto z-40 flex flex-col gap-2 p-3 outline-none ${mobile ? "" : "absolute left-1/2 top-[76px] w-[340px] -translate-x-1/2"}`}
      >
        <div id="drop-in-status" role="status">
          <p className="hud-display text-base font-semibold text-foreground">{title}</p>
          {hint && <p className="mt-0.5 text-[13px] text-muted-foreground">{hint}</p>}
        </div>
        <div className="flex gap-2">
          {centred && (
            <button ref={confirm} type="button" aria-describedby="drop-in-status" onClick={confirmCentre} className={`${button} border-primary bg-primary text-primary-foreground hover:bg-primary/90`}>
              Drop in here
            </button>
          )}
          <button type="button" onClick={cancelDropIn} className={`${button} border-border text-foreground hover:bg-accent`}>
            Cancel{!mobile && <span className="hud-kbd ml-2" aria-hidden="true">Esc</span>}
          </button>
        </div>
        {aiming && !dropInAnywhere() && (
          <div role="group" aria-label="Or start here" className="-mx-3 flex gap-1.5 overflow-x-auto px-3 py-1 [scrollbar-width:thin]">
            {PLACES.map((place) => (
              <Fragment key={place.city}>
                <button type="button" title={place.at} onClick={() => dropInAt(place, place.hd)} className={city}>{place.city}</button>
                {place.city === "New York" && <a href={HUDSON} title="A drive along the Hudson waterfront, on the globe" className={city}>Hudson</a>}
              </Fragment>
            ))}
          </div>
        )}
      </section>
    </>
  );
}
