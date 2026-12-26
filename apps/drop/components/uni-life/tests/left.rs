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
    let mut both = [[0; 2]; 2];
    for seed in 1..13 {
        watch(&city, [border, 30.0], seed, 300.0, 75.0, |life| {
            for (k, sum) in both.iter_mut().enumerate() {
                let [n, right] = sides(life, &city, |p| (20.0..200.0).contains(&((p[0] - border) * [-1.0, 1.0][k])));
                *sum = [sum[0] + n, sum[1] + right];
            }
        });
    }
    let [[here, here_right], [there, there_right]] = both;
    assert!(here > 500 && here_right == here, "{here_right} of {here} on the right on this side");
    assert!(there > 500 && there_right == 0, "{there_right} of {there} on the right beyond");
}
