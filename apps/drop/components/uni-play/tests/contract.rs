//! How the host uses the crate, and what it may throw at it.
mod common;
use common::*;
use std::cell::{Cell, RefCell};
use uni_play::*;

#[test]
fn getting_in_and_out() {
    let w = open();
    let mut p = Player::new([0.0; 3], 0.0);
    p.enter(Car { pos: [2.0, 0.0, 0.0], heading: 0.3, pitch: 0.0, roll: 0.0, speed: 0.0, steer: 0.0, wheel: 1.0, paint: 0xABCD, kind: 1 });
    assert!(p.mode == Mode::Drive && p.car.is_some() && p.pos == [2.0, 0.0, 0.0]);
    run(&mut p, &w, &Input { fly: true, ..Default::default() }, 0.1);
    assert!(p.mode == Mode::Drive, "flight never swallows the car");
    run(&mut p, &w, &Input { ahead: 1.0, ..Default::default() }, 3.0);
    assert!(p.leave(&w).is_none() && p.car.is_some(), "not at speed");
    while p.car.unwrap().speed > 1.0 {
        p.step(&w, &Input { ahead: -1.0, ..Default::default() }, 1.0 / 60.0)
    }
    let c = p.leave(&w).expect("slow enough");
    assert!((c.paint, c.kind, c.speed) == (0xABCD, 1, 0.0));
    let left = [-c.heading.cos(), c.heading.sin()];
    let side = (p.pos[0] - c.pos[0]) * left[0] + (p.pos[1] - c.pos[1]) * left[1];
    assert!(p.mode == Mode::Walk && p.car.is_none() && (1.2..2.0).contains(&side), "out on the driver's side: {side}");
    assert!(p.leave(&w).is_none());
}

#[test]
fn the_wheel_and_the_door_are_on_the_right_where_told() {
    let w = open();
    for (right_seat, hand) in [(false, -1.0), (true, 1.0)] {
        for kind in 0..4 {
            let mut p = Player::new([0.0; 3], 0.0);
            p.right_seat = right_seat;
            p.enter(car([2.0, 0.0, 0.0], 0.0, 0.0, kind));
            p.first_person = true;
            run(&mut p, &w, &Input::default(), 2.0);
            let seat = (p.eye(&w).pos[0] - 2.0) * hand;
            assert!((0.3..0.7).contains(&seat), "kind {kind}: the eye is {seat} m to the driver's side");
            p.leave(&w).unwrap();
            let out = (p.pos[0] - 2.0) * hand;
            assert!((1.2..2.6).contains(&out), "kind {kind}: out {out} m on the driver's side");
        }
    }
}

#[test]
fn door_against_a_wall_uses_the_other_side() {
    // Up to the door, and so near to it that somebody could stand there only with an arm in the wall.
    for at in [-6.0, -6.55] {
        let w = Town { blocks: vec![Block { at: [at, 0.0], half: [5.0, 20.0], turn: 0.0, top: 9.0 }], land: flat };
        let mut p = driver([0.05, 0.0, 0.0], 0.0, 0.0, 0);
        run(&mut p, &w, &Input::default(), 0.5);
        p.leave(&w).unwrap();
        assert!(p.pos[0] > 1.0, "{:?}", p.pos);
    }
}

#[test]
fn the_host_may_put_things_back() {
    let w = open();
    let mut p = Player::new([0.0; 3], 0.0);
    run(&mut p, &w, &Input { ahead: 1.0, run: true, ..Default::default() }, 1.0);
    let far = p.pos;
    p.pos = [50.0, 60.0, 0.0];
    p.speed = 0.0;
    p.step(&w, &Input::default(), 1.0 / 60.0);
    assert!(dist(p.pos, [50.0, 60.0, 0.0]) < 0.01 && far[1] > 3.0, "{:?}", p.pos);
    let mut p = driver([0.0; 3], 0.0, 20.0, 0);
    p.step(&w, &Input::default(), 1.0 / 60.0);
    let old = Car { pos: [9.0, 9.0, 0.0], ..p.car.unwrap() };
    if let Some(c) = p.car.as_mut() {
        *c = Car { speed: 0.0, ..old }
    }
    run(&mut p, &w, &Input::default(), 1.0);
    assert!(dist(p.pos, [9.0, 9.0, 0.0]) < 0.02, "{:?}", p.pos);
}

/// Position after ten seconds of a script whose commands change every sixth of a second.
fn path(drive: bool, hz: i32, w: &Town) -> ([f32; 3], f32) {
    let mut p = if drive { driver([0.0; 3], 0.0, 0.0, 0) } else { Player::new([0.0; 3], 0.0) };
    let mut dice = Dice(41);
    let mut i = Input::default();
    for n in 0..hz * 10 {
        if n % (hz / 6) == 0 {
            // Turn is a speed here, so that every rate turns as far.
            i = Input {
                ahead: if dice.roll() < 0.8 { 1.0 } else { -1.0 },
                side: dice.roll() * 2.0 - 1.0,
                run: true,
                jump: dice.roll() < 0.3,
                brake: dice.roll() < 0.1,
                yaw: (dice.roll() - 0.5) * 3.0 / hz as f32,
                ..Default::default()
            };
            if drive {
                i.jump = false
            }
        }
        p.step(w, &i, 1.0 / hz as f32);
    }
    (p.pos, p.heading)
}

#[test]
fn same_path_at_any_frame_rate() {
    for (name, w) in [("open", open()), ("town", town())] {
        for drive in [false, true] {
            let (a, h) = path(drive, 60, &w);
            assert!(a[0].hypot(a[1]) > 3.0, "it went somewhere: {a:?}");
            for hz in [30, 144] {
                let (b, k) = path(drive, hz, &w);
                println!("{name} drive={drive}: 60 Hz against {hz} Hz differ by {:.5} m", dist(a, b));
                assert!(dist(a, b) < 0.02 && (h - k).sin().abs() < 0.01, "{name} drive={drive} {hz} Hz: {a:?} {b:?}");
            }
        }
    }
}

#[test]
fn nonsense_in_never_nonsense_out() {
    let w = town();
    let bad = [f32::NAN, f32::INFINITY, f32::NEG_INFINITY, 1e30, -1e30, 0.0, 1.0];
    for drive in [false, true] {
        let mut p = if drive { driver([0.0; 3], 0.0, 0.0, 0) } else { Player::new([0.0; 3], 0.0) };
        let mut dice = Dice(17);
        for n in 0..3000 {
            let mut v = || bad[(dice.roll() * 7.0) as usize % 7];
            let i = Input {
                ahead: v(),
                side: v(),
                yaw: v(),
                pitch: v(),
                up: v(),
                jump: n % 7 == 0,
                fly: !drive && n % 97 == 0,
                camera: n % 50 == 0,
                ..Default::default()
            };
            let dt = [f32::NAN, f32::INFINITY, -1.0, 0.0, 1e9, 0.02, 0.3][n % 7];
            let was = p.pos;
            p.step(&w, &i, dt);
            let e = p.eye(&w);
            assert!(p.pos.iter().chain(&e.pos).chain(&[p.heading, p.pitch, p.speed, p.stride, e.heading, e.pitch, e.fov]).all(|v| v.is_finite()), "step {n}");
            assert!(dist(was, p.pos) < 60.0 * 0.25 * 1.2 + 260.0 * 0.0 + 6.0, "step {n} leapt {}", dist(was, p.pos));
            if drive {
                assert!(p.car.unwrap().pos == p.pos)
            }
        }
    }
    let mut p = Player::new([f32::NAN; 3], f32::NAN);
    p.enter(Car {
        pos: [f32::NAN, 1.0, 0.0],
        heading: f32::INFINITY,
        pitch: f32::NAN,
        roll: 9.0,
        speed: 1e30,
        steer: f32::NAN,
        wheel: f32::NAN,
        paint: 0,
        kind: 250,
    });
    p.step(&w, &Input::default(), 0.1);
    assert!(p.pos.iter().all(|v| v.is_finite()));
    p.pos = [f32::NAN; 3];
    p.car = None;
    p.step(&w, &Input::default(), 0.1);
    assert!(p.pos.iter().all(|v| v.is_finite()) && p.mode == Mode::Walk);
}

struct Broken;
impl World for Broken {
    fn ground(&self, x: f32, _: f32) -> Option<f32> {
        Some(if x > 0.5 { f32::NAN } else { 0.0 })
    }
    fn push_out(&self, _: f32, _: f32, _: f32, _: f32) -> [f32; 2] {
        [f32::NAN; 2]
    }
    fn ray(&self, _: [f32; 3], _: [f32; 3]) -> f32 {
        f32::NAN
    }
}

#[test]
fn a_broken_world_does_not_break_the_player() {
    for drive in [false, true] {
        let mut p = if drive { driver([0.0; 3], 1.0, 9.0, 0) } else { Player::new([0.0; 3], 1.0) };
        for _ in 0..600 {
            p.step(&Broken, &Input { ahead: 1.0, ..Default::default() }, 1.0 / 60.0)
        }
        assert!(p.pos.iter().chain(&p.eye(&Broken).pos).all(|v| v.is_finite()), "{:?}", p.pos);
    }
}

/// Counts what is asked of the city: ground, free and moved `push_out`, rays.
struct Counted(Town, Cell<[u32; 4]>);
impl Counted {
    fn add(&self, i: usize) {
        let mut n = self.1.get();
        n[i] += 1;
        self.1.set(n);
    }
}
impl World for Counted {
    fn ground(&self, x: f32, y: f32) -> Option<f32> {
        self.add(0);
        self.0.ground(x, y)
    }
    fn push_out(&self, x: f32, y: f32, z: f32, r: f32) -> [f32; 2] {
        let p = self.0.push_out(x, y, z, r);
        self.add(if p == [x, y] { 1 } else { 2 });
        p
    }
    fn ray(&self, a: [f32; 3], b: [f32; 3]) -> f32 {
        self.add(3);
        self.0.ray(a, b)
    }
}

