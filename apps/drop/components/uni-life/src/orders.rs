//! Checks of who goes first through a wide crossing, with nobody about but the cars put there.

use super::*;
use uni_city::{Cell, CellKey, Frame, Road};

/// Two wide streets each way that cross as a square: four crossings so close together that they are one, with ways of up to
/// sixty metres through it.
fn square() -> (City, Net) {
    let key = CellKey::at(30.2672, -97.7431);
    let [lat, lon] = key.centre();
    let mut cell = Cell::empty(&Frame::new(lat, lon), key);
    let mut street = |line: [(i64, f32, f32); 4]| {
        let (points, nodes) = line.iter().map(|p| ([p.1, p.2, 0.0], p.0)).unzip();
        cell.roads.push(Road { points, nodes, half_width: 5.5, width_known: true, class: 1, oneway: 1, bridge: false, tunnel: false, level: 0 });
    };
    const W: f32 = 12.0;
    street([(1, -200.0, -W), (10, -W, -W), (11, W, -W), (2, 200.0, -W)]);
    street([(3, 200.0, W), (13, W, W), (12, -W, W), (4, -200.0, W)]);
    street([(5, W, -200.0), (11, W, -W), (13, W, W), (6, W, 200.0)]);
    street([(7, -W, 200.0), (12, -W, W), (10, -W, -W), (8, -W, -200.0)]);
    let mut city = City::default();
    city.add(cell);
    let net = Net::build(&city, 1);
    (city, net)
}

/// Every pair of turns that may not be used together: the first, the second, and what each has in common with the other.
fn pairs(net: &Net) -> Vec<(u32, u32, (f32, f32), (f32, f32))> {
    let turns: Vec<u32> = (0..net.paths.len() as u32).filter(|t| net.paths[*t as usize].way == Way::Turn && !net.paths[*t as usize].closed).collect();
    let both = turns.iter().flat_map(|a| turns.iter().map(move |b| (*a, *b)));
    both.filter(|(a, b)| a != b && net.clash(*a, *b, false)).map(|(a, b)| (a, b, net.shared(a, b), net.shared(b, a))).collect()
}

/// A car on its way over a turn, its front bumper `front` metres along it.
fn car(net: &Net, id: u32, turn: u32, front: f32, v: f32) -> Car {
    let p = &net.paths[turn as usize];
    let mut c = Car {
        id,
        kind: 0,
        paint: 0,
        route: [NONE; ROUTE],
        n: 3,
        granted: if front > 0.0 { 0b111 } else { 1 },
        s: net.paths[p.from as usize].len + front - SIZE[0][0],
        v,
        a: 0.0,
        shift: [0.0; 3],
        twist: 0.0,
        care: 1.0,
        asked: f32::MAX,
        still: 0.0,
        waited: 0.0,
        full: false,
        spin: 0.0,
        lost: false,
        was: Pose::default(),
        now: Pose::default(),
    };
    c.route[..3].copy_from_slice(&[p.from, turn, p.to]);
    c.settle(net);
    c
}

/// The same car, already let in though it is not yet at the line.
fn let_in(c: Car) -> Car {
    Car { granted: 0b111, ..c }
}

/// Traffic of these cars and no others.
fn only(net: &Net, cars: Vec<Car>) -> Traffic {
    let mut t = Traffic { near_at: [0.0, 100.0], heads: vec![NONE; net.paths.len()], next_id: 100, ..Default::default() };
    for c in &cars {
        if c.granted > 1 {
            t.holds.push(Hold { car: c.id, turn: c.route[1], bus: false, s: c.s - net.paths[c.route[0] as usize].len });
        }
    }
    t.cars = cars;
    t
}

/// Steps on for a while and says how deep any two bodies ever ran into each other.
fn run(t: &mut Traffic, net: &mut Net, city: &City, seconds: f32, mut each: impl FnMut(&Traffic)) -> f32 {
    let (mut rng, mut deep) = (Rng::new(1), 0.0f32);
    for _ in 0..(seconds * 30.0) as usize {
        t.step(net, city, Sight { at: [0.0, 100.0, 0.0] }, &[], &mut rng, 1.0 / 30.0);
        for (i, a) in t.cars.iter().enumerate() {
            deep = t.cars[..i].iter().map(|b| overlap(a.body(), b.body())).fold(deep, f32::max);
        }
        each(t);
    }
    deep
}
fn front(net: &Net, c: &Car, turn: u32) -> Option<f32> {
    c.route[..c.n].iter().position(|p| *p == turn).map(|k| c.front() - c.begin(net, k))
}

