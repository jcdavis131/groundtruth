//! Roofs on posts, `kind: "roof"`: one walks and drives through below them.
use serde_json::{Value, json};
use uni_city::*;

fn key() -> CellKey {
    CellKey::at(40.0, -100.0)
}
fn frame() -> Frame {
    let c = key().centre();
    Frame::new(c[0], c[1])
}
fn points(corners: &[[f64; 2]]) -> Value {
    corners.iter().chain(corners.first()).map(|p| json!(frame().to_geo(*p))).collect()
}
fn square(x: [f64; 2], y: [f64; 2]) -> Value {
    points(&[[x[0], y[0]], [x[1], y[0]], [x[1], y[1]], [x[0], y[1]]])
}
fn roof(id: u64, ring: Value, height: Option<f64>) -> Value {
    json!({"id": format!("osm:way:{id}"), "rings": [ring], "kind": "roof", "heightM": height, "heightSource": if height.is_some() { "published" } else { "unknown" }})
}
fn house(id: u64, ring: Value) -> Value {
    json!({"id": format!("osm:way:{id}"), "rings": [ring], "heightM": 12.0, "heightSource": "published"})
}
/// A street from west to east, 7 m wide, with pavements.
fn street(y: f64) -> Value {
    json!({"id": "osm:way:900", "coordinates": [frame().to_geo([-200.0, y]), frame().to_geo([200.0, y])], "nodeIds": [1, 2], "highway": "residential", "oneway": "no", "bridge": false, "level": 0, "widthM": 7.0})
}
fn read(buildings: &[Value], more: Value, terrain: Option<&str>) -> Cell {
    let mut data = json!({"schema": "arxiviq.scene/3", "complete": true, "roads": [], "buildings": buildings, "source": {"observedAt": "2026-01-01"}});
    more.as_object().expect("fields").iter().for_each(|(k, v)| data[k] = v.clone());
    parse_cell(&mut frame(), key(), json!({"data": data}).to_string().as_bytes(), terrain.map(str::as_bytes)).expect("a cell")
}
fn alone(cell: &Cell) -> City {
    let mut city = City::default();
    city.add(cell.clone());
    city
}
/// Ground that rises by `rise` metres on each metre to the east.
fn slope(rise: f64) -> String {
    let [w, s, e, n] = key().bounds();
    let long = frame().to_local(e + 0.002, s)[0] - frame().to_local(w - 0.002, s)[0];
    let z: Vec<f64> = (0..65 * 65).map(|k| 100.0 + rise * long * (k % 65) as f64 / 64.0).collect();
    json!({"data": {"schema": "arxiviq.terrain/1", "status": "ready", "grid": {"width": 65, "height": 65, "bbox": [w - 0.002, s - 0.002, e + 0.002, n + 0.002], "elevationsM": z}}}).to_string()
}
fn of(cell: &Cell, id: u64) -> &Building {
    cell.buildings.iter().find(|b| b.id == id).expect("the building")
}

#[test]
fn a_roof_on_posts_is_open_below() {
    let at = |k: f64| square([k * 30.0, k * 30.0 + 20.0], [0.0, 10.0]);
    let mut edge = roof(5, at(4.0), None);
    edge["fromM"] = json!(6.0);
    let mut parts = roof(6, at(5.0), Some(8.0));
    parts["parts"] = json!([{"rings": [at(5.0)], "fromM": 0.0, "heightM": 8.0}]);
    let mut other = roof(7, at(6.0), Some(8.0));
    other["kind"] = json!("roofs");
    let cell = read(
        &[roof(1, at(0.0), None), roof(2, at(1.0), Some(12.0)), roof(3, at(2.0), Some(2.9)), roof(4, at(3.0), Some(2.8)), edge, parts, other],
        json!({}),
        None,
    );
    let told = |id: u64| (of(&cell, id).from, of(&cell, id).height, of(&cell, id).stop);
    assert_eq!(told(1), (4.6, 5.0, Stop::Head), "a height made up");
    assert_eq!(told(2), (11.6, 12.0, Stop::Head), "a mapped one stays");
    assert_eq!((told(3), told(4)), ((2.5, 2.9, Stop::Head), (0.0, 2.8, Stop::House)), "too low to walk under it is a block as before");
    assert_eq!((told(5), told(6).0, told(7).0), ((6.0, 9.0, Stop::Head), 0.0, 0.0), "a mapped lower edge, parts and other kinds stay as they were");
    let city = alone(&cell);
    let inside = [10.0f32, 40.0, 70.0, 100.0].map(|x| city.inside_building(x, 5.0).is_some());
    assert_eq!(inside, [false, false, false, true]);
    assert_eq!(city.push_out(19.9, 5.0, 0.0, 0.35), [19.9, 5.0], "no wall below the rim");
    assert!(city.headroom(10.0, 5.0, 0.0, 0.35).is_some_and(|z| (2.0..3.0).contains(&z)), "but a head meets it from below");
    assert!(city.ray([10.0, -20.0, 1.7], [10.0, 30.0, 1.7]) == 1.0 && city.ray([10.0, 5.0, 1.7], [10.0, 5.0, 10.0]) < 0.4, "one looks through, not up");
}

