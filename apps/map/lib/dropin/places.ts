// Good places to land first, for someone who has none in mind: open to the public, and different
// from each other. `hd` is the way the camera looks on arrival, degrees from north.

import type { Spot } from "./url";

export interface Place extends Spot {
  city: string;
  at: string;
  hd: number;
}

export const PLACES: readonly Place[] = [
  { city: "Austin", at: "Congress Avenue and 6th Street", lat: 30.26826, lon: -97.74286, hd: 16 },
  { city: "New York", at: "Times Square", lat: 40.758, lon: -73.9855, hd: 29 },
  { city: "San Francisco", at: "Union Square", lat: 37.788, lon: -122.4075, hd: 350 },
  { city: "Chicago", at: "Michigan Avenue at the river", lat: 41.8887, lon: -87.6244, hd: 0 },
  { city: "New Orleans", at: "Jackson Square", lat: 29.9574, lon: -90.0631, hd: 320 },
  { city: "Boulder", at: "Pearl Street", lat: 40.018, lon: -105.278, hd: 255 },
  { city: "Honolulu", at: "Waikiki", lat: 21.2766, lon: -157.8278, hd: 130 },
  { city: "London", at: "Tower Bridge", lat: 51.5055, lon: -0.0754, hd: 340 },
  { city: "Paris", at: "Pont Neuf", lat: 48.857, lon: 2.3414, hd: 200 },
  { city: "Venice", at: "Rialto", lat: 45.438, lon: 12.3359, hd: 40 },
  { city: "Tokyo", at: "Shibuya", lat: 35.6595, lon: 139.7005, hd: 300 },
  { city: "Rio de Janeiro", at: "Copacabana", lat: -22.9712, lon: -43.1823, hd: 45 },
  { city: "Sydney", at: "Circular Quay", lat: -33.8613, lon: 151.2109, hd: 0 },
];
