//! Traffic and people come with the blocks around the player, without the game standing still for them.
use uni_city::CellKey;
use uni_drop::{Drop, button};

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
        run(&mut d, 20);
        // Few streets of the saved reply lie in it, and cars come and go: so over a minute, not at one moment.
        let seen: usize = (0..60).map(|_| (run(&mut d, 1), cars(&d, there)).1).sum();
        assert!(seen > 2 * 60, "{} cars in the new block on average", seen as f32 / 60.0);
    }
}

/// A town of straight streets without an end, about 90 m apart: the part of it in that cell and a little beyond, as the site would send it.
fn town(key: CellKey) -> Vec<u8> {
    let [w, s, e, n] = key.bounds();
    let step = 0.0009;
    let lines = |from: f64, to: f64| ((from / step).floor() as i64 - 1..=(to / step).ceil() as i64 + 1).collect::<Vec<_>>();
    let (across, up) = (lines(w, e), lines(s, n));
    let road = |id: String, at: Vec<(i64, i64)>| {
        let nodes: Vec<String> = at.iter().map(|(x, y)| ((x + 500_000) * 1_000_000 + y + 500_000).to_string()).collect();
        let points: Vec<String> = at.iter().map(|(x, y)| format!("[{:.7},{:.7}]", *x as f64 * step, *y as f64 * step)).collect();
        format!(
            r#"{{"id":"osm:way:{id}","nodeIds":[{}],"coordinates":[{}],"oneway":"both","highway":"residential","bridge":false,"level":null,"tunnel":false,"widthM":null,"widthSource":"unknown"}}"#,
            nodes.join(","),
            points.join(",")
        )
    };
    let mut roads: Vec<String> = up.iter().map(|y| road(format!("1{}", y + 500_000), across.iter().map(|x| (*x, *y)).collect())).collect();
    roads.extend(across.iter().map(|x| road(format!("2{}", x + 500_000), up.iter().map(|y| (*x, *y)).collect())));
    let [lon, lat] = key.centre();
    format!(
        r#"{{"data":{{"schema":"arxiviq.scene/2","origin":{{"lon":{lon},"lat":{lat}}},"bbox":[{w},{s},{e},{n}],"radiusM":700,"roads":[{}],"buildings":[]}}}}"#,
        roads.join(",")
    )
    .into_bytes()
}

#[test]
fn a_fast_flight_never_leaves_the_traffic_behind() {
    // On a slow device as well: the way is as long there, with fewer pictures to do the work in.
    for rate in [60, 30, 20] {
        let mut d = Drop::open(30.2672, -97.7431, 90.0, NOON).unwrap();
        for key in d.wanted() { d.cell_add(key, &town(key), None).unwrap(); }
        let dt = 1.0 / rate as f32;
        d.step(dt, button::FLY, 0.0, 0.0, 0.0, 0.0, 0.0);
        let from = d.player().pos;
        let mut empty = 0;
        for picture in 1..=60 * rate {
            d.step(dt, button::RUN, 1.0, 0.0, 0.0, 0.0, 0.0);
            // A block every second and a half, as the map service sends them.
            if picture % (rate * 3 / 2) == 0 {
                if let Some(&key) = d.wanted().first() { d.cell_add(key, &town(key), None).unwrap(); }
                for key in d.to_drop() { d.cell_remove(key); }
            }
            let ([x, y, _], heading) = (d.player().pos, d.player().heading);
            let ahead = |m: &&uni_life::Mover| {
                let [e, n] = [m.pos[0] - x, m.pos[1] - y];
                (120.0..350.0).contains(&(e * heading.sin() + n * heading.cos()))
            };
            let seen = d.movers().iter().filter(ahead).count();
            empty += usize::from(picture >= 10 * rate && seen == 0);
        }
        // Who is about hangs on chance, so a picture may be empty now and then. Without a network ahead nearly half of them are.
        println!("{rate} pictures a second: nobody about ahead in {empty} of {}", 50 * rate + 1);
        assert!(empty < 5 * rate, "nobody about ahead in {empty} of {} pictures at {rate} a second", 50 * rate + 1);
        assert!((d.player().pos[0] - from[0]).hypot(d.player().pos[1] - from[1]) > 2500.0, "hardly moved");
    }
}
