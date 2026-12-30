//! Mapped water: which part of the ground it covers, how high it stands, and where its shore runs.
use crate::ground::{Grid, SIDE};
use crate::index::{Bins, F2};
use crate::poly::{P2, Poly, cross};
use crate::region::{DRY, FULL, Lattice, N, PAD, PART, Region};
use crate::streets::Way;
use crate::sweep::{Side, sides};
use crate::{FOOT, PAVEMENT_WIDTH, circle};

/// How far the surface stands below the bank.
pub(crate) const FREEBOARD: f32 = 0.35;
/// Never closer to the ground than this, even where a cell gives way to its neighbour.
const LEAST: f32 = 0.1;
/// The bed that is left under the water, below the surface.
pub(crate) const BED: f32 = 1.2;
/// Firm ground beside a street that runs through water.
const SHOULDER: f64 = 1.0;
/// Whoever is this far above the bank is over it, not at it.
const OVER: f32 = 3.0;
/// Squares over which the noise of the survey is taken out: lowest, then average, and how far to look for dry ground.
/// Together no more than the squares kept round a cell, so that both cells at a border work from the same.
const LOWEST: usize = 2;
const AVERAGE: usize = 3;
const DRY_NEAR: usize = 3;
const _: () = assert!(LOWEST + AVERAGE + DRY_NEAR <= PAD);
/// Corners of all areas together; more is not a city block but a broken reply.
const MOST_POINTS: usize = 400_000;

/// Width of a waterway mapped as a line only, metres. Guesses.
pub(crate) fn default_width(kind: &str) -> f64 {
    match kind {
        "river" => 20.0,
        "canal" => 10.0,
        _ => 2.5,
    }
}

/// Outlines on their way into a region.
#[derive(Default)]
pub(crate) struct Outlines {
    sides: Vec<Side>,
    owners: u32,
    points: usize,
}
impl Outlines {
    pub fn area(&mut self, rings: &[Vec<P2>]) -> bool {
        self.points += rings.iter().map(Vec::len).sum::<usize>();
        if self.points > MOST_POINTS {
            return false;
        }
        rings.iter().for_each(|r| sides(r, self.owners, &mut self.sides));
        self.owners += 1;
        true
    }
    /// A line as wide as it says: a box along every stretch, and a disc at every bend.
    pub fn line(&mut self, line: &[P2], width: f64) -> bool {
        self.points += line.len() * 12;
        if self.points > MOST_POINTS {
            return false;
        }
        let half = width * 0.5;
        let mut last: Option<P2> = None;
        for w in line.windows(2) {
            let l = (w[1][0] - w[0][0]).hypot(w[1][1] - w[0][1]);
            if l < 0.01 {
                continue;
            }
            let d = [(w[1][0] - w[0][0]) / l, (w[1][1] - w[0][1]) / l];
            let r = [d[1] * half, -d[0] * half];
            let ring = [[w[0][0] + r[0], w[0][1] + r[1]], [w[1][0] + r[0], w[1][1] + r[1]], [w[1][0] - r[0], w[1][1] - r[1]], [w[0][0] - r[0], w[0][1] - r[1]]];
            sides(&ring, self.owners, &mut self.sides);
            self.owners += 1;
            if last.is_some_and(|e| (e[0] * d[1] - e[1] * d[0]).abs() > 0.02) {
                sides(circle(w[0], half * (core::f64::consts::PI / 16.0).cos(), 0).points(), self.owners, &mut self.sides);
                self.owners += 1;
            }
            last = Some(d);
        }
        true
    }
    pub fn region(mut self, bounds: &[f32; 4]) -> Result<Option<Region>, ()> {
        if self.sides.is_empty() {
            return Ok(None);
        }
        Region::build(Lattice::new(bounds), &mut self.sides, self.owners as usize)
    }
}

/// Ground and water heights at the nodes of the padded lattice.
pub(crate) struct Heights {
    lattice: Lattice,
    pub ground: Vec<f32>,
    /// Not a number away from water.
    pub level: Vec<f32>,
}
const ROW: usize = N + 1;

