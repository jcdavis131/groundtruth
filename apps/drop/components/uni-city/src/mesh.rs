//! Triangles for one cell. Streets are cut into convex pieces that never overlap: each piece loses whatever an earlier
//! piece already covers, and crossings fill what is left. The ground is cut away under streets in the same way.
use crate::ground::{Grid, SIDE, node};
use crate::index::Bins;
use crate::poly::{P2, Poly, ring_area, triangulate};
use crate::region::{DRY, PAD};
use crate::streets::Way;
use crate::water::{self, BED, Offing, Water};
use crate::{Building, Cell, City, FOOT, KERB_HEIGHT, PAVEMENT_WIDTH, ROAD_LIFT, Road};
use std::collections::BTreeMap;

/// Kinds, in `normal[3]`: 0 ground, 1 road, 2 pavement, kerb and bridge sides, 3 wall, 4 roof, 6 water.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Vertex {
    pub pos: [f32; 3],
    pub uv: [f32; 2],
    pub normal: [i8; 4],
    /// Water: decimetres to the shore. Road and pavement: class, half width in cm, oneway + 1, dm to the edge of the nearest crossing (0 inside one).
    pub data: [u16; 4],
    /// Of a wall: height of the whole building in dm if this is a lower part of it. 0 for everything else.
    pub spare: u32,
}
const _: () = assert!(size_of::<Vertex>() == 36 && core::mem::offset_of!(Vertex, normal) == 20 && core::mem::offset_of!(Vertex, data) == 24);

#[derive(Clone, Debug, Default)]
pub struct Mesh {
    pub vertices: Vec<Vertex>,
    pub indices: Vec<u32>,
}

const GROUND: i8 = 0;
const ROAD: i8 = 1;
const PAVEMENT: i8 = 2;
const WALL: i8 = 3;
const ROOF: i8 = 4;
const WATER: i8 = 6;

/// How far the ground sinks under streets, plus as much again as it bends there: a street piece is flat, the ground is not.
const SUNK: f32 = 0.35;
const LONGEST_QUAD: f64 = 8.0;
const PARAPET: f32 = 0.6;
const PARAPET_FROM: f32 = 9.0;
const SLAB: f32 = 0.9;
/// A street piece further off the bent ground than this is cut along the ground's own triangles, metres.
/// Neighbouring pieces differ by as much where only one is cut; at 0.02 the ground showed through as specks.
const DRAPE: f32 = 0.003;
/// A deck lower than this above the ground still replaces it.
const LOW_DECK: f32 = 0.6;

const KERB_EDGE: u8 = 1;
const OPEN_EDGE: u8 = 2;

impl Mesh {
    fn quad(&mut self, v: [Vertex; 4]) {
        let k = self.vertices.len() as u32;
        self.vertices.extend_from_slice(&v);
        self.indices.extend_from_slice(&[k, k + 1, k + 2, k, k + 2, k + 3]);
    }
}

/// Maps a point on a street piece to metres along it, metres across it (positive to the right) and height.
#[derive(Clone, Copy)]
struct Strip {
    o: P2,
    d: P2,
    len: f64,
    /// Slant of the start and end cuts: metres along per metre across.
    slant: [f64; 2],
    along: f64,
    to_end: [f64; 2],
    /// Deck heights at both ends of a raised bridge; otherwise it lies on the ground.
    deck: Option<[f32; 2]>,
    data: [u16; 3],
}
impl Strip {
    fn right(&self) -> P2 {
        [self.d[1], -self.d[0]]
    }
    fn point(&self, t: f64, v: f64) -> P2 {
        let (r, x) = (self.right(), t * self.len + v * (self.slant[0] + (self.slant[1] - self.slant[0]) * t));
        [self.o[0] + self.d[0] * x + r[0] * v, self.o[1] + self.d[1] * x + r[1] * v]
    }
    fn locate(&self, p: P2) -> (f64, f64) {
        let (q, r) = ([p[0] - self.o[0], p[1] - self.o[1]], self.right());
        let v = q[0] * r[0] + q[1] * r[1];
        let x = q[0] * self.d[0] + q[1] * self.d[1];
        ((x - v * self.slant[0]) / (self.len + v * (self.slant[1] - self.slant[0])).max(1e-6), v)
    }
    /// Counter-clockwise from above.
    fn patch(&self, t: [f64; 2], left: f64, right: f64, tags: [u8; 4]) -> Poly {
        Poly::new(&[self.point(t[0], right), self.point(t[1], right), self.point(t[1], left), self.point(t[0], left)], &tags)
    }
    fn height(&self, grid: Option<&Grid>, p: P2) -> f32 {
        match self.deck {
            Some([a, b]) => a + (b - a) * self.locate(p).0.clamp(0.0, 1.0) as f32,
            None => grid.map_or(0.0, |g| g.height(p[0] as f32, p[1] as f32)),
        }
    }
}

#[derive(Clone, Copy)]
struct Face {
    poly: Poly,
    strip: u32,
}

#[derive(Default)]
struct Streets {
    strips: Vec<Strip>,
    roads: Vec<Face>,
    fills: Vec<Face>,
    pavements: Vec<Face>,
    pavement_fills: Vec<Face>,
    /// Outlines cut out of the ground, a little inside the street's edge.
    cuts: Vec<Poly>,
    /// Boxes round the cuts under low decks, and the strip of each deck.
    deck_cuts: Vec<([f64; 4], u32)>,
    slabs: Vec<Face>,
    /// Where the ways being laid end, by the number of the place.
    crossings: BTreeMap<i64, (P2, Vec<Arm>)>,
}

struct Arm {
    out: P2,
    half: f64,
    class: u8,
    deck: Option<f32>,
    /// Metres the street runs straight on from the crossing.
    straight: f64,
}

fn paved(class: u8) -> bool {
    (1..=3).contains(&class)
}

pub(crate) fn circle(c: P2, r: f64, tag: u8) -> Poly {
    let r = r / (core::f64::consts::PI / 16.0).cos();
    let p: [P2; 16] = core::array::from_fn(|k| {
        let (sin, cos) = (k as f64 * core::f64::consts::TAU / 16.0).sin_cos();
        [c[0] + r * cos, c[1] + r * sin]
    });
    Poly::new(&p, &[tag; 16])
}

