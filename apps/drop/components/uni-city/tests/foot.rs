//! Streets for people on foot: read, drawn and stood upon, and everything else stays as it is without them.
mod scene3;
use scene3::*;
use uni_city::*;

/// `shore_land` with a quay, a foot bridge over the river, an alley between houses that crosses two streets, steps up to the
/// bridge for cars, and a walkway on stilts that only steps lead to.
fn on_foot() -> Land {
    let mut l = shore_land();
    // The streets have a node where somebody on foot can leave them, as in the map.
    for (street, before, node, at) in [(0, 300, 950, [-50.0, 100.0]), (1, 301, 951, [-50.0, 200.0])] {
        let k = l.streets[street].nodes.iter().position(|&n| n == before).expect("a node");
        l.streets[street].nodes.insert(k, node);
        l.streets[street].points.insert(k, at);
    }
    let bridge = l.streets.iter_mut().find(|s| s.bridge).expect("the bridge for cars");
    bridge.nodes.insert(1, 705);
    bridge.points.insert(1, [BRIDGE_X, -100.0]);

    let quay = |x: f64| river(x) + 31.0;
    let at = |id: i64, x: f64| (id, x, quay(x));
    l.on_foot("footway", false, &[at(5000, -170.0), at(5001, -130.0), at(5002, -100.0), at(5003, -50.0), at(5004, 0.0), at(5005, 60.0)]);
    l.on_foot("footway", true, &[at(5002, -100.0), (5010, -100.0, river(-100.0) - 31.0)]);
    l.on_foot("path", false, &[(5010, -100.0, river(-100.0) - 31.0), (5011, -90.0, -190.0), (720, -170.0, -290.0)]);
    l.on_foot("pedestrian", false, &[at(5003, -50.0), (950, -50.0, 100.0), (951, -50.0, 200.0)]).width = Some(12.0);
    l.on_foot("steps", false, &[at(5000, -170.0), (705, BRIDGE_X, -100.0)]);
    l.on_foot("footway", true, &[(5020, 180.0, -600.0), (5021, 240.0, -600.0), (5022, 240.0, -540.0)]);
    l.on_foot("steps", false, &[(5023, 165.0, -600.0), (5020, 180.0, -600.0)]);
    l.on_foot("steps", false, &[(5024, 255.0, -600.0), (5021, 240.0, -600.0)]);
    l.on_foot("steps", false, &[(5022, 240.0, -540.0), (5025, 240.0, -525.0)]);
    // Over the border to the west.
    l.on_foot("footway", false, &[(5030, -380.0, -420.0), (5031, -640.0, -430.0)]);
    l
}
fn whole(l: &Land) -> City {
    l.city(&[l.key, l.beside(-1, 0), l.beside(0, -1)])
}
/// Goes along a line in short steps as feet do, and gives every height on the way.
fn walk(city: &City, line: &[P], mut z: f32) -> Vec<[f32; 3]> {
    let mut out = Vec::new();
    for w in line.windows(2) {
        let n = ((w[1][0] - w[0][0]).hypot(w[1][1] - w[0][1]) / 0.2).ceil() as usize;
        for k in 0..=n {
            let p = [0, 1].map(|c| (w[0][c] + (w[1][c] - w[0][c]) * k as f64 / n as f64) as f32);
            let next = city.surface(p[0], p[1], z).expect("loaded");
            assert!((next - z).abs() < 0.32, "a step of {} m at {p:?}", next - z);
            z = next;
            assert!(!city.in_water(p[0], p[1], z), "in the water at {p:?}");
            let q = city.push_out(p[0], p[1], z, 0.35);
            assert!((q[0] - p[0]).hypot(q[1] - p[1]) < 0.02, "pushed away at {p:?} to {q:?}");
            out.push([p[0], p[1], z]);
        }
    }
    out
}
fn ground(city: &City, p: P) -> f32 {
    city.ground(p[0] as f32, p[1] as f32).expect("loaded")
}

#[test]
fn streets_for_cars_are_the_same_with_and_without() {
    let with = on_foot();
    let mut without = on_foot();
    without.foot.clear();
    assert!(!String::from_utf8(without.scene(without.key)).expect("text").contains("footways"));
    let (a, b) = (whole(&with), whole(&without));
    let road = |m: &Mesh| -> Vec<[Vertex; 3]> {
        m.indices.as_chunks::<3>().0.iter().map(|t| t.map(|k| m.vertices[k as usize])).filter(|t| t[0].normal[3] == 1).collect()
    };
    let mut feet = 0;
    for (p, q) in a.cells().zip(b.cells()) {
        assert_eq!(format!("{:?}", p.roads), format!("{:?}", q.roads));
        assert_eq!(format!("{:?} {:?}", p.crossings, p.buildings), format!("{:?} {:?}", q.crossings, q.buildings));
        assert!(road(&mesh_cell(p, &a)) == road(&mesh_cell(q, &b)), "the carriageways are drawn otherwise");
        assert!(q.paths.is_empty());
        feet += p.paths.len();
        assert!(p.paths.iter().all(|r| r.class == FOOT && r.oneway == 0));
    }
    assert!(feet > 8, "{feet} pieces of foot street");
    // Nobody who looks for a street for cars is given one of these.
    for x in (-450..450).step_by(23) {
        for y in (-480..480).step_by(29) {
            assert_eq!(a.nearest_road(x as f32, y as f32, 300.0), b.nearest_road(x as f32, y as f32, 300.0));
        }
    }
}