/// Lowest (or sum of the finite) over a box of `r` squares each way, by rows and then by columns.
fn boxed(v: &[f32], r: usize, start: f32, join: impl Fn(f32, f32) -> f32) -> Vec<f32> {
    let mut rows = vec![start; N * N];
    for j in 0..N {
        for i in 0..N {
            rows[j * N + i] = v[j * N + i.saturating_sub(r)..=j * N + (i + r).min(N - 1)].iter().fold(start, |a, &b| join(a, b));
        }
    }
    (0..N * N).map(|k| (((k / N).saturating_sub(r))..=(k / N + r).min(N - 1)).fold(start, |a, j| join(a, rows[j * N + k % N]))).collect()
}

/// Middle of the water in a square, however it is cut up.
fn centroid(region: &Region, square: usize) -> P2 {
    let o = region.lattice.corners(square % N, square / N)[0];
    let (mut sum, mut area) = ([0.0; 2], 0.0);
    for p in region.pieces(square) {
        for w in p[1..].windows(2) {
            let a = cross(p[0], w[0], w[1]);
            area += a;
            for (s, k) in sum.iter_mut().zip(0..2) {
                *s += a * ((p[0][k] - o[k]) + (w[0][k] - o[k]) + (w[1][k] - o[k])) / 3.0;
            }
        }
    }
    [o[0] + sum[0] / area.max(1e-12), o[1] + sum[1] / area.max(1e-12)]
}

/// Works out how high the water stands. The survey sees waves, ships and bridges on water, or the sea bed: the surface
/// follows the lowest heights nearby, averaged, and stays below the ground at every node, so it is never above its shore.
pub(crate) fn heights(region: &Region, sea: f32, survey: impl Fn(P2) -> f32) -> Heights {
    let l = &region.lattice;
    let mut ground: Vec<f32> = (0..ROW * ROW).map(|k| survey([l.xs[k % ROW], l.ys[k / ROW]])).collect();
    let middle: Vec<f32> = (0..N * N)
        .map(|k| {
            let q = k / N * ROW + k % N;
            0.25 * (ground[q] + ground[q + 1] + ground[q + ROW] + ground[q + ROW + 1])
        })
        .collect();
    let mut seen: Vec<f32> = (0..N * N)
        .map(|k| match region.state[k] {
            DRY => f32::MAX,
            FULL => middle[k],
            _ => survey(centroid(region, k)),
        })
        .collect();
    if seen.iter().any(|h| *h < sea) {
        // Depths, or a lake in a polder: the ground beside it tells.
        let dry: Vec<f32> = middle.iter().zip(&region.state).map(|(&h, &s)| if s == DRY { h } else { f32::MAX }).collect();
        let dry = boxed(&dry, DRY_NEAR, f32::MAX, f32::min);
        for (h, d) in seen.iter_mut().zip(&dry) {
            *h = h.max(sea.min(*d));
        }
    }
    let low = boxed(&seen, LOWEST, f32::MAX, f32::min);
    let known = |k: usize| region.state[k] != DRY;
    let sums: Vec<f32> = (0..N * N).map(|k| if known(k) { low[k] } else { 0.0 }).collect();
    let counts: Vec<f32> = (0..N * N).map(|k| f32::from(u8::from(known(k)))).collect();
    let (sums, counts) = (boxed(&sums, AVERAGE, 0.0, |a, b| a + b), boxed(&counts, AVERAGE, 0.0, |a, b| a + b));
    let mut level = vec![f32::NAN; ROW * ROW];
    for j in 0..ROW {
        for i in 0..ROW {
            let around = [
                (i > 0 && j > 0).then(|| (j - 1) * N + i - 1),
                (i < N && j > 0).then(|| (j - 1) * N + i),
                (i > 0 && j < N).then(|| j * N + i - 1),
                (i < N && j < N).then(|| j * N + i),
            ];
            let touching = || around.iter().flatten().filter(|&&q| known(q));
            let n = touching().map(|&q| counts[q]).sum::<f32>();
            if n == 0.0 {
                continue;
            }
            let calm = touching().map(|&q| sums[q]).sum::<f32>() / n;
            let k = j * ROW + i;
            if touching().any(|&q| region.state[q] == FULL) || region.contains([l.xs[i], l.ys[j]]) {
                ground[k] = calm;
            }
            level[k] = calm.min(ground[k]) - FREEBOARD;
        }
    }
    Heights { lattice: l.clone(), ground, level }
}
impl Heights {
    /// The cell's own part of a list of node heights.
    pub fn own(&self, bounds: [f32; 4], of: &[f32]) -> Grid {
        let heights = (0..(SIDE + 1) * (SIDE + 1)).map(|k| of[(k / (SIDE + 1) + PAD) * ROW + k % (SIDE + 1) + PAD]).collect();
        Grid { bounds, heights }
    }
    /// Ground on the padded lattice's triangles, none beyond them.
    pub fn at(&self, p: P2) -> Option<f32> {
        let [i, j] = self.lattice.square(p)?;
        let l = &self.lattice;
        let (u, v) = (((p[0] - l.xs[i]) / (l.xs[i + 1] - l.xs[i])) as f32, ((p[1] - l.ys[j]) / (l.ys[j + 1] - l.ys[j])) as f32);
        let k = j * ROW + i;
        let (a, b, c, d) = (self.ground[k], self.ground[k + 1], self.ground[k + ROW], self.ground[k + ROW + 1]);
        Some(if u >= v { a + u * (b - a) + v * (d - b) } else { a + v * (c - a) + u * (d - c) })
    }
}