#[test]
fn step_cost() {
    const FRAMES: u32 = 6000;
    for (name, drive) in [("walk", false), ("drive", true)] {
        let start = || if drive { driver([0.0; 3], 0.0, 0.0, 0) } else { Player::new([0.0; 3], 0.0) };
        let i = Input { ahead: 1.0, side: 0.3, run: true, ..Default::default() };
        let (mut p, w) = (start(), town());
        let t = std::time::Instant::now();
        let mut sum = 0.0;
        for _ in 0..FRAMES {
            p.step(&w, &i, 1.0 / 60.0);
            sum += p.eye(&w).pos[0];
        }
        let us = t.elapsed().as_secs_f64() * 1e6 / f64::from(FRAMES);
        let (mut p, w) = (start(), Counted(town(), Cell::new([0; 4])));
        for _ in 0..FRAMES {
            p.step(&w, &i, 1.0 / 60.0);
            sum += p.eye(&w).pos[0];
        }
        let [ground, free, moved, rays] = w.1.get().map(|n| n as f32 / FRAMES as f32);
        let open_town = {
            let (mut p, w) = (start(), open());
            let t = std::time::Instant::now();
            for _ in 0..FRAMES {
                p.step(&w, &i, 1.0 / 60.0);
                sum += p.eye(&w).pos[0];
            }
            t.elapsed().as_secs_f64() * 1e6 / f64::from(FRAMES)
        };
        println!(
            "{name}, each 60 Hz frame with camera: {us:.1} us among 256 buildings searched one by one, {open_town:.2} us with none; asks ground {ground:.1}, push_out {free:.1} free + {moved:.1} moved, ray {rays:.1}"
        );
        assert!(sum.is_finite() && us < 5000.0);
        assert!(ground < 40.0 && free + moved < 60.0 && rays < 8.0, "asks too much of the city");
    }
}

/// Ground as the host gives it: a bridge deck counts as ground, but rays only meet the land below it.
struct Viaduct(fn(f32, f32) -> f32);
const DECK_AT: f32 = 6.0;
impl World for Viaduct {
    fn ground(&self, x: f32, y: f32) -> Option<f32> {
        Some(if x.abs() < 8.0 { DECK_AT } else { (self.0)(x, y) })
    }
    fn push_out(&self, x: f32, y: f32, _: f32, _: f32) -> [f32; 2] {
        [x, y]
    }
    fn ray(&self, a: [f32; 3], b: [f32; 3]) -> f32 {
        let under = |t: f32| a[2] + (b[2] - a[2]) * t < (self.0)(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t);
        (0..=600).map(|n| n as f32 / 600.0).find(|&t| under(t)).unwrap_or(1.0)
    }
}

#[test]
fn under_a_long_viaduct_you_stay_on_the_land_below() {
    let land = |_: f32, y: f32| y * 0.004;
    let w = Viaduct(land);
    let i = Input { ahead: 1.0, run: true, ..Default::default() };
    // 240 m along under it: getting in, driving, getting out and walking on.
    let mut p = Player::new([0.0; 3], 0.0);
    let on_land = |p: &Player, what: &str| assert!((p.pos[2] - land(0.0, p.pos[1])).abs() < 0.12, "{what}: {:?}", p.pos);
    for _ in 0..60 * 30 {
        p.step(&w, &i, 1.0 / 60.0);
        on_land(&p, "on foot")
    }
    p.step(&w, &Input { jump: true, ..i }, 1.0 / 60.0);
    for _ in 0..90 {
        p.step(&w, &i, 1.0 / 60.0)
    }
    on_land(&p, "after a jump");
    p.enter(car(p.pos, 0.0, 0.0, 0));
    for _ in 0..60 * 12 {
        p.step(&w, &i, 1.0 / 60.0);
        on_land(&p, "in the car")
    }
    while p.car.unwrap().speed > 1.0 {
        p.step(&w, &Input { ahead: -1.0, ..Default::default() }, 1.0 / 60.0)
    }
    p.leave(&w).expect("slow enough");
    for _ in 0..60 {
        p.step(&w, &Input::default(), 1.0 / 60.0);
        on_land(&p, "out again")
    }
    // On top of it you stay on top, and a start below real ground is lifted out.
    let mut p = Player::new([0.0, 0.0, DECK_AT], 0.0);
    p.step(&w, &i, 1.0 / 60.0);
    assert_eq!(p.pos[2], DECK_AT);
    let mut p = Player::new([20.0, 0.0, -9.0], 0.0);
    p.step(&w, &i, 1.0 / 60.0);
    assert!(p.pos[2].abs() < 0.1, "{:?}", p.pos);
}

/// Knows of a bridge across the road, 6 m up, but not what lies below it.
struct Overhead(Cell<f32>);
impl World for Overhead {
    fn ground(&self, _: f32, y: f32) -> Option<f32> {
        Some(if (20.0..32.0).contains(&y) { DECK_AT } else { 0.0 })
    }
    fn push_out(&self, x: f32, y: f32, _: f32, _: f32) -> [f32; 2] {
        [x, y]
    }
    fn push_wheels(&self, x: f32, y: f32, _: f32, under: f32, _: f32, _: &[u64]) -> [f32; 2] {
        self.0.set(self.0.get().max(under));
        [x, y]
    }
    fn ray(&self, _: [f32; 3], _: [f32; 3]) -> f32 {
        1.0
    }
}

/// The game puts a car back when it would leave the loaded land, and it leans on as it did; one that somebody gets into is level until its
/// first step. Both are seen in a picture too short for a step.
#[test]
fn a_car_that_is_put_somewhere_keeps_its_lean_and_one_got_into_is_level_at_first() {
    let w = Town { blocks: vec![], land: hill };
    let still = Input { brake: true, ..Default::default() };
    let mut p = driver([0.0; 3], 0.0, 0.0, 0);
    run(&mut p, &w, &still, 3.0);
    let car = p.car.unwrap();
    assert!((car.pitch - 0.15f32.atan()).abs() < 0.02, "nose up the hill: {car:?}");
    p.car = Some(Car { pos: [1.0, car.pos[1], car.pos[2]], ..car });
    p.step(&w, &still, 1e-4);
    assert!(p.pos[0] > 0.9 && p.car.unwrap().pitch == car.pitch, "it was {car:?} and is {:?}", p.car);
    p.leave(&w).unwrap();
    p.enter(car);
    p.step(&w, &still, 1e-4);
    assert_eq!(p.car.unwrap().pitch, 0.0);
    run(&mut p, &w, &still, 1.0);
    assert!((p.car.unwrap().pitch - car.pitch).abs() < 0.01, "it was {car:?} and is {:?}", p.car);
}

#[test]
fn a_car_under_a_bridge_is_measured_by_the_road_that_it_came_on() {
    for kind in 0..4 {
        let w = Overhead(Cell::new(0.0));
        let mut p = driver([0.0; 3], 0.0, 9.0, kind);
        for _ in 0..60 * 8 {
            p.step(&w, &Input { ahead: 0.3, ..Default::default() }, 1.0 / 60.0);
        }
        assert!(p.pos[1] > 45.0 && w.0.get() < 0.5, "kind {kind} at {:?} was measured at {} m", p.pos, w.0.get());
    }
}

#[test]
fn host_writes_that_do_not_fit_together() {
    let w = open();
    let mut p = driver([0.0; 3], 0.0, 9.0, 0);
    p.pos = [30.0, 5.0, 0.0];
    p.step(&w, &Input::default(), 1.0 / 60.0);
    assert!(dist(p.pos, [30.0, 5.0, 0.0]) < 0.01 && p.car.unwrap().pos == p.pos, "the car comes along: {:?}", p.pos);
    p.mode = Mode::Walk;
    p.step(&w, &Input::default(), 1.0 / 60.0);
    assert!(p.mode == Mode::Drive && p.car.is_some());
    (p.pos, p.heading) = ([f32::NAN, 7.0, 0.0], f32::NAN);
    p.step(&w, &Input::default(), 1.0 / 60.0);
    assert!(dist(p.pos, [30.0, 7.0, 0.0]) < 0.01 && p.heading.abs() < 0.01, "a broken value keeps the old one: {:?}", p.pos);
    let mut p = Player::new([0.0; 3], 0.0);
    p.mode = Mode::Drive;
    p.step(&w, &Input::default(), 1.0 / 60.0);
    assert!(p.mode == Mode::Walk, "no car, no driving");
    for mut p in [Player::new([0.0; 3], 1e30), driver([0.0; 3], 1e30, 0.0, 0)] {
        p.step(&w, &Input::default(), 1.0 / 60.0);
        assert!(p.heading.abs() < 3.2 && p.eye(&w).heading.abs() < 3.2, "{} {}", p.heading, p.eye(&w).heading);
        // Past the glide into the car.
        run(&mut p, &w, &Input::default(), 1.0);
        let was = p.eye(&w).heading;
        p.step(&w, &Input { yaw: 0.5, ..Default::default() }, 1.0 / 60.0);
        assert!((p.eye(&w).heading - was).sin() > 0.4, "and can still turn");
    }
}

/// Two decks above each other: the upper one is the ground answer over part of the lower, rays only meet the land.
struct Stacked;
impl World for Stacked {
    fn ground(&self, _: f32, y: f32) -> Option<f32> {
        Some(if (20.0..34.0).contains(&y) { 12.0 } else { 6.0 })
    }
    fn push_out(&self, x: f32, y: f32, _: f32, _: f32) -> [f32; 2] {
        [x, y]
    }
    fn ray(&self, a: [f32; 3], b: [f32; 3]) -> f32 {
        if a[2] < 0.0 {
            0.0
        } else if b[2] < 0.0 {
            a[2] / (a[2] - b[2])
        } else {
            1.0
        }
    }
}

#[test]
fn on_a_deck_under_a_higher_one_you_stay_on_it() {
    let i = Input { ahead: 1.0, run: true, ..Default::default() };
    for drive in [false, true] {
        let mut p = if drive { driver([0.0, 0.0, 6.0], 0.0, 0.0, 0) } else { Player::new([0.0, 0.0, 6.0], 0.0) };
        while p.pos[1] < 45.0 {
            p.step(&Stacked, &i, 1.0 / 60.0);
            assert!((p.pos[2] - 6.0).abs() < 0.2, "drive={drive}: {:?}", p.pos)
        }
    }
}

/// Land at 6 m, which may climb to the north, and a beam over all of it, under which feet and wheels get no higher than this.
struct Beam(f32, f32);
impl World for Beam {
    fn ground(&self, _: f32, y: f32) -> Option<f32> {
        Some(6.0 + self.1 * y)
    }
    fn push_out(&self, x: f32, y: f32, _: f32, _: f32) -> [f32; 2] {
        [x, y]
    }
    fn ray(&self, _: [f32; 3], _: [f32; 3]) -> f32 {
        1.0
    }
    fn headroom(&self, _: f32, _: f32, z: f32, _: f32) -> Option<f32> {
        (z <= self.0).then_some(self.0)
    }
}

