//! Places where everybody drives on the left, as the page asks for them.
use std::f32::consts::{PI, TAU};
use uni_city::{CellKey, City};
use uni_drop::{Drop, button};

const NOON: f64 = 1_798_048_800.0; // 2026-12-23 18:00 UTC
const HOME: [f64; 2] = [30.2672, -97.7431];

fn read(name: &str) -> Vec<u8> { std::fs::read(format!("{}/../../tests-data/austin/{name}.json", env!("CARGO_MANIFEST_DIR"))).unwrap() }
fn run(d: &mut Drop, seconds: f32, buttons: u32) {
    for _ in 0..(seconds * 60.0) as usize { d.step(1.0 / 60.0, buttons, 0.0, 0.0, 0.0, 0.0, 0.0); }
}
/// How far right of the middle of the nearest street with two ways a car stands, seen its own way.
fn right_of_the_middle(city: &City, p: [f32; 3], heading: f32) -> Option<f32> {
    let hit = city.nearest_road(p[0], p[1], 12.0)?;
    let r = &city.cell(hit.cell)?.roads[hit.road];
    let (s, c) = heading.sin_cos();
    let along = r.points.windows(2).map(|w| {
        let d = [w[1][0] - w[0][0], w[1][1] - w[0][1]];
        let t = (((p[0] - w[0][0]) * d[0] + (p[1] - w[0][1]) * d[1]) / (d[0] * d[0] + d[1] * d[1]).max(1e-6)).clamp(0.0, 1.0);
        let off = [p[0] - w[0][0] - d[0] * t, p[1] - w[0][1] - d[1] * t];
        (off[0].hypot(off[1]), off, ((d[0] * s + d[1] * c) / d[0].hypot(d[1]).max(1e-6)).abs())
    });
    let (_, off, straight) = along.min_by(|a, b| a.0.total_cmp(&b.0))?;
    (r.oneway == 0 && straight > 0.97).then(|| off[0] * c - off[1] * s)
}
/// Moving and parked cars: left and right of the middle of their street.
fn sides(d: &Drop) -> [usize; 2] {
    let cars = d.movers().iter().filter(|m| m.kind < 10.0);
    cars.filter_map(|m| right_of_the_middle(d.city(), m.pos, m.heading)).fold([0; 2], |n, x| [n[0] + usize::from(x < -0.5), n[1] + usize::from(x > 0.5)])
}

#[test]
fn the_side_holds_for_the_blocks_begun_after_it_was_told() {
    let (scene, terrain) = (read("scene"), read("terrain"));
    let home = CellKey::at(HOME[0], HOME[1]);
    for left in [false, true] {
        let mut d = Drop::open(HOME[0], HOME[1], f64::NAN, NOON).unwrap();
        d.keep_left(left);
        d.cell_begin(home, &scene, Some(&terrain));
        // Said too late for this block, in time for the next one.
        d.keep_left(!left);
        while d.cell_step().unwrap().is_none() {}
        let next = CellKey { cx: home.cx + 1, cy: home.cy };
        d.cell_add(next, &scene, Some(&terrain)).unwrap();
        assert_eq!([home, next].map(|k| d.city().cell(k).unwrap().left), [left, !left]);
        let mut n = [0; 2];
        for _ in 0..40 {
            run(&mut d, 1.0, 0);
            let now = sides(&d);
            n = [n[0] + now[0], n[1] + now[1]];
        }
        println!("left {left}: {n:?}");
        assert!(if left { n[0] > 4 * n[1] } else { n[1] > 4 * n[0] }, "{n:?}");
    }
}

#[test]
fn without_a_word_everybody_keeps_right() {
    let mut d = Drop::open(HOME[0], HOME[1], f64::NAN, NOON).unwrap();
    let home = CellKey::at(HOME[0], HOME[1]);
    d.cell_add(home, &read("scene"), Some(&read("terrain"))).unwrap();
    assert!(!d.city().cell(home).unwrap().left);
}

#[test]
fn a_car_taken_there_has_its_wheel_on_the_right() {
    let (scene, terrain) = (read("scene"), read("terrain"));
    for left in [false, true] {
        let mut d = Drop::open(HOME[0], HOME[1], f64::NAN, NOON).unwrap();
        d.keep_left(left);
        d.cell_add(CellKey::at(HOME[0], HOME[1]), &scene, Some(&terrain)).unwrap();
        run(&mut d, 6.0, 0);
        // On foot to the nearest car, as a player would go.
        for _ in 0..60 * 120 {
            let p = d.player().pos;
            let away = |m: &uni_life::Mover| (m.pos[0] - p[0]).hypot(m.pos[1] - p[1]);
            let Some(car) = d.movers().iter().filter(|m| m.kind < 10.0).min_by(|a, b| away(a).total_cmp(&away(b))).copied() else { break };
            let turn = ((car.pos[0] - p[0]).atan2(car.pos[1] - p[1]) - d.player().heading + PI).rem_euclid(TAU) - PI;
            let near = away(&car) < 4.0;
            d.step(1.0 / 60.0, if near { button::ACTION } else { button::RUN }, if near { 0.0 } else { 1.0 }, 0.0, turn.clamp(-0.1, 0.1), 0.0, 0.0);
            if d.player().car.is_some() { break; }
            run(&mut d, 1.0 / 60.0, 0);
        }
        assert!(d.player().car.is_some(), "never reached a car");
        assert_eq!(d.player().right_seat, left);
    }
}
