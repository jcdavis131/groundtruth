// NYC traffic on the live globe: real Midtown road graph + building
// footprints from the georeferenced practice scene (OpenStreetMap
// contributors, ODbL, partial coverage — see docs/globe-pilots.md),
// Hudson River boat patrols for Skipper/Rescue. Pure: no Cesium/DOM.
// ENU metres rel. scene origin, x east, z south, heading rad CW north.
import { IDLE_INPUT, initialDriveState, stepDrive, type DriveInput, type DriveState } from "./drive";
import { angleDiff, createFleet, decide, release, takeover, type Fleet, type Vehicle } from "./pilots";

export interface SceneRoad { coordinates: [number, number][]; oneway?: string; highway?: string }
export interface SceneBuilding { rings: [number, number][][] }
export interface MidtownScene {
  origin: { lon: number; lat: number };
  roads: SceneRoad[]; buildings: SceneBuilding[];
}
export const NYC_ORIGIN = { lon: -73.98553, lat: 40.75856 };
const M_PER_DEG = 111_320;
export function lonLatToEnu(origin: { lon: number; lat: number }, lon: number, lat: number): { x: number; z: number } {
  return {
    x: (lon - origin.lon) * M_PER_DEG * Math.max(0.05, Math.cos((origin.lat * Math.PI) / 180)),
    z: -(lat - origin.lat) * M_PER_DEG,
  };
}
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

// --- Road graph -----------------------------------------------------------
export interface GraphNode { x: number; z: number; edges: Array<{ to: number; w: number }> }
export interface RoadGraph { nodes: GraphNode[] }
export function buildRoadGraph(scene: MidtownScene): RoadGraph {
  const nodes: GraphNode[] = [];
  const byKey = new Map<string, number>();
  const nodeAt = (lon: number, lat: number): number => {
    const p = lonLatToEnu(scene.origin, lon, lat);
    const key = `${Math.round(p.x / 2)},${Math.round(p.z / 2)}`; // snap ~2 m
    let id = byKey.get(key);
    if (id === undefined) { id = nodes.length; byKey.set(key, id); nodes.push({ ...p, edges: [] }); }
    return id;
  };
  const addEdge = (a: number, b: number) => {
    if (a === b) return;
    const w = Math.hypot(nodes[b].x - nodes[a].x, nodes[b].z - nodes[a].z);
    if (w > 0.5 && !nodes[a].edges.some((e) => e.to === b)) nodes[a].edges.push({ to: b, w });
  };
  for (const road of scene.roads) {
    const ids = road.coordinates.map(([lon, lat]) => nodeAt(lon, lat));
    for (let i = 1; i < ids.length; i++) {
      addEdge(ids[i - 1], ids[i]);
      if (road.oneway !== "forward") addEdge(ids[i], ids[i - 1]);
    }
  }
  return { nodes };
}
export function nearestNode(graph: RoadGraph, x: number, z: number): number {
  let best = 0, bd = Infinity;
  graph.nodes.forEach((n, i) => { const d = (n.x - x) ** 2 + (n.z - z) ** 2; if (d < bd) { bd = d; best = i; } });
  return best;
}
/** Dijkstra route (node ids, start..goal) or [] when unreachable. */
export function route(graph: RoadGraph, start: number, goal: number): number[] {
  if (start === goal) return [start];
  const dist = new Float64Array(graph.nodes.length).fill(Infinity);
  const prev = new Int32Array(graph.nodes.length).fill(-1);
  const heap: Array<[number, number]> = [[0, start]];
  dist[start] = 0;
  while (heap.length) {
    let mi = 0;
    for (let i = 1; i < heap.length; i++) if (heap[i][0] < heap[mi][0]) mi = i;
    const [d, u] = heap.splice(mi, 1)[0];
    if (d > dist[u]) continue;
    if (u === goal) break;
    for (const e of graph.nodes[u].edges) {
      const nd = d + e.w;
      if (nd < dist[e.to]) { dist[e.to] = nd; prev[e.to] = u; heap.push([nd, e.to]); }
    }
  }
  if (!Number.isFinite(dist[goal])) return [];
  const path: number[] = [];
  for (let u = goal; u !== -1; u = prev[u]) path.push(u);
  return path.reverse();
}

