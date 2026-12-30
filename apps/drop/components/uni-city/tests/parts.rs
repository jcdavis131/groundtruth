//! Buildings that the map tells in parts: towers on a base, gates, spires. A reply without parts is held by `unchanged.rs`.
use serde_json::{Value, json};
use uni_city::*;

const LAT: f64 = 40.0;
const LON: f64 = -100.0;

fn key() -> CellKey {
    CellKey::at(LAT, LON)
}
fn frame() -> Frame {
    let c = key().centre();
    Frame::new(c[0], c[1])
}
fn ring(x: [f64; 2], y: [f64; 2]) -> Value {
    [[x[0], y[0]], [x[1], y[0]], [x[1], y[1]], [x[0], y[1]], [x[0], y[0]]].iter().map(|p| json!(frame().to_geo(*p))).collect()
}
fn part(x: [f64; 2], y: [f64; 2], from: f64, height: f64) -> Value {
    json!({"rings": [ring(x, y)], "fromM": from, "heightM": height})
}
fn house(x: [f64; 2], y: [f64; 2], height: Option<f64>, parts: Value, cover: bool) -> Value {
    json!({"id": "osm:way:7", "rings": [ring(x, y)], "heightM": height, "heightSource": if height.is_some() { "published" } else { "unknown" }, "parts": parts, "partsCover": cover})
}
fn reply(buildings: &[Value], roads: &[Value]) -> String {
    json!({"data": {"schema": "arxiviq.scene/3", "complete": true, "roads": roads, "buildings": buildings, "source": {"observedAt": "2026-01-01"}}}).to_string()
}
fn read(buildings: &[Value]) -> Cell {
    parse_cell(&mut frame(), key(), reply(buildings, &[]).as_bytes(), None).expect("a cell")
}
fn alone(cell: &Cell) -> City {
    let mut city = City::default();
    city.add(cell.clone());
    city
}
fn noted(cell: &Cell, what: &str) -> bool {
    cell.notes.iter().any(|n| n.contains(what))
}
/// Lowest and highest corner of the walls over this square.
fn walls(mesh: &Mesh, x: [f32; 2], y: [f32; 2]) -> [f32; 2] {
    let over = |v: &&Vertex| v.normal[3] == 3 && v.pos[0] > x[0] && v.pos[0] < x[1] && v.pos[1] > y[0] && v.pos[1] < y[1];
    mesh.vertices.iter().filter(over).fold([f32::MAX, f32::MIN], |m, v| [m[0].min(v.pos[2]), m[1].max(v.pos[2])])
}
fn close(a: [f32; 2], b: [f32; 2]) -> bool {
    (a[0] - b[0]).hypot(a[1] - b[1]) < 0.02
}

/// A base of 40 m by 40 m up to 20 m, and on it a tower of 10 m by 10 m up to 330 m.
fn tower(cover: bool) -> Value {
    house([0.0, 40.0], [0.0, 40.0], Some(330.0), json!([part([0.0, 40.0], [0.0, 40.0], 0.0, 20.0), part([15.0, 25.0], [15.0, 25.0], 20.0, 330.0)]), cover)
}
/// Two legs of 5 m by 10 m, and over the whole length what they carry, from 6 m to 12 m.
fn gate() -> Value {
    let parts = json!([part([0.0, 5.0], [0.0, 10.0], 0.0, 6.0), part([15.0, 20.0], [0.0, 10.0], 0.0, 6.0), part([0.0, 20.0], [0.0, 10.0], 6.0, 12.0)]);
    house([0.0, 20.0], [0.0, 10.0], Some(12.0), parts, true)
}

#[test]
fn a_tower_on_a_base_is_not_a_block() {
    let cell = read(&[tower(true)]);
    let (city, mesh) = (alone(&cell), mesh_cell(&cell, &alone(&cell)));
    // The base ends at 20 m, but for its low wall round the roof, and the tower begins there.
    let [low, high] = walls(&mesh, [-1.0, 5.0], [-1.0, 41.0]);
    assert!(low < 0.0 && (20.0..21.0).contains(&high), "the base: {low} to {high}");
    let [low, high] = walls(&mesh, [14.0, 26.0], [14.0, 26.0]);
    assert!(low == 20.0 && (330.0..331.0).contains(&high), "the tower: {low} to {high}");
    assert_eq!((city.inside_building(3.0, 3.0), city.inside_building(20.0, 20.0)), (Some(20.0), Some(20.0)), "what stands on the ground");
    assert_eq!((cell.buildings.len(), cell.houses(), cell.known_heights), (2, 1, 1));
    assert!(cell.buildings.iter().all(|b| b.id == 7 && b.seed == cell.buildings[0].seed && b.base == cell.buildings[0].base));
    // The base tells the page how high the whole building is, so that both are drawn in one style.
    let told = |x: [f32; 2]| {
        mesh.vertices.iter().filter(|v| v.normal[3] == 3 && v.pos[0] > x[0] && v.pos[0] < x[1]).map(|v| v.spare).collect::<std::collections::BTreeSet<_>>()
    };
    assert_eq!((told([-1.0, 5.0]), told([14.0, 26.0])), ([3300].into(), [0].into()));
    // From the side the camera sees past the tower, and not through it.
    assert_eq!(city.ray([5.0, -10.0, 60.0], [5.0, 60.0, 60.0]), 1.0);
    assert!((city.ray([20.0, -10.0, 60.0], [20.0, 60.0, 60.0]) - 25.0 / 70.0).abs() < 1e-3);
}

#[test]
fn an_outline_that_is_not_covered_stays() {
    let cell = read(&[tower(false)]);
    assert_eq!((cell.buildings.len(), cell.houses(), cell.known_heights), (3, 1, 1));
    assert_eq!([0, 1, 2].map(|k| (cell.buildings[k].from, cell.buildings[k].height)), [(0.0, 330.0), (0.0, 20.0), (20.0, 330.0)]);
    // Two buildings side by side are two, whatever their numbers.
    let two = read(&[tower(false), house([60.0, 80.0], [0.0, 20.0], Some(9.0), Value::Null, false)]);
    assert_eq!((two.buildings.len(), two.houses(), two.buildings[0].id == two.buildings[3].id), (4, 2, true));
    // Each has the roof that belongs to it: here the outline has a courtyard, and its tower has none.
    let mut yard = tower(false);
    yard["heightM"] = json!(12.0);
    yard["rings"] = json!([ring([0.0, 40.0], [0.0, 40.0]), ring([10.0, 30.0], [10.0, 30.0])]);
    yard["parts"] = json!([part([0.0, 8.0], [0.0, 8.0], 12.0, 50.0)]);
    let cell = read(&[yard]);
    let mesh = mesh_cell(&cell, &alone(&cell));
    let roof = |z: f32| triangles(&mesh, move |v| v.normal[3] == 4 && v.normal[2] > 0 && v.pos[2] == z).map(area).sum::<f64>();
    assert!((roof(12.0) - 1200.0).abs() < 1.0 && (roof(50.0) - 64.0).abs() < 0.1, "roofs of {} and {} m²", roof(12.0), roof(50.0));
}

#[test]
fn people_walk_through_a_gate_and_not_through_its_legs() {
    let cell = read(&[gate()]);
    let city = alone(&cell);
    assert_eq!(city.push_out(10.0, 5.0, 0.0, 0.35), [10.0, 5.0], "free under it");
    assert_eq!(city.inside_building(10.0, 5.0), None, "nothing stands here");
    assert!(close(city.push_out(5.1, 5.0, 0.0, 0.35), [5.35, 5.0]), "a leg stops them: {:?}", city.push_out(5.1, 5.0, 0.0, 0.35));
    assert!(city.push_out(2.0, 5.0, 0.0, 0.35)[0] < -0.34 || city.push_out(2.0, 5.0, 0.0, 0.35)[0] > 5.34, "nobody is left inside a leg");
    assert_ne!(city.push_out(5.1, 5.0, -20.0, 0.35), [5.1, 5.0], "what stands on the ground stops also those who are far below it");
    // In the air, at 8 m, it is solid all along, and at 13 m there is nothing.
    let q = city.push_walls(10.0, 5.0, 8.0, 1.0);
    assert!(q[1] < -0.99 || q[1] > 10.99, "{q:?}");
    assert_eq!(city.push_walls(10.0, 5.0, 13.0, 1.0), [10.0, 5.0]);
    // Whoever is 4.4 m up has the lower edge at 6 m before their head, and at 4 m not.
    assert_eq!(city.push_walls(10.0, 5.0, 4.0, 0.35), [10.0, 5.0]);
    assert_ne!(city.push_walls(10.0, 5.0, 4.4, 0.35), [10.0, 5.0]);
    // Seen from below it has an underside, from above a roof, and one looks through beneath it.
    assert!((city.ray([10.0, 5.0, 1.0], [10.0, 5.0, 11.0]) - 0.5).abs() < 1e-3);
    assert!((city.ray([10.0, 5.0, 22.0], [10.0, 5.0, 2.0]) - 0.5).abs() < 1e-3);
    assert_eq!(city.ray([10.0, -20.0, 3.0], [10.0, 30.0, 3.0]), 1.0);
    let mesh = mesh_cell(&cell, &city);
    let under: f64 = triangles(&mesh, |v| v.normal[2] < 0 && v.pos[2] == 6.0).map(|t| -area(t)).sum();
    assert!((under - 200.0).abs() < 0.1, "the underside is {under} m²");
    // Nothing is drawn below its own lower edge.
    let [low, _] = walls(&mesh, [5.5, 14.5], [-1.0, 11.0]);
    assert!(low == f32::MAX, "a wall between the legs from {low}");
    assert_eq!(mesh.vertices.iter().filter(|v| v.normal[3] == 3 && v.pos[2] < 0.0).count(), 16, "only the legs go into the ground");
}
fn triangles<'a>(m: &'a Mesh, f: impl Fn(&Vertex) -> bool + 'a) -> impl Iterator<Item = [Vertex; 3]> + 'a {
    m.indices.as_chunks::<3>().0.iter().map(|t| t.map(|k| m.vertices[k as usize])).filter(move |t| t.iter().all(&f))
}
fn area(t: [Vertex; 3]) -> f64 {
    let p = t.map(|v| [v.pos[0] as f64, v.pos[1] as f64]);
    0.5 * ((p[1][0] - p[0][0]) * (p[2][1] - p[0][1]) - (p[1][1] - p[0][1]) * (p[2][0] - p[0][0]))
}

/// A bridge between two houses is mapped as a building that begins above the ground.
#[test]
fn a_whole_building_may_begin_above_the_ground() {
    let bridge = |height: Option<f64>, from: Value| {
        let mut b = house([0.0, 20.0], [0.0, 10.0], height, Value::Null, false);
        b["fromM"] = from;
        let cell = read(&[b]);
        assert_eq!((cell.buildings.len(), cell.houses()), (1, 1));
        cell
    };
    let edges = |cell: &Cell| (cell.buildings[0].from, cell.buildings[0].height, cell.buildings[0].height_known);
    let cell = bridge(Some(9.0), json!(6));
    assert_eq!(edges(&cell), (6.0, 9.0, true));
    assert_eq!(alone(&cell).push_out(10.0, 5.0, 0.0, 0.35), [10.0, 5.0]);
    // Its height is invented, its lower edge is not.
    assert_eq!(edges(&bridge(None, json!(40))), (40.0, 43.0, false));
    // It cannot begin above its own roof, or nowhere.
    for odd in [json!(9), json!(12), json!(-3), json!(1e30), Value::Null] {
        assert_eq!(edges(&bridge(Some(9.0), odd)), (0.0, 9.0, true));
    }
}

/// A street under a house is as wide as mapped, and with walls on both sides it is not.
#[test]
fn a_street_through_a_gate_keeps_its_width() {
    let street = json!({"id": "osm:way:1", "nodeIds": [1, 2], "coordinates": [frame().to_geo([10.0, -60.0]), frame().to_geo([10.0, 70.0])], "highway": "residential", "oneway": "both", "bridge": false, "level": 0, "widthM": 8.0});
    let narrowest = |b: Value| {
        let cell = parse_cell(&mut frame(), key(), reply(&[b], std::slice::from_ref(&street)).as_bytes(), None).expect("a cell");
        cell.roads.iter().map(|r| r.half_width).fold(f32::MAX, f32::min)
    };
    let mut block = gate();
    block["parts"] = Value::Null;
    assert!(narrowest(block.clone()) < 3.9);
    assert_eq!(narrowest(gate()), 4.0);
    block["fromM"] = json!(6);
    assert_eq!(narrowest(block), 4.0);
}

