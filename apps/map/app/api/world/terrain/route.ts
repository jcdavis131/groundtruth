import { parseSceneWindow } from "@/lib/liveWorld/scene";
import { loadWorldTerrain } from "@/lib/liveWorld/terrainSource";
import { badRequest, ok, options } from "@/lib/server/respond";

export const maxDuration = 30;
export const OPTIONS = options;

export async function GET(request: Request) {
  const parsed = parseSceneWindow(new URL(request.url).searchParams);
  if ("error" in parsed) return badRequest(parsed.error);

  const terrain = await loadWorldTerrain(parsed.window);
  return ok(terrain.data, terrain);
}
