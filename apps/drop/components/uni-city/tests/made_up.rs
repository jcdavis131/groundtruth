//! Small invented replies for everything the saved ones do not contain.
use serde_json::{Value, json};
use uni_city::*;

const LAT: f64 = 40.0;
const LON: f64 = -100.0;

struct Place {
    frame: Frame,
    key: CellKey,
}
impl Place {
    fn new() -> Self {
        let c = CellKey::at(LAT, LON).centre();
        Self { frame: Frame::new(c[0], c[1]), key: CellKey::at(LAT, LON) }
    }
    fn geo(&self, p: [f64; 2]) -> Value {
        json!(self.frame.to_geo(p))
    }
    fn ring(&self, p: &[[f64; 2]]) -> Value {
        p.iter().chain(p.first()).map(|&p| self.geo(p)).collect()
    }
    fn house(&self, id: u32, rings: &[&[[f64; 2]]], height: Option<f64>) -> Value {
        json!({"id": format!("osm:way:{id}"), "rings": rings.iter().map(|r| self.ring(r)).collect::<Vec<_>>(), "heightM": height, "heightSource": if height.is_some() { "published" } else { "unknown" }})
    }
    fn road(&self, id: u32, nodes: &[i64], p: &[[f64; 2]], more: Value) -> Value {
        let mut r = json!({"id": format!("osm:way:{id}"), "nodeIds": nodes, "coordinates": p.iter().map(|&p| self.geo(p)).collect::<Vec<_>>(), "highway": "residential", "oneway": "both", "bridge": false, "level": null, "tunnel": false, "widthM": null, "widthSource": "unknown"});
        for (k, v) in more.as_object().expect("an object") {
            r[k] = v.clone();
        }
        r
    }
    fn parse(&mut self, roads: Vec<Value>, buildings: Vec<Value>, terrain: Option<Value>) -> Cell {
        let scene =
            json!({"data": {"schema": "arxiviq.scene/2", "complete": true, "roads": roads, "buildings": buildings, "source": {"observedAt": "2026-01-01"}}});
        let terrain = terrain.map(|t| t.to_string());
        parse_cell(&mut self.frame, self.key, scene.to_string().as_bytes(), terrain.as_ref().map(|t| t.as_bytes())).expect("a cell")
    }
    /// A grid of n by n samples over the cell and `margin` metres round it.
    fn terrain(&self, key: CellKey, n: usize, margin: f64, z: impl Fn(f64, f64) -> Option<f64>) -> Value {
        let [w, s, e, north] = key.bounds();
        let (a, b) = (self.frame.to_local(w, s), self.frame.to_local(e, north));
        let (a, b) = ([a[0] - margin, a[1] - margin], [b[0] + margin, b[1] + margin]);
        let at = |i: usize, lo: f64, hi: f64| lo + (hi - lo) * i as f64 / (n - 1) as f64;
        let samples: Vec<Option<f64>> = (0..n * n).map(|k| z(at(k % n, a[0], b[0]), at(k / n, b[1], a[1]))).collect();
        let (p, q) = (self.frame.to_geo(a), self.frame.to_geo(b));
        json!({"data": {"schema": "arxiviq.terrain/1", "status": "ready", "grid": {"width": n, "height": n, "bbox": [p[0], p[1], q[0], q[1]], "elevationsM": samples}}})
    }
}
fn square(x: f64, y: f64, s: f64) -> [[f64; 2]; 4] {
    [[x, y], [x + s, y], [x + s, y + s], [x, y + s]]
}
fn alone(cell: Cell) -> (City, CellKey) {
    let (mut city, key) = (City::default(), cell.key);
    city.add(cell);
    (city, key)
}
fn noted(cell: &Cell, what: &str) -> bool {
    cell.notes.iter().any(|n| n.contains(what))
}
fn level_area(m: &Mesh, kind: i8) -> f64 {
    m.indices
        .as_chunks::<3>()
        .0
        .iter()
        .map(|t| [0, 1, 2].map(|k| m.vertices[t[k] as usize]))
        .filter(|v| v[0].normal[3] == kind)
        .map(|v| {
            let p = v.map(|v| [v.pos[0] as f64, v.pos[1] as f64]);
            0.5 * ((p[1][0] - p[0][0]) * (p[2][1] - p[0][1]) - (p[1][1] - p[0][1]) * (p[2][0] - p[0][0]))
        })
        .filter(|a| *a > 0.0)
        .sum()
}