#[test]
fn parts_that_cannot_be_read_are_left_out() {
    let good = || part([15.0, 25.0], [15.0, 25.0], 20.0, 330.0);
    let base = || part([0.0, 40.0], [0.0, 40.0], 0.0, 20.0);
    let odd = [
        json!(null),
        json!(5),
        json!({"rings": "here"}),
        json!({"rings": []}),
        json!({"rings": [[[1.0, 2.0], [3.0, 4.0]]], "heightM": 5.0}),
        part([1.0, 9.0], [1.0, 9.0], 30.0, 20.0),
        part([1.0, 9.0], [1.0, 9.0], 0.0, 1e9),
        part([1.0, 9.0], [1.0, 9.0], 1e300, 1e301),
        part([1.0, 1.1], [1.0, 1.1], 0.0, 9.0),
        // Hangs in the air, and nobody says up to where.
        json!({"rings": [ring([1.0, 9.0], [1.0, 9.0])], "fromM": 5.0}),
        // Belong to something else, on every side.
        part([300.0, 310.0], [0.0, 10.0], 0.0, 9.0),
        part([-310.0, -300.0], [0.0, 10.0], 0.0, 9.0),
        part([0.0, 10.0], [300.0, 310.0], 0.0, 9.0),
        part([0.0, 10.0], [-310.0, -300.0], 0.0, 9.0),
    ];
    let n = odd.len();
    let mut parts = vec![base()];
    parts.extend(odd.clone());
    parts.push(good());
    // The same once more.
    parts.push(good());
    let cell = read(&[house([0.0, 40.0], [0.0, 40.0], Some(330.0), json!(parts), true)]);
    assert_eq!(cell.buildings.iter().map(|b| (b.from, b.height)).collect::<Vec<_>>(), [(0.0, 20.0), (20.0, 330.0)]);
    assert!(noted(&cell, &format!("{n} building parts were left out")), "{:?}", cell.notes);
    // With no part left the outline is drawn, also when it was to be covered.
    for none in [json!(odd), json!([]), json!(null)] {
        let cell = read(&[house([0.0, 40.0], [0.0, 40.0], Some(330.0), none, true)]);
        assert_eq!(cell.buildings.iter().map(|b| (b.from, b.height)).collect::<Vec<_>>(), [(0.0, 330.0)]);
    }
}

/// The parts of a building carry no id, but a building without one is as unreadable as ever: chance picks its front by it.
#[test]
fn only_parts_may_come_without_an_id() {
    let whole = tower(true);
    assert_eq!(read(&[whole.clone()]).houses(), 1);
    let mut nameless = whole;
    nameless.as_object_mut().unwrap().remove("id");
    for buildings in [vec![nameless.clone()], vec![house([60.0, 80.0], [0.0, 20.0], Some(9.0), json!([]), false), nameless]] {
        assert!(parse_cell(&mut frame(), key(), reply(&buildings, &[]).as_bytes(), None).is_err());
    }
}

#[test]
fn a_part_without_a_height_is_as_high_as_the_building() {
    let bare = json!([{"rings": [ring([0.0, 40.0], [0.0, 40.0])]}]);
    let cell = read(&[house([0.0, 40.0], [0.0, 40.0], Some(33.0), bare.clone(), true)]);
    assert_eq!((cell.buildings[0].height, cell.buildings[0].height_known, cell.known_heights), (33.0, true, 1));
    let cell = read(&[house([0.0, 40.0], [0.0, 40.0], None, bare, true)]);
    assert_eq!((cell.buildings[0].height, cell.buildings[0].height_known, cell.known_heights), (estimate_height(1600.0, None), false, 0));
    // The building says nothing, and all of its parts do.
    let step = |height: f64| read(&[house([0.0, 40.0], [0.0, 40.0], None, json!([part([0.0, 40.0], [0.0, 40.0], 0.0, height)]), true)]);
    assert_eq!((step(0.4).buildings[0].height, step(0.4).known_heights), (0.4, 1), "a low step stays low");
    // One that is a wall for some and none for others is one for all.
    assert_eq!([0.45, 0.6, 0.8].map(|h| step(h).buildings[0].height), [0.75, 0.75, 0.8]);
}

/// Ground told at 129 by 129 places, some 8 m apart.
fn terrain(height: impl Fn(f64, f64) -> f64) -> String {
    let [w, s, e, n] = key().bounds();
    let at = |i: usize| frame().to_local(w + (e - w) * (i % 129) as f64 / 128.0, n - (n - s) * (i / 129) as f64 / 128.0);
    let z: Vec<f64> = (0..129 * 129).map(|i| at(i)).map(|p| height(p[0], p[1])).collect();
    json!({"data": {"schema": "arxiviq.terrain/1", "status": "ready", "grid": {"width": 129, "height": 129, "bbox": [w, s, e, n], "elevationsM": z}}})
        .to_string()
}

/// A terrace that is level with the ground above it is a wall further down, and nobody comes to be inside of it.
#[test]
fn what_is_low_is_a_wall_all_round_or_none_at_all() {
    let top = |height: f64, ground: &dyn Fn(f64, f64) -> f64| {
        let b = house([0.0, 60.0], [0.0, 60.0], Some(30.0), json!([part([0.0, 60.0], [0.0, 60.0], 0.0, height)]), true);
        let cell = parse_cell(&mut frame(), key(), reply(&[b], &[]).as_bytes(), Some(terrain(ground).as_bytes())).expect("a cell");
        cell.buildings[0].base + cell.buildings[0].height
    };
    let near = |a: f32, b: f32| (a - b).abs() < 0.05;
    let level = top(0.3, &|_, _| 0.0);
    assert!(near(level, 0.3), "on level ground a step stays a step: {level}");
    let slight = top(0.35, &|_, y| 0.001 * y);
    assert!(near(slight, 0.35), "and where the ground falls by a hand: {slight}");
    // The feet are up to 0.2 m above the ground, and step over 0.5 m.
    let fall = top(0.3, &|_, y| 0.05 * y);
    assert!((3.7..3.8).contains(&fall), "over ground from 0 to 3 m: {fall}");
    let less = top(0.3, &|_, y| y / 120.0);
    assert!((1.2..1.3).contains(&less), "over ground from 0 to 0.5 m: {less}");
    let high = top(9.0, &|_, y| 0.05 * y);
    assert!(near(high, 9.0), "what is high enough keeps its height: {high}");
    let hollow = top(0.3, &|x, y| if (x - 30.0).hypot(y - 30.0) < 16.0 { -0.5 } else { 0.0 });
    assert!((0.7..0.8).contains(&hollow), "over a hollow in its middle: {hollow}");
    // It goes by its own ground, and not by that of its whole building, which goes on up the hill or down.
    // Heights count from the ground in the middle of the block, which is at 2 m here.
    for (y, ground) in [([-60.0, -40.0], 0.0f64), ([40.0, 60.0], 4.0)] {
        let b =
            house([0.0, 60.0], [-60.0, 60.0], Some(30.0), json!([part([0.0, 60.0], y, 0.0, ground + 0.3), part([0.0, 60.0], [-30.0, 30.0], 0.0, 30.0)]), true);
        let cell = parse_cell(&mut frame(), key(), reply(&[b], &[]).as_bytes(), Some(terrain(|_, y: f64| 0.1 * (y + 20.0).clamp(0.0, 40.0)).as_bytes()))
            .expect("a cell");
        let b = &cell.buildings[0];
        assert!(near(b.base + b.height, ground as f32 - 2.0 + 0.3) && b.stop == Stop::Step, "at {y:?}: {} m, {:?}", b.base + b.height, b.stop);
    }
    // The same for a building that itself begins above the ground.
    let mut shelf = house([0.0, 60.0], [0.0, 60.0], Some(1.0), json!([]), false);
    shelf["fromM"] = json!(0.25);
    let cell = parse_cell(&mut frame(), key(), reply(&[shelf], &[]).as_bytes(), Some(terrain(&|_, y| 0.05 * y).as_bytes())).expect("a cell");
    let raised = cell.buildings[0].base + cell.buildings[0].height;
    assert!((3.7..3.8).contains(&raised), "a shelf over ground from 0 to 3 m: {raised}");
}

#[test]
fn a_head_meets_what_hangs() {
    let city = alone(&read(&[gate(), house([40.0, 60.0], [0.0, 10.0], Some(9.0), Value::Null, false)]));
    let near = |a: Option<f32>, b: f32| a.is_some_and(|a| a <= b && a > b - 0.01);
    // The underside is at 6 m, and one needs 1.9 m.
    assert!(near(city.headroom(10.0, 5.0, 0.0, 0.35), 4.1) && near(city.headroom(10.0, 5.0, 4.0, 0.35), 4.1), "{:?}", city.headroom(10.0, 5.0, 0.0, 0.35));
    assert!(near(city.headroom(10.0, -0.3, 0.0, 0.35), 4.1), "a shoulder counts too");
    assert_eq!(
        [city.headroom(10.0, -0.4, 0.0, 0.35), city.headroom(10.0, 5.0, 4.2, 0.35), city.headroom(50.0, 5.0, 0.0, 0.35)],
        [None; 3],
        "beside it, above it, in a house"
    );
    // From a tunnel nothing is a ceiling that stands on the ground, over one's feet or beside them.
    let low = house([80.0, 100.0], [0.0, 10.0], Some(9.0), json!([part([80.0, 100.0], [0.0, 10.0], 0.3, 1.2)]), true);
    let both = alone(&read(&[gate(), house([40.0, 60.0], [0.0, 10.0], Some(9.0), Value::Null, false), low]));
    assert_eq!([50.0, 39.8, 90.0, 79.8].map(|x| both.headroom(x, 5.0, -5.0, 0.35)), [None; 4], "in a house, beside it, in a low wall, beside it");
    assert!(both.headroom(10.0, 5.0, -5.0, 0.35).is_some());
    // As high as that one is free, and any higher no more.
    let top = city.headroom(10.0, 5.0, 0.0, 0.35).unwrap();
    assert!(city.push_walls(10.0, 5.0, top, 0.35) == [10.0, 5.0] && city.push_walls(10.0, 5.0, top + 0.01, 0.35) != [10.0, 5.0]);
    assert_eq!(
        [city.hanging_top(10.0, 5.0, 50.0), city.hanging_top(10.0, 5.0, 11.9), city.hanging_top(10.0, -1.0, 50.0), city.hanging_top(50.0, 5.0, 50.0)],
        [Some(12.0), None, None, None]
    );
}

/// Heights count from the lowest ground of a building, so what hangs over the valley may lie in the hill at its other end: nobody meets it there.
#[test]
fn what_hangs_and_lies_in_the_hill_stays_there() {
    // Above the lowest ground of the house, that is at its south end, it is 0 to 6 m high under the first part and 12 to 18 m under the others.
    let slope = |_: f64, y: f64| 0.3 * (y + 40.0).clamp(0.0, 100.0);
    let parts = json!([part([0.0, 40.0], [-40.0, -20.0], 9.0, 12.0), part([0.0, 20.0], [0.0, 20.0], 9.0, 12.0), part([20.0, 40.0], [0.0, 20.0], 0.0, 12.0)]);
    let city = alone(
        &parse_cell(&mut frame(), key(), reply(&[house([0.0, 40.0], [-40.0, 20.0], Some(12.0), parts, true)], &[]).as_bytes(), Some(terrain(slope).as_bytes()))
            .expect("a cell"),
    );
    let b = &city.cells().next().expect("a cell").buildings;
    assert_eq!([b[0].stop, b[1].stop, b[2].stop], [Stop::Head, Stop::Step, Stop::Wall]);
    assert!(b[0].height == 12.0 && b[1].height == 12.0 && b[2].height > 18.0, "{} {} {}", b[0].height, b[1].height, b[2].height);
    let meets = |x: f32, y: f32| {
        let z = city.surface(x, y, 100.0).expect("ground");
        [city.push_out(x, y, z, 0.35) != [x, y], city.push_wheels(x, y, z, z, 1.0, &[]) != [x, y]]
    };
    assert_eq!([meets(10.0, 1.0), meets(10.0, 10.0), meets(30.0, 10.0)], [[false; 2], [false; 2], [true; 2]]);
}

