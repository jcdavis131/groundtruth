import { fromArrayBuffer, type GeoTIFFImage } from "geotiff";
import { source } from "@/lib/provenance/sources";
import type { Enveloped, Provenance } from "@/lib/provenance/types";
import { polite, retryAfterMs, UpstreamError } from "@/lib/server/upstream";
import { USER_AGENT } from "@/lib/server/ua";
import type { SceneTerrain, SceneWindow, TerrainGeoid, TerrainGrid } from "./scene";
import {
  CONUS_TERRAIN_BOUNDS, GEOID_ERROR_LIMIT_M, GEOID_OFFSET_LIMIT_M, TERRAIN_ELEVATION_LIMIT_M, TERRAIN_GRID_LIMIT, TERRAIN_SOURCE,
  terrainCoversWindow, unavailableTerrain,
} from "./terrain";

const EXPORT_URL = "https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage";
const GEOID_URL = "https://geodesy.noaa.gov/api/geoid/ght";
const GEOID_SOURCE = source("noaa-geoid18");
const F32_MIN = -3.4028234663852886e38;
const MAX_METADATA_BYTES = 16 * 1024;
const SOURCE_DEADLINE_MS = 24_000;
export const TERRAIN_TTL_MS = 60 * 60_000;
export const TERRAIN_LIMITS = { tiffBytes: 1024 * 1024, geoidBytes: 16 * 1024, pending: 8, cached: 16 } as const;
const FIRST_RETRY_MS = 30_000;
const MAX_RETRY_MS = 5 * 60_000;
const STALE_TTL_MS = 2 * TERRAIN_TTL_MS;

const NOTES = [
  "USGS 3DEP bare-earth elevations in NAVD88 metres. Grid spacing describes output sampling. Source resolution varies and individual survey dates are unavailable.",
  "Ellipsoid heights use NAVD88 elevation plus a GEOID18 offset interpolated from four NOAA corner samples. GEOID18 uses NAD83, so WGS84 placement is approximate.",
  "Bare-earth terrain does not supply bridge deck, tunnel, vegetation, building, water level or underwater elevations.",
];
const PARTIAL_NOTE = "Some grid samples are missing. Terrain is absent in those parts of the scene.";

class TerrainSourceError extends Error {}

const invalidRaster = () => new TerrainSourceError("USGS did not provide a usable WGS84 Float32 elevation grid for this scene.");
const invalidGeoid = () => new TerrainSourceError("NOAA did not provide a usable GEOID18 offset for every grid corner.");
const timedOut = () => new TerrainSourceError("Terrain publishers did not respond within the terrain request deadline.");

/** A pixel of padding beyond each scene edge, before the half-pixel correction. */
function expandedBounds([west, south, east, north]: SceneWindow["bbox"]): SceneWindow["bbox"] {
  const dx = (east - west) / TERRAIN_GRID_LIMIT;
  const dy = (north - south) / TERRAIN_GRID_LIMIT;
  return [west - dx, south - dy, east + dx, north + dy];
}

function isConus([west, south, east, north]: SceneWindow["bbox"]): boolean {
  const [minLon, minLat, maxLon, maxLat] = CONUS_TERRAIN_BOUNDS;
  return west >= minLon && south >= minLat && east <= maxLon && north <= maxLat;
}

export async function readTerrainBody(response: Response, maxBytes: number, signal: AbortSignal): Promise<ArrayBuffer> {
  if (!response.body) throw new TerrainSourceError("A terrain publisher returned an empty response.");
  const reader = response.body.getReader();
  const tooLarge = () => new TerrainSourceError("A terrain publisher response exceeded its size limit.");
  try {
    if (Number(response.headers.get("content-length")) > maxBytes) throw tooLarge();
    return await beforeAbort(signal, async () => {
      const buffer = new Uint8Array(maxBytes);
      let bytes = 0;
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) return buffer.buffer.slice(0, bytes);
        if (bytes + chunk.value.byteLength > maxBytes) throw tooLarge();
        buffer.set(chunk.value, bytes);
        bytes += chunk.value.byteLength;
      }
    });
  } finally {
    void reader.cancel().catch(() => {});
  }
}