// --- Building collision ---------------------------------------------------
export interface WallSegment { ax: number; az: number; bx: number; bz: number }
export interface WallGrid { cell: number; cells: Map<string, WallSegment[]>; segments: WallSegment[] }
export function buildWallGrid(scene: MidtownScene, cell = 32): WallGrid {
  const segments: WallSegment[] = [];
  const cells = new Map<string, WallSegment[]>();
  for (const b of scene.buildings) for (const ring of b.rings) {
    for (let i = 1; i < ring.length; i++) {
      const a = lonLatToEnu(scene.origin, ring[i - 1][0], ring[i - 1][1]);
      const c = lonLatToEnu(scene.origin, ring[i][0], ring[i][1]);
      if (Math.hypot(c.x - a.x, c.z - a.z) < 0.5) continue;
      const seg = { ax: a.x, az: a.z, bx: c.x, bz: c.z };
      segments.push(seg);
      const x0 = Math.floor((Math.min(a.x, c.x) - 4) / cell), x1 = Math.floor((Math.max(a.x, c.x) + 4) / cell);
      const z0 = Math.floor((Math.min(a.z, c.z) - 4) / cell), z1 = Math.floor((Math.max(a.z, c.z) + 4) / cell);
      if ((x1 - x0 + 1) * (z1 - z0 + 1) > 64) continue; // huge segment: still in segments list
      for (let gx = x0; gx <= x1; gx++) for (let gz = z0; gz <= z1; gz++) {
        const k = `${gx},${gz}`;
        if (!cells.has(k)) cells.set(k, []);
        cells.get(k)!.push(seg);
      }
    }
  }
  return { cell, cells, segments };
}
export function nearestWallDistance(grid: WallGrid, x: number, z: number): number {
  let best = Infinity;
  const near = grid.cells.get(`${Math.floor(x / grid.cell)},${Math.floor(z / grid.cell)}`) ?? [];
  for (const s of near) best = Math.min(best, segDist(s, x, z).d);
  return best;
}
function segDist(s: WallSegment, x: number, z: number) {
  const dx = s.bx - s.ax, dz = s.bz - s.az;
  const len2 = dx * dx + dz * dz || 1;
  const t = clamp(((x - s.ax) * dx + (z - s.az) * dz) / len2, 0, 1);
  const px = s.ax + dx * t, pz = s.az + dz * t;
  return { d: Math.hypot(x - px, z - pz), px, pz };
}
// Keep the sign on speed and the direction on the forward axis. Applying
// both a negative speed and the reflected travel angle reverses the impulse.
function withVelocity(s: DriveState, vx: number, vz: number): DriveState {
  const magnitude = Math.hypot(vx, vz);
  if (magnitude < 0.01) return { ...s, speed: 0 };
  const sign = vx * Math.sin(s.heading) - vz * Math.cos(s.heading) < 0 ? -1 : 1;
  return { ...s, speed: sign * magnitude, travel: Math.atan2(sign * vx, -sign * vz) };
}

/**
 * Circle-vs-footprint-segments: push out along the normal, impact
 * impulse (normal velocity reflected damped, speed loss, heading
 * nudge toward the tangent). Returns impact speed (0 = no hit).
 */
export function resolveWalls(state: DriveState, grid: WallGrid, radius = 1.15): { state: DriveState; impact: number } {
  let s = state, impact = 0;
  for (let iter = 0; iter < 3; iter++) {
    const near = grid.cells.get(`${Math.floor(s.x / grid.cell)},${Math.floor(s.z / grid.cell)}`) ?? [];
    let hit = false;
    for (const seg of near) {
      const { d, px, pz } = segDist(seg, s.x, s.z);
      if (d >= radius) continue;
      hit = true;
      let nx = s.x - px, nz = s.z - pz;
      if (d < 1e-6) { // centre on segment: use segment normal
        const dx = seg.bx - seg.ax, dz = seg.bz - seg.az, l = Math.hypot(dx, dz) || 1;
        nx = -dz / l; nz = dx / l;
      } else { nx /= d; nz /= d; }
      // Velocity vector from travel/speed.
      let vx = Math.sin(s.travel) * s.speed, vz = -Math.cos(s.travel) * s.speed;
      const vn = vx * nx + vz * nz;
      if (vn < 0) {
        impact = Math.max(impact, -vn);
        vx -= 1.45 * vn * nx; vz -= 1.45 * vn * nz; // damped reflect
        vx *= 0.72; vz *= 0.72; // impact speed loss
      }
      s = withVelocity(s, vx, vz);
      s.x = px + nx * radius;
      s.z = pz + nz * radius;
      s.heading += angleDiff(s.travel, s.heading) * 0.35;
    }
    if (!hit) break;
  }
  return { state: s, impact };
}