#[test]
fn cells_tile_the_world() {
    for (lat, lon) in [(30.2672, -97.7431), (64.8, -147.7), (21.3, -157.8), (25.76, -80.19), (-33.86, 151.2)] {
        let k = CellKey::at(lat, lon);
        let [w, s, e, n] = k.bounds();
        assert!(w <= lon && lon < e && s <= lat && lat < n);
        assert_eq!(CellKey::at(k.centre()[0], k.centre()[1]), k);
        assert_eq!(CellKey { cx: k.cx + 1, cy: k.cy }.bounds()[0], e, "neighbours share the very same line");
        let f = Frame::new(lat, lon);
        let (a, b) = (f.to_local(w, s), f.to_local(e, n));
        assert!((990.0..1010.0).contains(&(b[1] - a[1])) && (960.0..1040.0).contains(&(b[0] - a[0])), "{a:?} {b:?}");
        let g = f.to_geo(f.to_local(w, s));
        assert!((g[0] - w).abs() < 1e-12 && (g[1] - s).abs() < 1e-12);
    }
    // One degree of latitude and longitude at 40 north, from published WGS84 tables.
    let f = Frame::new(40.0, 0.0);
    assert!((f.to_local(0.0, 41.0)[1] - 111_035.0).abs() < 5.0 && (f.to_local(1.0, 40.0)[0] - 85_394.0).abs() < 5.0);
}

#[test]
fn bad_outlines_are_left_out_and_counted() {
    let mut p = Place::new();
    let bow = [[0.0, 0.0], [20.0, 20.0], [20.0, 0.0], [0.0, 20.0]];
    let good = square(100.0, 0.0, 20.0);
    let yard = square(105.0, 5.0, 8.0);
    let stray = square(300.0, 0.0, 5.0);
    let list = vec![
        p.house(1, &[&bow], None),
        p.house(2, &[&square(50.0, 0.0, 1.0)], None),
        p.house(3, &[&good, &yard, &stray], Some(12.0)),
        p.house(4, &[&good, &yard], Some(12.0)),
        json!({"id": "x", "rings": [], "heightM": null, "heightSource": "unknown"}),
    ];
    let cell = p.parse(vec![], list, None);
    assert_eq!(cell.buildings.len(), 1, "{:?}", cell.notes);
    let b = &cell.buildings[0];
    assert_eq!((b.id, b.rings.len(), b.height, b.height_known), (3, 2, 12.0, true));
    assert!(ring_area(&b.rings[0]) > 0.0 && ring_area(&b.rings[1]) < 0.0);
    assert!(noted(&cell, "3 building outlines") && noted(&cell, "1 courtyards") && noted(&cell, "1 buildings mapped twice"), "{:?}", cell.notes);
    let (city, key) = alone(cell);
    let m = mesh_cell(city.cell(key).expect("cell"), &city);
    assert!((level_area(&m, 4) - (400.0 - 64.0)).abs() < 0.05);
    assert_eq!(city.inside_building(109.0, 9.0), None, "the courtyard is open");
    assert_eq!(city.inside_building(102.0, 2.0), Some(12.0));
    // Walls of the courtyard face its middle.
    for v in m.vertices.iter().filter(|v| v.normal[3] == 3 && v.data[2] == 80) {
        assert!((109.0 - v.pos[0]) * v.normal[0] as f32 + (9.0 - v.pos[1]) * v.normal[1] as f32 > 0.0);
    }
    let q = city.push_out(108.0, 9.0, 0.0, 0.4);
    assert_eq!(q, [108.0, 9.0], "there is room in the courtyard");
}

#[test]
fn unknown_heights_follow_size_and_neighbours() {
    let mut p = Place::new();
    let tall: Vec<Value> = (0..6).map(|k| p.house(k + 1, &[&square(k as f64 * 40.0 - 200.0, 0.0, 30.0)], Some(80.0))).collect();
    let mut list = tall.clone();
    list.push(p.house(50, &[&square(0.0, 60.0, 10.0)], None));
    list.push(p.house(51, &[&square(40.0, 60.0, 40.0)], None));
    let cell = p.parse(vec![], list, None);
    let h = |id| cell.buildings.iter().find(|b| b.id == id).map(|b| (b.height, b.height_known)).expect("building");
    assert!(h(50).0 < h(51).0 && !h(50).1 && !h(51).1);
    assert_eq!(cell.known_heights, 6);
    assert!((h(51).0 - estimate_height(1600.0, Some(80.0))).abs() < 0.05);
    let bare = p.parse(vec![], vec![p.house(50, &[&square(0.0, 60.0, 10.0)], None)], None);
    assert!(noted(&bare, "No mapped building heights"));
    assert!((bare.buildings[0].height - estimate_height(100.0, None)).abs() < 0.05);
}

