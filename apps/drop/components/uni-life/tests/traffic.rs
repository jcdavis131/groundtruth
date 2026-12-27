mod common;
use common::*;
use uni_city::{Cell, CellKey, City};
use uni_life::math::*;
use uni_life::{Life, TICK};

/// Bodies may touch by this much. See `ten_minutes`: what is measured is far less.
const TOUCH: f32 = 0.05;

fn ten_minutes(name: &str, city: &City, seed: u32, player: P3) -> Seen {
    let mut life = Life::new(seed);
    life.cells_changed(city);
    let mut seen = Seen::new();
    for t in 0..(600.0 / TICK) as usize {
        life.step(city, player, [0.0; 2], false, TICK);
        seen.look(&life, city, player, t % 10 == 0);
    }
    println!("{name}: {:?}\n{seen:?}", life.counts());
    seen
}

/// The same saved reply cut into every cell it reaches, so real streets run over real cell borders.
/// A player drives round while cells come and go.
#[test]
fn austin_from_a_moving_car_while_cells_come_and_go() {
    let cells = austin_cells();
    assert!(cells.len() >= 3);
    let mut city = City::default();
    city.add(cells[0].clone());
    let mut life = Life::new(17);
    life.cells_changed(&city);
    let mut seen = Seen::new();
    let ring: Vec<P2> = (0..=720)
        .map(|i| {
            let (s, c) = (i as f32 * 0.5_f32.to_radians()).sin_cos();
            [170.0 * s, 170.0 * c - 60.0]
        })
        .collect();
    let mut last = ring[0];
    for t in 0..(240.0 / TICK) as usize {
        if t % 450 == 449 {
            let k = 1 + (t / 450) % (cells.len() - 1);
            if city.cell(cells[k].key).is_some() {
                city.remove(cells[k].key)
            } else {
                city.add(cells[k].clone())
            }
            life.cells_changed(&city);
        }
        let x = t as f32 / 10.0;
        let (i, f) = (x as usize % 720, x.fract());
        let at = [lerp(ring[i][0], ring[i + 1][0], f), lerp(ring[i][1], ring[i + 1][1], f)];
        let vel = mul(sub(at, last), 1.0 / TICK);
        last = at;
        // Above the roofs, so that it is no obstacle: this test is about the traffic itself.
        life.step(&city, [at[0], at[1], 60.0], vel, false, TICK);
        seen.look(&life, &city, [at[0], at[1], 60.0], false);
    }
    println!("{:?} {seen:?}", life.counts());
    assert!(seen.overlap <= TOUCH, "{} {}", seen.overlap, seen.worst);
    assert!(seen.hit <= TOUCH, "{} {}", seen.hit, seen.struck);
    assert!(seen.jump < 0.02 && seen.nearest_birth > 115.0 && seen.standing < 90.0, "{seen:?}");
}

/// Thirty seeds, three minutes each. Slow, so asked for by name.
fn sweep(name: &str, city: &City, player: P3) {
    let (mut overlap, mut hit, mut standing) = (0.0f32, 0.0f32, 0.0f32);
    for seed in 100..130 {
        let mut life = Life::new(seed);
        life.cells_changed(city);
        let mut seen = Seen::new();
        for _ in 0..(180.0 / TICK) as usize {
            life.step(city, player, [0.0; 2], false, TICK);
            seen.look(&life, city, player, false);
        }
        if seen.overlap > TOUCH || seen.hit > TOUCH {
            println!("{name} seed {seed}: hit {} {} overlap {} {}", seen.hit, seen.struck, seen.overlap, seen.worst);
        }
        (overlap, hit, standing) = (overlap.max(seen.overlap), hit.max(seen.hit), standing.max(seen.standing));
    }
    println!("passed {name}: 30 seeds, worst overlap {overlap}, person {hit}, standing {standing}");
    assert!(overlap <= TOUCH && hit <= TOUCH && standing < 60.0);
}

