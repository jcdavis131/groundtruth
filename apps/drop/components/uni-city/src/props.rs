//! Trees, traffic signals and lamps: where they stand, how big they are, and which signals belong together.
use crate::cover::COVER;
use crate::index::{Bins, F2, closest, dist2};
use crate::mesh::inset;
use crate::poly::{P2, inside};
use crate::region::DRY;
use crate::streets::Way;
use crate::water::{Water, away};
use crate::{CellKey, PAVEMENT_WIDTH, hash};
use std::collections::{BTreeMap, HashMap, HashSet};

pub mod kind {
    pub const BROAD: f32 = 30.0;
    pub const NEEDLE: f32 = 31.0;
    pub const PALM: f32 = 32.0;
    pub const SIGNAL: f32 = 40.0;
    pub const LAMP: f32 = 41.0;
}

/// Something that stands still. Its model is scaled by `wide` across and by `high` upwards.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Prop {
    pub pos: [f32; 3],
    /// Clockwise from north.
    pub heading: f32,
    pub high: f32,
    /// One of `kind`.
    pub kind: f32,
    /// Red in the lowest byte. A signal has its group there and its offset in half seconds in green.
    pub paint: u32,
    pub wide: f32,
}
const _: () = assert!(size_of::<Prop>() == 32);

/// A crossing with traffic signals: every signal at it runs by one clock.
#[derive(Clone, Debug, PartialEq)]
pub struct Crossing {
    /// OSM ids and places of the crossing's nodes in the street graph.
    pub nodes: Vec<(i64, [f32; 2])>,
    /// Direction of the main street, clockwise from north. Approaches within 45 degrees of it, either way, are group 0.
    pub axis: f32,
    /// Half seconds that the clock is ahead.
    pub offset: u8,
}
/// Seconds after which the lights start again.
const CYCLE: f64 = 50.0;
impl Crossing {
    /// Group of traffic that travels in this direction.
    pub fn group(&self, heading: f32) -> u8 {
        u8::from((heading - self.axis).cos().abs() < core::f32::consts::FRAC_1_SQRT_2)
    }
    /// Seconds into the group's own round: green up to 20, amber up to 23, then red up to 50.
    pub fn phase(&self, group: u8, time: f64) -> f32 {
        (time + f64::from(self.offset) * 0.5 + 25.0 * f64::from(group)).rem_euclid(CYCLE) as f32
    }
}

/// Most trees in one cell.
pub(crate) const MOST_TREES: usize = 3500;
/// Places a block looks at for the posts of its roofs. After that no further roof has any.
pub(crate) const MOST_PLACES: usize = 4000;
/// Invented trees stand on a grid of this many places along each side of a cell, each moved a little.
const PLACES: usize = 150;
/// A mapped tree or lamp this far into the carriageway is moved to its edge; further in it is left out.
const NUDGE: f32 = 2.5;

pub(crate) struct RawTree {
    pub at: P2,
    pub seed: u64,
    pub high: Option<f64>,
    pub crown: Option<f64>,
    pub leaf: u8,
}