// --- Hudson channel + boats ----------------------------------------------
/** Safe channel centreline (lon/lat), west of Manhattan. */
export const HUDSON_CHANNEL: Array<[number, number]> = [
  [-74.018, 40.745], [-74.014, 40.752], [-74.010, 40.759], [-74.006, 40.766], [-74.0026, 40.772],
];
export const CHANNEL_HALF_WIDTH = 55; // m lateral bound from centreline
export function channelEnu(origin = NYC_ORIGIN): Array<{ x: number; z: number }> {
  return HUDSON_CHANNEL.map(([lon, lat]) => lonLatToEnu(origin, lon, lat));
}
function channelProject(points: Array<{ x: number; z: number }>, x: number, z: number) {
  let best = { d: Infinity, px: points[0].x, pz: points[0].z, seg: 0, t: 0 };
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const r = segDist({ ax: a.x, az: a.z, bx: b.x, bz: b.z }, x, z);
    if (r.d < best.d) best = { d: r.d, px: r.px, pz: r.pz, seg: i - 1, t: 0 };
  }
  return best;
}
/** Boat physics: inertia, quadratic-ish drag, wide turns, channel clamp. */
export function stepBoat(s: DriveState, input: DriveInput, channel: Array<{ x: number; z: number }>, dt = 1 / 60, maxSpeed = 12): DriveState {
  const target = input.brake ? -4 * input.brake : input.gas * maxSpeed;
  const accel = (input.gas || input.brake ? 2.0 : 0.8) * (maxSpeed / 12); // inertia, hull-scaled
  let speed = s.speed + clamp(target - s.speed, -accel * dt, accel * dt);
  speed *= 1 - 0.007 * dt * 60 * Math.min(1, Math.abs(speed) / 12); // hull drag
  const steer = s.steer + clamp(clamp(input.turn, -1, 1) - s.steer, -1.6 * dt, 1.6 * dt);
  const heading = s.heading + steer * 0.32 * clamp(speed / 5, -1, 1) * dt; // wide turns
  const diff = angleDiff(heading, s.travel);
  const travel = s.travel + diff * Math.min(1, 0.05 * dt * 60);
  let x = s.x + Math.sin(travel) * speed * dt;
  let z = s.z - Math.cos(travel) * speed * dt;
  const proj = channelProject(channel, x, z);
  if (proj.d > CHANNEL_HALF_WIDTH) { // constrained patrol: clamp to channel
    const nx = (x - proj.px) / proj.d, nz = (z - proj.pz) / proj.d;
    x = proj.px + nx * CHANNEL_HALF_WIDTH;
    z = proj.pz + nz * CHANNEL_HALF_WIDTH;
    speed *= 0.82;
  }
  return { x, z, heading, travel, speed, steer, wheelSpin: s.wheelSpin + speed * dt };
}

// --- Traffic fleet ---------------------------------------------------------
export interface TrafficWorld {
  graph: RoadGraph;
  walls: WallGrid;
  channel: Array<{ x: number; z: number }>;
  origin: { lon: number; lat: number };
  waterfront?: { loop: number[]; entry: number };
}
// Sample the centreline at most 1.5 m apart. Even halfway between
// samples, a 1.15 m near miss is within hypot(1.15, 0.75) < 1.4 m.
function clearRoad(walls: WallGrid, from: { x: number; z: number }, to: GraphNode, length: number): boolean {
  const steps = Math.max(1, Math.ceil(length / 1.5));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    if (nearestWallDistance(walls, from.x + (to.x - from.x) * t, from.z + (to.z - from.z) * t) < 1.4) return false;
  }
  return true;
}
export function buildTrafficWorld(scene: MidtownScene): TrafficWorld {
  const graph = buildRoadGraph(scene), walls = buildWallGrid(scene);
  // Exclude mapped roads crossing buildings at another elevation in this planar scene.
  for (const from of graph.nodes) {
    from.edges = from.edges.filter(({ to, w }) => clearRoad(walls, from, graph.nodes[to], w));
  }
  return { graph, walls, channel: channelEnu(scene.origin), origin: scene.origin };
}
export interface TrafficFleet extends Fleet {
  routes: Map<number, { path: number[]; index: number }>;
  boatDir: Map<number, number>;
  rejoin?: Map<number, { x: number; z: number; tick: number; hits: number }>;
  impacts: number;
  impactMask?: number; // per-tick participant IDs, bits 0..7
}
const isBoat = (id: number) => id >= 6; // Skipper, Rescue
export const BOAT_IDS = [6, 7];
/** Distinct hulls: Skipper sails a wide slow lane, Rescue runs tight/fast. */
export const boatLane = (id: number) => (id === 6 ? -30 : 18);
export const boatCap = (id: number) => (id === 6 ? 8.6 : 11);

