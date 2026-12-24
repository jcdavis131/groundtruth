//! Even-odd areas cut into trapezoids by one pass from south to north. Nothing about the rings is taken for granted:
//! they may cross or touch themselves and each other, run along the same line, or be nonsense; the result is always sound.
use crate::poly::P2;

/// One side of an area, lower end first. Level sides carry no information for this pass and are never stored.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Side {
    pub a: P2,
    pub b: P2,
    /// Sides with the same owner are counted even-odd together; different owners are joined.
    pub owner: u32,
}
impl Side {
    fn x(&self, y: f64) -> f64 {
        if y <= self.a[1] {
            self.a[0]
        } else if y >= self.b[1] {
            self.b[0]
        } else {
            self.a[0] + (self.b[0] - self.a[0]) * ((y - self.a[1]) / (self.b[1] - self.a[1]))
        }
    }
}

/// Adds the sides of a ring, closed or not.
pub(crate) fn sides(ring: &[P2], owner: u32, out: &mut Vec<Side>) {
    for (i, &p) in ring.iter().enumerate() {
        let q = ring[(i + 1) % ring.len()];
        if p[1] < q[1] {
            out.push(Side { a: p, b: q, owner });
        } else if q[1] < p[1] {
            out.push(Side { a: q, b: p, owner });
        }
    }
}

/// A piece with level top and bottom that lies within one row.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Trapezoid {
    pub row: usize,
    pub y: [f64; 2],
    /// West side at the bottom and at the top, then the east side.
    pub west: [f64; 2],
    pub east: [f64; 2],
}

/// Steps after which a tangle is given up; ordinary cells need a few hundred thousand.
const PATIENCE: u64 = 60_000_000;