/// A part goes by its own ground and not by a knoll in the corner that its outline leaves out.
#[test]
fn what_lies_beside_a_part_does_not_count() {
    let shape = [[0.0, 0.0], [60.0, 0.0], [60.0, 14.0], [14.0, 14.0], [14.0, 60.0], [0.0, 60.0], [0.0, 0.0]];
    let ring: Vec<Value> = shape.iter().map(|p| json!(frame().to_geo(*p))).collect();
    let b = json!({"id": "osm:way:7", "rings": [ring], "heightM": 30.0, "heightSource": "published", "partsCover": true, "parts": [{"rings": [ring], "fromM": 0.0, "heightM": 0.3}]});
    let knoll = |x: f64, y: f64| (6.0 - 0.3 * (x - 42.0).hypot(y - 42.0)).max(0.0);
    let city = alone(&parse_cell(&mut frame(), key(), reply(&[b], &[]).as_bytes(), Some(terrain(knoll).as_bytes())).expect("a cell"));
    let b = &city.cells().next().expect("a cell").buildings[0];
    assert!(city.ground(42.0, 42.0).expect("ground") > 3.0 && b.stop == Stop::Step && (b.height - 0.3).abs() < 0.01, "{:?}, {} m", b.stop, b.height);
}

/// What is lower than a house stops a circle of a car by the height at which the car's wheels carry it there, not by how high its middle is
/// or by what lies under that end.
#[test]
fn a_low_part_is_a_step_or_a_wall_for_all_of_a_car() {
    let block = |ground: &dyn Fn(f64, f64) -> f64, roads: &[Value], more: &[Value]| {
        let buildings: Vec<Value> = [
            house([0.0, 20.0], [0.0, 20.0], Some(12.0), json!([part([0.0, 20.0], [0.0, 20.0], 0.0, 0.4)]), true),
            house([40.0, 60.0], [0.0, 20.0], Some(12.0), json!([part([40.0, 60.0], [0.0, 20.0], 0.0, 0.8)]), true),
            house([80.0, 100.0], [0.0, 20.0], Some(12.0), json!([part([80.0, 100.0], [0.0, 20.0], 1.0, 3.0)]), true),
        ]
        .into_iter()
        .chain(more.iter().cloned())
        .collect();
        alone(&parse_cell(&mut frame(), key(), reply(&buildings, roads).as_bytes(), Some(terrain(ground).as_bytes())).expect("a cell"))
    };
    let level = |_: f64, _: f64| 0.0;
    let city = block(&level, &[], &[house([120.0, 140.0], [0.0, 20.0], Some(0.8), json!([]), false)]);
    // The middle of the car and the height at which it is carried over the place.
    let moved = |x: f32, [z, under]: [f32; 2]| city.push_wheels(x, 0.5, z, under, 1.0, &[]) != [x, 0.5];
    // A step stays one for a car whose middle is below it already.
    assert_eq!([[0.0, 0.0], [-0.3, -0.3], [-2.0, -2.0], [0.0, -2.0]].map(|c| moved(10.0, c)), [false; 4], "a step of 0.4 m");
    assert_eq!([0.0, -0.3, -2.0].map(|z| city.push_out(10.0, 0.5, z, 1.0)), [[10.0, 0.5]; 3], "and for feet");
    // A wall is one for an end that is below its top, however high the middle is, and none for an end over it.
    assert_eq!([[-1.0, -1.0], [0.0, 0.0], [0.6, 0.6], [2.5, 0.0], [2.5, 0.7]].map(|c| moved(50.0, c)), [true; 5], "a wall of 0.8 m");
    assert_eq!([[0.9, 0.9], [2.5, 2.5], [-1.0, 0.9]].map(|c| moved(50.0, c)), [false; 3], "and over it");
    assert_eq!(city.push_out(50.0, 0.5, 0.6, 1.0), [50.0, 0.5], "feet at 0.6 m are on top of it");
    // Whatever hangs lets nobody pass below it unless there is room over the car, wherever its top is.
    assert_eq!([[0.0, 0.0], [2.0, 2.0], [5.0, 2.9]].map(|c| moved(90.0, c)), [true; 3], "from 1 m to 3 m");
    assert_eq!([[3.1, 3.1], [5.0, 5.0], [2.0, 3.1]].map(|c| moved(90.0, c)), [false; 3], "and over it");
    // What has room for a car below it stops the end of one that is not below it: here the middle is over its top already.
    let gate = alone(&read(&[house([0.0, 20.0], [0.0, 20.0], Some(12.0), json!([part([0.0, 20.0], [0.0, 20.0], 2.0, 2.4)]), true)]));
    let gate = |[z, under]: [f32; 2]| gate.push_wheels(10.0, 0.5, z, under, 1.0, &[]) != [10.0, 0.5];
    assert_eq!([[0.0, 0.0], [0.2, 0.2], [2.2, 2.2], [4.0, 2.3], [4.0, 4.0]].map(gate), [false, true, true, true, false], "from 2 m to 2.4 m");
    // A whole house is measured as ever, at the middle.
    let b = city.cells().next().and_then(|c| c.buildings.last()).expect("a house");
    let roof = b.base + b.height;
    assert!(!b.part && roof > 2.0, "{roof}");
    for under in [-9.0, 0.0, 9.0] {
        assert_eq!([-1.0, 0.0, roof - 0.6, roof - 0.4, roof + 1.0].map(|z| moved(130.0, [z, under])), [true, true, true, false, false], "a house of {roof} m");
    }
    // One that begins above the ground is no higher than it says, and goes by the rule for parts, where there are no parts too.
    let mut shelf = house([0.0, 20.0], [0.0, 20.0], Some(2.1), json!([]), false);
    shelf["fromM"] = json!(0.25);
    let other = alone(&read(&[shelf]));
    assert_eq!(other.cells().map(|c| c.buildings.iter().map(|b| (b.part, b.from, b.height)).collect::<Vec<_>>()).collect::<Vec<_>>(), [[(false, 0.25, 2.1)]]);
    assert_eq!(other.push_out(10.0, 0.5, 1.8, 1.0), [10.0, 0.5], "feet at 1.8 m are on top of it");
    assert_ne!(other.push_wheels(10.0, 0.5, 1.8, 1.8, 1.0, &[]), [10.0, 0.5], "the front of a car is not");
    // Water stops a car as it stops feet, with parts about and without.
    for parts in [json!([part([0.0, 20.0], [0.0, 20.0], 0.0, 0.8)]), json!([])] {
        let mut sea: Value = serde_json::from_str(&reply(&[house([0.0, 20.0], [0.0, 20.0], Some(12.0), parts, true)], &[])).expect("a reply");
        sea["data"]["areas"] = json!([{"id": "osm:way:8", "kind": "water", "rings": [ring([60.0, 120.0], [-40.0, 40.0])]}]);
        let city = alone(&parse_cell(&mut frame(), key(), sea.to_string().as_bytes(), None).expect("a cell"));
        let [x, y] = city.push_wheels(62.0, 5.0, 0.0, 0.0, 1.0, &[]);
        assert!((58.5..59.5).contains(&x) && y == 5.0, "back on the shore at {x} {y}");
        assert_eq!(city.push_wheels(62.0, 5.0, 0.0, 0.0, 1.0, &[]), city.push_out(62.0, 5.0, 0.0, 1.0));
    }
    // Over a wall that is lower than a bridge one drives on the bridge, and the end of a car reaches out over its edge.
    let line = |y: f64, at: f64| json!(frame().to_geo([50.0 + at, y]));
    let road = json!({"id": "osm:way:9", "nodeIds": [1, 2, 3, 4], "coordinates": [line(-150.0, 0.0), line(-60.0, 0.0), line(80.0, 0.0), line(170.0, 0.0)],
        "highway": "residential", "oneway": "both", "bridge": true, "tunnel": false, "level": 1});
    let under = house([40.0, 60.0], [30.0, 50.0], Some(12.0), json!([part([40.0, 60.0], [30.0, 50.0], 0.0, 4.0)]), true);
    let city = block(&level, std::slice::from_ref(&road), &[under]);
    let deck = city.under_wheels(50.0, 31.0, 9.0).expect("a bridge");
    assert!((4.1..6.4).contains(&deck), "its deck is at {deck}");
    assert_eq!(city.push_wheels(50.0, 31.0, deck, deck, 1.0, &[]), [50.0, 31.0], "on the bridge");
    assert_ne!(city.push_wheels(50.0, 31.0, 0.0, 0.0, 1.0, &[]), [50.0, 31.0], "under it");
    assert!(city.under_wheels(57.0, 31.0, deck).is_some_and(|z| z < 0.1), "beside it");
    assert_eq!(city.push_wheels(57.0, 31.0, deck, deck, 1.0, &[]), [57.0, 31.0], "out over its edge");
}