#[test]
fn missing_ground_is_filled_level_with_its_surroundings() {
    let mut p = Place::new();
    let hill = |x: f64, y: f64| 500.0 + x * 0.05 + y * 0.02;
    let t = p.terrain(p.key, 65, 50.0, |x, y| (x.hypot(y) > 90.0).then(|| hill(x, y)));
    let cell = p.parse(vec![], vec![], Some(t));
    assert!(noted(&cell, "missing ground heights"));
    let (city, _) = alone(cell);
    let z0 = p.frame.z0 as f64;
    for (x, y) in [(0.0, 0.0), (30.0, -40.0), (-60.0, 10.0)] {
        let z = city.ground(x as f32, y as f32).expect("ground") as f64 + z0;
        assert!((z - hill(x, y)).abs() < 1.5, "{z} at {x},{y}, hill {}", hill(x, y));
    }
    // North is the first row of the reply.
    assert!(city.ground(0.0, 400.0) > city.ground(0.0, -400.0));
    let mut broken = p.terrain(p.key, 8, 0.0, |_, _| Some(1.0));
    broken["data"]["grid"]["width"] = json!(9);
    let scene = br#"{"data":{"schema":"arxiviq.scene/2"}}"#;
    assert!(parse_cell(&mut p.frame, p.key, scene, Some(broken.to_string().as_bytes())).is_err());
    assert!(parse_cell(&mut p.frame, p.key, b"<html>", None).is_err());
}

#[test]
fn no_terrain_means_flat_ground_at_zero() {
    let mut p = Place::new();
    let gone = json!({"data": {"schema": "arxiviq.terrain/1", "status": "unavailable", "grid": null}});
    let cell = p.parse(vec![p.road(1, &[1, 2], &[[-50.0, 0.0], [50.0, 0.0]], json!({}))], vec![], Some(gone));
    assert!(cell.grid.is_none() && noted(&cell, "unavailable"));
    let [_, _, e, _] = cell.area.bounds;
    let (city, key) = alone(cell);
    assert_eq!((city.ground(3.0, 3.0), city.ground(e + 1.0, 0.0)), (Some(0.0), None));
    let m = mesh_cell(city.cell(key).expect("cell"), &city);
    assert!((level_area(&m, 1) - 720.0).abs() < 0.5, "{}", level_area(&m, 1));
}

