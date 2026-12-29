#![allow(dead_code)]
//! Hand-built towns, and a watcher that measures what traffic does in them.

use std::collections::BTreeMap;
use uni_city::{Building, Cell, CellKey, City, Frame, Road, Stop};
use uni_life::math::*;
use uni_life::{Life, TICK, car_size};

pub const AT: [f64; 2] = [30.2672, -97.7431];

pub fn frame() -> (Frame, CellKey) {
    let key = CellKey::at(AT[0], AT[1]);
    let [lat, lon] = key.centre();
    (Frame::new(lat, lon), key)
}

pub fn road(points: &[(i64, f32, f32)], class: u8, half: f32, oneway: i8) -> Road {
    Road {
        points: points.iter().map(|p| [p.1, p.2, 0.0]).collect(),
        nodes: points.iter().map(|p| p.0).collect(),
        half_width: half,
        width_known: true,
        class,
        oneway,
        bridge: false,
        tunnel: false,
        level: 0,
    }
}

pub fn house(id: u64, w: f32, s: f32, e: f32, n: f32) -> Building {
    Building {
        id,
        rings: vec![vec![[w, s], [e, s], [e, n], [w, n]]],
        base: 0.0,
        height: 12.0,
        from: 0.0,
        part: false,
        stop: Stop::House,
        whole: 12.0,
        height_known: true,
        seed: id as u32,
    }
}

/// Five by five streets 105 m apart: two-way and one-way, wide and narrow, a diagonal, a dead end
/// and a winding lane, with buildings filling the blocks.
pub fn town() -> City {
    let (frame, key) = frame();
    let mut cell = Cell::empty(&frame, key);
    let at = |i: i64| (i as f32 - 2.0) * 105.0;
    let id = |i: i64, k: i64| 100 + i * 10 + k;
    for i in 0..5i64 {
        let (class, half, oneway) = [(3, 3.6, 0), (2, 5.0, 1), (1, 6.0, 0), (2, 5.0, -1), (3, 3.6, 0)][i as usize];
        cell.roads.push(road(&(0..5).map(|k| (id(i, k), at(i), at(k))).collect::<Vec<_>>(), class, half, oneway));
        let (class, half, oneway) = [(3, 5.0, 0), (3, 3.6, 0), (1, 6.0, 0), (3, 3.6, 1), (2, 4.2, 0)][i as usize];
        cell.roads.push(road(&(0..5).map(|k| (id(k, i), at(k), at(i))).collect::<Vec<_>>(), class, half, oneway));
    }
    cell.roads.push(road(&[(id(4, 4), at(4), at(4)), (900, 260.0, 262.0), (901, 330.0, 300.0)], 3, 3.6, 0));
    cell.roads.push(road(&[(id(0, 1), at(0), at(1)), (910, -260.0, -95.0), (911, -300.0, -60.0), (912, -290.0, 20.0), (id(0, 3), at(0), at(3))], 3, 3.6, 0));
    cell.roads.push(road(&[(id(0, 0), at(0), at(0)), (920, -290.0, -300.0), (921, -120.0, -330.0), (id(2, 0), at(2), at(0))], 2, 4.2, 0));
    for i in 0..4 {
        for k in 0..4 {
            let (x, y) = (at(i) + 11.0, at(k) + 11.0);
            cell.buildings.push(house((i * 4 + k + 1) as u64, x, y, x + 83.0, y + 83.0));
        }
    }
    let mut city = City::default();
    city.add(cell);
    city
}

fn austin_cell(frame: &mut Frame, key: CellKey) -> Cell {
    let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/../../tests-data/austin/");
    let read = |name: &str| std::fs::read(format!("{folder}{name}")).expect("saved Austin reply");
    uni_city::parse_cell(frame, key, &read("scene.json"), Some(&read("terrain.json"))).expect("Austin cell")
}

pub fn austin() -> City {
    let mut frame = Frame::new(AT[0], AT[1]);
    let mut city = City::default();
    city.add(austin_cell(&mut frame, CellKey::at(AT[0], AT[1])));
    city
}

