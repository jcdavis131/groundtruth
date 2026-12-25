"use client";
// The door to the Santa tracker. It is there on Christmas Eve and Christmas Day and goes away by
// itself (inSeason); a page left open notices within a minute.

import { useSyncExternalStore } from "react";
import { useAscend } from "@/lib/fabric/strataClient";
import { useTeleport } from "@/lib/live/teleportStore";
import { useLiveWorldSession } from "@/lib/liveWorld/session";
import { inSeason } from "@/lib/santa/route";
import { useSanta } from "@/lib/santa/store";
import { useGlobe } from "@/lib/store/globe";

const everyMinute = (tell: () => void) => {
  const id = setInterval(tell, 60_000);
  return () => clearInterval(id);
};
const now = () => inSeason(Date.now());
// The server never draws it, so its clock and the visitor's cannot disagree.
const onServer = () => false;

export default function SantaButton() {
  const season = useSyncExternalStore(everyMinute, now, onServer);
  const touring = useGlobe((s) => s.tour.active);
  const teleporting = useTeleport((s) => s.active);
  const ascending = useAscend((s) => s.active);
  const worldOpen = useLiveWorldSession((s) => s.open);
  if (!season || touring || teleporting || ascending || worldOpen) return null;
  return (
    <div className="desk-hud-only pointer-events-none mt-1.5 flex justify-center">
      <button
        type="button"
        onClick={() => useSanta.getState().start(useGlobe.getState().view)}
        className="hud-enter pointer-events-auto inline-flex min-h-11 items-center gap-2 rounded-full border-2 border-white bg-[#b3131b] px-5 text-base font-bold text-white shadow-lg hover:bg-[#93101a] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5 shrink-0">
          <path d="M4 17C5 9 10 4 16 5c3 .5 4 4 3 7l-1.5-2L18 17Z" fill="#fff" fillOpacity=".25" stroke="#fff" strokeWidth="1.5" strokeLinejoin="round" />
          <rect x="2.5" y="16" width="18" height="4.5" rx="2.2" fill="#fff" />
          <circle cx="19" cy="13" r="2.2" fill="#fff" />
        </svg>
        Where is Santa?
      </button>
    </div>
  );
}
