//! Where the picture is taken from. The chase distances, easing rates, drift back behind the car, lag under power and
//! the "in at once, out gently" wall rule are ported from proofs/movers/src/camera.rs, commit 8a728c9.

use crate::car::{Rig, spec};
use crate::math::*;
use crate::walk::DECK;
use crate::world::Safe;
use crate::{Eye, Mode};

/// Room kept between the camera and a wall.
const MARGIN: f64 = 0.28;
const BLEND: f64 = 0.45;
pub const CHASE_PITCH: f64 = -0.10;
const CAR_PITCH: f64 = -0.17;

#[derive(Clone, Copy)]
pub struct Subject {
    pub mode: Mode,
    pub at: [f64; 3],
    /// Look asked for on foot and in flight.
    pub look: f64,
    pub pitch: f64,
    pub speed: f64,
    pub first: bool,
    /// The driver sits on the right.
    pub right_seat: bool,
    /// Height still to fall when arriving.
    pub above: f64,
}

/// A camera as an offset from a point that is never inside a wall.
#[derive(Clone, Copy)]
struct Shot {
    anchor: [f64; 3],
    off: [f64; 3],
    heading: f64,
    pitch: f64,
    fov: f64,
}

#[derive(Clone, Copy)]
struct Blend {
    from: Shot,
    t: f64,
}

#[derive(Clone, Copy)]
pub struct Camera {
    /// Behind the car, and the direction it was easing toward.
    yaw: f64,
    aim: f64,
    tilt: f64,
    /// The driver's own look, on top of that.
    pub head: [f64; 2],
    idle: f64,
    z: f64,
    last_z: f64,
    stretch: f64,
    fov: f64,
    /// Share of the wanted distance in use.
    room: f64,
    blend: Option<Blend>,
}

impl Camera {
    pub fn new(at: [f64; 3], heading: f64) -> Self {
        Self { yaw: heading, aim: heading, tilt: 0.0, head: [0.0; 2], idle: 9.0, z: at[2], last_z: at[2], stretch: 0.0, fov: 1.02, room: 1.0, blend: None }
    }
    pub fn finite(&self) -> bool {
        [self.yaw, self.aim, self.tilt, self.z, self.stretch, self.fov, self.room, self.head[0], self.head[1]].iter().all(|v| v.is_finite())
    }
    pub fn behind(&mut self, heading: f64) {
        self.yaw = heading;
        self.aim = heading;
        self.tilt = 0.0;
        self.head = [0.0; 2];
        self.idle = 9.0;
    }
    pub fn moved_to(&mut self, z: f64) {
        self.z = z;
        self.last_z = z;
        self.blend = None;
    }
    /// Direction of the picture while driving.
    pub fn drive_heading(&self) -> f64 {
        self.yaw + self.head[0]
    }
    pub fn turn_head(&mut self, yaw: f64, pitch: f64) {
        if yaw != 0.0 || pitch != 0.0 {
            self.idle = 0.0
        }
        self.head[0] = wrap(self.head[0] + yaw);
        self.head[1] = (self.head[1] + pitch).clamp(-0.9, 0.9);
    }

    fn shot(&self, s: &Subject, rig: Option<&Rig>) -> Shot {
        let [x, y, _] = s.at;
        if let Some(r) = rig {
            let size = spec(r.kind).size;
            if s.first {
                // In the driver's seat, head steady against part of the rocking.
                let (sn, cs) = r.heading.sin_cos();
                let (lx, ly) = (if s.right_seat { 0.2 } else { -0.2 } * size[0], if r.kind == 3 { 0.42 * size[1] } else { 0.04 * size[1] });
                let up = (size[2] * 0.8).min(2.2) + ly * r.pitch.sin() - lx * r.roll.sin();
                let anchor = [x + sn * ly + cs * lx, y + cs * ly - sn * lx, s.at[2] + up];
                return Shot { anchor, off: [0.0; 3], heading: r.heading + self.head[0].clamp(-2.4, 2.4), pitch: r.pitch * 0.6 + self.head[1], fov: 1.15 };
            }
            let (heading, pitch) = (self.drive_heading(), (CAR_PITCH + self.tilt + self.head[1]).clamp(-1.4, 0.7));
            let back = 3.4 + 0.55 * size[1] + 0.03 * s.speed.abs() + self.stretch;
            return Shot { anchor: [x, y, self.z + size[2] * 0.95], off: offset(heading, pitch, 0.0, back), heading, pitch, fov: self.fov };
        }
        let sky = smooth(2.0, 60.0, s.above);
        let pitch = lerp(s.pitch, -1.15, sky);
        if s.first {
            return Shot { anchor: [x, y, self.z + 1.64], off: [0.0; 3], heading: s.look, pitch, fov: 1.15 };
        }
        let back = if s.mode == Mode::Fly { 5.0 } else { 3.5 + 0.08 * s.speed } + (0.3 * s.above).min(50.0);
        Shot { anchor: [x, y, self.z + 1.55], off: offset(s.look, pitch, 0.42, back), heading: s.look, pitch, fov: self.fov }
    }

