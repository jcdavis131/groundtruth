import { expect, it } from "vitest";
import { landings, townOf, type Found } from "./town";

// Nominatim's own answers, read on 23 December 2026 (© OpenStreetMap contributors, ODbL).
const SINGAPORE: Found[] = [
  { name: "Singapore", lat: 1.357107, lon: 103.8194992, type: "country", bbox: [103.5655797, 1.1266175, 104.5712337, 1.5143183] },
  { name: "Singapore", lat: 1.2899175, lon: 103.8519072, type: "city", bbox: [103.5655797, 1.1266175, 104.1305702, 1.4787511] },
];
const MEXICO: Found[] = [
  { name: "Ciudad de México, México", lat: 19.3207722, lon: -99.1514677, type: "state", bbox: [-99.3649242, 19.0487187, -98.9403028, 19.5927573] },
  { name: "Ciudad de México, Cuauhtémoc, Ciudad de México, México", lat: 19.4326296, lon: -99.1331785, type: "city", bbox: [-99.3150003, 19.2419543, -98.9750504, 19.5796926] },
];
const LISBON: Found[] = [
  { name: "Lisboa, Portugal", lat: 38.7077507, lon: -9.1365919, type: "city", bbox: [-9.2298356, 38.6913994, -9.0863328, 38.7967584] },
  { name: "Lisboa, Portugal", lat: 38.9952469, lon: -9.1435928, type: "county", bbox: [-9.5005266, 38.6731469, -8.781861, 39.3177287] },
  { name: "Lisbon, Franklin Township, Linn County, Iowa, United States", lat: 41.9211165, lon: -91.3854913, type: "town" },
];

it("takes the city, not the middle of the country or state it is in", () => {
  expect(townOf(SINGAPORE)).toBe(SINGAPORE[1]);
  expect(townOf(MEXICO)).toBe(MEXICO[1]);
  expect(townOf(LISBON)).toBe(LISBON[0]);
});

it("offers nothing rather than the middle of a country, or another place of that name", () => {
  const france: Found = { name: "France", lat: 46.6, lon: 1.88, type: "country", bbox: [-5.5, 41.3, 9.6, 51.1] };
  expect(townOf([france, { name: "France, Saint-Aubin, Jura, France", lat: 47, lon: 5.4, type: "hamlet" }])).toBeNull();
  expect(townOf([france, { name: "Franceville, Haut-Ogooué, Gabon", lat: -1.63, lon: 13.58, type: "city" }])).toBeNull();
  const texas: Found = { name: "Texas, United States", lat: 31.26, lon: -98.55, type: "state", bbox: [-106.65, 25.84, -93.51, 36.5] };
  expect(townOf([texas, { name: "Texas City, Galveston County, Texas, United States", lat: 29.38, lon: -94.9, type: "city" }])).toBeNull();
  expect(townOf([{ name: "Tour Eiffel, Paris, France", lat: 48.858, lon: 2.294, type: "tourism" }, ...LISBON])).toBeNull();
  expect(townOf([])).toBeNull();
});

it("lists where one can land: the city first, and no country, state or county", () => {
  expect(landings(SINGAPORE)).toEqual([SINGAPORE[1]]);
  expect(landings(MEXICO)).toEqual([MEXICO[1]]);
  expect(landings(LISBON)).toEqual([LISBON[0], LISBON[2]]);
});
