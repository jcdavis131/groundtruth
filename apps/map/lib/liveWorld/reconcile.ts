import { aircraftCoverage, coversRing } from "@/lib/aoi/coverage";
import { ringBox, type Ring } from "@/lib/aoi/geometry";
import { clampLon, haversine, NM_M } from "@/lib/globe/geo";
import type { FetchResult, LayerId, ViewState } from "@/lib/layers/types";
import type { WorldBox, WorldCoverage, WorldFlow, WorldLayerFrame, WorldLayerStatus, WorldObject, WorldRegion, WorldSurface, WorldWeather } from "./contract";
import { epochMs, finiteNumber, limitWorldObjects, projectWorldObjects, publicSource, validLonLat, worldBox, worldQueryView } from "./project";

export interface LayerPublication {
  id: LayerId;
  generation: number;
  enabled: boolean;
  historical: boolean;
  placeholder: boolean;
  loading: boolean;
  error: boolean;
  tileError?: boolean;
  viewKey: string;
  result: FetchResult | undefined;
}

const UNKNOWN_COVERAGE: WorldCoverage = { kind: "unknown", complete: false };
const WEATHER_MAX_DISTANCE_M = 150_000;
const WEATHER_MAX_AGE_MS = 45 * 60_000;
const FLOW_STALE_MS = 28 * 3_600_000;
const WEATHER_KINDS = new Set(["clear", "partly-cloudy", "overcast", "fog", "drizzle", "rain", "snow", "showers", "snow-showers", "storm"]);

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

function box(value: unknown): WorldBox | null {
  if (!Array.isArray(value) || value.length !== 4) return null;
  const [w, s, e, n] = value;
  return validLonLat(w, s) && validLonLat(e, n) && w < e && s < n ? [w, s, e, n] : null;
}

function ring([w, s, e, n]: WorldBox): Ring {
  return [[w, s], [e, s], [e, n], [w, n]];
}

/** A matching coarse key does not establish that an old answer was requested for this pinned view. */
function isScoped(result: FetchResult, key: string, region: WorldRegion): boolean {
  if (result.viewKey !== key) return false;
  if (key === "static") return true;
  const valid = worldQueryView(region);
  const view: ViewState | undefined = result.fetchView;
  return view?.lon === valid.lon && view.lat === valid.lat && view.height === valid.height &&
    view.bbox?.every((item, index) => item === valid.bbox?.[index]) === true && view.bbox?.length === 4;
}

function isLimited(value: Record<string, unknown>): boolean {
  return value.truncated === true || value.exceededTransferLimit === true || value.partial === true ||
    value.coarsenedForSize === true || (finiteNumber(value.floorMw) ?? 0) > 0 ||
    [value.missing, value.failed, value.uncovered].some((items) => Array.isArray(items) && items.length > 0);
}

