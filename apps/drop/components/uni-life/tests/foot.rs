//! People on streets of their own, and cars that never learn of them.
mod common;
use common::*;
use uni_city::{Cell, City, FOOT, Road};
use uni_life::math::*;
use uni_life::{Life, TICK};

fn path(points: &[(i64, f32, f32)], half: f32) -> Road {
    road(points, FOOT, half, 0)
}
/// Lanes and small squares between houses, with no street for cars anywhere: 400 m by 400 m.
fn old_town() -> City {
    let (frame, key) = frame();
    let mut cell = Cell::empty(&frame, key);
    let at = |i: i64| (i as f32 - 4.0) * 45.0;
    for i in 0..9i64 {
        let half = [1.5, 1.0, 2.5][i as usize % 3];
        cell.paths.push(path(&(0..9).map(|k| (100 + i * 10 + k, at(i), at(k))).collect::<Vec<_>>(), half));
        cell.paths.push(path(&(0..9).map(|k| (100 + k * 10 + i, at(k), at(i))).collect::<Vec<_>>(), half));
    }
    // One that leads nowhere.
    cell.paths.push(path(&[(100 + 88, at(8), at(8)), (900, at(8) + 40.0, at(8) + 25.0)], 0.75));
    let gap = |i: i64| [1.5, 1.0, 2.5][i as usize % 3] + 0.3;
    for i in 0..8i64 {
        for k in 0..8i64 {
            cell.buildings.push(house((i * 8 + k + 1) as u64, at(i) + gap(i), at(k) + gap(k), at(i + 1) - gap(i + 1), at(k + 1) - gap(k + 1)));
        }
    }
    let mut city = City::default();
    city.add(cell);
    city
}
/// The town of streets with an alley through one of its blocks, from one street to another, and a dead end off a third.
fn with_alleys(on_foot: bool) -> City {
    let mut cell = town().cells().next().expect("a cell").clone();
    let at = |i: i64| (i as f32 - 2.0) * 105.0;
    let middle = at(2) + 52.0;
    if on_foot {
        cell.paths.push(path(&[(5000, middle, at(2)), (5001, middle, at(2) + 50.0), (5002, middle, at(3))], 1.5));
        cell.paths.push(path(&[(5003, at(1), at(1) + 50.0), (5004, at(1) + 60.0, at(1) + 50.0)], 1.0));
    }
    // Room for the alleys between the houses, in both towns alike.
    cell.buildings.retain(|b| b.id != 2 * 4 + 2 + 1 && b.id != 4 + 1 + 1);
    let mut city = City::default();
    city.add(cell);
    city
}
/// How far from the middle of the nearest foot street, and its half width.
fn off(city: &City, p: P2) -> (f32, f32) {
    let mut best = (f32::MAX, 0.0);
    for r in city.cells().flat_map(|c| &c.paths) {
        for w in r.points.windows(2) {
            let (a, d) = (flat(w[0]), sub(flat(w[1]), flat(w[0])));
            let t = (dot(sub(p, a), d) / dot(d, d).max(1e-6)).clamp(0.0, 1.0);
            let away = dist(p, add(a, mul(d, t)));
            if away - r.half_width < best.0 - best.1 {
                best = (away, r.half_width);
            }
        }
    }
    best
}

#[test]
fn an_old_town_without_cars_is_full_of_people() {
    let city = old_town();
    let mut life = Life::new(3);
    life.cells_changed(&city);
    let player = [0.0, 0.0, 0.2];
    let (mut looks, mut astray, mut walls, mut standing, mut paces) = (0u32, 0u32, 0u32, 0u32, 0.0);
    let mut far = std::collections::BTreeMap::new();
    let mut slides = 0u32;
    let mut before = std::collections::BTreeMap::new();
    for t in 0..5400 {
        life.step(&city, player, [0.0; 2], false, TICK);
        assert!(life.drivers().next().is_none() && life.counts().parked == 0, "a car in the alleys");
        for w in life.walkers() {
            let p = flat(w.pos);
            slides += u32::from(before.insert(w.id, p).is_some_and(|q| dist(p, q) > 0.12));
            if t % 15 == 0 {
                looks += 1;
                let (away, half) = off(&city, p);
                astray += u32::from(away > half + 0.1);
                walls += u32::from(city.inside_building(p[0], p[1]).is_some());
                let v = len(w.velocity);
                standing += u32::from(v < 0.3);
                paces += v;
                let from = *far.entry(w.id).or_insert(p);
                far.entry(w.id + 1_000_000).and_modify(|m: &mut P2| m[0] = m[0].max(dist(p, from))).or_insert([0.0; 2]);
                assert!((w.pos[2] - 0.2).abs() < 0.02 && !w.crossing, "{w:?}");
            }
        }
    }
    let n = life.walkers().count();
    let went = far.iter().filter(|(id, _)| **id >= 1_000_000).filter(|(_, m)| m[0] > 40.0).count();
    println!(
        "{n} people, {astray} beside the street, {walls} in walls, {standing} standing of {looks}; mean {:.2} m/s, {went} went 40 m",
        paces / looks as f32
    );
    assert!(n >= 60, "{n} people");
    assert_eq!((walls, slides), (0, 0));
    assert!(astray * 100 < looks, "{astray} of {looks}");
    assert!(standing * 10 < looks, "{standing} of {looks} stood still");
    assert!(went > 60, "{went}");
}

