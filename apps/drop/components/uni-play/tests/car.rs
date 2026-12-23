mod common;
use common::*;
use uni_play::*;

const GAS: Input =
    Input { ahead: 1.0, side: 0.0, yaw: 0.0, pitch: 0.0, run: false, jump: false, brake: false, action: false, camera: false, fly: false, up: 0.0 };
const F: f32 = 1.0 / 120.0;

fn body(p: &Player) -> Car {
    p.car.expect("driving")
}

#[test]
fn sedan_numbers() {
    let w = open();
    let mut p = driver([0.0; 3], 0.0, 0.0, 0);
    run(&mut p, &w, &Input::default(), 1.0);
    let (mut to27, mut n) = (0.0, 0);
    while n < 120 * 60 {
        p.step(&w, &GAS, F);
        n += 1;
        if to27 == 0.0 && body(&p).speed >= 27.0 {
            to27 = n as f32 * F
        }
    }
    let top = body(&p).speed;
    let mut p = driver([0.0; 3], 0.0, 27.0, 0);
    p.step(&w, &GAS, F);
    let from = p.pos;
    let mut dive = 0.0f32;
    let mut i = 0;
    while body(&p).speed > 0.1 {
        p.step(&w, &Input { ahead: -1.0, ..GAS }, F);
        dive = dive.min(body(&p).pitch);
        i += 1;
        assert!(i < 2000)
    }
    let stop = dist(p.pos, from);
    // Outer front wheel at full lock, walking pace.
    let mut p = driver([0.0; 3], 0.0, 0.0, 0);
    let mut wheel = vec![];
    for n in 0..120 * 40 {
        let c = body(&p);
        p.step(&w, &Input { ahead: if c.speed < 2.5 { 0.3 } else { 0.0 }, side: 1.0, ..GAS }, F);
        if n > 120 * 10 {
            let (s, k) = c.heading.sin_cos();
            wheel.push([c.pos[0] + s * 1.4 - k * 0.78, c.pos[1] + k * 1.4 + s * 0.78]);
        }
    }
    let span = |a: usize| wheel.iter().map(|q| q[a]).fold(f32::MIN, f32::max) - wheel.iter().map(|q| q[a]).fold(f32::MAX, f32::min);
    let circle = 0.5 * (span(0) + span(1));
    println!("sedan: 0-27 m/s {to27:.2} s, top {top:.1} m/s, 27-0 {stop:.1} m, circle {circle:.2} m, dive {:.1} deg", -dive.to_degrees());
    assert!((5.4..6.6).contains(&to27), "{to27}");
    assert!((48.0..52.0).contains(&top), "{top}");
    assert!((34.0..38.0).contains(&stop), "{stop}");
    assert!((10.5..11.5).contains(&circle), "{circle}");
    assert!((1.0..5.0).contains(&-dive.to_degrees()), "nose dives under braking: {dive}");
}

#[test]
fn every_kind_drives_and_stops() {
    let w = open();
    let mut last = 100.0;
    for kind in 0..4 {
        let mut p = driver([0.0; 3], 0.0, 0.0, kind);
        run(&mut p, &w, &GAS, 8.0);
        let at8 = body(&p).speed;
        run(&mut p, &w, &GAS, 50.0);
        println!("kind {kind}: {at8:.1} m/s after 8 s, top {:.1}", body(&p).speed);
        assert!(at8 < last && at8 > 8.0, "heavier is slower: {kind} {at8}");
        last = at8;
        run(&mut p, &w, &Input { ahead: -1.0, ..GAS }, 9.0);
        assert!((-REVERSE_TOP..0.0).contains(&body(&p).speed), "then reverses: {}", body(&p).speed);
    }
}
const REVERSE_TOP: f32 = 11.5;

#[test]
fn turns_the_way_it_is_steered_leaning_out() {
    let w = open();
    let mut p = driver([0.0; 3], 0.0, 15.0, 0);
    p.step(&w, &GAS, F);
    for _ in 0..12 {
        p.step(&w, &Input { side: 1.0, ..GAS }, F)
    }
    let turned = body(&p).heading;
    for _ in 0..12 {
        p.step(&w, &Input { side: 1.0, ..GAS }, F)
    }
    let rate = (body(&p).heading - turned) / 0.1;
    println!("15 m/s: heading {turned:.4} rad after 100 ms, then {rate:.2} rad/s");
    assert!(turned > 0.008, "answers within 100 ms: {turned}");
    assert!(rate > 0.3, "{rate}");
    run(&mut p, &w, &Input { side: 1.0, ahead: 0.3, ..GAS }, 1.0);
    assert!(p.pos[0] > 1.0, "right is east when facing north");
    assert!((-0.14..-0.01).contains(&body(&p).roll), "leans left in a right turn: {}", body(&p).roll);
}

