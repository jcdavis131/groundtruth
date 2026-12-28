//! Checks of the network itself on real streets: every path open to cars is smooth, on tarmac and clear of strangers.

use crate::math::*;
use crate::net::{Edge, Making, Near, Net, PARKED, Path, Slot, Stage, Way};
use uni_city::{Cell, CellKey, City, Frame, Road, Stop};

fn austin() -> City {
    let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/../../tests-data/austin/");
    let read = |name: &str| std::fs::read(format!("{folder}{name}")).expect("saved Austin reply");
    let (scene, land) = (read("scene.json"), read("terrain.json"));
    let mut frame = Frame::new(30.2672, -97.7431);
    let key = CellKey::at(30.2672, -97.7431);
    let mut city = City::default();
    for (dx, dy) in [(0, 0), (1, 0), (0, 1), (-1, 0), (0, -1), (1, 1), (-1, -1), (1, -1), (-1, 1)] {
        let cell = uni_city::parse_cell(&mut frame, CellKey { cx: key.cx + dx, cy: key.cy + dy }, &scene, Some(&land)).expect("Austin cell");
        if cell.roads.len() > 5 {
            city.add(cell);
        }
    }
    city
}

fn open(net: &Net) -> Vec<(u32, &Path)> {
    net.paths.iter().enumerate().filter(|(_, p)| p.way != Way::Centre && !p.closed).map(|(i, p)| (i as u32, p)).collect()
}

fn points<'a>(net: &'a Net, p: &Path) -> &'a [P3] {
    &net.points[p.start as usize..(p.start + p.n) as usize]
}

#[test]
fn turns_keep_to_the_tarmac_and_never_double_back() {
    let city = austin();
    let net = Net::build(&city, 1);
    let turns: Vec<_> = open(&net).into_iter().filter(|(_, p)| p.way == Way::Turn).collect();
    assert!(turns.len() > 1000, "{} turns", turns.len());
    // Closing what cannot be driven must stay the exception.
    assert!((net.shut as usize) < turns.len() / 40, "{} shut of {}", net.shut, turns.len());
    for (i, p) in turns {
        let line = points(&net, p);
        for w in line.windows(3) {
            let (u, d) = (sub(flat(w[1]), flat(w[0])), sub(flat(w[2]), flat(w[1])));
            let bend = cross(u, d).atan2(dot(u, d)).abs();
            assert!(bend < 0.62, "turn {i} bends {bend} rad at {:?}", w[1]);
        }
        // The loop at the end of a narrow dead end is wider than its street.
        let most = if net.paths[p.from as usize].from == net.paths[p.to as usize].from { 0.85 } else { 0.62 };
        for q in line {
            let off = city
                .cells()
                .flat_map(|c| &c.roads)
                .flat_map(|r| r.points.windows(2).map(move |w| (w, r.half_width)))
                .map(|(w, half)| {
                    let (a, d) = (flat(w[0]), sub(flat(w[1]), flat(w[0])));
                    let t = (dot(sub(flat(*q), a), d) / dot(d, d).max(1e-6)).clamp(0.0, 1.0);
                    dist(flat(*q), add(a, mul(d, t))) - half
                })
                .fold(f32::MAX, f32::min);
            assert!(off < most, "turn {i} is {off} m off the tarmac at {q:?}");
        }
    }
}

#[test]
fn turns_stay_clear_of_lanes_they_do_not_share() {
    let net = Net::build(&austin(), 1);
    let all = open(&net);
    for (a, p) in all.iter().filter(|(_, p)| p.way == Way::Turn) {
        for (b, q) in all.iter().filter(|(b, q)| q.way == Way::Lane && p.from != *b && p.to != *b) {
            for x in points(&net, p) {
                if x[0] < q.bounds[0] - 3.0 || x[0] > q.bounds[2] + 3.0 || x[1] < q.bounds[1] - 3.0 || x[1] > q.bounds[3] + 3.0 {
                    continue;
                }
                let (s, d) = net.nearest(*b, flat(*x));
                assert!(d > 2.4 || (net.at(*b, s)[2] - x[2]).abs() > 2.9, "turn {a} passes {d} m from the middle of lane {b} at {x:?}");
            }
        }
    }
}

#[test]
fn nobody_waits_to_cross_in_the_mouth_of_another_street() {
    let city = austin();
    let net = Net::build(&city, 1);
    let mut seen = 0;
    for (i, e) in net.edges.iter().enumerate().filter(|(_, e)| !e.inner) {
        for at_b in [false, true].into_iter().filter(|b| e.cross[usize::from(*b)]) {
            let s = net.corner(i as u32, at_b);
            for side in [1.0, -1.0] {
                let p = net.beside(i as u32, s, side, crate::net::KERB);
                assert!(!crate::net::in_street(&city, p, net.at(e.centre, s)[2]), "edge {i} at {p:?}");
                seen += 1;
            }
        }
    }
    assert!(seen > 500, "only {seen} kerbs to cross from");
}

