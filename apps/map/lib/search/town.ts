// Which of a geocoder's answers is a town with a street in its middle. The first answer to "Singapore" is the
// country and to "Mexico City" the state around it: their middles are a forest and a hillside 12 km off.

export interface Found { name: string; lat: number; lon: number; type?: string; bbox?: [number, number, number, number] }

/** OpenStreetMap's words for a settlement, as Nominatim gives them (`addresstype`). */
const TOWN = new Set(["city", "town", "municipality", "village", "hamlet"]);
/** Its words for what is made of many: nobody means its middle. */
const AREA = new Set(["continent", "country", "state", "province", "region", "state_district", "county", "archipelago"]);
/** An area smaller than this, in degrees, is a city's own: the region of Brussels, a city state. */
const OWN_DEG = 1;

const isTown = (h: Found) => TOWN.has(h.type ?? "");
/** A hamlet called France is not what France means. */
const isLarge = (h: Found) => isTown(h) && h.type !== "village" && h.type !== "hamlet";
/** A country, a state, a county: there is no landing "at" it. */
export const isArea = (h: Found) => AREA.has(h.type ?? "");
export const shortName = (h: Pick<Found, "name">) => h.name.split(",")[0].trim();

/** The town that was asked for: the first answer, or the town of that name within it when it is an area. Null for a sight, a street, or a country that is no town. */
export function townOf<T extends Found>(hits: readonly T[]): T | null {
  const first = hits[0];
  if (!first) return null;
  if (isTown(first)) return first;
  if (!isArea(first) || !first.bbox) return null;
  const [w, s, e, n] = first.bbox;
  const small = e - w < OWN_DEG && n - s < OWN_DEG;
  return hits.find((h) => isLarge(h) && h.lon >= w && h.lon <= e && h.lat >= s && h.lat <= n && (small || shortName(h) === shortName(first))) ?? null;
}

/** The answers one can land at: the town that was asked for first, no countries, states or counties. */
export function landings<T extends Found>(hits: readonly T[]): T[] {
  const town = townOf(hits);
  return [...(town ? [town] : []), ...hits.filter((h) => h !== town && !isArea(h))];
}