/// The ground that streets keep when water is mapped over them. Bridges and tunnels keep none.
pub(crate) fn dams(ways: &[Way], region: &Region) -> Vec<Poly> {
    let mut out = Vec::new();
    let wet = |p: &Poly| {
        region.lattice.span(p.bounds()).is_some_and(|[i0, j0, i1, j1]| (j0..=j1).any(|j| region.state[j * N + i0..=j * N + i1].iter().any(|&s| s != DRY)))
    };
    for w in ways.iter().filter(|w| !w.raised() && !w.tunnel) {
        // A quay is often no wider than the way along it.
        let shoulder = if w.class == FOOT { 0.3 } else { SHOULDER };
        let edge = w.half as f64 + if (1..=3).contains(&w.class) { PAVEMENT_WIDTH as f64 } else { 0.0 } + shoulder;
        for k in 0..w.points.len() {
            let disc = circle(w.points[k], edge, 0);
            if wet(&disc) {
                out.push(disc);
            }
            let Some(&b) = w.points.get(k + 1) else { break };
            let a = w.points[k];
            let l = (b[0] - a[0]).hypot(b[1] - a[1]).max(1e-9);
            let r = [(b[1] - a[1]) / l * edge, -(b[0] - a[0]) / l * edge];
            let strip = Poly::new(&[[a[0] + r[0], a[1] + r[1]], [b[0] + r[0], b[1] + r[1]], [b[0] - r[0], b[1] - r[1]], [a[0] - r[0], a[1] - r[1]]], &[0; 4]);
            if wet(&strip) {
                out.push(strip);
            }
        }
    }
    out
}

/// A stretch of shore within one square, with the water on its left.
pub(crate) type Shore = [P2; 2];

