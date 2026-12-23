import { dropInOn } from "@/lib/dropin/setting";
import { freshForS, keepAtEdge } from "@/lib/liveWorld/edge";
import { parseSceneWindow } from "@/lib/liveWorld/scene";
import { loadWorldTerrain, TERRAIN_TTL_MS } from "@/lib/liveWorld/terrainSource";
import { badRequest, ok, options } from "@/lib/server/respond";

export const maxDuration = 30;
export const OPTIONS = options;

export async function GET(request: Request) {
  const parsed = parseSceneWindow(new URL(request.url).searchParams);
  if ("error" in parsed) return badRequest(parsed.error);

  const terrain = await loadWorldTerrain(parsed.window);
  // The CDN header belongs to Drop in: a build without it answers exactly as before.
  return keepAtEdge(ok(terrain.data, terrain), dropInOn() && terrain.data.status === "ready", freshForS(terrain.provenance, TERRAIN_TTL_MS));
}