#[test]
fn flicks_do_not_spin_it_and_the_handbrake_does_slide() {
    let w = open();
    for v in [15.0, 27.0, 45.0] {
        let mut p = driver([0.0; 3], 0.0, v, 0);
        let mut worst = 0.0f32;
        let mut before = p.pos;
        for n in 0..120 * 8 {
            p.step(&w, &Input { ahead: 0.5, side: if (n / 90) % 2 == 0 { 1.0 } else { -1.0 }, ..GAS }, F);
            worst = worst.max(slip(&p, before));
            before = p.pos;
        }
        assert!(worst < 0.6, "at {v} the body slid {worst} rad");
    }
    let mut p = driver([0.0; 3], 0.0, 17.0, 0);
    run(&mut p, &w, &GAS, 0.1);
    let (mut most, mut before) = (0.0f32, p.pos);
    for _ in 0..84 {
        p.step(&w, &Input { side: 1.0, brake: true, ahead: 0.0, ..GAS }, F);
        most = most.max(slip(&p, before));
        before = p.pos
    }
    let turned = body(&p).heading;
    println!("handbrake at 17 m/s for 0.7 s: slid {:.0} deg, turned {:.0} deg", most.to_degrees(), turned.to_degrees());
    assert!((0.35..1.7).contains(&most), "{most}");
    run(&mut p, &w, &Input { ahead: 0.4, ..GAS }, 2.0);
    before = p.pos;
    p.step(&w, &GAS, F);
    assert!(slip(&p, before) < 0.1, "straightens out");
}

/// Angle between the nose and the travel.
fn slip(p: &Player, before: [f32; 3]) -> f32 {
    let d = [p.pos[0] - before[0], p.pos[1] - before[1]];
    if d[0].hypot(d[1]) < 0.02 {
        return 0.0;
    }
    let a = d[0].atan2(d[1]) - body(p).heading;
    a.sin().atan2(a.cos()).abs()
}

#[test]
fn a_parked_car_does_not_move_a_bit() {
    for land in [flat as fn(f32, f32) -> Option<f32>, hill, kerb] {
        let w = Town { blocks: vec![], land };
        for (heading, brake) in [(0.0, false), (0.7, false), (2.0, true)] {
            let mut p = driver([0.0, 5.0, land(0.0, 5.0).unwrap()], heading, 0.0, 0);
            let start = p.pos;
            run(&mut p, &w, &Input { brake, ..Default::default() }, 6.0);
            assert!((p.pos[0] - start[0]).hypot(p.pos[1] - start[1]) < 0.01, "settled where it was");
            let (car, eye) = (p.car, p.eye(&w));
            for n in 0..1200 {
                p.step(&w, &Input { brake, ..Default::default() }, 1.0 / 60.0);
                assert_eq!(p.car, car, "step {n}");
            }
            assert!(dist(p.eye(&w).pos, eye.pos) < 1e-4);
        }
    }
    // Coasts to a stop and then stays.
    let w = open();
    let mut p = driver([0.0; 3], 0.4, 4.0, 1);
    run(&mut p, &w, &Input::default(), 15.0);
    let car = p.car;
    run(&mut p, &w, &Input::default(), 5.0);
    assert_eq!(p.car, car);
}

#[test]
fn follows_hills_and_climbs_kerbs() {
    let w = Town { blocks: vec![], land: hill };
    let mut p = driver([0.0; 3], 0.0, 0.0, 0);
    run(&mut p, &w, &GAS, 4.0);
    let c = body(&p);
    assert!(c.speed > 8.0 && (c.pitch - 0.15f32.atan()).abs() < 0.05, "nose up the hill: {c:?}");
    assert!((c.pos[2] - c.pos[1] * 0.15).abs() < 0.08, "{c:?}");
    let w = Town { blocks: vec![], land: kerb };
    let mut p = driver([-20.0, 0.0, 0.0], std::f32::consts::FRAC_PI_2, 14.0, 0);
    let (mut high, mut jolt, mut last) = (0.0f32, 0.0f32, 0.0);
    for _ in 0..240 {
        p.step(&w, &Input { ahead: 0.3, ..GAS }, F);
        high = high.max(p.pos[2]);
        jolt = jolt.max((p.pos[2] - last).abs());
        last = p.pos[2]
    }
    assert!(high < 0.35 && jolt < 0.03 && (p.pos[2] - 0.14).abs() < 0.03, "kerb: high {high}, biggest step {jolt}, now {}", p.pos[2]);
}

