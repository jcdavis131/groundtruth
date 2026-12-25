"use client";

import SantaButton from "@/components/santa/SantaButton";
import { useAscend } from "@/lib/fabric/strataClient";
import { useTeleport } from "@/lib/live/teleportStore";
import { useGlobe } from "@/lib/store/globe";
import { CatalogLink, ExampleChips, SiteSearch } from "./FrontDoor";
import { MapBrand } from "./MapToolsMenu";

/** The card of a guided flight stands where the examples are, so they make room for it. */
function useGuidedFlight(): boolean {
  const tour = useGlobe((s) => s.tour.active);
  const teleport = useTeleport((s) => s.active);
  const ascend = useAscend((s) => s.active);
  return tour || teleport || ascend;
}

export default function MobileTopBar() {
  const flying = useGuidedFlight();
  return (
    <header
      data-hud-occluder
      className="pointer-events-none absolute inset-x-0 top-0 z-30 px-2"
      style={{ paddingTop: "max(8px, env(safe-area-inset-top))" }}
    >
      <div className="hud-panel map-toolbar pointer-events-auto flex h-[52px] min-w-0 items-center gap-2 px-1.5">
        <MapBrand />
        <SiteSearch className="flex-1" />
      </div>
      <ExampleChips className={`hud-panel pointer-events-auto mt-1.5 w-fit max-w-full overflow-x-auto px-2 py-1 ${flying ? "invisible" : ""}`} />
      <noscript><CatalogLink className="hud-panel pointer-events-auto mt-1 w-fit" /></noscript>
      <SantaButton />
    </header>
  );
}
