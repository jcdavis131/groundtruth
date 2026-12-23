// The way down, as plain numbers: no globe, no clock. Heights are metres, angles degrees.
//
// Falling and travelling at once is a pan and a zoom, and the smoothest of those is known: van Wijk
// and Nuij, "Smooth and efficient zooming and panning" (InfoVis 2003). Along it the picture moves at
// one even speed for the eye. A spot in view is reached by falling only; for one far away the camera
// climbs first, just far enough to see both.

import { bearing, destination, haversine } from "@/lib/globe/geo";

export interface CameraView {
  lat: number;
  lon: number;
  /** Metres above the ellipsoid. */
  height: number;
  /** Clockwise from north. */
  heading: number;
  /** 0 is level, -90 straight down. */
  pitch: number;
}

const RAD = Math.PI / 180;
const EARTH_M = 6_371_008.8;
/** Trade-off between panning and zooming; the paper's user test found 1.42. */
const RHO = Math.SQRT2;
/** Metres of ground in view per metre of height. */
const SEEN = 1.15;

const smooth = (t: number, a = 0, b = 1) => {
  const k = Math.max(0, Math.min(1, (t - a) / (b - a)));
  return k * k * (3 - 2 * k);
};
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
/** The shorter way round from one heading to another. */
const turn = (a: number, b: number) => ((((b - a) % 360) + 540) % 360) - 180;

export interface DivePath {
  /** How long the way is for the eye: falling to half the height is about 0.5. */
  length: number;
  /** The camera at 0 (where it is now, exactly) to 1 (the last view, exactly). */
  pose(t: number): CameraView;
  /**
   * The ground turned out to lie `ground` metres high, learnt at `t`: the rest of the way ends that much higher or lower.
   * `atOnce` when the drawn ground itself has just moved a long way: the camera goes with it, so it is never under it.
   */
  raise(ground: number, t: number, atOnce?: boolean): void;
}

/** From the camera as it stands to `to`, the view that ends the dive. `ground` is the height of the ground there. */
export function divePath(from: CameraView, to: CameraView, ground: number): DivePath {
  const far = haversine(from.lat, from.lon, to.lat, to.lon);
  const start = Math.max(60, from.height - ground);
  const last = Math.max(20, to.height - ground);
  const w0 = SEEN * start;
  const w1 = SEEN * last;
  // Under a metre the pan has no direction worth following.
  const pan = far > 1 ? far : 0;
  const b = (w: number, sign: 1 | -1) => (w1 * w1 - w0 * w0 + sign * RHO ** 4 * pan * pan) / (2 * w * RHO * RHO * pan);
  const r0 = pan ? -Math.asinh(b(w0, 1)) : 0;
  const r1 = pan ? -Math.asinh(b(w1, -1)) : 0;
  const length = Math.max(1e-6, pan ? (r1 - r0) / RHO : Math.abs(Math.log(w1 / w0)) / RHO);
  const course = pan ? bearing(from.lat, from.lon, to.lat, to.lon) : 0;

  /** Metres along the ground, and the height above it. */
  const at = (t: number): [number, number] => {
    const x = RHO * length * t;
    if (!pan) return [far * t, start * (last / start) ** t];
    const c = Math.cosh(x + r0);
    return [((w0 / (RHO * RHO)) * Math.sinh(x)) / c, (w0 * Math.cosh(r0)) / c / SEEN];
  };
  // What the camera looks at in the end: the spot.
  const [spotLon, spotLat] = destination(to.lat, to.lon, to.heading, last / Math.tan(Math.max(1, -to.pitch) * RAD));
  /** The pitch that has the spot halfway up the picture. Behind the camera or under it: straight down. */
  const aim = (lat: number, lon: number, above: number, heading: number) => {
    const angle = haversine(lat, lon, spotLat, spotLon) / EARTH_M;
    const ahead = Math.cos((bearing(lat, lon, spotLat, spotLon) - heading) * RAD);
    return -Math.min(90, Math.atan2(EARTH_M + above - EARTH_M * Math.cos(angle), EARTH_M * Math.sin(angle) * ahead) / RAD);
  };
  const swing = turn(from.heading, to.heading);
  const where = (t: number) => {
    const [along, above] = at(t);
    const [lon, lat] = pan ? destination(from.lat, from.lon, course, along) : [mix(from.lon, to.lon, t), mix(from.lat, to.lat, t)];
    return { lat, lon, above, heading: (from.heading + swing * smooth(t, 0.1, 0.95) + 360) % 360 };
  };
  /** The aim, evened out over a short stretch: past a pole or right over the spot it would snap round. */
  const steady = (t: number) => {
    const reach = Math.min(0.05, t, 1 - t);
    let sum = 0;
    for (let i = -4; i <= 4; i++) {
      const p = where(t + (reach * i) / 4);
      sum += aim(p.lat, p.lon, p.above, p.heading);
    }
    return sum / 9;
  };
  const lift = from.height - ground - start;
  const offFrom = from.pitch - aim(from.lat, from.lon, start, from.heading);
  const offTo = to.pitch - aim(to.lat, to.lon, last, to.heading);
  let raised = { was: 0, by: 0, since: 0 };
  const extra = (t: number) => mix(raised.was, raised.by, raised.since < 1 ? smooth(t, raised.since, 1) : 1);

  return {
    length,
    pose(t) {
      if (t <= 0) return { ...from };
      if (t >= 1) return { ...to, height: to.height + raised.by };
      const { lat, lon, above, heading } = where(t);
      const pitch = steady(t) + offFrom * (1 - smooth(t, 0, 0.55)) + offTo * smooth(t, 0.55, 1);
      return { lat, lon, height: ground + above + lift * (1 - smooth(t)) + extra(t), heading, pitch: Math.max(-90, Math.min(0, pitch)) };
    },
    raise(to, t, atOnce = false) {
      const by = to - ground;
      raised = { was: atOnce ? by : extra(t), by, since: t };
    },
  };
}

