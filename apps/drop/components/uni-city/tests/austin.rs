//! Checks against saved replies for central Austin, used for the cell itself and its eight neighbours.
use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::Instant;
use uni_city::*;

const LAT: f64 = 30.2672;
const LON: f64 = -97.7431;

fn saved(name: &str) -> Vec<u8> {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../tests-data/austin").join(name);
    std::fs::read(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}
fn keys() -> Vec<CellKey> {
    let k = CellKey::at(LAT, LON);
    let mut all = vec![k];
    all.extend((-1..=1).flat_map(|x| (-1..=1).map(move |y| (x, y))).filter(|&c| c != (0, 0)).map(|(x, y)| CellKey { cx: k.cx + x, cy: k.cy + y }));
    all
}
struct Town {
    frame: Frame,
    city: City,
}
fn town() -> &'static Town {
    static TOWN: OnceLock<Town> = OnceLock::new();
    TOWN.get_or_init(|| {
        let (scene, terrain) = (saved("scene.json"), saved("terrain.json"));
        let mut frame = Frame::new(LAT, LON);
        let mut city = City::default();
        for key in keys() {
            city.add(parse_cell(&mut frame, key, &scene, Some(&terrain)).expect("a cell"));
        }
        Town { frame, city }
    })
}
fn rnd(s: &mut u64) -> f32 {
    *s ^= *s << 13;
    *s ^= *s >> 7;
    *s ^= *s << 17;
    (*s >> 40) as f32 / (1u64 << 24) as f32
}
/// Independent of the library's own test: winding angle in f64.
fn in_ring(ring: &[[f32; 2]], x: f64, y: f64) -> bool {
    let mut turn = 0.0;
    for i in 0..ring.len() {
        let (a, b) = (ring[i], ring[(i + 1) % ring.len()]);
        let (a, b) = ([a[0] as f64 - x, a[1] as f64 - y], [b[0] as f64 - x, b[1] as f64 - y]);
        turn += (a[0] * b[1] - a[1] * b[0]).atan2(a[0] * b[0] + a[1] * b[1]);
    }
    turn.abs() > 3.0
}
fn in_building(b: &Building, x: f64, y: f64) -> bool {
    in_ring(&b.rings[0], x, y) && !b.rings[1..].iter().any(|h| in_ring(h, x, y))
}
fn corners(m: &Mesh, t: usize) -> [&Vertex; 3] {
    [0, 1, 2].map(|k| &m.vertices[m.indices[t * 3 + k] as usize])
}
fn flat_area(v: &[&Vertex; 3]) -> f64 {
    let p = v.map(|v| [v.pos[0] as f64, v.pos[1] as f64]);
    0.5 * ((p[1][0] - p[0][0]) * (p[2][1] - p[0][1]) - (p[1][1] - p[0][1]) * (p[2][0] - p[0][0]))
}

/// Level triangles binned for "what is above this point".
struct Above<'a> {
    mesh: &'a Mesh,
    bounds: [f32; 4],
    bins: Vec<Vec<u32>>,
}
impl<'a> Above<'a> {
    const N: usize = 256;
    fn new(mesh: &'a Mesh, bounds: [f32; 4]) -> Self {
        let mut o = Self { mesh, bounds, bins: vec![Vec::new(); Self::N * Self::N] };
        for t in 0..mesh.indices.len() / 3 {
            let v = corners(mesh, t);
            if v[0].normal[3] > 2 || flat_area(&v) < 1e-7 {
                continue;
            }
            let (lo, hi) =
                ([0, 1].map(|k| v.iter().map(|v| v.pos[k]).fold(f32::MAX, f32::min)), [0, 1].map(|k| v.iter().map(|v| v.pos[k]).fold(f32::MIN, f32::max)));
            let (a, b) = (o.bin(lo[0], lo[1]), o.bin(hi[0], hi[1]));
            for j in a.1..=b.1 {
                for i in a.0..=b.0 {
                    o.bins[j * Self::N + i].push(t as u32);
                }
            }
        }
        o
    }
    fn bin(&self, x: f32, y: f32) -> (usize, usize) {
        let f = |v: f32, lo: f32, hi: f32| (((v - lo) / (hi - lo) * Self::N as f32).max(0.0) as usize).min(Self::N - 1);
        (f(x, self.bounds[0], self.bounds[2]), f(y, self.bounds[1], self.bounds[3]))
    }
    /// Kind and height of every upward triangle over a point.
    fn at(&self, x: f32, y: f32) -> Vec<(i8, f64)> {
        let (i, j) = self.bin(x, y);
        let (x, y) = (x as f64, y as f64);
        self.bins[j * Self::N + i]
            .iter()
            .filter_map(|&t| {
                let v = corners(self.mesh, t as usize);
                let p = v.map(|v| v.pos.map(|c| c as f64));
                let w = |a: usize, b: usize| (p[b][0] - p[a][0]) * (y - p[a][1]) - (p[b][1] - p[a][1]) * (x - p[a][0]);
                let (c, a, b) = (w(0, 1), w(1, 2), w(2, 0));
                (a >= 0.0 && b >= 0.0 && c >= 0.0).then(|| (v[0].normal[3], (a * p[0][2] + b * p[1][2] + c * p[2][2]) / (a + b + c)))
            })
            .collect()
    }
}