#[test]
fn drives_under_a_bridge_not_onto_it() {
    let w = Town { blocks: vec![], land: |_, y| Some(if (40.0..60.0).contains(&y) { 6.0 } else { 0.0 }) };
    let mut p = driver([0.0; 3], 0.0, 12.0, 0);
    for _ in 0..120 * 8 {
        p.step(&w, &Input { ahead: 0.4, ..GAS }, F);
        assert!(p.pos[2].abs() < 0.3, "{:?}", p.pos)
    }
    assert!(p.pos[1] > 70.0);
}

#[test]
fn walls_scrub_a_graze_and_stop_a_head_on() {
    let w = Town { blocks: vec![Block { at: [0.0, 60.0], half: [500.0, 10.0], turn: 0.0, top: 12.0 }], land: flat };
    let hit = |from_wall: f32, v: f32| {
        // Angle between the travel and the wall.
        let heading = std::f32::consts::FRAC_PI_2 - from_wall.to_radians();
        let mut p = driver([0.0, 40.0, 0.0], heading, v, 0);
        let mut turn = 0.0f32;
        for _ in 0..120 * 3 {
            let was = body(&p).heading;
            p.step(&w, &Input { ahead: 0.3, ..GAS }, F);
            turn = turn.max((body(&p).heading - was).abs() / F);
            assert!(front_clear(&p, &w), "{:?}", p.car);
        }
        (body(&p).speed, p.pos, turn)
    };
    let (v, at, _) = hit(12.0, 25.0);
    println!("12 degree graze at 25 m/s: {v:.1} m/s after 3 s");
    assert!((14.0..25.5).contains(&v) && at[0] > 45.0, "slides along: {v} {at:?}");
    let (v35, at, turn) = hit(35.0, 25.0);
    println!("35 degree hit: {v35:.1} m/s, x {:.0}, fastest turn {turn:.1} rad/s", at[0]);
    assert!(v35 < v && at[0] > 12.0 && turn < 3.1, "{v35} {at:?} {turn}");
    let (v, at, _) = hit(90.0, 25.0);
    assert!(v.abs() < 1.0 && at[1] > 40.0, "stops: {v} {at:?}");
    for angle in [45.0, 60.0] {
        // Gas alone frees it, from a gentle touch too.
        let heading = std::f32::consts::FRAC_PI_2 - f32::to_radians(angle);
        let mut p = driver([0.0, 47.0, 0.0], heading, 0.0, 0);
        run(&mut p, &w, &GAS, 6.0);
        println!("{angle} degrees, from rest: {:.1} m along in 6 s", p.pos[0]);
        assert!(p.pos[0] > 15.0 && front_clear(&p, &w), "{:?}", p.car);
    }
    // And backs away.
    let mut p = driver([0.0, 47.6, 0.0], 0.0, 0.0, 0);
    run(&mut p, &w, &GAS, 1.0);
    let y = p.pos[1];
    run(&mut p, &w, &Input { ahead: -1.0, ..GAS }, 2.0);
    assert!(p.pos[1] < y - 4.0, "{y} {:?}", p.pos);
}

fn front_clear(p: &Player, w: &Town) -> bool {
    deepest(p, w) < 0.14
}
/// How far the car's outline is inside a building. Its corners are rounded, so 0.12 m of a square one may be.
fn deepest(p: &Player, w: &Town) -> f32 {
    let c = body(p);
    let (s, k) = c.heading.sin_cos();
    let mut deep = f32::MIN;
    let [l, wide] = [[4.7f32, 1.84f32], [4.75, 1.94], [5.7, 2.02], [12.0, 2.54]][c.kind as usize];
    for n in 0..=16 {
        for side in [-0.5 * wide, 0.5 * wide] {
            let ly = l * (n as f32 / 16.0 - 0.5);
            for b in w.blocks.iter() {
                deep = deep.max(b.depth(c.pos[0] + s * ly + k * side, c.pos[1] + k * ly - s * side))
            }
        }
    }
    deep
}

#[test]
fn ten_minutes_of_mad_driving_in_town() {
    mad(0, 600, 2500.0)
}
#[test]
fn mad_driving_in_an_suv() {
    mad(1, 200, 500.0)
}
#[test]
fn mad_driving_in_a_van() {
    mad(2, 200, 400.0)
}
/// As long as the streets are wide: it only has to stay out of the walls.
#[test]
fn mad_driving_in_a_bus() {
    mad(3, 200, 50.0)
}

