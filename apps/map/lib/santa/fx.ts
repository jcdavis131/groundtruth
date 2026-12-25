// The sums behind Santa's animation (components/santa/paint.ts draws it): no DOM, no clock, and
// random numbers from a seed, so that a test sees the same night twice.

/** Random numbers from 0 to 1, the same for the same seed (mulberry32). */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 0 to 1, flat at both ends. */
export function ease(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return x * x * x * (x * (x * 6 - 15) + 10);
}

export interface Spring { x: number; v: number }

/** Pull towards a target. In small steps, so a slow phone and a fast screen see the same swing. */
export function spring(s: Spring, target: number, dt: number, hz: number, damping: number): void {
  const w = 2 * Math.PI * hz;
  const time = Math.min(dt, 0.25);
  const n = Math.max(1, Math.ceil(time / 0.005));
  const h = time / n;
  for (let i = 0; i < n; i++) {
    s.v += ((target - s.x) * w * w - 2 * damping * w * s.v) * h;
    s.x += s.v * h;
  }
}

/** The picture itself already climbs a little, so this much is enough. */
export const MAX_PITCH = (10 * Math.PI) / 180;

/** Which way he faces and how far his nose is up, from the way he goes on the screen (y down). */
export function aim(dx: number, dy: number, west: boolean): { west: boolean; pitch: number } {
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return { west, pitch: 0 };
  return { west: Math.abs(dx) > 0.08 * len ? dx < 0 : west, pitch: (-dy / len) * MAX_PITCH || 0 };
}

const TURN_S = 0.7;
const THIN = 0.06;

/** Turning round: the width he is drawn at, 1 facing west to -1 facing east. */
export function createTurn(west: boolean) {
  let p = west ? 0 : 1;
  return {
    step(toWest: boolean, dt: number): number {
      const by = dt / TURN_S;
      p = toWest ? Math.max(0, p - by) : Math.min(1, p + by);
      const c = Math.cos(Math.PI * (p * p * (3 - 2 * p)));
      return Math.abs(c) < THIN ? (c < 0 ? -THIN : THIN) : c;
    },
  };
}

/**
 * How the team stands about its anchor: the four numbers that turn and tilt it, which a canvas and a style
 * sheet read alike, and how high it flies over the place, as a part of its width.
 */
export interface Pose { a: number; b: number; c: number; d: number; lift: number }

/** `side` is the width of the turn (createTurn), `pitch` is nose up in radians. Writes into `out`. */
export function pose(side: number, pitch: number, lift: number, out: Pose): Pose {
  out.a = side * Math.cos(pitch);
  out.b = Math.sin(pitch);
  out.c = -side * out.b;
  out.d = Math.cos(pitch);
  out.lift = lift;
  return out;
}

/** The same pose for an element over the team frame, `high` times as high as wide, with its transform-origin on the anchor. */
export function cssPose(p: Pose, high: number): string {
  return `translateY(${((-100 * p.lift) / high).toFixed(2)}%) matrix(${p.a.toFixed(4)}, ${p.b.toFixed(4)}, ${p.c.toFixed(4)}, ${p.d.toFixed(4)}, 0, 0)`;
}

/** The frame of the gallop. Its speed changes over about a second, its phase never jumps. */
export function createGallop(frames: number, fps: number) {
  let phase = 0;
  let speed = 1;
  return {
    speed: () => speed,
    step(target: number, dt: number): number {
      speed += (target - speed) * (1 - Math.exp(-dt * 2.5));
      phase = (phase + speed * fps * dt) % frames;
      return Math.floor(phase) % frames;
    },
  };
}

/** Particles in fixed arrays: nothing is made or thrown away while the picture runs. */
export class Pool {
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly vx: Float32Array;
  readonly vy: Float32Array;
  readonly age: Float32Array;
  readonly life: Float32Array;
  readonly size: Float32Array;
  readonly kind: Uint8Array;
  readonly seed: Float32Array;
  private at = 0;

  constructor(readonly n: number) {
    this.x = new Float32Array(n);
    this.y = new Float32Array(n);
    this.vx = new Float32Array(n);
    this.vy = new Float32Array(n);
    this.age = new Float32Array(n);
    this.life = new Float32Array(n);
    this.size = new Float32Array(n);
    this.kind = new Uint8Array(n);
    this.seed = new Float32Array(n);
  }

