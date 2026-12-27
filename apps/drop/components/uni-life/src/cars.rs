//! Traffic. Cars follow the paths of the street network, keep their distance (the intelligent
//! driver model), slow for bends, take turns at crossings and stop for whatever stands in the road.
//!
//! At a crossing a car needs a hold on its turn before it may pass the stop line. Holds go to
//! whoever asked first; turns that do not meet may be held together. A hold is given only when the
//! street beyond has room for the whole car, so nobody waits inside a crossing.
//!
//! Written afresh; the idea of holding a turn before entering it comes from the same owner's
//! crates/nantes-life/src/traffic.rs at commit 6d39514.

use crate::math::*;
use crate::net::{AMBER, BRAKE, GREEN, NONE, Net, Way};
use uni_city::City;

pub const KINDS: usize = 4;
/// Length, width, wheelbase, wheel radius of sedan, SUV, van, bus.
pub const SIZE: [[f32; 4]; KINDS] = [[4.7, 1.84, 2.8, 0.33], [4.75, 1.94, 2.86, 0.37], [5.7, 2.02, 3.5, 0.36], [12.0, 2.54, 6.4, 0.48]];
pub const MOST_MOVING: usize = 52;
pub const MOST_PARKED: usize = 38;
pub const MOST: usize = MOST_MOVING + MOST_PARKED;
/// Nothing beyond this.
pub const FAR: f32 = 350.0;
/// Closer than this, coming and going must be out of sight.
pub const SEEN: f32 = 120.0;
const PARK_FAR: f32 = 190.0;
pub const GAP: f32 = 2.0;
const HEADWAY: f32 = 1.2;
const LOOK: f32 = 75.0;
const ROUTE: usize = 8;
/// Braking a driver is ready for when a light changes, m/s^2.
const FIRM: f32 = 3.0;
/// How far a lane may move when the houses of the next block make its street narrower or wider, metres.
const ASIDE: f32 = 7.0;

#[derive(Clone, Copy, Debug, Default)]
pub struct Pose {
    pub pos: P3,
    pub heading: f32,
    pub pitch: f32,
}

/// Something round a driver must not hit.
#[derive(Clone, Copy, Debug)]
pub struct Block {
    pub at: P2,
    pub z: f32,
    pub r: f32,
    pub vel: P2,
}

#[derive(Clone, Debug)]
pub struct Car {
    pub id: u32,
    pub kind: u8,
    pub paint: u32,
    /// Paths ahead; the first holds the rear bumper.
    pub route: [u32; ROUTE],
    pub n: usize,
    /// Bit per route entry: may drive onto it.
    granted: u8,
    /// Rear bumper, metres along `route[0]`.
    pub s: f32,
    pub v: f32,
    a: f32,
    /// Left over from a change of streets, and fading.
    shift: P3,
    twist: f32,
    care: f32,
    /// Since when it has wanted to be let in, and what that was before it last was: a red light may take that back.
    asked: f32,
    before: f32,
    /// Seconds standing now.
    pub still: f32,
    /// Seconds standing since it was last let in or last changed its mind.
    waited: f32,
    /// The street beyond is full.
    full: bool,
    spin: f32,
    /// The streets have changed and left no way near it. Nobody would mind it here, so it goes at once, seen or not.
    pub lost: bool,
    pub was: Pose,
    pub now: Pose,
}

impl Car {
    pub fn len(&self) -> f32 {
        SIZE[self.kind as usize][0]
    }
    pub fn wide(&self) -> f32 {
        SIZE[self.kind as usize][1]
    }
    pub fn spin(&self) -> f32 {
        self.spin
    }
    fn front(&self) -> f32 {
        self.s + self.len()
    }
    /// Metres from the start of the route to the start of entry `i`.
    fn begin(&self, net: &Net, i: usize) -> f32 {
        self.route[..i].iter().map(|p| net.paths[*p as usize].len).sum()
    }
    fn place(&self, net: &Net, s: f32) -> (u32, f32) {
        let mut s = s;
        for (i, p) in self.route[..self.n].iter().enumerate() {
            let l = net.paths[*p as usize].len;
            if s <= l || i + 1 == self.n {
                return (*p, s);
            }
            s -= l;
        }
        (self.route[0], 0.0)
    }
    fn at(&self, net: &Net, s: f32) -> P3 {
        let (p, s) = self.place(net, s);
        net.at(p, s)
    }
    /// Its way ends at the edge of the loaded streets, out of sight.
    fn leaving(&self, net: &Net, sight: Sight) -> bool {
        let last = self.route[self.n - 1];
        net.paths[last as usize].exit && sight.far(net.at(last, f32::MAX)) > SEEN + 12.0
    }
    fn settle(&mut self, net: &Net) {
        let [l, _, base, _] = SIZE[self.kind as usize];
        let (r, f) = (self.at(net, self.s + (l - base) * 0.5), self.at(net, self.s + (l + base) * 0.5));
        let d = sub(flat(f), flat(r));
        let m = lerp3(r, f, 0.5);
        self.now = Pose {
            pos: [m[0] + self.shift[0], m[1] + self.shift[1], m[2] + self.shift[2]],
            heading: heading(d) + self.twist,
            pitch: (f[2] - r[2]).atan2(len(d)),
        };
    }
    pub fn body(&self) -> (P2, f32, f32, f32) {
        (flat(self.now.pos), self.now.heading, self.len() * 0.5, self.wide() * 0.5)
    }
}

/// Standing at the kerb, or left somewhere by the player.
#[derive(Clone, Copy, Debug)]
pub struct Parked {
    pub pose: Pose,
    pub kind: u8,
    pub paint: u32,
    pub spin: f32,
    pub left: bool,
}
impl Parked {
    pub fn body(&self) -> (P2, f32, f32, f32) {
        let s = SIZE[self.kind as usize];
        (flat(self.pose.pos), self.pose.heading, s[0] * 0.5, s[1] * 0.5)
    }
}

#[derive(Clone, Copy, Debug)]
struct Seat {
    next: u32,
    car: u32,
    rear: f32,
    front: f32,
}
#[derive(Clone, Copy, Debug)]
struct Hold {
    car: u32,
    turn: u32,
    bus: bool,
    /// Rear bumper, metres along the turn; negative before it.
    s: f32,
}
#[derive(Clone, Copy, Debug)]
struct Ask {
    order: f32,
    car: u32,
    at: u32,
    turn: u32,
    line: f32,
}

/// Somebody who may not go in yet, and the soonest it could be that they do, in seconds from now.
#[derive(Clone, Copy, Debug)]
struct Refused {
    turn: u32,
    bus: bool,
    long: f32,
    soonest: f32,
}
/// Two cars in one crossing whose ways meet: one goes through first, the other drives in as well and stops before the place
/// they share if the first is not through by then.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Order {
    first: u32,
    by: u32,
    then: u32,
    on: u32,
    /// Metres along `on` where the two meet.
    at: f32,
}