#[test]
#[ignore = "a sweep over seeds, for release builds"]
fn sweep_town() {
    sweep("town", &town(), [8.0, 60.0, 0.0]);
}

#[test]
#[ignore = "a sweep over seeds, for release builds"]
fn sweep_austin() {
    sweep("austin", &austin(), [6.0, 0.0, 0.0]);
}

/// The player's car creeps up the wide street and stops in it: those behind must not run into it.
#[test]
fn traffic_keeps_off_the_players_car() {
    let city = town();
    let (mut deepest, mut queued) = (0.0f32, false);
    for seed in 60..64 {
        let mut life = Life::new(seed);
        life.cells_changed(&city);
        let mut y = -80.0;
        for t in 0..3600 {
            let v = if (300..900).contains(&t) { 4.0 } else { 0.0 };
            y += v * TICK;
            life.step(&city, [3.0, y, 0.06], [0.0, v], true, TICK);
            let own = ([3.0, y], 0.0, 2.35, 0.92);
            for d in life.drivers() {
                // Cars already there when the player appears are not at fault.
                if t < 300 {
                    continue;
                }
                let [l, w] = uni_life::car_size(d.kind).unwrap();
                let body = (flat(d.pos), d.heading, l * 0.5, w * 0.5);
                if d.speed > 0.5 {
                    deepest = deepest.max(overlap(own, body));
                }
                queued |= d.still > 3.0 && (d.pos[0] - 3.0).abs() < 0.5 && (0.0..15.0).contains(&(y - d.pos[1]));
            }
        }
    }
    assert!(queued, "nobody queued behind the player");
    assert!(deepest <= TOUCH, "a moving car ran {deepest} m into the player's");
}

fn sound(seen: &Seen) {
    assert!(seen.overlap <= TOUCH, "cars overlap by {} m: {}", seen.overlap, seen.worst);
    assert!(seen.hit <= TOUCH, "a moving car runs {} m into someone: {}", seen.hit, seen.struck);
    assert!(seen.standing < 60.0, "a car stood for {} s", seen.standing);
    assert!(seen.off_road < 4.0, "a car on a lane was {} m from the middle of its road", seen.off_road);
    assert!(seen.outside < 0.6, "a car's middle was {} m off the carriageway in a crossing", seen.outside);
    assert!(seen.right > 0.0, "a car was {} m right of the centre line", seen.right);
    assert!(seen.jump < 0.02, "a car jumped {} m", seen.jump);
    assert!(seen.swing < 0.75, "a car turned {} rad in a metre", seen.swing);
    assert!(seen.nearest_birth >= 119.0, "something came or went in sight {} m away", seen.nearest_birth);
}

#[test]
fn ten_minutes_in_a_town() {
    let city = town();
    let seen = ten_minutes("town", &city, 7, [8.0, 60.0, 0.0]);
    sound(&seen);
    assert!(seen.fewest >= 30, "only {} cars", seen.fewest);
    // On average cars must keep moving: at least 3 m/s over everything, waits included.
    assert!(seen.driven / (600.0 * seen.fewest as f32) > 3.0, "{} m driven", seen.driven);
    assert!(seen.crossings > 50 && seen.in_wall == 0, "{} crossings, {} in walls", seen.crossings, seen.in_wall);
}

#[test]
fn ten_minutes_in_austin() {
    let city = austin();
    let seen = ten_minutes("austin", &city, 3, [6.0, 0.0, city.ground(6.0, 0.0).unwrap()]);
    sound(&seen);
    assert!(seen.fewest >= 30, "only {} cars", seen.fewest);
    assert!(seen.driven / (600.0 * seen.fewest as f32) > 3.0, "{} m driven", seen.driven);
}

