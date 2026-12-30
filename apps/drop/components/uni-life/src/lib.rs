//! Traffic and people on the real street graph. See INTERFACES.md.
//!
//! The streets are real; every car and person here is invented. Nothing in this crate reads a clock,
//! a file or the outside world: the same seed, streets and steps give the same traffic.

#[cfg(test)]
mod audit;
mod cars;
mod foot;
pub mod math;
mod model;
mod net;
mod people;

use cars::{Block, Parked, Pose, Sight, Traffic};
use math::*;
use net::{Making, Net};
use people::{Other, People};
use uni_city::{CellKey, City};

pub use model::{HIP, LEFT_BUS, ModelVertex, SHOULDER, model};
pub use people::STRIDE;

/// Seconds between decisions. What is drawn moves smoothly between them.
pub const TICK: f32 = 1.0 / 30.0;
/// A jump longer than this in one step is a new place, not a movement.
const ELSEWHERE: f32 = 200.0;
/// A block's streets join the network when the player is this near, and may leave it when this far away, metres. Cars are
/// about for 350 m around the player and people for 210. Making the next network takes 4 to 5 s over Austin and up to 7
/// over Tokyo, and the difference is what the fastest flight covers in 4: up there a block without traffic can come as
/// near as 280 m. By car none comes nearer than 350, unless it arrives late or while another network is being made.
const JOIN: f32 = 600.0;
const LEAVE: f32 = 900.0;

/// One car or person to draw. `pos` is on the ground under the middle of the body, `pitch` is nose
/// up, `phase` is wheel turn in radians (0 only for a parked car) or the stride from 0 to 1.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Mover {
    pub pos: [f32; 3],
    pub heading: f32,
    pub pitch: f32,
    /// 0 sedan, 1 SUV, 2 van, 3 bus, 10 person.
    pub kind: f32,
    /// Red in the lowest byte.
    pub paint: u32,
    pub phase: f32,
}
const _: () = assert!(size_of::<Mover>() == 32 && size_of::<ModelVertex>() == 28);

/// What the traffic is doing, for tests and for the page's own checks.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Counts {
    pub moving: usize,
    pub parked: usize,
    pub people: usize,
    pub lanes: usize,
    pub turns: usize,
    /// Lanes and turns not driven on because they run through another street's.
    pub shut: usize,
    /// Longest any car has now been standing, seconds.
    pub standing: f32,
    /// How much of the city was looked at in the last step to find people's ways out of walls, see `City::way_out`.
    pub looked: u32,
}

/// A moving car as the traffic itself sees it.
#[derive(Clone, Copy, Debug)]
pub struct Driver {
    pub id: u32,
    pub kind: u8,
    pub pos: [f32; 3],
    pub heading: f32,
    pub speed: f32,
    pub still: f32,
    /// On a lane, not in a crossing.
    pub on_lane: bool,
}

/// Someone on foot as the simulation sees them.
#[derive(Clone, Copy, Debug)]
pub struct Walker {
    pub id: u32,
    pub pos: [f32; 3],
    pub velocity: [f32; 2],
    pub pace: f32,
    pub crossing: bool,
    pub running: bool,
}

/// A block, and which loading of it.
type Loaded = (CellKey, u32);

#[derive(Clone, Debug)]
pub struct Life {
    seed: u32,
    net: Net,
    /// The blocks the network is made of.
    blocks_in: Vec<Loaded>,
    /// The next network, and the blocks it will be made of.
    making: Option<(Vec<Loaded>, Making)>,
    traffic: Traffic,
    people: People,
    movers: Vec<Mover>,
    blocks: Vec<Block>,
    drive_rng: Rng,
    walk_rng: Rng,
    left_over: f32,
    /// Seconds by the clock of the traffic signals at the last decision.
    clock: f64,
    last: Option<P3>,
    /// Which way the player's car last moved, and what kind it is.
    nose: P2,
    kind: u8,
}

/// Are they all still loaded as they were?
fn stand(blocks: &[Loaded], city: &City) -> bool {
    blocks.iter().all(|&b| city.blocks().any(|(key, number, _)| (key, number) == b))
}

impl Life {
    pub fn new(seed: u32) -> Self {
        Life {
            seed,
            net: Net::default(),
            blocks_in: vec![],
            making: None,
            traffic: Traffic::new(),
            people: People::new(),
            movers: Vec::with_capacity(256),
            blocks: Vec::with_capacity(256),
            drive_rng: Rng::new(seed as u64),
            walk_rng: Rng::new(seed as u64 ^ 0xfeed_0000_0000),
            left_over: 0.0,
            clock: 0.0,
            last: None,
            nose: [0.0, 1.0],
            kind: 0,
        }
    }

