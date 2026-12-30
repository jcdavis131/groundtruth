//! People on foot. They keep to the pavements and to the streets that are theirs alone, turn at corners, look before they cross, step round
//! each other and the player, and run from a car that comes at them.
//!
//! Written afresh; the walking graph and the rule that legs never outrun a held-back body follow
//! the same owner's crates/nantes-life/src/people.rs at commit 6d39514.

use crate::cars::{Block, Pose, SEEN, SIZE, Sight, Traffic};
use crate::math::*;
use crate::net::{AMBER, KERB, NONE, Net, PAVEMENT, ROUND, Way, in_street};
use uni_city::City;

pub const MOST: usize = 120;
/// How far the page swings a leg each way from the hip, radians: by `SWING * sin(phase * TAU)`.
const SWING: f32 = 0.52;
/// Ground covered in one whole stride, two steps, at any speed: four times how far a foot reaches (0.4969 is the sine of `SWING`).
pub const STRIDE: f32 = 4.0 * crate::model::HIP * 0.4969;
const FAR: f32 = 210.0;
const BODY: f32 = 0.27;
/// How much the city may look at to tell one of them which way is out of a wall, see `City::way_out`. They go a little of it at a time.
const LOOK: u32 = 45_000;
/// And for all of them together at one step, when a pile of small parts has come up round many. With nothing left they are still told the
/// shortest way out of a wall, as nearly everybody who walks into one.
const CROWD: u32 = 120_000;
/// How many of those who pass the mouth of a foot street turn into it.
const TURN_IN: f32 = 0.4;

/// Where on the pavements someone is heading: the end `at_b` of an edge, on its right (1) or left (-1).
#[derive(Clone, Copy, Debug, PartialEq)]
struct Corner {
    edge: u32,
    at_b: bool,
    side: f32,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Leg {
    /// Along a pavement, the way of travel being a to b (1) or b to a (-1).
    Along { edge: u32, side: f32, way: f32 },
    /// To a corner of another street, then along it or across it.
    Round { to: Corner, cross: bool },
    /// Waiting at the kerb.
    Wait { from: Corner },
    /// Over the road to the far kerb.
    Over { to: Corner },
    /// Along a street for people on foot, from its start to its end (1) or back (-1).
    Path { lane: u32, way: f32 },
}

#[derive(Clone, Debug)]
pub struct Person {
    pub id: u32,
    pub paint: u32,
    leg: Leg,
    s: f32,
    /// The mouth of a foot street last passed: its lane, and which end.
    mouth: Option<(u32, bool)>,
    /// Where on the width of the pavement, metres from the kerb.
    inset: f32,
    pub pace: f32,
    pub vel: P2,
    phase: f32,
    goal: P2,
    waited: f32,
    stuck: f32,
    /// On the carriageway without meaning to be.
    astray: bool,
    /// Touching a wall.
    walled: bool,
    /// Height of what they stand on.
    top: f32,
    fright: f32,
    run: P2,
    pub was: Pose,
    pub now: Pose,
    pub was_phase: f32,
}

impl Person {
    pub fn phase(&self) -> f32 {
        self.phase
    }
    pub fn at(&self) -> P2 {
        flat(self.now.pos)
    }
    pub fn in_road(&self) -> bool {
        matches!(self.leg, Leg::Over { .. }) || self.fright > 0.0 || self.astray
    }
    pub fn scared(&self) -> bool {
        self.fright > 0.0
    }
}

/// The player as the others see them.
#[derive(Clone, Copy, Debug)]
pub struct Other {
    pub at: P3,
    pub vel: P2,
    /// Which way the car they drive points, and its kind.
    pub car: Option<(P2, u8)>,
}
impl Other {
    fn body(&self) -> Option<(P2, f32, f32, f32)> {
        self.car.map(|(nose, kind)| (flat(self.at), heading(nose), SIZE[kind as usize][0] * 0.5, SIZE[kind as usize][1] * 0.5))
    }
    /// Will the car they drive be on the way from `a` to `b` within `need` seconds?
    fn comes(&self, a: P3, b: P2, need: f32) -> bool {
        if self.car.is_none() || len(self.vel) < 0.5 || (self.at[2] - a[2]).abs() > 3.0 {
            return false;
        }
        let over = sub(b, flat(a));
        let steps = (need * 5.0) as u32;
        (0..=steps).any(|i| {
            let p = add(flat(self.at), mul(self.vel, i as f32 * 0.2));
            let k = (dot(sub(p, flat(a)), over) / dot(over, over).max(0.01)).clamp(0.0, 1.0);
            dist(p, add(flat(a), mul(over, k))) < 1.8 + 0.1 * len(self.vel)
        })
    }
}

/// How much of the city they look at in a step to find ways out of walls, and whose turn it is when that is not enough for all.
#[derive(Clone, Debug, Default)]
pub struct Looks {
    /// In this step so far.
    pub done: u32,
    /// Who comes first in this step: those before them had their answers in the last one.
    first: usize,
    /// The first for whom too little was left in this step.
    short: Option<usize>,
}
impl Looks {
    fn begin(&mut self) {
        *self = Self { first: self.short.unwrap_or(0), ..Self::default() };
    }
    /// The `i`th of them asks, and is given what may be `left` to look at.
    fn with<T>(&mut self, i: usize, ask: impl FnOnce(&mut u32) -> T) -> T {
        let may = if i < self.first { 0 } else { LOOK.min(CROWD - self.done) };
        let mut left = may;
        let answer = ask(&mut left);
        self.done += may - left;
        if i >= self.first && may < LOOK && left == 0 {
            self.short.get_or_insert(i);
        }
        answer
    }
}

#[derive(Clone, Debug, Default)]
pub struct People {
    pub list: Vec<Person>,
    push: Vec<P2>,
    part: Vec<P2>,
    near: Vec<(u32, f32)>,
    near_at: P2,
    metres: f32,
    next_id: u32,
    tick: u32,
    pub fresh: bool,
    pub looks: Looks,
}

/// The phase to draw for one that grows evenly with the ground walked. The page's swing is a sine, under which a planted
/// foot would slide; this makes the foot pass back beneath the body exactly as fast as the body moves on.
pub fn gait(phase: f32) -> f32 {
    use std::f32::consts::TAU;
    let quarter = phase.rem_euclid(1.0) * 4.0;
    let reach = if quarter < 1.0 {
        quarter
    } else if quarter < 3.0 {
        2.0 - quarter
    } else {
        quarter - 4.0
    };
    let turn = ((reach * SWING.sin()).asin() / SWING).clamp(-1.0, 1.0).asin() / TAU;
    (if (1.0..3.0).contains(&quarter) { 0.5 - turn } else { turn }).rem_euclid(1.0)
}

fn spot(net: &Net, c: Corner, inset: f32) -> P2 {
    net.beside(c.edge, net.corner(c.edge, c.at_b), c.side, inset)
}
fn open(net: &Net, edge: u32, side: f32) -> bool {
    net.edges[edge as usize].walk[usize::from(side < 0.0)]
}

/// The same corner of a crossing as part of the street beside. With it how many streets meet there, and which way the two leave.
fn round(net: &Net, at: Corner) -> Option<(Corner, usize, [f32; 2])> {
    let e = &net.edges[at.edge as usize];
    let ends = &net.junctions[if at.at_b { e.b } else { e.a } as usize].ends;
    let (n, k) = (ends.len(), ends.iter().position(|x| x.edge == at.edge && x.at_b == at.at_b)?);
    // Looking out along the street, is one on its right?
    let outward = at.side * if at.at_b { -1.0 } else { 1.0 };
    let next = &ends[if outward > 0.0 { (k + 1) % n } else { (k + n - 1) % n }];
    // The same corner seen from the neighbour's side is on the other hand.
    Some((Corner { edge: next.edge, at_b: next.at_b, side: -outward * if next.at_b { -1.0 } else { 1.0 } }, n, [ends[k].heading, next.heading]))
}
/// Does somebody who has come over a road find a pavement here, straight away or over the next one?
fn leads(net: &Net, at: Corner, over: bool) -> bool {
    open(net, at.edge, at.side)
        || round(net, at).filter(|(_, n, _)| *n > 1).is_some_and(|(c, n, _)| {
            let e = &net.edges[c.edge as usize];
            open(net, c.edge, c.side)
                || over && n > 2 && e.class != 0 && e.cross[c.at_b as usize] && !e.tunnel && leads(net, Corner { side: -c.side, ..c }, false)
        })
}

impl People {
    pub fn new() -> Self {
        People { near_at: [f32::MAX; 2], fresh: true, ..Default::default() }
    }

