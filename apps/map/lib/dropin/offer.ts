"use client";
// Follows the globe's camera and holds the current offer for the button over a
// city (components/dropin/CityButton.tsx).

import { create } from "zustand";
import { getCesium, getViewer } from "@/lib/globe/cesium";
import { useAscend } from "@/lib/fabric/strataClient";
import { useTeleport } from "@/lib/live/teleportStore";
import { useLiveWorldSession } from "@/lib/liveWorld/session";
import { useDrive } from "@/lib/store/drive";
import { useGlobe } from "@/lib/store/globe";
import { dropOffer, openedCell, opensCity, WARM_MAX_HEIGHT_M, type DropOffer, type LonLat, type Look } from "./city";
import { spotAt } from "./ground";
import { dropInAnywhere } from "./setting";
import { createWarmer, linkAllowsWarming, type LinkInfo } from "./warm";

export const useOffer = create<{ offer: DropOffer }>()(() => ({ offer: { state: "no-view" } }));

/** The camera as it is now. The globe store's view has already merged sky into "under the camera", so ask Cesium. */
function readLook(): Look | null {
  const viewer = getViewer();
  if (!viewer) return null;
  const C = getCesium();
  const { camera, scene: { canvas } } = viewer;
  const degrees = (p: { longitude: number; latitude: number }): LonLat => [C.Math.toDegrees(p.longitude), C.Math.toDegrees(p.latitude)];
  const middle = new C.Cartesian2(canvas.clientWidth / 2, canvas.clientHeight / 2);
  const hit = spotAt(middle);
  const below = camera.positionCartographic;
  return {
    centre: hit ? [hit.lon, hit.lat] : null,
    under: degrees(below),
    height: below.height,
  };
}

function sameOffer(a: DropOffer, b: DropOffer): boolean {
  return a.state === b.state && (a.state !== "ready" || b.state !== "ready" || (a.target[0] === b.target[0] && a.target[1] === b.target[1]));
}

/** Start following the camera; returns the stop. */
export function followCamera(): () => void {
  const link = (navigator as Navigator & { connection?: LinkInfo }).connection;
  const warmer = createWarmer({
    fetch: (url, init) => fetch(url, init),
    allowed: () => document.visibilityState === "visible" && linkAllowsWarming(link),
  });

  let globe: unknown = null;
  let offTiles = () => {};
  /** 3D terrain sharpens after the camera has stopped, which moves the point a tilted view looks at. */
  const watchTiles = () => {
    const now = getViewer()?.scene.globe ?? null;
    if (now === globe) return;
    offTiles();
    globe = now;
    offTiles = now ? now.tileLoadProgressEvent.addEventListener((left: number) => {
      // Only when the point moved: tiles arriving are not the camera moving, and must not restart the wait.
      if (left === 0 && !sameOffer(dropOffer(readLook()), useOffer.getState().offer)) update();
    }) : () => {};
  };

  const update = () => {
    watchTiles();
    const look = readLook();
    const offer = dropOffer(look);
    if (!sameOffer(offer, useOffer.getState().offer)) useOffer.setState({ offer });
    // Modes that move the camera themselves say nothing about where the visitor wants to go.
    const steered = useDrive.getState().active || useLiveWorldSession.getState().open ||
      useTeleport.getState().active || useAscend.getState().active || useGlobe.getState().tour.active || useGlobe.getState().following;
    // The separate game and /city read their own streets.
    warmer.look(!dropInAnywhere() && look && offer.state === "ready" && !opensCity({ lon: offer.target[0], lat: offer.target[1] }) && look.height <= WARM_MAX_HEIGHT_M && !steered ? openedCell(offer.target) : null);
  };

  const stops = [
    useGlobe.subscribe((now, before) => {
      if (now.view !== before.view || now.ready !== before.ready || now.tour.active !== before.tour.active || now.following !== before.following) update();
    }),
    useDrive.subscribe((now, before) => { if (now.active !== before.active) update(); }),
    useLiveWorldSession.subscribe((now, before) => { if (now.open !== before.open) update(); }),
    useTeleport.subscribe((now, before) => { if (now.active !== before.active) update(); }),
    useAscend.subscribe((now, before) => { if (now.active !== before.active) update(); }),
  ];
  update();
  return () => {
    for (const stop of stops) stop();
    offTiles();
    warmer.stop();
    useOffer.setState({ offer: { state: "no-view" } });
  };
}