#[test]
fn people_turn_between_pavements_and_alleys_and_cars_drive_as_before() {
    let (with, without) = (with_alleys(true), with_alleys(false));
    let [mut a, mut b] = [Life::new(9), Life::new(9)];
    a.cells_changed(&with);
    b.cells_changed(&without);
    let of = |l: &Life| (l.counts().lanes, l.counts().turns, l.counts().shut, l.counts().parked);
    assert_eq!(of(&a), of(&b));
    let player = [8.0, 20.0, 0.2];
    let mut was: std::collections::BTreeMap<u32, bool> = Default::default();
    let (mut into, mut out, mut looks, mut road) = (0, 0, 0u32, 0u32);
    for _ in 0..30 * 60 * 8 {
        a.step(&with, player, [0.0; 2], false, TICK);
        for w in a.walkers() {
            let p = flat(w.pos);
            let (away, half) = off(&with, p);
            let far = beside(&with, p, 0.0).1;
            // Well inside the alley, or well on the pavement; in between nothing is said.
            let inside = away < half + 0.2 && far > 4.0;
            if inside || far < 2.4 {
                match was.insert(w.id, inside) {
                    Some(false) if inside => into += 1,
                    Some(true) if !inside => out += 1,
                    _ => {}
                }
            }
            if inside {
                looks += 1;
                road += u32::from(w.crossing);
            }
        }
    }
    println!("{into} went into an alley and {out} came out; {looks} looks");
    assert!(into > 8 && out > 8, "{into} in, {out} out");
    assert_eq!(road, 0);
}

#[test]
fn nobody_walks_in_a_tunnel_which_is_not_drawn() {
    let mut cell = with_alleys(true).cells().next().expect("a cell").clone();
    cell.paths.iter_mut().for_each(|p| p.tunnel = true);
    let mut city = City::default();
    city.add(cell);
    let mut life = Life::new(9);
    life.cells_changed(&city);
    let mut looks = 0u32;
    for t in 0..30 * 120 {
        life.step(&city, [8.0, 20.0, 0.2], [0.0; 2], false, TICK);
        for w in life.walkers().filter(|_| t % 10 == 0) {
            let p = flat(w.pos);
            looks += 1;
            let (away, half) = off(&city, p);
            assert!(away > half + 0.2 || beside(&city, p, 0.0).1 < 4.0, "somebody in a tunnel: {w:?}");
        }
    }
    assert!(looks > 1000, "{looks} looks");
}

/// Another block of the city that has no foot streets at all takes nobody's away.
#[test]
fn a_block_without_foot_streets_leaves_those_of_its_neighbour() {
    let mut city = old_town();
    let key = city.cells().next().expect("a cell").key;
    let (frame, _) = frame();
    let mut next = Cell::empty(&frame, uni_city::CellKey { cx: key.cx + 1, ..key });
    next.roads.push(road(&[(7000, 600.0, -100.0), (7001, 600.0, 100.0)], 3, 3.0, 0));
    city.add(next);
    let mut life = Life::new(3);
    life.cells_changed(&city);
    for _ in 0..30 * 20 {
        life.step(&city, [0.0, 0.0, 0.2], [0.0; 2], false, TICK);
    }
    let people = life.walkers().filter(|w| off(&city, flat(w.pos)).0 < 3.0).count();
    assert!(people >= 40, "{people} people");
}

