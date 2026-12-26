//! Streets above and beneath each other: a tunnel goes down at its mouth, and lanes at one height never cross unseen.

mod common;
use common::*;
use uni_city::{Cell, City, Road};
use uni_life::math::*;
use uni_life::{Life, TICK};

/// An avenue from west to east and a street from south to north that passes it with no crossing between them, both in one ring. A
/// second ring leads from one end of the avenue to the other, so that it is driven also where the street is closed.
fn passing(cross: impl Fn(&mut Road)) -> City {
    let (frame, key) = frame();
    let mut cell = Cell::empty(&frame, key);
    let mut avenue = vec![road(&[(1, -300.0, 0.0), (2, 0.0, 0.0), (3, 300.0, 0.0)], 1, 6.0, 0)];
    avenue.push(road(&[(1, -300.0, 0.0), (11, -300.0, -200.0), (12, 0.0, -200.0), (13, 0.0, -90.0)], 2, 5.0, 0));
    avenue.push(road(&[(14, 0.0, 90.0), (15, 0.0, 200.0), (16, 300.0, 200.0), (3, 300.0, 0.0)], 2, 5.0, 0));
    avenue.push(road(&[(1, -300.0, 0.0), (17, -350.0, -260.0), (18, 350.0, -260.0), (3, 300.0, 0.0)], 2, 5.0, 0));
    let mut under = road(&[(13, 0.0, -90.0), (20, 0.0, -30.0), (21, 0.0, 30.0), (14, 0.0, 90.0)], 2, 5.0, 0);
    cross(&mut under);
    avenue.push(under);
    cell.roads = avenue;
    let mut city = City::default();
    city.add(cell);
    city
}

/// Five minutes with the player standing there.
fn drive(city: &City, at: P2, mut each: impl FnMut(P3, f32)) -> Seen {
    let player = [at[0], at[1], city.ground(at[0], at[1]).unwrap()];
    let mut life = Life::new(1);
    life.cells_changed(city);
    let mut seen = Seen::new();
    for t in 0..(300.0 / TICK) as usize {
        life.step(city, player, [0.0; 2], false, TICK);
        seen.look(&life, city, player, t % 10 == 0);
        life.drivers().for_each(|d| each(d.pos, d.speed));
    }
    assert!(seen.overlap <= 0.05, "cars overlap by {} m: {}", seen.overlap, seen.worst);
    assert!(seen.hit <= 0.05, "a moving car runs {} m into someone: {}", seen.hit, seen.struck);
    assert!(seen.standing < 75.0, "a car stood for {} s", seen.standing);
    seen
}

/// Beside the avenue, clear of everything.
const ASIDE: P2 = [40.0, -14.0];

#[test]
fn cars_go_down_into_a_tunnel_and_come_up_again() {
    // Often the map does not say how deep a tunnel lies.
    for level in [-1, 0] {
        // Beside it, and right on top of it.
        for at in [ASIDE, [0.0, -14.0]] {
            beneath(&passing(|r| (r.tunnel, r.level) = (true, level)), at);
        }
    }
}

/// A tunnel on the second level down has to pass beneath those on the first.
#[test]
fn a_tunnel_two_levels_down_lies_deeper() {
    let city = passing(|r| (r.tunnel, r.level) = (true, -2));
    let ground = city.ground(0.0, 0.0).unwrap();
    let mut deepest = 0.0f32;
    drive(&city, ASIDE, |p, _| deepest = deepest.max(ground - p[2]));
    assert!(deepest > 9.0, "{deepest} m down");
}

/// The map often cuts a tunnel into pieces, and one in the middle has no mouth of its own.
#[test]
fn a_tunnel_in_pieces_goes_down_as_one_in_one_piece() {
    let whole = passing(|r| (r.tunnel, r.level) = (true, -1));
    let mut cell = whole.cells().next().unwrap().clone();
    let all = cell.roads.pop().unwrap();
    // Shorter than the way down.
    let ends = [(13, -90.0), (20, -65.0), (21, -40.0), (22, 40.0), (23, 65.0), (14, 90.0)];
    for (k, w) in ends.windows(2).enumerate() {
        let mut piece = all.clone();
        // Pieces that are alike would be joined again.
        piece.half_width = [5.0, 4.0][k % 2];
        piece.points = w.iter().map(|e| [0.0, e.1, 0.0]).collect();
        piece.nodes = w.iter().map(|e| e.0).collect();
        cell.roads.push(piece);
    }
    let mut city = City::default();
    city.add(cell);
    beneath(&city, ASIDE);
    let ground = city.ground(0.0, 0.0).unwrap();
    let mut on_the_way = 0;
    drive(&city, ASIDE, |p, _| {
        // Thirty metres in, half of the way down.
        if p[0].abs() < 6.0 && (58.0..62.0).contains(&p[1].abs()) {
            on_the_way += 1;
            assert!((2.0..4.0).contains(&(ground - p[2])), "{p:?} is {} m down", ground - p[2]);
        }
    });
    assert!(on_the_way > 100, "{on_the_way} on the way down");
}