/** Opt-in Hudson district. Reuse the filtered OSM graph, walls and ENU origin.
 *  GPS anchors avoid depending on the ordering of OpenStreetMap ways. */
export function createWaterfrontWorld(base: TrafficWorld, buildings: SceneBuilding[] = []): TrafficWorld {
  const { graph, origin } = base;
  const at = (lon: number, lat: number) => {
    const p = lonLatToEnu(origin, lon, lat);
    const id = nearestNode(graph, p.x, p.z), n = graph.nodes[id];
    if (!n || Math.hypot(p.x - n.x, p.z - n.z) > 4 || !n.edges.length) throw Error("Waterfront road unavailable");
    return id;
  };
  const corners = [at(-73.997139, 40.766122), at(-73.996681, 40.766747),
    at(-73.994606, 40.765878), at(-73.995066, 40.765250)];
  const loop = corners.flatMap((from, i) => {
    const leg = route(graph, from, corners[(i + 1) % corners.length]);
    if (leg.length < 2) throw Error("Waterfront route unavailable");
    return leg.slice(0, -1);
  });
  const entry = at(-73.996431, 40.767460);
  if (!route(graph, entry, corners[1]).length) throw Error("Waterfront entry unavailable");
  // A 640 m patrol entirely within the last segment of the Hudson channel.
  const [a, b] = channelEnu(origin).slice(-2);
  const length = Math.hypot(b.x - a.x, b.z - a.z);
  if (length < 640) throw Error("Waterfront channel unavailable");
  const channel = [0, 160, 320, 480, 640].map(d => ({
    x: a.x + d * (b.x - a.x) / length, z: a.z + d * (b.z - a.z) / length,
  }));
  const walls = buildings.length ? buildWallGrid({ origin, buildings, roads: [] }) : base.walls;
  return { ...base, walls, channel, waterfront: { loop, entry } };
}

export function createWaterfrontFleet(world: TrafficWorld, seed = 7): TrafficFleet {
  if (!world.waterfront) throw Error("Expected createWaterfrontWorld");
  return createTrafficFleet(world, seed);
}

function placeWaterfrontCar(tf: TrafficFleet, world: TrafficWorld, v: Vehicle): void {
  const { loop, entry } = world.waterfront!;
  // Offset the start slots, and keep respawns clear of moving cars.
  const nodes = world.graph.nodes;
  let i = tf.rejoin?.has(v.id)
    ? nearestNode({ nodes: loop.map(id => nodes[id]) }, v.state.x, v.state.z)
    : Math.floor(Math.max(0, v.id - 1) * loop.length / 5);
  if (v.id) for (let j = 0; j < loop.length; j++) {
    const p = nodes[loop[i]];
    if (tf.vehicles.every(o => v === o || Math.hypot(p.x - o.state.x, p.z - o.state.z) > 18)) break;
    i = (i + 1) % loop.length;
  }
  const p = nodes[v.id ? loop[i] : entry];
  const q = nodes[v.id ? loop[(i + 1) % loop.length] : p.edges[0].to];
  v.state = { ...initialDriveState(Math.atan2(q.x - p.x, p.z - q.z)), x: p.x, z: p.z };
  if (v.profile) assignRoute(tf, world, v);
}