fn mad(kind: u8, secs: i32, least: f32) {
    let w = town();
    let mut p = driver([0.0; 3], 0.0, 0.0, kind);
    let (mut dice, mut i) = (Dice(99), Input::default());
    let (mut far, mut deep, mut metres, mut quiet, mut longest, mut back, mut way) = (0.0f32, f32::MIN, 0.0f32, 0, 0, 0, 0.0);
    for n in 0..30 * secs {
        if n % 20 == 0 {
            i = Input { ahead: if dice.roll() < 0.75 { 1.0 } else { -1.0 }, side: dice.roll() * 2.0 - 1.0, brake: dice.roll() < 0.1, ..Default::default() };
        }
        // Foot down against a wall gets nowhere, so after a second do what anyone would: try the other way.
        if quiet % 60 == 30 {
            back = 45;
            way = -way;
        }
        if back > 0 {
            back -= 1;
            i = Input { ahead: way, brake: false, ..i };
        }
        let before = p.pos;
        p.step(&w, &i, 1.0 / 30.0);
        let d = deepest(&p, &w);
        deep = deep.max(d);
        assert!(d < 0.14, "frame {n}: {d} m inside at {:?}", p.car);
        assert!(p.pos.iter().all(|v| v.is_finite()) && dist(p.pos, before) < 60.0 / 30.0 + 0.6, "leapt from {before:?} to {:?}", p.pos);
        metres += dist(p.pos, before);
        quiet = if dist(p.pos, before) < 0.005 { quiet + 1 } else { 0 };
        longest = longest.max(quiet);
        // The pedal that got it stuck.
        if quiet == 1 {
            way = i.ahead
        }
        far = far.max(p.pos[0].hypot(p.pos[1]));
        if p.pos[0].abs().max(p.pos[1].abs()) > 330.0 {
            p = driver([0.0; 3], dice.roll() * 6.0, 0.0, kind)
        }
    }
    println!(
        "mad driver, kind {kind}, {secs} s: {metres:.0} m driven, {far:.0} m out, outline at most {deep:.3} m in, longest standstill {:.1} s",
        longest as f32 / 30.0
    );
    assert!(metres > least && (kind == 3 || longest < 30 * 3), "keeps moving: {metres} m, stuck {longest} frames");
}

#[test]
fn a_building_that_loads_on_top_of_the_car_lets_it_go() {
    let w = Town { blocks: vec![Block { at: [1.0, 2.0], half: [9.0, 12.0], turn: 0.3, top: 15.0 }], land: flat };
    let mut p = driver([0.0; 3], 0.0, 0.0, 0);
    run(&mut p, &w, &Input::default(), 0.2);
    assert!(deepest(&p, &w) < 0.14, "{:?}", p.car);
}

#[test]
fn unloaded_land_is_closed() {
    let w = Town { blocks: vec![], land: |_, y| (y < 30.0).then_some(0.0) };
    let mut p = driver([0.0; 3], 0.0, 20.0, 0);
    run(&mut p, &w, &GAS, 4.0);
    assert!(p.pos[1] < 30.0 && p.pos[1] > 20.0 && p.pos[2].abs() < 0.3, "{:?}", p.pos);
    run(&mut p, &w, &Input { ahead: -1.0, ..GAS }, 2.0);
    assert!(p.pos[1] < 25.0);
}

#[test]
fn nothing_goes_through_a_thin_wall_at_top_speed() {
    let w = Town { blocks: vec![Block { at: [0.0, 60.0], half: [2000.0, 0.2], turn: 0.0, top: 12.0 }], land: flat };
    let mut runs = 0;
    for kind in 0..4 {
        for k in 0..60 {
            let heading = (-80.0 + 160.0 * k as f32 / 59.0).to_radians();
            let mut p = driver([0.0, 40.0 - k as f32 * 0.137, 0.0], heading, 52.0, kind);
            for _ in 0..60 {
                p.step(&w, &GAS, 1.0 / 30.0);
                assert!(p.pos[1] < 59.2, "kind {kind} heading {heading}: {:?}", p.pos);
            }
            runs += 1;
        }
    }
    println!("{runs} runs into a 0.4 m wall at 52 m/s and 30 frames, none through");
}

/// Kerbs under two wheels on the diagonal leave the other two light: nothing much stops the body rocking there.
#[test]
fn parked_across_crossed_kerbs_it_comes_to_rest() {
    fn crossed(x: f32, y: f32) -> Option<f32> {
        Some(0.08 * y + 0.03 * x + if (x > 0.0) == (y > 0.0) { 0.2 } else { 0.0 })
    }
    let w = Town { blocks: vec![], land: crossed };
    let mut late = vec![];
    for kind in 0..4 {
        for k in 0..12 {
            let mut p = driver([0.02 * k as f32, -0.03 * k as f32, 0.1], 0.05 * k as f32, 0.0, kind);
            run(&mut p, &w, &Input::default(), 6.0);
            let car = p.car;
            run(&mut p, &w, &Input::default(), 10.0);
            if p.car != car {
                late.push((kind, k, p.car.unwrap().roll - car.unwrap().roll, dist(p.pos, car.unwrap().pos)))
            }
        }
    }
    assert!(late.is_empty(), "still moving after 6 s (kind, spot, roll, metres): {late:?}");
}