    /// Finds everyone a pavement again after the streets changed. Nobody moves.
    pub fn rebuilt(&mut self, net: &Net) {
        self.near_at = [f32::MAX; 2];
        for p in &mut self.list {
            let q = p.at();
            let mut best: Option<(f32, Leg, f32)> = None;
            for (i, e) in net.edges.iter().enumerate().filter(|(_, e)| !e.inner && (e.walk[0] || e.walk[1])) {
                let b = &net.paths[e.centre as usize].bounds;
                let m = e.half + 14.0;
                if q[0] < b[0] - m || q[0] > b[2] + m || q[1] < b[1] - m || q[1] > b[3] + m {
                    continue;
                }
                let i = i as u32;
                let (s, _) = net.nearest(e.centre, q);
                let s = s.clamp(net.corner(i, false), net.corner(i, true));
                for side in [1.0, -1.0] {
                    let off = dist(q, net.beside(i, s, side, p.inset));
                    if open(net, i, side) && best.is_none_or(|b| off < b.0) {
                        let way = if dot(facing(p.now.heading), net.along(e.centre, s)) >= 0.0 { 1.0 } else { -1.0 };
                        best = Some((off, Leg::Along { edge: i, side, way }, s));
                    }
                }
            }
            for (i, l) in net.foot.lanes.iter().enumerate().filter(|(_, l)| l.open) {
                let b = &net.paths[l.path as usize].bounds;
                if q[0] < b[0] - 14.0 || q[0] > b[2] + 14.0 || q[1] < b[1] - 14.0 || q[1] > b[3] + 14.0 {
                    continue;
                }
                let s = net.nearest(l.path, q).0.clamp(l.end(net, false), l.end(net, true));
                let way = if dot(facing(p.now.heading), net.along(l.path, s)) >= 0.0 { 1.0 } else { -1.0 };
                let off = dist(q, net.on_foot(i as u32, s, way, p.inset));
                if best.is_none_or(|b| off < b.0) {
                    best = Some((off, Leg::Path { lane: i as u32, way }, s));
                }
            }
            p.mouth = None;
            p.astray = p.in_road();
            if let Some((_, leg, s)) = best {
                p.leg = leg;
                p.s = s;
            } else {
                p.leg = Leg::Along { edge: NONE, side: 1.0, way: 1.0 };
            }
        }
    }

