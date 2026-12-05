import { projectPoint } from "./project";
import type { ScenePoint, SceneTerrain, WorldScene } from "./scene";
import { canDriveRoad, hasTerrainSurface, sampleTerrain } from "./terrain";

export type Turn = "left" | "right";
export type DriveInput = { throttle: boolean; reverse: boolean; brake: boolean; turn?: Turn };
export type DriveWeather = { kind: string; windSpeedMps: number | null; windToDeg: number | null };
export type DriveNode = { key: string; lonLat: ScenePoint; east: number; north: number };
export interface DriveEdge {
  key: string;
  reverseKey: string;
  roadId: string;
  from: DriveNode;
  to: DriveNode;
  lengthM: number;
  headingDeg: number;
  bridge: boolean;
}
export type DriveGraph = { edges: ReadonlyMap<string, DriveEdge>; outgoing: ReadonlyMap<string, readonly DriveEdge[]>; terrain?: SceneTerrain; limited: boolean };
export interface DriveState {
  edgeKey: string;
  offsetM: number;
  speedMps: number;
  distanceM: number;
  seconds: number;
  turn: Turn | null;
  reversing: boolean;
  blocked: boolean;
}
export type DrivePose = { lon: number; lat: number; headingDeg: number; bridge: boolean; ellipsoidHeightM: number | null; pitchDeg: number };

const IDLE_SPEED = 0.01;
const MAX_STEP_S = 0.1;
const MAX_SPEED_MPS = 18;
const MAX_ROAD_SAMPLES = 100_000;
const TAU = 2 * Math.PI;

function interpolate(a: DriveNode, b: DriveNode, t: number, key: string): DriveNode {
  return {
    key,
    lonLat: [a.lonLat[0] + (b.lonLat[0] - a.lonLat[0]) * t, a.lonLat[1] + (b.lonLat[1] - a.lonLat[1]) * t],
    east: a.east + (b.east - a.east) * t,
    north: a.north + (b.north - a.north) * t,
  };
}

/** Ends cut by the scene boundary are dead ends on their original segment. */
function clip(a: DriveNode, b: DriveNode, radius: number, segment: string): [DriveNode, DriveNode] | null {
  const dx = b.east - a.east;
  const dy = b.north - a.north;
  const square = dx * dx + dy * dy;
  if (square < 0.01) return null;
  const dot = a.east * dx + a.north * dy;
  const discriminant = dot * dot - square * (a.east * a.east + a.north * a.north - radius * radius);
  if (discriminant < 0) return null;
  const root = Math.sqrt(discriminant);
  const start = Math.max(0, (-dot - root) / square);
  const end = Math.min(1, (-dot + root) / square);
  if ((end - start) * Math.sqrt(square) < 0.1) return null;
  return [start === 0 ? a : interpolate(a, b, start, `${segment}:cut-a`), end === 1 ? b : interpolate(a, b, end, `${segment}:cut-b`)];
}

function heading(a: DriveNode, b: DriveNode) {
  return ((Math.atan2(b.east - a.east, b.north - a.north) + TAU) % TAU) * 180 / Math.PI;
}

function coordinatesAlong(from: DriveNode, to: DriveNode, t: number): ScenePoint {
  const [lon1, lat1] = from.lonLat;
  const [lon2, lat2] = to.lonLat;
  return [lon1 + (lon2 - lon1) * t, lat1 + (lat2 - lat1) * t];
}

function heightAlong(terrain: SceneTerrain | undefined, from: DriveNode, to: DriveNode, t: number) {
  return sampleTerrain(terrain, ...coordinatesAlong(from, to, t))?.ellipsoidHeightM ?? null;
}

type SamplingBudget = { remaining: number; limited: boolean };

function coveredRoad(terrain: SceneTerrain | undefined, from: DriveNode, to: DriveNode, lengthM: number, budget: SamplingBudget) {
  const grid = terrain?.grid;
  if (!grid) return false;
  function covered(fraction: number) {
    if (budget.remaining <= 0) {
      budget.limited = true;
      return false;
    }
    budget.remaining--;
    return hasTerrainSurface(terrain, ...coordinatesAlong(from, to, fraction));
  }
  const steps = Math.ceil(lengthM / 10);
  for (let i = 0; i <= steps; i++) {
    if (!covered(i / steps)) return false;
  }

  // Sampling the interior of every crossed cell also catches short corner
  // crossings that can fall between the regularly spaced samples.
  const crossings = [0, 1];
  const [west, south, east, north] = grid.bbox;
  const axes = [[west, east, grid.width], [south, north, grid.height]];
  for (const [axis, [min, max, count]] of axes.entries()) {
    const start = from.lonLat[axis];
    const delta = to.lonLat[axis] - start;
    if (delta === 0) continue;
    const spacing = (max - min) / (count - 1);
    const first = Math.floor((Math.min(start, start + delta) - min) / spacing) + 1;
    const last = Math.ceil((Math.max(start, start + delta) - min) / spacing);
    for (let i = first; i < last; i++) {
      const t = (min + i * spacing - start) / delta;
      if (t > 0 && t < 1) crossings.push(t);
    }
  }
  crossings.sort((a, b) => a - b);
  for (let i = 1; i < crossings.length; i++) {
    if (!covered((crossings[i - 1] + crossings[i]) / 2)) return false;
  }
  return true;
}