/// Whatever the ground does, a low part stops everybody who comes to it or nobody: people, and the circles of a car whose middle stands
/// higher or lower than they do. The part has the outline of its building, or a tower beside it, up or down the hill, shares one with it.
#[test]
fn a_low_part_is_the_same_for_people_and_for_every_circle_of_a_car() {
    let mut state = 20_261_228u64;
    let mut dice = |a: f64, b: f64| {
        state = state.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        a + (b - a) * (state >> 33) as f64 / (1u64 << 31) as f64
    };
    let (mut steps, mut walls, mut other, mut hanging, mut roomy) = (0, 0, 0, 0, 0);
    for case in 0..400 {
        let (a, b) = (dice(2.0, 25.0), dice(2.0, 25.0));
        let (shape, deep, wide, way) = (case % 5, dice(0.1, 3.0), dice(8.0, 30.0), dice(-3.2, 3.2));
        let hill = |x: f64, y: f64| {
            let along = way.cos() * x + way.sin() * y;
            match shape {
                0 => 0.0,
                1 => deep / 6.0 * along.clamp(-80.0, 80.0),
                2 => deep * ((along + 20.0) / wide).clamp(0.0, 1.0),
                3 => -deep * (1.0 - x.hypot(y) / wide).max(0.0),
                _ => deep * (1.0 - x.hypot(y) / wide).max(0.0),
            }
        };
        // How far the outline goes on beyond the part, to the north or to the south: a tower stands at its end.
        let more = [0.0, dice(12.0, 40.0), -dice(12.0, 40.0)][case / 5 % 3];
        let outline = [(-b + more).min(-b), (b + more).max(b)];
        let ground = |y: [f64; 2]| {
            let edge = (0..=40).flat_map(|i| {
                let t = i as f64 / 40.0;
                [hill(-a + 2.0 * a * t, y[0]), hill(-a + 2.0 * a * t, y[1]), hill(-a, y[0] + (y[1] - y[0]) * t), hill(a, y[0] + (y[1] - y[0]) * t)]
            });
            edge.fold([f64::MAX, f64::MIN], |m, z| [m[0].min(z), m[1].max(z)])
        };
        // Some begin a little above the ground. Heights count from the lowest ground of the outline.
        let from = if case % 4 == 3 { dice(0.1, 0.6) } else { 0.0 };
        let top = (ground([-b, b])[case % 2] + dice(-0.3, 1.5) - ground(outline)[0]).max(from + 0.15);
        let mut parts = vec![part([-a, a], [-b, b], from, top)];
        if more != 0.0 {
            let far = if more > 0.0 { [outline[1] - 6.0, outline[1]] } else { [outline[0], outline[0] + 6.0] };
            parts.push(part([-a, a], far, 0.0, 40.0));
        }
        let line = |x: f64| json!(frame().to_geo([x, 0.0]));
        let road = json!({"id": "osm:way:9", "nodeIds": [1, 2], "coordinates": [line(-90.0), line(90.0)], "highway": "residential", "oneway": "both", "bridge": false, "tunnel": false, "level": null});
        let roads = if case % 3 == 0 { vec![road] } else { vec![] };
        let b_ = house([-a, a], outline, Some(40.0), json!(parts), true);
        let city = alone(&parse_cell(&mut frame(), key(), reply(&[b_], &roads).as_bytes(), Some(terrain(hill).as_bytes())).expect("a cell"));
        // Where the ground falls away below what begins above it, somebody may have room there.
        let lowest = (0..900).map(|i| hill(a * ((i % 30) as f64 / 14.5 - 1.0), b * ((i / 30) as f64 / 14.5 - 1.0))).fold(f64::MAX, f64::min);
        let room = if from > 0.0 { ground(outline)[0] + from - lowest } else { 0.0 };
        let it = &city.cells().next().expect("a cell").buildings[0];
        let stop = it.stop;
        assert!((room - 1.9).abs() < 0.2 || (stop == Stop::Head) == (room > 1.9), "case {case}: {stop:?} with {room} m of room");
        // Every 20 cm along its edge and in 900 places inside: nowhere is a step higher above the ground than 0.4 m, or a wall lower than 0.75 m. A step on the ground is nowhere below it.
        let along = |r: &[[f32; 2]], i: usize, t: f32| [0, 1].map(|k| r[i][k] + (r[(i + 1) % r.len()][k] - r[i][k]) * t);
        let edge = (0..it.rings[0].len()).flat_map(|i| (0..250).map(move |k| (i, k as f32 / 250.0))).map(|(i, t)| along(&it.rings[0], i, t));
        let within = (0..900).map(|i| [a * ((i % 30) as f64 / 14.5 - 1.0), b * ((i / 30) as f64 / 14.5 - 1.0)].map(|v| v as f32));
        let over = edge.chain(within).map(|p| it.base + it.height - city.ground(p[0], p[1]).expect("ground"));
        let (least, most) = over.fold((f32::MAX, f32::MIN), |(a, b), z| (a.min(z), b.max(z)));
        if stop == Stop::Step {
            assert!((least > 0.098 || from > 0.0) && most < 0.402, "case {case}: a step {least} to {most} m high")
        } else {
            assert!(least > 0.748, "case {case}: {stop:?} {least} m high")
        }
        if stop == Stop::Head {
            roomy += 1;
            continue;
        }
        let mut stopped = [0; 2];
        for i in 0..100 {
            let (x, y) = (a * ((i % 10) as f64 / 5.0 - 0.9), b * ((i / 10) as f64 / 5.0 - 0.9));
            let (x, y) = (x as f32, y as f32);
            let g = city.ground(x, y).expect("ground");
            let (feet, wheels) = (city.surface(x, y, g + 0.3).expect("a place"), city.under_wheels(x, y, g + 0.3).expect("a place"));
            stopped[(city.push_out(x, y, feet, 0.35) != [x, y]) as usize] += 1;
            for middle in [-2.2, -0.6, 0.0, 0.6, 2.2] {
                stopped[(city.push_wheels(x, y, wheels + middle, wheels, 1.0, &[]) != [x, y]) as usize] += 1;
            }
        }
        assert!(stopped.contains(&0), "case {case}: free and stopped {stopped:?} on ground {shape}, outline {outline:?}, from {from:.2}, top {top:.2}");
        assert_eq!(stopped[1] == 0, stop == Stop::Step, "case {case}: {stop:?} on ground {shape}");
        (steps, walls) = (steps + (stopped[1] == 0) as u32, walls + (stopped[0] == 0) as u32);
        (other, hanging) = (other + (more != 0.0) as u32, hanging + (from > 0.0) as u32);
    }
    let seen = [steps, walls, other, hanging];
    assert!(
        steps > 20 && walls > 200 && other > 200 && hanging > 60 && roomy > 2,
        "steps, walls, beside a tower, above the ground: {seen:?}, and {roomy} with room below"
    );
}

/// Somebody on a pavement stands 0.2 m above the ground.
#[test]
fn what_is_too_low_to_walk_under_is_a_building() {
    let inside = |from: f64| {
        alone(&read(&[house([0.0, 20.0], [0.0, 20.0], Some(12.0), json!([part([0.0, 20.0], [0.0, 20.0], from, 12.0)]), true)])).inside_building(10.0, 10.0)
    };
    assert_eq!([1.0, 2.0, 2.15, 6.0].map(inside), [Some(12.0), Some(12.0), None, None]);
}

/// When the ground is moved to meet a neighbour's, a building moves in one piece.
#[test]
fn a_building_moves_in_one_piece() {
    let step = |a: Value, b: Value| [a, b];
    let ground = |z: f64| {
        let [w, s, e, n] = key().bounds();
        json!({"data": {"schema": "arxiviq.terrain/1", "status": "ready", "grid": {"width": 2, "height": 2, "bbox": [w - 0.001, s - 0.001, e + 0.02, n + 0.001], "elevationsM": [z, z, z, z]}}}).to_string()
    };
    let [_, _, east, _] = key().bounds();
    let edge = frame().to_local(east, key().centre()[0])[0];
    let at = |x: f64| edge - 40.0 + x;
    let parts = step(part([at(33.0), at(38.0)], [0.0, 10.0], 0.0, 6.0), part([at(0.0), at(38.0)], [0.0, 10.0], 6.0, 12.0));
    let b = house([at(0.0), at(38.0)], [0.0, 10.0], Some(12.0), json!(parts), true);
    let mut frame = frame();
    frame.z0 = 100.0;
    let mut city = City::default();
    let beside = CellKey { cx: key().cx + 1, cy: key().cy };
    city.add(parse_cell(&mut frame, beside, reply(&[], &[]).as_bytes(), Some(ground(110.0).as_bytes())).expect("a cell"));
    let cell = parse_cell(&mut frame, key(), reply(&[b], &[]).as_bytes(), Some(ground(100.0).as_bytes())).expect("a cell");
    assert_eq!(cell.buildings[0].base, 0.0);
    city.add(cell);
    let b = &city.cell(key()).expect("a cell").buildings;
    assert!(b[0].base > 0.1 && b[0].base == b[1].base, "{} and {}", b[0].base, b[1].base);
}

/// Beside a block whose ground is higher or lower than its own, a step stays a step and a wall a wall: there the ground is bent by metres
/// within one building, which moves by the least of it.
#[test]
fn what_is_low_stays_what_it_is_beside_another_block() {
    let level = |z: f64| {
        let [w, s, e, n] = key().bounds();
        json!({"data": {"schema": "arxiviq.terrain/1", "status": "ready", "grid": {"width": 2, "height": 2, "bbox": [w - 0.001, s - 0.001, e + 0.02, n + 0.001], "elevationsM": [z, z, z, z]}}}).to_string()
    };
    let edge = frame().to_local(key().bounds()[2], key().centre()[0])[0];
    let (x, y) = ([edge - 44.0, edge - 4.0], [0.0, 20.0]);
    let mut raised = [0; 2];
    for gap in [-6.0, -1.5, 0.0, 1.5, 6.0] {
        for (from, top, stop) in [(0.0, 0.3, Stop::Step), (0.0, 1.0, Stop::Wall), (0.3, 1.2, Stop::Wall), (2.2, 2.6, Stop::Head)] {
            let b = house(x, y, Some(top), json!([part(x, y, from, top)]), true);
            let mut frame = frame();
            frame.z0 = 100.0;
            let mut city = City::default();
            let beside = CellKey { cx: key().cx + 1, cy: key().cy };
            city.add(parse_cell(&mut frame, beside, reply(&[], &[]).as_bytes(), Some(level(100.0 + gap).as_bytes())).expect("a cell"));
            city.add(parse_cell(&mut frame, key(), reply(&[b], &[]).as_bytes(), Some(level(100.0).as_bytes())).expect("a cell"));
            let b = &city.cell(key()).expect("a cell").buildings[0];
            assert_eq!(b.stop, stop);
            let more = b.height - top as f32;
            assert!(more == 0.0 || more > 0.0 && stop != Stop::Step && gap != 0.0, "{stop:?} beside {gap} m: {more} m higher");
            raised[(stop == Stop::Head) as usize] += (more > 0.0) as u32;
            for i in 0..100 {
                let (x, y) = (edge as f32 - 43.0 + (i % 10) as f32 * 4.2, 1.0 + (i / 10) as f32 * 2.0);
                let z = city.ground(x, y).expect("ground");
                let (feet, wheels) = (city.push_out(x, y, z, 0.35), city.push_wheels(x, y, z, z, 0.35, &[]));
                let stopped = [feet, wheels].map(|q| q != [x, y]);
                assert_eq!(
                    stopped,
                    [stop != Stop::Step && (stop != Stop::Head || b.base + b.from < z + 1.9); 2],
                    "{stop:?} from {from} beside {gap} m, at {x} {y} on {z}"
                );
            }
        }
    }
    assert!(raised[0] > 3 && raised[1] > 0, "raised: {raised:?}");
}

/// Nor does it change where a part reaches over into the other block, which may have measured its ground otherwise, whichever of the two is
/// there first.
#[test]
fn a_part_over_the_border_is_one_thing_in_both_blocks() {
    let edge = frame().to_local(key().bounds()[2], key().centre()[0])[0];
    let beside = CellKey { cx: key().cx + 1, cy: key().cy };
    let (x, y) = ([edge - 20.0, edge + 40.0], [0.0, 20.0]);
    let [w, s, e, n] = key().bounds();
    // The ground of the block that the part reaches into rises by `slope` away from the border, that of its own block is level.
    let ground = |z: f64, slope: f64| {
        let [west, east] = [w - 0.001, e + 0.02].map(|lon| z + slope * (edge - frame().to_local(lon, key().centre()[0])[0]));
        json!({"data": {"schema": "arxiviq.terrain/1", "status": "ready", "grid": {"width": 2, "height": 2, "bbox": [w - 0.001, s - 0.001, e + 0.02, n + 0.001], "elevationsM": [west, east, west, east]}}}).to_string()
    };
    let mut raised = [0; 2];
    for (gap, slope) in [(-6.0, 0.0), (-1.5, 0.0), (0.0, 0.0), (1.5, 0.0), (6.0, 0.0), (0.0, 0.2), (-1.5, 0.3), (1.5, -0.2)] {
        for (from, top, stop) in [(0.0, 0.3, Stop::Step), (0.0, 1.0, Stop::Wall), (0.3, 1.2, Stop::Wall), (2.2, 2.6, Stop::Head), (0.0, 3.0, Stop::House)] {
            for first in [key(), beside] {
                let b = house(x, y, Some(top), if stop == Stop::House { json!([]) } else { json!([part(x, y, from, top)]) }, stop != Stop::House);
                let mut frame = frame();
                frame.z0 = 100.0;
                let mut city = City::default();
                for k in [first, if first == key() { beside } else { key() }] {
                    let ground = if k == key() { ground(100.0, slope) } else { ground(100.0 + gap, 0.0) };
                    city.add(parse_cell(&mut frame, k, reply(std::slice::from_ref(&b), &[]).as_bytes(), Some(ground.as_bytes())).expect("a cell"));
                }
                let all: Vec<_> = city.cells().flat_map(|c| &c.buildings).collect();
                assert_eq!((all.len(), all[0].stop), (1, stop), "beside {gap} m, {slope}");
                let b = all[0];
                // A step stays as low as it is, and an ordinary house as high.
                if matches!(stop, Stop::Step | Stop::House) {
                    assert!((b.height - top as f32).abs() < 0.001, "{stop:?} beside {gap} m, {slope}: {} m high", b.height);
                }
                if stop == Stop::House {
                    continue;
                }
                raised[(first == key()) as usize] += (b.height > top as f32 + 0.01) as u32;
                // In ten rows inside of it and close to it on both sides.
                for i in 0..240 {
                    let (x, y) = (x[0] as f32 + 1.0 + (i % 20) as f32 * 3.0, if i < 200 { 1.0 + (i / 20) as f32 * 2.0 } else { [-0.2, 20.2][i / 20 - 10] });
                    let z = city.ground(x, y).expect("ground");
                    let stopped = [city.push_out(x, y, z, 0.35), city.push_wheels(x, y, z, z, 0.35, &[])].map(|q| q != [x, y]);
                    let should = stop != Stop::Step && (stop != Stop::Head || b.base + b.from < z + 1.9);
                    assert_eq!(stopped, [should; 2], "{stop:?} from {from} beside {gap} m, {slope}, first {first:?}, at {x} {y} on {z}");
                }
            }
        }
    }
    assert!(raised[0] > 2 && raised[1] > 2, "raised: {raised:?}");
}

