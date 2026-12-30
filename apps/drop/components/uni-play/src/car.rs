//! Cars. The tyre curve, friction sharing, stop limit, steering limits, slide reflex, stability help, handbrake and
//! rest logic are ported from proofs/movers/src/car.rs, commit 8a728c9. The full rigid body there is replaced by a
//! level body with sprung heave, pitch and roll, because our world has walls only as upright circles.
//!
//! Signs: heading and yaw rate clockwise from above, pitch + = nose up, roll + = right side down.

use crate::Car;
use crate::math::*;
use crate::walk::{DECK, DECK_WIDTH};
use crate::world::Safe;

/// Sizes match the models in uni-life. The rest is tuned for play, not measured from any real car.
#[derive(Clone, Copy)]
pub struct Spec {
    /// Width, length, height.
    pub size: [f64; 3],
    pub mass: f64,
    pub cg: f64,
    pub base: f64,
    pub track: f64,
    pub wheel: f64,
    /// Strongest engine torque, newton metres.
    pub torque: f64,
    /// Scales every gear.
    pub gearing: f64,
    /// Air drag, newtons per (m/s) squared.
    pub drag: f64,
    pub grip: f64,
    /// Share of the drive at the rear wheels.
    pub rear: f64,
    pub lock: f64,
    /// Body bounce, per second.
    pub hz: f64,
}

pub fn spec(kind: u8) -> Spec {
    match kind {
        1 => Spec {
            size: [1.94, 4.75, 1.75],
            mass: 1900.0,
            cg: 0.62,
            base: 2.86,
            track: 1.64,
            wheel: 0.37,
            torque: 330.0,
            gearing: 1.09,
            drag: 1.05,
            grip: 1.0,
            rear: 0.5,
            lock: 0.60,
            hz: 1.5,
        },
        2 => Spec {
            size: [2.02, 5.7, 2.2],
            mass: 2300.0,
            cg: 0.72,
            base: 3.5,
            track: 1.7,
            wheel: 0.36,
            torque: 330.0,
            gearing: 1.2,
            drag: 1.45,
            grip: 0.95,
            rear: 1.0,
            lock: 0.64,
            hz: 1.5,
        },
        3 => Spec {
            size: [2.54, 12.0, 3.1],
            mass: 12000.0,
            cg: 1.05,
            base: 6.4,
            track: 2.1,
            wheel: 0.48,
            torque: 1350.0,
            gearing: 2.35,
            drag: 4.5,
            grip: 0.8,
            rear: 1.0,
            lock: 0.78,
            hz: 1.3,
        },
        _ => Spec {
            size: [1.84, 4.7, 1.45],
            mass: 1450.0,
            cg: 0.52,
            base: 2.8,
            track: 1.56,
            wheel: 0.33,
            torque: 262.0,
            gearing: 1.0,
            drag: 0.86,
            grip: 1.03,
            rear: 0.7,
            lock: 0.62,
            hz: 1.6,
        },
    }
}

/// Engine turns per wheel turn, final drive included.
const GEARS: [f64; 5] = [15.0, 10.0, 7.2, 5.4, 4.2];
const REDLINE: f64 = 6600.0;
const SHIFT: f64 = 0.14;
const SUB: usize = 2;
const REVERSE: f64 = 11.0;
/// How much the world may look at in a step to tell all the circles of a car which way is out, see `World::way_out`.
const LOOK: u32 = 60_000;
/// One wheel on a kerb tips all of the car: the far corner of a bus would be 0.08 m lower than the road that it stands on.
const TIP: f64 = 0.25;
/// No car leans further than this.
const LEAN: f64 = 0.8;

/// Share of the strongest torque at an engine speed.
fn torque(rpm: f64) -> f64 {
    let x = (rpm - 4200.0) / 5200.0;
    (1.0 - x * x) * (1.0 - smooth(REDLINE, REDLINE + 250.0, rpm))
}

#[derive(Clone, Copy, Default)]
pub struct Pedals {
    /// + gas, - brake, and reverse once stopped.
    pub ahead: f64,
    pub steer: f64,
    pub hand: bool,
}