async function beforeAbort<T>(signal: AbortSignal, read: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  let onAbort: () => void = () => {};
  const deadline = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([read(), deadline]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

// GeoTIFF allocates arrays from TIFF directory tags before a caller can check
// image dimensions. Restrict the classic TIFF directory and its metadata
// references to small, in-file ranges before giving it the bytes.
function validateTiffDirectory(bytes: ArrayBuffer): number {
  if (bytes.byteLength < 14 || bytes.byteLength > TERRAIN_LIMITS.tiffBytes) throw invalidRaster();
  const file = new DataView(bytes);
  const byteOrder = file.getUint16(0);
  if (byteOrder !== 0x4949 && byteOrder !== 0x4d4d) throw invalidRaster();
  const little = byteOrder === 0x4949;
  if (file.getUint16(2, little) !== 42) throw invalidRaster();
  const offset = file.getUint32(4, little);
  if (offset < 8 || offset + 6 > bytes.byteLength) throw invalidRaster();
  const count = file.getUint16(offset, little);
  const end = offset + 2 + 12 * count + 4;
  if (count < 1 || count > 128 || end > bytes.byteLength || file.getUint32(end - 4, little) !== 0) throw invalidRaster();
  const tags = new Set<number>();
  const typeSizes = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4];
  let metadataBytes = 0;
  let lastMetadataByte = end;
  for (let at = offset + 2; at < end - 4; at += 12) {
    const tag = file.getUint16(at, little);
    const size = typeSizes[file.getUint16(at + 2, little)];
    const length = file.getUint32(at + 4, little) * size;
    // Some encoders include an empty ExtraSamples tag for a single band.
    if (tags.has(tag) || !size || (length === 0 && tag !== 338)) throw invalidRaster();
    tags.add(tag);
    if (length <= 4) continue;
    const start = file.getUint32(at + 8, little);
    const fieldEnd = start + length;
    metadataBytes += length;
    if (start < 8 || fieldEnd > bytes.byteLength || metadataBytes > MAX_METADATA_BYTES) throw invalidRaster();
    lastMetadataByte = Math.max(lastMetadataByte, fieldEnd);
  }
  return lastMetadataByte;
}

async function validateRasterBlocks(image: GeoTIFFImage, bytes: number, metadataEnd: number): Promise<void> {
  const tags = image.getFileDirectory();
  const stripped = tags.hasTag("StripOffsets");
  if (stripped && tags.hasTag("TileOffsets")) throw invalidRaster();
  const tileWidth = image.getTileWidth();
  const tileHeight = image.getTileHeight();
  if (!Number.isInteger(tileWidth) || !Number.isInteger(tileHeight)
      || tileWidth < 1 || tileHeight < 1 || tileWidth > 256 || tileHeight > 256) throw invalidRaster();
  const widthInTiles = Math.ceil(image.getWidth() / tileWidth);
  const blockCount = widthInTiles * Math.ceil(image.getHeight() / tileHeight);
  const offsets = await tags.loadValue(stripped ? "StripOffsets" : "TileOffsets");
  const counts = await tags.loadValue(stripped ? "StripByteCounts" : "TileByteCounts");
  if (!offsets || !counts || offsets.length !== blockCount || counts.length !== blockCount) throw invalidRaster();
  const ranges: [number, number][] = [];
  for (let i = 0; i < blockCount; i++) {
    const start = Number(offsets[i]);
    const count = Number(counts[i]);
    const row = Math.floor(i / widthInTiles);
    const expected = 4 * tileWidth * image.getBlockHeight(row);
    if (!Number.isInteger(start) || start < metadataEnd || count !== expected || start + count > bytes) throw invalidRaster();
    ranges.push([start, start + count]);
  }
  ranges.sort(([start], [other]) => start - other);
  if (ranges.some(([start], i) => i > 0 && start < ranges[i - 1][1])) throw invalidRaster();
}

function sampleBounds(image: GeoTIFFImage, window: SceneWindow): TerrainGrid["bbox"] {
  const tags = image.getFileDirectory();
  const geokeys = image.getGeoKeys();
  const rasterType = geokeys?.GTRasterTypeGeoKey;
  if (geokeys?.GTModelTypeGeoKey !== 2 || geokeys?.GeographicTypeGeoKey !== 4326
      || (geokeys.GeogAngularUnitsGeoKey !== undefined && geokeys.GeogAngularUnitsGeoKey !== 9102)
      || (geokeys.VerticalUnitsGeoKey !== undefined && geokeys.VerticalUnitsGeoKey !== 9001)
      || (geokeys.VerticalCSTypeGeoKey !== undefined && geokeys.VerticalCSTypeGeoKey !== 5703)
      || (geokeys.VerticalDatumGeoKey !== undefined && geokeys.VerticalDatumGeoKey !== 5103)
      || (rasterType !== 1 && rasterType !== 2) || tags.hasTag("ModelTransformation")) throw invalidRaster();

  const ties = tags.getValue("ModelTiepoint");
  const scale = tags.getValue("ModelPixelScale");
  if (ties?.length !== 6 || scale?.length !== 3 || !ties.every(Number.isFinite) || !scale.every(Number.isFinite)
      || scale[0] <= 0 || scale[1] <= 0) throw invalidRaster();
  const shift = rasterType === 1 ? 0.5 : 0;
  const west = ties[3] + (shift - ties[0]) * scale[0];
  const north = ties[4] - (shift - ties[1]) * scale[1];
  const bbox: TerrainGrid["bbox"] = [
    west, north - (image.getHeight() - 1) * scale[1], west + (image.getWidth() - 1) * scale[0], north,
  ];
  if (!isConus(bbox) || !terrainCoversWindow(bbox, window)) throw invalidRaster();
  return bbox;
}

export async function decodeTerrainGrid(bytes: ArrayBuffer, window: SceneWindow, signal?: AbortSignal): Promise<TerrainGrid> {
  try {
    const metadataEnd = validateTiffDirectory(bytes);
    const image = await (await fromArrayBuffer(bytes, signal)).getImage();
    const width = image.getWidth();
    const height = image.getHeight();
    const tags = image.getFileDirectory();
    const bits = await tags.loadValue("BitsPerSample");
    const format = await tags.loadValue("SampleFormat");
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 2 || height < 2
        || width > TERRAIN_GRID_LIMIT || height > TERRAIN_GRID_LIMIT || image.getSamplesPerPixel() !== 1
        || bits?.length !== 1 || bits[0] !== 32 || format?.length !== 1 || format[0] !== 3
        || (await tags.loadValue("Compression") ?? 1) !== 1 || (await tags.loadValue("Predictor") ?? 1) !== 1
        || (await tags.loadValue("Orientation") ?? 1) !== 1 || (await tags.loadValue("PhotometricInterpretation") ?? 1) !== 1) {
      throw invalidRaster();
    }
    const bbox = sampleBounds(image, window);
    await validateRasterBlocks(image, bytes.byteLength, metadataEnd);
    const rawNoData = (await tags.loadValue("GDAL_NODATA"))?.replace(/\0+$/, "").trim();
    if (rawNoData !== undefined && !/^(?:nan|[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)$/i.test(rawNoData)) throw invalidRaster();
    const noData = rawNoData === undefined ? F32_MIN : Math.fround(Number(rawNoData));
    const values = await image.readRasters({ samples: [0], interleave: true, signal });
    if (!(values instanceof Float32Array) || values.length !== width * height) throw invalidRaster();
    const elevationsM = Array.from(values, (value) => {
      if (Number.isNaN(value) || value === noData || value === F32_MIN) return null;
      if (!Number.isFinite(value) || Math.abs(value) > TERRAIN_ELEVATION_LIMIT_M) throw invalidRaster();
      return value;
    });
    if (elevationsM.every((value) => value === null)) {
      throw new TerrainSourceError("USGS did not return bare-earth elevation samples for this scene.");
    }
    return { width, height, bbox, elevationsM };
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof TerrainSourceError) throw error;
    throw invalidRaster();
  }
}