export function buildDriveGraph(scene: WorldScene): DriveGraph {
  const region = { ...scene.origin, radiusM: scene.radiusM };
  const measured = scene.schema === "arxiviq.scene/2";
  const terrain = measured ? scene.terrain : undefined;
  const budget: SamplingBudget = { remaining: MAX_ROAD_SAMPLES, limited: false };
  const nodes = new Map<number, DriveNode>();
  const edges = new Map<string, DriveEdge>();
  const outgoing = new Map<string, DriveEdge[]>();
  const node = (id: number, p: ScenePoint): DriveNode | null => {
    const prior = nodes.get(id);
    if (prior) return prior.lonLat[0] === p[0] && prior.lonLat[1] === p[1] ? prior : null;
    const [east, north] = projectPoint(region, p[0], p[1]);
    if (!Number.isFinite(east) || !Number.isFinite(north)) return null;
    const next = { key: `osm-node:${id}`, lonLat: p, east, north };
    nodes.set(id, next);
    return next;
  };
  for (const road of [...scene.roads].sort((a, b) => compare(a.id, b.id))) {
    if (budget.limited) break;
    if (measured && !canDriveRoad(road)) continue;
    for (let i = 1; i < road.nodeIds.length; i += 1) {
      const a = node(road.nodeIds[i - 1], road.coordinates[i - 1]);
      const b = node(road.nodeIds[i], road.coordinates[i]);
      if (!a || !b) continue;
      const inOrder = a.key < b.key;
      const segment = `way:${road.id}:${inOrder ? a.key : b.key}:${inOrder ? b.key : a.key}`;
      const cut = clip(inOrder ? a : b, inOrder ? b : a, scene.radiusM, segment);
      if (!cut) continue;
      const [from, to] = inOrder ? cut : [cut[1], cut[0]];
      const lengthM = Math.hypot(to.east - from.east, to.north - from.north);
      if (measured && !coveredRoad(terrain, from, to, lengthM, budget)) {
        if (budget.limited) break;
        continue;
      }
      function add(start: DriveNode, end: DriveNode) {
        const key = `${segment}:${start.key}>${end.key}`;
        if (edges.has(key)) return;
        const edge = { key, reverseKey: `${segment}:${end.key}>${start.key}`, roadId: road.id, from: start, to: end, lengthM, headingDeg: heading(start, end), bridge: road.bridge };
        edges.set(key, edge);
        const list = outgoing.get(start.key) ?? [];
        list.push(edge);
        outgoing.set(start.key, list);
      }
      if (road.oneway !== "reverse") add(from, to);
      if (road.oneway !== "forward") add(to, from);
    }
  }
  for (const list of outgoing.values()) list.sort((a, b) => compare(a.key, b.key));
  return { edges, outgoing, terrain, limited: budget.limited };
}

function compare(a: string, b: string) { return a < b ? -1 : a > b ? 1 : 0; }

export function spawnDrive(graph: DriveGraph): DriveState | null {
  let best: { edge: DriveEdge; t: number; distance: number } | null = null;
  for (const edge of graph.edges.values()) {
    const { from, to, lengthM } = edge;
    // Leave a little legal road in front of the spawn even at a scene rim.
    const t = Math.min(0.95, Math.max(0, -(from.east * (to.east - from.east) + from.north * (to.north - from.north)) / (lengthM * lengthM)));
    const point = interpolate(from, to, t, "");
    const distance = Math.hypot(point.east, point.north);
    if (!best || distance < best.distance || (distance === best.distance && compare(edge.key, best.edge.key) < 0)) best = { edge, t, distance };
  }
  return best && { edgeKey: best.edge.key, offsetM: best.t * best.edge.lengthM, speedMps: 0, distanceM: 0, seconds: 0, turn: null, reversing: false, blocked: false };
}

export function drivePose(graph: DriveGraph, state: DriveState): DrivePose | null {
  const edge = graph.edges.get(state.edgeKey);
  if (!edge) return null;
  const t = Math.min(1, Math.max(0, state.offsetM / edge.lengthM));
  const { lonLat: [lon, lat] } = interpolate(edge.from, edge.to, t, "");
  const ellipsoidHeightM = heightAlong(graph.terrain, edge.from, edge.to, t);
  const before = Math.max(0, t - 2 / edge.lengthM);
  const after = Math.min(1, t + 2 / edge.lengthM);
  const low = heightAlong(graph.terrain, edge.from, edge.to, before);
  const high = heightAlong(graph.terrain, edge.from, edge.to, after);
  const pitchDeg = low === null || high === null ? 0 : Math.atan2(high - low, (after - before) * edge.lengthM) * 180 / Math.PI;
  return { lon, lat, headingDeg: (edge.headingDeg + (state.reversing ? 180 : 0)) % 360, bridge: edge.bridge, ellipsoidHeightM, pitchDeg: state.reversing ? -pitchDeg : pitchDeg };
}