impl Streets {
    /// Lays the ways of a list from one on, as many as fit into `most` points or at least one, and says which is next. Streets
    /// for people on foot are laid after all others, so that they only fill what the streets and their pavements leave open.
    fn lay(&mut self, ways: &[Way], from: usize, most: usize, (grid, water, bounds): (Option<&Grid>, Option<&Water>, [f64; 4])) -> usize {
        let (mut next, mut points) = (from, 0);
        while next < ways.len() && points < most {
            let way = &ways[next];
            next += 1;
            points += way.points.len();
            if way.tunnel || way.points.len() < 2 {
                continue;
            }
            self.way(way, grid, water, bounds);
            let n = way.points.len();
            for last in [false, true] {
                let at = |k: usize| if last { n - 1 - k } else { k };
                let step = |k: usize| {
                    let (a, b) = (way.points[at(k)], way.points[at(k + 1)]);
                    let l = (b[0] - a[0]).hypot(b[1] - a[1]).max(1e-9);
                    ([(b[0] - a[0]) / l, (b[1] - a[1]) / l], l)
                };
                let (out, mut straight) = step(0);
                for k in 1..n - 1 {
                    let (d, l) = step(k);
                    if d[0] * out[0] + d[1] * out[1] < 0.9995 {
                        break;
                    }
                    straight += l;
                }
                let arm = Arm { out, half: way.half as f64, class: way.class, deck: way.raised().then(|| way.z[at(0)]), straight };
                self.crossings.entry(way.nodes[at(0)]).or_insert_with(|| (way.points[at(0)], Vec::new())).1.push(arm);
            }
        }
        next
    }
    /// The crossings of the ways laid so far.
    fn join(&mut self, bounds: [f64; 4]) {
        let mut crossings = core::mem::take(&mut self.crossings);
        for (at, arms) in crossings.values_mut() {
            if arms.len() > 1 && !outside(&[at[0] - 40.0, at[1] - 40.0, at[0] + 40.0, at[1] + 40.0], &bounds) {
                self.crossing(*at, arms);
            }
        }
        // Crossings come after every street, so they only fill what the streets leave open.
        self.roads.append(&mut self.fills);
        self.pavements.append(&mut self.pavement_fills);
    }
    /// Lets go of all that lies wholly outside the cell.
    fn trim(&mut self, bounds: [f64; 4]) {
        for list in [&mut self.roads, &mut self.pavements, &mut self.slabs] {
            list.retain(|f| !outside(&f.poly.bounds(), &bounds));
        }
        self.cuts.retain(|c| !outside(&c.bounds(), &bounds));
    }

    fn way(&mut self, way: &Way, grid: Option<&Grid>, water: Option<&Water>, bounds: [f64; 4]) {
        let n = way.points.len();
        let half = way.half as f64;
        let edge = if paved(way.class) { half + PAVEMENT_WIDTH as f64 } else { half };
        let data = [way.class as u16, (way.half * 100.0).round() as u16, (way.oneway + 1) as u16];
        let dir = |k: usize| {
            let (a, b, l) = (way.points[k], way.points[k + 1], (way.s[k + 1] - way.s[k]).max(1e-9));
            [(b[0] - a[0]) / l, (b[1] - a[1]) / l]
        };
        let deck = way.raised().then_some(&way.z);
        // Slant of the cut at each bend, or none where the bend is too sharp to share one.
        let mut start = 0.0;
        for i in 0..n - 1 {
            let (d, len) = (dir(i), way.s[i + 1] - way.s[i]);
            let mut finish = 0.0;
            if i + 2 < n {
                let e = dir(i + 1);
                let (sin, cos) = (d[0] * e[1] - d[1] * e[0], d[0] * e[0] + d[1] * e[1]);
                let tan = sin / (1.0 + cos).max(1e-9);
                if cos > 0.5 && tan.abs() * edge < 0.45 * len.min(way.s[i + 2] - way.s[i + 1]) {
                    finish = tan;
                } else {
                    let z = deck.map(|z| z[i + 1]);
                    self.disc(way.points[i + 1], half, paved(way.class), z, d, [data[0], data[1], data[2]]);
                }
            }
            let strip = Strip {
                o: way.points[i],
                d,
                len,
                slant: [start, finish],
                along: way.s[i],
                to_end: [way.to_end(way.s[i]), way.to_end(way.s[i + 1])],
                deck: deck.map(|z| [z[i], z[i + 1]]),
                data,
            };
            start = -finish;
            let whole = strip.patch([0.0, 1.0], -edge, edge, [OPEN_EDGE, 0, OPEN_EDGE, 0]);
            if outside(&whole.bounds(), &bounds) {
                continue;
            }
            let clearance = |p: P2, z: f32| z - grid.map_or(0.0, |g| g.height(p[0] as f32, p[1] as f32));
            let low = strip.deck.is_none_or(|z| clearance(way.points[i], z[0]).max(clearance(way.points[i + 1], z[1])) < LOW_DECK);
            // On a hillside one side of a deck can be in the ground while the other is in the air.
            let sides = strip.deck.map(|z| {
                let at = |t: f64, v: f64| clearance(strip.point(t, v), z[t as usize]);
                [at(0.0, -edge), at(0.0, edge), at(1.0, -edge), at(1.0, edge)]
            });
            let buried = sides.is_some_and(|c| c.iter().any(|&c| c < 0.25));
            let hangs =
                !low || strip.deck.is_some() && water.is_some_and(|w| w.under(whole.bounds())) || sides.is_some_and(|c| c.iter().any(|&c| c >= LOW_DECK));
            if low || buried {
                let inset = if paved(way.class) { edge - 0.25 } else { edge - 0.2 };
                let cut = strip.patch([0.0, 1.0], -inset, inset, [0; 4]);
                if strip.deck.is_some() {
                    self.deck_cuts.push((cut.bounds(), self.strips.len() as u32));
                    self.strips.push(strip);
                }
                self.cuts.push(cut);
            }
            // Extra cuts where the distance to the next crossing changes direction, so that it stays exact in between.
            let mut cuts = [0.0f64; 8];
            let mut count = 1;
            let parts = (len / LONGEST_QUAD).ceil().max(1.0) as usize;
            for k in 1..parts.min(4) {
                cuts[count] = k as f64 / parts as f64;
                count += 1;
            }
            let (r, total) = (way.reach.map(|r| r.max(0.0)), way.length());
            for s in [r[0], total - r[1], 0.5 * (total + r[0] - r[1])] {
                let t = (s - way.s[i]) / len.max(1e-9);
                if t > 0.01 && t < 0.99 {
                    cuts[count] = t;
                    count += 1;
                }
            }
            cuts[..count].sort_by(f64::total_cmp);
            cuts[count] = 1.0;
            for w in cuts[..=count].windows(2) {
                if (w[1] - w[0]) * len < 1e-3 {
                    continue;
                }
                let at = |t: f64| strip.along + t * len;
                let piece = self.strips.len() as u32;
                // The same straight line, with crossing distances read at this piece's own ends.
                let (e0, e1) = (way.to_end(at(w[0])), way.to_end(at(w[1])));
                let slope = (e1 - e0) / (w[1] - w[0]);
                self.strips.push(Strip { to_end: [e0 - slope * w[0], e0 + slope * (1.0 - w[0])], ..strip });
                let (first, last) = (i == 0 && w[0] == 0.0, i + 2 == n && w[1] == 1.0);
                let cap = |on: bool| if on { OPEN_EDGE } else { 0 };
                if way.class == FOOT {
                    self.pavements.push(Face { poly: strip.patch([w[0], w[1]], -half, half, [OPEN_EDGE, cap(last), OPEN_EDGE, cap(first)]), strip: piece });
                    continue;
                }
                self.roads.push(Face { poly: strip.patch([w[0], w[1]], -half, half, [0; 4]), strip: piece });
                if paved(way.class) {
                    self.pavements.push(Face { poly: strip.patch([w[0], w[1]], half, edge, [OPEN_EDGE, cap(last), KERB_EDGE, cap(first)]), strip: piece });
                    self.pavements.push(Face { poly: strip.patch([w[0], w[1]], -edge, -half, [KERB_EDGE, cap(last), OPEN_EDGE, cap(first)]), strip: piece });
                }
            }
            if hangs {
                self.strips.push(strip);
                self.slabs.push(Face { poly: whole, strip: self.strips.len() as u32 - 1 });
            }
        }
    }