/// The ground is asked everywhere under a large part too: a knoll in the middle of a yard of 300 m does not rise out of it.
#[test]
fn a_large_part_knows_all_of_its_ground() {
    let (x, y) = ([-150.0, 150.0], [-150.0, 150.0]);
    for k in 0..12 {
        let at = [-100.0 + 17.0 * k as f64, 60.0 - 9.0 * k as f64];
        let knoll = |x: f64, y: f64| (1.5 - 0.1 * (x - at[0]).hypot(y - at[1])).max(0.0);
        let b = house(x, y, Some(1.0), json!([part(x, y, 0.0, 1.0)]), true);
        let city = alone(&parse_cell(&mut frame(), key(), reply(&[b], &[]).as_bytes(), Some(terrain(knoll).as_bytes())).expect("a cell"));
        let top = city.cells().next().map(|c| c.buildings[0].base + c.buildings[0].height).expect("a part");
        let highest =
            (0..3600).map(|i| city.ground((at[0] - 15.0 + 0.5 * (i % 60) as f64) as f32, (at[1] - 15.0 + 0.5 * (i / 60) as f64) as f32).expect("ground"));
        let highest = highest.fold(0.0, f32::max);
        assert!(highest > 0.3 && top > highest + 0.748, "knoll {k}: {highest} m high under a top of {top} m");
    }
}

/// A thin wall across a ridge: its corners lie low and hardly a point of the ground's lattice is inside of it. The highest ground is where its edge
/// goes over a column, a row or a diagonal of the lattice.
#[test]
fn a_thin_wall_knows_the_ridges_it_crosses() {
    let waves = |x: f64, y: f64| (x / 11.0).sin() * (y / 13.0).cos() + 0.7 * ((x + y) / 17.0).sin();
    let walls: Vec<Value> = (0..225)
        .map(|k| {
            let (at, turn, long) = ([(k % 15) as f64 * 55.0 - 390.0, (k / 15) as f64 * 55.0 - 390.0], k as f64 * 0.7, 8.0 + (k % 7) as f64 * 2.5);
            let ring = [[-long, -0.15], [long, -0.15], [long, 0.15], [-long, 0.15], [-long, -0.15]]
                .map(|p| json!(frame().to_geo([at[0] + p[0] * turn.cos() - p[1] * turn.sin(), at[1] + p[0] * turn.sin() + p[1] * turn.cos()])));
            let part = json!([{"rings": [ring], "fromM": 0.0, "heightM": 0.5}]);
            json!({"id": format!("osm:way:{}", k + 1), "rings": [ring], "heightM": 0.5, "heightSource": "published", "partsCover": true, "parts": part})
        })
        .collect();
    let city = alone(&parse_cell(&mut frame(), key(), reply(&walls, &[]).as_bytes(), Some(terrain(waves).as_bytes())).expect("a cell"));
    let buildings = &city.cells().next().expect("a cell").buildings;
    assert_eq!(buildings.len(), 225);
    for b in buildings {
        let r = &b.rings[0];
        let edge = (0..r.len()).flat_map(|i| (0..1500).map(move |k| (r[i], r[(i + 1) % r.len()], k as f32 / 1500.0)));
        let ground = edge.map(|(p, q, t)| city.ground(p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t).expect("ground"));
        let over = b.base + b.height - ground.fold(f32::MIN, f32::max);
        assert!(over > 0.749 && over < 0.8, "{}: {over} m over the highest ground at its edge", b.id);
    }
}

/// 60,000 parts in one building: read in steps like everything else, and gone through once.
#[test]
fn very_many_parts_are_read_in_steps() {
    let side = 245;
    let many: Vec<Value> = (0..60_000)
        .map(|k| {
            let (x, y) = ((k % side) as f64 * 0.8, (k / side) as f64 * 0.8);
            part([x, x + 0.7], [y, y + 0.7], (k % 7) as f64, 9.0)
        })
        .collect();
    let text = reply(&[house([0.0, 200.0], [0.0, 200.0], Some(9.0), json!(many), true)], &[]);
    let mut reading = Reading::open(&mut frame(), key(), text.as_bytes(), None).expect("a cell");
    let mut steps = 0;
    let cell = loop {
        steps += 1;
        if let Some(cell) = reading.step() {
            break cell;
        }
    };
    assert_eq!((cell.buildings.len(), cell.houses()), (60_000, 1));
    assert!(steps > 150, "{steps} steps");
}

/// Slabs of four corners that lie over each other, `n` of them, each a little higher than the last so that none is told twice.
fn pile(n: usize, at: [f64; 2]) -> Value {
    (0..n).map(|k| part([at[0], at[0] + 4.0], [at[1], at[1] + 4.0], 0.0, 3.0 + 0.01 * k as f64)).collect()
}
/// A building around such slabs. In squares of 12 m from where one was dropped in they lie in one if `at` is 1 to 7 more than that.
fn piled(n: usize, at: [f64; 2]) -> Value {
    house([at[0] - 1.0, at[0] + 5.0], [at[1] - 1.0, at[1] + 5.0], Some(20.0), pile(n, at), true)
}
fn of_parts(cell: &Cell) -> usize {
    cell.buildings.iter().filter(|b| b.part).count()
}
/// Whoever drives above parts asks each of them many times in a picture, and that costs as much as it has corners. So only so many may lie
/// in one place: a building with more is one block, as if it had none.
#[test]
fn a_building_of_too_many_corners_in_one_place_is_one_block() {
    let (all, block) = (read(&[piled(1000, [1.0, 1.0])]), read(&[piled(1001, [1.0, 1.0])]));
    assert_eq!((all.buildings.len(), of_parts(&all), noted(&all, "one block each")), (1000, 1000, false), "{:?}", all.notes);
    assert_eq!((block.buildings.len(), noted(&block, "1 buildings are one block each")), (1, true), "{:?}", block.notes);
    let b = &block.buildings[0];
    assert_eq!((b.part, b.from, b.height, b.stop), (false, 0.0, 20.0, Stop::House));
    // Its walls are those of the outline.
    assert_eq!((alone(&block).inside_building(0.5, 0.5), alone(&all).inside_building(0.5, 0.5)), (Some(20.0), None));
    // Few parts of many corners are as much, those of a courtyard among them.
    let star = |corners: usize, r: f64| -> Value {
        let mut ring: Vec<Value> = (0..corners)
            .map(|k| {
                let (a, r) = (std::f64::consts::TAU * k as f64 / corners as f64, r + (k % 2) as f64 * 0.4);
                json!(frame().to_geo([6.0 + r * a.cos(), 6.0 + r * a.sin()]))
            })
            .collect();
        ring.push(ring[0].clone());
        json!(ring)
    };
    let stars = |n: usize| {
        let parts: Value = (0..n).map(|k| json!({"rings": [star(140, 4.5), star(60, 3.0)], "fromM": 0.0, "heightM": 3.0 + 0.1 * k as f64})).collect();
        of_parts(&read(&[house([1.0, 11.0], [1.0, 11.0], Some(20.0), parts, true)]))
    };
    assert_eq!((stars(20), stars(21)), (20, 0));
    // Whoever has three counts as four: asking about a part is work of its own.
    let ring = |n: usize| -> Value {
        let corners = [[1.0, 1.0], [5.0, 1.0], [5.0, 4.0], [3.0, 5.0], [1.0, 4.0]];
        corners[..n].iter().chain(&corners[..1]).map(|p| json!(frame().to_geo(*p))).collect()
    };
    let mix = |of: &[(usize, usize)]| {
        let parts = of.iter().flat_map(|&(n, corners)| (0..n).map(move |k| (k, corners)));
        let parts: Value = parts.map(|(k, corners)| json!({"rings": [ring(corners)], "fromM": 0.0, "heightM": 3.0 + 0.01 * k as f64})).collect();
        house([0.0, 6.0], [0.0, 6.0], Some(20.0), parts, true)
    };
    let mixed = |of: &[(usize, usize)]| of_parts(&read(&[mix(of)]));
    assert_eq!((mixed(&[(1000, 3)]), mixed(&[(1001, 3)])), (1000, 0));
    // One corner too many is too many.
    assert_eq!((mixed(&[(999, 4), (1, 3)]), mixed(&[(999, 4), (1, 5)])), (1000, 0));
    assert_eq!(of_parts(&read(&[mix(&[(999, 4), (1, 5)]), piled(7, [7.0, 1.0])])), 7, "and takes nothing from the others");
    // A house that begins above the ground counts too, and stands on it where that is too much, whichever of the two is told first.
    let hung = |n: usize, first: bool| {
        let mut b = house([0.5, 6.5], [0.5, 6.5], Some(9.0), json!([]), false);
        b["fromM"] = json!(4.0);
        let all = if first { [b, piled(n, [1.0, 1.0])] } else { [piled(n, [1.0, 1.0]), b] };
        let cell = read(&all);
        assert_eq!(of_parts(&cell), if n < 1000 { n } else { 0 }, "{n} {first}");
        if first { cell.buildings.first() } else { cell.buildings.last() }.map(|b| (b.part, b.from, b.height, b.stop))
    };
    for first in [false, true] {
        assert_eq!((hung(999, first), hung(1000, first)), (Some((false, 4.0, 9.0, Stop::Head)), Some((false, 0.0, 9.0, Stop::House))), "{first}");
    }
    // So it does if it has the parts itself. One that stands on the ground does not, also where its parts are not all of it.
    let own = |n: usize, from: f64, cover: bool| {
        let mut b = house([0.0, 6.0], [0.0, 6.0], Some(20.0), pile(n, [1.0, 1.0]), cover);
        b["fromM"] = json!(from);
        of_parts(&read(&[b]))
    };
    assert_eq!((own(999, 2.0, false), own(1000, 2.0, false)), (999, 0));
    assert_eq!((own(1000, 0.0, false), own(1001, 0.0, false)), (1000, 0));
}
/// Buildings that are too much only together are each one block, whichever comes first, and one that is too much alone takes nothing from
/// the others. What does not touch the same square keeps its parts, on every side of it.
#[test]
fn many_parts_of_several_buildings_count_together() {
    let parts = |of: &[(usize, [f64; 2])]| {
        let mut houses: Vec<Value> = of.iter().map(|&(n, at)| piled(n, at)).collect();
        let one = of_parts(&read(&houses));
        houses.reverse();
        assert_eq!(of_parts(&read(&houses)), one, "{of:?} the other way round");
        one
    };
    assert_eq!(parts(&[(700, [1.0, 1.0]), (300, [7.0, 1.0])]), 1000);
    assert_eq!(parts(&[(700, [1.0, 1.0]), (301, [7.0, 1.0])]), 0);
    assert_eq!(parts(&[(700, [1.0, 1.0]), (301, [7.0, 1.0]), (7, [100.0, 1.0])]), 7);
    assert_eq!(parts(&[(700, [1.0, 1.0]), (1001, [7.0, 1.0]), (300, [1.0, 7.0])]), 1000, "one is too much alone");
    for beside in [[13.0, 1.0], [-11.0, 1.0], [1.0, 13.0], [1.0, -11.0]] {
        assert_eq!(parts(&[(700, [1.0, 1.0]), (700, beside)]), 1400, "{beside:?}");
    }
    // An outline that cannot be used does not make the building before it count twice.
    assert_eq!(of_parts(&read(&[piled(1000, [1.0, 1.0]), house([50.0, 51.0], [1.0, 2.0], None, json!([]), false)])), 1000);
    // One that lies over the edge between two squares counts in both.
    assert_eq!(parts(&[(700, [1.0, 1.0]), (700, [13.0, 1.0]), (301, [10.0, 7.0])]), 0);
    // Whatever lies further out than the squares go counts in the last, on every side.
    let far = |n: usize, to: [f64; 2]| {
        let (x, y) = if to[0] == 0.0 { ([0.0, 6.0], [-950.0, 950.0]) } else { ([-950.0, 950.0], [0.0, 6.0]) };
        let slabs: Value = (0..n).map(|k| part([to[0] + 1.0, to[0] + 5.0], [to[1] + 1.0, to[1] + 5.0], 0.0, 3.0 + 0.01 * k as f64)).collect();
        house(x, y, Some(20.0), slabs, true)
    };
    for to in [[-940.0, 0.0], [940.0, 0.0], [0.0, -940.0], [0.0, 940.0]] {
        assert_eq!([1000, 1001].map(|n| of_parts(&read(&[far(n, to), piled(1000, [1.0, 1.0])]))), [2000, 1000], "{to:?}");
    }
}
/// The squares begin where one was dropped in, wherever in the block that is, so that they are the same in every block.
#[test]
fn the_squares_begin_where_one_was_dropped_in() {
    let [lat, lon] = key().centre();
    let to = Frame::new(lat, lon).to_geo([17.0, -41.0]);
    let dropped = Frame::new(to[1], to[0]);
    // In squares from there both are in one, in squares from the middle of the block they are not.
    let at = |[x, y]: [f64; 2], n: usize| {
        let ring =
            |r: f64, w: f64| -> Value { [[-r, -r], [w, -r], [w, w], [-r, w], [-r, -r]].iter().map(|p| json!(dropped.to_geo([x + p[0], y + p[1]]))).collect() };
        let parts: Value = (0..n).map(|k| json!({"rings": [ring(0.0, 4.0)], "fromM": 0.0, "heightM": 3.0 + 0.01 * k as f64})).collect();
        json!({"id": "osm:way:7", "rings": [ring(1.0, 5.0)], "heightM": 20.0, "heightSource": "published", "parts": parts, "partsCover": true})
    };
    let parts = |a: [f64; 2], b: [f64; 2]| {
        let text = reply(&[at(a, 700), at(b, 301)], &[]);
        of_parts(&parse_cell(&mut Frame::new(to[1], to[0]), key(), text.as_bytes(), None).expect("a cell"))
    };
    assert_eq!((parts([1.0, 1.0], [7.0, 1.0]), parts([1.0, 1.0], [1.0, 7.0])), (0, 0));
    assert_eq!((parts([1.0, 1.0], [13.0, 1.0]), parts([1.0, 1.0], [1.0, 13.0])), (1001, 1001));
}
/// A building over the border that is too much is a block for the streets of the next block as well: they are as wide in both.
#[test]
fn both_blocks_find_the_same_building_too_much() {
    let edge = frame().to_local(key().bounds()[2], key().centre()[0])[0];
    let beside = CellKey { cx: key().cx + 1, cy: key().cy };
    // Its middle is in the first. It hangs over a street that goes from the one into the other, with its slabs on this side of the border
    // or beyond it.
    let street = json!({"id": "osm:way:1", "nodeIds": [1, 2], "coordinates": [frame().to_geo([edge - 90.0, 5.0]), frame().to_geo([edge + 60.0, 5.0])], "highway": "residential", "oneway": "both", "bridge": false, "level": 0, "widthM": 8.0});
    for (at, more) in [(edge - 20.0, false), (edge + 4.0, false), (edge - 20.0, true)] {
        for n in [100, 1001] {
            let slab = |k: usize| part([at, at + 1.0], [1.0, 2.0], 6.0, 8.0 + 0.01 * k as f64);
            let parts: Value = (0..if more { n - 100 } else { n }).map(slab).chain([part([edge - 40.0, edge + 16.0], [0.0, 10.0], 6.0, 12.0)]).collect();
            let mut all = vec![house([edge - 40.0, edge + 16.0], [0.0, 10.0], Some(12.0), parts, true)];
            if more {
                // The rest belongs to a second building.
                let rest: Value = (901..1001).map(slab).collect();
                all.push(house([at - 1.0, at + 2.0], [0.5, 3.0], Some(30.0), rest, true));
            }
            let read = |key: CellKey| parse_cell(&mut frame(), key, reply(&all, std::slice::from_ref(&street)).as_bytes(), None).expect("a cell");
            let narrowest = |c: &Cell| c.roads.iter().map(|r| r.half_width).fold(f32::MAX, f32::min);
            let (own, next) = (read(key()), read(beside));
            assert_eq!((next.buildings.len(), of_parts(&own) > 0), (0, n == 100), "{at} {more} {n}");
            // Only the block that has the building says so.
            assert_eq!([&own, &next].map(|c| noted(c, "one block each")), [n != 100, false], "{at} {more} {n}");
            assert!(!own.roads.is_empty() && !next.roads.is_empty());
            assert_eq!(narrowest(&own), narrowest(&next), "{at} {more} {n}");
            assert_eq!(narrowest(&next) == 4.0, n == 100, "{at} {more} {n}: {}", narrowest(&next));
        }
    }
}
/// Looking at slabs as large as the block, 6,000 squares each, is work too: it is done in steps, once when they are read and once at the end.
#[test]
fn slabs_as_large_as_the_block_are_counted_in_steps() {
    let wide = |b: usize| {
        let y = 470.0 + 0.01 * b as f64;
        let parts: Value = (0..40).map(|k| part([-479.0, 479.0], [-y, y], 0.0, 3.0 + 0.1 * k as f64)).collect();
        house([-480.0, 480.0], [-480.0, y], Some(30.0), parts, true)
    };
    let steps = |n: usize| {
        let text = reply(&(0..n).map(wide).collect::<Vec<_>>(), &[]);
        let mut reading = Reading::open(&mut frame(), key(), text.as_bytes(), None).expect("a cell");
        let mut steps = 1;
        loop {
            match reading.step() {
                Some(cell) => return (steps, of_parts(&cell)),
                None => steps += 1,
            }
        }
    };
    // 40 times four corners each: 25 buildings are 4,000 in every square.
    let (few, more) = (steps(25), steps(26));
    assert_eq!((few.1, more.1), (1000, 0));
    assert!(few.0 > 50 && more.0 > 30, "{few:?} {more:?}");
}

