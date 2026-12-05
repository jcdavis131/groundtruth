import { lineParts, pointInPolygon, polygons } from "@/lib/aoi/geometry";
import { bboxAround, DEG, haversine } from "@/lib/globe/geo";
import type { LayerFeature, ViewState } from "@/lib/layers/types";
import type { WorldBox, WorldGeometry, WorldLayerFrame, WorldObject, WorldRegion, WorldVertex } from "./contract";
import { parseSceneWindow } from "./scene";

const SEMI_MAJOR_M = 6_378_137;
const ECCENTRICITY_SQUARED = 6.69437999014e-3;
const MAX_OBJECTS = 64;
const MAX_SEGMENTS_PER_OBJECT = 12;
const MAX_SEGMENTS_PER_LAYER = 120;

export function validLonLat(lon: unknown, lat: unknown): boolean {
  return typeof lon === "number" && Number.isFinite(lon) && Math.abs(lon) <= 180 &&
    typeof lat === "number" && Number.isFinite(lat) && Math.abs(lat) <= 90;
}

export function worldBox(region: WorldRegion): WorldBox {
  return bboxAround(region.lat, region.lon, region.radiusM);
}

export function validWorldRegion(region: WorldRegion): boolean {
  if (!validLonLat(region.lon, region.lat) || !Number.isFinite(region.radiusM)) return false;
  return "window" in parseSceneWindow(new URLSearchParams({
    lon: String(region.lon), lat: String(region.lat), radius: String(region.radiusM),
  }));
}

/** A fixed, near-place query context shared by all existing view-dependent layer queries. */
export function worldQueryView(region: WorldRegion): ViewState {
  return { lon: region.lon, lat: region.lat, height: region.radiusM, heading: 0, pitch: -90, bbox: worldBox(region) };
}

function ecef(lon: number, lat: number, height: number): [number, number, number] {
  const longitude = lon * DEG;
  const latitude = lat * DEG;
  const sinLat = Math.sin(latitude);
  const radius = SEMI_MAJOR_M / Math.sqrt(1 - ECCENTRICITY_SQUARED * sinLat ** 2);
  const equatorial = (radius + height) * Math.cos(latitude);
  return [equatorial * Math.cos(longitude), equatorial * Math.sin(longitude), (radius * (1 - ECCENTRICITY_SQUARED) + height) * sinLat];
}

/** WGS84 geodetic degrees and ellipsoid metres to east, north and up from a zero-height origin. */
export function projectPoint(region: WorldRegion, lon: number, lat: number, altitudeM = 0): [number, number, number] {
  const a = ecef(region.lon, region.lat, 0);
  const b = ecef(lon, lat, altitudeM);
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
  const slon = Math.sin(region.lon * DEG), clon = Math.cos(region.lon * DEG);
  const slat = Math.sin(region.lat * DEG), clat = Math.cos(region.lat * DEG);
  return [-slon * dx + clon * dy, -slat * (clon * dx + slon * dy) + clat * dz, clat * (clon * dx + slon * dy) + slat * dz];
}

export function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function epochMs(value: unknown): number | null {
  const number = finiteNumber(value);
  return number != null && number > 0 && number <= 8.64e15 ? number : null;
}

/** A publisher label can be relayed. Endpoints and authorization-like text cannot. */
export function publicSource(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text || text.length > 200 || /[\r\n\t?=]|:\/\/|\b(?:bearer|token|secret|api[_ -]?key|password)\b|[A-Za-z0-9_-]{32,}/i.test(text)) return null;
  return text;
}

function objectKey(layer: string, rawId: string): string {
  // Treat provider record keys as opaque. The frame needs identity, not an address-shaped raw id.
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (let i = 0; i < rawId.length; i++) {
    const unit = rawId.charCodeAt(i);
    a = Math.imul(a ^ unit, 0x01000193);
    b = Math.imul(b ^ unit, 0x85ebca6b);
  }
  return `${layer}:${(a >>> 0).toString(16).padStart(8, "0")}${(b >>> 0).toString(16).padStart(8, "0")}`;
}

function vertex(region: WorldRegion, lon: number, lat: number, altitude: number | null): WorldVertex {
  return { wgs84: [lon, lat, altitude], enu: projectPoint(region, lon, lat, altitude ?? 0) };
}

type Point = [number, number];

/** Clip a publisher segment to the regional box without inventing a connected outline. */
function clipSegment(a: number[], b: number[], [west, south, east, north]: WorldBox): [Point, Point] | null {
  if (!Array.isArray(a) || !Array.isArray(b) || !validLonLat(a[0], a[1]) || !validLonLat(b[0], b[1])) return null;
  const dx = b[0] - a[0], dy = b[1] - a[1];
  if (Math.abs(dx) > 180) return null;
  let start = 0, end = 1;
  for (const [p, q] of [[-dx, a[0] - west], [dx, east - a[0]], [-dy, a[1] - south], [dy, north - a[1]]]) {
    if (p === 0) {
      if (q < 0) return null;
    } else if (p < 0) start = Math.max(start, q / p);
    else end = Math.min(end, q / p);
    if (start >= end) return null;
  }
  return [[a[0] + start * dx, a[1] + start * dy], [a[0] + end * dx, a[1] + end * dy]];
}

