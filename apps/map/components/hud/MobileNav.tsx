"use client";

import MapToolsMenu, { MapExploreButton, MapLayersButton } from "./MapToolsMenu";
import ReportsMenu from "./ReportsMenu";

export default function MobileNav() {
  return (
    <nav className="hud-panel mobile-nav pointer-events-auto grid grid-cols-4 gap-0.5 px-1" aria-label="Map controls">
      <MapLayersButton mobile />
      <ReportsMenu mobile />
      <MapExploreButton mobile />
      <MapToolsMenu mobile />
    </nav>
  );
}