/// The cell of the drop point, then its neighbours, each with the part of the reply that lies in it.
pub fn austin_cells() -> Vec<Cell> {
    let mut frame = Frame::new(AT[0], AT[1]);
    let key = CellKey::at(AT[0], AT[1]);
    let mut out = vec![austin_cell(&mut frame, key)];
    for (dx, dy) in [(1, 0), (0, 1), (-1, 0), (0, -1), (1, 1), (-1, -1), (1, -1), (-1, 1)] {
        let cell = austin_cell(&mut frame, CellKey { cx: key.cx + dx, cy: key.cy + dy });
        if cell.roads.len() > 5 {
            out.push(cell);
        }
    }
    out
}

/// Distance to the nearest road line, how far off every carriageway that is, and how far right of it a car heading `h` is, when that road
/// runs the car's way and both ways are allowed.
pub fn beside(city: &City, p: P2, h: f32) -> (f32, f32, Option<f32>) {
    let mut best = (f32::MAX, f32::MAX, None);
    for r in city.cells().flat_map(|c| &c.roads) {
        for w in r.points.windows(2) {
            let (a, d) = (flat(w[0]), sub(flat(w[1]), flat(w[0])));
            let t = (dot(sub(p, a), d) / dot(d, d).max(1e-6)).clamp(0.0, 1.0);
            let off = sub(p, add(a, mul(d, t)));
            best.1 = best.1.min(len(off) - r.half_width);
            if len(off) < best.0 {
                let along = dot(unit(d), facing(h));
                let side = (r.oneway == 0 && along.abs() > 0.97).then(|| dot(off, right(unit(d))) * along.signum());
                (best.0, best.2) = (len(off), side);
            }
        }
    }
    best
}

#[derive(Debug, Default)]
pub struct Seen {
    pub ticks: usize,
    /// Deepest that two cars, or a car and a person, ran into each other.
    pub overlap: f32,
    pub worst: String,
    pub hit: f32,
    pub struck: String,
    pub standing: f32,
    /// Furthest a car on a lane was from the middle of the nearest road, and any car from tarmac.
    pub off_road: f32,
    pub outside: f32,
    /// Least distance to the right of the centre line on two-way streets.
    pub right: f32,
    pub driven: f32,
    pub walked: f32,
    /// Most a car moved in a tick beyond its speed, and most it turned per metre.
    pub jump: f32,
    pub swing: f32,
    pub nearest_birth: f32,
    pub births: usize,
    pub deaths: usize,
    pub in_wall: usize,
    pub crossings: usize,
    pub buses: usize,
    pub fewest: usize,
    cars: BTreeMap<u32, (P2, f32, f32)>,
    folk: BTreeMap<u32, (P2, bool)>,
}

