//! Street lines before and after they are cut up into cells: splitting at crossings, bridge decks, narrowing, clipping.
use crate::index::{Bins, F2, closest, dist2};
use crate::poly::P2;
use crate::{Area, Road, hash};
use std::collections::HashMap;

/// Longest stretch of street between points, metres; bridge decks curve, so they get more.
const LONGEST: f64 = 16.0;
const LONGEST_DECK: f64 = 8.0;
/// Clear height given to each level of a bridge, metres. A guess: the data has levels, not heights.
const LEVEL_HEIGHT: f64 = 5.0;
pub(crate) const NARROWEST: f32 = 2.4;
/// How far outside a cell its uncut streets are kept.
const HALO: f64 = 30.0;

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
}

/// Splits every way where three or more arms meet, so that each piece runs from crossing to crossing.
pub(crate) fn split(ways: Vec<Way>) -> Vec<Way> {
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
            if i < last && (w.tunnel || arms.get(&w.nodes[i]).copied().unwrap_or(0) < 3) {
                continue;
            }
            out.push(Way { points: w.points[from..=i].to_vec(), nodes: w.nodes[from..=i].to_vec(), ..w.bare() });
            from = i;
        }
    }
    for w in &mut out {
        w.refine();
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
                    let far = arms.iter().filter_map(|&(o, e)| {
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
    /// Adds points along long segments. The same segment always gets the same points, whichever cell asks.
    fn refine(&mut self) {
        let most = if self.raised() { LONGEST_DECK } else { LONGEST };
        let (mut points, mut nodes) = (vec![self.points[0]], vec![self.nodes[0]]);
        for i in 1..self.points.len() {
            let (a, b) = (self.points[i - 1], self.points[i]);
            let parts = ((b[0] - a[0]).hypot(b[1] - a[1]) / most).ceil().max(1.0) as usize;
            for k in 1..parts {
                let t = k as f64 / parts as f64;
                points.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
                nodes.push(made_up(&[self.nodes[i - 1] as u64, self.nodes[i] as u64, k as u64]));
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

fn made_up(parts: &[u64]) -> i64 {
    -((hash(parts) >> 1) as i64) - 1
}

/// Narrows carriageways to the gap between buildings. Counts, among those that reach into `area`,
/// how many were narrowed and how many still touch a building.
pub(crate) fn narrow(ways: &mut [Way], walls: &[(F2, F2)], area: [f64; 4]) -> (usize, usize) {
    let bins = Bins::build(walls, false);
    let (mut narrowed, mut tight) = (0, 0);
    for w in ways.iter_mut().filter(|w| !w.raised() && !w.tunnel) {
        let mut gap = w.half + 0.1;
        for pair in w.points.windows(2) {
            let (a, b) = (pair[0], pair[1]);
            let steps = ((b[0] - a[0]).hypot(b[1] - a[1]) / 1.0).ceil().max(1.0) as usize;
            for k in 0..=steps {
                let t = k as f64 / steps as f64;
                let p = [(a[0] + (b[0] - a[0]) * t) as f32, (a[1] + (b[1] - a[1]) * t) as f32];
                bins.near([p[0] - gap, p[1] - gap], [p[0] + gap, p[1] + gap], |i| {
                    let (u, v) = walls[i as usize];
                    gap = gap.min(dist2(p, closest(p, u, v).0).sqrt());
                    true
                });
            }
        }
        let room = gap - 0.1;
        if room >= w.half - 1e-3 {
            continue;
        }
        if w.points.windows(2).any(|p| within(p[0], p[1], area).is_some()) {
            narrowed += 1;
            tight += (room < NARROWEST) as usize;
        }
        w.half = room.max(NARROWEST.min(w.half));
    }
    (narrowed, tight)
}

/// Sets every way's heights: the ground, or for raised bridges a deck that leaves the ground gently from where it joins a street.
pub(crate) fn heights(ways: &mut [Way], window: [f64; 4], ground: impl Fn(P2) -> f32) {
    #[derive(Clone, Copy)]
    struct End {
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
            let lands = street || (count == 1 && within);
            let e = ends.entry(n).or_insert(End { base: ground(p) as f64, away: if lands { 0.0 } else { f64::INFINITY }, level: 0.0, free: !lands && within });
            e.level = e.level.max(w.level as f64);
        }
    }
    for _ in 0..raised.len().min(200) {
        let mut changed = false;
        for &k in &raised {
            let (len, [a, b]) = (ways[k].length(), ways[k].ends());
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
    for w in ways.iter_mut() {
        if !w.raised() {
            w.z = w.points.iter().map(|&p| ground(p)).collect();
            continue;
        }
        let (len, [a, b]) = (w.length(), w.ends());
        let (ea, eb) = (ends[&a], ends[&b]);
        let full = LEVEL_HEIGHT * ea.level.max(eb.level);
        w.z = w
            .points
            .iter()
            .zip(&w.s)
            .map(|(&p, &s)| {
                let chord = ea.base + (eb.base - ea.base) * s / len.max(1e-9);
                // Six percent at the steepest.
                let t = ((ea.away + s).min(eb.away + len - s) / (full * 25.0)).min(1.0);
                (chord.max(ground(p) as f64) + full * t * t * (3.0 - 2.0 * t)) as f32
            })
            .collect();
    }
}

/// Cuts the ways at the cell's box and keeps the uncut ones near it.
pub(crate) fn clip(ways: Vec<Way>, area: &mut Area, ground: impl Fn(P2) -> f32) -> Vec<Road> {
    let [w, s, e, n] = area.exact;
    let mut roads = Vec::new();
    for way in ways {
        let near = way
            .points
            .windows(2)
            .any(|p| p[0][0].min(p[1][0]) < e + HALO && p[0][0].max(p[1][0]) > w - HALO && p[0][1].min(p[1][1]) < n + HALO && p[0][1].max(p[1][1]) > s - HALO);
        if !near {
            continue;
        }
        let index = area.ways.len() as u32;
        let mut open: Option<(Road, f64)> = None;
        let mut close = |open: &mut Option<(Road, f64)>| {
            if let Some((road, from)) = open.take().filter(|r| r.0.points.len() > 1) {
                roads.push(road);
                area.origin.push((index, from));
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
            let Some((t0, t1)) = within(a, b, area.exact).map(|(t0, t1)| (snap(t0), snap(t1))).filter(|(t0, t1)| t0 < t1) else {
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
        area.ways.push(way);
    }
    roads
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
            reach: [0.0; 2],
        }
    }
}