    /// Share of the way out to the camera that is clear, for the picture's middle and both its sides.
    fn free(w: &Safe, s: &Shot) -> f64 {
        let len = s.off.iter().map(|v| v * v).sum::<f64>().sqrt();
        if len < 1e-3 {
            return 1.0;
        }
        let far = (len + MARGIN) / len;
        let flat = s.off[0].hypot(s.off[1]).max(1e-6);
        let side = [s.off[1] / flat * 0.22, -s.off[0] / flat * 0.22];
        let mut free: f64 = 1.0;
        for k in [0.0, 1.0, -1.0] {
            let from = [s.anchor[0] + side[0] * k, s.anchor[1] + side[1] * k, s.anchor[2]];
            free = free.min(w.ray(from, std::array::from_fn(|i| from[i] + s.off[i] * far)));
        }
        (free * far - MARGIN / len).clamp(0.02, 1.0)
    }

    pub fn step(&mut self, w: &Safe, s: &Subject, rig: Option<&Rig>, dt: f64) {
        if dt <= 0.0 {
            return;
        }
        let k = if s.mode == Mode::Drive { 9.0 } else { 14.0 };
        self.z = follow(self.z, self.last_z, s.at[2], k, dt).clamp(s.at[2] - 0.5, s.at[2] + 0.5);
        self.last_z = s.at[2];
        self.idle += dt;
        let (mut fov, mut stretch) = (1.02 + 0.07 * smooth(1.5, 5.0, s.speed), 0.0);
        if s.mode == Mode::Fly {
            fov = 1.05 + 0.2 * smooth(14.0, 60.0, s.speed)
        }
        if let Some(r) = rig {
            let pace = r.pace();
            // Look where it goes: into the turn, and in a slide along the travel.
            let aim = r.heading + r.slide() * 0.65 * smooth(4.0, 10.0, pace) + (r.turn * 0.22).clamp(-0.3, 0.3);
            let k = 3.4 * smooth(0.4, 6.0, pace);
            self.yaw = follow(self.yaw, self.aim, aim, k, dt);
            self.aim = aim;
            self.tilt = damp(self.tilt, r.pitch * 0.6, 2.5, dt);
            if self.idle > 1.2 && pace > 3.0 {
                self.head = self.head.map(|v| damp(v, 0.0, 3.0, dt))
            }
            fov = 1.0 + 0.3 * smooth(12.0, 50.0, pace);
            stretch = (r.push * 0.08).clamp(-0.7, 0.7);
        }
        self.fov = damp(self.fov, fov, 3.0, dt);
        self.stretch = damp(self.stretch, stretch, 3.0, dt);
        if let Some(b) = &mut self.blend {
            b.t += dt;
            if b.t >= BLEND {
                self.blend = None
            }
        }
        let free = Self::free(w, &self.mixed(s, rig));
        self.room = if free < self.room { free } else { damp(self.room, free, 3.0, dt) };
    }

    fn mixed(&self, s: &Subject, rig: Option<&Rig>) -> Shot {
        let to = self.shot(s, rig);
        let Some(b) = self.blend else { return to };
        let t = smoother(b.t / BLEND);
        let a = |i: usize| lerp(b.from.anchor[i] + s.at[i], to.anchor[i], t);
        Shot {
            anchor: [a(0), a(1), a(2)],
            off: lerp3(b.from.off, to.off, t),
            heading: b.from.heading + wrap(to.heading - b.from.heading) * t,
            pitch: lerp(b.from.pitch, to.pitch, t),
            fov: lerp(b.from.fov, to.fov, t),
        }
    }

    /// Remember this picture, to glide from it to whatever comes next.
    pub fn hold(&self, s: &Subject, rig: Option<&Rig>) -> Held {
        let mut m = self.mixed(s, rig);
        m.off = m.off.map(|v| v * self.room);
        Held(m)
    }
    pub fn glide_from(&mut self, h: Held, s: &Subject) {
        let mut from = h.0;
        for i in 0..3 {
            from.anchor[i] -= s.at[i]
        }
        self.last_z = s.at[2];
        self.z = self.z.clamp(s.at[2] - 0.5, s.at[2] + 0.5);
        self.room = 1.0;
        self.blend = Some(Blend { from, t: 0.0 });
    }

    /// Distance from the camera to the body it follows.
    pub fn gap(&self, w: &Safe, s: &Subject, rig: Option<&Rig>) -> f64 {
        let m = self.mixed(s, rig);
        m.off.iter().map(|v| v * v).sum::<f64>().sqrt() * Self::free(w, &m).min(self.room)
    }

    pub fn eye(&self, w: &Safe, s: &Subject, rig: Option<&Rig>) -> Eye {
        let m = self.mixed(s, rig);
        let t = Self::free(w, &m).min(self.room);
        let mut p = [m.anchor[0] + m.off[0] * t, m.anchor[1] + m.off[1] * t, m.anchor[2] + m.off[2] * t];
        if let Some(g) = w.ground(p[0], p[1])
            && g - s.at[2] < DECK
        {
            p[2] = p[2].max(g + 0.3);
        }
        Eye { pos: p.map(|v| v as f32), heading: wrap(m.heading) as f32, pitch: m.pitch as f32, fov: m.fov as f32 }
    }
}

pub struct Held(Shot);

/// Back along the look, and to the right.
fn offset(heading: f64, pitch: f64, right: f64, back: f64) -> [f64; 3] {
    let ((s, c), (sp, cp)) = (heading.sin_cos(), pitch.sin_cos());
    [c * right - s * cp * back, -s * right - c * cp * back, -sp * back]
}