    fn flat(&mut self, at: P2, d: P2, deck: Option<f32>, data: [u16; 3]) -> u32 {
        self.strips.push(Strip { o: at, d, len: 1.0, slant: [0.0; 2], along: 0.0, to_end: [0.0; 2], deck: deck.map(|z| [z, z]), data });
        self.strips.len() as u32 - 1
    }
    fn disc(&mut self, at: P2, r: f64, pavement: bool, deck: Option<f32>, d: P2, data: [u16; 3]) {
        let strip = self.flat(at, d, deck, data);
        if data[0] == u16::from(FOOT) {
            self.pavement_fills.push(Face { poly: circle(at, r, OPEN_EDGE), strip });
        } else {
            self.fills.push(Face { poly: circle(at, r, 0), strip });
        }
        if pavement {
            self.pavement_fills.push(Face { poly: circle(at, r + PAVEMENT_WIDTH as f64, OPEN_EDGE), strip });
        }
        if deck.is_none() {
            self.cuts.push(circle(at, r + if pavement { PAVEMENT_WIDTH as f64 - 0.25 } else { -0.2 }, 0));
        }
    }
    fn crossing(&mut self, at: P2, arms: &mut [Arm]) {
        let mut halves: Vec<f64> = arms.iter().map(|a| a.half).collect();
        halves.sort_by(|a, b| b.total_cmp(a));
        let r = halves[1];
        let class = arms.iter().map(|a| a.class).min().unwrap_or(4);
        let deck = if arms.iter().all(|a| a.deck.is_some()) { arms[0].deck } else { None };
        let data = [class as u16, (r * 100.0).round() as u16, 1];
        let d = arms[0].out;
        self.disc(at, r, arms.iter().filter(|a| paved(a.class)).count() > 1, deck, d, data);
        arms.sort_by(|a, b| a.out[1].atan2(a.out[0]).total_cmp(&b.out[1].atan2(b.out[0])));
        let strip = self.strips.len() as u32 - 1;
        // Rounded corners between neighbouring arms.
        for i in 0..arms.len() {
            let (a, b) = (&arms[i], &arms[(i + 1) % arms.len()]);
            if !paved(a.class) || !paved(b.class) || arms.len() < 3 {
                continue;
            }
            let (sin, cos) = (a.out[0] * b.out[1] - a.out[1] * b.out[0], a.out[0] * b.out[0] + a.out[1] * b.out[1]);
            let gap = sin.atan2(cos);
            if !(0.6..2.55).contains(&gap) {
                continue;
            }
            let (x, y) = ((b.half + a.half * cos) / sin, (a.half + b.half * cos) / sin);
            let side = 3.5f64.min(a.straight - x).min(b.straight - y);
            if side < 1.0 {
                continue;
            }
            let corner = [at[0] + a.out[0] * x - a.out[1] * a.half, at[1] + a.out[1] * x + a.out[0] * a.half];
            let (h, mid) = ((gap * 0.5).cos(), [a.out[0] + b.out[0], a.out[1] + b.out[1]]);
            let k = side / h / mid[0].hypot(mid[1]).max(1e-9);
            let centre = [corner[0] + mid[0] * k, corner[1] + mid[1] * k];
            let from = [corner[0] + a.out[0] * side - centre[0], corner[1] + a.out[1] * side - centre[1]];
            let arc = |k: usize| {
                let (sin, cos) = (-(core::f64::consts::PI - gap) * k as f64 / 5.0).sin_cos();
                [centre[0] + from[0] * cos - from[1] * sin, centre[1] + from[0] * sin + from[1] * cos]
            };
            for k in 0..5 {
                self.fills.push(Face { poly: Poly::new(&[corner, arc(k), arc(k + 1)], &[0; 3]), strip });
            }
        }
    }
}

fn outside(b: &[f64; 4], of: &[f64; 4]) -> bool {
    b[2] <= of[0] || b[0] >= of[2] || b[3] <= of[1] || b[1] >= of[3]
}

fn boxes<'a>(polys: impl Iterator<Item = &'a Poly>) -> Bins {
    let list: Vec<_> = polys
        .map(|p| {
            let b = p.bounds();
            ([b[0] as f32 - 0.01, b[1] as f32 - 0.01], [b[2] as f32 + 0.01, b[3] as f32 + 0.01])
        })
        .collect();
    Bins::build(&list, true)
}

/// Working lists, reused from piece to piece.
#[derive(Default)]
struct Scratch {
    near: Vec<u32>,
    now: Vec<Poly>,
    next: Vec<Poly>,
}
impl Scratch {
    fn gather(&mut self, bins: &Bins, b: [f64; 4], below: u32) {
        self.near.clear();
        bins.near([b[0] as f32, b[1] as f32], [b[2] as f32, b[3] as f32], |k| {
            if k < below {
                self.near.push(k);
            }
            true
        });
        self.near.sort_unstable();
        self.near.dedup();
    }
    fn cut(&mut self, q: &Poly, tag: u8) -> bool {
        self.next.clear();
        let mut any = false;
        for p in &self.now {
            if p.minus(q, tag, &mut self.next) { any = true } else { self.next.push(*p) }
        }
        core::mem::swap(&mut self.now, &mut self.next);
        any
    }
}

/// The nodes of the ground in the making: where they are, how deep they sink, and their numbers in the mesh, sunk or not.
struct Soil {
    nodes: Vec<[f32; 3]>,
    sink: Vec<f32>,
    bins: Bins,
    open: Vec<u32>,
    sunk: Vec<u32>,
    is_cut: Vec<[bool; 2]>,
}

