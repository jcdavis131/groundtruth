//! The loaded cells and the questions asked of them every frame. Only `over` and looking for room beside many walls allocate.
use crate::ground::{Grid, SIDE};
use crate::index::{Bins, F2, closest, dist2};
use crate::parse::{across, clear_of, extent, ground_of};
use crate::poly::inside;
use crate::props::Crossing;
use crate::streets::Way;
use crate::water::{Bank, FREEBOARD, banks};
use crate::{Building, Cell, CellKey, KERB_HEIGHT, PAVEMENT_WIDTH, ROAD_LIFT, Road, Stop, together};
use std::{cell::Cell as Kept, collections::HashMap};

/// How far inside a new cell its ground is bent to meet a neighbour already loaded, metres.
const BLEND: f32 = 64.0;
/// Circles are left this much further out than asked, so that rounding never puts them back in the wall.
const SLACK: f32 = 5e-4;
/// A wall lower than this above the feet does not stop anyone.
pub(crate) const STEP: f32 = 0.5;
/// And this far above that nothing may hang over them.
pub(crate) const HEAD: f32 = 1.4;
/// Feet are kept this much lower than they could be under something that hangs, so that rounding never puts the head in it.
const ROOM: f32 = 2e-3;
/// How far above the feet the deck of a foot bridge may lie to be stepped on to.
const STEP_UP: f32 = 0.34;

/// Feet this far above the bank are over the water, not in it.
const OVER: f32 = 2.5;

/// What is at most this high above the ground is a step. It is less than what feet step over, for the ground is measured every few metres.
pub(crate) const LOW: f32 = STEP - 0.1;

/// Who asks for room: how high a wall has to be to stop them, how wide they are, and whether water stops them.
#[derive(Clone, Copy)]
struct Who<'a> {
    floor: f32,
    r: f32,
    damp: bool,
    /// What has its top at most this high is below them, unless it is a house: their feet and half a metre, or how high a car is carried here.
    under: f32,
    /// What a car is over, and is not stopped by, see `City::over`.
    over: &'a Told<'a>,
}

/// A list that `City::over` has made. Its numbers rise.
struct Told<'a> {
    list: &'a [u64],
    /// How many of them are lower than what was asked about last. What is asked about mostly rises too, so one goes on from there.
    lower: Kept<usize>,
}
impl<'a> Told<'a> {
    fn new(list: &'a [u64]) -> Self {
        Self { list, lower: Kept::new(0) }
    }
    #[inline]
    fn has(&self, id: u64) -> bool {
        const STEPS: usize = 8;
        let from = self.lower.get();
        let on = self.list[from..].iter().take(STEPS).take_while(|&&o| o < id).count();
        let far = on == STEPS || from > 0 && self.list[from - 1] >= id;
        let n = if far { self.list.partition_point(|&o| o < id) } else { from + on };
        self.lower.set(n);
        self.list.get(n) == Some(&id)
    }
}

