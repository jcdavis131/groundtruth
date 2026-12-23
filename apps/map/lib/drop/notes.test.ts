import { describe, expect, it } from "vitest";
import { nearNotes, readNotes } from "./notes";

const a = { title: "Texas State Capitol", lat: 30.2747, lon: -97.7404, extract: "The capitol.", url: "https://en.wikipedia.org/wiki/Texas_State_Capitol" };

describe("notes on real buildings", () => {
  it("keeps articles with a place and a proper link", () => {
    expect(readNotes({ source: "Wikipedia", cacheAge: 0, data: [a, { ...a, lat: undefined }, { ...a, url: "javascript:alert(1)" }, { ...a, url: "https://evil.test/wikipedia.org/" }, null] })).toEqual([
      { title: a.title, lat: a.lat, lon: a.lon, text: "The capitol.", url: a.url },
    ]);
    expect(() => readNotes({ error: "x" })).toThrow();
  });
  it("sorts by distance and says where", () => {
    const l = nearNotes([{ ...a, text: "" }, { ...a, title: "East", text: "", lat: 30.27, lon: -97.739 }], { lat: 30.27, lon: -97.7404 });
    expect(l.map((n) => [n.title, Math.round(n.d / 10) * 10, Math.round(n.bearing)])).toEqual([["East", 130, 90], ["Texas State Capitol", 520, 0]]);
    expect(nearNotes([{ ...a, text: "" }], { lat: 31, lon: -97 })).toEqual([]);
  });
});
