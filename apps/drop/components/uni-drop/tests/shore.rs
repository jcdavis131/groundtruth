//! The made-up coast through the whole chain: landing, walking and driving by the water, and what the page is handed.
#[path = "../../uni-city/tests/scene3/mod.rs"]
mod scene3;
use scene3::*;
use uni_city::{COVER, kind};
use uni_drop::{Drop, MODELS, button};

const NOON: f64 = 1_798_048_800.0;

/// Dropped at a place of the made-up land, in its cell and those around.
fn drop_at(l: &Land, x: f64, y: f64) -> Drop {
    let [lon, lat] = l.frame.to_geo([x, y]);
    let mut d = Drop::open(lat, lon, f64::NAN, NOON).expect("a place");
    for key in [l.key, l.beside(1, 0), l.beside(-1, 0), l.beside(0, -1)] { d.cell_add(key, &l.scene(key), Some(&l.terrain(key))).expect("a cell"); }
    d
}
fn wet(d: &Drop) -> bool {
    let p = d.player().pos;
    d.city().in_water(p[0], p[1], p[2])
}

#[test]
fn lands_on_dry_ground_wherever_asked() {
    let l = shore_land();
    // The river, the island, the sea far out, the lake, under the bridge, a street.
    for (x, y) in [(0.0, -140.0), (-30.0, -114.0), (480.0, 0.0), (-380.0, -350.0), (BRIDGE_X, -115.0), (0.0, 200.0)] {
        let mut d = drop_at(&l, x, y);
        for _ in 0..360 { d.step(1.0 / 60.0, 0, 0.0, 0.0, 0.0, 0.0, 0.0); }
        assert!(d.placed() && !wet(&d), "{x} {y}: in the water at {:?}", d.player().pos);
        let p = d.player().pos;
        assert!((d.city().surface(p[0], p[1], p[2]).unwrap() - p[2]).abs() < 0.05);
    }
}

#[test]
fn lands_beside_the_water_where_there_are_no_streets() {
    let mut l = shore_land();
    l.streets.clear();
    l.signals.clear();
    for (x, y) in [(480.0, 0.0), (0.0, -140.0), (-100.0, 50.0)] {
        let mut d = drop_at(&l, x, y);
        for _ in 0..360 { d.step(1.0 / 60.0, 0, 0.0, 0.0, 0.0, 0.0, 0.0); }
        let p = d.player().pos;
        assert!(d.placed() && !wet(&d) && d.city().inside_building(p[0], p[1]).is_none());
        assert!(p[0].hypot(p[1]) < 200.0, "{p:?} is not near");
        assert!(d.movers().iter().all(|m| m.kind == 10.0), "cars with no streets");
    }
}

#[test]
fn looks_into_the_open_where_there_is_no_street_to_look_along() {
    let mut l = shore_land();
    l.streets.clear();
    l.signals.clear();
    // A square with long walls to the north and west, open to the south-east.
    l.houses = vec![vec![[-150.0, 60.0], [50.0, 60.0], [50.0, 75.0], [-150.0, 75.0]], vec![[-150.0, -40.0], [-135.0, -40.0], [-135.0, 58.0], [-150.0, 58.0]]];
    let mut d = drop_at(&l, -100.0, 45.0);
    // Down from the sky first.
    for _ in 0..360 { d.step(1.0 / 60.0, 0, 0.0, 0.0, 0.0, 0.0, 0.0); }
    let (p, heading) = (d.player().pos, d.player().heading);
    let (east, north) = heading.sin_cos();
    let clear = |e: f32, n: f32| d.city().ray([p[0], p[1], p[2] + 2.5], [p[0] + e * 100.0, p[1] + n * 100.0, p[2] + 6.0]);
    assert!(clear(0.0, 1.0) < 0.5, "the wall to the north is missing");
    assert!(clear(east, north) > 0.95, "faces a wall at {heading}");
}

#[test]
fn runs_for_minutes_by_the_water_and_stays_dry() {
    let l = shore_land();
    for (x, y) in [(300.0, 20.0), (BRIDGE_X, -40.0), (FORD_X, -60.0)] {
        let mut d = drop_at(&l, x, y);
        let mut near = 0;
        for k in 0..60 * 120 {
            let turn = if k % 400 < 60 { 0.03 } else if k % 400 < 90 { -0.05 } else { 0.0 };
            d.step(1.0 / 60.0, button::RUN | if k % 300 == 0 { button::JUMP } else { 0 }, 1.0, 0.0, turn, 0.0, 0.0);
            assert!(k < 330 || !wet(&d), "in the water after {k} steps at {:?}", d.player().pos);
            near += usize::from(by_water(&d, 1.5));
        }
        assert!(near > 60, "never came to the water from {x} {y}");
    }
}

