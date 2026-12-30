//! On foot and in free flight. Ported and cut down from proofs/movers/src/walk.rs, commit 8a728c9: the acceleration
//! rates, jump buffer, landing test and height easing are from there; speeds and step height are from INTERFACES.md.

use crate::math::*;
use crate::world::Safe;

pub const RADIUS: f64 = 0.35;
const STEP: f64 = 0.35;
const WALK: f64 = 1.5;
const RUN: f64 = 5.0;
/// 1.05 m high, 0.62 s in the air.
const JUMP: f64 = 6.8;
const GRAVITY: f64 = 22.0;
const FALL: f64 = 55.0;
/// Rise over run that feet no longer climb, about 48 degrees.
const STEEP: f64 = 1.1;
const FLY: f64 = 14.0;
const FLY_FAST: f64 = 60.0;
const CEILING: f64 = 1500.0;
/// How much the world may look at in a step to tell somebody on foot which way is out, see `World::way_out`.
const LOOK: u32 = 300_000;
/// The same in the air, where a circle is wider and one flies right through houses. Most questions need a hundredth of it, and only so much
/// more comes in with each step: `SAVED` at most. Nothing is asked before there is enough for a whole question.
const LOOK_UP: u32 = 600_000;
const EACH: u32 = 200_000;
const SAVED: u32 = 3_000_000;
/// Ground this far overhead is a bridge deck being passed under, not a step.
pub const DECK: f64 = 2.2;
/// Where rays cannot tell a deck from the land: farther than this under it, the ground really is up there.
pub const DECK_WIDTH: f64 = 80.0;

#[derive(Clone, Copy, Default)]
pub struct Steering {
    pub ahead: f64,
    pub side: f64,
    pub up: f64,
    pub pitch: f64,
    pub run: bool,
    pub first_person: bool,
}

#[derive(Clone, Copy)]
pub struct Walker {
    pub at: [f64; 3],
    pub vel: [f64; 3],
    /// Where the camera looks, as far as the steps have used it up. Never wrapped.
    pub look: f64,
    /// Way the body faces: the way it travels.
    pub body: f64,
    pub on: bool,
    /// Eased height, so kerbs and stairs glide.
    pub view_z: f64,
    /// Strides taken; two steps each.
    pub phase: f64,
    since: f64,
    want: f64,
    roof: Option<f64>,
    under: f64,
    level: f64,
    /// How much the world may still look at in the air.
    saved: u32,
    /// Which way was told last in the air.
    told: Option<[f64; 2]>,
}

/// Coming down from the sky.
#[derive(Clone, Copy)]
pub struct Arrival {
    t: f64,
    height: f64,
    roof: Option<f64>,
    /// Height still to go.
    pub left: f64,
}

pub const ARRIVE: f64 = 4.0;

impl Walker {
    pub fn new(at: [f64; 3], heading: f64) -> Self {
        Self {
            at,
            vel: [0.0; 3],
            look: heading,
            body: heading,
            on: false,
            view_z: at[2],
            phase: 0.0,
            since: 1.0,
            want: 1.0,
            roof: None,
            under: 0.0,
            level: at[2],
            saved: SAVED,
            told: None,
        }
    }
    /// Which way is out for somebody in the air at height `z`. None also when that is not soon found. When too much has been asked lately it
    /// is what was told last, for two steps at most.
    fn way_down(&mut self, w: &Safe, z: f64, radius: f64) -> Option<[f64; 2]> {
        self.saved = (self.saved + EACH).min(SAVED);
        if self.saved >= LOOK_UP {
            let mut left = LOOK_UP;
            self.told = w.way_out(self.at[0], self.at[1], z, radius, &mut left);
            self.saved -= LOOK_UP - left;
        }
        self.told
    }
    pub fn press_jump(&mut self) {
        self.want = 0.0
    }
    pub fn finite(&self) -> bool {
        self.at.iter().chain(&self.vel).chain(&[self.look, self.body, self.view_z, self.phase]).all(|v| v.is_finite())
    }
    pub fn pace(&self) -> f64 {
        self.vel[0].hypot(self.vel[1])
    }

