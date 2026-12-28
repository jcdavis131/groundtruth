//! The street network: roads joined at shared nodes, lanes on the side of the centre line that its block drives on, smooth
//! turns through every crossing, and which turns get in each other's way.
//!
//! Every lane and every turn is a [`Path`] of evenly spaced samples. Safety comes from here: paths
//! that overlap are either turns at one crossing, which take turns, or one of them is closed.

use crate::cars::{GAP, SIZE};
use crate::foot::Foot;
use crate::math::*;
use std::cmp::Reverse;
use std::collections::{BinaryHeap, HashMap};
use std::hash::{BuildHasherDefault, Hasher};
use uni_city::{CellKey, City, Crossing};

pub const NONE: u32 = u32::MAX;
const STEP: f32 = 1.5;
/// A lane shorter than this between two crossings makes them one crossing.
const SHORTEST: f32 = 12.0;
/// Furthest the middle of a car may leave the tarmac in a crossing, metres.
const STRAY: f32 = 0.6;
/// Sharpest bend between two samples of a turn, radians.
const KINK: f32 = 0.6;
/// How far beyond the place where two turns become one they still take turns, metres.
pub(crate) const JOINED: f32 = 4.0;
/// Most that a turn may point aside of the lane it leaves or reaches, radians.
const SPOT: f32 = 1.2;
/// Sideways speed-up a driver accepts in a bend, m/s^2.
const BEND: f32 = 2.2;
/// Braking a driver plans with, m/s^2.
pub const BRAKE: f32 = 1.8;
/// Cruising speed by road class, m/s.
pub const CRUISE: [f32; 5] = [25.0, 14.0, 12.5, 9.5, 5.0];
/// Nobody sets out for an exit nearer to the player than this.
const EXIT_SEEN: f32 = 160.0;
/// Paved strip each side of class 1 to 3 streets.
pub const PAVEMENT: f32 = 2.2;
/// How far in from the kerb walkers stand to cross.
pub const KERB: f32 = 0.45;
/// How far the crossing for walkers lies inside the drivers' stop line.
const CROSSWALK: f32 = 1.7;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Way {
    Lane,
    Turn,
    Centre,
}

#[derive(Clone, Debug)]
pub struct Path {
    pub way: Way,
    pub start: u32,
    pub n: u32,
    pub ds: f32,
    pub len: f32,
    /// West, south, east, north.
    pub bounds: [f32; 4],
    /// For a lane its edge. For a turn the lane it leaves.
    pub from: u32,
    /// For a lane its first turn, for a turn the lane it leads to.
    pub to: u32,
    /// How many turns leave this lane.
    pub turns: u32,
    /// Crossing at the end of a lane, or the crossing a turn lies in.
    pub junction: u32,
    /// Place in the crossing's table of conflicts, for a turn.
    pub slot: u32,
    pub forward: bool,
    /// Lane number, counted towards the kerb, and how many lanes go this way.
    pub index: u8,
    pub lanes: u8,
    pub class: u8,
    pub level: i8,
    /// Leads on for ever, or off the edge of what is loaded.
    pub good: bool,
    pub closed: bool,
    /// Runs out where the loaded streets end.
    pub exit: bool,
    /// Room for a bus: a lane wide enough, or a turn it can swing through without reaching a neighbouring lane.
    pub wide: bool,
    /// Good for a bus: wide, and leading only to more of the same.
    pub bus: bool,
    /// How sharply a turn bends, clockwise positive.
    pub bend: f32,
}

