//! Checks of who goes first through a wide crossing, with nobody about but the cars put there.

use super::*;
use uni_city::{Cell, CellKey, Frame, Road};

/// Two wide streets each way that cross as a square: four crossings so close together that they are one, with ways of up to
/// sixty metres through it.
fn square() -> (City, Net) {
    square_and(&[])
}

/// The same with more streets, which come before those of the square and so change their numbers.
fn square_and(more: &[[(i64, f32, f32); 2]]) -> (City, Net) {
    const W: f32 = 12.0;
    let mut streets: Vec<(Vec<_>, i8)> = more.iter().map(|line| (line.to_vec(), 1)).collect();
    streets.push((vec![(1, -200.0, -W), (10, -W, -W), (11, W, -W), (2, 200.0, -W)], 1));
    streets.push((vec![(3, 200.0, W), (13, W, W), (12, -W, W), (4, -200.0, W)], 1));
    streets.push((vec![(5, W, -200.0), (11, W, -W), (13, W, W), (6, W, 200.0)], 1));
    streets.push((vec![(7, -W, 200.0), (12, -W, W), (10, -W, -W), (8, -W, -200.0)], 1));
    town(&streets, 5.5)
}

/// Streets by their points (node, east, north) and by whether they are one-way.
fn town(streets: &[(Vec<(i64, f32, f32)>, i8)], half_width: f32) -> (City, Net) {
    let key = CellKey::at(30.2672, -97.7431);
    let [lat, lon] = key.centre();
    let mut cell = Cell::empty(&Frame::new(lat, lon), key);
    for (line, oneway) in streets {
        let (points, nodes) = line.iter().map(|p| ([p.1, p.2, 0.0], p.0)).unzip();
        cell.roads.push(Road { points, nodes, half_width, width_known: true, class: 1, oneway: *oneway, bridge: false, tunnel: false, level: 0 });
    }
    let mut city = City::default();
    city.add(cell);
    let net = Net::build(&city, 1);
    (city, net)
}

