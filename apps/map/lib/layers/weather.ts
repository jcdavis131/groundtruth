// Layer: weather. Open-Meteo current conditions sampled on a coarse grid around
// the view, or one nearby US National Weather Service station on a quota refusal.
// Temperature colours the point. Wind direction and speed drive its barb.

import type { Point } from "geojson";
import type {
  FetchContext,
  FetchResult,
  LayerDefinition,
  LayerFeature,
  ViewState,
} from "./types";
import { proxy } from "./aircraft";
import type { WeatherPoint } from "@/app/api/weather/route";

const COLS = 5;
const ROWS = 5;

/** WMO weather-code buckets for colour/icon choice. */
export function weatherBucket(code: number | null): string {
  if (code == null) return "unknown";
  if (code === 0 || code === 1) return "clear";
  if (code === 2) return "partly-cloudy";
  if (code === 3) return "overcast";
  if (code === 45 || code === 48) return "fog";
  if (code >= 51 && code <= 57) return "drizzle";
  if (code >= 61 && code <= 67) return "rain";
  if (code >= 71 && code <= 77) return "snow";
  if (code >= 80 && code <= 82) return "showers";
  if (code >= 85 && code <= 86) return "snow-showers";
  if (code >= 95) return "storm";
  return "unknown";
}

export function weatherWord(code: number | null): string {
  switch (weatherBucket(code)) {
    case "clear": return "clear";
    case "partly-cloudy": return "partly cloudy";
    case "overcast": return "overcast";
    case "fog": return "fog";
    case "drizzle": return "drizzle";
    case "rain": return "rain";
    case "snow": return "snow";
    case "showers": return "showers";
    case "snow-showers": return "snow showers";
    case "storm": return "thunderstorm";
    default: return "unknown";
  }
}

function gridFor(view: ViewState): { lats: number[]; lons: number[]; stepDeg: number } {
  let w: number, s: number, e: number, n: number;
  if (view.bbox) {
    [w, s, e, n] = view.bbox;
  } else {
    // Horizon in view: span a region around the target from camera height.
    const span = Math.min(120, Math.max(4, (view.height / 111_320) * 1.5));
    w = view.lon - span / 2;
    e = view.lon + span / 2;
    s = Math.max(-84, view.lat - span / 4);
    n = Math.min(84, view.lat + span / 4);
  }
  // Clamp to sane spans; wrap longitudes.
  const spanLon = Math.min(120, Math.max(1, e - w));
  const spanLat = Math.min(60, Math.max(1, n - s));
  const cl = ((view.lon % 360) + 540) % 360 - 180;
  w = cl - spanLon / 2;
  e = cl + spanLon / 2;
  s = Math.max(-84, Math.min(84, (s + n) / 2) - spanLat / 2);
  n = Math.min(84, s + spanLat);
  const lats: number[] = [];
  const lons: number[] = [];
  for (let r = 0; r < ROWS; r++) lats.push(s + (spanLat * r) / (ROWS - 1));
  for (let c = 0; c < COLS; c++) {
    let lon = w + (spanLon * c) / (COLS - 1);
    lon = ((((lon + 180) % 360) + 360) % 360) - 180;
    lons.push(lon);
  }
  return { lats, lons, stepDeg: spanLon / (COLS - 1) };
}

function fmtTemp(t: number | null): string {
  return t == null ? "n/a" : `${t.toFixed(1)}°C`;
}

/** Use explicitly reported station conditions while leaving the WMO code empty. */
function stationKind(conditions: string | null | undefined): string {
  const text = conditions?.toLowerCase() ?? "";
  if (/\bthunderstorms?\b/.test(text)) return "storm";
  if (/\bfog\b/.test(text)) return "fog";
  if (/\bsnow\b/.test(text)) return /\bshowers?\b/.test(text) ? "snow-showers" : "snow";
  if (/\bdrizzle\b/.test(text)) return "drizzle";
  if (/\bshowers?\b/.test(text)) return "showers";
  if (/\brain\b/.test(text)) return "rain";
  if (text === "cloudy" || text === "overcast") return "overcast";
  if (text === "partly cloudy" || text === "mostly cloudy" || text === "partly sunny") return "partly-cloudy";
  if (text === "clear" || text === "sunny") return "clear";
  return "unknown";
}

