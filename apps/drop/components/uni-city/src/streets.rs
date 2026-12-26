//! Street lines before and after they are cut up into cells: splitting at crossings, bridge decks, narrowing, clipping.
use crate::index::{Bins, F2, closest, dist2};
use crate::poly::P2;
use crate::{FOOT, PAVEMENT_WIDTH, Road, hash};
use std::cell::RefCell;
use std::cmp::Reverse;
use std::collections::{BinaryHeap, HashMap, HashSet};

/// Longest stretch of street between points, metres; bridge decks curve, so they get more.
const LONGEST: f64 = 16.0;
const LONGEST_DECK: f64 = 8.0;
/// Clear height given to each level of a bridge, metres. A guess: the data has levels, not heights.
const LEVEL_HEIGHT: f64 = 5.0;
/// Least half width of a carriageway between buildings, and of a street for people on foot.
pub(crate) const NARROWEST: f32 = 2.4;
const NARROWEST_ON_FOOT: f32 = 0.6;
/// How many metres of a bridge's own slope one metre of steps stands for: a flight rises by half its length at the most.
const STEEP: f64 = 11.0;
/// Room that a deck for people on foot leaves over a street it crosses, metres: for the tallest bus and some air.
const CLEAR: f64 = 4.5;
/// How steeply such a deck rises to that height: as gently as will do, at the most like steps.
const RISES: [f64; 5] = [0.1, 0.16, 0.25, 0.4, STAIRS];
const STAIRS: f64 = 0.6;
/// The most at which one comes down in front of a house. If it would have to be steeper, it leads into the house.
const TO_A_DOOR: f64 = 0.16;
/// How far outside a cell its uncut streets are kept.
const HALO: f64 = 30.0;
/// How far around its block a way gets all of its points, and is looked at for bridges that cross it. Beyond it nothing is drawn.
const AROUND: f64 = 3_000.0;

/// A street between two crossings, not yet cut at cell borders.
#[derive(Clone, Debug)]
pub(crate) struct Way {
    pub points: Vec<P2>,
    pub nodes: Vec<i64>,
    /// Metres from the start at each point.
    pub s: Vec<f64>,
    /// Ground, or the deck of a raised bridge.
    pub z: Vec<f32>,
    pub half: f32,
    pub width_known: bool,
    pub class: u8,
    pub oneway: i8,
    pub bridge: bool,
    pub tunnel: bool,
    pub level: i8,
    /// Steps from the ground up to a bridge: as steep as they have to be.
    pub stairs: bool,
    /// How far the crossing at each end reaches along this street; hugely negative where the street simply carries on.
    pub reach: [f64; 2],
}
impl Way {
    pub fn raised(&self) -> bool {
        self.bridge && self.level > 0 && !self.tunnel
    }
    pub fn length(&self) -> f64 {
        self.s.last().copied().unwrap_or(0.0)
    }
    pub fn height(&self, s: f64) -> f32 {
        let k = self.s.partition_point(|&v| v < s).clamp(1, self.s.len() - 1);
        let t = ((s - self.s[k - 1]) / (self.s[k] - self.s[k - 1]).max(1e-9)).clamp(0.0, 1.0) as f32;
        self.z[k - 1] + (self.z[k] - self.z[k - 1]) * t
    }
    /// Metres to the nearer crossing or dead end.
    pub fn to_end(&self, s: f64) -> f64 {
        (s - self.reach[0]).min(self.length() - s - self.reach[1]).clamp(0.0, 6553.0)
    }
    fn ends(&self) -> [i64; 2] {
        [self.nodes[0], self.nodes[self.nodes.len() - 1]]
    }
    /// Puts a point there, if there is none, so that the height can bend.
    fn bend_at(&mut self, s: f64) {
        let i = self.s.partition_point(|&v| v < s - 0.05);
        if i == 0 || i == self.s.len() || self.s[i] < s + 0.05 {
            return;
        }
        let (from, len) = (s - self.s[i - 1], self.s[i] - self.s[i - 1]);
        let (a, b) = (self.points[i - 1], self.points[i]);
        let id = made_up(&[self.nodes[i - 1] as u64, self.nodes[i] as u64, (from * 100.0).round() as u64, 1]);
        self.points.insert(i, [a[0] + (b[0] - a[0]) * from / len, a[1] + (b[1] - a[1]) * from / len]);
        self.nodes.insert(i, id);
        self.s.insert(i, s);
    }
}

