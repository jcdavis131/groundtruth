// What the page says, in one place and without a browser, so that it can be tested.

export type Look = "measured" | "estimated" | "guessed" | "invented";

/** The key to the "What is real?" view. The colours are the ones the engine paints with. */
export const LOOKS: { id: Look; colour: string; title: string; says: string }[] = [
  { id: "measured", colour: "#6de08f", title: "Mapped or measured", says: "Streets, outlines of buildings, heights somebody measured, water, trees on the map, the ground." },
  { id: "estimated", colour: "#ffb84a", title: "Estimated", says: "Heights worked out from the number of floors." },
  { id: "guessed", colour: "#ff8a3a", title: "Guessed", says: "Heights nobody has recorded: taken from the kind of building and its size." },
  { id: "invented", colour: "#f056d8", title: "Invented", says: "Fronts, windows, lamps, parked cars, street furniture, the shape of trees, people, and what you drive." },
];

export interface Trouble {
  svc: string;
  why: string;
  when: number;
  /** Seconds until the service is asked again. */
  again_s?: number;
}

const SERVICE: Record<string, "map" | "ground" | "picture" | "weather" | "aircraft"> = {
  blocks: "map",
  "arxiviq.com": "aircraft",
  "usgs-3dep": "ground",
  "terrain-tiles": "ground",
  "planetary-computer": "picture",
  nws: "weather",
  "open-meteo": "weather",
  "adsb.lol": "aircraft",
};

/** How long a failure is worth a word, milliseconds. */
const FRESH_MS = 25_000;

/**
 * One line about what is missing right now, or null. The services back each other up, so a failure is
 * only told when the player can see it: `loaded` is the share of the squares around them that are there.
 */
export function troubleLine(troubles: Trouble[], loaded: number, now: number, online = true): string | null {
  if (!online) return "You are offline. What is loaded stays, and you can keep walking in it.";
  if (loaded >= 0.75) return null;
  const kinds = new Set(troubles.filter((t) => now - t.when < Math.max(FRESH_MS, (t.again_s ?? 0) * 1000 + 5000)).map((t) => SERVICE[t.svc]));
  if (kinds.has("map")) return "The map service is busy. The city goes on as soon as it answers; until then you can move in what is here.";
  if (kinds.has("ground")) return "The height service does not answer, so the next streets are late and their ground is rough.";
  return null;
}

/** The one line on the picture. Being offline explains whatever else the engine or a service has to say, so it comes first. */
export function sayLine({ online, engine, trouble, note }: { online: boolean; engine?: string; trouble: string | null; note: string | null }): string | null {
  return (online ? engine : null) || trouble || note;
}

/** What to know about this place once, on arrival. */
export function placeLine(place: { us: boolean; empty: boolean; noStreet: boolean; silent?: boolean; heights?: "none" | "level" }): string | null {
  if (place.silent && place.heights) return "The height service does not answer. The city goes up in a moment, without its hills.";
  if (place.silent) return "No map service has answered, so there is no city around you yet. It goes up as soon as one does.";
  if (place.heights === "level") return "No height service has answered yet, so the city stands on level ground. Its hills come as soon as one does.";
  if (place.empty) return "Almost nothing is mapped here: there is only the open data's height of the ground. Far out at sea that can look like dry land; it is not.";
  if (place.noStreet) return "There is no street near this spot, so you stand on open ground.";
  if (!place.us) return "The open heights are coarse here: hills are right, small steps are not.";
  return null;
}

/** "Downtown, Austin" from the geocoder's long line, or null. `street` is the one on the sign already. */
export function districtOf(line: string | undefined, street: string | null): string | null {
  if (!line) return null;
  const all = line.split(",").map((s) => s.trim()).filter(Boolean);
  // Off the end: the country, then what has a digit in it (a postcode).
  const parts = all.slice(0, -1);
  while (parts.length && /\d/.test(parts[parts.length - 1])) parts.pop();
  const county = parts.findIndex((s) => /\b(County|Parish|Census Area)$/.test(s));
  const at = street ? parts.lastIndexOf(street) : -1;
  // The first name after the street is the smallest district; with no street known, skip the thing itself.
  const rest = parts.slice(at >= 0 ? at + 1 : 1, county > 0 ? county : undefined).filter((s) => !/\d|^Community Board|Township$/.test(s));
  if (!rest.length) return null;
  const city = county > 0 ? rest[rest.length - 1] : rest[Math.min(rest.length - 1, 2)];
  return rest[0] === city ? city : `${rest[0]}, ${city}`;
}

/** "10:30" at a place, from its longitude: the sun's own clock is the only one known everywhere without a service. */
export function sunClock(time: number, lon: number): string {
  const d = new Date(time + lon * 240_000);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

/** The moment at which the sun's clock shows `minutes` after midnight, on the day it is there now. */
export function atSunClock(now: number, lon: number, minutes: number): number {
  const day = 86_400_000;
  const local = now + lon * 240_000;
  return Math.floor(local / day) * day + minutes * 60_000 - lon * 240_000;
}

export interface Weather {
  temp_c?: number | null;
  rain_mm_h?: number;
  snow?: boolean;
  fog?: boolean;
  /** Percent of the sky. */
  cloud?: number;
  wind_ms?: number;
  source?: string;
}

export function weatherLine(w: Weather | null): string {
  if (!w) return "No weather yet, so the sky is calm";
  const sky = w.fog ? "fog" : w.snow ? "snow" : (w.rain_mm_h ?? 0) > 0 ? "rain" : (w.cloud ?? 0) > 70 ? "clouds" : (w.cloud ?? 0) > 30 ? "some clouds" : "clear";
  return w.temp_c == null ? sky : `${Math.round(w.temp_c)} °C, ${sky}`;
}

export const metres = (m: number) => (m < 95 ? `${Math.max(5, Math.round(m / 5) * 5)} m` : m < 950 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`);

const WINDS = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"];
export const compassWord = (deg: number) => WINDS[Math.round((((deg % 360) + 360) % 360) / 45) % 8];

/** Where the engine has a building's height from. */
export const heightFrom = (src: string) => (src === "map" ? "height recorded on the map" : src === "floors" ? "height worked out from its floors" : "height guessed from its size and its neighbours");
