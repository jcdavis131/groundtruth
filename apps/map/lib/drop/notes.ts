"use client";
// Notes on what stands around the player: Wikipedia articles with a place, through the site's own route.
// Their text is CC BY-SA 4.0, so a note is always shown with its source and a link.

import { useEffect, useRef, useState } from "react";
import type { Spot } from "@/lib/dropin/cityUrl";
import { metresBetween } from "./entry";
import { BLOCK_M, GROUP, toUtm, utmZone } from "@/lib/world/block/grid";
import { listOf } from "./search";

export interface Note extends Spot {
  title: string;
  text: string;
  url: string;
}

/** Reads the route's reply; what is not a note is left out. Another shape throws. */
export function readNotes(json: unknown): Note[] {
  return listOf(json).flatMap((a) => {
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

export interface Rule {
  /** A new question is due this far from the last one. */
  beyondM: number;
  /** The least time between two questions. */
  restMs: number;
  /** The wait before the first. */
  firstMs: number;
  /** An answer counts this far from where it was asked for, 3 km when left out. */
  holdsM?: number;
}

/**
 * Follows someone and asks about the place they are at when it is time to: a rest runs out while they
 * move, and the question is about where they are then. Tell it every step; it asks seldom. A question
 * without an answer (`ask` gives false) is asked again where they stand, after rests that grow to two minutes.
 */
export function follow(ask: (at: Spot, signal: AbortSignal) => Promise<void | boolean>, { beyondM, restMs, firstMs }: Rule): { at(here: Spot): void; stop(): void } {
  const stop = new AbortController();
  let here: Spot | null = null;
  let last: Spot | null = null;
  let next = 0;
  let missed = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let busy = false;
  const due = () => !!here && (!last || metresBetween(last, here) > beyondM);
  const look = () => {
    if (timer !== undefined || busy || stop.signal.aborted || !due()) return;
    timer = setTimeout(async () => {
      timer = undefined;
      if (!here || !due()) return;
      last = here;
      next = Date.now() + restMs;
      busy = true;
      try {
        // Rounded, so that the same corner is the same question for everybody.
        const answered = await ask({ lat: Number(here.lat.toFixed(3)), lon: Number(here.lon.toFixed(3)) }, stop.signal);
        missed = answered === false ? missed + 1 : 0;
        if (missed) {
          next = Date.now() + Math.min(restMs * 2 ** (missed - 1), 120_000);
          last = null;
        }
      } finally {
        busy = false;
        look();
      }
    }, last || missed ? Math.max(0, next - Date.now()) : firstMs);
  };
  return {
    at(place) { here = place; look(); },
    stop() { clearTimeout(timer); stop.abort(); },
  };
}

/** Words about a place count as long as the player has not gone to another part of the world. */
export const stillHere = (got: { at: Spot } | null, here: Spot | null, within = 3000): boolean => !!got && !!here && metresBetween(got.at, here) < within;

interface Answer<T> {
  at: Spot;
  got: T | null;
  /** The last question had no answer; `got` is what was known before, `at` where that was. */
  failed: boolean;
}

/** The latest answer about where `here` is, null while there is none. `ask` is a function of the module, never a new one. */
function useFollow<T>(here: Spot | null, ask: (at: Spot, signal: AbortSignal) => Promise<T | null>, rule: Rule): Answer<T> | null {
  const [answer, setAnswer] = useState<Answer<T> | null>(null);
  const follower = useRef<ReturnType<typeof follow>>(null);
  const { beyondM, restMs, firstMs, holdsM } = rule;
  useEffect(() => {
    const f = follow(async (at, signal) => {
      const got = await ask(at, signal);
      if (!signal.aborted) setAnswer((was) => (got !== null ? { at, got, failed: false } : was && stillHere(was, at, holdsM) ? { ...was, failed: true } : { at, got: null, failed: true }));
      return got !== null;
    }, { beyondM, restMs, firstMs });
    follower.current = f;
    return () => { f.stop(); follower.current = null; };
  }, [ask, beyondM, restMs, firstMs, holdsM]);
  const lat = here?.lat;
  const lon = here?.lon;
  useEffect(() => {
    if (lat !== undefined && lon !== undefined) follower.current?.at({ lat, lon });
  }, [lat, lon]);
  return stillHere(answer, here, holdsM) ? answer : null;
}

// Null when the route does not answer.
async function askNotes({ lat, lon }: Spot, signal: AbortSignal): Promise<Note[] | null> {
  try {
    const res = await fetch(`/api/wikipedia?lat=${lat.toFixed(3)}&lon=${lon.toFixed(3)}&radius=${RADIUS_M}&limit=50`, { signal });
    return res.ok ? readNotes(await res.json()) : null;
  } catch {
    return null;
  }
}

/** The district of the 800 m square around a place: everybody in it asks the same question, and the browser keeps the answer. */
export async function askDistrict({ lat, lon }: Spot, signal: AbortSignal): Promise<string | null> {
  const epsg = utmZone(lon, lat);
  const [bx, by] = toUtm(lon, lat, epsg).map((m) => Math.floor(m / (GROUP * BLOCK_M)) * GROUP);
  try {
    const res = await fetch(`/api/world/district?epsg=${epsg}&bx=${bx}&by=${by}`, { signal });
    if (!res.ok) return null;
    const name: unknown = (await res.json())?.data?.name;
    return typeof name === "string" ? name : "";
  } catch {
    return null;
  }
}

const NONE: Note[] = [];
const NOTES_RULE: Rule = { beyondM: 500, restMs: 20_000, firstMs: 0 };
export const DISTRICT_RULE: Rule = { beyondM: 400, restMs: 15_000, firstMs: 1500, holdsM: 1000 };

/** The notes around `here`, asked again only after a real move and never in a hurry. */
export function useNotes(here: Spot | null): { notes: Note[]; failed: boolean } {
  const answer = useFollow(here, askNotes, NOTES_RULE);
  return { notes: answer?.got ?? NONE, failed: answer?.failed ?? false };
}

/** The district where the player is, or undefined: looked up after 400 m and at most every 15 s. */
export function useDistrict(here: Spot | null): string | undefined {
  return useFollow(here, askDistrict, DISTRICT_RULE)?.got || undefined;
}