    /// At a corner: where next? `crossed` after coming over a road.
    fn choose(net: &Net, at: Corner, crossed: bool, rng: &mut Rng) -> Leg {
        let back = Leg::Along { edge: at.edge, side: at.side, way: if at.at_b { -1.0 } else { 1.0 } };
        let Some((there, n, [mine, next])) = round(net, at) else { return back };
        let came = heading(mul(facing(mine), -1.0));
        let (e, f) = (&net.edges[at.edge as usize], &net.edges[there.edge as usize]);
        let mut picks = [(0.0f32, Leg::Wait { from: at }); 4];
        if n > 1 {
            let ahead = 1.0 + 1.5 * turn(came, next).cos().max(-0.5);
            if open(net, there.edge, there.side) {
                picks[0] = (if crossed { 1.4 } else { ahead }, Leg::Round { to: there, cross: false });
            }
            let beyond = leads(net, Corner { side: -there.side, ..there }, true);
            if beyond && n > 2 && f.class != 0 && f.cross[there.at_b as usize] && !f.tunnel {
                picks[1] = (if f.class == 4 { 2.0 } else { 0.9 }, Leg::Round { to: there, cross: true });
            }
        }
        let over = leads(net, Corner { side: -at.side, ..at }, true);
        if over && !crossed && e.class != 0 && e.cross[at.at_b as usize] && (n > 2 || n == 1) {
            picks[2] = (if n == 1 { 0.6 } else { 0.35 }, Leg::Wait { from: at });
        }
        if crossed && open(net, at.edge, at.side) {
            picks[3] = (1.0, back);
        }
        let total: f32 = picks.iter().map(|p| p.0).sum();
        if total <= 0.0 {
            return back;
        }
        let mut x = rng.unit() * total;
        for (w, leg) in picks {
            x -= w;
            if w > 0.0 && x < 0.0 {
                return leg;
            }
        }
        back
    }

    fn enter(p: &mut Person, net: &Net, leg: Leg) {
        p.leg = leg;
        p.waited = 0.0;
        p.mouth = None;
        if let Leg::Along { edge, way, .. } = leg {
            p.s = net.corner(edge, way < 0.0);
        } else if let Leg::Path { lane, way } = leg {
            p.s = net.foot.lanes[lane as usize].end(net, way < 0.0);
        }
    }

    /// At the end of a foot street: onto the pavement there, along another that meets it, or back.
    fn leave(p: &mut Person, net: &Net, lane: u32, at_b: bool, rng: &mut Rng) {
        let l = &net.foot.lanes[lane as usize];
        if let Some(m) = l.mouth[usize::from(at_b)] {
            let way = if rng.unit() < 0.5 { 1.0 } else { -1.0 };
            Self::enter(p, net, Leg::Along { edge: m.edge, side: m.side, way });
            (p.s, p.mouth) = (m.s, Some((lane, at_b)));
            return;
        }
        let back = Leg::Path { lane, way: if at_b { -1.0 } else { 1.0 } };
        if l.trim[usize::from(at_b)] > 0.0 {
            return Self::enter(p, net, back);
        }
        let out = |lane: u32, at_b: bool| {
            let l = &net.foot.lanes[lane as usize];
            mul(net.along(l.path, l.end(net, at_b)), if at_b { -1.0 } else { 1.0 })
        };
        let came = out(lane, at_b);
        let on = |&&(k, b): &&(u32, bool)| {
            let o = &net.foot.lanes[k as usize];
            (k, b) != (lane, at_b) && o.open && o.trim[usize::from(b)] == 0.0
        };
        let weight = |&(k, b): &(u32, bool)| 1.0 + 1.5 * (-dot(came, out(k, b))).max(-0.5);
        let ways = &net.foot.nodes[l.nodes[usize::from(at_b)] as usize];
        let total: f32 = ways.iter().filter(on).map(weight).sum();
        let mut x = rng.unit() * total;
        let mut next = back;
        for w in ways.iter().filter(on) {
            next = Leg::Path { lane: w.0, way: if w.1 { -1.0 } else { 1.0 } };
            x -= weight(w);
            if x < 0.0 {
                break;
            }
        }
        Self::enter(p, net, next);
    }

    /// Passing the mouth of a foot street on the way from `was` to where they are now: some turn into it.
    fn turn_in(p: &mut Person, net: &Net, edge: u32, side: f32, was: f32, rng: &mut Rng) -> bool {
        let Some(mouths) = net.foot.mouths.get(&edge) else { return false };
        for (m, lane, at_b) in mouths {
            let passed = (m.s - was) * (m.s - p.s) <= 0.0 && was != p.s;
            if m.side != side || !passed || p.mouth == Some((*lane, *at_b)) {
                continue;
            }
            p.mouth = Some((*lane, *at_b));
            if rng.unit() < TURN_IN {
                Self::enter(p, net, Leg::Path { lane: *lane, way: if *at_b { -1.0 } else { 1.0 } });
                return true;
            }
        }
        false
    }

