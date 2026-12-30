//! A place without streets for cars, through the whole chain: one lands in an alley, looks along it, and is not alone.
#[path = "../../uni-city/tests/scene3/mod.rs"]
mod scene3;
use scene3::Land;
use std::collections::{BTreeMap, BTreeSet};
use uni_city::{Cell, CellKey, City, Frame, parse_cell};
use uni_drop::{Drop, button};

const NOON: f64 = 1_798_048_800.0;

fn drop_at(l: &Land, x: f64, y: f64) -> Drop {
    let [lon, lat] = l.frame.to_geo([x, y]);
    let mut d = Drop::open(lat, lon, f64::NAN, NOON).expect("a place");
    d.cell_add(l.key, &l.scene(l.key), None).expect("a cell");
    d
}
/// The same with the ground told as level, and settled.
fn drop_from(l: &Land, [x, y]: [f64; 2]) -> Drop {
    let [lon, lat] = l.frame.to_geo([x, y]);
    let mut d = Drop::open(lat, lon, 0.0, NOON).expect("a place");
    d.cell_add(l.key, &l.scene(l.key), None).expect("a cell");
    for _ in 0..360 { d.step(1.0 / 60.0, 0, 0.0, 0.0, 0.0, 0.0, 0.0); }
    d
}
/// Alleys 60 m apart both ways, 4 m wide, with a canal across all of them and a bridge over it in every other one.
fn islands() -> Land {
    let mut l = Land::empty(45.4339, 12.3379);
    let at = |i: i64| (i - 4) as f64 * 60.0;
    l.areas.push(("water", vec![vec![[-400.0, 24.0], [400.0, 24.0], [400.0, 36.0], [-400.0, 36.0]]]));
    for i in 0..9i64 {
        let x = at(i);
        for (n, side) in [(0, 0..5), (1, 5..9)] {
            let line: Vec<_> = side.map(|k| (100 + i * 10 + k, x, at(k))).collect();
            let bank = |y: f64| (1000 + i * 10 + n, x, y);
            let line: Vec<_> = if n == 0 { line.into_iter().chain([bank(20.0)]).collect() } else { [bank(40.0)].into_iter().chain(line).collect() };
            l.on_foot("pedestrian", false, &line).width = Some(4.0);
        }
        l.on_foot("pedestrian", false, &(0..9).map(|k| (100 + k * 10 + i, at(k), at(i))).collect::<Vec<_>>()).width = Some(4.0);
        if i % 2 == 0 { l.on_foot("steps", true, &[(1000 + i * 10, x, 20.0), (1001 + i * 10, x, 40.0)]).width = Some(3.0); }
    }
    l
}

#[test]
fn lands_in_an_alley_where_there_are_no_other_streets() {
    let l = islands();
    let mut d = drop_at(&l, 17.0, -30.0);
    for _ in 0..360 { d.step(1.0 / 60.0, 0, 0.0, 0.0, 0.0, 0.0, 0.0); }
    let p = d.player().pos;
    assert!(d.placed() && p[0].hypot(p[1]) < 40.0, "{p:?}");
    let floor = d.city().ground(p[0], p[1]).expect("loaded");
    assert!((p[2] - floor - 0.2).abs() < 0.02, "not on a foot street: {p:?} over {floor}");
    // Along it, which here is north, east, south or west.
    let quarter = d.player().heading.rem_euclid(std::f32::consts::FRAC_PI_2);
    assert!(quarter.min(std::f32::consts::FRAC_PI_2 - quarter) < 0.02, "{}", d.player().heading);
    for _ in 0..60 * 20 { d.step(1.0 / 60.0, 0, 0.0, 0.0, 0.0, 0.0, 0.0); }
    let (people, cars): (Vec<_>, Vec<_>) = d.movers().iter().copied().partition(|m| m.kind == 10.0);
    assert!(people.len() >= 40 && cars.is_empty(), "{} people and {} cars", people.len(), cars.len());
}

/// Whoever asks for a place on a bridge lands beside it, not on it: the deck may be high up, or not there yet.
#[test]
fn lands_on_the_other_side_of_the_street_where_a_house_stands_on_this_one() {
    for (houses, side) in [(vec![], 1.0f32), (vec![vec![[-60.0, 2.0], [60.0, 2.0], [60.0, 20.0], [-60.0, 20.0]]], -1.0)] {
        let mut l = Land::empty(45.4339, 12.3379);
        l.street("residential", false, &[(1, -300.0, 0.0), (2, 0.0, 0.0), (3, 300.0, 0.0)]);
        l.houses = houses;
        let mut d = drop_from(&l, [0.0, 8.0]);
        d.step(1.0 / 60.0, 0, 0.0, 0.0, 0.0, 0.0, 0.0);
        // The street runs 8 m south of where one asked to be.
        let off = (d.player().pos[1] + 8.0) * side;
        assert!(d.placed() && (2.5..6.0).contains(&off), "{off} m from the middle of the street");
    }
}