#[test]
fn same_seed_same_traffic_at_any_frame_rate() {
    let city = town();
    let run = |seed: u32, dt: f32, n: usize| {
        let mut life = Life::new(seed);
        life.cells_changed(&city);
        for _ in 0..n {
            life.step(&city, [8.0, 60.0, 0.0], [0.0; 2], false, dt);
        }
        (life.drivers().map(|d| (d.id, d.pos, d.heading)).collect::<Vec<_>>(), life.walkers().map(|w| (w.id, w.pos)).collect::<Vec<_>>())
    };
    let a = run(5, 1.0 / 64.0, 64 * 60);
    assert!(a.0.len() > 20 && a.1.len() > 50);
    assert_eq!(a, run(5, 1.0 / 64.0, 64 * 60));
    assert_eq!(a, run(5, 1.0 / 128.0, 128 * 60));
    assert_ne!(a, run(6, 1.0 / 64.0, 64 * 60));
}

/// One long street over a cell border: the halves carry different ids for the cut.
fn halves() -> (Cell, Cell) {
    let (frame, key) = frame();
    let mut a = Cell::empty(&frame, key);
    let mut other = key;
    other.cx += 1;
    let mut b = Cell::empty(&frame, other);
    let x = a.area.bounds[2];
    a.roads.push(road(&[(1, x - 400.0, 0.0), (2, x - 200.0, 0.0), (-1, x, 0.0)], 1, 6.0, 0));
    a.roads.push(road(&[(2, x - 200.0, 0.0), (3, x - 200.0, 150.0)], 2, 5.0, 0));
    b.roads.push(road(&[(-9, x, 0.0), (5, x + 200.0, 0.0), (6, x + 400.0, 0.0)], 1, 6.0, 0));
    (a, b)
}

#[test]
fn cars_drive_on_over_a_cell_border_and_stay_put_when_it_appears() {
    let (a, b) = halves();
    let x = a.area.bounds[2];
    let mut city = City::default();
    city.add(a);
    let mut life = Life::new(1);
    life.cells_changed(&city);
    let player = [x - 150.0, 20.0, 0.0];
    let mut seen = Seen::new();
    let mut over = 0;
    for t in 0..5400 {
        if t == 600 {
            city.add(b.clone());
            let before: Vec<_> = life.drivers().map(|d| (d.id, d.pos, d.heading, d.speed)).collect();
            life.cells_changed(&city);
            let after: Vec<_> = life.drivers().map(|d| (d.id, d.pos, d.heading, d.speed)).collect();
            assert!(before.len() > 2);
            assert_eq!(before, after);
        }
        if t == 3000 {
            city.remove(b.key);
            life.cells_changed(&city);
        }
        life.step(&city, player, [0.0; 2], false, TICK);
        seen.look(&life, &city, player, false);
        if (601..3000).contains(&t) {
            over += life.drivers().filter(|d| (d.pos[0] - x).abs() < 1.0 && d.speed > 5.0).count();
        }
    }
    println!("{seen:?}");
    assert!(over > 20, "nobody drove over the border");
    assert!(seen.jump < 0.02 && seen.overlap <= TOUCH && seen.nearest_birth >= 119.0, "{seen:?}");
}

#[test]
fn rebuilding_in_the_middle_of_a_busy_town_moves_nobody() {
    let city = town();
    let mut life = Life::new(11);
    life.cells_changed(&city);
    let mut seen = Seen::new();
    for t in 0..5400 {
        if t % 97 == 96 {
            life.cells_changed(&city);
        }
        life.step(&city, [8.0, 60.0, 0.0], [0.0; 2], false, TICK);
        seen.look(&life, &city, [8.0, 60.0, 0.0], t % 10 == 0);
    }
    println!("{seen:?}");
    sound(&seen);
}

