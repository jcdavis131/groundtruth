import { parseSceneWindow } from "@/lib/liveWorld/scene";
import { loadWorldScene, SceneSourceError } from "@/lib/liveWorld/sceneSource";
import { badRequest, ok, options, withCors } from "@/lib/server/respond";
import { jsonError } from "@/lib/server/upstream";

export const maxDuration = 25;
export const OPTIONS = options;

export async function GET(request: Request) {
  const parsed = parseSceneWindow(new URL(request.url).searchParams);
  if ("error" in parsed) return badRequest(parsed.error);

  try {
    const scene = await loadWorldScene(parsed.window);
    return ok(scene.data, scene);
  } catch (error) {
    if (error instanceof SceneSourceError) return withCors(Response.json({ error: error.message }, { status: error.status }));
    return withCors(jsonError(error, "OpenStreetMap could not load this scene."));
  }
}