/// Splits every way where three or more arms meet, so that each piece runs from crossing to crossing.
/// Streets for people on foot are also split where they meet one of the other `streets`.
pub(crate) fn split(ways: Vec<Way>, streets: &HashSet<i64>, block: [f64; 4]) -> Vec<Way> {
    let mut arms: HashMap<i64, u32> = HashMap::new();
    for w in ways.iter().filter(|w| !w.tunnel) {
        let last = w.nodes.len() - 1;
        for (i, &n) in w.nodes.iter().enumerate() {
            *arms.entry(n).or_default() += if i == 0 || i == last { 1 } else { 2 };
        }
    }
    let mut out = Vec::with_capacity(ways.len() * 2);
    for w in ways {
        let last = w.nodes.len() - 1;
        let mut from = 0;
        for i in 1..=last {
            if i < last && (w.tunnel || arms.get(&w.nodes[i]).copied().unwrap_or(0) < 3 && !streets.contains(&w.nodes[i])) {
                continue;
            }
            out.push(Way { points: w.points[from..=i].to_vec(), nodes: w.nodes[from..=i].to_vec(), ..w.bare() });
            from = i;
        }
    }
    for w in &mut out {
        w.refine(around(block));
    }
    // Reach of a crossing: the half width of the widest street that crosses, measured along this one.
    let mut meet: HashMap<i64, Vec<(usize, P2)>> = HashMap::new();
    for (k, w) in out.iter().enumerate().filter(|w| !w.1.tunnel) {
        let n = w.points.len();
        for (node, a, b) in [(w.nodes[0], w.points[0], w.points[1]), (w.nodes[n - 1], w.points[n - 1], w.points[n - 2])] {
            let l = (b[0] - a[0]).hypot(b[1] - a[1]).max(1e-9);
            meet.entry(node).or_default().push((k, [(b[0] - a[0]) / l, (b[1] - a[1]) / l]));
        }
    }
    for k in 0..out.len() {
        if out[k].tunnel {
            continue;
        }
        for (end, node) in out[k].ends().into_iter().enumerate() {
            let arms = &meet[&node];
            let n = out[k].points.len();
            let (a, b) = if end == 0 { (out[k].points[0], out[k].points[1]) } else { (out[k].points[n - 1], out[k].points[n - 2]) };
            let l = (b[0] - a[0]).hypot(b[1] - a[1]).max(1e-9);
            let d = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
            out[k].reach[end] = match arms.len() {
                1 => 0.0,
                2 => -1e6,
                _ => {
                    let half = out[k].half as f64;
                    let far = arms.iter().take(ARMS).filter_map(|&(o, e)| {
                        let (sin, cos) = ((d[0] * e[1] - d[1] * e[0]).abs(), (d[0] * e[0] + d[1] * e[1]).abs());
                        (sin > 0.35).then(|| (out[o].half as f64 + half * cos) / sin)
                    });
                    far.fold(0.0, f64::max)
                }
            };
        }
    }
    out
}

impl Way {
    fn bare(&self) -> Way {
        Way { points: Vec::new(), nodes: Vec::new(), s: Vec::new(), z: Vec::new(), ..*self }
    }
    /// Adds points along long segments, fewer and fewer outside of this box. Cells whose boxes both hold a place get the same ones there.
    fn refine(&mut self, near: [f64; 4]) {
        let most = if self.raised() { LONGEST_DECK } else { LONGEST };
        let (mut points, mut nodes) = (vec![self.points[0]], vec![self.nodes[0]]);
        for i in 1..self.points.len() {
            let (a, b) = (self.points[i - 1], self.points[i]);
            let parts = ((b[0] - a[0]).hypot(b[1] - a[1]) / most).ceil().max(1.0) as usize;
            let at = |k: usize| [0, 1].map(|c| a[c] + (b[c] - a[c]) * (k as f64 / parts as f64));
            // Half as far as it is to the box: no stretch out there comes near the block.
            let next = |k: usize| k + 1 + (beyond(at(k), near) / (2.0 * most)) as usize;
            let mut k = next(0);
            while k < parts {
                points.push(at(k));
                nodes.push(made_up(&[self.nodes[i - 1] as u64, self.nodes[i] as u64, k as u64]));
                k = next(k);
            }
            points.push(b);
            nodes.push(self.nodes[i]);
        }
        let mut sum = 0.0;
        self.s = points
            .iter()
            .enumerate()
            .map(|(i, p)| {
                if i > 0 {
                    sum += (p[0] - points[i - 1][0]).hypot(p[1] - points[i - 1][1]);
                }
                sum
            })
            .collect();
        (self.points, self.nodes) = (points, nodes);
    }
}

fn around([w, s, e, n]: [f64; 4]) -> [f64; 4] {
    [w - AROUND, s - AROUND, e + AROUND, n + AROUND]
}

/// Metres from a place to a box, none inside of it.
fn beyond(p: P2, [w, s, e, n]: [f64; 4]) -> f64 {
    (w - p[0]).max(p[0] - e).max(0.0).hypot((s - p[1]).max(p[1] - n).max(0.0))
}

/// Of the ways that begin at one node no more than these are looked at. The most in 51 recorded blocks is 11, in Tokyo.
const ARMS: usize = 200;

