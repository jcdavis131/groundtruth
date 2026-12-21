// Seven named autonomous pilots sharing the human's fixed 60 Hz tick on
// the live globe. Pure: no Cesium, no DOM. Policies issue the same
// DriveInput a human does; hill-climbing (scripts/globe-pilots.cjs)
// mirrors these equations and never auto-promotes.
import { initialDriveState, stepDrive, type DriveInput, type DriveState } from "./drive";

export interface PilotProfile {
  name: string;
  targetSpeed: number; // m/s cruise
  delayTicks: number; // reaction delay at 60 Hz
  drift: boolean;
  lookahead: number; // m, waypoint acceptance / anticipation
  color: string;
}
export const PILOT_PROFILES: PilotProfile[] = [
  { name: "Learner", targetSpeed: 11, delayTicks: 18, drift: false, lookahead: 26, color: "#4da3ff" },
  { name: "Courier", targetSpeed: 24, delayTicks: 8, drift: false, lookahead: 34, color: "#ffd23f" },
  { name: "Drifter", targetSpeed: 23, delayTicks: 6, drift: true, lookahead: 30, color: "#ff4dd2" },
  { name: "Scout", targetSpeed: 16, delayTicks: 10, drift: false, lookahead: 44, color: "#51e07a" },
  { name: "Racer", targetSpeed: 32, delayTicks: 4, drift: true, lookahead: 52, color: "#ff3b30" },
  { name: "Skipper", targetSpeed: 21, delayTicks: 12, drift: false, lookahead: 38, color: "#2ee6d6" },
  { name: "Rescue", targetSpeed: 14, delayTicks: 14, drift: false, lookahead: 30, color: "#ff8a3d" },
];
export const HUMAN_COLOR = "#e8641c";

/** Deterministic seeded RNG (mulberry32). */
export function seededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
export const angleDiff = (a: number, b: number) => Math.atan2(Math.sin(a - b), Math.cos(a - b));

export interface Waypoint { x: number; z: number }
/** Seeded ring waypoint 120–280 m out, so pilots roam nearby visibly. */
export function ringWaypoint(rng: () => number): Waypoint {
  const angle = rng() * Math.PI * 2;
  const radius = 120 + rng() * 160;
  return { x: Math.sin(angle) * radius, z: -Math.cos(angle) * radius };
}

/**
 * One policy decision. Steers to target, adds separation steering away
 * from neighbours inside 14 m, brakes for sharp turns, drifts if the
 * profile allows. Pure function of its arguments.
 */
export function decide(
  profile: PilotProfile, state: DriveState, target: Waypoint,
  neighbours: readonly DriveState[],
): DriveInput {
  let dx = target.x - state.x;
  let dz = target.z - state.z;
  for (const n of neighbours) {
    const ox = state.x - n.x, oz = state.z - n.z;
    const d2 = ox * ox + oz * oz;
    if (d2 > 0.01 && d2 < 14 * 14) {
      const w = (14 - Math.sqrt(d2)) * 6; // separation push, metres-ish
      dx += (ox / Math.sqrt(d2)) * w;
      dz += (oz / Math.sqrt(d2)) * w;
    }
  }
  const desired = Math.atan2(dx, -dz); // heading clockwise from north
  const diff = angleDiff(desired, state.heading);
  const turn = clamp(diff * 1.6, -1, 1);
  const sharp = Math.abs(diff) > 0.85;
  const cruise = profile.targetSpeed * (sharp ? 0.45 : 1);
  const handbrake = profile.drift && sharp && state.speed > 12;
  return {
    gas: state.speed < cruise ? clamp((cruise - state.speed) / 6 + 0.35, 0, 1) : 0,
    brake: state.speed > cruise + 4 ? 0.7 : 0,
    turn, handbrake,
  };
}