#[test]
fn what_is_drawn_is_what_is_stood_upon() {
    let l = on_foot();
    let city = whole(&l);
    let up = |m: &Mesh| -> Vec<[Vertex; 3]> {
        let all = m.indices.as_chunks::<3>().0.iter().map(|t| t.map(|k| m.vertices[k as usize]));
        all.filter(|t| t[0].normal[2] > 60 && t[0].normal[3] <= 2).collect()
    };
    let (mut seen, mut on_street) = (0, 0);
    for cell in city.cells() {
        let faces = up(&mesh_cell(cell, &city));
        // Heights of all faces that look up at a place, with their kinds.
        let at = |p: [f32; 2]| -> Vec<(f32, i8)> {
            let hit = faces.iter().filter_map(|t| {
                let side = |a: [f32; 3], b: [f32; 3]| f64::from(b[0] - a[0]) * f64::from(p[1] - a[1]) - f64::from(b[1] - a[1]) * f64::from(p[0] - a[0]);
                let [a, b, c] = t.map(|v| v.pos);
                let (u, v, w) = (side(b, c), side(c, a), side(a, b));
                let sum = u + v + w;
                (u > 0.0 && v > 0.0 && w > 0.0).then(|| (((u * f64::from(a[2]) + v * f64::from(b[2]) + w * f64::from(c[2])) / sum) as f32, t[0].normal[3]))
            });
            hit.collect()
        };
        for r in cell.paths.iter().filter(|r| !r.tunnel) {
            for w in r.points.windows(2) {
                for (t, side) in [(0.13, 0.3), (0.37, -0.45), (0.61, 0.05), (0.89, -0.2)] {
                    let d = [w[1][0] - w[0][0], w[1][1] - w[0][1]];
                    let n = d[0].hypot(d[1]);
                    let side = side * r.half_width;
                    let p = [w[0][0] + d[0] * t + d[1] / n * side, w[0][1] + d[1] * t - d[0] / n * side];
                    let z = city.surface(p[0], p[1], w[0][2] + (w[1][2] - w[0][2]) * t + 0.2).expect("loaded");
                    let paved: Vec<_> = at(p).into_iter().filter(|f| f.1 > 0 && (f.0 - z).abs() < 0.5).collect();
                    assert_eq!(paved.len(), 1, "{paved:?} at {p:?}, stood upon at {z}");
                    assert!((paved[0].0 - z).abs() < 0.03, "drawn at {} and stood upon at {z}, {p:?}", paved[0].0);
                    assert!(at(p).iter().all(|f| f.1 != 0 || f.0 < z - 0.05), "the ground shows through at {p:?}");
                    seen += 1;
                    on_street += usize::from(paved[0].1 == 1);
                    if paved[0].1 == 2 && !(r.bridge && r.level > 0) {
                        assert!((z - cell.ground(p[0], p[1]) - ROAD_LIFT - KERB_HEIGHT).abs() < 1e-3);
                    }
                }
            }
        }
    }
    println!("{seen} places, {on_street} of them on a carriageway that the foot street crosses");
    assert!(seen > 200 && (3..seen / 4).contains(&on_street));
}

#[test]
fn a_foot_bridge_joins_both_banks_and_without_it_the_river_stops_everyone() {
    let l = on_foot();
    let line = [[-130.0, river(-130.0) + 31.0], [-100.0, river(-100.0) + 31.0], [-100.0, river(-100.0) - 31.0], [-90.0, -190.0]];
    let city = whole(&l);
    let way = walk(&city, &line, ground(&city, line[0]) + 0.2);
    let over = way.iter().filter(|p| city.water(p[0], p[1]).is_some()).count();
    assert!(over > 200, "{over} places over water");
    // Its edge holds whoever is on it.
    let [x, y, z] = way[way.len() / 2 - 40];
    assert!(city.water(x, y).is_some());
    let q = city.push_out(x + 3.0, y, z, 0.35);
    assert!((q[0] - x).abs() < 1.0 && (q[1] - y).abs() < 1.0, "{q:?} is not back on the bridge at {x} {y}");

    let mut none = on_foot();
    none.foot.retain(|f| !f.bridge);
    let city = whole(&none);
    let q = city.push_out(x, y, z, 0.35);
    assert!((q[0] - x).hypot(q[1] - y) > 5.0, "walks on water");
}

#[test]
fn steps_lead_up_to_what_they_belong_to() {
    let l = on_foot();
    let city = whole(&l);
    // To the bridge for cars, up to the kerb of its pavement.
    let from = [-170.0, river(-170.0) + 31.0];
    let way = walk(&city, &[from, [BRIDGE_X + 6.0, -100.0 + (from[1] + 100.0) * 6.0 / 30.0], [BRIDGE_X + 6.0, -100.0]], ground(&city, from) + 0.2);
    let top = way[way.len() - 1];
    let deck = city
        .cell(l.key)
        .expect("a cell")
        .roads
        .iter()
        .find(|r| r.bridge)
        .expect("a bridge")
        .points
        .iter()
        .min_by(|a, b| (a[1] + 100.0).abs().total_cmp(&(b[1] + 100.0).abs()));
    let deck = deck.expect("a point")[2];
    assert!((top[2] - deck - ROAD_LIFT - KERB_HEIGHT).abs() < 0.15 && deck > ground(&city, [BRIDGE_X, -100.0]) + 0.8, "{top:?}, the deck is at {deck}");

    // To a walkway that nothing else leads to: it stays up all the way.
    let line = [[165.0, -600.0], [180.0, -600.0], [240.0, -600.0], [240.0, -541.0]];
    let way = walk(&city, &line[..2], ground(&city, line[0]) + 0.2);
    let up = walk(&city, &line[1..], way[way.len() - 1][2]);
    let least = up.iter().map(|p| p[2] - ground(&city, [f64::from(p[0]), f64::from(p[1])])).fold(f32::MAX, f32::min);
    assert!(least > 4.0, "the walkway comes down to {least} m");
    let [x, y] = [210.0f32, -600.0f32];
    let floor = city.ground(x, y).expect("loaded");
    assert!((city.surface(x, y, floor).expect("loaded") - floor).abs() < 0.01, "lifted from the ground to the walkway");
}