#[test]
fn cells_hold_what_the_replies_hold() {
    let t = town();
    let count: usize = t.city.cells().map(|c| c.buildings.len()).sum();
    let known: u32 = t.city.cells().map(|c| c.known_heights).sum();
    let mut ids: Vec<u64> = t.city.cells().flat_map(|c| &c.buildings).map(|b| b.id).collect();
    ids.sort_unstable();
    ids.dedup();
    for c in t.city.cells() {
        println!("{:?} roads {} buildings {} known {} {:?}", c.key, c.roads.len(), c.buildings.len(), c.known_heights, c.notes);
    }
    assert!(!t.city.cells().any(|c| c.roads.is_empty() && c.notes.iter().any(|n| n.contains("narrowed"))), "a cell only speaks for its own streets");
    println!("buildings {count} known heights {known}");
    assert_eq!(ids.len(), count, "a building belongs to one cell");
    // The reply has 721; one outline is only 2.8 square metres.
    assert_eq!(count, 720);
    assert_eq!(known, 322);
    let ours: f64 =
        t.city.cells().flat_map(|c| &c.roads).flat_map(|r| r.points.windows(2)).map(|w| ((w[1][0] - w[0][0]) as f64).hypot((w[1][1] - w[0][1]) as f64)).sum();
    // The same total straight from the reply, inside the nine cells.
    let raw: serde_json::Value = serde_json::from_slice(&saved("scene.json")).expect("json");
    let boxes: Vec<[f32; 4]> = t.city.cells().map(|c| c.area.bounds).collect();
    let mut theirs = 0.0;
    for road in raw["data"]["roads"].as_array().expect("roads") {
        let p: Vec<[f64; 2]> = road["coordinates"]
            .as_array()
            .expect("points")
            .iter()
            .map(|c| t.frame.to_local(c[0].as_f64().expect("lon"), c[1].as_f64().expect("lat")))
            .collect();
        for w in p.windows(2) {
            let len = (w[1][0] - w[0][0]).hypot(w[1][1] - w[0][1]);
            let n = (len / 0.5).ceil().max(1.0) as usize;
            let within = (0..n)
                .filter(|k| {
                    let f = (*k as f64 + 0.5) / n as f64;
                    let q = [w[0][0] + (w[1][0] - w[0][0]) * f, w[0][1] + (w[1][1] - w[0][1]) * f];
                    boxes.iter().any(|b| q[0] as f32 >= b[0] && q[0] as f32 <= b[2] && q[1] as f32 >= b[1] && q[1] as f32 <= b[3])
                })
                .count();
            theirs += len * within as f64 / n as f64;
        }
    }
    println!("street length {ours:.0} m, reply {theirs:.0} m");
    assert!((ours - theirs).abs() < theirs * 0.001, "every metre of street is owned once");
}

