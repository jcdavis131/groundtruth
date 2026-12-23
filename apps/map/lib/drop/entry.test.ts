import { describe, expect, it } from "vitest";
import { cityUrl } from "@/lib/dropin/cityUrl";
import { metresBetween, readEntry, wayBack } from "./entry";

const params = (url: string) => Object.fromEntries(new URL(url, "https://x.test").searchParams);

describe("the address of the city page", () => {
  it("reads what the map writes", () => {
    const url = cityUrl({ lat: 30.26826, lon: -97.74286 }, { h: 300, hd: 16, p: -55, ce: -58, cn: -202, fv: 36.1, ex: "7f8a90" }, "/?lat=30.268&lon=-97.743&h=1500")!;
    expect(readEntry(params(url))).toEqual({
      spot: { lat: 30.26826, lon: -97.74286 },
      arrival: { h: 300, hd: 16, p: -55, ce: -58, cn: -202, fv: 36.1 },
      from: "/?lat=30.268&lon=-97.743&h=1500",
      colour: "#7f8a90",
    });
  });
  it("arrives by itself with a place alone", () => {
    const e = readEntry({ lat: "47.2131", lon: "-1.556" })!;
    expect(e.arrival).toEqual({ h: 600, hd: 0, p: -55 });
    expect(e.from).toMatch(/^\/\?lat=47\.21310&lon=-1\.55600/);
  });
  it("is null without a place on Earth", () => {
    for (const q of [{}, { lat: "30" }, { lat: "", lon: "" }, { lat: "91", lon: "0" }, { lat: "x", lon: "1" }, { lat: ["1", "2"], lon: "3" }]) expect(readEntry(q)).toBeNull();
  });
  it("puts wild numbers right and drops half a camera", () => {
    const e = readEntry({ lat: "1", lon: "2", h: "9e9", hd: "-90", p: "40", ce: "5", fv: "nope", ex: "red;}" })!;
    expect(e.arrival).toEqual({ h: 6000, hd: 270, p: -8 });
    expect(e.colour).toBeNull();
  });
  it("never leads to another site", () => {
    for (const from of ["//evil.test", "https://evil.test", "/\\evil.test", "javascript:alert(1)"]) expect(readEntry({ lat: "1", lon: "2", from })!.from).toBe("/");
  });
});

describe("the way back", () => {
  const e = readEntry({ lat: "30", lon: "-97", from: "/?lat=30&lon=-97&h=1500&hd=10&layers=air" })!;
  it("is the same view while they are near", () => {
    expect(wayBack(e, null)).toBe(e.from);
    expect(wayBack(e, { lat: 30.001, lon: -97, hd: 200 })).toBe(e.from);
  });
  it("is the same map, moved, when they went away", () => {
    const q = new URL(wayBack(e, { lat: 30.02, lon: -97.01, hd: 359.8 }), "https://x.test").searchParams;
    expect(Object.fromEntries(q)).toEqual({ lat: "30.02000", lon: "-97.01000", h: "1500", hd: "0", layers: "air" });
  });
  it("is a view from above when the way in had no place", () => {
    expect(wayBack({ ...e, from: "/" }, { lat: 31, lon: -97, hd: 90 })).toBe("/?lat=31.00000&lon=-97.00000&h=1500&hd=90&p=-55");
  });
  it("measures metres", () => expect(metresBetween({ lat: 30, lon: -97 }, { lat: 30.001, lon: -97 })).toBeCloseTo(111.2, 0));
});
