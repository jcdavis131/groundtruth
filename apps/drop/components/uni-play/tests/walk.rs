mod common;
use common::*;
use uni_play::*;

const AHEAD: Input =
    Input { ahead: 1.0, side: 0.0, yaw: 0.0, pitch: 0.0, run: false, jump: false, brake: false, action: false, camera: false, fly: false, up: 0.0 };
const F: f32 = 1.0 / 120.0;

#[test]
fn speeds_and_answer_time() {
    let w = open();
    for (run_, top) in [(false, 1.5), (true, 5.0)] {
        let mut p = Player::new([0.0; 3], 0.0);
        let i = Input { run: run_, ..AHEAD };
        for _ in 0..12 {
            p.step(&w, &i, F)
        }
        println!("after 100 ms: {:.2} of {top} m/s", p.speed);
        assert!(p.speed > top * 0.7);
        run(&mut p, &w, &i, 1.0);
        assert!((p.speed - top).abs() < 0.01, "{}", p.speed);
        for _ in 0..24 {
            p.step(&w, &Input::default(), F)
        }
        assert!(p.speed < 0.05, "stops at once: {}", p.speed);
    }
}

#[test]
fn directions() {
    let w = open();
    // Facing east, "ahead" is +x and "right" is -y.
    let mut p = Player::new([0.0; 3], std::f32::consts::FRAC_PI_2);
    run(&mut p, &w, &AHEAD, 1.0);
    assert!(p.pos[0] > 1.2 && p.pos[1].abs() < 0.01, "{:?}", p.pos);
    let mut p = Player::new([0.0; 3], std::f32::consts::FRAC_PI_2);
    run(&mut p, &w, &Input { ahead: 0.0, side: 1.0, ..AHEAD }, 1.0);
    assert!(p.pos[1] < -1.2 && p.pos[0].abs() < 0.01, "{:?}", p.pos);
    assert!((p.heading.abs() - std::f32::consts::PI).abs() < 0.05, "the body faces the way it goes: {}", p.heading);
    // Diagonal is not faster.
    let mut p = Player::new([0.0; 3], 0.0);
    run(&mut p, &w, &Input { side: 1.0, ..AHEAD }, 1.0);
    assert!((p.speed - 1.5).abs() < 0.01);
}

#[test]
fn jump_height_time_and_one_per_press() {
    let w = open();
    let mut p = Player::new([0.0; 3], 0.0);
    let (mut top, mut air) = (0.0f32, 0);
    for _ in 0..360 {
        p.step(&w, &Input { jump: true, ..Default::default() }, F);
        top = top.max(p.pos[2]);
        if p.pos[2] > 1e-3 {
            air += 1
        }
    }
    println!("jump {top:.2} m, {:.2} s", air as f32 * F);
    assert!((0.95..1.1).contains(&top) && (0.55..0.7).contains(&(air as f32 * F)), "{top} {air}");
}

#[test]
fn steps_kerbs_walls_and_drops() {
    let go = |land: fn(f32, f32) -> Option<f32>, i: Input| {
        let w = Town { blocks: vec![], land };
        let mut p = Player::new([0.0; 3], 0.0);
        let (mut jolt, mut last) = (0.0f32, 0.0);
        for _ in 0..480 {
            p.step(&w, &i, F);
            jolt = jolt.max(p.pos[2] - last);
            last = p.pos[2]
        }
        (p.pos, jolt)
    };
    let (at, jolt) = go(|_, y| Some(if y > 2.0 { 0.3 } else { 0.0 }), AHEAD);
    assert!((at[2] - 0.3).abs() < 1e-3 && at[1] > 4.0 && jolt < 0.06, "up a step, gliding: {at:?} {jolt}");
    let (at, _) = go(|_, y| Some(if y > 2.0 { 0.6 } else { 0.0 }), AHEAD);
    assert!(at[1] <= 2.0 && at[2] == 0.0, "too high: {at:?}");
    let (at, _) = go(|_, y| Some(if y > 2.0 { -3.0 } else { 0.0 }), AHEAD);
    assert!(at[1] > 4.0 && at[2] == -3.0, "falls and lands: {at:?}");
    let (at, _) = go(|_, y| Some(((y - 2.0) * 1.6).max(0.0)), AHEAD);
    assert!(at[2] < 0.8, "too steep: {at:?}");
    let (at, _) = go(|_, y| Some(y * 0.5), AHEAD);
    assert!(at[1] > 3.0 && (at[2] - at[1] * 0.5).abs() < 0.05, "climbs a steep street, slower: {at:?}");
    let (at, _) = go(|_, y| Some(if y > 2.0 { 5.0 } else { 0.0 }), AHEAD);
    assert!(at[1] > 4.0 && at[2].abs() < 1e-3, "under a bridge: {at:?}");
    let (at, _) = go(|_, y| (y < 3.0).then_some(0.0), AHEAD);
    assert!((2.9..3.0).contains(&at[1]), "unloaded land is closed: {at:?}");
}

