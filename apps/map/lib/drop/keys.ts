// Which key does what in the page. The keys that move the player belong to the engine and are listed only for the help.

import type { DropUi, Panel } from "./store";

export type Doing = Panel | "back" | "close" | "pause" | "sources";

const PAGE_KEYS: Record<string, Doing> = { KeyM: "map", KeyL: "search", Slash: "search", KeyN: "notes", KeyO: "settings", KeyH: "help", KeyE: "sources", KeyP: "pause" };

type Press = Pick<KeyboardEvent, "code" | "key" | "ctrlKey" | "metaKey" | "altKey" | "repeat"> & { target: EventTarget | null };

export function typing(target: EventTarget | null): boolean {
  const t = target as { tagName?: string; isContentEditable?: boolean; type?: string } | null;
  return !!t && (t.isContentEditable === true || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || (t.tagName === "INPUT" && t.type !== "range" && t.type !== "checkbox"));
}

export function keyFor(e: Press, s: Pick<DropUi, "phase" | "panel" | "paused">): Doing | null {
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return null;
  if (e.key === "Escape") return s.phase !== "play" ? "back" : s.panel ? "close" : "pause";
  if (typing(e.target) || s.phase !== "play") return null;
  if (s.paused) return e.code === "KeyP" ? "pause" : null;
  return e.key === "?" ? "help" : (PAGE_KEYS[e.code] ?? null);
}

/** The help, in one glance. */
export const HELP: { title: string; keys: [string[], string][] }[] = [
  { title: "On foot", keys: [[["W", "A", "S", "D"], "Walk"], [["Mouse"], "Look (click first), or the arrow keys"], [["Shift"], "Run"], [["Space"], "Jump, climb, open the parachute"]] },
  { title: "Get going", keys: [[["G"], "Car"], [["F"], "Plane"], [["X"], "Helicopter"], [["K"], "Kite on your back, Shift to rush"], [["B"], "Boat, on water"], [["Q"], "Get in, get out, jump out"], [["R"], "Put me back on my feet or wheels"]] },
  { title: "In the air", keys: [[["W", "S"], "Faster, slower"], [["A", "D"], "Turn"], [["Space"], "Up"], [["C"], "Down"]] },
  { title: "See", keys: [[["V"], "My eyes, or from behind"], [["E"], "What is real, estimated or invented"], [["M"], "Map"], [["L"], "Search a place"], [["N"], "Notes on what is around"], [["O"], "Settings"], [["P"], "Pause"]] },
];

export const TOUCH_HELP: [string, string][] = [
  ["Left thumb", "Walk or steer. Push further to run."],
  ["Right thumb", "Look around"],
  ["Round buttons", "Jump, get in, climb, throttle: what makes sense right now"],
  ["Travel", "Car, plane, helicopter, kite, boat or on foot"],
];