/// Where the player's eyes may be: nothing comes or goes in their sight.
#[derive(Clone, Copy, Debug)]
pub struct Sight {
    pub at: P3,
}
impl Sight {
    pub fn hidden(&self, city: &City, p: P3, half: f32, tall: f32) -> bool {
        let from = [self.at[0], self.at[1], self.at[2] + 3.0];
        let low = [self.at[0], self.at[1], self.at[2] + 1.6];
        let side = mul(right(unit(sub(flat(p), flat(self.at)))), half);
        [-1.0, 0.0, 1.0].iter().all(|k| {
            let to = [p[0] + side[0] * k, p[1] + side[1] * k, p[2] + tall];
            city.ray(from, to) < 0.97 && city.ray(low, to) < 0.97
        })
    }
    pub fn far(&self, p: P3) -> f32 {
        dist(flat(p), flat(self.at))
    }
}

#[derive(Clone, Debug, Default)]
pub struct Traffic {
    pub cars: Vec<Car>,
    pub parked: Vec<Parked>,
    seats: Vec<Seat>,
    heads: Vec<u32>,
    used: Vec<u32>,
    holds: Vec<Hold>,
    asks: Vec<Ask>,
    denied: Vec<Refused>,
    orders: Vec<Order>,
    /// Room to think in.
    trial: Vec<Order>,
    chain: Vec<u32>,
    /// Lanes near the player with a running total of their pull, for choosing where to add cars.
    near: Vec<(u32, f32)>,
    near_at: P2,
    metres: f32,
    next_id: u32,
    cursor: usize,
    clock: f32,
    /// Time by which the signals run, seconds.
    pub time: f64,
    pub fresh: bool,
}

fn paint(rng: &mut Rng, kind: u8) -> u32 {
    // Ordinary car colours; none is any fleet's or firm's.
    const COLOURS: [[u8; 3]; 12] = [
        [236, 236, 232],
        [225, 226, 226],
        [168, 172, 176],
        [120, 125, 130],
        [70, 74, 79],
        [30, 32, 35],
        [24, 26, 32],
        [122, 28, 28],
        [34, 62, 110],
        [58, 88, 122],
        [62, 78, 60],
        [150, 132, 104],
    ];
    const BUSES: [[u8; 3]; 3] = [[222, 224, 222], [96, 128, 136], [150, 60, 48]];
    let [r, g, b] = if kind == 3 { BUSES[rng.below(BUSES.len())] } else { COLOURS[rng.below(COLOURS.len())] };
    u32::from_le_bytes([r, g, b, 255])
}

fn kind(rng: &mut Rng) -> u8 {
    match rng.below(100) {
        0..=45 => 0,
        46..=84 => 1,
        85..=95 => 2,
        _ => 3,
    }
}

/// How hard to press on or brake: free road, then the distance to what is ahead.
fn follow(v: f32, want: f32, gap: f32, ahead: f32, rest: f32, pull: f32) -> f32 {
    let free = if v <= want { 1.0 - (v / want.max(0.1)).powi(4) } else { -((v - want) * 1.6 / pull).min(4.0) };
    let s = rest + (v * HEADWAY + v * (v - ahead) / (2.0 * (pull * BRAKE).sqrt())).max(0.0);
    let near = s / gap.max(0.05);
    (pull * (free.min(1.0) - near * near)).clamp(-8.0, pull)
}

impl Traffic {
    pub fn new() -> Self {
        Traffic { near_at: [f32::MAX; 2], fresh: true, ..Default::default() }
    }

    /// Somewhere new: start again, but keep a car the player left.
    pub fn clear(&mut self) {
        self.cars.clear();
        self.holds.clear();
        self.parked.retain(|p| p.left);
        self.near_at = [f32::MAX; 2];
        self.fresh = true;
    }

