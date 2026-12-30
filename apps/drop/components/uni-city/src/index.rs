//! A flat bin index: which walls, footprints or street pieces are near a point.
pub(crate) type F2 = [f32; 2];

/// Side of a square, unless it is too full.
pub(crate) const BIN: f32 = 12.0;
/// More in one square is a pile.
const FULL: u32 = 600;
/// So many entries at most in smaller squares, and so many of these.
const MOST: f32 = 1e6;

#[derive(Clone, Debug, Default)]
pub(crate) struct Bins {
    /// Side of a square.
    side: f32,
    x: f32,
    y: f32,
    nx: i32,
    ny: i32,
    start: Vec<u32>,
    items: Vec<u32>,
}
impl Bins {
    /// `boxes` puts an item into every bin its box covers, otherwise only into bins its line passes through.
    pub fn build(items: &[(F2, F2)], boxes: bool) -> Self {
        Self::squares(items, boxes, BIN)
    }
    /// The same with smaller squares if one of `BIN` would hold very many, as a pile of small parts does: whoever asks about a place goes
    /// through all that its square holds.
    pub fn fine(items: &[(F2, F2)], boxes: bool) -> Self {
        let mut o = Self::build(items, boxes);
        for side in [6.0, 3.0] {
            // What is as large as the block would be in every one of them, and a single thing far away makes many with nothing in them.
            let under = |(a, b): &(F2, F2)| (0..2).map(|k| (a[k] - b[k]).abs() / side + 2.0).product::<f32>();
            let squares = o.start.len() as f32 * (o.side / side).powi(2);
            if o.start.windows(2).all(|w| w[1] - w[0] <= FULL) || squares.max(items.iter().map(under).sum()) > MOST {
                break;
            }
            o = Self::squares(items, boxes, side);
        }
        o
    }
    fn squares(items: &[(F2, F2)], boxes: bool, side: f32) -> Self {
        if items.is_empty() {
            return Self::default();
        }
        let (mut lo, mut hi) = ([f32::MAX; 2], [f32::MIN; 2]);
        for (a, b) in items {
            for k in 0..2 {
                lo[k] = lo[k].min(a[k]).min(b[k]);
                hi[k] = hi[k].max(a[k]).max(b[k]);
            }
        }
        let mut o = Self { side, x: lo[0], y: lo[1], nx: ((hi[0] - lo[0]) / side) as i32 + 1, ny: ((hi[1] - lo[1]) / side) as i32 + 1, ..Self::default() };
        let mut start = vec![0u32; (o.nx * o.ny) as usize + 1];
        let visit = |each: &mut dyn FnMut(usize, u32)| {
            for (k, &(a, b)) in items.iter().enumerate() {
                let Some([i0, j0, i1, j1]) = o.span([a[0].min(b[0]), a[1].min(b[1])], [a[0].max(b[0]), a[1].max(b[1])]) else { continue };
                let d = [b[0] - a[0], b[1] - a[1]];
                let slack = (0.5 * side + 0.01) * (d[0].abs() + d[1].abs());
                for j in j0..=j1 {
                    for i in i0..=i1 {
                        let c = [o.x + (i as f32 + 0.5) * side - a[0], o.y + (j as f32 + 0.5) * side - a[1]];
                        if boxes || (c[0] * d[1] - c[1] * d[0]).abs() <= slack {
                            each((j * o.nx + i) as usize, k as u32);
                        }
                    }
                }
            }
        };
        visit(&mut |bin, _| start[bin + 1] += 1);
        for k in 1..start.len() {
            start[k] += start[k - 1];
        }
        let mut list = vec![0u32; start[start.len() - 1] as usize];
        let mut next = start.clone();
        visit(&mut |bin, k| {
            list[next[bin] as usize] = k;
            next[bin] += 1;
        });
        (o.start, o.items) = (start, list);
        o
    }
    /// First and last bin touched by a box: i0, j0, i1, j1.
    #[inline]
    pub fn span(&self, lo: F2, hi: F2) -> Option<[i32; 4]> {
        if self.nx == 0 {
            return None;
        }
        let bin = |v: f32, o: f32| ((v - o) / self.side).floor() as i32;
        let r = [bin(lo[0], self.x).max(0), bin(lo[1], self.y).max(0), bin(hi[0], self.x).min(self.nx - 1), bin(hi[1], self.y).min(self.ny - 1)];
        (r[0] <= r[2] && r[1] <= r[3]).then_some(r)
    }
    #[inline]
    pub fn at(&self, i: i32, j: i32) -> &[u32] {
        let k = (j * self.nx + i) as usize;
        &self.items[self.start[k] as usize..self.start[k + 1] as usize]
    }
    /// The same bins as numbers, for `list`.
    pub fn numbers(&self, lo: F2, hi: F2) -> impl Iterator<Item = u32> + use<> {
        let ([i0, j0, i1, j1], nx) = (self.span(lo, hi).unwrap_or([0, 0, -1, -1]), self.nx);
        (j0..=j1).flat_map(move |j| (i0..=i1).map(move |i| (j * nx + i) as u32))
    }
    pub fn list(&self, bin: u32) -> &[u32] {
        &self.items[self.start[bin as usize] as usize..self.start[bin as usize + 1] as usize]
    }
    #[inline]
    pub fn point(&self, p: F2) -> &[u32] {
        self.span(p, p).map_or(&[], |s| self.at(s[0], s[1]))
    }
    /// Every item in the bins under a box; an item can come up more than once. Stops when `f` returns false.
    #[inline]
    pub fn near(&self, lo: F2, hi: F2, mut f: impl FnMut(u32) -> bool) -> bool {
        let Some([i0, j0, i1, j1]) = self.span(lo, hi) else { return true };
        for j in j0..=j1 {
            for i in i0..=i1 {
                for &k in self.at(i, j) {
                    if !f(k) {
                        return false;
                    }
                }
            }
        }
        true
    }
    /// Bins crossed by a line, in order. Stops when `f` returns false.
    pub fn along(&self, a: F2, b: F2, mut f: impl FnMut(&[u32]) -> bool) {
        if self.nx == 0 {
            return;
        }
        let d = [b[0] - a[0], b[1] - a[1]];
        let (mut t0, mut t1) = (0.0f32, 1.0f32);
        for (k, (o, n)) in [(self.x, self.nx), (self.y, self.ny)].into_iter().enumerate() {
            let (lo, hi) = (o, o + n as f32 * self.side);
            if d[k].abs() < 1e-9 {
                if a[k] < lo || a[k] > hi {
                    return;
                }
            } else {
                let (u, v) = ((lo - a[k]) / d[k], (hi - a[k]) / d[k]);
                (t0, t1) = (t0.max(u.min(v)), t1.min(u.max(v)));
            }
        }
        if t0 > t1 {
            return;
        }
        let cell = |v: f32, o: f32, n: i32| (((v - o) / self.side).floor() as i32).clamp(0, n - 1);
        let mut i = cell(a[0] + d[0] * t0, self.x, self.nx);
        let mut j = cell(a[1] + d[1] * t0, self.y, self.ny);
        let step = [if d[0] > 0.0 { 1 } else { -1 }, if d[1] > 0.0 { 1 } else { -1 }];
        let edge = |i: i32, k: usize, o: f32| if d[k].abs() < 1e-9 { f32::MAX } else { (o + (i + (step[k] > 0) as i32) as f32 * self.side - a[k]) / d[k] };
        for _ in 0..=self.nx + self.ny {
            if !f(self.at(i, j)) {
                return;
            }
            let (u, v) = (edge(i, 0, self.x), edge(j, 1, self.y));
            if u.min(v) > t1 {
                return;
            }
            if u < v {
                i += step[0]
            } else {
                j += step[1]
            }
            if i < 0 || j < 0 || i >= self.nx || j >= self.ny {
                return;
            }
        }
    }
}

