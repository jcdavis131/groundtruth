//! Plane geometry: ring checks, triangulation with holes, and cutting convex polygons out of each other.
pub(crate) type P2 = [f64; 2];

pub(crate) fn cross(o: P2, a: P2, b: P2) -> f64 {
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
}
fn wide(p: [f32; 2]) -> P2 {
    [p[0] as f64, p[1] as f64]
}

/// Signed area, positive when counter-clockwise.
pub fn ring_area(ring: &[[f32; 2]]) -> f64 {
    let Some(&o) = ring.first() else { return 0.0 };
    let o = wide(o);
    let mut sum = 0.0;
    for i in 0..ring.len() {
        sum += cross(o, wide(ring[i]), wide(ring[(i + 1) % ring.len()]));
    }
    sum * 0.5
}

/// Drops repeated, straight-line and spike points.
pub(crate) fn tidy(ring: &mut Vec<[f32; 2]>) {
    let mut i = 0;
    let mut calm = 0;
    while ring.len() >= 3 && calm < ring.len() {
        let n = ring.len();
        i %= n;
        let (a, b, c) = (wide(ring[(i + n - 1) % n]), wide(ring[i]), wide(ring[(i + 1) % n]));
        let (short, base) = ((b[0] - a[0]).hypot(b[1] - a[1]), (c[0] - a[0]).hypot(c[1] - a[1]));
        if short < 0.05 || cross(a, b, c).abs() <= 0.01 * base.max(0.05) {
            ring.remove(i);
            i = (i + n - 2) % n;
            calm = 0;
        } else {
            i += 1;
            calm += 1;
        }
    }
}

fn touch(a: P2, b: P2, c: P2, d: P2) -> bool {
    if a[0].max(b[0]) < c[0].min(d[0]) || c[0].max(d[0]) < a[0].min(b[0]) || a[1].max(b[1]) < c[1].min(d[1]) || c[1].max(d[1]) < a[1].min(b[1]) {
        return false;
    }
    cross(a, b, c) * cross(a, b, d) <= 0.0 && cross(c, d, a) * cross(c, d, b) <= 0.0
}

/// True when no two edges of the ring meet except neighbours at their shared corner.
pub(crate) fn is_simple(ring: &[[f32; 2]]) -> bool {
    let n = ring.len();
    let at = |i: usize| wide(ring[i % n]);
    n >= 3 && (0..n).all(|i| (i + 2..n).all(|j| (i == 0 && j == n - 1) || !touch(at(i), at(i + 1), at(j), at(j + 1))))
}
pub(crate) fn rings_meet(a: &[[f32; 2]], b: &[[f32; 2]]) -> bool {
    let at = |r: &[[f32; 2]], i: usize| wide(r[i % r.len()]);
    (0..a.len()).any(|i| (0..b.len()).any(|j| touch(at(a, i), at(a, i + 1), at(b, j), at(b, j + 1))))
}

/// Even-odd test over all rings.
#[inline]
pub(crate) fn inside(rings: &[Vec<[f32; 2]>], x: f32, y: f32) -> bool {
    let mut odd = false;
    for ring in rings {
        let Some(&last) = ring.last() else { continue };
        let mut a = last;
        for &b in ring {
            if (a[1] > y) != (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0] {
                odd = !odd;
            }
            a = b;
        }
    }
    odd
}

