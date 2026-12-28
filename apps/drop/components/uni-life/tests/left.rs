//! Places where everybody drives on the left, and the border between them and the others.

mod common;
use common::*;
use uni_city::{Cell, City, Frame};
use uni_life::math::*;
use uni_life::{Life, TICK};

/// Austin and its neighbours, on the left where `left` says so of a block's place, counted from the middle one.
fn austin_on_the_left(left: impl Fn(i32, i32) -> bool) -> City {
    let mut city = City::default();
    let cells = austin_cells();
    let home = cells[0].key;
    for mut c in cells {
        c.left = left(c.key.cx - home.cx, c.key.cy - home.cy);
        city.add(c);
    }
    city
}

/// What one sees of that Austin in a mirror, on flat ground: one-way streets and crossings made for driving on the left.
fn austin_in_a_mirror() -> City {
    let cells = austin_cells();
    let home = cells[0].key;
    let [lat, lon] = home.centre();
    let frame = Frame::new(lat, lon);
    let mut city = City::default();
    for mut real in cells {
        real.key.cx = 2 * home.cx - real.key.cx;
        let mut cell = Cell::empty(&frame, real.key);
        (cell.roads, cell.buildings, cell.crossings) = (real.roads, real.buildings, real.crossings);
        for p in cell.roads.iter_mut().flat_map(|r| &mut r.points) {
            *p = [-p[0], p[1], 0.0];
        }
        for ring in cell.buildings.iter_mut().flat_map(|b| &mut b.rings) {
            ring.iter_mut().for_each(|p| p[0] = -p[0]);
            ring.reverse();
        }
        for c in &mut cell.crossings {
            c.axis = -c.axis;
            c.nodes.iter_mut().for_each(|n| n.1[0] = -n.1[0]);
        }
        cell.left = true;
        city.add(cell);
    }
    city
}

/// Cars on lanes of streets with two ways: how many were seen, and how many of them right of the middle.
fn sides(life: &Life, city: &City, among: impl Fn(P2) -> bool) -> [usize; 2] {
    let mut out = [0; 2];
    for c in life.drivers().filter(|c| c.on_lane && among(flat(c.pos))) {
        if let (_, _, Some(right)) = beside(city, flat(c.pos), c.heading)
            && right.abs() > 0.3
        {
            out[0] += 1;
            out[1] += usize::from(right > 0.0);
        }
    }
    out
}

/// Seconds of traffic round a place, with everything that must hold anywhere.
fn watch(city: &City, at: P2, seed: u32, seconds: f32, longest: f32, mut each: impl FnMut(&Life)) -> Seen {
    let mut at = at;
    while beside(city, at, 0.0).1 < 1.0 {
        at[0] += 1.0;
    }
    let player = [at[0], at[1], city.ground(at[0], at[1]).unwrap()];
    let mut life = Life::new(seed);
    life.cells_changed(city);
    let mut seen = Seen::new();
    for t in 0..(seconds / TICK) as usize {
        life.step(city, player, [0.0; 2], false, TICK);
        seen.look(&life, city, player, t % 10 == 0);
        if t % 10 == 0 {
            each(&life);
        }
    }
    println!(
        "{at:?} seed {seed}: longest wait {:.1} s, overlap {:.3}, person {:.3}, off tarmac {:.2}, swing {:.2}, in walls {}, fewest {}, buses {}",
        seen.standing, seen.overlap, seen.hit, seen.outside, seen.swing, seen.in_wall, seen.fewest, seen.buses
    );
    assert!(seen.overlap <= 0.05, "cars overlap by {} m: {}", seen.overlap, seen.worst);
    assert!(seen.hit <= 0.05, "a moving car runs {} m into someone: {}", seen.hit, seen.struck);
    assert!(seen.standing < longest, "a car stood for {} s", seen.standing);
    assert!(seen.outside < 0.75, "a car's middle was {} m off the tarmac", seen.outside);
    assert!(seen.swing < 0.75, "a car turned {} rad in a metre", seen.swing);
    assert!(seen.in_wall == 0 && seen.jump < 0.02 && seen.nearest_birth >= 119.0, "{seen:?}");
    seen
}

