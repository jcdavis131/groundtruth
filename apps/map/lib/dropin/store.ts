// Drop in, as four states:
//
//   idle     nothing on screen
//   aiming   "Pick a spot to play": the next spot chosen on the globe is the one
//   diving   the camera is on its way down to the spot
//   leaving  the game's page is loading
//
// The changes are pure functions, so a click, a landing or Escape that arrives in the wrong state
// changes nothing. lib/dropin/actions.ts moves the camera and the page.

import { create } from "zustand";
import { validSpot, type Spot } from "./url";

/** How the visitor aims: a mouse clicks any spot; touch and keys move the map under a centre target. */
export type Aim = "mouse" | "touch" | "keys";

export interface DropInState {
  phase: "idle" | "aiming" | "diving" | "leaving";
  aim: Aim;
  spot: Spot | null;
  /** The map view to come back to, as a path on this site. */
  back: string;
  /** The last try was not on the globe. */
  missed: boolean;
}

export const IDLE: DropInState = { phase: "idle", aim: "mouse", spot: null, back: "/", missed: false };

export function begin(s: DropInState, aim: Aim, back: string): DropInState {
  return s.phase === "idle" ? { phase: "aiming", aim, spot: null, back, missed: false } : s;
}

export function aimWith(s: DropInState, aim: Aim): DropInState {
  return s.phase === "aiming" && s.aim !== aim ? { ...s, aim } : s;
}

export function miss(s: DropInState): DropInState {
  return s.phase === "aiming" ? { ...s, missed: true } : s;
}

/** A spot was chosen: while aiming, or from idle for a place already on screen (then `back` comes with it). */
export function choose(s: DropInState, spot: Spot | null, back = s.back): DropInState {
  if (s.phase !== "aiming" && s.phase !== "idle") return s;
  if (!validSpot(spot)) return miss(s);
  return { ...s, phase: "diving", spot, back, missed: false };
}

export function land(s: DropInState): DropInState {
  return s.phase === "diving" ? { ...s, phase: "leaving" } : s;
}

export function cancel(): DropInState {
  return IDLE;
}

export const useDropIn = create<DropInState>()(() => ({ ...IDLE }));