export function retainDrive(state: DriveState, previous: DriveGraph | null, updated: DriveGraph, previousLengthM?: number): DriveState | null {
  const oldLengthM = previousLengthM ?? previous?.edges.get(state.edgeKey)?.lengthM;
  const next = updated.edges.get(state.edgeKey);
  if (!oldLengthM || !next) return null;
  if (oldLengthM === next.lengthM) return state;
  return { ...state, offsetM: (state.offsetM / oldLengthM) * next.lengthM };
}

const WET = new Set(["rain", "drizzle", "storm", "thunder", "showers"]);
const FROZEN = new Set(["snow", "ice", "freezing"]);

/** The published sample changes arcade grip and headwind speed, never road safety. */
export function driveHandling(weather: DriveWeather | null, headingDeg: number) {
  if (!weather) return { grip: 1, cruiseMps: MAX_SPEED_MPS };
  const kind = weather.kind.toLowerCase().split(/[\s_-]+/);
  const grip = kind.some((word) => FROZEN.has(word)) ? 0.52 : kind.some((word) => WET.has(word)) ? 0.72 : 1;
  const wind = weather.windSpeedMps;
  const direction = weather.windToDeg;
  const headwind = wind !== null && direction !== null && Number.isFinite(wind) && Number.isFinite(direction)
    ? Math.max(0, -Math.min(25, Math.max(0, wind)) * Math.cos((direction - headingDeg) / 180 * Math.PI))
    : 0;
  return { grip, cruiseMps: MAX_SPEED_MPS * (0.65 + 0.35 * grip) - headwind * 0.12 };
}

function nextEdge(graph: DriveGraph, edge: DriveEdge, turn: Turn | null): DriveEdge | undefined {
  const options = (graph.outgoing.get(edge.to.key) ?? []).filter((next) => next.to.key !== edge.from.key);
  const relative = (next: DriveEdge) => (next.headingDeg - edge.headingDeg + 540) % 360 - 180;
  const chosen = turn && options.filter((next) => turn === "left" ? relative(next) < -20 : relative(next) > 20);
  const candidates = chosen && chosen.length > 0 ? chosen : options;
  return [...candidates].sort((a, b) => Math.abs(relative(a)) - Math.abs(relative(b)) || compare(a.key, b.key))[0];
}

/** Update only from input and elapsed simulation time. Invalid or huge frame deltas cannot jump the car. */
export function stepDrive(graph: DriveGraph, previous: DriveState, input: DriveInput, deltaS: number, weather: DriveWeather | null): DriveState {
  const initialEdge = graph.edges.get(previous.edgeKey);
  if (!initialEdge || !Number.isFinite(deltaS) || deltaS <= 0) return previous;
  let edge: DriveEdge = initialEdge;
  const dt = Math.min(MAX_STEP_S, deltaS);
  let reversing = previous.reversing;
  let offset = previous.offsetM;
  if (previous.speedMps <= IDLE_SPEED && (input.reverse || input.throttle) && !input.brake && input.reverse !== reversing) {
    const other = graph.edges.get(edge.reverseKey);
    if (!other) return { ...previous, speedMps: 0, blocked: true, seconds: previous.seconds + dt };
    offset = other.lengthM - offset;
    edge = other;
    reversing = input.reverse;
  }
  const { grip, cruiseMps } = driveHandling(weather, edge.headingDeg);
  const accelerating = !input.brake && (reversing ? input.reverse : input.throttle && !input.reverse);
  const changingGear = reversing ? input.throttle : input.reverse;
  const change = (accelerating ? 5.5 : input.brake || changingGear ? -11 : -2.2) * grip * dt;
  const limit = reversing ? 4 : cruiseMps;
  let speed = Math.max(0, Math.min(limit, previous.speedMps + change));
  let remaining = speed * dt;
  let distance = 0;
  let turn = input.turn ?? previous.turn;
  let blocked = false;
  while (remaining > 0) {
    const step = Math.min(remaining, Math.max(0, edge.lengthM - offset));
    offset += step;
    distance += step;
    remaining -= step;
    if (remaining <= 1e-8) break;
    const next: DriveEdge | undefined = reversing ? undefined : nextEdge(graph, edge, turn);
    if (!next) {
      speed = 0;
      blocked = true;
      break;
    }
    const origin = edge.from.key;
    if ((graph.outgoing.get(edge.to.key)?.filter((item) => item.to.key !== origin).length ?? 0) > 1) turn = null;
    edge = next;
    offset = 0;
  }
  return { edgeKey: edge.key, offsetM: offset, speedMps: speed, distanceM: previous.distanceM + distance, seconds: previous.seconds + dt, turn, reversing, blocked };
}