export function parseGeoidCorner(raw: unknown, lon: number, lat: number): { offsetM: number; errorM: number } {
  if (!raw || typeof raw !== "object") throw invalidGeoid();
  const body = raw as Record<string, unknown>;
  const { geoidModel, units, lon: actualLon, lat: actualLat, geoidHeight, error } = body;
  if (geoidModel !== "GEOID18" || units !== "m"
      || typeof actualLon !== "number" || !Number.isFinite(actualLon) || Math.abs(actualLon - lon) > 1e-7
      || typeof actualLat !== "number" || !Number.isFinite(actualLat) || Math.abs(actualLat - lat) > 1e-7
      || typeof geoidHeight !== "number" || !Number.isFinite(geoidHeight) || Math.abs(geoidHeight) > GEOID_OFFSET_LIMIT_M
      || typeof error !== "number" || !Number.isFinite(error) || error < 0 || error > GEOID_ERROR_LIMIT_M) throw invalidGeoid();
  return { offsetM: geoidHeight, errorM: error };
}

async function publisherResponse(name: string, url: string, init: RequestInit, signal: AbortSignal): Promise<Response> {
  signal.throwIfAborted();
  const response = await fetch(url, {
    ...init, cache: "no-store", redirect: "error", signal,
    headers: { "user-agent": USER_AGENT, ...init.headers },
  });
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw new UpstreamError(name, response.status, `${name} did not respond with data.`, retryAfterMs(response));
  }
  return response;
}

