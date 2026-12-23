import { dropInOn } from "@/lib/dropin/setting";
import { freshForS, keepAtEdge } from "@/lib/liveWorld/edge";
import { parseSceneWindow } from "@/lib/liveWorld/scene";
import { SCENE_BUILDINGS_CACHED_NOTE, SCENE_BUILDINGS_UNAVAILABLE_NOTE, SCENE_CACHED_NOTE } from "@/lib/liveWorld/sceneNotices";
import { loadWorldScene, SCENE_TTL_MS, SceneSourceError } from "@/lib/liveWorld/sceneSource";
import { badRequest, ok, options, withCors } from "@/lib/server/respond";
import { jsonError } from "@/lib/server/upstream";

const NOT_KEPT = [SCENE_CACHED_NOTE, SCENE_BUILDINGS_CACHED_NOTE, SCENE_BUILDINGS_UNAVAILABLE_NOTE];

export const maxDuration = 50;
export const OPTIONS = options;

export async function GET(request: Request) {
  const parsed = parseSceneWindow(new URL(request.url).searchParams);
  if ("error" in parsed) return badRequest(parsed.error);

  try {
    const scene = await loadWorldScene(parsed.window);
    // The CDN header belongs to Drop in: a build without it answers exactly as before.
    const complete = dropInOn() && !scene.data.notes.some((note) => NOT_KEPT.includes(note));
    return keepAtEdge(ok(scene.data, scene), complete, freshForS(scene.provenance, SCENE_TTL_MS));
  } catch (error) {
    if (error instanceof SceneSourceError) return withCors(Response.json({ error: error.message }, { status: error.status }));
    return withCors(jsonError(error, "OpenStreetMap could not load this scene."));
  }
}
