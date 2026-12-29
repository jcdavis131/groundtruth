//! How the host uses the crate, and what it may throw at it.
mod common;
use common::*;
use std::cell::Cell;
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
    let w = Town { blocks: vec![Block { at: [-6.0, 0.0], half: [5.0, 20.0], turn: 0.0, top: 9.0 }], land: flat };
    let mut p = driver([0.05, 0.0, 0.0], 0.0, 0.0, 0);
    run(&mut p, &w, &Input::default(), 0.5);
    p.leave(&w).unwrap();
    assert!(p.pos[0] > 1.0, "{:?}", p.pos);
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

/// A bridge to the north, 6 m up where it begins, which may climb and is as wide as told, over level land, or a bank of earth like it; it
/// notes what is asked about the circles of a car and about its wheels.
#[derive(Default)]
struct Span {
    earth: bool,
    half: f32,
    climb: f32,
    asked: std::cell::RefCell<Vec<[f32; 4]>>,
    wheels: std::cell::RefCell<Vec<[f32; 2]>>,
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
    fn bridge(&self, x: f32, y: f32, _: f32) -> Option<[f32; 3]> {
        self.wheels.borrow_mut().push([x, y]);
        (!self.earth && x.abs() < self.half).then_some([6.0 + self.climb * y, 0.0, self.climb])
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
    // Over the side it goes and falls. As long as a wheel is on the bridge the others count as if the bridge went on, however far its nose is
    // down. On a bank of earth, and when all its wheels have left the bridge, its ends are where the car itself is.
    for earth in [false, true] {
        let w = Span { earth, half: 9.0, ..Default::default() };
        let mut p = Player::new([0.0, 0.0, 6.0], north);
        p.enter(Car { pos: [0.0, 0.0, 6.0], heading: north, pitch: 0.0, roll: 0.0, speed: 9.0, steer: 0.0, wheel: 0.0, paint: 0, kind: 0 });
        let mut over = [[f32::MAX, f32::MIN]; 2];
        let mut nose = 0.0f32;
        while p.pos[2] > 3.5 {
            w.asked.borrow_mut().clear();
            p.step(&w, &Input { ahead: 0.5, ..Default::default() }, 1.0 / 60.0);
            // Its front wheels are 1.4 m before the middle and its rear wheels as far behind.
            let air = if (7.9..10.1).contains(&p.pos[0]) {
                0
            } else if p.pos[0] > 10.7 {
                1
            } else {
                continue;
            };
            // How far the plane that it is asked about lies above the bridge, or above the car as it leans.
            let pitch = p.car.unwrap().pitch;
            nose = nose.min(if air == 0 { pitch } else { 0.0 });
            for [x, _, z, under] in w.asked.borrow().iter() {
                let itself = z + (x - p.pos[0]) * pitch.sin();
                let d = under - if air == 0 && !earth { 6.0 } else { itself };
                over[air] = [over[air][0].min(d), over[air][1].max(d)];
            }
            assert!(p.pos[0] < 60.0, "it never fell");
        }
        let near = |[low, high]: [f32; 2], at: f32, by: f32| low > at - by && high < at + by;
        // What its springs give, 0.3 m, is not in the air.
        assert!(
            nose < -0.05 && if earth { over[0][0] < 0.0 } else { near(over[0], 0.25, 0.001) } && near(over[1], -0.75, 0.06),
            "earth {earth}: {over:?} m, its nose at {nose}"
        );
    }
    // Along the edge with the wheels of its right side over it: it leans over, and is measured as if they were on the bridge.
    let w = Span { half: 9.0, ..Default::default() };
    let mut p = Player::new([7.5, 0.0, 6.0], 0.1);
    p.enter(Car { pos: [7.5, 0.0, 6.0], heading: 0.1, pitch: 0.0, roll: 0.0, speed: 9.0, steer: 0.0, wheel: 0.0, paint: 0, kind: 0 });
    let mut most = 0.0f32;
    while p.pos[0] < 8.9 {
        w.asked.borrow_mut().clear();
        p.step(&w, &Input { ahead: 0.2, ..Default::default() }, 1.0 / 60.0);
        let (at, car) = (p.pos, p.car.unwrap());
        for [x, _, _, under] in w.asked.borrow().iter() {
            assert!((6.249..6.251).contains(under), "{under} m up, {} m to its right, leaning by {}", x - at[0], car.roll);
        }
        most = most.max(car.roll);
    }
    assert!(most > 0.6, "it leans by {most} at most");
    // Aslant over the edge: what is asked about are its wheels, 0.78 m to the left and right of the line that it drives along.
    let w = Span { half: 9.0, ..Default::default() };
    let mut p = Player::new([4.0, 0.0, 6.0], 0.8);
    p.enter(Car { pos: [4.0, 0.0, 6.0], heading: 0.8, pitch: 0.0, roll: 0.0, speed: 9.0, steer: 0.0, wheel: 0.0, paint: 0, kind: 0 });
    let mut asked = 0;
    while p.pos[0] < 9.5 {
        p.step(&w, &Input { ahead: 0.2, ..Default::default() }, 1.0 / 60.0);
        let (at, (sn, cs)) = (p.pos, p.car.unwrap().heading.sin_cos());
        for [x, y] in w.wheels.take() {
            let side = (x - at[0]) * cs - (y - at[1]) * sn;
            assert!((0.7..0.86).contains(&side.abs()), "asked {side} m to its right");
            asked += 1;
        }
    }
    assert!(asked > 10, "asked {asked} times");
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
    fn bridge(&self, _: f32, y: f32, _: f32) -> Option<[f32; 3]> {
        (y < 0.0).then_some([6.0, 0.0, 0.0])
    }
    fn ray(&self, _: [f32; 3], _: [f32; 3]) -> f32 {
        1.0
    }
}
/// The bridge does not go on for a wheel that stands on the ground behind its end: whatever the land is lower, a wall there is higher.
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
            p.step(&w, &Input { ahead: 0.5, side: 0.4, ..Default::default() }, 1.0 / 120.0);
            let (told, asked, circles) = (w.told.get(), w.asked.borrow(), w.circles.borrow());
            // Once more at the start: it may have been left on a roof.
            let (firm, first) = (vec![told - 1, 77], told == 2);
            let all = if first { firm.clone() } else { vec![told - 1, 77, 9] };
            assert_eq!((&*w.before.borrow(), &*w.past.borrow()), (&firm, &all), "kind {kind}");
            // What it has sunk past eases it away, and stops it no further.
            let (ease, rest) = asked.split_at(if first { 0 } else { circles.len() });
            assert!(ease.iter().all(|a| a.1 == firm) && rest.iter().all(|a| a.1 == all), "kind {kind}: {firm:?} {all:?} {asked:?}");
            for asked in [ease, rest].into_iter().filter(|a| !a.is_empty()) {
                assert!(
                    asked.len() == circles.len() && asked.iter().zip(circles.iter()).all(|(a, c)| a.0.iter().zip(c).all(|(a, c)| (a - c).abs() < 1e-3)),
                    "{asked:?}\n{circles:?}"
                );
            }
        }
        w.asked.borrow_mut().clear();
        p.step(&w, &Input::default(), 1.0 / 120.0);
        let asked = w.asked.borrow();
        let whole: Vec<_> = asked.iter().filter(|a| (a.0[3] - reach).abs() < 0.01).collect();
        let ways = [vec![5, 77], vec![5, 77, 9]];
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
        // One that hangs over an edge leans as far as cars do, and is taken over like that.
        p.enter(Car { pos: [20.0, 0.0, 2.0], heading: west, pitch: -0.75, roll: 0.7, speed: 0.0, steer: 0.0, wheel: 0.0, paint: 0, kind });
        let car = p.car.unwrap();
        assert!((car.pitch + 0.75).abs() < 1e-4 && (car.roll - 0.7).abs() < 1e-4, "kind {kind} is taken over as {car:?}");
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