#[test]
fn a_car_is_put_on_its_road_unless_a_beam_held_it_down() {
    for (beam, told, stands) in [(5.9, 5.9, 5.9), (5.9, 6.0, 6.0), (5.9, 2.0, 6.0), (9.0, 5.9, 6.0), (9.0, 6.3, 6.0)] {
        let mut p = Player::new([0.0, 0.0, 6.0], 0.0);
        p.enter(Car { pos: [0.0, 0.0, told], heading: 0.0, pitch: 0.0, roll: 0.0, speed: 0.0, steer: 0.0, wheel: 0.0, paint: 0, kind: 0 });
        p.step(&Beam(beam, 0.0), &Input::default(), 1.0 / 60.0);
        assert!((p.pos[2] - stands).abs() < 0.02, "told at {told} m under {beam} m it stands at {}", p.pos[2]);
    }
}

#[test]
fn whoever_is_under_a_beam_that_is_too_low_gets_out_downhill() {
    // Ten metres further uphill than one fits.
    let w = Beam(7.0, 0.1);
    let walk = |p: &mut Player, ahead: f32| (0..600).for_each(|_| p.step(&w, &Input { ahead, ..Default::default() }, 1.0 / 60.0));
    let mut p = Player::new([0.0, 20.0, 7.0], 0.0);
    walk(&mut p, 1.0);
    assert!((p.pos[1] - 20.0).abs() < 0.1, "no further uphill: {:?}", p.pos);
    walk(&mut p, -1.0);
    assert!(p.pos[1] < 5.0 && (p.pos[2] - 6.0 - 0.1 * p.pos[1]).abs() < 0.05, "out again: {:?}", p.pos);
    walk(&mut p, 1.0);
    assert!((9.5..10.5).contains(&p.pos[1]), "and in as far as one fits: {:?}", p.pos);
}

#[test]
fn a_jump_under_a_beam_neither_hangs_there_nor_goes_through_it() {
    let jump = |w: &Beam, at: [f32; 3]| {
        let mut p = Player::new(at, 0.0);
        let z: Vec<f32> = (0..60)
            .map(|k| {
                p.step(w, &Input { jump: k < 3, ..Default::default() }, 1.0 / 60.0);
                p.pos[2]
            })
            .collect();
        assert!((p.pos[0] - at[0]).hypot(p.pos[1] - at[1]) < 0.01, "{:?}", p.pos);
        z
    };
    // 0.3 m of room: up in 0.05 s and down in 0.17 s, not half a second.
    let z = jump(&Beam(6.3, 0.0), [0.0, 0.0, 6.0]);
    let top = z.iter().copied().fold(0.0, f32::max);
    assert!((6.27..6.31).contains(&top) && z[18..].iter().all(|z| (z - 6.0).abs() < 0.02), "{z:?}");
    // Where the land is a metre higher than one fits.
    let z = jump(&Beam(7.0, 0.1), [0.0, 20.0, 7.0]);
    assert!(z.iter().all(|z| (z - 7.0).abs() < 0.02), "{z:?}");
}

#[test]
fn a_car_under_a_beam_that_is_too_low_gets_out_downhill() {
    // Held down by 0.3 m, more than its springs give.
    let w = Beam(6.7, 0.05);
    let mut p = Player::new([0.0, 20.0, 6.7], 0.0);
    p.enter(Car { pos: [0.0, 20.0, 6.7], heading: 0.0, pitch: 0.0, roll: 0.0, speed: 0.0, steer: 0.0, wheel: 0.0, paint: 0, kind: 0 });
    let drive = |p: &mut Player, ahead: f32| (0..360).for_each(|_| p.step(&w, &Input { ahead, ..Default::default() }, 1.0 / 60.0));
    drive(&mut p, 0.5);
    assert!((p.pos[1] - 20.0).abs() < 0.1, "no further uphill: {:?}", p.pos);
    drive(&mut p, -0.7);
    assert!(p.pos[1] < 10.0, "out again: {:?}", p.pos);
}

/// A hillside that climbs by a half to the east and falls by a third to the north. It notes how far from it a car is measured at most.
struct Hillside(Cell<f32>);
impl World for Hillside {
    fn ground(&self, x: f32, y: f32) -> Option<f32> {
        Some(0.5 * x - 0.33 * y)
    }
    fn push_out(&self, x: f32, y: f32, _: f32, _: f32) -> [f32; 2] {
        [x, y]
    }
    fn push_wheels(&self, x: f32, y: f32, _: f32, under: f32, _: f32, _: &[u64]) -> [f32; 2] {
        self.0.set(self.0.get().max((under - 0.25 - 0.5 * x + 0.33 * y).abs()));
        [x, y]
    }
    fn ray(&self, _: [f32; 3], _: [f32; 3]) -> f32 {
        1.0
    }
}

#[test]
fn a_car_is_measured_by_the_road_where_it_is_and_not_where_it_was() {
    for kind in 0..4 {
        for turn in 0..8 {
            let w = Hillside(Cell::new(0.0));
            let mut p = Player::new([0.0; 3], 0.0);
            p.enter(Car { pos: [0.0; 3], heading: turn as f32 * 0.785, pitch: 0.0, roll: 0.0, speed: 0.0, steer: 0.0, wheel: 0.0, paint: 0, kind });
            // From a stand, so that it never takes off.
            for _ in 0..300 {
                p.step(&w, &Input { ahead: 1.0, side: 0.1, ..Default::default() }, 1.0 / 60.0);
            }
            assert!(w.0.get() < 0.01, "kind {kind}, heading {turn}: measured {} m from the road", w.0.get());
        }
    }
}

/// A bridge to the north, 6 m up where it begins, which may climb and is as wide as told, over level land; it notes what is asked about the
/// circles of a car.
#[derive(Default)]
struct Span {
    half: f32,
    climb: f32,
    asked: std::cell::RefCell<Vec<[f32; 4]>>,
}
impl World for Span {
    fn ground(&self, x: f32, y: f32) -> Option<f32> {
        Some(if x.abs() < self.half { 6.0 + self.climb * y } else { 0.0 })
    }
    fn push_out(&self, x: f32, y: f32, _: f32, _: f32) -> [f32; 2] {
        [x, y]
    }
    fn push_wheels(&self, x: f32, y: f32, z: f32, under: f32, _: f32, _: &[u64]) -> [f32; 2] {
        self.asked.borrow_mut().push([x, y, z, under]);
        [x, y]
    }
    fn ray(&self, _: [f32; 3], _: [f32; 3]) -> f32 {
        1.0
    }
}

#[test]
fn every_end_of_a_car_is_measured_by_where_its_wheels_carry_it() {
    let north = std::f32::consts::FRAC_PI_2;
    // Standing across a bridge that is hardly wider than its wheels are apart: both ends are out over the edge, and it does not matter how deep it is there.
    for (kind, base, long) in [(0, 2.8, 4.7), (1, 2.86, 4.75), (2, 3.5, 5.7), (3, 6.4, 12.0)] {
        for climb in [0.0, 0.12] {
            let w = Span { half: 0.5 * base + 0.2, climb, ..Default::default() };
            let mut p = Player::new([0.0, 0.0, 6.0], north);
            p.enter(Car { pos: [0.0, 0.0, 6.0], heading: north, pitch: 0.0, roll: 0.0, speed: 0.0, steer: 0.0, wheel: 0.0, paint: 0, kind });
            (0..40).for_each(|_| p.step(&w, &Input::default(), 1.0 / 60.0));
            let asked = w.asked.take();
            let out = asked.iter().map(|a| a[0].abs()).fold(0.0, f32::max);
            assert!(out > 0.5 * long - 0.5, "kind {kind}: asked no further out than {out} m");
            let over = asked.iter().map(|[_, y, _, under]| under - 6.0 - climb * y).fold([f32::MAX, f32::MIN], |m, d| [m[0].min(d), m[1].max(d)]);
            // A quarter of a metre is for the kerb that may be under one of its wheels.
            assert!(over[0] > 0.249 && over[1] < 0.251, "kind {kind} on a bridge that climbs {climb}: {over:?} m over it");
        }
    }
    // Along the slope its nose is as much higher and its tail as much lower as the road is there.
    let w = Span { half: 9.0, climb: 0.3, ..Default::default() };
    let mut p = Player::new([0.0, 0.0, 6.0], 0.0);
    p.enter(Car { pos: [0.0, 0.0, 6.0], heading: 0.0, pitch: 0.0, roll: 0.0, speed: 0.0, steer: 0.0, wheel: 0.0, paint: 0, kind: 3 });
    (0..40).for_each(|_| p.step(&w, &Input { brake: true, ..Default::default() }, 1.0 / 60.0));
    let asked = w.asked.take();
    let [low, high] = asked.iter().fold([f32::MAX, f32::MIN], |m, a| [m[0].min(a[3]), m[1].max(a[3])]);
    assert!(high - low > 0.3 * 10.5, "from {low} to {high}");
    let over = asked.iter().map(|[_, y, _, under]| under - 6.0 - 0.3 * y).fold([f32::MAX, f32::MIN], |m, d| [m[0].min(d), m[1].max(d)]);
    assert!(over[0] > 0.249 && over[1] < 0.251, "{over:?} m over the slope");
    // Over the side it goes, straight ahead, aslant, and along the edge with the wheels of its right side first. What it is asked about is
    // the plane through its four wheels: one that is on the bridge or on the ground counts there, one in the air 1 m lower than the car,
    // as it leans, holds it.
    for (from, heading) in [(0.0, north), (4.0, 0.8), (7.5, 0.1)] {
        let w = Span { half: 9.0, ..Default::default() };
        let mut p = Player::new([from, 0.0, 6.0], heading);
        p.enter(Car { pos: [from, 0.0, 6.0], heading, pitch: 0.0, roll: 0.0, speed: 4.0, steer: 0.0, wheel: 0.0, paint: 0, kind: 0 });
        let (mut some, mut all, mut pitch, mut roll) = (0, 0, 0.0f32, 0.0f32);
        while p.pos[2] > 1.5 {
            w.asked.borrow_mut().clear();
            p.step(&w, &Input { ahead: 0.2, ..Default::default() }, 1.0 / 60.0);
            let car = p.car.unwrap();
            let (sn, cs) = car.heading.sin_cos();
            let wheels = [[-0.78, 1.4], [0.78, 1.4], [-0.78, -1.4], [0.78, -1.4f32]].map(|[a, b]| {
                let held = p.pos[2] + b * car.pitch.sin() - a * car.roll.sin();
                (p.pos[0] + sn * b + cs * a, held)
            });
            // A wheel at the very edge may have been on the other side of it when it was asked, half a picture ago.
            if wheels.iter().any(|(x, _)| (x - 9.0).abs() < 0.2) {
                continue;
            }
            let at = wheels.map(|(x, held)| if x < 9.0 { 6.0 } else { (held - 1.0).max(0.0) });
            let [along, right] = [(at[0] + at[1] - at[2] - at[3]) / 5.6, (at[1] + at[3] - at[0] - at[2]) / 3.12];
            for [x, y, _, under] in w.asked.borrow().iter() {
                let (dx, dy) = (x - p.pos[0], y - p.pos[1]);
                let plane = at.iter().sum::<f32>() / 4.0 + along * (sn * dx + cs * dy) + right * (cs * dx - sn * dy);
                let off = under - 0.25 - plane;
                assert!(off.abs() < 0.12, "heading {heading}: {off} m off, {dx} {dy} from the middle, wheels {wheels:?}");
            }
            match wheels.iter().filter(|(x, _)| *x > 9.0).count() {
                0 => {}
                4 => all += 1,
                _ => some += 1,
            }
            (pitch, roll) = (pitch.min(car.pitch), roll.max(car.roll));
        }
        assert!(some > 5 && all > 5 && if heading > 1.0 { pitch < -0.3 } else { roll > 0.3 }, "{some} {all} pictures, down to {pitch} and {roll}");
    }
}