    /// Ground at the feet, seeing through a bridge deck walked under.
    fn level(&mut self, w: &Safe, from: [f64; 2]) -> Option<f64> {
        let [x, y, z] = self.at;
        let g = w.ground(x, y)?;
        if g - z > DECK {
            if let Some(land) = w.below(x, y, z) {
                self.under = 0.0;
                self.level = land;
                return Some(land);
            }
            let moved = (x - from[0]).hypot(y - from[1]);
            let entered = self.under > 0.0 || moved > 0.0 && w.ground(from[0], from[1]).is_some_and(|o| o - z <= DECK);
            if entered && self.under < DECK_WIDTH {
                self.under += moved.max(1e-9);
                return Some(self.level);
            }
        }
        self.under = 0.0;
        self.level = g;
        Some(g)
    }

    fn slope(&self, w: &Safe) -> [f64; 2] {
        let [x, y, z] = self.at;
        let h = |dx: f64, dy: f64| w.ground(x + dx, y + dy).filter(|g| (g - z).abs() < DECK);
        let d = |a: Option<f64>, b: Option<f64>| a.zip(b).map_or(0.0, |(a, b)| (a - b) / 0.6);
        [d(h(0.3, 0.0), h(-0.3, 0.0)), d(h(0.0, 0.3), h(0.0, -0.3))]
    }

    /// May the feet move there? Refuses unloaded land, rises too high to step up, and those that end under something low.
    fn open(&self, w: &Safe, x: f64, y: f64) -> bool {
        let step = match w.ground(x, y) {
            None => w.ground(self.at[0], self.at[1]).is_none(),
            Some(g) => g <= self.at[2] + STEP || g > self.at[2] + DECK || w.ground(self.at[0], self.at[1]).is_some_and(|o| g <= o + STEP * 0.5),
        };
        step && !self.low(w, [self.at[0], self.at[1]], [x, y])
    }

    /// Does the ground climb from one place to the other, and the head not fit under what hangs there? Downhill is always open, or
    /// whoever got under something too low would never get out.
    fn low(&self, w: &Safe, from: [f64; 2], to: [f64; 2]) -> bool {
        let top = w.headroom(to[0], to[1], self.at[2], RADIUS);
        top < f64::INFINITY && w.ground(to[0], to[1]).is_some_and(|g| g > top && g <= self.at[2] + DECK && w.ground(from[0], from[1]).is_none_or(|o| g > o))
    }

    /// Up to there, or as far as the head allows.
    fn rise(&self, w: &Safe, to: f64) -> f64 {
        let [x, y, z] = self.at;
        if to > z { to.min(w.headroom(x, y, z, RADIUS)) } else { to }
    }

    fn advance(&mut self, w: &Safe, dt: f64) {
        let [x, y, _] = self.at;
        let (dx, dy) = (self.vel[0] * dt, self.vel[1] * dt);
        if self.open(w, x + dx, y + dy) {
            self.at[0] += dx;
            self.at[1] += dy;
        } else if dx != 0.0 && self.open(w, x + dx, y) {
            self.at[0] += dx;
            self.vel[1] = 0.0;
        } else if dy != 0.0 && self.open(w, x, y + dy) {
            self.at[1] += dy;
            self.vel[0] = 0.0;
        } else {
            self.vel[0] = 0.0;
            self.vel[1] = 0.0;
        }
        self.clear(w, [x, y]);
    }