/// However steep the ground is, whoever stands on a pavement at the upper end of a long roof has room below it.
#[test]
fn on_a_slope_a_roof_clears_the_ground_uphill() {
    for rise in [0.05, 0.15, 0.4] {
        let cell =
            read(&[roof(1, square([-40.0, 40.0], [0.0, 2.4]), None), roof(2, square([-40.0, 40.0], [30.0, 40.0]), Some(3.0))], json!({}), Some(&slope(rise)));
        let city = alone(&cell);
        for (id, y) in [(1, 1.2f32), (2, 35.0)] {
            let b = of(&cell, id);
            assert_eq!(b.stop, Stop::Head, "roof {id} at {rise}");
            for x in [-39.9f32, 0.0, 39.9] {
                let room = b.base + b.from - cell.ground(x, y);
                assert!(room > 2.49, "roof {id} on a slope of {rise}: {room} m at {x}");
                assert_eq!(city.inside_building(x, y), None, "roof {id} on a slope of {rise} at {x}");
            }
        }
    }
}

#[test]
fn posts_carry_it_at_its_corners_and_between_them() {
    // 40 m by 6 m: four corners, and four more on each long side.
    let cell = read(&[roof(1, square([0.0, 40.0], [0.0, 6.0]), None)], json!({}), None);
    let mut at: Vec<[i32; 2]> = cell.posts[0].1.iter().map(|p| p.map(|v| (v * 4.0).round() as i32)).collect();
    at.sort_unstable();
    let row = |y: i32| [1, 32, 64, 96, 128, 159].map(|x| [x, y]);
    let mut want = [row(1), row(23)].concat();
    want.sort_unstable();
    assert_eq!(at, want, "a quarter of a metre inside the edge");
    // Each from below the ground up to the lower edge, with four sides.
    let (city, bare) = (alone(&cell), {
        let mut c = cell.clone();
        c.posts[0].1.clear();
        c
    });
    let (mesh, less) = (mesh_cell(&cell, &city), mesh_cell(&bare, &alone(&bare)));
    assert_eq!(mesh.vertices.len() - less.vertices.len(), 12 * 16);
    let posts = &mesh.vertices[less.vertices.len()..];
    let (low, high) = posts.iter().fold((f32::MAX, f32::MIN), |m, v| (m.0.min(v.pos[2]), m.1.max(v.pos[2])));
    assert!((-0.31..-0.29).contains(&low) && (high - 4.6).abs() < 1e-4, "{low} to {high}");
    assert!(posts.iter().all(|v| v.data[2] == 0), "no windows on them");
    // Seen from outside: every triangle turns the way its corners say.
    for t in mesh.indices.chunks_exact(3).filter(|t| t.iter().all(|k| *k as usize >= less.vertices.len())) {
        let [a, b, c] = [0, 1, 2].map(|k| mesh.vertices[t[k] as usize]);
        let (u, v) = ([0, 1, 2].map(|k| b.pos[k] - a.pos[k]), [0, 1, 2].map(|k| c.pos[k] - a.pos[k]));
        let out = (u[1] * v[2] - u[2] * v[1]) * a.normal[0] as f32 + (u[2] * v[0] - u[0] * v[2]) * a.normal[1] as f32;
        assert!(out > 0.0);
    }
}