/// A level bridge from the south, 6 m up, that ends where the land behind it falls away to the north.
#[derive(Default)]
struct End(std::cell::RefCell<Vec<[f32; 3]>>);
impl World for End {
    fn ground(&self, _: f32, y: f32) -> Option<f32> {
        Some(6.0 - 0.2 * y.max(0.0))
    }
    fn push_out(&self, x: f32, y: f32, _: f32, _: f32) -> [f32; 2] {
        [x, y]
    }
    fn push_wheels(&self, x: f32, y: f32, _: f32, under: f32, _: f32, _: &[u64]) -> [f32; 2] {
        self.0.borrow_mut().push([x, y, under]);
        [x, y]
    }
    fn ray(&self, _: [f32; 3], _: [f32; 3]) -> f32 {
        1.0
    }
}
/// A wheel that stands on the ground behind the end of a bridge counts there: whatever the land is lower, a wall there is higher.
#[test]
fn beyond_the_end_of_a_bridge_a_wheel_is_on_the_ground() {
    for (kind, base) in [(0, 2.8f32), (1, 2.86), (2, 3.5), (3, 6.4)] {
        let w = End::default();
        let mut p = Player::new([0.0, -8.0, 6.0], 0.0);
        p.enter(Car { pos: [0.0, -8.0, 6.0], heading: 0.0, pitch: 0.0, roll: 0.0, speed: 1.0, steer: 0.0, wheel: 0.0, paint: 0, kind });
        let mut lowest = 6.0f32;
        while p.pos[1] < 0.4 * base {
            w.0.borrow_mut().clear();
            p.step(&w, &Input { ahead: if p.pos[1] < -4.0 && p.car.unwrap().speed < 2.0 { 0.3 } else { 0.05 }, ..Default::default() }, 1.0 / 60.0);
            let asked = w.0.borrow();
            // Height of the plane at the front wheels, from two of the circles along the middle of the car.
            let ([_, y0, z0], [_, y1, z1]) = (asked[asked.len() - 6], asked[asked.len() - 5]);
            let front = p.pos[1] + 0.5 * base;
            let (plane, road) = (z0 + (z1 - z0) * (front - y0) / (y1 - y0), 6.0 - 0.2 * front.max(0.0));
            assert!((plane - road - 0.25).abs() < 0.03, "kind {kind}: {plane} m where the road is at {road} m, its front wheels {front} m beyond the end");
            lowest = lowest.min(road);
        }
        assert!(lowest < 6.0 - 0.15 * base, "kind {kind} came to {lowest} m");
    }
}

/// Walls on all sides, and what a car is over; it notes all that is asked.
#[derive(Default)]
struct Boxed {
    told: std::cell::Cell<u64>,
    circles: std::cell::RefCell<Vec<[f32; 4]>>,
    asked: std::cell::RefCell<Vec<([f32; 4], Vec<u64>)>>,
    before: std::cell::RefCell<Vec<u64>>,
    past: std::cell::RefCell<Vec<u64>>,
    /// Those of them that wanted to know which way is out: how much might be looked at for each.
    little: std::cell::RefCell<Vec<u32>>,
}
/// All the circles of a car share what may be looked at in a step to ease it away, and as much again to stop it. With nothing left the others
/// are not asked about, and the next step has as much again.
fn less(circles: usize) -> Vec<u32> {
    (0..circles.min(20) as u32).map(|k| 60_000 - 3000 * k).collect()
}
impl World for Boxed {
    fn ground(&self, x: f32, y: f32) -> Option<f32> {
        Some(0.1 * x + 0.1 * y)
    }
    fn push_out(&self, x: f32, y: f32, _: f32, _: f32) -> [f32; 2] {
        [x, y]
    }
    fn push_wheels(&self, x: f32, y: f32, _: f32, under: f32, r: f32, over: &[u64]) -> [f32; 2] {
        self.asked.borrow_mut().push(([x, y, under, r], over.to_vec()));
        if self.told.get() < 5 { [x, y] } else { [x + 0.02, y] }
    }
    fn way_out(&self, x: f32, y: f32, z: f32, r: f32, wheels: Option<(f32, &[u64])>, left: &mut u32) -> [f32; 2] {
        self.little.borrow_mut().push(*left);
        *left = left.saturating_sub(3000);
        let (under, over) = wheels.expect("a car");
        self.push_wheels(x, y, z, under, r, over)
    }
    fn over(&self, _: f32, circles: &[[f32; 4]], before: &[u64], deep: bool) -> Vec<u64> {
        // This is what it was over and may have sunk past.
        if deep {
            *self.past.borrow_mut() = before.to_vec();
            return vec![9, 77];
        }
        *self.circles.borrow_mut() = circles.to_vec();
        *self.before.borrow_mut() = before.to_vec();
        self.told.set(self.told.get() + 1);
        vec![self.told.get(), 77]
    }
    fn ray(&self, _: [f32; 3], _: [f32; 3]) -> f32 {
        1.0
    }
}
/// What the world said that a car is over, it is told again with each question about a wall, also with the last one, when there is no room
/// for the car and it is moved as a whole. It is asked about the circles that were clear, as high as they were asked about.
#[test]
fn the_world_is_told_again_what_a_car_is_over() {
    for (kind, reach) in [(0, 2.52), (1, 2.57), (2, 3.02), (3, 6.13)] {
        let w = Boxed::default();
        let mut p = Player::new([0.0; 3], 0.7);
        p.enter(Car { pos: [0.0; 3], heading: 0.7, pitch: 0.0, roll: 0.0, speed: 3.0, steer: 0.0, wheel: 0.0, paint: 0, kind });
        for _ in 0..4 {
            w.asked.borrow_mut().clear();
            w.little.borrow_mut().clear();
            p.step(&w, &Input { ahead: 0.5, side: 0.4, ..Default::default() }, 1.0 / 120.0);
            let (told, asked, circles) = (w.told.get(), w.asked.borrow(), w.circles.borrow());
            // Once more at the start: it may have been left on a roof.
            // The numbers rise: what is firm and what it has sunk past are one list.
            let (firm, first) = (vec![told - 1, 77], told == 2);
            let all = if first { firm.clone() } else { vec![told - 1, 9, 77] };
            // What it is firmly over now is not asked about a second time.
            let past: Vec<u64> = all.iter().copied().filter(|&id| id != 77).collect();
            assert_eq!((&*w.before.borrow(), &*w.past.borrow()), (&firm, &past), "kind {kind}");
            // What it has sunk past eases it away, and stops it no further.
            let (ease, rest) = asked.split_at(if first { 0 } else { circles.len() });
            assert_eq!(*w.little.borrow(), [less(ease.len()), less(rest.len())].concat(), "kind {kind}");
            assert!(ease.iter().all(|a| a.1 == firm) && rest.iter().all(|a| a.1 == all), "kind {kind}: {firm:?} {all:?} {asked:?}");
            for asked in [ease, rest].into_iter().filter(|a| !a.is_empty()) {
                assert!(
                    asked.len() == circles.len() && asked.iter().zip(circles.iter()).all(|(a, c)| a.0.iter().zip(c).all(|(a, c)| (a - c).abs() < 1e-3)),
                    "{asked:?}\n{circles:?}"
                );
            }
        }
        w.asked.borrow_mut().clear();
        w.little.borrow_mut().clear();
        p.step(&w, &Input::default(), 1.0 / 120.0);
        // One round after the other there is no room, until nothing is left to look at. Then it is asked about as one piece.
        assert_eq!(*w.little.borrow(), [less(w.circles.borrow().len()), less(99), vec![0]].concat(), "kind {kind}");
        let asked = w.asked.borrow();
        let whole: Vec<_> = asked.iter().filter(|a| (a.0[3] - reach).abs() < 0.01).collect();
        let ways = [vec![5, 77], vec![5, 9, 77]];
        assert!(whole.len() == 1 && whole[0].1 == ways[1] && asked.iter().all(|a| ways.contains(&a.1)), "kind {kind}: {whole:?} of {}", asked.len());
        // Pushed aside on a slope, it is asked about anew as high as it is there.
        let off = asked.iter().filter(|a| a.0[3] < 0.9 * reach).map(|([x, y, under, _], _)| (under - 0.25 - 0.1 * x - 0.1 * y).abs()).fold(0.0, f32::max);
        assert!(off < 5e-4, "kind {kind}: {off} m from where the ground carries it");
    }
}