#[derive(Clone, Debug)]
pub(crate) struct Water {
    pub region: Region,
    /// Surface at the nodes of the cell's own lattice; not a number away from water.
    pub level: Grid,
    pub shore: Vec<Shore>,
    /// First stretch of each square of the region.
    pub first: Vec<u32>,
}
impl Water {
    /// With its shore still to be found.
    pub fn new(region: Region, level: Grid) -> Self {
        Self { region, level, shore: Vec::new(), first: Vec::new() }
    }
    /// Finds the shore of the next rows of squares. True once it is whole.
    pub fn find_shore(&mut self, boxes: &mut Boxes, rows: usize) -> bool {
        let from = self.first.len() / N;
        shoreline(&self.region, boxes, from..from.saturating_add(rows).min(N), &mut self.shore, &mut self.first);
        let whole = self.first.len() == N * N;
        if whole {
            self.first.push(self.shore.len() as u32);
        }
        whole
    }
    pub fn holds(&self, x: f32, y: f32) -> bool {
        self.region.contains([x as f64, y as f64])
    }
    /// What has to be gone through to tell whether it holds this place: the stretches of shore in its square.
    pub fn stretches(&self, x: f32, y: f32) -> usize {
        self.region.lattice.square([x as f64, y as f64]).map_or(0, |[i, j]| (self.first[j * N + i + 1] - self.first[j * N + i]) as usize)
    }
    /// Height of the surface at a place in the water or on its shore. A shore along a line of the lattice also counts to the
    /// dry square beyond, some of whose corners have no height: then those that have one tell.
    pub fn height(&self, x: f32, y: f32) -> f32 {
        let z = self.level.height(x, y);
        if !z.is_nan() {
            return z;
        }
        let [w, s, e, n] = self.level.bounds;
        let at = |v: f32, lo: f32, hi: f32| ((v - lo) / (hi - lo) * SIDE as f32).clamp(0.0, SIDE as f32);
        let (fx, fy) = (at(x, w, e), at(y, s, n));
        let (i, j) = ((fx as usize).min(SIDE - 1), (fy as usize).min(SIDE - 1));
        let (mut sum, mut all) = (0.0, 0.0);
        for (a, b) in [(0, 0), (1, 0), (0, 1), (1, 1)] {
            let z = self.level.heights[(j + b) * (SIDE + 1) + i + a];
            let share = (1.0 - (fx - (i + a) as f32).abs()) * (1.0 - (fy - (j + b) as f32).abs()) + 1e-6;
            if !z.is_nan() {
                (sum, all) = (sum + z * share, all + share);
            }
        }
        sum / all
    }
    /// Lowers the surface where the ground came down after it was worked out.
    pub fn sink(&mut self, ground: Option<&Grid>) {
        for (k, z) in self.level.heights.iter_mut().enumerate() {
            // `min` would take the ground for a height that is not a number.
            let most = ground.map_or(0.0, |g| g.heights[k]) - LEAST;
            if *z > most {
                *z = most;
            }
        }
    }
    /// The square of the region under square i, j of the cell.
    pub fn square(i: usize, j: usize) -> usize {
        (j + PAD) * N + i + PAD
    }
    pub fn state(&self, i: usize, j: usize) -> u8 {
        self.region.state[Self::square(i, j)]
    }
    /// True where any of the squares under a box holds water.
    pub fn under(&self, b: [f64; 4]) -> bool {
        self.region.lattice.span(b).is_some_and(|[i0, j0, i1, j1]| (j0..=j1).any(|j| self.region.state[j * N + i0..=j * N + i1].iter().any(|&s| s != DRY)))
    }
    /// Stretches of shore in one square of the region.
    pub fn along(&self, square: usize) -> &[Shore] {
        &self.shore[self.first[square] as usize..self.first[square + 1] as usize]
    }
}

/// Boxes around the pieces of every square. Streets along the water can cut a square into a hundred of them, and most pairs are
/// told apart by their boxes.
#[derive(Default)]
pub(crate) struct Boxes {
    list: Vec<[f64; 4]>,
    first: Vec<usize>,
}
fn around(p: &[P2]) -> [f64; 4] {
    p.iter().fold([f64::MAX, f64::MAX, f64::MIN, f64::MIN], |b, q| [b[0].min(q[0]), b[1].min(q[1]), b[2].max(q[0]), b[3].max(q[1])])
}