/// Which of these ways are more than a real block holds. Every step of a block's making compares streets with those beside them, so
/// what they cost is the sum over all spots of the square of how much lies there.
pub(crate) struct Crowd {
    near: [f64; 4],
    left: usize,
    squares: HashMap<[i32; 2], usize>,
}
impl Crowd {
    // The fullest of 51 recorded blocks, about 17 of them more or less whole, has 132,000 on foot, round a labyrinth in Venice, whose
    // alleys have 59,000. For cars it is 21,000, in Hong Kong. Those are wider.
    pub(crate) const ON_FOOT: usize = 1_000_000;
    pub(crate) const FOR_CARS: usize = 500_000;
    pub(crate) fn new(block: [f64; 4], most: usize) -> Self {
        Self { near: around(block), left: most, squares: HashMap::new() }
    }
    pub(crate) fn holds(&mut self, points: &[P2]) -> bool {
        let mut left = self.left;
        let mut own: HashMap<[i32; 2], usize> = HashMap::new();
        for w in points.windows(2) {
            let Some((from, to)) = within(w[0], w[1], self.near) else { continue };
            // One every 16 m, in squares of 32 m.
            let parts = ((to - from) * (w[1][0] - w[0][0]).hypot(w[1][1] - w[0][1]) / 16.0).ceil().max(1.0) as usize;
            for k in 0..parts {
                let t = from + (to - from) * k as f64 / parts as f64;
                let at = [0, 1].map(|c| ((w[0][c] + (w[1][c] - w[0][c]) * t) / 32.0).floor() as i32);
                let n = own.entry(at).or_default();
                let more = 2 * (*n + self.squares.get(&at).unwrap_or(&0)) + 1;
                if more > left {
                    return false;
                }
                (*n, left) = (*n + 1, left - more);
            }
        }
        self.left = left;
        own.into_iter().for_each(|(at, n)| *self.squares.entry(at).or_default() += n);
        true
    }
}

fn made_up(parts: &[u64]) -> i64 {
    -((hash(parts) >> 1) as i64) - 1
}

/// Narrows carriageways to the gap between buildings. Counts, among those that reach into `area`,
/// how many were narrowed and how many still touch a building.
pub(crate) fn narrow(ways: &mut [Way], walls: &[(F2, F2)], area: [f64; 4]) -> (usize, usize) {
    let bins = Bins::build(walls, false);
    let (mut narrowed, mut tight) = (0, 0);
    // No street is wide enough to touch a wall from outside of this box.
    let [w, s, e, n] = around(area);
    let mut near = [e, n, w, s];
    for p in walls.iter().flat_map(|l| [l.0, l.1]).map(|p| p.map(f64::from)) {
        near = [near[0].min(p[0] - 20.0), near[1].min(p[1] - 20.0), near[2].max(p[0] + 20.0), near[3].max(p[1] + 20.0)];
    }
    let near = [near[0].max(w), near[1].max(s), near[2].min(e), near[3].min(n)];
    for w in ways.iter_mut().filter(|w| !w.raised() && !w.tunnel) {
        let least = if w.class == FOOT { NARROWEST_ON_FOOT } else { NARROWEST };
        let mut gap = w.half + 0.1;
        // It gets no narrower than that, however close the next wall is. A millimetre less, for the rounding.
        let enough = least.min(w.half) - 1e-3;
        'way: for pair in w.points.windows(2) {
            let (a, b) = (pair[0], pair[1]);
            let steps = ((b[0] - a[0]).hypot(b[1] - a[1]) / 1.0).ceil().max(1.0) as usize;
            let Some((from, to)) = within(a, b, near) else { continue };
            for k in (from * steps as f64) as usize..=((to * steps as f64).ceil() as usize).min(steps) {
                let t = k as f64 / steps as f64;
                let p = [(a[0] + (b[0] - a[0]) * t) as f32, (a[1] + (b[1] - a[1]) * t) as f32];
                bins.near([p[0] - gap, p[1] - gap], [p[0] + gap, p[1] + gap], |i| {
                    let (u, v) = walls[i as usize];
                    gap = gap.min(dist2(p, closest(p, u, v).0).sqrt());
                    gap - 0.1 >= enough
                });
                if gap - 0.1 < enough {
                    break 'way;
                }
            }
        }
        let room = gap - 0.1;
        if room >= w.half - 1e-3 {
            continue;
        }
        if w.points.windows(2).any(|p| within(p[0], p[1], area).is_some()) {
            narrowed += 1;
            tight += (room < least) as usize;
        }
        w.half = room.max(least.min(w.half));
    }
    (narrowed, tight)
}

fn toward(a: P2, b: P2) -> P2 {
    let l = (b[0] - a[0]).hypot(b[1] - a[1]).max(1e-9);
    [(b[0] - a[0]) / l, (b[1] - a[1]) / l]
}

/// For each way that is a flight of steps up to a bridge, from where to where along it the steps go, metres: they begin at the
/// edge of the deck, not at its middle, which is where the way ends.
fn runs(ways: &[Way], streets: &[Way]) -> HashMap<usize, [f64; 2]> {
    // Which ways a bridge goes on from each end of a flight, and how wide it is to the side.
    let mut decks: HashMap<i64, Vec<(P2, f64)>> = ways.iter().filter(|w| w.stairs).flat_map(|w| w.ends()).map(|n| (n, Vec::new())).collect();
    if decks.is_empty() {
        return HashMap::new();
    }
    for w in streets.iter().chain(ways).filter(|w| w.raised() && !w.stairs) {
        let edge = f64::from(w.half + if (1..=3).contains(&w.class) { PAVEMENT_WIDTH } else { 0.0 });
        for (i, n) in w.nodes.iter().enumerate() {
            if let Some(d) = decks.get_mut(n) {
                let on = [i.checked_sub(1), Some(i + 1)].into_iter().flatten().filter_map(|k| w.points.get(k));
                d.extend(on.map(|b| (toward(w.points[i], *b), edge)));
            }
        }
    }
    let flights = ways.iter().enumerate().filter(|(_, w)| w.stairs);
    flights
        .map(|(k, w)| {
            let n = w.points.len();
            let lead = |node: i64, a: P2, b: P2| {
                let u = toward(a, b);
                // One that goes on straight ahead is left at once.
                let beside = decks[&node].iter().take(ARMS).filter(|(d, _)| u[0] * d[0] + u[1] * d[1] > -0.3);
                beside.map(|(d, edge)| edge / (u[0] * d[1] - u[1] * d[0]).abs().max(0.35)).fold(0.0, f64::max)
            };
            let ([a, b], len) = (w.ends(), w.length());
            let (from, to) = (lead(a, w.points[0], w.points[1]), lead(b, w.points[n - 1], w.points[n - 2]));
            // Something must be left to climb on.
            let fit = (0.7 * len / (from + to).max(1e-9)).min(1.0);
            (k, [from * fit, len - to * fit])
        })
        .collect()
}

