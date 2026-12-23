// The name of the district a visitor of the city page stands in: "Soho, London".
//
// It comes from OpenStreetMap's Nominatim, a free service that wants no more than one question a second from us,
// and people who search for an address stand in the same line. A name on a sign is a convenience, so:
//   - it is asked for an 800 m square, never for a place on a street, and the answer is kept for a month,
//     by the host's CDN and its shared cache for everybody and by this process;
//   - it is asked only when nobody has searched for a moment (gateFreeMs), and gives up rather than wait in line;
//   - this process asks no more than DISTRICT.hourMost of them in an hour, whoever and however many drive.
// Without an answer the sign shows the street and the direction, and the next square is another chance.
//
// The map of a square (lib/world/block) holds no name of a district: its question asks for what is drawn.

import { unstable_cache } from "next/cache";
import { cached } from "@/lib/server/cache";
import { gateFreeMs, polite, UpstreamError, upstreamJson } from "@/lib/server/upstream";
import { BLOCK_M, fromUtm, GROUP, type GroupId } from "./block/grid";
import { BlockError, Rest } from "./block/sources";

export const DISTRICT = {
  /** Questions to the service in any hour, a sixth of them at once. */
  hourMost: 120,
  /** The line of the people who search must have been empty this long. */
  freeMs: 2_000,
  /** How long to look for such a moment. */
  waitMs: 8_000,
  keepS: 30 * 86_400,
} as const;
/** The same gate as /api/geocode: one question at a time for the whole process. */
const GATE = "nominatim";

const SMALL = ["neighbourhood", "quarter", "suburb", "borough", "city_district"];
const TOWN = ["city", "town", "village", "municipality"];

/** "Downtown, Austin" from the service's answer, "Boulder" where no district is known, else null. */
export function districtName(reply: unknown): string | null {
  const address = (reply as { address?: Record<string, unknown> } | null)?.address ?? {};
  const first = (keys: string[]) => keys.map((k) => address[k]).find((v): v is string => typeof v === "string" && v !== "" && v.length <= 80 && !/\bCommunity Board\b|Township$/.test(v));
  const [small, town] = [first(SMALL), first(TOWN)];
  return small && town && small !== town ? `${small}, ${town}` : (small ?? town ?? null);
}

export interface District { name: string | null; at: number; url: string }

const rest = new Rest(DISTRICT.hourMost);

async function ask(g: GroupId): Promise<District> {
  const later = () => new BlockError(503, "The name of this district is not known yet.", Math.max(30, Math.ceil((rest.openAt() - Date.now()) / 1000)));
  for (const ends = Date.now() + DISTRICT.waitMs; ; ) {
    if (rest.openAt() > Date.now()) throw later();
    if (gateFreeMs(GATE) >= DISTRICT.freeMs) break;
    if (Date.now() >= ends) throw later();
    await new Promise((r) => setTimeout(r, 500));
  }
  const side = GROUP * BLOCK_M;
  const [lon, lat] = fromUtm((g.gx + 0.5) * side, (g.gy + 0.5) * side, g.epsg);
  const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`;
  rest.spend();
  try {
    const reply = await polite(GATE, 1100, 60_000, () => upstreamJson(GATE, url, { timeoutMs: 10_000 }));
    rest.good();
    return { name: districtName(reply), at: Date.now(), url };
  } catch (error) {
    rest.bad(error);
    console.warn(`world.district status=${error instanceof UpstreamError ? error.status : "failed"}`);
    throw later();
  }
}

/** The district at the middle of an 800 m square; a BlockError when it cannot be asked now. */
export async function districtOf(g: GroupId): Promise<District> {
  const key = `${g.epsg}/${g.gx}/${g.gy}`;
  const make = process.env.VERCEL === "1" ? unstable_cache(() => ask(g), ["world-district-1", key], { revalidate: DISTRICT.keepS }) : () => ask(g);
  return (await cached(`district:${key}`, DISTRICT.keepS * 1000, make)).value;
}

/** For tests: a full hour's share and no rest. */
export const forgetDistricts = () => rest.clear();
