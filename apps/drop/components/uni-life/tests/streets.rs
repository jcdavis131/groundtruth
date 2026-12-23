//! Places and situations beyond the middle of the first cell: other parts of Austin, bridges, the player's own car.

mod common;
use common::*;
use uni_city::{Cell, City};
use uni_life::math::*;
use uni_life::{Life, TICK};

fn all_austin() -> City {
    let mut city = City::default();
    austin_cells().into_iter().for_each(|c| city.add(c));
    city
}

/// Five minutes each at places with merged crossings, bridges and streets that run into each other.
fn five_minutes(at: P2) {
    let city = all_austin();
    // On foot off the carriageway, or a queue behind the player would be right.
    let mut at = at;
    while beside(&city, at, 0.0).1 < 1.0 {
        at[0] += 1.0;
    }
    let player = [at[0], at[1], city.ground(at[0], at[1]).unwrap()];
    for seed in 1..4 {
        let mut life = Life::new(seed);
        life.cells_changed(&city);
        let mut seen = Seen::new();
        for t in 0..(300.0 / TICK) as usize {
            life.step(&city, player, [0.0; 2], false, TICK);
            seen.look(&life, &city, player, t % 10 == 0);
        }
        println!(
            "{at:?} seed {seed}: longest wait {:.1} s, overlap {:.3}, person {:.3}, off tarmac {:.2}, swing {:.2}, in walls {}, fewest {}",
            seen.standing, seen.overlap, seen.hit, seen.outside, seen.swing, seen.in_wall, seen.fewest
        );
        assert!(seen.overlap <= 0.05, "cars overlap by {} m: {}", seen.overlap, seen.worst);
        assert!(seen.hit <= 0.05, "a moving car runs {} m into someone: {}", seen.hit, seen.struck);
        // At 90 s a car is taken away once out of sight, so a wait near that may hide a deadlock.
        assert!(seen.standing < 75.0, "a car stood for {} s", seen.standing);
        assert!(seen.outside < 0.75, "a car's middle was {} m off the tarmac", seen.outside);
        assert!(seen.swing < 0.75, "a car turned {} rad in a metre", seen.swing);
        assert!(seen.in_wall == 0 && seen.jump < 0.02 && seen.nearest_birth >= 119.0, "{seen:?}");
        assert!(seen.fewest >= 30, "only {} cars", seen.fewest);
    }
}
#[test]
fn austin_south_west() {
    five_minutes([-350.0, -350.0]);
}
#[test]
fn austin_west() {
    five_minutes([-500.0, 0.0]);
}
#[test]
fn austin_north() {
    five_minutes([0.0, 400.0]);
}
#[test]
fn austin_east() {
    five_minutes([400.0, 0.0]);
}

/// Found by trying forty places: a van and a car met in the sharp bend of a narrow street and touched by 0.11 m.
#[test]
fn oncoming_cars_clear_each_other_in_a_sharp_bend() {
    let city = all_austin();
    let (mut deepest, mut worst, mut met) = (0.0, String::new(), 0);
    for (at, seeds) in [([-458.5705, -201.03616], 38..44), ([-527.90344, 167.25342], 25..31)] {
        let player = [at[0], at[1], city.ground(at[0], at[1]).unwrap()];
        for seed in seeds {
            let mut life = Life::new(seed);
            life.cells_changed(&city);
            let mut seen = Seen::new();
            for _ in 0..(150.0 / TICK) as usize {
                life.step(&city, player, [0.0; 2], false, TICK);
                seen.look(&life, &city, player, false);
                met += usize::from(life.drivers().filter(|d| dist(flat(d.pos), [-482.0, 29.0]) < 6.0).count() > 1);
            }
            if seen.overlap > deepest {
                (deepest, worst) = (seen.overlap, seen.worst);
            }
        }
    }
    println!("{met} looks at two cars in the bend, deepest {deepest:.3}");
    assert!(met > 50, "{met}");
    assert!(deepest <= 0.05, "cars overlap by {deepest} m: {worst}");
}

/// A street on a deck 7 m up in the middle, and another passing beneath.
fn bridge() -> City {
    let (frame, key) = frame();
    let mut cell = Cell::empty(&frame, key);
    let mut deck = road(&[(1, -300.0, 0.0), (2, -150.0, 0.0), (3, -60.0, 0.0), (4, 60.0, 0.0), (5, 150.0, 0.0), (6, 300.0, 0.0)], 1, 6.0, 0);
    (deck.bridge, deck.level) = (true, 1);
    for (i, z) in [(1, 1.0), (2, 7.0), (3, 7.0), (4, 1.0)] {
        deck.points[i][2] = z;
    }
    cell.roads.push(deck);
    cell.roads.push(road(&[(1, -300.0, 0.0), (11, -300.0, -200.0), (12, 0.0, -200.0), (13, 0.0, 200.0), (14, 300.0, 200.0), (6, 300.0, 0.0)], 2, 5.0, 0));
    let mut city = City::default();
    city.add(cell);
    city
}