/// Hands out the union of all owners, row by row; `rows` are the borders between rows, rising.
/// `give` answers whether it wants more. False when it does not, or when the sides are so tangled that it would take too long: what was handed out is then not the whole.
pub(crate) fn sweep(sides: &mut [Side], owners: usize, rows: &[f64], mut give: impl FnMut(Trapezoid) -> bool) -> bool {
    #[derive(Clone, Copy)]
    struct Open {
        ids: [u32; 2],
        t: Trapezoid,
    }
    sides.sort_unstable_by(|p, q| p.a[1].total_cmp(&q.a[1]).then(p.a[0].total_cmp(&q.a[0])).then(p.b[0].total_cmp(&q.b[0])).then(p.owner.cmp(&q.owner)));
    let mut left = PATIENCE;
    let mut sound = true;
    let mut next = 0;
    let mut live: Vec<u32> = Vec::new();
    // West end, east end and number of each live side within the row.
    let mut spans: Vec<(f64, f64, u32)> = Vec::new();
    let mut stops: Vec<f64> = Vec::new();
    let mut here: Vec<(f64, f64, f64, u32)> = Vec::new();
    let mut odd = vec![false; owners];
    let (mut before, mut now): (Vec<Open>, Vec<Open>) = (Vec::new(), Vec::new());
    for (row, w) in rows.windows(2).enumerate() {
        let (y0, y1) = (w[0], w[1]);
        while next < sides.len() && sides[next].a[1] < y1 {
            live.push(next as u32);
            next += 1;
        }
        live.retain(|&k| sides[k as usize].b[1] > y0);
        if live.is_empty() {
            continue;
        }
        stops.clear();
        stops.extend([y0, y1]);
        spans.clear();
        for &k in &live {
            let s = &sides[k as usize];
            stops.extend([s.a[1], s.b[1]].into_iter().filter(|y| *y > y0 && *y < y1));
            let (p, q) = (s.x(y0), s.x(y1));
            spans.push((p.min(q), p.max(q), k));
        }
        spans.sort_unstable_by(|p, q| p.0.total_cmp(&q.0).then(p.2.cmp(&q.2)));
        for i in 0..spans.len() {
            for j in i + 1..spans.len() {
                if spans[j].0 > spans[i].1 {
                    break;
                }
                left = left.saturating_sub(1);
                if left == 0 {
                    return false;
                }
                let (s, t) = (&sides[spans[i].2 as usize], &sides[spans[j].2 as usize]);
                let (lo, hi) = (y0.max(s.a[1]).max(t.a[1]), y1.min(s.b[1]).min(t.b[1]));
                if lo >= hi {
                    continue;
                }
                let (d0, d1) = (s.x(lo) - t.x(lo), s.x(hi) - t.x(hi));
                if d0 * d1 < 0.0 && d0.abs().min(d1.abs()) > 1e-9 {
                    let y = lo + (hi - lo) * (d0 / (d0 - d1));
                    if y > y0 && y < y1 {
                        stops.push(y);
                    }
                }
            }
        }
        stops.sort_unstable_by(f64::total_cmp);
        stops.dedup_by(|b, a| *b - *a < 1e-9);
        before.clear();
        for band in stops.windows(2) {
            let (lo, hi) = (band[0], band[1]);
            let middle = 0.5 * (lo + hi);
            left = left.saturating_sub(live.len() as u64);
            if left == 0 {
                return false;
            }
            here.clear();
            here.extend(live.iter().filter_map(|&k| {
                let s = &sides[k as usize];
                (s.a[1] < middle && s.b[1] > middle).then(|| (s.x(middle), s.x(lo), s.x(hi), k))
            }));
            here.sort_unstable_by(|p, q| p.0.total_cmp(&q.0).then(p.3.cmp(&q.3)));
            now.clear();
            let mut deep = 0u32;
            let mut west = here.first().copied().unwrap_or_default();
            for &side in &here {
                let flag = &mut odd[sides[side.3 as usize].owner as usize];
                *flag = !*flag;
                if *flag {
                    if deep == 0 {
                        west = side;
                    }
                    deep += 1;
                    continue;
                }
                deep -= 1;
                if deep > 0 {
                    continue;
                }
                let new =
                    Open { ids: [west.3, side.3], t: Trapezoid { row, y: [lo, hi], west: [west.1, west.2], east: [side.1.max(west.1), side.2.max(west.2)] } };
                // Areas that share a border become one.
                match now.last_mut() {
                    Some(o) if new.t.west[0] - o.t.east[0] < 1e-6 && new.t.west[1] - o.t.east[1] < 1e-6 => {
                        o.ids[1] = new.ids[1];
                        o.t.east = [o.t.east[0].max(new.t.east[0]), o.t.east[1].max(new.t.east[1])];
                    }
                    _ => now.push(new),
                }
            }
            // An odd number of sides cannot come from closed rings, but must not spoil the next band.
            if deep > 0 {
                here.iter().for_each(|s| odd[sides[s.3 as usize].owner as usize] = false);
            }
            let mut from = 0;
            for o in &mut now {
                if let Some(k) = (from..before.len()).find(|&k| before[k].ids == o.ids) {
                    sound &= before[from..k].iter().all(|b| give(b.t));
                    from = k + 1;
                    (o.t.y[0], o.t.west[0], o.t.east[0]) = (before[k].t.y[0], before[k].t.west[0], before[k].t.east[0]);
                }
            }
            sound &= before[from..].iter().all(|b| give(b.t));
            core::mem::swap(&mut before, &mut now);
        }
        sound &= before.iter().all(|b| give(b.t));
        if !sound {
            return false;
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    fn area(rings: &[(&[P2], u32)]) -> f64 {
        let mut list = Vec::new();
        rings.iter().for_each(|(r, o)| sides(r, *o, &mut list));
        let rows: Vec<f64> = (0..=20).map(|k| k as f64 * 5.3 - 3.0).collect();
        let mut sum = 0.0;
        assert!(sweep(&mut list, 8, &rows, |t| {
            assert!(t.y[0] >= rows[t.row] && t.y[1] <= rows[t.row + 1] && t.y[0] < t.y[1]);
            assert!(t.west[0] <= t.east[0] && t.west[1] <= t.east[1]);
            sum += 0.5 * (t.east[0] - t.west[0] + t.east[1] - t.west[1]) * (t.y[1] - t.y[0]);
            true
        }));
        sum
    }
    const SQUARE: [P2; 4] = [[0.0, 0.0], [40.0, 0.0], [40.0, 40.0], [0.0, 40.0]];
    #[test]
    fn counts_even_and_odd() {
        let hole = [[10.0, 10.0], [20.0, 10.0], [20.0, 20.0], [10.0, 20.0]];
        assert!((area(&[(&SQUARE, 0)]) - 1600.0).abs() < 1e-6);
        assert!((area(&[(&SQUARE, 0), (&hole, 0)]) - 1500.0).abs() < 1e-6, "a hole");
        assert!((area(&[(&SQUARE, 0), (&hole, 1)]) - 1600.0).abs() < 1e-6, "another area on top");
        let bow = [[0.0, 0.0], [20.0, 20.0], [20.0, 0.0], [0.0, 20.0]];
        assert!((area(&[(&bow, 0)]) - 200.0).abs() < 1e-6, "a ring that crosses itself");
        // Out and back along one line, twice round, and a hole that shares its side.
        let spike = [[0.0, 0.0], [40.0, 0.0], [40.0, 20.0], [70.0, 25.0], [40.0, 20.0], [40.0, 40.0], [0.0, 40.0]];
        assert!((area(&[(&spike, 0)]) - 1600.0).abs() < 1e-6);
        assert!(area(&[(&SQUARE, 0), (&SQUARE, 0)]) < 1e-6);
        let side = [[30.0, 10.0], [40.0, 10.0], [40.0, 20.0], [30.0, 20.0]];
        assert!((area(&[(&SQUARE, 0), (&side, 0)]) - 1500.0).abs() < 1e-6);
    }
}