    /// Fits the cars onto a changed network without moving them: whoever is beside their lane now slides over to it later. Turns
    /// that are still there stay chosen, and stay held, and who goes first there stays agreed.
    pub fn rebuilt(&mut self, before: &Net, net: &Net, rng: &mut Rng) {
        self.heads.clear();
        self.heads.resize(net.paths.len(), NONE);
        self.used.clear();
        self.seats.clear();
        self.near_at = [f32::MAX; 2];
        self.holds.clear();
        // Of every turn held: whose, its old number and its new one. And who holds one without having been let in.
        let (mut moved, mut new) = (vec![], vec![]);
        // A kerb that is no longer one: whoever is parked there is now in the way.
        for p in &mut self.parked {
            p.left |= !net.slots.iter().any(|s| dist(flat(s.pos), flat(p.pose.pos)) < 0.6);
        }
        for c in &mut self.cars {
            if c.lost {
                continue;
            }
            let l = c.len();
            // Without what is left of an earlier change, so that errors do not add up.
            let (back, front) = (c.at(before, c.s), c.at(before, c.front()));
            // The way beneath the rear bumper. In a tight turn the front one lies somewhere else altogether.
            let (on, s) = c.place(before, c.s);
            let f = before.along(on, s);
            // Where each chosen turn comes out, whether the car was let into it, its old number, and where it sets out.
            let mut goals = [(P2::default(), false, NONE, P2::default()); ROUTE];
            let mut n = 0;
            for (k, turn) in c.route[..c.n].iter().enumerate() {
                let p = &before.paths[*turn as usize];
                if p.way == Way::Turn {
                    goals[n] = (flat(before.at(p.to, 0.0)), c.granted >> k & 1 == 1, *turn, flat(before.at(*turn, 0.0)));
                    n += 1;
                }
            }
            let goals = &goals[..n];
            let turn_to = |lane: u32, goal: P2| net.turns_from(lane).find(|t| dist(flat(net.at(net.paths[*t as usize].to, 0.0)), goal) < 1.0);
            let mut best: (f32, [u32; ROUTE], usize, f32, usize) = (f32::MAX, [NONE; ROUTE], 0, 0.0, 0);
            for (i, p) in net.paths.iter().enumerate() {
                let b = &p.bounds;
                if p.way == Way::Centre || back[0] < b[0] - ASIDE || back[0] > b[2] + ASIDE || back[1] < b[1] - ASIDE || back[1] > b[3] + ASIDE {
                    continue;
                }
                let i = i as u32;
                let (s, off) = net.nearest(i, flat(back));
                if off > ASIDE || (net.at(i, s)[2] - back[2]).abs() > 4.0 || dot(net.along(i, s), f) < 0.2 {
                    continue;
                }
                let mut route = [NONE; ROUTE];
                route[0] = i;
                let (mut n, mut used, mut score) = (1, 0, off);
                let mut length = p.len;
                if p.way == Way::Turn {
                    route[1] = p.to;
                    n = 2;
                    length += net.paths[p.to as usize].len;
                    if goals.first().is_some_and(|g| dist(flat(net.at(p.to, 0.0)), g.0) < 1.0) {
                        used = 1
                    } else {
                        score += 1.5
                    }
                    // Ways into one lane lie on top of each other in the end. Only on its own is a car behind whoever set out
                    // from the same line.
                    score += goals.first().map_or(0.0, |g| 0.1 * dist(flat(net.at(i, 0.0)), g.3).min(5.0));
                }
                while n + 2 <= ROUTE {
                    let Some(t) = goals.get(used).and_then(|g| turn_to(route[n - 1], g.0)) else { break };
                    route[n] = t;
                    route[n + 1] = net.paths[t as usize].to;
                    length += net.paths[t as usize].len + net.paths[route[n + 1] as usize].len;
                    n += 2;
                    used += 1;
                }
                // Standing over a turn that was not there before: any that fits.
                while length < s + l && n + 2 <= ROUTE {
                    let far = |t: &u32| dist(flat(net.at(*t, (s + l - length).min(net.paths[*t as usize].len))), flat(front));
                    let Some(t) = net.turns_from(route[n - 1]).min_by(|a, b| far(a).total_cmp(&far(b))) else { break };
                    score += 1.5;
                    route[n] = t;
                    route[n + 1] = net.paths[t as usize].to;
                    length += net.paths[t as usize].len + net.paths[route[n + 1] as usize].len;
                    n += 2;
                }
                let mut at = s + l;
                let mut k = 0;
                while k + 1 < n && at > net.paths[route[k] as usize].len {
                    at -= net.paths[route[k] as usize].len;
                    k += 1;
                }
                score += dist(flat(net.at(route[k], at)), flat(front));
                if score < best.0 {
                    best = (score, route, n, s, used);
                }
            }
            // As far off at both ends.
            c.lost = best.0 > 2.0 * ASIDE;
            if c.lost {
                c.v = 0.0;
                continue;
            }
            (c.route, c.n, c.s) = (best.1, best.2, best.3);
            c.granted = 0;
            let (mut begin, mut turns, mut open) = (0.0, 0, true);
            for k in 0..c.n {
                let turn = net.paths[c.route[k] as usize].way == Way::Turn;
                let let_in = goals.get(turns).is_some_and(|g| g.1 && turns < best.4);
                open &= !turn || begin < c.front() || let_in;
                if !open {
                    break;
                }
                c.granted |= 1 << k;
                if turn {
                    let end = flat(net.at(net.paths[c.route[k] as usize].to, 0.0));
                    moved.extend(goals.iter().filter(|g| dist(g.0, end) < 1.0).map(|g| (c.id, g.2, c.route[k])));
                    self.holds.push(Hold { car: c.id, turn: c.route[k], bus: c.kind == 3, s: c.s - begin });
                    if !let_in {
                        new.push(c.id);
                    }
                    turns += 1;
                }
                begin += net.paths[c.route[k] as usize].len;
            }
            Self::extend(net, c, rng);
            let was = c.now;
            c.shift = [0.0; 3];
            c.twist = 0.0;
            c.settle(net);
            c.shift = [was.pos[0] - c.now.pos[0], was.pos[1] - c.now.pos[1], was.pos[2] - c.now.pos[2]];
            c.twist = turn(c.now.heading, was.heading);
            c.now = was;
        }
        self.orders.retain_mut(|o| {
            let now = |car: u32, turn: u32| moved.iter().find(|m| m.0 == car && m.1 == turn).map(|m| m.2);
            let (Some(by), Some(on)) = (now(o.first, o.by), now(o.then, o.on)) else { return false };
            (o.by, o.on) = (by, on);
            true
        });
        self.agree(net, &new);
    }

    /// Of any two who are let in where their ways meet, one waits for the other. When the streets have changed that need not be
    /// so any more: a crossing grows with a street that is new there, or two become one, and the place to wait lies behind a car,
    /// or none was ever agreed. Then whoever can still stop before it waits. If both can: whoever was not let in before (`new`),
    /// or else whoever has further to go.
    fn agree(&mut self, net: &Net, new: &[u32]) {
        // How the holder of one turn would wait for the holder of another: in good time?, how gladly, and where.
        let wait = |t: &Self, mine: &Hold, h: &Hold| {
            let (c, nose) = t.nose(net, mine)?;
            let (at, stop) = (net.shared(mine.turn, h.turn).0, nose + c.v * c.v / (2.0 * FIRM));
            let order = Order { first: h.car, by: h.turn, then: mine.car, on: mine.turn, at: at.max(stop) };
            Some((stop < at + 0.5, (new.contains(&mine.car), at - nose), order))
        };
        let old = std::mem::take(&mut self.orders);
        let had = |w: &Order| old.iter().any(|o| (o.first, o.by, o.then, o.on) == (w.first, w.by, w.then, w.on));
        let mut twos = vec![];
        for (k, a) in self.holds.iter().enumerate() {
            for b in &self.holds[..k] {
                if a.car == b.car || !net.clash(a.turn, b.turn, a.bus || b.bus) || net.past(a.turn, b.turn, a.s) || net.past(b.turn, a.turn, b.s) {
                    continue;
                }
                let (Some(x), Some(y)) = (wait(self, a, b), wait(self, b, a)) else { continue };
                let stands = [x.0 && had(&x.2), y.0 && had(&y.2)];
                let (rank, first) = if stands != [false; 2] {
                    (0, stands[1])
                } else if x.0 != y.0 {
                    (1, y.0)
                } else {
                    (2, x.1 < y.1)
                };
                twos.push((rank, if first { [y.2, x.2] } else { [x.2, y.2] }));
            }
        }
        // What stands comes first, then what cannot be otherwise. Nobody is to wait for whoever waits for them.
        for rank in 0..3 {
            for (_, [o, other]) in twos.iter().filter(|t| t.0 == rank) {
                let round = rank > 0 && self.leads_back(net, vec![o.first], o.first, &[*o]);
                self.orders.push(if round { *other } else { *o });
            }
        }
    }

    /// Chooses turns until the way ahead is long enough.
    fn extend(net: &Net, c: &mut Car, rng: &mut Rng) {
        let mut ahead = c.begin(net, c.n) - c.front();
        while (ahead < LOOK || c.n < 3) && c.n + 2 <= ROUTE {
            let last = c.route[c.n - 1];
            let Some(t) = Self::choose(net, c.kind, last, NONE, rng) else { break };
            let to = net.paths[t as usize].to;
            c.route[c.n] = t;
            c.route[c.n + 1] = to;
            c.n += 2;
            ahead += net.paths[t as usize].len + net.paths[to as usize].len;
        }
    }