    /// Out of walls, keeping the speed along them.
    fn clear(&mut self, w: &Safe, from: [f64; 2]) {
        let [x, y, z] = self.at;
        let mut left = LOOK;
        let Some(mut d) = w.way_out(x, y, z, RADIUS, &mut left) else {
            if left == 0 {
                self.wedged(w, from);
            }
            return;
        };
        let far = d[0].hypot(d[1]);
        let n = [d[0] / far, d[1] / far];
        // Sinking past a roof edge the wall appears all at once: ease away from it instead of jumping.
        if far > 0.06 && w.has_room(x, y, z, 0.02) {
            d = [n[0] * 0.06, n[1] * 0.06]
        }
        self.at[0] += d[0];
        self.at[1] += d[1];
        let into = self.vel[0] * n[0] + self.vel[1] * n[1];
        if into < 0.0 {
            self.vel[0] -= n[0] * into;
            self.vel[1] -= n[1] * into;
        }
        let stuck = |p: [f64; 2]| !w.has_room(p[0], p[1], z, 0.02);
        if stuck([self.at[0], self.at[1]]) && !stuck(from) {
            self.at[0] = from[0];
            self.at[1] = from[1];
            self.vel[0] = 0.0;
            self.vel[1] = 0.0;
        }
    }

    /// It would take long to find the way out: back to where there was room a moment ago. If there is none, something has come up round the
    /// feet, and then all of the way is gone at once: whoever has room does not have to ask again at the next step.
    fn wedged(&mut self, w: &Safe, from: [f64; 2]) {
        let [x, y, z] = self.at;
        if w.has_room(from[0], from[1], z, RADIUS) {
            self.at = [from[0], from[1], z];
        } else if self.on {
            let d = w.push(x, y, z, RADIUS).unwrap_or([0.0; 2]);
            self.at = [x + d[0], y + d[1], z];
        } else {
            // Falling, one sinks past more and more of it. It is asked about at the ground.
            return;
        }
        self.vel = [0.0, 0.0, self.vel[2]];
    }

    pub fn walk(&mut self, w: &Safe, i: &Steering, dt: f64) {
        self.told = None;
        let from = [self.at[0], self.at[1]];
        let (old_z, was_on) = (self.at[2], self.on);
        let (s, c) = self.look.sin_cos();
        let mut dir = [s * i.ahead + c * i.side, c * i.ahead - s * i.side];
        let len = dir[0].hypot(dir[1]);
        if len > 1.0 {
            dir = [dir[0] / len, dir[1] / len]
        }
        let push = len.min(1.0);
        self.want += dt;
        self.since = if self.on { 0.0 } else { self.since + dt };

        let top = if i.run { RUN } else { WALK };
        if self.on {
            let grade = if self.roof.is_none() { self.slope(w) } else { [0.0; 2] };
            let along = if push > 0.01 { (dir[0] * grade[0] + dir[1] * grade[1]) / push } else { 0.0 };
            let k = top * (1.0 - 0.45 * along).clamp(0.55, 1.08);
            let want = [dir[0] * k, dir[1] * k];
            let slowing = want[0].hypot(want[1]) < self.pace() * 0.9 || want[0] * self.vel[0] + want[1] * self.vel[1] < 0.0;
            let rate = match (slowing, i.run) {
                (true, _) => 40.0,
                (false, true) => 46.0,
                (false, false) => 20.0,
            };
            let (ex, ey) = (want[0] - self.vel[0], want[1] - self.vel[1]);
            let e = ex.hypot(ey);
            let t = if e > rate * dt { rate * dt / e } else { 1.0 };
            self.vel[0] += ex * t;
            self.vel[1] += ey * t;
            let steep = grade[0].hypot(grade[1]);
            if steep > STEEP {
                let n = [grade[0] / steep, grade[1] / steep];
                let up = self.vel[0] * n[0] + self.vel[1] * n[1];
                if up > 0.0 {
                    self.vel[0] -= n[0] * up;
                    self.vel[1] -= n[1] * up;
                }
            }
        } else if push > 0.05 {
            // Steer in the air, but never above the speed the ground was left with.
            let cap = self.pace().max(WALK);
            self.vel[0] += dir[0] * 11.0 * dt;
            self.vel[1] += dir[1] * 11.0 * dt;
            let v = self.pace();
            if v > cap {
                self.vel[0] *= cap / v;
                self.vel[1] *= cap / v;
            }
        }
        if self.want < 0.13 && self.since < 0.11 {
            self.vel[2] = JUMP;
            self.on = false;
            self.roof = None;
            self.want = 1.0;
            self.since = 1.0;
        }
        self.advance(w, dt);
        self.feet(w, from, old_z, dt);

        let pace = self.pace();
        if self.on {
            if pace > 0.2 {
                self.phase += dt * pace / (2.0 * (0.62 + pace * 0.115));
            } else {
                // Bring the legs together instead of freezing in mid stride.
                self.phase = damp(self.phase, (self.phase * 2.0).round() * 0.5, 10.0, dt);
            }
        }
        if push > 0.05 {
            let face = dir[0].atan2(dir[1]);
            self.body += wrap(face - self.body) * (1.0 - (-if self.on { 13.0 } else { 5.0 } * dt).exp());
        } else if i.first_person {
            self.body += wrap(self.look - self.body) * (1.0 - (-8.0 * dt).exp());
        }
        // Ease only sudden rises and drops; slopes, jumps and falls are shown as they are.
        let rise = self.at[2] - old_z;
        let plain = if was_on && self.on { (self.at[0] - from[0]).hypot(self.at[1] - from[1]) * 1.2 } else { f64::INFINITY };
        let off = self.view_z - old_z - (rise - rise.clamp(-plain, plain));
        self.view_z = if off.abs() < 0.6 { self.at[2] + off * (-16.0 * dt).exp() } else { self.at[2] };
    }