#[derive(Clone)]
pub struct Rig {
    pub kind: u8,
    pub paint: u32,
    /// Point on the road under the middle of the car.
    pub at: [f64; 3],
    pub vel: [f64; 2],
    /// Never wrapped.
    pub heading: f64,
    pub turn: f64,
    pub pitch: f64,
    pub roll: f64,
    /// Steering wheel, -1..1, and the front wheel angle it gives.
    pub steer: f64,
    pub angle: f64,
    pub spin: f64,
    pub gear: usize,
    pub rpm: f64,
    /// Eased push along the car, m/s2, for the camera.
    pub push: f64,
    /// Heave, pitch and roll speeds.
    lift: [f64; 3],
    road: [f64; 4],
    squash: [f64; 4],
    shift: f64,
    since_shift: f64,
    under: f64,
    /// Seconds since a wall was touched.
    apart: f64,
    /// How far it leaned up or down where it was left, until its first step looks at the road there.
    fresh: Option<f64>,
    still: u32,
    /// The last place that was clear of walls, or where it was found.
    clear: ([f64; 2], f64),
    /// It has been put where it is because there was no room at the clear place either, and there is none here.
    lost: bool,
    /// Where asking again would be in vain: as long as it goes and turns no further than that, and for how many steps.
    vain: Option<([f64; 6], f64, u32)>,
    /// What it was over there, see `World::over`: that on whose roof it stands, and with it that past whose edge it has sunk.
    roofs: Vec<u64>,
    over: Vec<u64>,
}

impl Rig {
    pub fn new(car: &Car) -> Self {
        let ok = |v: f32| if v.is_finite() { f64::from(v) } else { 0.0 };
        let heading = ok(car.heading) % TAU;
        let speed = ok(car.speed).clamp(-REVERSE, 60.0);
        let at = car.pos.map(ok);
        Self {
            kind: car.kind,
            paint: car.paint,
            at,
            heading,
            vel: [heading.sin() * speed, heading.cos() * speed],
            turn: 0.0,
            pitch: ok(car.pitch).clamp(-LEAN, LEAN),
            roll: ok(car.roll).clamp(-LEAN, LEAN),
            steer: 0.0,
            angle: 0.0,
            spin: ok(car.wheel),
            gear: 0,
            rpm: 900.0,
            push: 0.0,
            lift: [0.0; 3],
            road: [at[2]; 4],
            squash: [0.0; 4],
            shift: 0.0,
            since_shift: 1.0,
            under: 0.0,
            apart: 9.0,
            fresh: Some(ok(car.pitch).clamp(-LEAN, LEAN)),
            still: 0,
            clear: ([at[0], at[1]], heading),
            lost: false,
            vain: None,
            roofs: Vec::new(),
            over: Vec::new(),
        }
    }
    /// What it can stand on, see `World::roof_of`.
    pub fn roofs(&self) -> &[u64] {
        &self.roofs
    }
    pub fn finite(&self) -> bool {
        self.at
            .iter()
            .chain(&self.vel)
            .chain(&self.lift)
            .chain(&[self.heading, self.turn, self.pitch, self.roll, self.spin, self.push, self.steer])
            .all(|v| v.is_finite())
    }
    pub fn speed(&self) -> f64 {
        self.vel[0] * self.heading.sin() + self.vel[1] * self.heading.cos()
    }
    pub fn pace(&self) -> f64 {
        self.vel[0].hypot(self.vel[1])
    }
    /// How far the travel points right of the nose.
    pub fn slide(&self) -> f64 {
        let (s, c) = self.heading.sin_cos();
        let v = self.vel[0] * s + self.vel[1] * c;
        if v > 1.0 { (self.vel[0] * c - self.vel[1] * s).atan2(v) } else { 0.0 }
    }
    pub fn show(&self, before: &Rig, t: f64) -> Car {
        let l = |a: f64, b: f64| lerp(a, b, t) as f32;
        let p = lerp3(before.at, self.at, t);
        Car {
            pos: [p[0] as f32, p[1] as f32, p[2] as f32],
            heading: wrap(lerp(before.heading, self.heading, t)) as f32,
            pitch: l(before.pitch, self.pitch),
            roll: l(before.roll, self.roll),
            speed: l(before.speed(), self.speed()),
            steer: l(before.angle, self.angle),
            wheel: lerp(before.spin, self.spin, t).rem_euclid(TAU) as f32,
            paint: self.paint,
            kind: self.kind,
        }
    }

    /// Wheel spot in the car: metres right and ahead. Front left, front right, rear left, rear right.
    fn spot(s: &Spec, n: usize) -> [f64; 2] {
        [if n & 1 == 0 { -0.5 } else { 0.5 } * s.track, if n < 2 { 0.5 } else { -0.5 } * s.base]
    }

    pub fn step(&mut self, w: &Safe, i: &Pedals, dt: f64) {
        let s = spec(self.kind);
        let from = self.at;
        if let Some(left) = self.fresh.take() {
            self.pitch = left;
            self.settle_on(w, &s)
        }
        let before = self.clone();
        self.push = damp(self.push, 0.0, 3.0, dt);
        self.apart += dt;
        for _ in 0..SUB {
            self.sub(w, &s, i, dt / SUB as f64)
        }
        // Unloaded land is closed.
        if w.ground(self.at[0], self.at[1]).is_none() && w.ground(from[0], from[1]).is_some() {
            self.at[0] = from[0];
            self.at[1] = from[1];
            self.vel = [0.0; 2];
            self.turn = 0.0;
        }
        self.duck(w, &s, &before);
        self.walls(w, &s);
        self.gears(&s, i, dt);
    }

