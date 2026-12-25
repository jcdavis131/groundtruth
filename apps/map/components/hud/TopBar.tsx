"use client";

import { Link2 } from "lucide-react";
import CityButton from "@/components/dropin/CityButton";
import SantaButton from "@/components/santa/SantaButton";
import { setPanel } from "@/lib/personas/actions";
import { CatalogLink, ExampleChips, SiteSearch } from "./FrontDoor";
import { PROOF_LINE } from "@/lib/seo/base";
import MapToolsMenu, { MapAction, MapBrand, MapExploreButton, MapLayersButton, MapRoleButton } from "./MapToolsMenu";

export function fmtUtc(ms: number): string {
  if (!ms) return "—";
  return new Date(ms).toISOString().replace("T", " ").slice(0, 19) + "Z";
}

export default function TopBar() {
  return (
    <header data-hud-occluder className="pointer-events-none absolute inset-x-0 top-0 z-30 px-3 pt-3">
      <div className="hud-panel map-toolbar pointer-events-auto flex h-[52px] min-w-0 items-center gap-2 px-1.5 lg:gap-3 lg:px-2">
        <MapBrand />
        <SiteSearch className="flex-1" />
        <nav aria-label="Map controls" className="flex shrink-0 items-center gap-0.5 lg:gap-1">
          <MapLayersButton mobile={false} />
          <MapRoleButton mobile={false} />
          <MapExploreButton mobile={false} />
          <MapAction mobile={false} icon={Link2} title="Copy a link to this view" onClick={() => setPanel("share", true)}>Share</MapAction>
          <MapToolsMenu mobile={false} />
        </nav>
      </div>
      <div className="pointer-events-auto mt-1.5 flex w-fit max-w-full flex-wrap items-center gap-x-3 gap-y-1">
        <ExampleChips className="hud-panel px-2 py-1" />
        <p className="hud-panel px-2.5 py-1.5 text-[11px] leading-snug text-muted-foreground">{PROOF_LINE}</p>
      </div>
      <noscript><CatalogLink className="hud-panel pointer-events-auto mt-1 w-fit" /></noscript>
      <SantaButton />
      <CityButton mobile={false} />
    </header>
  );
}