#[test]
fn a_new_cell_meets_a_neighbour_surveyed_on_another_grid() {
    let mut p = Place::new();
    let east = CellKey { cx: p.key.cx + 1, cy: p.key.cy };
    let bumps = |x: f64, y: f64| 200.0 + 6.0 * (x * 0.013).sin() + 5.0 * (y * 0.017).cos();
    let first = p.terrain(p.key, 129, 57.0, |x, y| Some(bumps(x, y)));
    let other = p.terrain(east, 101, 31.0, |x, y| Some(bumps(x, y) + 0.8));
    let [_, s, e, n] = Area::new(&p.frame, p.key).bounds;
    let road = p.road(1, &[1, 2], &[[e as f64 - 80.0, 20.0], [e as f64 + 80.0, 60.0]], json!({}));
    let deck = p.road(2, &[3, 4], &[[e as f64 - 300.0, 120.0], [e as f64 + 300.0, 120.0]], json!({"bridge": true, "level": 2, "highway": "primary"}));
    let mut city = City::default();
    let a = p.parse(vec![road.clone(), deck.clone()], vec![], Some(first));
    city.add(a);
    let home = p.key;
    p.key = east;
    let b = p.parse(vec![road, deck], vec![], Some(other));
    let before = b.ground(e + 300.0, 0.0);
    city.add(b);
    let (a, b) = (city.cell(home).expect("cell"), city.cell(east).expect("cell"));
    assert_eq!(a.area.bounds[2], b.area.bounds[0]);
    let mut worst = 0.0f32;
    for k in 0..=2000 {
        let y = s + (n - s) * k as f32 / 2000.0;
        worst = worst.max((a.ground(e, y) - b.ground(e, y)).abs());
    }
    assert!(worst < 1e-3, "a step of {worst} m between cells");
    assert!((b.ground(e + 300.0, 0.0) - before).abs() < 1e-4, "only the border strip is bent");
    for level in [0, 2] {
        let end = |c: &Cell| {
            c.roads
                .iter()
                .filter(|r| r.level == level)
                .flat_map(|r| r.points.iter().copied())
                .min_by(|p, q| (p[0] - e).abs().total_cmp(&(q[0] - e).abs()))
                .expect("a point")
        };
        let (p, q) = (end(a), end(b));
        assert!((p[0] - q[0]).abs() < 1e-3 && (p[2] - q[2]).abs() < 0.01, "{p:?} {q:?}");
        let ids = |c: &Cell| c.roads.iter().filter(|r| r.level == level).flat_map(|r| [r.nodes[0], r.nodes[r.nodes.len() - 1]]).collect::<Vec<_>>();
        assert!(ids(a).iter().any(|n| ids(b).contains(n)), "both cells name the border point alike");
    }
    // The skirt reaches below the neighbour's ground.
    let m = mesh_cell(b, &city);
    let low = m.vertices.iter().filter(|v| v.normal[3] == 0 && v.pos[0] == e).map(|v| v.pos[2]).fold(f32::MAX, f32::min);
    assert!(low < (0..=100).map(|k| a.ground(e, s + (n - s) * k as f32 / 100.0)).fold(f32::MAX, f32::min) - 2.0);
}

#[test]
fn widths_tunnels_and_directions() {
    let mut p = Place::new();
    let roads = vec![
        p.road(1, &[1, 2], &[[-300.0, 0.0], [-200.0, 0.0]], json!({"widthM": 9.0, "widthSource": "osm-width", "oneway": "reverse"})),
        p.road(2, &[3, 4], &[[0.0, 0.0], [100.0, 0.0]], json!({"tunnel": true, "level": -1})),
        p.road(3, &[5, 6], &[[0.0, 50.0], [100.0, 50.0]], json!({"highway": "primary"})),
        p.road(4, &[7, 8], &[[0.0, 200.0], [100.0, 200.0]], json!({"highway": "primary"})),
        p.road(5, &[9], &[[0.0, 200.0]], json!({})),
    ];
    // 3.5 m from the middle of road 3; road 4 runs straight through a building.
    let houses = vec![p.house(1, &[&square(40.0, 53.5, 10.0)], Some(9.0)), p.house(2, &[&square(40.0, 195.0, 10.0)], Some(9.0))];
    let cell = p.parse(roads, houses, None);
    assert_eq!(cell.roads.len(), 4);
    let r = &cell.roads;
    let find = |y: f32, x: f32| r.iter().find(|r| (r.points[0][1] - y).abs() < 0.1 && r.points.iter().any(|p| (p[0] - x).abs() < 0.1)).expect("road");
    let known = find(0.0, -300.0);
    assert!(known.width_known && (known.half_width - 4.5).abs() < 1e-6 && known.oneway == 1);
    assert!(known.points[0][0] > known.points[1][0], "points run with the traffic");
    assert!((find(50.0, 0.0).half_width - 3.4).abs() < 0.02 && !find(50.0, 0.0).width_known);
    assert!((find(200.0, 0.0).half_width - 2.4).abs() < 1e-6);
    assert!(
        noted(&cell, "2 street stretches were narrowed")
            && noted(&cell, "1 street stretches run closer")
            && noted(&cell, "1 tunnel")
            && noted(&cell, "1 streets were left out"),
        "{:?}",
        cell.notes
    );
    let (city, key) = alone(cell);
    let hit = city.nearest_road(50.0, 1.0, 30.0);
    assert!(hit.is_none(), "a tunnel is not a street to stand on: {hit:?}");
    let hit = city.nearest_road(-250.0, 3.0, 30.0).expect("road");
    assert!((hit.distance - 3.0).abs() < 1e-3 && (hit.heading + std::f32::consts::FRAC_PI_2).abs() < 1e-3 && hit.cell == key);
    let m = mesh_cell(city.cell(key).expect("cell"), &city);
    assert!((level_area(&m, 1) - (900.0 + 680.0 + 480.0)).abs() < 3.0, "{}", level_area(&m, 1));
}