#[test]
fn does_not_land_on_a_foot_bridge() {
    let mut d = drop_at(&islands(), 0.0, 30.0);
    for _ in 0..360 { d.step(1.0 / 60.0, 0, 0.0, 0.0, 0.0, 0.0, 0.0); }
    let p = d.player().pos;
    // The place asked for is the middle of the engine's world, 10 m from the nearer bank.
    assert!(d.placed() && (9.0..40.0).contains(&p[0].hypot(p[1])), "{p:?}");
}

/// Wheels find no foot bridge, not even one that begins at the kerb as gently as a street: feet go up it, a car stays below.
#[test]
fn a_car_does_not_drive_up_a_foot_bridge() {
    let mut l = Land::empty(30.2672, -97.7431);
    l.street("residential", false, &[(1, 0.0, -300.0), (2, 0.0, 0.0), (3, 0.0, 300.0)]).width = Some(8.0);
    l.on_foot("footway", true, &[(10, 14.0, 0.0), (11, 134.0, 0.0)]).width = Some(20.0);
    let [lon, lat] = l.frame.to_geo([0.0, 0.0]);
    let mut d = Drop::open(lat, lon, 0.0, NOON).expect("a place");
    d.cell_add(l.key, &l.scene(l.key), None).expect("a cell");
    let turn_to = |d: &Drop, to: [f32; 2]| {
        let p = d.player().pos;
        let heading = d.player().car.map_or(d.player().heading, |c| c.heading);
        ((to[0] - p[0]).atan2(to[1] - p[1]) - heading + std::f32::consts::PI).rem_euclid(std::f32::consts::TAU) - std::f32::consts::PI
    };
    for _ in 0..360 { d.step(1.0 / 60.0, 0, 0.0, 0.0, 0.0, 0.0, 0.0); }
    for k in 0..60 * 90 {
        if d.player().car.is_some() { break; }
        let p = d.player().pos;
        let far = |m: &[f32; 3]| (m[0] - p[0]).hypot(m[1] - p[1]);
        let Some(m) = d.movers().iter().filter(|m| m.kind < 10.0).map(|m| m.pos).min_by(|a, b| far(a).total_cmp(&far(b))) else { d.step(1.0 / 60.0, 0, 0.0, 0.0, 0.0, 0.0, 0.0); continue };
        let turn = turn_to(&d, [m[0], m[1]]).clamp(-0.2, 0.2);
        d.step(1.0 / 60.0, button::RUN | if k % 20 == 0 && far(&m) < 4.4 { button::ACTION } else { 0 }, 1.0, 0.0, turn, 0.0, 0.0);
    }
    assert!(d.player().car.is_some(), "no car near");
    let floor = d.city().ground(74.0, 0.0).expect("loaded");
    let (mut line, mut under) = ([[4.0f32, 0.0f32], [128.0, 0.0]].into_iter(), 0);
    let mut to = line.next().expect("a place");
    for _ in 0..60 * 120 {
        let p = d.player().pos;
        if (to[0] - p[0]).hypot(to[1] - p[1]) < 5.0 {
            let Some(next) = line.next() else { break };
            to = next;
        }
        let slow = d.player().car.is_some_and(|c| c.speed > 6.0);
        d.step(1.0 / 60.0, 0, if slow { 0.0 } else { 0.6 }, (turn_to(&d, to) * 1.5).clamp(-1.0, 1.0), 0.0, 0.0, 0.0);
        let p = d.player().pos;
        // Where the deck is higher than any car could bounce.
        if d.city().surface(p[0], p[1], floor + 6.0).is_some_and(|top| top > floor + 1.0) {
            under += 1;
            assert!(p[2] < floor + 0.4, "{} m up at {p:?}", p[2] - floor);
        }
    }
    assert!(under > 200, "{under} steps under the deck, ends at {:?}", d.player().pos);
}