/// Forty metres are too short to get beneath the avenue. The avenue stays, and the tunnel is the one that is not driven.
#[test]
fn a_tunnel_too_short_to_go_deep_is_not_driven_and_the_street_above_it_is() {
    // The avenue is no more than a side street here, so that nothing but the tunnel's being one speaks for it.
    let city = passing(|r| {
        (r.tunnel, r.level, r.class) = (true, -1, 1);
        r.points = vec![[0.0, -20.0, 0.0], [0.0, 20.0, 0.0]];
        r.nodes = vec![13, 14];
    });
    let mut cell = city.cells().next().unwrap().clone();
    cell.roads[0].class = 2;
    // The streets on both sides reach up to its mouths.
    cell.roads[1].points.last_mut().unwrap()[1] = -20.0;
    cell.roads[2].points[0][1] = 20.0;
    let mut city = City::default();
    city.add(cell);
    let (mut avenue, mut tunnel) = (0, 0);
    drive(&city, ASIDE, |p, _| {
        avenue += usize::from(p[1].abs() < 6.0 && p[0].abs() < 100.0 && p[0].abs() > 6.0);
        tunnel += usize::from(p[0].abs() < 4.0 && (7.0..12.0).contains(&p[1].abs()));
    });
    assert!(avenue > 2000 && tunnel == 0, "{avenue} on the avenue, {tunnel} in the tunnel");
}

fn beneath(city: &City, at: P2) {
    let ground = city.ground(0.0, 0.0).unwrap();
    let (mut deep, mut mouth, mut on_avenue) = (0, 0, 0);
    let seen = drive(city, at, |p, speed| {
        if p[0].abs() < 6.0 && p[1].abs() < 20.0 && p[2] < ground - 1.0 {
            deep += 1;
            assert!(p[2] < ground - 4.0, "{p:?} is not deep enough under the avenue");
            assert!(speed > 3.0, "{p:?} waits under the avenue");
        } else if p[1].abs() < 6.0 && p[0].abs() < 100.0 {
            on_avenue += 1;
            assert!((p[2] - ground).abs() < 0.3, "{p:?} is not on the avenue");
        }
        // A car still shows in the first metres.
        if p[0].abs() < 6.0 && (88.0..90.0).contains(&p[1].abs()) {
            mouth += 1;
            assert!(p[2] > ground - 0.3, "{p:?} falls into the mouth");
        }
    });
    assert!(deep > 500 && mouth > 50 && on_avenue > 2000, "{deep} beneath, {mouth} at a mouth, {on_avenue} on the avenue");
    assert!(seen.fewest >= 15, "only {} cars", seen.fewest);
}

#[test]
fn a_flyover_that_is_still_too_low_is_not_driven_on() {
    // Two metres up over the avenue: a car would take the roof off another.
    let city = passing(|r| {
        (r.bridge, r.level) = (true, 1);
        for i in [1, 2] {
            r.points[i][2] += 2.0;
        }
    });
    let (mut over, mut beneath) = (0, 0);
    drive(&city, ASIDE, |p, _| {
        if p[0].abs() < 6.0 && p[1].abs() < 5.0 {
            *(if p[2] > city.ground(0.0, 0.0).unwrap() + 1.0 { &mut over } else { &mut beneath }) += 1;
        }
    });
    assert!(over == 0 && beneath > 500, "{over} on the flyover, {beneath} beneath it");
}

#[test]
fn a_flyover_that_is_high_enough_is() {
    let city = passing(|r| {
        (r.bridge, r.level) = (true, 1);
        for i in [1, 2] {
            r.points[i][2] += 5.5;
        }
    });
    let mut over = 0;
    drive(&city, ASIDE, |p, _| over += usize::from(p[0].abs() < 6.0 && p[1].abs() < 5.0 && p[2] > city.ground(0.0, 0.0).unwrap() + 5.0));
    assert!(over > 500, "{over} on the flyover");
}

/// On top of the ramp somebody stands in the way of a car that has not gone deep enough yet. It waits, and hurts nobody.
#[test]
fn nobody_is_hurt_who_stands_over_the_mouth() {
    let city = passing(|r| (r.tunnel, r.level) = (true, -1));
    let (mut life, at) = (Life::new(1), [-2.5, -70.0]);
    life.cells_changed(&city);
    let player = [at[0], at[1], city.ground(at[0], at[1]).unwrap()];
    let mut seen = Seen::new();
    for t in 0..(120.0 / TICK) as usize {
        life.step(&city, player, [0.0; 2], false, TICK);
        seen.look(&life, &city, player, t % 10 == 0);
    }
    assert!(seen.overlap <= 0.05, "cars overlap by {} m: {}", seen.overlap, seen.worst);
    assert!(seen.hit <= 0.05, "a moving car runs {} m into someone: {}", seen.hit, seen.struck);
}