#[inline]
pub(crate) fn closest(p: F2, a: F2, b: F2) -> (F2, f32) {
    let d = [b[0] - a[0], b[1] - a[1]];
    let l2 = d[0] * d[0] + d[1] * d[1];
    let t = if l2 > 0.0 { (((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / l2).clamp(0.0, 1.0) } else { 0.0 };
    ([a[0] + d[0] * t, a[1] + d[1] * t], t)
}
#[inline]
pub(crate) fn dist2(a: F2, b: F2) -> f32 {
    (a[0] - b[0]) * (a[0] - b[0]) + (a[1] - b[1]) * (a[1] - b[1])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fullest(b: &Bins) -> u32 {
        b.start.windows(2).map(|w| w[1] - w[0]).max().unwrap()
    }

    /// Where very much is in one place the squares are smaller, and all that is near is still found in them. Many things as large as the
    /// block stay in the large ones, and so does what lies as it does in a street.
    #[test]
    fn a_pile_gets_smaller_squares() {
        let mut seed = 7u32;
        let mut dice = || {
            seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12_345) & 0x7fff_ffff;
            seed as f32 / 0x7fff_ffff as f32
        };
        let mut some = |n: usize, wide: f32, size: f32| -> Vec<(F2, F2)> {
            let mut end = |at: F2| at.map(|v| v + size * (2.0 * dice() - 1.0));
            (0..n).map(|k| [0.37, 0.73].map(|v| (k as f32 * v).fract() * wide)).map(|at| (end(at), end(at))).collect()
        };
        let street = some(3000, 900.0, 8.0);
        let pile: Vec<_> = street.iter().copied().chain(some(9000, 20.0, 0.4)).chain(some(300, 900.0, 40.0)).collect();
        let slabs: Vec<_> = pile.iter().copied().chain(some(2000, 900.0, 900.0)).collect();
        for boxes in [false, true] {
            assert_eq!([&street, &pile, &slabs].map(|items| Bins::fine(items, boxes).side), [12.0, 3.0, 12.0]);
            // One thing 20 km away, and one as wide as that.
            for one in [([2e4, 2e4], [2e4, 2.0001e4]), ([0.0, 0.0], [2e4, 2e4])] {
                let far: Vec<_> = pile.iter().copied().chain([one]).collect();
                assert_eq!(Bins::fine(&far, boxes).side, 12.0);
            }
            let (coarse, fine) = (Bins::build(&pile, boxes), Bins::fine(&pile, boxes));
            assert!(fullest(&coarse) > 1000 && fullest(&fine) < FULL, "{} {}", fullest(&coarse), fullest(&fine));
            let mut found = 0;
            for k in 0..3000 {
                let wide = if k % 2 == 0 { 24.0 } else { 900.0 };
                let (p, q, r) = ([dice(), dice()].map(|v| v * wide - 2.0), [dice(), dice()].map(|v| v * wide), dice() * 3.0);
                let (mut near, mut met) = (vec![false; pile.len()], vec![false; pile.len()]);
                fine.near(p.map(|v| v - r), p.map(|v| v + r), |k| {
                    near[k as usize] = true;
                    true
                });
                fine.along(p, q, |list| {
                    list.iter().for_each(|&k| met[k as usize] = true);
                    true
                });
                for (k, &(a, b)) in pile.iter().enumerate() {
                    let is =
                        if boxes { (0..2).all(|k| a[k].min(b[k]) <= p[k] + r && a[k].max(b[k]) >= p[k] - r) } else { dist2(p, closest(p, a, b).0) < r * r };
                    assert!(near[k] || !is, "{a:?} {b:?} is near {p:?}, {r} m");
                    let side = |p: F2, a: F2, b: F2| (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
                    let crossed = side(p, a, b) * side(q, a, b) < 0.0 && side(a, p, q) * side(b, p, q) < 0.0;
                    assert!(met[k] || !crossed, "{a:?} {b:?} is crossed from {p:?} to {q:?}");
                    found += usize::from(is) + usize::from(crossed);
                }
            }
            assert!(found > 100_000, "{found}");
        }
    }
}