/// Triangles over an outer ring (counter-clockwise) and its holes (clockwise), as indices into the rings laid end to end.
/// None when the rings cannot be covered exactly.
pub fn triangulate(rings: &[Vec<[f32; 2]>]) -> Option<Vec<[u32; 3]>> {
    let outer = rings.first()?;
    let o = wide(*outer.first()?);
    let pts: Vec<P2> = rings.iter().flatten().map(|&p| [p[0] as f64 - o[0], p[1] as f64 - o[1]]).collect();
    let mut loop_: Vec<u32> = (0..outer.len() as u32).collect();
    let mut holes: Vec<Vec<u32>> = Vec::new();
    let mut first = outer.len() as u32;
    for ring in &rings[1..] {
        if ring.len() < 3 {
            return None;
        }
        let ids: Vec<u32> = (first..first + ring.len() as u32).collect();
        let right = (0..ids.len()).max_by(|&a, &b| pts[ids[a] as usize][0].total_cmp(&pts[ids[b] as usize][0]))?;
        holes.push((0..ids.len()).map(|k| ids[(right + k) % ids.len()]).collect());
        first += ring.len() as u32;
    }
    holes.sort_by(|a, b| pts[b[0] as usize][0].total_cmp(&pts[a[0] as usize][0]));
    for h in 0..holes.len() {
        let from = pts[holes[h][0] as usize];
        let clear = |to: P2| {
            let crosses = |ring: &[u32]| {
                (0..ring.len()).any(|i| {
                    let (a, b) = (pts[ring[i] as usize], pts[ring[(i + 1) % ring.len()] as usize]);
                    a != from && b != from && a != to && b != to && touch(from, to, a, b)
                })
            };
            !crosses(&loop_) && !holes[h..].iter().any(|r| crosses(r))
        };
        // Measured once each, not at every comparison: a big block has hundreds of corners and dozens of courtyards.
        let mut near: Vec<(f64, usize)> =
            loop_.iter().enumerate().map(|(i, &k)| ((pts[k as usize][0] - from[0]).hypot(pts[k as usize][1] - from[1]), i)).collect();
        near.sort_by(|a, b| a.0.total_cmp(&b.0));
        // A corner already used by a bridge appears twice; only the copy whose angle faces the hole will do.
        let at = near.into_iter().map(|n| n.1).find(|&i| {
            let n = loop_.len();
            let (a, b, c) = (pts[loop_[(i + n - 1) % n] as usize], pts[loop_[i] as usize], pts[loop_[(i + 1) % n] as usize]);
            let (l, r) = (cross(b, c, from) > 0.0, cross(b, from, a) > 0.0);
            (if cross(a, b, c) > 0.0 { l && r } else { l || r }) && clear(b)
        })?;
        let mut joined = Vec::with_capacity(loop_.len() + holes[h].len() + 2);
        joined.extend_from_slice(&loop_[..=at]);
        joined.extend_from_slice(&holes[h]);
        joined.push(holes[h][0]);
        joined.extend_from_slice(&loop_[at..]);
        loop_ = joined;
    }
    let want = rings.iter().map(|r| ring_area(r)).sum::<f64>();
    let mut out = Vec::with_capacity(loop_.len());
    let (mut i, mut tried, mut strict) = (0, 0, true);
    while loop_.len() > 3 {
        let n = loop_.len();
        i %= n;
        let (ia, ib, ic) = (loop_[(i + n - 1) % n], loop_[i], loop_[(i + 1) % n]);
        let (a, b, c) = (pts[ia as usize], pts[ib as usize], pts[ic as usize]);
        let turn = cross(a, b, c);
        let blocked = |edge: f64| {
            (0..n).any(|k| {
                let p = pts[loop_[k] as usize];
                if p == a || p == b || p == c {
                    return false;
                }
                cross(a, b, p) > edge && cross(b, c, p) > edge && cross(c, a, p) > edge
            })
        };
        if turn.abs() < 1e-9 || (turn > 0.0 && !blocked(if strict { -1e-9 } else { 1e-9 })) {
            if turn >= 1e-9 {
                out.push([ia, ib, ic]);
            }
            loop_.remove(i);
            // Skipping one corner keeps the triangles from fanning out of a single point.
            i += 1;
            (tried, strict) = (0, true);
        } else {
            i += 1;
            tried += 1;
            if tried > n {
                if !strict {
                    return None;
                }
                (tried, strict) = (0, false);
            }
        }
    }
    out.push([loop_[0], loop_[1], *loop_.get(2)?]);
    out.retain(|t| cross(pts[t[0] as usize], pts[t[1] as usize], pts[t[2] as usize]) > 0.0);
    let got = out.iter().map(|t| cross(pts[t[0] as usize], pts[t[1] as usize], pts[t[2] as usize])).sum::<f64>() * 0.5;
    ((got - want).abs() <= want.abs() * 5e-4).then_some(out)
}

const CAP: usize = 40;
/// Smallest piece worth keeping, square metres.
const CRUMB: f64 = 1e-4;