#[test]
fn nobody_waits_to_cross_where_a_car_passes_over_them() {
    for city in [austin(), before_the_mirror("hongkong", false)] {
        let net = Net::build(&city, 1);
        let ways = open(&net);
        let mut seen = 0;
        for (i, e) in net.edges.iter().enumerate().filter(|(_, e)| !e.inner) {
            for (at_b, side) in [(false, 1.0), (false, -1.0), (true, 1.0), (true, -1.0)].into_iter().filter(|(b, _)| e.cross[usize::from(*b)]) {
                let s = net.corner(i as u32, at_b);
                let (q, z) = (net.beside(i as u32, s, side, crate::net::KERB), net.at(e.centre, s)[2]);
                seen += 1;
                for (w, p) in &ways {
                    let (near, away) = net.nearest(*w, q);
                    if away > 3.0 || (net.at(*w, near)[2] - z).abs() > 2.5 {
                        continue;
                    }
                    // Every car but a bus, both its axles on the way, a hand's breadth at a time. In a bend a corner of the long
                    // van may brush them: they step aside from that.
                    for (kind, [long, wide, base, _]) in crate::cars::SIZE[..3].iter().enumerate() {
                        let brush = if kind == 2 { 0.12 } else { 0.0 };
                        let mut m = (near - long).max(base * 0.5);
                        while m < (near + long).min(p.len - base * 0.5) {
                            let (r, f) = (flat(net.at(*w, m - base * 0.5)), flat(net.at(*w, m + base * 0.5)));
                            let body = (mul(add(r, f), 0.5), heading(sub(f, r)), long * 0.5, wide * 0.5);
                            let over = overlap(body, (q, 0.0, 0.05, 0.05));
                            assert!(over <= brush, "a car {kind} on way {w} passes {over} m over {q:?}, where people wait to cross street {i}");
                            m += 0.1;
                        }
                    }
                }
            }
        }
        assert!(seen > 400, "only {seen} places to cross from");
    }
}

#[test]
fn looking_in_squares_finds_what_asking_every_path_finds() {
    let city = austin();
    let net = Net::build(&city, 1);
    let mut near = Near::default();
    (0..net.paths.len() as u32).for_each(|i| near.put(&net, i));
    let ways = open(&net);
    // Every lane and turn against that place.
    let plain = |c: &Slot| !ways.iter().any(|(i, _)| [-1.6, 0.0, 1.6].iter().any(|k| net.nearest(*i, add(flat(c.pos), mul(facing(c.heading), *k))).1 < 1.95));
    // The places cars are parked at, before those in the way are taken out.
    let mut all = Net { slots: vec![], ..net.clone() };
    (0..all.edges.len()).for_each(|i| all.kerbside(&city, 1, i));
    let kept: Vec<P3> = all.slots.iter().filter(|c| plain(c)).map(|c| c.pos).collect();
    assert!(kept.len() > 300 && all.slots.len() > kept.len(), "{} of {} places", kept.len(), all.slots.len());
    assert_eq!(net.slots.iter().map(|c| c.pos).collect::<Vec<_>>(), kept);
    // And places right beside lanes and turns, also those that are closed.
    let (mut free, mut tried) = (0, 0);
    for (i, p) in net.paths.iter().enumerate().filter(|(i, p)| p.way != Way::Centre && (p.closed || i % 9 == 0)) {
        for (k, x) in points(&net, p).iter().enumerate().step_by(4) {
            let along = net.along(i as u32, net.nearest(i as u32, flat(*x)).0);
            for off in [0.3, 1.9, 2.0, 2.6] {
                let at = add(flat(*x), mul(right(along), if k % 8 == 0 { off } else { -off }));
                let c = Slot { pos: [at[0], at[1], x[2]], heading: along[0].atan2(along[1]) + off, ..net.slots[0] };
                assert_eq!(net.clear(&near, &c), plain(&c), "{off} m beside path {i} at {at:?}");
                (free, tried) = (free + usize::from(plain(&c)), tried + 1);
            }
        }
    }
    assert!(free > 100 && tried > 2 * free, "{free} of {tried} free");
}

/// Steps in which that much of the network is made at 60 pictures a second.
#[test]
fn no_long_stage_is_done_in_one_go() {
    let city = austin();
    let mut making = Making::new(city.cells().map(|c| c.key).collect(), 1);
    let mut begun_in = vec![making.stage];
    while !making.step(&city, 1.0 / 60.0) {
        begun_in.push(making.stage);
    }
    // About two thirds of what each takes today: a stage whose work is forgotten in the count falls far below.
    let least = [(Stage::Lanes, 3), (Stage::Turns, 9), (Stage::Overlaps, 8), (Stage::Buses, 2), (Stage::Pavements, 5), (Stage::Clear, 2)];
    for (stage, least) in least {
        let steps = begun_in.iter().filter(|s| **s == stage).count();
        assert!(steps >= least, "{stage:?} in {steps} steps");
    }
    // Crossings that were joined need more room: all are looked at again.
    assert!(begun_in.iter().filter(|s| **s == Stage::Cross).count() >= 2);
    // What cannot be divided comes one at a time.
    for whole in [Stage::Chain, Stage::Cross, Stage::Ends] {
        assert!(begun_in.contains(&whole), "{whole:?} shares its step");
    }
}

/// A town's middle on flat ground, or what one sees of it in a mirror. Everybody drives on the right in it, on the left in the mirror.
fn before_the_mirror(town: &str, mirrored: bool) -> City {
    let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/../../tests-data/");
    let scene = std::fs::read(format!("{folder}{town}/scene.json")).expect("a saved reply");
    let key = if town == "austin" { CellKey::at(30.2672, -97.7431) } else { CellKey { cx: 11768, cy: 2475 } };
    let [lat, lon] = key.centre();
    let mut frame = Frame::new(lat, lon);
    let real = uni_city::parse_cell(&mut frame, key, &scene, None).expect("a cell");
    let turned = |x: f32| if mirrored { -x } else { x };
    let mut cell = uni_city::Cell::empty(&frame, key);
    (cell.roads, cell.buildings, cell.crossings) = (real.roads.clone(), real.buildings.clone(), real.crossings.clone());
    // Far outside, what a town's middle may have none of: two crossings so close that they become one, with two ways between them.
    for (k, (half_width, apart)) in [(5.0, 14.0), (5.0, 22.0), (3.0, 14.0), (3.0, 18.0)].into_iter().enumerate() {
        let at = |id: i64, x: f32, y: f32| ([1500.0 + 400.0 * k as f32 + x, y, 0.0], -(10 * k as i64 + id));
        let (a, b) = (at(1, 0.0, 0.0), at(2, 0.0, apart));
        for line in [[at(3, -80.0, 0.0), a], [a, b], [b, at(4, 80.0, apart)], [at(5, 0.0, -80.0), a], [b, at(6, 0.0, apart + 80.0)]] {
            let (points, nodes) = line.into_iter().unzip();
            cell.roads.push(uni_city::Road { points, nodes, half_width, class: 2, oneway: 0, ..real.roads[0].clone() });
        }
    }
    cell.roads.iter_mut().flat_map(|r| &mut r.points).for_each(|p| p[0] = turned(p[0]));
    for ring in cell.buildings.iter_mut().flat_map(|b| &mut b.rings) {
        ring.iter_mut().for_each(|p| p[0] = turned(p[0]));
        if mirrored {
            ring.reverse();
        }
    }
    for c in &mut cell.crossings {
        c.axis = turned(c.axis);
        c.nodes.iter_mut().for_each(|n| n.1[0] = turned(n.1[0]));
    }
    cell.left = mirrored;
    let mut city = City::default();
    city.add(cell);
    city
}

