// @vitest-environment node
// Panel status text: simulated fixtures settle at fetchedAt 0 and must not
// read as perpetually loading; real layers keep the original semantics.
import { describe, expect, it } from "vitest";
import { meshcoreFixtureLayer, meshtasticFixtureLayer } from "./mesh";
import { layerStatusSrText, layerStatusText, type LayerStatusLike } from "./status";

const settledFixture: LayerStatusLike = { count: 3, fetchedAt: 0, loading: false };

describe("layer status text", () => {
  it("both simulated mesh layers settle on their count, visible and sr-only", () => {
    for (const layer of [meshtasticFixtureLayer, meshcoreFixtureLayer]) {
      expect(layer.simulated).toBe(true);
      expect(layer.label).toContain("SIMULATED");
      const text = layerStatusText(true, layer.simulated, settledFixture);
      expect(text).toBe("3");
      expect(layerStatusSrText(layer.simulated, settledFixture, text!)).toBe("3 records");
    }
  });

  it("actual loading and absent status still read as loading", () => {
    for (const layer of [meshtasticFixtureLayer, meshcoreFixtureLayer]) {
      const loading = { ...settledFixture, loading: true };
      expect(layerStatusText(true, layer.simulated, loading)).toBe("Loading…");
      expect(layerStatusSrText(layer.simulated, loading, "Loading…")).toBe("Loading…");
      expect(layerStatusText(true, layer.simulated, undefined)).toBe("Loading…");
      expect(layerStatusSrText(layer.simulated, undefined, "Loading…")).toBe("Loading…");
    }
  });

  it("preserves real-layer semantics: fetchedAt 0 is not settled, a real answer is", () => {
    expect(layerStatusText(true, false, { count: 0, fetchedAt: 0, loading: false })).toBe("Loading…");
    expect(layerStatusText(true, undefined, { count: 0, fetchedAt: 0, loading: true })).toBe("Loading…");
    const real = { count: 1234, fetchedAt: 1_700_000_000_000, loading: false };
    expect(layerStatusText(true, false, real)).toBe("1,234");
    expect(layerStatusSrText(false, real, "1,234")).toBe("1,234 records");
  });

  it("off, error and picture states are unchanged", () => {
    expect(layerStatusText(false, true, settledFixture)).toBeNull();
    expect(layerStatusText(true, true, { ...settledFixture, error: "boom" })).toBe("Error");
    expect(layerStatusText(true, false, { count: 0, fetchedAt: 5, loading: false, picture: true })).toBe("Map");
    expect(layerStatusSrText(false, { count: 0, fetchedAt: 5, loading: false, picture: true }, "Map")).toBe("Map");
  });
});