/// The Scott Monument in Edinburgh as the map tells it: a spire over a platform, and four piers joined to it by arches.
#[test]
fn a_real_monument_stands_on_its_piers() {
    let text = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../tests-data/edinburgh/monument.json")).expect("a saved reply");
    let read = |text: &str| parse_cell(&mut Frame::new(55.9524, -3.1933), CellKey::at(55.9524, -3.1933), text.as_bytes(), None).expect("a cell");
    let cell = read(&text);
    assert_eq!((cell.buildings.len(), cell.houses(), cell.known_heights, noted(&cell, "left out")), (98, 1, 1, false), "{:?}", cell.notes);
    let spire = cell.buildings.iter().max_by(|a, b| a.height.total_cmp(&b.height)).expect("parts");
    assert_eq!((spire.from, spire.height), (15.0, 61.11));
    let n = spire.rings[0].len() as f32;
    let [x, y] = spire.rings[0].iter().fold([0.0f32; 2], |m, p| [m[0] + p[0] / n, m[1] + p[1] / n]);
    let city = alone(&cell);
    // On the platform one looks up at the vault.
    assert!((city.ray([x, y, 9.0], [x, y, 21.0]) - 0.5).abs() < 1e-3, "the vault begins at {}", 9.0 + 12.0 * city.ray([x, y, 9.0], [x, y, 21.0]));
    // Below the arches there is room to walk, on every side of the platform. In the block that the outline gives there is none.
    let block = alone(&read(&text.replace("\"parts\":", "\"others\":")));
    let room = |city: &City| {
        let mut sides = [0; 4];
        for (i, j) in (-60..=60).flat_map(|i| (-60..=60).map(move |j| (i as f32 * 0.2, j as f32 * 0.2))) {
            let at = [x + i, y + j];
            if block.inside_building(at[0], at[1]).is_some()
                && city.push_out(at[0], at[1], 0.0, 0.35) == at
                && city.ray([at[0], at[1], 1.0], [at[0], at[1], 30.0]) < 1.0
            {
                sides[usize::from(i > 0.0) * 2 + usize::from(j > 0.0)] += 1;
            }
        }
        sides
    };
    assert_eq!(room(&block), [0; 4]);
    assert!(room(&city).iter().all(|&n| n > 5), "{:?}", room(&city));
}