#[test]
fn heights_stand_on_the_ground_and_say_what_is_guessed() {
    let t = town();
    assert_eq!(t.city.ground(0.0, 0.0).map(|z| z.abs() < 0.2), Some(true), "z is 0 at the drop point");
    assert!((130.0..165.0).contains(&t.frame.z0), "z0 {}", t.frame.z0);
    assert_eq!(t.city.ground(9000.0, 0.0), None);
    for b in t.city.cells().flat_map(|c| &c.buildings) {
        for p in b.rings.iter().flatten() {
            if let Some(g) = t.city.ground(p[0], p[1]) {
                assert!(b.base <= g + 0.05 && b.base + b.height > g + 2.0, "building {} is buried", b.id);
            }
        }
        assert!(b.height_known || (3.0..=80.0).contains(&b.height), "{}", b.height);
    }
}

#[test]
fn walls_face_out_and_roofs_cover_their_footprints() {
    let t = town();
    for cell in t.city.cells() {
        let mesh = mesh_cell(cell, &t.city);
        let mut roof = 0.0;
        let mut walls = 0;
        for k in 0..mesh.indices.len() / 3 {
            let v = corners(&mesh, k);
            for v in v {
                assert!(v.pos.iter().chain(&v.uv).all(|c| c.is_finite()));
            }
            if v[0].normal[3] == 4 {
                roof += flat_area(&v);
            }
        }
        for b in &cell.buildings {
            for ring in &b.rings {
                walls += ring.len();
            }
        }
        let mut found = 0;
        for k in 0..mesh.indices.len() / 3 {
            let v = corners(&mesh, k);
            if v[0].normal[3] != 3 || v[0].data[2] == 0 {
                continue;
            }
            found += 1;
            let n = [v[0].normal[0] as f64 / 127.0, v[0].normal[1] as f64 / 127.0];
            let e = |a: usize, b: usize| [0, 1, 2].map(|c| (v[b].pos[c] - v[a].pos[c]) as f64);
            let (p, q) = (e(0, 1), e(0, 2));
            let geometric = [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2]];
            assert!(geometric[0] * n[0] + geometric[1] * n[1] > 0.0, "winding agrees with the normal");
        }
        assert_eq!(found, walls * 2, "two triangles for each edge");
        let want: f64 = cell.buildings.iter().flat_map(|b| &b.rings).map(|r| ring_area(r)).sum();
        assert!((roof - want).abs() <= want * 1e-3, "roof {roof} footprint {want}");
        // Each edge's outward side must be outside its own building.
        let mut at = mesh
            .indices
            .as_chunks::<3>()
            .0
            .iter()
            .filter(|t| {
                let v = &mesh.vertices[t[0] as usize];
                v.normal[3] == 3 && v.data[2] != 0
            })
            .step_by(2);
        for b in &cell.buildings {
            for ring in &b.rings {
                for i in 0..ring.len() {
                    let (p, q) = (ring[i], ring[(i + 1) % ring.len()]);
                    let v = &mesh.vertices[at.next().expect("a wall")[0] as usize];
                    assert_eq!([v.pos[0], v.pos[1]], p);
                    let l = ((q[0] - p[0]) as f64).hypot((q[1] - p[1]) as f64);
                    let step = 0.004 * l.min(1.0);
                    let m = [(p[0] + q[0]) as f64 * 0.5 + v.normal[0] as f64 / 127.0 * step, (p[1] + q[1]) as f64 * 0.5 + v.normal[1] as f64 / 127.0 * step];
                    assert!(!in_building(b, m[0], m[1]), "wall {i} of {} faces in", b.id);
                }
            }
        }
    }
}

#[test]
fn footprints_match_the_reply() {
    let t = town();
    let raw: serde_json::Value = serde_json::from_slice(&saved("scene.json")).expect("json");
    let ours: std::collections::HashMap<u64, f64> =
        t.city.cells().flat_map(|c| &c.buildings).map(|b| (b.id, b.rings.iter().map(|r| ring_area(r)).sum())).collect();
    let (mut want, mut got) = (0.0, 0.0);
    for b in raw["data"]["buildings"].as_array().expect("buildings") {
        let id: u64 = b["id"].as_str().and_then(|s| s.strip_prefix("osm:way:")).and_then(|s| s.parse().ok()).expect("id");
        let Some(&area) = ours.get(&id) else { continue };
        let p: Vec<[f64; 2]> =
            b["rings"][0].as_array().expect("ring").iter().map(|c| t.frame.to_local(c[0].as_f64().expect("lon"), c[1].as_f64().expect("lat"))).collect();
        want += (p.windows(2).map(|w| w[0][0] * w[1][1] - w[1][0] * w[0][1]).sum::<f64>() * 0.5).abs();
        got += area;
    }
    assert!((want - got).abs() < want * 1e-3, "{got} of {want}");
}