#[test]
fn everybody_keeps_left_and_nobody_is_hurt() {
    everybody_keeps_left(&austin_in_a_mirror(), 1.0, 75.0);
}

/// The one-way streets are not made for it, so that some wait longer; the hills are real.
#[test]
fn also_where_the_streets_are_made_for_the_right() {
    everybody_keeps_left(&austin_on_the_left(|_, _| true), -1.0, 92.0);
}

fn everybody_keeps_left(city: &City, west: f32, longest: f32) {
    let mut all = [0; 2];
    for (at, seed) in [([0.0, 0.0], 1), ([west * 350.0, -350.0], 2), ([west * 500.0, 0.0], 3), ([0.0, 400.0], 1), ([west * -400.0, 0.0], 2)] {
        let seen = watch(city, at, seed, 300.0, longest, |life| {
            let [n, right] = sides(life, city, |_| true);
            all = [all[0] + n, all[1] + right];
        });
        assert!(seen.fewest >= 30, "only {} cars", seen.fewest);
    }
    assert!(all[0] > 10_000 && all[1] == 0, "{} of {} cars on the right", all[1], all[0]);
}

/// A border runs along the edge of the first block: from there on east they drive on the left.
#[test]
fn at_a_border_each_keeps_to_the_side_of_the_country_it_is_in() {
    let city = austin_on_the_left(|east, _| east > 0);
    let border = city.cells().filter(|c| !c.left).map(|c| c.area.bounds[2]).fold(f32::MIN, f32::max);
    let (mut here, mut there) = ([0; 2], [0; 2]);
    for seed in 1..4 {
        watch(&city, [border - 20.0, 0.0], seed, 200.0, 92.0, |life| {
            // The street a car changes sides on belongs to one of the two, up to the crossing at its end.
            for (sum, [n, right]) in [(&mut here, sides(life, &city, |p| p[0] < border - 150.0)), (&mut there, sides(life, &city, |p| p[0] > border + 150.0))] {
                *sum = [sum[0] + n, sum[1] + right];
            }
        });
    }
    println!("right of the middle: {} of {} on this side, {} of {} beyond", here[1], here[0], there[1], there[0]);
    assert!(here[0] > 500 && here[1] == here[0], "{} of {} on the right on this side of the border", here[1], here[0]);
    assert!(there[0] > 500 && there[1] == 0, "{} of {} on the right beyond it", there[1], there[0]);
}

/// A street that runs on over the border with no crossing there: each stretch keeps to the side of its own block.
#[test]
fn on_a_street_over_the_border_the_side_changes_at_the_border() {
    let (frame, home) = frame();
    let mut cells = [Cell::empty(&frame, home), Cell::empty(&frame, uni_city::CellKey { cx: home.cx + 1, ..home })];
    let border = cells[0].area.bounds[2];
    for (cell, (far, corner, out)) in cells.iter_mut().zip([(1, 11, -250.0), (3, 12, 250.0)]) {
        cell.roads.push(road(&[(far, border + out, 0.0), (2, border, 0.0)], 2, 5.0, 0));
        cell.roads.push(road(&[(far, border + out, 0.0), (corner, border + out, -150.0), (13, border, -150.0)], 2, 5.0, 0));
    }
    cells[1].left = true;
    let mut city = City::default();
    cells.into_iter().for_each(|c| city.add(c));
    let (mut both, mut askew) = ([[0; 2]; 2], 0.0_f32);
    for seed in 1..13 {
        watch(&city, [border, 30.0], seed, 300.0, 75.0, |life| {
            askew = life.drivers().filter(|c| dist(flat(c.pos), [border, 0.0]) < 20.0).map(|c| c.heading.cos().abs()).fold(askew, f32::max);
            for (k, sum) in both.iter_mut().enumerate() {
                let [n, right] = sides(life, &city, |p| (20.0..200.0).contains(&((p[0] - border) * [-1.0, 1.0][k])));
                *sum = [sum[0] + n, sum[1] + right];
            }
        });
    }
    let [[here, here_right], [there, there_right]] = both;
    assert!(here > 500 && here_right == here, "{here_right} of {here} on the right on this side");
    assert!(there > 500 && there_right == 0, "{there_right} of {there} on the right beyond");
    println!("the most a car is askew where it changes sides: {askew:.2}");
    assert!((0.05..0.35).contains(&askew), "a car changes sides at a slant of {askew}");
}