function responseCoverage(layer: WorldLayerFrame, data: FetchResult, region: WorldRegion) {
  const loaded = data.collection.features.find((f) => f.properties?.kind === "loaded-box" && f.properties.layer === layer.id);
  const loadedBox = loaded?.geometry?.type === "Polygon" ? box(ringBox(loaded.geometry.coordinates[0] ?? [])) : null;
  const reported = loadedBox ?? box(data.meta?.bbox);
  const regionBox = worldBox(region);
  const publisherNote = data.note ?? "";
  const limited = data.settling === true || isLimited(record(data.meta)) || isLimited(record(loaded?.properties.extra)) ||
    (layer.id === "ships" && !/\bAISStream\b/.test(data.source)) ||
    ((layer.id === "aircraft" || layer.id === "water") && !loadedBox) ||
    /\b(?:record limit|page limit|truncat\w*|did not answer|no keyless|incomplete|still filling|cut at|missing:|unreachable|connecting|largest \d+ shown|showing the first|edge units may be missing|outside coverage)\b/i.test(publisherNote) ||
    /(?:^| · )(?:USGS|NWPS|TWDB|USDM|AISStream): /i.test(publisherNote);

  // A box documents scope only. Absence implies removal for feeds whose published
  // snapshots and scope provide positive evidence, and only for the same source mix.
  let coverage: WorldCoverage = UNKNOWN_COVERAGE;
  if (layer.id === "earthquakes" && /^USGS\b/i.test(data.source)) coverage = { kind: "world", complete: !limited };
  if (reported) coverage = { kind: "box", bbox: reported, complete: !limited };
  // Aircraft attaches its own loaded box only if the source actually supplied
  // state vectors. The box is authoritative; the known point-query circle is too.
  if (layer.id === "aircraft" && loadedBox) {
    const actual = aircraftCoverage(data.source, data.fetchView);
    if (actual.kind === "circle") coverage = { kind: "circle", lon: actual.lon, lat: actual.lat, radiusM: actual.distNm * NM_M, complete: !limited };
  }

  let coversRegion = false;
  let overlapsRegion = true;
  if (coverage.kind === "world") coversRegion = true;
  if (coverage.kind === "box") {
    const [w, s, e, n] = coverage.bbox;
    coversRegion = coversRing({ kind: "box", bbox: coverage.bbox }, ring(regionBox));
    overlapsRegion = w <= regionBox[2] && s <= regionBox[3] && e >= regionBox[0] && n >= regionBox[1];
  }
  if (coverage.kind === "circle") {
    coversRegion = coversRing({ kind: "circle", lat: coverage.lat, lon: coverage.lon, distNm: coverage.radiusM / NM_M }, ring(regionBox));
    overlapsRegion = haversine(region.lat, region.lon, coverage.lat, coverage.lon) <= coverage.radiusM + Math.SQRT2 * region.radiusM;
  }
  return { coverage, coversRegion, overlapsRegion, partial: limited || (coverage.kind !== "unknown" && !coversRegion) };
}

function surfaceFor(layer: WorldLayerFrame, data: FetchResult, source: string, tileError: boolean): WorldSurface | null {
  if (layer.role !== "surface" && layer.id !== "flood" && data.meta?.picture !== true) return null;
  const meta = record(data.meta);
  const releaseDate = typeof meta.waybackDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(meta.waybackDate) ? meta.waybackDate : null;
  const center = meta.topoPresent ?? meta.naipPresent;
  return {
    kind: "raster", source, attribution: layer.attribution, releaseDate,
    editionYear: finiteNumber(meta.topoYear ?? meta.naipYear),
    scenarioFeet: finiteNumber(meta.seaLevelFt),
    availableAtCenter: typeof center === "boolean" ? center : null,
    tileHealth: tileError ? "error" : "unknown",
  };
}

function flowFor(layer: WorldLayerFrame, data: FetchResult, region: WorldRegion, source: string): WorldFlow | null {
  if (layer.role !== "flow") return null;
  const flow = record(data.meta?.grid);
  const grid = record(flow.grid);
  const lat0 = finiteNumber(grid.lat0), lon0 = finiteNumber(grid.lon0);
  const dlat = finiteNumber(grid.dlat), dlon = finiteNumber(grid.dlon);
  const nlat = finiteNumber(grid.nlat), nlon = finiteNumber(grid.nlon);
  if (lat0 == null || lon0 == null || dlat == null || dlon == null || nlat == null || nlon == null ||
      !validLonLat(lon0, lat0) || dlat <= 0 || dlon <= 0 || !Number.isInteger(nlat) || !Number.isInteger(nlon) ||
      nlat < 1 || nlon < 1 || nlat * nlon > 100_000 ||
      !Array.isArray(flow.u) || !Array.isArray(flow.v) || flow.u.length !== nlat * nlon || flow.v.length !== nlat * nlon) return null;
  const lonIndex = Math.round(((region.lon - lon0 + 360) % 360) / dlon) % nlon;
  const latIndex = Math.max(0, Math.min(nlat - 1, Math.round((region.lat - lat0) / dlat)));
  const cells: WorldFlow["cells"] = [];
  const xValues = new Set([-1, 0, 1].map((offset) => (lonIndex + offset + nlon) % nlon));
  for (let y = Math.max(0, latIndex - 1); y <= Math.min(nlat - 1, latIndex + 1); y++) {
    for (const x of xValues) {
      const i = y * nlon + x;
      const lon = clampLon(lon0 + x * dlon);
      const lat = lat0 + y * dlat;
      if (!validLonLat(lon, lat)) continue;
      cells.push({
        lon, lat, eastMps: finiteNumber(flow.u[i]), northMps: finiteNumber(flow.v[i]),
        seaSurfaceC: Array.isArray(flow.sst) ? finiteNumber(flow.sst[i]) : null,
      });
    }
  }
  return {
    source: publicSource(flow.source) ?? source,
    observedAt: typeof flow.asof === "string" ? epochMs(Date.parse(flow.asof)) : null,
    grid: { lat0, lon0, dlat, dlon, nlat, nlon },
    cells,
  };
}

