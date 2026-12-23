import { expect, it } from "vitest";
import { hitsOf, landingsOf } from "./search";

it("reads the envelope of /api/geocode", () => {
  const opera = { name: "Sydney Opera House, Sydney, Australia", lat: -33.857198, lon: 151.2151234, type: "amenity", bbox: [151, -34, 152, -33] };
  expect(hitsOf({ source: "nominatim", cacheAge: 0, data: [opera, { name: "broken", lat: "x" }, null] })).toEqual([{ name: opera.name, lat: opera.lat, lon: opera.lon }]);
  expect(hitsOf({ data: [] })).toEqual([]);
});

it("never takes a wrong shape for an empty answer", () => {
  for (const wrong of [[], null, {}, { error: "busy" }]) expect(() => hitsOf(wrong)).toThrow();
});

it("offers no landing in the middle of a country", () => {
  const country = { name: "Singapore", lat: 1.3571, lon: 103.8195, type: "country", bbox: [103.56, 1.12, 104.57, 1.52] };
  const city = { name: "Singapore", lat: 1.2899, lon: 103.8519, type: "city", bbox: [103.56, 1.12, 104.13, 1.48] };
  expect(landingsOf({ data: [country, city] })).toEqual({ hits: [{ name: "Singapore", lat: 1.2899, lon: 103.8519 }], areas: false });
  expect(landingsOf({ data: [{ ...country, name: "France" }] })).toEqual({ hits: [], areas: true });
  expect(landingsOf({ data: [] })).toEqual({ hits: [], areas: false });
});
