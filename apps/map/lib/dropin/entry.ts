// "Drop in at <place>" under a place the search found.

import { canDropAt, DROP_MAX_HEIGHT_M } from "./city";
import { dropInPage } from "./setting";
import type { Spot } from "./url";

/** The words and the spot for a found place, or null. `height` is how high the map would frame it. */
export function dropEntry({ name, lat, lon }: Spot & { name: string }, height: number): { label: string; spot: Spot } | null {
  // A place the size of a city or smaller has a middle worth landing in; a country has not.
  if (!dropInPage() || !(height <= DROP_MAX_HEIGHT_M) || !canDropAt({ lat, lon })) return null;
  return { label: `Drop in at ${name.split(",")[0].trim()}`, spot: { lat, lon } };
}