function randomNodeNear(fleet: Fleet, graph: RoadGraph, maxR: number): number {
  for (let tries = 0; tries < 40; tries++) {
    const id = Math.floor(fleet.rng() * graph.nodes.length);
    const n = graph.nodes[id];
    if (Math.hypot(n.x, n.z) < maxR && n.edges.length) return id;
  }
  return nearestNode(graph, 0, 0);
}
function assignRoute(tf: TrafficFleet, world: TrafficWorld, v: Vehicle): void {
  if (world.waterfront) {
    const { loop } = world.waterfront;
    const i = nearestNode({ nodes: loop.map(id => world.graph.nodes[id]) }, v.state.x, v.state.z);
    tf.routes.set(v.id, { path: [...loop.slice(i), ...loop.slice(0, i + 1)], index: 1 });
    return;
  }
  let start = nearestNode(world.graph, v.state.x, v.state.z);
  if (!world.graph.nodes[start].edges.length) {
    let best = Infinity;
    world.graph.nodes.forEach((n, i) => {
      const d = Math.hypot(n.x-v.state.x,n.z-v.state.z);
      if (n.edges.length && d < best) { best = d; start = i; }
    });
  }
  for (let tries = 0; tries < 24; tries++) {
    const goal = randomNodeNear(tf, world.graph, 950);
    // Learner gets short hops so its progress loop actually completes.
    if (v.id === 1) {
      const g = world.graph.nodes[goal];
      const d = Math.hypot(g.x - v.state.x, g.z - v.state.z);
      if (d < 120 || d > 480) continue;
    }
    const path = route(world.graph, start, goal);
    if (path.length > 2) { tf.routes.set(v.id, { path, index: 1 }); return; }
  }
  tf.routes.set(v.id, { path: [start], index: 0 });
}
export function createTrafficFleet(world: TrafficWorld, seed = 7): TrafficFleet {
  const fleet = createFleet(seed, 0) as TrafficFleet;
  fleet.routes = new Map(); fleet.boatDir = new Map(); fleet.impacts = 0;
  const placeOnRoad = (v: Vehicle, nearX: number, nearZ: number) => {
    const id = nearestNode(world.graph, nearX, nearZ);
    const n = world.graph.nodes[id];
    const e = n.edges[0];
    const t = e ? world.graph.nodes[e.to] : n;
    v.state = { ...initialDriveState(Math.atan2(t.x - n.x, -(t.z - n.z))), x: n.x, z: n.z };
  };
  if (world.waterfront) fleet.vehicles.slice(0, 6).forEach(v => placeWaterfrontCar(fleet, world, v));
  else {
    placeOnRoad(fleet.vehicles[0], 0, 0);
    fleet.vehicles.slice(1, 6).forEach((v, i) => {
      const angle = (i / 5) * Math.PI * 2;
      placeOnRoad(v, Math.sin(angle) * (140 + i * 45), -Math.cos(angle) * (140 + i * 45));
      assignRoute(fleet, world, v);
    });
  }
  BOAT_IDS.forEach((id, i) => {
    const v = fleet.vehicles[id];
    const seg = world.channel[i === 0 ? 1 : 3];
    const lane = world.waterfront ? (i === 0 ? -13 : 13) : boatLane(id);
    v.state = { ...initialDriveState(i === 0 ? 0.1 : Math.PI - 0.1), x: seg.x + lane, z: seg.z, speed: i === 0 ? 3 : 6 };
    fleet.boatDir.set(id, i === 0 ? -1 : 1); // patrol toward opposite ends
  });
  return fleet;
}

/** Proactive braking / deadlock yield for a pilot input. */
export function avoidanceInput(v: Vehicle, input: DriveInput, others: readonly Vehicle[]): DriveInput {
  const fx = Math.sin(v.state.travel), fz = -Math.cos(v.state.travel);
  for (const o of others) {
    if (o.id === v.id || isBoat(o.id) !== isBoat(v.id)) continue;
    const dx = o.state.x - v.state.x, dz = o.state.z - v.state.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.01 || d > 26) continue;
    const ahead = (dx * fx + dz * fz) / d;
    if (ahead < 0.55) continue;
    const closing = v.state.speed - o.state.speed * Math.cos(angleDiff(o.state.travel, v.state.travel));
    const brakeDist = Math.max(7, Math.abs(v.state.speed) * 1.15);
    // Head-on deadlock: lower id yields (reverses), other proceeds.
    const facing = Math.abs(angleDiff(o.state.heading, v.state.heading)) > 2.4;
    if (facing && d < 15 && Math.abs(v.state.speed) < 1.2 && Math.abs(o.state.speed) < 1.2 && v.id < o.id) {
      return { gas: 0, brake: 1, turn: v.id % 2 ? 0.7 : -0.7, handbrake: false };
    }
    if (d < brakeDist && closing > -1) {
      return { ...input, gas: 0, brake: clamp(1.15 - d / brakeDist, 0.25, 1), handbrake: false };
    }
  }
  return input;
}

