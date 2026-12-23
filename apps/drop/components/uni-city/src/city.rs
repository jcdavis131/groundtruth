//! The loaded cells and the questions asked of them every frame. None of the queries allocates.
use crate::ground::{Grid, SIDE};
use crate::index::{Bins, F2, closest, dist2};
use crate::poly::inside;
use crate::{Cell, CellKey, KERB_HEIGHT, PAVEMENT_WIDTH, ROAD_LIFT};

/// How far inside a new cell its ground is bent to meet a neighbour already loaded, metres.
const BLEND: f32 = 64.0;
/// Circles are left this much further out than asked, so that rounding never puts them back in the wall.
const SLACK: f32 = 5e-4;
/// A wall lower than this above the feet does not stop anyone.
const STEP: f32 = 0.5;

#[derive(Clone, Copy, Debug)]
struct Wall {
    a: F2,
    b: F2,
    low: f32,
    top: f32,
    building: u32,
}

#[derive(Clone, Debug)]
struct Slot {
    cell: Cell,
    walls: Vec<Wall>,
    wall_bins: Bins,
    body_bins: Bins,
    /// Road and point index of each street piece; tunnels are left out.
    pieces: Vec<(u32, u32)>,
    piece_bins: Bins,
}
impl Slot {
    fn new(cell: Cell) -> Self {
        let mut walls = Vec::new();
        let mut bodies = Vec::with_capacity(cell.buildings.len());
        for (k, b) in cell.buildings.iter().enumerate() {
            let (mut lo, mut hi) = ([f32::MAX; 2], [f32::MIN; 2]);
            for ring in &b.rings {
                for i in 0..ring.len() {
                    let (p, q) = (ring[i], ring[(i + 1) % ring.len()]);
                    walls.push(Wall { a: p, b: q, low: b.base - 1.0, top: b.base + b.height, building: k as u32 });
                    (lo, hi) = ([lo[0].min(p[0]), lo[1].min(p[1])], [hi[0].max(p[0]), hi[1].max(p[1])]);
                }
            }
            bodies.push((lo, hi));
        }
        let mut pieces = Vec::new();
        let mut lines = Vec::new();
        for (r, road) in cell.roads.iter().enumerate().filter(|r| !r.1.tunnel) {
            for (i, w) in road.points.windows(2).enumerate() {
                pieces.push((r as u32, i as u32));
                lines.push(([w[0][0], w[0][1]], [w[1][0], w[1][1]]));
            }
        }
        let wall_lines: Vec<(F2, F2)> = walls.iter().map(|w| (w.a, w.b)).collect();
        Self { wall_bins: Bins::build(&wall_lines, false), body_bins: Bins::build(&bodies, true), piece_bins: Bins::build(&lines, false), cell, walls, pieces }
    }
    #[inline]
    fn holds(&self, x: f32, y: f32) -> bool {
        let [w, s, e, n] = self.cell.area.bounds;
        x >= w && x <= e && y >= s && y <= n
    }
    fn solid_at(&self, p: F2, floor: f32) -> Option<u32> {
        self.body_bins.point(p).iter().copied().find(|&k| {
            let b = &self.cell.buildings[k as usize];
            b.base + b.height > floor && inside(&b.rings, p[0], p[1])
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RoadHit {
    pub cell: CellKey,
    /// Index into the cell's roads.
    pub road: usize,
    /// The hit lies between points `segment` and `segment + 1`.
    pub segment: usize,
    /// Nearest point of the centre line; z as in `Road::points`.
    pub point: [f32; 3],
    /// Direction of the points, clockwise from north; the direction of travel on a one-way street.
    pub heading: f32,
    /// Level distance to the centre line.
    pub distance: f32,
}

/// Loaded cells with their index.
#[derive(Clone, Debug, Default)]
pub struct City {
    slots: Vec<Slot>,
}

impl City {
    /// Adds or replaces a cell. Its ground is bent within 64 m of neighbours already here so that borders meet;
    /// mesh the cell as returned by `cell()` afterwards, not the one passed in.
    pub fn add(&mut self, mut cell: Cell) {
        self.remove(cell.key);
        if let Some(before) = cell.grid.clone() {
            let after = self.blend(before.clone());
            settle(&mut cell, &before, &after);
            cell.grid = Some(after);
        }
        self.join_decks(&mut cell);
        self.slots.push(Slot::new(cell));
    }
    pub fn remove(&mut self, key: CellKey) {
        self.slots.retain(|s| s.cell.key != key);
    }
    pub fn cell(&self, key: CellKey) -> Option<&Cell> {
        self.cells().find(|c| c.key == key)
    }
    pub fn cells(&self) -> impl Iterator<Item = &Cell> {
        self.slots.iter().map(|s| &s.cell)
    }

    /// Terrain height. None outside the loaded cells, 0 in a cell without terrain.
    #[inline]
    pub fn ground(&self, x: f32, y: f32) -> Option<f32> {
        self.slots.iter().find(|s| s.holds(x, y)).map(|s| s.cell.ground(x, y))
    }

    /// What a foot or tyre at height `z` stands on: terrain, road, pavement or the deck of a bridge it can step on to.
    pub fn surface(&self, x: f32, y: f32, z: f32) -> Option<f32> {
        let ground = self.ground(x, y)?;
        let reach = 22.0;
        let mut best = ground;
        let (mut on_road, mut on_kerb) = (false, false);
        let mut deck = f32::MIN;
        for s in &self.slots {
            s.piece_bins.near([x - reach, y - reach], [x + reach, y + reach], |k| {
                let (r, i) = s.pieces[k as usize];
                let road = &s.cell.roads[r as usize];
                let (a, b) = (road.points[i as usize], road.points[i as usize + 1]);
                let (q, t) = closest([x, y], [a[0], a[1]], [b[0], b[1]]);
                let d = dist2(q, [x, y]).sqrt();
                let walk = (1..=3).contains(&road.class);
                if d > road.half_width + if walk { PAVEMENT_WIDTH } else { 0.0 } {
                    return true;
                }
                let height = a[2] + (b[2] - a[2]) * t;
                let on = d <= road.half_width;
                if road.bridge && road.level > 0 {
                    let top = height + ROAD_LIFT + if on { 0.0 } else { KERB_HEIGHT };
                    if top <= z + 0.6 {
                        deck = deck.max(top);
                    }
                } else if on {
                    on_road = true;
                } else {
                    on_kerb = true;
                }
                true
            });
        }
        if on_road {
            best = ground + ROAD_LIFT
        } else if on_kerb {
            best = ground + ROAD_LIFT + KERB_HEIGHT
        }
        Some(best.max(deck))
    }

    /// Height of the roof above a point inside a footprint, in the same z as everything else.
    pub fn inside_building(&self, x: f32, y: f32) -> Option<f32> {
        let mut top: Option<f32> = None;
        for s in &self.slots {
            for &k in s.body_bins.point([x, y]) {
                let b = &s.cell.buildings[k as usize];
                let roof = b.base + b.height;
                if top.is_none_or(|t| roof > t) && inside(&b.rings, x, y) {
                    top = Some(roof);
                }
            }
        }
        top
    }

    /// Nearest place where a circle with its feet at `z` is clear of every wall that rises more than 0.5 m above `z`.
    pub fn push_out(&self, x: f32, y: f32, z: f32, radius: f32) -> [f32; 2] {
        let p = [x, y];
        if !(x.is_finite() && y.is_finite() && z.is_finite() && radius.is_finite()) {
            return p;
        }
        let (floor, r) = (z + STEP, radius.clamp(0.01, 20.0));
        if self.free(p, floor, r) {
            return p;
        }
        // One wall or one outer corner: the way straight out is the nearest.
        let Some(out) = self.straight_out(p, floor, r) else { return p };
        if self.free(out, floor, r) {
            return out;
        }
        // No free place can be nearer than straight out of the nearest wall.
        let least = dist2(p, out).sqrt();
        if let Some(q) = self.squeeze(p, floor, r, least) {
            return q;
        }
        self.search(p, floor, r, least)
    }

    fn free(&self, p: F2, floor: f32, r: f32) -> bool {
        let keep = (r - 1e-3).max(0.0);
        // Most places asked about in a row of buildings are inside one, and that is the quicker question.
        self.slots.iter().all(|s| s.solid_at(p, floor).is_none())
            && self.slots.iter().all(|s| {
                s.wall_bins.near([p[0] - r, p[1] - r], [p[0] + r, p[1] + r], |k| {
                    let w = &s.walls[k as usize];
                    w.top <= floor || dist2(p, closest(p, w.a, w.b).0) >= keep * keep
                })
            })
    }

    fn straight_out<'a>(&'a self, p: F2, floor: f32, r: f32) -> Option<F2> {
        let mut best: Option<(f32, F2, &'a Wall)> = None;
        let mut take = |w: &'a Wall| {
            let Wall { a, b, .. } = *w;
            let c = closest(p, a, b).0;
            let d = dist2(p, c);
            if best.is_none_or(|b| d < b.0) {
                best = Some((d, c, w));
            }
        };
        let mut within = false;
        for s in &self.slots {
            if let Some(k) = s.solid_at(p, floor) {
                within = true;
                // Walls are stored building by building.
                let first = s.walls.partition_point(|w| w.building < k);
                s.walls[first..].iter().take_while(|w| w.building == k).for_each(&mut take);
            }
        }
        if !within {
            for s in &self.slots {
                s.wall_bins.near([p[0] - r, p[1] - r], [p[0] + r, p[1] + r], |k| {
                    let w = &s.walls[k as usize];
                    if w.top > floor {
                        take(w);
                    }
                    true
                });
            }
        }
        let (d2, c, w) = best?;
        let d = d2.sqrt();
        let out = if d > 1e-3 {
            let k = if within { -1.0 } else { 1.0 } / d;
            [(p[0] - c[0]) * k, (p[1] - c[1]) * k]
        } else {
            outward(w)
        };
        Some([c[0] + out[0] * (r + SLACK), c[1] + out[1] * (r + SLACK)])
    }

    /// Tries every place where the circle rests against one or two of the walls close by, and keeps the nearest free one.
    fn squeeze(&self, p: F2, floor: f32, r: f32, least: f32) -> Option<F2> {
        let reach = least + 2.0 * r + 2.0;
        let enough = (least - 0.01).max(0.0).powi(2);
        const MOST: usize = 48;
        let mut found = [(f32::MAX, [0.0f32; 2], [0.0f32; 2], [0.0f32; 2]); MOST];
        let mut n = 0;
        for s in &self.slots {
            s.wall_bins.near([p[0] - reach, p[1] - reach], [p[0] + reach, p[1] + reach], |k| {
                let w = &s.walls[k as usize];
                if w.top <= floor {
                    return true;
                }
                let d = dist2(p, closest(p, w.a, w.b).0);
                if d > reach * reach || found[..n].iter().any(|f| f.1 == w.a && f.2 == w.b) {
                    return true;
                }
                if n == MOST && d >= found[n - 1].0 {
                    return true;
                }
                if n < MOST {
                    n += 1;
                }
                let mut at = n - 1;
                while at > 0 && found[at - 1].0 > d {
                    found[at] = found[at - 1];
                    at -= 1;
                }
                found[at] = (d, w.a, w.b, outward(w));
                true
            });
        }
        let r = r + SLACK;
        let mut best: Option<(f32, F2)> = None;
        let mut offer = |q: F2| {
            let d = dist2(p, q);
            // Nearly parallel walls cross far away, where nothing that was looked at counts.
            if d >= enough && d <= reach * reach && best.is_none_or(|b| d < b.0) && self.free(q, floor, r - SLACK) {
                best = Some((d, q));
            }
        };
        let walls = &found[..n];
        for (i, &(_, a, b, o)) in walls.iter().enumerate() {
            let side = [a[0] + o[0] * r, a[1] + o[1] * r];
            let along = [b[0] - a[0], b[1] - a[1]];
            offer(closest(p, side, [side[0] + along[0], side[1] + along[1]]).0);
            let d = dist2(p, a).sqrt();
            if d > 1e-4 {
                offer([a[0] + (p[0] - a[0]) / d * r, a[1] + (p[1] - a[1]) / d * r]);
            }
            for &(_, c, e, u) in &walls[..i] {
                let other = [c[0] + u[0] * r, c[1] + u[1] * r];
                let to = [e[0] - c[0], e[1] - c[1]];
                let det = along[0] * to[1] - along[1] * to[0];
                if det.abs() > 1e-6 {
                    let t = ((other[0] - side[0]) * to[1] - (other[1] - side[1]) * to[0]) / det;
                    offer([side[0] + along[0] * t, side[1] + along[1] * t]);
                }
                for q in line_circle(side, along, c, r).into_iter().chain(line_circle(other, to, a, r)) {
                    offer(q);
                }
                let gap = dist2(a, c).sqrt();
                if gap > 1e-4 && gap < 2.0 * r {
                    let h = (r * r - gap * gap * 0.25).sqrt() / gap;
                    let m = [(a[0] + c[0]) * 0.5, (a[1] + c[1]) * 0.5];
                    let t = [(c[1] - a[1]) * h, (a[0] - c[0]) * h];
                    offer([m[0] + t[0], m[1] + t[1]]);
                    offer([m[0] - t[0], m[1] - t[1]]);
                }
            }
        }
        best.map(|b| b.1)
    }

    /// Widening rings, for starts deep inside a row of touching buildings.
    fn search(&self, p: F2, floor: f32, r: f32, least: f32) -> F2 {
        let (mut near, mut far) = (0.0, least.max(0.1));
        while far < 600.0 {
            let n = ((far * 6.3 / 0.8) as usize).clamp(12, 240);
            for k in 0..n {
                let (sin, cos) = (k as f32 / n as f32 * core::f32::consts::TAU).sin_cos();
                if !self.free([p[0] + cos * far, p[1] + sin * far], floor, r) {
                    continue;
                }
                let (mut lo, mut hi) = (near, far);
                for _ in 0..12 {
                    let mid = 0.5 * (lo + hi);
                    if self.free([p[0] + cos * mid, p[1] + sin * mid], floor, r) { hi = mid } else { lo = mid }
                }
                return [p[0] + cos * hi, p[1] + sin * hi];
            }
            near = far;
            far += 0.5 + far * 0.04;
        }
        p
    }

    /// Share of the line that is free of walls, roofs and ground, 0 to 1.
    pub fn ray(&self, from: [f32; 3], to: [f32; 3]) -> f32 {
        if !from.iter().chain(&to).all(|v| v.is_finite()) {
            return 0.0;
        }
        let (a, b) = ([from[0], from[1]], [to[0], to[1]]);
        let d = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
        let at = |t: f32| [from[0] + d[0] * t, from[1] + d[1] * t, from[2] + d[2] * t];
        let mut free = 1.0f32;
        for s in &self.slots {
            s.wall_bins.along(a, b, |list| {
                for &k in list {
                    let w = &s.walls[k as usize];
                    let e = [w.b[0] - w.a[0], w.b[1] - w.a[1]];
                    let det = d[0] * e[1] - d[1] * e[0];
                    if det.abs() < 1e-9 {
                        continue;
                    }
                    let o = [w.a[0] - a[0], w.a[1] - a[1]];
                    let (t, u) = ((o[0] * e[1] - o[1] * e[0]) / det, (o[0] * d[1] - o[1] * d[0]) / det);
                    if t < 0.0 || t >= free || !(0.0..=1.0).contains(&u) {
                        continue;
                    }
                    let z = from[2] + d[2] * t;
                    if z >= w.low && z <= w.top {
                        free = t;
                    }
                }
                true
            });
            if d[2] < 0.0 {
                s.body_bins.along(a, b, |list| {
                    for &k in list {
                        let b = &s.cell.buildings[k as usize];
                        let t = (b.base + b.height - from[2]) / d[2];
                        if (0.0..free).contains(&t) && inside(&b.rings, at(t)[0], at(t)[1]) {
                            free = t;
                        }
                    }
                    true
                });
            }
        }
        let under = |t: f32| {
            let q = at(t);
            self.ground(q[0], q[1]).is_some_and(|g| q[2] < g - 0.01)
        };
        if under(0.0) {
            return 0.0;
        }
        let steps = ((d[0].hypot(d[1]) * free / 3.0) as usize + 1).min(256);
        let mut last = 0.0;
        for k in 1..=steps {
            let t = free * k as f32 / steps as f32;
            if under(t) {
                let (mut lo, mut hi) = (last, t);
                for _ in 0..12 {
                    let mid = 0.5 * (lo + hi);
                    if under(mid) { hi = mid } else { lo = mid }
                }
                return lo;
            }
            last = t;
        }
        free
    }

    pub fn nearest_road(&self, x: f32, y: f32, max: f32) -> Option<RoadHit> {
        if !(x.is_finite() && y.is_finite() && max >= 0.0) {
            return None;
        }
        let p = [x, y];
        let mut best: Option<(&Slot, u32, F2, f32)> = None;
        let mut most = max.min(1e4);
        // Look close by first: the usual answer is a few metres away.
        let mut reach = most.min(10.0);
        loop {
            for s in &self.slots {
                s.piece_bins.near([x - reach, y - reach], [x + reach, y + reach], |k| {
                    let (a, b) = s.ends(k);
                    let (q, t) = closest(p, a, b);
                    let d = dist2(p, q);
                    if d <= most * most && best.is_none_or(|b| d < dist2(p, b.2)) {
                        most = most.min(d.sqrt() + 1e-3);
                        best = Some((s, k, q, t));
                    }
                    true
                });
            }
            if most <= reach {
                break;
            }
            reach = most.min(reach * 3.0);
        }
        let (s, k, q, t) = best?;
        let (road, segment) = s.pieces[k as usize];
        let points = &s.cell.roads[road as usize].points;
        let (a, b) = (points[segment as usize], points[segment as usize + 1]);
        Some(RoadHit {
            cell: s.cell.key,
            road: road as usize,
            segment: segment as usize,
            point: [q[0], q[1], a[2] + (b[2] - a[2]) * t],
            heading: (b[0] - a[0]).atan2(b[1] - a[1]),
            distance: dist2(p, q).sqrt(),
        })
    }

    /// Bends the borders of a new grid to those of the cells already here.
    fn blend(&self, mut grid: Grid) -> Grid {
        let [w, s, e, n] = grid.bounds;
        for side in 0..4 {
            let index = |k: usize, inward: usize| match side {
                0 => (k, inward),
                1 => (k, SIDE - inward),
                2 => (inward, k),
                _ => (SIDE - inward, k),
            };
            let out = [[0.0, -0.05], [0.0, 0.05], [-0.05, 0.0], [0.05, 0.0]][side];
            let mut gap = [f32::NAN; SIDE + 1];
            for (k, gap) in gap.iter_mut().enumerate() {
                let (i, j) = index(k, 0);
                let p = grid.node(i, j);
                let there = self.slots.iter().find(|s| s.cell.grid.is_some() && s.holds(p[0] + out[0], p[1] + out[1]));
                if let Some(s) = there {
                    *gap = s.cell.ground(p[0], p[1]) - p[2];
                }
            }
            if gap.iter().all(|g| g.is_nan()) {
                continue;
            }
            let square = if side < 2 { [(e - w) / SIDE as f32, (n - s) / SIDE as f32] } else { [(n - s) / SIDE as f32, (e - w) / SIDE as f32] };
            let known = gap;
            for (k, gap) in gap.iter_mut().enumerate().filter(|g| g.1.is_nan()) {
                let near = (0..=SIDE).filter(|&q| !known[q].is_nan()).min_by_key(|q| q.abs_diff(k)).unwrap_or(k);
                *gap = known[near] * fade(near.abs_diff(k) as f32 * square[0]);
            }
            for inward in 0..SIDE {
                let share = fade(inward as f32 * square[1]);
                if share <= 0.0 {
                    break;
                }
                for (k, gap) in gap.iter().enumerate() {
                    let (i, j) = index(k, inward);
                    grid.heights[j * (SIDE + 1) + i] += gap * share;
                }
            }
        }
        grid
    }

    /// Two replies can disagree about how high a long bridge is; the new cell gives way near the border.
    fn join_decks(&self, cell: &mut Cell) {
        for r in 0..cell.roads.len() {
            if !(cell.roads[r].bridge && cell.roads[r].level > 0) {
                continue;
            }
            let Some(&(way, from)) = cell.area.origin.get(r) else { continue };
            let road = &cell.roads[r];
            for last in [false, true] {
                let at = if last { road.points.len() - 1 } else { 0 };
                let (node, z) = (road.nodes[at], road.points[at][2]);
                let there = self.cells().flat_map(|c| &c.roads).find_map(|o| {
                    let k = if o.nodes.first() == Some(&node) {
                        0
                    } else if o.nodes.last() == Some(&node) {
                        o.nodes.len() - 1
                    } else {
                        return None;
                    };
                    Some(o.points[k][2])
                });
                let Some(gap) = there.map(|t| t - z).filter(|g| g.abs() > 1e-4) else { continue };
                let length = |k: usize| road.points[..=k].windows(2).map(|w| ((w[1][0] - w[0][0]) as f64).hypot((w[1][1] - w[0][1]) as f64)).sum::<f64>();
                let s0 = from + length(at);
                let way = &mut cell.area.ways[way as usize];
                for (z, s) in way.z.iter_mut().zip(&way.s) {
                    *z += gap * fade((s - s0).abs() as f32);
                }
            }
        }
        for (road, &(way, from)) in cell.roads.iter_mut().zip(&cell.area.origin) {
            if !(road.bridge && road.level > 0) {
                continue;
            }
            let way = &cell.area.ways[way as usize];
            let mut s = from;
            for k in 0..road.points.len() {
                if k > 0 {
                    let (a, b) = (road.points[k - 1], road.points[k]);
                    s += ((b[0] - a[0]) as f64).hypot((b[1] - a[1]) as f64);
                }
                road.points[k][2] = way.height(s);
            }
        }
    }
}

impl Slot {
    #[inline]
    fn ends(&self, k: u32) -> (F2, F2) {
        let (road, i) = self.pieces[k as usize];
        let points = &self.cell.roads[road as usize].points;
        let (a, b) = (points[i as usize], points[i as usize + 1]);
        ([a[0], a[1]], [b[0], b[1]])
    }
}

/// 1 at the border, 0 from `BLEND` metres on, level at both ends.
fn fade(d: f32) -> f32 {
    let t = (d / BLEND).min(1.0);
    (1.0 - t) * (1.0 - t) * (1.0 + 2.0 * t)
}

/// Moves everything that stands on the ground along with it.
fn settle(cell: &mut Cell, before: &Grid, after: &Grid) {
    let shift = |x: f32, y: f32| after.height(x, y) - before.height(x, y);
    for b in &mut cell.buildings {
        b.base += b.rings.iter().flatten().map(|p| shift(p[0], p[1])).fold(f32::MAX, f32::min);
    }
    for r in &mut cell.roads {
        for p in &mut r.points {
            p[2] += shift(p[0], p[1]);
        }
    }
    for w in &mut cell.area.ways {
        for (z, p) in w.z.iter_mut().zip(&w.points) {
            *z += shift(p[0] as f32, p[1] as f32);
        }
    }
}

fn outward(w: &Wall) -> F2 {
    let d = [w.b[0] - w.a[0], w.b[1] - w.a[1]];
    let l = d[0].hypot(d[1]).max(1e-6);
    [d[1] / l, -d[0] / l]
}

fn line_circle(o: F2, d: F2, c: F2, r: f32) -> [F2; 2] {
    let l2 = (d[0] * d[0] + d[1] * d[1]).max(1e-9);
    let m = ((c[0] - o[0]) * d[0] + (c[1] - o[1]) * d[1]) / l2;
    let foot = [o[0] + d[0] * m, o[1] + d[1] * m];
    let h = ((r * r - dist2(foot, c)).max(0.0) / l2).sqrt();
    [[foot[0] + d[0] * h, foot[1] + d[1] * h], [foot[0] - d[0] * h, foot[1] - d[1] * h]]
}
