// Where the night lights are drawn. Cesium picks a tile by its own grid and
// draws the picture over that grid's rectangle, so the lights are in the right
// place only if every tile's rectangle here is the one GIBS cut the picture from.
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Cesium from "cesium";

// The real CesiumJS, loaded in Node, stands in for the lazy browser loader.
vi.mock("./cesium", async () => {
  const C = await import("cesium");
  return { getCesium: () => C, loadCesium: async () => C };
});

import {
  addBaseImagery,
  addNightLights,
  applyNightFade,
  attachNightFade,
  setNightLights,
  GIBS_BLACK_MARBLE_URL,
  heightAboveGround,
  nightLightsAlpha,
  NIGHT_FADE_FROM_M,
  NIGHT_FADE_TO_M,
  type NightFadeViewer,
} from "./imagery";

// TileMatrixSet "500m", read 2026-12-23 from GIBS's own
// https://gibs.earthdata.nasa.gov/wmts/epsg4326/best/1.0.0/WMTSCapabilities.xml:
// [MatrixWidth, MatrixHeight, ScaleDenominator] by TileMatrix identifier.
// Every matrix has TopLeftCorner -180 90 and 512 x 512 pixel tiles.
const GIBS_500M: [number, number, number][] = [
  [2, 1, 223632905.6114871],
  [3, 2, 111816452.8057436],
  [5, 3, 55908226.40287178],
  [10, 5, 27954113.20143589],
  [20, 10, 13977056.60071795],
  [40, 20, 6988528.300358973],
  [80, 40, 3494264.150179486],
  [160, 80, 1747132.075089743],
];
// WMTS 1.0.0: a pixel is 0.28 mm wide at the scale denominator, and a degree is a 360th of the WGS84 equator.
const tileDegrees = (z: number) => (GIBS_500M[z][2] * 0.00028 * 512 * 360) / (2 * Math.PI * 6378137);

const CITIES: [string, number, number][] = [
  ["Mexico City", 19.4326, -99.1332],
  ["Austin", 30.2672, -97.7431],
  ["Reykjavik", 64.1466, -21.9426],
  ["Longyearbyen", 78.2232, 15.6267],
  ["Singapore", 1.3521, 103.8198],
  ["Nairobi", -1.2921, 36.8219],
  ["Tokyo", 35.6762, 139.6503],
  ["Suva", -18.1248, 178.4501],
  ["Sydney", -33.8688, 151.2093],
  ["Ushuaia", -54.8019, -68.303],
  ["McMurdo Station", -77.8419, 166.6863],
];

type Gibs = { z: number; row: number; col: number };

function nightLayer() {
  const imageryLayers = new Cesium.ImageryLayerCollection();
  const viewer = { imageryLayers } as unknown as Cesium.Viewer;
  addBaseImagery(viewer); // the night lights are never the base layer in the app
  return addNightLights(viewer);
}

/** The GIBS tile in the URL Cesium would fetch for its own tile x, y, level. */
function askedOf(provider: Cesium.ImageryProvider, x: number, y: number, level: number): Gibs {
  const urls: string[] = [];
  const spy = vi.spyOn(Cesium.Resource.prototype, "fetchImage").mockImplementation(function (this: Cesium.Resource) {
    urls.push(this.url);
    return Promise.resolve(undefined) as never;
  });
  void provider.requestImage(x, y, level);
  spy.mockRestore();
  expect(urls).toHaveLength(1);
  const base = GIBS_BLACK_MARBLE_URL.slice(0, GIBS_BLACK_MARBLE_URL.indexOf("{z}"));
  expect(urls[0].startsWith(base)).toBe(true);
  const m = /^(\d+)\/(\d+)\/(\d+)\.png$/.exec(urls[0].slice(base.length));
  if (!m) throw new Error(`not a GIBS tile URL: ${urls[0]}`);
  return { z: Number(m[1]), row: Number(m[2]), col: Number(m[3]) };
}

const inMatrix = ({ z, row, col }: Gibs) => z < GIBS_500M.length && col < GIBS_500M[z][0] && row < GIBS_500M[z][1];

