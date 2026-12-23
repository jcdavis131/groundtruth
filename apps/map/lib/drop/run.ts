// One start of the engine: the first, and each one after "Try again", after the graphics card was
// lost, or in another quality.

import type { Arrival, Spot } from "@/lib/dropin/cityUrl";
import type { Entry } from "./entry";

export type Quality = "high" | "low";

export interface Run {
  /** Which start this is. */
  n: number;
  spot: Spot;
  arrival: Arrival;
  /** Null: whatever suits the machine. */
  quality: Quality | null;
}

export const firstRun = (entry: Entry): Run => ({ n: 0, spot: entry.spot, arrival: entry.arrival, quality: null });

/** Starts anew where the player was, or where they wanted to go; without a word from the engine at the same place as before. */
export function nextRun(was: Run, pose: (Spot & { hd: number }) | null, quality?: Quality): Run {
  return {
    n: was.n + 1,
    spot: pose ? { lat: pose.lat, lon: pose.lon } : was.spot,
    arrival: pose ? { h: 160, hd: pose.hd, p: -50 } : was.arrival,
    quality: quality ?? was.quality,
  };
}

/**
 * The canvas's key. A canvas keeps the one drawing context it ever had, alive or lost, so every start
 * gets a canvas of its own, also at the same place in the same quality.
 */
export const runKey = (run: Run): string => String(run.n);
