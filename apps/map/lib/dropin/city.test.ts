import { afterEach, describe, expect, it, vi } from "vitest";
import { heightForPlace } from "@/components/hud/SearchCommand";
import { canDropAt, cellAddress, DROP_MAX_HEIGHT_M, dropCell, dropOffer, dropTarget, openedCell, withinLimits, type LonLat, type Look } from "./city";
import { dropInUrl } from "./url";

const AUSTIN: LonLat = [-97.7431, 30.2672];
const CHICAGO: LonLat = [-87.636, 41.879];
const VIEW = { h: 300, hd: 0, p: -55 };
const over = (centre: LonLat | null, patch: Partial<Look> = {}): Look => ({ centre, under: centre ?? AUSTIN, height: 4_000, ...patch });

afterEach(() => { vi.unstubAllEnvs(); });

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

describe("where it is offered", () => {
  it.each<[string, number, number]>([
    ["Austin", ...AUSTIN], ["Honolulu", -157.8583, 21.3069], ["Anchorage", -149.9003, 61.2181], ["San Juan", -66.1057, 18.4655],
    ["Toronto", -79.3832, 43.6532], ["Ciudad Juarez", -106.4245, 31.6904], ["Rio de Janeiro", -43.1823, -22.9712], ["Ushuaia", -68.303, -54.8019],
    ["London", -0.1276, 51.5072], ["Paris", 2.3338, 48.8536], ["Longyearbyen", 15.6356, 78.2232], ["Istanbul", 28.9784, 41.0082],
    ["Lagos", 3.3792, 6.5244], ["Nairobi", 36.8219, -1.2921], ["Cape Town", 18.4241, -33.9249],
    ["Tokyo", 139.7005, 35.6595], ["Mumbai", 72.8777, 19.076], ["Singapore", 103.8198, 1.3521],
    ["Sydney", 151.2078, -33.8676], ["Auckland", 174.7633, -36.8485], ["Suva", 178.4419, -18.1416], ["McMurdo Station", 166.6863, -77.8419],
    ["the open Atlantic", -30, 40], ["the zero point", 0, 0], ["80 north", 10, 80], ["80 south", 10, -80],
  ])("holds %s", (_name, lon, lat) => {
    expect(withinLimits([lon, lat])).toBe(true);
    expect(dropOffer(over([lon, lat]))).toEqual({ state: "ready", target: [lon, lat] });
    expect(canDropAt({ lat, lon })).toBe(true);
  });

  it.each<[string, number, number]>([
    ["the north pole", 0, 90], ["the south pole", 0, -90], ["just past 80 north", 10, 80.00001], ["just past 80 south", 10, -80.00001],
    ["the 180 degree line", 180, 40], ["the other side of it", -180, 40], ["Taveuni, on the line", 179.9999, -16.8], ["a step east of it", -179.9999, -16.8],
  ])("leaves out %s", (_name, lon, lat) => {
    expect(withinLimits([lon, lat])).toBe(false);
    expect(dropOffer(over([lon, lat])).state).toBe("outside");
    expect(canDropAt({ lat, lon })).toBe(false);
  });

  it("goes by the numbers in the link at 80 degrees, as the page does", () => {
    expect(withinLimits([10, 80.000004])).toBe(true);
    expect(withinLimits([10, 80.000006])).toBe(false);
  });

  it("gives up only cells whose window touches the 180 degree line: two or fewer on each side", () => {
    for (let lat = -80; lat <= 80; lat += 0.4567) {
      const { cy } = dropCell([0, lat]);
      const row = ((cy + 0.5) * 0.009 * Math.PI) / 180;
      const step = Number((0.009 / Math.cos(row)).toFixed(4));
      const margin = 0.0006 / Math.cos(row);
      for (const side of [-1, 1]) {
        let left = 0;
        for (let k = 0; k < 6; k++) {
          const lon = side * (179.99999 - k * step);
          const { cx } = dropCell([lon, lat]);
          const touches = cx * step - margin <= -180 || (cx + 1) * step + margin >= 180;
          expect([lat, lon, withinLimits([lon, lat])]).toEqual([lat, lon, !touches]);
          if (touches) left++;
        }
        expect(left).toBeGreaterThan(0);
        expect(left).toBeLessThanOrEqual(2);
      }
    }
  });

  it("leaves out coordinates that are not numbers", () => {
    for (const p of [[NaN, 30], [-97, NaN], [-Infinity, Infinity], [181, 0], [0, 91]] as LonLat[]) expect(withinLimits(p)).toBe(false);
  });

  it("has no limits in a build with the separate game", () => {
    vi.stubEnv("BREAKWATER_DROP_IN", "1");
    for (const [lon, lat] of [[0, 90], [180, 40]]) expect(canDropAt({ lat, lon })).toBe(true);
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
    expect(dropOffer(over([0, 90], { height: 14_000_000 })).state).toBe("too-high");
  });

  it("goes by the point looked at, not by where the camera hangs", () => {
    expect(dropOffer({ centre: [15, 80.1], under: [15, 79.9], height: 30_000 }).state).toBe("outside");
    expect(dropOffer({ centre: [15, 79.9], under: [15, 80.1], height: 30_000 }).state).toBe("ready");
  });

  it("is not made at the poles, across the antimeridian or without numbers", () => {
    for (const place of [[0, 90], [0, -90], [180, 52], [-180, 52]] as LonLat[]) expect(dropOffer(over(place)).state).toBe("outside");
    expect(dropOffer(null).state).toBe("no-view");
    expect(dropOffer(over(AUSTIN, { height: NaN })).state).toBe("no-view");
    expect(dropOffer(over([NaN, NaN])).state).toBe("no-view");
  });
});