function gibsBounds({ z, row, col }: Gibs) {
  const d = tileDegrees(z);
  return { north: 90 - row * d, south: 90 - (row + 1) * d, west: -180 + col * d, east: -180 + (col + 1) * d };
}

const levelsOf = (p: Cesium.ImageryProvider) => Array.from({ length: (p.maximumLevel ?? 0) + 1 }, (_, i) => i);

afterEach(() => vi.restoreAllMocks());

describe("night lights on GIBS's 500m matrix set", () => {
  it("uses GIBS levels 2 to 7", () => {
    const { imageryProvider: p } = nightLayer();
    expect(levelsOf(p).map((level) => askedOf(p, 0, 0, level).z)).toEqual([2, 3, 4, 5, 6, 7]);
  });

  it.each(CITIES)("asks for the tile that holds %s, and draws it where GIBS cut it, at every level", (_name, lat, lon) => {
    const { imageryProvider: p } = nightLayer();
    for (const level of levelsOf(p)) {
      const xy = p.tilingScheme.positionToTileXY(Cesium.Cartographic.fromDegrees(lon, lat), level);
      const asked = askedOf(p, xy.x, xy.y, level);
      const at = `level ${level}, GIBS ${asked.z}/${asked.row}/${asked.col}`;
      expect(inMatrix(asked), at).toBe(true);
      const cut = gibsBounds(asked);
      expect(cut.north, at).toBeGreaterThanOrEqual(lat);
      expect(cut.south, at).toBeLessThanOrEqual(lat);
      expect(cut.west, at).toBeLessThanOrEqual(lon);
      expect(cut.east, at).toBeGreaterThanOrEqual(lon);
      const drawn = p.tilingScheme.tileXYToRectangle(xy.x, xy.y, level);
      for (const side of ["north", "south", "west", "east"] as const) {
        expect(Cesium.Math.toDegrees(drawn[side]), `${at}, ${side}`).toBeCloseTo(cut[side], 6);
      }
    }
  });

  it("covers the whole Earth and nothing south of the pole", () => {
    const { rectangle } = nightLayer().imageryProvider;
    expect(Cesium.Rectangle.equalsEpsilon(rectangle, Cesium.Rectangle.MAX_VALUE, 1e-12)).toBe(true);
  });

  it("never asks for a tile outside GIBS's matrix, over every terrain tile of the globe", () => {
    // Cesium's own choice of imagery tiles for a terrain tile. Not public API,
    // but it is the code that decides what is fetched.
    type Skeletons = {
      _createTileImagerySkeletons(tile: unknown, terrain: Cesium.TerrainProvider): boolean;
    };
    type Asked = { loadingImagery: { x: number; y: number; level: number } };
    const layer = nightLayer();
    const terrain = new Cesium.EllipsoidTerrainProvider();
    const asked = new Map<string, [number, number, number]>();
    for (let level = 0; level <= 7; level++) {
      for (let y = 0; y < terrain.tilingScheme.getNumberOfYTilesAtLevel(level); y++) {
        for (let x = 0; x < terrain.tilingScheme.getNumberOfXTilesAtLevel(level); x++) {
          const tile = { level, rectangle: terrain.tilingScheme.tileXYToRectangle(x, y, level), data: { imagery: [] as Asked[] } };
          (layer as unknown as Skeletons)._createTileImagerySkeletons(tile, terrain);
          for (const { loadingImagery: i } of tile.data.imagery) asked.set(`${i.level}/${i.x}/${i.y}`, [i.x, i.y, i.level]);
        }
      }
    }
    const tiles = [...asked.values()].map(([x, y, level]) => askedOf(layer.imageryProvider, x, y, level));
    expect(tiles.filter((t) => !inMatrix(t))).toEqual([]);
    // Every tile GIBS has at the levels used, so there is no hole either.
    const counts = GIBS_500M.map((_, z) => tiles.filter((t) => t.z === z).length);
    expect(counts).toEqual(GIBS_500M.map(([w, h], z) => (z < 2 ? 0 : w * h)));
  });
});