function boatTarget(tf: TrafficFleet, world: TrafficWorld, v: Vehicle): { x: number; z: number } {
  // Waypoint tracking along the curved channel: aim at the next centreline
  // point in the patrol direction, flip only at the ends.
  let dir = tf.boatDir.get(v.id) ?? 1;
  const pts = world.channel;
  const proj = channelProject(pts, v.state.x, v.state.z);
  let idx = dir > 0 ? proj.seg : proj.seg + 1;
  const nearEnd = dir > 0
    ? Math.hypot(pts[0].x - v.state.x, pts[0].z - v.state.z) < 120
    : Math.hypot(pts[pts.length - 1].x - v.state.x, pts[pts.length - 1].z - v.state.z) < 120;
  if (nearEnd && proj.seg === (dir > 0 ? 0 : pts.length - 2)) { dir = -dir; tf.boatDir.set(v.id, dir); idx = dir > 0 ? 0 : pts.length - 1; }
  idx = Math.max(0, Math.min(pts.length - 1, idx));
  if (world.waterfront) {
    // On this straight, short reach aim through the intermediate vertices.
    // Reverse toward the inside of the channel, leaving room for each hull.
    const end = pts[dir > 0 ? 0 : pts.length - 1];
    const lane = (v.id === 6 ? -27 : 27) - dir * 14;
    return { x: end.x + lane, z: end.z };
  }
  const target = pts[idx];
  return { x: target.x + boatLane(v.id), z: target.z };
}