/// Level ground, and to the east of 0 a roof 2 m above it, so wide, whose walls stop whoever is not over it.
struct Terrace(f32);
impl Terrace {
    fn beside(&self, x: f32, y: f32, r: f32) -> [f32; 2] {
        if x <= -r || x >= self.0 + r {
            [x, y]
        } else if x < 0.5 * self.0 {
            [-r, y]
        } else {
            [self.0 + r, y]
        }
    }
}
impl World for Terrace {
    fn ground(&self, _: f32, _: f32) -> Option<f32> {
        Some(0.0)
    }
    fn push_out(&self, x: f32, y: f32, z: f32, r: f32) -> [f32; 2] {
        if z < 1.5 { self.beside(x, y, r) } else { [x, y] }
    }
    fn push_wheels(&self, x: f32, y: f32, _: f32, under: f32, r: f32, over: &[u64]) -> [f32; 2] {
        if under < 2.0 && over.is_empty() { self.beside(x, y, r) } else { [x, y] }
    }
    fn over(&self, z: f32, circles: &[[f32; 4]], before: &[u64], deep: bool) -> Vec<u64> {
        let above = |c: &&[f32; 4]| c[0] > -c[3] && c[0] < self.0 + c[3];
        if circles.iter().filter(above).any(|c| c[2] >= 2.0 || !before.is_empty() && (deep || z >= 1.5)) { vec![5] } else { vec![] }
    }
    fn roof_of(&self, x: f32, _: f32, over: &[u64]) -> Option<f32> {
        (x > 0.0 && x < self.0 && over == [5]).then_some(2.0)
    }
    fn ray(&self, _: [f32; 3], _: [f32; 3]) -> f32 {
        1.0
    }
}
/// Whoever comes from above lands on the roof of what the car is over, gets out there beside the car, and finds it there again; on the way
/// down from it the car is in the air as over any edge. From the ground nobody gets up.
#[test]
fn a_car_stands_on_the_roof_of_what_it_is_over() {
    let w = Terrace(f32::INFINITY);
    let still = Input { brake: true, ..Default::default() };
    let west = -std::f32::consts::FRAC_PI_2;
    for kind in 0..4 {
        let mut p = Player::new([20.0, 0.0, 2.5], west);
        p.enter(Car { pos: [20.0, 0.0, 2.5], heading: west, pitch: 0.0, roll: 0.0, speed: 0.0, steer: 0.0, wheel: 0.0, paint: 0, kind });
        for _ in 0..240 {
            p.step(&w, &still, 1.0 / 60.0);
        }
        assert!((p.pos[2] - 2.0).abs() < 0.02 && (p.pos[0] - 20.0).abs() < 0.02, "kind {kind} stands at {:?}", p.pos);
        let car = p.leave(&w).unwrap();
        let beside = (p.pos[0] - 20.0).hypot(p.pos[1]);
        assert!(beside > 1.0 && (p.pos[2] - 2.0).abs() < 0.02, "kind {kind}: the driver gets out at {:?}", p.pos);
        for _ in 0..60 {
            p.step(&w, &Input::default(), 1.0 / 60.0);
        }
        p.enter(car);
        for _ in 0..60 {
            p.step(&w, &still, 1.0 / 60.0);
        }
        assert!((p.pos[2] - 2.0).abs() < 0.02 && (p.pos[0] - 20.0).abs() < 0.05, "kind {kind} is found again at {:?}", p.pos);
        // Down over the edge, and back against the wall.
        let mut most = 0.0f32;
        for k in 0..60 * 16 {
            let (was, speed) = (p.pos, p.car.unwrap().speed.abs());
            p.step(&w, &Input { ahead: if k < 60 * 6 { 0.5 } else { -0.5 }, ..Default::default() }, 1.0 / 60.0);
            most = most.max((p.pos[0] - was[0]).hypot(p.pos[1] - was[1]) - speed.max(p.car.unwrap().speed.abs()) / 60.0);
        }
        let half = [2.35, 2.375, 2.85, 6.0][kind as usize];
        assert!(most < 0.36 && p.pos[2].abs() < 0.05 && p.pos[0] < 0.05 - half, "kind {kind}: {most} m more than it drove, to {:?}", p.pos);
        // One that hangs over an edge leans as far as cars do, and is taken over like that by its first step.
        p.enter(Car { pos: [20.0, 0.0, 2.0], heading: west, pitch: -0.75, roll: 0.7, speed: 0.0, steer: 0.0, wheel: 0.0, paint: 0, kind });
        assert_eq!(p.car.unwrap().pitch, 0.0, "kind {kind} before that");
        p.step(&w, &still, 1.0 / 60.0);
        let car = p.car.unwrap();
        assert!((car.pitch + 0.75).abs() < 0.05 && (car.roll - 0.7).abs() < 0.05, "kind {kind} is taken over as {car:?}");
    }
}

/// The same terrace where all that is known of the ground is a deck far overhead.
struct Vault(Terrace);
impl World for Vault {
    fn ground(&self, _: f32, _: f32) -> Option<f32> {
        Some(50.0)
    }
    fn push_out(&self, x: f32, y: f32, z: f32, r: f32) -> [f32; 2] {
        self.0.push_out(x, y, z, r)
    }
    fn push_wheels(&self, x: f32, y: f32, z: f32, under: f32, r: f32, over: &[u64]) -> [f32; 2] {
        self.0.push_wheels(x, y, z, under, r, over)
    }
    fn over(&self, z: f32, circles: &[[f32; 4]], before: &[u64], deep: bool) -> Vec<u64> {
        self.0.over(z, circles, before, deep)
    }
    fn roof_of(&self, x: f32, y: f32, over: &[u64]) -> Option<f32> {
        self.0.roof_of(x, y, over)
    }
    fn ray(&self, from: [f32; 3], to: [f32; 3]) -> f32 {
        self.0.ray(from, to)
    }
}
#[test]
fn a_car_stands_on_a_roof_below_a_deck_and_not_on_the_deck() {
    let w = Vault(Terrace(f32::INFINITY));
    for kind in 0..4 {
        let mut p = Player::new([20.0, 0.0, 2.5], 0.0);
        p.enter(Car { pos: [20.0, 0.0, 2.5], heading: 0.0, pitch: 0.0, roll: 0.0, speed: 0.0, steer: 0.0, wheel: 0.0, paint: 0, kind });
        for _ in 0..240 {
            p.step(&w, &Input::default(), 1.0 / 60.0);
        }
        assert!((p.pos[2] - 2.0).abs() < 0.02, "kind {kind} stands at {:?}", p.pos);
    }
}

/// Down across a wall that is thinner than the car is long, with wheels on both sides of it: it is eased off the wall to one side, and
/// neither jumps nor stays there. Whoever drives on or backs up all the while does not get through it.
#[test]
fn a_car_that_comes_down_across_a_thin_wall_is_eased_off_it() {
    let east = std::f32::consts::FRAC_PI_2;
    for kind in 0..4 {
        for (wide, at) in [(0.4, 0.1), (0.4, 0.3), (1.0, 0.9), (1.6, 0.7)] {
            for ahead in [0.0, 0.6, -0.6] {
                let w = Terrace(wide);
                let mut p = Player::new([at, 0.0, 2.2], east);
                p.enter(Car { pos: [at, 0.0, 2.2], heading: east, pitch: 0.0, roll: 0.0, speed: 0.0, steer: 0.0, wheel: 0.0, paint: 0, kind });
                let mut most = 0.0f32;
                for _ in 0..60 * 8 {
                    let (was, speed) = (p.pos, p.car.unwrap().speed.abs());
                    p.step(&w, &Input { ahead, ..Default::default() }, 1.0 / 60.0);
                    most = most.max((p.pos[0] - was[0]).hypot(p.pos[1] - was[1]) - speed.max(p.car.unwrap().speed.abs()) / 60.0);
                }
                let (half, x) = ([2.35, 2.375, 2.85, 6.0][kind as usize], p.pos[0]);
                assert!(
                    most < 0.1 && (x < 0.01 - half || x > wide + half - 0.01),
                    "kind {kind}, wall of {wide} m, ahead {ahead}: {most} m more than it drove, to {x}"
                );
                assert!((x < 0.0) == (at < 0.5 * wide), "kind {kind}, wall of {wide} m, ahead {ahead}: from {at} to {x}");
            }
        }
    }
}
/// The same for a car that comes down along the wall, whichever way it looks: it goes to the side where most of it is.
#[test]
fn a_car_that_comes_down_along_a_thin_wall_is_eased_off_it() {
    use std::f32::consts::PI;
    for kind in 0..4 {
        for (wide, at) in [(0.4, -0.3), (0.4, 0.05), (0.4, 0.35), (0.4, 0.7), (1.0, 0.45), (1.0, 0.55)] {
            for heading in [0.0, PI, -PI, 3e-4, PI - 3e-4] {
                let w = Terrace(wide);
                let mut p = Player::new([at, 0.0, 1.9], heading);
                p.enter(Car { pos: [at, 0.0, 2.2], heading, pitch: 0.0, roll: 0.0, speed: 0.0, steer: 0.0, wheel: 0.0, paint: 0, kind });
                let mut most = 0.0f32;
                for _ in 0..60 * 6 {
                    let was = p.pos;
                    p.step(&w, &Input::default(), 1.0 / 60.0);
                    most = most.max((p.pos[0] - was[0]).hypot(p.pos[1] - was[1]));
                }
                let (half, x) = ([0.92, 0.97, 1.01, 1.27][kind as usize], p.pos[0]);
                assert!(
                    most < 0.1 && if at < 0.5 * wide { x < 0.01 - half } else { x > wide + half - 0.01 },
                    "kind {kind}, wall of {wide} m, heading {heading}: from {at} to {x}, {most} m at once"
                );
            }
        }
    }
}