#[test]
fn a_short_way_is_driven_before_one_who_is_still_far_from_it() {
    let (city, mut net) = square();
    // Two ways that only cross, near the start of the one and far along the other.
    let apart = |a: u32, b: u32| net.paths[a as usize].to != net.paths[b as usize].to && net.paths[a as usize].from != net.paths[b as usize].from;
    let (long, short, there, here) = pairs(&net).into_iter().filter(|p| apart(p.0, p.1)).max_by(|x, y| (x.2.0 - x.3.1).total_cmp(&(y.2.0 - y.3.1))).unwrap();
    println!("{long} of {:.0} m meets {short} at {there:?}, there at {here:?}", net.paths[long as usize].len);
    assert!(there.0 > 25.0 && here.1 < 25.0);
    let mut t = only(&net, vec![car(&net, 1, long, 1.0, 0.0), car(&net, 2, short, -1.0, 0.0)]);
    let mut order = vec![];
    let copy = net.clone();
    let deep = run(&mut t, &mut net, &city, 20.0, |t| {
        for c in &t.cars {
            let (turn, end) = if c.id == 1 { (long, there.0) } else { (short, here.1) };
            if front(&copy, c, turn).is_none_or(|f| f > end) && !order.contains(&c.id) {
                order.push(c.id);
            }
        }
    });
    assert_eq!(order, [2, 1], "the one with the short way was through before the other came near");
    assert_eq!(deep, 0.0);
}

#[test]
fn who_is_second_stops_short_of_the_place_until_the_first_is_through() {
    let (city, mut net) = square();
    let far = |p: &&(u32, u32, (f32, f32), (f32, f32))| p.3.0 > 15.0 && net.paths[p.0 as usize].from != net.paths[p.1 as usize].from;
    let (first, then, _, place) = *pairs(&net).iter().find(far).unwrap();
    // The first has broken down in the middle of what they share.
    let stuck = net.shared(first, then).0 + 6.0;
    let mut cars = vec![car(&net, 1, first, stuck, 0.0), car(&net, 2, then, 3.0, 5.0)];
    cars[0].care = 0.0;
    let mut t = only(&net, cars);
    t.orders.push(Order { first: 1, by: first, then: 2, on: then, at: place.0 });
    let copy = net.clone();
    let deep = run(&mut t, &mut net, &city, 30.0, |t| t.cars.iter().filter(|c| c.id == 2).for_each(|c| assert!(front(&copy, c, then).unwrap() < place.0)));
    let c = t.cars.iter().find(|c| c.id == 2).unwrap();
    assert!(front(&net, c, then).unwrap() > place.0 - 2.0 && c.v < 0.1, "it drives up to the place");
    assert_eq!(deep, 0.0);
    // Repaired, the first drives on, and then so does the second.
    t.cars.iter_mut().for_each(|c| c.care = 1.0);
    let deep = run(&mut t, &mut net, &city, 30.0, |_| ());
    assert!(t.orders.is_empty() && t.holds.iter().all(|h| h.turn != first && h.turn != then), "{:?} {:?}", t.orders, t.holds);
    assert_eq!(deep, 0.0);
}

#[test]
fn who_is_nearly_there_is_not_made_to_stop() {
    let (_, net) = square();
    let other = |a: u32, b: u32| net.paths[a as usize].from != net.paths[b as usize].from;
    let ask = |turn: u32| Ask { order: 0.0, car: 1, at: 1, turn, line: 1.0 };
    let all: Vec<_> = pairs(&net).into_iter().filter(|p| other(p.0, p.1)).collect();
    // One is ten metres from the place and could just stop. The other stands at its line, a good way from the same place.
    let (near, then, there, place) = *all.iter().max_by(|x, y| x.3.0.total_cmp(&y.3.0)).unwrap();
    assert!(place.0 > 20.0);
    let mut t = only(&net, vec![let_in(car(&net, 1, near, there.0 - 10.0, 4.0)), car(&net, 2, then, -1.0, 0.0)]);
    assert_eq!(t.fit_in(&net, ask(then)), None, "there is room to drive in behind");
    let [o] = t.trial[..] else { panic!("one order for the two of them") };
    assert_eq!((o.first, o.by, o.then, o.on, o.at), (1, near, 2, then, place.0));
    // Where the place is right behind the line there is nowhere to wait but at the line.
    let (near, then, there, place) = *all.iter().min_by(|x, y| x.3.0.total_cmp(&y.3.0)).unwrap();
    assert!(place.0 < 2.0);
    let mut t = only(&net, vec![let_in(car(&net, 1, near, there.0 - 10.0, 4.0)), car(&net, 2, then, -1.0, 0.0)]);
    let soonest = t.fit_in(&net, ask(then)).expect("no room");
    assert!((2.0..30.0).contains(&soonest), "in {soonest} s at the soonest");
}