function currentWeather(data: FetchResult, region: WorldRegion, fetchedAt: number, now: number): WorldWeather | null {
  let closest: WorldWeather | null = null;
  for (const feature of data.collection.features) {
    const p = feature.properties;
    if (feature.geometry?.type !== "Point" || !Array.isArray(feature.geometry.coordinates) || !p || p.layer !== "weather" || p.simulated) continue;
    const [lon, lat] = feature.geometry.coordinates;
    const observedAt = epochMs(p.observedAt);
    const source = publicSource(p.source) ?? publicSource(data.source);
    if (!validLonLat(lon, lat) || observedAt == null || observedAt > now + 300_000 || now - observedAt > WEATHER_MAX_AGE_MS || !source) continue;
    const distanceM = haversine(region.lat, region.lon, lat, lon);
    if (!(distanceM <= WEATHER_MAX_DISTANCE_M) || (closest && closest.distanceM <= distanceM)) continue;
    const weather = record(p.extra);
    const kind = p.kind && WEATHER_KINDS.has(p.kind) ? p.kind : "unknown";
    const wind = finiteNumber(p.speed ?? weather.windMs);
    const direction = finiteNumber(p.heading ?? weather.windDirTo);
    const temperatureC = finiteNumber(weather.tempC);
    const windSpeedMps = wind != null && wind >= 0 ? wind : null;
    if (kind === "unknown" && windSpeedMps == null && temperatureC == null) continue;
    closest = {
      kind, lon, lat, distanceM, source, fetchedAt, observedAt, temperatureC, windSpeedMps,
      windToDeg: direction != null && direction >= 0 && direction < 360 ? direction : null,
    };
  }
  return closest;
}

export function weatherUsable(weather: WorldWeather, now: number, cadenceMs: number): boolean {
  return now - weather.observedAt <= WEATHER_MAX_AGE_MS && now - weather.fetchedAt <= cadenceMs * 2;
}

function held(layer: WorldLayerFrame, status: WorldLayerStatus, note: string): WorldLayerFrame {
  return {
    ...layer, status, note, stale: layer.fetchedAt != null, coverage: { ...layer.coverage, complete: false },
    objects: layer.objects.map((object) => object.stale ? object : { ...object, stale: true }),
  };
}

function cleared(layer: WorldLayerFrame, status: WorldLayerStatus, note: string | null): WorldLayerFrame {
  return {
    ...layer, status, note, stale: false, source: null, fetchedAt: null, count: null, coverage: UNKNOWN_COVERAGE,
    objects: [], objectsTruncated: false, surface: null, flow: null,
  };
}

function retainMissing(current: WorldObject[], previous: WorldObject[]): WorldObject[] {
  const freshIds = new Set(current.map((object) => object.id));
  const missing = previous.filter((object) => !freshIds.has(object.id));
  // The limit is applied after this merge. Held observations can use capacity left by the current answer.
  return [...current, ...missing.map((object) => object.stale ? object : { ...object, stale: true })];
}