/// Something as wide as it is long, high up, and nothing else: who goes all of the way out of it, and who asks for a little of it at each step.
struct Asks {
    /// Questions for all of the way, and for a little of it.
    asked: Cell<[u32; 2]>,
    /// How much has to be looked at to answer one.
    needs: u32,
    /// How much has been looked at.
    looked: Cell<u32>,
}
impl Asks {
    fn new(needs: u32) -> Self {
        Self { asked: Cell::default(), needs, looked: Cell::default() }
    }
}
impl World for Asks {
    fn ground(&self, _: f32, _: f32) -> Option<f32> {
        Some(0.0)
    }
    fn push_out(&self, x: f32, y: f32, _: f32, r: f32) -> [f32; 2] {
        let [all, little] = self.asked.get();
        self.asked.set([all + u32::from(r > 1.0), little]);
        [x, y]
    }
    fn way_out(&self, x: f32, y: f32, z: f32, r: f32, wheels: Option<(f32, &[u64])>, left: &mut u32) -> [f32; 2] {
        let given = *left == 600_000 || *left == 300_000 && z == 0.0;
        assert!(given && wheels.is_none(), "a question in the air is given as much as any other, or is not asked: {left} at {z} m");
        let [all, little] = self.asked.get();
        self.asked.set([all, little + 1]);
        self.looked.set(self.looked.get() + self.needs.min(*left));
        *left = left.saturating_sub(self.needs);
        if *left > 0 { [x + r, y] } else { [x, y] }
    }
    fn ray(&self, _: [f32; 3], _: [f32; 3]) -> f32 {
        1.0
    }
}
/// Whoever flies close to a wall is led away from it, and whoever comes down over one is led beside it: some of the way at each step. They ask
/// which way that is, and not for all of it to be looked for each time.
#[test]
fn who_drifts_asks_for_the_way_and_not_for_room() {
    let w = Asks::new(200_000);
    let mut p = Player::new([0.0, 0.0, 30.0], 0.0);
    p.step(&w, &Input { fly: true, ..Default::default() }, 1.0 / 120.0);
    w.asked.set([0; 2]);
    for _ in 0..60 {
        p.step(&w, &Input::default(), 1.0 / 120.0);
    }
    assert_eq!((p.mode, w.asked.get()), (Mode::Fly, [0, 60]));
    // 1.2 m to go, and at most 3 m of it in a second.
    assert!((p.pos[0] - 1.5).abs() < 0.05 && p.pos[1] == 0.0, "{:?}", p.pos);
    p.step(&w, &Input { fly: true, ..Default::default() }, 1.0 / 120.0);
    let (was, asked) = (p.pos, w.asked.get());
    for _ in 0..30 {
        p.step(&w, &Input::default(), 1.0 / 120.0);
    }
    assert_eq!((w.asked.get()[0], w.asked.get()[1] - asked[1]), (0, 30), "{:?}", p.mode);
    assert!(p.pos[0] > was[0] + 0.1 && p.pos[2] < was[2], "{was:?} {:?}", p.pos);
}
/// In the air a dear question is answered now and then, and seven in a row to begin with. However long somebody hangs in a pile, no more is
/// looked at than comes in with the steps, and somebody who comes down there has the same to live on.
#[test]
fn in_the_air_one_looks_much_at_once_but_not_for_long() {
    for (needs, came) in [(150_000, true), (590_000, true), (2_000_000, false)] {
        let w = Asks::new(needs);
        let mut p = Player::new([0.0, 0.0, 30.0], 0.0);
        let go = |p: &mut Player, fly| p.step(&w, &Input { fly, ..Default::default() }, 1.0 / 120.0);
        let (mut sum, mut row) = (0, Some(0));
        let mut look = |k: u32| {
            let one = w.looked.take();
            sum += one;
            assert!(one <= 600_000 && sum <= 3_000_000 + 200_000 * k, "{one} at step {k}, {sum} in all");
            row = row.filter(|_| one > 0).map(|n| n + 1);
            if one == 0 { u32::MAX } else { row.unwrap_or(u32::MAX) }
        };
        let mut first = 0;
        for k in 1..=240 {
            go(&mut p, k == 1);
            let n = look(k);
            first = if n == u32::MAX { first } else { n };
        }
        assert_eq!(p.mode, Mode::Fly);
        assert!(if needs < 200_000 { first == 240 } else { (6..=8).contains(&first) }, "{needs}: {first} in a row");
        assert_eq!(p.pos[0] > 1.0, came, "{needs}: {:?}", p.pos);
        for k in 241..=600 {
            go(&mut p, k == 241);
            look(k);
        }
        assert_eq!(p.mode, Mode::Walk);
    }
}

/// Who lands, walks and takes off again is not led the way that was told in the flight before, when the first steps cannot ask yet.
#[test]
fn a_new_flight_begins_without_the_way_of_the_last_one() {
    let mut unasked = 0;
    for wait in 0..3 {
        let w = Asks::new(590_000);
        let mut p = Player::new([0.0, 0.0, 30.0], 0.0);
        let go = |p: &mut Player, fly| p.step(&w, &Input { fly, ..Default::default() }, 1.0 / 120.0);
        go(&mut p, true);
        (0..240 + wait).for_each(|_| go(&mut p, false));
        go(&mut p, true);
        (0..600).for_each(|_| go(&mut p, false));
        assert_eq!(p.mode, Mode::Walk);
        w.looked.take();
        let x = p.pos[0];
        // What is shown is a step behind.
        go(&mut p, true);
        go(&mut p, false);
        if w.looked.take() == 0 {
            unasked += 1;
            assert_eq!((p.mode, p.pos[0]), (Mode::Fly, x));
        }
    }
    assert!(unasked > 0);
}

/// A house from 0 to 60 m east and as long as one likes to the north, where the way out has to be looked for a while.
struct Hall(u32, Cell<u32>);
impl World for Hall {
    fn ground(&self, _: f32, _: f32) -> Option<f32> {
        Some(0.0)
    }
    fn push_out(&self, x: f32, y: f32, _: f32, _: f32) -> [f32; 2] {
        [x, y]
    }
    fn way_out(&self, x: f32, y: f32, _: f32, r: f32, _: Option<(f32, &[u64])>, left: &mut u32) -> [f32; 2] {
        self.1.set(self.1.get() + 1);
        *left -= self.0;
        if x > -r { [-r, y] } else { [x, y] }
    }
    fn ray(&self, _: [f32; 3], _: [f32; 3]) -> f32 {
        1.0
    }
}
/// Whoever races through a large house is led out of it in the same way where not every step can ask: the others go the way that was told last.
#[test]
fn a_step_that_cannot_ask_in_the_air_goes_the_way_told_last() {
    let race = |needs| {
        let (w, mut p) = (Hall(needs, Cell::new(0)), Player::new([20.0, 0.0, 30.0], 0.0));
        for k in 0..360 {
            p.step(&w, &Input { fly: k == 0, ahead: 1.0, run: true, ..Default::default() }, 1.0 / 120.0);
        }
        assert_eq!(p.mode, Mode::Fly);
        (p.pos, w.1.get())
    };
    let ((cheap, all), (dear, some)) = (race(10), race(290_000));
    assert_eq!(all, 360);
    assert!((245..280).contains(&some), "{some}");
    assert!(cheap[0] < 11.5 && cheap[1] > 150.0, "{cheap:?}");
    assert!((0..3).all(|k| (cheap[k] - dear[k]).abs() < 1e-3), "{cheap:?} {dear:?}");
}

