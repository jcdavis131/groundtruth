// What stands under a point of the screen, as a place on Earth.

import type * as CesiumNS from "cesium";
import { getCesium, getViewer } from "@/lib/globe/cesium";
import { validSpot, type Spot } from "./url";

export function toSpot(at: CesiumNS.Cartesian3): Spot | null {
  const C = getCesium();
  const c = C.Cartographic.fromCartesian(at);
  if (!c) return null;
  const spot = { lat: C.Math.toDegrees(c.latitude), lon: C.Math.toDegrees(c.longitude) };
  return validSpot(spot) ? spot : null;
}

/** The ground under a point of the canvas, or null beside the globe. */
export function spotAt(position: { x: number; y: number }): Spot | null {
  const viewer = getViewer();
  if (!viewer) return null;
  const { camera, scene } = viewer;
  const at = position as CesiumNS.Cartesian2;
  // With Google's 3D tiles on the globe is hidden, and what the visitor sees is the tiles.
  const tiles = !scene.globe.show && scene.pickPositionSupported ? scene.pickPosition(at) : undefined;
  const ray = camera.getPickRay(at);
  const hit = tiles || (ray && scene.globe.pick(ray, scene)) || camera.pickEllipsoid(at, scene.globe.ellipsoid);
  return hit ? toSpot(hit) : null;
}
