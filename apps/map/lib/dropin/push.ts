// When does zooming in mean "take me down there"?
//
// Never because of height alone: people read parcels, zoning and roofs from the lowest height the
// globe allows. The map stops zooming about 120 m above the ground, and zooming in further does
// nothing there today, so that dead end is the only place this listens, and it takes nothing away.
// A push counts when:
//   - the gesture itself began at that floor, so arriving in one long scroll, or on a trackpad's
//     momentum, is spent;
//   - it takes a second one, after the map has said what is about to happen. All before the last one together
//     give at most GESTURE_SHARE. A rest of GAP_MS parts them;
//   - with a wheel, that second one is a quick roll: ROLL_PX within ROLL_MS. No rest between two events tells
//     a hand that turns slowly and unevenly from one that means it; speed does. A single notch is no roll,
//     however far one notch goes on this mouse and in however many events it arrives (rolled). Two fingers are
//     one gesture until they are lifted, and need no speed;
//   - MIN_MS have passed since the first, time enough to read a line and stop.
// Zooming out, touching the map, or doing nothing for IDLE_MS takes it all back.
//
// The plus key only ever shows the line; its button goes in (./zoomIn.ts).

/** What a whole push of two fingers is worth in pixels of a wheel. */
export const PUSH_PX = 700;
export const GESTURE_SHARE = 0.6;
/** One notch of a plain mouse wheel. */
const NOTCH_PX = 100;
/** Events this close together are one gesture. Notches of a slowly turned wheel come up to half a second apart. */
export const GAP_MS = 600;
/** The second push of a wheel: four notches of a plain mouse within this time, or a flick on a trackpad. */
export const ROLL_PX = 400;
export const ROLL_MS = 700;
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
  /** Whether this gesture began at the floor, what it has given, and what those before it had. */
  counts: boolean;
  given: number;
  before: number;
  /** The wheel's events of this gesture in the last ROLL_MS, where a gesture before it counted. */
  roll: readonly { t: number; px: number }[];
}

export const REST: Push = { amount: 0, since: null, last: -Infinity, counts: false, given: 0, before: 0, roll: [] };

/** The pixels rolled lately, no more than a hand can roll in that time: one notch at once, 2 more for each ms. */
function rolled(roll: Push["roll"]): number {
  if (!roll.length) return 0;
  return Math.min(roll.reduce((sum, e) => sum + e.px, 0), NOTCH_PX + 2 * (roll[roll.length - 1].t - roll[0].t));
}

/**
 * One zoom-in event. With 0 px (a key) it counts as being there and adds nothing. `atFloor` is asked only when a gesture
 * begins. For two fingers `fresh` says whether one does; without it the time since the last event does.
 */
export function pushIn(p: Push, px: number, t: number, atFloor: () => boolean, fresh?: boolean): Push {
  if (!(px >= 0)) return p;
  const begins = fresh ?? t - p.last > GAP_MS;
  const counts = begins ? atFloor() : p.counts;
  if (!counts) return { ...REST, last: t };
  const since = p.since ?? t;
  const before = begins ? Math.min(p.amount, GESTURE_SHARE) : p.before;
  const given = Math.min(begins ? (fresh ? px : Math.min(px, NOTCH_PX)) / PUSH_PX : p.given + px / PUSH_PX, GESTURE_SHARE);
  // A push that is full stays full until it is taken back: the line may still have to be read (MIN_MS).
  const full = p.amount >= 1;
  if (fresh !== undefined) return { amount: full ? 1 : Math.min(1, before + given), since, last: t, counts, given, before, roll: [] };
  const roll = before > 0 && px > 0 ? [...(begins ? [] : p.roll).filter((e) => t - e.t <= ROLL_MS), { t, px }] : begins ? [] : p.roll;
  const amount = Math.min(GESTURE_SHARE, before + given) + (1 - GESTURE_SHARE) * Math.min(1, rolled(roll) / ROLL_PX);
  return { amount: full || amount > 1 - 1e-9 ? 1 : amount, since, last: t, counts, given, before, roll };
}

/** A wheel event's zoom in pixels of a plain wheel, positive for in. */
export function wheelPx(e: Pick<WheelEvent, "deltaY" | "deltaMode" | "ctrlKey">): number {
  // Lines and pages as browsers scroll them; a trackpad pinch arrives as small steps with ctrlKey set.
  return -e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 700 : 1) * (e.ctrlKey && Math.abs(e.deltaY) < 50 ? 8 : 1);
}
