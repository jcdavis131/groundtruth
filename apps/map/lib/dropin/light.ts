// Where it is night, the globe is a black sheet with a few blurred lights once the camera is low, and
// the city page opens by morning. So on the way down the night gives way to the daylight picture the
// map has of the ground: all night at 1,500 km, all day at 150 km. By day nothing changes at all.

import type * as CesiumNS from "cesium";

const NIGHT_ABOVE_M = 1_500_000;
const DAY_BELOW_M = 150_000;

/** 1 where the night is as the map draws it, 0 where it is gone. */
export function nightAt(height: number): number {
  const k = Math.log(height / DAY_BELOW_M) / Math.log(NIGHT_ABOVE_M / DAY_BELOW_M);
  return Math.min(1, Math.max(0, k || 0));
}

/** `at` follows the camera's height; `end` puts everything back as it was. */
export function daybreak({ imageryLayers, scene: { globe } }: CesiumNS.Viewer): { at(height: number): void; end(): void } {
  const lights: Array<[CesiumNS.ImageryLayer, number]> = [];
  for (let i = 0; i < imageryLayers.length; i++) {
    const layer = imageryLayers.get(i);
    if (layer.dayAlpha === 0) lights.push([layer, layer.alpha]);
  }
  const { lightingFadeOutDistance: out, lightingFadeInDistance: full } = globe;
  const centre = globe.ellipsoid.minimumRadius;
  return {
    at(height) {
      const night = nightAt(height);
      for (const [layer, alpha] of lights) layer.alpha = alpha * night;
      // Cesium shades the ground between these two distances of the camera from the Earth's centre. With
      // the camera at `height` this leaves just `night` of the shading.
      globe.lightingFadeOutDistance = night < 1 ? centre + height - night * 1e6 : out;
      globe.lightingFadeInDistance = night < 1 ? centre + height + (1 - night) * 1e6 : full;
    },
    end() {
      for (const [layer, alpha] of lights) layer.alpha = alpha;
      globe.lightingFadeOutDistance = out;
      globe.lightingFadeInDistance = full;
    },
  };
}