/** One shared fixed tick: roads, boats, walls, mutual avoidance/impacts. */
export function stepTraffic(tf: TrafficFleet, world: TrafficWorld, humanInput: DriveInput): void {
  tf.tick++;
  tf.impactMask = 0;
  const human = gatedHumanInput(tf, humanInput);
  for (const v of tf.vehicles) { // AI must never strand far out of bounds
    if (v.id !== tf.controlled && isOutsideCoverage(world, v) &&
        (world.waterfront || Math.hypot(v.state.x, v.state.z) > COVERAGE_RADIUS_M + 300)) recoverVehicle(tf, world, v);
  }
  const inputs = new Map<number, DriveInput>();
  for (const v of tf.vehicles) {
    if (v.id === tf.controlled) { inputs.set(v.id, human); continue; }
    if (!v.profile) { inputs.set(v.id, { gas: 0, brake: 0, turn: 0, handbrake: false }); continue; }
    // A player can leave their car parked across the loop to pilot a boat.
    const own = tf.vehicles[0].state, dx = own.x - v.state.x, dz = own.z - v.state.z;
    const parked = world.waterfront && !isBoat(v.id) && Math.abs(own.speed) < (tf.controlled ? 1.2 : 0.2) && dx * dx + dz * dz < 28 * 28;
    // Allow extra clearance to pass a blocked waypoint without circling back.
    const reach = parked ? 13 : 9;
    let target: { x: number; z: number };
    if (isBoat(v.id)) target = boatTarget(tf, world, v);
    else {
      let r = tf.routes.get(v.id);
      if (!r || r.index >= r.path.length) { assignRoute(tf, world, v); r = tf.routes.get(v.id)!; }
      while (r.index < r.path.length - 1) {
        const n = world.graph.nodes[r.path[r.index]];
        const distance = Math.hypot(n.x - v.state.x, n.z - v.state.z);
        if (distance > (world.waterfront ? reach : v.id === 1 ? 19 : 13)) break;
        // Two clear edges can still form a blocked diagonal. During Learner's
        // long lookahead, keep aiming at the corner until the shortcut clears.
        // Allow normal advancement within 8 m so we never orbit a close node.
        if (!world.waterfront && v.id === 1 && distance > 8) {
          const next = world.graph.nodes[r.path[r.index + 1]];
          if (!clearRoad(world.walls, v.state, next, Math.hypot(next.x - v.state.x, next.z - v.state.z))) break;
        }
        r.index++;
      }
      const n = world.graph.nodes[r.path[Math.min(r.index, r.path.length - 1)]];
      target = { x: n.x, z: n.z };
      if (r.index >= r.path.length - 1 && Math.hypot(n.x - v.state.x, n.z - v.state.z) < (world.waterfront ? reach : v.id === 1 ? 30 : 16)) {
        if (r.path.length > 1) v.reached++;
        tf.rejoin?.delete(v.id);
        assignRoute(tf, world, v);
      }
    }
    // Short blocks require a tighter common pace. Account for command lag
    // to stop slower responders overshooting corners and bunching up.
    const roadSpeed = world.waterfront ? 9.2 - v.profile.delayTicks * 0.054 : Math.min(v.profile.targetSpeed * 0.55, 16);
    const profile = { ...v.profile, targetSpeed: isBoat(v.id) ? boatCap(v.id) : roadSpeed };
    // Tangent to a 6.2 m buffer around a parked car instead of a radial
    // repulsion that can send pilots into walls. Keep normal braking and
    // collisions. Near a tie favour the inside of this clockwise loop.
    if (parked) {
      profile.targetSpeed = 5.8;
      const toward = Math.atan2(dx, -dz);
      const desired = Math.atan2(target.x - v.state.x, v.state.z - target.z);
      const offset = angleDiff(desired, toward);
      const tangent = Math.asin(Math.min(0.95, 6.2 / Math.max(1, Math.hypot(dx, dz))));
      if (Math.abs(offset) < tangent) {
        const side = Math.abs(offset) < 0.1 ? angleDiff(v.state.heading, toward) : offset;
        const aim = toward + (side > -0.015 ? tangent : -tangent);
        target = { x: v.state.x + 12 * Math.sin(aim), z: v.state.z - 12 * Math.cos(aim) };
      }
    }
    const neighbours = tf.vehicles.filter(o => o.id !== v.id && (!parked || o.id !== 0)).map(o => o.state);
    let decided = decide(profile, v.state, target, neighbours);
    decided = avoidanceInput(v, decided, tf.vehicles);
    if (v.escapeTicks > 0) {
      v.escapeTicks--;
      decided = { gas: 0, brake: 1, turn: -decided.turn || 0.6, handbrake: false };
      if (v.escapeTicks === 0 && !isBoat(v.id)) assignRoute(tf, world, v);
    } else if (Math.abs(v.state.speed) < 0.6 && decided.gas > 0.2 && decided.brake === 0) {
      if (++v.stuckTicks > 100) { v.escapeTicks = 50; v.stuckTicks = 0; }
    } else v.stuckTicks = 0;
    v.queue.push(decided);
    inputs.set(v.id, v.queue.length > v.profile.delayTicks ? v.queue.shift()! : { gas: 0, brake: 0, turn: 0, handbrake: false });
  }
  // Integrate with substeps so max speed cannot tunnel through walls.
  for (const v of tf.vehicles) {
    const input = inputs.get(v.id)!;
    const steps = clamp(Math.ceil((Math.abs(v.state.speed) / 60) / 0.45), 1, 6);
    for (let i = 0; i < steps; i++) {
      v.state = isBoat(v.id)
        ? stepBoat(v.state, input, world.channel, 1 / (60 * steps), boatCap(v.id) * 1.12)
        : stepDrive(v.state, input, 1 / (60 * steps));
      if (!isBoat(v.id)) {
        const r = resolveWalls(v.state, world.walls);
        v.state = r.state;
        if (r.impact > 2) {
          tf.impacts++; tf.impactMask |= 1 << v.id;
          // After handoff, a wall can block the route back to the circuit.
          // Count distinct attempts near one spot, never human collisions.
          const watch = tf.rejoin?.get(v.id);
          if (watch && v.id !== tf.controlled && tf.tick - watch.tick >= 120) {
            const { x, z } = v.state;
            if (!watch.hits || Math.hypot(watch.x - x, watch.z - z) > 8 || tf.tick - watch.tick > 480) {
              watch.x = x; watch.z = z; watch.hits = 0;
            }
            watch.tick = tf.tick;
            if (++watch.hits >= 6) { recoverVehicle(tf, world, v); break; }
          }
        }
      }
    }
  }
  // Vehicle-vehicle impact impulses + positional separation (same medium).
  for (let i = 0; i < tf.vehicles.length; i++) for (let j = i + 1; j < tf.vehicles.length; j++) {
    const a = tf.vehicles[i], b = tf.vehicles[j];
    if (isBoat(a.id) !== isBoat(b.id)) continue;
    const minD = isBoat(a.id) ? 11 : 4.4;
    let dx = b.state.x - a.state.x, dz = b.state.z - a.state.z;
    let d = Math.hypot(dx, dz);
    if (d >= minD) continue;
    if (d < 0.01) { const a0 = (i * 2.4) % (Math.PI * 2); dx = Math.cos(a0); dz = Math.sin(a0); d = 0; }
    const nx = dx / (d || 1), nz = dz / (d || 1), push = (minD - d) / 2;
    a.state = { ...a.state, x: a.state.x - nx * push, z: a.state.z - nz * push };
    b.state = { ...b.state, x: b.state.x + nx * push, z: b.state.z + nz * push };
    // Signed normal impulse only when closing; tangent preserved.
    const vel = (st: DriveState) => ({ x: Math.sin(st.travel) * st.speed, z: -Math.cos(st.travel) * st.speed });
    const va = vel(a.state), vb = vel(b.state);
    const vn = (vb.x - va.x) * nx + (vb.z - va.z) * nz;
    if (vn < 0) {
      const j = (-(1 + 0.3) * vn) / 2; // equal mass, restitution 0.3
      if (vn < -2) tf.impactMask |= (1 << a.id) | (1 << b.id);
      a.state = withVelocity(a.state, va.x - j * nx, va.z - j * nz);
      b.state = withVelocity(b.state, vb.x + j * nx, vb.z + j * nz);
    }
    tf.impacts++;
    if (!isBoat(a.id)) { a.state = resolveWalls(a.state, world.walls).state; b.state = resolveWalls(b.state, world.walls).state; }
  }
}

