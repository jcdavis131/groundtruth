"use client";
// What the interface knows of the city. The engine writes through `hear`; the parts of the page read what they show.

import { create } from "zustand";
import type { Credit, DropState, News, SkyNews, TouchState } from "./engine";
import { placeLine, type Trouble } from "./words";

export type Panel = "map" | "search" | "notes" | "settings" | "help" | "credits";

export interface DropUi {
  phase: "loading" | "dive" | "play" | "failed";
  /** Share of the engine's own preparation that is done, 0 to 1. */
  progress: number;
  line: string | null;
  failure: string | null;
  state: DropState | null;
  touch: TouchState | null;
  sky: SkyNews | null;
  credits: Credit[];
  us: boolean;
  troubles: Trouble[];
  /** A short word to the player and when it was said. */
  note: { text: string; at: number } | null;
  panel: Panel | null;
  sources: boolean;
  paused: boolean;
  lost: boolean;
}

export const FRESH: DropUi = {
  phase: "loading", progress: 0, line: null, failure: null, state: null, touch: null, sky: null, credits: [], us: true,
  troubles: [], note: null, panel: null, sources: false, paused: false, lost: false,
};

export const TRIP_FAILED = "The way there broke off: a file or the map did not come. The connection may have dropped.";

export const useDropUi = create<DropUi>()(() => ({ ...FRESH }));

/** Turns one piece of news into what changes. Pure, so that it can be tested without an engine. */
export function hear(s: DropUi, [kind, d]: News, now: number): Partial<DropUi> {
  switch (kind) {
    case "phase":
      if (d.phase === "loading") return { phase: "loading", line: null, state: null, note: null };
      if (d.phase === "dive") return { phase: "dive", us: d.us, line: null, troubles: [] };
      {
        const text = placeLine({ us: s.us, empty: d.empty, noStreet: d.found === false, silent: d.silent, heights: d.heights, ground: d.ground });
        return { phase: "play", line: null, note: text ? { text, at: now } : s.note };
      }
    case "progress": return { progress: Math.max(s.progress, d.engine) };
    case "dive": return s.line === d.line ? {} : { line: d.line };
    case "state": return { state: d };
    case "touch": return { touch: d };
    case "sky": return { sky: d };
    case "credits": return { credits: d.credits, us: d.us };
    // Only the latest of each service, so that the list cannot grow.
    case "trouble": return { troubles: [...s.troubles.filter((t) => t.svc !== d.svc), { ...d, when: now }] };
    case "failed": return { phase: "failed", failure: TRIP_FAILED, paused: false };
    case "note": return { note: { text: d.text, at: now } };
    case "paused": return { paused: d.paused };
    case "hidden": return {};
    case "lost": return { lost: true };
    case "broken": return { phase: "failed", failure: "The city stopped with a fault of its own." };
    case "fault": return {};
  }
}