#[test]
fn driving_on_the_left_is_driving_on_the_right_in_a_mirror() {
    mirrored("austin");
}

/// Streets above and beneath each other: many lanes are closed there, and it has to be the same ones.
#[test]
fn flyovers_too_are_the_same_in_a_mirror() {
    let net = mirrored("hongkong");
    let up = net.edges.iter().filter(|e| e.bridge && !e.inner).count();
    println!("{up} streets on bridges, {} lanes and turns closed", net.shut);
    assert!(up > 10 && net.shut > 50, "{up} streets on bridges, {} lanes and turns closed", net.shut);
}

/// Compares the streets of a town with those of its mirror image, one by one.
fn mirrored(town: &str) -> Net {
    let [here, there] = [false, true].map(|m| Net::build(&before_the_mirror(town, m), 1));
    assert!(here.paths.len() > 700, "{} paths", here.paths.len());
    assert_eq!((here.paths.len(), here.edges.len(), here.shut), (there.paths.len(), there.edges.len(), there.shut));
    for (i, (p, q)) in here.paths.iter().zip(&there.paths).enumerate() {
        assert_eq!((p.way, p.from, p.to, p.turns, p.index, p.closed, p.wide), (q.way, q.from, q.to, q.turns, q.index, q.closed, q.wide), "path {i}");
        assert!((p.bend + q.bend).abs() < 0.01, "path {i} bends {} and {}", p.bend, q.bend);
        assert_eq!(p.n, q.n, "path {i}");
        for (a, b) in points(&here, p).iter().zip(points(&there, q)) {
            assert!(dist([-a[0], a[1]], flat(*b)) < 0.02, "path {i}: {a:?} is not the mirror image of {b:?}");
        }
    }
    for (e, f) in here.edges.iter().zip(&there.edges) {
        assert_eq!((e.park, e.walk, e.cross), ([f.park[1], f.park[0]], [f.walk[1], f.walk[0]], f.cross));
    }
    // Who gives way to whom.
    for (j, k) in here.junctions.iter().zip(&there.junctions) {
        assert_eq!((&j.turns, &j.conflict), (&k.turns, &k.conflict));
    }
    // Which places have a car is thrown by dice, so other ones here: but each stands at a kerb, nose the way the lane beside it runs.
    for (net, hand) in [(&here, 1.0), (&there, -1.0)] {
        let mut both_ways = 0;
        for s in &net.slots {
            // The one at whose kerb it stands: another may lie nearer, on a bridge above it or where two run close beside each other.
            let streets = net.edges.iter().filter(|e| !e.inner && !e.bridge && !e.tunnel);
            let kerb = |(e, (_, d)): &(&Edge, (f32, f32))| (e.half - PARKED * 0.5 - d).abs();
            let near = streets.map(|e| (e, net.nearest(e.centre, flat(s.pos)))).min_by(|a, b| kerb(a).total_cmp(&kerb(b)));
            let (e, (at, _)) = near.expect("a street");
            let off = dot(sub(flat(s.pos), flat(net.at(e.centre, at))), right(facing(s.heading)));
            if e.oneway == 0 {
                both_ways += 1;
                assert!(off * hand > 1.0, "a car parked {off} m to the right of the middle, seen its own way");
            } else {
                assert!(dot(net.along(e.centre, at), facing(s.heading)) * f32::from(e.oneway) > 0.9, "parked against the traffic");
            }
        }
        assert!(both_ways > 20, "{both_ways} of {} on streets with two ways", net.slots.len());
    }
    here
}

/// Streets on level ground: places with their nodes, class, half width, bridge, tunnel, level.
type Plan<'a> = (&'a [(i64, f32, f32)], u8, f32, bool, bool, i8);
fn town(streets: &[Plan]) -> City {
    let key = CellKey::at(30.2672, -97.7431);
    let [lat, lon] = key.centre();
    let mut cell = uni_city::Cell::empty(&Frame::new(lat, lon), key);
    for &(line, class, half_width, bridge, tunnel, level) in streets {
        let (points, nodes) = line.iter().map(|p| ([p.1, p.2, 0.0], p.0)).unzip();
        cell.roads.push(uni_city::Road { points, nodes, half_width, width_known: true, class, oneway: 0, bridge, tunnel, level });
    }
    let mut city = City::default();
    city.add(cell);
    city
}

/// How far down the middle of each tunnel lies, metre by metre: its two ends, then for each point how far along and how deep.
fn depths(net: &Net) -> Vec<([u32; 2], Vec<[f32; 2]>)> {
    let deep = |c: &Path| points(net, c).iter().enumerate().map(|(k, p)| [k as f32 * c.ds, -p[2]]).collect();
    net.edges.iter().filter(|e| e.tunnel).map(|e| ([e.a, e.b], deep(&net.paths[e.centre as usize]))).collect()
}

