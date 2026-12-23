"use client";
// Notes on what stands around the player: Wikipedia articles with a place, through the site's own route.
// Their text is CC BY-SA 4.0, so a note is always shown with its source and a link.

import { useEffect, useState } from "react";
import type { Spot } from "@/lib/dropin/url";
import { metresBetween } from "./entry";

export interface Note extends Spot {
  title: string;
  text: string;
  url: string;
}

/** Reads the route's reply; what is not a note is left out. */
export function readNotes(json: unknown): Note[] {
  if (!Array.isArray(json)) return [];
  return json.flatMap((a) => {
    if (typeof a?.title !== "string" || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return [];
    if (typeof a.url !== "string" || !/^https:\/\/[a-z-]+\.wikipedia\.org\//.test(a.url)) return [];
    return [{ title: a.title, text: typeof a.extract === "string" ? a.extract : "", url: a.url, lat: a.lat, lon: a.lon }];
  });
}

export interface NearNote extends Note {
  d: number;
  /** Direction from the player, degrees from north. */
  bearing: number;
}

export function nearNotes(notes: Note[], here: Spot, within = 800): NearNote[] {
  return notes
    .map((n) => {
      const north = n.lat - here.lat;
      const east = (n.lon - here.lon) * Math.cos((here.lat * Math.PI) / 180);
      return { ...n, d: metresBetween(here, n), bearing: ((Math.atan2(east, north) * 180) / Math.PI + 360) % 360 };
    })
    .filter((n) => n.d <= within)
    .sort((a, b) => a.d - b.d);
}

const RADIUS_M = 1000;
const REFRESH_M = 500;
const REST_MS = 20_000;

/** The notes around `here`, asked again only after a real move and never in a hurry. */
export function useNotes(here: Spot | null): { notes: Note[]; failed: boolean } {
  const [got, setGot] = useState<{ at: Spot; notes: Note[]; failed: boolean; when: number } | null>(null);
  const due = here && (!got || metresBetween(got.at, here) > REFRESH_M);
  // Rounded, so that the same corner is the same question for everybody.
  const lat = due ? here.lat.toFixed(3) : null;
  const lon = due ? here.lon.toFixed(3) : null;
  const wait = got ? REST_MS : 0;
  useEffect(() => {
    if (lat === null || lon === null) return;
    const stop = new AbortController();
    const timer = setTimeout(async () => {
      const at = { lat: Number(lat), lon: Number(lon) };
      try {
        const res = await fetch(`/api/wikipedia?lat=${lat}&lon=${lon}&radius=${RADIUS_M}&limit=50`, { signal: stop.signal });
        if (!res.ok) throw new Error(String(res.status));
        const notes = readNotes(await res.json());
        setGot({ at, notes, failed: false, when: Date.now() });
      } catch {
        if (!stop.signal.aborted) setGot((g) => ({ at, notes: g?.notes ?? [], failed: true, when: Date.now() }));
      }
    }, wait);
    return () => { clearTimeout(timer); stop.abort(); };
  }, [lat, lon, wait]);
  return { notes: got?.notes ?? [], failed: got?.failed ?? false };
}

/** The geocoder's line for where the player is, asked after 400 m and at most every 15 s. */
export function useDistrict(here: Spot | null): string | undefined {
  const [got, setGot] = useState<{ at: Spot; line?: string } | null>(null);
  const due = here && (!got || metresBetween(got.at, here) > 400);
  const lat = due ? here.lat.toFixed(3) : null;
  const lon = due ? here.lon.toFixed(3) : null;
  const wait = got ? 15_000 : 1500;
  useEffect(() => {
    if (lat === null || lon === null) return;
    const stop = new AbortController();
    const timer = setTimeout(async () => {
      const at = { lat: Number(lat), lon: Number(lon) };
      let line: string | undefined;
      try {
        const res = await fetch(`/api/geocode?q=${lat},${lon}`, { signal: stop.signal });
        const hits: unknown = res.ok ? await res.json() : null;
        if (Array.isArray(hits) && typeof hits[0]?.name === "string") line = hits[0].name;
      } catch {
        if (stop.signal.aborted) return;
      }
      setGot({ at, line });
    }, wait);
    return () => { clearTimeout(timer); stop.abort(); };
  }, [lat, lon, wait]);
  return got?.line;
}