#[test]
fn slides_along_walls_and_stays_put_in_corners() {
    let w = Town {
        blocks: vec![Block { at: [0.0, 15.0], half: [50.0, 10.0], turn: 0.0, top: 10.0 }, Block { at: [35.0, 0.0], half: [10.0, 20.0], turn: 0.0, top: 10.0 }],
        land: flat,
    };
    let mut p = Player::new([0.0; 3], 0.6);
    let i = Input { run: true, ..AHEAD };
    run(&mut p, &w, &i, 3.0);
    assert!((p.pos[1] - 4.65).abs() < 0.01 && p.pos[0] > 5.0, "{:?}", p.pos);
    run(&mut p, &w, &i, 15.0);
    let at = p.pos;
    for _ in 0..300 {
        p.step(&w, &i, 1.0 / 60.0);
        assert!(dist(p.pos, at) < 2e-3, "shakes in the corner: {:?} {at:?}", p.pos)
    }
    assert!((p.pos[0] - 24.65).abs() < 0.01, "{at:?}");
}

#[test]
fn stands_still() {
    for land in [flat as fn(f32, f32) -> Option<f32>, hill, kerb] {
        let w = Town { blocks: vec![], land };
        let mut p = Player::new([0.0, 3.0, land(0.0, 3.0).unwrap()], 1.0);
        run(&mut p, &w, &AHEAD, 1.3);
        run(&mut p, &w, &Input::default(), 6.0);
        let (at, eye, stride) = (p.pos, p.eye(&w), p.stride);
        for _ in 0..600 {
            p.step(&w, &Input::default(), 1.0 / 60.0);
            assert_eq!(p.pos, at)
        }
        assert!(dist(eye.pos, p.eye(&w).pos) < 1e-4 && (stride - p.stride).abs() < 1e-4);
        assert!((stride * 2.0 - (stride * 2.0).round()).abs() < 1e-3, "legs together: {stride}");
    }
}

#[test]
fn flight_over_roofs_and_back_down() {
    let w = Town { blocks: vec![Block { at: [0.0, 40.0], half: [10.0, 10.0], turn: 0.4, top: 22.0 }], land: flat };
    let mut p = Player::new([0.0; 3], 0.0);
    p.step(&w, &Input { fly: true, ..Default::default() }, 1.0 / 60.0);
    assert!(p.mode == Mode::Fly);
    run(&mut p, &w, &Input { up: 1.0, ..Default::default() }, 4.0);
    assert!(p.pos[2] > 45.0, "{:?}", p.pos);
    while p.pos[1] < 40.0 {
        p.step(&w, &AHEAD, 1.0 / 60.0)
    }
    run(&mut p, &w, &Input::default(), 1.0);
    p.step(&w, &Input { fly: true, ..Default::default() }, 1.0 / 60.0);
    run(&mut p, &w, &Input::default(), 4.5);
    assert!(p.mode == Mode::Walk && !p.arriving() && (p.pos[2] - 22.0).abs() < 0.02, "on the roof: {:?}", p.pos);
    let at = p.pos;
    run(&mut p, &w, &Input::default(), 3.0);
    assert_eq!(p.pos, at, "still on it");
    run(&mut p, &w, &Input { jump: true, ..Default::default() }, 1.0);
    assert!((p.pos[2] - 22.0).abs() < 0.02, "jumps and lands on it: {:?}", p.pos);
    let mut fall = 0.0f32;
    for _ in 0..60 * 14 {
        let was = p.pos;
        p.step(&w, &AHEAD, 1.0 / 60.0);
        fall = fall.max((p.pos[0] - was[0]).hypot(p.pos[1] - was[1]));
    }
    assert!(p.pos[2] == 0.0 && w.blocks[0].depth(p.pos[0], p.pos[1]) < 0.0, "walks off the edge to the street: {:?}", p.pos);
    assert!(fall < 0.2, "no sideways leap on the way: {fall}");
}