/// Two roofs that touch share the posts between them: the higher one has them all, in whatever order the map tells the two.
#[test]
fn where_two_roofs_meet_there_is_one_row_of_posts() {
    let (low, high) = (roof(1, square([0.0, 24.0], [0.0, 10.0]), Some(4.0)), roof(2, square([0.0, 24.0], [10.0, 20.0]), Some(6.0)));
    for list in [[low.clone(), high.clone()], [high, low]] {
        let cell = read(&list, json!({}), None);
        let posts = |id: u64| cell.posts.iter().find(|p| cell.buildings[p.0 as usize].id == id).map(|p| p.1.clone()).expect("a roof");
        assert_eq!(posts(2).len(), 10, "{:?}", posts(2));
        assert!(posts(1).len() >= 4 && posts(1).iter().all(|p| p[1] < 9.0), "{:?}", posts(1));
        assert!(posts(1).iter().all(|a| posts(2).iter().all(|b| (a[0] - b[0]).hypot(a[1] - b[1]) >= 1.0)));
    }
    // Never more than 8 m from one to the next: 25 m take three between the corners.
    assert_eq!(read(&[roof(1, square([0.0, 25.0], [0.0, 5.0]), None)], json!({}), None).posts[0].1.len(), 10);
    // A narrow one still has a pair at each end.
    assert_eq!(read(&[roof(1, square([0.0, 4.0], [0.0, 1.2]), None)], json!({}), None).posts[0].1.len(), 4);
}

#[test]
fn no_post_stands_in_a_street_or_in_a_house_but_some_stand_in_water() {
    let pond = json!({"areas": [{"id": "osm:way:50", "kind": "water", "rings": [square([90.0, 130.0], [20.0, 60.0])]}]});
    let mut more = json!({"roads": [street(0.0)]});
    more["areas"] = pond["areas"].clone();
    let list = [
        roof(1, square([-20.0, 20.0], [-10.0, 10.0]), None),
        roof(2, square([40.0, 60.0], [20.0, 30.0]), None),
        house(3, square([40.0, 60.0], [30.0, 45.0])),
        roof(4, square([100.0, 140.0], [30.0, 50.0]), None),
    ];
    let cell = read(&list, more, None);
    let posts = |id: u64| cell.posts.iter().find(|p| cell.buildings[p.0 as usize].id == id).map(|p| p.1.clone()).expect("a roof");
    let road = cell.roads.first().expect("a street").half_width;
    assert!(posts(1).len() >= 10 && posts(1).iter().all(|p| p[1].abs() > road + 0.2), "{road}: {:?}", posts(1));
    assert!(posts(2).len() >= 4 && posts(2).iter().all(|p| p[1] < 29.6), "the house carries that side: {:?}", posts(2));
    // 16 of them around a roof of 40 m by 20 m, and those over the pond reach down to its bed.
    let wet: Vec<_> = posts(4).into_iter().filter(|p| cell.water(p[0], p[1]).is_some()).collect();
    assert_eq!((posts(4).len(), wet.len()), (16, 10), "{:?}", posts(4));
    let mesh = mesh_cell(&cell, &alone(&cell));
    for p in wet {
        let near = mesh.vertices.iter().filter(|v| v.normal[3] == 4 && (v.pos[0] - p[0]).abs() < 0.11 && (v.pos[1] - p[1]).abs() < 0.11);
        let low = near.map(|v| v.pos[2]).fold(f32::MAX, f32::min);
        assert!(low < cell.water(p[0], p[1]).unwrap() - 1.2, "{p:?} ends at {low}");
    }
}

/// A street below a roof keeps its width, and nothing that is made up or mapped there grows through the roof.
#[test]
fn a_roof_narrows_no_street_and_no_tree_grows_through_it() {
    let over = square([-30.0, 30.0], [-3.0, 20.0]);
    let of = |buildings: &[Value]| {
        read(
            buildings,
            json!({"roads": [street(0.0)], "trees": [[frame().to_geo([0.0, 12.0])[0], frame().to_geo([0.0, 12.0])[1], 9.0, 5.0, 1], [frame().to_geo([80.0, 12.0])[0], frame().to_geo([80.0, 12.0])[1], 9.0, 5.0, 1]]}),
            None,
        )
    };
    let (free, below) = (of(&[]), of(&[roof(1, over, None)]));
    assert_eq!(below.roads[0].half_width, free.roads[0].half_width);
    assert_eq!((free.props.len(), below.props.len()), (2, 1), "the tree below the roof is left out");
}

