//! An area cut up along a lattice of squares, so that any question about a point looks at one square only.
use crate::ground::{SIDE, node};
use crate::poly::{P2, Poly};
use crate::sweep::{Side, sweep};

/// Squares kept beyond the cell on each side: what lies there decides what happens at the border, the same in both cells.
pub(crate) const PAD: usize = 8;
/// Squares along each side.
pub(crate) const N: usize = SIDE + 2 * PAD;

pub(crate) const DRY: u8 = 0;
pub(crate) const FULL: u8 = 1;
pub(crate) const PART: u8 = 2;

/// The ground's own lattice, carried on by `PAD` squares.
#[derive(Clone, Debug)]
pub(crate) struct Lattice {
    pub xs: Vec<f64>,
    pub ys: Vec<f64>,
}
impl Lattice {
    pub fn new(bounds: &[f32; 4]) -> Self {
        let line = |k: usize, axis: usize| {
            let (lo, hi) = (bounds[axis] as f64, bounds[axis + 2] as f64);
            if (PAD..=PAD + SIDE).contains(&k) {
                node(bounds, if axis == 0 { k - PAD } else { 0 }, if axis == 1 { k - PAD } else { 0 })[axis] as f64
            } else {
                lo + (hi - lo) * (k as f64 - PAD as f64) / SIDE as f64
            }
        };
        Self { xs: (0..=N).map(|k| line(k, 0)).collect(), ys: (0..=N).map(|k| line(k, 1)).collect() }
    }
    fn step(&self) -> P2 {
        [(self.xs[N] - self.xs[0]) / N as f64, (self.ys[N] - self.ys[0]) / N as f64]
    }
    /// Column of a place, or none outside.
    pub fn square(&self, p: P2) -> Option<[usize; 2]> {
        let d = self.step();
        let find = |v: f64, lines: &[f64], d: f64| {
            let k = (v - lines[0]) / d;
            // Also refuses NaN.
            if !(k >= 0.0 && v <= lines[N]) {
                return None;
            }
            let k = (k as usize).min(N - 1);
            Some(if v < lines[k] {
                k.saturating_sub(1)
            } else if v > lines[k + 1] {
                (k + 1).min(N - 1)
            } else {
                k
            })
        };
        Some([find(p[0], &self.xs, d[0])?, find(p[1], &self.ys, d[1])?])
    }
    /// First and last squares under a box, or none.
    pub fn span(&self, b: [f64; 4]) -> Option<[usize; 4]> {
        if !b.iter().all(|v| v.is_finite()) || b[2] < self.xs[0] || b[3] < self.ys[0] || b[0] > self.xs[N] || b[1] > self.ys[N] {
            return None;
        }
        let d = self.step();
        let find = |v: f64, o: f64, d: f64| (((v - o) / d).max(0.0) as usize).min(N - 1);
        Some([find(b[0], self.xs[0], d[0]), find(b[1], self.ys[0], d[1]), find(b[2], self.xs[0], d[0]), find(b[3], self.ys[0], d[1])])
    }
    pub fn corners(&self, i: usize, j: usize) -> [P2; 4] {
        [[self.xs[i], self.ys[j]], [self.xs[i + 1], self.ys[j]], [self.xs[i + 1], self.ys[j + 1]], [self.xs[i], self.ys[j + 1]]]
    }
}

#[derive(Clone, Debug)]
pub(crate) struct Region {
    pub lattice: Lattice,
    pub state: Vec<u8>,
    /// First piece of each square; squares that are dry or full have none.
    first: Vec<u32>,
    /// First point of each piece.
    begin: Vec<u32>,
    points: Vec<P2>,
}

/// More pieces than this in one region, or in one of its squares, is a tangle and not a coast.
const MOST_PIECES: usize = 250_000;
const MOST_IN_SQUARE: u32 = 600;

/// Pieces on their way into a region, in any order.
#[derive(Default)]
struct Heap {
    pieces: Vec<(u32, u32, u32)>,
    points: Vec<P2>,
}
impl Heap {
    /// Keeps a convex counter-clockwise piece, without its repeated points.
    fn put(&mut self, square: usize, poly: &Poly) -> f64 {
        let area = poly.area();
        if area.is_nan() || area <= 1e-7 {
            return 0.0;
        }
        let from = self.points.len();
        for &p in poly.points() {
            let same = |q: &P2| (q[0] - p[0]).abs() < 1e-7 && (q[1] - p[1]).abs() < 1e-7;
            if self.points[from..].last().is_some_and(same) || (self.points.len() > from + 1 && same(&self.points[from])) {
                continue;
            }
            self.points.push(p);
        }
        let n = self.points.len() - from;
        if n < 3 {
            self.points.truncate(from);
            return 0.0;
        }
        self.pieces.push((square as u32, from as u32, n as u32));
        area
    }
}

