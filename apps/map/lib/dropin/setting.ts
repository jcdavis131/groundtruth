// Drop in: from the globe down into the city, on this site's own /drop page.
//
// One setting turns the whole feature on: DROP_IN=1 when the app is built. next.config.ts reads it
// and writes the answer into the browser's and the server's code alike, so the button, the page
// and the block service are always on or off together, and a change needs a new build. Anything
// else than 1 or true is off: no button, no page, no route.

/** The page that shows the city. Its link is made in ./url. */
export const DROP_PATH = "/drop";

/** What next.config.ts writes into the build: "1" or nothing. */
export function dropInSetting(raw: string | undefined): "1" | "" {
  return /^(1|true)$/i.test(raw?.trim() ?? "") ? "1" : "";
}

/** Whether this build has Drop in. Next replaces the variable with its value when it builds. */
export function dropInOn(): boolean {
  return process.env.DROP_IN === "1";
}