    /// What hangs overhead does not give way: it holds the car down in its springs, and where the road climbs on it stops it.
    fn duck(&mut self, w: &Safe, s: &Spec, before: &Rig) {
        /// Metres the springs give.
        const GIVE: f64 = 0.1;
        let was = before.at[2];
        if self.at[2] <= was {
            return;
        }
        let top = self.headroom(w, s, was);
        if self.at[2] <= top {
            return;
        }
        self.at[2] = top;
        self.lift[0] = self.lift[0].min(0.0);
        // The road as it is: what the wheels feel of it lags behind.
        let level = |r: &Rig| {
            let mut there = r.clone();
            there.sample(w, s, Some(1e6));
            there.road.iter().sum::<f64>() / 4.0
        };
        let now = level(self);
        if now > top + GIVE && now > level(before) {
            (self.at, self.heading) = (before.at, before.heading);
            (self.vel, self.turn, self.lift) = ([0.0; 2], 0.0, [0.0; 3]);
            self.apart = 0.0;
        }
    }

    /// How high the car can come up from `z` before it meets something that hangs over any part of it.
    fn headroom(&self, w: &Safe, s: &Spec, z: f64) -> f64 {
        let (sn, cs) = self.heading.sin_cos();
        let circles = (0..).map_while(|n| Self::circle(s, n));
        circles.map(|([lx, ly], r)| w.headroom(self.at[0] + sn * ly + cs * lx, self.at[1] + cs * ly - sn * lx, z, r)).fold(f64::INFINITY, f64::min)
    }

    fn settle_on(&mut self, w: &Safe, s: &Spec) {
        // It may have been left on a roof.
        self.look_down(w, s, [self.at[2] + TIP, self.pitch.sin(), -self.roll.sin()]);
        self.sample(w, s, None);
        self.squash = [G / (TAU * s.hz).powi(2); 4];
        let r = self.road;
        let on_roof = |n| {
            let at = self.wheel(s, n);
            w.roof_of(at[0], at[1], self.roofs()) == Some(r[n])
        };
        if (0..4).any(on_roof) {
            // As it was left, also when it leans over the edge.
            return;
        }
        let (was, level) = (self.at[2], r.iter().sum::<f64>() / 4.0);
        // One left under something low was held down by it, and still is.
        self.at[2] = if level > was && level < was + 0.5 { level.min(self.headroom(w, s, was)) } else { level };
        self.pitch = ((r[0] + r[1] - r[2] - r[3]) / (2.0 * s.base)).atan().clamp(-0.6, 0.6);
        self.roll = ((r[0] + r[2] - r[1] - r[3]) / (2.0 * s.track)).atan().clamp(-0.4, 0.4);
    }

    /// Where wheel `n` is on the map.
    fn wheel(&self, s: &Spec, n: usize) -> [f64; 2] {
        let [x, y] = Self::spot(s, n);
        let (sn, cs) = self.heading.sin_cos();
        [self.at[0] + sn * y + cs * x, self.at[1] + cs * y - sn * x]
    }

    /// The road under wheel `n`, or the roof there of what the car is over: whoever comes from above lands on that.
    fn under_wheel(&self, w: &Safe, s: &Spec, n: usize) -> Option<(f64, bool)> {
        let at = self.wheel(s, n);
        let road = self.road_at(w, at)?;
        let roof = w.roof_of(at[0], at[1], self.roofs());
        Some(roof.filter(|&r| road.1 || r > road.0).map_or(road, |r| (r, false)))
    }

    /// How high the car holds wheel `n`.
    fn height(&self, s: &Spec, n: usize) -> f64 {
        let [x, y] = Self::spot(s, n);
        self.at[2] + y * self.pitch.sin() - x * self.roll.sin()
    }

    /// What the car is over, as high as its wheels carry it, see `World::over`.
    fn look_down(&mut self, w: &Safe, s: &Spec, [middle, along, right]: [f64; 3]) {
        let ([x, y, z], (sn, cs)) = (self.at, self.heading.sin_cos());
        let circles = (0..)
            .map_while(|n| Self::circle(s, n))
            .map(|([lx, ly], r)| [x + sn * ly + cs * lx, y + cs * ly - sn * lx, middle + along * ly + right * lx, r].map(|v| v as f32));
        let circles: Vec<_> = circles.collect();
        self.roofs = w.0.over(z as f32, &circles, &self.roofs, false);
        // Only what it has sunk past is asked about once more. Mostly there is nothing of that kind.
        self.over.retain(|id| self.roofs.binary_search(id).is_err());
        if !self.over.is_empty() {
            self.over = w.0.over(z as f32, &circles, &self.over, true);
        }
        if self.over.is_empty() {
            self.over.clone_from(&self.roofs);
        } else {
            for id in &self.roofs {
                if let Err(k) = self.over.binary_search(id) {
                    self.over.insert(k, *id);
                }
            }
        }
    }

