// @vitest-environment node
// Mesh fixture layers: synthetic, separate, and offered opt-in only, never as live.
import { describe, expect, it } from "vitest";
import { meshcoreFixtureLayer, meshtasticFixtureLayer } from "./mesh";
import { LAYER_IDS, type FetchContext } from "./types";

const ctx = { keys: {}, view: { lon: 0, lat: 0, height: 1, heading: 0, pitch: 0 }, now: 0, options: {} } as FetchContext;

describe("mesh fixture layers", () => {
  it("are offered opt-in only: registered, default off, simulated", () => {
    expect(LAYER_IDS).toContain("meshtastic");
    expect(LAYER_IDS).toContain("meshcore");
    for (const layer of [meshtasticFixtureLayer, meshcoreFixtureLayer]) {
      expect(layer.defaultEnabled).toBe(false);
      expect(layer.simulated).toBe(true);
      expect(layer.label).toContain("SIMULATED");
    }
  });

  it("every fixture feature is labelled synthetic, never live", async () => {
    for (const layer of [meshtasticFixtureLayer, meshcoreFixtureLayer]) {
      const result = await layer.fetch(ctx);
      expect(result.source).toContain("FIXTURE");
      expect(result.note).toContain("not live; opt-in fixture");
      expect(result.note).not.toContain("not offered");
      expect(result.collection.features.length).toBeGreaterThan(0);
      for (const feature of result.collection.features) {
        expect(feature.properties.simulated).toBe(true);
        expect(feature.properties.name).toContain("FIXTURE");
        expect(feature.properties.source).toContain("not live");
        expect(feature.properties.observedAt).toBeUndefined();
      }
    }
  });

  it("protocols stay separate: no shared ids, roles or layer tags", async () => {
    const mt = await meshtasticFixtureLayer.fetch(ctx);
    const mc = await meshcoreFixtureLayer.fetch(ctx);
    const mtIds = new Set(mt.collection.features.map((f) => f.properties.id));
    for (const feature of mc.collection.features) {
      expect(mtIds.has(feature.properties.id)).toBe(false);
      expect(feature.properties.layer).toBe("meshcore");
      expect(feature.properties.details?.protocol).toBe("MeshCore");
    }
    for (const feature of mt.collection.features) {
      expect(feature.properties.layer).toBe("meshtastic");
      expect(feature.properties.details?.protocol).toBe("Meshtastic");
    }
  });
});
