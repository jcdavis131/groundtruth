mod common;
use common::*;
use uni_play::*;

const GAS: Input =
    Input { ahead: 1.0, side: 0.0, yaw: 0.0, pitch: 0.0, run: false, jump: false, brake: false, action: false, camera: false, fly: false, up: 0.0 };

/// The camera sees the head and is neither in a wall nor under the ground.
fn sees(p: &Player, w: &Town, up: f32, n: i32) {
    let e = p.eye(w);
    let head = [p.pos[0], p.pos[1], p.pos[2] + up];
    assert!(w.ray(head, e.pos) >= 0.999, "frame {n}: hidden at {:?} from {:?}", p.pos, e.pos);
    for b in w.blocks.iter().filter(|b| b.top > e.pos[2]) {
        assert!(b.depth(e.pos[0], e.pos[1]) < -0.1, "frame {n}: camera {} m from a wall", -b.depth(e.pos[0], e.pos[1]))
    }
    assert!(e.pos[2] >= 0.29 && e.fov.is_finite() && e.fov > 0.8 && e.fov < 1.5);
}

#[test]
fn a_wall_never_hides_the_player() {
    let w = town();
    let (mut p, mut dice, mut i) = (Player::new([0.0; 3], 0.0), Dice(3), Input::default());
    for n in 0..60 * 120 {
        if n % 30 == 0 {
            i = Input {
                ahead: dice.roll() * 2.0 - 0.7,
                side: dice.roll() * 2.0 - 1.0,
                yaw: (dice.roll() - 0.5) * 0.12,
                pitch: (dice.roll() - 0.5) * 0.04,
                run: true,
                ..Default::default()
            }
        }
        p.step(&w, &i, 1.0 / 60.0);
        sees(&p, &w, 1.55, n);
    }
    let mut p = driver([0.0; 3], 0.0, 0.0, 0);
    for n in 0..60 * 120 {
        if n % 40 == 0 {
            i = Input {
                ahead: if dice.roll() < 0.7 { 1.0 } else { -1.0 },
                side: dice.roll() * 2.0 - 1.0,
                yaw: (dice.roll() - 0.5) * 0.05,
                ..Default::default()
            }
        }
        p.step(&w, &i, 1.0 / 60.0);
        if p.pos[0].abs().max(p.pos[1].abs()) > 320.0 {
            p = driver([0.0; 3], 0.0, 0.0, 0);
            continue;
        }
        if n > 30 {
            sees(&p, &w, 1.4, n)
        }
    }
}

#[test]
fn the_look_answers_in_the_same_frame() {
    let w = open();
    let mut p = Player::new([0.0; 3], 0.0);
    // Shorter than an inner step.
    p.step(&w, &Input { yaw: 0.2, pitch: 0.1, ..Default::default() }, 0.004);
    let e = p.eye(&w);
    assert!((e.heading - 0.2).abs() < 1e-5 && (e.pitch - (p.pitch)).abs() < 1e-6 && e.pitch > -0.01, "{e:?}");
    let ahead = [e.heading.sin(), e.heading.cos()];
    let to = [p.pos[0] - e.pos[0], p.pos[1] - e.pos[1]];
    assert!(to[0] * ahead[0] + to[1] * ahead[1] > 3.0, "the player is in front of the camera");
}

#[test]
fn chase_settles_behind_the_car_and_is_smooth() {
    let w = open();
    let mut p = driver([0.0; 3], 0.0, 10.0, 0);
    run(&mut p, &w, &GAS, 1.0);
    // Uneven frames: the camera's distance to the car must not shake.
    let (mut last, mut last_step, mut worst) = (None::<f32>, None::<f32>, 0.0f32);
    let mut dice = Dice(8);
    for n in 0..600 {
        let dt = 1.0 / 120.0 + dice.roll() / 60.0;
        p.step(&w, &Input { ahead: 0.6, side: if n < 300 { 0.4 } else { 0.0 }, ..GAS }, dt);
        let d = dist(p.eye(&w).pos, p.pos);
        if let Some(l) = last {
            let step = (d - l) / dt;
            if let Some(s) = last_step {
                worst = worst.max((step - s).abs())
            }
            last_step = Some(step);
        }
        last = Some(d);
    }
    println!("chase distance speed changes by at most {worst:.3} m/s between uneven frames");
    assert!(worst < 0.6, "{worst}");
    let off = p.eye(&w).heading - p.heading;
    assert!(off.sin().abs() < 0.03, "behind it: {off}");
    // Looking aside while driving comes back by itself.
    p.step(&w, &Input { yaw: 1.0, ..GAS }, 1.0 / 60.0);
    assert!((p.eye(&w).heading - p.heading).sin() > 0.8);
    run(&mut p, &w, &GAS, 4.0);
    assert!((p.eye(&w).heading - p.heading).sin().abs() < 0.05);
}

#[test]
fn switching_views_glides() {
    let w = open();
    let mut p = Player::new([0.0; 3], 0.5);
    run(&mut p, &w, &Input::default(), 1.0);
    let mut was = p.eye(&w).pos;
    let mut check = |p: &Player, what: &str| {
        let e = p.eye(&w).pos;
        assert!(dist(was, e) < 0.45, "{what}: the camera leapt {}", dist(was, e));
        was = e;
    };
    p.step(&w, &Input { camera: true, ..Default::default() }, 1.0 / 60.0);
    check(&p, "to first person");
    for _ in 0..60 {
        p.step(&w, &Input::default(), 1.0 / 60.0);
        check(&p, "first person")
    }
    assert!(p.first_person && dist(p.eye(&w).pos, [0.0, 0.0, 1.64]) < 0.01);
    assert!(p.hide_body(&w));
    p.step(&w, &Input { camera: true, ..Default::default() }, 1.0 / 60.0);
    for _ in 0..60 {
        p.step(&w, &Input::default(), 1.0 / 60.0);
        check(&p, "back")
    }
    p.enter(car([2.0, 0.0, 0.0], 0.0, 0.0, 0));
    check(&p, "into the car");
    for _ in 0..60 {
        p.step(&w, &Input::default(), 1.0 / 60.0);
        check(&p, "in the car")
    }
    assert!(p.leave(&w).is_some());
    check(&p, "out of the car");
    for _ in 0..60 {
        p.step(&w, &Input::default(), 1.0 / 60.0);
        check(&p, "on foot")
    }
    assert!(!p.hide_body(&w));
}