    /// The road there, and whether all that is known of it is a bridge overhead.
    fn road_at(&self, w: &Safe, [x, y]: [f64; 2]) -> Option<(f64, bool)> {
        let g = w.ground(x, y)?;
        if g - self.at[2] <= DECK {
            return Some((g, false));
        }
        // Stay on the road below it.
        w.below(x, y, self.at[2]).map_or(Some((g, true)), |land| Some((land, false)))
    }

    /// Road height under each wheel. A round wheel climbs a kerb over a short distance, so the height it feels
    /// changes no faster than 45 degrees; `None` takes the true height at once.
    fn sample(&mut self, w: &Safe, s: &Spec, step: Option<f64>) -> bool {
        let most = step.map_or(f64::INFINITY, |dt| (self.pace() + 0.6) * dt);
        let mut moved = false;
        let mut decks = 0;
        for n in 0..4 {
            let Some((g, overhead)) = self.under_wheel(w, s, n) else { continue };
            if overhead && step.is_some() && self.under < DECK_WIDTH {
                decks += 1;
                continue;
            }
            let to = if (g - self.road[n]).abs() > 3.0 { g } else { toward(self.road[n], g, most) };
            moved |= (to - self.road[n]).abs() > 1e-6;
            self.road[n] = to;
        }
        if decks > 0 {
            self.under += self.pace() * step.unwrap_or(0.0)
        } else {
            self.under = 0.0
        }
        moved
    }

    /// How much a road at these heights under the wheels climbs along the car and to its right.
    fn slope(r: &[f64; 4], s: &Spec) -> [f64; 2] {
        [(r[0] + r[1] - r[2] - r[3]) / (2.0 * s.base), (r[1] + r[3] - r[0] - r[2]) / (2.0 * s.track)]
    }

    /// Where its wheels carry the car: how high in its middle, and how much that climbs along it and to its right. Its ends reach out over
    /// the edge of a bridge while the wheels are on it, and what lies under such an end is not what the car stands on.
    fn carried(&self, w: &Safe, s: &Spec) -> [f64; 3] {
        // A wheel in the air counts where the ground is, but at most this much lower than the car holds it. Who flies over a wall does not
        // stop there, but the nose of a bus that has run into one at the foot of a slope jumps by 0.9 m, and that does not take it over.
        const NOD: f64 = 1.0;
        let road = [0, 1, 2, 3].map(|n| {
            // As it is here and now, not as the wheel felt it a moment ago: one place has one answer, or a car put back to where it was
            // clear would not be clear there any more.
            let road = self.under_wheel(w, s, n).filter(|r| !r.1).map_or(self.road[n], |r| r.0);
            road.max(self.height(s, n) - NOD)
        });
        let [along, right] = Self::slope(&road, s);
        [road.iter().sum::<f64>() / 4.0 + TIP, along, right]
    }

    /// Largest useful wheel angle: enough to reach the tyres' limit, not so much that full lock is a crash.
    fn lock(s: &Spec, v: f64) -> f64 {
        ((s.base * G * s.grip / (v * v).max(1.0)).atan() + 0.096).min(s.lock)
    }