/// Every edge of every piece, less what it shares with a neighbour.
fn shoreline(region: &Region, boxes: &mut Boxes, rows: core::ops::Range<usize>, out: &mut Vec<Shore>, first: &mut Vec<u32>) {
    const NEAR: f64 = 1e-4;
    let l = &region.lattice;
    let (mut open, mut next): (Vec<[f64; 2]>, Vec<[f64; 2]>) = (Vec::new(), Vec::new());
    if boxes.first.is_empty() {
        for square in 0..N * N {
            boxes.first.push(boxes.list.len());
            boxes.list.extend(region.pieces(square).map(around));
        }
    }
    let boxed = |square: usize| region.pieces(square).zip(&boxes.list[boxes.first[square]..]);
    for square in rows.start * N..rows.end * N {
        first.push(out.len() as u32);
        let (i, j) = (square % N, square / N);
        if region.state[square] == DRY {
            continue;
        }
        let corners = l.corners(i, j);
        // South, east, north, west.
        let beside = [(j > 0).then(|| square - N), (i + 1 < N).then_some(square + 1), (j + 1 < N).then_some(square + N), (i > 0).then(|| square - 1)];
        if region.state[square] == FULL && beside.iter().all(|b| b.is_none_or(|b| region.state[b] == FULL)) {
            continue;
        }
        let whole = (region.state[square] == FULL).then_some(&corners[..]);
        for piece in whole.into_iter().chain(region.pieces(square)) {
            for e in 0..piece.len() {
                let (a, b) = (piece[e], piece[(e + 1) % piece.len()]);
                let len = (b[0] - a[0]).hypot(b[1] - a[1]);
                if len < 1e-3 {
                    continue;
                }
                let d = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
                let side = (0..4).find(|&s| {
                    let (axis, line) = [(1, l.ys[j]), (0, l.xs[i + 1]), (1, l.ys[j + 1]), (0, l.xs[i])][s];
                    (a[axis] - line).abs() < 1e-6 && (b[axis] - line).abs() < 1e-6
                });
                let next_door = match side.map(|s| beside[s]) {
                    // The end of what is known, not a shore.
                    Some(None) => continue,
                    Some(Some(q)) if region.state[q] == FULL => continue,
                    Some(q) => q,
                    None => None,
                };
                open.clear();
                open.push([0.0, len]);
                let own = around(&[a, b]);
                let mut less = |(p, o): (&[P2], &[f64; 4])| {
                    if o[0] > own[2] + NEAR || o[2] < own[0] - NEAR || o[1] > own[3] + NEAR || o[3] < own[1] - NEAR {
                        return;
                    }
                    for k in 0..p.len() {
                        let (c, e) = (p[k], p[(k + 1) % p.len()]);
                        let off = |q: P2| ((q[0] - a[0]) * d[1] - (q[1] - a[1]) * d[0]).abs();
                        let on = |q: P2| (q[0] - a[0]) * d[0] + (q[1] - a[1]) * d[1];
                        let (from, to) = (on(e), on(c));
                        if to <= from || to < 0.0 || from > len {
                            continue;
                        }
                        // Judged where the two lie side by side: long edges can part beyond that.
                        let at = |t: f64| {
                            let s = ((t - from) / (to - from)).clamp(0.0, 1.0);
                            off([e[0] + (c[0] - e[0]) * s, e[1] + (c[1] - e[1]) * s])
                        };
                        if at(0.0) > NEAR || at(len) > NEAR {
                            continue;
                        }
                        next.clear();
                        for &[s, t] in &open {
                            if from > s + 1e-3 {
                                next.push([s, t.min(from)]);
                            }
                            if to < t - 1e-3 {
                                next.push([s.max(to), t]);
                            }
                        }
                        next.retain(|v| v[1] - v[0] > 2e-3);
                        core::mem::swap(&mut open, &mut next);
                    }
                };
                if let Some(q) = next_door {
                    boxed(q).for_each(&mut less);
                }
                boxed(square).filter(|(p, _)| p.as_ptr() != piece.as_ptr()).for_each(&mut less);
                for &[s, t] in &open {
                    let at = |s: f64| {
                        if s <= 0.0 {
                            a
                        } else if s >= len {
                            b
                        } else {
                            [a[0] + d[0] * s, a[1] + d[1] * s]
                        }
                    };
                    let (p, q) = (at(s), at(t));
                    // Cut at the square's diagonal, where the ground bends.
                    let side = |p: P2| (p[0] - corners[0][0]) * (corners[2][1] - corners[0][1]) - (p[1] - corners[0][1]) * (corners[2][0] - corners[0][0]);
                    let (u, v) = (side(p), side(q));
                    if u * v < 0.0 && u.abs().min(v.abs()) > 1e-2 {
                        let m = [p[0] + (q[0] - p[0]) * (u / (u - v)), p[1] + (q[1] - p[1]) * (u / (u - v))];
                        out.extend([[p, m], [m, q]]);
                    } else {
                        out.push([p, q]);
                    }
                }
            }
        }
    }
}

