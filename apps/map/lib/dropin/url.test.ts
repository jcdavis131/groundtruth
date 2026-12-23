import { describe, expect, it } from "vitest";
import { parseShare, shareQuery } from "@/lib/globe/share";
import { dropInUrl, dropLink, linkSpot, overview, readDropLink, safeReturnPath, validSpot } from "./url";

const SPOT = { lat: 40.75856, lon: -73.98553 };
const VIEW = { h: 300, hd: 45, p: -55 };
const query = (url: string | null) => new URL(url!, "https://map.example").searchParams;

describe("dropInUrl", () => {
  it("opens the game with the permalink's own parameter names", () => {
    const back = "/?lat=40.7&lon=-74&h=60000&layers=water,quakes&t=2026-09-02T18:00:00Z";
    const url = dropInUrl(SPOT, VIEW, back)!;
    expect(url).toBe(`/drop?lat=40.75856&lon=-73.98553&h=300&hd=45&p=-55&from=${encodeURIComponent(back)}`);
    expect(query(url).get("from")).toBe(back);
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

describe("the view that is handed over", () => {
  it("carries the camera to the centimetre once it is measured from the spot, and leaves out what is missing", () => {
    const url = dropInUrl(SPOT, { h: 299.996, hd: 359.999, p: -55.004, ce: -148.5512, cn: 0.001, fv: 36.0901, gz: 151.2, ex: "1a2b3c", ve: 0.2828 }, "/");
    expect(url).toBe("/drop?lat=40.75856&lon=-73.98553&h=300&hd=0&p=-55&ce=-148.55&cn=0&fv=36.09&gz=151.2&ve=0.28&ex=1a2b3c&from=%2F");
    const q = query(dropInUrl(SPOT, { ...VIEW, ce: 1, cn: NaN, fv: Infinity, ex: "red" }, "/"));
    expect(["cn", "fv", "ex", "gz", "ve"].some((k) => q.has(k))).toBe(false);
  });

  it("is measured from the spot the link names", () => {
    expect(linkSpot({ lat: 40.758561234, lon: -73.985534999 })).toEqual({ lat: 40.75856, lon: -73.98553 });
  });
});

describe("a link for others", () => {
  it("opens the map above the spot and says to drop in; without Drop in it is just the map there", () => {
    const link = dropLink({ lat: 30.26826, lon: -97.74286 }, 16.4)!;
    expect(link).toBe("/?lat=30.26826&lon=-97.74286&h=1500&hd=16&p=-55&drop=1");
    expect(parseShare(link.slice(1))).toMatchObject({ lat: 30.26826, lon: -97.74286, h: 1500, hd: 16, p: -55 });
    expect(readDropLink(link.slice(1))).toEqual({ lat: 30.26826, lon: -97.74286, hd: 16 });
    // Back leads to the map there, not into the dive again.
    expect(safeReturnPath(overview(SPOT))).toBe(overview(SPOT));
    expect(readDropLink(overview(SPOT).slice(1))).toBeNull();
  });

  it("is nothing for a place that is not one", () => {
    expect(dropLink({ lat: 91, lon: 0 })).toBeNull();
    for (const q of ["", "?drop=1", "?lat=1&lon=2", "?lat=1&lon=2&drop=0", "?lat=x&lon=2&drop=1", "?lat=&lon=&drop=1", "?lat=95&lon=2&drop=1"]) expect(readDropLink(q)).toBeNull();
    expect(readDropLink("?lat=1&lon=2&drop=1&hd=zz")).toEqual({ lat: 1, lon: 2, hd: 0 });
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