describe("night lights fade out close in", () => {
  // Recorded on the live site (2026-12-30): at 08:00Z over Austin the layer drew one flat grey
  // (stddev 3 to 6 over the view) at 2.5 km and 5 km, and showed light detail (stddev 18) at 15 km.
  it("is off at and below 6 km, on from 12 km, and linear between", () => {
    expect(NIGHT_FADE_FROM_M).toBe(6_000);
    expect(NIGHT_FADE_TO_M).toBe(12_000);
    expect(nightLightsAlpha(2_500)).toBe(0);
    expect(nightLightsAlpha(6_000)).toBe(0);
    expect(nightLightsAlpha(5_000)).toBe(0);
    expect(nightLightsAlpha(9_000)).toBeCloseTo(0.5, 10);
    expect(nightLightsAlpha(12_000)).toBe(1);
    expect(nightLightsAlpha(15_000)).toBe(1);
    expect(nightLightsAlpha(45_000_000)).toBe(1);
  });

  it("never leaves 0 to 1 and never falls as the camera rises", () => {
    let last = -1;
    for (let h = 0; h <= 60_000; h += 250) {
      const a = nightLightsAlpha(h);
      expect(a).toBeGreaterThanOrEqual(0);
      expect(a).toBeLessThanOrEqual(1);
      expect(a).toBeGreaterThanOrEqual(last);
      last = a;
    }
  });

  it("a height that is not a number shows the layer, as it did before the fade", () => {
    expect(nightLightsAlpha(Number.NaN)).toBe(1);
    expect(nightLightsAlpha(Number.POSITIVE_INFINITY)).toBe(1);
  });
});

// A viewer the fade can read: a camera at a height over a ground the test sets, and a real
// Cesium Event standing in for scene.preRender, so the listener is the real registration.
function fakeViewer(cameraHeight: number, ground: number | undefined) {
  const C = Cesium;
  const pre = new C.Event();
  const v = {
    camera: { positionCartographic: { longitude: 0, latitude: 0, height: cameraHeight } },
    scene: {
      globe: { getHeight: () => ground },
      preRender: { addEventListener: (fn: () => void) => { const off = pre.addEventListener(() => fn()); return off; } },
    },
  };
  return { v: v as unknown as NightFadeViewer & typeof v, frame: () => pre.raiseEvent(undefined as never, 0 as never) };
}

describe("the height the fade reads is above the ground", () => {
  // The review's concern: positionCartographic.height is above the ellipsoid. On a 3 km
  // plateau a camera at 9 km is 6 km above it, so the fade must read 6 km, not 9 km.
  it("subtracts the terrain height the globe reports under the camera", () => {
    expect(heightAboveGround(fakeViewer(9_000, 3_000).v)).toBe(6_000);
    expect(nightLightsAlpha(heightAboveGround(fakeViewer(9_000, 3_000).v))).toBe(0);
  });

  it("is the ellipsoid height where the globe reports no terrain yet (undefined, or NaN)", () => {
    expect(heightAboveGround(fakeViewer(9_000, undefined).v)).toBe(9_000);
    expect(heightAboveGround(fakeViewer(9_000, Number.NaN).v)).toBe(9_000);
    expect(heightAboveGround(fakeViewer(9_000, 0).v)).toBe(9_000);
  });

  it("holds the ground at sea level: bathymetry below 0 m does not raise the height", () => {
    // Over the sea the terrain reads -4000 m; drawn, it sits at 0 m. A camera at 5 km is 5 km up.
    expect(heightAboveGround(fakeViewer(5_000, -4_000).v)).toBe(5_000);
    expect(nightLightsAlpha(heightAboveGround(fakeViewer(5_000, -4_000).v))).toBe(0);
  });

  it("hands the globe a fresh position, not the camera's own object", () => {
    const { v } = fakeViewer(9_000, 3_000);
    const seen: unknown[] = [];
    (v.scene.globe as { getHeight: (c: unknown) => number }).getHeight = (c) => { seen.push(c); return 3_000; };
    heightAboveGround(v);
    expect(seen[0]).not.toBe(v.camera.positionCartographic);
    expect(seen[0]).toEqual({ longitude: 0, latitude: 0, height: 9_000 });
  });
});