async function fetchGrid(bounds: SceneWindow["bbox"], window: SceneWindow, signal: AbortSignal): Promise<TerrainGrid> {
  const name = "usgs-world-terrain";
  return polite(name, 250, 60_000, async () => {
    const response = await publisherResponse(name, EXPORT_URL, {
      method: "POST",
      body: new URLSearchParams({
        f: "image", format: "tiff", pixelType: "F32", bboxSR: "4326", imageSR: "4326",
        bbox: bounds.join(","), size: `${TERRAIN_GRID_LIMIT},${TERRAIN_GRID_LIMIT}`,
        renderingRule: JSON.stringify({ rasterFunction: "None" }),
        compression: "None", adjustAspectRatio: "false", interpolation: "RSP_BilinearInterpolation",
      }),
      headers: { accept: "image/tiff", "content-type": "application/x-www-form-urlencoded" },
    }, signal);
    const bytes = await readTerrainBody(response, TERRAIN_LIMITS.tiffBytes, signal);
    return decodeTerrainGrid(bytes, window, signal);
  }, [429, 502, 503, 504]);
}

async function fetchGeoid(bbox: TerrainGrid["bbox"], signal: AbortSignal): Promise<TerrainGeoid> {
  const [west, south, east, north] = bbox;
  const name = "noaa-world-geoid";
  const sample = ([lon, lat]: [number, number]) => polite(name, 100, 60_000, async () => {
    const url = new URL(GEOID_URL);
    url.search = new URLSearchParams({ lon: lon.toFixed(8), lat: lat.toFixed(8), model: "14" }).toString();
    const response = await publisherResponse(name, url.href, { headers: { accept: "application/json" } }, signal);
    const bytes = await readTerrainBody(response, TERRAIN_LIMITS.geoidBytes, signal);
    let body: unknown;
    try {
      body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch {
      throw invalidGeoid();
    }
    return parseGeoidCorner(body, lon, lat);
  }, [429, 502, 503, 504]);
  const [sw, se, nw, ne] = await Promise.all([sample([west, south]), sample([east, south]), sample([west, north]), sample([east, north])]);
  return {
    model: "GEOID18", sourceUrl: GEOID_URL, fetchedAt: Date.now(),
    offsetsM: [sw.offsetM, se.offsetM, nw.offsetM, ne.offsetM],
    errorM: Math.max(sw.errorM, se.errorM, nw.errorM, ne.errorM),
  };
}

async function fetchTerrain(window: SceneWindow, bounds: SceneWindow["bbox"]): Promise<SceneTerrain> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(timedOut()), SOURCE_DEADLINE_MS);
  const { signal } = controller;
  try {
    const grid = await beforeAbort(signal, () => fetchGrid(bounds, window, signal));
    const fetchedAt = Date.now();
    const geoid = await beforeAbort(signal, () => fetchGeoid(grid.bbox, signal));
    signal.throwIfAborted();
    const checkedAt = Date.now();
    const data = unavailableTerrain(window, checkedAt, "");
    const partial = grid.elevationsM.some((value) => value === null);
    return {
      ...data, grid, geoid, fetchedAt, status: partial ? "partial" : "ready",
      notes: partial ? [...NOTES, PARTIAL_NOTE] : [...NOTES],
    };
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

type CacheEntry = { data: SceneTerrain; retryAfter: number; consecutiveFailures: number };
const cache = new Map<string, CacheEntry>();
const pending = new Map<string, Promise<SceneTerrain>>();

function remember(key: string, entry: CacheEntry): void {
  cache.delete(key);
  cache.set(key, entry);
  if (cache.size > TERRAIN_LIMITS.cached) cache.delete(cache.keys().next().value!);
}

function keptTerrain(entry: CacheEntry | undefined, window: SceneWindow, now: number, reason: string): SceneTerrain {
  const previous = entry?.data;
  if (previous?.fetchedAt != null && now - previous.fetchedAt < STALE_TTL_MS) {
    const notes = [...NOTES];
    if (previous.notes.includes(PARTIAL_NOTE)) notes.push(PARTIAL_NOTE);
    notes.push("Terrain refresh failed. The earlier grid is retained.", reason);
    return { ...previous, status: "stale", checkedAt: Math.max(now, previous.checkedAt), notes };
  }
  return unavailableTerrain(window, now, reason);
}

async function loadTerrain(window: SceneWindow): Promise<SceneTerrain> {
  const bounds = expandedBounds(window.bbox);
  const now = Date.now();
  if (!isConus(bounds)) return unavailableTerrain(window, now, "Measured terrain is available for bounded windows in the contiguous United States.");

  const key = [window.origin.lon, window.origin.lat, window.radiusM, ...window.bbox].join(",");
  const inFlight = pending.get(key);
  if (inFlight) return inFlight;
  const previous = cache.get(key);
  if (previous) {
    remember(key, previous);
    if (previous.retryAfter > now) {
      if (previous.data.fetchedAt == null || now - previous.data.fetchedAt < STALE_TTL_MS) return previous.data;
      return unavailableTerrain(window, previous.data.checkedAt, "Terrain refresh failed and the earlier grid expired.");
    }
    if (previous.data.status !== "stale" && previous.data.fetchedAt !== null && now - previous.data.fetchedAt < TERRAIN_TTL_MS) {
      return previous.data;
    }
  }
  if (pending.size >= TERRAIN_LIMITS.pending) {
    return keptTerrain(previous, window, now, "Terrain loading is busy. Try again shortly.");
  }

  const request = (async () => {
    try {
      const data = await fetchTerrain(window, bounds);
      remember(key, { data, retryAfter: 0, consecutiveFailures: 0 });
      return data;
    } catch (error) {
      const checkedAt = Date.now();
      const reason = error instanceof TerrainSourceError ? error.message : "The terrain publishers could not load elevation for this scene.";
      const data = keptTerrain(previous, window, checkedAt, reason);
      const consecutiveFailures = Math.min((previous?.consecutiveFailures ?? 0) + 1, 5);
      const retryAfter = checkedAt + Math.min(MAX_RETRY_MS, FIRST_RETRY_MS * 2 ** (consecutiveFailures - 1));
      remember(key, { data, retryAfter, consecutiveFailures });
      return data;
    }
  })();
  pending.set(key, request);
  try {
    return await request;
  } finally {
    pending.delete(key);
  }
}

export async function loadWorldTerrain(window: SceneWindow): Promise<Enveloped<SceneTerrain>> {
  const data = await loadTerrain(window);
  const provenance: Provenance[] = [];
  if (data.fetchedAt !== null && data.geoid) {
    const elevationTime = new Date(data.fetchedAt).toISOString();
    const geoidTime = new Date(data.geoid.fetchedAt).toISOString();
    provenance.push(
      { source: TERRAIN_SOURCE, upstreamUrl: EXPORT_URL, retrievedAt: elevationTime, kind: "published" },
      { source: GEOID_SOURCE, upstreamUrl: GEOID_URL, retrievedAt: geoidTime, kind: "published", seriesId: "GEOID18" },
      {
        source: GEOID_SOURCE, retrievedAt: geoidTime, kind: "estimate",
        method: "NAVD88 elevation plus the bilinear interpolation of four GEOID18 offsets. The result approximates ellipsoid height for WGS84 placement.",
        inputs: [
          { sourceId: TERRAIN_SOURCE.id, upstreamRecordUrl: EXPORT_URL, retrievedAt: elevationTime, rowIdsAt: "data.grid.elevationsM" },
          { sourceId: GEOID_SOURCE.id, upstreamRecordUrl: GEOID_URL, retrievedAt: geoidTime, rowIdsAt: "data.geoid.offsetsM" },
        ],
      },
    );
  }
  return { data, provenance, generatedAt: new Date().toISOString(), caveats: data.notes };
}
