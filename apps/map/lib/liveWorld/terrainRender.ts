import type * as Cesium from "cesium";
import type { DriveEdge, DriveGraph } from "./drive";
import type { ScenePoint, SceneTerrain, WorldScene } from "./scene";
import { sampleTerrain, terrainPoint } from "./terrain";

type HeightPoint = [lon: number, lat: number, ellipsoidHeightM: number];
type Mesh = { positions: number[]; indices: number[] };
const ROAD_GAP_M = 0.2;
const ROAD_STEP_M = 5;
const MAX_PAVEMENT_QUADS = 100_000;
const WGS84_RADIUS_M = 6_378_137;
const WGS84_ECCENTRICITY_SQUARED = 6.69437999014e-3;

function addPosition(C: typeof Cesium, mesh: Mesh, [lon, lat, height]: HeightPoint) {
  const index = mesh.positions.length / 3;
  const point = C.Cartesian3.fromDegrees(lon, lat, height);
  mesh.positions.push(point.x, point.y, point.z);
  return index;
}

function primitive(C: typeof Cesium, mesh: Mesh, color: string, flat = false) {
  if (!mesh.indices.length) return null;
  const positions = Float64Array.from(mesh.positions);
  const attributes = new C.GeometryAttributes();
  attributes.position = new C.GeometryAttribute({
    componentDatatype: C.ComponentDatatype.DOUBLE,
    componentsPerAttribute: 3,
    values: positions,
  });
  const indices = positions.length / 3 >= 65_536 ? Uint32Array.from(mesh.indices) : Uint16Array.from(mesh.indices);
  const geometry = new C.Geometry({
    attributes,
    indices,
    primitiveType: C.PrimitiveType.TRIANGLES,
    boundingSphere: C.BoundingSphere.fromVertices(mesh.positions),
  });
  return new C.Primitive({
    geometryInstances: new C.GeometryInstance({
      geometry: flat ? geometry : C.GeometryPipeline.computeNormal(geometry),
      attributes: { color: C.ColorGeometryInstanceAttribute.fromColor(C.Color.fromCssColorString(color)) },
    }),
    appearance: new C.PerInstanceColorAppearance({ flat, translucent: false }),
    asynchronous: false,
    allowPicking: false,
  });
}

export function measuredGround(C: typeof Cesium, terrain: SceneTerrain) {
  const grid = terrain.grid;
  if (!grid) return null;
  const mesh: Mesh = { positions: [], indices: [] };
  const vertices = grid.elevationsM.map((_height, i) => {
    const point = terrainPoint(terrain, Math.floor(i / grid.width), i % grid.width);
    return point ? addPosition(C, mesh, point) : -1;
  });
  for (let row = 0; row < grid.height - 1; row++) {
    for (let col = 0; col < grid.width - 1; col++) {
      const i = row * grid.width + col;
      const [nw, ne, sw, se] = [vertices[i], vertices[i + 1], vertices[i + grid.width], vertices[i + grid.width + 1]];
      if (nw < 0 || ne < 0 || sw < 0 || se < 0) continue;
      // Match the NW–SE interpolation diagonal used by both drive engines.
      mesh.indices.push(nw, sw, se, nw, se, ne);
    }
  }
  return primitive(C, mesh, "#64786c");
}

/** Conservative no-data mask for a rendered segment, ribbon, or footprint. */
export function coversFootprint(terrain: SceneTerrain, points: readonly ScenePoint[]) {
  const grid = terrain.grid;
  if (!grid || !points.length) return false;
  const [west, south, east, north] = grid.bbox;
  let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
  for (const [lon, lat] of points) {
    minLon = Math.min(minLon, lon);
    minLat = Math.min(minLat, lat);
    maxLon = Math.max(maxLon, lon);
    maxLat = Math.max(maxLat, lat);
  }
  if (minLon < west || minLat < south || maxLon > east || maxLat > north) return false;
  if (terrain.status === "ready") return true;
  const col = (lon: number) => Math.min(grid.width - 2, Math.floor((lon - west) / (east - west) * (grid.width - 1)));
  const row = (lat: number) => Math.min(grid.height - 2, Math.floor((north - lat) / (north - south) * (grid.height - 1)));
  const left = col(minLon), right = col(maxLon), top = row(maxLat), bottom = row(minLat);
  for (let y = top; y <= bottom; y++) {
    for (let x = left; x <= right; x++) {
      const i = y * grid.width + x;
      if ([i, i + 1, i + grid.width, i + grid.width + 1].some((index) => grid.elevationsM[index] === null)) return false;
    }
  }
  return true;
}

export function groundPosition(C: typeof Cesium, terrain: SceneTerrain, point: ScenePoint, offsetM = 0) {
  const [lon, lat] = point;
  const sample = sampleTerrain(terrain, lon, lat);
  return sample && C.Cartesian3.fromDegrees(lon, lat, sample.ellipsoidHeightM + offsetM);
}