struct Builder<'a> {
    mesh: Mesh,
    grid: Option<&'a Grid>,
    slopes: Vec<[f32; 2]>,
}
impl Builder<'_> {
    fn normal(&self, x: f32, y: f32, kind: i8) -> [i8; 4] {
        let Some(g) = self.grid else { return [0, 0, 127, kind] };
        let [w, s, e, n] = g.bounds;
        let (fx, fy) = (((x - w) / (e - w) * SIDE as f32).clamp(0.0, SIDE as f32), ((y - s) / (n - s) * SIDE as f32).clamp(0.0, SIDE as f32));
        let (i, j) = ((fx as usize).min(SIDE - 1), (fy as usize).min(SIDE - 1));
        let (u, v, k) = (fx - i as f32, fy - j as f32, j * (SIDE + 1) + i);
        let mix = |c: usize| {
            let z = |k: usize| self.slopes[k][c];
            (z(k) * (1.0 - u) + z(k + 1) * u) * (1.0 - v) + (z(k + SIDE + 1) * (1.0 - u) + z(k + SIDE + 2) * u) * v
        };
        pack([-mix(0), -mix(1), 1.0], kind)
    }
    fn fan(&mut self, first: u32, n: usize) {
        for k in 1..n as u32 - 1 {
            self.mesh.indices.extend_from_slice(&[first, first + k, first + k + 1]);
        }
    }
    /// Lays a street piece on the ground, cut finer only where the ground bends under it.
    fn drape(&mut self, poly: &Poly, strip: &Strip, kind: i8) {
        let Some(g) = self.grid.filter(|_| strip.deck.is_none() && poly.points().len() > 2) else { return self.street(poly, strip, kind) };
        let at = |p: P2| g.height(p[0] as f32, p[1] as f32);
        let p = poly.points();
        let middle = |a: P2, b: P2| [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
        let level = |a: P2, b: P2| {
            let (za, zb, m) = (at(a), at(b), middle(a, b));
            [(middle(a, m), 0.25), (m, 0.5), (middle(m, b), 0.75)].iter().all(|&(q, t)| (za + (zb - za) * t - at(q)).abs() < DRAPE)
        };
        if (0..p.len()).all(|i| level(p[i], p[(i + 1) % p.len()])) && (2..p.len()).all(|i| level(p[0], p[i]) && level(p[i - 1], middle(p[0], p[i]))) {
            return self.street(poly, strip, kind);
        }
        let [w, s, e, n] = g.bounds.map(f64::from);
        let (dx, dy) = ((e - w) / SIDE as f64, (n - s) / SIDE as f64);
        let [x0, y0, x1, y1] = poly.bounds();
        let square = |v: f64, o: f64, d: f64| (((v - o) / d) as usize).min(SIDE - 1);
        let mut rest = *poly;
        for i in square(x0, w, dx)..=square(x1, w, dx) {
            let x = w + (i + 1) as f64 * dx;
            let (mut column, right) = if i + 1 < SIDE { rest.split([x, 0.0], [x, 1.0], 0) } else { (rest, Poly::EMPTY) };
            rest = right;
            for j in square(y0, s, dy)..=square(y1, s, dy) {
                let y = s + (j + 1) as f64 * dy;
                let (above, below) = if j + 1 < SIDE { column.split([0.0, y], [1.0, y], 0) } else { (Poly::EMPTY, column) };
                column = above;
                let (left, right) = below.split([x - dx, y - dy], [x, y], 0);
                for part in [left, right] {
                    if part.area() > 1e-5 {
                        self.street(&part, strip, kind);
                    }
                }
            }
        }
    }
    /// One street piece, with a face down from each marked edge.
    fn street(&mut self, poly: &Poly, strip: &Strip, kind: i8) {
        let n = poly.points().len();
        if n < 3 {
            return;
        }
        let lift = ROAD_LIFT + if kind == PAVEMENT { KERB_HEIGHT } else { 0.0 };
        let first = self.mesh.vertices.len() as u32;
        for &p in poly.points() {
            let (t, v) = strip.locate(p);
            let end = (strip.to_end[0] + (strip.to_end[1] - strip.to_end[0]) * t).max(0.0);
            let (x, y) = (p[0] as f32, p[1] as f32);
            let vertex = Vertex {
                pos: [x, y, strip.height(self.grid, p) + lift],
                uv: [(strip.along + t * strip.len) as f32, v as f32],
                normal: self.normal(x, y, kind),
                data: [strip.data[0], strip.data[1], strip.data[2], (end * 10.0).round().min(65535.0) as u16],
                spare: 0,
            };
            self.mesh.vertices.push(vertex);
        }
        self.fan(first, n);
        if kind != PAVEMENT {
            return;
        }
        for i in 0..n {
            let drop = match poly.tag(i) {
                KERB_EDGE => KERB_HEIGHT + 0.04,
                OPEN_EDGE => KERB_HEIGHT + ROAD_LIFT + 0.12,
                _ => continue,
            };
            self.face(first + i as u32, first + ((i + 1) % n) as u32, drop);
        }
    }
    /// A vertical face hanging from the edge between two vertices, seen from the right of a to b.
    fn face(&mut self, a: u32, b: u32, drop: f32) {
        let (a, b) = (self.mesh.vertices[a as usize], self.mesh.vertices[b as usize]);
        let d = [b.pos[0] - a.pos[0], b.pos[1] - a.pos[1]];
        if d[0].hypot(d[1]) < 1e-3 {
            return;
        }
        let normal = pack([d[1], -d[0], 0.0], a.normal[3]);
        let low = |v: Vertex| Vertex { pos: [v.pos[0], v.pos[1], v.pos[2] - drop], normal, ..v };
        self.mesh.quad([low(a), low(b), Vertex { normal, ..b }, Vertex { normal, ..a }]);
    }

    /// Lays the k-th road or pavement face. Returns how much work it was: about how many pieces had to be held against another.
    fn paving(&mut self, s: &Streets, [roads, pavements]: &[Bins; 2], kind: i8, k: usize, bounds: &Poly, work: &mut Scratch) -> usize {
        let face = &(if kind == ROAD { &s.roads } else { &s.pavements })[k];
        let strip = &s.strips[face.strip as usize];
        let whole = face.poly.meet(bounds);
        if whole.area() < 1e-4 {
            return 0;
        }
        work.now.clear();
        work.now.push(whole);
        // A bridge does not cut the street it passes over.
        let level = |other: &Face| {
            let o = &s.strips[other.strip as usize];
            if strip.deck.is_none() && o.deck.is_none() {
                return true;
            }
            let m = whole.meet(&other.poly);
            m.area() > 0.0 && (strip.height(self.grid, m.middle()) - o.height(self.grid, m.middle())).abs() < 1.0
        };
        let passes: &[(&Bins, &Vec<Face>, u32, u8)] =
            if kind == ROAD { &[(roads, &s.roads, k as u32, 0)] } else { &[(roads, &s.roads, u32::MAX, KERB_EDGE), (pavements, &s.pavements, k as u32, 0)] };
        let mut met = 0;
        for &(bins, others, below, tag) in passes {
            work.gather(bins, whole.bounds(), below);
            met += work.near.len() / 4;
            for i in 0..work.near.len() {
                if work.now.is_empty() {
                    break;
                }
                let other = &others[work.near[i] as usize];
                if level(other) {
                    met += work.now.len();
                    work.cut(&other.poly, tag);
                }
            }
        }
        for p in &work.now {
            self.drape(p, strip, kind);
        }
        met
    }
    /// The underside and the edges of a stretch of bridge.
    fn slab(&mut self, s: &Streets, slab: &Face, bounds: &Poly) {
        let strip = &s.strips[slab.strip as usize];
        let poly = slab.poly.meet(bounds);
        let n = poly.points().len();
        if n < 3 || poly.area() < 1e-4 {
            return;
        }
        let lift = if paved(strip.data[0] as u8) || strip.data[0] == u16::from(FOOT) { KERB_HEIGHT + ROAD_LIFT } else { ROAD_LIFT };
        let vertex = |p: P2, z: f32, normal: [i8; 4]| {
            let (t, v) = strip.locate(p);
            Vertex {
                pos: [p[0] as f32, p[1] as f32, strip.height(self.grid, p) + z],
                uv: [(strip.along + t * strip.len) as f32, v as f32],
                normal,
                data: [strip.data[0], strip.data[1], strip.data[2], 0],
                spare: 0,
            }
        };
        let first = self.mesh.vertices.len() as u32;
        let under: Vec<Vertex> = poly.points().iter().rev().map(|&p| vertex(p, -SLAB, [0, 0, -127, PAVEMENT])).collect();
        let sides: Vec<[Vertex; 2]> = (0..n)
            .filter(|&i| poly.tag(i) == OPEN_EDGE)
            .map(|i| [i, (i + 1) % n].map(|k| vertex(poly.points()[k], lift - 0.005, [0, 0, 127, PAVEMENT])))
            .collect();
        self.mesh.vertices.extend(under);
        self.fan(first, n);
        for [a, b] in sides {
            let k = self.mesh.vertices.len() as u32;
            self.mesh.vertices.extend_from_slice(&[a, b]);
            self.face(k, k + 1, SLAB + lift);
        }
    }

    /// Where the ground is, and how far it goes under wherever streets and water take its place.
    fn soil_plan(&self, cell: &Cell, streets: &Streets) -> Soil {
        const ROW: usize = SIDE + 1;
        let bounds = cell.area.bounds;
        let nodes: Vec<[f32; 3]> = (0..ROW * ROW)
            .map(|k| match self.grid {
                Some(g) => g.node(k % ROW, k / ROW),
                None => {
                    let p = node(&bounds, k % ROW, k / ROW);
                    [p[0], p[1], 0.0]
                }
            })
            .collect();
        let mut sink: Vec<f32> = (0..ROW * ROW)
            .map(|k| {
                let bend =
                    |at: usize, step: usize| if at == 0 || at == SIDE { 0.0 } else { (nodes[k - step][2] - 2.0 * nodes[k][2] + nodes[k + step][2]).abs() };
                SUNK + bend(k % ROW, 1) + bend(k / ROW, ROW)
            })
            .collect();
        // A deck does not lean with the hillside, so the uphill ground beside it has to go deeper.
        for &(b, strip) in &streets.deck_cuts {
            let strip = &streets.strips[strip as usize];
            let [w, s, e, n] = bounds.map(f64::from);
            let square = [(e - w) / SIDE as f64, (n - s) / SIDE as f64];
            let span = |lo: f64, hi: f64, o: f64, d: f64| ((lo - o) / d) as usize..=(((hi - o) / d).ceil() as usize).min(SIDE);
            if outside(&b, &[w, s, e, n]) {
                continue;
            }
            for j in span(b[1], b[3], s, square[1]) {
                for i in span(b[0], b[2], w, square[0]) {
                    let q = nodes[j * ROW + i];
                    let deck = strip.height(self.grid, [q[0] as f64, q[1] as f64]);
                    let sink = &mut sink[j * ROW + i];
                    *sink = sink.max(q[2] - deck + SUNK);
                }
            }
        }
        let water = cell.area.water.as_ref();
        if let Some(w) = water {
            for k in 0..ROW * ROW {
                // Not a number away from water, and then nothing changes.
                sink[k] = sink[k].max(nodes[k][2] - w.level.heights[k] + BED);
            }
        }
        Soil {
            nodes,
            sink,
            bins: boxes(streets.cuts.iter()),
            open: vec![u32::MAX; ROW * ROW],
            sunk: vec![u32::MAX; ROW * ROW],
            is_cut: vec![[false; 2]; SIDE * SIDE],
        }
    }
    /// The ground from one row of squares up to another.
    fn terrain(&mut self, cell: &Cell, streets: &Streets, soil: &mut Soil, rows: core::ops::Range<usize>, work: &mut Scratch) {
        const ROW: usize = SIDE + 1;
        let water = cell.area.water.as_ref();
        let cuts = &streets.cuts;
        let Soil { nodes, sink, bins, open, sunk, is_cut } = soil;
        for j in rows {
            for i in 0..SIDE {
                let k = j * ROW + i;
                let ids = [[k, k + 1, k + ROW + 1], [k, k + ROW + 1, k + ROW]];
                let (lo, hi) = (nodes[k], nodes[k + ROW + 1]);
                work.gather(bins, [lo[0], lo[1], hi[0], hi[1]].map(f64::from), u32::MAX);
                for (half, tri) in ids.iter().enumerate() {
                    let mut hit = false;
                    let wet = water.filter(|w| w.state(i, j) != DRY);
                    if !work.near.is_empty() || wet.is_some() {
                        work.now.clear();
                        work.now.push(Poly::new(&tri.map(|t| [nodes[t][0] as f64, nodes[t][1] as f64]), &[0; 3]));
                        if let Some(w) = wet {
                            let square = Water::square(i, j);
                            for p in water::pieces(&w.region, square, &w.region.lattice.corners(i + PAD, j + PAD)) {
                                hit |= work.cut(&Poly::new(p, &[]), 0);
                            }
                        }
                        for q in 0..work.near.len() {
                            if work.now.is_empty() {
                                break;
                            }
                            hit |= work.cut(&cuts[work.near[q] as usize], 0);
                        }
                    }
                    let ids = if hit { &mut *sunk } else { &mut *open };
                    for &t in tri {
                        if ids[t] == u32::MAX {
                            ids[t] = self.mesh.vertices.len() as u32;
                            let v = self.soil([nodes[t][0], nodes[t][1], nodes[t][2] - if hit { sink[t] } else { 0.0 }]);
                            self.mesh.vertices.push(v);
                        }
                        self.mesh.indices.push(ids[t]);
                    }
                    if !hit {
                        continue;
                    }
                    is_cut[j * SIDE + i][half] = true;
                    for p in &work.now {
                        let first = self.mesh.vertices.len() as u32;
                        for q in p.points() {
                            let (x, y) = (q[0] as f32, q[1] as f32);
                            let v = self.soil([x, y, cell.ground(x, y)]);
                            self.mesh.vertices.push(v);
                        }
                        self.fan(first, p.points().len());
                    }
                }
            }
        }
    }
    /// A skirt hides what is left of the step to the next cell.
    fn skirt(&mut self, cell: &Cell, city: &City, soil: &Soil) {
        const ROW: usize = SIDE + 1;
        let water = cell.area.water.as_ref();
        let Soil { nodes, sink, is_cut, .. } = soil;
        for side in 0..4 {
            for k in 0..SIDE {
                // Counter-clockwise round the cell, with the triangle that owns each border edge.
                let (a, b, square, half) = match side {
                    0 => (k, k + 1, k, 0),
                    1 => (k * ROW + SIDE, (k + 1) * ROW + SIDE, k * SIDE + SIDE - 1, 0),
                    2 => (SIDE * ROW + k + 1, SIDE * ROW + k, (SIDE - 1) * SIDE + k, 1),
                    _ => ((k + 1) * ROW, k * ROW, k * SIDE, 1),
                };
                let end = |t: usize, down: bool| {
                    let [x, y, z] = nodes[t];
                    let there = city.cells().filter(|c| {
                        let [w, s, e, n] = c.area.bounds;
                        c.key != cell.key && x >= w - 0.05 && x <= e + 0.05 && y >= s - 0.05 && y <= n + 0.05
                    });
                    let z = if down {
                        let low = there.map(|c| c.ground(x, y)).fold(z, f32::min) - 3.0;
                        if water.is_some() { low.min(z - sink[t] - 1.0) } else { low }
                    } else {
                        z - if is_cut[square][half] { sink[t] } else { 0.01 }
                    };
                    self.soil([x, y, z])
                };
                let quad = [end(a, true), end(b, true), end(b, false), end(a, false)];
                self.mesh.quad(quad);
            }
        }
    }
    /// The surface of the water, and the banks down to its bed.
    /// `shared` holds the corners that whole squares of water have in common.
    fn water(&mut self, cell: &Cell, w: &Water, offing: &Offing, rows: core::ops::Range<usize>, shared: &mut Vec<u32>) {
        const ROW: usize = SIDE + 1;
        let level = &w.level;
        let lattice = &w.region.lattice;
        let vertex = |p: P2, square: usize| {
            let (x, y) = (p[0] as f32, p[1] as f32);
            Vertex { pos: [x, y, w.height(x, y)], uv: [x, y], normal: [0, 0, 127, WATER], data: [offing.at(w, p, square), 0, 0, 0], spare: 0 }
        };
        shared.resize(ROW * ROW, u32::MAX);
        for j in rows {
            for i in 0..SIDE {
                let (square, k) = (Water::square(i, j), j * ROW + i);
                let corners = lattice.corners(i + PAD, j + PAD);
                match w.region.state[square] {
                    DRY => {}
                    crate::region::FULL => {
                        let ids = [(k, 0), (k + 1, 1), (k + ROW + 1, 2), (k + ROW, 3)].map(|(node, c)| {
                            if shared[node] == u32::MAX {
                                shared[node] = self.mesh.vertices.len() as u32;
                                let z = level.heights[node];
                                self.mesh.vertices.push(Vertex { pos: [corners[c][0] as f32, corners[c][1] as f32, z], ..vertex(corners[c], square) });
                            }
                            shared[node]
                        });
                        self.mesh.indices.extend_from_slice(&[ids[0], ids[1], ids[2], ids[0], ids[2], ids[3]]);
                    }
                    _ => {
                        let z = [k, k + 1, k + ROW, k + ROW + 1].map(|q| level.heights[q]);
                        let bent = (z[0] + z[3] - z[1] - z[2]).abs() > 1e-3;
                        for piece in w.region.pieces(square) {
                            let whole = Poly::new(piece, &[]);
                            let (left, right) = if bent { whole.split(corners[0], corners[2], 0) } else { (whole, Poly::EMPTY) };
                            for part in [left, right] {
                                let n = part.points().len();
                                if n < 3 || part.area() < 1e-6 {
                                    continue;
                                }
                                let first = self.mesh.vertices.len() as u32;
                                self.mesh.vertices.extend(part.points().iter().map(|&p| vertex(p, square)));
                                // A narrow stream has a shore at every corner: only its middle tells that it is deeper there.
                                let mean = self.mesh.vertices[first as usize..].iter().map(|v| u32::from(v.data[0])).sum::<u32>() / n as u32;
                                let middle = vertex(part.middle(), square);
                                if u32::from(middle.data[0]) > mean + 4 {
                                    self.mesh.vertices.push(middle);
                                    for e in 0..n as u32 {
                                        self.mesh.indices.extend_from_slice(&[first + n as u32, first + e, first + (e + 1) % n as u32]);
                                    }
                                } else {
                                    self.fan(first, n);
                                }
                            }
                        }
                    }
                }
                if w.region.state[square] != DRY {
                    self.brim(&w.region, square, [i, j], &corners, &vertex);
                }
                for &[a, b] in w.along(square) {
                    let end = |p: P2| {
                        let (x, y) = (p[0] as f32, p[1] as f32);
                        self.soil([x, y, cell.ground(x, y)])
                    };
                    // Seen from the water, which lies on the left.
                    let (a, b) = (end(b), end(a));
                    let d = [b.pos[0] - a.pos[0], b.pos[1] - a.pos[1]];
                    let normal = pack([d[1], -d[0], 0.0], GROUND);
                    let low = |v: Vertex| Vertex { pos: [v.pos[0], v.pos[1], w.height(v.pos[0], v.pos[1]) - BED - 0.05], normal, ..v };
                    self.mesh.quad([low(a), low(b), Vertex { normal, ..b }, Vertex { normal, ..a }]);
                }
            }
        }
    }
    /// A narrow edge down from the surface along the cell's border, over the hair's breadth to the next cell's water.
    fn brim(&mut self, region: &crate::region::Region, square: usize, [i, j]: [usize; 2], corners: &[P2; 4], vertex: &impl Fn(P2, usize) -> Vertex) {
        for (at_border, axis, line) in
            [(j == 0, 1, corners[0][1]), (i == SIDE - 1, 0, corners[1][0]), (j == SIDE - 1, 1, corners[2][1]), (i == 0, 0, corners[0][0])]
        {
            if !at_border {
                continue;
            }
            for p in water::pieces(region, square, corners) {
                for e in 0..p.len() {
                    let (a, b) = (p[e], p[(e + 1) % p.len()]);
                    if (a[axis] - line).abs() < 1e-6 && (b[axis] - line).abs() < 1e-6 {
                        let (a, b) = (vertex(a, square), vertex(b, square));
                        let low = |v: Vertex| Vertex { pos: [v.pos[0], v.pos[1], v.pos[2] - 0.3], ..v };
                        self.mesh.quad([low(a), low(b), b, a]);
                    }
                }
            }
        }
    }
    fn soil(&self, pos: [f32; 3]) -> Vertex {
        Vertex { pos, uv: [pos[0], pos[1]], normal: self.normal(pos[0], pos[1], GROUND), data: [0; 4], spare: 0 }
    }

    /// `roof` is worked out here when the cell no longer has it.
    /// One that is `open` below is a slab: its rim looks like its top, without windows and without a parapet.
    fn building(&mut self, b: &Building, roof: Option<&Vec<[u32; 3]>>, open: bool) {
        let (seed, tall) = ((b.seed & 65535) as u16, (b.height * 10.0).round() as u16);
        let spare = if b.whole > b.height { (b.whole * 10.0).round() as u32 } else { 0 };
        let top = b.base + b.height;
        // Into the ground, so that nothing shows below it, or from its lower edge.
        let foot = if b.from > 0.0 { b.from } else { -1.0 };
        for ring in &b.rings {
            let n = ring.len();
            let mut along = 0.0f32;
            let bevel = b.height > PARAPET_FROM && !open;
            for i in 0..n {
                let (p, q) = (ring[i], ring[(i + 1) % n]);
                let d = [q[0] - p[0], q[1] - p[1]];
                let len = d[0].hypot(d[1]);
                let normal = pack([d[1], -d[0], 0.0], if open { ROOF } else { WALL });
                let start = (along * 10.0).round().min(65535.0) as u16;
                let at = |p: [f32; 2], u: f32, v: f32, normal: [i8; 4], len: u16| Vertex {
                    pos: [p[0], p[1], b.base + v],
                    uv: [u, v],
                    normal,
                    data: [seed, tall, len, start],
                    spare,
                };
                let wide = (len * 10.0).round().clamp(1.0, 65535.0) as u16;
                self.mesh.quad([
                    at(p, along, foot, normal, wide),
                    at(q, along + len, foot, normal, wide),
                    at(q, along + len, b.height, normal, wide),
                    at(p, along, b.height, normal, wide),
                ]);
                if bevel {
                    let (u, w, h) = (along, along + len, b.height);
                    let (pi, qi) = (inset(ring, i), inset(ring, (i + 1) % n));
                    let back = [-normal[0], -normal[1], 0, WALL];
                    let up = [0, 0, 127, WALL];
                    self.mesh.quad([at(p, u, h, normal, 0), at(q, w, h, normal, 0), at(q, w, h + PARAPET, normal, 0), at(p, u, h + PARAPET, normal, 0)]);
                    self.mesh.quad([at(p, u, h + PARAPET, up, 0), at(q, w, h + PARAPET, up, 0), at(qi, w, h + PARAPET, up, 0), at(pi, u, h + PARAPET, up, 0)]);
                    self.mesh.quad([at(qi, w, h, back, 0), at(pi, u, h, back, 0), at(pi, u, h + PARAPET, back, 0), at(qi, w, h + PARAPET, back, 0)]);
                }
                along += len;
            }
        }
        // Outlines that cannot be covered are refused when the cell is read.
        let made;
        let roof = match roof {
            Some(roof) => roof,
            None => match triangulate(&b.rings) {
                Some(roof) => {
                    made = roof;
                    &made
                }
                None => return,
            },
        };
        debug_assert!(ring_area(&b.rings[0]) > 0.0);
        let first = self.mesh.vertices.len() as u32;
        for p in b.rings.iter().flatten() {
            self.mesh.vertices.push(Vertex { pos: [p[0], p[1], top], uv: *p, normal: [0, 0, 127, ROOF], data: [seed, tall, 0, 0], spare: 0 });
        }
        self.mesh.indices.extend(roof.iter().flatten().map(|k| first + k));
        if b.from > 0.0 {
            let first = self.mesh.vertices.len() as u32;
            for p in b.rings.iter().flatten() {
                self.mesh.vertices.push(Vertex { pos: [p[0], p[1], b.base + b.from], uv: *p, normal: [0, 0, -127, ROOF], data: [seed, tall, 0, 0], spare: 0 });
            }
            self.mesh.indices.extend(roof.iter().flat_map(|t| [t[0], t[2], t[1]]).map(|k| first + k));
        }
    }
    /// A post below a roof, from the ground or the bed of the water to its lower edge and of the same stuff.
    fn post(&mut self, cell: &Cell, b: &Building, at: [f32; 2]) {
        const HALF: f32 = 0.1;
        let (seed, tall) = ((b.seed & 65535) as u16, (b.height * 10.0).round() as u16);
        let ground = cell.ground(at[0], at[1]);
        let (low, high) = (cell.water(at[0], at[1]).map_or(ground, |w| ground.min(w - BED)) - 0.3, b.base + b.from);
        for [x, y] in [[0.0f32, -1.0f32], [1.0, 0.0], [0.0, 1.0], [-1.0, 0.0]] {
            let normal = pack([x, y, 0.0], ROOF);
            let corner = |s: f32, z: f32| Vertex {
                pos: [at[0] + (x - y * s) * HALF, at[1] + (y + x * s) * HALF, z],
                uv: [s * HALF, z - b.base],
                normal,
                data: [seed, tall, 0, 0],
                spare: 0,
            };
            self.mesh.quad([corner(-1.0, low), corner(1.0, low), corner(1.0, high), corner(-1.0, high)]);
        }
    }
}

