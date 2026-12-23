//! The whole chain on the saved downtown Austin replies: drop in, walk, find a car, drive, get out.
use uni_city::CellKey;
use uni_drop::{Drop, UNIFORMS, button};

const LAT: f64 = 30.2672;
const LON: f64 = -97.7431;
const NOON: f64 = 1_798_048_800.0; // 2026-12-23 18:00 UTC

fn read(name: &str) -> Vec<u8> { std::fs::read(format!("{}/../../tests-data/austin/{name}.json", env!("CARGO_MANIFEST_DIR"))).unwrap() }
fn ready() -> Drop {
    let mut d = Drop::open(LAT, LON, f64::NAN, NOON).unwrap();
    let key = d.wanted()[0];
    assert_eq!(key, CellKey::at(LAT, LON), "the cell under the player comes first");
    let mesh = d.cell_add(key, &read("scene"), Some(&read("terrain"))).unwrap();
    assert!(!mesh.vertices.is_empty() && mesh.indices.iter().all(|&i| (i as usize) < mesh.vertices.len()));
    assert!(d.placed() && !d.wanted().contains(&key));
    d
}
fn run(d: &mut Drop, seconds: f32, buttons: u32, ahead: f32, yaw: f32) {
    for _ in 0..(seconds * 60.0) as usize {
        d.step(1.0 / 60.0, buttons, ahead, 0.0, yaw, 0.0, 0.0);
        let p = d.player().pos;
        assert!(p.iter().all(|v| v.is_finite()));
        assert!(d.draw(1.6).iter().all(|v| v.is_finite()), "a uniform is not a number");
    }
}

#[test]
fn lands_on_the_pavement_outside_buildings() {
    let mut d = ready();
    run(&mut d, 8.0, 0, 0.0, 0.0);
    let p = d.player().pos;
    assert!(d.city().inside_building(p[0], p[1]).is_none());
    let ground = d.city().surface(p[0], p[1], p[2]).unwrap();
    assert!((p[2] - ground).abs() < 0.02, "feet {} pavement {ground}", p[2]);
    assert!(ground - d.city().ground(p[0], p[1]).unwrap() > 0.1, "not up on the pavement");
    let road = d.city().nearest_road(p[0], p[1], 50.0).unwrap();
    assert!(road.distance < 12.0 && p[0].hypot(p[1]) < 150.0);
    assert!(d.draw(1.6).len() == UNIFORMS && d.sky().sun[2] > 0.4, "noon in Austin");
}

#[test]
fn lands_well_all_over_downtown() {
    let (scene, terrain) = (read("scene"), read("terrain"));
    for i in 0..49 {
        let (lat, lon) = (LAT + (i / 7 - 3) as f64 * 0.0012, LON + (i % 7 - 3) as f64 * 0.0014);
        let mut d = Drop::open(lat, lon, f64::NAN, NOON).unwrap();
        d.cell_add(CellKey::at(lat, lon), &scene, Some(&terrain)).unwrap();
        run(&mut d, 5.0, 0, 0.0, 0.0);
        let p = d.player().pos;
        assert!(d.city().inside_building(p[0], p[1]).is_none(), "{lat} {lon}: in a building");
        let road = d.city().nearest_road(p[0], p[1], 60.0).unwrap_or_else(|| panic!("{lat} {lon}: no street near"));
        let r = &d.city().cell(road.cell).unwrap().roads[road.road];
        assert!(road.distance < r.half_width + 3.5, "{lat} {lon}: {} m from the street", road.distance);
        assert!(p[0].hypot(p[1]) < 260.0, "{lat} {lon}: landed {} m away", p[0].hypot(p[1]));
        assert!((p[2] - d.city().ground(p[0], p[1]).unwrap()).abs() < 0.4, "{lat} {lon}: not on the ground");
    }
}