/// Shores as the low walls that feet and wheels meet, in and just around the cell.
#[derive(Clone, Debug)]
pub(crate) struct Bank {
    pub a: F2,
    pub b: F2,
    /// Feet above this are over the water, not at its edge.
    pub top: f32,
}
pub(crate) fn banks(water: &Water, bounds: [f32; 4], ground: impl Fn(f32, f32) -> f32) -> (Vec<Bank>, Bins) {
    let near = 4.0;
    let list: Vec<Bank> = water
        .shore
        .iter()
        .map(|s| s.map(|p| p.map(|v| v as f32)))
        .filter(|[a, b]| {
            a[0].max(b[0]) > bounds[0] - near && a[0].min(b[0]) < bounds[2] + near && a[1].max(b[1]) > bounds[1] - near && a[1].min(b[1]) < bounds[3] + near
        })
        .map(|[a, b]| Bank { a, b, top: ground((a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5) + OVER })
        .collect();
    let bins = Bins::build(&list.iter().map(|s| (s.a, s.b)).collect::<Vec<_>>(), false);
    (list, bins)
}

/// How far each node of the padded lattice is from the shore, and the nearest stretch of it.
pub(crate) struct Offing {
    nearest: Vec<u32>,
}
impl Offing {
    pub fn new(water: &Water) -> Self {
        let l = &water.region.lattice;
        let mut o = Self { nearest: vec![u32::MAX; ROW * ROW] };
        let mut far = vec![f64::MAX; ROW * ROW];
        let mut offer = |far: &mut [f64], k: usize, s: u32| {
            if s != u32::MAX && s != o.nearest[k] {
                let d = away2([l.xs[k % ROW], l.ys[k / ROW]], &water.shore[s as usize]);
                if d < far[k] {
                    (far[k], o.nearest[k]) = (d, s);
                }
            }
            o.nearest[k]
        };
        for square in 0..N * N {
            let k = square / N * ROW + square % N;
            for s in water.first[square]..water.first[square + 1] {
                for q in [k, k + 1, k + ROW, k + ROW + 1] {
                    offer(&mut far, q, s);
                }
            }
        }
        if water.shore.is_empty() {
            return o;
        }
        // Each pass hands the nearest stretch on to the nodes beside; two there and back settle all but odd corners.
        for pass in 0..4 {
            for n in 0..ROW * ROW {
                let k = if pass % 2 == 0 { n } else { ROW * ROW - 1 - n };
                let (i, j) = (k % ROW, k / ROW);
                let mine = offer(&mut far, k, u32::MAX);
                if mine == u32::MAX {
                    continue;
                }
                for (di, dj) in [(1i32, 0i32), (1, 1), (0, 1), (-1, 1), (-1, 0), (-1, -1), (0, -1), (1, -1)] {
                    let (a, b) = (i as i32 + di, j as i32 + dj);
                    if (0..ROW as i32).contains(&a) && (0..ROW as i32).contains(&b) {
                        offer(&mut far, b as usize * ROW + a as usize, mine);
                    }
                }
            }
        }
        o
    }
    /// Decimetres to the shore from a place in a square of the region. Beyond 60 m only what both cells at a border can
    /// know is said, so that they agree there: the value can then be too small.
    pub fn at(&self, water: &Water, p: P2, square: usize) -> u16 {
        let k = square / N * ROW + square % N;
        let own = water.along(square).iter().map(|s| away(p, s));
        let corners = [k, k + 1, k + ROW, k + ROW + 1].into_iter().filter_map(|q| water.shore.get(self.nearest[q] as usize)).map(|s| away(p, s));
        let l = &water.region.lattice;
        let inside = (p[0] - l.xs[PAD]).min(l.xs[PAD + SIDE] - p[0]).min(p[1] - l.ys[PAD]).min(l.ys[PAD + SIDE] - p[1]).max(0.0);
        (own.chain(corners).fold(60.0 + inside, f64::min) * 10.0).round() as u16
    }
}

pub(crate) fn away(p: P2, s: &Shore) -> f64 {
    away2(p, s).sqrt()
}
/// The square of it, which is enough to tell which is nearer.
fn away2(p: P2, s: &Shore) -> f64 {
    let d = [s[1][0] - s[0][0], s[1][1] - s[0][1]];
    let t = (((p[0] - s[0][0]) * d[0] + (p[1] - s[0][1]) * d[1]) / (d[0] * d[0] + d[1] * d[1]).max(1e-12)).clamp(0.0, 1.0);
    (p[0] - s[0][0] - d[0] * t).powi(2) + (p[1] - s[0][1] - d[1] * t).powi(2)
}

/// Pieces of a square: itself when it is all water.
pub(crate) fn pieces<'a>(region: &'a Region, square: usize, corners: &'a [P2; 4]) -> impl Iterator<Item = &'a [P2]> {
    (region.state[square] == FULL)
        .then_some(&corners[..])
        .into_iter()
        .chain((region.state[square] == PART).then(|| region.pieces(square)).into_iter().flatten())
}
