// Open-Meteo current-conditions proxy. Keyless, global, no signup:
//   /api/weather?lats=52.52,48.85&lons=13.41,2.35
// Up to 36 coordinate pairs per call; cached 10 min per coordinate set, in this process and at the edge together.
// One visitor can have only so many new places read: past that a 429 with Retry-After. Kept answers are free.
// Returns the publisher's current-conditions product, with a nearby NWS station
// observation for a covered US location if Open-Meteo refuses its quota.

import { createHash, randomBytes } from "node:crypto";
import type { NextRequest } from "next/server";
import { haversine } from "@/lib/globe/geo";
import { cached } from "@/lib/server/cache";
import { jsonError, polite, proxied, RETRY_AFTER_CAP_MS, upstream, UpstreamError, upstreamJson } from "@/lib/server/upstream";

const MAX_POINTS = 36;
const NWS = "https://api.weather.gov";
const NWS_PUBLISHER = "NOAA National Weather Service";
const NWS_CACHE_MS = 120_000;
const NWS_DEADLINE_MS = 8_000;
const NWS_CALL_MS = 2_500;
const NWS_BODY_BYTES = 512 * 1024;
const NWS_STATION_LIMIT = 3;
const OPEN_METEO_CACHE_MS = 600_000;
const OPEN_METEO_QUOTA_COOLDOWN_MS = 600_000;
const MAX_OBSERVATION_AGE_MS = 45 * 60_000;
const MAX_STATION_DISTANCE_M = 150_000;
/**
 * After those ten minutes the edge may hand an answer out this much longer while a new one is fetched. Short: a busy
 * place is asked for again within a minute, and for a quiet one it only adds age.
 */
const EDGE_STALE_S = 60;
/**
 * New places one visitor may have read. Places and not questions: the globe asks for 25 at once, Drop in for one.
 * Room for ten minutes of moving the globe every other second (7,500 places). This slows a flood down and is no
 * ceiling for the site: each server process counts for itself, and small questions pass as fast as the gate lets them.
 */
const VISITOR = { most: 7_200, perSecond: 3, remembered: 5_000 } as const;
const purses = new Map<string, { left: number; at: number }>();
const salt = randomBytes(16);
let primaryQuota: { error: UpstreamError; until: number } | undefined;

export const maxDuration = 30;

export interface WeatherPoint {
  lat: number;
  lon: number;
  /** Publisher sample time as ISO 8601 in UTC. */
  time: string | null;
  tempC: number | null;
  feelsLikeC: number | null;
  humidityPct: number | null;
  precipMm: number | null;
  /** WMO weather code, null when the upstream omits it. */
  weatherCode: number | null;
  cloudCoverPct: number | null;
  /** Wind speed in m/s. Open-Meteo supplies the 10 m field; NWS supplies station wind. */
  windMs: number | null;
  /** Meteorological convention: degrees true the wind blows FROM. */
  windDirDeg: number | null;
  /** Present for a single-station fallback observation. */
  source?: string;
  station?: string;
  /** The station's own condition label, which is separate from the WMO code. */
  conditions?: string | null;
}

interface OpenMeteoCurrent {
  time?: number;
  temperature_2m?: number;
  apparent_temperature?: number;
  relative_humidity_2m?: number;
  precipitation?: number;
  weather_code?: number;
  cloud_cover?: number;
  wind_speed_10m?: number;
  wind_direction_10m?: number;
}

