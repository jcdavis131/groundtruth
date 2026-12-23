import { describe, expect, it } from "vitest";
import { heightForPlace } from "@/components/hud/SearchCommand";
import { parseSceneWindow } from "@/lib/liveWorld/scene";
import { CELL_RADIUS_M, sceneAddress, DROP_MAX_HEIGHT_M, dropCell, dropOffer, dropTarget, inLower48, openedCell, type LonLat, type Look } from "./city";
import { dropInUrl } from "./url";

const AUSTIN: LonLat = [-97.7431, 30.2672];
const CHICAGO: LonLat = [-87.636, 41.879];
const VIEW = { h: 300, hd: 0, p: -55 };
const over = (centre: LonLat | null, patch: Partial<Look> = {}): Look => ({ centre, under: centre ?? AUSTIN, height: 4_000, ...patch });

describe("where a drop lands", () => {
  it("is the middle of the view, not the ground under a tilted camera", () => {
    expect(dropTarget({ centre: AUSTIN, under: [-97.7431, 30.2], height: 8_000 })).toEqual(AUSTIN);
  });

  it("is under the camera when the middle is sky or not a number", () => {
    expect(dropTarget({ centre: null, under: AUSTIN, height: 800 })).toEqual(AUSTIN);
    expect(dropTarget({ centre: [NaN, 30], under: AUSTIN, height: 800 })).toEqual(AUSTIN);
  });

  it("is under the camera when the middle is out by the horizon", () => {
    // Dallas is about 290 km from Austin: visible as a sliver from 4 km up, not a place someone means.
    expect(dropTarget({ centre: [-96.797, 32.7767], under: AUSTIN, height: 4_000 })).toEqual(AUSTIN);
    // flyTo's framing: 120 km up at 55 degrees down looks at ground 84 km away.
    const flown: Look = { centre: AUSTIN, under: [-97.7431, 29.511], height: 120_000 };
    expect(dropTarget(flown)).toEqual(AUSTIN);
  });

  it("measures the short way round at the antimeridian", () => {
    const centre: LonLat = [-179.99, 51.9];
    expect(dropTarget({ centre, under: [179.99, 51.9], height: 1_000 })).toEqual(centre);
  });

  it("is nowhere when neither point is usable", () => {
    expect(dropTarget({ centre: null, under: [NaN, NaN], height: 800 })).toBeNull();
    expect(dropTarget({ centre: [500, 30], under: [0, 91], height: 800 })).toBeNull();
  });
});

describe("the contiguous US", () => {
  it.each<[string, number, number]>([
    ["Austin", ...AUSTIN], ["Chicago", ...CHICAGO], ["Seattle", -122.3321, 47.6062], ["Bellingham", -122.4787, 48.7519],
    ["San Francisco", -122.4194, 37.7749], ["Los Angeles", -118.2437, 34.0522], ["San Diego", -117.1611, 32.7157],
    ["El Paso", -106.485, 31.7619], ["Ysleta", -106.31, 31.7], ["Laredo", -99.5075, 27.5064], ["McAllen", -98.23, 26.2034], ["Brownsville", -97.4975, 25.9017],
    ["New Orleans", -90.0715, 29.9511], ["Miami", -80.1918, 25.7617], ["Key West", -81.78, 24.5551], ["Boston", -71.0589, 42.3601],
    ["New York", -74.006, 40.7128], ["Eastport", -66.984, 44.9062], ["Buffalo", -78.8784, 42.8864], ["Detroit", -83.0458, 42.3314],
    ["Port Huron", -82.4249, 42.9709], ["Duluth", -92.1005, 46.7867], ["Cleveland", -81.6944, 41.4993],
  ])("holds %s", (_name, lon, lat) => expect(inLower48([lon, lat])).toBe(true));

  it.each<[string, number, number]>([
    ["Toronto", -79.3832, 43.6532], ["Windsor", -83.0364, 42.3149], ["London, Ontario", -81.2453, 42.9849], ["Ottawa", -75.6972, 45.4215],
    ["Montreal", -73.5673, 45.5017], ["Vancouver", -123.1207, 49.2827], ["Victoria", -123.3656, 48.4284], ["Winnipeg", -97.1384, 49.8951],
    ["Matamoros", -97.504, 25.869], ["Tijuana", -117.0382, 32.5149], ["Ciudad Juarez", -106.4245, 31.6904], ["northern Juarez", -106.44, 31.735], ["Monterrey", -100.3161, 25.6866], ["Hermosillo", -110.9559, 29.0729],
    ["Nassau", -77.3504, 25.0443], ["Honolulu", -157.8583, 21.3069], ["Anchorage", -149.9003, 61.2181], ["San Juan", -66.1057, 18.4655],
    ["London", -0.1276, 51.5072], ["the north pole", 0, 90], ["the south pole", 0, -90], ["the antimeridian", 180, 40], ["the other side of it", -180, 40],
  ])("leaves out %s", (_name, lon, lat) => expect(inLower48([lon, lat])).toBe(false));

  it("leaves out coordinates that are not numbers", () => {
    expect(inLower48([NaN, 30])).toBe(false);
    expect(inLower48([-97, NaN])).toBe(false);
    expect(inLower48([-Infinity, Infinity])).toBe(false);
  });
});

