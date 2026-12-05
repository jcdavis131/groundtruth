import { describe, expect, it } from "vitest";
import { parseSceneWindow } from "./scene";

function parse(query: string) {
  return parseSceneWindow(new URLSearchParams(query));
}

describe("scene window", () => {
  it("preserves the origin and builds an outward-rounded WGS84 box at the default radius", () => {
    const result = parse("lon=-85.7645&lat=38.2805");
    expect(result).toHaveProperty("window.origin", { lon: -85.7645, lat: 38.2805 });
    expect(result).toHaveProperty("window.radiusM", 1000);
    if (!("window" in result)) throw new Error(result.error);
    const [west, south, east, north] = result.window.bbox;
    expect(west).toBeLessThan(-85.7759);
    expect(east).toBeGreaterThan(-85.7531);
    expect(south).toBeLessThan(38.2715);
    expect(north).toBeGreaterThan(38.2895);
  });

  it.each([250, 1500])("includes the radius limit %d", (radiusM) => {
    expect(parse(`lon=0&lat=0&radius=${radiusM}`)).toHaveProperty("window.radiusM", radiusM);
  });

  it.each([
    "lon=0", "lat=0", "lon=&lat=1", "lon=0x10&lat=2", "lon=Infinity&lat=0", "lon=0&lat=NaN",
    "lon=181&lat=0", "lon=0&lat=-91", "lon=0&lat=0&radius=", "lon=0&lat=0&radius=249.99",
    "lon=0&lat=0&radius=1500.01", "lon=0&lat=0&radius=1000&radius=500", "lon=0&lat=0&lon=1",
    "lon=0&lat=0&endpoint=https%3A%2F%2Fexample.test", "lon=0&lat=0&query=out%20meta",
  ])("rejects invalid or ambiguous input %s", (query) => {
    expect(parse(query)).toHaveProperty("error");
  });

  it("rejects windows that cross a geographic projection limit", () => {
    expect(parse("lon=0&lat=84.999&radius=250")).toHaveProperty("error", expect.stringContaining("85°"));
    expect(parse("lon=179.999&lat=0&radius=250")).toHaveProperty("error", expect.stringContaining("antimeridian"));
    expect(parse("lon=-179.999&lat=0&radius=250")).toHaveProperty("error", expect.stringContaining("antimeridian"));
    expect(parse("lon=179.99&lat=0&radius=250")).toHaveProperty("window");
  });
});