#[test]
fn walks_over_the_bridge_and_stops_at_the_water_beside_it() {
    let l = islands();
    // Up the alley with a bridge, and up the one next to it.
    for (x, over) in [(0.0, true), (60.0, false)] {
        let [lon, lat] = l.frame.to_geo([x, -10.0]);
        let mut d = Drop::open(lat, lon, 0.0, NOON).expect("a place");
        d.cell_add(l.key, &l.scene(l.key), None).expect("a cell");
        for _ in 0..360 { d.step(1.0 / 60.0, 0, 0.0, 0.0, 0.0, 0.0, 0.0); }
        // Straight north, back to the middle of the alley whenever somebody was in the way.
        for _ in 0..60 * 60 {
            let p = d.player().pos;
            let to = ((-p[0]) * 0.3).atan().clamp(-0.6, 0.6);
            let turn = (to - d.player().heading + std::f32::consts::PI).rem_euclid(std::f32::consts::TAU) - std::f32::consts::PI;
            d.step(1.0 / 60.0, 0, 1.0, 0.0, turn.clamp(-0.1, 0.1), 0.0, 0.0);
            let p = d.player().pos;
            assert!(!d.city().in_water(p[0], p[1], p[2]), "in the water at {p:?}");
        }
        let y = d.player().pos[1] - 10.0;
        assert!(if over { y > 45.0 } else { y < 25.0 }, "from {x}: came to {y}");
    }
}

/// A visitor on the pavement goes to the steps of a foot bridge, up them, and stands on the deck over the street.
#[test]
fn gets_up_the_steps_of_a_foot_bridge_over_a_street() {
    for (half, flight, beside) in [(9.0, 8.0, false), (7.0, 6.0, true), (12.0, 7.0, true), (9.0, 12.0, false), (16.0, 9.0, true)] {
        let mut l = Land::empty(45.4339, 12.3379);
        l.street("residential", false, &[(100, 0.0, -300.0), (101, 0.0, 300.0)]);
        let foot = |side: f64| if beside { [side * half, -flight] } else { [side * (half + flight), 0.0] };
        let away = |side: f64, far: f64| { let [x, y] = foot(side); if beside { [x, y - far] } else { [x + side * far, y] } };
        for (n, side) in [(0, -1.0), (10, 1.0)] {
            let ([x, y], [u, v]) = (foot(side), away(side, 30.0));
            l.on_foot("footway", false, &[(1 + n, u, v), (2 + n, x, y)]);
            l.on_foot("steps", false, &[(2 + n, x, y), (3 + n, side * half, 0.0)]);
        }
        l.on_foot("footway", true, &[(3, -half, 0.0), (13, half, 0.0)]);
        let from = away(-1.0, 6.0);
        let mut d = drop_from(&l, from);
        let line = [foot(-1.0), [-half, 0.0], [0.0, 0.0]].map(|p| [(p[0] - from[0]) as f32, (p[1] - from[1]) as f32]);
        let mut next = 0;
        for _ in 0..60 * 60 {
            let p = d.player().pos;
            let to = [line[next][0] - p[0], line[next][1] - p[1]];
            if to[0].hypot(to[1]) < 0.5 {
                next += 1;
                if next == line.len() { break; }
            }
            let turn = (to[0].atan2(to[1]) - d.player().heading + std::f32::consts::PI).rem_euclid(std::f32::consts::TAU) - std::f32::consts::PI;
            d.step(1.0 / 60.0, 0, 1.0, 0.0, turn.clamp(-0.1, 0.1), 0.0, 0.0);
        }
        let p = d.player().pos;
        let up = p[2] - d.city().ground(p[0], p[1]).expect("loaded");
        assert!(next == line.len() && up > 4.4, "comes to {p:?}, {up} m up: deck {half} m to each side, steps of {flight} m, beside it: {beside}");
    }
}