    fn sub(&mut self, w: &Safe, s: &Spec, i: &Pedals, dt: f64) {
        let bumped = self.sample(w, s, Some(dt));
        let (sn, cs) = self.heading.sin_cos();
        let vf = self.vel[0] * sn + self.vel[1] * cs;
        let vr = self.vel[0] * cs - self.vel[1] * sn;
        let pace = self.pace();

        let rack = if i.steer.abs() < self.steer.abs() || i.steer * self.steer < 0.0 { 11.0 } else { 8.0 };
        self.steer = toward(self.steer, i.steer, rack * dt);
        let limit = Self::lock(s, pace);
        let beta = if vf > 4.0 { vr.atan2(vf) } else { 0.0 };
        self.angle = (self.steer * limit + beta * 0.65 * smooth(0.07, 0.21, beta.abs())).clamp(-s.lock * 1.1, s.lock * 1.1);
        self.spin += vf / s.wheel * dt;

        let idle = i.ahead.abs() < 0.02 || i.hand && i.ahead < 0.02;
        let slope = Self::slope(&self.road, s);
        let holding = idle && pace < 0.35 && self.turn.abs() < 0.4 && self.squash.iter().filter(|&&q| q > 0.0).count() >= 2 && slope[0].hypot(slope[1]) < 0.6;
        if holding && self.still > 60 && !bumped && self.steer == i.steer {
            return;
        }

        // Springs.
        let n0 = s.mass * G / 4.0;
        let om = TAU * s.hz;
        let k = om * om * s.mass / 4.0;
        let rest = G / (om * om);
        let c = 2.0 * 0.5 * om * s.mass / 4.0;
        let travel = rest + 0.11;
        let (sp, sr) = (self.pitch.sin(), self.roll.sin());
        let mut squash = [0.0; 4];
        for (n, q) in squash.iter_mut().enumerate() {
            let [lx, ly] = Self::spot(s, n);
            *q = self.road[n] - (self.at[2] + ly * sp - lx * sr) + rest;
        }
        let mut load = [0.0; 4];
        for n in 0..4 {
            if squash[n] <= 0.0 {
                continue;
            }
            let rate = ((squash[n] - self.squash[n]) / dt).clamp(-3.0, 3.0);
            let bump = if squash[n] > travel { k * 7.0 * (squash[n] - travel) } else { 0.0 };
            load[n] = (k * squash[n] + c * rate + 0.35 * k * (squash[n] - squash[n ^ 1]) + bump).clamp(0.0, n0 * 6.0);
        }
        self.squash = squash;
        let on = load.iter().filter(|&&l| l > 0.0).count() as f64 / 4.0;

        // Along the car, across it, and the turning moment.
        let mut force = [0.0; 2];
        let mut twist = 0.0;
        if holding {
            let keep = (-30.0 * dt).exp();
            self.vel = if pace < 0.01 { [0.0; 2] } else { self.vel.map(|v| v * keep) };
            self.turn = if self.turn.abs() < 0.005 { 0.0 } else { self.turn * keep };
        } else {
            let reversing = i.ahead < -0.02 && vf < 0.6;
            let drive = if reversing {
                i.ahead.abs() * -4.2 * s.mass * (1.0 - (vf / REVERSE).powi(4)).max(0.0)
            } else if i.ahead > 0.02 {
                i.ahead * if vf < -0.5 { 7.0 * s.mass } else { self.pull(s, vf) }
            } else {
                0.0
            };
            let brake = if reversing { 0.0 } else { (-i.ahead).max(0.0) };
            let coast = if drive == 0.0 && vf.abs() > 0.3 { 0.45 } else { 0.0 };
            // Nosed into a wall at a crawl, tyres would hold the car there. Let them give, so gas slides it along.
            let give = if self.apart < 0.1 && i.ahead.abs() > 0.02 { lerp(0.1, 1.0, smooth(1.5, 9.0, pace)) } else { 1.0 };
            for (n, &load) in load.iter().enumerate() {
                if load <= 0.0 {
                    continue;
                }
                let [lx, ly] = Self::spot(s, n);
                // Both front wheels turn about the same point.
                let a = if n < 2 {
                    let t = self.angle.tan();
                    (s.base * t / (s.base - lx * t)).atan()
                } else {
                    0.0
                };
                let (sa, ca) = a.sin_cos();
                let (wf, wr) = (vf - self.turn * lx, vr + self.turn * ly);
                let (vl, vs) = (wf * ca + wr * sa, wr * ca - wf * sa);
                let max = s.grip * if n < 2 { 1.0 } else { 1.05 } * load;
                // The most a tyre may push in one step without reversing the motion it opposes.
                let stop = |v: f64| 0.125 * s.mass * v.abs() / dt;
                let (fl, fs);
                if i.hand && n >= 2 {
                    let sp = vl.hypot(vs);
                    let m = if sp > 1e-6 { (max * 0.62).min(stop(sp)) / sp } else { 0.0 };
                    fl = -vl * m;
                    fs = -vs * m;
                } else {
                    let share = if n < 2 { 1.0 - s.rear } else { s.rear } * 0.5;
                    let hold = brake * 0.98 * max + (0.013 + coast / G) * load;
                    let x = (drive * share - vl.signum() * hold.min(stop(vl))).clamp(-max * 0.98, max * 0.94);
                    // Side force builds with the slip angle, peaks near 8 degrees, then falls away.
                    let q = vs.atan2(vl.abs() + 0.4).abs() / 0.14;
                    let shape = if q < 1.0 { q * (1.5 - 0.5 * q * q) } else { 0.80 + 0.20 * (-(q - 1.0) * 0.8).exp() };
                    let room = (1.0 - 0.55 * (x / max).powi(2)).max(0.0).sqrt();
                    fl = x;
                    fs = -vs.signum() * (max * shape * room * give).min(stop(vs));
                }
                let (ff, fr) = (fl * ca - fs * sa, fl * sa + fs * ca);
                force[0] += ff;
                force[1] += fr;
                twist += fr * ly - ff * lx;
            }
            self.push += force[0] / s.mass * 3.0 * dt;
            let down = -s.mass * G * on;
            let drag = -s.drag * pace;
            let ax = (force[0] + down * slope[0].clamp(-0.6, 0.6) + drag * vf) / s.mass;
            let ay = (force[1] + down * slope[1].clamp(-0.6, 0.6) + drag * vr) / s.mass;
            self.vel[0] += (ax * sn + ay * cs) * dt;
            self.vel[1] += (ax * cs - ay * sn) * dt;
            // Stability help: nudge the turn toward what the wheels ask for.
            let most = s.grip * G / pace.max(3.0);
            let ask = (vf * (self.steer * limit).tan() / s.base).clamp(-most, most);
            let help = if i.hand { 0.5 } else { 3.2 } * smooth(2.0, 8.0, pace);
            let kick = if i.hand { self.steer * 2.4 * smooth(3.0, 9.0, pace) * (1.0 - smooth(0.7, 1.5, beta.abs())) } else { 0.0 };
            let inertia = s.mass / 12.0 * (s.size[0].powi(2) + s.size[1].powi(2));
            self.turn = (self.turn + (twist / inertia + ((ask - self.turn) * help + kick) * on) * dt).clamp(-4.0, 4.0);
        }

        // Weight moves because the tyres push at the road and the mass sits above it.
        let lying = |b: f64| s.mass / 12.0 * (b * b + s.size[2] * s.size[2]);
        let (mut up, mut nose, mut lean) = (0.0, force[0] * s.cg, -force[1] * s.cg);
        for (n, l) in load.iter().enumerate() {
            let [lx, ly] = Self::spot(s, n);
            up += l;
            nose += l * ly;
            lean -= l * lx;
        }
        if on == 0.0 {
            nose = -self.pitch * 4.0 * lying(s.size[1]);
            lean = -self.roll * 4.0 * lying(s.size[0]);
        }
        let acc = [up / s.mass - G, nose / lying(s.size[1]), lean / (1.2 * lying(s.size[0]))];
        for (v, a) in self.lift.iter_mut().zip(acc) {
            *v += a * dt
        }
        if holding {
            // Standing on two wheels across a kerb the springs hardly resist rocking, so it needs a brake of its own.
            let keep = (-3.0 * dt).exp();
            self.lift[1] *= keep;
            self.lift[2] *= keep;
        }
        self.at[2] += self.lift[0] * dt;
        self.pitch += self.lift[1] * dt;
        self.roll += self.lift[2] * dt;
        for (angle, v) in [(&mut self.pitch, 1), (&mut self.roll, 2)] {
            if angle.abs() > LEAN {
                *angle = angle.clamp(-LEAN, LEAN);
                self.lift[v] = 0.0;
            }
        }
        // The floor pan never goes through the road.
        let low = self.road.iter().sum::<f64>() / 4.0 - 0.3;
        if self.at[2] < low {
            self.at[2] = low;
            self.lift[0] = self.lift[0].max(0.0);
        }
        self.at[0] += self.vel[0] * dt;
        self.at[1] += self.vel[1] * dt;
        self.heading += self.turn * dt;

        let calm = holding && !bumped && self.vel == [0.0; 2] && self.turn == 0.0 && self.lift.iter().chain(&acc[..1]).all(|v| v.abs() < 1e-3);
        self.still = if calm { self.still.saturating_add(1) } else { 0 };
        if self.still > 60 {
            self.lift = [0.0; 3]
        }
    }