/// A round trip over the border and back, 500 m by 150 m, bent by `bend` degrees where it crosses the first time.
/// `oneway`: on this side of the border and beyond, 1 where all go round the same way, 0 where some come the other way.
/// `sides`: who drives on the left there. With it the place where it crosses.
fn round_trip(class: u8, half: f32, bend: f32, oneway: [i8; 2], sides: [bool; 2]) -> (City, P2) {
    let (frame, home) = frame();
    let mut cells = [Cell::empty(&frame, home), Cell::empty(&frame, uni_city::CellKey { cx: home.cx + 1, ..home })];
    let border = cells[0].area.bounds[2];
    let (y, back) = (250.0 * bend.to_radians().tan(), if bend < 0.0 { 150.0 } else { -150.0 });
    cells[0].roads.push(road(&[(1, border - 250.0, 0.0), (2, border, 0.0)], class, half, oneway[0]));
    cells[1].roads.push(road(&[(2, border, 0.0), (3, border + 250.0, y)], class, half, oneway[1]));
    cells[0].roads.push(road(&[(1, border - 250.0, 0.0), (11, border - 250.0, back), (13, border, back)], class, half, -oneway[0]));
    cells[1].roads.push(road(&[(13, border, back), (12, border + 250.0, back), (3, border + 250.0, y)], class, half, -oneway[1]));
    let mut city = City::default();
    for (mut c, left) in cells.into_iter().zip(sides) {
        c.left = left;
        city.add(c);
    }
    (city, [border, 0.0])
}

/// People on the pavement walk on round the bend and not straight across the street, where they and the cars would wait for each other.
#[test]
fn nobody_waits_for_ever_in_a_bend_at_the_border() {
    let (mut longest, mut cars, mut people) = ((0.0, String::new()), 0, 0);
    for sides in [[false, true], [true, false]] {
        for (half, bend) in [(2.6, 25.0), (2.6, -25.0), (3.0, 35.0), (3.6, 25.0), (3.6, -25.0)] {
            let (city, at) = round_trip(3, half, bend, [0, 0], sides);
            let player = [at[0], at[1] - 30.0_f32.copysign(bend), 0.0];
            for seed in 1..9 {
                let mut life = Life::new(seed);
                life.cells_changed(&city);
                for _ in 0..(200.0 / TICK) as usize {
                    life.step(&city, player, [0.0; 2], false, TICK);
                    cars += life.drivers().filter(|c| dist(flat(c.pos), at) < 14.0).count();
                    people += life.walkers().filter(|w| dist(flat(w.pos), at) < 14.0).count();
                    let here = life.drivers().filter(|c| dist(flat(c.pos), at) < 25.0).map(|c| c.still).fold(0.0, f32::max);
                    if here > longest.0 {
                        longest = (here, format!("half {half} bend {bend} left {sides:?} seed {seed}"));
                    }
                }
            }
        }
    }
    let [cars, people] = [cars, people].map(|n| n as f32 * TICK);
    println!("longest wait at the border: {:.1} s, {}; {cars:.0} s with a car there, {people:.0} s with somebody on foot", longest.0, longest.1);
    assert!(cars > 1000.0 && people > 1000.0, "too few to tell: {cars} s, {people} s");
    assert!(longest.0 < 9.0, "a car stood for {} s: {}", longest.0, longest.1);
}