    /// Joins the streets of all loaded cells again, at once. Cars and people stay where they are.
    pub fn cells_changed(&mut self, city: &City) {
        let all = city.blocks().map(|(key, number, _)| (key, number)).collect();
        self.take_over(all, Net::build(city, self.seed), self.last.unwrap_or_default());
    }

    /// Keeps the network to the blocks around the player: the one there is stays in use until the next is whole. The work is
    /// given out by time and not by picture, so that a slow device has the streets ahead as soon as a fast one; `seconds` is how
    /// long the picture stands. True when nothing is left to do.
    pub fn tend(&mut self, city: &City, player: P3, seconds: f32) -> bool {
        if !player.iter().all(|v| v.is_finite()) {
            return true;
        }
        // What was begun is finished, whatever else has come meanwhile: in fast flight something always has. Only a block
        // that is gone or was loaded again in between makes it useless.
        let (blocks, mut making) = match self.making.take().filter(|m| stand(&m.0, city)) {
            Some(begun) => begun,
            None if self.up_to_date(city, player) => return true,
            None => {
                let blocks: Vec<Loaded> = self.around(city, player).collect();
                let keys = blocks.iter().map(|b| b.0).collect();
                (blocks, Making::new(keys, self.seed))
            }
        };
        if !making.step(city, seconds) {
            self.making = Some((blocks, making));
            return false;
        }
        self.take_over(blocks, making.net, player);
        self.up_to_date(city, player)
    }
    /// The blocks that belong in the network with the player there.
    fn around<'a>(&'a self, city: &'a City, player: P3) -> impl Iterator<Item = Loaded> + 'a {
        city.blocks().filter_map(move |(key, number, [w, s, e, n])| {
            let [x, y] = [(w - player[0]).max(player[0] - e).max(0.0), (s - player[1]).max(player[1] - n).max(0.0)];
            let known = self.blocks_in.iter().any(|b| b.0 == key);
            (x.hypot(y) < if known { LEAVE } else { JOIN }).then_some((key, number))
        })
    }
    /// Does the network have all it should? A block far behind is no reason to make another: it goes with the next one that comes.
    fn up_to_date(&self, city: &City, player: P3) -> bool {
        stand(&self.blocks_in, city) && self.around(city, player).all(|b| self.blocks_in.contains(&b))
    }

    fn take_over(&mut self, blocks: Vec<Loaded>, net: Net, player: P3) {
        (self.blocks_in, self.making) = (blocks, None);
        let before = std::mem::replace(&mut self.net, net);
        self.net.prune(player);
        self.traffic.rebuilt(&before, &self.net, &mut self.drive_rng);
        self.people.rebuilt(&self.net);
    }

    /// Sets the clock that the traffic signals run by, as it stands before the next `step`. Without this it starts at 0.
    pub fn set_clock(&mut self, seconds: f64) {
        let last = seconds - f64::from(self.left_over);
        // Rounding is no reason to move it.
        if seconds.is_finite() && (last - self.clock).abs() > 0.5 * f64::from(TICK) {
            self.clock = last;
        }
    }

    /// Where that clock stands now, up to a tick behind the last `step`.
    pub fn clock(&self) -> f64 {
        self.clock
    }

    pub fn step(&mut self, city: &City, player: [f32; 3], player_velocity: [f32; 2], player_is_car: bool, dt: f32) {
        if !player.iter().chain(&player_velocity).all(|v| v.is_finite()) || !dt.is_finite() {
            return;
        }
        if self.last.is_some_and(|l| dist(flat(l), flat(player)) > ELSEWHERE) {
            self.traffic.clear();
            self.people = People::new();
        }
        self.last = Some(player);
        if len(player_velocity) > 0.5 {
            self.nose = unit(player_velocity);
        }
        self.left_over = (self.left_over + dt.max(0.0)).min(0.25);
        while self.left_over >= TICK {
            self.left_over -= TICK;
            self.tick(city, player, player_velocity, player_is_car);
        }
        self.show();
    }

    fn tick(&mut self, city: &City, player: P3, vel: P2, car: bool) {
        self.clock += f64::from(TICK);
        self.traffic.time = self.clock;
        self.blocks.clear();
        if car {
            // Narrower than the car: drivers leave room round these, and must still pass one at the kerb.
            let [long, wide, ..] = cars::SIZE[self.kind as usize];
            let (long, r) = (long * 0.5 - 0.85, wide * 0.5 - 0.1);
            for k in [-long, 0.0, long] {
                self.blocks.push(Block { at: add(flat(player), mul(self.nose, k)), z: player[2], r, vel });
            }
        } else {
            self.blocks.push(Block { at: flat(player), z: player[2], r: 0.3, vel });
        }
        self.people.blocks(&mut self.blocks);
        for p in self.traffic.parked.iter().filter(|p| p.left) {
            let (at, h, l, _) = p.body();
            for k in [-1.0, -0.35, 0.35, 1.0] {
                self.blocks.push(Block { at: add(at, mul(facing(h), k * (l - 0.7))), z: p.pose.pos[2], r: 0.7, vel: [0.0; 2] });
            }
        }
        self.traffic.step(&mut self.net, city, Sight { at: player }, &self.blocks, &mut self.drive_rng, TICK);
        self.people.step(&self.net, city, &self.traffic, Other { at: player, vel, car: car.then_some((self.nose, self.kind)) }, &mut self.walk_rng, TICK);
    }