/// High or low, all of it looks like a roof: no windows on the rim, no parapet on top. How much is drawn in a step changes nothing.
#[test]
fn rim_and_posts_have_neither_windows_nor_a_parapet() {
    let list: Vec<Value> = (0..20).map(|k| roof(1 + k, square([k as f64 * 12.0, k as f64 * 12.0 + 8.0], [0.0, 8.0]), (k % 2 == 0).then_some(12.0))).collect();
    let cell = read(&list, json!({}), None);
    let mesh = mesh_cell(&cell, &alone(&cell));
    assert!(mesh.vertices.iter().all(|v| v.normal[3] != 3), "nothing of kind wall");
    assert_eq!(mesh.vertices.iter().map(|v| v.pos[2]).fold(f32::MIN, f32::max), 12.0);
    // Rim, top and underside, and four posts.
    let drawn = |r: std::ops::Range<f32>| mesh.vertices.iter().filter(|v| v.normal[3] == 4 && r.contains(&v.pos[0])).count();
    assert!((0..20).all(|k| drawn(k as f32 * 12.0 - 1.0..k as f32 * 12.0 + 9.0) == 4 * 4 + 2 * 4 + 4 * 16));
    for most in [1, 100, usize::MAX] {
        let (city, mut slow) = (alone(&cell), Meshing::new(&cell).at_pace(most));
        while !slow.step(&cell, &city) {}
        let slow = slow.into_mesh();
        assert!(slow.vertices == mesh.vertices && slow.indices == mesh.indices, "another mesh with {most} in a step");
    }
}

/// Something round has no corner in every point, and an outline of thousands of corners no more posts than one can count.
#[test]
fn there_are_never_too_many_posts() {
    let round =
        |n: usize, r: f64| points(&(0..n).map(|k| (k as f64 / n as f64 * core::f64::consts::TAU).sin_cos()).map(|(s, c)| [c * r, s * r]).collect::<Vec<_>>());
    let count = |ring: Value| read(&[roof(1, ring, None)], json!({}), None).posts.first().map_or(0, |p| p.1.len());
    assert_eq!(count(round(60, 5.0)), 4, "31 m around");
    assert_eq!(count(round(12, 1.2)), 6, "a small round one: every metre at most");
    let star = |n: usize| {
        points(
            &(0..n)
                .map(|k| (k as f64 / n as f64 * core::f64::consts::TAU, if k % 2 == 0 { 200.0 } else { 199.8 }))
                .map(|(a, r)| [a.cos() * r, a.sin() * r])
                .collect::<Vec<_>>(),
        )
    };
    let start = std::time::Instant::now();
    let many = count(star(3_900));
    assert!((100..=256).contains(&many), "{many}");
    assert_eq!(count(star(4_100)), 0, "more corners than a place may have: it stays a block");
    assert!(start.elapsed().as_secs_f32() < 5.0, "{:?}", start.elapsed());
}

/// Roofs of 10 m by 10 m, eight posts each, `many` of them in rows, and what is told about the posts.
fn field(many: u64, more: Vec<Value>) -> (Cell, usize, Vec<String>) {
    let at = |k: u64| [(k % 30) as f64 * 14.0 - 210.0, (k / 30) as f64 * 14.0 - 210.0];
    let mut list: Vec<Value> = (0..many).map(|k| (k, at(k))).map(|(k, [x, y])| roof(100 + k, square([x, x + 10.0], [y, y + 10.0]), Some(6.0))).collect();
    list.extend(more);
    let cell = read(&list, json!({}), None);
    let (posts, told) = (cell.posts.iter().map(|p| p.1.len()).sum(), cell.notes.iter().filter(|n| n.contains("post")).cloned().collect());
    (cell, posts, told)
}