/// For whoever looks for room, and so asks about hundreds of places close to each other.
struct Asked {
    /// How much may still be looked at: walls, shores and streets, and the corners of what a place could be inside of. In a pile of small
    /// parts one place can take thousands. It is counted and not timed, so that the answer is the same on every computer.
    left: u64,
    /// Of what lies in a bin, all that stops them, gone through when it is first asked for: block, whether it is walls, bin. In a pile of
    /// parts most of it is what a car is over.
    bins: Vec<(usize, bool, u32, Vec<u32>)>,
    /// What was in the way last, the latest first: block, whether it is a wall, its number. The next place is mostly blocked by one of them.
    last: Vec<(usize, bool, u32)>,
}
impl Asked {
    /// So many bins at most, then it begins anew: a search that goes far does not come back.
    const BINS: usize = 64;
    const LAST: usize = 16;
    fn at_most(left: u64) -> Self {
        Self { left, bins: Vec::new(), last: Vec::new() }
    }
    /// Whether any more may be looked at after this.
    fn look(&mut self, at: usize) -> bool {
        self.left = self.left.saturating_sub(at as u64);
        self.left > 0
    }
    fn list(&mut self, slot: usize, wall: bool, bin: u32, make: impl FnOnce() -> Vec<u32>) -> &[u32] {
        let at = self.bins.iter().rposition(|b| (b.0, b.1, b.2) == (slot, wall, bin)).unwrap_or_else(|| {
            if self.bins.len() == Self::BINS {
                self.bins.clear();
            }
            self.bins.push((slot, wall, bin, make()));
            self.bins.len() - 1
        });
        &self.bins[at].3
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Deck {
    On,
    /// Past its side, or too near it.
    Edge,
    Off,
}

#[derive(Clone, Copy, Debug)]
struct Wall {
    a: F2,
    b: F2,
    low: f32,
    top: f32,
    building: u32,
    stop: Stop,
}

#[derive(Clone, Debug)]
struct Slot {
    cell: Cell,
    /// How many blocks had been added when this one was.
    number: u32,
    walls: Vec<Wall>,
    wall_bins: Bins,
    body_bins: Bins,
    /// Road and point index of each street piece; tunnels are left out.
    pieces: Vec<(u32, u32)>,
    piece_bins: Bins,
    /// The same for the streets for people on foot, and the widest half of one.
    paths: Vec<(u32, u32)>,
    path_bins: Bins,
    widest: f32,
    /// Is there anything with a lower edge in the air?
    hanging: bool,
    /// Is there anything that is lower than a house to whoever is above it?
    low: bool,
    banks: Vec<Bank>,
    bank_bins: Bins,
}
impl Slot {
    fn new(cell: Cell, number: u32) -> Self {
        let mut walls = Vec::new();
        let mut bodies = Vec::with_capacity(cell.buildings.len());
        for (k, b) in cell.buildings.iter().enumerate() {
            let (mut lo, mut hi) = ([f32::MAX; 2], [f32::MIN; 2]);
            for ring in &b.rings {
                for i in 0..ring.len() {
                    let (p, q) = (ring[i], ring[(i + 1) % ring.len()]);
                    let low = b.base + if b.from > 0.0 { b.from } else { -1.0 };
                    walls.push(Wall { a: p, b: q, low, top: b.base + b.height, building: k as u32, stop: b.stop });
                    (lo, hi) = ([lo[0].min(p[0]), lo[1].min(p[1])], [hi[0].max(p[0]), hi[1].max(p[1])]);
                }
            }
            bodies.push((lo, hi));
        }
        let index = |roads: &[Road]| {
            let (mut pieces, mut lines) = (Vec::new(), Vec::new());
            for (r, road) in roads.iter().enumerate().filter(|r| !r.1.tunnel) {
                for (i, w) in road.points.windows(2).enumerate() {
                    pieces.push((r as u32, i as u32));
                    lines.push(([w[0][0], w[0][1]], [w[1][0], w[1][1]]));
                }
            }
            (pieces, Bins::build(&lines, false))
        };
        let ((pieces, piece_bins), (paths, path_bins)) = (index(&cell.roads), index(&cell.paths));
        let (banks, bank_bins) = cell.area.water.as_ref().map_or_else(Default::default, |w| banks(w, cell.area.bounds, |x, y| cell.ground(x, y)));
        let wall_lines: Vec<(F2, F2)> = walls.iter().map(|w| (w.a, w.b)).collect();
        Self {
            wall_bins: Bins::fine(&wall_lines, false),
            body_bins: Bins::fine(&bodies, true),
            hanging: cell.buildings.iter().any(|b| b.from > 0.0),
            low: cell.buildings.iter().any(|b| matches!(b.stop, Stop::Wall | Stop::Head)),
            widest: cell.paths.iter().map(|p| p.half_width).fold(0.0, f32::max),
            piece_bins,
            paths,
            path_bins,
            cell,
            number,
            walls,
            pieces,
            banks,
            bank_bins,
        }
    }
    /// One of its buildings, by a number that no other block has.
    fn id(&self, building: u32) -> u64 {
        (self.cell.key.cx as u64 & 0xffff) << 48 | (self.cell.key.cy as u64 & 0xffff) << 32 | u64::from(building)
    }
    #[inline]
    fn holds(&self, x: f32, y: f32) -> bool {
        let [w, s, e, n] = self.cell.area.bounds;
        x >= w && x <= e && y >= s && y <= n
    }
    /// Water at a place this cell answers for.
    #[inline]
    fn water(&self, x: f32, y: f32) -> Option<f32> {
        if self.cell.has_water() && self.holds(x, y) { self.cell.water(x, y) } else { None }
    }
    fn solid_at(&self, p: F2, who: Who) -> Option<u32> {
        self.body_bins.point(p).iter().copied().find(|&k| self.solid(k, who) && inside(&self.cell.buildings[k as usize].rings, p[0], p[1]))
    }
    fn solid(&self, k: u32, who: Who) -> bool {
        let b = &self.cell.buildings[k as usize];
        who.meets(b.stop, b.base + b.from, b.base + b.height) && !who.over.has(self.id(k))
    }
    /// Is this wall in the way of whoever steps over nothing higher than `floor`?
    #[inline]
    fn stops(&self, w: &Wall, who: Who) -> bool {
        who.meets(w.stop, w.low, w.top) && !who.over.has(self.id(w.building))
    }
}
impl Who<'_> {
    /// Are they stopped by something with this lower edge and this top?
    #[inline]
    fn meets(&self, stop: Stop, low: f32, top: f32) -> bool {
        match stop {
            Stop::House => top > self.floor,
            Stop::Step => false,
            Stop::Wall => top > self.under,
            Stop::Head => top > self.under && low < self.floor + HEAD,
        }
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
    added: u32,
}

impl City {
    /// Adds or replaces a cell. Its ground is bent within 64 m of neighbours already here so that borders meet;
    /// mesh the cell as returned by `cell()` afterwards, not the one passed in.
    pub fn add(&mut self, cell: Cell) {
        let cell = self.meet(cell);
        self.place(cell);
    }
    /// Bends the ground of a cell to its neighbours here, as `add` does. Its mesh can then be made before it is placed.
    pub fn meet(&self, mut cell: Cell) -> Cell {
        if let Some(before) = cell.grid.clone() {
            let after = self.blend(before.clone(), |s, p| if s.cell.grid.is_some() { s.cell.ground(p[0], p[1]) } else { f32::NAN });
            settle(&mut cell, &before, &after);
            cell.grid = Some(after);
        }
        let key = cell.key;
        for s in self.slots.iter().filter(|s| s.cell.key != key) {
            lift(&mut cell, &s.cell);
        }
        if let Some(mut water) = cell.area.water.take() {
            water.level = self.blend(water.level, |s, p| s.cell.area.water.as_ref().map_or(f32::NAN, |w| w.height(p[0], p[1])));
            water.sink(cell.grid.as_ref());
            cell.area.water = Some(water);
        }
        self.join_decks(&mut cell);
        cell
    }
    /// Takes in a cell that has met its neighbours, in place of the one with its key.
    pub fn place(&mut self, mut cell: Cell) {
        cell.roofs = Vec::new();
        self.remove(cell.key);
        self.added += 1;
        for s in &mut self.slots {
            if lift(&mut s.cell, &cell) {
                for w in s.walls.iter_mut().filter(|w| w.stop != Stop::House) {
                    let b = &s.cell.buildings[w.building as usize];
                    w.top = b.base + b.height;
                }
            }
        }
        self.slots.push(Slot::new(cell, self.added));
        self.stand();
    }
    /// Puts the props of the last cell on what is under them, now that its ground is settled.
    fn stand(&mut self) {
        let Some(last) = self.slots.last() else { return };
        let (cell, mut props) = (&last.cell, last.cell.props.clone());
        for p in &mut props {
            let ([x, y, paved], ground) = (p.pos, cell.ground(p.pos[0], p.pos[1]));
            p.pos[2] = if paved == 0.0 { ground } else { self.surface(x, y, ground + 0.3).unwrap_or(ground) };
        }
        if let Some(last) = self.slots.last_mut() {
            last.cell.props = props;
        }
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
    /// Each block with a number that is another one once it has been loaded again, and its box: west, south, east, north.
    pub fn blocks(&self) -> impl Iterator<Item = (CellKey, u32, [f32; 4])> {
        self.slots.iter().map(|s| (s.cell.key, s.number, s.cell.area.bounds))
    }

    /// Terrain height. None outside the loaded cells, 0 in a cell without terrain.
    #[inline]
    pub fn ground(&self, x: f32, y: f32) -> Option<f32> {
        self.slots.iter().find(|s| s.holds(x, y)).map(|s| s.cell.ground(x, y))
    }

    /// Height of the water's surface, or none on dry land. Bridges do not count: the water runs on under them.
    #[inline]
    pub fn water(&self, x: f32, y: f32) -> Option<f32> {
        self.slots.iter().find_map(|s| s.water(x, y))
    }
    /// True when someone with their feet at `z` is in the water here, not on a bridge over it or high above.
    pub fn in_water(&self, x: f32, y: f32, z: f32) -> bool {
        self.water(x, y).is_some_and(|w| z < w + FREEBOARD + OVER) && self.deck([x, y], z, 0.0, &mut 0).0 != Deck::On
    }
    /// Crossings with traffic signals. Two cells can both name one that lies near their border.
    pub fn crossings(&self) -> impl Iterator<Item = &Crossing> {
        self.cells().flat_map(|c| &c.crossings)
    }

    /// What a foot at height `z` stands on: terrain, road, pavement, water, or the deck of a bridge it can step on to.
    pub fn surface(&self, x: f32, y: f32, z: f32) -> Option<f32> {
        self.stood_upon(x, y, z, true)
    }
    /// The same for a tyre: it finds no deck that is for people on foot.
    pub fn under_wheels(&self, x: f32, y: f32, z: f32) -> Option<f32> {
        self.stood_upon(x, y, z, false)
    }
    fn stood_upon(&self, x: f32, y: f32, z: f32, on_foot: bool) -> Option<f32> {
        let ground = self.ground(x, y)?;
        let reach = 22.0;
        let mut best = ground;
        let (mut on_road, mut on_kerb) = (false, false);
        // Decks beside which the place lies, and those it only is near the end of.
        let (mut deck, mut end) = (f32::MIN, f32::MIN);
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
                        let to = if t > 0.0 && t < 1.0 { &mut deck } else { &mut end };
                        *to = to.max(top);
                    }
                } else if on {
                    on_road = true;
                } else {
                    on_kerb = true;
                }
                true
            });
        }
        // As drawn: what is for people on foot gives way to the other streets.
        let street = deck.max(end);
        for s in &self.slots {
            let reach = s.widest;
            s.path_bins.near([x - reach, y - reach], [x + reach, y + reach], |k| {
                let (r, i) = s.paths[k as usize];
                let path = &s.cell.paths[r as usize];
                let (a, b) = (path.points[i as usize], path.points[i as usize + 1]);
                let (q, t) = closest([x, y], [a[0], a[1]], [b[0], b[1]]);
                if dist2(q, [x, y]) > path.half_width * path.half_width {
                    return true;
                }
                if path.bridge && path.level > 0 {
                    let top = a[2] + (b[2] - a[2]) * t + ROAD_LIFT + KERB_HEIGHT;
                    // One a little higher than feet can step would only be in the way, where two flights part.
                    if on_foot && top <= z + STEP_UP && (top - street).abs() > 0.5 {
                        let to = if t > 0.0 && t < 1.0 { &mut deck } else { &mut end };
                        *to = to.max(top);
                    }
                } else if (street - ground).abs() > 0.5 {
                    on_kerb = true;
                }
                true
            });
        }
        if on_road {
            best = ground + ROAD_LIFT
        } else if on_kerb {
            best = ground + ROAD_LIFT + KERB_HEIGHT
        } else if let Some(water) = self.water(x, y) {
            best = water
        }
        // On a ramp the end of the next piece is higher, but its slope only starts there.
        if deck == f32::MIN || end > deck + 1.0 {
            deck = end;
        }
        Some(best.max(deck))
    }

    /// Height of the roof above a point inside a footprint, in the same z as everything else. What hangs so high that one
    /// walks through below, on a pavement too, does not count.
    pub fn inside_building(&self, x: f32, y: f32) -> Option<f32> {
        let mut top: Option<f32> = None;
        let mut feet = None;
        for s in &self.slots {
            for &k in s.body_bins.point([x, y]) {
                let b = &s.cell.buildings[k as usize];
                let roof = b.base + b.height;
                let mut over = || {
                    let feet = *feet.get_or_insert_with(|| self.ground(x, y).map(|g| g + ROAD_LIFT + KERB_HEIGHT));
                    feet.is_some_and(|z| b.base + b.from >= z + STEP + HEAD)
                };
                if top.is_none_or(|t| roof > t) && !(b.from > 0.0 && over()) && inside(&b.rings, x, y) {
                    top = Some(roof);
                }
            }
        }
        top
    }

    /// How high the feet of a circle now at `z` can rise before its head meets something that hangs above it. None where
    /// nothing does.
    pub fn headroom(&self, x: f32, y: f32, z: f32, radius: f32) -> Option<f32> {
        let (p, r, head) = ([x, y], radius.clamp(0.0, 20.0), z + STEP + HEAD);
        let mut lowest = f32::INFINITY;
        for s in self.slots.iter().filter(|s| s.hanging) {
            for b in s.body_bins.point(p).iter().map(|&k| &s.cell.buildings[k as usize]) {
                let low = b.base + b.from;
                if b.stop == Stop::Head && low >= head && low < lowest && inside(&b.rings, x, y) {
                    lowest = low;
                }
            }
            s.wall_bins.near([x - r, y - r], [x + r, y + r], |k| {
                let w = &s.walls[k as usize];
                if w.stop == Stop::Head && w.low >= head && w.low < lowest && dist2(p, closest(p, w.a, w.b).0) < r * r {
                    lowest = w.low;
                }
                true
            });
        }
        (lowest < f32::INFINITY).then_some(lowest - STEP - HEAD - ROOM)
    }
    /// Top of the highest thing over or under this point that hangs in the air and does not reach above `z`.
    pub fn hanging_top(&self, x: f32, y: f32, z: f32) -> Option<f32> {
        let slots = self.slots.iter().filter(|s| s.hanging);
        let here = slots.flat_map(|s| s.body_bins.point([x, y]).iter().map(|&k| &s.cell.buildings[k as usize]));
        let tops = here.filter(|b| b.from > 0.0 && b.base + b.height <= z && inside(&b.rings, x, y)).map(|b| b.base + b.height);
        tops.max_by(f32::total_cmp)
    }

    /// Nearest place where a circle with its feet at `z` is clear of every wall that rises more than 0.5 m above `z`,
    /// and of water: shores count as low walls, and so do the sides of a bridge over water for someone on it.
    pub fn push_out(&self, x: f32, y: f32, z: f32, radius: f32) -> [f32; 2] {
        self.push(x, y, z, radius, self.slots.iter().any(|s| s.cell.has_water()), z + STEP, &[])
    }
    /// The same for one of the circles of a car, `z` being the height of its middle and `under` the height at which its wheels carry it here.
    /// What is lower than a house stops the circle by that: a bus on a slope would have its front over a low wall before its middle has come
    /// down to it, and what is wholly below a bridge is not in the way of a car whose end reaches out over the edge. What it is `over`
    /// does not stop it either: it stands on that, or an end of it hangs down there, and it would be put aside by as much as it is over it.
    pub fn push_wheels(&self, x: f32, y: f32, z: f32, under: f32, radius: f32, over: &[u64]) -> [f32; 2] {
        self.push(x, y, z, radius, self.slots.iter().any(|s| s.cell.has_water()), under, over)
    }
    /// What a car is over, of all that is lower than a house: its middle is at `z`, and each of its circles is told as where it is, how
    /// high the wheels carry it there and its radius. That is what does not reach up to one of them, and what it was over `before` as long
    /// as one of them is above it, until its middle is as far below that roof as it has to be for a house to stop it, or however `deep` it
    /// is. Whoever has run into a wall is not over it.
    pub fn over(&self, z: f32, circles: &[[f32; 4]], before: &[u64], deep: bool) -> Vec<u64> {
        let (mut over, before) = (Vec::new(), Told::new(before));
        for s in self.slots.iter().filter(|s| s.low) {
            // One bit for each building: mostly every circle is over the same ones, and once found nothing more is asked about them.
            let mut found = vec![0u64; s.cell.buildings.len().div_ceil(64)];
            for &[x, y, under, r] in circles {
                let mut take = |k: u32, stop: Stop, [low, top]: [f32; 2], here: &dyn Fn(f32) -> bool| {
                    let (word, bit) = (k as usize / 64, 1 << (k % 64));
                    if found[word] & bit != 0 {
                        return;
                    }
                    // Under what hangs one is not over it.
                    let below = stop == Stop::Wall || stop == Stop::Head && low < z + STEP + HEAD;
                    let may = deep || top <= z + STEP;
                    // Whether it is here at all comes first: that is quicker told than what is in a long list.
                    if !below || !(may || top <= under) || !here(r) {
                        return;
                    }
                    // Who only touches it stands beside it. But once over it, it is so until nothing of it is above it: a wall never
                    // begins to stop a car that is in it.
                    if may && before.has(s.id(k)) || top <= under && here(r - 0.05) {
                        found[word] |= bit;
                    }
                };
                for &k in s.body_bins.point([x, y]) {
                    let b = &s.cell.buildings[k as usize];
                    take(k, b.stop, [b.base + b.from, b.base + b.height], &|_| inside(&b.rings, x, y));
                }
                s.wall_bins.near([x - r, y - r], [x + r, y + r], |k| {
                    let w = &s.walls[k as usize];
                    take(w.building, w.stop, [w.low, w.top], &|r| dist2([x, y], closest([x, y], w.a, w.b).0) < r * r);
                    true
                });
            }
            // The numbers of a block follow each other, and none of another lies between them.
            let at = over.partition_point(|&id| id < s.id(0));
            let words = (0..).zip(&found).filter(|w| *w.1 != 0);
            over.splice(at..at, words.flat_map(|(n, w)| (0..64).filter(move |bit| w >> bit & 1 != 0).map(move |bit| s.id(64 * n + bit))));
        }
        over
    }
    /// Highest roof here of what a car is `over`: its wheels stand on it, however far below it they come from.
    pub fn roof_of(&self, x: f32, y: f32, over: &[u64]) -> Option<f32> {
        if over.is_empty() {
            return None;
        }
        let (mut best, over) = (None, Told::new(over));
        for s in self.slots.iter().filter(|s| s.low) {
            for &k in s.body_bins.point([x, y]) {
                let b = &s.cell.buildings[k as usize];
                let top = b.base + b.height;
                if best.is_none_or(|best| top > best) && over.has(s.id(k)) && inside(&b.rings, x, y) {
                    best = Some(top);
                }
            }
        }
        best
    }
    /// The same for walls alone.
    pub fn push_walls(&self, x: f32, y: f32, z: f32, radius: f32) -> [f32; 2] {
        self.push(x, y, z, radius, false, z + STEP, &[])
    }
    /// Which way is out, for whoever goes only a little of it and asks again at the next step: as `push_wheels` for one of the circles of a
    /// car, whose `under` and `over` are the `wheels`, else as `push_walls`, or `push_out` if water counts. Where that would take long it
    /// is the best that was found by then, which may not be the nearest, or the place itself: otherwise all of the way would be looked for
    /// each time, and next to nothing of it gone. `left` is how much may still be looked at, and becomes less by what was.
    #[allow(clippy::too_many_arguments)]
    pub fn way_out(&self, x: f32, y: f32, z: f32, radius: f32, water: bool, wheels: Option<(f32, &[u64])>, left: &mut u32) -> [f32; 2] {
        let (under, over) = wheels.unwrap_or((z + STEP, &[]));
        let mut asked = Asked::at_most(u64::from(*left));
        let out = self.push_within(x, y, z, radius, water && self.slots.iter().any(|s| s.cell.has_water()), under, over, &mut asked);
        *left = asked.left as u32;
        out
    }
    /// Is there room for a circle where it is? The question is the one of `way_out`, but not which way it would have to go, and that is
    /// what takes long.
    pub fn has_room(&self, x: f32, y: f32, z: f32, radius: f32, water: bool, wheels: Option<(f32, &[u64])>) -> bool {
        let (under, over) = wheels.unwrap_or((z + STEP, &[]));
        if ![x, y, z, under, radius].iter().all(|v| v.is_finite()) {
            return true;
        }
        let damp = water && self.slots.iter().any(|s| s.cell.has_water());
        self.held([x, y], Who { floor: z + STEP, r: radius.clamp(0.01, 20.0), damp, under, over: &Told::new(over) }).is_none()
    }
    /// Would `push_out` move a circle by less than `most` metres? Only that far is looked, so it is as quick as `has_room`.
    pub fn room_near(&self, x: f32, y: f32, z: f32, radius: f32, most: f32) -> bool {
        if ![x, y, z, radius].iter().all(|v| v.is_finite()) {
            return true;
        }
        let (p, damp) = ([x, y], self.slots.iter().any(|s| s.cell.has_water()));
        let who = Who { floor: z + STEP, r: radius.clamp(0.01, 20.0), damp, under: z + STEP, over: &Told::new(&[]) };
        self.held(p, who).is_none_or(|(out, shore)| {
            let least = dist2(p, out).sqrt();
            least < most && (self.free(out, who) || self.squeeze(p, who, least, shore, most, &mut Asked::at_most(u64::MAX)).is_some())
        })
    }
    fn push(&self, x: f32, y: f32, z: f32, radius: f32, damp: bool, under: f32, over: &[u64]) -> [f32; 2] {
        self.push_within(x, y, z, radius, damp, under, over, &mut Asked::at_most(u64::MAX))
    }
    #[allow(clippy::too_many_arguments)]
    fn push_within(&self, x: f32, y: f32, z: f32, radius: f32, damp: bool, under: f32, over: &[u64], asked: &mut Asked) -> [f32; 2] {
        let p = [x, y];
        if !(x.is_finite() && y.is_finite() && z.is_finite() && under.is_finite() && radius.is_finite()) {
            return p;
        }
        let who = Who { floor: z + STEP, r: radius.clamp(0.01, 20.0), damp, under, over: &Told::new(over) };
        // One wall or one outer corner: the way straight out is the nearest.
        let Some((out, shore)) = self.held(p, who) else { return p };
        if self.free(out, who) {
            return out;
        }
        // No free place can be nearer than straight out of the nearest wall.
        let least = dist2(p, out).sqrt();
        if let Some(q) = self.squeeze(p, who, least, shore, f32::INFINITY, asked) {
            return q;
        }
        self.search(p, who, least, asked)
    }

    /// The way straight out of what a circle is in, and the way out of the water alone. None where there is room.
    fn held(&self, p: F2, who: Who) -> Option<(F2, Option<F2>)> {
        if self.free(p, who) {
            return None;
        }
        let shore = if who.damp { self.ashore(p, who) } else { None };
        let out = match (self.straight_out(p, who), shore) {
            // Both have to be left behind, so the longer way is the least there is.
            (Some(a), Some(b)) if dist2(p, a) > dist2(p, b) => a,
            (Some(_), Some(b)) => b,
            (a, b) => a.or(b)?,
        };
        Some((out, shore))
    }

    fn free(&self, p: F2, who: Who) -> bool {
        let Who { r, damp, .. } = who;
        let keep = (r - 1e-3).max(0.0);
        // Most places asked about in a row of buildings are inside one, and that is the quicker question.
        self.slots.iter().all(|s| s.solid_at(p, who).is_none())
            && self.slots.iter().all(|s| {
                s.wall_bins.near([p[0] - r, p[1] - r], [p[0] + r, p[1] + r], |k| {
                    let w = &s.walls[k as usize];
                    dist2(p, closest(p, w.a, w.b).0) >= keep * keep || !s.stops(w, who)
                })
            })
            && (!damp || self.dry(p, who, &mut 0))
    }

    /// The same answer as `free`, for whoever asks about many places. `asked` is for the same `who`, whose radius alone may change.
    fn room(&self, p: F2, who: Who, asked: &mut Asked) -> bool {
        let r = who.r;
        let keep = (r - 1e-3).max(0.0);
        // Asking about a place at all costs about as much as twenty walls.
        let mut looked = 20;
        let mut hit = |slot: usize, wall: bool, k: u32| {
            let s = &self.slots[slot];
            if wall {
                let w = &s.walls[k as usize];
                looked += 1;
                dist2(p, closest(p, w.a, w.b).0) < keep * keep
            } else {
                let rings = &s.cell.buildings[k as usize].rings;
                looked += rings.iter().map(Vec::len).sum::<usize>();
                inside(rings, p[0], p[1])
            }
        };
        if let Some(at) = asked.last.iter().position(|&(slot, wall, k)| hit(slot, wall, k)) {
            asked.last[..=at].rotate_right(1);
            asked.look(looked);
            return false;
        }
        for (slot, s) in self.slots.iter().enumerate() {
            for (wall, bins, lo, hi) in [(false, &s.body_bins, p, p), (true, &s.wall_bins, [p[0] - r, p[1] - r], [p[0] + r, p[1] + r])] {
                for bin in bins.numbers(lo, hi) {
                    let stops = |k: &u32| if wall { s.stops(&s.walls[*k as usize], who) } else { s.solid(*k, who) };
                    let mut new = 0;
                    let list = asked.list(slot, wall, bin, || {
                        new = bins.list(bin).len();
                        bins.list(bin).iter().copied().filter(stops).collect()
                    });
                    let found = list.iter().copied().find(|&k| hit(slot, wall, k));
                    asked.look(new);
                    if let Some(k) = found {
                        asked.last.truncate(Asked::LAST - 1);
                        asked.last.insert(0, (slot, wall, k));
                        asked.look(looked);
                        return false;
                    }
                }
            }
        }
        let water = |s: &Slot| s.cell.area.water.as_ref().filter(|_| s.holds(p[0], p[1])).map_or(0, |w| w.stretches(p[0], p[1]));
        let dry = !who.damp || {
            looked += self.slots.iter().map(water).sum::<usize>();
            self.dry(p, who, &mut looked)
        };
        asked.look(looked);
        dry
    }

    /// Clear of shores, and not about to step off a bridge into the water. `looked` grows by the stretches of shore and street gone through.
    fn dry(&self, p: F2, who: Who, looked: &mut usize) -> bool {
        let Who { floor, r, .. } = who;
        let keep = (r - 1e-3).max(0.0);
        let water = self.water(p[0], p[1]);
        let mut banks = 0;
        let mut near = || {
            !self.slots.iter().all(|s| {
                s.bank_bins.near([p[0] - r, p[1] - r], [p[0] + r, p[1] + r], |k| {
                    banks += 1;
                    let b = &s.banks[k as usize];
                    b.top <= floor || dist2(p, closest(p, b.a, b.b).0) >= keep * keep
                })
            })
        };
        let wet = water.is_some_and(|w| floor - STEP < w + FREEBOARD + OVER) || near();
        *looked += banks;
        if water.is_none() && !wet {
            return true;
        }
        match self.deck(p, floor - STEP, r, looked).0 {
            Deck::On => true,
            Deck::Edge => false,
            Deck::Off => !wet,
        }
    }

    /// Where a circle stands on the bridges it could be on, and the nearest place where one would hold it.
    fn deck(&self, p: F2, z: f32, r: f32, looked: &mut usize) -> (Deck, Option<F2>) {
        let reach = 22.0 + 2.0 * r;
        let mut found = Deck::Off;
        let mut best: Option<(f32, F2)> = None;
        let lists = self.slots.iter().flat_map(|s| [(&s.piece_bins, &s.pieces, &s.cell.roads), (&s.path_bins, &s.paths, &s.cell.paths)]);
        for (bins, pieces, roads) in lists {
            bins.near([p[0] - reach, p[1] - reach], [p[0] + reach, p[1] + reach], |k| {
                *looked += 1;
                let (road, i) = pieces[k as usize];
                let road = &roads[road as usize];
                if !(road.bridge && road.level > 0) {
                    return true;
                }
                let (a, b) = (road.points[i as usize], road.points[i as usize + 1]);
                let (q, t) = closest(p, [a[0], a[1]], [b[0], b[1]]);
                let top = a[2] + (b[2] - a[2]) * t + ROAD_LIFT;
                // From a kerb's height below to a jump above.
                if !(-0.8..2.0).contains(&(z - top)) {
                    return true;
                }
                let edge = road.half_width + if (1..=3).contains(&road.class) { PAVEMENT_WIDTH } else { 0.0 };
                let (hold, d) = ((edge - r).max(0.25 * edge), dist2(p, q).sqrt());
                if d <= hold + 1e-3 {
                    found = Deck::On;
                    return false;
                }
                if d < edge + r + 1.5 {
                    found = Deck::Edge;
                }
                if best.is_none_or(|b| d - hold < b.0) {
                    let k = (hold - SLACK) / d;
                    best = Some((d - hold, [q[0] + (p[0] - q[0]) * k, q[1] + (p[1] - q[1]) * k]));
                }
                true
            });
            if found == Deck::On {
                break;
            }
        }
        (found, best.map(|b| b.1))
    }

    /// Straight out of the water, or back from its edge. None for a place that is dry.
    fn ashore(&self, p: F2, who: Who) -> Option<F2> {
        if self.dry(p, who, &mut 0) {
            return None;
        }
        let Who { floor, r, .. } = who;
        let deck = self.deck(p, floor - STEP, r, &mut 0).1;
        let within = self.water(p[0], p[1]).is_some();
        let mut best: Option<(f32, F2, &Bank)> = None;
        let mut reach = r + 2.0;
        while best.is_none_or(|b| b.0 > reach * reach) && reach < 2000.0 {
            for s in &self.slots {
                s.bank_bins.near([p[0] - reach, p[1] - reach], [p[0] + reach, p[1] + reach], |k| {
                    let bank = &s.banks[k as usize];
                    let c = closest(p, bank.a, bank.b).0;
                    let d = dist2(p, c);
                    if bank.top > floor && best.is_none_or(|b| d < b.0) {
                        best = Some((d, c, bank));
                    }
                    true
                });
            }
            reach *= 3.0;
        }
        let bank = best.map(|(d2, c, bank)| {
            let d = d2.sqrt();
            let k = if within { -1.0 } else { 1.0 } / d;
            let out = if d > 1e-3 { [(p[0] - c[0]) * k, (p[1] - c[1]) * k] } else { outward(bank.a, bank.b) };
            [c[0] + out[0] * (r + SLACK), c[1] + out[1] * (r + SLACK)]
        });
        match (bank, deck) {
            (Some(a), Some(b)) => Some(if dist2(p, a) < dist2(p, b) { a } else { b }),
            (a, b) => a.or(b),
        }
    }

    fn straight_out<'a>(&'a self, p: F2, who: Who) -> Option<F2> {
        let r = who.r;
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
            if let Some(k) = s.solid_at(p, who) {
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
                    if s.stops(w, who) {
                        take(w);
                    }
                    true
                });
            }
        }
        // The bins also give walls further off, which are not what stops this circle.
        let (d2, c, w) = best.filter(|b| within || b.0 < r * r)?;
        let d = d2.sqrt();
        let out = if d > 1e-3 {
            let k = if within { -1.0 } else { 1.0 } / d;
            [(p[0] - c[0]) * k, (p[1] - c[1]) * k]
        } else {
            outward(w.a, w.b)
        };
        Some([c[0] + out[0] * (r + SLACK), c[1] + out[1] * (r + SLACK)])
    }

    /// Tries every place nearer than `most` where the circle rests against one or two of the walls close by, and keeps the nearest free one.
    fn squeeze(&self, p: F2, who: Who, least: f32, shore: Option<F2>, most: f32, asked: &mut Asked) -> Option<F2> {
        let Who { floor, r, damp, .. } = who;
        let reach = least + 2.0 * r + 2.0;
        let (enough, most) = ((least - 0.01).max(0.0).powi(2), most.min(reach).powi(2));
        const MOST: usize = 48;
        let mut found = [(f32::MAX, [0.0f32; 2], [0.0f32; 2], [0.0f32; 2]); MOST];
        let mut n = 0;
        for s in &self.slots {
            let mut take = |a: F2, b: F2, stops: bool| {
                // Without anything left no place is asked about, so the other walls need not be known.
                if !asked.look(1) || !stops {
                    return asked.left > 0;
                }
                let d = dist2(p, closest(p, a, b).0);
                if d > reach * reach || n == MOST && d >= found[n - 1].0 || found[..n].iter().any(|f| f.1 == a && f.2 == b) {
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
                found[at] = (d, a, b, outward(a, b));
                true
            };
            let (lo, hi) = ([p[0] - reach, p[1] - reach], [p[0] + reach, p[1] + reach]);
            s.wall_bins.near(lo, hi, |k| {
                let w = &s.walls[k as usize];
                take(w.a, w.b, s.stops(w, who))
            });
            if damp {
                // The dry side of a shore is on its right, as the outside of a wall is.
                s.bank_bins.near(lo, hi, |k| {
                    let b = &s.banks[k as usize];
                    take(b.a, b.b, b.top > floor)
                });
            }
        }
        let r = r + SLACK;
        let mut best: Option<(f32, F2)> = None;
        let mut offer = |q: F2| {
            let d = dist2(p, q);
            // Nearly parallel walls cross far away, where nothing that was looked at counts.
            if d >= enough && d <= most && best.is_none_or(|b| d < b.0) && asked.left > 0 && self.room(q, Who { r: r - SLACK, ..who }, asked) {
                best = Some((d, q));
            }
        };
        shore.into_iter().for_each(&mut offer);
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

    /// Widening rings, for starts deep inside a row of touching buildings. The place itself if it may not look any further.
    fn search(&self, p: F2, who: Who, least: f32, asked: &mut Asked) -> F2 {
        let (mut near, mut far) = (0.0, least.max(0.1));
        while far < 2000.0 {
            let n = ((far * 6.3 / 0.8) as usize).clamp(12, 240);
            for k in 0..n {
                if asked.left == 0 {
                    return p;
                }
                let (sin, cos) = (k as f32 / n as f32 * core::f32::consts::TAU).sin_cos();
                if !self.room([p[0] + cos * far, p[1] + sin * far], who, asked) {
                    continue;
                }
                let (mut lo, mut hi) = (near, far);
                for _ in 0..12 {
                    if asked.left == 0 {
                        break;
                    }
                    let mid = 0.5 * (lo + hi);
                    if self.room([p[0] + cos * mid, p[1] + sin * mid], who, asked) { hi = mid } else { lo = mid }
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
            if d[2] > 0.0 && s.hanging {
                s.body_bins.along(a, b, |list| {
                    for b in list.iter().map(|&k| &s.cell.buildings[k as usize]).filter(|b| b.from > 0.0) {
                        let t = (b.base + b.from - from[2]) / d[2];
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

    /// Bends the borders of a new grid to those of the cells already here. `known` gives what a cell has at a place on
    /// its border, not a number for nothing. An older cell with its key is no neighbour: it ends where the new one does.
    fn blend(&self, mut grid: Grid, known: impl Fn(&Slot, F2) -> f32) -> Grid {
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
                let there = self.slots.iter().filter(|s| s.holds(p[0] + out[0], p[1] + out[1])).map(|s| known(s, [p[0], p[1]])).find(|z| !z.is_nan());
                if let Some(z) = there {
                    *gap = z - p[2];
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
        let Cell { key, roads, paths, area, .. } = cell;
        let others = || self.cells().filter(|c| c.key != *key);
        join(roads, &mut area.ways, &area.origin, others().flat_map(|c| &c.roads));
        join(paths, &mut area.foot, &area.foot_origin, others().flat_map(|c| &c.paths));
    }
}

/// For the streets of a cell with their uncut ways; `others` are those of the cells it meets.
fn join<'a>(roads: &mut [Road], ways: &mut [Way], origin: &[(u32, f64)], others: impl Iterator<Item = &'a Road>) {
    // Where the others end that have an end in common with one of these bridges: a town of canals has hundreds of them.
    let raised = roads.iter().filter(|r| r.bridge && r.level > 0);
    let mut there: HashMap<i64, Option<f32>> = raised.flat_map(|r| [r.nodes.first(), r.nodes.last()]).flatten().map(|n| (*n, None)).collect();
    if there.is_empty() {
        return;
    }
    for o in others {
        for (node, p) in [(o.nodes.first(), o.points.first()), (o.nodes.last(), o.points.last())] {
            if let (Some(z), Some(p)) = (node.and_then(|n| there.get_mut(n)), p) {
                z.get_or_insert(p[2]);
            }
        }
    }
    for (r, road) in roads.iter().enumerate() {
        if !(road.bridge && road.level > 0) {
            continue;
        }
        let Some(&(way, from)) = origin.get(r) else { continue };
        for last in [false, true] {
            let at = if last { road.points.len() - 1 } else { 0 };
            let (node, z) = (road.nodes[at], road.points[at][2]);
            let Some(gap) = there.get(&node).copied().flatten().map(|t| t - z).filter(|g| g.abs() > 1e-4) else { continue };
            let length = |k: usize| road.points[..=k].windows(2).map(|w| ((w[1][0] - w[0][0]) as f64).hypot((w[1][1] - w[0][1]) as f64)).sum::<f64>();
            let s0 = from + length(at);
            let way = &mut ways[way as usize];
            for (z, s) in way.z.iter_mut().zip(&way.s) {
                *z += gap * fade((s - s0).abs() as f32);
            }
        }
    }
    for (road, &(way, from)) in roads.iter_mut().zip(origin) {
        if !(road.bridge && road.level > 0) {
            continue;
        }
        let way = &ways[way as usize];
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
    let moved = before.heights != after.heights;
    let points = across(cell.buildings.iter().filter(|b| b.stop != Stop::House).map(|b| &b.rings), &after.bounds);
    for parts in cell.buildings.chunk_by_mut(together) {
        let shifts = parts.iter().flat_map(|b| b.rings.iter().flatten()).map(|p| shift(p[0], p[1]));
        let up = shifts.fold(f32::MAX, f32::min);
        parts.iter_mut().for_each(|b| b.base += up);
        if moved {
            // The ground may have risen more than the building in places: what is a wall must stay one there.
            for b in parts.iter_mut().filter(|b| matches!(b.stop, Stop::Wall | Stop::Head)) {
                b.height = b.height.max(clear_of(ground_of(&b.rings, &after.bounds, points, |x, y| after.height(x, y)).1) - b.base);
            }
        }
    }
    for r in cell.roads.iter_mut().chain(&mut cell.paths) {
        for p in &mut r.points {
            p[2] += shift(p[0], p[1]);
        }
    }
    for w in cell.area.ways.iter_mut().chain(&mut cell.area.foot) {
        for (z, p) in w.z.iter_mut().zip(&w.points) {
            *z += shift(p[0] as f32, p[1] as f32);
        }
    }
}

/// What reaches over into another block may meet higher ground there than its own block knew of. It is raised to stay a wall there too, for
/// one would walk on to it and be inside of it where the ground falls away. Has anything been raised?
fn lift(cell: &mut Cell, beside: &Cell) -> bool {
    let [w, s, e, n] = beside.area.bounds;
    let ground = |x: f32, y: f32| if x >= w && x <= e && y >= s && y <= n { beside.ground(x, y) } else { f32::NAN };
    let over = |b: &Building| {
        let (from, to) = extent(&b.rings[0]);
        matches!(b.stop, Stop::Wall | Stop::Head) && from[0] < e && to[0] > w && from[1] < n && to[1] > s
    };
    let most = across(cell.buildings.iter().filter(|b| over(b)).map(|b| &b.rings), &beside.area.bounds);
    let mut any = false;
    for b in cell.buildings.iter_mut().filter(|b| over(b)) {
        let top = clear_of(ground_of(&b.rings, &beside.area.bounds, most, ground).1) - b.base;
        if top > b.height {
            (b.height, any) = (top, true);
        }
    }
    any
}

/// To the right of the way from a to b: out of a building, or away from water.
fn outward(a: F2, b: F2) -> F2 {
    let d = [b[0] - a[0], b[1] - a[1]];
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Frame, parse_cell};
    use serde_json::{Value, json};

    /// Whoever looks for room among many things asks `room`, and is then where `free` was never asked about. Both have to say the same, on foot
    /// and on wheels, in the air over water, at the border of two blocks, close to a wall and exactly as far from it as they are wide.
    #[test]
    fn there_is_room_where_it_is_free() {
        let (key, mut seed) = (CellKey::at(40.0, -100.0), 11u32);
        let c = key.centre();
        let mut frame = Frame::new(c[0], c[1]);
        let edge = frame.to_local(key.bounds()[2], c[0])[0];
        let mut dice = move || {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (seed >> 8) as f32 / (1 << 24) as f32
        };
        let ring = |[w, s, e, n]: [f64; 4]| [[w, s], [e, s], [e, n], [w, n], [w, s]].iter().map(|p| json!(frame.to_geo(*p))).collect::<Value>();
        let mut block = |x: f64| {
            let mut small = |k: usize, most: f64| {
                let [u, v, w, h] = [36.0, 36.0, most, most].map(|side| dice() as f64 * side);
                (json!([ring([x + u, v, x + u + w + 0.3, v + h + 0.3])]), if k % 3 == 0 { 1.0 + 4.0 * dice() as f64 } else { 0.0 }, 2.0 + 5.0 * dice() as f64)
            };
            let parts: Value = (0..70).map(|k| small(k, 4.0)).map(|(rings, from, to)| json!({"rings": rings, "fromM": from, "heightM": from + to})).collect();
            let whole = json!({"id": "osm:way:1", "rings": [ring([x, 0.0, x + 40.0, 40.0])], "heightM": 9.0, "heightSource": "published", "parts": parts, "partsCover": true});
            let houses = (2..12).map(|k| small(k, 6.0)).zip(2..);
            let houses = houses.map(|((rings, from, to), id)| json!({"id": format!("osm:way:{id}"), "rings": rings, "heightM": from + to + 1.0, "heightSource": "published", "fromM": from}));
            let water = json!([{"id": "osm:way:99", "kind": "water", "rings": [ring([x + 8.0, 12.0, x + 32.0, 28.0])]}]);
            let buildings: Value = std::iter::once(whole).chain(houses).collect();
            json!({"data": {"schema": "arxiviq.scene/3", "complete": true, "roads": [], "areas": water, "buildings": buildings}}).to_string()
        };
        let (west, east) = (block(edge - 41.0), block(edge + 1.0));
        let mut city = City::default();
        for (text, cx) in [(west, key.cx), (east, key.cx + 1)] {
            city.add(parse_cell(&mut frame, CellKey { cx, ..key }, text.as_bytes(), None).unwrap());
        }
        assert!(
            city.cells().all(|c| c.has_water()
                && c.buildings.iter().filter(|b| b.stop != Stop::House).count() > 60
                && c.buildings.iter().any(|b| b.stop == Stop::House))
        );
        // Places with room and without, places that only the water makes wet, and those over water that are asked about in the air.
        let mut n = [0; 4];
        for k in 0..900 {
            let p = [edge as f32 + 84.0 * dice() - 42.0, 40.0 * dice()];
            let (z, r) = (5.0 * dice() - 0.5, [0.05, 0.35, 0.92, 1.2, 3.0][k % 5]);
            let over = if k % 2 == 0 { city.over(z, &[[p[0], p[1], z, r]], &[], k % 4 == 0) } else { Vec::new() };
            let (under, damp) = (z + if k % 2 == 0 { dice() } else { STEP }, k % 3 != 0);
            let (over, mut asked) = (Told::new(&over), Asked::at_most(u64::MAX));
            for i in 0..90 {
                let slot = &city.slots[i % 2];
                let w = &slot.walls[(dice() * slot.walls.len() as f32) as usize];
                let (t, out) = (dice(), outward(w.a, w.b));
                let wide = [3.0, 80.0][usize::from(i % 9 == 0)];
                let q = match i % 3 {
                    0 => [w.a[0] + (w.b[0] - w.a[0]) * t + out[0] * r, w.a[1] + (w.b[1] - w.a[1]) * t + out[1] * r],
                    _ => [p[0] + wide * (dice() - 0.5), p[1] + wide * (dice() - 0.5)],
                };
                let who = Who { floor: z + STEP, r: if i % 4 == 0 { r - SLACK } else { r }, damp, under, over: &over };
                let free = city.free(q, who);
                assert_eq!(city.room(q, who, &mut asked), free, "{q:?} at {z} m, {r} m wide, water {damp}, over {:?}, question {i} of round {k}", over.list);
                n[usize::from(free)] += 1;
                n[2] += usize::from(damp && !free && city.free(q, Who { damp: false, ..who }));
                n[3] += usize::from(!damp && free && !city.free(q, Who { damp: true, ..who }));
            }
        }
        assert!(n.iter().all(|&n| n > 1000), "{n:?}");
    }

    /// What a limit is worth hangs on this: all that is looked at has to be counted, or a pile of just that is without a limit.
    #[test]
    fn all_that_is_looked_at_is_counted() {
        let key = CellKey::at(40.0, -100.0);
        let c = key.centre();
        let mut frame = Frame::new(c[0], c[1]);
        // Two wings, and the yard between them lies in the same square of the search as all six walls.
        let ring = [[2.0, 2.0], [10.0, 2.0], [10.0, 4.0], [4.0, 4.0], [4.0, 10.0], [2.0, 10.0], [2.0, 2.0]];
        let ring: Value = ring.iter().map(|p| json!(frame.to_geo(*p))).collect();
        let house = json!([{"id": "osm:way:1", "rings": [ring], "heightM": 9.0, "heightSource": "published"}]);
        let text = json!({"data": {"schema": "arxiviq.scene/3", "complete": true, "roads": [], "buildings": house}}).to_string();
        let mut city = City::default();
        city.add(parse_cell(&mut frame, key, text.as_bytes(), None).unwrap());
        let over = Told::new(&[]);
        let who = Who { floor: STEP, r: 0.35, damp: false, under: STEP, over: &over };
        let mut asked = Asked::at_most(1000);
        let mut cost = |p: F2| {
            let was = asked.left;
            (city.room(p, who, &mut asked), was - asked.left)
        };
        // In the yard: the place, six walls and six corners, and the first time the lists of one house and its walls are gone through as well.
        assert_eq!([cost([7.0, 7.0]), cost([7.0, 7.0])], [(true, 20 + 6 + 6 + 7), (true, 20 + 6 + 6)]);
        // Too close to a wall, and inside: what was in the way last is asked first.
        assert!(!cost([7.0, 4.2]).0);
        assert_eq!(cost([7.1, 4.2]), (false, 20 + 1));
        assert!(!cost([3.0, 6.0]).0);
        assert_eq!(cost([3.0, 6.1]), (false, 20 + 6));
        // Whoever looks for the walls around, and may look at no more than those, asks about no place any more.
        let found = |most| city.squeeze([7.0, 4.2], who, 0.15, None, f32::INFINITY, &mut Asked::at_most(most)).is_some();
        assert_eq!([found(6), found(7)], [false, true]);
    }

    /// In a pile of parts or of ponds a square of 12 m holds hundreds of them. Whoever asks about a place in the middle, where just they have
    /// room, goes through those that are close.
    #[test]
    fn in_a_pile_only_what_is_close_is_looked_through() {
        let key = CellKey::at(40.0, -100.0);
        let c = key.centre();
        let mut frame = Frame::new(c[0], c[1]);
        let geo =
            |b: [f64; 4]| [[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]], [b[0], b[1]]].iter().map(|p| json!(frame.to_geo(*p))).collect::<Value>();
        let many = |n: usize, gap: f64, size: f64| {
            let low = (0..n * n).map(|k| [(k % n) as f64 * gap, (k / n) as f64 * gap]).filter(|p| p.iter().any(|v| (v + 0.5 * size - 4.4).abs() > 0.8));
            low.map(|[x, y]| geo([x, y, x + size, y + size])).collect::<Vec<_>>()
        };
        let pins: Vec<_> = many(31, 0.38, 0.24).iter().map(|r| json!({"rings": [r], "heightM": 9.0})).collect();
        let ponds: Vec<_> =
            many(14, 0.85, 0.6).iter().enumerate().map(|(k, r)| json!({"id": format!("osm:way:{}", k + 9), "kind": "water", "rings": [r]})).collect();
        let house = json!([{"id": "osm:way:1", "rings": [geo([-1.0, -1.0, 13.0, 13.0])], "heightM": 9.0, "heightSource": "published", "partsCover": true, "parts": pins}]);
        let over = Told::new(&[]);
        for (what, areas, buildings, most) in [("parts", json!([]), house, 2500), ("ponds", json!(ponds), json!([]), 900)] {
            let text = json!({"data": {"schema": "arxiviq.scene/3", "complete": true, "roads": [], "areas": areas, "buildings": buildings}}).to_string();
            let mut city = City::default();
            city.add(parse_cell(&mut frame, key, text.as_bytes(), None).unwrap());
            let mut asked = Asked::at_most(1_000_000);
            let room = city.room([4.4, 4.4], Who { floor: STEP, r: 0.35, damp: true, under: STEP, over: &over }, &mut asked);
            let cost = 1_000_000 - asked.left;
            assert!(room && cost < most, "{what}: {cost} looked at, room {room}");
        }
    }

    /// The same for whoever may not stand in water.
    #[test]
    fn shores_and_streets_that_are_looked_at_are_counted() {
        let key = CellKey::at(40.0, -100.0);
        let c = key.centre();
        let mut frame = Frame::new(c[0], c[1]);
        let line = |points: &[[f64; 2]]| points.iter().map(|p| json!(frame.to_geo(*p))).collect::<Value>();
        let pond = json!([{"id": "osm:way:1", "kind": "water", "rings": [line(&[[3.0, 3.0], [9.0, 3.0], [9.0, 9.0], [3.0, 9.0], [3.0, 3.0]])]}]);
        let street = json!([{"id": "osm:way:2", "nodeIds": [1, 2, 3], "coordinates": line(&[[-30.0, 20.0], [0.0, 20.0], [30.0, 20.0]]), "highway": "residential", "oneway": "both", "bridge": false, "level": 0, "widthM": 8.0}]);
        let text = json!({"data": {"schema": "arxiviq.scene/3", "complete": true, "roads": street, "areas": pond, "buildings": []}}).to_string();
        let mut city = City::default();
        city.add(parse_cell(&mut frame, key, text.as_bytes(), None).unwrap());
        let over = Told::new(&[]);
        let who = Who { floor: STEP, r: 0.35, damp: true, under: STEP, over: &over };
        let mut asked = Asked::at_most(100_000);
        let mut cost = |p: F2, damp: bool| {
            let was = asked.left;
            (city.room(p, Who { damp, ..who }, &mut asked), was - asked.left)
        };
        // The shore comes in nine stretches, and the street in four. On the bank: two stretches in this square of the water, which is not here.
        assert_eq!(cost([1.0, 6.0], true), (true, 20 + 2));
        // Too close to the shore: six stretches to where one is too close, and whether a bridge would hold them. In the water nobody asks how far
        // the shore is.
        assert_eq!(cost([2.8, 6.0], true), (false, 20 + 2 + 6 + 4));
        assert_eq!(cost([6.0, 6.0], true), (false, 20 + 5 + 4));
        // Far from it, and for whoever may stand there, only the place counts.
        assert_eq!([cost([100.0, 100.0], true), cost([2.8, 6.0], false), cost([6.0, 6.0], false)], [(true, 20); 3]);
    }
}
