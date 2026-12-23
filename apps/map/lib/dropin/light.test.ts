import { expect, it } from "vitest";
import { daybreak, nightAt } from "./light";

it("turns night into day on the way down, by day changes nothing, and puts everything back", () => {
  expect([1e7, 1.5e6, 1.5e5, 300, 0].map(nightAt)).toEqual([1, 1, 0, 0, 0]);
  expect(nightAt(474_342)).toBeCloseTo(0.5, 3);
  const base = { dayAlpha: 1, nightAlpha: 1, alpha: 1 };
  const lights = { dayAlpha: 0, nightAlpha: 1, alpha: 0.8 };
  const layers = [base, lights];
  const globe = { lightingFadeOutDistance: 1.2e5, lightingFadeInDistance: 3.5e5, ellipsoid: { minimumRadius: 6.36e6 } };
  const shading = (h: number) => Math.min(1, Math.max(0, (6.36e6 + h - globe.lightingFadeOutDistance) / (globe.lightingFadeInDistance - globe.lightingFadeOutDistance)));
  const light = daybreak({ imageryLayers: { length: 2, get: (i: number) => layers[i] }, scene: { globe } } as never);
  light.at(5e6);
  expect([lights.alpha, shading(5e6)]).toEqual([0.8, 1]);
  light.at(474_342);
  expect(lights.alpha).toBeCloseTo(0.4, 3);
  expect(shading(474_342)).toBeCloseTo(0.5, 3);
  light.at(300);
  expect([base.alpha, lights.alpha, shading(300)]).toEqual([1, 0, 0]);
  light.end();
  expect([base.alpha, lights.alpha]).toEqual([1, 0.8]);
  expect(globe).toMatchObject({ lightingFadeOutDistance: 1.2e5, lightingFadeInDistance: 3.5e5 });
});