function sampleSegment(a: ScenePoint, b: ScenePoint, fraction: number): ScenePoint {
  return [a[0] + (b[0] - a[0]) * fraction, a[1] + (b[1] - a[1]) * fraction];
}

export function roadSpans(C: typeof Cesium, terrain: SceneTerrain, edge: DriveEdge) {
  const steps = Math.ceil(edge.lengthM / ROAD_STEP_M);
  const positions: Cesium.Cartesian3[] = [];
  for (let i = 0; i <= steps; i++) {
    const point = sampleSegment(edge.from.lonLat, edge.to.lonLat, i / steps);
    const position = groundPosition(C, terrain, point, ROAD_GAP_M);
    if (!position) return null;
    positions.push(position);
  }
  return positions;
}

/** WGS84 local metre scale at the road cross-section. */
function offset([lon, lat]: ScenePoint, eastM: number, northM: number): ScenePoint {
  const phi = lat * Math.PI / 180;
  const denominator = Math.sqrt(1 - WGS84_ECCENTRICITY_SQUARED * Math.sin(phi) ** 2);
  const primeVertical = WGS84_RADIUS_M / denominator;
  const meridian = WGS84_RADIUS_M * (1 - WGS84_ECCENTRICITY_SQUARED) / denominator ** 3;
  return [lon + eastM / (primeVertical * Math.cos(phi)) * 180 / Math.PI, lat + northM / meridian * 180 / Math.PI];
}

export function sceneRoads(scene: WorldScene, graph: DriveGraph) {
  const roads = new Map(scene.roads.map((road) => [road.id, road]));
  return [...graph.edges.values()].flatMap((edge) => {
    if (edge.key > edge.reverseKey && graph.edges.has(edge.reverseKey)) return [];
    const road = roads.get(edge.roadId);
    const widthM = road?.widthSource === "osm-width" || road?.widthSource === "osm-width:carriageway" ? road.widthM : null;
    return [{ edge, widthM: typeof widthM === "number" && Number.isFinite(widthM) && widthM > 0 && widthM <= 100 ? widthM : null }];
  });
}

export function reconcileRoadCenterlines(C: typeof Cesium, collection: Cesium.PolylineCollection, terrain?: SceneTerrain, roads: ReturnType<typeof sceneRoads> = []) {
  collection.removeAll();
  if (!terrain?.grid) return;
  const color = C.Color.fromCssColorString("#f1e3b5").withAlpha(0.85);
  for (const { edge, widthM } of roads) {
    if (widthM !== null) continue;
    const positions = roadSpans(C, terrain, edge);
    if (positions) {
      // Cesium destroys the material with each polyline.
      collection.add({ positions, width: 1.7, material: C.Material.fromType("Color", { color }) });
    }
  }
}

export function pavementPlan(roads: ReturnType<typeof sceneRoads>) {
  const segments: { edge: DriveEdge; widthM: number; lengthSteps: number; widthSteps: number }[] = [];
  let remaining = MAX_PAVEMENT_QUADS;
  let limited = false;
  for (const { edge, widthM } of roads) {
    if (widthM === null) continue;
    const lengthSteps = Math.ceil(edge.lengthM / ROAD_STEP_M);
    const widthSteps = Math.ceil(widthM / ROAD_STEP_M);
    const quads = lengthSteps * widthSteps;
    if (quads > remaining) {
      limited = true;
      continue;
    }
    remaining -= quads;
    segments.push({ edge, widthM, lengthSteps, widthSteps });
  }
  return { segments, limited };
}

export function measuredRoads(C: typeof Cesium, terrain: SceneTerrain, roads: ReturnType<typeof sceneRoads>) {
  const mesh: Mesh = { positions: [], indices: [] };
  for (const { edge, widthM, lengthSteps, widthSteps } of pavementPlan(roads).segments) {
    const heading = edge.headingDeg * Math.PI / 180;
    const east = Math.cos(heading), north = -Math.sin(heading);
    let previous: ScenePoint[] | null = null;
    for (let i = 0; i <= lengthSteps; i++) {
      const center = sampleSegment(edge.from.lonLat, edge.to.lonLat, i / lengthSteps);
      const row = Array.from({ length: widthSteps + 1 }, (_unused, j) => {
        const sideways = (j / widthSteps - 0.5) * widthM;
        return offset(center, east * sideways, north * sideways);
      });
      if (previous) {
        for (let j = 0; j < widthSteps; j++) {
          const points = [previous[j], previous[j + 1], row[j], row[j + 1]];
          if (!coversFootprint(terrain, points)) continue;
          const vertices = points.map((p) => groundPosition(C, terrain, p, ROAD_GAP_M));
          if (vertices.some((p) => !p)) continue;
          const base = mesh.positions.length / 3;
          for (const p of vertices) if (p) mesh.positions.push(p.x, p.y, p.z);
          mesh.indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
        }
      }
      previous = row;
    }
  }
  return primitive(C, mesh, "#353c44", true);
}