    fn rpm_at(s: &Spec, gear: usize, v: f64) -> f64 {
        v.abs() / s.wheel * GEARS[gear] * s.gearing * 60.0 / TAU
    }

    /// Drive force at the road in this gear. The clutch slips below 1800 turns.
    fn pull(&self, s: &Spec, v: f64) -> f64 {
        let cut = if self.shift > 0.0 { 0.35 } else { 1.0 };
        cut * s.torque * torque(Self::rpm_at(s, self.gear, v).max(1800.0)) * GEARS[self.gear] * s.gearing * 0.9 / s.wheel
    }

    fn gears(&mut self, s: &Spec, i: &Pedals, dt: f64) {
        self.shift = (self.shift - dt).max(0.0);
        self.since_shift += dt;
        let v = self.speed();
        let gas = i.ahead.max(0.0);
        let now = Self::rpm_at(s, self.gear, v);
        if self.since_shift > 0.5 {
            let next = if now > 2600.0 + 3700.0 * gas && self.gear + 1 < GEARS.len() {
                self.gear + 1
            } else if now < 1500.0 + 2100.0 * gas && self.gear > 0 {
                self.gear - 1
            } else {
                self.gear
            };
            if next != self.gear {
                self.gear = next;
                self.shift = SHIFT;
                self.since_shift = 0.0;
            }
        }
        let want = Self::rpm_at(s, self.gear, v).max(900.0 + gas * 900.0).min(REDLINE);
        self.rpm = damp(self.rpm, want, 14.0, dt);
    }