function simpleRing(ring: number[][]): boolean {
  if (!Array.isArray(ring) || ring.length < 4) return false;
  return ring.every((position, i) => Array.isArray(position) && validLonLat(position[0], position[1]) &&
    Math.abs(position[0] - ring[(i + 1) % ring.length]?.[0]) <= 180);
}

function regionalGeometry(feature: LayerFeature, region: WorldRegion, box: WorldBox) {
  const g = feature.geometry;
  if (!g || !("coordinates" in g) || !Array.isArray(g.coordinates)) return null;
  const rawAltitude = finiteNumber(feature.properties.altitude);
  const altitude = rawAltitude != null && Math.abs(rawAltitude) <= 100_000_000 ? rawAltitude : null;
  if (g.type === "Point") {
    const [lon, lat] = g.coordinates;
    if (!validLonLat(lon, lat)) return null;
    const distance = haversine(region.lat, region.lon, lat, lon);
    if (!(distance <= region.radiusM)) return null;
    const geometry: WorldGeometry = { kind: "point", point: vertex(region, lon, lat, altitude) };
    return { geometry, distance };
  }

  const areas = polygons(g);
  const inside = areas.length
    ? areas.some((area) => Array.isArray(area) && area.every(simpleRing) && pointInPolygon(region.lon, region.lat, area))
    : null;
  const lines = areas.length ? areas.flat() : lineParts(g);
  const fragments: [WorldVertex, WorldVertex][] = [];
  let distance = inside ? 0 : Infinity;
  let truncated = false;
  outer: for (const line of lines) {
    if (!Array.isArray(line)) continue;
    for (let i = 1; i < line.length; i++) {
      const segment = clipSegment(line[i - 1], line[i], box);
      if (!segment) continue;
      if (fragments.length === MAX_SEGMENTS_PER_OBJECT) {
        truncated = true;
        break outer;
      }
      const [a, b] = segment;
      distance = Math.min(distance, haversine(region.lat, region.lon, a[1], a[0]), haversine(region.lat, region.lon, b[1], b[0]));
      fragments.push([vertex(region, a[0], a[1], altitude), vertex(region, b[0], b[1], altitude)]);
    }
  }
  if (!fragments.length && !inside) return null;
  const geometry: WorldGeometry = { kind: areas.length ? "boundary" : "line", fragments, containsOrigin: inside, truncated };
  return { geometry, distance };
}

const rank = (a: { object: WorldObject; distance: number }, b: { object: WorldObject; distance: number }) =>
  a.distance - b.distance || (a.object.id === b.object.id ? 0 : a.object.id < b.object.id ? -1 : 1);

/** Caps are applied to both new answers and objects held across incomplete answers. */
export function limitWorldObjects(objects: WorldObject[]): WorldObject[] {
  let segmentsLeft = MAX_SEGMENTS_PER_LAYER;
  return objects.slice(0, MAX_OBJECTS).map((object) => {
    const geometry = object.geometry;
    if (geometry.kind === "point") return object;
    const keep = Math.min(segmentsLeft, geometry.fragments.length);
    segmentsLeft -= keep;
    return keep === geometry.fragments.length ? object : {
      ...object, geometry: { ...geometry, fragments: geometry.fragments.slice(0, keep), truncated: true },
    };
  });
}

export function projectWorldObjects(
  region: WorldRegion,
  layer: Pick<WorldLayerFrame, "id" | "role" | "attribution">,
  features: readonly LayerFeature[],
  source: string,
  fetchedAt: number,
) {
  // Parcel responses may supply anonymous lot outlines, but the click-only dossier is never
  // part of this exchange. Drop parcel points and the existing label-only records entirely.
  const box = worldBox(region);
  const nearest = new Map<string, { object: WorldObject; distance: number }>();
  let truncated = false;
  for (const feature of features) {
    const p = feature.properties;
    if (!p || p.layer !== layer.id || p.simulated || p.nameNotSearchable || p.kind === "loaded-box" ||
        typeof p.id !== "string" || !p.id.trim() || p.id.length > 256) continue;
    if (layer.id === "parcels" && feature.geometry?.type !== "Polygon" && feature.geometry?.type !== "MultiPolygon") continue;
    const result = regionalGeometry(feature, region, box);
    if (!result) continue;
    const id = objectKey(layer.id, p.id);
    const heading = finiteNumber(p.heading);
    const speed = finiteNumber(p.speed);
    const object: WorldObject = {
      id, layer: layer.id, role: layer.role, geometry: result.geometry, source: publicSource(p.source) ?? source,
      fetchedAt, observedAt: epochMs(p.observedAt), stale: false,
      headingDeg: heading != null && heading >= 0 && heading < 360 ? heading : null,
      speedMps: speed != null && speed >= 0 ? speed : null,
    };
    const previous = nearest.get(id);
    if (!previous || (object.observedAt ?? 0) >= (previous.object.observedAt ?? 0)) nearest.set(id, { object, distance: result.distance });
    if (nearest.size > MAX_OBJECTS * 2) {
      truncated = true;
      const keep = [...nearest.values()].sort(rank).slice(0, MAX_OBJECTS);
      nearest.clear();
      for (const item of keep) nearest.set(item.object.id, item);
    }
  }
  const objects = limitWorldObjects([...nearest.values()].sort(rank).map(({ object }) => object));
  return {
    objects,
    truncated: truncated || nearest.size > MAX_OBJECTS || objects.some(({ geometry }) => geometry.kind !== "point" && geometry.truncated),
  };
}
