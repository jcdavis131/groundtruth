import { describe, expect, it, vi } from "vitest";
import type { ScenePoint } from "./scene";
import { buildSceneQuery, parseSceneGeometry, readSceneJson, SCENE_LIMITS } from "./sceneSource";

const SNAPSHOT_AT = "2026-12-05T14:45:32Z";
const FETCHED_AT = Date.parse("2026-12-05T14:46:00Z");
const START: ScenePoint = [-85.77, 38.28];
const SHARED: ScenePoint = [-85.76, 38.29];
const END: ScenePoint = [-85.75, 38.28];
const RING: ScenePoint[] = [START, SHARED, END, START];

function way(id: number, nodes: number[], points: ScenePoint[], tags: Record<string, string> = { highway: "residential" }) {
  return { id, type: "way", nodes, geometry: points.map(([lon, lat]) => ({ lon, lat })), tags };
}

function reply(elements: unknown[] = []) {
  return { version: 0.6, osm3s: { timestamp_osm_base: SNAPSHOT_AT }, elements };
}

describe("Overpass scene query", () => {
  it("queries roads and optional footprints separately with bounded geometry and query time", () => {
    const box = [-85.77, 38.28, -85.75, 38.30] as const;
    const roads = buildSceneQuery([...box], "roads");
    const buildings = buildSceneQuery([...box], "buildings");
    for (const query of [roads, buildings]) {
      expect(query).toContain("(38.2800000,-85.7700000,38.3000000,-85.7500000)");
      expect(query).not.toMatch(/name|addr:|contact:|owner|out meta/i);
    }
    expect(roads).toContain("[timeout:18][maxsize:67108864]");
    expect(roads).toContain(`out geom ${SCENE_LIMITS.roads + 1};`);
    expect(roads).toContain('t["motor_vehicle"]');
    expect(roads).not.toContain("is_closed()");
    expect(buildings).toContain("[timeout:7][maxsize:67108864]");
    expect(buildings).toContain(`out geom ${SCENE_LIMITS.buildings + 1};`);
    expect(buildings).toContain("is_closed()");
    expect(buildings).not.toContain("highway");
  });
});