/// A convex counter-clockwise polygon. `tag[i]` belongs to the edge that leaves point i.
#[derive(Clone, Copy)]
pub(crate) struct Poly {
    n: usize,
    p: [P2; CAP],
    tag: [u8; CAP],
}
impl Poly {
    pub const EMPTY: Poly = Poly { n: 0, p: [[0.0; 2]; CAP], tag: [0; CAP] };
    /// Takes points in either order; tags follow the points as given only for counter-clockwise input.
    pub fn new(points: &[P2], tags: &[u8]) -> Self {
        let mut o = Self::EMPTY;
        for (k, &p) in points.iter().enumerate() {
            o.push(p, tags.get(k).copied().unwrap_or(0));
        }
        o
    }
    fn push(&mut self, p: P2, tag: u8) {
        if self.n < CAP {
            (self.p[self.n], self.tag[self.n]) = (p, tag);
            self.n += 1;
        }
    }
    pub fn points(&self) -> &[P2] {
        &self.p[..self.n]
    }
    pub fn tag(&self, i: usize) -> u8 {
        self.tag[i]
    }
    pub fn area(&self) -> f64 {
        (1..self.n.saturating_sub(1)).map(|i| cross(self.p[0], self.p[i], self.p[i + 1])).sum::<f64>() * 0.5
    }
    pub fn middle(&self) -> P2 {
        let s = self.points().iter().fold([0.0; 2], |s, p| [s[0] + p[0], s[1] + p[1]]);
        [s[0] / self.n.max(1) as f64, s[1] / self.n.max(1) as f64]
    }
    pub fn bounds(&self) -> [f64; 4] {
        self.points().iter().fold([f64::MAX, f64::MAX, f64::MIN, f64::MIN], |b, p| [b[0].min(p[0]), b[1].min(p[1]), b[2].max(p[0]), b[3].max(p[1])])
    }
    /// Splits along the line a to b into the part on its left and the part on its right.
    pub fn split(&self, a: P2, b: P2, new_tag: u8) -> (Poly, Poly) {
        let len = (b[0] - a[0]).hypot(b[1] - a[1]).max(1e-12);
        let side = |p: P2| {
            let s = cross(a, b, p) / len;
            if s.abs() < 1e-7 { 0.0 } else { s }
        };
        let (mut left, mut right) = (Self::EMPTY, Self::EMPTY);
        if self.n == 0 {
            return (left, right);
        }
        let mut s = side(self.p[0]);
        let first = s;
        for i in 0..self.n {
            let j = (i + 1) % self.n;
            let next = if j == 0 { first } else { side(self.p[j]) };
            let (p, tag) = (self.p[i], self.tag[i]);
            if s >= 0.0 {
                left.push(p, if s == 0.0 && next < 0.0 { new_tag } else { tag });
            }
            if s <= 0.0 {
                right.push(p, if s == 0.0 && next > 0.0 { new_tag } else { tag });
            }
            if s * next < 0.0 {
                let t = s / (s - next);
                let q = self.p[j];
                let x = [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
                left.push(x, if s > 0.0 { new_tag } else { tag });
                right.push(x, if s > 0.0 { tag } else { new_tag });
            }
            s = next;
        }
        (left, right)
    }
    /// The overlap; edges that come from `self` keep their tags.
    pub fn meet(&self, q: &Poly) -> Poly {
        let mut rest = *self;
        for i in 0..q.n {
            rest = rest.split(q.p[i], q.p[(i + 1) % q.n], 0).0;
            if rest.n < 3 {
                return Self::EMPTY;
            }
        }
        rest
    }
    /// True when one of this polygon's edges has all of the other on its outer side.
    fn parts_from(&self, q: &Poly) -> bool {
        (0..self.n).any(|i| {
            let (a, b) = (self.p[i], self.p[(i + 1) % self.n]);
            q.points().iter().all(|&c| cross(a, b, c) <= 0.0)
        })
    }
    /// Pushes what is left of `self` once `q` is taken away. False, with nothing pushed, when they do not overlap.
    pub fn minus(&self, q: &Poly, cut_tag: u8, out: &mut Vec<Poly>) -> bool {
        if q.parts_from(self) || self.parts_from(q) {
            return false;
        }
        let before = out.len();
        let mut rest = *self;
        for i in 0..q.n {
            let (a, b) = (q.p[i], q.p[(i + 1) % q.n]);
            if rest.points().iter().all(|&c| cross(a, b, c) >= 0.0) {
                continue;
            }
            let (left, right) = rest.split(a, b, 254);
            if right.area() > CRUMB {
                out.push(right.retag(a, b, cut_tag));
            }
            rest = left;
        }
        // Slivers count as touching.
        if rest.area() < CRUMB {
            out.truncate(before);
            return false;
        }
        true
    }
    /// The fresh edge only counts as cut where it runs along the edge a to b, not where it carries on past it.
    fn retag(mut self, a: P2, b: P2, cut_tag: u8) -> Self {
        let d = [b[0] - a[0], b[1] - a[1]];
        let l2 = (d[0] * d[0] + d[1] * d[1]).max(1e-12);
        for i in 0..self.n {
            if self.tag[i] != 254 {
                continue;
            }
            let along = |p: P2| ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / l2;
            let (t0, t1) = (along(self.p[i]), along(self.p[(i + 1) % self.n]));
            let shared = (t0.max(t1).min(1.0) - t0.min(t1).max(0.0)) * l2.sqrt();
            self.tag[i] = if shared > 0.02 { cut_tag } else { 0 };
        }
        self
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn cover(rings: &[Vec<[f32; 2]>]) -> f64 {
        let pts: Vec<P2> = rings.iter().flatten().map(|&p| wide(p)).collect();
        triangulate(rings).expect("covered").iter().map(|t| cross(pts[t[0] as usize], pts[t[1] as usize], pts[t[2] as usize]) * 0.5).sum()
    }
    #[test]
    fn covers_a_block_with_two_courtyards_and_a_notch() {
        let outer = vec![[0.0, 0.0], [40.0, 0.0], [40.0, 30.0], [22.0, 30.0], [20.0, 12.0], [18.0, 30.0], [0.0, 30.0]];
        let a = vec![[4.0, 4.0], [4.0, 9.0], [9.0, 9.0], [9.0, 4.0]];
        let b = vec![[30.0, 4.0], [30.0, 9.0], [35.0, 9.0], [35.0, 4.0]];
        let rings = [outer, a, b];
        assert!((cover(&rings) - rings.iter().map(|r| ring_area(r)).sum::<f64>()).abs() < 1e-3);
    }
    #[test]
    fn covers_many_courtyards_in_a_row() {
        let mut rings = vec![vec![[0.0, 0.0], [100.0, 0.0], [100.0, 20.0], [0.0, 20.0]]];
        for k in 0..9 {
            let x = 3.0 + 10.0 * k as f32;
            for y in [3.0, 12.0] {
                rings.push(vec![[x, y], [x, y + 5.0], [x + 6.0, y + 5.0], [x + 6.0, y]]);
            }
        }
        assert!((cover(&rings) - (2000.0 - 18.0 * 30.0)).abs() < 1e-2);
    }
    #[test]
    fn spots_crossed_rings() {
        assert!(!is_simple(&[[0.0, 0.0], [10.0, 10.0], [10.0, 0.0], [0.0, 10.0]]));
        assert!(is_simple(&[[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0]]));
        let mut spike = vec![[0.0, 0.0], [10.0, 0.0], [20.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0]];
        tidy(&mut spike);
        assert_eq!(spike.len(), 4);
    }
    #[test]
    fn a_cut_loses_exactly_the_overlap() {
        let sq = |x: f64, y: f64, s: f64| Poly::new(&[[x, y], [x + s, y], [x + s, y + s], [x, y + s]], &[1, 1, 1, 1]);
        let mut out = Vec::new();
        assert!(sq(0.0, 0.0, 10.0).minus(&sq(6.0, 6.0, 10.0), 7, &mut out));
        assert!((out.iter().map(|p| p.area()).sum::<f64>() - 84.0).abs() < 1e-9);
        let cut: f64 = out
            .iter()
            .flat_map(|p| {
                (0..p.points().len()).filter(|&i| p.tag(i) == 7).map(|i| {
                    let (a, b) = (p.p[i], p.p[(i + 1) % p.n]);
                    (b[0] - a[0]).hypot(b[1] - a[1])
                })
            })
            .sum();
        assert!(cut >= 8.0 - 1e-9, "the cut edge is marked, got {cut}");
        out.clear();
        assert!(!sq(0.0, 0.0, 10.0).minus(&sq(10.0, 0.0, 10.0), 7, &mut out) && out.is_empty(), "touching is not overlapping");
    }
}