    fn choose(net: &Net, kind: u8, lane: u32, not: u32, rng: &mut Rng) -> Option<u32> {
        let long = SIZE[kind as usize][0] + 3.0;
        let pull = |t: u32| {
            let p = &net.paths[t as usize];
            let to = &net.paths[p.to as usize];
            if p.closed || to.closed || to.len < long || t == not {
                return 0.0;
            }
            if !p.good {
                return 1e-6;
            }
            if kind == 3 && !p.bus {
                return if p.wide { 1e-3 } else { 1e-5 };
            }
            let dead = to.turns == 1 && net.paths[to.to as usize].bend.abs() > 2.6;
            let street = [2.0, 2.0, 1.5, 0.8, 0.2][to.class.min(4) as usize];
            street
                * if dead {
                    0.03
                } else if p.bend.abs() < 0.6 {
                    2.2
                } else {
                    1.0
                }
        };
        let total: f32 = net.turns_from(lane).map(pull).sum();
        if total <= 0.0 {
            return None;
        }
        let mut x = rng.unit() * total;
        let mut pick = None;
        for t in net.turns_from(lane) {
            let w = pull(t);
            if w > 0.0 {
                pick = Some(t);
                x -= w;
                if x < 0.0 {
                    break;
                }
            }
        }
        pick
    }

    fn sit(&mut self, net: &Net) {
        for p in self.used.drain(..) {
            self.heads[p as usize] = NONE;
        }
        self.seats.clear();
        for (i, c) in self.cars.iter().enumerate().filter(|(_, c)| !c.lost) {
            let mut begin = 0.0;
            for p in &c.route[..c.n] {
                if begin >= c.front() {
                    break;
                }
                if self.heads[*p as usize] == NONE {
                    self.used.push(*p);
                }
                if let Some(h) = self.holds.iter_mut().find(|h| h.car == c.id && h.turn == *p) {
                    h.s = c.s - begin;
                }
                self.seats.push(Seat { next: self.heads[*p as usize], car: i as u32, rear: c.s - begin, front: c.front() - begin });
                self.heads[*p as usize] = self.seats.len() as u32 - 1;
                begin += net.paths[*p as usize].len;
            }
        }
    }

