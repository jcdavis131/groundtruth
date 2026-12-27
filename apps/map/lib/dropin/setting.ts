// Drop in: the hand-off from the globe to the street.
//
// By default it opens the page this app serves itself at /drop (public/drop). One server-side
// setting sends it to the separate game at /breakwater instead: BREAKWATER_ORIGIN, the https
// origin (no path) that serves the built game. next.config.ts reads it when the app starts or
// builds, so a change needs a new build. Unset or invalid means no rewrite and the page. The
// browser never learns the origin: next.config.ts hands it BREAKWATER_DROP_IN, "1" for the game
// or "page", from the same reading, so the link and the rewrite always agree.

/** Where the game is served on this site; the origin serves it at the same path. */
export const GAME_PATH = "/breakwater";
/** The game's own page. Named in full: Next takes the slash off /breakwater/, and the page's relative links with it. */
export const GAME_PAGE = `${GAME_PATH}/index.html`;
/** The page this app serves. Named in full: a folder in public/ has no index of its own. */
export const PAGE_PATH = "/drop/index.html";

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

/** The short address leads to the game's page, for now and not for good. The query goes along. */
export function breakwaterRedirects(raw: string | undefined): Array<{ source: string; destination: string; permanent: false }> {
  return breakwaterOrigin(raw) ? [{ source: GAME_PATH, destination: GAME_PAGE, permanent: false }] : [];
}

/** Whether this build offers "Drop in". Next replaces the variable with its value at build time. */
export function dropInOn(): boolean {
  return process.env.BREAKWATER_DROP_IN === "1" || process.env.BREAKWATER_DROP_IN === "page";
}

/** The game takes any spot on Earth; the page has limits near the poles and at the 180 degree line (./city). */
export function dropInAnywhere(): boolean {
  return process.env.BREAKWATER_DROP_IN === "1";
}

/** Whether "Drop in" is this app's own page. Its further ways in (search, chooser, shared links) are not for the separate game. */
export function dropInPage(): boolean {
  return dropInOn() && !dropInAnywhere();
}

/** What "Drop in" opens in this build. */
export function dropInPath(): string {
  return dropInAnywhere() ? GAME_PAGE : PAGE_PATH;
}
