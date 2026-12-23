// The name of the district around a square of the city page, for the sign: lib/world/district.ts says how
// seldom the public service behind it is asked, and why.
//
//   /api/world/district?epsg=32614&bx=1552&by=8372     the 800 m square that holds this 400 m square

import { cityOn } from "@/lib/dropin/setting";
import { source } from "@/lib/provenance/sources";
import { provenance } from "@/lib/provenance/types";
import { preferIpv4 } from "@/lib/server/net";
import { badRequest, ok, options, withCors } from "@/lib/server/respond";
import { BLOCK_M, GROUP, groupOf, parseBlockRequest } from "@/lib/world/block/grid";
import { BlockError } from "@/lib/world/block/sources";
import { DISTRICT, districtOf } from "@/lib/world/district";

export const maxDuration = 30;
export const OPTIONS = options;

preferIpv4();

const failure = (status: number, error: string, retryAfterS?: number) =>
  withCors(Response.json({ error, ...(retryAfterS ? { retryAfterS } : {}) }, { status, headers: { "cache-control": "no-store", ...(retryAfterS ? { "retry-after": String(retryAfterS) } : {}) } }));

export async function GET(request: Request) {
  if (!cityOn()) return failure(404, "Not found");
  const q = new URL(request.url).searchParams;
  const asked = parseBlockRequest(q);
  if ("error" in asked) return badRequest(asked.error);
  if (asked.kind !== "block" || q.has("stage")) return badRequest("Ask for one square of the grid: epsg=32614&bx=1552&by=8372.");
  const g = groupOf(asked.block);
  try {
    const { name, at, url } = await districtOf(g);
    const reply = ok({ schema: "arxiviq.district/1", epsg: g.epsg, bx: g.gx * GROUP, by: g.gy * GROUP, sizeM: GROUP * BLOCK_M, name }, {
      provenance: [provenance(source("openstreetmap"), {
        kind: "published", upstreamUrl: url, retrievedAt: new Date(at).toISOString(), seriesId: "Nominatim, reverse",
        notes: ["Read at the middle of the square; near its edge another district can begin."],
      })],
    });
    reply.headers.set("cache-control", `public, max-age=86400, s-maxage=${DISTRICT.keepS}, stale-while-revalidate=${DISTRICT.keepS}`);
    return reply;
  } catch (error) {
    if (error instanceof BlockError) return failure(error.status, error.message, error.retryAfterS);
    console.error("world.district", error);
    return failure(502, "The name of this district could not be read.", 60);
  }
}