    /// Follows the way, and says where to aim and how fast.
    fn think(p: &mut Person, net: &Net, traffic: &Traffic, other: &Other, rng: &mut Rng, look: bool, dt: f32) -> (P2, f32) {
        let q = p.at();
        for _ in 0..3 {
            match p.leg {
                Leg::Along { edge, side, way } => {
                    let Some(e) = net.edges.get(edge as usize) else { return (q, 0.0) };
                    let d = net.along(e.centre, p.s);
                    let l = net.paths[e.centre as usize].len;
                    let was = p.s;
                    p.s = (p.s + dot(sub(q, flat(net.at(e.centre, p.s))), d)).clamp(0.0, l);
                    if Self::turn_in(p, net, edge, side, was, rng) {
                        continue;
                    }
                    let end = net.corner(edge, way > 0.0);
                    if (end - p.s) * way < 0.4 {
                        let next = Self::choose(net, Corner { edge, at_b: way > 0.0, side }, false, rng);
                        Self::enter(p, net, next);
                        continue;
                    }
                    let to = if way > 0.0 { (p.s + 2.2).min(end) } else { (p.s - 2.2).max(end) };
                    return (net.beside(edge, to, side, p.inset), p.pace);
                }
                Leg::Round { to, cross } => {
                    let g = spot(net, to, if cross { KERB } else { p.inset });
                    if dist(q, g) < 0.6 {
                        let next =
                            if cross { Leg::Wait { from: to } } else { Leg::Along { edge: to.edge, side: to.side, way: if to.at_b { -1.0 } else { 1.0 } } };
                        Self::enter(p, net, next);
                        continue;
                    }
                    return (g, p.pace);
                }
                Leg::Wait { from } => {
                    let g = spot(net, from, KERB);
                    if dist(q, g) > 0.9 {
                        return (g, p.pace);
                    }
                    p.waited += dt;
                    let e = &net.edges[from.edge as usize];
                    let far = Corner { side: -from.side, ..from };
                    let need = (2.0 * e.half + 1.0) / p.pace;
                    let to = spot(net, far, KERB);
                    // With the signals: once the traffic has red, and for as long as that leaves time.
                    let light = net.phase_at(from.edge, from.at_b, traffic.time);
                    let walk = light.is_none_or(|t| t >= AMBER && ROUND - t > (need + 1.0).min(24.0));
                    if p.waited > 0.5
                        && look
                        && walk
                        && !other.comes(p.now.pos, to, need + 1.5)
                        && traffic.may_cross(net, p.now.pos, to, need, p.waited, light.is_some())
                    {
                        p.leg = Leg::Over { to: far };
                        p.waited = 0.0;
                        continue;
                    }
                    return (q, 0.0);
                }
                Leg::Path { lane, way } => {
                    let Some(l) = net.foot.lanes.get(lane as usize) else { return (q, 0.0) };
                    let (from, to) = (l.end(net, false), l.end(net, true));
                    let d = net.along(l.path, p.s);
                    p.s = (p.s + dot(sub(q, flat(net.at(l.path, p.s))), d)).clamp(from, to);
                    let end = if way > 0.0 { to } else { from };
                    if (end - p.s) * way < 0.4 {
                        Self::leave(p, net, lane, way > 0.0, rng);
                        continue;
                    }
                    let to = if way > 0.0 { (p.s + 1.8).min(end) } else { (p.s - 1.8).max(end) };
                    return (net.on_foot(lane, to, way, p.inset), p.pace);
                }
                Leg::Over { to } => {
                    let g = spot(net, to, KERB);
                    if dist(q, g) < 0.6 {
                        let next = Self::choose(net, to, true, rng);
                        Self::enter(p, net, next);
                        continue;
                    }
                    return (g, p.pace * 1.12);
                }
            }
        }
        (q, 0.0)
    }