#[test]
fn drives_for_minutes_by_the_water_and_stays_dry() {
    let l = shore_land();
    let mut close = 0;
    for (x, y, heading) in [(BRIDGE_X, 0.0, 180.0), (150.0, PIER_Y, 90.0), (FORD_X, -20.0, 180.0)] {
        let mut d = drop_at(&l, x, y);
        for _ in 0..330 { d.step(1.0 / 60.0, 0, 0.0, 0.0, 0.0, 0.0, 0.0); }
        // Any car near by will do; a walk to it is another test.
        let mut inside = false;
        for k in 0..60 * 90 {
            let p = d.player().pos;
            let near = d.movers().iter().filter(|m| m.kind < 10.0).map(|m| [m.pos[0] - p[0], m.pos[1] - p[1]]).min_by(|a, b| a[0].hypot(a[1]).total_cmp(&b[0].hypot(b[1])));
            let Some(to) = near else { d.step(1.0 / 60.0, 0, 0.0, 0.0, 0.0, 0.0, 0.0); continue };
            let turn = (to[0].atan2(to[1]) - d.player().heading + std::f32::consts::PI).rem_euclid(std::f32::consts::TAU) - std::f32::consts::PI;
            d.step(1.0 / 60.0, button::RUN | if k % 20 == 0 && to[0].hypot(to[1]) < 4.4 { button::ACTION } else { 0 }, 1.0, 0.0, turn.clamp(-0.2, 0.2), 0.0, 0.0);
            assert!(!wet(&d));
            if d.player().car.is_some() { inside = true; break; }
        }
        assert!(inside, "no car near {x} {y} {heading}");
        let mut near = 0;
        for k in 0..60 * 120 {
            let side = match k % 900 { 0..60 => 0.7, 400..430 => -0.8, 600..640 => 1.0, _ => 0.0 };
            d.step(1.0 / 60.0, 0, if k % 1000 < 850 { 1.0 } else { -1.0 }, side, 0.0, 0.0, 0.0);
            assert!(!wet(&d), "the car is in the water after {k} steps: {:?}", d.player().pos);
            near += usize::from(by_water(&d, 4.0));
        }
        println!("{x} {y}: {near} steps beside or over water");
        close += near;
    }
    assert!(close > 60, "no car ever came to the water");
}

/// Water under the player or within `r` of them.
fn by_water(d: &Drop, r: f32) -> bool {
    let p = d.player().pos;
    [[0.0, 0.0], [r, 0.0], [-r, 0.0], [0.0, r], [0.0, -r]].iter().any(|o| d.city().water(p[0] + o[0], p[1] + o[1]).is_some())
}

#[test]
fn flying_low_over_water_is_not_pushed_ashore() {
    let l = shore_land();
    let mut d = drop_at(&l, 480.0, 0.0);
    for _ in 0..330 { d.step(1.0 / 60.0, 0, 0.0, 0.0, 0.0, 0.0, 0.0); }
    let from = d.player().pos;
    d.step(1.0 / 60.0, button::FLY, 0.0, 0.0, 0.0, 0.0, 0.0);
    // Out to sea, whichever way that is.
    let turn = std::f32::consts::FRAC_PI_2 - d.player().heading;
    d.step(1.0 / 60.0, 0, 0.0, 0.0, turn, 0.0, 0.0);
    for _ in 0..60 * 20 { d.step(1.0 / 60.0, 0, 1.0, 0.0, 0.0, 0.0, 0.0); }
    assert!(d.player().pos[0] - from[0] > 60.0 && d.city().water(d.player().pos[0], d.player().pos[1]).is_some());
    // Coming down there ends on the shore.
    d.step(1.0 / 60.0, button::FLY, 0.0, 0.0, 0.0, 0.0, 0.0);
    for _ in 0..60 * 90 { d.step(1.0 / 60.0, 0, 0.0, 0.0, 0.0, 0.0, 0.0); }
    assert!(!wet(&d), "left at sea at {:?}", d.player().pos);
}

#[test]
fn page_is_handed_props_cover_and_models() {
    let l = shore_land();
    let [lat, lon] = l.key.centre();
    let mut d = Drop::open(lat, lon, 0.0, NOON).expect("a place");
    d.cell_add(l.key, &l.scene(l.key), Some(&l.terrain(l.key))).expect("a cell");
    assert!(d.props().len() > 20 && d.cover().len() == COVER * COVER * 4 && d.cover().iter().any(|v| *v > 0));
    // The picture lies on the very box that the page is told.
    let cell = d.cell_notes(l.key).expect("a cell");
    assert_eq!(d.cell_box(l.key), cell.area.bounds);
    assert!(cell.cover.is_none(), "kept twice");
    // Every kind that is handed over has a model.
    for p in d.props() { assert!(MODELS.iter().any(|&k| f32::from(k) == p.kind), "no model for {p:?}"); }
    for k in MODELS { assert!(!uni_life::model(k).1.is_empty()); }
    for k in [kind::BROAD, kind::NEEDLE, kind::PALM, kind::SIGNAL, kind::LAMP] { assert!(MODELS.iter().any(|&m| f32::from(m) == k)); }
    let trees = d.props().iter().filter(|p| p.kind < 40.0).count();
    let status = d.status();
    assert!(status.contains(&format!(r#""trees":{trees},"signals":8,"water":true"#)), "{status}");
    d.layers_done();
    assert!(d.props().is_empty() && d.cover().is_empty());
    // Nothing mapped: a picture all the same, all zero.
    let empty = Land::empty(lat, lon + 0.05);
    d.cell_add(empty.key, &empty.scene(empty.key), None).expect("a cell");
    assert!(d.props().is_empty() && d.cover().len() == COVER * COVER * 4 && d.cover().iter().all(|v| *v == 0));
    // The clock of the picture is that of the signals: seconds since the drop.
    for _ in 0..30 { d.step(0.1, 0, 0.0, 0.0, 0.0, 0.0, 0.0); }
    assert!((d.draw(1.6)[19] - 3.0).abs() < 1e-3);
    assert!((d.signal_clock() - f64::from(d.draw(1.6)[19])).abs() < 0.04);
}
