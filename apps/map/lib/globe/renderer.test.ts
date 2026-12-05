import { describe, expect, it } from "vitest";
import { unavailableTerrain, type SceneTerrain } from "@/lib/liveWorld/terrain";
import { observationPointHeight, withholdUnknownActorAltitude } from "./renderer";

describe("live-world point placement", () => {
  const region = { origin: { lon: -98, lat: 29 }, radiusM: 1000 };
  const unavailable = unavailableTerrain(region, 1000, "Terrain failed");
  const measured: SceneTerrain = {
    ...unavailable, status: "ready", fetchedAt: 1000,
    grid: { width: 2, height: 2, bbox: [-98.01, 28.99, -97.99, 29.01], elevationsM: [10, 10, 10, 10] },
    geoid: { model: "GEOID18", offsetsM: [-30, -30, -30, -30], errorM: 0.03, fetchedAt: 1000, sourceUrl: "https://www.ngs.noaa.gov/web_services/geoid.shtml" },
  };

  it("grounds unknown observation heights in the measured region while preserving explicit heights", () => {
    expect(observationPointHeight(measured, -98, 29, undefined)).toBe(-20);
    expect(observationPointHeight(measured, -98, 29, 0)).toBe(0);
    expect(observationPointHeight(measured, -98, 29, -800)).toBe(-800);
    expect(observationPointHeight(measured, -105, 29, undefined)).toBe(0);
    expect(observationPointHeight(undefined, -98, 29, undefined)).toBe(0);
  });

  it("withholds unknown-height positions inside incomplete or unavailable terrain", () => {
    const partial: SceneTerrain = { ...measured, status: "partial", grid: { ...measured.grid!, elevationsM: [null, 10, 10, 10] } };
    expect(observationPointHeight(partial, -98, 29, null)).toBeNull();
    expect(observationPointHeight(unavailable, -98, 29, undefined)).toBeNull();
    expect(observationPointHeight(unavailable, -105, 29, undefined)).toBe(0);
  });

  it("withholds aircraft, vessels and orbiting actors without source altitudes only inside the active region", () => {
    const area = { ...region.origin, radiusM: region.radiusM };
    for (const layer of ["aircraft", "ships", "satellites", "iss"] as const) {
      expect(withholdUnknownActorAltitude(layer, area, -98, 29, undefined)).toBe(true);
      expect(withholdUnknownActorAltitude(layer, area, -98, 29, 0)).toBe(false);
      expect(withholdUnknownActorAltitude(layer, area, -105, 29, undefined)).toBe(false);
      expect(withholdUnknownActorAltitude(layer, undefined, -98, 29, undefined)).toBe(false);
    }
    expect(withholdUnknownActorAltitude("weather", area, -98, 29, undefined)).toBe(false);
  });
});