// --- Coverage, spectate gating, out-of-bounds recovery -------------------
export const COVERAGE_RADIUS_M = 1100; // scene radius 1000 m + margin
/** Cars: beyond coverage radius of origin. Boats: far off the channel. */
export function isOutsideCoverage(world: TrafficWorld, v: Vehicle): boolean {
  return coverageFraction(world, v) > 1;
}
/** 0 at centre, 1 at the coverage boundary (warn from 0.8). */
export function coverageFraction(world: TrafficWorld, v: Vehicle): number {
  if (isBoat(v.id)) return channelProject(world.channel, v.state.x, v.state.z).d / (CHANNEL_HALF_WIDTH + 150);
  if (world.waterfront) {
    const { x, z } = v.state;
    let nearest = Infinity;
    for (const id of world.waterfront.loop) {
      const n = world.graph.nodes[id];
      nearest = Math.min(nearest, (x - n.x) ** 2 + (z - n.z) ** 2);
    }
    return Math.sqrt(nearest) / 160;
  }
  return Math.hypot(v.state.x, v.state.z) / COVERAGE_RADIUS_M;
}
/** Watching a vehicle you don't drive must never drive blind. */
export function gatedHumanInput(fleet: Fleet, input: DriveInput): DriveInput {
  return fleet.spectate === fleet.controlled ? input : IDLE_INPUT;
}
/** Teleport back in bounds: nearest road node / channel point, zero speed. */
export function recoverVehicle(tf: TrafficFleet, world: TrafficWorld, v: Vehicle): void {
  if (isBoat(v.id)) {
    const proj = channelProject(world.channel, v.state.x, v.state.z);
    const a = world.channel[proj.seg], b = world.channel[Math.min(proj.seg + 1, world.channel.length - 1)];
    const heading = Math.atan2(b.x - a.x, -(b.z - a.z));
    v.state = { ...initialDriveState(heading), x: proj.px + boatLane(v.id), z: proj.pz };
    return;
  }
  if (world.waterfront) {
    v.stuckTicks = 0; v.escapeTicks = 0; v.queue = [];
    placeWaterfrontCar(tf, world, v);
    tf.rejoin?.delete(v.id);
    return;
  }
  const id = nearestNode(world.graph, clamp(v.state.x, -900, 900), clamp(v.state.z, -900, 900));
  const n = world.graph.nodes[id];
  const e = n.edges[0];
  const t = e ? world.graph.nodes[e.to] : n;
  v.state = { ...initialDriveState(Math.atan2(t.x - n.x, -(t.z - n.z))), x: n.x, z: n.z };
  v.stuckTicks = 0; v.escapeTicks = 0; v.queue = [];
  if (v.profile) assignRoute(tf, world, v);
}
/** Release to AI, recovering the NPC first if it is out of bounds. */
export function releaseTraffic(tf: TrafficFleet, world: TrafficWorld): void {
  const id = tf.controlled;
  release(tf);
  if (id !== 0 && isOutsideCoverage(world, tf.vehicles[id])) recoverVehicle(tf, world, tf.vehicles[id]);
  else if (world.waterfront && id > 0 && !isBoat(id)) {
    assignRoute(tf, world, tf.vehicles[id]);
    (tf.rejoin ??= new Map()).set(id, { x: 0, z: 0, tick: -120, hits: 0 });
  }
}

/** Switching pilots is also a handback. Rejoin the previous driver's
 * route before changing control, even if the next vehicle is a boat. */
export function switchTrafficDriver(tf: TrafficFleet, world: TrafficWorld, id: number): void {
  if (!Number.isInteger(id) || id < 0 || id >= tf.vehicles.length) return;
  if (tf.controlled === id) { tf.spectate = id; return; }
  if (tf.controlled !== 0) releaseTraffic(tf, world);
  if (id !== 0) takeover(tf, id);
}
