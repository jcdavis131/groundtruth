import { expect, it } from "vitest";
import { createRide } from "./ride";

const landings: Array<() => void> = [];
const ride = createRide((landed) => landings.push(landed));

it("rides along from the landing on, until the globe is touched", () => {
  ride.start();
  expect(ride.riding()).toBe(false);
  landings.pop()!();
  expect(ride.riding()).toBe(true);
  ride.stop();
  expect(ride.riding()).toBe(false);
});

it("a touch during the flight leaves the globe free after the landing", () => {
  ride.start();
  ride.stop();
  landings.pop()!();
  expect(ride.riding()).toBe(false);
});

it("only the newest flight counts", () => {
  ride.start();
  ride.start();
  const newest = landings.pop()!;
  newest();
  ride.stop();
  landings.pop()!();
  expect(ride.riding()).toBe(false);
});