export interface Vehicle {
  id: number; // 0 = human's own car, 1..7 pilots
  name: string;
  color: string;
  profile: PilotProfile | null;
  state: DriveState;
  target: Waypoint;
  queue: DriveInput[]; // reaction-delay buffer (pilots)
  stuckTicks: number;
  escapeTicks: number;
  reached: number;
}
export interface Fleet {
  vehicles: Vehicle[];
  tick: number;
  /** Vehicle the camera follows. */
  spectate: number;
  /** Vehicle the human currently controls (0 = own car). */
  controlled: number;
  rng: () => number;
}

export function createFleet(seed = 7, heading = 0): Fleet {
  const rng = seededRng(seed);
  const vehicles: Vehicle[] = [{
    id: 0, name: "You", color: HUMAN_COLOR, profile: null,
    state: initialDriveState(heading), target: { x: 0, z: 0 },
    queue: [], stuckTicks: 0, escapeTicks: 0, reached: 0,
  }];
  PILOT_PROFILES.forEach((profile, i) => {
    // Spawn in a loose arc nearby, visible from the start.
    const angle = heading + (i - 3) * 0.42;
    const dist = 26 + (i % 3) * 14;
    const state = initialDriveState(angle);
    state.x = Math.sin(angle) * dist;
    state.z = -Math.cos(angle) * dist;
    vehicles.push({
      id: i + 1, name: profile.name, color: profile.color, profile,
      state, target: ringWaypoint(rng), queue: [], stuckTicks: 0, escapeTicks: 0, reached: 0,
    });
  });
  return { vehicles, tick: 0, spectate: 0, controlled: 0, rng };
}

/** Human takes over a pilot vehicle in place; its AI pauses. */
export function takeover(fleet: Fleet, id: number): void {
  if (id < 0 || id >= fleet.vehicles.length) return;
  fleet.controlled = id;
  fleet.spectate = id;
  fleet.vehicles[id].queue = [];
  fleet.vehicles[id].escapeTicks = 0;
}
/** Release a taken-over pilot back to its AI; human returns to own car. */
export function release(fleet: Fleet): void {
  fleet.controlled = 0;
  fleet.spectate = 0;
}
export function spectate(fleet: Fleet, id: number): void {
  if (id >= 0 && id < fleet.vehicles.length) fleet.spectate = id;
}

/** Advance all 8 vehicles one shared fixed tick (1/60 s). */
export function stepFleet(fleet: Fleet, human: DriveInput): void {
  fleet.tick++;
  const states = fleet.vehicles.map((v) => v.state);
  fleet.vehicles.forEach((v, i) => {
    let input: DriveInput;
    if (i === fleet.controlled) {
      input = human;
    } else if (v.profile) {
      const neighbours = states.filter((_, j) => j !== i);
      let decided = decide(v.profile, v.state, v.target, neighbours);
      // Stuck detection: wants to move but isn't -> reverse escape.
      if (v.escapeTicks > 0) {
        v.escapeTicks--;
        decided = { gas: 0, brake: 1, turn: -decided.turn, handbrake: false };
      } else if (Math.abs(v.state.speed) < 0.6 && decided.gas > 0.2) {
        if (++v.stuckTicks > 90) { v.escapeTicks = 45; v.stuckTicks = 0; }
      } else v.stuckTicks = 0;
      // Reaction delay: emit the decision from delayTicks ago.
      v.queue.push(decided);
      input = v.queue.length > v.profile.delayTicks ? v.queue.shift()! : { gas: 0, brake: 0, turn: 0, handbrake: false };
      // Waypoint reached -> retarget on the ring.
      if (Math.hypot(v.target.x - v.state.x, v.target.z - v.state.z) < v.profile.lookahead) {
        v.reached++;
        v.target = ringWaypoint(fleet.rng);
      }
    } else {
      input = { gas: 0, brake: 0, turn: 0, handbrake: false }; // own car parked while taken over elsewhere
    }
    v.state = stepDrive(v.state, input);
  });
}
