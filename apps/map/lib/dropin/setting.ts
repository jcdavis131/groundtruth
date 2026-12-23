// Drop in: the hand-off from the globe to the street.
//
// By default it opens the page this app serves itself at /drop (public/drop). One server-side
// setting sends it to the separate game at /breakwater instead: BREAKWATER_ORIGIN, the https
// origin (no path) that serves the built game. next.config.ts reads it when the app starts or
// builds, so a change needs a new build. Unset or invalid means no rewrite and the page. The
// browser never learns the origin: next.config.ts hands it BREAKWATER_DROP_IN, "1" for the game
// or "page", from the same reading, so the link and the rewrite always agree.
//
// A second page can stand beside it: /city, for any city on Earth (app/(drop)/city, public/city).
// DROP_IN=1 at build time adds it, and the browser and the server are then told "city": outside the
// contiguous US Drop in opens /city, inside it what US_PAGE says. Without DROP_IN nothing of it is
// there: /city, /api/world/block and /api/world/district answer 404 and the map is the one it was. With BREAKWATER_ORIGIN
// set the game takes every spot, as before, and DROP_IN changes nothing.

/** Where the game is served on this site; the origin serves it at the same path. */
export const GAME_PATH = "/breakwater";
/** The page this app serves. Named in full: a folder in public/ has no index of its own. */
export const PAGE_PATH = "/drop/index.html";
/** The page for any city. Its link is made in ./cityUrl. */
export const CITY_PATH = "/city";
/** What opens inside the contiguous US in a build with DROP_IN=1: "drop" is PAGE_PATH, "city" is CITY_PATH. This line alone decides. */
export const US_PAGE = "drop" as "drop" | "city";

/** The setting as an origin, or null when it is unset or anything but a plain https origin. */
export function breakwaterOrigin(raw: string | undefined): string | null {
  const text = raw?.trim().toLowerCase();
  // Host letters, digits, dots, dashes and a port: the rewrite's destination is a pattern, in
  // which characters such as * and ( mean something else.
  const m = text ? /^(https:\/\/[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d{1,5})?)\/?$/.exec(text) : null;
  if (!m) return null;
  try {
    return new URL(m[1]).origin;
  } catch {
    return null;
  }
}

/** The rewrites next.config.ts serves: none when the setting is off. */
export function breakwaterRewrites(raw: string | undefined): Array<{ source: string; destination: string }> {
  const origin = breakwaterOrigin(raw);
  if (!origin) return [];
  return [GAME_PATH, `${GAME_PATH}/:path*`].map((source) => ({ source, destination: `${origin}${source}` }));
}

/** The city page's files (public/city) lie in public/ in every build; without the page nobody is served one. */
export function hiddenCity(mode: "1" | "page" | "city"): Array<{ source: string; destination: string }> {
  return mode === "city" ? [] : [{ source: `${CITY_PATH}/:path+`, destination: "/_no-city" }];
}

/** What next.config.ts writes into the build as BREAKWATER_DROP_IN, from BREAKWATER_ORIGIN and DROP_IN. */
export function dropInMode(origin: string | undefined, dropIn: string | undefined): "1" | "page" | "city" {
  if (breakwaterOrigin(origin)) return "1";
  return /^(1|true)$/i.test(dropIn?.trim() ?? "") ? "city" : "page";
}

/** Whether this build offers "Drop in". Next replaces the variable with its value at build time. */
export function dropInOn(): boolean {
  return process.env.BREAKWATER_DROP_IN === "1" || process.env.BREAKWATER_DROP_IN === "page" || cityOn();
}

/** Whether this build has the page for any city, with its routes and its ways in on the map. */
export function cityOn(): boolean {
  return process.env.BREAKWATER_DROP_IN === "city";
}

/** The page has streets and ground heights for the contiguous US only; the game takes any spot on Earth. */
export function dropInAnywhere(): boolean {
  return process.env.BREAKWATER_DROP_IN === "1";
}

/** What "Drop in" opens in this build. */
export function dropInPath(): string {
  return dropInAnywhere() ? `${GAME_PATH}/` : PAGE_PATH;
}