#[test]
fn a_car_under_the_ground_or_on_a_bridge_overhead_is_out_of_reach() {
    let city = passing(|_| {});
    let mut life = Life::new(1);
    life.cells_changed(&city);
    for (up, there) in [(-6.0, false), (-3.0, false), (0.0, true), (0.4, true), (5.5, false)] {
        let player = [40.0, -100.0, city.ground(40.0, -100.0).unwrap()];
        life.give_car(uni_life::Mover { pos: [40.0, -98.0, player[2] + up], heading: 0.0, pitch: 0.0, kind: 1.0, paint: 0, phase: 0.0 });
        assert_eq!(life.take_car(player, 4.5).is_some(), there, "{up} m up");
        life = Life::new(1);
        life.cells_changed(&city);
    }
}

/// Two metres up a walk over the avenue would lead through the cars on it. High enough, people do walk there.
#[test]
fn nobody_walks_where_cars_drive_through_the_deck() {
    let with_pavements = |up| {
        passing(|r| {
            (r.bridge, r.level) = (true, 1);
            for i in [1, 2] {
                r.points[i][2] += up;
            }
        })
    };
    let cities: [(&str, &dyn Fn(f32) -> City); 2] = [("a flyover", &with_pavements), ("a foot bridge", &|up| with_a_street_on_foot(up, 0.0))];
    for (what, city) in cities {
        for (up, open) in [(2.0, false), (5.5, true)] {
            let city = city(up);
            let ground = city.ground(0.0, 0.0).unwrap();
            let (mut over, mut along) = (0, 0);
            for seed in 1..4 {
                let mut life = Life::new(seed);
                life.cells_changed(&city);
                for _ in 0..(200.0 / TICK) as usize {
                    life.step(&city, [ASIDE[0], ASIDE[1], ground], [0.0; 2], false, TICK);
                    over += life.walkers().filter(|w| w.pos[0].abs() < 8.0 && w.pos[1].abs() < 5.0 && w.pos[2] > ground + 1.0).count();
                    along += life.walkers().filter(|w| (15.0..60.0).contains(&w.pos[0].abs()) && (6.0..9.0).contains(&w.pos[1].abs())).count();
                }
            }
            assert_eq!(over > 0, open, "{over} times somebody on {what} {up} m over the avenue");
            // Nobody drives on what is closed, so it closes nothing itself.
            assert!(along > 500, "{along} times somebody on the pavements of the avenue, {what} {up} m over it");
        }
    }
}

/// The other way round: cars on a bridge two metres over an alley would drive through the heads of the people there.
#[test]
fn nobody_walks_beneath_a_bridge_that_is_too_low_for_them() {
    for (up, open) in [(2.0, false), (5.5, true), (0.0, true)] {
        let city = with_a_street_on_foot(0.0, up);
        let ground = city.ground(0.0, 0.0).unwrap();
        let mut there = 0;
        for seed in 1..4 {
            let mut life = Life::new(seed);
            life.cells_changed(&city);
            for _ in 0..(200.0 / TICK) as usize {
                life.step(&city, [ASIDE[0], ASIDE[1], ground], [0.0; 2], false, TICK);
                // Before and behind the avenue: on its own pavements people walk along it.
                there += life.walkers().filter(|w| w.pos[0].abs() < 1.5 && (12.0..60.0).contains(&w.pos[1].abs())).count();
            }
        }
        // With no bridge at all it is a street like others, and one crosses it.
        assert_eq!(there > 0, open, "{there} times somebody in the alley, {up} m under the avenue");
    }
}

/// The avenue, so high over the ground there, and across it a street for people on foot, so high over the ground.
fn with_a_street_on_foot(high: f32, avenue: f32) -> City {
    let (frame, key) = frame();
    let mut cell = Cell::empty(&frame, key);
    cell.roads.push(road(&[(1, -300.0, 0.0), (4, -100.0, 0.0), (2, 0.0, 0.0), (5, 100.0, 0.0), (3, 300.0, 0.0)], 1, 6.0, 0));
    cell.roads.push(road(&[(1, -300.0, 0.0), (11, -300.0, -200.0), (12, 0.0, -200.0), (13, 300.0, -200.0), (3, 300.0, 0.0)], 2, 5.0, 0));
    cell.roads.push(road(&[(1, -300.0, 0.0), (14, -300.0, 200.0), (15, 0.0, 200.0), (16, 300.0, 200.0), (3, 300.0, 0.0)], 2, 5.0, 0));
    if avenue > 0.0 {
        (cell.roads[0].bridge, cell.roads[0].level) = (true, 1);
        cell.roads[0].points[1..4].iter_mut().for_each(|p| p[2] += avenue);
    }
    let mut foot = road(&[(12, 0.0, -200.0), (20, 0.0, -30.0), (21, 0.0, 30.0), (15, 0.0, 200.0)], uni_city::FOOT, 2.0, 0);
    if high > 0.0 {
        (foot.bridge, foot.level) = (true, 1);
        foot.points[1..3].iter_mut().for_each(|p| p[2] += high);
    }
    cell.paths.push(foot);
    let mut city = City::default();
    city.add(cell);
    city
}
