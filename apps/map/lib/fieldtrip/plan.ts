import { haversine } from "@/lib/globe/geo";
import type { LayerFeature, LayerId } from "@/lib/layers/types";
import type { LayerStatus } from "@/lib/store/globe";

export interface FieldOrigin {
  lon: number;
  lat: number;
}

export interface FieldStop extends FieldOrigin {
  key: string;
  layer: LayerId;
  id: string;
  name: string;
  source: string;
  observedAt: number | null;
  fetchedAt: number | null;
  feature: LayerFeature;
}

const STOP_LIMIT = 3;
const RADIUS_M = 50_000;

// Stationary public records from environmental, infrastructure and heritage datasets.
const STOP_LAYERS = new Set<LayerId>(["water", "groundwater", "earthquakes", "airports", "heritage", "dams", "plants"]);

function validPosition(lon: number, lat: number): boolean {
  return Number.isFinite(lon) && Math.abs(lon) <= 180 && Number.isFinite(lat) && Math.abs(lat) <= 90;
}

function nonblank(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function timestamp(value: number | undefined): number | null {
  return typeof value === "number" && Number.isFinite(new Date(value).getTime()) ? value : null;
}

/** Pick nearby records from the features already loaded on the map and capture their data for the trip. */
export function buildFieldTrip(
  features: LayerFeature[],
  origin: FieldOrigin,
  status: Partial<Record<LayerId, LayerStatus>>,
): FieldStop[] {
  if (!validPosition(origin.lon, origin.lat)) return [];

  const candidates: { stop: FieldStop; distance: number }[] = [];
  for (const feature of features) {
    if (!feature.properties || !feature.geometry) continue;
    const { layer, id, name, source, kind, simulated, nameNotSearchable, anchor, observedAt } = feature.properties;
    if (!STOP_LAYERS.has(layer) || simulated || nameNotSearchable || kind === "loaded-box") continue;
    if (!nonblank(id) || !nonblank(name) || !nonblank(source)) continue;

    const coordinates = feature.geometry.type === "Point" ? feature.geometry.coordinates : anchor;
    if (!Array.isArray(coordinates)) continue;
    const [lon, lat] = coordinates;
    if (!validPosition(lon, lat)) continue;

    const distance = haversine(origin.lat, origin.lon, lat, lon);
    if (!(distance <= RADIUS_M)) continue;

    const fetchedAt = status[layer]?.fetchedAt ?? 0;
    candidates.push({
      distance,
      stop: {
        key: `${layer}:${id}`,
        layer,
        id,
        name,
        lon,
        lat,
        source,
        observedAt: timestamp(observedAt),
        fetchedAt: fetchedAt > 0 ? timestamp(fetchedAt) : null,
        feature,
      },
    });
  }

  candidates.sort((a, b) => {
    if (a.distance !== b.distance) return a.distance - b.distance;
    if (a.stop.key === b.stop.key) return 0;
    return a.stop.key < b.stop.key ? -1 : 1;
  });

  const stops: FieldStop[] = [];
  const seen = new Set<string>();
  for (const { stop } of candidates) {
    if (seen.has(stop.key)) continue;
    stops.push({ ...stop, feature: structuredClone(stop.feature) });
    seen.add(stop.key);
    if (stops.length === STOP_LIMIT) break;
  }
  return stops;
}
