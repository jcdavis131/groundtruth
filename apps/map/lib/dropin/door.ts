"use client";
// What the rest of the map knows of Drop in: the same names as in ./work, which does it. In a build
// without the setting every answer is a fixed one and ./work is not loaded, not even as a file of its
// own: Next writes the setting's value here, the condition is false, and the import goes with it.

import type { Aim } from "./store";
import type { Spot } from "./cityUrl";

type Work = typeof import("./work");
let work: Work | null = null;

/** Settles when ./work is here; null in a build without the setting, or when its file did not come. */
export const workReady: Promise<Work | null> =
  process.env.DROP_IN === "1" ? import("./work").then((m) => (work = m), () => null) : Promise.resolve(null);

export const dropInBusy = (): boolean => work?.dropInBusy() ?? false;
export const cityBefore = (): Spot | null => work?.cityBefore() ?? null;
export const dropInClick = (position: { x: number; y: number }): boolean => work?.dropInClick(position) ?? false;
export const cancelDropIn = (): void => work?.cancelDropIn();
export const startAbove = (spot: Spot): void => work?.startAbove(spot);
/** At once when it is here: what closes in the same click asks dropInBusy right after. */
const soon = (go: (w: Work) => void): void => (work ? go(work) : void workReady.then((w) => w && go(w)));
export const startDropIn = (aim: Aim): void => soon((w) => w.startDropIn(aim));
export const dropInAt = (spot: Spot | null): void => soon((w) => w.dropInAt(spot));

// The globe asks these two once, when its camera is first set. The file is a small one and was asked
// for long before the globe's own; should it come later all the same, the camera goes there then.
export function takeReturnView(): boolean {
  if (work) return work.takeReturnView();
  if (process.env.DROP_IN === "1") void workReady.then((w) => w?.takeReturnView() || w?.openShared(window.location.search));
  return false;
}
export const openShared = (search: string): boolean => work?.openShared(search) ?? false;