/// Where a deck crosses a street: from where to where along it, metres, and how high it has to be there.
struct Over {
    way: usize,
    span: [f64; 2],
    z: f64,
}

/// The streets that a deck may cross, to be found by their place.
struct Below<'a> {
    streets: &'a [Way],
    /// Which node lies on which of them, and all of those nodes.
    on: HashSet<(i64, usize)>,
    nodes: HashSet<i64>,
    /// Street and point of each stretch.
    which: Vec<(usize, usize)>,
    bins: Bins,
}
impl<'a> Below<'a> {
    fn new(streets: &'a [Way], near: [f64; 4]) -> Self {
        let open = streets.iter().enumerate().filter(|(_, w)| !w.tunnel);
        let part = |a: P2, b: P2| {
            let at = |t: f64| [(a[0] + (b[0] - a[0]) * t) as f32, (a[1] + (b[1] - a[1]) * t) as f32];
            within(a, b, near).map(|(from, to)| (at(from), at(to)))
        };
        let (which, lines): (Vec<_>, Vec<_>) =
            open.flat_map(|(k, w)| (1..w.points.len()).filter_map(move |i| Some(((k, i), part(w.points[i - 1], w.points[i])?)))).unzip();
        let on: HashSet<_> = streets.iter().enumerate().filter(|(_, w)| !w.tunnel).flat_map(|(k, w)| w.nodes.iter().map(move |n| (*n, k))).collect();
        let nodes = on.iter().map(|o| o.0).collect();
        Self { streets, on, nodes, which, bins: Bins::build(&lines, false) }
    }
}

/// Every place where one of the decks crosses one of these streets that is not joined to it and does not lead over it.
///
/// With them the decks that were not looked at to their ends, since that is more than a block can hold.
fn crossed(ways: &[Way], below: &Below, ground: impl Fn(P2) -> f32) -> (Vec<Over>, HashSet<usize>) {
    // The fullest of 51 recorded blocks has 90 crossings, 8 of them on one deck.
    const TRIES: usize = 400_000;
    const MOST: usize = 900;
    const ON_ONE: usize = 90;
    let (mut out, mut many): (Vec<Over>, _) = (Vec::new(), HashSet::new());
    let flat = |p: P2| [p[0] as f32, p[1] as f32];
    let mut tries = 0;
    for (way, w) in ways.iter().enumerate().filter(|(_, w)| w.raised()) {
        let first = out.len();
        let joints: Vec<(i64, P2)> = w.nodes.iter().copied().zip(w.points.iter().copied()).filter(|(n, _)| below.nodes.contains(n)).collect();
        for i in 1..w.points.len() {
            if tries >= TRIES || out.len() >= MOST.min(first + ON_ONE) {
                break;
            }
            let (a, b) = (w.points[i - 1], w.points[i]);
            let d = [b[0] - a[0], b[1] - a[1]];
            let (lo, hi) = (flat([a[0].min(b[0]), a[1].min(b[1])]), flat([a[0].max(b[0]), a[1].max(b[1])]));
            below.bins.near(lo, hi, |line| {
                tries += 1;
                let (k, j) = below.which[line as usize];
                let street = &below.streets[k];
                let (c, e) = (street.points[j - 1], street.points[j]);
                let f = [e[0] - c[0], e[1] - c[1]];
                let turn = d[0] * f[1] - d[1] * f[0];
                let (t, u) = (((c[0] - a[0]) * f[1] - (c[1] - a[1]) * f[0]) / turn, ((c[0] - a[0]) * d[1] - (c[1] - a[1]) * d[0]) / turn);
                if !(0.0..=1.0).contains(&t) || !(0.0..=1.0).contains(&u) || street.raised() && street.level > w.level {
                    return tries < TRIES;
                }
                let at = [a[0] + d[0] * t, a[1] + d[1] * t];
                let top = f64::from(street.height(street.s[j - 1] + f[0].hypot(f[1]) * u));
                // Of two bridges on one level the one for cars may be the upper one, where there is room under it.
                if street.raised() && street.level == w.level && top - f64::from(ground(at)) > 0.7 * CLEAR {
                    return tries < TRIES;
                }
                let joined = joints.iter().any(|(n, p)| {
                    tries += 1;
                    (p[0] - at[0]).abs() < 0.1 && (p[0] - at[0]).hypot(p[1] - at[1]) < 0.1 && below.on.contains(&(*n, k))
                });
                if !joined {
                    let (long, wide) = (d[0].hypot(d[1]), f[0].hypot(f[1]));
                    let (sin, cos) = ((turn / (long * wide)).abs().max(0.2), ((d[0] * f[0] + d[1] * f[1]) / (long * wide)).abs());
                    let (s, reach) = (w.s[i - 1] + long * t, (street.half as f64 + w.half as f64 * cos) / sin);
                    out.push(Over { way, span: [s - reach, s + reach], z: top + CLEAR });
                }
                tries < TRIES && out.len() < MOST.min(first + ON_ONE)
            });
        }
        if tries >= TRIES || out.len() >= MOST.min(first + ON_ONE) {
            out.truncate(first);
            many.insert(way);
        }
    }
    (out, many)
}