impl Region {
    /// None when there is nothing of it on the lattice; an error when the sides are too tangled to be followed.
    pub fn build(lattice: Lattice, sides: &mut [Side], owners: usize) -> Result<Option<Self>, ()> {
        let mut heap = Heap::default();
        let mut area = vec![0.0f64; N * N];
        let (xs, ys) = (&lattice.xs, &lattice.ys);
        let (w, e) = (xs[0], xs[N]);
        let step = lattice.step()[0];
        let whole = |j: usize, i: usize| (xs[i + 1] - xs[i]) * (ys[j + 1] - ys[j]);
        let sound = sweep(sides, owners, ys, |t| {
            if heap.pieces.len() > MOST_PIECES {
                return false;
            }
            if t.east[0].max(t.east[1]) <= w || t.west[0].min(t.west[1]) >= e {
                return true;
            }
            let j = t.row;
            let column = |x: f64| (((x - w) / step).max(0.0) as usize).min(N - 1);
            // Squares from `a` to `b` are crossed from bottom to top without meeting a side.
            let (a, b) = (column(t.west[0].max(t.west[1])) + 1, column(t.east[0].min(t.east[1])));
            let mut rest = Poly::new(&[[t.west[0], t.y[0]], [t.east[0], t.y[0]], [t.east[1], t.y[1]], [t.west[1], t.y[1]]], &[0; 4]);
            if t.west[0].min(t.west[1]) < w {
                rest = rest.split([w, 0.0], [w, 1.0], 0).1;
            }
            let last = column(t.east[0].max(t.east[1]));
            for i in column(t.west[0].min(t.west[1]))..=last {
                let x = xs[i + 1];
                let part = if a < b && i >= a && i < b && xs[i] >= t.west[0].max(t.west[1]) && x <= t.east[0].min(t.east[1]) {
                    Poly::new(&[[xs[i], t.y[0]], [x, t.y[0]], [x, t.y[1]], [xs[i], t.y[1]]], &[0; 4])
                } else {
                    let (left, right) = rest.split([x, 0.0], [x, 1.0], 0);
                    rest = right;
                    let (_, inner) = if i > 0 { left.split([xs[i], 0.0], [xs[i], 1.0], 0) } else { (Poly::EMPTY, left) };
                    inner
                };
                area[j * N + i] += heap.put(j * N + i, &part);
            }
            true
        });
        if !sound {
            return Err(());
        }
        if heap.pieces.is_empty() {
            return Ok(None);
        }
        let state = area
            .iter()
            .enumerate()
            .map(|(k, &a)| {
                if a <= 0.0 {
                    DRY
                } else if a > whole(k / N, k % N) - 1e-5 {
                    FULL
                } else {
                    PART
                }
            })
            .collect();
        let o = Self::sorted(lattice, state, heap);
        if o.first.windows(2).any(|w| w[1] - w[0] > MOST_IN_SQUARE) { Err(()) } else { Ok(Some(o)) }
    }

    fn sorted(lattice: Lattice, state: Vec<u8>, mut heap: Heap) -> Self {
        heap.pieces.retain(|p| state[p.0 as usize] == PART);
        heap.pieces.sort_by_key(|p| p.0);
        let mut o =
            Self { lattice, state, first: vec![0; N * N + 1], begin: Vec::with_capacity(heap.pieces.len() + 1), points: Vec::with_capacity(heap.points.len()) };
        o.begin.push(0);
        for &(square, from, n) in &heap.pieces {
            o.first[square as usize + 1] += 1;
            o.points.extend_from_slice(&heap.points[from as usize..(from + n) as usize]);
            o.begin.push(o.points.len() as u32);
        }
        for k in 1..o.first.len() {
            o.first[k] += o.first[k - 1];
        }
        o
    }

    /// Convex pieces of a square that is partly covered.
    pub fn pieces(&self, square: usize) -> impl Iterator<Item = &[P2]> + '_ {
        (self.first[square] as usize..self.first[square + 1] as usize).map(|k| &self.points[self.begin[k] as usize..self.begin[k + 1] as usize])
    }

    pub fn contains(&self, p: P2) -> bool {
        let Some([i, j]) = self.lattice.square(p) else { return false };
        match self.state[j * N + i] {
            DRY => false,
            FULL => true,
            _ => self.pieces(j * N + i).any(|q| {
                (0..q.len()).all(|k| {
                    let (a, b) = (q[k], q[(k + 1) % q.len()]);
                    (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) >= -1e-9
                })
            }),
        }
    }

    /// Takes convex counter-clockwise shapes away. False when nothing is left.
    pub fn subtract(&mut self, shapes: &[Poly]) -> bool {
        let mut hits: Vec<(u32, u32)> = Vec::new();
        for (k, s) in shapes.iter().enumerate() {
            let Some([i0, j0, i1, j1]) = self.lattice.span(s.bounds()) else { continue };
            for j in j0..=j1 {
                for i in i0..=i1 {
                    if self.state[j * N + i] != DRY {
                        hits.push(((j * N + i) as u32, k as u32));
                    }
                }
            }
        }
        if hits.is_empty() {
            return true;
        }
        hits.sort_unstable();
        let mut state = self.state.clone();
        let mut heap = Heap::default();
        let (mut now, mut next): (Vec<Poly>, Vec<Poly>) = (Vec::new(), Vec::new());
        for run in hits.chunk_by(|a, b| a.0 == b.0) {
            let square = run[0].0 as usize;
            now.clear();
            if self.state[square] == FULL {
                now.push(Poly::new(&self.lattice.corners(square % N, square / N), &[0; 4]));
            } else {
                now.extend(self.pieces(square).map(|p| Poly::new(p, &[])));
            }
            let mut cut = false;
            for &(_, k) in run {
                next.clear();
                for p in &now {
                    if p.minus(&shapes[k as usize], 0, &mut next) { cut = true } else { next.push(*p) }
                }
                core::mem::swap(&mut now, &mut next);
            }
            if !cut {
                continue;
            }
            // Marked so that the old pieces are not carried over.
            state[square] = u8::MAX;
            let left: f64 = now.iter().map(|p| heap.put(square, p)).sum();
            state[square] = if left > 0.0 { PART | 128 } else { DRY | 128 };
        }
        for (square, _) in state.iter().enumerate().filter(|s| *s.1 == PART) {
            for p in self.pieces(square) {
                let from = heap.points.len() as u32;
                heap.points.extend_from_slice(p);
                heap.pieces.push((square as u32, from, p.len() as u32));
            }
        }
        state.iter_mut().for_each(|s| *s &= 127);
        let any = state.iter().any(|&s| s != DRY);
        *self = Self::sorted(self.lattice.clone(), state, heap);
        any
    }
}