#[test]
fn people_walk_on_the_bridge_and_under_it() {
    let city = bridge();
    let mut life = Life::new(1);
    life.cells_changed(&city);
    let (mut up, mut down) = (0, 0);
    for _ in 0..3000 {
        life.step(&city, [20.0, -150.0, 0.0], [0.0; 2], false, TICK);
        for w in life.walkers().filter(|w| w.pos[1].abs() < 8.0) {
            if (15.0..50.0).contains(&w.pos[0].abs()) {
                up += 1;
                assert!((w.pos[2] - 7.2).abs() < 0.2, "{w:?} is not on the deck");
            } else if w.pos[0].abs() < 7.0 && w.pos[2] < 4.0 {
                down += 1;
                assert!(w.pos[2] < 0.3, "{w:?} is not on the ground");
            }
        }
    }
    assert!(up > 1000 && down > 500, "{up} on the bridge, {down} under it");
}

#[test]
fn cars_on_a_bridge_do_not_stop_for_the_player_beneath() {
    let city = bridge();
    let mut life = Life::new(1);
    life.cells_changed(&city);
    let mut over = 0;
    for _ in 0..5400 {
        life.step(&city, [0.0, -3.0, 0.0], [0.0; 2], false, TICK);
        for d in life.drivers().filter(|d| d.pos[0].abs() < 60.0 && d.pos[2] > 5.0) {
            over += 1;
            assert!(d.speed > 3.0, "{d:?} brakes for someone 7 m below");
        }
    }
    assert!(over > 1000, "{over} on the bridge");
}

#[test]
fn people_go_round_the_players_slow_car() {
    let city = town();
    let (mut inside, mut met) = (0, 0);
    for seed in 0..6 {
        let mut life = Life::new(seed);
        life.cells_changed(&city);
        let mut y = -190.0;
        while y < 190.0 {
            y += 2.0 * TICK;
            life.step(&city, [7.1, y, 0.2], [0.0, 2.0], true, TICK);
            for w in life.walkers() {
                let (dx, dy) = ((w.pos[0] - 7.1).abs(), (w.pos[1] - y).abs());
                met += u32::from(dx < 3.0 && dy < 4.0);
                inside += u32::from(dx < 0.7 && dy < 2.1);
            }
        }
    }
    println!("{met} looks at someone beside the car, {inside} inside it");
    assert!(met > 1000, "{met}");
    assert!(inside * 100 < met, "{inside} of {met} looks found someone inside the player's car");
}

/// Walks up to a parked car from the pavement and sits in it: it lies along the kerb, not across the street.
#[test]
fn a_car_just_taken_does_not_block_the_street() {
    let city = town();
    let (mut tried, mut passed) = (0, 0);
    for seed in 0..8 {
        let mut life = Life::new(seed);
        life.cells_changed(&city);
        let start = [-205.0, -60.0, 0.0];
        life.step(&city, start, [0.0; 2], false, TICK);
        let parked = life.movers().iter().filter(|m| m.kind < 10.0 && m.phase == 0.0);
        // On a street with cars parked on one side, mid block.
        let Some(m) = parked.copied().find(|m| (m.pos[0] + 207.4).abs() < 0.3 && m.pos[1].rem_euclid(105.0) > 30.0 && m.pos[1].rem_euclid(105.0) < 75.0) else {
            continue;
        };
        for _ in 0..30 {
            life.step(&city, [m.pos[0] + 2.0, m.pos[1], 0.2], [-1.4, 0.0], false, TICK);
        }
        let took = life.take_car(m.pos, 1.0).expect("the parked car");
        assert_eq!(took.pos, m.pos);
        tried += 1;
        for t in 0..3600 {
            life.step(&city, took.pos, [0.0; 2], true, TICK);
            for d in life.drivers().filter(|d| t > 300 && (d.pos[0] + 210.0).abs() < 4.0 && (d.pos[1] - took.pos[1]).abs() < 14.0) {
                assert!(d.still < 5.0, "{d:?} is held up by a car at the kerb at {:?}", took.pos);
                passed += 1;
            }
        }
    }
    assert!(tried >= 2 && passed > 100, "{tried} tried, {passed} looks at cars passing");
}

#[test]
fn nothing_is_left_when_every_cell_is_gone() {
    let mut city = town();
    let mut life = Life::new(3);
    life.cells_changed(&city);
    life.step(&city, [8.0, 60.0, 0.0], [0.0; 2], false, TICK);
    assert!(life.movers().len() > 100);
    city.remove(frame().1);
    life.cells_changed(&city);
    for _ in 0..30 {
        life.step(&city, [5000.0, 60.0, 0.0], [0.0; 2], false, TICK);
    }
    assert!(life.movers().is_empty(), "{} movers with no street loaded", life.movers().len());
}