    pub fn step(&mut self, net: &Net, city: &City, traffic: &Traffic, other: Other, rng: &mut Rng, dt: f32) {
        self.tick = self.tick.wrapping_add(1);
        self.looks.begin();
        let n = self.list.len();
        self.push.clear();
        self.push.resize(n, [0.0; 2]);
        self.part.clear();
        self.part.resize(n, [0.0; 2]);
        // Pass on the right: whoever would meet leans aside early, whoever touches is parted.
        for i in 0..n {
            for k in 0..i {
                let (a, b) = (&self.list[i], &self.list[k]);
                let d = [b.now.pos[0] - a.now.pos[0], b.now.pos[1] - a.now.pos[1]];
                if d[0].abs() > 3.5 || d[1].abs() > 3.5 {
                    continue;
                }
                let l = len(d);
                let u = if l > 1e-3 { mul(d, 1.0 / l) } else { facing(i as f32) };
                let mut force = [0.0; 2];
                if l < 4.0 * BODY {
                    force = mul(u, -(4.0 * BODY - l) * 2.2);
                }
                if l < 0.52 {
                    let d = mul(u, (0.52 - l) * 0.2);
                    self.part[i] = sub(self.part[i], d);
                    self.part[k] = add(self.part[k], d);
                }
                let closing = dot(sub(a.vel, b.vel), u);
                if closing > 0.3 && l < 3.5 {
                    let miss = cross(u, sub(a.vel, b.vel)) / closing * l;
                    if miss.abs() < 2.6 * BODY {
                        // Seen from a, step to its right unless it is already passing on the left.
                        let hand = if miss < -0.12 { -1.0 } else { 1.0 };
                        force = add(force, mul(right(u), hand * 0.9 * (1.0 - l / 3.6)));
                    }
                }
                self.push[i] = add(self.push[i], force);
                self.push[k] = sub(self.push[k], force);
            }
        }
        let v = len(other.vel);
        for i in 0..n {
            let mut p = std::mem::replace(&mut self.list[i], Person { paint: 0, ..blank() });
            p.was = p.now;
            p.was_phase = p.phase;
            let q = p.at();
            let look = (self.tick + p.id).is_multiple_of(5);
            let (goal, speed) = Self::think(&mut p, net, traffic, &other, rng, look, dt);
            p.goal = goal;
            let to = sub(goal, q);
            let l = len(to);
            let mut want = if l > 0.05 { mul(to, speed * (l * 2.0).min(1.0) / l) } else { [0.0; 2] };
            let mut lean = self.push[i];
            let from = sub(q, flat(other.at));
            let gap = len(from);
            if (other.at[2] - p.now.pos[2]).abs() < 2.5 {
                if other.car.is_some() {
                    let d = unit(other.vel);
                    let (ahead, aside) = (dot(from, d), dot(from, right(d)));
                    if v > 4.0 && ahead > -2.0 && ahead < 6.0 + v * 1.6 && aside.abs() < 4.5 {
                        p.fright = 1.6;
                        let hand = if aside.abs() > 0.3 {
                            aside.signum()
                        } else if i % 2 == 0 {
                            1.0
                        } else {
                            -1.0
                        };
                        p.run = unit(add(mul(right(d), hand), mul(d, 0.35)));
                    }
                } else if gap < 3.6 && gap > 1e-3 {
                    // Make way: to the side the player is not heading for, away from the road.
                    let u = mul(from, 1.0 / gap);
                    let toward = dot(sub(other.vel, p.vel), u);
                    if toward > 0.2 || gap < 0.9 {
                        let f = if v > 0.3 { unit(other.vel) } else { unit(mul(p.vel, -1.0)) };
                        let mut hand = if cross(f, from) > 0.0 { -1.0 } else { 1.0 };
                        if let Leg::Along { edge, side, .. } = p.leg
                            && let Some(e) = net.edges.get(edge as usize)
                            && cross(f, from).abs() < 0.35 * gap
                        {
                            let inland = mul(right(net.along(e.centre, p.s)), side);
                            hand = if dot(right(f), inland) > 0.0 { 1.0 } else { -1.0 };
                        }
                        lean = add(lean, mul(right(f), hand * (2.4 * (1.0 - gap / 3.8)).min(1.3)));
                    }
                    if gap < 0.8 {
                        lean = add(lean, mul(u, (0.8 - gap) * 4.0));
                    }
                }
            }
            if p.fright > 0.0 {
                p.fright -= dt;
                want = mul(p.run, 4.4);
                lean = mul(lean, 0.3);
            }
            let l = len(lean);
            if l > 1.3 {
                lean = mul(lean, 1.3 / l);
            }
            want = add(want, lean);
            let most = if p.fright > 0.0 { 4.6 } else { (speed * 1.15).max(0.9) };
            let l = len(want);
            if l > most {
                want = mul(want, most / l);
            }
            let give = (dt * if p.fright > 0.0 { 9.0 } else { 5.0 }).min(1.0);
            p.vel = add(p.vel, mul(sub(want, p.vel), give));
            if len(p.vel) < 0.04 {
                p.vel = [0.0; 2];
            }
            let mut shove = self.part[i];
            if other.car.is_none() && gap < 0.55 && gap > 1e-3 && (other.at[2] - p.now.pos[2]).abs() < 2.0 {
                shove = add(shove, mul(from, (0.55 - gap) * 0.4 / gap));
            }
            let l = len(shove);
            let shove = if l > 0.05 { mul(shove, 0.05 / l) } else { shove };
            let mut to = add(add(q, mul(p.vel, dt)), shove);
            // The kerb holds anyone who is not crossing or running for it.
            if p.fright <= 0.0
                && let Leg::Along { edge, side, .. } = p.leg
                && let Some(e) = net.edges.get(edge as usize)
            {
                let out = mul(right(net.along(e.centre, p.s)), side);
                let off = dot(sub(to, flat(net.at(e.centre, p.s))), out) - e.half;
                if (-1.5..0.25).contains(&off) {
                    to = add(to, mul(out, (0.25 - off).min(2.0 * dt)));
                } else if off > PAVEMENT - 0.2 {
                    to = sub(to, mul(out, (off - PAVEMENT + 0.2).min(0.6 * dt)));
                }
            }
            // A foot street holds them by its edges.
            if p.fright <= 0.0
                && let Leg::Path { lane, .. } = p.leg
                && let Some(l) = net.foot.lanes.get(lane as usize)
            {
                let out = right(net.along(l.path, p.s));
                let off = dot(sub(to, flat(net.at(l.path, p.s))), out);
                let over = off.abs() - (l.half - 0.2).max(0.2);
                if over > 0.0 {
                    to = sub(to, mul(out, off.signum() * over.min(1.2 * dt)));
                }
            }
            // Round cars rather than through them.
            let cars = traffic.cars.iter().map(|c| (c.body(), c.now.pos[2])).chain(traffic.parked.iter().map(|c| (c.body(), c.pose.pos[2])));
            for (b, z) in cars.chain(other.body().map(|b| (b, other.at[2]))) {
                let d = sub(to, b.0);
                if (z - p.now.pos[2]).abs() > 2.5 || d[0].abs() > 7.0 || d[1].abs() > 7.0 {
                    continue;
                }
                let f = facing(b.1);
                let (x, y) = (dot(d, right(f)), dot(d, f));
                let (ox, oy) = (b.3 + BODY - x.abs(), b.2 + BODY - y.abs());
                if ox > 0.0 && oy > 0.0 {
                    let step = 3.0 * dt;
                    if ox < oy {
                        let slide = dot(sub(goal, to), f).signum();
                        to = add(to, add(mul(right(f), x.signum() * ox.min(step)), mul(f, slide * 0.7 * dt)));
                    } else {
                        let slide = dot(sub(goal, to), right(f)).signum();
                        to = add(to, add(mul(f, y.signum() * oy.min(step)), mul(right(f), slide * 0.7 * dt)));
                    }
                }
            }
            if (self.tick + p.id).is_multiple_of(4) || p.fright > 0.0 || p.stuck > 0.2 || p.walled {
                let free = self.looks.with(i, |left| city.way_out(to[0], to[1], p.now.pos[2], BODY, true, None, left));
                let d = sub(free, to);
                let l = len(d);
                p.walled = l > 1e-3;
                if l.is_finite() {
                    to = add(to, if l > 0.06 { mul(d, 0.06 / l) } else { d });
                }
            }
            let went = sub(to, q);
            let l = len(went);
            let most = if p.fright > 0.0 { 0.2 } else { 0.1 };
            if l > most {
                to = add(q, mul(went, most / l));
            }
            // Nobody runs into the water, whatever they run from.
            if city.in_water(to[0], to[1], p.now.pos[2]) && !city.in_water(q[0], q[1], p.now.pos[2]) {
                to = q;
            }
            let went = sub(to, q);
            let real = mul(went, 1.0 / dt);
            // Held back is held back: legs must not run ahead of the body.
            p.vel = add(p.vel, mul(sub(real, p.vel), 0.5));
            let going = len(real);
            let wanted = speed > 0.1 && p.fright <= 0.0;
            p.stuck = if wanted && dot(real, unit(sub(goal, q))) < 0.25 * speed { p.stuck + dt } else { (p.stuck - dt).max(0.0) };
            if p.stuck > 2.5 {
                p.stuck = 0.0;
                p.inset = rng.range(0.4, PAVEMENT - 0.5);
                if let Leg::Along { edge, side, way } = p.leg {
                    if rng.unit() < 0.6 {
                        p.leg = Leg::Along { edge, side, way: -way };
                    }
                } else if let Leg::Path { lane, way } = p.leg {
                    if rng.unit() < 0.6 {
                        p.leg = Leg::Path { lane, way: -way };
                    }
                } else if let Leg::Over { to } = p.leg {
                    // Cannot get there: back to the kerb it came from.
                    p.leg = Leg::Over { to: Corner { side: -to.side, ..to } };
                } else if let Leg::Round { to, .. } = p.leg {
                    p.leg = Leg::Round { to, cross: false };
                    if !open(net, to.edge, to.side) {
                        p.leg = Self::back(net, p.now.pos, p.leg);
                    }
                }
            }
            if going > 0.25 {
                let t = turn(p.now.heading, heading(real));
                p.now.heading += t.clamp(-7.0 * dt, 7.0 * dt);
            }
            if going > 0.12 {
                p.phase = (p.phase + going * dt / STRIDE).rem_euclid(1.0);
            } else {
                // Feet together.
                let rest = (p.phase * 2.0).round() * 0.5;
                p.phase += (rest - p.phase).clamp(-0.6 * dt, 0.6 * dt);
            }
            // What is underfoot changes slowly, except at a kerb.
            let round = matches!(p.leg, Leg::Round { .. });
            if round || (self.tick + p.id).is_multiple_of(4) {
                let top = city.surface(to[0], to[1], p.now.pos[2]).unwrap_or(p.top);
                if round && p.now.pos[2] - top > 1.0 {
                    // The corner is cut over the edge of a bridge: stay up here.
                    to = q;
                    p.leg = Self::back(net, p.now.pos, p.leg);
                } else {
                    p.top = top;
                }
                // Whoever stands waiting at a kerb is not in the way.
                p.astray = false;
                if !matches!(p.leg, Leg::Over { .. }) && p.waited == 0.0 {
                    p.astray = in_street(city, to, p.now.pos[2]);
                }
            }
            let z = p.top;
            let z = p.now.pos[2] + (z - p.now.pos[2]).clamp(-1.2 * dt - 0.2 * going * dt, 1.2 * dt + going * dt);
            p.now.pos = [to[0], to[1], z];
            self.list[i] = p;
        }
        self.come_and_go(net, city, traffic, Sight { at: other.at }, rng);
    }