    fn seated(&self, path: u32) -> impl Iterator<Item = Seat> + '_ {
        let mut k = self.heads[path as usize];
        std::iter::from_fn(move || {
            let s = *self.seats.get(k as usize)?;
            k = s.next;
            Some(s)
        })
    }

    /// Room on a lane for another `long` metres once everybody on it or on the way to it has closed up.
    fn room(&self, net: &Net, lane: u32, long: f32) -> bool {
        let mut taken = 0.0;
        let mut open = f32::MAX;
        for s in self.seated(lane) {
            let c = &self.cars[s.car as usize];
            taken += c.len() + GAP;
            open = open.min(s.rear + if c.v > 2.5 { 1e3 } else { 0.0 });
        }
        for h in &self.holds {
            if net.paths[h.turn as usize].to == lane && !self.seated(lane).any(|s| self.cars[s.car as usize].id == h.car) {
                let l = self.cars.iter().find(|c| c.id == h.car).map_or(0.0, |c| c.len() + GAP);
                taken += l;
                open -= l;
            }
        }
        taken + long + GAP <= net.paths[lane as usize].len && open >= long + 1.0
    }

    /// May a car `away` metres from the line drive on by the signals? Always where there are none.
    fn lit(&self, net: &Net, turn: u32, v: f32, away: f32) -> bool {
        net.phase(turn, self.time).is_none_or(|t| t < GREEN || (t < AMBER && away < v * v / (2.0 * FIRM)))
    }

    /// Takes back what was let in on green from whoever can still stop before the line.
    fn stop_at_lights(&mut self, net: &Net) {
        for i in 0..self.cars.len() {
            let c = &self.cars[i];
            if c.lost {
                continue;
            }
            let mut begin = 0.0;
            for k in 0..c.n {
                let (p, away) = (c.route[k], begin - c.front());
                if c.granted >> k & 1 == 0 {
                    break;
                }
                if away >= 0.0 && net.paths[p as usize].way == Way::Turn && !self.lit(net, p, c.v, away) && away >= c.v * c.v / (2.0 * FIRM) {
                    let (id, route, n) = (c.id, c.route, c.n);
                    self.cars[i].granted &= (1 << k) - 1;
                    self.cars[i].asked = self.cars[i].before;
                    self.holds.retain(|h| h.car != id || !route[k..n].contains(&h.turn));
                    break;
                }
                begin += net.paths[p as usize].len;
            }
        }
    }

    /// Forgets who goes first where that one is through or either has gone another way.
    fn keep_orders(&mut self, net: &Net) {
        let holds = &self.holds;
        self.orders.retain(|o| {
            let held = |car: u32, turn: u32| holds.iter().find(|h| h.car == car && h.turn == turn);
            held(o.then, o.on).is_some() && held(o.first, o.by).is_some_and(|h| !net.past(o.by, o.on, h.s))
        });
    }

    /// Front bumper of whoever holds a turn, metres along it.
    fn nose(&self, net: &Net, h: &Hold) -> Option<(&Car, f32)> {
        let c = self.cars.iter().find(|c| c.id == h.car)?;
        let k = c.route[..c.n].iter().position(|p| *p == h.turn)?;
        Some((c, c.front() - c.begin(net, k)))
    }

    /// Finds a place for a car among those let in and those told to wait, and leaves in `trial` who goes first where ways meet.
    /// If there is none: the soonest there could be one, in seconds from now.
    fn fit_in(&mut self, net: &Net, ask: Ask) -> Option<f32> {
        /// Seconds to spare for whoever goes first over another who comes sooner than thought.
        const SPARE: f32 = 1.0;
        let mut trial = std::mem::take(&mut self.trial);
        trial.clear();
        let c = &self.cars[ask.car as usize];
        let (id, long, bus) = (c.id, c.len(), c.kind == 3);
        // The longest and the shortest that a car is likely to take.
        let late = |c: &Car, turn: u32, way: [f32; 2]| net.seconds(turn, way, c.v, 1.2, c.care * 0.9);
        let early = |c: &Car, turn: u32, way: [f32; 2]| net.seconds(turn, way, c.v, 1.8, c.care * 1.05);
        let (mut met, mut soonest) = (false, 0.0f32);
        for h in self.holds.iter().filter(|h| h.car != id && net.clash(h.turn, ask.turn, bus || h.bus) && !net.past(h.turn, ask.turn, h.s)) {
            let Some((o, nose)) = self.nose(net, h) else {
                met = true;
                continue;
            };
            let (theirs, mine) = (net.shared(h.turn, ask.turn), net.shared(ask.turn, h.turn));
            let through = late(o, h.turn, [nose, theirs.1 + o.len()]);
            soonest = soonest.max(through);
            let can_stop = nose + 4.0 + o.v * o.v / (2.0 * BRAKE) < theirs.0;
            if can_stop && late(c, ask.turn, [-ask.line, mine.1 + long]) + SPARE < early(o, h.turn, [nose, theirs.0]) {
                trial.push(Order { first: id, by: ask.turn, then: h.car, on: h.turn, at: theirs.0 });
            } else if mine.0 > 2.0 && early(c, ask.turn, [-ask.line, mine.0]) > through + 0.5 * SPARE {
                trial.push(Order { first: h.car, by: h.turn, then: id, on: ask.turn, at: mine.0 });
            } else {
                met = true;
            }
        }
        // Who has waited longer is not to wait longer still.
        for d in self.denied.iter().filter(|d| net.clash(d.turn, ask.turn, bus || d.bus)) {
            let (theirs, mine) = (net.shared(d.turn, ask.turn), net.shared(ask.turn, d.turn));
            soonest = soonest.max(d.soonest + net.seconds(d.turn, [0.0, theirs.1 + d.long], 0.0, 1.2, 0.9));
            met |= late(c, ask.turn, [-ask.line, mine.1 + long]) + SPARE > d.soonest + net.seconds(d.turn, [0.0, theirs.0], 0.0, 1.8, 1.1);
        }
        met = met || self.goes_round(net, id, ask.turn, &trial);
        self.trial = trial;
        met.then_some(soonest)
    }

    /// Would somebody end up waiting for a car that waits for them, however many are in between? One waits for another who is
    /// to go first, or who is ahead on the same way in or out.
    fn goes_round(&mut self, net: &Net, id: u32, turn: u32, trial: &[Order]) -> bool {
        if !trial.iter().any(|o| o.first == id) {
            return false;
        }
        let mut chain = std::mem::take(&mut self.chain);
        chain.clear();
        chain.extend(trial.iter().filter(|o| o.then == id).map(|o| o.first));
        let lane = net.paths[turn as usize].from;
        chain.extend(self.holds.iter().filter(|h| h.car != id && net.paths[h.turn as usize].from == lane).map(|h| h.car));
        self.leads_back(net, chain, id, trial)
    }

    /// Does one of the cars in `chain` wait, however many are in between, for somebody who is to wait for `id`?
    fn leads_back(&mut self, net: &Net, mut chain: Vec<u32>, id: u32, trial: &[Order]) -> bool {
        let mut round = false;
        let mut k = 0;
        while k < chain.len() && !round {
            let who = chain[k];
            round = trial.iter().any(|o| o.first == id && o.then == who);
            let mut add = |car: u32| {
                if !chain.contains(&car) {
                    chain.push(car);
                }
            };
            self.orders.iter().filter(|o| o.then == who).for_each(|o| add(o.first));
            for mine in self.holds.iter().filter(|h| h.car == who) {
                let Some((me, nose)) = self.nose(net, mine) else { continue };
                let p = &net.paths[mine.turn as usize];
                for h in self.holds.iter().filter(|h| h.car != who) {
                    let q = &net.paths[h.turn as usize];
                    if (q.from != p.from && q.to != p.to) || q.junction != p.junction {
                        continue;
                    }
                    let Some((it, n)) = self.nose(net, h) else { continue };
                    // As in `drive`. On ways from one line it is the rear bumpers that count. Of two that come into one lane, who
                    // is ahead there hides the other, but whoever goes first by agreement does not wait for one who stands
                    // aside for them, only for one who stands where the two ways have become one.
                    let ahead = if q.from == p.from {
                        n - it.len() > nose - me.len()
                    } else {
                        let aside = |o: &Order| (o.first, o.by, o.then, o.on) == (who, mine.turn, h.car, h.turn) && !net.joined(h.turn, mine.turn, n.max(o.at));
                        q.len - n < p.len - nose && !self.orders.iter().chain(trial).any(aside)
                    };
                    if ahead {
                        add(h.car);
                    }
                }
            }
            k += 1;
        }
        self.chain = chain;
        round
    }

    /// Hands out crossings to whoever asked first.
    fn give_way(&mut self, net: &Net, blocks: &[Block]) {
        self.asks.clear();
        self.denied.clear();
        for i in 0..self.cars.len() {
            let c = &self.cars[i];
            if c.lost {
                continue;
            }
            let mut begin = 0.0;
            let mut found = None;
            for k in 0..c.n {
                if c.granted >> k & 1 == 0 {
                    found = Some((k, begin));
                    break;
                }
                begin += net.paths[c.route[k] as usize].len;
            }
            let Some((k, line)) = found else { continue };
            let (away, turn) = (line - c.front(), c.route[k]);
            if away > 12.0 + c.v * 1.4 + c.v * c.v / (2.0 * BRAKE) {
                continue;
            }
            // Some ways lead back into the street they came from. Nobody goes round again before they are through.
            if self.holds.iter().any(|h| (h.car, h.turn) == (c.id, turn)) {
                continue;
            }
            if !self.lit(net, turn, c.v, away) {
                // Whoever waits at a red keeps the place, or a small street would come after the big ones at every green.
                self.cars[i].asked = c.asked.min(self.clock);
                continue;
            }
            // Only the first in the lane may ask.
            let lane = net.paths[turn as usize].from;
            let mine = net.paths[lane as usize].len - away;
            let behind = self.seated(lane).any(|s| {
                s.car != i as u32
                    && s.front > mine
                    && s.front <= net.paths[lane as usize].len + 0.01
                    && !self.holds.iter().any(|h| h.car == self.cars[s.car as usize].id && net.paths[h.turn as usize].from == lane)
            });
            if behind {
                continue;
            }
            let c = &mut self.cars[i];
            if c.asked == f32::MAX {
                c.asked = self.clock;
            }
            // A small street lets a big one go first by a moment, never for good.
            let order = c.asked + 0.6 * net.paths[turn as usize].class as f32;
            self.asks.push(Ask { order, car: i as u32, at: k as u32, turn, line: away });
        }
        self.asks.sort_unstable_by(|a, b| a.order.total_cmp(&b.order).then(self.cars[a.car as usize].id.cmp(&self.cars[b.car as usize].id)));
        for q in 0..self.asks.len() {
            let ask = self.asks[q];
            let (id, long, bus) = {
                let c = &self.cars[ask.car as usize];
                (c.id, c.len(), c.kind == 3)
            };
            if let Some(soonest) = self.fit_in(net, ask) {
                self.denied.push(Refused { turn: ask.turn, bus, long, soonest });
                continue;
            }
            if !self.room(net, net.paths[ask.turn as usize].to, long) {
                self.cars[ask.car as usize].full = true;
                continue;
            }
            if ask.line < 15.0 && blocks.iter().any(|b| net.nearest(ask.turn, b.at).1 < b.r + 1.4 && (net.at(ask.turn, 0.0)[2] - b.z).abs() < 3.0) {
                continue;
            }
            self.holds.push(Hold { car: id, turn: ask.turn, bus, s: f32::MIN });
            self.orders.extend_from_slice(&self.trial);
            let c = &mut self.cars[ask.car as usize];
            c.granted |= 3 << ask.at;
            c.before = std::mem::replace(&mut c.asked, f32::MAX);
            c.waited = 0.0;
        }
    }

    /// How hard this car presses on, from everything ahead of it.
    fn drive(&self, net: &Net, i: usize, sight: Sight, blocks: &[Block]) -> (f32, f32) {
        let c = &self.cars[i];
        let (front, pull) = (c.front(), if c.kind == 3 { 1.1 } else { 1.7 });
        let (nose, at) = c.place(net, front);
        let mut want = net.limit(nose, at) * c.care;
        let mut hard = f32::MAX;
        let mut a = f32::MAX;
        let mut begin = 0.0;
        let mut led = false;
        for k in 0..c.n {
            let p = &net.paths[c.route[k] as usize];
            if begin > front {
                if begin - front > LOOK {
                    break;
                }
                let start = net.speed[p.start as usize] * c.care;
                want = want.min((start * start + 2.0 * BRAKE * (begin - front)).sqrt());
                if c.granted >> k & 1 == 0 {
                    let gap = begin - front;
                    a = a.min(follow(c.v, want, gap, 0.0, 0.7, pull));
                    hard = hard.min(gap - 0.05);
                    break;
                }
            }
            if !led {
                // Cars that left the same stop line count as ahead until they are clear of the crossing. But only who is ahead on
                // this very way hides whoever is further on.
                let own = [c.route[k]];
                let group = if p.way == Way::Turn { net.turns_from(p.from) } else { 0..0 };
                for path in own.iter().copied().chain(group.filter(|t| *t != own[0])) {
                    let mut lead: Option<(f32, f32)> = None;
                    for s in self.seated(path) {
                        let rear = begin + s.rear;
                        if s.car == i as u32 || rear < c.s || (rear == c.s && s.car > i as u32) {
                            continue;
                        }
                        let gap = rear - front;
                        if lead.is_none_or(|l| gap < l.0) {
                            lead = Some((gap, self.cars[s.car as usize].v));
                        }
                    }
                    if let Some((gap, v)) = lead {
                        a = a.min(follow(c.v, want, gap, v, GAP, pull));
                        hard = hard.min(gap - 0.3);
                        led |= path == own[0];
                    }
                }
            }
            if p.way == Way::Turn {
                let own = c.route[k];
                // Who comes from elsewhere into the same lane is ahead or behind as on that lane, once the two ways have become one.
                for h in self
                    .holds
                    .iter()
                    .filter(|h| h.car != c.id && h.s > -30.0 && net.paths[h.turn as usize].to == p.to && net.paths[h.turn as usize].from != p.from)
                {
                    let Some((o, nose)) = self.nose(net, h) else { continue };
                    let l = net.paths[h.turn as usize].len;
                    let gap = begin + p.len - front - (l - h.s);
                    if net.joined(h.turn, own, nose) && gap > -1.5 {
                        a = a.min(follow(c.v, want, gap.max(0.05), o.v, GAP, pull));
                        hard = hard.min((gap - 0.3).max(0.0));
                    }
                }
                for o in self.orders.iter().filter(|o| o.then == c.id && o.on == own) {
                    let gap = begin + o.at - front;
                    if gap > -1.0 {
                        a = a.min(follow(c.v, want, gap.max(0.05), 0.0, 0.7, pull));
                        hard = hard.min((gap - 0.05).max(0.0));
                    }
                }
            }
            begin += p.len;
        }
        let gap = c.begin(net, c.n) - front;
        if gap < LOOK && !c.leaving(net, sight) {
            a = a.min(follow(c.v, want, gap, 0.0, 0.7, pull));
            hard = hard.min(gap - 0.05);
        }
        let stop = 8.0 + c.v * 1.5 + c.v * c.v / (2.0 * BRAKE);
        let (here, f) = (flat(c.now.pos), facing(c.now.heading));
        for b in blocks {
            let to = sub(b.at, here);
            if dot(to, to) > (stop + c.len() + 6.0) * (stop + c.len() + 6.0) || dot(to, f) < 0.0 {
                continue;
            }
            // The player's car takes no turns at crossings, so look further ahead for it than for someone on foot.
            let looks = if b.r > 0.5 && len(b.vel) > 0.5 { 5 } else { 2 };
            for (ahead, extra) in [(0.0, 0.35), (0.7, 0.1), (1.4, 0.1), (2.1, 0.1), (2.8, 0.1)].into_iter().take(looks) {
                let q = add(b.at, mul(b.vel, ahead));
                let clear = c.wide() * 0.5 + b.r + extra;
                let mut s = front;
                while s < front + stop {
                    let p = c.at(net, s);
                    let off = sub(q, flat(p));
                    let d2 = dot(off, off);
                    if d2 < clear * clear && (b.z - p[2]).abs() < 3.0 {
                        let along = dot(b.vel, f).max(0.0);
                        let gap = s - front;
                        a = a.min(follow(c.v, want, gap, along, 1.6, pull));
                        if ahead == 0.0 {
                            hard = hard.min(gap - 0.2);
                        }
                        break;
                    }
                    s += ((d2.sqrt() - clear) * 0.9).max(0.4);
                }
            }
        }
        if a == f32::MAX {
            a = follow(c.v, want, 1e6, 0.0, GAP, pull);
        }
        (a, hard)
    }

    pub fn step(&mut self, net: &mut Net, city: &City, sight: Sight, blocks: &[Block], rng: &mut Rng, dt: f32) {
        self.clock += dt;
        if self.heads.len() != net.paths.len() {
            return;
        }
        self.sit(net);
        self.keep_orders(net);
        self.stop_at_lights(net);
        self.give_way(net, blocks);
        for i in 0..self.cars.len() {
            if self.cars[i].lost {
                self.cars[i].was = self.cars[i].now;
                continue;
            }
            let (a, hard) = self.drive(net, i, sight, blocks);
            let c = &mut self.cars[i];
            c.a = a;
            c.was = c.now;
            // `hard` is what must never be used up, whatever the model says.
            c.v = (c.v + a * dt).max(0.0).min((hard / dt).max(0.0));
            if c.v < 0.02 && a < 0.1 {
                c.v = 0.0;
            }
        }
        for c in self.cars.iter_mut().filter(|c| !c.lost) {
            let ds = c.v * dt;
            c.s += ds;
            c.spin = (c.spin + ds / SIZE[c.kind as usize][3]).rem_euclid(std::f32::consts::TAU);
            (c.still, c.waited) = if c.v < 0.1 { (c.still + dt, c.waited + dt) } else { (0.0, 0.0) };
            // Over some metres on the way, over some seconds where it stands: beside its lane it is in the way of others.
            // But never so fast that it moves half a metre a second more than it drives.
            let (off, on) = (flat(c.shift), mul(facing(c.now.heading - c.twist), ds));
            let (most, with) = (ds + 0.5 * dt, dot(on, off));
            let part = (with + (with * with + dot(off, off) * (most * most - ds * ds)).sqrt()) / dot(off, off).max(1e-9);
            let keep = (-ds / 7.0 - dt / 4.0).exp().max(1.0 - part);
            c.shift = c.shift.map(|x| x * keep);
            c.twist *= keep;
            while c.n > 1 && c.s >= net.paths[c.route[0] as usize].len {
                c.s -= net.paths[c.route[0] as usize].len;
                if net.paths[c.route[0] as usize].way == Way::Turn {
                    let (id, t) = (c.id, c.route[0]);
                    self.holds.retain(|h| h.car != id || h.turn != t);
                }
                c.route.copy_within(1.., 0);
                c.n -= 1;
                c.granted >>= 1;
            }
            // Wanted a street that stays full: take another way.
            if std::mem::take(&mut c.full)
                && c.waited > 6.0
                && let Some(k) = (1..c.n).find(|k| c.granted >> k & 1 == 0)
                && let Some(t) = Self::choose(net, c.kind, c.route[k - 1], c.route[k], rng)
            {
                c.route[k] = t;
                c.route[k + 1] = net.paths[t as usize].to;
                c.n = k + 2;
                c.waited = 0.0;
            }
            // Let in, but held back before the line: let others through.
            if c.waited > 3.0 {
                let front = c.front();
                let mut begin = 0.0;
                for k in 0..c.n {
                    let p = c.route[k];
                    if begin >= front && c.granted >> k & 1 == 1 && net.paths[p as usize].way == Way::Turn {
                        c.granted &= (1 << k) - 1;
                        c.waited = 0.0;
                        let id = c.id;
                        let tail = c.route;
                        let n = c.n;
                        self.holds.retain(|h| h.car != id || !tail[k..n].contains(&h.turn));
                        break;
                    }
                    begin += net.paths[p as usize].len;
                }
            }
            Self::extend(net, c, rng);
            c.settle(net);
        }
        self.come_and_go(net, city, sight, blocks, rng);
    }

    fn drop_car(&mut self, i: usize) -> Car {
        let c = self.cars.swap_remove(i);
        self.holds.retain(|h| h.car != c.id);
        c
    }

    fn come_and_go(&mut self, net: &mut Net, city: &City, sight: Sight, blocks: &[Block], rng: &mut Rng) {
        let mut i = 0;
        while i < self.cars.len() {
            let c = &self.cars[i];
            let d = sight.far(c.now.pos);
            // One that is lost knows only streets that are gone: nothing about its way can be asked.
            let ended = c.lost
                || (c.n == 1 && c.leaving(net, sight) && c.front() > net.paths[c.route[0] as usize].len - 1.0)
                || (c.still > 1.0 && c.n == 1 && net.turns_from(c.route[0]).all(|t| net.paths[t as usize].closed));
            let gone = c.lost || d > FAR || ((ended || c.still > 90.0) && (d > SEEN + 5.0 || sight.hidden(city, c.now.pos, c.len() * 0.5, 1.6)));
            if gone {
                self.drop_car(i);
            } else {
                i += 1;
            }
        }
        self.parked.retain(|p| {
            let d = sight.far(p.pose.pos);
            d < PARK_FAR + 30.0 && !(p.left && d > SEEN + 5.0)
        });
        if dist(self.near_at, flat(sight.at)) > 25.0 {
            self.near_at = flat(sight.at);
            net.prune(sight.at);
            self.near.clear();
            let (mut sum, mut metres) = (0.0, 0.0);
            for (i, p) in net.paths.iter().enumerate().filter(|(_, p)| p.way == Way::Lane && p.good) {
                let [w, s, e, n] = p.bounds;
                let d = [(w - self.near_at[0]).max(self.near_at[0] - e).max(0.0), (s - self.near_at[1]).max(self.near_at[1] - n).max(0.0)];
                if len(d) > FAR - 15.0 || p.len < 14.0 {
                    continue;
                }
                sum += p.len * [1.6, 1.5, 1.1, 0.5, 0.12][p.class.min(4) as usize];
                metres += p.len;
                self.near.push((i as u32, sum));
            }
            self.metres = metres;
        }
        // Cars the player has left behind count too, so there may be more of those standing than usual.
        let want = ((self.metres / 75.0) as usize).min(MOST_MOVING).min(MOST.saturating_sub(self.parked.len()));
        if self.fresh && self.metres > 0.0 {
            self.fresh = false;
            for _ in 0..want * 6 {
                self.arrive(net, city, sight, blocks, rng, want, true);
            }
            for reach in [60.0, 110.0, PARK_FAR] {
                for k in 0..net.slots.len() {
                    self.park(net, city, sight, k, reach, true);
                }
            }
        }
        for _ in 0..2 {
            self.arrive(net, city, sight, blocks, rng, want, false);
        }
        for _ in 0..8.min(net.slots.len()) {
            self.cursor = (self.cursor + 1) % net.slots.len();
            self.park(net, city, sight, self.cursor, PARK_FAR, false);
        }
    }

    fn park(&mut self, net: &Net, city: &City, sight: Sight, k: usize, reach: f32, first: bool) {
        if self.parked.len() >= MOST_PARKED {
            return;
        }
        let Some(slot) = net.slots.get(k) else { return };
        let d = sight.far(slot.pos);
        if d > reach || d < 6.0 {
            return;
        }
        let mut rng = Rng::new(slot.hash);
        let kind = kind(&mut rng).min(2);
        let p = Parked {
            pose: Pose { pos: slot.pos, heading: slot.heading, pitch: slot.pitch },
            kind,
            paint: paint(&mut rng, kind),
            spin: rng.range(0.0, 6.0),
            left: false,
        };
        let b = p.body();
        let taken = self
            .parked
            .iter()
            .map(Parked::body)
            .chain(self.cars.iter().map(Car::body))
            .any(|o| dist(o.0, b.0) < o.2 + b.2 + 0.6 && overlap((o.0, o.1, o.2 + 0.4, o.3), b) > 0.0);
        if !taken && (first || d > SEEN || sight.hidden(city, slot.pos, 2.6, 1.6)) {
            self.parked.push(p);
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn arrive(&mut self, net: &Net, city: &City, sight: Sight, blocks: &[Block], rng: &mut Rng, want: usize, first: bool) {
        let Some(total) = self.near.last().map(|l| l.1) else { return };
        if self.cars.len() >= want {
            return;
        }
        let x = rng.unit() * total;
        let lane = self.near[self.near.partition_point(|l| l.1 <= x).min(self.near.len() - 1)].0;
        let p = &net.paths[lane as usize];
        let kind = kind(rng);
        let long = SIZE[kind as usize][0];
        if (kind == 3 && !p.bus) || p.len < long + 6.0 {
            return;
        }
        let s = rng.range(1.0, p.len - long - 3.0);
        let pos = net.at(lane, s + long * 0.5);
        let d = sight.far(pos);
        if d > FAR - 12.0 || d < 25.0 {
            return;
        }
        // Room to stop at the line, and for those behind to notice.
        let v = (net.limit(lane, s + long) * 0.8).min((2.0 * 1.3 * (p.len - s - long)).sqrt());
        for o in self.cars.iter().filter(|c| !c.lost) {
            let mut begin = 0.0;
            for q in &o.route[..o.n] {
                if *q == lane {
                    let rear = o.s - begin;
                    let front = rear + o.len();
                    if rear < s + long + 4.0 + v * 2.0 + v * v * 0.25 && front > s - 4.0 - o.v * 2.0 - o.v * o.v * 0.25 {
                        return;
                    }
                }
                begin += net.paths[*q as usize].len;
            }
        }
        if !first && d < SEEN && !sight.hidden(city, pos, long * 0.5, if kind == 3 { 3.2 } else { 1.7 }) {
            return;
        }
        let paint = paint(rng, kind);
        let id = self.next_id;
        let mut c = Car {
            id,
            kind,
            paint,
            route: [NONE; ROUTE],
            n: 1,
            granted: 1,
            s,
            v,
            a: 0.0,
            shift: [0.0; 3],
            twist: 0.0,
            care: rng.range(0.82, 1.04),
            asked: f32::MAX,
            before: f32::MAX,
            still: 0.0,
            waited: 0.0,
            full: false,
            spin: 0.0,
            lost: false,
            was: Pose::default(),
            now: Pose::default(),
        };
        c.route[0] = lane;
        Self::extend(net, &mut c, rng);
        c.settle(net);
        c.was = c.now;
        let (at, h, hl, hw) = c.body();
        let grown = (at, h, hl + 1.0, hw + 0.2);
        let taken =
            self.cars.iter().map(Car::body).chain(self.parked.iter().map(Parked::body)).any(|o| dist(o.0, at) < o.2 + hl + 2.0 && overlap(o, grown) > 0.0);
        if taken || blocks.iter().any(|b| dist(b.at, at) < hl + 8.0) {
            return;
        }
        self.next_id += 1;
        self.cars.push(c);
    }

    /// The player leaves a car behind. If that is one too many, the car furthest off makes way.
    pub fn leave(&mut self, p: Parked) {
        let at = flat(p.pose.pos);
        while self.cars.len() + self.parked.len() >= MOST {
            let furthest = |all: &mut dyn Iterator<Item = P3>| all.map(|q| dist(flat(q), at)).enumerate().max_by(|a, b| a.1.total_cmp(&b.1));
            let car = furthest(&mut self.cars.iter().map(|c| c.now.pos));
            let still = furthest(&mut self.parked.iter().map(|p| p.pose.pos));
            match (car, still) {
                (Some(c), s) if s.is_none_or(|s| c.1 >= s.1) => drop(self.drop_car(c.0)),
                (_, Some(s)) => drop(self.parked.swap_remove(s.0)),
                _ => break,
            }
        }
        self.parked.push(p);
    }

    /// Takes away the nearest car that is parked or standing.
    pub fn take(&mut self, near: P3, reach: f32) -> Option<(Pose, u8, u32, f32)> {
        let away = |b: (P2, f32, f32, f32), z: f32| {
            let d = sub(flat(near), b.0);
            let f = facing(b.1);
            let out = [(dot(d, f).abs() - b.2).max(0.0), (dot(d, right(f)).abs() - b.3).max(0.0)];
            // Not one in a tunnel underneath or on a bridge overhead.
            if (z - near[2]).abs() < 2.5 { len(out) } else { f32::INFINITY }
        };
        let mut best: Option<(f32, bool, usize)> = None;
        for (i, p) in self.parked.iter().enumerate() {
            let d = away(p.body(), p.pose.pos[2]);
            if d <= reach && best.is_none_or(|b| d < b.0) {
                best = Some((d, true, i));
            }
        }
        for (i, c) in self.cars.iter().enumerate().filter(|(_, c)| c.v < 0.5 && c.kind != 3) {
            let d = away(c.body(), c.now.pos[2]);
            if d <= reach && best.is_none_or(|b| d < b.0) {
                best = Some((d, false, i));
            }
        }
        let (_, parked, i) = best?;
        if parked {
            let p = self.parked.swap_remove(i);
            Some((p.pose, p.kind, p.paint, p.spin))
        } else {
            let c = self.drop_car(i);
            Some((c.now, c.kind, c.paint, c.spin))
        }
    }

    /// May someone set out from `a` over the road to `b`, needing `need` seconds, having waited `waited`?
    /// Looks along the way each car is really going to take. With `held`, the signals keep back whoever has not been let in.
    pub fn may_cross(&self, net: &Net, a: P3, b: P2, need: f32, waited: f32, held: bool) -> bool {
        let (a, z) = (flat(a), a[2]);
        let over = sub(b, a);
        let l2 = dot(over, over).max(0.01);
        let near = |p: P2, w: f32| {
            let k = (dot(sub(p, a), over) / l2).clamp(0.0, 1.0);
            (dist(p, add(a, mul(over, k))) < w).then_some(k)
        };
        for c in self.cars.iter().filter(|c| !c.lost && dist(flat(c.now.pos), a) < 75.0) {
            let front = c.front();
            // The body itself, then the way ahead as far as it is let.
            let mut s = c.s;
            let mut begin = 0.0;
            let reach = front + 4.0 + c.v * (need + 3.0);
            for k in 0..c.n {
                let open = c.granted >> k & 1 == 1;
                // Someone who has stood at the line longer goes first.
                if !open && (held || !(c.v < 0.1 && c.still > waited + 3.0)) {
                    break;
                }
                let p = c.route[k];
                let end = begin + net.paths[p as usize].len;
                while s <= end && s < if open { reach } else { end } {
                    let at = net.at(p, s - begin);
                    if let Some(k) = near(flat(at), c.wide() * 0.5 + 0.6).filter(|_| (at[2] - z).abs() < 3.0) {
                        let t = (s - front).max(0.0) / c.v.max(1.5);
                        // After a long wait, trust drivers who have room to stop.
                        if t < if waited > 10.0 { c.v / 3.5 + 1.8 } else { need * k + 2.5 } {
                            return false;
                        }
                    }
                    s += 1.2;
                }
                if !open || s >= reach {
                    break;
                }
                begin = end;
            }
        }
        true
    }
}

#[cfg(test)]
#[path = "orders.rs"]
mod orders;
