// Places the site's geocoder found, read with care: an answer of another shape is a fault, not "nothing found".

export interface Hit { name: string; lat: number; lon: number }

/** The list inside `{ source, cacheAge, data }`, which every route of this site answers with. */
export function listOf(json: unknown): any[] { // eslint-disable-line @typescript-eslint/no-explicit-any -- each reader checks its own fields
  const data = (json as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) throw new Error("not an answer of this site's routes");
  return data;
}

export function hitsOf(json: unknown): Hit[] {
  return listOf(json).filter((h): h is Hit => typeof h?.name === "string" && Number.isFinite(h.lat) && Number.isFinite(h.lon)).map(({ name, lat, lon }) => ({ name, lat, lon }));
}