#[test]
fn a_deeper_tunnel_never_lies_higher_and_none_is_steep() {
    for long in [40.0, 90.0, 180.0, 400.0] {
        let depth = |level: i8| {
            let net = Net::build(
                &town(&[
                    (&[(1, -400.0, 0.0), (2, 0.0, 0.0)], 2, 5.0, false, false, 0),
                    (&[(2, 0.0, 0.0), (3, long, 0.0)], 2, 5.0, false, true, level),
                    (&[(3, long, 0.0), (4, 480.0, 0.0)], 2, 5.0, false, false, 0),
                ]),
                1,
            );
            let mut all = depths(&net);
            assert_eq!(all.len(), 1);
            all.remove(0).1
        };
        let levels = [-1, -2, -5, -9].map(depth);
        for w in levels.windows(2) {
            assert!(w[0].iter().zip(&w[1]).all(|(a, b)| b[1] > a[1] - 0.01), "{long} m long: {w:?}");
        }
        let deepest = |line: &Vec<[f32; 2]>| line.iter().map(|p| p[1]).fold(0.0, f32::max);
        assert!((deepest(&levels[0]) - if long > 120.0 { 6.0 } else { deepest(&levels[0]) }).abs() < 0.1 && (long < 400.0 || deepest(&levels[1]) > 11.9));
    }
    // A short branch of the first level goes off one on the fourth, and comes up again.
    let net = Net::build(
        &town(&[
            (&[(1, -500.0, 0.0), (2, -400.0, 0.0)], 1, 6.0, false, false, 0),
            (&[(2, -400.0, 0.0), (3, 0.0, 0.0)], 1, 6.0, false, true, -4),
            (&[(3, 0.0, 0.0), (4, 400.0, 0.0)], 1, 6.0, false, true, -4),
            (&[(4, 400.0, 0.0), (5, 500.0, 0.0)], 1, 6.0, false, false, 0),
            (&[(3, 0.0, 0.0), (6, 0.0, 80.0)], 2, 5.0, false, true, -1),
            (&[(6, 0.0, 80.0), (7, 0.0, 300.0)], 2, 5.0, false, false, 0),
        ]),
        1,
    );
    let all = depths(&net);
    assert_eq!(all.len(), 3);
    for (_, line) in &all {
        let steepest = line.windows(2).map(|w| (w[1][1] - w[0][1]).abs() / (w[1][0] - w[0][0])).fold(0.0, f32::max);
        assert!(steepest < 0.16, "as steep as {steepest}");
    }
    // Where they meet all lie at one height.
    let mut at: std::collections::HashMap<u32, Vec<f32>> = Default::default();
    for (ends, line) in &all {
        at.entry(ends[0]).or_default().push(line[0][1]);
        at.entry(ends[1]).or_default().push(line[line.len() - 1][1]);
    }
    assert!(at.values().all(|v| v.iter().all(|d| (d - v[0]).abs() < 0.01)), "{at:?}");
}

/// Where the map tells no level a tunnel is most often a way through a house, and lies as high as the street.
#[test]
fn a_passage_through_a_house_stays_up() {
    // The last is a tunnel that has one house above it.
    for (level, house, up) in [(0, 55.0, true), (0, 0.0, false), (-1, 55.0, false), (0, 20.0, false)] {
        let mut city = town(&[
            (&[(1, -200.0, 0.0), (2, -60.0, 0.0)], 2, 5.0, false, false, 0),
            (&[(2, -60.0, 0.0), (3, 60.0, 0.0)], 2, 5.0, false, true, level),
            (&[(3, 60.0, 0.0), (4, 200.0, 0.0)], 2, 5.0, false, false, 0),
        ]);
        if house > 0.0 {
            let mut cell = city.cells().next().unwrap().clone();
            let ring = vec![[-house, -20.0], [house, -20.0], [house, 20.0], [-house, 20.0]];
            cell.buildings.push(uni_city::Building {
                id: 1,
                rings: vec![ring],
                base: 0.0,
                height: 12.0,
                from: 0.0,
                part: false,
                stop: Stop::House,
                whole: 12.0,
                height_known: true,
                seed: 1,
            });
            city = City::default();
            city.add(cell);
        }
        let deepest = depths(&Net::build(&city, 1)).iter().flat_map(|t| &t.1).map(|p| p[1]).fold(0.0, f32::max);
        assert_eq!(deepest < 0.01, up, "level {level}, a house of {house} m to each side, {deepest} m down");
    }
}

/// Where a passage goes on as a tunnel, it is no mouth of it, but still the place from which that one goes down.
#[test]
fn a_tunnel_behind_a_passage_starts_where_the_passage_ends() {
    let mut cell = town(&[
        (&[(1, -200.0, 0.0), (2, -80.0, 0.0)], 2, 5.0, false, false, 0),
        (&[(2, -80.0, 0.0), (3, 0.0, 0.0)], 2, 5.0, false, true, 0),
        (&[(3, 0.0, 0.0), (4, 200.0, 0.0)], 2, 5.0, false, true, -1),
        (&[(4, 200.0, 0.0), (5, 300.0, 0.0)], 2, 5.0, false, false, 0),
    ])
    .cells()
    .next()
    .unwrap()
    .clone();
    let ring = vec![[-75.0, -20.0], [-5.0, -20.0], [-5.0, 20.0], [-75.0, 20.0]];
    cell.buildings.push(uni_city::Building {
        id: 1,
        rings: vec![ring],
        base: 0.0,
        height: 12.0,
        from: 0.0,
        part: false,
        stop: Stop::House,
        whole: 12.0,
        height_known: true,
        seed: 1,
    });
    let mut city = City::default();
    city.add(cell);
    let all = depths(&Net::build(&city, 1));
    let deepest = |line: &[[f32; 2]]| line.iter().map(|p| p[1]).fold(0.0, f32::max);
    assert_eq!(all.len(), 2);
    assert!(deepest(&all[0].1) < 0.01 && deepest(&all[1].1) > 5.9, "{} m and {} m down", deepest(&all[0].1), deepest(&all[1].1));
    assert!(all[1].1[0][1].abs() < 0.01, "a step of {} m", all[1].1[0][1]);
}