/// Walls along the north, 3 m high, each from so far east to so far east. Whoever is lower is put to the nearest place between or beside them.
struct Rows(&'static [[f32; 2]]);
impl World for Rows {
    fn ground(&self, _: f32, _: f32) -> Option<f32> {
        Some(0.0)
    }
    fn push_out(&self, x: f32, y: f32, z: f32, r: f32) -> [f32; 2] {
        let free = |x: f32| z >= 3.0 || self.0.iter().all(|w| x <= w[0] - r || x >= w[1] + r);
        let to = self.0.iter().flat_map(|w| [w[0] - r, w[1] + r]).filter(|&x| free(x)).min_by(|a, b| (a - x).abs().total_cmp(&(b - x).abs()));
        [if free(x) { x } else { to.unwrap_or(x) }, y]
    }
    fn ray(&self, _: [f32; 3], _: [f32; 3]) -> f32 {
        1.0
    }
}
/// How far east somebody is at each step who comes down from `z` at `x`.
fn comes_down(w: &Rows, x: f32, z: f32) -> Vec<f32> {
    let mut p = Player::new([x, 0.0, z], 0.0);
    let at = |_| {
        p.step(w, &Input::default(), 1.0 / 120.0);
        p.pos[0]
    };
    let all = (0..240).map(at).collect();
    assert!(p.mode == Mode::Walk && p.pos[2] < 0.01, "{:?}", p.pos);
    all
}
#[test]
fn whoever_sinks_past_the_edge_of_a_roof_is_eased_off_it() {
    let all = comes_down(&Rows(&[[-10.0, 0.0]]), 0.05, 5.0);
    assert!((all[239] - 0.35).abs() < 1e-3 && all[0] == 0.05, "{all:?}");
    assert!(all.windows(2).all(|x| (0.0..0.0601).contains(&(x[1] - x[0]))), "{all:?}");
}
#[test]
fn whoever_is_inside_a_wall_is_out_of_it_at_once() {
    let all = comes_down(&Rows(&[[-10.0, 0.0]]), -2.0, 0.0);
    // The first picture lies between where they were and the first step.
    assert!((all[1] - 0.35).abs() < 1e-3, "{all:?}");
}
/// The nearest place with room is behind a wall, and nobody goes through one.
#[test]
fn whoever_falls_into_a_gap_too_narrow_for_them_is_not_eased_through_its_wall() {
    let all = comes_down(&Rows(&[[-0.4, -0.3], [0.3, 0.4]]), 0.1, 5.0);
    assert!(all.iter().all(|x| x.abs() < 0.3), "{all:?}");
}

/// A thicket up to `top`, from 0 to 10 m east, with gaps that are too narrow for anybody. Which way is out of it nobody is told soon, and whoever asks for all of it gets to 13 m, or
/// stays where they are if there is no way.
struct Thicket {
    top: f32,
    way: bool,
    asked: Cell<u32>,
}
impl World for Thicket {
    fn ground(&self, _: f32, _: f32) -> Option<f32> {
        Some(0.0)
    }
    fn push_out(&self, x: f32, y: f32, z: f32, r: f32) -> [f32; 2] {
        self.asked.set(self.asked.get() + 1);
        if !self.way || self.has_room(x, y, z, r, None) { [x, y] } else { [13.0, y] }
    }
    fn way_out(&self, x: f32, y: f32, z: f32, r: f32, wheels: Option<(f32, &[u64])>, left: &mut u32) -> [f32; 2] {
        assert!(*left <= if wheels.is_some() { 60_000 } else { 300_000 }, "{left}");
        if !self.has_room(x, y, z, r, None) {
            *left = 0;
        }
        [x, y]
    }
    fn has_room(&self, x: f32, _: f32, z: f32, r: f32, _: Option<(f32, &[u64])>) -> bool {
        r < 0.1 || z + 0.5 >= self.top || x <= -r || x >= 10.0 + r
    }
    fn ray(&self, _: [f32; 3], _: [f32; 3]) -> f32 {
        1.0
    }
}
/// Nobody walks or drives into what they would not soon find the way out of. Who is in it all the same is put out of it at once and has not
/// to ask again: people when they are at the ground, however long they fall through it.
#[test]
fn all_of_the_way_out_is_asked_for_once() {
    use core::f32::consts::FRAC_PI_2;
    let go = |p: &mut Player, w: &Thicket, i: &Input, seconds: i32| (0..60 * seconds).for_each(|_| p.step(w, i, 1.0 / 60.0));
    let thicket = |top, way| Thicket { top, way, asked: Cell::new(0) };
    let ahead = Input { ahead: 1.0, run: true, ..Default::default() };
    let w = thicket(40.0, true);
    let mut p = Player::new([-2.0, 0.0, 0.0], FRAC_PI_2);
    go(&mut p, &w, &ahead, 3);
    assert!((-0.5..-0.34).contains(&p.pos[0]) && w.asked.get() == 0, "{:?}, asked {} times", p.pos, w.asked.get());
    // They stand there, and do not go on running on the spot.
    let stride = p.stride;
    go(&mut p, &w, &ahead, 1);
    assert!(p.stride == stride && p.speed < 0.1, "{stride} {} {}", p.stride, p.speed);
    go(&mut p, &w, &Input { ahead: -1.0, ..Default::default() }, 1);
    assert!(p.pos[0] < -1.0, "and away from it again: {:?}", p.pos);

    // From above into it.
    let w = thicket(5.0, true);
    let mut p = Player::new([5.0, 0.0, 6.0], 0.0);
    while p.pos[2] > 0.1 {
        assert_eq!((p.pos[0], w.asked.get()), (5.0, 0), "{:?}", p.pos);
        p.step(&w, &Input::default(), 1.0 / 120.0);
    }
    go(&mut p, &w, &ahead, 1);
    assert!((12.9..13.1).contains(&p.pos[0]) && w.asked.get() == 1, "{:?}, asked {} times", p.pos, w.asked.get());

    let car = |x| Car { pos: [x, 0.0, 0.0], heading: FRAC_PI_2, pitch: 0.0, roll: 0.0, speed: 6.0, steer: 0.0, wheel: 0.0, paint: 0, kind: 0 };
    for (way, x, to) in [(true, -5.0, -3.5..-2.3), (true, 5.0, 12.5..99.0), (false, 5.0, 4.9..5.1)] {
        let w = thicket(40.0, way);
        let mut p = Player::new([x, 0.0, 0.0], 0.0);
        p.enter(car(x));
        go(&mut p, &w, &Input { ahead: 0.5, ..Default::default() }, 3);
        assert!(to.contains(&p.pos[0]) && w.asked.get() == u32::from(x > 0.0), "from {x} to {:?}, asked {} times", p.pos, w.asked.get());
    }
}

/// A car that no way out was found for is not given up for good: once it has had room, all of the way is asked for again.
#[test]
fn a_car_that_had_room_again_is_put_out_of_the_next_thicket() {
    let mut p = Player::new([5.0, 0.0, 0.0], 0.0);
    p.enter(Car { pos: [5.0, 0.0, 0.0], heading: 0.0, pitch: 0.0, roll: 0.0, speed: 0.0, steer: 0.0, wheel: 0.0, paint: 0, kind: 0 });
    // Nowhere to go, then nothing there at all, then a thicket with a way out.
    for (top, way, asked, to) in [(40.0, false, 1, 5.0), (-9.0, false, 0, 5.0), (40.0, true, 1, 13.0)] {
        let w = Thicket { top, way, asked: Cell::new(0) };
        (0..240).for_each(|_| p.step(&w, &Input::default(), 1.0 / 60.0));
        assert!(w.asked.get() == asked && (p.pos[0] - to).abs() < 0.5, "up to {top}: {:?}, asked {} times", p.pos, w.asked.get());
    }
}

/// A slope with no room for a car anywhere. What is asked for the car as one piece is noted: how much lower than its middle it was held,
/// and whether the question had a limit.
struct Full {
    /// How much is looked at for each circle.
    dear: u32,
    asked: RefCell<Vec<(f32, bool)>>,
}
impl World for Full {
    fn ground(&self, _: f32, y: f32) -> Option<f32> {
        Some(0.2 * y)
    }
    fn push_out(&self, x: f32, y: f32, _: f32, _: f32) -> [f32; 2] {
        [x, y]
    }
    fn push_wheels(&self, x: f32, y: f32, z: f32, under: f32, r: f32, _: &[u64]) -> [f32; 2] {
        assert!(r > 2.0, "only the car as one piece is asked about without a limit");
        self.asked.borrow_mut().push((z - under, false));
        [x + 1.0, y]
    }
    fn has_room(&self, _: f32, _: f32, _: f32, _: f32, wheels: Option<(f32, &[u64])>) -> bool {
        wheels.is_none()
    }
    fn way_out(&self, x: f32, y: f32, z: f32, r: f32, wheels: Option<(f32, &[u64])>, left: &mut u32) -> [f32; 2] {
        let Some((under, _)) = wheels else { return [x, y] };
        if *left <= self.dear {
            *left = 0;
            return [x, y];
        }
        *left -= self.dear;
        if r > 2.0 {
            self.asked.borrow_mut().push((z - under, true));
        }
        [x + 0.01, y]
    }
    fn ray(&self, _: [f32; 3], _: [f32; 3]) -> f32 {
        1.0
    }
}
/// A car without room is asked about where its middle is, step after step, as long as that is soon told. Only when it is not, all of the way
/// is asked for: once, and from where the car is held lowest.
#[test]
fn a_car_without_room_is_put_elsewhere_by_the_short_answer_first() {
    let go = |dear| {
        let w = Full { dear, asked: RefCell::default() };
        let mut p = Player::new([0.0; 3], 0.0);
        p.enter(Car { pos: [0.0; 3], heading: 0.0, pitch: 0.2_f32.atan(), roll: 0.0, speed: 0.0, steer: 0.0, wheel: 0.0, paint: 0, kind: 0 });
        (0..30).for_each(|_| p.step(&w, &Input::default(), 1.0 / 60.0));
        w.asked.take()
    };
    let short = go(1);
    assert!(short.len() >= 30 && short.iter().all(|a| a.1 && a.0.abs() < 0.01), "{short:?}");
    let long = go(30_000);
    assert!(long.len() == 1 && !long[0].1 && (0.2..0.25).contains(&long[0].0), "{long:?}");
}

/// All of the way is asked for when no short answer comes for the first time, however long short ones came before that and did not help. It is not
/// asked for again as long as the car has no room, however often short ones come in between.
#[test]
fn a_car_without_room_remembers_that_all_of_the_way_did_not_help() {
    let mut p = Player::new([0.0; 3], 0.0);
    p.enter(Car { pos: [0.0; 3], heading: 0.0, pitch: 0.2_f32.atan(), roll: 0.0, speed: 0.0, steer: 0.0, wheel: 0.0, paint: 0, kind: 0 });
    let whole = [1, 30_000, 1, 30_000].map(|dear| {
        let w = Full { dear, asked: RefCell::default() };
        (0..180).for_each(|_| p.step(&w, &Input::default(), 1.0 / 60.0));
        w.asked.take().iter().filter(|a| !a.1).count()
    });
    assert_eq!(whole, [0, 1, 0, 0]);
}

/// Which way is out is never soon found here: not for a car anywhere, or only not off the edge of something that it stands on until it is
/// `sunk` and is then past.
struct Vain {
    sunk: Cell<Option<bool>>,
    looked: Cell<u32>,
    /// How far east it seemed to be, as far as it was looked for.
    seems: f32,
}
impl World for Vain {
    fn ground(&self, _: f32, _: f32) -> Option<f32> {
        Some(0.0)
    }
    fn push_out(&self, x: f32, y: f32, _: f32, _: f32) -> [f32; 2] {
        [x, y]
    }
    fn has_room(&self, _: f32, _: f32, _: f32, _: f32, wheels: Option<(f32, &[u64])>) -> bool {
        wheels.is_none_or(|(_, over)| self.sunk.get().is_some() && over == [7])
    }
    fn way_out(&self, x: f32, y: f32, z: f32, r: f32, wheels: Option<(f32, &[u64])>, left: &mut u32) -> [f32; 2] {
        if !self.has_room(x, y, z, r, wheels) {
            let looked = core::mem::take(left);
            self.looked.set(self.looked.get() + looked);
            return if looked > 0 { [x + self.seems, y] } else { [x, y] };
        }
        [x, y]
    }
    fn over(&self, _: f32, _: &[[f32; 4]], before: &[u64], deep: bool) -> Vec<u64> {
        match self.sunk.get() {
            Some(sunk) if !deep && !sunk => vec![7],
            Some(_) if deep => before.to_vec(),
            _ => vec![],
        }
    }
    fn ray(&self, _: [f32; 3], _: [f32; 3]) -> f32 {
        1.0
    }
}
/// A car that rests where it was not soon found which way is out does not ask again at every step: only when it has moved, and once a second,
/// for a block that comes in may have changed the place.
#[test]
fn a_resting_car_does_not_ask_in_vain_over_and_over() {
    for sunk in [None, Some(false)] {
        let w = Vain { sunk: Cell::new(sunk), looked: Cell::default(), seems: 0.0 };
        let mut p = Player::new([0.0; 3], 0.0);
        p.enter(Car { pos: [0.0; 3], heading: 0.0, pitch: 0.0, roll: 0.0, speed: 0.0, steer: 0.0, wheel: 0.0, paint: 0, kind: 2 });
        let go = |p: &mut Player, n, ahead| (0..n).for_each(|_| p.step(&w, &Input { ahead, ..Default::default() }, 1.0 / 60.0));
        go(&mut p, 60, 0.0);
        if sunk.is_some() {
            assert_eq!(w.looked.take(), 0);
            w.sunk.set(Some(true));
        }
        go(&mut p, 240, 0.0);
        w.looked.take();
        go(&mut p, 600, 0.0);
        let looked = w.looked.take();
        assert!((9 * 60_000..=11 * 60_000).contains(&looked), "{sunk:?}: {looked} in ten seconds");
        // With the foot hardly on the pedal it moves by less than a millimetre at a step, and does not ask at each.
        go(&mut p, 60, 0.05);
        let looked = w.looked.take();
        assert!((2 * 60_000..60 * 60_000).contains(&looked), "{sunk:?}: {looked} in a second");
        // With the foot down it wants out, and asks as soon as it has moved.
        go(&mut p, 60, 0.5);
        let looked = w.looked.take();
        assert!(looked > 20 * 60_000, "{sunk:?}: {looked} in a second");
    }
}

/// Nor does a wall hit it that it may not have met: it only loses speed where it is held up.
#[test]
fn a_car_is_not_hit_by_half_an_answer() {
    let w = Vain { sunk: Cell::new(None), looked: Cell::default(), seems: -0.5 };
    let mut p = Player::new([0.0; 3], core::f32::consts::FRAC_PI_2);
    p.enter(Car { pos: [0.0; 3], heading: core::f32::consts::FRAC_PI_2, pitch: 0.0, roll: 0.0, speed: 10.0, steer: 0.0, wheel: 0.0, paint: 0, kind: 0 });
    let mut speed = |_| {
        p.step(&w, &Input::default(), 1.0 / 120.0);
        p.speed
    };
    let speeds = [0; 4].map(&mut speed);
    assert!(speeds[1..].iter().all(|v| (0.01..2.1).contains(v)), "{speeds:?} m/s east");
}

/// A field with a wall in the west, which counts what cars ask. In a restless one a car is over something else at each step, which changes
/// nothing for it but that it has to ask again.
struct Field {
    asked: Cell<u32>,
    /// How often the wall was in somebody's way.
    pushed: Cell<u32>,
    restless: bool,
}
impl World for Field {
    fn ground(&self, _: f32, _: f32) -> Option<f32> {
        Some(0.0)
    }
    fn push_out(&self, x: f32, y: f32, _: f32, r: f32) -> [f32; 2] {
        self.asked.set(self.asked.get() + 1);
        self.pushed.set(self.pushed.get() + u32::from(x < r - 1.5));
        [x.max(r - 1.5), y]
    }
    fn over(&self, _: f32, _: &[[f32; 4]], before: &[u64], _: bool) -> Vec<u64> {
        if self.restless { vec![before.first().map_or(1, |n| n + 1)] } else { vec![] }
    }
    fn ray(&self, _: [f32; 3], _: [f32; 3]) -> f32 {
        1.0
    }
}
/// A car that stands still has as much room as at the step before. It asks once a second, for a block that comes in may have changed the
/// place, and as soon as it moves at every step again: it goes no other way for that.
#[test]
fn a_car_that_stands_still_does_not_ask_at_every_step_whether_it_has_room() {
    for kind in 0..4 {
        let [still, asking] = [false, true].map(|restless| {
            let w = Field { asked: Cell::default(), pushed: Cell::default(), restless };
            let mut p = Player::new([0.0; 3], 0.0);
            p.enter(Car { pos: [0.0; 3], heading: 0.0, pitch: 0.0, roll: 0.0, speed: 0.0, steer: 0.0, wheel: 0.0, paint: 0, kind });
            let mut go = |n, side: f32| {
                (0..n).for_each(|_| p.step(&w, &Input { ahead: -side, side, ..Default::default() }, 1.0 / 120.0));
                (w.asked.take(), p.pos)
            };
            let one = go(1, 0.0).0;
            go(600, 0.0);
            let asked = go(1200, 0.0).0 / one;
            assert!(if restless { asked >= 1200 } else { (9..=11).contains(&asked) }, "{kind}: {asked} times in ten seconds");
            // To the left, into the wall.
            let way: Vec<_> = (0..600).map(|_| go(1, -1.0)).collect();
            assert!(w.pushed.get() > 10 && way.iter().all(|(asked, _)| *asked >= one), "{kind}");
            way.into_iter().map(|(_, at)| at).collect::<Vec<_>>()
        });
        assert_eq!(still, asking, "{kind}");
    }
}

/// The same field, and the ground trembles by half a millimetre.
struct Trembling(Field, Cell<u32>);
impl World for Trembling {
    fn ground(&self, _: f32, _: f32) -> Option<f32> {
        self.1.set(self.1.get() + 1);
        Some(if self.1.get() / 400 % 2 == 0 { 0.0 } else { 5e-4 })
    }
    fn push_out(&self, x: f32, y: f32, z: f32, r: f32) -> [f32; 2] {
        self.0.push_out(x, y, z, r)
    }
    fn ray(&self, _: [f32; 3], _: [f32; 3]) -> f32 {
        1.0
    }
}
/// A car wedged at an angle may rock on its springs for good, by less than anybody can see. That is standing still, too.
#[test]
fn a_car_that_only_rocks_on_its_springs_stands_still() {
    let w = Trembling(Field { asked: Cell::default(), pushed: Cell::default(), restless: false }, Cell::default());
    let mut p = Player::new([0.0; 3], 0.0);
    p.enter(Car { pos: [0.0; 3], heading: 0.0, pitch: 0.0, roll: 0.0, speed: 0.0, steer: 0.0, wheel: 0.0, paint: 0, kind: 0 });
    let mut go = |n| {
        let mut z = std::collections::BTreeSet::new();
        for _ in 0..n {
            p.step(&w, &Input::default(), 1.0 / 120.0);
            z.insert(p.pos[2].to_bits());
        }
        (w.0.asked.take(), z.len())
    };
    let one = go(1).0;
    go(600);
    let (asked, heights) = go(1200);
    assert!(heights > 100, "{heights}");
    assert!((9 * one..=11 * one).contains(&asked), "{asked} in ten seconds, {one} in a step");
}

/// A floor that can give way, and walls 1 m below it, from as far west as one likes to 3 m east.
struct Cellar(Cell<f32>);
impl World for Cellar {
    fn ground(&self, _: f32, _: f32) -> Option<f32> {
        Some(self.0.get())
    }
    fn push_out(&self, x: f32, y: f32, z: f32, r: f32) -> [f32; 2] {
        if z < -1.0 { [x.max(3.0 + r), y] } else { [x, y] }
    }
    fn ray(&self, _: [f32; 3], _: [f32; 3]) -> f32 {
        1.0
    }
}
/// But one that sinks without moving to any side is somewhere else at each step.
#[test]
fn a_car_that_sinks_where_it_stood_is_put_out_of_what_it_sinks_into() {
    for stood in [60, 100, 140, 180] {
        let w = Cellar(Cell::new(0.0));
        let mut p = Player::new([0.0; 3], 0.0);
        p.enter(Car { pos: [0.0; 3], heading: 0.0, pitch: 0.0, roll: 0.0, speed: 0.0, steer: 0.0, wheel: 0.0, paint: 0, kind: 0 });
        (0..stood).for_each(|_| p.step(&w, &Input::default(), 1.0 / 120.0));
        w.0.set(-9.0);
        while p.pos[2] > -1.5 {
            p.step(&w, &Input::default(), 1.0 / 120.0);
        }
        assert!(p.pos[0] > 3.0 && p.pos[2] > -2.0, "stood {stood} steps: {:?}", p.pos);
    }
}

/// What was not looked for to the end is no way out for a car, neither from between walls nor off an edge: its other circles were not asked
/// about any more.
#[test]
fn a_car_does_not_follow_half_an_answer() {
    for sunk in [None, Some(false)] {
        let w = Vain { sunk: Cell::new(sunk), looked: Cell::default(), seems: 0.3 };
        let mut p = Player::new([0.0; 3], 0.0);
        p.enter(Car { pos: [0.0; 3], heading: 0.0, pitch: 0.0, roll: 0.0, speed: 0.0, steer: 0.0, wheel: 0.0, paint: 0, kind: 1 });
        for k in 0..120 {
            if k == 60 && sunk.is_some() {
                w.sunk.set(Some(true));
            }
            p.step(&w, &Input::default(), 1.0 / 60.0);
        }
        assert!(w.looked.get() > 0);
        assert_eq!([p.pos[0], p.pos[1]], [0.0; 2], "{sunk:?}");
    }
}

/// A world that has no short answer to which way is out gives the long one, to a car as to a car.
struct Plain;
impl World for Plain {
    fn ground(&self, _: f32, _: f32) -> Option<f32> {
        Some(0.0)
    }
    fn push_out(&self, x: f32, y: f32, z: f32, r: f32) -> [f32; 2] {
        [x + z, y + r]
    }
    fn push_wheels(&self, x: f32, y: f32, z: f32, under: f32, r: f32, over: &[u64]) -> [f32; 2] {
        [x - z - under, y - r - over.len() as f32]
    }
    fn ray(&self, _: [f32; 3], _: [f32; 3]) -> f32 {
        1.0
    }
}
#[test]
fn without_a_short_answer_the_way_out_is_all_of_it() {
    let mut left = 0;
    assert_eq!(Plain.way_out(1.0, 2.0, 4.0, 8.0, None, &mut left), [5.0, 10.0]);
    assert_eq!(Plain.way_out(1.0, 2.0, 4.0, 8.0, Some((16.0, &[3, 5])), &mut left), [-19.0, -8.0]);
}

/// Whether a car has room is asked for all of it: one that is backed into a thicket has its nose in the open for as long as it goes on.
#[test]
fn a_car_is_not_backed_into_what_its_tail_has_no_room_in() {
    for kind in 0..4 {
        let w = Thicket { top: 40.0, way: true, asked: Cell::new(0) };
        let mut p = Player::new([-12.0, 0.0, 0.0], 0.0);
        p.enter(Car {
            pos: [-12.0, 0.0, 0.0],
            heading: -core::f32::consts::FRAC_PI_2,
            pitch: 0.0,
            roll: 0.0,
            speed: 0.0,
            steer: 0.0,
            wheel: 0.0,
            paint: 0,
            kind,
        });
        let (mut far, half) = (-12.0_f32, [2.35, 2.375, 2.85, 6.0][kind as usize]);
        for _ in 0..600 {
            p.step(&w, &Input { ahead: -1.0, ..Default::default() }, 1.0 / 60.0);
            far = far.max(p.pos[0]);
        }
        assert!((-0.3..0.05).contains(&(far + half)) && w.asked.get() == 0, "kind {kind}: its tail got to {}, asked {} times", far + half, w.asked.get());
    }
}

/// The quarter of the land east of 0 and further to one side than `beside`: only one corner of a car that comes along y = 0 meets it.
struct Corner {
    beside: f32,
    side: f32,
}
impl World for Corner {
    fn ground(&self, _: f32, _: f32) -> Option<f32> {
        Some(0.0)
    }
    fn push_out(&self, x: f32, y: f32, _: f32, _: f32) -> [f32; 2] {
        [x, y]
    }
    fn way_out(&self, x: f32, y: f32, z: f32, r: f32, wheels: Option<(f32, &[u64])>, left: &mut u32) -> [f32; 2] {
        if !self.has_room(x, y, z, r, wheels) {
            *left = 0;
        }
        [x, y]
    }
    fn has_room(&self, x: f32, y: f32, _: f32, r: f32, _: Option<(f32, &[u64])>) -> bool {
        (-x).max(0.0).hypot((self.beside - y * self.side).max(0.0)) >= r
    }
    fn ray(&self, _: [f32; 3], _: [f32; 3]) -> f32 {
        1.0
    }
}
#[test]
fn a_car_is_not_backed_into_what_one_corner_has_no_room_in() {
    for (kind, [wide, long]) in [[1.84, 4.7], [1.94, 4.75], [2.02, 5.7], [2.54, 12.0_f32]].into_iter().enumerate() {
        for side in [1.0, -1.0] {
            let w = Corner { beside: 0.4 * wide, side };
            let mut p = Player::new([-12.0, 0.0, 0.0], 0.0);
            p.enter(Car {
                pos: [-12.0, 0.0, 0.0],
                heading: -core::f32::consts::FRAC_PI_2,
                pitch: 0.0,
                roll: 0.0,
                speed: 0.0,
                steer: 0.0,
                wheel: 0.0,
                paint: 0,
                kind: kind as _,
            });
            let mut far = -12.0_f32;
            for _ in 0..600 {
                p.step(&w, &Input { ahead: -1.0, ..Default::default() }, 1.0 / 60.0);
                far = far.max(p.pos[0]);
            }
            assert!((-0.3..0.05).contains(&(far + 0.5 * long)), "kind {kind}, side {side}: its tail got to {}", far + 0.5 * long);
        }
    }
}