impl Seen {
    pub fn new() -> Self {
        Seen { right: f32::MAX, nearest_birth: f32::MAX, fewest: usize::MAX, ..Default::default() }
    }
    /// Looks at one tick. `places` also checks against the map, which is slow.
    pub fn look(&mut self, life: &Life, city: &City, player: P3, places: bool) {
        self.ticks += 1;
        let cars: Vec<_> = life.drivers().collect();
        self.fewest = self.fewest.min(cars.len());
        let mut boxes: Vec<(P2, f32, f32, f32)> = cars
            .iter()
            .map(|c| {
                let [l, w] = car_size(c.kind).unwrap();
                (flat(c.pos), c.heading, l * 0.5, w * 0.5)
            })
            .collect();
        // Heights, so that one on a bridge does not count as running into one beneath it.
        let mut high: Vec<f32> = cars.iter().map(|c| c.pos[2]).collect();
        for m in life.movers().iter().filter(|m| m.kind < 10.0 && m.phase == 0.0) {
            high.push(m.pos[2]);
            let [l, w] = car_size(m.kind as u8).unwrap();
            boxes.push((flat(m.pos), m.heading, l * 0.5, w * 0.5));
        }
        for i in 0..cars.len() {
            for k in i + 1..boxes.len() {
                if (high[i] - high[k]).abs() < 2.0 && dist(boxes[i].0, boxes[k].0) < boxes[i].2 + boxes[k].2 + 1.0 {
                    let o = overlap(boxes[i], boxes[k]);
                    if o > self.overlap {
                        self.overlap = o;
                        self.worst = format!(
                            "tick {} kinds {} {:?} at {:?} heading {:.2} speed {:.1} and {:?} heading {:.2} speed {:?}",
                            self.ticks,
                            cars[i].kind,
                            cars.get(k).map(|c| c.kind),
                            boxes[i].0,
                            boxes[i].1,
                            cars[i].speed,
                            boxes[k].0,
                            boxes[k].1,
                            cars.get(k).map(|c| c.speed)
                        );
                    }
                }
            }
        }
        let mut now = BTreeMap::new();
        for c in &cars {
            self.buses = self.buses.max(cars.iter().filter(|c| c.kind == 3).count());
            self.standing = self.standing.max(c.still);
            self.driven += c.speed * TICK;
            let p = flat(c.pos);
            if let Some((q, h, _)) = self.cars.get(&c.id) {
                let j = dist(p, *q) - c.speed * TICK;
                if j > 0.02 && j > self.jump {
                    println!("jump {j} at {p:?} from {q:?} h {} v {} kind {}", c.heading, c.speed, c.kind);
                }
                self.jump = self.jump.max(j);
                self.swing = self.swing.max(turn(*h, c.heading).abs() / (c.speed * TICK).max(0.02));
            } else if self.ticks > 1 {
                self.births += 1;
                self.birth(city, c.pos, player);
            }
            if places {
                let (off, outside, side) = beside(city, p, c.heading);
                self.outside = self.outside.max(outside);
                if c.on_lane {
                    self.off_road = self.off_road.max(off);
                }
                if let Some(s) = side.filter(|_| c.on_lane) {
                    self.right = self.right.min(s);
                }
            }
            now.insert(c.id, (p, c.heading, c.speed));
        }
        for (id, (p, h, _)) in std::mem::take(&mut self.cars) {
            if !now.contains_key(&id) {
                self.deaths += 1;
                // Whoever drove in a block that is gone went with its ground and houses. The page only drops one far away.
                if beside(city, p, h).1 < 7.0 {
                    self.birth(city, [p[0], p[1], player[2]], player);
                }
            }
        }
        self.cars = now;
        let mut folk = BTreeMap::new();
        for w in life.walkers() {
            let p = flat(w.pos);
            self.walked += len(w.velocity) * TICK;
            for (i, b) in boxes.iter().enumerate().take(cars.len()) {
                if cars[i].speed > 0.5 && (cars[i].pos[2] - w.pos[2]).abs() < 2.0 {
                    let o = overlap(*b, (p, 0.0, 0.2, 0.2));
                    if o > self.hit {
                        self.hit = o;
                        self.struck = format!("tick {} by {:?}: {w:?}", self.ticks, cars[i]);
                    }
                }
            }
            if places && city.inside_building(p[0], p[1]).is_some() {
                self.in_wall += 1;
            }
            match self.folk.get(&w.id) {
                Some(q) => self.crossings += usize::from(w.crossing && !q.1),
                None if self.ticks > 1 => self.birth(city, w.pos, player),
                None => {}
            }
            folk.insert(w.id, (p, w.crossing));
        }
        for (id, q) in std::mem::take(&mut self.folk) {
            if !folk.contains_key(&id) {
                self.birth(city, [q.0[0], q.0[1], player[2]], player);
            }
        }
        self.folk = folk;
    }
    /// Something came or went here: how near, when in plain sight.
    fn birth(&mut self, city: &City, p: P3, player: P3) {
        let eye = [player[0], player[1], player[2] + 1.7];
        if city.ray(eye, [p[0], p[1], p[2] + 1.4]) >= 0.99 {
            self.nearest_birth = self.nearest_birth.min(dist(flat(p), flat(player)));
        }
    }
}
