import { expect, it } from "vitest";
import { hitsOf } from "./search";

it("reads the envelope of /api/geocode", () => {
  const opera = { name: "Sydney Opera House, Sydney, Australia", lat: -33.857198, lon: 151.2151234, type: "amenity", bbox: [151, -34, 152, -33] };
  expect(hitsOf({ source: "nominatim", cacheAge: 0, data: [opera, { name: "broken", lat: "x" }, null] })).toEqual([{ name: opera.name, lat: opera.lat, lon: opera.lon }]);
  expect(hitsOf({ data: [] })).toEqual([]);
});

it("never takes a wrong shape for an empty answer", () => {
  for (const wrong of [[], null, {}, { error: "busy" }]) expect(() => hitsOf(wrong)).toThrow();
});
