//! Drops into whole cells kept outside the repository, named in UNI_SCENES as in uni-city's `heavy` test:
//! cargo test --release -p uni-drop --test heavy -- --ignored --nocapture
use uni_city::CellKey;
use uni_drop::{Drop, button};

#[test]
#[ignore = "on files outside the repository, named in UNI_SCENES"]
fn landing_and_walking_in_big_cells() {
    for entry in std::env::var("UNI_SCENES").expect("UNI_SCENES names the scenes").split(';') {
        let mut parts = entry.splitn(4, ':');
        let mut next = || parts.next().expect("name:cx:cy:path");
        let (name, cx, cy, path) = (next(), next().parse().expect("cx"), next().parse().expect("cy"), next());
        let (path, ground) = path.split_once('|').map_or((path, None), |(p, g)| (p, Some(g)));
        let key = CellKey { cx, cy };
        let (scene, ground) = (std::fs::read(path).expect("a scene"), ground.map(|g| std::fs::read(g).expect("a ground")));
        let [w, s, e, n] = key.bounds();
        let (mut furthest, mut wet, mut walked) = (0.0f32, 0, 0.0f32);
        for i in 0..25 {
            let (lat, lon) = (s + (n - s) * (0.1 + 0.2 * f64::from(i / 5)), w + (e - w) * (0.1 + 0.2 * f64::from(i % 5)));
            let mut d = Drop::open(lat, lon, f64::NAN, 1_798_048_800.0).expect("a place");
            d.cell_add(key, &scene, ground.as_deref()).expect("a cell");
            assert!(d.placed());
            let mut last = [0.0f32; 3];
            for k in 0..60 * 30 {
                d.step(1.0 / 60.0, button::RUN, if k > 330 { 1.0 } else { 0.0 }, 0.0, if k % 90 < 30 { 0.03 } else { 0.0 }, 0.0, 0.0);
                let p = d.player().pos;
                if k == 330 {
                    furthest = furthest.max(p[0].hypot(p[1]));
                    assert!(d.city().inside_building(p[0], p[1]).is_none(), "{name} {i}: landed in a building");
                }
                if k > 330 {
                    wet += usize::from(d.city().in_water(p[0], p[1], p[2]));
                    walked += (p[0] - last[0]).hypot(p[1] - last[1]);
                }
                last = p;
                for m in d.movers() {
                    assert!(!d.city().in_water(m.pos[0], m.pos[1], m.pos[2]), "{name} {i}: {m:?} in the water at {k}");
                }
            }
        }
        println!("{name}: 25 landings, furthest {furthest:.0} m from the place asked for; {walked:.0} m run, {wet} steps in water");
        assert_eq!(wet, 0);
    }
}
