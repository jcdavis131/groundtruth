import { afterEach, describe, expect, it, vi } from "vitest";
import { parseShare, shareQuery } from "@/lib/globe/share";
import { dropInUrl, safeReturnPath, validSpot } from "./url";

const SPOT = { lat: 40.75856, lon: -73.98553 };
const VIEW = { h: 300, hd: 45, p: -55 };
const query = (url: string | null) => new URL(url!, "https://map.example").searchParams;

describe("dropInUrl", () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it("opens the page this app serves, or the game where the build has one, with the permalink's own parameter names", () => {
    const back = "/?lat=40.7&lon=-74&h=60000&layers=water,quakes&t=2026-09-02T18:00:00Z";
    const url = dropInUrl(SPOT, VIEW, back)!;
    expect(url).toBe(`/drop/index.html?lat=40.75856&lon=-73.98553&h=300&hd=45&p=-55&from=${encodeURIComponent(back)}`);
    expect(query(url).get("from")).toBe(back);
    vi.stubEnv("BREAKWATER_DROP_IN", "1");
    expect(dropInUrl(SPOT, VIEW, back)).toBe(url.replace("/drop/index.html", "/breakwater/index.html"));
    // The map reads the same names the same way.
    expect(parseShare(new URL(url, "https://map.example").search)).toMatchObject({ ...SPOT, ...VIEW });
  });

  it("takes oceans, the poles, the date line and the zero point", () => {
    for (const spot of [{ lat: 0, lon: 0 }, { lat: -48.87, lon: -123.39 }, { lat: 90, lon: 180 }, { lat: -90, lon: -180 }]) {
      const q = query(dropInUrl(spot, VIEW, "/"));
      expect(Number(q.get("lat"))).toBe(spot.lat);
      expect(Number(q.get("lon"))).toBe(spot.lon);
    }
    // No "-0" and no exponent in the link.
    expect(dropInUrl({ lat: -1e-9, lon: 1e-9 }, VIEW, "/")).toContain("?lat=0.00000&lon=0.00000&");
  });

  it.each([
    [NaN, 0],
    [0, NaN],
    [Infinity, 0],
    [0, -Infinity],
    [90.001, 0],
    [-91, 0],
    [0, 180.001],
    [0, -181],
    [undefined, 0],
    [null, 0],
    ["40.7", "-74"],
  ])("gives no link for %j, %j", (lat, lon) => {
    const spot = { lat, lon } as unknown as typeof SPOT;
    expect(validSpot(spot)).toBe(false);
    expect(dropInUrl(spot, VIEW, "/")).toBeNull();
  });

  it("gives no link without a spot", () => {
    expect(validSpot(null)).toBe(false);
    expect(dropInUrl(null, VIEW, "/")).toBeNull();
  });

  it("wraps the heading, clamps the pitch and leaves out a number that is not one", () => {
    expect(query(dropInUrl(SPOT, { h: 300.4, hd: -90, p: -120 }, "/")).toString()).toContain("h=300&hd=270&p=-90");
    expect(query(dropInUrl(SPOT, { h: 300, hd: 359.8, p: 12 }, "/")).toString()).toContain("hd=0&p=0");
    const q = query(dropInUrl(SPOT, { h: NaN, hd: Infinity, p: NaN }, "/"));
    expect([q.has("h"), q.has("hd"), q.has("p")]).toEqual([false, false, false]);
  });
});

describe("safeReturnPath", () => {
  it("keeps a path on this site, with its query", () => {
    const back = `/${shareQuery({ ...SPOT, h: 60000, p: -55, shape: { kind: "area", points: [[-98.5, 29.4], [-98.49, 29.4], [-98.49, 29.41]] } })}`;
    expect(safeReturnPath(back)).toBe(back);
    expect(safeReturnPath("/")).toBe("/");
  });

  it.each([
    "https://evil.example/",
    "//evil.example/",
    "/\\evil.example/",
    "\\\\evil.example",
    "/\t/evil.example",
    "/\n/evil.example",
    "/./\\evil.example",
    "/.//evil.example",
    "/x/..//evil.example",
    "javascript:alert(1)",
    "?lat=1",
    "map",
    "",
    " /",
    null,
    undefined,
    `/?a=${"x".repeat(5000)}`,
  ])("falls back to the map's front page for %j", (raw) => {
    expect(safeReturnPath(raw)).toBe("/");
    expect(query(dropInUrl(SPOT, VIEW, raw as string)).get("from")).toBe("/");
  });
});