/// Every street and every way over a crossing gets another number when a block arrives or leaves.
#[test]
fn a_far_block_that_comes_and_goes_moves_nobody() {
    let mut city = town();
    let (_, key) = frame();
    let far = CellKey { cx: key.cx - 1, cy: key.cy - 1 };
    let mut cell = Cell::empty(&frame().0, far);
    cell.roads.push(road(&[(1, -900.0, -700.0), (2, -800.0, -700.0), (3, -700.0, -700.0)], 1, 6.0, 0));
    cell.roads.push(road(&[(4, -800.0, -800.0), (2, -800.0, -700.0), (5, -800.0, -600.0)], 1, 6.0, 0));
    let mut life = Life::new(11);
    life.cells_changed(&city);
    let mut seen = Seen::new();
    for t in 0..5400 {
        if t % 97 == 96 {
            if city.cell(far).is_some() {
                city.remove(far)
            } else {
                city.add(cell.clone())
            }
            life.cells_changed(&city);
        }
        life.step(&city, [8.0, 60.0, 0.0], [0.0; 2], false, TICK);
        seen.look(&life, &city, [8.0, 60.0, 0.0], t % 10 == 0);
    }
    println!("{seen:?}");
    sound(&seen);
}

#[test]
fn one_way_streets_run_one_way() {
    let city = town();
    let mut life = Life::new(2);
    life.cells_changed(&city);
    let (mut north, mut south) = (0, 0);
    for _ in 0..5400 {
        life.step(&city, [8.0, 60.0, 0.0], [0.0; 2], false, TICK);
        for d in life
            .drivers()
            .filter(|d| d.on_lane && d.speed > 1.0 && d.pos[1].rem_euclid(105.0) > 30.0 && d.pos[1].rem_euclid(105.0) < 75.0 && d.pos[1].abs() < 210.0)
        {
            let up = d.heading.cos() > 0.9;
            if (d.pos[0] + 105.0).abs() < 5.0 {
                north += 1;
                assert!(up, "{d:?} against a one-way street");
            }
            if (d.pos[0] - 105.0).abs() < 5.0 {
                south += 1;
                assert!(d.heading.cos() < -0.9, "{d:?} against a reversed one-way street");
            }
        }
    }
    assert!(north > 100 && south > 100, "{north} {south}");
}

#[test]
fn traffic_stops_for_a_player_in_the_road_and_goes_on_after() {
    let city = town();
    let mut life = Life::new(4);
    life.cells_changed(&city);
    // The right-hand lane of the wide street, mid block.
    let player = [3.0, 52.0, 0.0];
    let mut least = f32::MAX;
    let mut waited = false;
    for t in 0..3600 {
        life.step(&city, player, [0.0; 2], false, TICK);
        for m in life.movers().iter().filter(|m| m.kind < 10.0 && m.phase > 0.0) {
            let [l, w] = uni_life::car_size(m.kind as u8).unwrap();
            let (d, f) = (sub(flat(player), flat(m.pos)), facing(m.heading));
            let gap = len([(dot(d, f).abs() - l * 0.5).max(0.0), (dot(d, right(f)).abs() - w * 0.5).max(0.0)]);
            least = least.min(gap);
        }
        waited |= t > 900 && life.drivers().any(|d| d.still > 3.0 && dist(flat(d.pos), flat(player)) < 12.0);
    }
    assert!(waited, "nobody had to stop");
    assert!(least > 0.5, "a car came within {least} m of the player");
    for _ in 0..1800 {
        life.step(&city, [11.0, 52.0, 0.0], [0.0; 2], false, TICK);
    }
    assert!(life.counts().standing < 30.0, "{:?}", life.counts());
}

