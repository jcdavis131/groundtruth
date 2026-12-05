"use client";

import MapToolsMenu, { MapExploreButton, MapLayersButton, MapRoleButton } from "./MapToolsMenu";

export default function MobileNav() {
  return (
    <nav className="hud-panel mobile-nav pointer-events-auto grid grid-cols-4 gap-0.5 px-1" aria-label="Map controls">
      <MapLayersButton mobile />
      <MapRoleButton mobile />
      <MapExploreButton mobile />
      <MapToolsMenu mobile />
    </nav>
  );
}