export function reconcileWorldLayer(previous: WorldLayerFrame, pub: LayerPublication, region: WorldRegion, now: number): { layer: WorldLayerFrame; weather: WorldWeather | null } {
  const finish = (layer: WorldLayerFrame, weather: WorldWeather | null = null) => ({ layer, weather });
  if (previous.status === "excluded" || !previous.cadenceMs) return finish(previous);
  if (!pub.enabled) return finish(cleared(previous, "disabled", null));
  if (pub.historical) return finish(cleared(previous, "historical", "Historical playback is separate from live world observations."));
  if (pub.error) return finish(held(previous, "error", "The live layer request failed. Held objects retain their original source times."));
  if (!pub.result) return finish(held(previous, "loading", "Waiting for a scoped answer from the existing layer."));
  if (pub.placeholder || !isScoped(pub.result, pub.viewKey, region)) {
    return finish(held(previous, "stale", "Waiting for a response for this world region."));
  }

  const data = pub.result;
  const fetchedAt = epochMs(data.fetchedAt);
  if (fetchedAt == null) return finish(held(previous, "error", "The layer answer did not include a valid fetch timestamp."));
  if (previous.fetchedAt != null && fetchedAt < previous.fetchedAt) return finish(previous);
  const source = publicSource(data.source) ?? publicSource(previous.attribution) ?? previous.label;
  const { coverage, coversRegion, overlapsRegion, partial } = responseCoverage(previous, data, region);
  if (!overlapsRegion) return finish(held(previous, "partial", "The publisher's loaded area is outside the world region."));
  const surface = surfaceFor(previous, data, source, pub.tileError === true);
  const flow = flowFor(previous, data, region, source);
  const countValue = finiteNumber(data.meta?.count);
  const recordCount = countValue != null && Number.isInteger(countValue) && countValue >= 0
    ? countValue : data.collection.features.filter((f) => f.properties && f.properties.kind !== "loaded-box" && !f.properties.simulated).length;
  const count = surface && recordCount === 0 && (previous.role === "surface" || data.meta?.picture === true) ? null : recordCount;
  if (pub.tileError) {
    return finish({ ...held(previous, "error", "The raster renderer reports tile errors."), fetchedAt, source, surface });
  }
  const providerNote = data.note ?? "";
  const gated = !count && (/^descend below |^click the ground for the parcel|^no (?:keyless|NAIP|Topographic)|^esri's wayback index listed no|^none$/i.test(providerNote) || data.source === "none");
  if (gated) return finish({ ...held(previous, "unavailable", "The layer reported no coverage or is gated at this place or scale."), fetchedAt, source, surface, count: null });
  if (previous.role === "flow" && !flow) return finish({ ...held(previous, "error", "The published flow bundle was missing or invalid."), fetchedAt, source });
  const stale = now - fetchedAt > Math.max(60_000, previous.cadenceMs * 2) ||
    (flow != null && (flow.observedAt == null || now - flow.observedAt > FLOW_STALE_MS)) ||
    /\bSTALE\s*[—-]/.test(providerNote);
  if (stale && previous.fetchedAt != null) return finish(held(previous, "stale", "The publisher answer is older than its update window."));

  // Constructs places its HUD nodes in a fabricated floating spiral. The bounded
  // world records the layer's status without treating display positions as geography.
  const projected = previous.id === "constructs" ? { objects: [], truncated: false }
    : projectWorldObjects(region, previous, data.collection.features, source, fetchedAt);
  const replace = coverage.complete && coversRegion && !partial && !stale &&
    (previous.source == null || previous.source === source);
  const candidates = replace ? projected.objects : retainMissing(projected.objects, previous.objects);
  const reconciled = limitWorldObjects(candidates);
  const objectsTruncated = projected.truncated || candidates.length !== reconciled.length ||
    reconciled.some(({ geometry }) => geometry.kind !== "point" && geometry.truncated);
  const status = stale ? "stale" : partial ? "partial" : count || surface || flow ? "loaded" : "empty";
  const note = stale ? "The publisher answer is older than its update window."
    : partial ? "The publisher answer is partial. Omitted records do not establish removals."
    : previous.id === "constructs" ? "The layer's floating display nodes are excluded from geographic objects."
    : status === "empty" && !coverage.complete ? "No rows in this answer. Geographic completeness is unknown."
    : pub.loading ? "The existing layer is refreshing."
    : null;
  return finish({
    ...previous, count, source, fetchedAt, surface, flow, status, note, stale, objectsTruncated,
    coverage: stale ? { ...coverage, complete: false } : coverage,
    objects: stale ? reconciled.map((object) => ({ ...object, stale: true })) : reconciled,
  }, previous.id === "weather" && !stale ? currentWeather(data, region, fetchedAt, now) : null);
}