/** Seconds from rest to full speed, more or less. */
const EASE = 4;
/** The speed at the very end, in path length per second: a fall that goes on, not a stop. */
const COMING_IN = 0.2;
/** The same in e-folds of height per second, as the city page takes it over. */
export const LAST_FALL = COMING_IN * RHO;
/** How much of the way is left where a late city holds the camera: about 1.7 times the last height. */
const HOLD_AT = Math.log(1.7) / RHO;

/** Moves along a path. While the city is not ready the camera glides on, ever slower, and never arrives. */
export class Fall {
  /** 0 to 1 along the path. */
  t = 0;
  /** Path length per second. */
  speed = 0;
  /** The city is what the camera waits for. */
  holding = false;
  private readonly cruise: number;

  constructor(private readonly path: DivePath) {
    this.cruise = path.length / Math.min(8, 0.7 + 0.6 * path.length);
  }

  get landed(): boolean {
    return this.t === 1;
  }

  /** One frame of `dt` seconds. Returns where along the path the camera is. */
  step(dt: number, ready: boolean): number {
    // A page that stood still (another tab, a long task) goes on from where it was.
    const s = Math.min(dt, 0.1);
    const { length } = this.path;
    const left = length * (1 - this.t);
    let want = Math.min(this.cruise, COMING_IN + left * 1.5);
    this.holding = !ready && left < HOLD_AT * 1.5;
    if (!ready) want = Math.min(want, left > HOLD_AT ? 0.06 + (left - HOLD_AT) * 1.5 : left * 0.12);
    this.speed += (want - this.speed) * Math.min(1, s * EASE);
    // The braking lags a little behind; without the city it must still not arrive.
    const next = this.t + (this.speed * s) / length;
    this.t = ready ? (next > 1 - 1e-4 ? 1 : next) : Math.max(this.t, Math.min(next, 1 - 0.01 / length, 0.999));
    return this.t;
  }
}