    /// Gravity, landing and staying on the ground or on a roof.
    fn feet(&mut self, w: &Safe, from: [f64; 2], old_z: f64, dt: f64) {
        let [x, y, z] = self.at;
        let ground = self.level(w, from);
        if self.on {
            // Off the ground: only a roof can be underfoot.
            let mut base = ground;
            if self.roof.is_some() || ground.is_some_and(|g| z > g + STEP) {
                let same = self.roof.filter(|&h| w.roof_above(x, y, h - 0.01) && !w.roof_above(x, y, h + 0.01));
                self.roof = same.or_else(|| w.roof_above(x, y, z - STEP).then(|| w.roof(x, y, z - STEP, z + 0.5)));
                base = self.roof.or(ground);
            }
            match base {
                Some(b) if b >= z - STEP => {
                    self.at[2] = self.rise(w, b);
                    self.vel[2] = 0.0;
                }
                Some(_) => {
                    self.on = false;
                    self.vel[2] = 0.0;
                }
                None => self.vel[2] = 0.0,
            }
            return;
        }
        let Some(g) = ground else {
            // Nothing loaded: wait here rather than fall out of the world.
            self.vel[2] = 0.0;
            return;
        };
        self.vel[2] = (self.vel[2] - GRAVITY * dt).max(-FALL);
        let to = z + self.vel[2] * dt;
        let next = self.rise(w, to);
        if next < to {
            // The head meets an underside.
            self.vel[2] = 0.0;
        }
        if next <= g {
            self.at[2] = self.rise(w, g);
            self.on = true;
        } else if self.vel[2] <= 0.0 && w.roof_above(x, y, next) {
            let h = w.roof(x, y, next, old_z.max(z) + 0.5);
            self.at[2] = self.rise(w, h);
            self.roof = Some(h);
            self.on = true;
        } else {
            self.at[2] = next;
        }
        if self.on {
            let hard = smooth(9.0, 18.0, -self.vel[2]);
            self.vel = [self.vel[0] * (1.0 - 0.7 * hard), self.vel[1] * (1.0 - 0.7 * hard), 0.0];
        }
    }