/// The foot bridges of a cell, each as its longest way from bank to bank: the map has steps, deck and steps as streets of their own.
fn bridges(cell: &Cell, wet: impl Fn([f32; 3]) -> bool) -> Vec<Vec<[f32; 3]>> {
    let (mut at, mut beside, mut ashore) = (BTreeMap::new(), BTreeMap::<i64, Vec<i64>>::new(), BTreeSet::new());
    for w in &cell.paths {
        if w.bridge {
            at.extend(w.nodes.iter().copied().zip(w.points.iter().copied()));
            for n in w.nodes.windows(2) {
                beside.entry(n[0]).or_default().push(n[1]);
                beside.entry(n[1]).or_default().push(n[0]);
            }
        } else if !w.tunnel {
            ashore.extend(w.nodes.iter().copied());
        }
    }
    let apart = |a: i64, b: i64| (at[&a][0] - at[&b][0]).hypot(at[&a][1] - at[&b][1]);
    // Every place that can be reached over bridges alone, with the place before it and the metres so far.
    let reach = |from: i64| {
        let (mut seen, mut list) = (BTreeMap::from([(from, (from, 0.0))]), vec![from]);
        let mut k = 0;
        while k < list.len() {
            let a = list[k];
            for &b in &beside[&a] {
                if !seen.contains_key(&b) {
                    seen.insert(b, (a, seen[&a].1 + apart(a, b)));
                    list.push(b);
                }
            }
            k += 1;
        }
        seen
    };
    let (mut done, mut out) = (BTreeSet::new(), Vec::new());
    for &n in beside.keys() {
        if done.contains(&n) { continue; }
        let all = reach(n);
        done.extend(all.keys().copied());
        let ends: Vec<i64> = all.keys().copied().filter(|n| ashore.contains(n) && !wet(at[n])).collect();
        let Some((_, a, b)) = ends.iter().flat_map(|&a| { let far = reach(a); ends.iter().filter(move |&&b| b != a).map(move |&b| (far[&b].1, a, b)).collect::<Vec<_>>() }).max_by(|x, y| x.0.total_cmp(&y.0)) else { continue };
        let (back, mut line) = (reach(a), vec![b]);
        while line[line.len() - 1] != a { line.push(back[&line[line.len() - 1]].0); }
        let line: Vec<_> = line.iter().map(|n| at[n]).collect();
        if line.windows(2).any(|s| (1..8).any(|k| wet(std::array::from_fn(|c| s[0][c] + (s[1][c] - s[0][c]) * k as f32 / 8.0)))) { out.push(line); }
    }
    out
}

/// Walks over every foot bridge that crosses a canal in a saved piece of Venice, 420 m wide and without a single street for cars.
#[test]
fn crosses_the_canals_of_venice() {
    let scene = std::fs::read(format!("{}/../../tests-data/venice/scene.json", env!("CARGO_MANIFEST_DIR"))).expect("a saved reply");
    let middle = [45.4339, 12.3333];
    let (key, frame) = (CellKey::at(middle[0], middle[1]), Frame::new(middle[0], middle[1]));
    let mut city = City::default();
    city.add(parse_cell(&mut frame.clone(), key, &scene, None).expect("a cell"));
    let cell = city.cell(key).expect("loaded");
    assert!(cell.roads.is_empty() && cell.paths.len() > 300, "{} foot streets", cell.paths.len());
    let mut list = bridges(cell, |p| city.water(p[0], p[1]).is_some());
    list.retain(|l| l.iter().all(|p| p[0].abs() < 180.0 && p[1].abs() < 180.0));
    let cross = |line: &[[f32; 3]]| {
        let from = line[0];
        let [lon, lat] = frame.to_geo([from[0].into(), from[1].into()]);
        let mut d = Drop::open(lat, lon, 0.0, NOON).expect("a place");
        d.cell_add(key, &scene, None).expect("a cell");
        for _ in 0..200 { d.step(1.0 / 30.0, 0, 0.0, 0.0, 0.0, 0.0, 0.0); }
        let mut next = 0;
        for i in 0..60 * 60 {
            let p = d.player().pos;
            assert!(!d.city().in_water(p[0], p[1], p[2]), "in the water at {p:?} from {from:?}");
            let to = [line[next][0] - from[0] - p[0], line[next][1] - from[1] - p[1]];
            let far = to[0].hypot(to[1]);
            if next + 1 == line.len() && far < 1.5 { return true; }
            if next + 1 < line.len() && far < 0.7 { next += 1; }
            let turn = (to[0].atan2(to[1]) - d.player().heading + std::f32::consts::PI).rem_euclid(std::f32::consts::TAU) - std::f32::consts::PI;
            // A short rest now and then, for whoever comes the other way.
            d.step(1.0 / 60.0, 0, f32::from(i % 90 > 10), 0.0, turn.clamp(-0.2, 0.2), 0.0, 0.0);
        }
        false
    };
    let back = |line: &[[f32; 3]]| line.iter().rev().copied().collect::<Vec<_>>();
    let left: Vec<_> = list.iter().filter(|line| !cross(line) && !cross(&back(line))).map(|l| l[0]).collect();
    println!("{} bridges, not crossed: {left:?}", list.len());
    assert!(list.len() >= 18 && left.len() <= 1, "of {} bridges these were not crossed: {left:?}", list.len());
}