/// A car that passes at a street's own corner is one that turns there, but not if it passes half a metre and more above.
#[test]
fn what_passes_above_a_corner_is_no_car_that_turns_there() {
    let net = Net::build(
        &town(&[
            (&[(1, -100.0, 0.0), (2, 0.0, 0.0)], 2, 5.0, false, false, 0),
            (&[(2, 0.0, 0.0), (3, 100.0, 0.0)], 2, 5.0, true, false, 1),
            (&[(2, 0.0, 0.0), (4, 0.0, 100.0)], 2, 5.0, false, false, 0),
        ]),
        1,
    );
    let mut near = Near::default();
    (0..net.paths.len() as u32).for_each(|i| near.put(&net, i));
    let (_, lane) = open(&net).into_iter().find(|(_, p)| p.way != Way::Turn && net.edges[p.from as usize].bridge).expect("a lane on the bridge");
    let p = points(&net, lane)[lane.n as usize / 2];
    let corner = net.edges.iter().find(|e| !e.bridge && !e.inner).expect("a street that meets it");
    let hit = |below: f32, corner: Option<&Edge>| net.driven_over(&near, false, corner, flat(p), p[2] - below);
    assert_eq!([0.4, 0.6, 2.4, 2.6].map(|d| hit(d, Some(corner))), [false, true, true, false], "metres below, at its corner");
    assert_eq!([0.4, 0.6, 2.4, 2.6].map(|d| hit(d, None)), [true, true, true, false], "metres below, elsewhere");
}

/// Bridges for cars over a canal, as in Amsterdam: that a street at a crossing is one takes no pavement away, at any angle.
#[test]
fn the_crossing_at_the_end_of_a_bridge_closes_no_pavement() {
    for angle in (20..=160).step_by(10) {
        for (half, other) in [(3.0, 3.0), (3.0, 5.0), (5.0, 3.0)] {
            let (s, c) = (angle as f32).to_radians().sin_cos();
            let walks = |bridge: bool| {
                let streets: [Plan; 5] = [
                    (&[(1, -150.0, 0.0), (2, -30.0, 0.0)], 3, half, false, false, 0),
                    // Narrower, so that it stays a piece of its own where it is no bridge.
                    (&[(2, -30.0, 0.0), (3, 0.0, 0.0)], 3, half - 0.5, bridge, false, i8::from(bridge)),
                    (&[(3, 0.0, 0.0), (4, 150.0, 0.0)], 3, half, false, false, 0),
                    (&[(5, -150.0 * c, -150.0 * s), (3, 0.0, 0.0)], 3, other, false, false, 0),
                    (&[(3, 0.0, 0.0), (6, 150.0 * c, 150.0 * s)], 3, other, false, false, 0),
                ];
                Net::build(&town(&streets), 1).edges.iter().map(|e| e.walk).collect::<Vec<_>>()
            };
            let (with, without) = (walks(true), walks(false));
            let taken = with.iter().zip(&without).filter(|(a, b)| (0..2).any(|k| b[k] && !a[k])).count();
            assert!(
                with.len() == 5 && without.len() == 5 && taken == 0,
                "{angle} degrees, half widths {half} and {other}: {with:?}, without a bridge {without:?}"
            );
        }
    }
}

/// Cars that drive metres beneath a kerb, wherever the tunnel lies, pass over nobody who waits there.
#[test]
fn a_tunnel_beneath_a_crossing_keeps_nobody_from_crossing() {
    let crosses = |beneath: Option<f32>| {
        let y = beneath.unwrap_or(0.0);
        let tunnel = [(6, -400.0, y), (7, 400.0, y)];
        let mut streets: Vec<Plan> = vec![
            (&[(1, 0.0, 0.0), (2, 0.0, 150.0)], 3, 4.0, false, false, 0),
            (&[(1, 0.0, 0.0), (3, 0.0, -150.0)], 3, 4.0, false, false, 0),
            (&[(1, 0.0, 0.0), (4, 150.0, 0.0)], 3, 4.0, false, false, 0),
            (&[(1, 0.0, 0.0), (5, -150.0, 0.0)], 3, 4.0, false, false, 0),
        ];
        if beneath.is_some() {
            streets.push((&tunnel, 3, 4.0, false, true, -1));
        }
        Net::build(&town(&streets), 1).edges.iter().filter(|e| !e.tunnel).map(|e| e.cross).collect::<Vec<_>>()
    };
    let without = crosses(None);
    assert!(without.len() == 4 && without.iter().all(|c| c[0]), "{without:?}");
    for y in -15..=15 {
        assert_eq!(crosses(Some(y as f32)), without, "with a tunnel {y} m to the north");
    }
}

