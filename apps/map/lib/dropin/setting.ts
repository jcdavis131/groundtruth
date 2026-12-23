// Drop in: the hand-off from the globe to the game at /breakwater.
//
// One server-side setting turns it on: BREAKWATER_ORIGIN, the https origin (no path) that serves
// the built game. next.config.ts reads it when the app starts or builds, so a change needs a new
// build. Unset or invalid means no rewrite and no button. The browser never learns the origin:
// next.config.ts hands it BREAKWATER_DROP_IN, "1" or empty, from the same reading, so the button
// and the rewrite are always on or off together.

/** Where the game is served on this site; the origin serves it at the same path. */
export const GAME_PATH = "/breakwater";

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

/** Whether this build offers "Drop in". Next replaces the variable with its value at build time. */
export function dropInOn(): boolean {
  return process.env.BREAKWATER_DROP_IN === "1";
}
