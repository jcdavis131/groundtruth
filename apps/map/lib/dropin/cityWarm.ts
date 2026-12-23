"use client";
// What is fetched while the camera is still on its way: the blocks of the landing place, so that the
// service has them and this browser too, and the code of the city page. Nothing here runs before the
// visitor has pressed Drop in or pushed the zoom past its floor, and nothing is fetched twice.

import { BLOCK_M, nearBlocks, parseBlockRequest, toUtm, utmZone, type BlockId } from "@/lib/world/block/grid";
import { ESRI_IMAGERY_URL } from "@/lib/globe/imagery";
import { CITY_PATH } from "./setting";
import type { Spot } from "./cityUrl";

const query = (b: BlockId) => `epsg=${b.epsg}&bx=${b.bx}&by=${b.by}`;
export const blockUrl = (b: BlockId, stage?: "first") => `/api/world/block?${query(b)}${stage ? `&stage=${stage}` : ""}`;

/** The square a spot lies in, then the eight round it in the order the service names. Empty off the grid. */
export function blocksAround(spot: Spot): BlockId[] {
  const epsg = utmZone(spot.lon, spot.lat);
  const [x, y] = toUtm(spot.lon, spot.lat, epsg);
  const at = { epsg, bx: Math.floor(x / BLOCK_M), by: Math.floor(y / BLOCK_M) };
  if ("error" in parseBlockRequest(new URLSearchParams(query(at)))) return [];
  return [at, ...nearBlocks(at, "here", 1).map(({ bx, by }) => ({ epsg, bx, by }))];
}

type Priority = "high" | "low";
/** What has been fetched, or is on its way. A failure is forgotten, so it can be asked again. */
const known = new Map<string, Promise<boolean>>();
/** Until then the service wants to be left alone. */
let restUntil = 0;

/** For tests. */
export function forgetWarm(): void {
  known.clear();
  restUntil = 0;
  code = null;
  afterHover();
  lastHover = -Infinity;
}

function fetchOnce(url: string, priority: Priority, signal?: AbortSignal): Promise<boolean> {
  const before = known.get(url);
  if (before) return before;
  const work = (async () => {
    try {
      const res = await fetch(url, { priority, signal });
      // Read to the end, or the browser does not keep it.
      await res.arrayBuffer();
      if (res.ok) return true;
      restUntil = Date.now() + Math.min(10, Math.max(1, Number(res.headers.get("Retry-After")) || 1)) * 1000;
    } catch {
      /* offline, or the visitor turned back */
    }
    known.delete(url);
    return false;
  })();
  known.set(url, work);
  return work;
}

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((done) => {
    if (signal.aborted) return done();
    const id = setTimeout(done, ms);
    signal.addEventListener("abort", () => { clearTimeout(id); done(); }, { once: true });
  });

const both = async (b: BlockId, priority: Priority, signal: AbortSignal) =>
  (await Promise.all([fetchOnce(blockUrl(b, "first"), priority, signal), fetchOnce(blockUrl(b), priority, signal)])).every(Boolean);

/** Warms a landing. Resolves as soon as the square under the spot is in: true, or false when it will not come. */
export async function warmBlocks(spot: Spot, signal: AbortSignal): Promise<boolean> {
  const [here, ...round] = blocksAround(spot);
  if (!here) return false;
  let ready = await both(here, "high", signal);
  if (!ready && !signal.aborted) {
    await pause(Math.max(1000, restUntil - Date.now()), signal);
    if (!signal.aborted) ready = await both(here, "high", signal);
  }
  if (ready) {
    const next = async (): Promise<void> => {
      const b = round.shift();
      if (!b || signal.aborted || Date.now() < restUntil) return;
      await both(b, "low", signal);
      return next();
    };
    void next();
    void next();
  }
  return ready && !signal.aborted;
}

/** The map's own pictures of the ground the last view shows, by web-mercator level: coarse to fine, 2 by 2 and then 3 by 3. */
export function groundTiles(spot: Spot): string[] {
  if (Math.abs(spot.lat) > 85) return [];
  const lat = (spot.lat * Math.PI) / 180;
  const u = (spot.lon + 180) / 360;
  const v = (1 - Math.asinh(Math.tan(lat)) / Math.PI) / 2;
  const urls: string[] = [];
  for (const [z, wide] of [[12, 2], [14, 2], [16, 3], [17, 3], [18, 3]]) {
    const n = 2 ** z;
    const from = (k: number) => Math.floor(k * n - (wide - 1) / 2);
    for (let y = from(v); y < from(v) + wide; y++)
      for (let x = from(u); x < from(u) + wide; x++)
        if (y >= 0 && y < n) urls.push(ESRI_IMAGERY_URL.replace("{z}", String(z)).replace("{y}", String(y)).replace("{x}", String((x + n) % n)));
  }
  return urls;
}

/** Asks for them before the camera is there, four at a time. The globe finds them in the browser's cache. */
export function warmGround(spot: Spot, signal: AbortSignal): void {
  const urls = groundTiles(spot);
  const next = async (): Promise<void> => {
    const url = urls.shift();
    if (!url || signal.aborted) return;
    await fetchOnce(url, "low", signal);
    return next();
  };
  for (let i = 0; i < 4; i++) void next();
}

const REST_MS = 350;
const HOVER_GAP_MS = 2000;
let hover: ReturnType<typeof setTimeout> | undefined;
let lastHover = -Infinity;

/** Someone picking a spot low over a city points at it first: one square, once the pointer rests, one every two seconds at most. */
export function warmHover(find: () => Spot | null): void {
  const net = typeof navigator === "undefined" ? undefined : (navigator as { connection?: { saveData?: boolean } }).connection;
  if (net?.saveData) return;
  clearTimeout(hover);
  hover = setTimeout(() => {
    const now = Date.now();
    const spot = find();
    const [here] = spot ? blocksAround(spot) : [];
    if (!here || now < restUntil || now - lastHover < HOVER_GAP_MS || known.has(blockUrl(here))) return;
    lastHover = now;
    void fetchOnce(blockUrl(here), "low");
  }, REST_MS);
}

export function afterHover(): void {
  clearTimeout(hover);
}

let code: Promise<boolean> | null = null;

/**
 * Fetches the city page and the files it names, so that opening it is a matter of the browser's own
 * cache. The list is the page's own, so it cannot fall behind. False: there is no page to go to.
 */
export function warmCode(): Promise<boolean> {
  code ??= (async () => {
    try {
      const res = await fetch(CITY_PATH, { priority: "low" });
      if (!res.ok) throw new Error(String(res.status));
      const html = await res.text();
      for (const [tag] of html.matchAll(/<(?:script|link)\b[^>]*>/g)) {
        const url = /\s(?:src|href)="([^"]+)"/.exec(tag)?.[1]?.replaceAll("&amp;", "&");
        const rel = /\srel="([^"]+)"/.exec(tag)?.[1];
        if (!url || (tag.startsWith("<link") && !/^(stylesheet|preload|modulepreload)$/.test(rel ?? ""))) continue;
        const { href, origin } = new URL(url, location.href);
        if (origin !== location.origin) continue;
        const link = document.createElement("link");
        link.rel = "prefetch";
        link.as = rel === "stylesheet" ? "style" : tag.startsWith("<script") || rel === "modulepreload" ? "script" : (/\sas="([^"]+)"/.exec(tag)?.[1] ?? "fetch");
        link.href = href;
        document.head.append(link);
      }
      return true;
    } catch {
      code = null;
      return false;
    }
  })();
  return code;
}