#[test]
fn nobody_crosses_a_street_for_cars_at_the_mouth_of_an_alley() {
    let city = with_alleys(true);
    let (mut seen, mut astray) = (0u32, 0u32);
    for seed in 0..3 {
        let mut life = Life::new(50 + seed);
        life.cells_changed(&city);
        for t in 0..30 * 120 {
            life.step(&city, [60.0, 20.0, 0.2], [0.0; 2], false, TICK);
            if t % 10 == 0 {
                for w in life.walkers().filter(|w| (w.pos[0] - 52.0).abs() < 6.0 && w.pos[1].abs() < 14.0) {
                    seen += 1;
                    astray += u32::from(beside(&city, flat(w.pos), 0.0).1 < -0.3);
                }
            }
        }
    }
    println!("{astray} on the carriageway of {seen} at the mouth");
    assert!(seen > 100 && astray * 100 < seen, "{astray} of {seen}");
}

/// Two narrow streets that bend just before their end, where a foot street goes on and folds back beside them, as on the map in Hong
/// Kong and in Lisbon. Cars turn round there in a loop wider than the street, across whoever comes.
#[test]
fn drivers_look_out_where_a_foot_street_goes_on_from_a_dead_end() {
    let (frame, key) = frame();
    let mut cell = Cell::empty(&frame, key);
    let hongkong = [(1, -46.7, -136.8), (2, -43.9, -135.5), (3, -41.1, -133.6), (4, -38.2, -130.3), (5, -33.9, -120.7), (6, -26.5, -107.1), (7, -10.5, -88.3)];
    let beside = [(8, 4.3, -102.5), (9, -16.6, -124.4), (10, -27.1, -135.4), (11, -34.6, -138.2), (12, -41.4, -138.7), (1, -46.7, -136.8)];
    let lisbon = [(21, 96.2, 60.2), (22, 94.9, 56.1), (23, 93.5, 52.1), (24, 90.0, 43.3), (25, 86.4, 34.6), (26, 70.0, -10.0)];
    let through = [(27, 79.7, 54.3), (28, 82.8, 52.8), (29, 91.0, 53.2), (30, 91.0, 57.3), (31, 93.6, 57.2), (23, 93.5, 52.1)];
    cell.roads.extend([&hongkong[..], &lisbon[..]].map(|line| road(line, 3, 2.4, 0)));
    cell.paths.extend([&beside[..], &through[..]].map(|line| path(line, 1.0)));
    let mut city = City::default();
    city.add(cell);
    let ends = [[-42.0, -136.0], [95.0, 55.0]];
    let (mut hit, mut loops, mut people) = ([0u32; 2], [0u32; 2], [0u32; 2]);
    for seed in 0..100 {
        let mut life = Life::new(70 + seed);
        life.cells_changed(&city);
        let mut touching = std::collections::HashSet::new();
        for t in 0..30 * 120 {
            life.step(&city, [0.0, 0.0, 0.2], [0.0; 2], false, TICK);
            let cars: Vec<_> = life.drivers().collect();
            for (k, end) in ends.into_iter().enumerate() {
                loops[k] += cars.iter().filter(|c| t % 30 == 0 && dist(flat(c.pos), end) < 8.0).count() as u32;
                for w in life.walkers().filter(|w| dist(flat(w.pos), end) < 8.0) {
                    people[k] += u32::from(t % 30 == 0);
                    for c in &cars {
                        let [long, wide] = uni_life::car_size(c.kind).expect("a size");
                        let (d, f) = (sub(flat(w.pos), flat(c.pos)), facing(c.heading));
                        let deep = (wide * 0.5 - dot(d, right(f)).abs()).min(long * 0.5 - dot(d, f).abs());
                        hit[k] += u32::from(deep > 0.0 && c.speed > 0.5 && touching.insert((w.id, c.id)));
                    }
                }
            }
        }
    }
    println!("{hit:?} hit, {loops:?} seconds of cars in the loops, {people:?} seconds of people there");
    assert!(loops.iter().chain(&people).all(|n| *n > 100), "{loops:?} seconds of cars, {people:?} of people");
    assert_eq!(hit, [0, 0]);
}