/// What lifts a deck: from a place where it has to be so high it comes down again on both sides.
#[derive(Clone, Copy)]
struct Lift {
    z: f64,
    /// How steeply, toward each end of this deck.
    rise: [f64; 2],
    on: On,
}
#[derive(Clone, Copy)]
enum On {
    /// The place lies on this deck, from here to there along it.
    This([f64; 2]),
    /// On another one, so many metres from each end of this, a flight of steps counted by its height. Less than none where it
    /// reaches beyond that end.
    Another([f64; 2]),
}
impl Lift {
    fn height(&self, s: f64, len: f64) -> f64 {
        self.z
            - match self.on {
                On::This([a, b]) => (self.rise[0] * (a - s)).max(self.rise[1] * (s - b)),
                On::Another([a, b]) => (self.rise[0] * (a + s)).min(self.rise[1] * (b + len - s)),
            }
            .max(0.0)
    }
    /// At one end of this deck. A flight of steps comes down further than its metres on the map say, so each of its ends goes by its own.
    fn at_end(&self, end: usize, len: f64) -> f64 {
        match self.on {
            On::This(_) => self.height([0.0, len][end], len),
            On::Another(away) => self.z - (self.rise[end] * away[end]).max(0.0),
        }
    }
}

/// How the decks have to be lifted for one crossing, or the nodes where one would have to be steeper than steps to come down in time.
/// None where a deck leads to more others than one can follow.
/// `lands` says how high a deck that rests there is at that node, `free` how high it is where it does not, and `house` whether
/// one that goes no further ends at a house.
fn lift(
    ways: &[Way],
    at: &HashMap<i64, Vec<usize>>,
    long: &[f64],
    over: &Over,
    lands: impl Fn(i64) -> Option<f64>,
    house: impl Fn(i64) -> bool,
    free: impl Fn(i64) -> f64,
) -> Result<Vec<(usize, Lift)>, Option<Vec<i64>>> {
    // The most on the real map, in Hong Kong, is 79. And no more of the ways between them than this.
    const LEADS: usize = 400;
    const LED: usize = 10 * LEADS;
    // A whole number in the order of the metres, as in `f64::total_cmp`. They are below zero where the street reaches beyond a deck's end.
    let swap = |b: i64| b ^ (((b >> 63) as u64) >> 1) as i64;
    let key = |d: f64| swap(d.to_bits() as i64);
    let (ends, len) = (ways[over.way].ends(), ways[over.way].length());
    let (mut out, mut too_steep, mut rises) = (Vec::new(), Vec::new(), [0.0; 2]);
    // Each side comes down as gently as it can, whatever the other has to do.
    for (side, start) in [over.span[0], len - over.span[1]].into_iter().enumerate() {
        let (mut steep, mut many) = (Vec::new(), false);
        for rise in RISES {
            steep.clear();
            // Steps are as steep as they have to be.
            let far = |k: usize| if ways[k].stairs { long[k] * STAIRS / rise } else { long[k] };
            let mut away: HashMap<i64, f64> = HashMap::new();
            let mut open = BinaryHeap::from([Reverse((key(start), ends[side]))]);
            let mut touched = Vec::new();
            while let Some(Reverse((d, n))) = open.pop() {
                let d = f64::from_bits(swap(d) as u64);
                many = away.len() >= LEADS;
                if many {
                    break;
                }
                if away.contains_key(&n) {
                    continue;
                }
                away.insert(n, d);
                let z = over.z - rise * d.max(0.0);
                if let Some(rests) = lands(n) {
                    let early = over.z - TO_A_DOOR * d.max(0.0) > rests + 0.05;
                    if z > rests + 0.05 || early && house(n) {
                        steep.push(n);
                    }
                } else if z > free(n) {
                    let arms = at.get(&n).map_or(&[][..], Vec::as_slice);
                    many = touched.len() + arms.len() > LED;
                    if many {
                        break;
                    }
                    for &k in arms.iter().filter(|k| **k != over.way) {
                        let [a, b] = ways[k].ends();
                        open.push(Reverse((key(d + far(k)), if a == n { b } else { a })));
                        touched.push(k);
                    }
                }
            }
            if many || !steep.is_empty() {
                continue;
            }
            touched.sort_unstable();
            touched.dedup();
            let of = |n: i64| away.get(&n).copied().unwrap_or(f64::INFINITY);
            out.extend(touched.into_iter().map(|k| (k, Lift { z: over.z, rise: [rise; 2], on: On::Another(ways[k].ends().map(of)) })));
            // Other decks may lead round to its other end.
            let round = of(ends[1 - side]);
            if round.is_finite() {
                let mut back = [f64::INFINITY; 2];
                back[1 - side] = round;
                out.push((over.way, Lift { z: over.z, rise: [rise; 2], on: On::Another(back) }));
            }
            rises[side] = rise;
            break;
        }
        if many {
            return Err(None);
        }
        too_steep.append(&mut steep);
    }
    if !too_steep.is_empty() {
        return Err(Some(too_steep));
    }
    out.push((over.way, Lift { z: over.z, rise: rises, on: On::This(over.span) }));
    Ok(out)
}