#[test]
fn a_crossing_is_covered_once() {
    let mut p = Place::new();
    let roads = vec![
        p.road(1, &[1, 9, 2], &[[-60.0, 0.0], [0.0, 0.0], [60.0, 0.0]], json!({})),
        p.road(2, &[3, 9, 4], &[[0.0, -60.0], [0.0, 0.0], [0.0, 60.0]], json!({})),
    ];
    let cell = p.parse(roads, vec![], None);
    assert_eq!(cell.roads.len(), 4, "split at the crossing");
    assert_eq!(cell.roads.iter().filter(|r| r.nodes.contains(&9)).count(), 4);
    let (city, key) = alone(cell);
    let m = mesh_cell(city.cell(key).expect("cell"), &city);
    // Two streets of 120 by 7.2 m less the shared square, plus four corners of radius 3.5, each curve drawn as five chords.
    let corners = 4.0 * 3.5 * 3.5 * (1.0 - 2.5 * 18f64.to_radians().sin());
    let want = 2.0 * 120.0 * 7.2 - 7.2 * 7.2 + corners;
    assert!((level_area(&m, 1) - want).abs() < 0.02, "{} not {want}", level_area(&m, 1));
    // Pavements stop at the kerb line: eight strips, less the crossing, less the corners taken by the curve.
    let paved = 8.0 * 2.2 * (60.0 - 3.6) - 4.0 * 2.2 * 2.2 - corners;
    assert!((level_area(&m, 2) - paved).abs() < 0.05, "{} not {paved}", level_area(&m, 2));
    for v in m.vertices.iter().filter(|v| v.normal[3] == 1) {
        let far = (v.pos[0].abs().max(v.pos[1].abs()) - 3.6).max(0.0).min(60.0 - v.pos[0].abs().max(v.pos[1].abs()));
        if v.pos[0].abs().min(v.pos[1].abs()) < 3.61 && far > 4.0 {
            assert!((v.data[3] as f32 / 10.0 - far).abs() < 0.15, "{:?} says {}", v.pos, v.data[3]);
        }
    }
    let kerbs = m.vertices.iter().filter(|v| v.normal[3] == 2 && v.normal[2] == 0).count();
    assert!(kerbs > 0);
}

#[test]
fn bridges_climb_gently_and_rejoin_the_street() {
    let mut p = Place::new();
    let roads = vec![
        p.road(1, &[1, 2], &[[-300.0, 0.0], [-200.0, 0.0]], json!({})),
        p.road(2, &[2, 3], &[[-200.0, 0.0], [200.0, 0.0]], json!({"bridge": true, "level": 1})),
        p.road(3, &[3, 4], &[[200.0, 0.0], [300.0, 0.0]], json!({})),
        p.road(4, &[5, 6], &[[0.0, -100.0], [0.0, 100.0]], json!({"highway": "secondary"})),
        p.road(5, &[7, 8], &[[-100.0, 300.0], [100.0, 300.0]], json!({"bridge": true, "level": null})),
    ];
    let ditch = |x: f64, _: f64| Some(if x.abs() < 40.0 { 95.0 } else { 100.0 });
    let t = p.terrain(p.key, 257, 40.0, ditch);
    let cell = p.parse(roads, vec![], Some(t));
    let deck = cell.roads.iter().find(|r| r.bridge && r.level == 1).expect("bridge");
    let (first, last) = (deck.points[0], deck.points[deck.points.len() - 1]);
    assert!(first[2].abs() < 0.02 + (cell.ground(first[0], 0.0)).abs() && (last[2] - cell.ground(last[0], 0.0)).abs() < 0.02);
    for w in deck.points.windows(2) {
        assert!((w[1][2] - w[0][2]).abs() <= 0.075 * (w[1][0] - w[0][0]) + 1e-3, "{w:?}");
    }
    let middle = deck.points.iter().find(|p| p[0].abs() < 5.0).expect("middle")[2];
    assert!((middle - (100.0 + 5.0 - p.frame.z0)).abs() < 0.2, "{middle}");
    let flat = cell.roads.iter().find(|r| r.bridge && r.level == 0).expect("flat bridge");
    for q in &flat.points {
        assert!((q[2] - cell.ground(q[0], q[1])).abs() < 1e-3, "without a level it follows the ground");
    }
    let (city, key) = alone(cell);
    // The street below keeps its own surface under the deck.
    let m = mesh_cell(city.cell(key).expect("cell"), &city);
    let below = m.vertices.iter().filter(|v| v.normal[3] == 1 && v.pos[0].abs() < 5.1 && v.pos[1].abs() < 5.0 && v.pos[2] < middle - 5.0).count();
    assert!(below > 0, "no street under the bridge");
    assert!((level_area(&m, 1) - (200.0 * 7.2 + 400.0 * 7.2 + 200.0 * 10.0 + 200.0 * 7.2)).abs() < 5.0, "{}", level_area(&m, 1));
    let g = city.ground(0.0, 0.0).expect("ground");
    assert!((city.surface(0.0, 0.0, middle).expect("deck") - middle - ROAD_LIFT).abs() < 0.05);
    assert!((city.surface(0.0, 0.0, g).expect("street") - g - ROAD_LIFT).abs() < 1e-3);
}