#[test]
fn made_in_steps_it_is_the_same_and_changes_move_nobody() {
    for city in [old_town(), with_alleys(true)] {
        let [mut a, mut b] = [Life::new(5), Life::new(5)];
        a.cells_changed(&city);
        let steps = (1..9999).find(|_| b.tend(&city, [0.0; 3], 1.0 / 60.0)).expect("it comes to an end");
        assert!(steps > 1, "in {steps} steps");
        for _ in 0..900 {
            a.step(&city, [0.0, 0.0, 0.2], [0.0; 2], false, TICK);
            b.step(&city, [0.0, 0.0, 0.2], [0.0; 2], false, TICK);
        }
        assert!(a.movers().len() > 20 && a.movers() == b.movers());
        // The same streets once more: everyone goes on from where they are.
        let before: Vec<_> = a.walkers().map(|w| (w.id, w.pos)).collect();
        a.cells_changed(&city);
        let after: Vec<_> = a.walkers().map(|w| (w.id, w.pos)).collect();
        assert_eq!(before, after);
        for _ in 0..30 {
            a.step(&city, [0.0, 0.0, 0.2], [0.0; 2], false, TICK);
        }
        for w in a.walkers() {
            let Some(b) = before.iter().find(|b| b.0 == w.id) else { continue };
            assert!(dist(flat(b.1), flat(w.pos)) < 2.4, "{w:?} from {:?}", b.1);
        }
    }
}

#[test]
fn a_tangle_of_alleys_brings_nothing_down() {
    let mut rng = Rng::new(77);
    for round in 0..12 {
        let (frame, key) = frame();
        let mut cell = Cell::empty(&frame, key);
        for i in 0..60i64 {
            let mut p = [rng.range(-200.0, 200.0), rng.range(-200.0, 200.0)];
            let line: Vec<_> = (0..2 + rng.below(4) as i64)
                .map(|k| {
                    p = add(p, [rng.range(-30.0, 30.0), rng.range(-30.0, 30.0)]);
                    // Some nodes are shared, and some of those lie elsewhere for each street.
                    (if rng.unit() < 0.4 { rng.below(40) as i64 } else { 1000 + i * 10 + k }, p[0], p[1])
                })
                .collect();
            let class = 1 + rng.below(4) as u8;
            if i % 4 == 0 { cell.roads.push(road(&line, class, 4.0, 0)) } else { cell.paths.push(path(&line, rng.range(0.4, 4.0))) }
        }
        cell.paths.push(path(&[(1, 0.0, 0.0), (1, 0.0, 0.0)], 1.0));
        cell.paths.push(path(&[(1, 5.0, 5.0)], 1.0));
        cell.paths.push(path(&[(1, f32::NAN, 5.0), (2, 9.0, 9.0)], f32::NAN));
        let mut city = City::default();
        city.add(cell);
        let mut life = Life::new(round);
        life.cells_changed(&city);
        for _ in 0..600 {
            life.step(&city, [0.0; 3], [0.0; 2], false, TICK);
        }
        assert!(life.movers().iter().all(|m| m.pos.iter().all(|v| v.is_finite())));
    }
}

#[test]
fn a_real_place_keeps_its_traffic() {
    let saved = |name: &str| std::fs::read_to_string(format!("{}/../../tests-data/austin/{name}", env!("CARGO_MANIFEST_DIR"))).expect("a saved reply");
    let (bare, more) = (saved("scene.json"), saved("footways.json"));
    let list = more.trim_end().split_once("\"footways\":").expect("a list").1.strip_suffix('}').expect("an end");
    let both = bare.replacen("{\"data\":{", &format!("{{\"data\":{{\"footways\":{list},"), 1);
    let [a, b] = [bare, both].map(|scene| {
        let key = uni_city::CellKey::at(30.2672, -97.7431);
        let mut city = City::default();
        city.add(uni_city::parse_cell(&mut uni_city::Frame::new(30.2672, -97.7431), key, scene.as_bytes(), None).expect("a cell"));
        let mut life = Life::new(5);
        life.cells_changed(&city);
        for _ in 0..600 {
            life.step(&city, [0.0; 3], [0.0; 2], false, TICK);
        }
        let c = life.counts();
        (city.cells().map(|c| c.paths.len()).sum::<usize>(), [c.moving, c.parked, c.people, c.lanes, c.turns, c.shut])
    });
    assert!(a.0 == 0 && b.0 > 200, "{} foot streets", b.0);
    assert_eq!(a.1, b.1);
    assert!(a.1[0] > 40 && a.1[2] > 100, "{:?}", a.1);
}