#[test]
fn a_bridge_between_short_steps_is_no_higher_than_they_can_climb() {
    // As over a small canal: four metres of steps, six of bridge, four of steps.
    let mut l = Land::empty(45.4339, 12.3379);
    let node = |id: i64, x: f64| (id, x, 0.0);
    l.on_foot("footway", false, &[node(1, -40.0), node(2, -7.0)]);
    l.on_foot("steps", false, &[node(2, -7.0), node(3, -3.0)]);
    l.on_foot("footway", true, &[node(3, -3.0), node(4, 3.0)]);
    l.on_foot("steps", false, &[node(5, 7.0), node(4, 3.0)]);
    l.on_foot("footway", false, &[node(5, 7.0), node(6, 40.0)]);
    let city = l.city(&[l.key]);
    let way = walk(&city, &[[-30.0, 0.0], [30.0, 0.0]], ground(&city, [-30.0, 0.0]) + 0.2);
    let floor = way[0][2];
    let top = way.iter().map(|p| p[2]).fold(f32::MIN, f32::max) - floor;
    assert!((1.0..2.5).contains(&top), "{top} m up");
    assert!((way[way.len() - 1][2] - floor).abs() < 0.01);
    // On the level between the steps.
    let on = way.iter().filter(|p| p[0].abs() < 2.9).map(|p| p[2] - floor);
    assert!(on.fold(f32::MAX, f32::min) > top - 0.2);
}

#[test]
fn an_alley_is_as_wide_as_the_houses_leave_it() {
    let l = on_foot();
    let city = whole(&l);
    let cell = city.cell(l.key).expect("a cell");
    let halves: Vec<f32> = cell.paths.iter().filter(|r| r.width_known).map(|r| r.half_width).collect();
    // 8 m between the houses from the first street to the second; mapped as 12 m wide.
    assert!(halves.iter().any(|h| (3.5..3.95).contains(h)) && halves.contains(&6.0), "{halves:?}");
    assert!(cell.notes.iter().any(|n| n.contains("1 streets for people on foot were narrowed")), "{:?}", cell.notes);
    // Half a metre of room is not enough for a street, but a person still finds a way.
    let mut tight = on_foot();
    tight.houses.push(vec![[-49.7, 40.0], [-40.0, 40.0], [-40.0, 60.0], [-49.7, 60.0]]);
    let city = whole(&tight);
    let least = city.cell(l.key).expect("a cell").paths.iter().map(|r| r.half_width).fold(f32::MAX, f32::min);
    assert!((least - 0.6).abs() < 1e-6, "{least}");
}

/// How far apart two neighbours end the one foot street that crosses their border.
fn gap_at_the_border(city: &City, l: &Land) -> f32 {
    let ends = |key| {
        let paths = &city.cell(key).expect("a cell").paths;
        let ends = paths.iter().flat_map(|r| [(r.nodes[0], r.points[0]), (r.nodes[r.nodes.len() - 1], r.points[r.points.len() - 1])]);
        ends.filter(|e| e.0 < 0).collect::<Vec<_>>()
    };
    let (a, b) = (ends(l.key), ends(l.beside(-1, 0)));
    assert!(a.len() == 1 && b.len() == 1 && a[0].0 == b[0].0, "{a:?} {b:?}");
    (0..3).map(|k| (a[0].1[k] - b[0].1[k]).abs()).fold(0.0, f32::max)
}

#[test]
fn both_cells_end_a_foot_street_at_the_same_point_of_their_border() {
    let l = on_foot();
    let city = whole(&l);
    let gap = gap_at_the_border(&city, &l);
    assert!(gap < 0.01, "{gap} m apart");
    walk(&city, &[[-400.0, -420.8], [-620.0, -429.2]], ground(&city, [-400.0, -420.8]) + 0.2);
}

#[test]
fn a_foot_bridge_over_the_border_is_one_deck() {
    let mut l = shore_land();
    let line = [[-430.0, -450.0], [-460.0, -450.0], [-600.0, -450.0], [-640.0, -450.0]];
    let at = |k: usize| (5200 + k as i64, line[k][0], line[k][1]);
    l.on_foot("footway", false, &[at(0), at(1)]);
    l.on_foot("footway", true, &[at(1), at(2)]);
    l.on_foot("footway", false, &[at(2), at(3)]);
    // Whichever of the two is there first: the other comes to it.
    for keys in [[l.key, l.beside(-1, 0)], [l.beside(-1, 0), l.key]] {
        let city = l.city(&keys);
        let gap = gap_at_the_border(&city, &l);
        assert!(gap < 0.002, "{gap} m apart");
        walk(&city, &line, ground(&city, line[0]) + 0.2);
    }
}

#[test]
fn a_quay_with_water_mapped_over_it_stays_dry() {
    // The river is 28 m wide to either side: this way runs 2 m inside it.
    let line: Vec<P> = (0..=6).map(|k| f64::from(k) * 10.0 - 60.0).map(|x| [x, river(x) + 26.0]).collect();
    let far = [line[3][0] as f32, (line[3][1] - 4.0) as f32];
    let mut l = shore_land();
    let bare = whole(&l);
    assert!(line.iter().all(|p| bare.water(p[0] as f32, p[1] as f32).is_some()), "no water there without the way");
    let points: Vec<_> = line.iter().enumerate().map(|(k, p)| (5100 + k as i64, p[0], p[1])).collect();
    l.on_foot("footway", false, &points);
    let city = whole(&l);
    let way = walk(&city, &line, ground(&city, line[0]) + 0.2);
    assert!(way.iter().all(|p| city.water(p[0], p[1]).is_none()), "water over the way");
    assert!(city.water(far[0], far[1]).is_some(), "no river left beside it");
}

