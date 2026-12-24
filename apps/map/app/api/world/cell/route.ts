// One cell of about 1 km, anywhere on Earth, for Drop in: streets, buildings, water, green and trees from
// OpenStreetMap, or the ground heights. The reply, the grid and the caching: lib/world/cell/README.md.
//
//   /api/world/cell?cx=-6218&cy=4528               the scene
//   /api/world/cell?cx=-6218&cy=4528&part=ground   the ground
//
// The route takes a cell and nothing else: no coordinates, no address, no box.

import { preferIpv4 } from "@/lib/server/net";
import { badRequest, CORS, options, withCors } from "@/lib/server/respond";
import { parseCellRequest } from "@/lib/world/cell/grid";
import { buildCell, visitorOf } from "@/lib/world/cell/service";
import { CellError } from "@/lib/world/cell/sources";

export const maxDuration = 60;
export const OPTIONS = options;

preferIpv4();

const failure = (status: number, error: string, retryAfterS: number) =>
  withCors(Response.json({ error, retryAfterS }, { status, headers: { "cache-control": "no-store", "retry-after": String(retryAfterS) } }));

export async function GET(request: Request) {
  const asked = parseCellRequest(new URL(request.url).searchParams);
  if ("error" in asked) return badRequest(asked.error);
  try {
    const { body, cacheControl } = await buildCell(asked.cell, asked.part, visitorOf(request));
    return new Response(body, { headers: { ...CORS, "content-type": "application/json", "cache-control": cacheControl } });
  } catch (error) {
    if (error instanceof CellError) return failure(error.status, error.message, error.retryAfterS);
    console.error("world.cell", error);
    return failure(502, "This cell could not be built.", 10);
  }
}