#[test]
fn corners_gaps_and_roofs() {
    let mut p = Place::new();
    // An L-shaped pocket, and two buildings sharing a wall.
    let list = vec![
        p.house(1, &[&[[0.0, 0.0], [30.0, 0.0], [30.0, 10.0], [10.0, 10.0], [10.0, 30.0], [0.0, 30.0]]], Some(8.0)),
        p.house(2, &[&square(100.0, 0.0, 20.0)], Some(8.0)),
        p.house(3, &[&square(120.0, 0.0, 20.0)], Some(20.0)),
        p.house(4, &[&square(140.6, 0.0, 20.0)], Some(20.0)),
    ];
    let (city, _) = alone(p.parse(vec![], list, None));
    let close = |a: [f32; 2], b: [f32; 2]| (a[0] - b[0]).hypot(a[1] - b[1]) < 0.01;
    assert!(close(city.push_out(10.1, 10.1, 0.0, 0.5), [10.5, 10.5]), "rests in the corner");
    assert!(close(city.push_out(20.0, 10.2, 0.0, 0.5), [20.0, 10.5]));
    assert!(close(city.push_out(20.0, 9.0, 0.0, 0.5), [20.0, 10.5]), "from inside, out of the nearest side");
    let d = 0.5 * std::f32::consts::FRAC_1_SQRT_2;
    assert!(close(city.push_out(30.1, 10.1, 0.0, 0.5), [30.0 + d, 10.0 + d]), "round an outer corner");
    let q = city.push_out(119.5, 10.0, 0.0, 0.5);
    assert!(q[1] < -0.49 || q[1] > 20.49, "never through the shared wall: {q:?}");
    let q = city.push_out(140.3, 10.0, 0.0, 0.5);
    assert!(q[1] < 0.0 || q[1] > 20.0, "a 0.6 m gap has no room for a 1 m circle: {q:?}");
    assert_eq!(city.push_out(110.0, 10.0, 8.0, 0.5), [110.0, 10.0], "free on the roof");
    let q = city.push_out(119.8, 10.0, 8.0, 0.5);
    assert!(close(q, [119.5, 10.0]), "but the taller neighbour still stands in the way: {q:?}");
    assert_eq!(city.push_out(f32::NAN, 0.0, 0.0, 0.5)[1], 0.0);
    let f = city.ray([110.0, 10.0, 20.0], [110.0, 10.0, 0.0]);
    assert!((f - 0.6).abs() < 1e-3, "a roof stops the camera: {f}");
    assert!((city.ray([110.0, -10.0, 2.0], [110.0, 10.0, 2.0]) - 0.5).abs() < 1e-3);
    assert_eq!(city.ray([110.0, -10.0, 9.0], [110.0, 10.0, 9.0]), 1.0);
}

#[test]
fn cells_come_and_go() {
    let mut p = Place::new();
    let house = p.house(1, &[&square(0.0, 0.0, 10.0)], Some(8.0));
    let cell = p.parse(vec![], vec![house], None);
    let mut city = City::default();
    city.add(cell.clone());
    city.add(cell);
    assert_eq!(city.cells().count(), 1, "adding again replaces");
    assert!(city.inside_building(5.0, 5.0).is_some());
    city.remove(p.key);
    assert!(city.inside_building(5.0, 5.0).is_none() && city.ground(5.0, 5.0).is_none() && city.cell(p.key).is_none());
    assert_eq!(city.push_out(5.0, 5.0, 0.0, 0.3), [5.0, 5.0]);
}
