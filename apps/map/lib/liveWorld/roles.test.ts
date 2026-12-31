import { expect, it } from "vitest";
import { LAYERS } from "@/lib/layers";
import { LAYER_IDS } from "@/lib/layers/types";
import { ROLE_BY_LAYER, worldLayerInventory } from "./roles";

it("keeps a role and source descriptor for every registered and gated layer id", () => {
  const inventory = worldLayerInventory();
  const ids = [...LAYER_IDS, "traffic"].sort();
  expect(Object.keys(ROLE_BY_LAYER).sort()).toEqual(ids);
  expect(inventory.map(({ id }) => id).sort()).toEqual(ids);
  for (const layer of LAYERS) {
    expect(inventory.find(({ id }) => id === layer.id), layer.id).toMatchObject({
      role: ROLE_BY_LAYER[layer.id], cadenceMs: layer.updateIntervalMs, attribution: layer.attribution,
      status: layer.simulated ? "excluded" : "disabled",
      note: layer.simulated ? "Simulated fixture is excluded from public observations." : null,
    });
  }
  expect(inventory.find(({ id }) => id === "airquality")).toMatchObject({ status: "unavailable", count: null });
  expect(inventory.find(({ id }) => id === "traffic")).toMatchObject({ status: "excluded", objects: [] });
  expect(new Set(inventory.map(({ role }) => role))).toEqual(new Set(["actor", "environment", "geometry", "context", "surface", "flow"]));
});
