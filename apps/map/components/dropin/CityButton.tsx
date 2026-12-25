"use client";
// The visible way in, always in the same place: low in the middle of the screen, over the bar on a
// phone. Low over a place it drops in at the middle of the view; higher up, where the middle means
// no one place, it opens the bar that lets the visitor pick (./DropIn.tsx). What's here and the
// search have the other ways (./DropInButton.tsx, ./SearchItems.tsx).

import { Footprints } from "lucide-react";
import { useEffect } from "react";
import { dropInAt, startDropIn } from "@/lib/dropin/actions";
import type { DropOffer } from "@/lib/dropin/city";
import { followCamera, useOffer } from "@/lib/dropin/offer";
import { dropInOn } from "@/lib/dropin/setting";
import { useDropIn } from "@/lib/dropin/store";
import type { Spot } from "@/lib/dropin/url";
import { useAscend } from "@/lib/fabric/strataClient";
import { useTeleport } from "@/lib/live/teleportStore";
import { useLiveWorldSession } from "@/lib/liveWorld/session";
import { useMobile, useOpenPanels } from "@/lib/mobile/store";
import { useDrive } from "@/lib/store/drive";
import { useGlobe } from "@/lib/store/globe";
import { aimFor } from "./DropIn";

export default function CityButton({ mobile }: { mobile: boolean }) {
  return dropInOn() ? <Follow mobile={mobile} /> : null;
}

function Follow({ mobile }: { mobile: boolean }) {
  const offer = useOffer((s) => s.offer);
  const busy = useDropIn((s) => s.phase !== "idle");
  const driving = useDrive((s) => s.active);
  const worldOpen = useLiveWorldSession((s) => s.open);
  const tall = useMobile((s) => s.sheet === "tall");
  const panels = useOpenPanels();
  const touring = useGlobe((s) => s.tour.active);
  const teleporting = useTeleport((s) => s.active);
  const ascending = useAscend((s) => s.active);
  useEffect(() => followCamera(), []);
  // A phone's open sheet lifts the button. A tall one needs its room, and a half one lifts it under the
  // caption of a tour, a teleport or an ascent, which hangs from the top.
  const covered = mobile && panels.length > 0 && (tall || touring || teleporting || ascending);
  if (busy || driving || worldOpen || covered) return null;
  return (
    // Beside the clock on a wide screen, and in the middle when the clock is not there.
    <div className={`map-drop-in desk-hud-only pointer-events-none flex justify-center ${mobile ? "" : "col-start-3 justify-self-start only:col-start-2"}`}>
      <OfferButton
        offer={offer}
        onDrop={dropInAt}
        onPick={(detail) => startDropIn(aimFor(window.matchMedia("(pointer: coarse)").matches, detail), true)}
      />
    </div>
  );
}

/** `onPick` gets the click's `detail`, which is 0 when a key made it. */
export function OfferButton({ offer, onDrop, onPick }: { offer: DropOffer; onDrop: (spot: Spot) => void; onPick: (detail: number) => void }) {
  if (offer.state !== "ready" && offer.state !== "too-high") return null;
  const here = offer.state === "ready" ? { lat: offer.target[1], lon: offer.target[0] } : null;
  return (
    <button
      // DropIn.tsx gives the focus back here.
      id="drop-in-button"
      type="button"
      data-hud-occluder
      onClick={(event) => (here ? onDrop(here) : onPick(event.detail))}
      aria-label={here ? "Drop in: walk the place at the middle of the view" : "Drop in: pick a spot to play"}
      title={here ? "Walk or drive the place at the middle of the view" : "Pick a spot to play"}
      className="hud-btn--primary hud-enter pointer-events-auto inline-flex min-h-11 min-w-[148px] items-center justify-center gap-2 rounded-lg border px-4 text-base font-semibold shadow-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      <Footprints aria-hidden="true" className="size-4 shrink-0" />
      Drop in
    </button>
  );
}