/// Where a road on stilts forks and its arms go on side by side, the pavement of one would lie on the carriageway of the other.
#[test]
fn nobody_walks_between_the_arms_of_a_fork_of_bridges() {
    for apart in [6.5, 7.0, 7.5] {
        let net = Net::build(
            &town(&[
                (&[(1, -200.0, 0.0), (2, 0.0, 0.0)], 1, 4.0, true, false, 1),
                (&[(2, 0.0, 0.0), (5, 30.0, apart / 2.0), (3, 200.0, apart / 2.0)], 1, 4.0, true, false, 1),
                (&[(2, 0.0, 0.0), (6, 30.0, -apart / 2.0), (4, 200.0, -apart / 2.0)], 1, 4.0, true, false, 1),
            ]),
            1,
        );
        // Out of the fork the left arm has the other on its right, and the right arm on its left.
        assert_eq!(net.edges.iter().map(|e| e.walk).collect::<Vec<_>>(), [[true, true], [false, true], [true, false]], "{apart} m apart");
    }
}

/// A bus on a bridge that is too low, and somebody who would walk beside its lane: as near as their bodies touch, that is no way.
#[test]
fn a_way_that_a_bus_would_brush_is_driven_over() {
    let net = Net::build(&town(&[(&[(1, -200.0, 0.0), (2, 200.0, 0.0)], 2, 5.0, true, false, 1)]), 1);
    let mut near = Near::default();
    (0..net.paths.len() as u32).for_each(|i| near.put(&net, i));
    let (i, _) = open(&net).into_iter().find(|(_, p)| p.way == Way::Lane).unwrap();
    let on = net.at(i, 100.0);
    // Half of a bus and half of a person, and one step more than that.
    let bodies = crate::cars::SIZE[3][1] / 2.0 + 0.25;
    for (aside, height, hit) in [(bodies, 0.0, true), (bodies, 2.0, true), (bodies + 0.7, 0.0, false), (bodies, 4.0, false)] {
        // Outwards: on the other side is the next lane.
        let at = [on[0], on[1] + on[1].signum() * aside];
        assert_eq!(net.driven_over(&near, false, None, at, on[2] - height), hit, "{aside} m beside the lane, {height} m beneath it");
    }
}

/// A motorway on stilts, three kilometres of it: what one street of it takes must stay a step.
#[test]
fn a_long_bridge_is_no_long_step() {
    let line = |y: f32, id: i64| [(id, -1500.0, y), (id + 1, 1500.0, y)];
    let (a, b, c) = (line(-9.0, 1), line(9.0, 3), line(0.0, 5));
    let city = town(&[(&a, 1, 6.0, true, false, 1), (&b, 1, 6.0, true, false, 1), (&c, 1, 3.0, false, false, 0)]);
    let mut making = Making::new(city.cells().map(|c| c.key).collect(), 1);
    let mut steps = vec![];
    loop {
        let (stage, began) = (making.stage, std::time::Instant::now());
        let done = making.step(&city, 1.0 / 60.0);
        steps.push((began.elapsed().as_secs_f32() * 1e3, stage));
        if done {
            break;
        }
    }
    let all = steps.iter().filter(|s| s.1 == Stage::Pavements).count();
    let longest = steps.iter().filter(|s| s.1 == Stage::Pavements).map(|s| s.0).fold(0.0, f32::max);
    assert!(all >= 3, "three streets in {all} steps");
    assert!(longest < 40.0, "{longest} ms in one step");
}

/// Who crosses a road finds a pavement on the other side, or one more road to cross to it. Nobody walks on where there is none.
#[test]
fn a_corner_leads_nobody_along_a_side_without_a_pavement() {
    // Beside the mouth of a tunnel, houses leave no pavement on that side of the road.
    let mut mouth = town(&[
        (&[(4, 0.0, -150.0), (1, 0.0, 0.0)], 2, 5.0, false, false, 0),
        (&[(5, -150.0, 0.0), (1, 0.0, 0.0)], 2, 5.0, false, false, 0),
        (&[(1, 0.0, 0.0), (3, 150.0, 0.0)], 2, 5.0, false, false, 0),
        (&[(1, 0.0, 0.0), (2, 0.0, 150.0)], 2, 5.0, false, true, -1),
    ]);
    let mut cell = mouth.cells().next().unwrap().clone();
    for (id, w) in [(1, 12.0), (2, -148.0)] {
        let ring = vec![[w, 5.3], [w + 136.0, 5.3], [w + 136.0, 25.0], [w, 25.0]];
        cell.buildings.push(uni_city::Building {
            id,
            rings: vec![ring],
            base: 0.0,
            height: 12.0,
            from: 0.0,
            part: false,
            stop: Stop::House,
            whole: 12.0,
            height_known: true,
            seed: 1,
        });
    }
    mouth = City::default();
    mouth.add(cell);
    for (what, city, least) in [("beside a tunnel", mouth, 100), ("Austin", austin(), 10_000)] {
        let net = Net::build(&city, 1);
        assert!(net.edges.iter().any(|e| !e.inner && e.walk != [true; 2]), "{what}: every side has a pavement");
        let (all, closed) = crate::people::led_along(&net);
        assert!(all > least && closed.is_empty(), "{what}: {} of {all} were led along a side without a pavement, first {:?}", closed.len(), closed.first());
    }
}

/// Streets without houses, each by the numbers and places of its nodes, metres east and north.
fn streets(all: &[Vec<(i64, P2)>]) -> City {
    let key = CellKey::at(30.2672, -97.7431);
    let [lat, lon] = key.centre();
    let mut city = City::default();
    city.add(block(&Frame::new(lat, lon), key, all));
    city
}
fn block(frame: &Frame, key: CellKey, all: &[Vec<(i64, P2)>]) -> Cell {
    let mut cell = Cell::empty(frame, key);
    cell.roads.extend(all.iter().map(|s| Road {
        points: s.iter().map(|(_, p)| [p[0], p[1], 0.0]).collect(),
        nodes: s.iter().map(|(n, _)| *n).collect(),
        half_width: 3.0,
        width_known: true,
        class: 3,
        oneway: 0,
        bridge: false,
        tunnel: false,
        level: 0,
    }));
    cell
}