/// A car is over a part that does not reach up to it, and stands on its roof, until it has left it or is as far below that roof as below one
/// of a house that stops it. What it ran into, what it only touches, houses, and what hangs over it are never below it.
#[test]
fn what_a_car_is_over_does_not_stop_it_and_a_wall_that_it_ran_into_does() {
    let low = house([0.0, 20.0], [0.0, 20.0], Some(3.0), json!([part([0.0, 20.0], [0.0, 20.0], 0.0, 3.0)]), true);
    let beside = house([20.0, 40.0], [0.0, 20.0], Some(9.0), json!([part([20.0, 40.0], [0.0, 20.0], 0.0, 9.0)]), true);
    let mut city = alone(&read(&[low.clone(), beside]));
    // The middle of a circle of 1 m, how high the wheels carry it, and what it was over.
    let over = |x: f32, under: f32, before: &[u64]| city.over(under, &[[x, 10.0, under, 1.0]], before, true);
    let one = over(10.0, 3.0, &[]);
    assert_eq!((one.len(), over(10.0, 2.99, &[]).len()), (1, 0), "as high as its top, and lower");
    assert_eq!((over(10.0, 0.0, &one), over(-0.9, 0.0, &one)), (one.clone(), one.clone()), "it sinks into it, and its end still reaches over it");
    assert!(over(-0.96, 8.0, &[]).is_empty(), "who only touches it stands beside it");
    assert_eq!((over(-0.99, 0.0, &one), over(-1.01, 0.0, &one)), (one.clone(), vec![]), "it stays over it until it has left it altogether");
    assert_eq!(city.over(8.0, &[[-5.0, 10.0, 8.0, 1.0], [10.0, 10.0, 2.0, 1.0]], &[], true), [0u64; 0], "each end of the car for itself");
    assert_eq!(city.over(0.0, &[[-5.0, 10.0, 0.0, 1.0], [10.0, 10.0, 0.0, 1.0]], &one, true), one, "one end is enough to stay over it");
    // On its roof it stands until its middle is half a metre below that.
    let later = |z: f32| city.over(z, &[[10.0, 10.0, 0.0, 1.0]], &one, false).len();
    assert_eq!((later(2.51), later(2.49)), (1, 0));
    // Its roof is there for whoever is over it, inside its outline, and for nobody else.
    let roof = |x: f32, over: &[u64]| city.roof_of(x, 10.0, over);
    assert_eq!((roof(10.0, &one), roof(-0.5, &one), roof(10.0, &[]), roof(30.0, &one)), (Some(3.0), None, None, None));
    let corners: Value = [[0.0, 0.0], [20.0, 0.0], [0.0, 20.0], [0.0, 0.0]].iter().map(|p| json!(frame().to_geo(*p))).collect();
    let half = json!({"rings": [corners], "fromM": 0.0, "heightM": 3.0});
    let half = alone(&read(&[house([0.0, 20.0], [0.0, 20.0], Some(3.0), json!([half]), true)]));
    let on = half.over(3.0, &[[5.0, 5.0, 3.0, 1.0]], &[], true);
    assert_eq!((on.len(), half.roof_of(5.0, 5.0, &on), half.roof_of(15.0, 15.0, &on)), (1, Some(3.0), None), "a triangle");
    // Down in the low one, against the other: 3 m deep in the one it is not stopped, and by the other it is.
    let push = |x: f32, over: &[u64]| city.push_wheels(x, 10.0, 0.0, 0.0, 1.0, over);
    assert_eq!(push(10.0, &one), [10.0, 10.0]);
    assert!(push(10.0, &[]) != [10.0, 10.0] && push(19.5, &one)[0] < 19.01, "{:?} {:?}", push(10.0, &[]), push(19.5, &one));
    let both = over(19.5, 9.0, &[]);
    assert!(both.len() == 2 && push(19.5, &both) == [19.5, 10.0] && over(19.5, 3.0, &[]) == one, "{both:?}");
    // The numbers rise, also when the second is met first, and none is told twice.
    let met = |a: f32, b: f32| city.over(9.0, &[[a, 10.0, 9.0, 1.0], [b, 10.0, 9.0, 1.0], [a, 10.0, 9.0, 1.0]], &[], true);
    assert!(both[0] < both[1] && met(30.0, 10.0) == both && met(10.0, 30.0) == both, "{:?}", met(30.0, 10.0));
    // Over the second alone, the first is in its way as before.
    let second = &both[1..];
    assert!(push(10.0, second) != [10.0, 10.0] && push(30.0, second) == [30.0, 10.0] && roof(10.0, second).is_none(), "{:?}", push(10.0, second));
    // The first building of the next block has a number of its own.
    let next = CellKey { cx: key().cx + 1, ..key() };
    let far = house([560.0, 580.0], [0.0, 20.0], Some(3.0), json!([part([560.0, 580.0], [0.0, 20.0], 0.0, 3.0)]), true);
    city.add(parse_cell(&mut frame(), next, reply(&[far], &[]).as_bytes(), None).expect("a cell"));
    let there = city.over(3.0, &[[570.0, 10.0, 3.0, 1.0]], &[], false);
    assert!(there.len() == 1 && there != one, "{there:?} {one:?}");
    assert_ne!(city.push_wheels(570.0, 10.0, 0.0, 0.0, 1.0, &one), [570.0, 10.0]);
    assert_eq!((city.roof_of(570.0, 10.0, &there), city.roof_of(570.0, 10.0, &one)), (Some(3.0), None));
    // An ordinary house stops as it always did, and whoever has come down below what hangs there is not over it any more.
    let whole = alone(&read(&[house([0.0, 20.0], [0.0, 20.0], Some(3.0), json!([]), false)]));
    assert!(whole.over(9.0, &[[10.0, 10.0, 9.0, 1.0]], &[], true).is_empty());
    let hung = alone(&read(&[house([0.0, 20.0], [0.0, 20.0], Some(8.0), json!([part([0.0, 20.0], [0.0, 20.0], 6.0, 8.0)]), true)]));
    let above = hung.over(8.0, &[[10.0, 10.0, 8.0, 1.0]], &[], true);
    let below = |z: f32| hung.over(z, &[[10.0, 10.0, z, 1.0]], &above, true).len();
    assert_eq!((above.len(), below(4.2), below(4.0), hung.roof_of(10.0, 10.0, &above)), (1, 1, 0, Some(8.0)));
    // The same for whoever is beside it and touches no more than its wall.
    let beside = |z: f32| hung.over(z, &[[-0.5, 10.0, z, 1.0]], &above, true).len();
    assert_eq!((beside(8.0), beside(4.2), beside(4.0)), (1, 1, 0));
    // Having left it, it is stopped by it as anybody is, also where its walls are looked at for something else that stands close by.
    let row = json!([part([0.0, 2.0], [0.0, 20.0], 0.0, 3.0), part([4.0, 6.0], [0.0, 20.0], 0.0, 3.1), part([8.0, 9.0], [0.0, 20.0], 0.0, 0.3)]);
    let row = alone(&read(&[house([0.0, 9.0], [0.0, 20.0], Some(9.0), row, true)]));
    let touched = |x: f32, r: f32, before: &[u64]| row.over(2.0, &[[x, 10.0, 2.0, r]], before, true);
    let first = row.over(3.0, &[[1.0, 10.0, 3.0, 0.5]], &[], true);
    assert_eq!((first.len(), touched(2.4, 0.5, &first), touched(2.6, 0.5, &first)), (1, first.clone(), vec![]));
    assert!(row.push_wheels(1.9, 10.0, 2.0, 2.0, 0.5, &touched(2.6, 0.5, &first))[0] > 2.49);
    // A step is nothing to be over: nobody is stopped by it.
    assert_eq!((row.over(3.0, &[[8.5, 10.0, 3.0, 0.4]], &[], true), row.push_wheels(8.5, 10.0, 0.0, 0.0, 0.4, &[])), (vec![], [8.5, 10.0]));
    for parts in [[(0.0, 5.0), (5.0, 8.0)], [(5.0, 8.0), (0.0, 5.0)]] {
        let tower = parts.map(|(from, top)| part([0.0, 20.0], [0.0, 20.0], from, top));
        let tower = alone(&read(&[house([0.0, 20.0], [0.0, 20.0], Some(8.0), json!(tower), true)]));
        let both = tower.over(8.0, &[[10.0, 10.0, 8.0, 1.0]], &[], true);
        assert_eq!((both.len(), tower.roof_of(10.0, 10.0, &both)), (2, Some(8.0)), "one on top of the other");
    }
}

fn dice(seed: u32) -> impl FnMut() -> f32 {
    let mut a = seed;
    move || {
        a = a.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        (a >> 8) as f32 / (1 << 24) as f32
    }
}
/// Is there room here for a circle of a car, and is there none nearer to where it began?
fn is_nearest(city: &City, p: [f32; 2], z: [f32; 2], r: f32, over: &[u64]) -> Result<(), String> {
    let push = |p: [f32; 2]| city.push_wheels(p[0], p[1], z[0], z[1], r, over);
    let q = push(p);
    if push(q) != q {
        return Err(format!("{p:?} is put to {q:?}, and from there to {:?}", push(q)));
    }
    let far = (q[0] - p[0]).hypot(q[1] - p[1]);
    for k in 1..(far / 0.1) as i32 {
        let (d, n) = (k as f32 * 0.1, 8 + 8 * k);
        for i in 0..n {
            let (sin, cos) = (i as f32 / n as f32 * std::f32::consts::TAU).sin_cos();
            let s = [p[0] + d * cos, p[1] + d * sin];
            if push(s) == s {
                return Err(format!("{p:?} is put {far} m to {q:?}, but {s:?} is only {d} m from it"));
            }
        }
    }
    Ok(())
}
/// All that a car is over is told, however many there are, and is found again in a long list.
#[test]
fn a_car_over_a_hundred_parts_is_over_each_of_them() {
    let row: Value = (0..100).map(|k| part([2.0 * k as f64, 2.0 * k as f64 + 2.0], [0.0, 2.0], 0.0, 1.0 + 0.01 * k as f64)).collect();
    let city = alone(&read(&[house([0.0, 200.0], [0.0, 2.0], Some(9.0), row, true)]));
    let ends: Vec<[f32; 4]> = (0..100).map(|k| [2.0 * k as f32 + 1.0, 1.0, 3.0, 0.5]).collect();
    let all = city.over(3.0, &ends, &[], true);
    assert!(all.len() == 100 && all.is_sorted_by(|a, b| a < b), "{all:?}");
    for (k, end) in ends.iter().enumerate() {
        assert_eq!(city.over(3.0, &[*end], &[], true), all[k..=k], "{k}");
    }
    // Twenty in one place, of which only the first and the last are higher than the car is carried here: from the one to the other is far.
    let pile: Value = (0..20).map(|k| part([0.0, 9.0], [0.0, 9.0], 0.0, if k % 19 == 0 { 3.0 } else { 1.0 } + 0.01 * k as f64)).collect();
    let city = alone(&read(&[house([0.0, 9.0], [0.0, 9.0], Some(9.0), pile, true)]));
    let all = city.over(4.0, &[[4.0, 4.0, 4.0, 1.0]], &[], true);
    let push = |over: &[u64]| city.push_wheels(4.0, 4.0, 1.5, 1.5, 1.0, over) != [4.0, 4.0];
    assert_eq!((all.len(), push(&all), push(&all[1..]), push(&all[..19]), push(&all[8..])), (20, false, true, true, true));
}
/// Whoever looks for room asks about hundreds of places, and mostly about the same few things around them. None of those may be forgotten
/// on the way, of neither block, nor may what the car is over be in its way.
#[test]
fn a_car_among_many_parts_is_put_to_the_nearest_room() {
    let edge = frame().to_local(key().bounds()[2], key().centre()[0])[0];
    let mut dice = dice(7);
    let mut of = |side: f64| {
        let parts: Value = (0..60)
            .map(|_| {
                let [x, y, w, h, top] = [30.0, 40.0, 5.0, 5.0, 3.0].map(|v| dice() as f64 * v);
                let x = if side < 0.0 { edge - x - w - 0.6 } else { edge + x };
                part([x, x + w + 0.5], [y, y + h + 0.5], 0.0, 1.0 + top)
            })
            .collect();
        house(if side < 0.0 { [edge - 40.0, edge] } else { [edge, edge + 40.0] }, [0.0, 50.0], Some(9.0), parts, true)
    };
    let (west, east) = (of(-1.0), of(1.0));
    let read = |b: &Value, key: CellKey| parse_cell(&mut frame(), key, reply(std::slice::from_ref(b), &[]).as_bytes(), None).expect("a cell");
    let mut city = City::default();
    city.add(read(&west, key()));
    city.add(read(&east, CellKey { cx: key().cx + 1, cy: key().cy }));
    assert_eq!(city.cells().map(of_parts).collect::<Vec<_>>(), [60, 60]);
    let (mut put, mut above) = (0, 0);
    for _ in 0..600 {
        let p = [edge as f32 - 12.0 + 24.0 * dice(), 40.0 * dice()];
        let (z, r) = (4.0 * dice(), 0.3 + 0.8 * dice());
        let over = city.over(z, &[[p[0], p[1], z, r]], &[], false);
        above += !over.is_empty() as u32;
        put += (city.push_wheels(p[0], p[1], z, z, r, &over) != p) as u32;
        is_nearest(&city, p, [z, z], r, &over).unwrap();
    }
    assert!(put > 100 && above > 100, "{put} {above}");
    // Two piles close to the border: what was found in the one block is not asked for in the other. They have 44 walls, and up to 48 are looked at.
    let mut near = |n: usize, side: f64| {
        let parts: Value = (0..n)
            .map(|_| {
                let [x, y, w, h, top] = [7.0, 9.0, 2.0, 2.0, 3.0].map(|v| dice() as f64 * v);
                let x = if side < 0.0 { edge - x - w - 0.6 } else { edge + x };
                part([x, x + w + 0.5], [y, y + h + 0.5], 0.0, 1.0 + top)
            })
            .collect();
        house(if side < 0.0 { [edge - 12.0, edge] } else { [edge, edge + 12.0] }, [0.0, 12.0], Some(9.0), parts, true)
    };
    let (west, east) = (near(8, -1.0), near(3, 1.0));
    let two = |first: usize| {
        let mut city = City::default();
        for k in [first, 1 - first] {
            city.add(read([&west, &east][k], CellKey { cx: key().cx + k as i32, cy: key().cy }));
        }
        city
    };
    let (city, other) = (two(0), two(1));
    assert_eq!(city.cells().map(of_parts).collect::<Vec<_>>(), [8, 3]);
    for k in 0..1200 {
        // Some of them are lower than its wheels, and some it is over.
        let (p, z, r) = ([edge as f32 - 6.0 + 12.0 * dice(), 12.0 * dice()], 3.0 * dice(), 0.3 + 0.8 * dice());
        let city = [&city, &other][k % 2];
        is_nearest(city, p, [z, z], r, &city.over(z, &[[p[0], p[1], z, r]], &[], false)).unwrap();
    }
    // Over parts of both, their numbers rise whichever block came first.
    let over = |city: &City| city.over(9.0, &[[edge as f32, 6.0, 9.0, 12.0]], &[], true);
    assert!(over(&city).len() == 11 && over(&city).is_sorted() && over(&city) == over(&other), "{:?} {:?}", over(&city), over(&other));
}
/// Of the walls around them only the nearest are looked at, and not those that were told first.
#[test]
fn many_small_things_further_off_do_not_hide_the_way_out() {
    let small = (0..15).map(|k| part([2.4 + 0.3 * k as f64, 2.7 + 0.3 * k as f64], [9.0, 9.3], 0.0, 3.0));
    // Straight out of the first of these two one stands in the second, so the way is round the corner.
    let parts: Value = small.chain([part([0.0, 6.0], [0.0, 6.0], 0.0, 3.0), part([6.5, 7.5], [0.0, 8.0], 0.0, 3.0)]).collect();
    let city = alone(&read(&[house([0.0, 10.0], [0.0, 10.0], Some(9.0), parts, true)]));
    let q = city.push_wheels(5.6, 5.0, 0.0, 0.0, 0.9, &[]);
    assert!(close(q, [5.6, 6.9]), "{q:?}");
}
/// The same from deep inside of a quarter without a gap, where all that is near is looked through many times over.
#[test]
fn the_way_out_of_a_quarter_is_found() {
    let houses: Vec<Value> = (0..900)
        .map(|k| {
            let (x, y) = ((k % 30) as f64 * 4.0, (k / 30) as f64 * 4.0);
            let mut b = house([x, x + 4.0], [y, y + 4.0], Some(6.0 + (k % 7) as f64), json!([]), false);
            b["id"] = json!(format!("osm:way:{k}"));
            b
        })
        .collect();
    let city = alone(&read(&houses));
    for p in [[60.0, 60.0], [50.0, 58.0], [71.0, 66.0], [30.0, 90.5]] {
        let q = city.push_wheels(p[0], p[1], 0.0, 0.0, 0.9, &[]);
        assert_eq!(city.push_wheels(q[0], q[1], 0.0, 0.0, 0.9, &[]), q, "{p:?}");
        let (out, far) = ([p[0], p[1], 120.0 - p[0], 120.0 - p[1]].into_iter().fold(f32::MAX, f32::min) + 0.9, (q[0] - p[0]).hypot(q[1] - p[1]));
        assert!(far > out - 0.01 && far < 1.1 * out, "{p:?} is put {far} m to {q:?}, and {out} m are enough");
    }
}
/// When the last that may be looked at goes for the first place with room, that is the answer. How much nearer it could be is not looked for
/// any more, for each place that is asked about costs as much as the one before.
#[test]
fn who_has_nothing_left_when_room_is_found_goes_there() {
    let rows: Vec<Value> = (0..20).map(|k| house([0.0, 100.0], [5.0 * k as f64, 5.0 * k as f64 + 5.0], Some(9.0), json!([]), false)).collect();
    let city = alone(&read(&rows));
    let way = |mut left: u32| (city.way_out(41.0, 52.0, 0.0, 0.35, true, None, &mut left), left);
    let far = |q: [f32; 2]| (q[0] - 41.0).hypot(q[1] - 52.0);
    let all = way(u32::MAX);
    let least = (0..24).rev().fold(1 << 24, |n, k| if way(n - (1 << k)).0 == [41.0, 52.0] { n } else { n - (1 << k) });
    let (some, left) = way(least);
    // On the rings around them that lie within the houses there are 4,000 places and more, and each counts as twenty walls at least.
    assert!(far(some) > 41.0 && least > 80_000, "{least} looks, {} m", far(some));
    assert_eq!((left, way(least - 1).0), (0, [41.0, 52.0]));
    assert!(far(some) > far(all.0) + 0.05 && far(some) < far(all.0) + 3.0, "{} m, and all of the way is {} m", far(some), far(all.0));
}
/// A car that is wedged among as many parts as there may be asks for room in every picture. It once took seconds.
#[test]
fn a_car_in_the_fullest_place_there_may_be_is_not_long_in_finding_room() {
    let slabs = |x: f64, y: f64| {
        (0..1000).map(move |k| {
            let (u, v, top) = (0.1 + 0.07 * (k % 7) as f64, 0.1 + 0.07 * (k / 7 % 7) as f64, 4.3 + 0.01 * (k / 49) as f64);
            let along = |s: f64, u: f64| if s > 0.0 { [u, u + 3.0] } else { [-u - 3.0, -u] };
            part(along(x, u), along(y, v), 0.0, top)
        })
    };
    let parts: Value = [[1.0, 1.0], [-1.0, 1.0], [1.0, -1.0], [-1.0, -1.0]].into_iter().flat_map(|[x, y]| slabs(x, y)).collect();
    let cell = read(&[house([-20.0, 20.0], [-20.0, 20.0], Some(20.0), parts, true)]);
    assert_eq!(of_parts(&cell), 4000);
    let (city, mut dice) = (alone(&cell), dice(3));
    let begun = std::time::Instant::now();
    let mut far = 0.0f32;
    for _ in 0..200 {
        let [x, y] = [3.0 * dice() - 1.5, 3.0 * dice() - 1.5];
        // It is over about half of them.
        let over = city.over(4.4, &[[x, y, 4.4, 0.9]], &[], false);
        let q = city.push_wheels(x, y, 4.4, 4.4, 0.9, &over);
        far = far.max((q[0] - x).hypot(q[1] - y));
    }
    let took = begun.elapsed().as_secs_f32();
    println!("200 times out of the fullest place, {far:.1} m at most: {took:.2} s");
    assert!(took < 2.0, "{took} s");
}