interface OpenMeteoOne {
  latitude: number;
  longitude: number;
  current?: OpenMeteoCurrent;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function toPoint(r: OpenMeteoOne): WeatherPoint {
  const c = r.current ?? {};
  const n = numberOrNull;
  const seconds = n(c.time);
  return {
    lat: r.latitude,
    lon: r.longitude,
    time: seconds != null && Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 8.64e12
      ? new Date(seconds * 1000).toISOString()
      : null,
    tempC: n(c.temperature_2m),
    feelsLikeC: n(c.apparent_temperature),
    humidityPct: n(c.relative_humidity_2m),
    precipMm: n(c.precipitation),
    weatherCode: n(c.weather_code),
    cloudCoverPct: n(c.cloud_cover),
    windMs: n(c.wind_speed_10m),
    windDirDeg: n(c.wind_direction_10m),
  };
}

type NwsValue = { unitCode?: string; value?: unknown } | null;
type NwsObservation = {
  geometry?: { type?: string; coordinates?: unknown[] };
  properties?: {
    station?: string;
    timestamp?: string;
    textDescription?: string;
    temperature?: NwsValue;
    heatIndex?: NwsValue;
    windChill?: NwsValue;
    relativeHumidity?: NwsValue;
    windSpeed?: NwsValue;
    windDirection?: NwsValue;
  };
};

function nwsUnit(measure: NwsValue | undefined, unit: string): number | null {
  return measure?.unitCode === `wmoUnit:${unit}` ? numberOrNull(measure.value) : null;
}

function freshAt(time: number, now: number): boolean {
  return Number.isFinite(time) && time <= now && now - time <= MAX_OBSERVATION_AGE_MS;
}

/** A reading that is not old and holds at least one value. */
function isCurrent(point: WeatherPoint, now: number): boolean {
  return point.time != null && freshAt(Date.parse(point.time), now) &&
    (point.tempC != null || point.windMs != null || point.weatherCode != null);
}

/**
 * Lets the edge keep a whole answer for the rest of its life here, so that the two ages never add up, and never
 * past the age at which a reading counts as old. An answer with a gap, or one that has outlived its life, is not kept.
 */
function keepAtEdge(response: Response, points: WeatherPoint[], asked: number, lifeMs: number, age: number): Response {
  const now = Date.now();
  if (points.length !== asked || !points.every((point) => isCurrent(point, now))) return response;
  const oldest = Math.min(...points.map((point) => Date.parse(point.time!)));
  const current = Math.floor((MAX_OBSERVATION_AGE_MS - (now - oldest)) / 1000);
  const fresh = Math.min(current, Math.floor((lifeMs - age) / 1000));
  const stale = Math.min(EDGE_STALE_S, current - fresh);
  if (fresh > 0) response.headers.set("cache-control", `public, max-age=0, s-maxage=${fresh}, stale-while-revalidate=${stale}`);
  return response;
}

/** This visitor has had enough new places read for now. */
class OverBudget extends Error {
  constructor(readonly retryAfterS: number) {
    super("over budget");
  }
}

/**
 * What counts as one visitor: an IPv4 address, or a home's IPv6 network (/64). A copy of visitorName in
 * lib/world/cell/service.ts, because importing that file brings the whole cell service along.
 */
function visitorName(address: string): string {
  const a = address.trim().toLowerCase().replace(/^\[|\]$|%.*$/g, "");
  if (!a.includes(":")) return a;
  const v4 = /^(?:0*:)*:?(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/.exec(a);
  if (v4) return v4[1];
  const [head, tail] = a.split("::");
  const groups = head ? head.split(":") : [];
  if (tail !== undefined) groups.push(...Array(Math.max(0, 8 - groups.length - (tail ? tail.split(":").length : 0))).fill("0"), ...(tail ? tail.split(":") : []));
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/**
 * Takes the price of new places from the visitor's purse, or refuses; gives back a way to return the price. The
 * address is hashed with a secret of this process, held in memory only and never logged.
 */
function pay(request: Request, places: number): () => void {
  const said = request.headers.get("x-vercel-forwarded-for") ?? request.headers.get("x-forwarded-for") ?? "";
  const address = visitorName(said.split(",")[0]);
  // Nobody can be told apart without an address, and one purse for them all could switch the weather off for everybody.
  if (!address) return () => {};
  const name = createHash("sha256").update(salt).update(address).digest("base64").slice(0, 16);
  const now = Date.now();
  const old = purses.get(name);
  const left = old ? Math.min(VISITOR.most, old.left + ((now - old.at) / 1000) * VISITOR.perSecond) : VISITOR.most;
  const enough = left >= places;
  purses.delete(name);
  purses.set(name, { left: enough ? left - places : left, at: now });
  if (purses.size > VISITOR.remembered) purses.delete(purses.keys().next().value!);
  if (!enough) throw new OverBudget(Math.ceil((places - left) / VISITOR.perSecond));
  return () => {
    const mine = purses.get(name);
    if (mine) mine.left += places;
  };
}

function isPrimaryQuota(error: unknown): error is UpstreamError {
  return error instanceof UpstreamError && error.upstream === "open-meteo" && error.status === 429;
}

async function fetchOpenMeteo(lats: number[], lons: number[]): Promise<OpenMeteoOne | OpenMeteoOne[]> {
  try {
    return await upstreamJson<OpenMeteoOne | OpenMeteoOne[]>(
      "open-meteo",
      `https://api.open-meteo.com/v1/forecast?latitude=${lats.join(",")}&longitude=${lons.join(",")}` +
        `&current=temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code,cloud_cover,wind_speed_10m,wind_direction_10m` +
        `&wind_speed_unit=ms&timezone=GMT&timeformat=unixtime&forecast_days=1`,
    );
  } catch (error) {
    if (isPrimaryQuota(error)) {
      // Set this inside the shared cache producer so all of its waiters learn
      // about the quota refusal even when the cache returns stale data.
      const until = Date.now() + Math.max(OPEN_METEO_QUOTA_COOLDOWN_MS, Math.min(error.retryAfterMs ?? 0, RETRY_AFTER_CAP_MS));
      if (!primaryQuota || until > primaryQuota.until) primaryQuota = { error, until };
    }
    throw error;
  }
}

function nwsPoint(response: NwsObservation, station: string, now: number): WeatherPoint | null {
  const props = response.properties;
  const coords = response.geometry?.coordinates;
  if (!props || (props.station && props.station !== `${NWS}/stations/${station}`) ||
      response.geometry?.type !== "Point" || !Array.isArray(coords)) return null;
  const lon = numberOrNull(coords[0]), lat = numberOrNull(coords[1]);
  const timestamp = props.timestamp;
  const time = typeof timestamp === "string" && /(?:Z|[+-]\d{2}:\d{2})$/.test(timestamp) ? Date.parse(timestamp) : NaN;
  if (lon == null || lat == null || Math.abs(lon) > 180 || Math.abs(lat) > 90 || !freshAt(time, now)) return null;

  const kmPerHour = nwsUnit(props.windSpeed, "km_h-1");
  const speed = nwsUnit(props.windSpeed, "m_s-1") ?? (kmPerHour == null ? null : kmPerHour / 3.6);
  const windMs = speed != null && speed >= 0 ? speed : null;
  const direction = nwsUnit(props.windDirection, "degree_(angle)");
  const windDirDeg = windMs !== 0 && direction != null && direction >= 0 && direction <= 360 ? direction % 360 : null;
  const humidity = nwsUnit(props.relativeHumidity, "percent");
  const tempC = nwsUnit(props.temperature, "degC");
  const conditions = typeof props.textDescription === "string" ? props.textDescription.trim().slice(0, 100) || null : null;
  if (tempC == null && windMs == null && (!conditions || /^unknown$/i.test(conditions))) return null;

  return {
    lon, lat, time: new Date(time).toISOString(), source: NWS_PUBLISHER, station, conditions, tempC,
    feelsLikeC: nwsUnit(props.heatIndex, "degC") ?? nwsUnit(props.windChill, "degC"),
    humidityPct: humidity != null && humidity >= 0 && humidity <= 100 ? humidity : null,
    windMs, windDirDeg,
    // NWS descriptive sky and past-hour precipitation are separate from the Open-Meteo fields.
    cloudCoverPct: null, precipMm: null, weatherCode: null,
  };
}

/** Keep the same call budget through headers and body and stop the stream on any early exit. */
async function boundedNwsJson<T>(path: string, timeoutMs: number): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  const response = await upstream("nws-api", `${NWS}${path}`, {
    timeoutMs, headers: { accept: "application/geo+json" }, redirect: "error",
  });
  if (!response.body) throw new UpstreamError("nws-api", 502, "NWS station response had no body");
  const reader = response.body.getReader();
  let ended = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutError = new UpstreamError("nws-api", 504, "NWS station response deadline");
  const tooLarge = new UpstreamError("nws-api", 502, "NWS station response exceeded the byte limit");

  async function read() {
    if (Number(response.headers.get("content-length")) > NWS_BODY_BYTES) throw tooLarge;
    const decoder = new TextDecoder();
    let bytes = 0;
    let json = "";
    while (true) {
      if (Date.now() >= deadline) throw timeoutError;
      const chunk = await reader.read();
      if (chunk.done) {
        ended = true;
        return JSON.parse(json + decoder.decode()) as T;
      }
      bytes += chunk.value.byteLength;
      if (bytes > NWS_BODY_BYTES) throw tooLarge;
      json += decoder.decode(chunk.value, { stream: true });
    }
  }

  try {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw timeoutError;
    return await Promise.race([read(), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(timeoutError), remaining);
    })]);
  } finally {
    if (timer) clearTimeout(timer);
    if (!ended) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function nearbyNwsStation(lat: string, lon: string): Promise<WeatherPoint | null> {
  const deadline = Date.now() + NWS_DEADLINE_MS;
  function get<T>(path: string) {
    return polite("nws", 100, 30_000, () => {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new UpstreamError("nws-api", 504, "NWS station request deadline");
      return boundedNwsJson<T>(path, Math.min(remaining, NWS_CALL_MS));
    });
  }
  const point = await get<{ properties?: { observationStations?: string } }>(`/points/${lat},${lon}`);
  const grid = /^https:\/\/api\.weather\.gov\/gridpoints\/([A-Z]{3})\/(\d{1,4}),(\d{1,4})\/stations$/.exec(point.properties?.observationStations ?? "");
  if (!grid) return null;
  const [, office, x, y] = grid;
  const stations = await get<{ features?: Array<{ properties?: { stationIdentifier?: string } }> }>(
    `/gridpoints/${office}/${x},${y}/stations?limit=${NWS_STATION_LIMIT}`,
  );
  if (!Array.isArray(stations.features)) return null;
  const ids = [...new Set(stations.features.slice(0, NWS_STATION_LIMIT).flatMap((feature) => {
    const id = feature?.properties?.stationIdentifier;
    return typeof id === "string" && /^[A-Z0-9]{3,8}$/.test(id) ? [id] : [];
  }))];
  const observations = await Promise.all(ids.map(async (station) => {
    try {
      return nwsPoint(await get<NwsObservation>(`/stations/${station}/observations/latest`), station, Date.now());
    } catch {
      return null;
    }
  }));
  const ranked = observations.flatMap((sample) => {
    if (!sample) return [];
    const distance = haversine(Number(lat), Number(lon), sample.lat, sample.lon);
    return distance <= MAX_STATION_DISTANCE_M ? [{ sample, distance }] : [];
  });
  ranked.sort((a, b) => a.distance - b.distance);
  return ranked[0]?.sample ?? null;
}

async function fallback(lats: number[], lons: number[]): Promise<Response | null> {
  // The map's row-major grid has its centre at the middle requested coordinate.
  const i = Math.floor(lats.length / 2);
  const lat = lats[i].toFixed(4), lon = lons[i].toFixed(4);
  try {
    const r = await cached(`weather:nws:${lat},${lon}`, NWS_CACHE_MS, () => nearbyNwsStation(lat, lon), {
      deadlineMs: NWS_DEADLINE_MS, coolMs: 60_000,
    });
    if (r.value?.time && freshAt(Date.parse(r.value.time), Date.now())) {
      return keepAtEdge(proxied({ points: [r.value], count: 1 }, { source: "nws-api", cacheAge: r.age }), [r.value], 1, NWS_CACHE_MS, r.age);
    }
  } catch {
    // The original quota error remains the public failure when the fallback has no fresh answer.
  }
  return null;
}

function parseList(v: string | null, min: number, max: number): number[] | null {
  if (!v) return null;
  const xs = v
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((x) => Number.isFinite(x) && x >= min && x <= max);
  return xs.length > 0 ? xs : null;
}

async function answer(req: NextRequest): Promise<Response> {
  const lats = parseList(req.nextUrl.searchParams.get("lats"), -90, 90);
  const lons = parseList(req.nextUrl.searchParams.get("lons"), -180, 180);
  if (!lats || !lons || lats.length !== lons.length)
    return Response.json(
      { error: "lats and lons must be equal-length comma lists" },
      { status: 400 },
    );
  if (lats.length > MAX_POINTS)
    return Response.json(
      { error: `at most ${MAX_POINTS} points per call` },
      { status: 400 },
    );
  const key = lats.map((x) => x.toFixed(2)).join(",") + "|" + lons.map((x) => x.toFixed(2)).join(",");
  try {
    const r = await cached(`openmeteo:utc:${key}`, OPEN_METEO_CACHE_MS, () => {
      // Only a question that no kept answer covers and nobody is waiting for gets here. A refusal is thrown before
      // there is a promise to share, so it stays with this visitor.
      const giveBack = pay(req, lats.length);
      let sent = false;
      return polite("open-meteo-current", 100, OPEN_METEO_QUOTA_COOLDOWN_MS, () => {
        sent = true;
        return fetchOpenMeteo(lats, lons);
      }).catch((error) => {
        // Turned away by a closed gate or a full queue: Open-Meteo was asked nothing, so nothing is owed.
        if (!sent) giveBack();
        throw error;
      });
    }, { deadlineMs: 20_000 });
    const raw = Array.isArray(r.value) ? r.value : [r.value];
    const points = raw.map(toPoint);
    const now = Date.now();
    const refusal = primaryQuota;
    if (r.age >= OPEN_METEO_CACHE_MS && refusal && now < refusal.until &&
        !points.some((point) => isCurrent(point, now))) {
      return (await fallback(lats, lons)) ?? jsonError(refusal.error);
    }
    return keepAtEdge(proxied(
      { points, count: points.length },
      { source: "open-meteo", cacheAge: r.age },
    ), points, lats.length, OPEN_METEO_CACHE_MS, r.age);
  } catch (err) {
    if (err instanceof OverBudget)
      return Response.json(
        { error: `Too many new places at once. Ask again in ${err.retryAfterS} s.`, retryAfterS: err.retryAfterS },
        { status: 429, headers: { "retry-after": String(err.retryAfterS) } },
      );
    if (isPrimaryQuota(err)) {
      const alternate = await fallback(lats, lons);
      if (alternate) return alternate;
    }
    return jsonError(err);
  }
}

export async function GET(req: NextRequest) {
  const response = await answer(req);
  // What was not marked as whole above is kept nowhere, errors included.
  if (!response.headers.has("cache-control")) response.headers.set("cache-control", "no-store");
  return response;
}