/// Where the sides change at a border the cars get over to the other one, unless all go one way on both sides of it, and nobody crosses the street in the middle of that.
/// Where they drive on the same side beyond the border it is one street and has no such place.
#[test]
fn the_cars_change_sides_where_some_come_the_other_way_and_nobody_crosses_there() {
    for (left, oneway, wanted) in [
        (true, [0, 0], vec![(true, false); 2]),
        (true, [1, 0], vec![(true, false); 2]),
        (true, [0, 1], vec![(true, false); 2]),
        (true, [1, 1], vec![(false, true); 2]),
        (false, [0, 0], vec![]),
    ] {
        let mut cells = [(1, -200.0, 2, 0.0), (2, 0.0, 3, 200.0)]
            .map(|(a, x, b, y)| streets(&[vec![(a, [x, 0.0]), (b, [y, 0.0])]]).cells().next().expect("a block").clone());
        cells[1].key.cx += 1;
        cells[1].left = left;
        let mut city = City::default();
        for (mut cell, o) in cells.into_iter().zip(oneway) {
            cell.roads[0].oneway = o;
            city.add(cell);
        }
        let net = Net::build(&city, 1);
        let ends = net.edges.iter().flat_map(|e| [(e.a, e.swap[0], e.cross[0]), (e.b, e.swap[1], e.cross[1])]);
        let here: Vec<(bool, bool)> = ends.filter(|(j, ..)| net.junctions[*j as usize].ends.len() == 2).map(|(_, swap, cross)| (swap, cross)).collect();
        assert_eq!(here, wanted, "on the left beyond it: {left}, one way: {oneway:?}");
    }
}

/// Before there was a limit, 150 such streets never came to an end and 200 used up the memory.
#[test]
fn a_tangle_of_streets_gets_no_turns_and_is_soon_done() {
    for many in [150, 200, 300] {
        let mut rng = Rng::new(7);
        let nodes: Vec<P2> = (0..60).map(|_| [rng.range(-100.0, 100.0), rng.range(-100.0, 100.0)]).collect();
        let mut pick = || (rng.unit() * 59.99) as usize;
        let all: Vec<_> = (0..many).map(|_| (pick(), pick())).filter(|(a, b)| a != b).map(|(a, b)| vec![(a as i64, nodes[a]), (b as i64, nodes[b])]).collect();
        let city = streets(&all);
        let start = std::time::Instant::now();
        let net = Net::build(&city, 1);
        let widest = net.junctions.iter().max_by_key(|j| j.ends.len()).unwrap();
        println!("{many} streets: {} arms, {} turns, {:.2} s", widest.ends.len(), widest.turns.len(), start.elapsed().as_secs_f64());
        assert!(widest.ends.len() > 40 && widest.turns.is_empty(), "{} arms, {} turns", widest.ends.len(), widest.turns.len());
        let mut life = crate::Life::new(1);
        life.cells_changed(&city);
        for _ in 0..600 {
            life.step(&city, [0.0; 3], [0.0; 2], false, crate::TICK);
        }
        assert!(life.drivers().all(|c| c.pos.iter().all(|v| v.is_finite())));
        assert!(start.elapsed().as_secs() < 20, "{:?}", start.elapsed());
    }
}

/// So many streets from one node, all the way round.
fn star(node: i64, hub: P2, arms: i64, long: f32) -> Vec<Vec<(i64, P2)>> {
    let ray = |k: i64| add(hub, mul(facing(k as f32 / arms as f32 * std::f32::consts::TAU), long));
    (1..=arms).map(|k| vec![(node, hub), (node + k, ray(k))]).collect()
}

/// Far more streets than any real crossing has.
#[test]
fn a_crossing_of_twenty_seven_streets_keeps_its_turns() {
    for (arms, kept) in [(27, true), (28, false)] {
        let net = Net::build(&streets(&star(0, [0.0; 2], arms, 200.0)), 1);
        let widest = net.junctions.iter().max_by_key(|j| j.ends.len()).unwrap();
        assert_eq!((widest.ends.len(), !widest.turns.is_empty()), (arms as usize, kept));
    }
}

/// Together they are over the limit. Whichever of them comes first in the map, the plainer one keeps its turns.
#[test]
fn the_plainer_one_of_two_wide_crossings_keeps_its_turns() {
    for wide_first in [true, false] {
        let mut both = vec![star(0, [0.0; 2], 27, 60.0), star(-100, [400.0, 0.0], 20, 60.0)];
        if !wide_first {
            both.reverse();
        }
        let net = Net::build(&streets(&both.concat()), 1);
        let kept = |ends: usize| net.junctions.iter().find(|j| j.ends.len() == ends).map(|j| !j.turns.is_empty());
        assert_eq!((kept(20), kept(27)), (Some(true), Some(false)));
    }
}

/// So many tiny squares are one single crossing, and each way through is looked for among all their sides. A recorded one has 18 at most.
#[test]
fn a_crossing_that_has_swallowed_a_lattice_gets_no_turns() {
    for (n, kept) in [(6, true), (44, false)] {
        let at = |i: i64, j: i64| (1 + i * n + j, [i as f32 * 8.0, j as f32 * 8.0]);
        let mut all: Vec<Vec<(i64, P2)>> = (0..n).flat_map(|i| [(0..n).map(|j| at(i, j)).collect(), (0..n).map(|j| at(j, i)).collect()]).collect();
        let far = (n - 1) as f32 * 8.0;
        all.extend(
            [(0, 0, [-60.0, 0.0]), (n - 1, 0, [far + 60.0, 0.0]), (0, n - 1, [-60.0, far]), (n - 1, n - 1, [far + 60.0, far])]
                .map(|(i, j, end)| vec![at(i, j), (-1 - i * n - j, end)]),
        );
        let net = Net::build(&streets(&all), 1);
        let widest = net.junctions.iter().max_by_key(|j| j.ends.len()).unwrap();
        assert_eq!((widest.ends.len(), !widest.turns.is_empty()), (4, kept), "{n}");
    }
}