#[test]
fn who_can_no_longer_stop_is_not_told_to() {
    let (_, net) = square();
    // Seen from the other car, which drives up at some speed: may it go before the first?
    let before = |v: f32, away: f32| {
        let all = pairs(&net).into_iter().filter(|p| net.paths[p.0 as usize].from != net.paths[p.1 as usize].from);
        all.filter(|(first, then, there, _)| {
            let mut t = only(&net, vec![let_in(car(&net, 1, *first, there.0 - away, v)), car(&net, 2, *then, -2.0, 9.0)]);
            t.fit_in(&net, Ask { order: 0.0, car: 1, at: 1, turn: *then, line: 2.0 });
            t.trial.iter().any(|o| o.first == 2)
        })
        .count()
    };
    // From 13 m/s it takes 47 m to stop and 4 to spare.
    println!("{} {} {}", before(13.0, 48.0), before(13.0, 60.0), before(8.0, 48.0));
    assert_eq!(before(13.0, 48.0), 0);
    assert!(before(13.0, 60.0) > 0 && before(8.0, 48.0) > 0);
}

#[test]
fn nobody_ends_up_waiting_in_a_circle() {
    let (_, net) = square();
    let all = pairs(&net);
    let (a, b, ..) = all[0];
    let order = |first: u32, then: u32| Order { first, by: a, then, on: b, at: 20.0 };
    // Three cars on ways that have nothing to do with each other, so that only the orders count.
    let mut t = only(&net, vec![]);
    t.orders = vec![order(1, 2), order(2, 3)];
    assert!(t.goes_round(&net, 9, a, &[order(3, 9), order(9, 1)]), "9 waits for 3, who waits for 2, who waits for 1, who is to wait for 9");
    assert!(!t.goes_round(&net, 9, a, &[order(1, 9), order(9, 3)]), "3 waits for 9, who waits for 1, who waits for nobody");
    assert!(!t.goes_round(&net, 9, a, &[order(1, 9), order(3, 9)]), "nobody waits for 9");
    // The same when the last link is no order but a car behind another on one way.
    let behind = [car(&net, 5, a, 9.0, 0.0), car(&net, 6, a, 3.0, 0.0)];
    let mut t = only(&net, behind.to_vec());
    assert!(t.goes_round(&net, 9, b, &[order(6, 9), order(9, 5)]), "9 waits for 6, who is behind 5, who is to wait for 9");
    assert!(!t.goes_round(&net, 9, b, &[order(5, 9), order(9, 6)]), "5 is ahead of 6 and waits for nobody");
}

#[test]
fn nobody_is_let_in_where_all_would_wait_for_each_other() {
    let (_, net) = square();
    let all = pairs(&net);
    // One who drives in behind the first of two others and before the second.
    let mut found = 0;
    for (near, me, there, _) in all.iter().filter(|p| p.3.0 > 20.0) {
        for (far, _, late, _) in all.iter().filter(|p| p.1 == *me && p.0 != *near && p.2.0 > 0.0) {
            let mut t = only(
                &net,
                vec![let_in(car(&net, 1, *near, there.0 - 10.0, 4.0)), car(&net, 2, *me, -1.0, 0.0), let_in(car(&net, 3, *far, late.0 - 60.0, 0.0))],
            );
            let ask = Ask { order: 0.0, car: 1, at: 1, turn: *me, line: 1.0 };
            let free = t.fit_in(&net, ask).is_none();
            if !free || t.trial.len() != 2 || t.trial.iter().filter(|o| o.first == 2).count() != 1 {
                continue;
            }
            found += 1;
            // The same when the first waits for the second.
            t.orders.push(Order { first: 3, by: *far, then: 1, on: *near, at: there.0 });
            assert!(t.fit_in(&net, ask).is_some(), "1 waits for 3, who would wait for 2, who would wait for 1");
        }
    }
    assert!(found > 0);
}

