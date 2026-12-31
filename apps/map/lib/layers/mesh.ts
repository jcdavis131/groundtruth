// Layers: Meshtastic and MeshCore — FIXTURE ONLY, not live, opt-in default-off.
//
// Two separate LoRa mesh protocols; they do not interoperate and are
// modelled as two layers, never merged. This module exists so the layer
// shape (node id, role, position, last-heard) can be reviewed before any
// real connection exists. Every node below is synthetic: invented ids on
// a coarse grid, labelled FIXTURE in name, source and details. Both layers are
// registered default-off and badged SIMULATED in the panel; switching
// one on shows only these synthetic nodes.
//
// What a real connection would require (separate, per protocol):
// - Meshtastic: an MQTT subscription (official docs: meshtastic.org
//   MQTT module; protobuf ServiceEnvelope on msh/<region>/2/e/... or
//   JSON on .../2/json/... where the gateway publishes it), or a local
//   gateway node. Position/nodeinfo packets only; privacy review first,
//   because MQTT uplinks can broadcast node positions publicly.
// - MeshCore: a companion radio over BLE/USB-serial/TCP speaking the
//   companion protocol (official repo meshcore-dev/MeshCore; adverts
//   carry signed name/position/public key, repeaters relay, companions
//   do not), or a public map feed with its terms checked. No MQTT
//   assumption: MeshCore's native path is the companion link.

import type { Point } from "geojson";
import type { FetchResult, LayerDefinition, LayerFeature } from "./types";

interface FixtureNode {
  id: string;
  role: string;
  lon: number;
  lat: number;
}

const FIXTURE_SOURCE = "FIXTURE — synthetic nodes, not live";

function fixtureResult(
  layer: "meshtastic" | "meshcore",
  protocol: string,
  nodes: FixtureNode[],
): FetchResult {
  const features: LayerFeature<Point>[] = nodes.map((node) => ({
    type: "Feature",
    geometry: { type: "Point", coordinates: [node.lon, node.lat, 0] },
    properties: {
      id: node.id,
      layer,
      name: `FIXTURE ${node.id}`,
      kind: node.role,
      altitude: 0,
      source: FIXTURE_SOURCE,
      simulated: true,
      details: {
        protocol,
        role: node.role,
        status: "synthetic fixture — no device, no feed, not a real node",
      },
    },
  }));
  return {
    collection: { type: "FeatureCollection", features },
    source: FIXTURE_SOURCE,
    fetchedAt: 0,
    note: `${nodes.length} synthetic fixture nodes · ${protocol} · not live; opt-in fixture`,
  };
}

// Coarse invented grid; deliberately not real node locations.
const MESHTASTIC_FIXTURE: FixtureNode[] = [
  { id: "fixture-mt-01", role: "router", lon: -97.8, lat: 30.4 },
  { id: "fixture-mt-02", role: "client", lon: -97.6, lat: 30.2 },
  { id: "fixture-mt-03", role: "client", lon: -97.7, lat: 30.1 },
];

const MESHCORE_FIXTURE: FixtureNode[] = [
  { id: "fixture-mc-01", role: "repeater", lon: -97.75, lat: 30.35 },
  { id: "fixture-mc-02", role: "companion", lon: -97.65, lat: 30.25 },
  { id: "fixture-mc-03", role: "room-server", lon: -97.72, lat: 30.15 },
];

export const meshtasticFixtureLayer: LayerDefinition = {
  id: "meshtastic",
  label: "Meshtastic — SIMULATED fixture",
  description: "Synthetic Meshtastic nodes for shape review. Not live; opt-in fixture.",
  color: "#67E8F9",
  updateIntervalMs: 12 * 60 * 60 * 1000, // static fixture; never refetch-churn
  defaultEnabled: false,
  simulated: true,
  attribution: FIXTURE_SOURCE,
  fetch: async () => fixtureResult("meshtastic", "Meshtastic", MESHTASTIC_FIXTURE),
};

export const meshcoreFixtureLayer: LayerDefinition = {
  id: "meshcore",
  label: "MeshCore — SIMULATED fixture",
  description: "Synthetic MeshCore nodes for shape review. Not live; opt-in fixture.",
  color: "#F0ABFC",
  updateIntervalMs: 12 * 60 * 60 * 1000, // static fixture; never refetch-churn
  defaultEnabled: false,
  simulated: true,
  attribution: FIXTURE_SOURCE,
  fetch: async () => fixtureResult("meshcore", "MeshCore", MESHCORE_FIXTURE),
};