    /// Places everything between its last two decisions.
    fn show(&mut self) {
        let t = (self.left_over / TICK).clamp(0.0, 1.0);
        let between = |a: &Pose, b: &Pose| (lerp3(a.pos, b.pos, t), a.heading + turn(a.heading, b.heading) * t, lerp(a.pitch, b.pitch, t));
        self.movers.clear();
        for c in &self.traffic.cars {
            let (pos, heading, pitch) = between(&c.was, &c.now);
            self.movers.push(Mover { pos, heading, pitch, kind: c.kind as f32, paint: c.paint, phase: c.spin().max(1e-3) });
        }
        for p in &self.traffic.parked {
            self.movers.push(Mover { pos: p.pose.pos, heading: p.pose.heading, pitch: p.pose.pitch, kind: p.kind as f32, paint: p.paint, phase: 0.0 });
        }
        for p in &self.people.list {
            let (pos, heading, _) = between(&p.was, &p.now);
            let phase = (p.was_phase + ((p.phase() - p.was_phase + 0.5).rem_euclid(1.0) - 0.5) * t).rem_euclid(1.0);
            self.movers.push(Mover { pos, heading, pitch: 0.0, kind: 10.0, paint: p.paint, phase: people::gait(phase) });
        }
    }

    pub fn movers(&self) -> &[Mover] {
        &self.movers
    }

    /// A parked or standing car within `reach` of its bodywork becomes the player's. Never a bus.
    pub fn take_car(&mut self, near: [f32; 3], reach: f32) -> Option<Mover> {
        let (pose, kind, paint, spin) = self.traffic.take(near, reach)?;
        (self.nose, self.kind) = (facing(pose.heading), kind);
        self.show();
        Some(Mover { pos: pose.pos, heading: pose.heading, pitch: pose.pitch, kind: kind as f32, paint, phase: spin })
    }

    /// The player leaves a car behind. It stands where it is until out of sight.
    pub fn give_car(&mut self, m: Mover) {
        if !m.pos.iter().all(|v| v.is_finite()) || !m.heading.is_finite() {
            return;
        }
        let kind = if (0.0..4.0).contains(&m.kind) { m.kind as u8 } else { 0 };
        let pose = Pose { pos: m.pos, heading: m.heading, pitch: if m.pitch.is_finite() { m.pitch } else { 0.0 } };
        self.traffic.leave(Parked { pose, kind, paint: m.paint, spin: if m.phase.is_finite() { m.phase } else { 0.0 }, left: true });
        self.show();
    }

    pub fn counts(&self) -> Counts {
        let of = |way| self.net.paths.iter().filter(|p| p.way == way && !p.closed).count();
        Counts {
            moving: self.traffic.cars.len(),
            parked: self.traffic.parked.len(),
            people: self.people.list.len(),
            looked: self.people.looks.done,
            lanes: of(net::Way::Lane),
            turns: of(net::Way::Turn),
            shut: self.net.shut as usize,
            standing: self.traffic.cars.iter().fold(0.0, |m, c| m.max(c.still)),
        }
    }

    pub fn drivers(&self) -> impl Iterator<Item = Driver> + '_ {
        self.traffic.cars.iter().map(|c| Driver {
            id: c.id,
            kind: c.kind,
            pos: c.now.pos,
            heading: c.now.heading,
            speed: c.v,
            still: c.still,
            on_lane: !c.lost
                && c.route[..c.n]
                    .first()
                    .is_some_and(|p| self.net.paths[*p as usize].way == net::Way::Lane && c.s + c.len() <= self.net.paths[*p as usize].len),
        })
    }

    pub fn walkers(&self) -> impl Iterator<Item = Walker> + '_ {
        self.people.list.iter().map(|p| Walker {
            id: p.id,
            pos: p.now.pos,
            velocity: p.vel,
            pace: p.pace,
            crossing: p.in_road() && !p.scared(),
            running: p.scared(),
        })
    }
}

/// Length and width of a car model, metres.
pub fn car_size(kind: u8) -> Option<[f32; 2]> {
    cars::SIZE.get(kind as usize).map(|s| [s[0], s[1]])
}