describe("the data cell", () => {
  // Worked out apart from this code: row 0.009 degrees high, width 0.009 / cos(its middle) to four decimals.
  it.each<[string, number, number, number, number]>([
    ["Paris", 48.8536, 2.3338, 170, 5428], ["Shibuya", 35.6595, 139.7005, 12585, 3962],
    ["Manhattan", 40.758, -73.9855, -6218, 4528], ["Sydney", -33.8676, 151.2078, 14000, -3764],
  ])("has a fixed number for %s", (_name, lat, lon, cx, cy) => {
    expect(dropCell([lon, lat])).toMatchObject({ cx, cy });
    expect(cellAddress(openedCell([lon, lat]))).toBe(`/api/world/cell?cx=${cx}&cy=${cy}`);
  });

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
      const { lat, lon } = dropCell([-179 + (i * 0.137) % 358, -79.9 + (i * 0.0471) % 159.8]);
      const near: LonLat = i === 0 ? edge : [lon + 0.0000003 * (i % 7), lat + 0.0045 + 0.0000013 * ((i % 9) - 4)];
      const params = new URL(dropInUrl({ lat: near[1], lon: near[0] }, VIEW, "/")!, "https://x.test").searchParams;
      expect(openedCell(near)).toEqual(dropCell([Number(params.get("lon")), Number(params.get("lat"))]));
    }
  });

  it("floors towards minus infinity, so a cell never straddles zero", () => {
    expect(dropCell([-0.001, -0.001])).toMatchObject({ cx: -1, cy: -1 });
    expect(dropCell([0.001, 0.001])).toMatchObject({ cx: 0, cy: 0 });
  });

  it("sends its centre back to itself, from 80 south to 80 north", () => {
    for (let lat = -80; lat <= 80; lat += 0.0371) {
      for (const lon of [-179.3, -97.7431, -0.01, 2.35, 151.2, 179.3]) {
        const cell = dropCell([lon, lat]);
        expect(dropCell([cell.lon, cell.lat])).toEqual(cell);
        expect(Math.abs(cell.lat)).toBeLessThanOrEqual(80);
      }
    }
  });

  it("has no row whose width sits on a rounding tie, where another language could round the other way", () => {
    for (let cy = Math.floor(-80 / 0.009); cy <= Math.floor(80 / 0.009); cy++) {
      const width = (0.009 / Math.cos(((cy + 0.5) * 0.009 * Math.PI) / 180)) * 1e4;
      expect(Math.abs((width % 1) - 0.5)).toBeGreaterThan(1e-6);
    }
  });

  it("is asked for by whole numbers, without a -0", () => {
    expect(cellAddress(dropCell(AUSTIN))).toBe("/api/world/cell?cx=-9399&cy=3363");
    expect(cellAddress(openedCell([-1e-9, -1e-9]))).toBe("/api/world/cell?cx=0&cy=0");
  });
});
