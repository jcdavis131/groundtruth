"use client";
// The one door to Drop in for the rest of the map. In a build without the city page (./setting) it
// opens to ./actions, the way to the page for the US, and nothing else is there: Next writes the
// setting's value here, the conditions are false, and the import goes with them. In a build with it,
// it opens to ./work, which knows the way to both pages; its file is loaded first of all.

import * as us from "./actions";
import type { Aim } from "./store";
import type { Spot } from "./url";

type Work = typeof import("./work");
let work: Work | null = null;

/** Settles when ./work is here; null in a build without it, or when its file did not come. */
export const workReady: Promise<Work | null> =
  process.env.BREAKWATER_DROP_IN === "city" ? import("./work").then((m) => (work = m), () => null) : Promise.resolve(null);

export const dropInBusy = (): boolean => (process.env.BREAKWATER_DROP_IN === "city" ? (work?.dropInBusy() ?? false) : us.dropInBusy());
export const dropInClick = (position: { x: number; y: number }): boolean =>
  process.env.BREAKWATER_DROP_IN === "city" ? (work?.dropInClick(position) ?? false) : us.dropInClick(position);
export const cancelDropIn = (): void => (process.env.BREAKWATER_DROP_IN === "city" ? work?.cancelDropIn() : us.cancelDropIn());

/** At once when it is here: what closes in the same click asks dropInBusy right after. */
const soon = (go: (w: Work) => void): void => (work ? go(work) : void workReady.then((w) => w && go(w)));
export const startDropIn = (aim: Aim): void => (process.env.BREAKWATER_DROP_IN === "city" ? soon((w) => w.startDropIn(aim)) : us.startDropIn(aim));
export const dropInAt = (spot: Spot | null): void => (process.env.BREAKWATER_DROP_IN === "city" ? soon((w) => w.dropInAt(spot)) : us.dropInAt(spot));

// The rest is the way back from the city and the links into it: without the page there is none.
export const cityBefore = (): Spot | null => work?.cityBefore() ?? null;
export const beenToCity = (): boolean => work?.beenToCity() ?? false;
export const startAbove = (spot: Spot): void => work?.startAbove(spot);
// The globe asks these two once, when its camera is first set. The file is a small one and was asked
// for long before the globe's own; should it come later all the same, the camera goes there then.
export function takeReturnView(): boolean {
  if (work) return work.takeReturnView();
  if (process.env.BREAKWATER_DROP_IN === "city") void workReady.then((w) => w?.takeReturnView() || w?.openShared(window.location.search));
  return false;
}
export const openShared = (search: string): boolean => work?.openShared(search) ?? false;