/// Kerbs and ground must stay below the street surface along every centre line, and there must be a surface there.
#[test]
fn nothing_pokes_through_a_carriageway() {
    let t = town();
    let (mut samples, mut worst, mut holes, mut doubled, mut within) = (0, f64::MIN, 0, 0, 0);
    for cell in t.city.cells() {
        let mesh = mesh_cell(cell, &t.city);
        let above = Above::new(&mesh, cell.area.bounds);
        let [w, s, e, n] = cell.area.bounds;
        for road in cell.roads.iter().filter(|r| !r.tunnel) {
            for q in road.points.windows(2) {
                let d = [q[1][0] - q[0][0], q[1][1] - q[0][1]];
                let len = d[0].hypot(d[1]);
                let r = [d[1] / len, -d[0] / len];
                for k in 0..(len as usize).max(1) {
                    let f = (k as f32 + 0.37) / (len as usize).max(1) as f32;
                    for side in [-0.8f32, -0.4, 0.013, 0.4, 0.8] {
                        let v = side * road.half_width;
                        let (x, y) = (q[0][0] + d[0] * f + r[0] * v, q[0][1] + d[1] * f + r[1] * v);
                        if x < w + 0.01 || y < s + 0.01 || x > e - 0.01 || y > n - 0.01 {
                            continue;
                        }
                        let z = (q[0][2] + (q[1][2] - q[0][2]) * f + ROAD_LIFT) as f64;
                        // Across a slope the street follows the ground, so take the surface nearest to the expected height.
                        let found = above.at(x, y);
                        let Some(surface) =
                            found.iter().filter(|f| f.0 == 1 && (f.1 - z).abs() < 2.5).map(|f| f.1).min_by(|a, b| (a - z).abs().total_cmp(&(b - z).abs()))
                        else {
                            holes += 1;
                            continue;
                        };
                        samples += 1;
                        if side.abs() < 0.1 && t.city.inside_building(x, y).is_some() {
                            within += 1;
                        }
                        doubled += (found.iter().filter(|f| f.0 == 1 && (f.1 - surface).abs() < 0.5).count() > 1) as usize;
                        // Decks may cross well above; ground never may.
                        for f in found.iter().filter(|f| f.0 == 0 || (f.0 == 2 && f.1 < surface + 1.5)) {
                            worst = worst.max(f.1 - surface);
                        }
                    }
                }
            }
        }
    }
    println!("{samples} street samples, highest thing over a street {worst:.3} m, {holes} holes, {doubled} doubled, {within} centre samples under buildings");
    assert!(samples > 100_000);
    assert!(worst < 0.0, "something stands {worst} m above a street");
    // A sample can fall exactly between two pieces.
    assert!(holes * 20_000 <= samples, "{holes} holes in {samples}");
    assert!(doubled * 2_000 <= samples, "{doubled} doubled in {samples}");
}