/// Four side streets so close together along a street that all of them make one crossing.
fn side_streets() -> (City, Net) {
    let main = (0..6).map(|k| (k, [-200.0, 0.0, 20.0, 40.0, 60.0, 260.0][k as usize], 0.0)).collect();
    let side = |k: i64| (vec![(10 + k, 20.0 * k as f32 - 20.0, -200.0), (k, 20.0 * k as f32 - 20.0, 0.0), (20 + k, 20.0 * k as f32 - 20.0, 200.0)], 0);
    town(&[(main, 0), side(1), side(2), side(3), side(4)], 5.5)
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
        before: f32::MAX,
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

/// The same car one size longer, its front bumper where it was.
fn longer(net: &Net, c: Car) -> Car {
    let mut c = Car { kind: 2, s: c.s + SIZE[0][0] - SIZE[2][0], ..c };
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
/// Some way on from a lane.
fn net_turn(net: &Net, lane: u32) -> u32 {
    net.turns_from(lane).next().unwrap()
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
fn who_is_behind_another_waits_for_whoever_that_one_waits_for() {
    let (_, net) = square();
    let all = pairs(&net);
    let ends = |t: u32| (net.paths[t as usize].from, net.paths[t as usize].to);
    let order = |first: u32, then: u32| Order { first, by: all[0].0, then, on: all[0].1, at: 20.0 };
    // One lane in and two ways on from there: 5 is ahead of 6 as long as both are near the line.
    let (a, b) = all.iter().find_map(|p| all.iter().map(|q| (p.0, q.0)).find(|(a, b)| ends(*a).0 == ends(*b).0 && ends(*a).1 != ends(*b).1)).unwrap();
    let t = |cars: Vec<Car>| only(&net, cars);
    let other = all.iter().map(|p| p.0).find(|t| ends(*t).0 != ends(a).0 && ends(*t).1 != ends(a).1 && ends(*t).1 != ends(b).1).unwrap();
    let mut one = t(vec![car(&net, 5, a, 9.0, 0.0), car(&net, 6, b, 3.0, 0.0)]);
    assert!(one.goes_round(&net, 9, other, &[order(6, 9), order(9, 5)]), "9 waits for 6, who left the same line behind 5, who is to wait for 9");
    assert!(!one.goes_round(&net, 9, other, &[order(5, 9), order(9, 6)]));
    // Side by side, the rear bumpers count: 5 is longer than 6 and its front one ahead, but its rear one further back.
    let mut one = t(vec![longer(&net, car(&net, 5, a, 9.5, 0.0)), car(&net, 6, b, 9.0, 0.0)]);
    assert!(one.goes_round(&net, 9, other, &[order(5, 9), order(9, 6)]), "9 waits for 5, who lets 6 drive on, who is to wait for 9");
    assert!(!one.goes_round(&net, 9, other, &[order(6, 9), order(9, 5)]), "6 waits for nobody");
    // Nor does it help 6, who left the line behind 5, that it was agreed that 6 drives first.
    let mut one = t(vec![car(&net, 5, a, 9.0, 0.0), car(&net, 6, b, 3.0, 0.0)]);
    one.orders = vec![Order { first: 6, by: b, then: 5, on: a, at: 20.0 }];
    assert!(one.goes_round(&net, 9, other, &[order(6, 9), order(9, 5)]), "9 waits for 6, who is still behind 5, who is to wait for 9");
    // Two ways into one lane: 5 has less of its way left.
    let (a, b, ..) = *all.iter().find(|p| ends(p.0).0 != ends(p.1).0 && ends(p.0).1 == ends(p.1).1).unwrap();
    let other = all.iter().map(|p| p.0).find(|t| ends(*t).1 != ends(a).1 && ends(*t).0 != ends(a).0 && ends(*t).0 != ends(b).0).unwrap();
    let left = |turn: u32, l: f32| net.paths[turn as usize].len - l;
    let mut one = t(vec![car(&net, 5, a, left(a, 2.0), 0.0), car(&net, 6, b, left(b, 9.0), 0.0)]);
    assert!(one.goes_round(&net, 9, other, &[order(6, 9), order(9, 5)]), "9 waits for 6, who comes into the lane behind 5, who is to wait for 9");
    assert!(!one.goes_round(&net, 9, other, &[order(5, 9), order(9, 6)]));
    // But not if it was agreed that 6 drives first after all and 5 waits where 6 can still pass: then 9 may wait for 6.
    let into = |p: &&(u32, u32, (f32, f32), (f32, f32))| ends(p.0).0 != ends(p.1).0 && ends(p.0).1 == ends(p.1).1;
    let from = |a: u32, b: u32| net.shared(a, b).1 - 6.0;
    let room = |p: &(u32, u32, (f32, f32), (f32, f32))| from(p.0, p.1).min(left(p.1, left(p.0, from(p.0, p.1)) + 8.0));
    let (a, b, ..) = *all.iter().filter(into).max_by(|p, q| room(p).total_cmp(&room(q))).unwrap();
    let one_from = from(a, b);
    let other = all.iter().map(|p| p.0).find(|t| ends(*t).1 != ends(a).1 && ends(*t).0 != ends(a).0 && ends(*t).0 != ends(b).0).unwrap();
    // Where 5 stands, where it is to wait, and whether 6 has to wait for it there. It may still be on its way to that place.
    for (now, at, waits) in [(-0.5, -0.5, false), (0.5, 0.5, true), (-3.0, 0.5, true)] {
        let (now, at) = (one_from + now, one_from + at);
        let mut one = t(vec![car(&net, 5, a, now, 0.0), car(&net, 6, b, left(b, left(a, now) + 7.0), 0.0)]);
        assert!(one.goes_round(&net, 9, other, &[order(6, 9), order(9, 5)]), "nothing agreed: 5 has less of the way left");
        one.orders = vec![Order { first: 6, by: b, then: 5, on: a, at }];
        assert_eq!(
            one.goes_round(&net, 9, other, &[order(6, 9), order(9, 5)]),
            waits,
            "5 is at {now} m and waits at {at} m, the ways are one from {one_from} m on"
        );
    }
    // Whoever asks stands behind 7, who was let in from the same lane.
    let mut one = t(vec![car(&net, 7, a, 3.0, 0.0)]);
    one.orders = vec![order(8, 7)];
    assert!(one.goes_round(&net, 9, a, &[order(9, 8)]), "9 is behind 7, who waits for 8, who is to wait for 9");
    assert!(!one.goes_round(&net, 9, other, &[order(9, 8)]), "from another lane 9 is not behind 7");
}

#[test]
fn who_goes_first_is_still_known_when_the_streets_have_new_numbers() {
    let (_, before) = square();
    let ends = |net: &Net, t: u32| [net.paths[t as usize].from, net.paths[t as usize].to].map(|l| (net.at(l, 0.0), net.at(l, net.paths[l as usize].len)));
    let from = |p: &&(u32, u32, (f32, f32), (f32, f32))| before.paths[p.0 as usize].from != before.paths[p.1 as usize].from;
    let all = pairs(&before);
    let (first, then, there, place) = *all.iter().filter(from).max_by(|x, y| x.3.0.total_cmp(&y.3.0)).unwrap();
    // 2 is much nearer to where they meet, but it was agreed that 1 goes first.
    let traffic = || {
        let mut t = only(&before, vec![let_in(car(&before, 1, first, there.0 - 10.0, 4.0)), let_in(car(&before, 2, then, place.0 - 0.5, 0.0))]);
        t.orders.push(Order { first: 1, by: first, then: 2, on: then, at: place.0 });
        t
    };
    // Another street far away.
    let (_, net) = square_and(&[[(90, -900.0, -700.0), (91, -700.0, -700.0)]]);
    let mut t = traffic();
    t.rebuilt(&before, &net, &mut Rng::new(1));
    let [o] = t.orders[..] else { panic!("one order as before: {:?}", t.orders) };
    assert_eq!((o.first, o.then), (1, 2));
    assert_eq!((ends(&net, o.by), ends(&net, o.on)), (ends(&before, first), ends(&before, then)));
    assert!((o.by, o.on) != (first, then), "the test is worth nothing if the numbers stay");
    assert_eq!(o.at, net.shared(o.on, o.by).0);
    t.keep_orders(&net);
    assert_eq!(t.orders.len(), 1, "and it stays");
    // Two ways that have nothing to do with each other need no order, whatever was agreed before.
    let other =
        all.iter().map(|p| p.0).find(|t| before.paths[*t as usize].from != before.paths[first as usize].from && !before.clash(*t, first, true)).unwrap();
    let mut t = only(&before, vec![let_in(car(&before, 1, first, -1.0, 0.0)), let_in(car(&before, 2, other, -1.0, 0.0))]);
    t.orders.push(Order { first: 1, by: first, then: 2, on: other, at: 5.0 });
    t.rebuilt(&before, &net, &mut Rng::new(1));
    assert!(t.orders.is_empty() && t.holds.len() == 2, "{:?}", t.orders);
    // Nothing is left of the streets: nobody waits for anybody.
    let mut t = traffic();
    t.rebuilt(&before, &Net::build(&City::default(), 1), &mut Rng::new(1));
    assert!(t.orders.is_empty());
}

#[test]
fn who_waited_at_a_line_that_has_moved_back_lets_the_others_go_first() {
    let (city, before) = square();
    // A slanting street more at one corner: the crossing grows, and with it the way from the line.
    let more = [[(10, -12.0, -12.0), (95, -150.0, -150.0)]];
    let from = |t: u32| before.paths[t as usize].from;
    let (mut past, mut waited, mut deepest) = (0, 0, 0.0f32);
    for (first, waits, there, _) in pairs(&before).into_iter().filter(|p| from(p.0) != from(p.1)) {
        for away in [25.0, 15.0, 5.0] {
            let cars = vec![let_in(car(&before, 1, first, there.0 - away, 6.0)), car(&before, 2, waits, -0.5, 0.0)];
            let mut t = only(&before, cars);
            let (_, mut net) = square_and(&more);
            t.rebuilt(&before, &net, &mut Rng::new(1));
            if !t.holds.iter().any(|h| h.car == 2) {
                continue;
            }
            past += 1;
            // 2 was never let in, so it waits, however near it is. Unless it stands in the way of the other already, or is ahead of it
            // on the way into the same lane, or the way of that one now ends elsewhere, so that it is new to them both.
            let end = |net: &Net, turn: u32| flat(net.at(net.paths[turn as usize].to, 0.0));
            let [one, two] = [1, 2].map(|id| t.holds.iter().find(|h| h.car == id));
            if let (Some(one), Some(two)) = (one, two)
                && t.nose(&net, two).unwrap().1 < net.shared(two.turn, one.turn).0
                && net.paths[one.turn as usize].to != net.paths[two.turn as usize].to
                && dist(end(&net, one.turn), end(&before, first)) < 1.0
            {
                waited += 1;
                assert!(t.orders.iter().all(|o| o.first == 1), "2 is to wait: {:?}", t.orders);
            }
            // While they still wait one more street arrives, far away: nothing here changes but the numbers.
            deepest = deepest.max(run(&mut t, &mut net, &city, 0.5, |_| ()));
            let (_, mut last) = square_and(&[more[0], [(90, -900.0, -700.0), (91, -700.0, -700.0)]]);
            t.rebuilt(&net, &last, &mut Rng::new(1));
            deepest = deepest.max(run(&mut t, &mut last, &city, 40.0, |_| ()));
            assert!(t.holds.is_empty(), "both are through: {:?}", t.holds);
        }
    }
    println!("{past} times past the line, {waited} times short of the other's way, {deepest} m deep at the most");
    assert!(past > 20 && waited > 20);
    assert_eq!(deepest, 0.0);
}

#[test]
fn of_any_two_let_in_where_their_ways_meet_one_waits_for_the_other() {
    let (city, mut net) = square();
    let (mut tried, mut deepest) = (0, 0.0f32);
    for (a, b, there, here) in pairs(&net) {
        for (away, off, v) in [(20.0, 20.0, 6.0), (6.5, 6.5, 6.0), (4.0, 20.0, 6.0), (-2.0, 7.0, 6.0), (9.0, 1.0, 5.0)] {
            tried += 1;
            let mut t = only(&net, vec![let_in(car(&net, 1, a, there.0 - away, v)), let_in(car(&net, 2, b, here.0 - off, v))]);
            t.agree(&net, &[]);
            assert_eq!(t.orders.len(), 1, "one of them waits: {:?}", t.orders);
            deepest = deepest.max(run(&mut t, &mut net, &city, 40.0, |_| ()));
            assert!(t.holds.is_empty(), "both are through: {:?}", t.holds);
        }
    }
    println!("{tried} twos, {deepest} m deep at the most");
    assert!(tried > 200);
    assert_eq!(deepest, 0.0);
}

#[test]
fn of_any_three_let_in_nobody_waits_for_whoever_waits_for_them() {
    let (city, mut net) = square();
    let all = pairs(&net);
    let lanes: Vec<u32> = net.paths.iter().map(|p| p.from).collect();
    let from = |t: u32| lanes[t as usize];
    let (mut tried, mut other, mut deepest) = (0, 0, 0.0f32);
    for (a, b, there, here) in all.iter().filter(|p| p.0 < p.1 && from(p.0) != from(p.1)) {
        for (c, _, place, _) in all.iter().filter(|p| p.1 == *a && p.0 > *b && all.iter().any(|q| (q.0, q.1) == (p.0, *b))) {
            if [from(*a), from(*b)].contains(&from(*c)) {
                continue;
            }
            for off in [[12.0, 14.0, 16.0], [16.0, 12.0, 8.0], [8.0, 20.0, 8.0]] {
                let cars = [(*a, there.0 - off[0]), (*b, here.0 - off[1]), (*c, place.0 - off[2])];
                // Of each two, one can still stop before the place they share.
                let stops = |x: usize, y: usize| cars[x].1 + 25.0 / (2.0 * FIRM) < net.shared(cars[x].0, cars[y].0).0;
                if (0..3).any(|x| (0..3).any(|y| x != y && !stops(x, y) && !stops(y, x))) {
                    continue;
                }
                let mut t = only(&net, cars.iter().zip(1..).map(|(p, id)| let_in(car(&net, id, p.0, p.1, 5.0))).collect());
                t.agree(&net, &[]);
                tried += 1;
                // Who goes first where each two meet, if only those two counted.
                let near = |x: usize, y: usize| net.shared(cars[x].0, cars[y].0).0 - cars[x].1 < net.shared(cars[y].0, cars[x].0).0 - cars[y].1;
                other += usize::from(near(0, 1) == near(1, 2) && near(1, 2) == near(2, 0));
                deepest = deepest.max(run(&mut t, &mut net, &city, 60.0, |_| ()));
                assert!(t.holds.is_empty(), "all three are through: {:?} {:?}", t.holds, t.orders);
            }
        }
    }
    println!("{tried} threes, {other} of them a circle, {deepest} m deep at the most");
    assert!(tried > 200 && other > 50);
    assert_eq!(deepest, 0.0);
}

/// When streets change, two cars that stood in two of them can find themselves side by side on ways from one line. Then whoever's
/// rear bumper is further back lets the other drive on, also where their own front one is ahead, as that of a longer car can be.
#[test]
fn of_two_side_by_side_the_one_whose_rear_is_further_back_waits() {
    let (city, mut net) = square();
    let all = pairs(&net);
    let ends: Vec<(u32, u32)> = net.paths.iter().map(|p| (p.from, p.to)).collect();
    let meet = |a: u32, b: u32| all.iter().any(|p| (p.0, p.1) == (a, b));
    let turns: std::collections::BTreeSet<u32> = all.iter().map(|p| p.0).collect();
    let mut tried = 0;
    // 1 and 2 come from one line and go to two streets. 3 comes from elsewhere and crosses the ways of both.
    for (a, b) in turns.iter().flat_map(|a| turns.iter().map(move |b| (*a, *b))).filter(|(a, b)| ends[*a as usize].0 == ends[*b as usize].0 && a != b) {
        for c in turns.iter().filter(|c| ends[**c as usize].0 != ends[a as usize].0 && meet(**c, a) && meet(**c, b)) {
            for step in 0..60 {
                let (two, three) = ((step % 6) as f32 * 3.0 + 0.5, (step / 6) as f32 * 3.0 - 7.0);
                let one = two + 0.4;
                // How far each still is from where they meet the others.
                let left = |x: (u32, f32), y: u32| net.shared(x.0, y).0 - x.1;
                let to = [left((a, one), *c), left((b, two), *c), left((*c, three), a), left((*c, three), b)];
                // As only two of them would settle it, 2 would let 3 go and 3 would let 1 go, who has to wait for 2.
                if to.iter().any(|d| *d < 0.5) || to[1] <= to[3] || to[2] <= to[0] {
                    continue;
                }
                let cars = vec![longer(&net, car(&net, 1, a, one, 0.0)), car(&net, 2, b, two, 0.0), let_in(car(&net, 3, *c, three, 0.0))];
                let mut t = only(&net, cars);
                t.agree(&net, &[]);
                tried += 1;
                run(&mut t, &mut net, &city, 60.0, |_| ());
                assert!(t.holds.is_empty(), "all three are through, {a} {b} {c}: {:?} {:?}", t.holds, t.orders);
            }
        }
    }
    println!("{tried} threes");
    assert!(tried > 20);
}

/// Of two who come into one lane from two sides 2 is nearer to it but stands, and 1 comes fast. That 1 drives first closes no
/// circle, though 2 is ahead of them: 2 waits aside.
#[test]
fn whoever_can_no_longer_stop_drives_before_one_who_stands_nearer_to_their_lane() {
    let (city, mut net) = square();
    let ends: Vec<(u32, u32)> = net.paths.iter().map(|p| (p.from, p.to)).collect();
    let mut tried = 0;
    for (a, b, there, place) in pairs(&net) {
        if ends[a as usize].0 == ends[b as usize].0 || ends[a as usize].1 != ends[b as usize].1 {
            continue;
        }
        // 1 is 2 m from where it would have to wait, 2 half a metre.
        let (one, two) = (there.0 - 2.0, place.0 - 0.5);
        if one < 1.0 || two < 1.0 || net.paths[b as usize].len - two > net.paths[a as usize].len - one - 1.0 {
            continue;
        }
        let mut t = only(&net, vec![car(&net, 1, a, one, 6.0), car(&net, 2, b, two, 0.0)]);
        t.agree(&net, &[]);
        assert!(t.orders.len() == 1 && t.orders[0].first == 1, "{a} and {b}: {:?}", t.orders);
        tried += 1;
        run(&mut t, &mut net, &city, 60.0, |_| ());
        assert!(t.holds.is_empty(), "both are through, {a} {b}: {:?}", t.holds);
    }
    println!("{tried} twos");
    assert!(tried > 5);
}

/// 1 goes before 2 and 2 before 3, as agreed. 3 can no longer stop before the way of 1, who can: but if 1 waited they would all
/// stand there for good. Better that 3 stops as soon as it can.
#[test]
fn a_circle_is_opened_even_where_somebody_can_no_longer_stop_in_time() {
    let (city, mut net) = square();
    let all = pairs(&net);
    let lanes: Vec<u32> = net.paths.iter().map(|p| p.from).collect();
    let apart = |a: u32, b: u32| lanes[a as usize] != lanes[b as usize];
    let mut tried = 0;
    for (a, b, ..) in all.iter().filter(|p| apart(p.0, p.1)) {
        for (c, _, place, here) in all.iter().filter(|p| p.1 == *a && apart(p.0, *a) && apart(p.0, *b) && all.iter().any(|q| (q.0, q.1) == (*b, p.0))) {
            // 1 stands well before both others, 2 before 1 and 3, and 3 comes on fast towards 1.
            let (ab, ba, bc, cb) = (net.shared(*a, *b).0, net.shared(*b, *a).0, net.shared(*b, *c).0, net.shared(*c, *b).0);
            let (one, two, three) = (ab.min(here.0) - 4.0, ba.min(bc) - 4.0, place.0 - 1.5);
            if one < -8.0 || two < -8.0 || three + 25.0 / (2.0 * FIRM) + 1.0 > cb {
                continue;
            }
            let cars: Vec<Car> =
                [(*a, one, 0.0), (*b, two, 0.0), (*c, three, 5.0)].iter().zip(1..).map(|(p, id)| let_in(car(&net, id, p.0, p.1, p.2))).collect();
            if (1..3).any(|i| cars[..i].iter().any(|o| overlap(cars[i].body(), o.body()) > 0.0)) {
                continue;
            }
            let mut t = only(&net, cars);
            t.orders = vec![Order { first: 1, by: *a, then: 2, on: *b, at: ba }, Order { first: 2, by: *b, then: 3, on: *c, at: cb }];
            t.agree(&net, &[]);
            tried += 1;
            run(&mut t, &mut net, &city, 60.0, |_| ());
            assert!(t.holds.is_empty(), "all three are through: {:?} {:?}", t.holds, t.orders);
        }
    }
    println!("{tried} threes");
    assert!(tried > 20);
}

#[test]
fn however_many_are_let_in_at_once_they_all_get_through() {
    let (city, mut net) = square();
    let mut turns: Vec<u32> = pairs(&net).iter().map(|p| p.0).collect();
    turns.dedup();
    let mut rng = Rng::new(3);
    let (mut tried, mut most, mut stuck, mut deepest) = (0, 0, 0, 0.0f32);
    while tried < 400 {
        let mut cars: Vec<(u32, f32)> = vec![];
        for _ in 0..40 {
            let turn = turns[(rng.unit() * turns.len() as f32) as usize];
            let nose = rng.range(-10.0, 30.0).min(net.paths[turn as usize].len - 1.0);
            let other_lane = |c: &(u32, f32)| net.paths[c.0 as usize].from != net.paths[turn as usize].from;
            // Of each two, one can still stop before the place they share.
            let stops = |x: (u32, f32), y: u32| x.1 + 25.0 / (2.0 * FIRM) < net.shared(x.0, y).0;
            let fits = |c: &(u32, f32)| !net.clash(c.0, turn, false) || stops(*c, turn) || stops((turn, nose), c.0);
            if cars.len() < 8 && cars.iter().all(|c| other_lane(c) && fits(c)) {
                cars.push((turn, nose));
            }
        }
        let cars: Vec<Car> = cars.iter().zip(1..).map(|(p, id)| let_in(car(&net, id, p.0, p.1, 5.0))).collect();
        if cars.len() < 4 || (1..cars.len()).any(|i| cars[..i].iter().any(|b| overlap(cars[i].body(), b.body()) > 0.0)) {
            continue;
        }
        // Who has to wait, because the other no longer can. Where that goes round in a circle there is no way out.
        let soon = |x: &Car, y: &Car| front(&net, x, x.route[1]).unwrap() + 25.0 / (2.0 * FIRM) < net.shared(x.route[1], y.route[1]).0 + 0.5;
        let must = |x: &Car, y: &Car| net.clash(x.route[1], y.route[1], false) && soon(x, y) && !soon(y, x);
        let mut left: Vec<&Car> = cars.iter().collect();
        while let Some(k) = left.iter().position(|x| !left.iter().any(|y| must(x, y))) {
            left.remove(k);
        }
        if !left.is_empty() {
            stuck += 1;
            continue;
        }
        tried += 1;
        most = most.max(cars.len());
        let mut t = only(&net, cars);
        t.agree(&net, &[]);
        deepest = deepest.max(run(&mut t, &mut net, &city, 90.0, |_| ()));
        assert!(t.holds.is_empty(), "all of them are through: {:?} {:?}", t.holds, t.orders);
    }
    println!("{tried} times, {most} at the most, {deepest} m deep, {stuck} without a way out");
    assert_eq!(deepest, 0.0);
}

#[test]
fn who_is_past_a_line_by_no_fault_of_theirs_holds_up_only_who_can_stop() {
    let (_, net) = square();
    let all = pairs(&net);
    let (from, to) = (|t: u32| net.paths[t as usize].from, |t: u32| net.paths[t as usize].to);
    // 3 stands in the way of 1, who is still far off, and short of the place that the way of 2 goes over.
    let mut found = 0;
    for (one, me, there, here) in all.iter().filter(|p| from(p.0) != from(p.1)) {
        for (two, _, late, place) in all.iter().filter(|p| p.1 == *me && p.0 != *one && ![from(*me), from(*one)].contains(&from(p.0))) {
            let nose = here.0.max(0.0) + 1.0;
            // 1 and 2 have nothing to do with each other, and nobody follows another into one lane.
            if nose > place.0 - 1.0 || net.clash(*one, *two, false) || to(*one) == to(*two) || [to(*one), to(*two)].contains(&to(*me)) {
                continue;
            }
            found += 1;
            let agreed = |away: f32, orders: Vec<Order>| {
                let mut t = only(
                    &net,
                    vec![let_in(car(&net, 1, *one, there.0 - away, 6.0)), let_in(car(&net, 2, *two, late.0 - 20.0, 0.0)), car(&net, 3, *me, nose, 0.0)],
                );
                t.orders = orders;
                t.agree(&net, &[3]);
                t.orders.iter().map(|o| (o.first, o.then)).collect::<Vec<_>>()
            };
            assert_eq!(agreed(10.0, vec![]), [(3, 1), (2, 3)], "1 can stop in 6 m and waits, 3 waits for 2");
            assert_eq!(agreed(5.0, vec![]), [(1, 3), (2, 3)], "1 cannot stop in time, 3 stays where they are");
            assert_eq!(agreed(there.0 - there.1 - 6.0, vec![]), [(2, 3)], "1 is through");
            let old = Order { first: 1, by: *one, then: 3, on: *me, at: here.0 };
            assert_eq!(agreed(10.0, vec![old]), [(3, 1), (2, 3)], "whatever was agreed, 3 is in the way now and 1 can stop");
        }
    }
    println!("{found} threes");
    assert!(found > 0);
    // Two of them: only the second waits.
    let (a, b, ..) = *all.iter().find(|p| from(p.0) != from(p.1)).unwrap();
    let mut t = only(&net, vec![car(&net, 1, a, 0.5, 0.0), car(&net, 2, b, 0.5, 0.0)]);
    t.agree(&net, &[1, 2]);
    assert_eq!(t.orders.len(), 1);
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
    // Let in at green, but still at the line when it turns red.
    let green = (0..500).map(|k| f64::from(k) * 0.1).find(|t| net.phase(a, *t).unwrap() < 1.0).unwrap();
    (t.time, t.clock) = (green, 70.0);
    t.give_way(&net, &[]);
    assert_eq!(t.holds.len(), 1, "it is let in");
    (t.time, t.clock) = (red, 90.0);
    t.stop_at_lights(&net);
    t.give_way(&net, &[]);
    assert!(t.holds.is_empty(), "red takes that back");
    assert_eq!(t.cars[0].asked, 50.0, "and it is still the first");
}

#[test]
fn whoever_is_ahead_on_a_way_in_common_goes_first() {
    let (city, mut net) = side_streets();
    let (mut tried, mut wrong, mut deepest) = (0, 0, 0.0f32);
    for (one, two, there, here) in pairs(&net) {
        if net.paths[one as usize].from == net.paths[two as usize].from {
            continue;
        }
        // The first is a little way ahead of the second, on the same line, and neither was told anything.
        for k in 0..12 {
            let nose = here.0.max(0.0) + 6.0 + 5.0 * k as f32;
            let (at, off) = net.nearest(one, flat(net.at(two, nose)));
            let rear = at - SIZE[0][0];
            if nose + 9.0 > here.1.min(net.paths[two as usize].len)
                || off > 0.5
                || rear < there.0.max(0.0)
                || dot(net.along(one, at), net.along(two, nose)) < 0.98
            {
                continue;
            }
            let ahead = at + SIZE[0][0] + 3.0;
            let q = net.nearest(two, flat(net.at(one, ahead)));
            if ahead > there.1.min(net.paths[one as usize].len) - 1.0 || q.1 > 0.5 || (q.0 - nose - SIZE[0][0] - 3.0).abs() > 1.0 {
                continue;
            }
            tried += 1;
            let mut t = only(&net, vec![let_in(car(&net, 1, one, ahead, 5.0)), let_in(car(&net, 2, two, nose, 5.0))]);
            t.agree(&net, &[]);
            wrong += u32::from(t.orders.iter().any(|o| o.first == 2));
            deepest = deepest.max(run(&mut t, &mut net, &city, 30.0, |_| ()));
        }
    }
    println!("{tried} times one behind the other, {wrong} of them the wrong one first, {deepest} m deep");
    assert!(tried > 100);
    assert_eq!((wrong, deepest), (0, 0.0));
}

#[test]
fn whoever_is_still_in_one_crossing_is_let_into_the_next() {
    // Two crossings with so short a street between them that a car would have to brake if it had to leave the first one first.
    let side = |k: i64, x: f32| (vec![(10 + k, x, -200.0), (k, x, 0.0), (20 + k, x, 200.0)], 0);
    let (city, mut net) = town(&[(vec![(1, -200.0, 0.0), (2, 0.0, 0.0), (3, 32.0, 0.0), (4, 232.0, 0.0)], 0), side(2, 0.0), side(3, 32.0)], 5.5);
    let ahead = |t: &u32| net.paths[*t as usize].way == Way::Turn && net.paths[*t as usize].bend.abs() < 0.1;
    let next = |t: u32| (0..net.paths.len() as u32).filter(ahead).find(|n| net.paths[*n as usize].from == net.paths[t as usize].to);
    let first = (0..net.paths.len() as u32).filter(ahead).find(|t| next(*t).is_some()).unwrap();
    let second = next(first).unwrap();
    let mut c = car(&net, 1, first, -20.0, 8.0);
    c.route[3..5].copy_from_slice(&[second, net.paths[second as usize].to]);
    c.n = 5;
    let mut t = only(&net, vec![c]);
    let (mut both, mut slowest) = (false, f32::MAX);
    run(&mut t, &mut net, &city, 8.0, |t| {
        both |= [first, second].iter().all(|x| t.holds.iter().any(|h| h.turn == *x));
        slowest = slowest.min(t.cars[0].v);
    });
    println!("let into both at once: {both}, never slower than {slowest} m/s");
    assert!(both && slowest > 7.0);
}

/// Two ways into one lane run on top of each other in the end, and there either would do for a car. But only on its own is it
/// known to be behind whoever set out from the same line.
#[test]
fn everybody_stays_on_their_way_when_nothing_has_changed() {
    let (_, net) = side_streets();
    let (mut tried, mut astray) = (0, vec![]);
    for turn in (0..net.paths.len() as u32).filter(|t| net.paths[*t as usize].way == Way::Turn && !net.paths[*t as usize].closed) {
        let p = &net.paths[turn as usize];
        for nose in (1..(p.len + SIZE[0][0]) as u32).map(|m| m as f32) {
            // Off its line by a little, as after an earlier change.
            let mut t = only(&net, vec![car(&net, 1, turn, nose, 5.0)]);
            t.cars[0].shift = [0.2, -0.2, 0.0];
            t.cars[0].settle(&net);
            t.rebuilt(&net, &net.clone(), &mut Rng::new(1));
            let c = &t.cars[0];
            tried += 1;
            if front(&net, c, turn).is_none_or(|f| (f - nose).abs() > 0.1) {
                astray.push((turn, nose, c.route[0], c.route[1]));
            }
        }
    }
    println!("{tried} places, {} of them led astray: {:?}", astray.len(), &astray[..astray.len().min(6)]);
    assert!(tried > 1000 && astray.is_empty());
}

/// Whoever left the same stop line and is far ahead on another way does not hide who stands on this one.
#[test]
fn a_car_ahead_on_another_way_hides_nobody() {
    let (city, net) = square();
    let turns: Vec<u32> = (0..net.paths.len() as u32).filter(|t| net.paths[*t as usize].way == Way::Turn && !net.paths[*t as usize].closed).collect();
    let (mut tried, mut touched, mut worst) = (0, 0, 0.0f32);
    for (turn, other) in turns.iter().flat_map(|a| turns.iter().map(move |b| (*a, *b))) {
        let (p, q) = (&net.paths[turn as usize], &net.paths[other as usize]);
        let long = SIZE[0][0];
        if turn == other || p.from != q.from || q.len < p.len + long + 4.0 {
            continue;
        }
        // One creeps along the other way, one creeps in the lane this way leads to, and one comes at a good pace.
        let mut ahead = car(&net, 1, other, q.len - 1.0, 0.0);
        let mut stands = car(&net, 2, turn, p.len + long + 1.0, 0.0);
        (ahead.care, stands.care) = (0.02, 0.02);
        let mut t = only(&net, vec![ahead, stands, car(&net, 3, turn, 1.0, 6.0)]);
        let deep = run(&mut t, &mut net.clone(), &city, 6.0, |_| ());
        tried += 1;
        touched += u32::from(deep > 0.05);
        worst = worst.max(deep);
    }
    println!("{tried} times, touched {touched}, by up to {worst:.2} m");
    assert!(tried >= 8 && touched == 0);
}

/// Whoever is right ahead hides who is further on, also when a third one is ahead on another way from the same line.
#[test]
fn a_car_right_ahead_hides_who_is_further_on() {
    let (_, net) = square();
    let turns: Vec<u32> = (0..net.paths.len() as u32).filter(|t| net.paths[*t as usize].way == Way::Turn && !net.paths[*t as usize].closed).collect();
    let mut tried = 0;
    for (own, other) in turns.iter().flat_map(|a| turns.iter().map(move |b| (*a, *b))) {
        if own == other || net.paths[own as usize].from != net.paths[other as usize].from || net.paths[own as usize].len < 24.0 {
            continue;
        }
        // The third stands so near that it would slow 1 down more than 2 does, who drives.
        let end = net.paths[own as usize].len;
        let far = car(&net, 4, own, end + SIZE[0][0] + 0.5, 0.0);
        let cars = |more: Option<Car>| {
            [
                Some(let_in(car(&net, 1, own, end - 20.0, 6.0))),
                Some(let_in(car(&net, 2, own, end - 3.0, 6.0))),
                Some(let_in(car(&net, 3, other, end - 5.0, 6.0))),
                more,
            ]
        };
        let [with, without] = [Some(far), None].map(|f| {
            let mut t = only(&net, cars(f).into_iter().flatten().collect());
            // Whoever is off the lane is no longer on it: else 1 would find 2 there already, and never look at the other ways.
            for c in t.cars.iter_mut().filter(|c| c.s >= net.paths[c.route[0] as usize].len) {
                (c.s, c.n, c.granted) = (c.s - net.paths[c.route[0] as usize].len, c.n - 1, c.granted >> 1);
                c.route.copy_within(1.., 0);
            }
            t.sit(&net);
            t.drive(&net, 0, Sight { at: [0.0, 100.0, 0.0] }, &[])
        });
        assert_eq!(with, without, "1 follows 2, and 2 minds whoever stands beyond the crossing");
        tried += 1;
    }
    println!("{tried} twos");
    assert!(tried > 3);
}

/// In a tight turn the line from one bumper to the other points somewhere else than the way beneath the rear one. Whoever is not
/// found on the new streets is left standing in the middle of the road, and everybody drives through them.
#[test]
fn nobody_is_lost_in_a_tight_turn_when_nothing_has_changed() {
    let (mut tried, mut lost, mut astray) = (0, vec![], 0);
    for way in [15.0f32, 30.0, 45.0, 60.0, 90.0] {
        let (sin, cos) = way.to_radians().sin_cos();
        let end = |far: f32| (far * cos, far * sin);
        let sharp = vec![(1, 200.0, 0.0), (2, 0.0, 0.0), (3, end(200.0).0, end(200.0).1)];
        let (_, net) = town(&[(sharp, 0), (vec![(2, 0.0, 0.0), (4, -200.0, 0.0)], 0)], 3.0);
        for turn in (0..net.paths.len() as u32).filter(|t| net.paths[*t as usize].way == Way::Turn && !net.paths[*t as usize].closed) {
            for kind in 0..KINDS {
                let long = SIZE[kind][0];
                for nose in (1..(net.paths[turn as usize].len + long) as u32).map(|m| m as f32) {
                    let mut c = car(&net, 1, turn, nose, 3.0);
                    (c.kind, c.s) = (kind as u8, c.s + SIZE[0][0] - long);
                    let mut t = only(&net, vec![c]);
                    t.cars[0].settle(&net);
                    t.rebuilt(&net, &net.clone(), &mut Rng::new(1));
                    let c = &t.cars[0];
                    tried += 1;
                    if c.lost {
                        lost.push((way, kind, turn, nose));
                    } else if front(&net, c, turn).is_none_or(|f| (f - nose).abs() > 0.1) {
                        astray += 1;
                    }
                }
            }
        }
    }
    println!("{tried} places, lost at {}: {:?}, led astray at {astray}", lost.len(), &lost[..lost.len().min(6)]);
    assert!(tried > 1000 && lost.is_empty() && astray == 0);
}

#[test]
fn whoever_goes_round_twice_is_not_overlooked_the_second_time() {
    // A piece of street that leaves a crossing and comes back to it, so that one may drive round and round.
    let (city, mut net) = town(
        &[
            (vec![(1, -200.0, 0.0), (10, 0.0, 0.0), (11, 40.0, 0.0), (2, 200.0, 0.0)], 1),
            (vec![(11, 40.0, 0.0), (12, 40.0, 16.0), (13, 20.0, 16.0), (14, 0.0, 16.0), (10, 0.0, 0.0)], 1),
            (vec![(12, 40.0, 16.0), (3, 200.0, 16.0)], 0),
            (vec![(13, 20.0, 16.0), (4, 20.0, 200.0)], 0),
            (vec![(14, 0.0, 16.0), (5, -200.0, 16.0)], 0),
        ],
        3.0,
    );
    let turn = |net: &Net, t: u32| net.paths[t as usize].way == Way::Turn && !net.paths[t as usize].closed;
    let round = (0..net.paths.len() as u32)
        .find(|t| turn(&net, *t) && net.paths[*t as usize].from == net.paths[*t as usize].to)
        .expect("a way back into its own street");
    let lane = net.paths[round as usize].from;
    let mut met = 0;
    for other in
        (0..net.paths.len() as u32).filter(|t| turn(&net, *t) && net.clash(*t, round, false) && net.paths[*t as usize].from != lane).collect::<Vec<_>>()
    {
        for away in 0..12 {
            // Halfway round for the first time, and to go round once more.
            let mut one = car(&net, 1, round, 40.0, 5.0);
            (one.route[3], one.route[4], one.n) = (round, lane, 5);
            let mut t = only(&net, vec![one, car(&net, 2, other, -4.0 - 8.0 * away as f32, 5.0)]);
            let copy = net.clone();
            let deep = run(&mut t, &mut net, &city, 25.0, |t| {
                for c in &t.cars {
                    let (k, at) = c.route[..c.n].iter().enumerate().map(|(k, _)| (k, c.front() - c.begin(&copy, k))).take_while(|x| x.1 > 0.0).last().unwrap();
                    let on = c.route[k];
                    assert!(!turn(&copy, on) || t.holds.iter().any(|h| (h.car, h.turn) == (c.id, on)), "car {} is {at:.0} m along {on} and nobody knows", c.id);
                    met += usize::from(c.id == 1 && on == round && k == 0);
                }
            });
            assert_eq!(deep, 0.0, "{other}, {away}");
        }
    }
    assert!(met > 1000, "{met}");
}

/// One street with a side street, all of it `aside` metres to the north; `half` is half its width.
fn moved_aside(aside: f32, half: f32) -> (City, Net) {
    town(&[(vec![(1, -200.0, aside), (2, 0.0, aside), (3, 200.0, aside)], 0), (vec![(2, 0.0, aside), (4, 0.0, 200.0 + aside)], 0)], half)
}
/// A car on its own on the lane that leads east to the crossing, `s` metres along it.
fn eastward(net: &Net, kind: usize, s: f32, v: f32) -> Car {
    let turn =
        (0..net.paths.len() as u32).find(|t| net.paths[*t as usize].way == Way::Turn && net.at(*t, 0.0)[0] < -1.0 && net.at(*t, f32::MAX)[0] > 1.0).unwrap();
    let mut c = car(net, 1, turn, -20.0, v);
    (c.kind, c.s) = (kind as u8, s);
    c.settle(net);
    c
}

/// A street is drawn narrower or wider when the houses of the next block arrive, and its lanes move with it.
#[test]
fn whoever_finds_their_lane_moved_aside_goes_with_it() {
    let (_, before) = moved_aside(0.0, 3.0);
    for aside in [-6.0f32, -4.0, -3.0, -2.0, -1.0, 1.0, 2.0, 3.0, 4.0, 6.0] {
        let (_, net) = moved_aside(aside, 3.0);
        for kind in 0..KINDS {
            for (s, v) in [(30.0, 0.0), (100.0, 0.0), (100.0, 8.0)] {
                let c = eastward(&before, kind, s, v);
                let was = c.now;
                let mut t = only(&before, vec![c]);
                t.rebuilt(&before, &net, &mut Rng::new(1));
                let c = &t.cars[0];
                assert!(!c.lost, "a car of kind {kind} is lost when its lane moves by {aside} m");
                assert!(net.along(c.route[0], c.s)[0] > 0.9, "it drives against the others after {aside} m");
                assert!(dist(flat(c.now.pos), flat(was.pos)) < 0.01, "nobody jumps");
            }
        }
    }
}

/// Where no lane is left nearby a car cannot stay: nobody would mind it any more, and all would drive through it. It goes with
/// its street, seen or not.
#[test]
fn whoever_has_no_street_left_goes_with_it() {
    let street = |k: i64, y: f32| (vec![(10 * k, -200.0, y), (10 * k + 1, 200.0, y)], 0);
    let ((_, before), (city, mut net)) = (town(&[street(1, 0.0), street(2, 40.0)], 3.0), town(&[street(2, 40.0)], 3.0));
    let lane =
        |net: &Net, y: f32| (0..net.paths.len() as u32).find(|p| net.paths[*p as usize].way == Way::Lane && (net.at(*p, 0.0)[1] - y).abs() < 3.0).unwrap();
    let on = |id: u32, y: f32| {
        let turn = net_turn(&before, lane(&before, y));
        let mut c = car(&before, id, turn, -150.0, 6.0);
        c.n = 1;
        c
    };
    let mut t = only(&before, vec![on(1, 0.0), on(2, 40.0)]);
    let was = t.cars[1].now.pos;
    t.rebuilt(&before, &net, &mut Rng::new(1));
    t.step(&mut net, &city, Sight { at: [0.0, 20.0, 0.0] }, &[], &mut Rng::new(1), 1.0 / 30.0);
    assert!(!t.cars.iter().any(|c| c.id == 1), "its street is gone");
    let c = t.cars.iter().find(|c| c.id == 2).expect("the other one drives on");
    assert!(dist(flat(c.now.pos), flat(was)) < 0.5 && c.v > 5.0);
    // All of them gone, as when the only block there makes way before the next one is whole.
    // It had not chosen yet where to go at the end of its street.
    let (bare, mut none) = town(&[], 3.0);
    t.cars.iter_mut().for_each(|c| c.n = 1);
    t.rebuilt(&net, &none, &mut Rng::new(1));
    t.step(&mut none, &bare, Sight { at: [0.0, 20.0, 0.0] }, &[], &mut Rng::new(1), 1.0 / 30.0);
    assert!(t.cars.is_empty());
}

/// Whoever slides over to a lane that lies elsewhere now does not glide sideways: they move by half a metre a second more than
/// they drive at the most.
#[test]
fn nobody_glides_to_their_lane() {
    let (_, before) = moved_aside(0.0, 3.0);
    let mut most = 0.0f32;
    for aside in [1.0f32, 3.0, 6.0] {
        for v in [0.0f32, 3.0, 10.0] {
            let (city, mut net) = moved_aside(aside, 3.0);
            let mut t = only(&before, vec![eastward(&before, 0, 60.0, v)]);
            t.rebuilt(&before, &net, &mut Rng::new(1));
            for _ in 0..90 {
                let was = t.cars[0].now.pos;
                t.step(&mut net, &city, Sight { at: [0.0; 3] }, &[], &mut Rng::new(1), 1.0 / 30.0);
                most = most.max(dist(flat(t.cars[0].now.pos), flat(was)) * 30.0 - t.cars[0].v);
            }
        }
    }
    assert!((0.45..0.51).contains(&most), "{most} m/s more than they drove");
}

/// What is left of a change fades while a car drives. One that has to wait stood where its lane had been, often enough on the
/// other side of the road, and everybody drove through it.
#[test]
fn whoever_waits_beside_their_lane_comes_back_to_it() {
    let (_, before) = moved_aside(0.0, 3.0);
    let (city, mut net) = moved_aside(2.0, 3.0);
    let mut t = only(&before, vec![eastward(&before, 0, 100.0, 0.0)]);
    t.rebuilt(&before, &net, &mut Rng::new(1));
    let off = |t: &Traffic, net: &Net| net.nearest(t.cars[0].route[0], flat(t.cars[0].now.pos)).1;
    assert!(off(&t, &net) > 1.9, "it starts beside its lane");
    let nose = t.cars[0].at(&net, t.cars[0].front() + 1.0);
    let (mut rng, mut last) = (Rng::new(1), t.cars[0].now.pos);
    for _ in 0..12 * 30 {
        t.step(&mut net, &city, Sight { at: [0.0, 100.0, 0.0] }, &[Block { at: flat(nose), z: nose[2], r: 0.3, vel: P2::default() }], &mut rng, 1.0 / 30.0);
        assert!(dist(flat(t.cars[0].now.pos), flat(last)) < 0.03, "it does not jump");
        last = t.cars[0].now.pos;
    }
    assert!(t.cars[0].v < 0.1 && t.cars[0].still > 10.0, "somebody stands in front of it");
    assert!(off(&t, &net) < 0.15, "{} m beside its lane", off(&t, &net));
}