/// The corner moved 0.25 m into the building, for the inner side of a parapet or the post of a roof.
pub(crate) fn inset(ring: &[[f32; 2]], i: usize) -> [f32; 2] {
    let n = ring.len();
    let (a, b, c) = (ring[(i + n - 1) % n], ring[i], ring[(i + 1) % n]);
    let inward = |p: [f32; 2], q: [f32; 2]| {
        let d = [q[0] - p[0], q[1] - p[1]];
        let l = d[0].hypot(d[1]).max(1e-6);
        [-d[1] / l, d[0] / l]
    };
    let (m, k) = (inward(a, b), inward(b, c));
    let share = 0.25 / (1.0 + m[0] * k[0] + m[1] * k[1]).max(0.4);
    [b[0] + (m[0] + k[0]) * share, b[1] + (m[1] + k[1]) * share]
}

fn pack(v: [f32; 3], kind: i8) -> [i8; 4] {
    let l = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt().max(1e-9);
    let q = |c: f32| (c / l * 127.0).round() as i8;
    [q(v[0]), q(v[1]), q(v[2]), kind]
}

/// What a mesh in the making does next; the number counts rows, faces or houses already done.
#[derive(Clone, Copy)]
enum Stage {
    /// Of the streets, and then of those for people on foot.
    Streets(usize, usize),
    Ground(usize),
    Shore,
    Water(usize),
    Paving(i8, usize),
    Slabs,
    Houses(usize),
    Posts(usize),
    Whole,
}
/// Work in one step of the ground, in rows, of the streets, in pieces held against another, and of the houses, in corners:
/// a few milliseconds each on a computer.
const ROWS: usize = 8;
const PIECES: usize = 9_000;
/// What laying one point of a street costs, in such pieces.
const POINT: usize = 9;
const CORNERS: usize = 6_000;