/// Everything that is in the way of a tree.
pub(crate) struct Site<'a> {
    pub bounds: [f64; 4],
    walls: &'a [(F2, F2)],
    wall_bins: Bins,
    bodies: Vec<&'a [Vec<F2>]>,
    body_bins: Bins,
    ways: &'a [Way],
    pieces: Vec<(u32, u32)>,
    piece_bins: Bins,
    /// Pieces of the streets for people on foot, each with its half width.
    paths: Vec<(F2, F2, f32)>,
    path_bins: Bins,
    water: Option<&'a Water>,
}
/// Widest half of a street, with its pavement and room to spare.
const REACH: f32 = 24.0;
/// The part of a line inside a box grown by `more`.
fn part_within(a: P2, b: P2, [w, s, e, n]: [f64; 4], more: f64) -> Option<(F2, F2)> {
    let (lo, hi) = ([w - more, s - more], [e + more, n + more]);
    let (mut from, mut to) = (0.0f64, 1.0f64);
    for k in 0..2 {
        let d = b[k] - a[k];
        if d == 0.0 {
            if a[k] < lo[k] || a[k] > hi[k] {
                return None;
            }
            continue;
        }
        let (p, q) = ((lo[k] - a[k]) / d, (hi[k] - a[k]) / d);
        (from, to) = (from.max(p.min(q)), to.min(p.max(q)));
    }
    let at = |t: f64| [(a[0] + (b[0] - a[0]) * t) as f32, (a[1] + (b[1] - a[1]) * t) as f32];
    (from <= to).then(|| (at(from), if to == 1.0 { b.map(|v| v as f32) } else { at(to) }))
}
impl<'a> Site<'a> {
    pub fn new(bounds: [f64; 4], walls: &'a [(F2, F2)], bodies: Vec<&'a [Vec<F2>]>, [ways, paths]: [&'a [Way]; 2], water: Option<&'a Water>) -> Self {
        let boxes: Vec<(F2, F2)> = bodies
            .iter()
            .map(|r| r[0].iter().fold(([f32::MAX; 2], [f32::MIN; 2]), |(lo, hi), p| ([lo[0].min(p[0]), lo[1].min(p[1])], [hi[0].max(p[0]), hi[1].max(p[1])])))
            .collect();
        let (mut pieces, mut lines) = (Vec::new(), Vec::new());
        for (k, w) in ways.iter().enumerate().filter(|w| !w.1.tunnel) {
            for (i, p) in w.points.windows(2).enumerate() {
                // Bins reach as far as their lines, and a street may run on for a hundred kilometres.
                if let Some(line) = part_within(p[0], p[1], bounds, f64::from(2.0 * REACH)) {
                    pieces.push((k as u32, i as u32));
                    lines.push(line);
                }
            }
        }
        let paths: Vec<(F2, F2, f32)> = paths
            .iter()
            .filter(|w| !w.tunnel && !w.raised())
            .flat_map(|w| w.points.windows(2).filter_map(|p| part_within(p[0], p[1], bounds, f64::from(2.0 * REACH)).map(|(a, b)| (a, b, w.half))))
            .collect();
        Self {
            bounds,
            walls,
            wall_bins: Bins::build(walls, false),
            bodies,
            body_bins: Bins::build(&boxes, true),
            ways,
            pieces,
            piece_bins: Bins::build(&lines, false),
            path_bins: Bins::build(&paths.iter().map(|p| (p.0, p.1)).collect::<Vec<_>>(), false),
            paths,
            water,
        }
    }
    fn holds(&self, p: P2) -> bool {
        let [w, s, e, n] = self.bounds;
        p[0] >= w && p[0] < e && p[1] >= s && p[1] < n
    }
    /// Within `gap` of a building, or in one.
    fn built(&self, p: F2, gap: f32) -> bool {
        self.body_bins.point(p).iter().any(|&k| inside(self.bodies[k as usize], p[0], p[1]))
            || !self.wall_bins.near([p[0] - gap, p[1] - gap], [p[0] + gap, p[1] + gap], |k| {
                let (a, b) = self.walls[k as usize];
                dist2(p, closest(p, a, b).0) >= gap * gap
            })
    }
    /// Within `gap` of water, or in it.
    fn wet(&self, p: F2, gap: f64) -> bool {
        let (Some(w), p) = (self.water, p.map(f64::from)) else { return false };
        let Some([i0, j0, i1, j1]) = w.region.lattice.span([p[0] - gap, p[1] - gap, p[0] + gap, p[1] + gap]) else { return false };
        let n = crate::region::N;
        (j0..=j1).any(|j| (i0..=i1).any(|i| w.region.state[j * n + i] != DRY && w.along(j * n + i).iter().any(|s| away(p, s) < gap))) || w.region.contains(p)
    }
    /// The street edge nearest by: how far into the carriageway (negative outside) and the way out.
    /// The last value is the nearest point of the centre line.
    fn street(&self, p: F2) -> Option<(f32, F2, F2, bool)> {
        let mut best: Option<(f32, F2, F2, bool)> = None;
        self.piece_bins.near([p[0] - REACH, p[1] - REACH], [p[0] + REACH, p[1] + REACH], |k| {
            let (w, i) = self.pieces[k as usize];
            let (way, i) = (&self.ways[w as usize], i as usize);
            let (a, b) = (way.points[i].map(|v| v as f32), way.points[i + 1].map(|v| v as f32));
            let q = closest(p, a, b).0;
            let d = dist2(p, q).sqrt();
            let depth = way.half - d;
            if best.is_none_or(|b| depth > b.0) {
                let l = (b[0] - a[0]).hypot(b[1] - a[1]).max(1e-6);
                let out = if d > 0.01 { [(p[0] - q[0]) / d, (p[1] - q[1]) / d] } else { [(b[1] - a[1]) / l, (a[0] - b[0]) / l] };
                best = Some((depth, out, q, (1..=3).contains(&way.class) && !way.raised()));
            }
            true
        });
        best
    }
    /// Within `gap` of a street for people on foot, or on it.
    fn trodden(&self, p: F2, gap: f32) -> bool {
        const WIDEST: f32 = 10.0;
        let r = WIDEST + gap;
        !self.path_bins.near([p[0] - r, p[1] - r], [p[0] + r, p[1] + r], |k| {
            let (a, b, half) = self.paths[k as usize];
            dist2(p, closest(p, a, b).0) >= (half + gap) * (half + gap)
        })
    }
    /// A place for something `gap` wide near `p` that is clear of carriageways, buildings and water.
    fn stand(&self, p: F2, gap: f32) -> Option<F2> {
        let mut q = p;
        for _ in 0..3 {
            match self.street(q) {
                Some((depth, out, ..)) if depth > -gap => {
                    if depth > NUDGE {
                        return None;
                    }
                    q = [q[0] + out[0] * (depth + gap + 0.05), q[1] + out[1] * (depth + gap + 0.05)];
                }
                _ => return (!self.built(q, gap) && !self.wet(q, f64::from(gap))).then_some(q),
            }
        }
        None
    }
    /// The wall that something mapped on it, or just inside, hangs from: a place `gap` in front of it and the way it faces.
    fn front(&self, p: F2, gap: f32) -> Option<(F2, F2)> {
        const NEAR: f32 = 1.0;
        let mut best: Option<(f32, F2, F2)> = None;
        self.wall_bins.near([p[0] - NEAR, p[1] - NEAR], [p[0] + NEAR, p[1] + NEAR], |k| {
            let (a, b) = self.walls[k as usize];
            let (c, l) = (closest(p, a, b).0, dist2(a, b).sqrt());
            let d = dist2(p, c);
            if l > 1e-3 && d < NEAR * NEAR && best.is_none_or(|b| d < b.0) {
                best = Some((d, c, [(b[1] - a[1]) / l, (a[0] - b[0]) / l]));
            }
            true
        });
        let (_, c, n) = best?;
        [1.0, -1.0].into_iter().find_map(|side| {
            let out = [n[0] * side, n[1] * side];
            self.stand([c[0] + out[0] * (gap + 0.05), c[1] + out[1] * (gap + 0.05)], gap).map(|q| (q, out))
        })
    }
    /// 1 where a pavement lies, so that the prop is put on it; 0 on open ground.
    fn step(&self, p: F2) -> f32 {
        f32::from(u8::from(self.street(p).is_some_and(|s| s.3 && s.0 > -PAVEMENT_WIDTH)))
    }
}

/// Two numbers from 0 to 1 out of a hash.
fn pair(h: u64) -> [f32; 2] {
    [(h & 0xFFFF) as f32 / 65535.0, (h >> 16 & 0xFFFF) as f32 / 65535.0]
}

fn tree(at: F2, seed: u64, high: Option<f64>, crown: Option<f64>, leaf: u8, lat: f64, wood: bool) -> Prop {
    let ([a, b], [c, d]) = (pair(seed), pair(seed >> 32));
    // Needles in the north, a few palms in the south.
    let (needle, palm) = match lat.abs() {
        l if l > 60.0 => (0.7, 0.0),
        l if l > 50.0 => (0.35, 0.0),
        l if l > 40.0 => (0.18, 0.0),
        l if l > 29.0 => (0.08, 0.0),
        l if l > 15.0 => (0.04, if wood { 0.06 } else { 0.30 }),
        _ => (0.01, if wood { 0.15 } else { 0.40 }),
    };
    let kind = match leaf {
        1 => kind::BROAD,
        2 => kind::NEEDLE,
        3 => kind::PALM,
        _ if c < needle => kind::NEEDLE,
        _ if c < needle + palm => kind::PALM,
        _ => kind::BROAD,
    };
    let radius = crown.filter(|v| (0.5..40.0).contains(v)).map(|v| v as f32 * 0.5);
    let (least, most, slim) = match kind {
        kind::NEEDLE => (8.0, 17.0, 0.20 + 0.06 * b),
        kind::PALM => (6.0, 13.0, 0.0),
        _ => (if wood { 8.0 } else { 6.0 }, if wood { 16.0 } else { 12.5 }, 0.33 + 0.12 * b),
    };
    let known = high.filter(|v| (1.0..90.0).contains(v)).map(|v| v as f32);
    let high = known.unwrap_or_else(|| match radius.filter(|_| slim > 0.0) {
        Some(r) => (r / slim).clamp(least * 0.7, most * 1.5),
        None => least + (most - least) * (0.65 * a + 0.35 * d),
    });
    let wide = radius.unwrap_or(if slim > 0.0 { (high * slim).min(7.5) } else { (1.7 + 0.9 * b).min(high * 0.6) });
    // Leaves run from a cool dark green to a yellower light one, and some trees are lighter as a whole.
    let ([age, light], (cool, warm)) = (
        pair(hash(&[seed, 0x6c65_6166])),
        match kind {
            kind::NEEDLE => ([38.0, 60.0, 42.0], [58.0, 76.0, 44.0]),
            kind::PALM => ([72.0, 94.0, 48.0], [104.0, 112.0, 58.0]),
            _ => ([60.0, 84.0, 44.0], [98.0, 106.0, 50.0]),
        },
    );
    let leaf: [f32; 3] = std::array::from_fn(|c| (cool[c] + (warm[c] - cool[c]) * age * age) * (0.9 + 0.2 * light));
    let paint = u32::from_le_bytes([leaf[0] as u8, leaf[1] as u8, leaf[2] as u8, 255]);
    Prop { pos: [at[0], at[1], 0.0], heading: a * core::f32::consts::TAU, high, kind, paint, wide }
}

/// Mapped trees where there is room for them, then invented ones in the mapped woods.
pub(crate) fn trees(site: &Site, key: CellKey, mapped: &[RawTree], cover: Option<&[u8]>, notes: &mut Vec<String>) -> Vec<Prop> {
    let lat = key.centre()[0];
    let [w, s, e, n] = site.bounds;
    let mut out = Vec::new();
    let mut taken = vec![false; PLACES * PLACES];
    let place = |p: F2| {
        let k = |v: f64, lo: f64, hi: f64| (((v - lo) / (hi - lo) * PLACES as f64).max(0.0) as usize).min(PLACES - 1);
        k(f64::from(p[1]), s, n) * PLACES + k(f64::from(p[0]), w, e)
    };
    let mut no_room = 0;
    for t in mapped.iter().filter(|t| site.holds(t.at)) {
        let Some(at) = site.stand(t.at.map(|v| v as f32), 0.35) else {
            no_room += 1;
            continue;
        };
        taken[place(at)] = true;
        let mut p = tree(at, t.seed, t.high, t.crown, t.leaf, lat, false);
        p.pos[2] = site.step(at);
        out.push((t.seed, p));
    }
    if no_room > 0 {
        notes.push(format!("{no_room} mapped trees were left out: they stand in a carriageway, a building or water."));
    }
    if out.len() > MOST_TREES {
        notes.push(format!("{} mapped trees are not drawn: there are too many in this cell.", out.len() - MOST_TREES));
        out.sort_unstable_by_key(|t| t.0);
        out.truncate(MOST_TREES);
    }
    let mut out: Vec<Prop> = out.into_iter().map(|t| t.1).collect();
    let Some(cover) = cover else { return out };
    let mut grown: Vec<(u64, F2, u64)> = Vec::new();
    for j in 0..PLACES {
        for i in 0..PLACES {
            if taken[j * PLACES + i] {
                continue;
            }
            // Numbered over the whole world, so that a place is the same whichever cell asks.
            let (gx, gy) = (key.cx as i64 * PLACES as i64 + i as i64, key.cy as i64 * PLACES as i64 + j as i64);
            let seed = hash(&[gx as u64, gy as u64, 0x7472_6565]);
            let [u, v] = pair(seed >> 8);
            let (fx, fy) = ((i as f64 + 0.15 + 0.7 * f64::from(u)) / PLACES as f64, (j as f64 + 0.15 + 0.7 * f64::from(v)) / PLACES as f64);
            let pixel = |f: f64| ((f * COVER as f64) as usize).min(COVER - 1);
            if cover[((COVER - 1 - pixel(fy)) * COVER + pixel(fx)) * 4 + 1] < 160 {
                continue;
            }
            let at = [(w + (e - w) * fx) as f32, (s + (n - s) * fy) as f32];
            if site.street(at).is_some_and(|s| s.0 > -2.5) || site.built(at, 2.0) || site.wet(at, 1.5) || site.trodden(at, 0.8) {
                continue;
            }
            // Places are given up in an order that leaves the rest evenly spread.
            let mut order = 0;
            for bit in 0..4 {
                let (x, y) = (gx as u64 >> bit & 1, gy as u64 >> bit & 1);
                order = order << 2 | (x ^ y) << 1 | y;
            }
            grown.push((order << 32 | seed >> 32, at, seed));
        }
    }
    let room = MOST_TREES - out.len();
    if grown.len() > room {
        grown.sort_unstable_by_key(|g| g.0);
        grown.truncate(room);
    }
    if !grown.is_empty() {
        notes.push(format!("{} trees in mapped woods are invented.", grown.len()));
    }
    out.extend(grown.into_iter().map(|(_, at, seed)| tree(at, seed, None, None, 0, lat, true)));
    out
}

/// Where the posts of a roof stand: at the corners of its outline, and between them where these are far apart. None stands in a carriageway,
/// nor where a house or a post that has already `stood` there carries the roof. A landing stage has its posts in the water.
/// `looked` grows by the places it looked at, also those that got none: that is the work.
pub(crate) fn posts(site: &Site, ring: &[F2], stood: &mut HashMap<[i32; 2], Vec<F2>>, looked: &mut usize) -> Vec<F2> {
    /// Metres from one post to the next, more on an outline that would have too many of them.
    const APART: f32 = 8.0;
    const MOST: f32 = 64.0;
    /// Closer to the post of another roof there is none. Of the corners of something round, those that come sooner after another have
    /// none either: so there are never more than four times as many.
    const LEAST: f32 = 1.0;
    let n = ring.len();
    let cell = |p: F2| p.map(|v| (v / LEAST).floor() as i32);
    let side = |i: usize| {
        let (a, b) = (ring[i % n], ring[(i + 1) % n]);
        let l = (b[0] - a[0]).hypot(b[1] - a[1]).max(1e-6);
        ([(b[0] - a[0]) / l, (b[1] - a[1]) / l], l)
    };
    // More than 20 degrees.
    let turns = |i: &usize| {
        let (a, b) = (side(i + n - 1).0, side(*i).0);
        a[0] * b[0] + a[1] * b[1] < 0.94
    };
    let mut corners: Vec<usize> = (0..n).filter(turns).collect();
    if corners.is_empty() {
        corners.push(0);
    }
    let around = (0..n).map(|i| side(i).1).sum::<f32>();
    let (apart, least) = (APART.max(around / MOST), LEAST.max(around / (4.0 * MOST)));
    let whole = [ring.to_vec()];
    let (mut out, mut start, mut last) = (Vec::new(), 0.0, f32::MIN);
    for (j, &from) in corners.iter().enumerate() {
        let to = corners.get(j + 1).map_or(corners[0] + n, |&c| c);
        let long = (from..to).map(|i| side(i).1).sum::<f32>();
        let count = (long / apart).ceil().max(1.0);
        let (mut i, mut before) = (from, 0.0);
        for k in 0..count as usize {
            let at = long * k as f32 / count;
            if start + at - last < least || last >= 0.0 && around - start - at < least {
                continue;
            }
            last = start + at;
            *looked += 1;
            while i + 1 < to && before + side(i).1 < at {
                before += side(i).1;
                i += 1;
            }
            let (d, a) = (side(i).0, ring[i % n]);
            let p = if k == 0 { inset(ring, from % n) } else { [a[0] + d[0] * (at - before) - d[1] * 0.25, a[1] + d[1] * (at - before) + d[0] * 0.25] };
            let clear = || !site.built(p, 0.4) && site.street(p).is_none_or(|s| s.0 < -0.3);
            let place = cell(p);
            let taken = || {
                let around = (0..9).filter_map(|k| stood.get(&[place[0] + k % 3 - 1, place[1] + k / 3 - 1]));
                around.flatten().any(|&q| dist2(p, q) < LEAST * LEAST)
            };
            if inside(&whole, p[0], p[1]) && !taken() && clear() {
                out.push(p);
            }
        }
        start += long;
    }
    out.iter().for_each(|&p| stood.entry(cell(p)).or_default().push(p));
    out
}

pub(crate) fn lamps(site: &Site, mapped: &[P2], notes: &mut Vec<String>) -> Vec<Prop> {
    let mut lost = 0;
    let mut all = Vec::new();
    for p in mapped.iter().filter(|p| site.holds(**p)) {
        let p = p.map(|v| v as f32);
        // Many lamps are mapped on the wall that carries them; those become a post in front of it.
        let Some((at, out)) = site.stand(p, 0.3).map(|q| (q, None)).or_else(|| site.front(p, 0.3).map(|(q, out)| (q, Some(out)))) else {
            lost += 1;
            continue;
        };
        // The arm reaches out over the street.
        let heading = match site.street(at) {
            _ if out.is_some() => out.map_or(0.0, |o: F2| o[0].atan2(o[1])),
            Some((depth, _, q, _)) if depth > -12.0 => (q[0] - at[0]).atan2(q[1] - at[1]),
            _ => pair(hash(&[at[0].to_bits() as u64, at[1].to_bits() as u64]))[0] * core::f32::consts::TAU,
        };
        all.push(Prop { pos: [at[0], at[1], site.step(at)], heading, high: 1.0, kind: kind::LAMP, paint: u32::MAX, wide: 1.0 });
    }
    if lost > 0 {
        notes.push(format!("{lost} mapped lamps were left out: they stand in a carriageway, a building or water."));
    }
    all
}

/// Furthest a signal stands ahead of the crossing it serves, and widest crossing with one clock, metres.
const AHEAD: f64 = 45.0;
const TOGETHER: f64 = 40.0;

/// Puts a post at every approach to a crossing that has mapped signals, on the side the traffic keeps to.
pub(crate) fn signals(site: &Site, mapped: &[i64], left: bool, notes: &mut Vec<String>) -> (Vec<Prop>, Vec<Crossing>) {
    let ways = site.ways;
    let wanted: HashSet<i64> = mapped.iter().copied().collect();
    if wanted.is_empty() {
        return Default::default();
    }
    // Street ends at each node: way, and whether it is the way's last point.
    let mut ends: HashMap<i64, Vec<(usize, bool)>> = HashMap::new();
    let mut on: BTreeMap<i64, (usize, usize)> = BTreeMap::new();
    for (k, w) in ways.iter().enumerate().filter(|w| !w.1.tunnel) {
        for (last, i) in [(false, 0), (true, w.nodes.len() - 1)] {
            ends.entry(w.nodes[i]).or_default().push((k, last));
        }
        for (i, n) in w.nodes.iter().enumerate() {
            if wanted.contains(n) {
                on.entry(*n).or_insert((k, i));
            }
        }
    }
    let arms = |n: i64| ends.get(&n).map_or(&[][..], |a| a);
    let place = |n: i64| {
        let (k, last) = arms(n)[0];
        ways[k].points[if last { ways[k].points.len() - 1 } else { 0 }]
    };
    let mut served: BTreeMap<i64, P2> = BTreeMap::new();
    let mut alone = 0;
    for (&node, &(k, i)) in &on {
        if arms(node).len() > 2 {
            served.insert(node, place(node));
            continue;
        }
        let mut best: Option<(f64, i64)> = None;
        for forward in [true, false] {
            let (mut k, mut s, mut forward) = (k, ways[k].s[i], forward);
            let mut gone = 0.0;
            for _ in 0..6 {
                let w = &ways[k];
                if !forward && w.oneway == 1 {
                    break;
                }
                gone += if forward { w.length() - s } else { s };
                let n = w.nodes[if forward { w.nodes.len() - 1 } else { 0 }];
                if gone > AHEAD {
                    break;
                }
                if arms(n).len() > 2 {
                    if best.is_none_or(|b| (gone, n) < b) {
                        best = Some((gone, n));
                    }
                    break;
                }
                let Some(&(o, last)) = arms(n).iter().find(|a| a.0 != k) else { break };
                (k, forward, s) = (o, !last, if last { ways[o].length() } else { 0.0 });
            }
        }
        match best {
            Some((_, n)) => drop(served.insert(n, place(n))),
            None => alone += usize::from(site.holds(ways[k].points[i])),
        }
    }
    if alone > 0 {
        notes.push(format!("{alone} traffic signals away from any crossing are not drawn."));
    }
    let mut crossings = Vec::new();
    let mut posts = Vec::new();
    let mut waiting: Vec<(i64, P2)> = served.iter().map(|(&n, &p)| (n, p)).collect();
    while let Some(&(leader, at)) = waiting.first() {
        let near = |p: P2| (p[0] - at[0]).hypot(p[1] - at[1]) <= TOGETHER;
        let own: Vec<(i64, P2)> = waiting.iter().copied().filter(|n| near(n.1)).collect();
        waiting.retain(|n| !near(n.1));
        // Ways are in order of importance.
        let main = own.iter().flat_map(|n| arms(n.0)).min_by_key(|a| (a.0, a.1));
        let axis = main.map_or(0.0, |&(k, last)| {
            let n = ways[k].points.len();
            let (a, b) = if last { (ways[k].points[n - 1], ways[k].points[n - 2]) } else { (ways[k].points[0], ways[k].points[1]) };
            (b[0] - a[0]).atan2(b[1] - a[1]).rem_euclid(core::f64::consts::PI)
        }) as f32;
        let crossing = Crossing { nodes: own.iter().map(|n| (n.0, n.1.map(|v| v as f32))).collect(), axis, offset: (hash(&[leader as u64]) % 100) as u8 };
        for &(node, _) in &own {
            let streets = arms(node).iter().any(|a| ways[a.0].class <= 3);
            for &(k, last) in arms(node) {
                let w = &ways[k];
                let far = w.nodes[if last { 0 } else { w.nodes.len() - 1 }];
                let link = w.length() < 30.0 && own.iter().any(|n| n.0 == far && far != node);
                if link || w.raised() || (streets && w.class > 3) || (!last && w.oneway == 1) {
                    continue;
                }
                let start = w.reach[usize::from(last)].max(0.0) + 1.5;
                let spot = [0.0, 1.5, 3.0].into_iter().find_map(|back| {
                    let s = start + back;
                    if s > w.length() - 1.0 {
                        return None;
                    }
                    let s = if last { w.length() - s } else { s };
                    let i = w.s.partition_point(|&v| v < s).clamp(1, w.s.len() - 1);
                    let (a, b, l) = (w.points[i - 1], w.points[i], (w.s[i] - w.s[i - 1]).max(1e-9));
                    let sign = if last { 1.0 } else { -1.0 };
                    let d = [(b[0] - a[0]) / l * sign, (b[1] - a[1]) / l * sign];
                    let (t, out) = ((s - w.s[i - 1]) / l, (w.half as f64 + 0.5) * if left { -1.0 } else { 1.0 });
                    let p = [a[0] + (b[0] - a[0]) * t + d[1] * out, a[1] + (b[1] - a[1]) * t - d[0] * out];
                    let q = p.map(|v| v as f32);
                    let clear = site.street(q).is_none_or(|s| s.0 < -0.2) && !site.built(q, 0.2) && !site.wet(q, 0.3);
                    clear.then_some((p, d))
                });
                let Some((p, d)) = spot.filter(|s| site.holds(s.0)) else { continue };
                let heading = d[0].atan2(d[1]) as f32;
                posts.push(Prop {
                    pos: [p[0] as f32, p[1] as f32, 1.0],
                    // Its lamps look back at the traffic.
                    heading: (-d[0]).atan2(-d[1]) as f32,
                    high: 1.0,
                    kind: kind::SIGNAL,
                    paint: u32::from(crossing.group(heading)) | u32::from(crossing.offset) << 8,
                    wide: 1.0,
                });
            }
        }
        crossings.push(crossing);
    }
    (posts, crossings)
}