/// A whole block has a limit too. A roof has all of its posts or none, one without is open below all the same, and the block says so.
#[test]
fn after_four_thousand_places_no_further_roof_has_posts() {
    let (_, posts, told) = field(500, vec![]);
    assert_eq!((posts, told), (4_000, vec![]), "as many as there may be");
    let (cell, posts, told) = field(700, vec![]);
    assert_eq!((posts, cell.posts.len()), (4_000, 700));
    assert!(cell.buildings.iter().all(|b| b.stop == Stop::Head && b.from == 5.6), "all of them stay open");
    assert_eq!(told, ["200 roofs have no posts: there are too many in this cell."]);
    assert_eq!(field(501, vec![]).2, ["1 roof has no posts: there are too many in this cell."]);
}

/// Looking for a place is the work, so it counts as well where a house carries the roof already.
#[test]
fn places_without_a_post_count_too() {
    let low = || roof(1, square([300.0, 310.0], [0.0, 10.0]), Some(4.0));
    let all = house(2, square([-220.0, 220.0], [-220.0, 220.0]));
    assert_eq!(field(100, vec![low(), all.clone()]).1, 8, "only the one beside the house has posts");
    assert_eq!(field(700, vec![low(), all]).1, 0, "and none when it comes after too many others");
}

/// The one that reaches the limit is finished.
#[test]
fn no_roof_has_only_some_of_its_posts() {
    let more = [roof(700, square([0.0, 30.0], [100.0, 110.0]), Some(6.0)), roof(701, square([50.0, 80.0], [100.0, 110.0]), Some(6.0))];
    let (cell, posts, _) = field(499, more.to_vec());
    let of = |id: u64| cell.posts.iter().find(|p| cell.buildings[p.0 as usize].id == id).map(|p| p.1.len());
    assert_eq!((of(700), of(701), posts), (Some(12), Some(0), 499 * 8 + 12));
}

/// Nor do roofs one over the other come free, though the posts of the highest carry them all.
#[test]
fn places_at_the_post_of_another_roof_count_too() {
    let above = |many: u64| {
        // A little aside, or it would be one roof mapped twice.
        let at = |k: u64| [(k % 30) as f64 * 14.0 - 209.6, (k / 30) as f64 * 14.0 - 209.6];
        let mut more: Vec<Value> = (0..many).map(|k| (k, at(k))).map(|(k, [x, y])| roof(2000 + k, square([x, x + 10.0], [y, y + 10.0]), Some(8.0))).collect();
        more.push(roof(1, square([300.0, 310.0], [0.0, 10.0]), Some(4.0)));
        more
    };
    let of = |many: u64| (field(many, above(many)).0.posts.len(), field(many, above(many)).1);
    assert_eq!(of(200), (401, 200 * 8 + 8));
    assert_eq!(of(300), (601, 300 * 8), "the lowest, which stands alone, comes too late");
}

/// Two blocks draw one street, and each sees the roofs of both.
#[test]
fn an_open_roof_of_the_next_block_is_as_open_as_ones_own() {
    let east = frame().to_local(key().bounds()[2], key().centre()[0])[0];
    let road = json!({"id": "osm:way:900", "coordinates": [frame().to_geo([east - 150.0, 0.0]), frame().to_geo([east + 40.0, 0.0])], "nodeIds": [1, 2], "highway": "residential", "oneway": "no", "bridge": false, "level": 0, "widthM": null});
    let p = frame().to_geo([east - 5.0, 12.0]);
    // Its middle lies beyond the border, a strip of 20 m on this side.
    let ring = square([east - 20.0, east + 40.0], [-3.0, 20.0]);
    let of = |buildings: &[Value]| read(buildings, json!({"roads": [road], "trees": [[p[0], p[1], 9.0, 5.0, 1]]}), None);
    let (free, below, solid) = (of(&[]), of(&[roof(1, ring.clone(), None)]), of(&[house(1, ring)]));
    let width = |c: &Cell| c.roads.iter().map(|r| r.half_width).fold(f32::MAX, f32::min);
    assert!(below.buildings.is_empty() && below.posts.is_empty(), "the next block's to draw");
    assert!(width(&solid) < width(&free), "a house there does narrow it");
    assert_eq!(width(&below), width(&free));
    assert_eq!([&free, &below, &solid].map(|c| c.props.len()), [1, 0, 0], "no tree grows through it");
}
