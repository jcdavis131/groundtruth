//! The network of streets is kept to the blocks around the player and made a little at a time.
mod common;
use common::*;
use uni_city::{Cell, CellKey, City, Frame};
use uni_life::math::*;
use uni_life::{Life, TICK};

/// A block that many blocks east and north of the first, with one street through its middle each way.
fn cell(east: i32, north: i32) -> Cell {
    let (frame, key): (Frame, CellKey) = frame();
    let key = CellKey { cx: key.cx + east, cy: key.cy + north };
    let mut cell = Cell::empty(&frame, key);
    let [w, s, e, n] = cell.area.bounds;
    let (x, y, id) = ((w + e) * 0.5, (s + n) * 0.5, 10 * (i64::from(east) + 50 * i64::from(north) + 5000));
    cell.roads.push(road(&[(-1, w, y), (id, x, y), (-1, e, y)], 2, 4.2, 0));
    cell.roads.push(road(&[(-1, x, s), (id, x, y), (-1, x, n)], 2, 4.2, 0));
    cell
}
fn city(blocks: &[(i32, i32)]) -> City {
    let mut city = City::default();
    blocks.iter().for_each(|b| city.add(cell(b.0, b.1)));
    city
}
/// Seconds a picture stands.
const PICTURE: f32 = 1.0 / 60.0;

/// Tends until nothing is left to do, and says how many calls that took.
fn settle(life: &mut Life, city: &City, player: P3) -> usize {
    (1..9999).find(|_| life.tend(city, player, PICTURE)).expect("it comes to an end")
}
fn lanes(life: &Life) -> usize {
    life.counts().lanes
}
fn whole(blocks: &[(i32, i32)]) -> usize {
    let mut life = Life::new(1);
    life.cells_changed(&city(blocks));
    lanes(&life)
}

#[test]
fn made_in_steps_the_traffic_is_the_same() {
    for city in [town(), austin()] {
        let [mut a, mut b] = [Life::new(5), Life::new(5)];
        a.cells_changed(&city);
        let steps = settle(&mut b, &city, [8.0, 60.0, 0.0]);
        assert!(steps > 1, "in {steps} steps");
        assert_eq!(a.counts(), b.counts());
        for _ in 0..1800 {
            a.step(&city, [8.0, 60.0, 0.0], [0.0; 2], false, TICK);
            b.step(&city, [8.0, 60.0, 0.0], [0.0; 2], false, TICK);
        }
        assert!(a.movers().len() > 20 && a.movers() == b.movers());
    }
}

#[test]
fn only_the_blocks_around_the_player_count() {
    let mut life = Life::new(1);
    let mut city = city(&[(0, 0), (1, 0)]);
    settle(&mut life, &city, [0.0; 3]);
    assert_eq!(lanes(&life), whole(&[(0, 0), (1, 0)]), "the next block begins 500 m away");
    for far in [(2, 0), (0, 2), (-2, -2)] {
        city.add(cell(far.0, far.1));
        assert!(life.tend(&city, [0.0; 3], PICTURE), "a block further away is no work");
    }
    assert!(life.tend(&city, [f32::NAN, 0.0, 0.0], PICTURE), "a player who is nowhere is near nothing");
    // 90 m east the third block is 1411 m away still; 910 m east it is 591 m away.
    assert!(life.tend(&city, [90.0, 0.0, 0.0], PICTURE));
    settle(&mut life, &city, [910.0, 0.0, 0.0]);
    assert_eq!(lanes(&life), whole(&[(0, 0), (1, 0), (2, 0)]));
    // Behind the player it is no reason to begin again: it goes with the next one that comes, once it is 900 m away.
    for (x, kept) in [(610.0, true), (590.0, false)] {
        let (mut life, mut city) = (Life::new(1), self::city(&[(0, 0), (1, 0), (2, 0)]));
        settle(&mut life, &city, [910.0, 0.0, 0.0]);
        assert!(life.tend(&city, [x, 0.0, 0.0], PICTURE), "nothing to do {x} m east");
        assert_eq!(lanes(&life), whole(&[(0, 0), (1, 0), (2, 0)]));
        city.add(cell(0, 1));
        settle(&mut life, &city, [x, 0.0, 0.0]);
        let mut left = vec![(0, 0), (1, 0), (0, 1)];
        left.extend(kept.then_some((2, 0)));
        assert_eq!(lanes(&life), whole(&left), "{x} m east");
    }
}

#[test]
fn what_was_begun_is_finished_though_more_keeps_coming() {
    let all = austin_cells();
    // Calls until the second block has its streets, with nothing or with another block coming at every fifth of them.
    let calls = |others: &[Cell]| {
        let (mut life, mut city, mut others) = (Life::new(1), City::default(), others.iter());
        city.add(all[0].clone());
        settle(&mut life, &city, [0.0; 3]);
        let one = lanes(&life);
        city.add(all[1].clone());
        for call in 1..999 {
            // The player never stands still either.
            life.tend(&city, [call as f32, 0.0, 0.0], PICTURE);
            if lanes(&life) > one {
                others.for_each(|c| city.add(c.clone()));
                settle(&mut life, &city, [0.0; 3]);
                return (call, lanes(&life));
            }
            if call % 5 == 0 {
                others.next().into_iter().for_each(|c| city.add(c.clone()));
            }
        }
        panic!("the block that came first never gets its streets");
    };
    let ((alone, _), (among, lanes)) = (calls(&[]), calls(&all[2..]));
    assert!(alone > 10 && among == alone, "{among} calls with more blocks coming, {alone} without");
    let mut life = Life::new(1);
    let mut whole = City::default();
    all.into_iter().for_each(|c| whole.add(c));
    settle(&mut life, &whole, [0.0; 3]);
    assert_eq!(lanes, self::lanes(&life), "in the end all have theirs");
}