/// Where all go one way nobody has to cross over: the cars take the bend as they do anywhere, and leave the pavement to the people.
#[test]
fn no_car_cuts_a_one_way_bend_at_the_border() {
    for sides in [[false, true], [true, false]] {
        for bend in [25.0, 35.0, -35.0] {
            let (city, at) = round_trip(2, 5.0, bend, [1, 1], sides);
            let player = [at[0], at[1] - 30.0_f32.copysign(bend), 0.0];
            let (mut seen, mut people) = (Seen::new(), 0);
            for seed in 1..5 {
                let mut life = Life::new(seed);
                life.cells_changed(&city);
                for t in 0..(150.0 / TICK) as usize {
                    life.step(&city, player, [0.0; 2], false, TICK);
                    seen.look(&life, &city, player, t % 10 == 0);
                    people += life.walkers().filter(|w| dist(flat(w.pos), at) < 14.0).count();
                }
            }
            let people = people as f32 * TICK;
            println!("bend {bend}, left {sides:?}: person {:.2} m, longest wait {:.1} s, {people:.0} s with somebody on foot", seen.hit, seen.standing);
            assert!(people > 100.0, "too few to tell: {people} s");
            assert!(seen.hit <= 0.05, "bend {bend}, left {sides:?}: a car runs {} m into someone: {}", seen.hit, seen.struck);
            // Nobody changes sides there, so the border takes no more room than any other joint: with more, cars wait for minutes.
            assert!(seen.standing < 9.0, "bend {bend}, left {sides:?}: a car waits for {} s", seen.standing);
        }
    }
}

/// On a one-way street with three lanes each car stays in its own, though the lanes are counted from the other side beyond the border.
/// Also in a sharp bend, where only the outermost lanes have one that suits them best. (There the last corner of the round trip leaves one lane in use.)
#[test]
fn no_car_changes_lanes_at_the_border_of_a_one_way_street() {
    for (bend, sides) in [0.0, 45.0].iter().flat_map(|b| [[false, true], [true, false], [false, false], [true, true]].map(|s| (*b, s))) {
        let (city, at) = round_trip(2, 5.0, bend, [1, 1], sides);
        let (sin, cos) = f32::to_radians(bend).sin_cos();
        let (mut seen, mut over, mut lanes) = (std::collections::HashMap::new(), 0, [0; 3]);
        for seed in 1..5 {
            let mut life = Life::new(seed);
            life.cells_changed(&city);
            for _ in 0..(200.0 / TICK) as usize {
                life.step(&city, [at[0], -30.0, 0.0], [0.0; 2], false, TICK);
                for c in life.drivers() {
                    // How far along the street beyond the border, and how far to its left there.
                    let [x, y] = sub(flat(c.pos), at);
                    let (far, side) = (x * cos + y * sin, y * cos - x * sin);
                    if (-40.0..-20.0).contains(&x) && y.abs() < 5.0 {
                        seen.insert((seed, c.id), y);
                    } else if (25.0..60.0).contains(&far)
                        && side.abs() < 5.0
                        && let Some(before) = seen.remove(&(seed, c.id))
                    {
                        over += 1;
                        lanes[((before + 5.0) / 3.4) as usize] += 1;
                        assert!((side - before).abs() < 0.5, "bend {bend}, left {sides:?}, seed {seed}: from {before} to {side}");
                    }
                }
            }
        }
        println!("bend {bend}, left {sides:?}: {over} cars over the border, by lane {lanes:?}");
        assert!(over > 20 && (bend > 0.0 || lanes.iter().all(|n| *n > 0)), "bend {bend}, left {sides:?}: only {over} cars, by lane {lanes:?}");
    }
}

/// Where a street with one way goes on with two beyond the border, or the other way round, the cars get over to their side.
#[test]
fn from_one_way_into_two_ways_the_side_changes_too() {
    for (oneway, left) in [[1, 0], [0, 1]].into_iter().flat_map(|o| [[false, true], [true, false]].map(|s| (o, s))) {
        let (city, at) = round_trip(3, 3.0, 0.0, oneway, left);
        let mut both = [[0; 2]; 2];
        for seed in 1..5 {
            watch(&city, [at[0], 20.0], seed, 200.0, 75.0, |life| {
                for (k, sum) in both.iter_mut().enumerate().filter(|(k, _)| oneway[*k] == 0) {
                    let [n, right] = sides(life, &city, |p| (20.0..200.0).contains(&((p[0] - at[0]) * [-1.0, 1.0][k])));
                    *sum = [sum[0] + n, sum[1] + right];
                }
            });
        }
        println!("one way {oneway:?}, left {left:?}: {both:?}");
        let k = usize::from(oneway[0] != 0);
        assert!(both[k][0] > 200, "too few to tell: {both:?}");
        assert_eq!(both[k][1], if left[k] { 0 } else { both[k][0] }, "one way {oneway:?}, left {left:?}: {both:?}");
    }
}