#[test]
fn flying_into_a_wall_is_soft() {
    let w = Town { blocks: vec![Block { at: [0.0, 30.0], half: [10.0, 10.0], turn: 0.0, top: 60.0 }], land: flat };
    let mut p = Player::new([0.0, 17.0, 5.0], 0.0);
    p.step(&w, &Input { fly: true, ..Default::default() }, 1.0 / 60.0);
    run(&mut p, &w, &AHEAD, 1.0);
    assert!(p.pos[1] > 22.0, "goes in when pushed: {:?}", p.pos);
    p.step(&w, &Input { fly: true, ..Default::default() }, 1.0 / 60.0);
    assert!(p.mode == Mode::Fly && p.pos[1] > 21.5, "cannot stand in there: {:?}", p.pos);
    let mut was = p.pos;
    for _ in 0..60 * 8 {
        p.step(&w, &Input::default(), 1.0 / 60.0);
        assert!(dist(was, p.pos) < 0.25);
        was = p.pos
    }
    assert!(w.blocks[0].depth(p.pos[0], p.pos[1]) < -0.9, "and drifts back out: {:?}", p.pos);
}

#[test]
fn arrives_on_the_pavement() {
    let w = Town { blocks: vec![Block { at: [3.0, 0.0], half: [6.0, 10.0], turn: 0.0, top: 40.0 }], land: flat };
    let mut p = Player::new([0.0; 3], 0.0);
    p.arrive(260.0);
    assert!(p.pos[2] == 260.0 && p.eye(&w).pos[2] > 260.0, "up at once");
    let (mut last, mut t, mut landing) = (p.pos[2], 0.0, 0.0);
    while p.arriving() {
        p.step(&w, &Input { ahead: 1.0, ..Default::default() }, 1.0 / 60.0);
        t += 1.0 / 60.0;
        assert!(p.pos[2] <= last && t < 6.0);
        landing = (last - p.pos[2]) * 60.0;
        last = p.pos[2];
    }
    println!("landed after {t:.2} s at {landing:.3} m/s");
    assert!((3.8..4.3).contains(&t) && landing < 0.5, "{t} {landing}");
    run(&mut p, &w, &Input::default(), 0.1);
    assert!(p.pos[2] == 0.0 && w.blocks[0].depth(p.pos[0], p.pos[1]) < -0.34, "beside the building it was over: {:?}", p.pos);
    // Nothing loaded: wait in the air.
    let w = Town { blocks: vec![], land: |_, _| None };
    let mut p = Player::new([0.0; 3], 0.0);
    p.arrive(100.0);
    run(&mut p, &w, &Input::default(), 10.0);
    assert!(p.pos[2] == 100.0 && p.arriving());
}

#[test]
fn ten_minutes_of_running_about_in_town() {
    let w = town();
    let mut p = Player::new([0.0; 3], 0.0);
    let (mut dice, mut i, mut metres) = (Dice(5), Input::default(), 0.0f32);
    for n in 0..30 * 600 {
        if n % 15 == 0 {
            i = Input {
                ahead: dice.roll() * 2.0 - 0.6,
                side: dice.roll() * 2.0 - 1.0,
                yaw: (dice.roll() - 0.5) * 0.3,
                run: dice.roll() < 0.8,
                jump: dice.roll() < 0.3,
                ..Default::default()
            }
        }
        let before = p.pos;
        p.step(&w, &i, 1.0 / 30.0);
        metres += dist(before, p.pos);
        assert!(dist(before, p.pos) < 0.5, "frame {n} leapt {before:?} {:?}", p.pos);
        for b in &w.blocks {
            assert!(b.depth(p.pos[0], p.pos[1]) < -0.33, "frame {n} in a wall at {:?}", p.pos)
        }
        if p.pos[0].abs().max(p.pos[1].abs()) > 330.0 {
            p = Player::new([0.0; 3], 0.0)
        }
    }
    println!("runner: {metres:.0} m");
    assert!(metres > 1000.0);
}

#[test]
fn a_press_in_the_sky_is_not_a_jump_on_landing() {
    let w = open();
    let mut p = Player::new([0.0; 3], 0.0);
    p.arrive(50.0);
    p.step(&w, &Input { jump: true, ..Default::default() }, F);
    while p.arriving() {
        p.step(&w, &Input::default(), F)
    }
    for _ in 0..60 {
        p.step(&w, &Input::default(), F);
        assert!(p.pos[2] < 1e-3, "jumped by itself: {:?}", p.pos)
    }
}
