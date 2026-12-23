// When does zooming in mean "take me down there"?
//
// Never because of height alone: people read parcels, zoning and roofs from the lowest height the
// globe allows. The map stops zooming about 120 m above the ground, and zooming in further does
// nothing there today, so that dead end is the only place this listens, and it takes nothing away.
// A push counts when:
//   - the gesture itself began at that floor, so arriving in one long scroll, or on a trackpad's
//     momentum, is spent;
//   - it adds up to PUSH_PX. One gesture gives at most GESTURE_SHARE of that, so it always takes a
//     second deliberate one, after the map has said what is about to happen;
//   - MIN_MS have passed since the first, time enough to read a line and stop.
// Zooming out, touching the map, or doing nothing for IDLE_MS takes it all back.

/** Wheel distance to go in, about seven notches of a mouse wheel. */
export const PUSH_PX = 700;
export const GESTURE_SHARE = 0.6;
/** Events this close together are one gesture. */
export const GAP_MS = 250;
export const MIN_MS = 900;
export const IDLE_MS = 6000;
/** Doubling the distance between two fingers is worth this much wheel. */
export const PINCH_PX = 350;

export interface Push {
  /** 0 to 1. */
  amount: number;
  /** When the first counted gesture began; null while nothing counts. */
  since: number | null;
  last: number;
  /** Whether this gesture began at the floor, and what it has given. */
  counts: boolean;
  given: number;
}

export const REST: Push = { amount: 0, since: null, last: -Infinity, counts: false, given: 0 };

/** One zoom-in event. `fresh` forces a new gesture (two fingers set down); `atFloor` is asked only when one begins. */
export function pushIn(p: Push, px: number, t: number, atFloor: () => boolean, fresh = false): Push {
  if (!(px > 0)) return p;
  const begins = fresh || t - p.last > GAP_MS;
  const counts = begins ? atFloor() : p.counts;
  if (!counts) return { ...REST, last: t };
  const given = begins ? 0 : p.given;
  const give = Math.min(px / PUSH_PX, GESTURE_SHARE - given);
  return { amount: Math.min(1, p.amount + give), since: p.since ?? t, last: t, counts, given: given + give };
}

/** A wheel event's zoom in pixels of a plain wheel, positive for in. */
export function wheelPx(e: Pick<WheelEvent, "deltaY" | "deltaMode" | "ctrlKey">): number {
  // Lines and pages as browsers scroll them; a trackpad pinch arrives as small steps with ctrlKey set.
  return -e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 700 : 1) * (e.ctrlKey && Math.abs(e.deltaY) < 50 ? 8 : 1);
}