/// 900 small parts in one spot and a hundred round it, as many as there may be: to ask about one place there means to look at all of them.
fn pins() -> Value {
    let mut dice = dice(5);
    let spot = (0..900).map(|k| ([5.8 + 0.06 * (k % 7) as f64, 5.8 + 0.06 * (k / 7 % 7) as f64], 30.0 - 0.012 * (k / 49) as f64));
    let single: Vec<_> = (0..100).map(|k| ([k % 10, k / 10].map(|k| 1.2 * k as f64 + 0.3 + 0.3 * dice() as f64), 4.3 + 0.2 * dice() as f64)).collect();
    spot.chain(single).map(|([x, y], top)| part([x, x + 0.25], [y, y + 0.25], 0.0, top)).collect()
}
/// Whoever goes only a little of the way out is told the same way as others are, on wheels, in the air and coming down, beside houses, parts
/// and water. In the fullest place there may be, and among many ponds, they are told none, for they ask at every step. Whether there is room
/// at all, or some very near, is known everywhere.
#[test]
fn the_way_out_is_looked_for_as_long_as_that_may_take() {
    let mut dice = dice(9);
    let mut some = |n: usize| -> Value {
        (0..n)
            .map(|_| [30.0, 30.0, 6.0, 6.0, 5.0].map(|v| dice() as f64 * v))
            .map(|[x, y, w, h, top]| part([x, x + w + 0.3], [y, y + h + 0.3], 0.0, 1.0 + top))
            .collect()
    };
    let mut text: Value = serde_json::from_str(&reply(&[house([0.0, 40.0], [0.0, 40.0], Some(9.0), some(60), true)], &[])).unwrap();
    text["data"]["areas"] = json!([{"id": "osm:way:8", "kind": "water", "rings": [ring([10.0, 60.0], [-10.0, 14.0])]}]);
    let shore = alone(&parse_cell(&mut frame(), key(), text.to_string().as_bytes(), None).expect("a cell"));
    let (mut put, mut wet, mut other, mut straight, mut near) = ([0; 3], 0, [0; 2], 0, [0; 3]);
    let mut dice = self::dice(10);
    for _ in 0..3000 {
        let ([x, y], z, r) = ([50.0 * dice() - 5.0, 50.0 * dice() - 10.0], 5.0 * dice(), 0.3 + dice());
        let over = shore.over(z, &[[x, y, z, r]], &[], false);
        let (wheels, dry, air) = (shore.push_wheels(x, y, 0.5 * z, z, r, &over), shore.push_out(x, y, z, r), shore.push_walls(x, y, z, r));
        let way = |water: bool, wheels: Option<(f32, &[u64])>, mut left: u32| {
            shore.way_out(x, y, if wheels.is_some() { 0.5 * z } else { z }, r, water, wheels, &mut left)
        };
        assert_eq!((way(true, None, 300_000), way(false, None, 300_000)), (dry, air), "at {x}, {y}, {z} m up, {r} m wide");
        let [soon, none] = [30_000, 0].map(|left| way(true, Some((z, &over)), left));
        // With nothing left it is still told of the way straight out, if there is room.
        assert!(none == wheels || none == [x, y], "at {x}, {y}, {z} m up, {r} m wide: {none:?}, and room is at {wheels:?}");
        straight += u32::from(none != [x, y]);
        // Between the shore and the walls it can be far to where a car has room. Then it is told of some that is not the nearest, or of none.
        let far = (wheels[0] - x).hypot(wheels[1] - y);
        let room = shore.push_wheels(soon[0], soon[1], 0.5 * z, z, r, &over) == soon;
        assert!(soon == wheels || far > 3.0 && (room || soon == [x, y]), "at {x}, {y}, {z} m up, {r} m wide: {soon:?}, and room is at {wheels:?}, {far} m off");
        for (n, is) in other.iter_mut().zip([soon != wheels && room, soon != wheels && !room]) {
            *n += u32::from(is);
        }
        for (n, q) in put.iter_mut().zip([wheels, dry, air]) {
            *n += u32::from(q != [x, y]);
        }
        let room = [shore.has_room(x, y, 0.5 * z, r, true, Some((z, &over))), shore.has_room(x, y, z, r, true, None), shore.has_room(x, y, z, r, false, None)];
        assert_eq!(room, [wheels, dry, air].map(|q| q == [x, y]), "at {x}, {y}, {z} m up, {r} m wide");
        let (most, off) = (1.5 * dice(), (dry[0] - x).hypot(dry[1] - y));
        assert_eq!(shore.room_near(x, y, z, r, most), off < most, "at {x}, {y}, {z} m up, {r} m wide: {most} m, and room is {off} m off");
        near[usize::from(off > 0.0) + usize::from(off > 0.0 && off < most)] += 1;
        wet += u32::from(dry != air);
    }
    assert!(
        put.iter().all(|&n| n > 300) && wet > 300 && other.iter().all(|n| (1..50).contains(n)) && (100..put[0] - 100).contains(&straight),
        "{put:?} {wet} {other:?} {straight}"
    );
    assert!(near.iter().all(|&n| n > 100), "{near:?}");
    let cell = read(&[house([0.0, 12.0], [0.0, 12.0], Some(40.0), pins(), true)]);
    assert_eq!(of_parts(&cell), 1000);
    let city = alone(&cell);
    for r in [0.92, 1.0, 1.2] {
        let p = [6.1, 6.1];
        let far = [city.push_wheels(p[0], p[1], 2.0, 2.0, r, &[]), city.push_out(p[0], p[1], 0.0, r)].map(|q| (q[0] - p[0]).hypot(q[1] - p[1]));
        assert!(far.iter().all(|far| (6.0..7.0).contains(far)), "{far:?}");
        let mut left = [60_000; 2];
        let [car, person] = &mut left;
        assert_eq!([city.way_out(p[0], p[1], 2.0, r, true, Some((2.0, &[])), car), city.way_out(p[0], p[1], 0.0, r, true, None, person)], [p; 2], "{r} m wide");
        assert_eq!(left, [0; 2], "{r} m wide");
        // Above the hundred there is room beside the spot.
        assert_ne!(city.way_out(p[0], p[1], 9.0, r, false, None, &mut 300_000), p);
    }
    // Shores count like walls: between ponds of 0.6 m, one in every metre, nobody can stand.
    let ponds = (0..3600).map(|k| ((k % 60) as f64 - 30.0, (k / 60) as f64 - 30.0)).map(|(x, y)| ring([x, x + 0.6], [y, y + 0.6]));
    text["data"]["buildings"] = json!([]);
    text["data"]["areas"] = ponds.enumerate().map(|(k, ring)| json!({"id": format!("osm:way:{k}"), "kind": "water", "rings": [ring]})).collect();
    let ponds = alone(&parse_cell(&mut frame(), key(), text.to_string().as_bytes(), None).expect("a cell"));
    let far = ponds.push_out(0.1, 0.1, 0.0, 0.4);
    assert!((28.0..34.0).contains(&far[0].hypot(far[1])), "{far:?}");
    assert_eq!(ponds.way_out(0.1, 0.1, 0.0, 0.4, true, None, &mut 300_000), [0.1, 0.1]);
}