#[test]
fn push_out_always_ends_outside() {
    let t = town();
    let all: Vec<&Building> = t.city.cells().flat_map(|c| &c.buildings).collect();
    let mut s = 0x1234_5678_9abc_def1;
    let mut from_inside = 0;
    for _ in 0..10_000 {
        let (x, y) = (rnd(&mut s) * 1300.0 - 650.0, rnd(&mut s) * 1300.0 - 650.0);
        let z = t.city.ground(x, y).expect("ground");
        from_inside += t.city.inside_building(x, y).is_some() as usize;
        let r = 0.35 + rnd(&mut s) * 0.9;
        let p = t.city.push_out(x, y, z, r);
        let hit = all.iter().find(|b| in_building(b, p[0] as f64, p[1] as f64));
        assert!(hit.is_none(), "{x},{y} ended in {:?}", hit.map(|b| b.id));
        for b in &all {
            for ring in &b.rings {
                for i in 0..ring.len() {
                    let (a, c) = (ring[i], ring[(i + 1) % ring.len()]);
                    let d = [c[0] - a[0], c[1] - a[1]];
                    let f = (((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / (d[0] * d[0] + d[1] * d[1])).clamp(0.0, 1.0);
                    let gap = (p[0] - a[0] - d[0] * f).hypot(p[1] - a[1] - d[1] * f);
                    assert!(gap > r - 0.003, "{gap} from a wall with radius {r}");
                }
            }
        }
    }
    println!("{from_inside} of 10000 points began inside a building");
    assert!(from_inside > 1000);
}

#[test]
fn a_long_walk_never_enters_a_building() {
    let t = town();
    let all: Vec<&Building> = t.city.cells().flat_map(|c| &c.buildings).collect();
    let mut s = 0x9999_1111_2222_3333;
    let mut p = t.city.push_out(0.0, 0.0, 0.0, 0.35);
    let (mut heading, mut far, mut jump, mut touched) = (0.3f32, 0.0f32, 0.0f32, 0);
    for k in 0..200_000 {
        heading += (rnd(&mut s) - 0.5) * 0.3;
        let want = [p[0] + heading.sin() * 0.08, p[1] + heading.cos() * 0.08];
        let z = t.city.ground(want[0], want[1]).expect("ground");
        let q = t.city.push_out(want[0], want[1], z, 0.35);
        if q != want {
            touched += 1;
        }
        jump = jump.max((q[0] - p[0]).hypot(q[1] - p[1]));
        p = q;
        far = far.max(p[0].hypot(p[1]));
        if p[0].hypot(p[1]) > 600.0 {
            heading = (-p[0]).atan2(-p[1]);
        }
        if k % 4 == 0 {
            assert!(!all.iter().any(|b| in_building(b, p[0] as f64, p[1] as f64)), "inside at step {k}");
        }
        assert!(t.city.inside_building(p[0], p[1]).is_none());
    }
    println!("walked 16 km up to {far:.0} m away, against a wall {touched} times, longest step {jump:.3} m");
    assert!(touched > 500 && jump < 0.5, "{touched} {jump}");
}

#[test]
fn streets_meet_at_cell_borders() {
    let t = town();
    let mut ends: std::collections::HashMap<i64, Vec<(CellKey, [f32; 3])>> = Default::default();
    for c in t.city.cells() {
        for r in &c.roads {
            assert_eq!(r.points.len(), r.nodes.len());
            assert!(r.half_width >= 1.2 && r.points.len() > 1 && (0..=1).contains(&r.oneway));
            for k in [0, r.nodes.len() - 1] {
                if r.nodes[k] < 0 {
                    ends.entry(r.nodes[k]).or_default().push((c.key, r.points[k]));
                }
            }
        }
    }
    let boxes: Vec<[f32; 4]> = t.city.cells().map(|c| c.area.bounds).collect();
    let (w, e) = (boxes.iter().map(|b| b[0]).fold(f32::MAX, f32::min), boxes.iter().map(|b| b[2]).fold(f32::MIN, f32::max));
    let (mut met, mut edge) = (0, 0);
    for (_, at) in ends {
        let p = at[0].1;
        if p[0] < w + 1.0 || p[0] > e - 1.0 {
            continue;
        }
        if at.len() == 1 {
            edge += 1;
            continue;
        }
        assert_eq!(at.len(), 2);
        assert_ne!(at[0].0, at[1].0);
        let q = at[1].1;
        assert!((p[0] - q[0]).hypot(p[1] - q[1]) < 1e-3 && (p[2] - q[2]).abs() < 0.01, "{p:?} {q:?}");
        met += 1;
    }
    println!("{met} streets carry on into the next cell, {edge} do not");
    assert!(met > 20 && edge == 0, "{met} {edge}");
}

/// Where two cells' street surfaces reach the border they must cover the same stretch of it.
#[test]
fn street_surfaces_meet_at_cell_borders() {
    let t = town();
    let key = keys()[0];
    let south = CellKey { cx: key.cx, cy: key.cy - 1 };
    let (a, b) = (t.city.cell(key).expect("cell"), t.city.cell(south).expect("cell"));
    let (ma, mb) = (mesh_cell(a, &t.city), mesh_cell(b, &t.city));
    let (ua, ub) = (Above::new(&ma, a.area.bounds), Above::new(&mb, b.area.bounds));
    let [w, s, e, _] = a.area.bounds;
    let (mut both, mut one) = (0, 0);
    for k in 0..20_000 {
        let x = w + (e - w) * (k as f32 + 0.5) / 20_000.0;
        let road = |u: &Above, y: f32| u.at(x, y).into_iter().filter(|f| f.0 == 1).map(|f| f.1).fold(f64::MIN, f64::max);
        let (p, q) = (road(&ua, s + 0.004), road(&ub, s - 0.004));
        if p > f64::MIN && q > f64::MIN {
            both += 1;
            assert!((p - q).abs() < 0.05, "{p} {q} at {x}");
        } else if p != q {
            one += 1;
        }
    }
    println!("street on both sides of the border at {both} samples, on one side at {one}");
    assert!(both > 1000 && one * 100 < both, "{both} {one}");
}

#[test]
fn nearest_road_and_ray_agree_with_brute_force() {
    let t = town();
    let mut s = 0x77_7777_1234;
    for _ in 0..3000 {
        let (x, y) = (rnd(&mut s) * 1200.0 - 600.0, rnd(&mut s) * 1200.0 - 600.0);
        let mut best = f32::MAX;
        for r in t.city.cells().flat_map(|c| &c.roads).filter(|r| !r.tunnel) {
            for w in r.points.windows(2) {
                let d = [w[1][0] - w[0][0], w[1][1] - w[0][1]];
                let f = (((x - w[0][0]) * d[0] + (y - w[0][1]) * d[1]) / (d[0] * d[0] + d[1] * d[1])).clamp(0.0, 1.0);
                best = best.min((x - w[0][0] - d[0] * f).hypot(y - w[0][1] - d[1] * f));
            }
        }
        let hit = t.city.nearest_road(x, y, 60.0);
        assert_eq!(hit.is_some(), best <= 60.0, "{best}");
        if let Some(h) = hit {
            assert!((h.distance - best).abs() < 1e-2, "{} {best}", h.distance);
        }
        // A level line two metres up must stop exactly where it first enters a footprint.
        let z = t.city.ground(x, y).expect("ground") + 60.0;
        let a = rnd(&mut s) * 6.3;
        let to = [x + a.sin() * 80.0, y + a.cos() * 80.0, z];
        let free = t.city.ray([x, y, z], to);
        assert!((0.0..=1.0).contains(&free));
        if t.city.inside_building(x, y).is_none_or(|top| top < z) {
            for k in 0..200 {
                let f = free * (k as f32 / 200.0) * 0.998;
                let top = t.city.inside_building(x + (to[0] - x) * f, y + (to[1] - y) * f);
                assert!(top.is_none_or(|top| top < z), "the free part passes through a building");
            }
            if free < 1.0 {
                let f = free + 0.0005;
                let q = [x + (to[0] - x) * f, y + (to[1] - y) * f];
                let near = (0..8).any(|k| {
                    let (s, c) = (k as f32 * 0.785).sin_cos();
                    t.city.inside_building(q[0] + s * 0.1, q[1] + c * 0.1).is_some_and(|top| top >= z)
                });
                assert!(near, "stopped with nothing there");
            }
        }
    }
    let g = t.city.ground(5.0, 5.0).expect("ground");
    let f = t.city.ray([5.0, 5.0, g + 2.0], [5.0, 5.0, g - 2.0]);
    assert!((f - 0.5).abs() < 0.01, "ground stops the line at {f}");
}

#[test]
fn speed_and_size() {
    let t = town();
    let (scene, terrain) = (saved("scene.json"), saved("terrain.json"));
    let best = |f: &mut dyn FnMut()| {
        (0..5)
            .map(|_| {
                let s = Instant::now();
                f();
                s.elapsed().as_secs_f64() * 1e3
            })
            .fold(f64::MAX, f64::min)
    };
    let parse = best(&mut || {
        let mut f = t.frame;
        std::hint::black_box(parse_cell(&mut f, keys()[0], &scene, Some(&terrain)).expect("cell"));
    });
    let cell = parse_cell(&mut t.frame.clone(), keys()[0], &scene, Some(&terrain)).expect("cell");
    let add = best(&mut || {
        let mut c = City::default();
        c.add(cell.clone());
        std::hint::black_box(&c);
    });
    println!("parse {parse:.1} ms, add {add:.1} ms");
    for cell in t.city.cells() {
        let mut mesh = Mesh::default();
        let ms = best(&mut || mesh = mesh_cell(cell, &t.city));
        let mut kinds = [0; 5];
        for i in mesh.indices.as_chunks::<3>().0 {
            kinds[mesh.vertices[i[0] as usize].normal[3] as usize] += 1;
        }
        println!("{:?} mesh {ms:.1} ms, {} triangles, {} vertices, by kind {kinds:?}", cell.key, mesh.indices.len() / 3, mesh.vertices.len());
        assert!(mesh.indices.len() / 3 < 250_000);
        assert!(mesh.indices.iter().all(|&i| (i as usize) < mesh.vertices.len()));
    }
    let mut s = 0xabcdef;
    let points: Vec<[f32; 3]> = (0..20_000)
        .map(|_| {
            let (x, y) = (rnd(&mut s) * 1200.0 - 600.0, rnd(&mut s) * 1200.0 - 600.0);
            [x, y, t.city.ground(x, y).expect("ground")]
        })
        .collect();
    let street: Vec<[f32; 3]> = points.iter().copied().filter(|p| t.city.inside_building(p[0], p[1]).is_none()).collect();
    let time = |name: &str, list: &[[f32; 3]], f: &dyn Fn([f32; 3]) -> f32| {
        let us = best(&mut || {
            std::hint::black_box(list.iter().map(|&p| f(p)).sum::<f32>());
        }) * 1e3
            / list.len() as f64;
        println!("{name}: {us:.3} us");
        us
    };
    let g = time("ground", &points, &|p| t.city.ground(p[0], p[1]).unwrap_or(0.0));
    let o = time("push_out, from outside", &street, &|p| t.city.push_out(p[0], p[1], p[2], 0.35)[0]);
    let touching: Vec<[f32; 3]> = street.iter().copied().filter(|p| t.city.push_out(p[0], p[1], p[2], 0.35) != [p[0], p[1]]).collect();
    println!("{} of {} street points touch a wall", touching.len(), street.len());
    let c = time("push_out, against a wall", &touching, &|p| t.city.push_out(p[0], p[1], p[2], 0.35)[0]);
    let a = time("push_out, anywhere", &points, &|p| t.city.push_out(p[0], p[1], p[2], 0.35)[0]);
    let r = time("ray, 6 m", &points, &|p| t.city.ray([p[0], p[1], p[2] + 1.6], [p[0] + 5.0, p[1] + 3.0, p[2] + 3.0]));
    let n = time("nearest_road, 50 m", &points, &|p| t.city.nearest_road(p[0], p[1], 50.0).map_or(0.0, |h| h.distance));
    time("surface", &points, &|p| t.city.surface(p[0], p[1], p[2]).unwrap_or(0.0));
    let mut slow: Vec<f64> = points
        .iter()
        .map(|p| {
            let s = Instant::now();
            std::hint::black_box(t.city.push_out(p[0], p[1], p[2], 0.35));
            s.elapsed().as_secs_f64() * 1e6
        })
        .collect();
    slow.sort_by(f64::total_cmp);
    println!("push_out, anywhere: 99% under {:.1} us, slowest {:.1} us", slow[slow.len() * 99 / 100], slow[slow.len() - 1]);
    for (name, us) in [("ground", g), ("push_out", o), ("push_out against a wall", c), ("push_out anywhere", a), ("ray", r), ("nearest_road", n)] {
        assert!(us < 5.0, "{name} takes {us} us");
    }
}