#[test]
fn a_foot_street_that_is_of_no_use_is_left_out_and_said() {
    let l = on_foot();
    let text = String::from_utf8(l.scene(l.key)).expect("text");
    let bad = [
        r#"{"id":"osm:way:1","nodeIds":[1],"coordinates":[[-100.0,40.0]],"highway":"footway","level":null,"widthM":null}"#,
        r#"{"id":"osm:way:2","nodeIds":[1,2,3],"coordinates":[[-100.0,40.0],[-100.0,40.001]],"highway":"footway","level":null,"widthM":null}"#,
        r#"{"id":"osm:way:3","nodeIds":[1,2],"coordinates":[[-100.0,40.0],[-100.0,140.0]],"highway":"footway","level":null,"widthM":null}"#,
        r#"{"id":"osm:way:4","nodeIds":[1,2],"coordinates":[[-100.0,40.0],[-100.0,40.0]],"highway":"path","level":1e99,"widthM":-7}"#,
    ];
    let scene = text.replace(r#""footways":["#, &format!(r#""footways":[{},"#, bad.join(",")));
    assert!(scene != text);
    let cell = parse_cell(&mut l.frame.clone(), l.key, scene.as_bytes(), Some(&l.terrain(l.key))).expect("a cell");
    let sound = l.cell(&mut l.frame.clone(), l.key);
    assert_eq!(format!("{:?}", cell.paths), format!("{:?}", sound.paths));
    assert!(cell.notes.iter().any(|n| n.starts_with("4 streets for people on foot were left out")), "{:?}", cell.notes);

    // Nor does one that cannot be read cost the block, or one with more points than any way on the map.
    let at = |k: usize| l.frame.to_geo([-200.0 + 0.1 * k as f64, 60.0 + (k % 2) as f64]);
    let long = |part: &dyn Fn(usize) -> String| (0..2_001).map(part).collect::<Vec<_>>().join(",");
    let (ids, points) = (long(&|k| (80_000 + k).to_string()), long(&|k| format!("{:?}", at(k))));
    let bad = [
        r#"{"id":"osm:way:1","nodeIds":[1,2],"highway":"footway","level":null,"widthM":null}"#.to_string(),
        r#"{"id":7,"nodeIds":[1,2],"coordinates":[[1,2],[1,3]],"highway":"footway","level":null,"widthM":null}"#.to_string(),
        "null".to_string(),
        format!(r#"{{"id":"osm:way:4","nodeIds":[{ids}],"coordinates":[{points}],"highway":"path","level":null,"widthM":null}}"#),
    ];
    let scene = text.replace(r#""footways":["#, &format!(r#""footways":[{},"#, bad.join(",")));
    let cell = parse_cell(&mut l.frame.clone(), l.key, scene.as_bytes(), Some(&l.terrain(l.key))).expect("a cell");
    assert_eq!(format!("{:?}", cell.paths), format!("{:?}", sound.paths));
    assert!(cell.notes.iter().any(|n| n.starts_with("4 streets for people on foot were left out")), "{:?}", cell.notes);
}

#[test]
fn null_and_an_empty_list_are_no_foot_streets() {
    let mut l = on_foot();
    l.foot.clear();
    let text = String::from_utf8(l.scene(l.key)).expect("text");
    let read = |scene: &str| format!("{:?}", parse_cell(&mut l.frame.clone(), l.key, scene.as_bytes(), Some(&l.terrain(l.key))).expect("a cell"));
    let none = read(&text);
    for list in ["null", "[]"] {
        let scene = text.replacen("\"roads\":", &format!("\"footways\":{list},\"roads\":"), 1);
        assert!(scene != text);
        assert_eq!(read(&scene), none, "{list}");
    }
}

#[test]
fn a_foot_bridge_mapped_without_a_level_is_a_bridge() {
    let (l, mut bare) = (over_a_street(60.0, 60.0), over_a_street(60.0, 60.0));
    let text = String::from_utf8(bare.scene(bare.key)).expect("text");
    let (streets, foot) = text.split_once("\"footways\":").expect("foot streets");
    let foot = foot.replacen("\"bridge\":true,\"tunnel\":false,\"level\":1", "\"bridge\":true,\"tunnel\":false,\"level\":null", 1);
    let scene = format!("{streets}\"footways\":{foot}");
    assert!(scene != text);
    let cell = parse_cell(&mut bare.frame, bare.key, scene.as_bytes(), Some(&l.terrain(l.key))).expect("a cell");
    assert!(cell.paths.iter().any(|r| r.bridge && r.points.iter().any(|p| p[2] > 4.0)), "no bridge in it");
    assert_eq!(format!("{:?}", cell.paths), format!("{:?}", l.cell(&mut l.frame.clone(), l.key).paths));
}

#[test]
fn invented_trees_keep_off_the_paths_and_mapped_ones_stay() {
    let mut l = on_foot();
    // Through the wood.
    l.on_foot("path", false, &[(5040, -120.0, -260.0), (5041, 20.0, -480.0)]);
    let mut none = on_foot();
    none.foot.clear();
    let near = |city: &City| {
        let trees = city.cells().flat_map(|c| &c.props).filter(|p| p.kind < 40.0);
        let (a, d) = ([-120.0f32, -260.0f32], [140.0f32, -220.0f32]);
        let off = trees.map(|p| {
            let t = (((p.pos[0] - a[0]) * d[0] + (p.pos[1] - a[1]) * d[1]) / (d[0] * d[0] + d[1] * d[1])).clamp(0.0, 1.0);
            (p.pos[0] - a[0] - d[0] * t).hypot(p.pos[1] - a[1] - d[1] * t)
        });
        off.filter(|d| *d < 1.5).count()
    };
    let (a, b) = (whole(&l), whole(&none));
    assert!(near(&a) == 0 && near(&b) > 0, "{} and {}", near(&a), near(&b));
    let mapped = |city: &City| {
        city.cell(l.key).expect("a cell").props.iter().filter(|p| p.pos[0] > 140.0 && p.pos[0] < 190.0 && p.pos[1] > -10.0 && p.pos[1] < 50.0).count()
    };
    assert!(mapped(&a) == mapped(&b) && mapped(&a) >= 4);
}

fn saved(name: &str) -> String {
    std::fs::read_to_string(format!("{}/../../tests-data/{name}", env!("CARGO_MANIFEST_DIR"))).expect("a saved reply")
}
/// Downtown Austin as it was saved, and the same with its mapped streets for people on foot.
#[test]
fn a_real_place_keeps_its_streets_for_cars() {
    let key = CellKey::at(30.2672, -97.7431);
    let (bare, more) = (saved("austin/scene.json"), saved("austin/footways.json"));
    let list = more.trim_end().split_once("\"footways\":").expect("a list").1.strip_suffix('}').expect("an end");
    let both = bare.replacen("{\"data\":{", &format!("{{\"data\":{{\"footways\":{list},"), 1);
    let ground = saved("austin/terrain.json");
    let [a, b] = [&bare, &both].map(|scene| {
        let mut city = City::default();
        city.add(parse_cell(&mut Frame::new(30.2672, -97.7431), key, scene.as_bytes(), Some(ground.as_bytes())).expect("a cell"));
        city
    });
    let [p, q] = [&a, &b].map(|c| c.cell(key).expect("loaded"));
    assert!(p.paths.is_empty() && q.paths.len() > 200, "{} foot streets", q.paths.len());
    assert_eq!(format!("{:?}", (&p.roads, &p.crossings, &p.buildings, &p.grid)), format!("{:?}", (&q.roads, &q.crossings, &q.buildings, &q.grid)));
    // Every stretch of carriageway is drawn as before, corner for corner.
    let drawn = |c: &City| -> Vec<[Vertex; 3]> {
        let m = mesh_cell(c.cell(key).expect("loaded"), c);
        m.indices.as_chunks::<3>().0.iter().map(|t| t.map(|k| m.vertices[k as usize])).filter(|t| t[0].normal[3] == 1).collect()
    };
    let (before, after) = (drawn(&a), drawn(&b));
    assert!(before.len() > 10_000 && before == after, "{} and {} triangles", before.len(), after.len());
    // And a car rolls over it as before.
    let mut looked = 0;
    lanes(&a, |[x, y, z], r| {
        let z = z + ROAD_LIFT;
        looked += 1;
        assert_eq!(a.surface(x, y, z), b.under_wheels(x, y, z), "at {x} {y}, class {}", r.class);
    });
    assert!(looked > 50_000, "{looked} places");
}

/// A foot bridge over a street, its ends so far from the middle of the street, with streets on foot that lead away from them.
fn over_a_street(west: f64, east: f64) -> Land {
    let mut l = Land::empty(45.4339, 12.3379);
    l.street("secondary", false, &[(100, 0.0, -300.0), (101, 0.0, 300.0)]);
    l.on_foot("footway", false, &[(1, -80.0, 0.0), (2, -west, 0.0)]);
    l.on_foot("footway", true, &[(2, -west, 0.0), (3, east, 0.0)]);
    l.on_foot("footway", false, &[(3, east, 0.0), (4, 80.0, 0.0)]);
    l
}
/// Every place in the lanes for cars, half a metre apart, with the height of the street there.
fn lanes(city: &City, mut each: impl FnMut([f32; 3], &Road)) {
    for r in city.cells().flat_map(|c| &c.roads).filter(|r| !r.tunnel) {
        for w in r.points.windows(2) {
            let d = [w[1][0] - w[0][0], w[1][1] - w[0][1]];
            let l = d[0].hypot(d[1]).max(1e-6);
            for k in 0..=(l * 2.0) as usize {
                let t = (k as f32 * 0.5 / l).min(1.0);
                for off in [-0.8, -0.4, 0.0, 0.4, 0.8f32].map(|o| o * r.half_width) {
                    each([w[0][0] + d[0] * t - d[1] / l * off, w[0][1] + d[1] * t + d[0] / l * off, w[0][2] + (w[1][2] - w[0][2]) * t], r);
                }
            }
        }
    }
}

#[test]
fn a_foot_bridge_clears_the_street_it_crosses() {
    // From far away, from near on both sides, and from near on one.
    for (west, east) in [(60.0, 60.0), (20.0, 20.0), (16.0, 40.0)] {
        let city = over_a_street(west, east).city(&[CellKey::at(45.4339, 12.3379)]);
        let cell = city.cells().next().expect("loaded");
        let deck: Vec<_> = cell.paths.iter().filter(|p| p.bridge).collect();
        assert!(!deck.is_empty(), "no bridge from {west} to {east}");
        let half = cell.roads[0].half_width;
        let mut over = 0;
        for w in deck.iter().flat_map(|p| p.points.windows(2)) {
            for k in 0..=20 {
                let at = |c: usize| w[0][c] + (w[1][c] - w[0][c]) * k as f32 / 20.0;
                if at(0).abs() <= half {
                    over += 1;
                    assert!(at(2) - ground(&city, [at(0).into(), 0.0]) >= 4.4, "{} m up at {}, from {west} to {east}", at(2), at(0));
                }
            }
        }
        assert!(over > 10);
        // One walks over it from end to end.
        let top = walk(&city, &[[-70.0, 0.0], [70.0, 0.0]], ground(&city, [-70.0, 0.0]) + 0.2).iter().map(|p| p[2]).fold(f32::MIN, f32::max);
        assert!(top > 4.4, "{top} m at the highest");
    }
}

/// The room that a foot deck leaves over a street from its middle to its edges, for a street along x = 0; None where there is no deck.
fn room(city: &City, y: f32) -> Option<f32> {
    let cell = city.cells().next().expect("loaded");
    let half = cell.roads[0].half_width;
    let street = |y: f32| {
        cell.roads
            .iter()
            .flat_map(|r| r.points.windows(2))
            .find(|w| w[0][1] <= y && y <= w[1][1])
            .map(|w| w[0][2] + (w[1][2] - w[0][2]) * (y - w[0][1]) / (w[1][1] - w[0][1]))
    };
    let mut least = None;
    for x in [-half, -0.5 * half, 0.0, 0.5 * half, half] {
        let deck = cell.paths.iter().filter(|p| p.bridge).flat_map(|p| p.points.windows(2)).find_map(|w| {
            let t = (x - w[0][0]) / (w[1][0] - w[0][0]);
            let at = |c: usize| w[0][c] + (w[1][c] - w[0][c]) * t;
            ((0.0..=1.0).contains(&t) && (at(1) - y).abs() < 0.6).then(|| at(2))
        });
        let up = deck? - street(y).expect("a street");
        least = Some(least.map_or(up, |l: f32| l.min(up)));
    }
    least
}

#[test]
fn a_foot_bridge_rises_no_steeper_than_it_must() {
    let steepest = |west: f64, east: f64| {
        let land = over_a_street(west, east);
        let city = land.city(&[land.key]);
        let cell = city.cells().next().expect("loaded");
        let slopes = cell.paths.iter().filter(|p| p.bridge).flat_map(|p| p.points.windows(2)).map(|w| ((w[1][2] - w[0][2]) / (w[1][0] - w[0][0])).abs());
        slopes.fold(0.0, f32::max)
    };
    let slopes = [60.0, 30.0, 20.0].map(|far| steepest(far, far));
    assert!(slopes[0] < 0.11 && slopes[1] < 0.26 && slopes[2] < 0.41, "{slopes:?}");
}

#[test]
fn a_foot_bridge_of_several_pieces_rises_as_one() {
    let mut l = over_a_street(60.0, 60.0);
    l.foot.retain(|f| !f.bridge);
    let points = [(2, -60.0), (20, -31.0), (21, -9.0), (22, -4.0), (23, 6.0), (24, 28.0), (3, 60.0)];
    for w in points.windows(2) {
        l.on_foot("footway", true, &[(w[0].0, w[0].1, 0.0), (w[1].0, w[1].1, 0.0)]);
    }
    let city = l.city(&[l.key]);
    assert!(room(&city, 0.0).is_some_and(|r| r > 4.4), "{:?}", room(&city, 0.0));
    // Level over the street, though one of the pieces ends there.
    let over = |x: f64| city.surface(x as f32, 0.0, ground(&city, [x, 0.0]) + 6.0).expect("loaded");
    for x in [-5.0, -4.1, -3.9, 0.0, 3.0, 5.0] {
        assert!((over(x) - over(0.0)).abs() < 0.05, "{} m at {x}, {} m in the middle", over(x), over(0.0));
    }
    walk(&city, &[[-70.0, 0.0], [70.0, 0.0]], ground(&city, [-70.0, 0.0]) + 0.2);
}

/// On the map many a foot bridge ends at a house, and goes on inside. There it need not come down.
#[test]
fn a_foot_bridge_into_a_house_stays_up() {
    let house = |x: f64| vec![[x, -10.0], [x + 14.0, -10.0], [x + 14.0, 10.0], [x, 10.0]];
    // How far the end is from the street, how far from it a house stands, and whether the deck stays up. Out of doors it comes
    // down as steeply as steps where it has to.
    for (east, house_at, up) in [
        (8.0, 0.0, true),
        (8.0, 99.0, true),
        (20.0, -5.0, true),
        (20.0, -0.5, true),
        (20.0, 1.0, true),
        (20.0, 5.0, false),
        (20.0, 99.0, false),
        (60.0, 0.0, false),
    ] {
        let mut l = over_a_street(60.0, east);
        l.foot.retain(|f| f.points[0][0] < east);
        l.houses.push(house(east + house_at));
        let city = l.city(&[l.key]);
        assert!(room(&city, 0.0).is_some_and(|r| r > 4.4), "{:?} with its end {east} m away", room(&city, 0.0));
        let x = east as f32 - 0.7;
        let high = city.surface(x, 0.0, ground(&city, [x.into(), 0.0]) + 6.0).expect("loaded") - ground(&city, [x.into(), 0.0]);
        assert!(if up { high > 3.0 } else { high < 1.0 }, "{high} m up at its end, {east} m away, a house {house_at} m on");
    }
}

/// A house that stands askew: only the end that is at one of its walls is at the house, not every end between its corners.
#[test]
fn a_house_askew_counts_only_at_its_walls() {
    for (off, up) in [(1.0, true), (9.0, false)] {
        let mut l = over_a_street(60.0, 20.0);
        l.foot.retain(|f| f.points[0][0] < 20.0);
        // Its long wall runs from the lower left to the upper right, so far from the end of the deck.
        let to = off * std::f64::consts::SQRT_2;
        l.houses.push(vec![[20.0 + to - 25.0, -25.0], [20.0 + to + 25.0, 25.0], [20.0 + to + 35.0, 15.0], [20.0 + to - 15.0, -35.0]]);
        let city = l.city(&[l.key]);
        let high = city.surface(19.3, 0.0, ground(&city, [19.3, 0.0]) + 6.0).expect("loaded") - ground(&city, [19.3, 0.0]);
        assert!(if up { high > 3.0 } else { high < 1.0 }, "{high} m up at its end, a wall {off} m away");
    }
}

/// Both ends go no further on the map, and only one of them is at a house.
#[test]
fn of_two_loose_ends_the_one_at_a_house_stays_up() {
    for side in [-1.0, 1.0] {
        let mut l = over_a_street(20.0, 20.0);
        l.foot.retain(|f| f.bridge);
        l.houses.push([[19.0, -10.0], [33.0, -10.0], [33.0, 10.0], [19.0, 10.0]].map(|[x, y]| [side * x, y]).to_vec());
        let city = l.city(&[l.key]);
        assert!(room(&city, 0.0).is_some_and(|r| r > 4.4), "{:?}", room(&city, 0.0));
        let high = |x: f32| city.surface(x, 0.0, ground(&city, [x.into(), 0.0]) + 6.0).expect("loaded") - ground(&city, [x.into(), 0.0]);
        let at = side as f32 * 19.3;
        assert!(high(at) > 3.0 && high(-at) < 1.0, "{} m up at the house, {} m at the other end", high(at), high(-at));
    }
}

#[test]
fn steps_at_both_ends_lift_a_foot_bridge_over_the_street() {
    for long in [13.0, 8.0, 7.6] {
        let mut l = Land::empty(45.4339, 12.3379);
        l.street("secondary", false, &[(100, 0.0, -300.0), (101, 0.0, 300.0)]);
        for (n, side) in [(0, -1.0), (10, 1.0)] {
            l.on_foot("footway", false, &[(1 + n, side * 60.0, 0.0), (2 + n, side * (9.0 + long), 0.0)]);
            // One flight is mapped upwards, the other downwards.
            let mut flight = [(2 + n, side * (9.0 + long), 0.0), (3 + n, side * 9.0, 0.0)];
            if side > 0.0 {
                flight.reverse();
            }
            l.on_foot("steps", false, &flight);
        }
        l.on_foot("footway", true, &[(3, -9.0, 0.0), (13, 9.0, 0.0)]);
        let city = l.city(&[l.key]);
        assert!(room(&city, 0.0).is_some_and(|r| r > 4.4), "{:?}", room(&city, 0.0));
        // The steps end as high as the deck begins.
        let cell = city.cells().next().expect("loaded");
        for x in [-9.0, 9.0] {
            let tops: Vec<f32> = cell.paths.iter().flat_map(|p| &p.points).filter(|p| (p[0] - x).abs() < 0.01).map(|p| p[2]).collect();
            assert!(tops.len() > 1 && tops.iter().all(|z| (z - tops[0]).abs() < 0.01), "{tops:?} at {x} with steps {long} m long");
        }
        walk(&city, &[[-50.0, 0.0], [50.0, 0.0]], ground(&city, [-50.0, 0.0]) + 0.2);
    }
}

/// Steps rise from end to end. Where they cross a street before they are high enough, nobody could drive there.
#[test]
fn steps_that_cross_a_street_too_low_are_left_out() {
    // Too short to be high enough anywhere, and long enough but still low over the street.
    for (foot, top) in [(-6.0, 14.0), (-26.0, 12.0)] {
        let mut l = Land::empty(45.4339, 12.3379);
        l.street("secondary", false, &[(100, 0.0, -300.0), (101, 0.0, 300.0)]);
        l.on_foot("footway", false, &[(1, -60.0, 0.0), (2, foot, 0.0)]);
        l.on_foot("steps", false, &[(2, foot, 0.0), (3, top, 0.0)]);
        l.on_foot("footway", true, &[(3, top, 0.0), (4, 60.0, 0.0)]);
        l.on_foot("footway", false, &[(4, 60.0, 0.0), (5, 80.0, 0.0)]);
        let city = l.city(&[l.key]);
        let low = room(&city, 0.0);
        assert!(low.is_none_or(|r| r > 3.0), "{low:?} with steps from {foot} to {top}");
    }
}

/// The map often has both on one level. A bridge for cars is crossed above where it still lies low, and below where it is high.
#[test]
fn a_foot_bridge_and_a_bridge_for_cars_on_the_same_level() {
    for (y, over) in [(-85.0, true), (0.0, false)] {
        let mut l = Land::empty(45.4339, 12.3379);
        l.street("residential", false, &[(100, 0.0, -300.0), (101, 0.0, -100.0)]);
        l.street("residential", true, &[(101, 0.0, -100.0), (102, 0.0, 100.0)]);
        l.street("residential", false, &[(102, 0.0, 100.0), (103, 0.0, 300.0)]);
        l.on_foot("footway", false, &[(1, -90.0, y), (2, -70.0, y)]);
        l.on_foot("footway", true, &[(2, -70.0, y), (3, 70.0, y)]);
        l.on_foot("footway", false, &[(3, 70.0, y), (4, 90.0, y)]);
        let city = l.city(&[l.key]);
        let room = room(&city, y as f32).expect("a deck");
        assert!(if over { room > 4.4 } else { room < 1.0 }, "{room} m over the bridge for cars at {y}");
    }
}

/// Two decks side by side, one a little higher: feet stay on theirs where the other is too high to step on to.
#[test]
fn a_deck_beside_ones_own_does_not_stop_anyone() {
    let mut l = Land::empty(45.4339, 12.3379);
    for (n, from, y) in [(0, -60.0, 0.0), (10, -48.0, 1.5)] {
        l.on_foot("footway", false, &[(1 + n, from - 30.0, y), (2 + n, from, y)]);
        l.on_foot("footway", true, &[(2 + n, from, y), (3 + n, 60.0, y)]);
        l.on_foot("footway", false, &[(3 + n, 60.0, y), (4 + n, 90.0, y)]);
    }
    let city = l.city(&[l.key]);
    // Up the lower one, and at a place where the other is higher than a step, to where both lie.
    let line: Vec<_> = (0..200).map(|k| [-70.0 + 0.2 * k as f32, 2.0]).chain((0..7).map(|k| [-30.0, 2.0 - 0.2 * k as f32])).collect();
    let mut z = ground(&city, [-70.0, 2.0]) + 0.2;
    for [x, y] in line {
        let next = city.surface(x, y, z).expect("loaded");
        assert!(next - z < 0.35, "a step of {} m at {x} {y}", next - z);
        z = next;
    }
    let other = city.surface(-30.0, 0.8, z + 0.3).expect("loaded");
    assert!((0.36..0.6).contains(&(other - z)), "the other deck is {} m higher", other - z);
}

#[test]
fn a_foot_bridge_with_no_room_to_rise_is_left_out() {
    let land = over_a_street(7.0, 7.0);
    let city = land.city(&[land.key]);
    let cell = city.cells().next().expect("loaded");
    assert!(cell.paths.iter().all(|p| !p.bridge) && cell.paths.len() == 2, "{:?}", cell.paths);
    assert!(cell.notes.iter().any(|n| n.starts_with("1 foot bridge")), "{:?}", cell.notes);
}

/// Steps square to a deck, as they are most often mapped: with no point where the deck's edge is.
#[test]
fn steps_from_the_side_of_a_deck_can_be_climbed() {
    for (width, flight) in [2.0, 3.0, 4.0].into_iter().flat_map(|w| [7.0, 9.0, 12.0, 20.0].map(|f| (w, f))) {
        let mut l = Land::empty(45.4339, 12.3379);
        l.on_foot("footway", false, &[(1, -12.0, -flight - 30.0), (2, -12.0, -flight)]);
        l.on_foot("steps", false, &[(2, -12.0, -flight), (3, -12.0, 0.0)]);
        l.on_foot("footway", true, &[(3, -12.0, 0.0), (4, 12.0, 0.0)]).width = Some(width);
        l.on_foot("steps", false, &[(4, 12.0, 0.0), (5, 12.0, -flight)]);
        l.on_foot("footway", false, &[(5, 12.0, -flight), (6, 12.0, -flight - 30.0)]);
        let city = l.city(&[l.key]);
        let line = [[-12.0, -flight - 10.0], [-12.0, 0.0], [12.0, 0.0], [12.0, -flight - 10.0]];
        let up = walk(&city, &line, ground(&city, line[0]) + 0.2);
        let top = up.iter().map(|p| p[2]).fold(f32::MIN, f32::max);
        assert!(top > 1.5, "{top} m at the highest, deck {width} m wide, steps {flight} m long");
    }
}

/// On one side there is room for a long ramp, on the other the way on lies on the ground right behind the kerb.
#[test]
fn a_foot_bridge_with_no_room_on_one_side_is_left_out() {
    for (west, east) in [(7.0, 60.0), (60.0, 7.0)] {
        let land = over_a_street(west, east);
        assert_eq!(room(&land.city(&[land.key]), 0.0), None, "{west} m to the one side, {east} m to the other");
    }
}

/// From one end other decks lead round to the other end, where a ramp goes down. All that meet there are at one height.
#[test]
fn decks_in_a_ring_meet_at_one_height() {
    for east in [16.0, 18.0, 20.0, 22.0, 24.0] {
        let mut l = Land::empty(45.4339, 12.3379);
        // It ends inside of the ring.
        l.street("residential", false, &[(100, 0.0, -300.0), (101, 0.0, 1.0)]);
        l.on_foot("footway", true, &[(1, -4.5, 0.0), (2, east, 0.0)]);
        l.on_foot("footway", true, &[(1, -4.5, 0.0), (3, -4.5, 5.0), (4, east, 5.0), (2, east, 0.0)]);
        l.on_foot("footway", true, &[(2, east, 0.0), (5, east + 11.0, 0.0)]);
        l.on_foot("footway", false, &[(5, east + 11.0, 0.0), (6, 90.0, 0.0)]);
        let city = l.city(&[l.key]);
        let over = city.surface(0.0, 0.0, ground(&city, [0.0, 0.0]) + 6.0).expect("loaded") - ground(&city, [0.0, 0.0]);
        assert!(over > 4.4, "{over} m over the street, {east} m away");
        let ends = city.cells().flat_map(|c| &c.paths).flat_map(|r| [(r.nodes[0], r.points[0][2]), (*r.nodes.last().unwrap(), r.points.last().unwrap()[2])]);
        let at: Vec<f32> = ends.filter(|e| e.0 == 2).map(|e| e.1).collect();
        assert_eq!(at.len(), 3, "decks that meet");
        assert!(at.iter().all(|z| (z - at[0]).abs() < 0.05), "{at:?} m high where they meet, {east} m away");
    }
}

#[test]
fn a_foot_street_across_the_low_end_of_a_bridge_for_cars_is_no_kerb_in_its_lanes() {
    let mut l = Land::empty(30.2672, -97.7431);
    l.street("residential", false, &[(1, 0.0, -300.0), (2, 0.0, -100.0)]);
    l.street("residential", true, &[(2, 0.0, -100.0), (3, 0.0, 100.0)]);
    l.street("residential", false, &[(3, 0.0, 100.0), (4, 0.0, 300.0)]);
    let without = whole(&l);
    l.on_foot("footway", false, &[(10, -40.0, -94.5), (11, 40.0, -94.5)]);
    let with = whole(&l);
    let mut looked = 0;
    lanes(&without, |[x, y, z], _| {
        let z = z + ROAD_LIFT;
        looked += 1;
        assert_eq!(without.surface(x, y, z), with.under_wheels(x, y, z), "at {x} {y}");
        assert_eq!(without.surface(x, y, z), with.surface(x, y, z), "at {x} {y} on foot");
    });
    assert!(looked > 1_000, "{looked} places");
}