    pub fn fly(&mut self, w: &Safe, i: &Steering, dt: f64) {
        self.on = false;
        self.roof = None;
        self.want = 1.0;
        let from = [self.at[0], self.at[1]];
        let ((s, c), (sp, cp)) = (self.look.sin_cos(), i.pitch.sin_cos());
        let mut dir = [s * cp * i.ahead + c * i.side, c * cp * i.ahead - s * i.side, sp * i.ahead + i.up];
        let len = (dir[0] * dir[0] + dir[1] * dir[1] + dir[2] * dir[2]).sqrt();
        if len > 1.0 {
            dir = dir.map(|v| v / len)
        }
        let top = if i.run { FLY_FAST } else { FLY };
        for (v, d) in self.vel.iter_mut().zip(dir) {
            *v = damp(*v, d * top, 8.0, dt)
        }
        let mut drift = [0.0; 2];
        if let Some(d) = self.way_down(w, self.at[2], 1.2) {
            let far = d[0].hypot(d[1]);
            let k = (far * 6.0).min(3.0) / far;
            drift = [d[0] * k, d[1] * k];
        }
        let next = [self.at[0] + (self.vel[0] + drift[0]) * dt, self.at[1] + (self.vel[1] + drift[1]) * dt];
        if w.ground(next[0], next[1]).is_some() || w.ground(from[0], from[1]).is_none() {
            self.at[0] = next[0];
            self.at[1] = next[1];
        } else {
            self.vel = [0.0, 0.0, self.vel[2]];
        }
        self.at[2] = self.rise(w, self.at[2] + self.vel[2] * dt);
        if let Some(g) = self.level(w, from) {
            let z = self.at[2].clamp(g + 1.0, g + CEILING);
            if z != self.at[2] {
                self.vel[2] = 0.0;
                // Rise over the ground without a jolt.
                self.at[2] = toward(self.at[2], z, (20.0 + (z - self.at[2]).abs() * 10.0) * dt);
            }
        }
        if self.pace() > 0.5 {
            self.body += wrap(self.vel[0].atan2(self.vel[1]) - self.body) * (1.0 - (-8.0 * dt).exp())
        }
        self.view_z = self.at[2];
    }

    /// Begin a descent from where the walker is, onto the roof or ground below.
    pub fn come_down(&mut self, w: &Safe) -> Option<Arrival> {
        let [x, y, z] = self.at;
        let g = w.ground(x, y)?;
        let roof = (z > g + 1.0 && w.roof_above(x, y, g + 0.5) && !w.roof_above(x, y, z)).then(|| w.roof(x, y, g + 0.5, z));
        // What hangs clear of the ground is no building down there, and yet one lands on it.
        // The feet may be a little deep in it already.
        let up = z + 0.5;
        let hung = w.hanging_top(x, y, up).filter(|&h| h > roof.unwrap_or(g) + 1.0 && !w.roof_above(x, y, up));
        let roof = hung.or(roof);
        let height = z - roof.unwrap_or(g);
        (height > 6.0).then_some(Arrival { t: 0.0, height, roof, left: height })
    }
}

impl Arrival {
    pub fn from_height(height: f64) -> Self {
        Self { t: 0.0, height, roof: None, left: height }
    }

    /// Returns true when the feet are down. Waits in the air until there is ground below.
    pub fn step(&mut self, m: &mut Walker, w: &Safe, dt: f64) -> bool {
        // A jump asked for in the sky is not kept for the landing.
        m.want = 1.0;
        let Some(g) = w.ground(m.at[0], m.at[1]) else { return false };
        if self.roof.is_none()
            && let Some(d) = m.way_down(w, g, RADIUS + 0.05)
        {
            let k = 1.0 - (-3.0 * dt).exp();
            m.at[0] += d[0] * k;
            m.at[1] += d[1] * k;
        }
        self.t += dt;
        // The height shrinks by the same share each second, so the zoom looks even from the sky to the street.
        self.left = ((1.0 + self.height).ln() * (1.0 - smoother(self.t / ARRIVE))).exp() - 1.0;
        let base = self.roof.unwrap_or(g);
        m.at[2] = base + self.left;
        m.view_z = m.at[2];
        m.vel = [0.0; 3];
        m.level = g;
        m.under = 0.0;
        if self.t < ARRIVE {
            return false;
        }
        m.at[2] = base;
        m.view_z = base;
        m.on = true;
        m.roof = self.roof;
        let from = [m.at[0], m.at[1]];
        m.clear(w, from);
        true
    }
}
