//! Walking, driving, flying and the camera. Plain structs, no engine, no allocation after `new`. See INTERFACES.md.
//!
//! Inside, everything moves in fixed steps of 1/120 s; what is shown lies between the last two steps, so the same
//! inputs give the same path at any frame rate. Angles: heading clockwise from north, pitch + = up, car roll + = right
//! side down.
#![forbid(unsafe_code)]

mod camera;
mod car;
mod math;
mod walk;
mod world;

pub use world::World;

use camera::{CHASE_PITCH, Camera, Subject};
use car::{Pedals, Rig};
use math::*;
use walk::{Arrival, RADIUS, Steering, Walker};
use world::Safe;

/// Length of one inner step.
pub const DT: f64 = 1.0 / 120.0;
/// A longer frame than this slows the game down instead of leaping.
pub const LONGEST: f32 = 0.25;
/// Getting out is refused above this speed, m/s.
pub const LEAVE_SPEED: f32 = 5.0;
/// Frame times are rounded; a step this close to due is taken now.
const DUE: f64 = 1e-5;

/// What the player asks for during one frame.
///
/// On foot: `ahead`/`side` relative to the look, `run`, `jump` (acts on the press, may be held). Driving: `ahead` + is
/// gas, - is the brake and then reverse, `side` steers, `brake` or `jump` is the handbrake. Flying: `up` as well.
/// `action` is for the host, which knows where cars are: see `Player::enter` and `Player::leave`.
#[derive(Default, Clone, Copy, Debug)]
pub struct Input {
    pub ahead: f32,
    pub side: f32,
    /// Radians this step, + = right.
    pub yaw: f32,
    /// Radians this step, + = up.
    pub pitch: f32,
    pub run: bool,
    pub jump: bool,
    pub brake: bool,
    pub action: bool,
    pub camera: bool,
    /// Switches free flight on and off. Does nothing in a car, nor when it would end inside a building.
    pub fly: bool,
    pub up: f32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    Walk,
    Drive,
    Fly,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Car {
    /// Point on the road under the middle of the car.
    pub pos: [f32; 3],
    pub heading: f32,
    pub pitch: f32,
    pub roll: f32,
    /// Along the nose, negative in reverse.
    pub speed: f32,
    /// Front wheel angle, radians, + = right.
    pub steer: f32,
    /// Wheel spin, radians.
    pub wheel: f32,
    pub paint: u32,
    /// 0 sedan, 1 suv, 2 van, 3 bus.
    pub kind: u8,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Eye {
    pub pos: [f32; 3],
    pub heading: f32,
    pub pitch: f32,
    /// Vertical, radians.
    pub fov: f32,
}

/// The public fields are what to draw. Writing `pos`, `heading`, `pitch` or `car` moves the player there at rest.
#[derive(Clone)]
pub struct Player {
    pub mode: Mode,
    /// Feet, or the car.
    pub pos: [f32; 3],
    /// Way the body or car faces. On foot that is the way it travels; the look is in `eye`.
    pub heading: f32,
    pub pitch: f32,
    pub speed: f32,
    /// 0..1 over two steps; legs are together at 0 and 0.5.
    pub stride: f32,
    pub car: Option<Car>,
    pub first_person: bool,
    /// The car's wheel is on the right, as where everybody drives on the left. For the host to say before `enter`.
    pub right_seat: bool,
    look: f64,
    walker: Walker,
    walker_before: Walker,
    rig: Option<(Rig, Rig)>,
    arrival: Option<Arrival>,
    camera: Camera,
    owed: f64,
    jump_held: bool,
    shown: Shown,
}

/// What was last published, to notice when the host changes it.
#[derive(Clone)]
struct Shown {
    at: [f64; 3],
    pos: [f32; 3],
    heading: f32,
    pitch: f32,
    car: Option<Car>,
    rig: Option<Rig>,
}

fn finite(v: f32) -> f64 {
    if v.is_finite() { f64::from(v) } else { 0.0 }
}
fn unit(v: f32) -> f64 {
    finite(v).clamp(-1.0, 1.0)
}

impl Player {
    pub fn new(pos: [f32; 3], heading: f32) -> Self {
        let (at, h) = (pos.map(finite), finite(heading) % TAU);
        let (pos, pitch) = (at.map(|v| v as f32), CHASE_PITCH as f32);
        let mut walker = Walker::new(at, h);
        walker.on = true;
        Self {
            mode: Mode::Walk,
            pos,
            heading: h as f32,
            pitch,
            speed: 0.0,
            stride: 0.0,
            car: None,
            first_person: false,
            right_seat: false,
            look: h,
            walker,
            walker_before: walker,
            rig: None,
            arrival: None,
            camera: Camera::new(at, h),
            owed: 0.0,
            jump_held: false,
            shown: Shown { at, pos, heading: h as f32, pitch, car: None, rig: None },
        }
    }

    /// Lift the player `height` metres and let them glide down in about 4 s. Waits up there until the ground is loaded.
    pub fn arrive(&mut self, height: f32) {
        self.take_changes();
        let height = finite(height).clamp(0.0, 20_000.0);
        if self.rig.is_some() || height == 0.0 {
            return;
        }
        self.mode = Mode::Walk;
        let mut at = self.walker.at;
        at[2] += height;
        self.walker = Walker::new(at, self.walker.body);
        self.walker.look = self.look;
        self.walker_before = self.walker;
        self.arrival = Some(Arrival::from_height(height));
        self.camera.moved_to(at[2]);
        self.publish();
    }
    pub fn arriving(&self) -> bool {
        self.arrival.is_some()
    }

    /// Take the wheel. A car already being driven is replaced, so `leave` it first.
    pub fn enter(&mut self, car: Car) {
        self.take_changes();
        let held = self.camera.hold(&self.subject(), self.shown.rig.as_ref());
        // Level until its first step, which knows how it was left.
        let mut rig = Rig::new(&car);
        rig.pitch = 0.0;
        self.sit(rig);
        self.camera.glide_from(held, &self.subject());
    }
    fn sit(&mut self, rig: Rig) {
        self.arrival = None;
        self.mode = Mode::Drive;
        self.camera.behind(rig.heading);
        self.rig = Some((rig.clone(), rig));
        self.publish();
    }

    /// Get out beside the car and hand it back, parked. `None` when not driving or faster than `LEAVE_SPEED`.
    pub fn leave(&mut self, world: &dyn World) -> Option<Car> {
        self.take_changes();
        let (rig, _) = self.rig.clone()?;
        if rig.pace() > f64::from(LEAVE_SPEED) {
            return None;
        }
        let w = Safe(world);
        let held = self.camera.hold(&self.subject(), self.shown.rig.as_ref());
        let look = self.camera.drive_heading();
        let at = exit_spot(&w, &rig, self.right_seat);
        self.rig = None;
        self.mode = Mode::Walk;
        self.look = look;
        self.walker = Walker::new(at, look);
        self.walker.on = true;
        self.walker_before = self.walker;
        self.pitch = CHASE_PITCH as f32;
        self.publish();
        self.camera.glide_from(held, &self.subject());
        Some(Car { speed: 0.0, steer: 0.0, ..rig.show(&rig, 1.0) })
    }

    /// Engine speed 0..1 and gear, for sound.
    pub fn engine(&self) -> Option<(f32, u8)> {
        self.rig.as_ref().map(|(r, _)| ((r.rpm / 6600.0) as f32, r.gear as u8 + 1))
    }

    /// True when the camera is so close that the body would fill the picture.
    pub fn hide_body(&self, world: &dyn World) -> bool {
        self.first_person || self.camera.gap(&Safe(world), &self.subject(), self.shown.rig.as_ref()) < if self.rig.is_some() { 1.6 } else { 0.8 }
    }

    pub fn eye(&self, world: &dyn World) -> Eye {
        self.camera.eye(&Safe(world), &self.subject(), self.shown.rig.as_ref())
    }

    pub fn step(&mut self, world: &dyn World, input: &Input, dt: f32) {
        let w = Safe(world);
        self.take_changes();
        if input.camera {
            let held = self.camera.hold(&self.subject(), self.shown.rig.as_ref());
            self.first_person = !self.first_person;
            self.camera.glide_from(held, &self.subject());
        }
        if input.fly && self.rig.is_none() {
            self.toggle_flight(&w)
        }
        let (yaw, pitch) = (finite(input.yaw).clamp(-PI, PI), finite(input.pitch).clamp(-PI, PI));
        if self.rig.is_some() {
            self.camera.turn_head(yaw, pitch);
        } else {
            self.look += yaw;
            self.pitch = (f64::from(self.pitch) + pitch).clamp(-1.45, 1.45) as f32;
        }
        if input.jump && !self.jump_held {
            self.walker.press_jump()
        }
        self.jump_held = input.jump;

        let dt = if dt.is_finite() { f64::from(dt.clamp(0.0, LONGEST)) } else { 0.0 };
        self.owed += dt;
        while self.owed >= DT - DUE {
            // Spread the turn evenly over the time it covers, so it does not matter how that is cut into frames.
            let share = (DT / self.owed).min(1.0);
            self.walker_before = self.walker;
            self.walker.look += (self.look - self.walker.look) * share;
            self.inner(&w, input);
            self.owed -= DT;
        }
        self.publish();
        self.camera.step(&w, &self.subject(), self.shown.rig.as_ref(), dt);
        if !self.camera.finite() {
            self.camera = Camera::new(self.shown.at, self.look)
        }
    }

    fn inner(&mut self, w: &Safe, input: &Input) {
        if let Some((rig, before)) = &mut self.rig {
            *before = rig.clone();
            rig.step(w, &Pedals { ahead: unit(input.ahead), steer: unit(input.side), hand: input.brake || input.jump }, DT);
            // A world that answers nonsense must not spread.
            if !rig.finite() {
                *rig = Rig::new(&before.show(before, 1.0))
            }
            return;
        }
        let i = Steering {
            ahead: unit(input.ahead),
            side: unit(input.side),
            up: unit(input.up),
            pitch: f64::from(self.pitch),
            run: input.run,
            first_person: self.first_person,
        };
        if let Some(a) = &mut self.arrival {
            if a.step(&mut self.walker, w, DT) {
                self.arrival = None
            }
        } else if self.mode == Mode::Fly {
            self.walker.fly(w, &i, DT);
        } else {
            self.walker.walk(w, &i, DT);
        }
        if !self.walker.finite() {
            self.walker = Walker::new(self.walker_before.at, self.look);
        }
    }

    fn toggle_flight(&mut self, w: &Safe) {
        if self.mode == Mode::Fly {
            // Nowhere to stand inside a building: keep flying until out of it.
            let [x, y, z] = self.walker.at;
            if w.roof_above(x, y, z + 0.5) {
                return;
            }
            self.mode = Mode::Walk;
            self.arrival = self.walker.come_down(w);
        } else {
            self.mode = Mode::Fly;
            self.arrival = None;
        }
    }

    fn subject(&self) -> Subject {
        Subject {
            mode: self.mode,
            at: self.shown.at,
            look: self.look,
            pitch: f64::from(self.pitch),
            speed: f64::from(self.speed),
            first: self.first_person,
            right_seat: self.right_seat,
            above: self.arrival.map_or(0.0, |a| a.left),
        }
    }

    fn publish(&mut self) {
        let t = (self.owed / DT).clamp(0.0, 1.0);
        let at;
        if let Some((rig, before)) = &self.rig {
            let car = rig.show(before, t);
            at = lerp3(before.at, rig.at, t);
            let mut seen = rig.clone();
            seen.at = at;
            seen.heading = lerp(before.heading, rig.heading, t);
            seen.pitch = f64::from(car.pitch);
            seen.roll = f64::from(car.roll);
            self.shown.rig = Some(seen);
            self.car = Some(car);
            self.heading = car.heading;
            self.speed = car.speed;
        } else {
            let (a, b) = (&self.walker_before, &self.walker);
            at = [lerp(a.at[0], b.at[0], t), lerp(a.at[1], b.at[1], t), lerp(a.view_z, b.view_z, t)];
            self.shown.rig = None;
            self.car = None;
            self.heading = wrap(lerp(a.body, b.body, t)) as f32;
            self.speed = lerp(a.pace(), b.pace(), t) as f32;
            self.stride = lerp(a.phase, b.phase, t).rem_euclid(1.0) as f32;
        }
        self.pos = at.map(|v| v as f32);
        self.shown.at = at;
        self.shown.pos = self.pos;
        self.shown.heading = self.heading;
        self.shown.pitch = self.pitch;
        self.shown.car = self.car;
    }

    /// The host may move the player or the car between steps; start again from there, at rest.
    fn take_changes(&mut self) {
        let moved = self.pos != self.shown.pos || self.heading != self.shown.heading;
        if let Some(car) = self.car.as_mut().filter(|c| moved && Some(**c) == self.shown.car) {
            // Only the player was moved: the car comes along.
            let keep = |new: f32, old: f32| if new.is_finite() { new } else { old };
            let pos = std::array::from_fn(|i| keep(self.pos[i], car.pos[i]));
            *car = Car { pos, heading: keep(self.heading, car.heading), speed: 0.0, ..*car };
        }
        if self.pitch != self.shown.pitch {
            self.pitch = finite(self.pitch).clamp(-1.45, 1.45) as f32;
            self.shown.pitch = self.pitch;
        }
        if self.car != self.shown.car {
            match self.car {
                Some(car) => {
                    self.sit(Rig::new(&car));
                    self.camera.moved_to(self.shown.at[2]);
                }
                None => {
                    self.rig = None;
                    self.mode = Mode::Walk;
                    self.move_to(self.pos, self.heading);
                }
            }
        } else if self.rig.is_none() && moved {
            self.move_to(self.pos, self.heading);
        }
        // Driving is having a car; the host cannot have one without the other.
        if self.rig.is_some() {
            self.mode = Mode::Drive
        } else if self.mode == Mode::Drive {
            self.mode = Mode::Walk
        }
    }
    fn move_to(&mut self, pos: [f32; 3], heading: f32) {
        // A broken value keeps the old one.
        let at = std::array::from_fn(|i| if pos[i].is_finite() { f64::from(pos[i]) } else { self.shown.at[i] });
        let turned = heading != self.shown.heading && heading.is_finite();
        let mut walker = Walker::new(at, if turned { f64::from(heading) % TAU } else { self.walker.body });
        if turned {
            self.look = f64::from(heading) % TAU
        }
        walker.look = self.look;
        walker.on = self.walker.on;
        self.walker = walker;
        self.walker_before = walker;
        self.camera.moved_to(at[2]);
        self.publish();
    }
}

/// A clear place beside the car: the driver's door, the other side, behind, in front.
fn exit_spot(w: &Safe, rig: &Rig, right_seat: bool) -> [f64; 3] {
    let size = car::spec(rig.kind).size;
    let (s, c) = rig.heading.sin_cos();
    let (side, end) = (0.5 * size[0] + RADIUS + 0.2, 0.5 * size[1] + RADIUS + 0.2);
    let [x, y, z] = rig.at;
    let door = if right_seat { side } else { -side };
    let spots = [[door, 0.3], [-door, 0.3], [door, -0.3 * size[1]], [-door, -0.3 * size[1]], [0.0, -end], [0.0, end]];
    let spots = spots.map(|[lx, ly]| [x + s * ly + c * lx, y + c * ly - s * lx]);
    let ground = |p: [f64; 2]| {
        let g = w.ground(p[0], p[1])?;
        Some(if g - z > walk::DECK { w.below(p[0], p[1], z).unwrap_or(z) } else { g })
    };
    // Seen from a metre above `from`, and at most `most` higher or lower than the middle of the car.
    let clear = |p: [f64; 2], level: f64, from: f64, most: f64| {
        let open = (level - z).abs() < most && w.push(p[0], p[1], level, RADIUS).is_none();
        (open && w.ray([x, y, from + 1.0], [p[0], p[1], level + 1.0]) >= 1.0).then_some([p[0], p[1], level])
    };
    // On the ground, or on the roof that the car stands on or leans over the edge of.
    let there = spots.iter().find_map(|&p| clear(p, ground(p)?, z, 1.0));
    let roof = |p: [f64; 2]| {
        let level = w.roof_of(p[0], p[1], rig.roofs())?;
        clear(p, level, level.max(z), walk::DECK)
    };
    if let Some(at) = there.or_else(|| spots.iter().find_map(|&p| roof(p))) {
        return at;
    }
    // Boxed in on all sides. The middle of the car is always clear of walls.
    let d = w.push(x, y, z, RADIUS).unwrap_or([0.0; 2]);
    [x + d[0], y + d[1], z]
}