#[test]
fn walks_for_minutes_without_entering_a_wall() {
    let mut d = ready();
    run(&mut d, 6.0, 0, 0.0, 0.0);
    let start = d.player().pos;
    let mut far = 0.0f32;
    for i in 0..60 {
        run(&mut d, 2.0, button::RUN, 1.0, if i % 3 == 0 { 0.011 } else { -0.004 });
        let p = d.player().pos;
        assert!(d.city().inside_building(p[0], p[1]).is_none_or(|roof| p[2] > roof - 1.0), "inside a building at {p:?}");
        far = far.max((p[0] - start[0]).hypot(p[1] - start[1]));
    }
    assert!(far > 30.0, "only got {far} m away");
}

#[test]
fn takes_a_car_drives_and_leaves_it() {
    let mut d = ready();
    run(&mut d, 6.0, 0, 0.0, 0.0);
    let mut entered = false;
    // Walk to the nearest car that can be taken, as a player would.
    for _ in 0..60 * 120 {
        let p = d.player().pos;
        let Some(car) = d.movers().iter().filter(|m| m.kind < 10.0).min_by(|a, b| {
            let away = |m: &uni_life::Mover| (m.pos[0] - p[0]).hypot(m.pos[1] - p[1]);
            away(a).total_cmp(&away(b))
        }) else {
            d.step(1.0 / 60.0, 0, 0.0, 0.0, 0.0, 0.0, 0.0);
            continue;
        };
        let (dx, dy) = (car.pos[0] - p[0], car.pos[1] - p[1]);
        let turn = (dx.atan2(dy) - d.player().heading + std::f32::consts::PI).rem_euclid(std::f32::consts::TAU) - std::f32::consts::PI;
        let near = dx.hypot(dy) < 4.0;
        d.step(1.0 / 60.0, if near { button::ACTION } else { button::RUN }, if near { 0.0 } else { 1.0 }, 0.0, turn.clamp(-0.1, 0.1), 0.0, 0.0);
        if d.player().car.is_some() {
            entered = true;
            break;
        }
        d.step(1.0 / 60.0, 0, 0.0, 0.0, 0.0, 0.0, 0.0);
    }
    assert!(entered, "never reached a car");
    let from = d.player().pos;
    run(&mut d, 6.0, 0, 1.0, 0.0);
    let p = d.player().pos;
    assert!((p[0] - from[0]).hypot(p[1] - from[1]) > 5.0, "the car did not move");
    assert!(d.status().contains(r#""mode":"drive""#));
    run(&mut d, 6.0, button::BRAKE, 0.0, 0.0);
    d.step(1.0 / 60.0, button::ACTION, 0.0, 0.0, 0.0, 0.0, 0.0);
    assert!(d.player().car.is_none() && d.status().contains(r#""mode":"walk""#));
}

#[test]
fn bad_input_is_an_error_and_never_a_crash() {
    assert!(Drop::open(95.0, 0.0, 0.0, NOON).is_err() && Drop::open(f64::NAN, 0.0, 0.0, NOON).is_err() && Drop::open(0.0, 0.0, 0.0, f64::NAN).is_err());
    let mut d = Drop::open(LAT, LON, 90.0, NOON).unwrap();
    let key = CellKey::at(LAT, LON);
    for bad in [&b""[..], b"{}", b"[]", b"{\"data\":null}", b"<html>"] { assert!(d.cell_add(key, bad, None).is_err()); }
    d.step(f32::NAN, u32::MAX, f32::NAN, f32::INFINITY, f32::NAN, f32::NAN, f32::NAN);
    assert!(d.draw(f32::NAN).iter().all(|v| v.is_finite()) && !d.placed());
    // Streets still work with no heights at all.
    d.cell_add(key, &read("scene"), None).unwrap();
    assert!(d.placed());
    d.step(9.0, u32::MAX, f32::NAN, f32::INFINITY, f32::NAN, f32::NAN, f32::NAN);
    assert!(d.draw(1.0).iter().all(|v| v.is_finite()));
}