    /// Gives up on a corner that cannot be reached.
    fn back(net: &Net, at: P3, leg: Leg) -> Leg {
        let q = flat(at);
        let mut best = (f32::MAX, leg);
        for (i, e) in net.edges.iter().enumerate().filter(|(_, e)| !e.inner) {
            for (k, side) in [(0, 1.0), (1, -1.0)] {
                if e.walk[k] {
                    let s = net.nearest(e.centre, q).0;
                    let d = dist(q, net.beside(i as u32, s, side, 1.0));
                    if d < best.0 && (net.at(e.centre, s)[2] - at[2]).abs() < 2.0 {
                        best = (d, Leg::Along { edge: i as u32, side, way: 1.0 });
                    }
                }
            }
        }
        best.1
    }

    fn come_and_go(&mut self, net: &Net, city: &City, traffic: &Traffic, sight: Sight, rng: &mut Rng) {
        self.list.retain(|p| {
            let d = sight.far(p.now.pos);
            d < FAR + 15.0 && !(matches!(p.leg, Leg::Along { edge: NONE, .. }) && d > SEEN + 5.0)
        });
        if dist(self.near_at, flat(sight.at)) > 20.0 {
            self.near_at = flat(sight.at);
            self.near.clear();
            let mut sum = 0.0;
            for (i, e) in net.edges.iter().enumerate().filter(|(_, e)| !e.inner && (e.walk[0] || e.walk[1])) {
                let p = &net.paths[e.centre as usize];
                let [w, s, a, n] = p.bounds;
                let d = [(w - self.near_at[0]).max(self.near_at[0] - a).max(0.0), (s - self.near_at[1]).max(self.near_at[1] - n).max(0.0)];
                if len(d) < FAR && p.way == Way::Centre {
                    sum += p.len * f32::from(u8::from(e.walk[0]) + u8::from(e.walk[1])) * if e.class == 3 { 0.7 } else { 1.0 };
                    self.near.push((i as u32, sum));
                }
            }
            // After all pavements, which are drawn as ever where there are no such streets.
            for (i, l) in net.foot.lanes.iter().enumerate().filter(|(_, l)| l.open) {
                let p = &net.paths[l.path as usize];
                let [w, s, a, n] = p.bounds;
                let d = [(w - self.near_at[0]).max(self.near_at[0] - a).max(0.0), (s - self.near_at[1]).max(self.near_at[1] - n).max(0.0)];
                if len(d) < FAR {
                    sum += p.len * if l.half > 2.0 { 2.0 } else { 0.8 };
                    self.near.push(((net.edges.len() + i) as u32, sum));
                }
            }
            self.metres = sum;
        }
        let want = ((self.metres / 28.0) as usize).min(MOST);
        if self.fresh && self.metres > 0.0 {
            self.fresh = false;
            for _ in 0..want * 5 {
                self.arrive(net, city, traffic, sight, rng, want, true);
            }
        }
        for _ in 0..2 {
            self.arrive(net, city, traffic, sight, rng, want, false);
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn arrive(&mut self, net: &Net, city: &City, traffic: &Traffic, sight: Sight, rng: &mut Rng, want: usize, first: bool) {
        if self.list.len() >= want || self.near.is_empty() {
            return;
        }
        let x = rng.unit() * self.metres;
        let edge = self.near[self.near.partition_point(|l| l.1 <= x).min(self.near.len() - 1)].0;
        let lane = (edge as usize).checked_sub(net.edges.len());
        let (centre, side, a, b) = if let Some(lane) = lane {
            let l = &net.foot.lanes[lane];
            (l.path, 1.0, l.end(net, false), l.end(net, true))
        } else {
            let e = &net.edges[edge as usize];
            let side = if e.walk[0] && (!e.walk[1] || rng.unit() < 0.5) { 1.0 } else { -1.0 };
            (e.centre, side, net.corner(edge, false), net.corner(edge, true))
        };
        let (s, inset) = (rng.range(a, b.max(a + 0.1)), rng.range(0.5, PAVEMENT - 0.4));
        let way = if rng.unit() < 0.5 { 1.0 } else { -1.0 };
        let at = if let Some(lane) = lane { net.on_foot(lane as u32, s, way, inset) } else { net.beside(edge, s, side, inset) };
        // From the street's own height, so that a pavement on a bridge is found up there.
        let Some(top) = city.surface(at[0], at[1], net.at(centre, s)[2]) else { return };
        let pos = [at[0], at[1], top];
        let d = sight.far(pos);
        if d > FAR || d < if first { 7.0 } else { 15.0 } {
            return;
        }
        if !city.room_near(at[0], at[1], pos[2], BODY, 0.05) || city.inside_building(at[0], at[1]).is_some() || self.list.iter().any(|p| dist(p.at(), at) < 1.2)
        {
            return;
        }
        if traffic.cars.iter().map(|c| c.body()).chain(traffic.parked.iter().map(|c| c.body())).any(|b| overlap(b, (at, 0.0, 0.5, 0.5)) > 0.0) {
            return;
        }
        if !first && d < SEEN && !sight.hidden(city, pos, 0.5, 1.7) {
            return;
        }
        const CLOTHES: [[u8; 3]; 14] = [
            [42, 58, 92],
            [198, 196, 188],
            [112, 36, 42],
            [58, 66, 62],
            [226, 222, 212],
            [88, 112, 134],
            [168, 118, 62],
            [36, 38, 44],
            [132, 146, 118],
            [180, 84, 66],
            [96, 76, 110],
            [208, 178, 96],
            [70, 118, 122],
            [150, 152, 158],
        ];
        let [r, gr, b] = CLOTHES[rng.below(CLOTHES.len())];
        let f = mul(net.along(centre, s), way);
        let pace = (1.34 + 0.13 * (rng.unit() + rng.unit() + rng.unit() - 1.5) * 1.6).clamp(1.1, 1.6);
        let now = Pose { pos, heading: heading(f), pitch: 0.0 };
        let phase = rng.unit();
        self.list.push(Person {
            id: self.next_id,
            paint: u32::from_le_bytes([r, gr, b, 255]),
            leg: if let Some(lane) = lane { Leg::Path { lane: lane as u32, way } } else { Leg::Along { edge, side, way } },
            s,
            inset,
            pace,
            vel: mul(f, pace),
            phase,
            top,
            was: now,
            now,
            was_phase: phase,
            ..blank()
        });
        self.next_id += 1;
    }

    /// Everyone drivers must look out for: also people on a foot street, for some of those lie across a car's way.
    pub fn blocks(&self, out: &mut Vec<Block>) {
        let on_foot = |p: &Person| matches!(p.leg, Leg::Path { .. });
        out.extend(self.list.iter().filter(|p| p.in_road() || on_foot(p)).map(|p| Block { at: p.at(), z: p.now.pos[2], r: BODY, vel: p.vel }));
    }
}

fn blank() -> Person {
    Person {
        id: 0,
        paint: 0,
        leg: Leg::Along { edge: NONE, side: 1.0, way: 1.0 },
        s: 0.0,
        mouth: None,
        inset: 1.0,
        pace: 1.3,
        vel: [0.0; 2],
        phase: 0.0,
        goal: [0.0; 2],
        waited: 0.0,
        stuck: 0.0,
        astray: false,
        walled: false,
        top: 0.0,
        fright: 0.0,
        run: [0.0; 2],
        was: Pose::default(),
        now: Pose::default(),
        was_phase: 0.0,
    }
}

/// Follows everyone who comes to a corner on an open pavement until they walk along one again: how many did, and the closed ones among those.
#[cfg(test)]
pub(crate) fn led_along(net: &Net) -> (usize, Vec<(u32, f32)>) {
    let mut rng = Rng::new(7);
    let (mut all, mut closed) = (0, vec![]);
    for edge in (0..net.edges.len() as u32).filter(|e| !net.edges[*e as usize].inner) {
        for (side, at_b) in [(1.0, false), (1.0, true), (-1.0, false), (-1.0, true)] {
            for _ in 0..if open(net, edge, side) { 40 } else { 0 } {
                let (mut leg, mut over) = (People::choose(net, Corner { edge, at_b, side }, false, &mut rng), 0);
                let on = loop {
                    let from = match leg {
                        Leg::Along { edge, side, .. } => break (edge, side),
                        Leg::Round { to, cross: false } => break (to.edge, to.side),
                        Leg::Round { to: from, .. } | Leg::Wait { from } => from,
                        _ => unreachable!(),
                    };
                    over += 1;
                    assert!(over < 200);
                    leg = People::choose(net, Corner { side: -from.side, ..from }, true, &mut rng);
                };
                all += 1;
                if !open(net, on.0, on.1) {
                    closed.push(on);
                }
            }
        }
    }
    (all, closed)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Many who would all look at more than there is get it one after the other, and not the first of them at every step. As long as there is
    /// enough for all nobody waits.
    #[test]
    fn everybody_has_their_turn_to_look() {
        let mut looks = Looks::default();
        let ask = |looks: &mut Looks, i, needs: u32| {
            looks.with(i, |left| {
                let whole = *left >= needs;
                *left = left.saturating_sub(needs);
                whole
            })
        };
        for need in [44_000, 90_000] {
            let mut had = [0; 120];
            for _ in 0..120 {
                looks.begin();
                (0..120).for_each(|i| had[i] += u32::from(looks.with(i, |left| core::mem::replace(left, left.saturating_sub(need)) == LOOK)));
                assert!((LOOK..=CROWD).contains(&looks.done), "{}", looks.done);
            }
            assert!(had.iter().all(|n| (2..=4).contains(n)), "{need}: {had:?}");
        }
        looks = Looks::default();
        for _ in 0..3 {
            looks.begin();
            assert!((0..120).all(|i| ask(&mut looks, i, 900)) && looks.done == 108_000);
        }
    }
}
