import { LAYERS } from "@/lib/layers";
import { AIRNOW_OFF_MESSAGE } from "@/lib/air/airnow";
import type { LayerId } from "@/lib/layers/types";
import type { WorldLayerFrame, WorldLayerRole } from "./contract";

/** Every registered id and the two deliberately gated/unlisted ids. */
export const ROLE_BY_LAYER = {
  aircraft: "actor",
  ships: "actor",
  satellites: "actor",
  iss: "actor",
  earthquakes: "environment",
  cameras: "context",
  traffic: "actor",
  launches: "context",
  water: "environment",
  groundwater: "environment",
  turbidity: "environment",
  trade: "context",
  commerce: "context",
  realestate: "context",
  companies: "context",
  banks: "context",
  spending: "context",
  occupations: "context",
  gasprices: "context",
  gasforecast: "context",
  ercotprices: "context",
  uselectricity: "context",
  globalgeneration: "context",
  datacenters: "geometry",
  weather: "environment",
  wildfire: "environment",
  fires: "environment",
  hazards: "environment",
  flood: "geometry",
  wetlands: "geometry",
  publiclands: "geometry",
  historic: "geometry",
  heritage: "geometry",
  crithab: "surface",
  wayback: "surface",
  topo: "surface",
  hydro: "surface",
  naip: "surface",
  impaired: "environment",
  pfas: "environment",
  ust: "environment",
  riskindex: "context",
  health: "context",
  schools: "context",
  hospitals: "context",
  vulnerability: "context",
  broadband: "context",
  wildfirerisk: "context",
  tribal: "geometry",
  housing: "context",
  relief: "surface",
  slope: "surface",
  contours: "surface",
  soils: "surface",
  firehazard: "surface",
  landslidesusc: "surface",
  landcover: "surface",
  sealevel: "surface",
  transmission: "geometry",
  pipelines: "geometry",
  plants: "geometry",
  rail: "geometry",
  airports: "geometry",
  dams: "geometry",
  faults: "geometry",
  landslides: "environment",
  geology: "surface",
  plss: "geometry",
  airquality: "environment",
  events: "context",
  parcels: "geometry",
  zoning: "geometry",
  permits: "context",
  licences: "context",
  envpermits: "context",
  contaminants: "environment",
  sports: "context",
  constructs: "geometry",
  field: "context",
  alerts: "environment",
  employers: "context",
  wikipedia: "context",
  wikiday: "context",
  windflow: "flow",
  oceanflow: "flow",
  meshtastic: "actor",
  meshcore: "actor",
} as const satisfies Record<LayerId, WorldLayerRole>;

type InventoryEntry = Pick<WorldLayerFrame, "id" | "label" | "role" | "status" | "attribution" | "estimate" | "cadenceMs" | "note">;

const inventory: InventoryEntry[] = LAYERS.map((layer) => ({
  id: layer.id, label: layer.label, role: ROLE_BY_LAYER[layer.id],
  status: layer.simulated ? "excluded" : "disabled",
  attribution: layer.attribution, estimate: layer.estimate ?? null, cadenceMs: layer.updateIntervalMs,
  note: layer.simulated ? "Simulated fixture is excluded from public observations." : null,
}));

if (!inventory.some((layer) => layer.id === "airquality")) {
  inventory.push({
    id: "airquality", label: "Air quality", role: ROLE_BY_LAYER.airquality, status: "unavailable",
    attribution: "AirNow", estimate: null, cadenceMs: null, note: AIRNOW_OFF_MESSAGE,
  });
}

inventory.push({
  id: "traffic", label: "Traffic simulation", role: ROLE_BY_LAYER.traffic, status: "excluded",
  attribution: "Arxiviq simulation", estimate: null, cadenceMs: null, note: "Simulated traffic is excluded from public observations.",
});

export function worldLayerInventory(): WorldLayerFrame[] {
  return inventory.map((layer) => ({
    ...layer,
    source: null, fetchedAt: null, coverage: { kind: "unknown", complete: false },
    count: null, objects: [], objectsTruncated: false, surface: null, flow: null, stale: false,
  }));
}