describe("the fade wired to a real Cesium layer", () => {
  function nightLayerIn() {
    const imageryLayers = new Cesium.ImageryLayerCollection();
    const viewer = { imageryLayers } as unknown as Cesium.Viewer;
    addBaseImagery(viewer);
    return addNightLights(viewer);
  }

  it("applyNightFade sets the real layer's alpha from the height above the ground", () => {
    const layer = nightLayerIn();
    const { v } = fakeViewer(2_500, 0);
    applyNightFade(layer, v);
    expect(layer.alpha).toBe(0);
    const high = fakeViewer(15_000, 0).v;
    applyNightFade(layer, high);
    expect(layer.alpha).toBe(1);
    // the plateau case: 9 km above the ellipsoid is 6 km above ground, so the layer is off
    applyNightFade(layer, fakeViewer(9_000, 3_000).v);
    expect(layer.alpha).toBe(0);
  });

  it("attachNightFade follows the camera every frame, and the layer getLayer returns", () => {
    const layer = nightLayerIn();
    const { v, frame } = fakeViewer(2_500, 0);
    const off = attachNightFade(v, () => layer);
    frame();
    expect(layer.alpha).toBe(0);
    // the camera rises between frames: the next frame follows, with no camera event
    (v.camera.positionCartographic as { height: number }).height = 15_000;
    frame();
    expect(layer.alpha).toBe(1);
    off();
    (v.camera.positionCartographic as { height: number }).height = 2_500;
    frame();
    expect(layer.alpha).toBe(1); // the listener is gone: nothing writes it any more
  });

  it("the settings toggle: setNightLights adds, fades, removes and re-adds the layer on a real collection", () => {
    const imageryLayers = new Cesium.ImageryLayerCollection();
    const viewer = { imageryLayers } as unknown as Cesium.Viewer;
    addBaseImagery(viewer);
    const base = imageryLayers.length;
    const { v, frame } = fakeViewer(2_500, 0);
    const fakeOnCollection = { ...v, imageryLayers } as unknown as Cesium.Viewer;
    expect(setNightLights(fakeOnCollection, null, false)).toBeNull();
    expect(imageryLayers.length).toBe(base); // off and nothing on: no layer added

    const on = setNightLights(fakeOnCollection, null, true);
    expect(on).not.toBeNull();
    expect(imageryLayers.length).toBe(base + 1);
    expect(on!.alpha).toBe(0); // added and faded at once, at 2.5 km
    expect(setNightLights(fakeOnCollection, on, true)).toBe(on); // already on: the same layer, not a second one
    expect(imageryLayers.length).toBe(base + 1);

    const off = setNightLights(fakeOnCollection, on, false);
    expect(off).toBeNull();
    expect(imageryLayers.length).toBe(base); // removed
    expect(on!.isDestroyed()).toBe(true); // and destroyed, not just taken out of the collection

    // the frame loop follows the layer that is on now
    let current: { alpha: number } | null = null;
    const stop = attachNightFade(v, () => current);
    expect(() => frame()).not.toThrow(); // off: nothing to fade
    const again = setNightLights(fakeOnCollection, null, true);
    current = again;
    (v.camera.positionCartographic as { height: number }).height = 15_000;
    frame();
    expect(again!.alpha).toBe(1);
    expect(on!.alpha).toBe(0); // the removed layer is not written any more
    stop();
  });

  it("writes the alpha only when it changes", () => {
    const layer = nightLayerIn();
    const writes: number[] = [];
    let a = layer.alpha;
    Object.defineProperty(layer, "alpha", {
      get: () => a,
      set: (x: number) => { writes.push(x); a = x; },
      configurable: true,
    });
    const { v, frame } = fakeViewer(2_500, 0);
    const off = attachNightFade(v, () => layer);
    frame(); frame(); frame();
    expect(writes).toEqual([0]);
    off();
  });
});