describe("OSM scene geometry", () => {
  it("preserves real shared nodes, reverse direction, bridge layer and original coordinates", () => {
    const scene = parseSceneGeometry(reply([
      way(1, [101, 102], [START, SHARED], { highway: "residential", oneway: "-1", bridge: "yes", layer: "1", name: "fixture lane name" }),
      way(2, [102, 103], [SHARED, END], { highway: "residential", junction: "roundabout", oneway: "no" }),
      way(3, [301, 302], [SHARED, END], { highway: "motorway" }),
    ]), FETCHED_AT);
    expect(scene.roads).toEqual([
      { id: "osm:way:1", nodeIds: [101, 102], coordinates: [START, SHARED], highway: "residential", bridge: true, level: 1, oneway: "reverse", tunnel: false, widthM: null, widthSource: "unknown" },
      { id: "osm:way:2", nodeIds: [102, 103], coordinates: [SHARED, END], highway: "residential", bridge: false, level: null, oneway: "both", tunnel: false, widthM: null, widthSource: "unknown" },
      { id: "osm:way:3", nodeIds: [301, 302], coordinates: [SHARED, END], highway: "motorway", bridge: false, level: null, oneway: "forward", tunnel: false, widthM: null, widthSource: "unknown" },
    ]);
    expect(scene).toMatchObject({ fetchedAt: FETCHED_AT, observedAt: SNAPSHOT_AT });
  });

  it.each([
    [{ width: "10.5" }, 10.5, "osm-width"],
    [{ width: "28'8\"" }, 8.7376, "osm-width"],
    [{ width: "17'8\"" }, 5.3848, "osm-width"],
    [{ width: "32 ft" }, 9.7536, "osm-width"],
    [{ width: "100 m" }, 100, "osm-width"],
    [{ width: "7", "width:carriageway": "5.1 m" }, 5.1, "osm-width:carriageway"],
    [{ width: "7", "width:carriageway": "4-5" }, 7, "osm-width"],
    [{ width: "6-7m", est_width: "7", maxwidth: "5", lanes: "2" }, null, "unknown"],
    [{ width: "7;8" }, null, "unknown"],
    [{ width: "12 yards" }, null, "unknown"],
    [{ width: "8'12\"" }, null, "unknown"],
    [{ width: "1e1" }, null, "unknown"],
    [{ width: "100.1" }, null, "unknown"],
    [{ width: "-1" }, null, "unknown"],
    [{ width: "0" }, null, "unknown"],
  ] as const)("uses unambiguous OSM width tags %j", (tags, widthM, widthSource) => {
    const [road] = parseSceneGeometry(reply([
      way(1, [1, 2], [START, END], { highway: "residential", ...tags }),
    ]), FETCHED_AT).roads;
    expect(road.widthSource).toBe(widthSource);
    if (widthM === null) expect(road.widthM).toBeNull();
    else expect(road.widthM).toBeCloseTo(widthM, 8);
  });

  it.each([
    [undefined, false], ["no", false], ["false", false], ["0", false],
    ["yes", true], ["building_passage", true], ["culvert", true], ["", true],
  ] as const)("preserves explicit tunnel tagging %s", (tag, tunnel) => {
    const tags = tag === undefined ? { highway: "residential" } : { highway: "residential", tunnel: tag };
    const [road] = parseSceneGeometry(reply([way(1, [1, 2], [START, END], tags as Record<string, string>)]), FETCHED_AT).roads;
    expect(road.tunnel).toBe(tunnel);
  });

  it("excludes private, pedestrian and conditional ways, and refuses unresolved reversible direction", () => {
    const scene = parseSceneGeometry(reply([
      way(1, [10, 11], [START, SHARED], { highway: "residential", motor_vehicle: "private" }),
      way(2, [12, 13], [START, SHARED], { highway: "footway" }),
      way(3, [14, 15], [START, SHARED], { highway: "residential", "access:conditional": "no @ (Mo-Fr)" }),
      way(4, [16, 17], [START, SHARED], { highway: "residential", oneway: "reversible" }),
      way(5, [18, 19], [START, SHARED], { highway: "residential", access: "permissive", junction: "roundabout" }),
    ]), FETCHED_AT);
    expect(scene.roads).toMatchObject([{ id: "osm:way:5", oneway: "forward" }]);
    expect(scene.notes).toContainEqual(expect.stringContaining("unsupported road direction"));
  });

  it("labels published heights, levels estimates and unknowns, and skips open ways", () => {
    const scene = parseSceneGeometry(reply([
      way(1, [101, 102, 103, 101], RING, { building: "yes", height: "12.5 m", "building:levels": "9", "addr:housenumber": "fixture private tag" }),
      way(2, [201, 202, 203, 201], RING, { building: "yes", height: "14'2\"" }),
      way(3, [301, 302, 303, 301], RING, { building: "yes", height: "unmapped", "building:levels": "4" }),
      way(4, [401, 402, 403, 401], RING, { building: "yes" }),
      way(5, [501, 502, 503, 504], RING, { building: "yes" }),
    ]), FETCHED_AT);
    expect(scene.buildings).toHaveLength(4);
    expect(scene.buildings[0]).toEqual({ id: "osm:way:1", rings: [RING], heightM: 12.5, heightSource: "published" });
    expect(scene.buildings[1].heightM).toBeCloseTo(4.318);
    expect(scene.buildings[1].heightSource).toBe("published");
    expect(scene.buildings[2]).toMatchObject({ heightM: 12, heightSource: "levels" });
    expect(scene.buildings[3]).toMatchObject({ heightM: null, heightSource: "unknown" });
    expect(scene.notes).toContainEqual(expect.stringContaining("omits multipolygon relations"));
    expect(JSON.stringify(scene)).not.toContain("fixture private tag");
  });

  it("bounds roads and total vertices without clipping a retained source way", () => {
    const size = SCENE_LIMITS.wayVertices;
    const points = Array.from({ length: size }, (_, i): ScenePoint => [-85.77 + i / 100_000, 38.28]);
    const ways = Array.from({ length: Math.floor(SCENE_LIMITS.vertices / size) + 1 }, (_, i) =>
      way(i + 1, points.map((_, j) => i * size + j + 1), points));
    const limited = parseSceneGeometry(reply(ways), FETCHED_AT);
    expect(limited.roads).toHaveLength(Math.floor(SCENE_LIMITS.vertices / size));
    expect(limited.roads[0].coordinates).toEqual(points);
    expect(limited.notes).toContainEqual(expect.stringContaining("vertex limit"));

    const many = Array.from({ length: SCENE_LIMITS.roads + 1 }, (_, i) => way(i + 1, [i * 2 + 1, i * 2 + 2], [START, END]));
    const roadCap = parseSceneGeometry(reply(many), FETCHED_AT);
    expect(roadCap.roads).toHaveLength(SCENE_LIMITS.roads);
    expect(roadCap.notes).toContainEqual(expect.stringContaining("feature or vertex limit"));
  });

  it("charges footprint vertices against the road budget and limits notes to the requested part", () => {
    const building = way(1, [101, 102, 103, 101], RING, { building: "yes" });
    const roads = parseSceneGeometry(reply(), FETCHED_AT, "roads");
    const footprints = parseSceneGeometry(reply([building]), FETCHED_AT, "buildings", SCENE_LIMITS.vertices - 2);
    expect(roads.notes).toEqual(["No supported road geometry was returned for this window."]);
    expect(footprints.buildings).toEqual([]);
    expect(footprints.notes.join(" ")).toMatch(/vertex limit/);
    expect(footprints.notes.join(" ")).not.toMatch(/road geometry/);
  });

  it("distinguishes an empty dated snapshot from malformed data", () => {
    expect(parseSceneGeometry(reply(), FETCHED_AT)).toMatchObject({ roads: [], buildings: [], observedAt: SNAPSHOT_AT });
    expect(() => parseSceneGeometry({ elements: [] }, FETCHED_AT)).toThrow(/invalid scene/);
    expect(() => parseSceneGeometry({ ...reply(), osm3s: { timestamp_osm_base: "2026-02-30T01:00:00Z" } }, FETCHED_AT)).toThrow(/invalid scene/);
    expect(() => parseSceneGeometry(reply([way(1, [99], [START, END])]), FETCHED_AT)).toThrow(/invalid scene/);
  });

  it("omits a self-crossing closed way with nonzero signed area and retains a valid footprint", () => {
    const crossing: ScenePoint[] = [START, [-85.74, 38.31], [-85.77, 38.31], END, START];
    const scene = parseSceneGeometry(reply([
      way(1, [1, 2, 3, 4, 1], crossing, { building: "yes" }),
      way(2, [11, 12, 13, 11], RING, { building: "yes" }),
    ]), FETCHED_AT);
    expect(scene.buildings.map(({ id }) => id)).toEqual(["osm:way:2"]);
  });

  it("rejects conflicting coordinates for a shared road node", () => {
    expect(() => parseSceneGeometry(reply([
      way(1, [10, 11], [START, SHARED]), way(2, [11, 12], [START, END]),
    ]), FETCHED_AT)).toThrow(/invalid scene/);
  });

  it("rejects incomplete runtime data even if it includes usable ways", () => {
    const partial = reply([way(1, [101, 102], [START, SHARED])]);
    expect(() => parseSceneGeometry({ ...partial, remark: "runtime error: query timed out" }, FETCHED_AT)).toThrow(/timed out/);
    expect(() => parseSceneGeometry({ ...partial, remark: "Some other message" }, FETCHED_AT)).toThrow(/incomplete scene/);
  });
});

describe("bounded source body", () => {
  it("rejects decoded bodies over the byte limit independently of Content-Length", async () => {
    const response = new Response(new Uint8Array(SCENE_LIMITS.sourceBytes + 1));
    expect(response.headers.get("content-length")).toBeNull();
    await expect(readSceneJson(response, 1_000)).rejects.toMatchObject({ status: 422 });
  });

  it("cancels a slow publisher body at the deadline", async () => {
    const cancel = vi.fn();
    const response = new Response(new ReadableStream({ cancel }));
    await expect(readSceneJson(response, 15)).rejects.toMatchObject({ status: 504 });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("rejects an HTML error page with no upstream text in the error", async () => {
    await expect(readSceneJson(new Response("<html>fixture secret body</html>"), 1_000)).rejects.toMatchObject({
      status: 502, message: "OpenStreetMap returned an invalid scene response.",
    });
  });
});
