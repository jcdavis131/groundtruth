// Pure free-drive physics in local ENU metres around a start point.
// Heading is radians clockwise from north; x east, z south (screen/map
// convention matching practice). No Cesium, no DOM: unit-tested directly.

export interface DriveState {
  x: number; z: number;
  /** Radians clockwise from north. */
  heading: number;
  /** Direction of travel; lags heading while drifting. */
  travel: number;
  speed: number; // m/s, signed
  steer: number; // -1..1
  wheelSpin: number; // radians, visual only
}
export interface DriveInput { gas: number; brake: number; turn: number; handbrake: boolean }
export const IDLE_INPUT: DriveInput = { gas: 0, brake: 0, turn: 0, handbrake: false };
export type DriveCamera = "chase" | "hood" | "top";
export const DRIVE_CAMERAS: DriveCamera[] = ["chase", "hood", "top"];
export function nextDriveCamera(c: DriveCamera): DriveCamera {
  return DRIVE_CAMERAS[(DRIVE_CAMERAS.indexOf(c) + 1) % DRIVE_CAMERAS.length];
}
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const approach = (v: number, target: number, delta: number) => v + clamp(target - v, -delta, delta);

export function initialDriveState(heading = 0): DriveState {
  return { x: 0, z: 0, heading, travel: heading, speed: 0, steer: 0, wheelSpin: 0 };
}

/** One fixed step. Call at 60 Hz with dt=1/60 (accumulator in the view). */
export function stepDrive(s: DriveState, input: DriveInput, dt = 1 / 60): DriveState {
  const gas = clamp(input.gas || 0, 0, 1);
  const brake = clamp(input.brake || 0, 0, 1);
  const turn = clamp(input.turn || 0, -1, 1);
  const steer = approach(s.steer, turn, (turn ? 4.3 : 6.5) * dt);
  const target = input.handbrake ? 0 : brake ? -9 * brake : gas * 44;
  const accel = input.handbrake ? 20 : brake && s.speed > 0 ? 18 : gas && s.speed < 0 ? 15 : brake ? 6 : gas ? 12 : 2.4;
  const speed = approach(s.speed, target, accel * dt);
  const yawRate = (input.handbrake ? 2.5 : 2.0 / (1 + Math.abs(speed) * 0.028)) * steer * clamp(speed / 6, -1, 1);
  const heading = s.heading + yawRate * dt;
  // Travel direction chases heading; handbrake loosens the grip (drift).
  const grip = input.handbrake ? 0.055 : 0.38;
  let diff = heading - s.travel;
  diff = Math.atan2(Math.sin(diff), Math.cos(diff));
  const travel = s.travel + diff * Math.min(1, grip * dt * 60);
  return {
    x: s.x + Math.sin(travel) * speed * dt,
    z: s.z - Math.cos(travel) * speed * dt,
    heading, travel, speed, steer,
    wheelSpin: s.wheelSpin + (speed / 0.34) * dt,
  };
}

/** ENU offset (m) to lon/lat degrees around an origin. */
export function enuToLonLat(originLon: number, originLat: number, x: number, z: number): [number, number] {
  const lat = originLat - z / 111_320;
  const lon = originLon + x / (111_320 * Math.max(0.05, Math.cos((originLat * Math.PI) / 180)));
  return [lon, lat];
}

export function keysToInput(keys: ReadonlySet<string>): DriveInput {
  const has = (...codes: string[]) => codes.some((c) => keys.has(c));
  return {
    gas: has("KeyW", "ArrowUp") ? 1 : 0,
    brake: has("KeyS", "ArrowDown") ? 1 : 0,
    turn: (has("KeyD", "ArrowRight") ? 1 : 0) - (has("KeyA", "ArrowLeft") ? 1 : 0),
    handbrake: has("Space"),
  };
}

export interface PadLike { axes?: readonly number[]; buttons?: readonly { value: number }[] }
export function gamepadToInput(pad: PadLike | null | undefined): DriveInput {
  if (!pad) return IDLE_INPUT;
  const v = (i: number) => clamp(Number(pad.buttons?.[i]?.value) || 0, 0, 1);
  const x = clamp(Number(pad.axes?.[0]) || 0, -1, 1);
  const turn = Math.sign(x) * Math.pow(Math.max(0, (Math.abs(x) - 0.13) / 0.87), 1.4);
  return { gas: Math.max(v(7), v(0)), brake: Math.max(v(6), v(1)), turn, handbrake: v(2) > 0.5 };
}

export function mergeInputs(a: DriveInput, b: DriveInput): DriveInput {
  return {
    gas: Math.max(a.gas, b.gas), brake: Math.max(a.brake, b.brake),
    turn: clamp(a.turn + b.turn, -1, 1), handbrake: a.handbrake || b.handbrake,
  };
}