#[test]
fn a_slow_device_gets_the_streets_as_soon_as_a_fast_one() {
    let city = austin();
    let seconds = |rate: f32| {
        let mut life = Life::new(5);
        (1..9999).find(|_| life.tend(&city, [8.0, 60.0, 0.0], 1.0 / rate)).expect("it comes to an end") as f32 / rate
    };
    let usual = seconds(60.0);
    for rate in [15.0, 30.0, 144.0] {
        let took = seconds(rate);
        assert!((took / usual - 1.0).abs() < 0.25, "{took} s at {rate} pictures a second, {usual} s at 60");
    }
    assert!(Life::new(5).tend(&city, [8.0, 60.0, 0.0], f32::INFINITY), "all at once before the first picture");
}

#[test]
fn the_old_network_stays_until_the_next_is_whole() {
    let all = austin_cells();
    let (mut city, mut life) = (City::default(), Life::new(3));
    city.add(all[0].clone());
    settle(&mut life, &city, [0.0; 3]);
    for _ in 0..900 {
        life.step(&city, [0.0; 3], [0.0; 2], false, TICK);
    }
    let (before, cars) = (life.counts(), life.drivers().count());
    all[1..].iter().for_each(|c| city.add(c.clone()));
    let mut steps = 0;
    let at = |life: &Life| life.drivers().map(|c| (c.id, flat(c.pos), c.speed)).collect::<Vec<_>>();
    loop {
        let was = at(&life);
        let done = life.tend(&city, [0.0; 3], PICTURE);
        // Taking over moves nobody either.
        for (id, p, _) in &was {
            assert!(at(&life).iter().any(|c| c.0 == *id && dist(c.1, *p) < 0.01), "car {id} was moved");
        }
        if done {
            break;
        }
        assert_eq!((life.counts().lanes, life.counts().turns), (before.lanes, before.turns), "step {steps}");
        life.step(&city, [0.0; 3], [0.0; 2], false, TICK);
        steps += 1;
    }
    assert!(steps > 20 && cars > 10, "{steps} steps, {cars} cars");
    assert!(lanes(&life) > before.lanes);
}

#[test]
fn a_block_that_goes_comes_back_or_changes_on_the_way_does_no_harm() {
    let mut life = Life::new(1);
    let key = |east: i32| cell(east, 0).key;
    let mut town = city(&[(0, 0), (1, 0), (-1, 0)]);
    assert!(!life.tend(&town, [0.0; 3], PICTURE));
    // Gone while its streets were being read.
    town.remove(key(1));
    settle(&mut life, &town, [0.0; 3]);
    assert_eq!(lanes(&life), whole(&[(0, 0), (-1, 0)]));
    // The same block again, with one street less than before.
    let mut fewer = cell(-1, 0);
    fewer.roads.pop();
    town.add(fewer);
    assert!(!life.tend(&town, [0.0; 3], PICTURE), "a block loaded again is read again");
    settle(&mut life, &town, [0.0; 3]);
    assert!(lanes(&life) < whole(&[(0, 0), (-1, 0)]));
    // One more while another is being joined: both are in when there is nothing left to do.
    town.add(cell(1, 0));
    assert!(!life.tend(&town, [0.0; 3], PICTURE));
    let before = lanes(&life);
    town.add(cell(0, 1));
    settle(&mut life, &town, [0.0; 3]);
    assert_eq!(lanes(&life) - before, whole(&[(0, 0), (1, 0), (-1, 0), (0, 1)]) - whole(&[(0, 0), (-1, 0)]));
    // Everything gone.
    town.remove(key(0));
    town.remove(key(1));
    town.remove(cell(0, 1).key);
    town.remove(key(-1));
    settle(&mut life, &town, [0.0; 3]);
    assert_eq!(lanes(&life), 0);
}

#[test]
fn a_network_of_a_block_that_has_changed_is_never_used() {
    let all = austin_cells();
    let town = |second: &Cell| {
        let mut city = City::default();
        city.add(all[0].clone());
        city.add(second.clone());
        city
    };
    let mut city = town(&all[1]);
    let calls = settle(&mut Life::new(1), &city, [0.0; 3]);
    let mut life = Life::new(1);
    assert!((1..calls).all(|_| !life.tend(&city, [0.0; 3], PICTURE)));
    // At the last moment the second block is loaded again, with half as many streets.
    let mut fewer = all[1].clone();
    fewer.roads.truncate(all[1].roads.len() / 2);
    city.add(fewer.clone());
    assert!(!life.tend(&city, [0.0; 3], PICTURE) && lanes(&life) == 0, "the streets of the block that was there before");
    settle(&mut life, &city, [0.0; 3]);
    let mut fresh = Life::new(1);
    fresh.cells_changed(&town(&fewer));
    assert_eq!(lanes(&life), lanes(&fresh));
}

#[test]
fn the_order_in_which_blocks_arrive_changes_nothing() {
    let after = |blocks: &[(i32, i32)]| {
        let (city, mut life) = (city(blocks), Life::new(7));
        settle(&mut life, &city, [30.0, 30.0, 0.0]);
        for _ in 0..900 {
            life.step(&city, [30.0, 30.0, 0.0], [0.0; 2], false, TICK);
        }
        life.movers().to_vec()
    };
    let one = after(&[(0, 0), (1, 0), (-1, 0), (0, 1)]);
    assert!(one.len() > 10 && one == after(&[(0, 1), (0, 0), (-1, 0), (1, 0)]));
}