/// Swings the legs as the page does and follows the foot on the ground.
#[test]
fn a_planted_foot_does_not_slide() {
    let city = town();
    let mut life = Life::new(22);
    life.cells_changed(&city);
    let (mut slid, mut walked) = (0.0f32, 0.0f32);
    let mut was: std::collections::BTreeMap<u32, uni_life::Mover> = Default::default();
    for _ in 0..600 {
        life.step(&city, [8.0, 60.0, 0.0], [0.0; 2], false, TICK);
        let folk: Vec<_> = life.walkers().map(|w| w.id).zip(life.movers().iter().filter(|m| m.kind == 10.0).copied()).collect();
        for (id, now) in folk {
            let Some(then) = was.insert(id, now) else { continue };
            let d = dist(flat(then.pos), flat(now.pos));
            // At a steady walk, straight on.
            if !(0.036..0.054).contains(&d) || turn(then.heading, now.heading).abs() > 0.01 {
                continue;
            }
            let foot = |m: &uni_life::Mover, leg: f32| uni_life::HIP * (leg * 0.52 * (m.phase * std::f32::consts::TAU).sin()).sin();
            slid += [1.0, -1.0].map(|k| (foot(&now, k) - foot(&then, k) + d).abs()).into_iter().fold(f32::MAX, f32::min);
            walked += d;
        }
    }
    println!("planted feet slid {slid:.1} m in {walked:.0} m walked");
    assert!(walked > 500.0);
    assert!(slid < 0.08 * walked, "planted feet slid {slid} m in {walked} m");
}

#[test]
fn far_off_coordinates_are_left_out() {
    let (frame, key) = frame();
    let mut cell = Cell::empty(&frame, key);
    cell.roads.push(road(&[(1, 0.0, 0.0), (2, 1.5e5, 0.0)], 1, 6.0, 0));
    cell.roads.push(road(&[(3, 0.0, 20.0), (4, 200.0, 20.0)], 1, f32::INFINITY, 0));
    let mut city = City::default();
    city.add(cell);
    let mut life = Life::new(0);
    life.cells_changed(&city);
    assert!(life.counts().lanes == 2, "{:?}", life.counts());
    life.step(&city, [0.0; 3], [f32::MAX, f32::MAX], true, 1.0);
    assert!(life.movers().iter().all(|m| m.pos.iter().all(|v| v.is_finite())));
}

/// The player drives straight over a crossing at 4 m/s without giving way. Drivers must see it coming; a car that has
/// already stopped short may still be driven into, so this counts seeds instead of asking for none.
#[test]
fn drivers_see_the_players_car_coming_over_a_crossing() {
    let city = town();
    let mut struck = vec![];
    for seed in 200..360 {
        let mut life = Life::new(seed);
        life.cells_changed(&city);
        let mut y = -80.0;
        let mut deepest = 0.0f32;
        for t in 0..1000 {
            let v = if (300..900).contains(&t) { 4.0 } else { 0.0 };
            y += v * TICK;
            life.step(&city, [3.0, y, 0.06], [0.0, v], true, TICK);
            for d in life.drivers().filter(|d| t >= 300 && d.speed > 0.5) {
                let [l, w] = uni_life::car_size(d.kind).unwrap();
                deepest = deepest.max(overlap(([3.0, y], 0.0, 2.35, 0.92), (flat(d.pos), d.heading, l * 0.5, w * 0.5)));
            }
        }
        if deepest > 0.05 {
            struck.push((seed, deepest));
        }
    }
    println!("{} of 160 seeds: {struck:?}", struck.len());
    assert!(struck.len() <= 3 && struck.iter().all(|s| s.1 < 0.5), "{struck:?}");
}

/// INTERFACES.md promises no more than 90 cars, also to a player who keeps swapping cars.
#[test]
fn swapping_cars_does_not_add_to_them() {
    let city = town();
    let mut life = Life::new(4);
    life.cells_changed(&city);
    let at = [0.0, 0.0, 60.0];
    let (mut most, mut swaps) = (0, 0);
    for _ in 0..40 {
        // A car standing in traffic, not one at the kerb: its place in the traffic is filled again.
        let standing = life.drivers().find(|d| d.kind < 3 && d.speed < 0.1).map(|d| d.pos);
        let took = standing.and_then(|p| life.take_car(p, 0.1));
        for _ in 0..(4.0 / TICK) as usize {
            life.step(&city, at, [0.0; 2], false, TICK);
        }
        if let Some(car) = took {
            life.give_car(car);
            swaps += 1;
        }
        most = most.max(life.movers().iter().filter(|m| m.kind < 10.0).count());
    }
    println!("at most {most} cars over {swaps} swaps");
    assert!(swaps > 10 && most > 70 && most <= 90, "{most} cars over {swaps} swaps");
}