#[derive(Clone, Debug)]
pub struct Edge {
    pub a: u32,
    pub b: u32,
    pub centre: u32,
    pub half: f32,
    pub class: u8,
    pub oneway: i8,
    pub level: i8,
    pub bridge: bool,
    pub tunnel: bool,
    /// Metres taken by the crossing at each end.
    pub trim: [f32; 2],
    /// Whether the cars change sides at each end, with no crossing there: `trim` is then the room they need for it.
    pub swap: [bool; 2],
    /// Swallowed by a crossing.
    pub inner: bool,
    /// Pavement usable: right of a to b, left.
    pub walk: [bool; 2],
    /// People can wait at both kerbs to cross here, at a and at b.
    pub cross: [bool; 2],
    /// Parked cars: right of a to b, left.
    pub park: [bool; 2],
    /// Everybody drives on the left here.
    pub left: bool,
}
impl Edge {
    /// 1 where everybody drives on the right, -1 where on the left: there everything is as in a mirror.
    fn hand(&self) -> f32 {
        if self.left { -1.0 } else { 1.0 }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct End {
    pub edge: u32,
    pub at_b: bool,
    pub heading: f32,
}

#[derive(Clone, Debug, Default)]
pub struct Junction {
    /// Streets out, clockwise from north.
    pub ends: Vec<End>,
    pub turns: Vec<u32>,
    /// `turns.len()` squared: 0 may be used together, 1 unless one is a bus, 2 never together.
    pub conflict: Vec<u8>,
    /// Metres along the first turn where it comes near the second, and after which it is clear of it.
    pub since: Vec<f32>,
    pub until: Vec<f32>,
    /// The street was cut here because the next cell is not loaded.
    pub open: bool,
    /// Traffic signals: direction of the main street, and half seconds that the clock is ahead.
    pub light: Option<Light>,
}

/// The clock of a crossing with signals.
pub type Light = std::sync::Arc<Crossing>;
/// Seconds of green, and the end of amber, in each group's round of 50.
pub const GREEN: f32 = 20.0;
pub const AMBER: f32 = 23.0;
pub const ROUND: f32 = 50.0;

#[derive(Clone, Copy, Debug)]
pub struct Slot {
    pub pos: P3,
    pub heading: f32,
    pub pitch: f32,
    pub hash: u64,
}

#[derive(Clone, Debug, Default)]
pub struct Net {
    pub points: Vec<P3>,
    /// Highest speed at each point so that every later bend of the same path can still be taken.
    pub speed: Vec<f32>,
    pub paths: Vec<Path>,
    pub edges: Vec<Edge>,
    pub junctions: Vec<Junction>,
    /// Kerbside places for parked cars.
    pub slots: Vec<Slot>,
    /// Lanes or turns closed because they would run through another path.
    pub shut: u32,
    pub foot: Foot,
}

#[derive(Clone, Debug)]
struct Piece {
    points: Vec<P3>,
    a: u32,
    b: u32,
    half: f32,
    class: u8,
    oneway: i8,
    level: i8,
    bridge: bool,
    tunnel: bool,
    left: bool,
}
impl Piece {
    fn flip(&mut self) {
        self.points.reverse();
        std::mem::swap(&mut self.a, &mut self.b);
        self.oneway = -self.oneway;
    }
    fn like(&self, o: &Piece) -> bool {
        self.class == o.class
            && self.oneway == o.oneway
            && self.level == o.level
            && self.bridge == o.bridge
            && self.tunnel == o.tunnel
            && self.left == o.left
            && (self.half - o.half).abs() < 0.3
    }
}

/// Lanes on an edge: sideways places to the right of a to b, for each way of travel, the lane by the middle of the street first.
struct Plan {
    forward: ([f32; 3], usize),
    back: ([f32; 3], usize),
    wide: bool,
    park: [bool; 2],
}

/// Width a parked car takes from the street.
pub(crate) const PARKED: f32 = 2.0;

fn plan(half: f32, class: u8, oneway: i8, left: bool) -> Plan {
    let mut plan = plan_right(half, class, oneway);
    if left {
        for by in plan.forward.0.iter_mut().chain(&mut plan.back.0) {
            *by = -*by;
        }
        plan.park.reverse();
    }
    plan
}

fn plan_right(half: f32, class: u8, oneway: i8) -> Plan {
    let mut park = [false; 2];
    let usable = 2.0 * half;
    if oneway == 0 {
        let mut o = (half * 0.5).clamp(1.35, 3.2);
        let mut middle = 0.0;
        if class == 3 {
            if usable >= 2.0 * PARKED + 5.6 {
                park = [true; 2];
                o = ((half - PARKED) * 0.5).clamp(1.4, 3.2);
            } else if usable >= PARKED + 5.15 {
                park = [true, false];
                o = (usable - PARKED) * 0.25;
                middle = -PARKED * 0.5;
            }
        }
        // Seen from the other end, right is left.
        return Plan { forward: ([middle + o, 0.0, 0.0], 1), back: ([middle - o, 0.0, 0.0], 1), wide: o >= 1.5 && class <= 2, park };
    }
    let (mut low, mut high) = (-half, half);
    if class == 3 {
        if usable >= 3.0 + PARKED {
            park[0] = true;
            high -= PARKED;
        }
        if usable >= 3.0 + 2.0 * PARKED {
            park[1] = true;
            low += PARKED;
        }
    }
    let n = (((high - low) / 3.2) as usize).clamp(1, 3);
    let w = ((high - low) / n as f32).min(3.6);
    let mut at = [0.0; 3];
    for (i, x) in at.iter_mut().enumerate().take(n) {
        *x = (low + high) * 0.5 + (i as f32 - (n as f32 - 1.0) * 0.5) * w;
    }
    let wide = w >= 3.0 && class <= 2;
    if oneway > 0 {
        Plan { forward: (at, n), back: ([0.0; 3], 0), wide, park }
    } else {
        at[..n].reverse();
        Plan { forward: ([0.0; 3], 0), back: (at, n), wide, park }
    }
}

/// Rounds every corner. `cap` is how far from a corner the bend may start.
fn round(line: &[P3], cap: f32) -> Vec<P3> {
    let mut out = Vec::with_capacity(line.len() * 3);
    let Some((&first, &last)) = line.first().zip(line.last()) else { return out };
    out.push(first);
    for w in line.windows(3) {
        let (v, before, after) = (flat(w[1]), sub(flat(w[1]), flat(w[0])), sub(flat(w[2]), flat(w[1])));
        let (u, d) = (unit(before), unit(after));
        let bend = cross(u, d).atan2(dot(u, d)).abs();
        if bend < 0.05 {
            out.push(w[1]);
            continue;
        }
        let (lb, la) = (len(before), len(after));
        let t = cap.min(0.48 * lb.min(la));
        let (a, b) = (sub(v, mul(u, t)), add(v, mul(d, t)));
        let (za, zb) = (lerp(w[1][2], w[0][2], t / lb), lerp(w[1][2], w[2][2], t / la));
        let n = (bend / 0.2).ceil().clamp(2.0, 14.0) as usize;
        curve(a, u, 0.56 * t, b, d, 0.56 * t, n, |p, k| out.push([p[0], p[1], lerp(za, zb, k)]));
    }
    out.push(last);
    out
}

/// A cubic from `a` leaving along `u` to `b` arriving along `d`.
#[allow(clippy::too_many_arguments)]
fn curve(a: P2, u: P2, ha: f32, b: P2, d: P2, hb: f32, n: usize, mut put: impl FnMut(P2, f32)) {
    let (c, e) = (add(a, mul(u, ha)), sub(b, mul(d, hb)));
    for i in 0..=n {
        let k = i as f32 / n as f32;
        let q = 1.0 - k;
        let w = [q * q * q, 3.0 * q * q * k, 3.0 * q * k * k, k * k * k];
        put([w[0] * a[0] + w[1] * c[0] + w[2] * e[0] + w[3] * b[0], w[0] * a[1] + w[1] * c[1] + w[2] * e[1] + w[3] * b[1]], k);
    }
}

fn length(line: &[P3]) -> f32 {
    line.windows(2).map(|w| dist(flat(w[0]), flat(w[1]))).sum()
}

/// The part of a line from `from` to `to` metres, in steps of nearly `STEP`.
fn resample(line: &[P3], from: f32, to: f32) -> (Vec<P3>, f32) {
    let n = (((to - from) / STEP).ceil() as usize).max(1);
    let ds = (to - from) / n as f32;
    let mut out = Vec::with_capacity(n + 1);
    let (mut i, mut passed) = (0, 0.0);
    for k in 0..=n {
        let s = from + ds * k as f32;
        loop {
            let l = dist(flat(line[i]), flat(line[i + 1]));
            if s <= passed + l || i + 2 == line.len() {
                out.push(lerp3(line[i], line[i + 1], if l > 1e-6 { ((s - passed) / l).clamp(0.0, 1.0) } else { 0.0 }));
                break;
            }
            passed += l;
            i += 1;
        }
    }
    (out, ds)
}

/// Moves a line sideways, dropping points that would run backwards inside a tight bend.
fn beside(line: &[P3], by: impl Fn(usize) -> f32) -> Vec<P3> {
    let mut out: Vec<P3> = Vec::with_capacity(line.len());
    for i in 0..line.len() {
        let d = unit(sub(flat(line[(i + 1).min(line.len() - 1)]), flat(line[i.saturating_sub(1)])));
        let p = add(flat(line[i]), mul(right(d), by(i)));
        if out.last().is_none_or(|q| dot(sub(p, flat(*q)), d) > 0.05) {
            out.push([p[0], p[1], line[i][2]]);
        }
    }
    out
}

fn find(up: &mut [u32], mut i: u32) -> u32 {
    while up[i as usize] != i {
        up[i as usize] = up[up[i as usize] as usize];
        i = up[i as usize];
    }
    i
}

/// How many pairs of turns the crossings of a network may have, all together, see `toil`. Nine recorded blocks of Tokyo have 211,000, the
/// widest crossing there 50,000, a star of 27 streets 530,000. It limits no time: that grows with the length of the turns, not counted here.
pub(crate) const TOIL: u64 = 600_000;

impl Net {
    pub fn at(&self, path: u32, s: f32) -> P3 {
        let p = &self.paths[path as usize];
        let x = (s / p.ds).clamp(0.0, (p.n - 1) as f32);
        let i = (x as u32).min(p.n - 2);
        let k = (p.start + i) as usize;
        lerp3(self.points[k], self.points[k + 1], x - i as f32)
    }
    /// Which way the path runs at `s`.
    pub fn along(&self, path: u32, s: f32) -> P2 {
        let p = &self.paths[path as usize];
        let i = ((s / p.ds).max(0.0) as u32).min(p.n - 2);
        let k = (p.start + i) as usize;
        unit(sub(flat(self.points[k + 1]), flat(self.points[k])))
    }
    pub fn limit(&self, path: u32, s: f32) -> f32 {
        let p = &self.paths[path as usize];
        let x = (s / p.ds).clamp(0.0, (p.n - 1) as f32);
        let i = (x as u32).min(p.n - 2);
        let k = (p.start + i) as usize;
        lerp(self.speed[k], self.speed[k + 1], x - i as f32)
    }
    /// Nearest place on a path: metres along, and how far away it is.
    pub fn nearest(&self, path: u32, q: P2) -> (f32, f32) {
        let p = &self.paths[path as usize];
        let line = &self.points[p.start as usize..(p.start + p.n) as usize];
        let mut best = (0.0, f32::MAX);
        for (i, w) in line.windows(2).enumerate() {
            let (a, d) = (flat(w[0]), sub(flat(w[1]), flat(w[0])));
            let t = (dot(sub(q, a), d) / dot(d, d).max(1e-9)).clamp(0.0, 1.0);
            let r = dist(q, add(a, mul(d, t)));
            if r < best.1 {
                best = ((i as f32 + t) * p.ds, r);
            }
        }
        best
    }
    /// Is a path nearer than `most` to a point?
    fn within(&self, path: u32, q: P2, most: f32) -> bool {
        let p = &self.paths[path as usize];
        let line = &self.points[p.start as usize..(p.start + p.n) as usize];
        let mut k = 0;
        while k + 1 < line.len() {
            let (a, d) = (flat(line[k]), sub(flat(line[k + 1]), flat(line[k])));
            let t = (dot(sub(q, a), d) / dot(d, d).max(1e-9)).clamp(0.0, 1.0);
            let r = dist(q, add(a, mul(d, t)));
            if r < most {
                return true;
            }
            // Nothing nearer than this can be reached sooner.
            k += (((r - most) / p.ds) as usize).max(1);
        }
        false
    }
    pub fn turns_from(&self, lane: u32) -> std::ops::Range<u32> {
        let p = &self.paths[lane as usize];
        p.to..p.to + p.turns
    }
    pub fn clash(&self, a: u32, b: u32, bus: bool) -> bool {
        let (p, q) = (&self.paths[a as usize], &self.paths[b as usize]);
        let j = &self.junctions[p.junction as usize];
        p.junction == q.junction && j.conflict[p.slot as usize * j.turns.len() + q.slot as usize] > u8::from(!bus)
    }

    /// Has a car whose rear is `s` metres along turn `a` left behind all that it shares with turn `b`?
    pub fn past(&self, a: u32, b: u32, s: f32) -> bool {
        s > self.shared(a, b).1
    }

    /// How far along turn `a` a front bumper may come before it is in the way of turn `b`, and a rear bumper no longer is.
    pub fn shared(&self, a: u32, b: u32) -> (f32, f32) {
        let (p, q) = (&self.paths[a as usize], &self.paths[b as usize]);
        let j = &self.junctions[p.junction as usize];
        let k = p.slot as usize * j.turns.len() + q.slot as usize;
        (j.since[k] - 2.5, j.until[k] + 2.0)
    }

    /// Is a front bumper `nose` metres along turn `a` where it and turn `b` into the same lane have become one?
    pub fn joined(&self, a: u32, b: u32, nose: f32) -> bool {
        nose > self.shared(a, b).1 - 2.0 - JOINED
    }

    /// Seconds a car needs for turn `a`, its front bumper going from `from` to `to` metres along it, when it drives `v` now,
    /// gains `pull` m/s^2 and takes the turn at `care` times the pace meant for it.
    pub fn seconds(&self, a: u32, [from, to]: [f32; 2], v: f32, pull: f32, care: f32) -> f32 {
        let p = &self.paths[a as usize];
        let step = p.ds.max(1.0);
        let (mut v, mut s, mut t) = (v.max(0.3), from, 0.0);
        while s < to {
            let most = (self.speed[(p.start + ((s.max(0.0) / p.ds) as u32).min(p.n - 1)) as usize] * care).max(0.5);
            let d = step.min(to - s).max(0.01);
            let next = (v * v + 2.0 * pull * d).sqrt().min(most);
            t += 2.0 * d / (v.min(most) + next);
            v = next;
            s += d;
        }
        t
    }

    pub(crate) fn push(&mut self, line: &[P3], from: f32, to: f32, mut path: Path) -> u32 {
        let (points, ds) = resample(line, from, to);
        path.start = self.points.len() as u32;
        path.n = points.len() as u32;
        path.ds = ds;
        path.len = to - from;
        path.bounds = [f32::MAX, f32::MAX, f32::MIN, f32::MIN];
        for p in &points {
            path.bounds = [path.bounds[0].min(p[0]), path.bounds[1].min(p[1]), path.bounds[2].max(p[0]), path.bounds[3].max(p[1])];
        }
        self.points.extend(points);
        self.paths.push(path);
        self.paths.len() as u32 - 1
    }

    /// The streets of all blocks in one go. `Making` does the same in steps.
    pub fn build(city: &City, seed: u32) -> Net {
        let mut making = Making::new(city.cells().map(|c| c.key).collect(), seed);
        while !making.step(city, f32::INFINITY) {}
        making.net
    }

    /// Joins pieces through nodes where a street merely continues.
    fn chain(&mut self, mut pieces: Vec<Piece>, nodes: usize) {
        let mut at: Vec<Vec<u32>> = vec![vec![]; nodes];
        for (i, p) in pieces.iter().enumerate() {
            at[p.a as usize].push(i as u32);
            at[p.b as usize].push(i as u32);
        }
        // Points away from the shared node through both pieces to compare like with like.
        let continues = |pieces: &mut [Piece], n: u32| -> bool {
            let [i, k] = at[n as usize][..] else { return false };
            if i == k {
                return false;
            }
            if pieces[i as usize].b != n {
                pieces[i as usize].flip();
            }
            if pieces[k as usize].a != n {
                pieces[k as usize].flip();
            }
            let (p, q) = (&pieces[i as usize], &pieces[k as usize]);
            p.like(q) && {
                let (a, b) = (p.points.len(), &q.points);
                dot(unit(sub(flat(p.points[a - 1]), flat(p.points[a - 2]))), unit(sub(flat(b[1]), flat(b[0])))) > -0.5
            }
        };
        let pass: Vec<bool> = (0..nodes as u32).map(|n| continues(&mut pieces, n)).collect();
        let mut used = vec![false; pieces.len()];
        for round in 0..2 {
            for i in 0..pieces.len() {
                if used[i] || (round == 0 && pass[pieces[i].a as usize] && pass[pieces[i].b as usize]) {
                    continue;
                }
                if pass[pieces[i].a as usize] && !pass[pieces[i].b as usize] {
                    pieces[i].flip();
                }
                used[i] = true;
                let (a, mut b, mut line) = (pieces[i].a, pieces[i].b, std::mem::take(&mut pieces[i].points));
                while pass[b as usize] && b != a {
                    let Some(&k) = at[b as usize].iter().find(|k| !used[**k as usize]) else { break };
                    let k = k as usize;
                    used[k] = true;
                    if pieces[k].a != b {
                        pieces[k].flip();
                    }
                    line.extend_from_slice(&pieces[k].points[1..]);
                    b = pieces[k].b;
                }
                let line = round_ends(&line);
                let l = length(&line);
                let p = &pieces[i];
                let id = self.edges.len() as u32;
                let path = Path { from: id, class: p.class, level: p.level, ..blank(Way::Centre) };
                let edge = Edge {
                    a,
                    b,
                    centre: 0,
                    half: p.half,
                    class: p.class,
                    oneway: p.oneway,
                    level: p.level,
                    bridge: p.bridge,
                    tunnel: p.tunnel,
                    trim: [0.0; 2],
                    swap: [false; 2],
                    inner: false,
                    walk: [false; 2],
                    cross: [false; 2],
                    park: [false; 2],
                    left: p.left,
                };
                let centre = self.push(&line, 0.0, l, path);
                self.edges.push(Edge { centre, ..edge });
            }
        }
        self.junctions = vec![Junction::default(); nodes];
    }

    /// Takes the tunnels down from the ground that the map gives them: gently from each mouth, where they join a street under
    /// the sky, to their full depth. One that is cut where the next block is not loaded goes on down there.
    fn sink(&mut self, city: &City) {
        /// Metres down for each level: a guess, as with bridges, since the data has levels and no depths.
        const DEPTH: f32 = 6.0;
        /// The same for every level, so that a deeper one never lies above another.
        const SLOPE: f32 = 0.15;
        /// Metres from a mouth over which the way down begins.
        const ROUND: f32 = 20.0;
        // One that the map gives no level is most often a passage through a house, and stays up.
        let passage = |e: &Edge| {
            let c = &self.paths[e.centre as usize];
            let inside = |k: &u32| city.inside_building(self.points[*k as usize][0], self.points[*k as usize][1]).is_some();
            e.level == 0 && (c.start..c.start + c.n).filter(inside).count() * 2 > c.n as usize
        };
        let (tunnels, others): (Vec<usize>, Vec<usize>) = (0..self.edges.len()).partition(|i| self.edges[*i].tunnel && !passage(&self.edges[*i]));
        // How deep each end may lie: what its level says, and no more than the slope allows from every other end.
        let deep = |level: f32| DEPTH * level + 0.5 * SLOPE * ROUND;
        let mut ends: HashMap<u32, (f32, f32)> = HashMap::new();
        let mut on: HashMap<u32, Vec<(u32, f32)>> = HashMap::new();
        for e in tunnels.iter().map(|i| &self.edges[*i]) {
            for (n, o) in [(e.a, e.b), (e.b, e.a)] {
                let end = ends.entry(n).or_default();
                end.0 = end.0.max(deep(f32::from(e.level).abs().max(1.0)));
                end.1 = end.0;
                on.entry(n).or_default().push((o, self.paths[e.centre as usize].len * SLOPE));
            }
        }
        for n in others.iter().flat_map(|i| [self.edges[*i].a, self.edges[*i].b]) {
            if let Some(end) = ends.get_mut(&n) {
                end.0 = 0.0;
            }
        }
        // From the highest down: each is final when its turn comes.
        let mut next: BinaryHeap<(Reverse<u32>, u32)> = ends.iter().map(|(n, e)| (Reverse((e.0 * 1000.0) as u32), *n)).collect();
        while let Some((Reverse(at), n)) = next.pop() {
            if at != (ends[&n].0 * 1000.0) as u32 {
                continue;
            }
            for &(o, more) in &on[&n] {
                let lower = ends[&n].0 + more;
                if let Some(end) = ends.get_mut(&o).filter(|end| lower < end.0) {
                    end.0 = lower;
                    next.push((Reverse((lower * 1000.0) as u32), o));
                }
            }
        }
        for i in tunnels {
            let e = &self.edges[i];
            let (a, b, c) = (ends[&e.a], ends[&e.b], &self.paths[e.centre as usize]);
            for k in 0..c.n {
                let s = c.len * k as f32 / (c.n - 1).max(1) as f32;
                let d = (a.0 + SLOPE * s).min(b.0 + SLOPE * (c.len - s)).min(lerp(a.1, b.1, s / c.len.max(1e-3)));
                self.points[(c.start + k) as usize][2] -= if d < SLOPE * ROUND { d * d / (2.0 * SLOPE * ROUND) } else { d - 0.5 * SLOPE * ROUND };
            }
        }
    }

    /// Place on an edge `d` metres in from one end.
    fn place_in(&self, e: u32, at_b: bool, d: f32) -> P2 {
        let c = self.edges[e as usize].centre;
        flat(self.at(c, if at_b { self.paths[c as usize].len - d } else { d }))
    }

    /// Gives the crossings their signals. Both cells at a border can name a crossing there: one of them, always the same, wins.
    fn lights(&mut self, city: &City, ids: &HashMap<i64, u32>, home: &[u32]) {
        let mut cells: Vec<_> = city.cells().filter(|c| !c.crossings.is_empty()).collect();
        cells.sort_by_key(|c| c.key);
        for c in cells.iter().flat_map(|c| &c.crossings) {
            let light = Light::new(c.clone());
            for (id, _) in &c.nodes {
                if let Some(n) = ids.get(id) {
                    self.junctions[home[*n as usize] as usize].light.get_or_insert_with(|| light.clone());
                }
            }
        }
    }
    /// Seconds into the round of the signals that a turn has to obey, or none where there are none.
    pub fn phase(&self, turn: u32, time: f64) -> Option<f32> {
        let p = &self.paths[turn as usize];
        let light = self.junctions[p.junction as usize].light.as_ref()?;
        let lane = &self.paths[p.from as usize];
        Some(light.phase(light.group(heading(self.along(p.from, lane.len))), time))
    }
    /// The same for the traffic on a street at one of its ends.
    pub fn phase_at(&self, edge: u32, at_b: bool, time: f64) -> Option<f32> {
        let e = &self.edges[edge as usize];
        let light = self.junctions[if at_b { e.b } else { e.a } as usize].light.as_ref()?;
        let s = if at_b { self.paths[e.centre as usize].len - e.trim[1] } else { e.trim[0] };
        Some(light.phase(light.group(heading(self.along(e.centre, s))), time))
    }

    /// Finds the room each crossing needs and joins crossings that are too close together: `up` leads to the one that each node
    /// has become part of. True when some were joined, and the rest have to be looked at once more.
    fn cross(&mut self, up: &mut [u32], open: &[bool]) -> bool {
        let nodes = self.junctions.len();
        let mut ends: Vec<Vec<End>> = vec![vec![]; nodes];
        for (i, e) in self.edges.iter().enumerate().filter(|(_, e)| !e.inner) {
            ends[find(up, e.a) as usize].push(End { edge: i as u32, at_b: false, heading: 0.0 });
            ends[find(up, e.b) as usize].push(End { edge: i as u32, at_b: true, heading: 0.0 });
        }
        for list in &ends {
            for (i, x) in list.iter().enumerate() {
                let e = &self.edges[x.edge as usize];
                let l = self.paths[e.centre as usize].len;
                let mut swap = false;
                let t = match list.len() {
                    1 => {
                        if e.oneway == 0 && !open[if x.at_b { e.b } else { e.a } as usize] {
                            10.0
                        } else {
                            0.0
                        }
                    }
                    // Where the side changes, both ways cross over each other. Where all go one way there is nobody to make room for.
                    2 if self.joint(list) => {
                        let [a, b] = [0, 1].map(|k| &self.edges[list[k].edge as usize]);
                        swap = a.left != b.left && (a.oneway == 0 || b.oneway == 0);
                        if swap { 14.0 } else { 2.0 }
                    }
                    _ => {
                        let mut need: f32 = 4.0;
                        for (_, y) in list.iter().enumerate().filter(|(k, _)| *k != i) {
                            let f = &self.edges[y.edge as usize];
                            let (apart, lf) = (reach(e) + reach(f), self.paths[f.centre as usize].len);
                            let mut d: f32 = 2.0;
                            while d < 45.0 && dist(self.place_in(x.edge, x.at_b, d), self.place_in(y.edge, y.at_b, d.min(lf))) < apart {
                                d += 1.0;
                            }
                            need = need.max(d);
                        }
                        need + 1.5
                    }
                };
                self.edges[x.edge as usize].trim[x.at_b as usize] = t.min(l);
                self.edges[x.edge as usize].swap[x.at_b as usize] = swap;
            }
        }
        let mut again = false;
        for i in 0..self.edges.len() {
            let e = &self.edges[i];
            let l = self.paths[e.centre as usize].len;
            if e.inner || l - e.trim[0] - e.trim[1] >= SHORTEST {
                continue;
            }
            let (a, b) = (find(up, e.a), find(up, e.b));
            let lone = |n: u32| ends[n as usize].len() == 1;
            if a != b && (lone(a) || lone(b)) && l >= SHORTEST {
                // A short dead end keeps its lane and loses its turning place.
                let k = usize::from(lone(b));
                let left = l - e.trim[1 - k] - SHORTEST;
                if left >= 0.0 {
                    self.edges[i].trim[k] = left.min(self.edges[i].trim[k]);
                    continue;
                }
            }
            self.edges[i].inner = true;
            up[a as usize] = b;
            again = true;
        }
        again
    }
    /// Gives the crossings their streets, once `cross` has nothing more to join. Returns the crossing of each node.
    fn ends(&mut self, mut up: Vec<u32>, open: &[bool]) -> Vec<u32> {
        let nodes = self.junctions.len();
        // Whatever is still too short after the last round is not driven on.
        for e in &mut self.edges {
            if self.paths[e.centre as usize].len - e.trim[0] - e.trim[1] < SHORTEST - 0.01 {
                e.inner = true;
            }
        }
        for (n, open) in open.iter().enumerate() {
            let r = find(&mut up, n as u32) as usize;
            self.junctions[r].open |= open;
        }
        for i in 0..self.edges.len() {
            let (a, b) = (find(&mut up, self.edges[i].a), find(&mut up, self.edges[i].b));
            if self.edges[i].inner {
                continue;
            }
            for (n, at_b) in [(a, false), (b, true)] {
                let t = self.edges[i].trim[at_b as usize];
                let out = sub(self.place_in(i as u32, at_b, t + 3.0), self.place_in(i as u32, at_b, t));
                self.junctions[n as usize].ends.push(End { edge: i as u32, at_b, heading: heading(out) });
            }
        }
        // Clockwise about the middle, by where the streets leave rather than where they point.
        for j in 0..nodes {
            let list = &self.junctions[j].ends;
            if list.len() < 2 {
                continue;
            }
            let place = |x: &End| self.place_in(x.edge, x.at_b, self.edges[x.edge as usize].trim[x.at_b as usize]);
            let middle = mul(list.iter().fold([0.0; 2], |m, x| add(m, place(x))), 1.0 / list.len() as f32);
            let single = up[j] == j as u32 && list.len() == 2;
            let mut order: Vec<(f32, End)> = list.iter().map(|x| (if single { x.heading } else { heading(sub(place(x), middle)) }, *x)).collect();
            order.sort_by(|x, y| x.0.total_cmp(&y.0).then(x.1.edge.cmp(&y.1.edge)));
            self.junctions[j].ends = order.into_iter().map(|x| x.1).collect();
        }
        for e in &mut self.edges {
            (e.a, e.b) = (find(&mut up, e.a), find(&mut up, e.b));
        }
        (0..nodes as u32).map(|n| find(&mut up, n)).collect()
    }

    /// Two ends that carry straight on into each other, so nothing is crossed.
    fn joint(&self, list: &[End]) -> bool {
        let d = |x: &End| sub(self.place_in(x.edge, x.at_b, 6.0), self.place_in(x.edge, x.at_b, 0.0));
        dist(self.place_in(list[0].edge, list[0].at_b, 0.0), self.place_in(list[1].edge, list[1].at_b, 0.0)) < 0.5
            && dot(unit(d(&list[0])), unit(d(&list[1]))) < -0.8
    }

    fn lanes(&mut self, city: &City, i: usize) {
        {
            if self.edges[i].inner {
                return;
            }
            let e = self.edges[i].clone();
            let plan = plan(e.half, e.class, e.oneway, e.left);
            self.edges[i].park = plan.park;
            let c = self.paths[e.centre as usize].clone();
            let line: Vec<P3> = self.points[c.start as usize..(c.start + c.n) as usize].to_vec();
            let (cut, ds) = resample(&line, e.trim[0], c.len - e.trim[1]);
            // Bodies swing wide in a bend: there the two ways of a narrow street keep further apart.
            let spread: Vec<f32> = (0..cut.len())
                .map(|k| {
                    let s = e.trim[0] + ds * k as f32;
                    let bend = turn(heading(self.along(e.centre, s - 7.0)), heading(self.along(e.centre, (s + 7.0).min(c.len)))).abs();
                    if e.oneway == 0 { (bend * 0.7).min(0.7) } else { 0.0 }
                })
                .collect();
            for (at, n, forward) in [(plan.forward.0, plan.forward.1, true), (plan.back.0, plan.back.1, false)] {
                for (k, by) in at.iter().enumerate().take(n) {
                    let most = (e.half - 1.1).max(by.abs());
                    let mut lane = beside(&cut, |k| (by + if forward { spread[k] } else { -spread[k] } * e.hand()).clamp(-most, most));
                    if !forward {
                        lane.reverse();
                    }
                    if lane.len() < 2 {
                        continue;
                    }
                    self.drape(city, &mut lane, e.bridge || e.tunnel);
                    let l = length(&lane);
                    let base =
                        Path { from: i as u32, forward, index: k as u8, lanes: n as u8, class: e.class, level: e.level, wide: plan.wide, ..blank(Way::Lane) };
                    self.push(&lane, 0.0, l, Path { junction: if forward { e.b } else { e.a }, ..base });
                }
            }
        }
    }

    fn drape(&self, city: &City, line: &mut [P3], fixed: bool) {
        for p in line {
            if !fixed && let Some(z) = city.ground(p[0], p[1]) {
                p[2] = z;
            }
            p[2] += 0.06;
        }
    }

    /// Ways through a joined crossing over its inner streets, from one node to another.
    fn through(&self, inner: &[u32], from: P2, to: P2, ends: &HashMap<u32, (P2, P2)>) -> Option<Vec<(u32, bool)>> {
        if dist(from, to) < 0.5 {
            return Some(vec![]);
        }
        let mut seen = vec![from];
        let mut trail: Vec<(usize, u32, bool)> = vec![(usize::MAX, NONE, true)];
        let mut k = 0;
        while k < seen.len() {
            for &i in inner {
                let (a, b) = ends[&i];
                let way = self.edges[i as usize].oneway;
                for (p, q, forward) in [(a, b, true), (b, a, false)] {
                    if (forward && way < 0) || (!forward && way > 0) || dist(seen[k], p) > 0.5 || seen.iter().any(|s| dist(*s, q) < 0.5) {
                        continue;
                    }
                    seen.push(q);
                    trail.push((k, i, forward));
                    if dist(q, to) < 0.5 {
                        let mut out = vec![];
                        let mut n = seen.len() - 1;
                        while trail[n].0 != usize::MAX {
                            out.push((trail[n].1, trail[n].2));
                            n = trail[n].0;
                        }
                        out.reverse();
                        return Some(out);
                    }
                }
            }
            k += 1;
        }
        None
    }

    /// Does a turn keep to the tarmac of the streets that meet here, without doubling back? `ends` are the ways the lanes before
    /// and after it point: it must not leave the one or reach the other by turning on the spot.
    fn drivable(&self, streets: &[u32], line: &[P3], ends: [P2; 2]) -> bool {
        let (points, _) = resample(line, 0.0, length(line));
        let bend = |u: P2, d: P2| cross(u, d).atan2(dot(u, d)).abs();
        let leg = |k: usize| sub(flat(points[k + 1]), flat(points[k]));
        let smooth = points.windows(3).all(|w| bend(sub(flat(w[1]), flat(w[0])), sub(flat(w[2]), flat(w[1]))) < KINK);
        let joined = points.len() < 2 || (bend(ends[0], leg(0)) < SPOT && bend(leg(points.len() - 2), ends[1]) < SPOT);
        smooth
            && joined
            && points.iter().all(|p| streets.iter().any(|e| self.within(self.edges[*e as usize].centre, flat(*p), self.edges[*e as usize].half + STRAY)))
    }

    /// From one lane to another the long way: beside the middle line of every street between them.
    fn along_streets(&self, from: u32, to: u32, via: &[(u32, bool)]) -> Vec<P3> {
        let (a, b) = (&self.paths[from as usize], &self.paths[to as usize]);
        let (pa, pb) = (self.at(from, a.len), self.at(to, 0.0));
        let mut line = vec![pa];
        let mut put = |e: u32, forward: bool, from: f32, to: f32, by: f32| {
            let c = self.edges[e as usize].centre;
            let l = self.paths[c as usize].len;
            let mut s = from;
            while s <= to {
                let at = if forward { s } else { l - s };
                let d = mul(self.along(c, at), if forward { 1.0 } else { -1.0 });
                let p = add(flat(self.at(c, at)), mul(right(d), by));
                line.push([p[0], p[1], self.at(c, at)[2]]);
                s += 4.0;
            }
        };
        let aside = |lane: P3, d: P2, e: u32| {
            let c = self.edges[e as usize].centre;
            dot(sub(flat(lane), flat(self.at(c, self.nearest(c, flat(lane)).0))), right(d))
        };
        // Room to swing from one street into the next.
        const CORNER: f32 = 6.0;
        let (ea, eb) = (&self.edges[a.from as usize], &self.edges[b.from as usize]);
        let (la, lb) = (self.paths[ea.centre as usize].len, self.paths[eb.centre as usize].len);
        put(a.from, a.forward, la - ea.trim[usize::from(a.forward)] + 3.0, la - CORNER, aside(pa, self.along(from, a.len), a.from));
        for &(e, forward) in via {
            let edge = &self.edges[e as usize];
            let l = self.paths[edge.centre as usize].len;
            let by = if edge.oneway == 0 { (edge.half * 0.5).clamp(1.35, 3.2) * edge.hand() } else { 0.0 };
            if l > 2.0 * CORNER {
                put(e, forward, CORNER, l - CORNER, by);
            } else if l > 3.0 {
                put(e, forward, l * 0.5, l * 0.5, by);
            }
        }
        put(b.from, b.forward, CORNER, eb.trim[usize::from(!b.forward)].min(lb) - 3.0, aside(pb, self.along(to, 0.0), b.from));
        line.push(pb);
        round(&line, 6.0)
    }

    /// Which lanes and inner streets belong to each crossing.
    pub(crate) fn ways(&self) -> Ways {
        let lanes = self.paths.len() as u32;
        let mut into: Vec<Vec<u32>> = vec![vec![]; self.junctions.len()];
        let mut out: Vec<Vec<u32>> = vec![vec![]; self.junctions.len()];
        let mut inner: Vec<Vec<u32>> = vec![vec![]; self.junctions.len()];
        let mut ends = HashMap::new();
        for (i, e) in self.edges.iter().enumerate().filter(|(_, e)| e.inner) {
            inner[e.a as usize].push(i as u32);
            ends.insert(i as u32, (self.place_in(i as u32, false, 0.0), self.place_in(i as u32, true, 0.0)));
        }
        for i in 0..lanes {
            let p = &self.paths[i as usize];
            if p.way != Way::Lane {
                continue;
            }
            into[p.junction as usize].push(i);
            let e = &self.edges[p.from as usize];
            out[if p.forward { e.a } else { e.b } as usize].push(i);
        }
        // The narrowest come first: one tangle takes nothing from the streets around it. Many middling ones can.
        let mut toil: Vec<(u64, usize)> = (0..self.junctions.len()).map(|j| (self.toil(&into[j], &out[j], inner[j].len()), j)).collect();
        toil.sort_unstable();
        let (mut left, mut barred) = (TOIL, vec![false; toil.len()]);
        for (work, j) in toil {
            barred[j] = work > left;
            left -= if barred[j] { 0 } else { work };
        }
        Ways { into, out, inner, ends, barred }
    }

    /// How many pairs the turns of a crossing are at most, and some more for the search for ways through all the short streets that it has
    /// swallowed: every turn is compared with every other. How long the turns are is not known yet. From a lane there is at most one turn into each street, and from the one by the
    /// middle a second into a wider street, see `connect`.
    pub(crate) fn toil(&self, into: &[u32], out: &[u32], inner: usize) -> u64 {
        let first: Vec<&Path> = out.iter().map(|l| &self.paths[*l as usize]).filter(|p| p.index == 0).collect();
        let turns = |l: &u32| {
            let from = &self.paths[*l as usize];
            first.len() + if from.index == 0 { first.iter().filter(|p| p.lanes > from.lanes).count() } else { 0 }
        };
        let turns: usize = into.iter().map(turns).sum();
        (turns as u64).pow(2) + (into.len() * out.len()) as u64 * (inner as u64).pow(2) / 200
    }

    /// The number of lane `b` for somebody who comes from a street where everybody drives on the `left` or not: they are counted
    /// from the middle to the kerb, so beyond a border between two sides from the other end.
    fn seen_from(left: bool, there: bool, b: &Path) -> u8 {
        if left == there { b.index } else { b.lanes - 1 - b.index }
    }
    /// The turns through one crossing.
    fn connect(&mut self, city: &City, Ways { into, out, inner, ends, barred }: &Ways, j: usize) {
        {
            // Where the loaded streets end nobody turns round: more may load at any moment.
            if self.junctions[j].open && self.junctions[j].ends.len() == 1 {
                for &i in &into[j] {
                    self.paths[i as usize].exit = true;
                }
                return;
            }
            let out = if barred[j] { &[][..] } else { &out[j][..] };
            for &from in &into[j] {
                let a = self.paths[from as usize].clone();
                let node = self.place_in(a.from, a.forward, 0.0);
                let (hand, left) = (self.edges[a.from as usize].hand(), self.edges[a.from as usize].left);
                let (pa, da) = (self.at(from, a.len), self.along(from, a.len));
                let mut choices: Vec<(u32, f32, bool)> = vec![];
                let mut routes: HashMap<u32, Vec<(u32, bool)>> = HashMap::new();
                for &to in out {
                    let b = &self.paths[to as usize];
                    if b.from == a.from && b.forward != a.forward && self.junctions[j].ends.len() > 1 {
                        continue;
                    }
                    let other = self.place_in(b.from, !b.forward, 0.0);
                    if let std::collections::hash_map::Entry::Vacant(v) = routes.entry(b.from * 2 + u32::from(b.forward)) {
                        let Some(r) = self.through(&inner[j], node, other, ends) else { continue };
                        v.insert(r);
                    }
                    let bend = turn(heading(da), heading(self.along(to, 0.0)));
                    let (i, n, m) = (a.index as i32, a.lanes as i32, b.lanes as i32);
                    let k = Self::seen_from(left, self.edges[b.from as usize].left, b) as i32;
                    // Towards the kerb from the lane by the kerb, across the street from the lane by its middle.
                    let fits = if bend * hand > 0.6 {
                        i == n - 1 && k == m - 1
                    } else if bend * hand < -0.6 {
                        i == 0 && k == 0
                    } else {
                        k == (i + m - n).clamp(0, m - 1) || (i == 0 && m > n && k == 0)
                    };
                    choices.push((to, bend, fits));
                }
                let any = choices.iter().any(|c| c.2);
                let first = self.paths.len() as u32;
                let gentle = choices.iter().any(|c| c.1.abs() < 2.6);
                for (to, bend, fits) in choices {
                    let b = self.paths[to as usize].clone();
                    let k = Self::seen_from(left, self.edges[b.from as usize].left, &b);
                    if (any && !fits) || (!any && k != a.index.min(b.lanes - 1)) || (gentle && bend.abs() >= 2.6) {
                        continue;
                    }
                    let (pb, db) = (self.at(to, 0.0), self.along(to, 0.0));
                    let back = b.from == a.from && b.forward != a.forward;
                    let mut closed = false;
                    let mut line = if back {
                        about_turn(pa, da, pb, hand)
                    } else {
                        let via = routes.get(&(b.from * 2 + u32::from(b.forward))).map_or(&[][..], |v| v);
                        let middle: Vec<(P2, P2)> = via
                            .iter()
                            .filter_map(|&(e, forward)| {
                                let (p, q) = if forward { ends[&e] } else { (ends[&e].1, ends[&e].0) };
                                let edge = &self.edges[e as usize];
                                let by = if edge.oneway == 0 { (edge.half * 0.5).clamp(1.35, 3.2) * edge.hand() } else { 0.0 };
                                let d = unit(sub(q, p));
                                (dist(p, q) > 3.0).then(|| (add(mul(add(p, q), 0.5), mul(right(d), by)), d))
                            })
                            .collect();
                        let mut streets = inner[j].clone();
                        streets.extend([a.from, b.from]);
                        let first = turn_line(pa, da, pb, db, &middle);
                        if self.drivable(&streets, &first, [da, db]) {
                            first
                        } else {
                            let other = [self.along_streets(from, to, via), turn_line(pa, da, pb, db, &[])];
                            let other = other.into_iter().find(|l| self.drivable(&streets, l, [da, db]));
                            closed = other.is_none();
                            other.unwrap_or(first)
                        }
                    };
                    let (ea, eb) = (&self.edges[a.from as usize], &self.edges[b.from as usize]);
                    let fixed = ea.bridge || ea.tunnel || eb.bridge || eb.tunnel;
                    if fixed {
                        // Lane ends already carry the lift that draping adds.
                        line.iter_mut().for_each(|p| p[2] -= 0.06);
                    }
                    self.drape(city, &mut line, fixed);
                    let l = length(&line);
                    let slot = self.junctions[j].turns.len() as u32;
                    self.shut += u32::from(closed);
                    let (class, level) = (a.class.max(b.class), a.level.max(b.level));
                    let base = Path { from, to, junction: j as u32, slot, bend, class, level, closed, ..blank(Way::Turn) };
                    let id = self.push(&line, 0.0, l, base);
                    self.junctions[j].turns.push(id);
                }
                self.paths[from as usize].to = first;
                self.paths[from as usize].turns = self.paths.len() as u32 - first;
            }
            let turns = &self.junctions[j].turns;
            let n = turns.len();
            let (mut conflict, mut since, mut until) = (vec![0; n * n], vec![0.0; n * n], vec![0.0; n * n]);
            for a in 0..n {
                for b in 0..a {
                    let (p, q) = (&self.paths[turns[a] as usize], &self.paths[turns[b] as usize]);
                    // Bodies swing wide in a bend, a bus's most of all.
                    let bent = p.bend.abs().max(q.bend.abs()) > 0.2;
                    let (side, bus) = if bent { (3.0, 4.8) } else { (2.45, 2.9) };
                    let met = if p.from == q.from {
                        // Out of one lane the one follows the other. They may still meet again once they have parted.
                        self.parted(turns[a], turns[b]).and_then(|apart| self.near(turns[a], turns[b], side, bus, apart))
                    } else {
                        self.near(turns[a], turns[b], side, bus, [0; 2])
                    };
                    let Some((level, first, mut last)) = met else { continue };
                    if p.to == q.to {
                        // Where the two have become one, cars follow each other as on a lane, and nothing is left to take turns for.
                        let one = self.as_one(turns[a], turns[b]);
                        last = [last[0].min(p.len - one + JOINED), last[1].min(q.len - one + JOINED)];
                    }
                    conflict[a * n + b] = level;
                    conflict[b * n + a] = level;
                    [since[a * n + b], since[b * n + a]] = first;
                    [until[a * n + b], until[b * n + a]] = last;
                }
            }
            let here = &mut self.junctions[j];
            (here.conflict, here.since, here.until) = (conflict, since, until);
        }
    }

    /// The first sample of each of two turns out of one lane that is clear of the other turn, if there is one.
    fn parted(&self, a: u32, b: u32) -> Option<[u32; 2]> {
        // As far apart as buses must be.
        const CLEAR: f32 = 4.8;
        let (p, q) = (&self.paths[a as usize], &self.paths[b as usize]);
        let away = |x: P3, o: &Path| (0..o.n).all(|k| dist(flat(x), flat(self.points[(o.start + k) as usize])) > CLEAR);
        let first = |p: &Path, o: &Path| (0..p.n).find(|i| away(self.points[(p.start + i) as usize], o));
        Some([first(p, q)?, first(q, p)?])
    }

    /// The last metres that two turns into one lane have in common.
    pub(crate) fn as_one(&self, a: u32, b: u32) -> f32 {
        const ONE: f32 = 0.8;
        let (l, m) = (self.paths[a as usize].len, self.paths[b as usize].len);
        let mut rest = 0.0;
        while rest < l.min(m) && dist(flat(self.at(a, l - rest)), flat(self.at(b, m - rest))) < ONE {
            rest += 1.0;
        }
        rest.min(l).min(m)
    }

    /// Do two turns get in each other's way from the samples `begin` of each on? 1 if only when one is a bus, 2 for any car, and
    /// how far along each that first and last happens. Where they run alongside, `side` and `bus` metres apart is enough;
    /// where they do not it takes more.
    fn near(&self, a: u32, b: u32, side: f32, bus: f32, begin: [u32; 2]) -> Option<(u8, [f32; 2], [f32; 2])> {
        const CROSSING: f32 = 3.0;
        const CROSSING_BUS: f32 = 4.8;
        let (p, q) = (&self.paths[a as usize], &self.paths[b as usize]);
        let mut found: Option<(u8, [f32; 2], [f32; 2])> = None;
        for i in begin[0]..p.n {
            let x = self.points[(p.start + i) as usize];
            let mut k = begin[1];
            while k < q.n {
                let y = self.points[(q.start + k) as usize];
                let d = dist(flat(x), flat(y));
                if d < CROSSING_BUS && (x[2] - y[2]).abs() < 3.0 {
                    let (s, t) = (i as f32 * p.ds, k as f32 * q.ds);
                    let athwart = dot(self.along(a, s), self.along(b, t)).abs() < 0.97;
                    let level = u8::from(d < bus || athwart) + u8::from(d < side || (d < CROSSING && athwart));
                    if level > 0 {
                        found = Some(found.map_or((level, [s, t], [s, t]), |f| (f.0.max(level), [f.1[0], f.1[1].min(t)], [s, f.2[1].max(t)])));
                    }
                }
                // No sample can be reached sooner than the distance to it.
                k += (((d - CROSSING_BUS) / q.ds) as u32).max(1);
            }
        }
        found
    }

    /// Pairs of paths, this one and another, that run through each other without a shared crossing: they cannot both carry cars.
    fn overlaps(&self, near: &Near, i: u32, hits: &mut Vec<(u32, u32)>) {
        const APART: f32 = 2.2;
        // Bodies swing wide in a turn.
        const TURNING: f32 = 2.55;
        let o = &self.paths[i as usize];
        if o.way == Way::Centre {
            return;
        }
        let mut last = (NONE, NONE);
        for k in o.start..o.start + o.n {
            let x = self.points[k as usize];
            let at = Near::key(flat(x));
            for (dx, dy) in [(0, 0), (1, 0), (1, 1), (0, 1), (-1, 1)] {
                for (q, m) in near.at((at.0 + dx, at.1 + dy)) {
                    let pair = (i.min(q), i.max(q));
                    if q == i || pair == last {
                        continue;
                    }
                    let y = self.points[m as usize];
                    let turning = o.way == Way::Turn || self.paths[q as usize].way == Way::Turn;
                    let close = dist(flat(x), flat(y)) < if turning { TURNING } else { APART };
                    if close && (x[2] - y[2]).abs() < 3.0 && self.strangers(pair.0, pair.1) {
                        last = pair;
                        hits.push(pair);
                    }
                }
            }
        }
    }

    fn close(&mut self, mut hits: Vec<(u32, u32)>) {
        hits.sort_unstable();
        hits.dedup();
        let below = |lane: u32| self.edges[self.paths[lane as usize].from as usize].tunnel;
        let below: Vec<bool> = self
            .paths
            .iter()
            .enumerate()
            .map(|(i, p)| if p.way == Way::Turn { below(p.from) || below(p.to) } else { p.way == Way::Lane && below(i as u32) })
            .collect();
        // Nobody sees a tunnel. Else the street that matters less gives way; a turn before a lane at the same crossing.
        for (a, b) in hits {
            let (p, q) = (&self.paths[a as usize], &self.paths[b as usize]);
            if p.closed || q.closed {
                continue;
            }
            let weight = |p: &Path, i: u32| (below[i as usize], p.way == Way::Turn, p.class, std::cmp::Reverse(p.len as u32), i);
            let loser = if weight(p, a) > weight(q, b) { a } else { b };
            self.paths[loser as usize].closed = true;
            self.shut += 1;
        }
    }

    /// Neither joined end to end, nor sharing a crossing that already makes them take turns.
    fn strangers(&self, a: u32, b: u32) -> bool {
        let (p, q) = (&self.paths[a as usize], &self.paths[b as usize]);
        match (p.way, q.way) {
            (Way::Turn, Way::Turn) => p.junction != q.junction,
            (Way::Lane, Way::Turn) => q.from != a && q.to != a,
            (Way::Turn, Way::Lane) => p.from != b && p.to != b,
            _ => true,
        }
    }

    /// Marks the lanes from which a car can go on for ever, or leave the loaded streets by an exit
    /// that the player could not see them wait at.
    pub fn prune(&mut self, player: P3) {
        for p in &mut self.paths {
            p.good = p.way != Way::Centre && !p.closed;
            // Too short a lane would never have room for one.
            p.bus = p.good && p.wide && (p.way == Way::Turn || p.len >= SIZE[3][0] + 2.0 * GAP);
        }
        for i in 0..self.paths.len() {
            if self.paths[i].exit && dist(flat(self.at(i as u32, f32::MAX)), flat(player)) < EXIT_SEEN {
                self.paths[i].good = false;
                self.paths[i].bus = false;
            }
        }
        let mut changed = true;
        while changed {
            changed = false;
            for i in 0..self.paths.len() {
                let p = &self.paths[i];
                if !p.good {
                    continue;
                }
                let (good, bus) = if p.way == Way::Turn {
                    let to = &self.paths[p.to as usize];
                    (to.good, to.bus)
                } else if p.exit {
                    (true, true)
                } else {
                    let next = &self.paths[p.to as usize..(p.to + p.turns) as usize];
                    (next.iter().any(|t| t.good), next.iter().any(|t| t.bus))
                };
                if !good || (p.bus && !bus) {
                    let p = &mut self.paths[i];
                    p.good &= good;
                    p.bus &= bus && good;
                    changed = true;
                }
            }
        }
    }

    /// Tries every turn with a bus's body and closes to buses those that sweep over a
    /// neighbouring lane or over the kerb where people stand and walk.
    fn swing_buses(&mut self, j: usize) {
        let [long, wide, base, _] = SIZE[3];
        {
            let turns = self.junctions[j].turns.clone();
            let mut lanes: Vec<u32> = turns.iter().flat_map(|t| [self.paths[*t as usize].from, self.paths[*t as usize].to]).collect();
            lanes.sort_unstable();
            lanes.dedup();
            let ends = &self.junctions[j].ends;
            let mut kerbs: Vec<P2> = vec![];
            for (k, x) in ends.iter().enumerate() {
                let y = &ends[(k + 1) % ends.len()];
                // Both kerbs of the corner between this street and the next one clockwise.
                let stand = |e: &End, hand: f32| self.beside(e.edge, self.corner(e.edge, e.at_b), if e.at_b { -hand } else { hand }, 0.3);
                let (a, b) = (stand(x, 1.0), stand(y, -1.0));
                kerbs.extend([a, b]);
                // Someone cutting the corner walks the line between them, unless the streets are nearly in line.
                if ends.len() > 2 {
                    kerbs.extend([0.25, 0.5, 0.75].map(|t| add(a, mul(sub(b, a), t))));
                }
            }
            for t in turns {
                let p = self.paths[t as usize].clone();
                if !self.paths[p.from as usize].wide || !self.paths[p.to as usize].wide {
                    self.paths[t as usize].wide = false;
                    continue;
                }
                if p.bend.abs() < 0.12 {
                    continue;
                }
                let start = self.paths[p.from as usize].len;
                let at = |s: f32| {
                    flat(if s < 0.0 {
                        self.at(p.from, start + s)
                    } else if s <= p.len {
                        self.at(t, s)
                    } else {
                        self.at(p.to, s - p.len)
                    })
                };
                let mut fits = true;
                let mut s = -long;
                while fits && s < p.len {
                    let (r, f) = (at(s + (long - base) * 0.5), at(s + (long + base) * 0.5));
                    let body = (mul(add(r, f), 0.5), heading(sub(f, r)), long * 0.5, wide * 0.5 + 0.15);
                    fits &= !kerbs.iter().any(|k| overlap(body, (*k, 0.0, 0.25, 0.25)) > 0.0);
                    for &l in lanes.iter().filter(|l| **l != p.from && **l != p.to) {
                        let lane = &self.paths[l as usize];
                        let ends_here = lane.junction == j as u32;
                        for k in 0..4 {
                            let d = 1.5 + 3.0 * k as f32;
                            let d = if ends_here { lane.len - d } else { d };
                            let q = flat(self.at(l, d));
                            fits &= dist(q, body.0) > 9.0 || overlap(body, (q, heading(self.along(l, d)), 1.6, 1.02)) == 0.0;
                        }
                    }
                    s += 0.8;
                }
                self.paths[t as usize].wide = fits;
            }
        }
    }

    /// Speeds from how sharply each path bends, held low enough before each bend.
    fn pace(&mut self, i: usize) {
        {
            let p = self.paths[i].clone();
            let at = |k: u32| flat(self.points[(p.start + k.min(p.n - 1)) as usize]);
            let mut next = f32::MAX;
            for k in (0..p.n).rev() {
                let (a, b, c) = (at(k.saturating_sub(1)), at(k), at(k + 1));
                let bend = if k == 0 || k + 1 >= p.n {
                    0.0
                } else {
                    let (u, w) = (sub(b, a), sub(c, b));
                    cross(u, w).atan2(dot(u, w)).abs()
                };
                let v = (BEND * p.ds / bend.max(1e-4)).sqrt().clamp(1.8, CRUISE[p.class.min(4) as usize]);
                next = v.min((next * next + 2.0 * BRAKE * p.ds).sqrt());
                self.speed[(p.start + k) as usize] = next;
            }
        }
    }

    /// Does a car drive over a place where people walk? Only where one of the two streets is a bridge: the ground knows of all others.
    /// `corner` is the street at whose corner that place is: what passes at its own crossing at the same height is no bridge above or beneath it.
    pub(crate) fn driven_over(&self, near: &Near, bridge: bool, corner: Option<&Edge>, p: P2, z: f32) -> bool {
        const PASSING: f32 = 1.7;
        let at = Near::key(p);
        let around = (-1..=1).flat_map(|dx| (-1..=1).map(move |dy| (at.0 + dx, at.1 + dy)));
        around.flat_map(|at| near.at(at)).any(|(q, point)| {
            let q = &self.paths[q as usize];
            let of = if q.way == Way::Turn { [q.from, q.to].map(|l| self.paths[l as usize].from) } else { [q.from; 2] }.map(|e| &self.edges[e as usize]);
            if q.closed || !(bridge || of.iter().any(|e| e.bridge)) {
                return false;
            }
            let meet = |e: &Edge| [e.a, e.b].iter().any(|n| of.iter().any(|o| [o.a, o.b].contains(n)));
            // Only the two pieces beside that point: a lane may be a kilometre long.
            (point.max(q.start + 1)..=(point + 1).min(q.start + q.n - 1)).any(|k| {
                let (a, b) = (self.points[k as usize - 1], self.points[k as usize]);
                let d = sub(flat(b), flat(a));
                let t = (dot(sub(p, flat(a)), d) / dot(d, d).max(1e-9)).clamp(0.0, 1.0);
                let height = (lerp(a[2], b[2], t) - z).abs();
                dist(p, add(flat(a), mul(d, t))) < PASSING && height < 2.5 && !(height < 0.5 && corner.is_some_and(meet))
            })
        })
    }

    /// Opens a pavement where most of it is clear of buildings and of other streets, and none of it is driven over.
    fn pavements(&mut self, city: &City, near: &Near, i: usize) {
        /// So many metres of a pavement belong to its corner.
        const AT_A_CORNER: f32 = 4.5;
        {
            let e = &self.edges[i];
            if e.inner || !(1..=3).contains(&e.class) || e.tunnel {
                return;
            }
            let (l, c) = (self.paths[e.centre as usize].len, e.centre);
            let mut open = [false; 2];
            for (side, o) in open.iter_mut().enumerate() {
                let (mut clear, mut all) = (0, 0);
                let (from, to) = (self.corner(i as u32, false), self.corner(i as u32, true));
                let (mut s, mut driven) = (from, false);
                while s < to && !driven {
                    let p = self.beside(i as u32, s, if side == 0 { 1.0 } else { -1.0 }, 1.0);
                    let e = &self.edges[i];
                    driven = self.driven_over(near, e.bridge, ((s - from).min(to - s) < AT_A_CORNER).then_some(e), p, self.at(c, s)[2]);
                    s += 3.0;
                }
                let mut s = 2.0;
                while s < l {
                    let p = self.beside(i as u32, s, if side == 0 { 1.0 } else { -1.0 }, 1.0);
                    let z = self.at(c, s)[2];
                    clear += u32::from(city.inside_building(p[0], p[1]).is_none() && !in_street(city, p, z));
                    all += 1;
                    s += 6.0;
                }
                *o = all > 0 && clear * 10 >= all * 8 && c != NONE && !driven;
            }
            self.edges[i].walk = open;
        }
    }

    /// Whether people can wait at both kerbs to cross at the ends of a street.
    fn cross_here(&mut self, city: &City, near: &Near, i: usize) {
        /// Nearer than this to its way a car passes over somebody at the kerb, with its side or, in a bend, a corner.
        const OVER: f32 = 1.3;
        {
            if self.edges[i].inner {
                return;
            }
            for at_b in [false, true] {
                let s = self.corner(i as u32, at_b);
                // Not where the cars change sides: they are in the middle of it there.
                self.edges[i].cross[at_b as usize] = !self.edges[i].swap[at_b as usize]
                    && [1.0, -1.0].iter().all(|side| {
                        let p = self.beside(i as u32, s, *side, KERB);
                        let z = city.ground(p[0], p[1]).unwrap_or(0.0);
                        let street = self.at(self.edges[i].centre, s)[2];
                        city.inside_building(p[0], p[1]).is_none()
                            && !in_street(city, p, street)
                            && !self.passed(near, p, OVER, |z| (z - street).abs() < 2.5)
                            && dist(city.push_out(p[0], p[1], z, 0.35), p) < 0.02
                    });
            }
        }
    }

    /// A place on the pavement `inset` metres in from the kerb, right (`side` 1) or left (-1) of a to b.
    pub fn beside(&self, edge: u32, s: f32, side: f32, inset: f32) -> P2 {
        let e = &self.edges[edge as usize];
        add(flat(self.at(e.centre, s)), mul(right(self.along(e.centre, s)), side * (e.half + inset)))
    }
    /// Where walkers turn off or cross at one end of an edge, metres from a. Where only the cars change sides the pavement goes on.
    pub fn corner(&self, edge: u32, at_b: bool) -> f32 {
        let e = &self.edges[edge as usize];
        let (l, t) = (self.paths[e.centre as usize].len, if e.swap[at_b as usize] { 0.5 } else { (e.trim[at_b as usize] - CROSSWALK).max(0.5) });
        if at_b { l - t } else { t }
    }

    pub(crate) fn kerbside(&mut self, city: &City, seed: u32, i: usize) {
        {
            let e = &self.edges[i];
            let l = self.paths[e.centre as usize].len;
            for side in 0..2 {
                if !e.park[side] || e.inner || e.bridge || e.tunnel {
                    continue;
                }
                let sign = if side == 0 { 1.0 } else { -1.0 };
                let mut s = e.trim[0] + 6.0;
                while s < l - e.trim[1] - 6.0 {
                    let p = self.beside(i as u32, s, sign, -(PARKED * 0.5));
                    let d = self.along(e.centre, s);
                    // Parked the way the near lane runs.
                    let with = if e.oneway != 0 { e.oneway as f32 } else { sign * e.hand() };
                    let f = mul(d, with);
                    let hash = mix((((p[0] * 2.0) as i64 as u64) << 32) ^ ((p[1] * 2.0) as i64 as u64 & 0xffff_ffff) ^ ((seed as u64) << 17));
                    let straight = dot(self.along(e.centre, s - 4.0), self.along(e.centre, s + 4.0)) > 0.985;
                    let z = |k: f32| city.ground(p[0] + f[0] * k, p[1] + f[1] * k);
                    if straight
                        && hash % 100 < 45
                        && city.inside_building(p[0], p[1]).is_none()
                        && let Some((back, front)) = z(-1.4).zip(z(1.4))
                    {
                        self.slots.push(Slot { pos: [p[0], p[1], (back + front) * 0.5 + 0.06], heading: heading(f), pitch: (front - back).atan2(2.8), hash });
                    }
                    s += 6.6;
                }
            }
        }
    }
    /// Not where another street's cars would pass.
    pub(crate) fn clear(&self, near: &Near, c: &Slot) -> bool {
        [-1.6, 0.0, 1.6].iter().all(|k| !self.passed(near, add(flat(c.pos), mul(facing(c.heading), *k)), 1.95, |_| true))
    }
    /// Does a lane or turn pass nearer than `most` to a place, at such a height?
    fn passed(&self, near: &Near, q: P2, most: f32, height: impl Fn(f32) -> bool) -> bool {
        // Samples of a path are at most 3 m apart, so one of them lies in the squares around a place that the path passes.
        debug_assert!(most * most + 1.5 * 1.5 < Near::SIDE * Near::SIDE);
        let at = Near::key(q);
        let mut last = NONE;
        (-1..=1).flat_map(|dx| (-1..=1).map(move |dy| (at.0 + dx, at.1 + dy))).flat_map(|at| near.at(at)).any(|(i, _)| {
            i != std::mem::replace(&mut last, i) && !self.paths[i as usize].closed && {
                let (s, away) = self.nearest(i, q);
                away < most && height(self.at(i, s)[2])
            }
        })
    }
}

/// The lanes into and out of each crossing, its inner streets, and where those begin and end.
#[derive(Clone, Debug, Default)]
pub(crate) struct Ways {
    pub into: Vec<Vec<u32>>,
    pub out: Vec<Vec<u32>>,
    pub inner: Vec<Vec<u32>>,
    ends: HashMap<u32, (P2, P2)>,
    /// Gets no turns: with it the crossings would be more than `TOIL`.
    barred: Vec<bool>,
}

/// Which points of lanes and turns lie in each square of the ground.
#[derive(Clone, Debug, Default)]
pub(crate) struct Near {
    first: HashMap<(i32, i32), u32, BuildHasherDefault<Quick>>,
    /// The path of each point, and the next point in the same square.
    all: Vec<(u32, u32)>,
}
impl Near {
    const SIDE: f32 = 4.0;
    fn key(p: P2) -> (i32, i32) {
        ((p[0] / Self::SIDE).floor() as i32, (p[1] / Self::SIDE).floor() as i32)
    }
    pub(crate) fn put(&mut self, net: &Net, i: u32) {
        let p = &net.paths[i as usize];
        for k in p.start..p.start + p.n {
            let next = if p.way == Way::Centre { NONE } else { self.first.insert(Self::key(flat(net.points[k as usize])), k).unwrap_or(NONE) };
            self.all.push((i, next));
        }
    }
    /// Path and point.
    fn at(&self, square: (i32, i32)) -> impl Iterator<Item = (u32, u32)> {
        let mut k = self.first.get(&square).copied().unwrap_or(NONE);
        std::iter::from_fn(move || {
            let &(i, next) = self.all.get(k as usize)?;
            Some((i, std::mem::replace(&mut k, next)))
        })
    }
}
/// Squares need no defence against a hostile choice of keys.
#[derive(Clone, Debug, Default)]
struct Quick(u64);
impl Hasher for Quick {
    fn write(&mut self, bytes: &[u8]) {
        bytes.iter().for_each(|b| self.write_i32(*b as i32));
    }
    fn write_i32(&mut self, v: i32) {
        self.0 = mix(self.0 ^ v as u32 as u64);
    }
    fn finish(&self) -> u64 {
        self.0
    }
}

/// The network of some blocks, made in steps: for a neighbourhood it takes far longer than a picture may.
#[derive(Clone, Debug)]
pub struct Making {
    blocks: Vec<CellKey>,
    seed: u32,
    pub(crate) stage: Stage,
    /// The next street, crossing or path of the stage.
    next: usize,
    pub net: Net,
    gather: Gather,
    joined: Joined,
    ways: Ways,
    near: Near,
    hits: Vec<(u32, u32)>,
    /// How many places for parked cars have been found clear; they stand first, in their order.
    kept: usize,
    /// The number of each node of the streets for people on foot.
    foot: HashMap<i64, u32>,
}
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Stage {
    Gather,
    Pieces,
    Chain,
    Cross,
    Ends,
    Lanes,
    Turns,
    Squares,
    Overlaps,
    Buses,
    Pace,
    Pavements,
    Crossings,
    Kerbs,
    Clear,
    OnFoot,
    Mouths,
    Whole,
}
/// How much is done in a sixtieth of a second: about a millisecond. The weights below are what a point, a turn and so on
/// took in Austin, in fortieths of a microsecond on one machine; only their proportions matter.
const WORK: f32 = 40_000.0;
/// Weight of what cannot be divided, which takes up to some milliseconds: at 60 pictures a second nothing
/// more is begun in the same one.
const ALL: usize = WORK as usize;

impl Making {
    pub fn new(mut blocks: Vec<CellKey>, seed: u32) -> Self {
        // The same network whichever block came first.
        blocks.sort_unstable();
        Self {
            blocks,
            seed,
            stage: Stage::Gather,
            next: 0,
            net: Net::default(),
            gather: Gather::default(),
            joined: Joined::default(),
            ways: Ways::default(),
            near: Near::default(),
            hits: vec![],
            kept: 0,
            foot: HashMap::new(),
        }
    }
    /// Does the work of that many seconds, and says when the network is whole. The blocks must be the same at every step.
    pub fn step(&mut self, city: &City, seconds: f32) -> bool {
        let mut left = (WORK * 60.0 * seconds) as isize;
        while left > 0 && self.stage != Stage::Whole {
            left -= self.one(city) as isize;
        }
        self.stage == Stage::Whole
    }
    /// Does the next street, crossing or path, and says about how long that took.
    fn one(&mut self, city: &City) -> usize {
        let (i, net) = (self.next, &mut self.net);
        self.next += 1;
        let points = |net: &Net, i: usize| net.paths[net.edges[i].centre as usize].n as usize;
        let then = match self.stage {
            Stage::Gather => {
                if let Some(n) = self.gather.road(city, &self.blocks, i) {
                    return 8 * n;
                }
                Stage::Pieces
            }
            // These few go over everything at once, so each gets a step of its own.
            Stage::Pieces => {
                self.joined = std::mem::take(&mut self.gather).pieces(city, &self.blocks);
                self.go_on(Stage::Chain);
                return ALL;
            }
            Stage::Chain => {
                let Joined { pieces, up, .. } = &mut self.joined;
                net.chain(std::mem::take(pieces), up.len());
                net.sink(city);
                self.go_on(Stage::Cross);
                return ALL;
            }
            Stage::Cross => {
                if !net.cross(&mut self.joined.up, &self.joined.open) || i == 11 {
                    self.go_on(Stage::Ends);
                }
                return ALL;
            }
            Stage::Ends => {
                let Joined { open, ids, up, .. } = std::mem::take(&mut self.joined);
                let home = net.ends(up, &open);
                net.lights(city, &ids, &home);
                self.go_on(Stage::Lanes);
                return ALL;
            }
            Stage::Lanes if i < net.edges.len() => {
                net.lanes(city, i);
                return 6 * points(net, i);
            }
            Stage::Lanes => {
                self.ways = net.ways();
                Stage::Turns
            }
            Stage::Turns if i < net.junctions.len() => {
                net.connect(city, &self.ways, i);
                return 140 * (1 + net.junctions[i].turns.len());
            }
            Stage::Turns => Stage::Squares,
            Stage::Squares if i < net.paths.len() => {
                self.near.put(net, i as u32);
                return net.paths[i].n as usize;
            }
            Stage::Squares => Stage::Overlaps,
            Stage::Overlaps if i < net.paths.len() => {
                net.overlaps(&self.near, i as u32, &mut self.hits);
                return 6 * net.paths[i].n as usize;
            }
            Stage::Overlaps => {
                net.close(std::mem::take(&mut self.hits));
                Stage::Buses
            }
            Stage::Buses if i < net.junctions.len() => {
                net.swing_buses(i);
                return 35 * (1 + net.junctions[i].turns.len());
            }
            Stage::Buses => {
                net.speed = vec![0.0; net.points.len()];
                Stage::Pace
            }
            Stage::Pace if i < net.paths.len() => {
                net.pace(i);
                return net.paths[i].n as usize;
            }
            Stage::Pace => Stage::Pavements,
            Stage::Pavements if i < net.edges.len() => {
                net.pavements(city, &self.near, i);
                return 36 * points(net, i);
            }
            Stage::Pavements => Stage::Crossings,
            Stage::Crossings if i < net.edges.len() => {
                net.cross_here(city, &self.near, i);
                return 250;
            }
            Stage::Crossings => Stage::Kerbs,
            Stage::Kerbs if i < net.edges.len() => {
                net.kerbside(city, self.seed, i);
                return 2 * points(net, i);
            }
            Stage::Kerbs => Stage::Clear,
            Stage::Clear if i < net.slots.len() => {
                if net.clear(&self.near, &net.slots[i]) {
                    net.slots.swap(self.kept, i);
                    self.kept += 1;
                }
                return 130;
            }
            Stage::Clear => {
                net.slots.truncate(self.kept);
                if self.blocks.iter().filter_map(|&b| city.cell(b)).all(|c| c.paths.is_empty()) { Stage::Whole } else { Stage::OnFoot }
            }
            // Last, so that nothing before can tell whether there are any.
            Stage::OnFoot => {
                if let Some(n) = net.foot_street(city, &self.blocks, &mut self.foot, i) {
                    return 8 * n;
                }
                Stage::Mouths
            }
            Stage::Mouths if i < net.foot.lanes.len() => {
                net.foot_mouths(city, &self.near, i);
                return 250 + net.edges.len() / 4 + 20 * net.paths[net.foot.lanes[i].path as usize].n as usize;
            }
            Stage::Mouths => Stage::Whole,
            Stage::Whole => Stage::Whole,
        };
        self.go_on(then);
        1
    }
    fn go_on(&mut self, stage: Stage) {
        (self.stage, self.next) = (stage, 0);
    }
}

/// On the carriageway of a street at about height `z`?
pub fn in_street(city: &City, p: P2, z: f32) -> bool {
    let (Some(top), Some(ground)) = (city.surface(p[0], p[1], z), city.ground(p[0], p[1])) else { return false };
    (0.01..0.1).contains(&(top - ground))
}

pub(crate) fn blank(way: Way) -> Path {
    Path {
        way,
        start: 0,
        n: 0,
        ds: 1.0,
        len: 0.0,
        bounds: [0.0; 4],
        from: NONE,
        to: NONE,
        turns: 0,
        junction: NONE,
        slot: 0,
        forward: true,
        index: 0,
        lanes: 1,
        class: 4,
        level: 0,
        good: false,
        closed: false,
        exit: false,
        wide: true,
        bus: false,
        bend: 0.0,
    }
}

/// Half the width a street needs clear of others beside a crossing.
fn reach(e: &Edge) -> f32 {
    e.half.clamp(2.4, 9.0)
}

fn round_ends(line: &[P3]) -> Vec<P3> {
    round(line, 6.0)
}

/// Out to the kerb, round, and back.
fn about_turn(a: P3, d: P2, b: P3, hand: f32) -> Vec<P3> {
    const R: f32 = 3.4;
    let side = mul(right(d), hand);
    let middle = mul(add(flat(a), flat(b)), 0.5);
    let ahead = add(middle, mul(d, 6.0));
    let mut out = vec![];
    let (out_by, home_by) = (add(ahead, mul(side, R)), sub(ahead, mul(side, R)));
    curve(flat(a), d, 2.4, out_by, d, 2.4, 5, |p, k| out.push([p[0], p[1], lerp(a[2], b[2], k * 0.3)]));
    for i in 1..10 {
        let (s, c) = (i as f32 * std::f32::consts::PI / 10.0).sin_cos();
        let p = add(ahead, add(mul(side, R * c), mul(d, R * s)));
        out.push([p[0], p[1], lerp(a[2], b[2], 0.3 + 0.04 * i as f32)]);
    }
    let home = mul(d, -1.0);
    curve(home_by, home, 2.4, flat(b), home, 2.4, 5, |p, k| out.push([p[0], p[1], lerp(a[2], b[2], 0.7 + 0.3 * k)]));
    out
}

/// From a lane's end to another's start: along the first, round where they would meet, along the second.
fn turn_line(a: P3, da: P2, b: P3, db: P2, via: &[(P2, P2)]) -> Vec<P3> {
    let mut lines: Vec<(P2, P2)> = vec![(flat(a), da)];
    lines.extend_from_slice(via);
    lines.push((flat(b), db));
    let mut corners = vec![flat(a)];
    let mut ok = true;
    for w in lines.windows(2) {
        let ((p, u), (q, d)) = (w[0], w[1]);
        let c = cross(u, d);
        if c.abs() < 0.3 {
            // Nearly in line: no corner, unless they are set apart sideways.
            ok &= cross(u, sub(q, p)).abs() < 0.8 || lines.len() == 2;
            continue;
        }
        let m = add(p, mul(u, cross(sub(q, p), d) / c));
        let before = corners[corners.len() - 1];
        ok &= dot(sub(m, before), u) > 1.5;
        corners.push(m);
    }
    ok &= corners.len() > 1 && dot(sub(flat(b), corners[corners.len() - 1]), db) > 1.5;
    let total = dist(flat(a), flat(b)).max(1e-3);
    let mut out = vec![];
    if ok {
        corners.push(flat(b));
        let line: Vec<P3> = corners.iter().map(|p| [p[0], p[1], lerp(a[2], b[2], (dist(*p, flat(a)) / total).min(1.0))]).collect();
        // Half a leg at most goes to each bend, so the first and last legs may give all of theirs.
        out = if line.len() == 3 { bend_once(&line) } else { round(&line, 7.0) };
    } else {
        let (h, n) = (total * (0.36 + 0.1 * (1.0 - dot(da, db))), (total / 1.2).ceil().clamp(4.0, 40.0) as usize);
        curve(flat(a), da, h, flat(b), db, h, n, |p, k| out.push([p[0], p[1], lerp(a[2], b[2], k)]));
    }
    out
}

fn bend_once(line: &[P3]) -> Vec<P3> {
    let (a, m, b) = (flat(line[0]), flat(line[1]), flat(line[2]));
    let (u, d) = (unit(sub(m, a)), unit(sub(b, m)));
    let t = dist(a, m).min(dist(m, b)).min(9.0);
    let mut out = vec![];
    if dist(a, m) > t + 0.01 {
        out.push(line[0]);
    }
    let z = |p: P2| lerp(line[0][2], line[2][2], dist(p, a) / (dist(p, a) + dist(p, b)).max(1e-3));
    curve(sub(m, mul(u, t)), u, 0.6 * t, add(m, mul(d, t)), d, 0.6 * t, 12, |p, _| out.push([p[0], p[1], z(p)]));
    if dist(m, b) > t + 0.01 {
        out.push(line[2]);
    }
    out
}

/// The pieces of street between two nodes that matter, until they are joined.
#[derive(Clone, Debug, Default)]
struct Joined {
    pieces: Vec<Piece>,
    /// Does the street go on at this node, outside the blocks?
    open: Vec<bool>,
    ids: HashMap<i64, u32>,
    /// Leads to the crossing that a node has become part of.
    up: Vec<u32>,
}
/// The roads of the blocks, with a number for each node, whichever block it was read from.
#[derive(Clone, Debug, Default)]
struct Gather {
    ids: HashMap<i64, u32>,
    /// Ends cut at a block's border: place, level and number of the node.
    cuts: HashMap<(i32, i32), Vec<(P2, i8, u32)>>,
    open: Vec<bool>,
    /// Block and road, its points and their nodes.
    roads: Vec<((usize, usize), Vec<P3>, Vec<u32>)>,
    block: usize,
    /// Which road, counted over all blocks, is the first of this block.
    first: usize,
}
impl Gather {
    /// Reads the road of this number, and says about how long that took. None when there are no more.
    fn road(&mut self, city: &City, blocks: &[CellKey], number: usize) -> Option<usize> {
        // Cars in a tunnel go down through the ground above it, which will not do where that is water.
        let drowned = |r: &uni_city::Road| {
            r.tunnel
                && r.points.windows(2).any(|w| {
                    let n = (dist(flat(w[0]), flat(w[1])) / 8.0).clamp(1.0, 500.0) as usize;
                    (0..=n).map(|k| lerp3(w[0], w[1], k as f32 / n as f32)).any(|p| city.water(p[0], p[1]).is_some())
                })
        };
        let roads = loop {
            let roads = city.cell(*blocks.get(self.block)?).map_or(&[][..], |c| &c.roads);
            if number - self.first < roads.len() {
                break roads;
            }
            (self.block, self.first) = (self.block + 1, self.first + roads.len());
        };
        let r = &roads[number - self.first];
        if drowned(r) {
            return Some(r.points.len());
        }
        let Self { ids, cuts, open, .. } = self;
        let mut points: Vec<P3> = vec![];
        let mut nodes: Vec<u32> = vec![];
        for (p, id) in r.points.iter().zip(&r.nodes) {
            if !p.iter().all(|v| v.abs() < 1e5) {
                continue;
            }
            let fresh = open.len() as u32;
            let n = if *id >= 0 {
                *ids.entry(*id).or_insert(fresh)
            } else {
                // Cut at a cell border: the other half has a number of its own, so match by place.
                let (x, y) = (p[0].floor() as i32, p[1].floor() as i32);
                let found = (-1..=1).flat_map(|dx| (-1..=1).map(move |dy| (x + dx, y + dy))).filter_map(|k| cuts.get(&k)).flatten();
                let found = found
                    .filter(|c| c.1 == r.level && dist(c.0, flat(*p)) < 0.8)
                    .min_by(|a, b| dist(a.0, flat(*p)).total_cmp(&dist(b.0, flat(*p))))
                    .map(|c| c.2);
                found.unwrap_or_else(|| {
                    cuts.entry((x, y)).or_default().push((flat(*p), r.level, fresh));
                    fresh
                })
            };
            if n == fresh {
                open.push(*id < 0);
            }
            if points.last().is_some_and(|q: &P3| dist(flat(*q), flat(*p)) < 0.05) {
                if nodes.last() == Some(&n) {
                    continue;
                }
                // Two nodes in one place: keep both joined by leaving a hair between them.
                points.push([p[0] + 0.06, p[1], p[2]]);
            } else {
                points.push(*p);
            }
            nodes.push(n);
        }
        let n = r.points.len();
        if points.len() > 1 {
            self.roads.push(((self.block, number - self.first), points, nodes));
        }
        Some(n)
    }

    /// Cuts roads at every node that more than two half-streets share. Returns the pieces, which nodes
    /// are cut ends of the loaded area, and the number of each OSM node.
    fn pieces(self, city: &City, blocks: &[CellKey]) -> Joined {
        let Self { ids, mut open, roads, .. } = self;
        let mut uses = vec![0u32; open.len()];
        let mut end = vec![false; open.len()];
        for (_, _, nodes) in &roads {
            for (i, n) in nodes.iter().enumerate() {
                let tip = i == 0 || i + 1 == nodes.len();
                uses[*n as usize] += if tip { 1 } else { 2 };
                end[*n as usize] |= tip;
            }
        }
        let mut out = vec![];
        for ((block, road), points, nodes) in &roads {
            let Some((r, left)) = city.cell(blocks[*block]).and_then(|c| Some((c.roads.get(*road)?, c.left))) else { continue };
            let mut from = 0;
            for i in 1..nodes.len() {
                let n = nodes[i] as usize;
                if i + 1 < nodes.len() && uses[n] == 2 && !end[n] {
                    continue;
                }
                let half = if r.half_width.is_finite() { r.half_width.clamp(1.5, 20.0) } else { 3.0 };
                out.push(Piece {
                    points: points[from..=i].to_vec(),
                    a: nodes[from],
                    b: nodes[i],
                    half,
                    class: r.class.min(4),
                    oneway: r.oneway.signum(),
                    level: r.level,
                    bridge: r.bridge,
                    tunnel: r.tunnel,
                    left,
                });
                from = i;
            }
        }
        for (o, u) in open.iter_mut().zip(&uses) {
            *o &= *u == 1;
        }
        Joined { pieces: out, up: (0..open.len() as u32).collect(), open, ids }
    }
}
