//! Checks of the network itself on real streets: every path open to cars is smooth, on tarmac and clear of strangers.

use crate::math::*;
use crate::net::{Making, Near, Net, Path, Slot, Stage, Way};
use uni_city::{CellKey, City, Frame};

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
        for (b, q) in all.iter().filter(|(b, q)| q.way == Way::Lane && p.from != *b && p.to != *b && p.level == q.level) {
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

/// Austin's middle on flat ground, or what one sees of it in a mirror. Everybody drives on the right in it, on the left in the mirror.
fn before_the_mirror(mirrored: bool) -> City {
    let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/../../tests-data/austin/");
    let scene = std::fs::read(format!("{folder}scene.json")).expect("saved Austin reply");
    let key = CellKey::at(30.2672, -97.7431);
    let [lat, lon] = key.centre();
    let mut frame = Frame::new(lat, lon);
    let real = uni_city::parse_cell(&mut frame, key, &scene, None).expect("Austin cell");
    let turned = |x: f32| if mirrored { -x } else { x };
    let mut cell = uni_city::Cell::empty(&frame, key);
    (cell.roads, cell.buildings, cell.crossings) = (real.roads.clone(), real.buildings.clone(), real.crossings.clone());
    // Far outside, what Austin's middle has none of: two crossings so close that they become one, with two ways between them.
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
    let [here, there] = [false, true].map(|m| Net::build(&before_the_mirror(m), 1));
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
            let near = net.edges.iter().filter(|e| !e.inner).map(|e| (e, net.nearest(e.centre, flat(s.pos)))).min_by(|a, b| a.1.1.total_cmp(&b.1.1));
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
}