#[test]
fn cars_can_be_taken_and_given_back() {
    let city = town();
    let mut life = Life::new(9);
    life.cells_changed(&city);
    let player = [8.0, 60.0, 0.0];
    life.step(&city, player, [0.0; 2], false, TICK);
    let parked = *life.movers().iter().find(|m| m.kind < 10.0 && m.phase == 0.0).expect("a parked car");
    assert!(life.take_car([parked.pos[0], parked.pos[1], parked.pos[2] + 40.0], 3.0).is_none(), "taken from far overhead");
    let n = life.counts().parked;
    let mut got = life.take_car(parked.pos, 3.0).expect("the car beside us");
    assert_eq!((got.pos, got.paint, got.kind), (parked.pos, parked.paint, parked.kind));
    assert_eq!(life.counts().parked, n - 1);
    // Left across the main street: traffic must hold, not drive through.
    got.pos = [3.0, 52.0, 0.06];
    got.heading = 0.4;
    life.give_car(got);
    let mut seen = Seen::new();
    for _ in 0..3600 {
        life.step(&city, player, [0.0; 2], false, TICK);
        seen.look(&life, &city, player, false);
    }
    assert!(life.movers().iter().any(|m| m.pos == got.pos && m.paint == got.paint), "the car left behind is gone");
    assert!(seen.overlap <= TOUCH, "{seen:?}");
}

#[test]
fn parked_cars_leave_the_lanes_free() {
    let city = town();
    let mut life = Life::new(12);
    life.cells_changed(&city);
    life.step(&city, [-205.0, -60.0, 0.0], [0.0; 2], false, TICK);
    let parked: Vec<_> = life.movers().iter().filter(|m| m.kind < 10.0 && m.phase == 0.0).copied().collect();
    assert!(parked.len() >= 10, "{} parked", parked.len());
    for m in &parked {
        let hit = city.nearest_road(m.pos[0], m.pos[1], 20.0).unwrap();
        let r = &city.cell(hit.cell).unwrap().roads[hit.road];
        assert_eq!(r.class, 3);
        let half = uni_life::car_size(m.kind as u8).unwrap()[1] * 0.5;
        assert!(hit.distance + half <= r.half_width + 0.05, "over the kerb: {hit:?}");
        // A van 2.02 m wide passes on the same side even with the other way in use.
        assert!(r.half_width * 2.0 - (r.half_width - hit.distance + half) >= 5.1, "blocks the street: {hit:?}");
    }
}

#[test]
fn odd_input_is_harmless() {
    let mut life = Life::new(0);
    let mut city = City::default();
    life.cells_changed(&city);
    life.step(&city, [0.0; 3], [0.0; 2], false, TICK);
    assert!(life.movers().is_empty());
    let (frame, key) = frame();
    let mut cell = Cell::empty(&frame, key);
    cell.roads.push(road(&[(1, 0.0, 0.0)], 1, 6.0, 0));
    cell.roads.push(road(&[(1, 0.0, 0.0), (2, 0.0, 0.0), (3, 0.01, 0.0)], 2, 6.0, 0));
    cell.roads.push(road(&[(4, 0.0, 9.0), (5, f32::NAN, 0.0), (6, 40.0, 9.0)], 9, f32::NAN, 7));
    cell.roads.push(road(&[(7, 50.0, 0.0), (8, 90.0, 0.0), (9, 90.0, 40.0), (7, 50.0, 0.0)], 3, 3.6, 0));
    cell.roads.push(road(&[(20, 0.0, 200.0), (21, 150.0, 200.0)], 2, 5.0, 1));
    let mut short = road(&[(10, 0.0, 100.0), (11, 200.0, 100.0)], 3, 3.6, 0);
    short.nodes.truncate(1);
    cell.roads.push(short);
    city.add(cell);
    life.cells_changed(&city);
    for dt in [0.0, -1.0, f32::NAN, 1e9, 0.03, 0.03, 0.03] {
        life.step(&city, [20.0, 20.0, 0.0], [0.0; 2], false, dt);
        life.step(&city, [f32::NAN, 0.0, 0.0], [0.0; 2], true, dt);
    }
    for _ in 0..900 {
        life.step(&city, [20.0, 20.0, 0.0], [0.0; 2], false, 0.1);
    }
    assert!(life.movers().iter().all(|m| m.pos.iter().all(|v| v.is_finite()) && m.heading.is_finite()));
    life.take_car([f32::NAN; 3], 5.0);
}