/// Sets every way's heights: the ground, or for raised bridges a deck that leaves the ground gently from where it joins a street.
/// `streets` have their heights already; a deck that ends at one of their bridges ends as high, and one that crosses them leaves
/// room for their traffic. Says how many decks were left out: those with no room to rise that high, and those that cross or lead to
/// more than a block can hold.
pub(crate) fn heights(ways: &mut Vec<Way>, window: [f64; 4], streets: &[Way], ground: impl Fn(P2) -> f32, house: impl Fn(P2) -> bool) -> [usize; 2] {
    let mut out = [0; 2];
    let below = (!streets.is_empty() && ways.iter().any(Way::raised)).then(|| Below::new(streets, around(window)));
    let asked = RefCell::new(HashMap::new());
    let house = |n: i64, p: P2| *asked.borrow_mut().entry(n).or_insert_with(|| house(p));
    let mut meet: HashMap<i64, u32> = HashMap::new();
    ways.iter().filter(|w| !w.tunnel).flat_map(Way::ends).for_each(|n| *meet.entry(n).or_default() += 1);
    let mut loose: HashMap<i64, bool> = meet.into_iter().filter(|m| m.1 == 1).map(|m| (m.0, false)).collect();
    // Without one of them its neighbours may end elsewhere.
    for _ in 0..8 {
        let inside = |l: &HashMap<i64, bool>| l.values().filter(|v| **v).count();
        let ends = inside(&loose);
        let (low, many) = decks(ways, window, (streets, below.as_ref()), &ground, &house, &mut loose);
        if low.is_empty() && many.is_empty() && inside(&loose) == ends {
            break;
        }
        let (mut k, before) = (0, ways.len());
        ways.retain(|_| (!low.contains(&k) && !many.contains(&k), k += 1).0);
        out = [out[0] + before - ways.len() - many.len(), out[1] + many.len()];
    }
    out
}