  /** Takes the next place in the ring; when all are taken that is the oldest. */
  add(x: number, y: number, vx: number, vy: number, life: number, size: number, kind: number, seed: number): void {
    const i = this.at;
    this.at = (i + 1) % this.n;
    this.x[i] = x;
    this.y[i] = y;
    this.vx[i] = vx;
    this.vy[i] = vy;
    this.age[i] = 0;
    this.life[i] = life;
    this.size[i] = size;
    this.kind[i] = kind;
    this.seed[i] = seed;
  }

  step(dt: number, gravity: number, drag: number): void {
    const keep = Math.exp(-drag * dt);
    for (let i = 0; i < this.n; i++) {
      if (this.life[i] === 0) continue;
      this.age[i] += dt;
      if (this.age[i] >= this.life[i]) { this.life[i] = 0; continue; }
      this.vx[i] *= keep;
      this.vy[i] = this.vy[i] * keep + gravity * dt;
      this.x[i] += this.vx[i] * dt;
      this.y[i] += this.vy[i] * dt;
    }
  }

  alive(): number {
    let k = 0;
    for (let i = 0; i < this.n; i++) if (this.life[i] > 0) k++;
    return k;
  }

  /** How bright: quickly in, slowly out. */
  fade(i: number): number {
    if (this.life[i] === 0) return 0;
    const t = this.age[i] / this.life[i];
    return t < 0.12 ? t / 0.12 : (1 - t) / 0.88;
  }
}

export interface Falling { x: number; y: number; scale: number; alpha: number }

/** A present on its way from the sleigh (x0, y0) to the place, t from 0 to 1. Writes into `out`. */
export function giftAt(t: number, x0: number, y0: number, x1: number, y1: number, out: Falling): Falling {
  const hop = 0.55 * Math.abs(y1 - y0) * Math.sin(Math.PI * Math.min(1, t * 1.6)) * (1 - t);
  out.x = x0 + (x1 - x0) * t;
  out.y = y0 + (y1 - y0) * t * t - hop;
  out.scale = 1 - 0.85 * t * Math.sqrt(t);
  out.alpha = Math.min(1, t / 0.08, (1 - t) / 0.12);
  return out;
}

/**
 * Where on the screen the ride keeps the place under him: in the middle if there is room, else just
 * above the card, and far enough from the side he flies to that Rudolph's nose is still in the picture.
 */
export function placeAt(screen: { w: number; h: number }, cardTop: number, santa: number, ahead: number, west: boolean): { x: number; y: number } {
  const front = ahead * santa + 22; // his nose reaches further when the team tips down
  const off = Math.max(0, Math.min(front, screen.w - (1 - ahead) * santa) - screen.w / 2);
  return { x: screen.w / 2 + (west ? off : -off), y: Math.max(0.62 * santa, Math.min(screen.h / 2, cardTop - 28)) };
}

const EARTH = 6_371_000;
const RAD = Math.PI / 180;

/**
 * Where a camera that looks straight down, north up, must stand so that the place shows `right`
 * pixels to the right of the middle and `up` pixels above it. `screen` is the height in pixels.
 */
export function stand(lon: number, lat: number, right: number, up: number, screen: number, height: number, fovy: number): [lon: number, lat: number] {
  const slope = (Math.hypot(right, up) / (screen / 2)) * Math.tan(fovy / 2);
  if (slope < 1e-9) return [lon, lat];
  let a = 0;
  for (let i = 0; i < 8; i++) a = Math.asin(Math.min(1, (slope * (height + EARTH * (1 - Math.cos(a)))) / EARTH));
  const toPlace = Math.atan2(right, up);
  const p = lat * RAD;
  let away = toPlace + Math.PI;
  let c = p;
  let d = 0;
  for (let i = 0; i < 6; i++) {
    c = Math.asin(Math.max(-1, Math.min(1, Math.sin(p) * Math.cos(a) + Math.cos(p) * Math.sin(a) * Math.cos(away))));
    d = Math.atan2(Math.sin(away) * Math.sin(a) * Math.cos(p), Math.cos(a) - Math.sin(p) * Math.sin(c));
    // North turns a little on the way: aim again from where the camera now stands.
    away += toPlace - Math.atan2(Math.sin(-d) * Math.cos(p), Math.cos(c) * Math.sin(p) - Math.sin(c) * Math.cos(p) * Math.cos(d));
  }
  return [((lon + d / RAD + 540) % 360) - 180, c / RAD];
}
