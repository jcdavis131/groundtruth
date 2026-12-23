// The city engine as this site sees it. The engine itself is a built program in public/city (see NOTICE.txt there):
// it owns the canvas and knows nothing of React; everything it has to say comes through `say`.

import files from "@/public/city/files.json";
import type { Arrival } from "@/lib/dropin/cityUrl";
import type { Weather } from "./words";

export type Travel = 0 | 1 | 2 | 3 | 4 | 5 | 6;
export const FOOT = 0, PARACHUTE = 1, CAR = 2, BOAT = 3, PLANE = 4, HELI = 5, KITE = 6;

export interface DropState {
  mode: "walk" | "car" | "boat" | "plane" | "heli";
  kmh: number;
  first: boolean;
  offer: string;
  note: string;
  gait?: string;
  /** Metres above the ground, for everything that flies. */
  height?: number;
  stalled?: number;
  street: string | null;
  lat: number;
  lon: number;
  x: number;
  y: number;
  /** True heading, degrees. */
  heading: number;
  above: number;
  /** Share of the squares within 150 m that are there. */
  loaded: number;
  empty: boolean;
  /** "level": no height service has answered, so the ground is made level until one does. */
  level: "measured" | "first" | "level" | "none";
}

export interface TouchState {
  stick?: [number, number, number, number];
  span?: number;
  /** label, x, y, radius in CSS pixels, 1 for a lever */
  buttons?: [string, number, number, number, 0 | 1][];
}

export interface Credit {
  text: string;
  url: string;
}

export interface SkyNews {
  sun: { azimuth: number; altitude: number };
  weather: Weather | null;
  time: number;
  mode: "day" | "now" | "set";
  /** The sun is not where it is this minute. */
  moved: boolean;
  lat: number;
  lon: number;
}

export type News =
  | ["phase", { phase: "loading"; step: "engine" | "place" } | { phase: "dive"; us: boolean } | { phase: "play"; street: string | null; found?: boolean; silent?: boolean; empty: boolean; /** Out of reach: nothing is up yet for want of them, or it stands on made ground. */ heights?: "none" | "level"; /** What is true of the heights here, a sentence for the player. */ ground?: string | null }]
  | ["progress", { engine: number }]
  | ["dive", { line: string | null; above: number; cells: number; late: number }]
  | ["state", DropState]
  | ["touch", TouchState]
  | ["sky", SkyNews]
  | ["credits", { credits: Credit[]; invented: string; us: boolean }]
  | ["trouble", { svc: string; why: string; again_s?: number }]
  /** A trip that did not arrive. The city before it is gone; `pose` gives the place that was wanted. */
  | ["failed", { text: string; lat: number; lon: number }]
  | ["note", { text: string }]
  | ["paused", { paused: boolean }]
  | ["hidden" | "lost", object]
  | ["fault" | "broken", { text: string }];

export type Point = [number, number];

export interface PlanSquare {
  key: string;
  version: number;
  cx: number;
  cy: number;
  streets: { name: string; cls: string; w: number; cars: boolean; level: number; line: Point[] }[];
  buildings: { id: string; name?: string; ring: Point[]; top: number; base: number; src: string }[];
  water: { rings: Point[][] }[];
  parks: Point[][];
}

export interface Plan {
  cells: PlanSquare[];
  at: Point;
  /** Heading on the grid, degrees. */
  heading: number;
  ll(x: number, y: number): [number, number];
  xy(lat: number, lon: number): Point;
  aircraft: { x: number; y: number; z: number; heading: number; name?: string; type?: string }[];
}

export interface Seen {
  id: string;
  name?: string;
  top: number;
  base: number;
  /** Where its height is from. */
  src: string;
  use?: string;
  year?: string | number;
  floors?: number;
  d: number;
}

export interface Game {
  /** Never rejects: a trip that fails is told as news ("failed") and is false here. */
  go(lat: number, lon: number, arrival?: Partial<Arrival>): Promise<boolean>;
  hop(x: number, y: number): Promise<boolean> | void;
  travel(how: Travel): boolean;
  act(name: "jump" | "use" | "view" | "assist" | "reset"): void;
  unstick(): void;
  skip(): void;
  pause(on: boolean): void;
  sources(on: boolean): void;
  calm(on: boolean): void;
  /** "day", "now" or a moment. */
  time(t: "day" | "now" | number): void;
  plan(): Plan | null;
  /** Where the player is, or on the way there and after a failed trip where they wanted to go. */
  pose(): { lat: number; lon: number; hd: number } | null;
  lookingAt(): Seen | null;
  /** Where a place is in the picture, in CSS pixels, or null when it is behind the player. */
  project(lat: number, lon: number, up?: number): { x: number; y: number; d: number } | null;
  stats(): unknown;
  close(): void;
}

export interface Mount {
  lat: number;
  lon: number;
  arrival: Arrival;
  phone: boolean;
  calm: boolean;
  quality: "high" | "low";
  base: string;
  site: string;
  time: "day" | "now";
  say(...news: News): void;
}

interface Engine {
  mountDrop(canvas: HTMLCanvasElement, options: Mount): Promise<Game | null>;
}

export const ENGINE_BASE = "/city/";
/** The hash in the address: a new build is a new address, whatever a cache remembers. */
export const ENGINE_URL = `${ENGINE_BASE}drop.js?v=${files.files["drop.js"].sha256.slice(0, 12)}`;

/** Loaded when the page runs, never bundled: the engine is a file of its own and stays one. */
export async function loadEngine(url = ENGINE_URL): Promise<Engine> {
  return (await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ url)) as Engine;
}

/** What this browser lacks, in words, or null. Asked before anything big is fetched. */
export function unfit(w: { WebAssembly?: unknown; WebGL2RenderingContext?: unknown }): string | null {
  if (typeof w.WebAssembly !== "object") return "This browser cannot run WebAssembly, which the city needs.";
  if (typeof w.WebGL2RenderingContext !== "function") return "This browser has no WebGL 2, which the city needs to draw.";
  return null;
}