/// One round of `heights`. Says which decks do not clear what they cross, and which are more than a block can hold. A deck may go no further on the map: `loose` has all such
/// ends, not those that only lost what they led to in an earlier round. That it comes down there is a guess, and where it cannot, it
/// leads into a building: these ends are marked, and stay up in the next round.
fn decks(
    ways: &mut [Way],
    window: [f64; 4],
    (streets, below): (&[Way], Option<&Below>),
    ground: impl Fn(P2) -> f32,
    house: impl Fn(i64, P2) -> bool,
    loose: &mut HashMap<i64, bool>,
) -> (HashSet<usize>, HashSet<usize>) {
    let (overs, mut many) = below.map_or_else(Default::default, |b| crossed(ways, b, &ground));
    let mut low = HashSet::new();
    if ways.is_empty() || !many.is_empty() {
        return (low, many);
    }
    let tops: HashMap<i64, f32> = streets.iter().filter(|w| w.raised()).flat_map(|w| w.nodes.iter().copied().zip(w.z.iter().copied())).collect();
    let runs = runs(ways, streets);
    #[derive(Clone, Copy)]
    struct End {
        at: P2,
        base: f64,
        /// Metres along bridges to the nearest place that rests on the ground.
        away: f64,
        level: f64,
        free: bool,
    }
    let mut touches: HashMap<i64, (u32, bool)> = HashMap::new();
    for w in ways.iter().filter(|w| !w.tunnel) {
        for n in w.ends() {
            let t = touches.entry(n).or_default();
            t.0 += 1;
            t.1 |= !w.raised();
        }
    }
    let mut ends: HashMap<i64, End> = HashMap::new();
    let raised: Vec<usize> = (0..ways.len()).filter(|&k| ways[k].raised()).collect();
    for &k in &raised {
        let w = &ways[k];
        for (n, p) in w.ends().into_iter().zip([w.points[0], w.points[w.points.len() - 1]]) {
            let within = p[0] > window[0] && p[1] > window[1] && p[0] < window[2] && p[1] < window[3];
            let (count, street) = touches[&n];
            let deck = tops.get(&n);
            let lands = street || deck.is_some() || (count == 1 && within && loose.get(&n) != Some(&true));
            let base = deck.copied().unwrap_or_else(|| ground(p)) as f64;
            let e = ends.entry(n).or_insert(End { at: p, base, away: if lands { 0.0 } else { f64::INFINITY }, level: 0.0, free: !lands && within });
            e.level = e.level.max(w.level as f64);
        }
    }
    for _ in 0..raised.len().min(200) {
        let mut changed = false;
        for &k in &raised {
            let (len, [a, b]) = (runs.get(&k).map_or(ways[k].length(), |[from, to]| (to - from) * STEEP), ways[k].ends());
            let (ea, eb) = (ends[&a], ends[&b]);
            let level = ea.level.max(eb.level);
            for (n, away) in [(a, ea.away.min(eb.away + len)), (b, eb.away.min(ea.away + len))] {
                if let Some(e) = ends.get_mut(&n) {
                    changed |= away < e.away || level > e.level;
                    (e.away, e.level) = (away, level);
                }
            }
        }
        if !changed {
            break;
        }
    }
    // Where bridges meet in mid air, the deck takes the average of what it leads to.
    for _ in 0..60 {
        let mut sums: HashMap<i64, (f64, f64)> = HashMap::new();
        for &k in &raised {
            let (weight, [a, b]) = (1.0 / ways[k].length().max(1.0), ways[k].ends());
            for (n, o) in [(a, b), (b, a)] {
                let s = sums.entry(n).or_default();
                *s = (s.0 + weight * ends[&o].base, s.1 + weight);
            }
        }
        for (n, s) in sums {
            if let Some(e) = ends.get_mut(&n).filter(|e| e.free && s.1 > 0.0) {
                e.base = s.0 / s.1;
            }
        }
    }
    // Six percent at the steepest.
    let above = |level: f64, away: f64| {
        let full = LEVEL_HEIGHT * level;
        let t = (away / (full * 25.0)).min(1.0);
        full * t * t * (3.0 - 2.0 * t)
    };
    // An end before anything lifts it. Where bridges meet on a hill, that is not below the ground.
    let rests = |level: f64, e: &End| e.base.max(ground(e.at).into()) + above(level, e.away);
    let mut lifts: HashMap<usize, Vec<Lift>> = HashMap::new();
    if !overs.is_empty() {
        let mut at: HashMap<i64, Vec<usize>> = HashMap::new();
        raised.iter().for_each(|&k| ways[k].ends().into_iter().for_each(|n| at.entry(n).or_default().push(k)));
        let long: Vec<f64> = ways.iter().enumerate().map(|(k, w)| runs.get(&k).map_or(w.length(), |[from, to]| to - from)).collect();
        for over in &overs {
            let lands = |n: i64| ends.get(&n).filter(|e| e.away == 0.0).map(|e| e.base);
            // An end that goes no further on the map, so that it comes down there is no more than a guess.
            let guess = |n: &i64| touches[n] == (1, false) && !tops.contains_key(n) && loose.contains_key(n);
            match lift(ways, &at, &long, over, lands, |n| guess(&n) && house(n, ends[&n].at), |n| rests(ends[&n].level, &ends[&n])) {
                Ok(found) => found.into_iter().for_each(|(k, l)| lifts.entry(k).or_default().push(l)),
                Err(None) => _ = many.insert(over.way),
                Err(Some(steep)) => {
                    // A piece that only led to what is gone goes too, not the deck, which may have another way down.
                    let gone = |n: &i64| touches[n] == (1, false) && !tops.contains_key(n) && !loose.contains_key(n);
                    let stubs: Vec<usize> = steep.iter().filter(|n| gone(n)).flat_map(|n| at[n].iter().copied()).filter(|k| *k != over.way).collect();
                    let guessed: Vec<i64> = steep.into_iter().filter(guess).collect();
                    if !stubs.is_empty() {
                        low.extend(stubs);
                    } else if guessed.is_empty() {
                        low.insert(over.way);
                    }
                    guessed.into_iter().for_each(|n| _ = loose.insert(n, true));
                }
            }
        }
    }
    for (k, w) in ways.iter_mut().enumerate() {
        if !w.raised() {
            w.z = w.points.iter().map(|&p| ground(p)).collect();
            continue;
        }
        let (len, [a, b]) = (w.length(), w.ends());
        let (ea, eb) = (ends[&a], ends[&b]);
        let level = ea.level.max(eb.level);
        let lifts = lifts.get(&k).map_or(&[][..], |l| l);
        let lifted = |s: f64| lifts.iter().map(|l| l.height(s, len)).fold(f64::NEG_INFINITY, f64::max);
        let stairs = runs.get(&k).map(|run| {
            let end = |i: usize, e: &End| lifts.iter().map(|l| l.at_end(i, len)).fold(rests(level, e), f64::max);
            (*run, [end(0, &ea), end(1, &eb)])
        });
        // The points where the height bends.
        let bends = match runs.get(&k) {
            Some(run) => run.to_vec(),
            None => {
                let bends = |l: &Lift| match l.on {
                    On::This(span) => span,
                    On::Another([a, b]) => [-a, len + b],
                };
                lifts.iter().flat_map(bends).collect()
            }
        };
        bends.into_iter().for_each(|s| w.bend_at(s));
        w.z = w
            .points
            .iter()
            .zip(&w.s)
            .map(|(&p, &s)| {
                let floor = ground(p) as f64;
                let z = match stairs {
                    Some(([a, b], [from, to])) => (from + (to - from) * ((s - a) / (b - a).max(1e-9)).clamp(0.0, 1.0)).max(floor),
                    None => {
                        ((ea.base + (eb.base - ea.base) * s / len.max(1e-9)).max(floor) + above(level, (ea.away + s).min(eb.away + len - s))).max(lifted(s))
                    }
                };
                z as f32
            })
            .collect();
    }
    // A flight of steps rises from end to end, whatever it crosses.
    for over in overs.iter().filter(|o| ways[o.way].stairs) {
        let w = &ways[over.way];
        if over.span.iter().any(|s| f64::from(w.height(s.clamp(0.0, w.length()))) < over.z - 1.0) {
            low.insert(over.way);
        }
    }
    low.retain(|k| !many.contains(k));
    (low, many)
}

