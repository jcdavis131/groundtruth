// One 400 m square of any city on Earth, for Drop in: OpenStreetMap elements and ground heights.
// The reply, the grid and the caching are described in lib/world/block/README.md.
//
//   /api/world/block?epsg=32614&bx=1552&by=8372               the map and the first ground
//   /api/world/block?epsg=32614&bx=1552&by=8372&stage=first   the first ground alone
//   /api/world/block?epsg=32614&bx=1552&by=8372&stage=fine    the fine ground (USGS 3DEP)
//   /api/world/block?near=NE&epsg=32614&bx=1552&by=8372       the squares to ask for next
//   /api/world/block?epsg=32618&fx=292&fy=2253                the skyline of 2 km: what stands 28 m and higher
//
// The route takes a place on the grid and nothing else: no coordinates, no address, no box. The CDN keeps
// by address, so a square has one: the forms above, in that order. Another order is sent there.

import { cityOn } from "@/lib/dropin/setting";
import { preferIpv4 } from "@/lib/server/net";
import { badRequest, CORS, ok, options, withCors } from "@/lib/server/respond";
import { blockQuery, nearBlocks, parseBlockRequest } from "@/lib/world/block/grid";
import { buildBlock, buildFar, visitorOf } from "@/lib/world/block/service";
import { BlockError } from "@/lib/world/block/sources";

export const maxDuration = 60;
export const OPTIONS = options;

preferIpv4();

const failure = (status: number, error: string, retryAfterS?: number) =>
  withCors(Response.json({ error, ...(retryAfterS ? { retryAfterS } : {}) }, { status, headers: { "cache-control": "no-store", ...(retryAfterS ? { "retry-after": String(retryAfterS) } : {}) } }));

export async function GET(request: Request) {
  if (!cityOn()) return failure(404, "Not found");
  const { search, searchParams } = new URL(request.url);
  const asked = parseBlockRequest(searchParams);
  if ("error" in asked) return badRequest(asked.error);
  const query = `?${blockQuery(asked)}`;
  if (search !== query) return new Response(null, { status: 308, headers: { ...CORS, location: `/api/world/block${query}`, "cache-control": "public, max-age=86400" } });
  if (asked.kind === "near") {
    const blocks = nearBlocks(asked.block, asked.near, asked.ahead).map(({ epsg, bx, by, ring }) => ({ bx, by, ring, url: `/api/world/block?${blockQuery({ kind: "block", block: { epsg, bx, by }, stage: "block" })}` }));
    return ok({ schema: "arxiviq.block-list/1", ...asked.block, near: asked.near, ahead: asked.ahead, blocks }, { ttlS: 86_400 });
  }
  try {
    const { body, cacheControl } = await (asked.kind === "far" ? buildFar(asked.far, visitorOf(request)) : buildBlock(asked.block, asked.stage, visitorOf(request)));
    return new Response(body, { headers: { ...CORS, "content-type": "application/json", "cache-control": cacheControl } });
  } catch (error) {
    if (error instanceof BlockError) return failure(error.status, error.message, error.retryAfterS);
    console.error("world.block", error);
    return failure(502, "This square could not be built.", 10);
  }
}
