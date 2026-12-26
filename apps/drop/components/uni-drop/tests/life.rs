//! Traffic and people come with the blocks around the player, without the game standing still for them.
use uni_city::CellKey;
use uni_drop::Drop;

const NOON: f64 = 1_798_048_800.0; // 2026-12-23 18:00 UTC

fn read(name: &str) -> Vec<u8> { std::fs::read(format!("{}/../../tests-data/austin/{name}.json", env!("CARGO_MANIFEST_DIR"))).unwrap() }
fn run(d: &mut Drop, seconds: usize) {
    for _ in 0..seconds * 60 { d.step(1.0 / 60.0, 0, 0.0, 0.0, 0.0, 0.0, 0.0); }
}
/// Cars well inside that box.
fn cars(d: &Drop, [w, s, e, n]: [f32; 4]) -> usize {
    d.movers().iter().filter(|m| m.kind < 10.0 && m.pos[0] > w + 20.0 && m.pos[0] < e - 20.0 && m.pos[1] > s + 20.0 && m.pos[1] < n - 20.0).count()
}

#[test]
fn a_block_that_arrives_later_gets_its_traffic_too() {
    let (scene, terrain) = (read("scene"), read("terrain"));
    let home = CellKey::at(30.2672, -97.7431);
    let ([w, s, ..], [lat, lon]) = (home.bounds(), home.centre());
    // Close to the western edge, and once close to the southern one.
    for (place, east, north) in [([w + 0.0006, lat], -1, 0), ([lon, s + 0.0006], 0, -1)] {
        let mut d = Drop::open(place[1], place[0], f64::NAN, NOON).unwrap();
        d.cell_add(home, &scene, Some(&terrain)).unwrap();
        d.step(1.0 / 30.0, 0, 0.0, 0.0, 0.0, 0.0, 0.0);
        assert!(cars(&d, d.cell_box(home)) > 5, "no traffic at the landing");
        run(&mut d, 20);
        let next = CellKey { cx: home.cx + east, cy: home.cy + north };
        let there = d.cell_box(next);
        assert_eq!(cars(&d, there), 0, "cars where nothing is loaded");
        d.cell_add(next, &scene, Some(&terrain)).unwrap();
        assert!(d.city().cell(next).unwrap().roads.len() > 5);
        run(&mut d, 60);
        assert!(cars(&d, there) > 3, "{} cars in the new block", cars(&d, there));
    }
}