/// The streets of a cell: cut at its box, the uncut ones near it, and for each of the first its way and where on it that starts, metres.
pub(crate) type Cut = (Vec<Road>, Vec<Way>, Vec<(u32, f64)>);

/// Cuts the ways at the cell's box and keeps the uncut ones near it.
pub(crate) fn clip(ways: Vec<Way>, exact: [f64; 4], ground: impl Fn(P2) -> f32) -> Cut {
    let [w, s, e, n] = exact;
    let (mut roads, mut uncut, mut origin) = (Vec::new(), Vec::new(), Vec::new());
    for way in ways {
        let near = way
            .points
            .windows(2)
            .any(|p| p[0][0].min(p[1][0]) < e + HALO && p[0][0].max(p[1][0]) > w - HALO && p[0][1].min(p[1][1]) < n + HALO && p[0][1].max(p[1][1]) > s - HALO);
        if !near {
            continue;
        }
        let index = uncut.len() as u32;
        let mut open: Option<(Road, f64)> = None;
        let mut close = |open: &mut Option<(Road, f64)>| {
            if let Some((road, from)) = open.take().filter(|r| r.0.points.len() > 1) {
                roads.push(road);
                origin.push((index, from));
            }
        };
        for i in 1..way.points.len() {
            let (a, b) = (way.points[i - 1], way.points[i]);
            let len = way.s[i] - way.s[i - 1];
            // A point within 2 mm of the border counts as on it, so that both cells end at that same point.
            let near = 2e-3 / len.max(1e-9);
            let snap = |t: f64| {
                if t < near {
                    0.0
                } else if t > 1.0 - near {
                    1.0
                } else {
                    t
                }
            };
            let Some((t0, t1)) = within(a, b, exact).map(|(t0, t1)| (snap(t0), snap(t1))).filter(|(t0, t1)| t0 < t1) else {
                close(&mut open);
                continue;
            };
            let point = |t: f64| {
                let (p, node) = match t {
                    0.0 => (a, way.nodes[i - 1]),
                    1.0 => (b, way.nodes[i]),
                    _ => {
                        let p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
                        let place = p.map(|v| (v * 100.0).round() as i64 as u64);
                        (p, made_up(&[way.nodes[i - 1] as u64, way.nodes[i] as u64, place[0], place[1]]))
                    }
                };
                let z = if way.raised() { way.height(way.s[i - 1] + len * t) } else { ground(p) };
                ([p[0] as f32, p[1] as f32, z], node)
            };
            if t0 > 0.0 {
                close(&mut open);
            }
            let (road, _) = open.get_or_insert_with(|| {
                let (p, node) = point(t0);
                let road = Road {
                    points: vec![p],
                    nodes: vec![node],
                    half_width: way.half,
                    width_known: way.width_known,
                    class: way.class,
                    oneway: way.oneway,
                    bridge: way.bridge,
                    tunnel: way.tunnel,
                    level: way.level,
                };
                (road, way.s[i - 1] + len * t0)
            });
            let (p, node) = point(t1);
            road.points.push(p);
            road.nodes.push(node);
            if t1 < 1.0 {
                close(&mut open);
            }
        }
        close(&mut open);
        uncut.push(way);
    }
    (roads, uncut, origin)
}

/// The part of a segment inside a box, as fractions of it. A line along the east or north border belongs to the next cell.
fn within(a: P2, b: P2, [w, s, e, n]: [f64; 4]) -> Option<(f64, f64)> {
    let (mut t0, mut t1) = (0.0f64, 1.0f64);
    for (p, q, lo, hi) in [(a[0], b[0], w, e), (a[1], b[1], s, n)] {
        let d = q - p;
        if d == 0.0 {
            if !(p >= lo && p < hi) {
                return None;
            }
        } else {
            let (u, v) = ((lo - p) / d, (hi - p) / d);
            (t0, t1) = (t0.max(u.min(v)), t1.min(u.max(v)));
        }
    }
    (t0 < t1).then_some((t0, t1))
}

impl Way {
    /// For cells put together by hand, which have no uncut streets.
    pub fn from_road(r: &Road) -> Way {
        let points: Vec<P2> = r.points.iter().map(|p| [p[0] as f64, p[1] as f64]).collect();
        let mut sum = 0.0;
        let s = (0..points.len())
            .map(|i| {
                if i > 0 {
                    sum += (points[i][0] - points[i - 1][0]).hypot(points[i][1] - points[i - 1][1]);
                }
                sum
            })
            .collect();
        Way {
            points,
            nodes: r.nodes.clone(),
            s,
            z: r.points.iter().map(|p| p[2]).collect(),
            half: r.half_width,
            width_known: r.width_known,
            class: r.class,
            oneway: r.oneway,
            bridge: r.bridge,
            tunnel: r.tunnel,
            level: r.level,
            stairs: false,
            reach: [0.0; 2],
        }
    }
}
