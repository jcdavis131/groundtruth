"use client";
// The visible way in: a button that shows up low over any place and drops in at the middle of the
// view. It is the last row of the top bar, so that no other row can lie over it. Tools and What's
// here have the other ways (./DropInButton.tsx).

import { Footprints } from "lucide-react";
import { useEffect } from "react";
import { dropInAt } from "@/lib/dropin/actions";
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

export default function CityButton({ mobile }: { mobile: boolean }) {
  return dropInOn() ? <Follow mobile={mobile} /> : null;
}

function Follow({ mobile }: { mobile: boolean }) {
  const offer = useOffer((s) => s.offer);
  const busy = useDropIn((s) => s.phase !== "idle");
  const driving = useDrive((s) => s.active);
  const worldOpen = useLiveWorldSession((s) => s.open);
  const sheet = useMobile((s) => s.sheet);
  const panels = useOpenPanels();
  const touring = useGlobe((s) => s.tour.active);
  const teleporting = useTeleport((s) => s.active);
  const ascending = useAscend((s) => s.active);
  useEffect(() => followCamera(), []);
  // On a phone a tall sheet, and the caption of a tour, a teleport or an ascent, lie over the button. Focus must not land underneath.
  const covered = mobile && ((sheet === "tall" && panels.length > 0) || touring || teleporting || ascending);
  if (busy || driving || worldOpen || covered) return null;
  return <OfferButton offer={offer} onDrop={dropInAt} />;
}

export function OfferButton({ offer, onDrop }: { offer: DropOffer; onDrop: (spot: Spot) => void }) {
  if (offer.state !== "ready") return null;
  const [lon, lat] = offer.target;
  return (
    <div className="desk-hud-only pointer-events-none mt-1.5 flex justify-center">
      <button
        type="button"
        onClick={() => onDrop({ lat, lon })}
        aria-label="Drop in: walk the place at the middle of the view"
        title="Walk or drive the place at the middle of the view"
        className="hud-btn--primary hud-enter pointer-events-auto inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-lg border px-4 text-sm font-semibold shadow-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        <Footprints aria-hidden="true" className="size-4 shrink-0" />
        Drop in
      </button>
    </div>
  );
}