#[test]
fn who_has_waited_longer_is_not_overtaken_by_a_late_comer() {
    let (_, net) = square();
    let all = pairs(&net);
    let from = |t: u32| net.paths[t as usize].from;
    let mut found = 0;
    // One is almost through. Another has waited for that. A third would only be in the second's way.
    for (first, waits, there, _) in all.iter().filter(|p| from(p.0) != from(p.1)) {
        for (_, late, ..) in all.iter().filter(|p| p.0 == *waits && from(p.0) != from(p.1) && from(p.1) != from(*first) && !net.clash(p.1, *first, true)) {
            let mut cars = vec![car(&net, 1, *first, there.1 + 3.0, 5.0), car(&net, 2, *waits, -1.0, 0.0), car(&net, 3, *late, -1.0, 0.0)];
            (cars[1].asked, cars[2].asked) = (10.0, 20.0);
            let goes = |cars: &[Car]| {
                let mut t = only(&net, cars.to_vec());
                t.clock = 21.0;
                t.give_way(&net, &[]);
                [2, 3].map(|id| t.holds.iter().any(|h| h.car == id))
            };
            if goes(&cars) == [false, false] && goes(&[cars[0].clone(), cars[2].clone()]) == [false, true] {
                found += 1;
            }
        }
    }
    assert!(found > 0, "nobody has to let the one before them go first");
}

#[test]
fn cars_follow_each_other_where_two_ways_have_become_one() {
    let (city, mut net) = square();
    // The two ways into one lane that run together longest.
    let into = |p: &&(u32, u32, (f32, f32), (f32, f32))| net.paths[p.0 as usize].to == net.paths[p.1 as usize].to;
    let all = pairs(&net);
    let (x, y, one) = all.iter().filter(into).map(|p| (p.0, p.1, net.as_one(p.0, p.1))).max_by(|p, q| p.2.total_cmp(&q.2)).unwrap();
    println!("{x} and {y} are one for the last {one:.0} m");
    assert!(one > 6.0);
    let l = [x, y].map(|t| net.paths[t as usize].len);
    // It is past what it must take turns for long before the end of its way.
    assert!(net.shared(x, y).1 < l[0] - one + 7.0);
    // Somebody stands on the common part, not yet on the lane. The other comes from the side and must neither hit them nor wait far off.
    let mut cars = vec![car(&net, 1, x, l[0] - 0.5, 0.0), car(&net, 2, y, 1.0, 6.0)];
    cars[0].care = 0.0;
    let mut t = only(&net, cars);
    let copy = net.clone();
    let mut close = f32::MAX;
    let deep = run(&mut t, &mut net, &city, 12.0, |t| {
        let at = |id: u32, turn: u32, l: f32| t.cars.iter().find(|c| c.id == id).and_then(|c| front(&copy, c, turn).map(|f| (c.len(), l - f)));
        if let (Some((long, a)), Some((_, b))) = (at(1, x, l[0]), at(2, y, l[1])) {
            close = close.min(b - a - long);
        }
    });
    assert_eq!(deep, 0.0);
    assert!((0.2..6.0).contains(&close), "came as close as {close} m");
}

#[test]
fn who_waits_at_a_red_light_keeps_the_place() {
    let (_, mut net) = square();
    let (a, b, ..) = pairs(&net).into_iter().find(|p| net.paths[p.0 as usize].from != net.paths[p.1 as usize].from).unwrap();
    // Signals that are red for everybody at 45 s: between two greens of either group.
    let j = net.paths[a as usize].junction as usize;
    net.junctions[j].light = Some(std::sync::Arc::new(uni_city::Crossing { nodes: vec![], axis: 0.0, offset: 0 }));
    let red = (0..500).map(|k| f64::from(k) * 0.1).find(|t| [a, b].iter().all(|x| net.phase(*x, *t).unwrap() > AMBER)).expect("a moment when all have red");
    let mut t = only(&net, vec![car(&net, 1, a, -1.0, 0.0)]);
    (t.time, t.clock) = (red, 50.0);
    t.sit(&net);
    t.give_way(&net, &[]);
    assert!(t.holds.is_empty(), "nobody goes at red");
    assert_eq!(t.cars[0].asked, 50.0);
    t.clock = 60.0;
    t.give_way(&net, &[]);
    assert_eq!(t.cars[0].asked, 50.0, "the place is kept");
}