async function fetchWeather(ctx: FetchContext): Promise<FetchResult> {
  const { lats, lons, stepDeg } = gridFor(ctx.view);
  // Open-Meteo takes parallel arrays; expand the grid row-major.
  const glats: number[] = [];
  const glons: number[] = [];
  for (const lat of lats) for (const lon of lons) { glats.push(lat); glons.push(lon); }
  const env = await proxy<{ points: WeatherPoint[]; count: number }>(
    `/api/weather?lats=${glats.map((x) => x.toFixed(2)).join(",")}&lons=${glons.map((x) => x.toFixed(2)).join(",")}`,
    ctx,
  );
  const stationFallback = env.source === "nws-api";
  const source = stationFallback ? "NOAA National Weather Service" : env.source === "open-meteo" ? "Open-Meteo" : env.source;
  const stepM = stepDeg * 111_320;
  const features: LayerFeature<Point>[] = env.data.points.map((p) => {
    const windTo = p.windDirDeg == null ? undefined : (p.windDirDeg + 180) % 360;
    const barbLenM = Math.min(0.45, Math.max(0.1, (p.windMs ?? 0) / 20)) * stepM;
    const conditions = p.conditions ?? weatherWord(p.weatherCode);
    const time = p.time && /(?:Z|[+-]\d{2}:\d{2})$/.test(p.time) ? Date.parse(p.time) : NaN;
    return {
      type: "Feature",
      geometry: { type: "Point", coordinates: [p.lon, p.lat, 0] },
      properties: {
        id: p.station ? `wx:nws:${p.station}` : `wx:${p.lat.toFixed(2)},${p.lon.toFixed(2)}`,
        layer: "weather",
        name: `${fmtTemp(p.tempC)} · ${conditions}`,
        kind: stationFallback ? stationKind(p.conditions) : weatherBucket(p.weatherCode),
        heading: windTo,
        speed: p.windMs ?? undefined,
        observedAt: Number.isFinite(time) ? time : undefined,
        source: p.source ?? source,
        details: {
          temperature: fmtTemp(p.tempC),
          "feels like": fmtTemp(p.feelsLikeC),
          conditions,
          humidity: p.humidityPct == null ? null : `${p.humidityPct.toFixed(0)}%`,
          precipitation: p.precipMm == null ? null : `${p.precipMm.toFixed(1)} mm`,
          "cloud cover": p.cloudCoverPct == null ? null : `${p.cloudCoverPct.toFixed(0)}%`,
          wind:
            p.windMs == null || p.windDirDeg == null
              ? null
              : `${p.windMs.toFixed(1)} m/s from ${Math.round(p.windDirDeg)}°`,
          observed: Number.isFinite(time) ? p.time : null,
          ...(p.station ? { station: p.station } : {}),
        },
        extra: { tempC: p.tempC, windMs: p.windMs, windDirTo: windTo, barbLenM },
      },
    };
  });
  return {
    collection: { type: "FeatureCollection", features },
    source,
    fetchedAt: Date.now(),
    note: stationFallback ? "One nearby NOAA station observation" : `${features.length} live samples around view · current conditions, not a forecast`,
    meta: { count: features.length, ...(stationFallback ? { partial: true } : {}) },
  };
}

export const weatherLayer: LayerDefinition = {
  id: "weather",
  label: "Weather",
  description:
    "Live current conditions (temperature, wind, precipitation) sampled around your view.",
  color: "#7DD3FC",
  updateIntervalMs: 600_000,
  defaultEnabled: true,
  viewDependent: true,
  attribution: "Open-Meteo and NOAA National Weather Service (US station observations)",
  fetch: fetchWeather,
};