    /// Circles that stand for the car against walls: a spine and four corners.
    fn circle(s: &Spec, n: usize) -> Option<([f64; 2], f64)> {
        let [w, l, _] = s.size;
        let r = 0.5 * w;
        let half = 0.5 * l - r;
        let gaps = (2.0 * half / (0.75 * r)).ceil();
        let count = gaps as usize + 1;
        if n < count {
            return Some(([0.0, half - 2.0 * half * n as f64 / gaps], r));
        }
        const C: f64 = 0.3;
        let k = n - count;
        (k < 4).then(|| ([if k & 1 == 0 { -1.0 } else { 1.0 } * (0.5 * w - C), if k < 2 { 1.0 } else { -1.0 } * (0.5 * l - C)], C))
    }

    /// The circle deepest in a wall: where it is in the car's frame turned to the world, the way out, and its radius. With nothing `left`
    /// it is not known, see `World::way_out`, and the others are not asked about: that is one limit for all of them, for a bus has fifteen.
    fn worst(&self, w: &Safe, s: &Spec, [middle, along, right]: [f64; 3], over: &[u64], left: &mut u32) -> Option<([f64; 2], [f64; 2], f64)> {
        let (sn, cs) = self.heading.sin_cos();
        let mut out: Option<([f64; 2], [f64; 2], f64)> = None;
        let mut n = 0;
        while let Some(([lx, ly], r)) = Self::circle(s, n).filter(|_| *left > 0) {
            n += 1;
            let arm = [sn * ly + cs * lx, cs * ly - sn * lx];
            let (x, y, z, under) = (self.at[0] + arm[0], self.at[1] + arm[1], self.at[2], middle + along * ly + right * lx);
            let Some(d) = w.way_out_wheels(x, y, z, under, r, over, left) else { continue };
            if out.is_none_or(|o| d[0].hypot(d[1]) > o.1[0].hypot(o.1[1])) {
                out = Some((arm, d, r))
            }
        }
        out
    }

    /// Is there room for all of its circles?
    fn fits(&self, w: &Safe, s: &Spec) -> bool {
        let ([middle, along, right], (sn, cs)) = (self.carried(w, s), self.heading.sin_cos());
        (0..).map_while(|n| Self::circle(s, n)).all(|([lx, ly], r)| {
            let (x, y) = (self.at[0] + sn * ly + cs * lx, self.at[1] + cs * ly - sn * lx);
            w.room_for_wheels(x, y, self.at[2], middle + along * ly + right * lx, r, &self.over)
        })
    }

    /// Slide along walls: stop the motion into them, scrub some off along them, and let the hit turn the nose.
    fn walls(&mut self, w: &Safe, s: &Spec) {
        // Metres in a step.
        const EASE: f64 = 0.03;
        // Steps after which even a car that has not moved asks again: a second, as a block that comes in may have changed the place.
        const AGAIN: u32 = 120;
        let from = self.pose();
        // On its springs it may rock a little.
        let same = |v: &[f64; 6], far: f64| (0..6).all(|k| (v[k] - from[k]).abs() <= if k < 3 { far } else { 1e-3 });
        self.vain = self.vain.filter(|(v, far, n)| *n > 0 && same(v, *far)).map(|(v, far, n)| (v, far, n - 1));
        if self.vain.is_some() {
            return;
        }
        let was = (self.over.clone(), self.roofs.clone());
        let mut carried = self.carried(w, s);
        // Sinking past the edge of a roof its wall appears all at once: ease away from it instead of jumping.
        let mut edge = LOOK;
        let past = if self.over.len() > self.roofs.len() { self.worst(w, s, carried, self.roofs(), &mut edge) } else { None };
        if let Some((arm, d, _)) = past.filter(|_| edge > 0) {
            // Across a thin wall the ends of the car are on two sides of it: all of it goes to where its middle is, which is not beyond
            // this circle. Along the wall both are on the same side.
            let far = d[0].hypot(d[1]);
            let beyond = d[0] * arm[0] + d[1] * arm[1] > 0.01 * far;
            let n = d.map(|d| if beyond { -d / far } else { d / far });
            let into = (self.vel[0] * n[0] + self.vel[1] * n[1]).min(0.0);
            for (k, n) in n.into_iter().enumerate() {
                self.at[k] += n * far.min(EASE);
                self.vel[k] -= n * into;
            }
            carried = self.carried(w, s);
        }
        let mut left = LOOK;
        for round in 0..6 {
            let worst = self.worst(w, s, carried, &self.over, &mut left);
            if worst.is_none() && left > 0 {
                self.settled();
                break;
            }
            self.still = 0;
            self.apart = 0.0;
            let Some((arm, d, r)) = worst.filter(|_| left > 0 && round < 5) else {
                self.give_up(w, s, &mut left);
                carried = self.carried(w, s);
                break;
            };
            let far = d[0].hypot(d[1]);
            let n = [d[0] / far, d[1] / far];
            self.at[0] += d[0];
            self.at[1] += d[1];
            self.knock([arm[0] - n[0] * r, arm[1] - n[1] * r], n, s);
            carried = self.carried(w, s);
        }
        self.look_down(w, s, carried);
        if edge == 0 || left == 0 {
            self.vain = Some((self.pose(), 1e-3, AGAIN));
        } else if self.pose() == from && self.over == was.0 && self.roofs == was.1 {
            self.vain = Some((from, 0.0, AGAIN));
        }
    }