/// Before all crossings had one limit together, a hundred stars like these, just below the limit of a single one, took 96 s.
#[test]
fn a_field_of_wide_crossings_takes_no_turns_from_the_streets_beside_it() {
    let mut town = austin();
    let lanes = |net: &Net| {
        (0..net.paths.len() as u32)
            .filter(|i| net.paths[*i as usize].way == Way::Lane)
            .map(|i| (net.at(i, 0.0), net.paths[i as usize].turns))
            .collect::<Vec<_>>()
    };
    let alone = lanes(&Net::build(&town, 1));
    let field: Vec<_> = (0..40).flat_map(|s| star(-100 * (s + 1), [(s % 8) as f32 * 140.0, 4000.0 + (s / 8) as f32 * 140.0], 25, 60.0)).collect();
    let key = CellKey::at(30.2672, -97.7431);
    town.add(block(&Frame::new(30.2672, -97.7431), CellKey { cy: key.cy + 4, ..key }, &field));
    let net = Net::build(&town, 1);
    let stars: Vec<_> = net.junctions.iter().filter(|j| j.ends.len() == 25).map(|j| !j.turns.is_empty()).collect();
    assert_eq!((stars.len(), stars.iter().filter(|kept| **kept).count()), (40, 1));
    let beside = lanes(&net);
    assert!(alone.len() > 100 && alone.iter().all(|l| beside.contains(l)));
}

/// What is thought to be the most turns of a crossing must be that also where one-way streets have several lanes: they were thirty times too few once.
#[test]
fn no_crossing_has_more_turns_than_was_thought() {
    let mut towns = vec![austin(), before_the_mirror("hongkong", false)];
    for (half_width, class) in [(3.0, 3), (5.0, 1), (7.0, 0), (10.0, 0), (14.0, 1)] {
        // Half of the streets come in from the west, half go on to the east.
        let way = |k: i64| mul(facing((k % 6) as f32 * 0.17 + if k < 6 { 4.29 } else { 1.15 }), 200.0);
        let fan: Vec<_> = (0..12).map(|k| if k < 6 { vec![(k + 1, way(k)), (0, [0.0; 2])] } else { vec![(0, [0.0; 2]), (k + 1, way(k))] }).collect();
        let [lat, lon] = CellKey::at(30.2672, -97.7431).centre();
        let mut cell = block(&Frame::new(lat, lon), CellKey::at(30.2672, -97.7431), &fan);
        cell.roads.iter_mut().for_each(|r| (r.half_width, r.class, r.oneway) = (half_width, class, 1));
        let mut city = City::default();
        city.add(cell);
        towns.push(city);
    }
    for city in towns {
        let net = Net::build(&city, 1);
        let ways = net.ways();
        for (j, here) in net.junctions.iter().enumerate() {
            let thought = net.toil(&ways.into[j], &ways.out[j], ways.inner[j].len());
            assert!((here.turns.len() as u64).pow(2) <= thought, "{} turns, thought {thought}", here.turns.len());
        }
        assert!(net.junctions.iter().any(|j| j.turns.len() > 10));
    }
}

#[test]
fn no_turn_leaves_or_reaches_its_lane_by_turning_on_the_spot() {
    let bend = |u: P2, d: P2| cross(u, d).atan2(dot(u, d)).abs();
    for city in [austin(), before_the_mirror("hongkong", false)] {
        let net = Net::build(&city, 1);
        let turns: Vec<_> = open(&net).into_iter().filter(|(_, p)| p.way == Way::Turn && p.n > 1).collect();
        assert!(turns.len() > 300);
        for (i, p) in turns {
            let line = points(&net, p);
            let leg = |k: usize| sub(flat(line[k + 1]), flat(line[k]));
            let off = [bend(net.along(p.from, net.paths[p.from as usize].len), leg(0)), bend(leg(line.len() - 2), net.along(p.to, 0.0))];
            assert!(off.iter().all(|b| *b < 1.25), "turn {i} at {:?} points {off:?} rad aside of its lanes", line[0]);
        }
    }
}

#[test]
fn turns_out_of_one_lane_that_cross_again_are_not_used_together() {
    let net = Net::build(&before_the_mirror("hongkong", false), 1);
    // Those closed to cars as well: the only two that meet again here are.
    let turns: Vec<_> = net.paths.iter().enumerate().map(|(i, p)| (i as u32, p)).filter(|(_, p)| p.way == Way::Turn).collect();
    let (mut again, mut apart) = (0, 0);
    for (a, p) in &turns {
        for (b, q) in turns.iter().filter(|(b, q)| b > a && q.from == p.from) {
            // Room between the two at every metre of the first: they begin as one, part, and may come near each other again.
            let room: Vec<f32> = points(&net, p).iter().map(|x| points(&net, q).iter().map(|y| dist(flat(*x), flat(*y))).fold(f32::MAX, f32::min)).collect();
            let Some(parted) = room.iter().position(|d| *d > 4.9) else { continue };
            let least = room[parted..].iter().copied().fold(f32::MAX, f32::min);
            if least < 2.4 {
                assert!(net.clash(*a, *b, false), "turns {a} and {b} come within {least} m of each other");
                let (s, _) = net.shared(*a, *b);
                assert!(s > parted as f32 * p.ds - 3.0, "what they share begins at {s} m, where they part");
                again += 1;
            } else if least > 4.9 {
                assert!(!net.clash(*a, *b, true), "turns {a} and {b} stay {least} m apart");
                apart += 1;
            }
        }
    }
    assert!(again > 0 && apart > 50, "{again} meet again, {apart} do not");
}