/// The triangles of one cell, made in steps, so that the page can draw a picture between two of them.
pub struct Meshing {
    mesh: Mesh,
    slopes: Vec<[f32; 2]>,
    streets: Streets,
    soil: Option<Soil>,
    offing: Option<Offing>,
    shared: Vec<u32>,
    boxes: Option<[Bins; 2]>,
    work: Scratch,
    stage: Stage,
    /// Rows, pieces and corners in one step.
    pace: [usize; 3],
}
impl Meshing {
    pub fn new(cell: &Cell) -> Self {
        let grid = cell.grid.as_ref();
        let slopes = grid.map_or_else(Vec::new, |g| {
            let (dx, dy) = ((g.bounds[2] - g.bounds[0]) / SIDE as f32, (g.bounds[3] - g.bounds[1]) / SIDE as f32);
            (0..=SIDE)
                .flat_map(|j| (0..=SIDE).map(move |i| (i, j)))
                .map(|(i, j)| {
                    let z = |i: usize, j: usize| g.heights[j * (SIDE + 1) + i];
                    let (i0, i1, j0, j1) = (i.saturating_sub(1), (i + 1).min(SIDE), j.saturating_sub(1), (j + 1).min(SIDE));
                    [(z(i1, j) - z(i0, j)) / ((i1 - i0) as f32 * dx), (z(i, j1) - z(i, j0)) / ((j1 - j0) as f32 * dy)]
                })
                .collect()
        });
        let corners: usize = cell.buildings.iter().flat_map(|b| &b.rings).map(|r| r.len()).sum();
        let mesh = Mesh { vertices: Vec::with_capacity(60_000 + corners * 12), indices: Vec::with_capacity(240_000 + corners * 24) };
        Self {
            mesh,
            slopes,
            streets: Streets::default(),
            soil: None,
            offing: None,
            shared: Vec::new(),
            boxes: None,
            work: Scratch::default(),
            stage: Stage::Streets(0, 0),
            pace: [ROWS, PIECES, CORNERS],
        }
    }
    /// With as much ground, street and house in every step as asked, whatever the unit. The mesh does not depend on it.
    pub fn at_pace(self, most: usize) -> Self {
        Self { pace: [most.max(1); 3], ..self }
    }
    /// One step. True once the mesh is whole. `cell` is always the one given to `new`, as it stands in `city`.
    pub fn step(&mut self, cell: &Cell, city: &City) -> bool {
        let [rows, pieces, most] = self.pace;
        let most_points = (pieces / POINT).max(1);
        let mut b = Builder { mesh: core::mem::take(&mut self.mesh), grid: cell.grid.as_ref(), slopes: core::mem::take(&mut self.slopes) };
        let work = &mut self.work;
        let e = cell.area.bounds.map(f64::from);
        let bounds = Poly::new(&[[e[0], e[1]], [e[2], e[1]], [e[2], e[3]], [e[0], e[3]]], &[0; 4]);
        self.stage = match self.stage {
            Stage::Streets(list, from) => {
                let by_hand = |roads: &[Road], ways: &[Way]| -> Vec<Way> {
                    if ways.is_empty() { roads.iter().filter(|r| r.points.len() > 1).map(Way::from_road).collect() } else { Vec::new() }
                };
                let own = [by_hand(&cell.roads, &cell.area.ways), by_hand(&cell.paths, &cell.area.foot)];
                let ways = [if own[0].is_empty() { &cell.area.ways } else { &own[0] }, if own[1].is_empty() { &cell.area.foot } else { &own[1] }];
                let next = self.streets.lay(ways[list], from, most_points, (b.grid, cell.area.water.as_ref(), e));
                if next < ways[list].len() {
                    Stage::Streets(list, next)
                } else {
                    self.streets.join(e);
                    if list == 0 && !ways[1].is_empty() {
                        Stage::Streets(1, 0)
                    } else {
                        self.streets.trim(e);
                        Stage::Ground(0)
                    }
                }
            }
            Stage::Ground(from) => {
                let soil = self.soil.get_or_insert_with(|| b.soil_plan(cell, &self.streets));
                let to = from.saturating_add(rows).min(SIDE);
                b.terrain(cell, &self.streets, soil, from..to, work);
                if to < SIDE {
                    Stage::Ground(to)
                } else {
                    b.skirt(cell, city, soil);
                    self.soil = None;
                    Stage::Shore
                }
            }
            Stage::Shore => {
                self.offing = cell.area.water.as_ref().map(Offing::new);
                if self.offing.is_some() { Stage::Water(0) } else { Stage::Paving(ROAD, 0) }
            }
            Stage::Water(from) => {
                let to = from.saturating_add(rows).min(SIDE);
                if let (Some(w), Some(offing)) = (&cell.area.water, &self.offing) {
                    b.water(cell, w, offing, from..to, &mut self.shared);
                }
                if to < SIDE {
                    Stage::Water(to)
                } else {
                    (self.offing, self.shared) = (None, Vec::new());
                    Stage::Paving(ROAD, 0)
                }
            }
            Stage::Paving(kind, from) => {
                let s = &self.streets;
                let near = self.boxes.get_or_insert_with(|| [boxes(s.roads.iter().map(|f| &f.poly)), boxes(s.pavements.iter().map(|f| &f.poly))]);
                let count = if kind == ROAD { s.roads.len() } else { s.pavements.len() };
                let (mut k, mut met) = (from, 0);
                while k < count && met < pieces {
                    met += 8 + b.paving(s, near, kind, k, &bounds, work);
                    k += 1;
                }
                match (k < count, kind) {
                    (true, _) => Stage::Paving(kind, k),
                    (false, ROAD) => Stage::Paving(PAVEMENT, 0),
                    _ => Stage::Slabs,
                }
            }
            Stage::Slabs => {
                for slab in &self.streets.slabs {
                    b.slab(&self.streets, slab, &bounds);
                }
                Stage::Houses(0)
            }
            Stage::Houses(from) => {
                let (mut k, mut corners) = (from, 0);
                while k < cell.buildings.len() && corners < most {
                    let open = cell.posts.binary_search_by_key(&(k as u32), |p| p.0).is_ok();
                    b.building(&cell.buildings[k], cell.roofs.get(k).filter(|_| cell.roofs.len() == cell.buildings.len()), open);
                    corners += 4 + cell.buildings[k].rings.iter().map(Vec::len).sum::<usize>();
                    k += 1;
                }
                if k < cell.buildings.len() {
                    Stage::Houses(k)
                } else if cell.posts.is_empty() {
                    Stage::Whole
                } else {
                    Stage::Posts(0)
                }
            }
            Stage::Posts(from) => {
                let (mut k, mut corners) = (from, 0);
                while k < cell.posts.len() && corners < most {
                    let (building, at) = &cell.posts[k];
                    at.iter().for_each(|&at| b.post(cell, &cell.buildings[*building as usize], at));
                    corners += 4 + 16 * at.len();
                    k += 1;
                }
                if k < cell.posts.len() { Stage::Posts(k) } else { Stage::Whole }
            }
            Stage::Whole => Stage::Whole,
        };
        (self.mesh, self.slopes) = (b.mesh, b.slopes);
        matches!(self.stage, Stage::Whole)
    }
    /// The mesh as far as it has come.
    pub fn into_mesh(self) -> Mesh {
        self.mesh
    }
}

/// Triangles for a cell that is already in `city`; pass `city.cell(key)`. Neighbours only affect how deep the skirts go,
/// so a cell never has to be meshed again when others come or go.
pub fn mesh_cell(cell: &Cell, city: &City) -> Mesh {
    let mut making = Meshing::new(cell);
    while !making.step(cell, city) {}
    making.into_mesh()
}