    /// Where it is, which way it looks and how it stands there.
    fn pose(&self) -> [f64; 6] {
        let [x, y, z] = self.at;
        [x, y, self.heading, z, self.pitch, self.roll]
    }

    /// Here it has room.
    fn settled(&mut self) {
        self.clear = ([self.at[0], self.at[1]], self.heading);
        self.lost = false;
    }

    /// No room in a tight corner, or none that is soon found: go back to the last clear place. If a building appeared on top of the car
    /// even that is taken, so move out as one piece, by what is `left` to look at. If that does not do, all of the way is asked for once,
    /// and not again until the car has room.
    fn give_up(&mut self, w: &Safe, s: &Spec, left: &mut u32) {
        self.vel = self.vel.map(|v| v * 0.2);
        self.turn = 0.0;
        if self.fits(w, s) {
            return self.settled();
        }
        ([self.at[0], self.at[1]], self.heading) = self.clear;
        if self.fits(w, s) {
            return self.settled();
        }
        let ([x, y, z], reach) = (self.at, 0.5 * s.size[0].hypot(s.size[1]));
        let mut way = w.way_out_wheels(x, y, z, z, reach, &self.over, left);
        let once = way.is_none() && *left == 0;
        if once {
            if self.lost {
                return;
            }
            // Where it is held lowest: what stops any part of it stops it there, and so it has room afterwards.
            let [middle, along, right] = self.carried(w, s);
            let under = middle - 0.5 * (along.abs() * s.size[1] + right.abs() * s.size[0]);
            way = w.push_wheels(x, y, z, under, reach, &self.over);
        }
        let [dx, dy] = way.unwrap_or([0.0; 2]);
        (self.at[0], self.at[1]) = (x + dx, y + dy);
        let was = self.lost;
        self.settled();
        self.lost = (once || was) && !self.fits(w, s);
    }

    /// Impulse at `arm` from the middle along `n`, with a dead bounce and scraping friction.
    fn knock(&mut self, arm: [f64; 2], n: [f64; 2], s: &Spec) {
        let turn_mass = s.mass / 12.0 * (s.size[0].powi(2) + s.size[1].powi(2));
        // Moment about up, clockwise positive.
        let cross = |f: [f64; 2]| arm[1] * f[0] - arm[0] * f[1];
        let at_arm = |m: &Self| [m.vel[0] + m.turn * arm[1], m.vel[1] - m.turn * arm[0]];
        let ease = |f: [f64; 2]| 1.0 / s.mass + cross(f).powi(2) / turn_mass;
        let hit = |m: &mut Self, f: [f64; 2], j: f64| {
            m.vel[0] += f[0] * j / s.mass;
            m.vel[1] += f[1] * j / s.mass;
            m.turn = (m.turn + cross(f) * j / turn_mass).clamp(-3.0, 3.0);
        };
        let v = at_arm(self);
        let into = v[0] * n[0] + v[1] * n[1];
        if into >= 0.0 {
            return;
        }
        let back = if into < -1.5 { (-0.12 * into).min(0.5) } else { 0.0 };
        let j = (back - into) / ease(n);
        hit(self, n, j);
        let v = at_arm(self);
        let t = [-n[1], n[0]];
        let slip = v[0] * t[0] + v[1] * t[1];
        let rub = (slip.abs() / ease(t)).min(lerp(0.1, 0.3, smooth(1.5, 9.0, self.pace())) * j);
        hit(self, t, -slip.signum() * rub);
    }
}