describe("the offer", () => {
  it("opens the city at the middle of the view", () => {
    expect(dropOffer(over(AUSTIN))).toEqual({ state: "ready", target: AUSTIN });
  });

  it.each<[string, [number, number, number, number]]>([
    ["a city as wide as San Francisco with its islands", [-123.17, 37.64, -122.28, 37.93]], ["a city as wide as Houston", [-95.91, 29.54, -95.01, 30.11]],
  ])("is there on arrival from a search for %s", (_name, bbox) => {
    const height = heightForPlace({ name: "", lat: 0, lon: 0, type: "city", bbox });
    expect(height).toBeGreaterThan(150_000);
    expect(dropOffer(over(AUSTIN, { height })).state).toBe("ready");
  });

  it("ends at its height limit", () => {
    expect(dropOffer(over(AUSTIN, { height: DROP_MAX_HEIGHT_M })).state).toBe("ready");
    expect(dropOffer(over(AUSTIN, { height: DROP_MAX_HEIGHT_M + 1 })).state).toBe("too-high");
    // Too high wins over outside: from space the useful advice is to zoom in.
    expect(dropOffer(over([2.35, 48.85], { height: 14_000_000 })).state).toBe("too-high");
  });

  it("goes by the point looked at, not by where the camera hangs", () => {
    expect(dropOffer({ centre: [-79.3832, 43.6532], under: [-79.04, 43.12], height: 30_000 }).state).toBe("outside");
    expect(dropOffer({ centre: [-78.8784, 42.8864], under: [-79.0, 43.2], height: 30_000 }).state).toBe("ready");
  });

  it("is not made at the poles, across the antimeridian or without numbers", () => {
    for (const place of [[0, 90], [0, -90], [180, 52], [-180, 52]] as LonLat[]) expect(dropOffer(over(place)).state).toBe("outside");
    expect(dropOffer(null).state).toBe("no-view");
    expect(dropOffer(over(AUSTIN, { height: NaN })).state).toBe("no-view");
    expect(dropOffer(over([NaN, NaN])).state).toBe("no-view");
  });
});

describe("the data cell", () => {
  it("matches the drop page's grid", () => {
    expect(dropCell(AUSTIN)).toEqual({ cx: -9399, cy: 3363, lat: 30.2715, lon: -97.7444 });
    expect(dropCell(CHICAGO)).toEqual({ cx: -7243, cy: 4653, lat: 41.8815, lon: -87.63425 });
  });

  it("is the one the page finds from the rounded address", () => {
    // A point whose fifth decimal rounds it over a cell edge.
    const edge: LonLat = [-101.11200125148147, 47.142143047480914];
    expect(openedCell(edge)).not.toEqual(dropCell(edge));
    for (let i = 0; i < 20_000; i++) {
      // Within 2 cm to 2 m of a row edge and a column edge.
      const { lat, lon } = dropCell([-124 + (i * 0.0137) % 56, 25 + (i * 0.0071) % 24]);
      const near: LonLat = i === 0 ? edge : [lon + 0.0000003 * (i % 7), lat + 0.0045 + 0.0000013 * ((i % 9) - 4)];
      const params = new URL(dropInUrl({ lat: near[1], lon: near[0] }, VIEW, "/")!, "https://x.test").searchParams;
      expect(openedCell(near)).toEqual(dropCell([Number(params.get("lon")), Number(params.get("lat"))]));
    }
  });

  it("floors towards minus infinity, so a cell never straddles zero", () => {
    expect(dropCell([-0.001, -0.001])).toMatchObject({ cx: -1, cy: -1 });
    expect(dropCell([0.001, 0.001])).toMatchObject({ cx: 0, cy: 0 });
  });

  it("sends its centre back to itself, and its radius reaches every corner", () => {
    for (let lat = 24.5; lat < 49.4; lat += 0.0371) {
      for (const lon of [-124.3, -97.7431, -67.01]) {
        const cell = dropCell([lon, lat]);
        expect(dropCell([cell.lon, cell.lat])).toEqual(cell);
        const north = Math.abs(lat - cell.lat) * 110_500;
        const east = Math.abs(lon - cell.lon) * 111_320 * Math.cos((lat * Math.PI) / 180);
        expect(Math.max(north, east)).toBeLessThan(CELL_RADIUS_M);
      }
    }
  });

  it("has no row whose width sits on a rounding tie, where another language could round the other way", () => {
    for (let cy = Math.floor(24 / 0.009); cy <= Math.floor(50 / 0.009); cy++) {
      const width = (0.009 / Math.cos(((cy + 0.5) * 0.009 * Math.PI) / 180)) * 1e4;
      expect(Math.abs((width % 1) - 0.5)).toBeGreaterThan(1e-6);
    }
  });

  it("asks the scene route in a form it accepts", () => {
    const address = sceneAddress(dropCell(AUSTIN));
    expect(address).toBe("/api/world/scene?lat=30.2715&lon=-97.7444&radius=560");
    expect(parseSceneWindow(new URL(address, "https://x.test").searchParams)).toHaveProperty("window");
  });
});
