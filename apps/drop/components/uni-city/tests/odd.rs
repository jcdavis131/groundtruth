//! Attempts to break the crate: far from the drop point, hostile replies, any loading order, steep and random towns.
use serde_json::{Value, json};
use std::time::Instant;
use uni_city::*;

const LAT: f64 = 30.2672;
const LON: f64 = -97.7431;

fn saved(name: &str) -> Vec<u8> {
    let path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../tests-data/austin").join(name);
    std::fs::read(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}
fn rnd(s: &mut u64) -> f64 {
    *s ^= *s << 13;
    *s ^= *s >> 7;
    *s ^= *s << 17;
    (*s >> 11) as f64 / (1u64 << 53) as f64
}
fn scene(roads: Vec<Value>, buildings: Vec<Value>) -> Vec<u8> {
    json!({"data": {"schema": "arxiviq.scene/2", "complete": true, "roads": roads, "buildings": buildings, "source": {"observedAt": null}}})
        .to_string()
        .into_bytes()
}
fn house(f: &Frame, id: usize, ring: &[[f64; 2]], height: Option<f64>) -> Value {
    let r: Vec<[f64; 2]> = ring.iter().chain(ring.first()).map(|&p| f.to_geo(p)).collect();
    json!({"id": format!("osm:way:{id}"), "rings": [r], "heightM": height, "heightSource": if height.is_some() { "published" } else { "unknown" }})
}
fn road(f: &Frame, id: usize, nodes: &[i64], p: &[[f64; 2]], highway: &str) -> Value {
    json!({"id": format!("osm:way:{id}"), "nodeIds": nodes, "coordinates": p.iter().map(|&p| f.to_geo(p)).collect::<Vec<_>>(), "highway": highway, "oneway": "both", "bridge": false, "level": null})
}
fn terrain(f: &Frame, key: CellKey, n: usize, margin: f64, z: impl Fn(f64, f64) -> Option<f64>) -> Vec<u8> {
    let [w, s, e, north] = key.bounds();
    let (a, b) = (f.to_local(w, s), f.to_local(e, north));
    let (a, b) = ([a[0] - margin, a[1] - margin], [b[0] + margin, b[1] + margin]);
    let at = |i: usize, lo: f64, hi: f64| lo + (hi - lo) * i as f64 / (n - 1) as f64;
    let samples: Vec<Option<f64>> = (0..n * n).map(|k| z(at(k % n, a[0], b[0]), at(k / n, b[1], a[1]))).collect();
    let (p, q) = (f.to_geo(a), f.to_geo(b));
    json!({"data": {"schema": "arxiviq.terrain/1", "status": "ready", "grid": {"width": n, "height": n, "bbox": [p[0], p[1], q[0], q[1]], "elevationsM": samples}}})
        .to_string()
        .into_bytes()
}
/// Height of the topmost triangle of a kind over a point, slow and simple.
fn top(m: &Mesh, kind: i8, x: f64, y: f64) -> Option<f64> {
    m.indices
        .as_chunks::<3>()
        .0
        .iter()
        .filter_map(|t| {
            let v = t.map(|i| &m.vertices[i as usize]);
            if v[0].normal[3] != kind {
                return None;
            }
            let p = v.map(|v| v.pos.map(f64::from));
            let w = |a: usize, b: usize| (p[b][0] - p[a][0]) * (y - p[a][1]) - (p[b][1] - p[a][1]) * (x - p[a][0]);
            let (c, a, b) = (w(0, 1), w(1, 2), w(2, 0));
            (a >= 0.0 && b >= 0.0 && c >= 0.0 && a + b + c > 1e-9).then(|| (a * p[0][2] + b * p[1][2] + c * p[2][2]) / (a + b + c))
        })
        .max_by(f64::total_cmp)
}

#[test]
fn a_cell_far_from_the_drop_point_is_the_same_town() {
    let (s, t) = (saved("scene.json"), saved("terrain.json"));
    let key = CellKey::at(LAT, LON);
    for north in [0.0, 0.15, 0.4, 0.9] {
        let mut f = Frame::new(LAT - north, LON);
        let cell = parse_cell(&mut f, key, &s, Some(&t)).expect("a cell");
        let mid = f.to_local(LON, LAT);
        println!("{north}: {} buildings {} roads {:?}", cell.buildings.len(), cell.roads.len(), cell.notes);
        assert_eq!(cell.buildings.len(), 339);
        let mut city = City::default();
        city.add(cell);
        let mut r = 7;
        let (mut stuck, mut most, mut slow) = (0, 0.0f64, 0.0f64);
        for _ in 0..2000 {
            let p = [mid[0] + rnd(&mut r) * 800.0 - 400.0, mid[1] + rnd(&mut r) * 700.0 - 400.0].map(|v| v as f32);
            let Some(z) = city.ground(p[0], p[1]) else { continue };
            let began = Instant::now();
            let q = city.push_out(p[0], p[1], z, 0.35);
            slow = slow.max(began.elapsed().as_secs_f64());
            stuck += city.inside_building(q[0], q[1]).is_some_and(|roof| roof > z + 0.6) as usize;
            let again = city.push_out(q[0], q[1], z, 0.35);
            most = most.max(((again[0] - q[0]) as f64).hypot((again[1] - q[1]) as f64));
        }
        println!("  stuck {stuck}, moved again by {most}, slowest {slow}");
        assert_eq!(stuck, 0);
        assert!(most < 0.02, "a freed circle is pushed again by {most}");
    }
}

#[test]
fn borders_meet_whatever_order_cells_arrive_in() {
    let f0 = Frame::new(LAT, LON);
    let home = CellKey::at(LAT, LON);
    let keys: Vec<CellKey> = (-1..=1).flat_map(|x| (-1..=1).map(move |y| CellKey { cx: home.cx + x, cy: home.cy + y })).collect();
    let mut r = 99;
    for round in 0..6 {
        let mut order = keys.clone();
        for i in (1..order.len()).rev() {
            order.swap(i, (rnd(&mut r) * (i + 1) as f64) as usize);
        }
        let mut f = f0;
        let mut city = City::default();
        for (k, &key) in order.iter().enumerate() {
            let off = rnd(&mut r) - 0.5;
            let t = terrain(&f, key, 97 + 4 * (k % 3), 20.0 + 9.0 * k as f64, |x, y| Some(150.0 + 8.0 * (x * 0.011).sin() + 6.0 * (y * 0.015).cos() + off));
            city.add(parse_cell(&mut f, key, &scene(vec![], vec![]), Some(&t)).expect("cell"));
        }
        let mut worst = (0.0f32, [0.0f32; 2]);
        for a in city.cells() {
            let [_, s, e, n] = a.area.bounds;
            for b in city.cells().filter(|b| b.area.bounds[0] == e && b.area.bounds[1] == s) {
                for k in 0..=1000 {
                    let y = s + (n - s) * k as f32 / 1000.0;
                    let d = (a.ground(e, y) - b.ground(e, y)).abs();
                    if d > worst.0 {
                        worst = (d, [e, y]);
                    }
                }
            }
            for b in city.cells().filter(|b| b.area.bounds[1] == n && b.area.bounds[0] == a.area.bounds[0]) {
                let w = a.area.bounds[0];
                for k in 0..=1000 {
                    let x = w + (e - w) * k as f32 / 1000.0;
                    let d = (a.ground(x, n) - b.ground(x, n)).abs();
                    if d > worst.0 {
                        worst = (d, [x, n]);
                    }
                }
            }
        }
        println!("round {round}: {worst:?}");
        assert!(worst.0 < 2e-3, "a step of {} m at {:?}", worst.0, worst.1);
    }
}

#[test]
fn feet_and_tyres_stand_on_the_street_that_is_drawn() {
    let (s, t) = (saved("scene.json"), saved("terrain.json"));
    let mut f = Frame::new(LAT, LON);
    let key = CellKey::at(LAT, LON);
    let mut city = City::default();
    city.add(parse_cell(&mut f, key, &s, Some(&t)).expect("cell"));
    let cell = city.cell(key).expect("cell");
    let m = mesh_cell(cell, &city);
    let mut off = Vec::new();
    for r in cell.roads.iter().filter(|r| !r.tunnel && !r.bridge).step_by(3) {
        for w in r.points.windows(2).step_by(2) {
            let d = [w[1][0] - w[0][0], w[1][1] - w[0][1]];
            let l = d[0].hypot(d[1]);
            for side in [-0.7, 0.0, 0.7] {
                let v = side * r.half_width / l;
                let p = [w[0][0] + d[0] * 0.4 + d[1] * v, w[0][1] + d[1] * 0.4 - d[0] * v];
                let (Some(z), Some(drawn)) = (city.ground(p[0], p[1]), top(&m, 1, p[0] as f64, p[1] as f64)) else { continue };
                let gap = (drawn - (z + ROAD_LIFT) as f64).abs();
                if gap < 3.0 {
                    off.push(gap);
                }
            }
        }
    }
    off.sort_by(f64::total_cmp);
    println!(
        "{} samples: median {:.3} 90% {:.3} 99% {:.3} most {:.3}",
        off.len(),
        off[off.len() / 2],
        off[off.len() * 9 / 10],
        off[off.len() * 99 / 100],
        off[off.len() - 1]
    );
    assert!(off.len() > 500 && off[off.len() - 1] < 0.05, "a street is drawn {} m from where feet stand", off[off.len() - 1]);
}

/// Byte by byte what the page's shaders read.
#[test]
fn vertices_are_laid_out_as_promised() {
    let key = CellKey::at(LAT, LON);
    let mut f = Frame::new(LAT, LON);
    let mut one_way = road(&f, 1, &[1, 2], &[[-50.0, -30.0], [50.0, -30.0]], "tertiary");
    one_way["oneway"] = json!("forward");
    let home = house(&f, 7, &[[0.0, 0.0], [20.0, 0.0], [20.0, 10.0], [0.0, 10.0]], Some(12.0));
    let mut city = City::default();
    city.add(parse_cell(&mut f, key, &scene(vec![one_way], vec![home]), None).expect("cell"));
    let cell = city.cell(key).expect("cell");
    let seed = (cell.buildings[0].seed & 65535) as u16;
    let m = mesh_cell(cell, &city);
    let bytes: Vec<[u8; 36]> = m
        .vertices
        .iter()
        .map(|v| {
            let mut b = [0; 36];
            let floats = v.pos.iter().chain(&v.uv).flat_map(|c| c.to_le_bytes());
            let rest = v.normal.iter().map(|&n| n as u8).chain(v.data.iter().flat_map(|d| d.to_le_bytes())).chain(v.spare.to_le_bytes());
            b.iter_mut().zip(floats.chain(rest)).for_each(|(o, i)| *o = i);
            b
        })
        .collect();
    // SAFETY: Vertex is repr(C), 36 bytes and without padding, which the comparison itself confirms.
    let raw = unsafe { std::slice::from_raw_parts(m.vertices.as_ptr().cast::<[u8; 36]>(), m.vertices.len()) };
    assert!(raw == bytes);
    // Each wall: metres along the ring, one metre sunk, seed, height in dm, own length in dm, start in dm.
    let walls: Vec<&Vertex> = m.vertices.iter().filter(|v| v.normal[3] == 3 && v.data[2] != 0).collect();
    assert_eq!(walls.len(), 16);
    let first = cell.buildings[0].rings[0][0];
    for w in walls.chunks(4) {
        let (a, c) = (w[0], w[2]);
        let long = (c.pos[0] - a.pos[0]).hypot(c.pos[1] - a.pos[1]);
        assert!((a.uv[1] + 1.0).abs() < 1e-3 && (c.uv[1] - 12.0).abs() < 1e-3 && (a.pos[2] + 1.0).abs() < 1e-3);
        assert!((c.uv[0] - a.uv[0] - long).abs() < 1e-3);
        assert_eq!(a.data, [seed, 120, (long * 10.0).round() as u16, (a.uv[0] * 10.0).round() as u16]);
        assert!(a.data[3] != 0 || [a.pos[0], a.pos[1]] == first);
    }
    assert!(m.vertices.iter().any(|v| v.normal[3] == 3 && v.data[2] == 0 && (v.pos[2] - 12.6).abs() < 1e-3), "a parapet");
    for v in m.vertices.iter().filter(|v| v.normal[3] == 4) {
        assert!(v.uv == [v.pos[0], v.pos[1]] && v.data == [seed, 120, 0, 0]);
    }
    for v in m.vertices.iter().filter(|v| v.normal[3] == 1) {
        assert_eq!(&v.data[..3], &[2, 420, 2]);
        assert!((v.uv[0] - (v.pos[0] + 50.0)).abs() < 0.01 && (v.uv[1] - (-30.0 - v.pos[1])).abs() < 0.01, "{v:?}");
        let end = v.uv[0].min(100.0 - v.uv[0]);
        assert!((v.data[3] as f32 / 10.0 - end).abs() < 0.06 && (v.pos[2] - 0.06).abs() < 1e-3);
    }
}

#[test]
fn push_out_finds_the_nearest_place() {
    let (s, t) = (saved("scene.json"), saved("terrain.json"));
    let mut f = Frame::new(LAT, LON);
    let mut city = City::default();
    city.add(parse_cell(&mut f, CellKey::at(LAT, LON), &s, Some(&t)).expect("cell"));
    let mut r = 5;
    let (mut far, mut n) = (Vec::new(), 0);
    while n < 1500 {
        let p = [rnd(&mut r) as f32 * 800.0 - 400.0, rnd(&mut r) as f32 * 600.0 - 400.0];
        let Some(z) = city.ground(p[0], p[1]) else { continue };
        let q = city.push_out(p[0], p[1], z, 0.5);
        let d = (q[0] - p[0]).hypot(q[1] - p[1]);
        if d < 0.02 {
            continue;
        }
        n += 1;
        assert!(d < 60.0, "{p:?} was thrown {d} m away to {q:?}");
        // Any free place found by a plain search must not be clearly nearer.
        for ring in 1..10 {
            let e = d * ring as f32 / 10.0;
            for k in 0..64 {
                let (sin, cos) = (k as f32 / 64.0 * std::f32::consts::TAU).sin_cos();
                let c = [p[0] + sin * e, p[1] + cos * e];
                if city.push_out(c[0], c[1], z, 0.5) == c && d - e > 0.05 {
                    far.push((d - e, p));
                }
            }
        }
    }
    far.sort_by(|a, b| b.0.total_cmp(&a.0));
    println!("{} nearer places, worst {:?}", far.len(), far.first());
    assert!(far.is_empty());
}

/// Replies that hold more foot streets and bridges than any place on earth. What is too much is left out, the town stays.
#[test]
fn made_up_foot_streets_neither_crash_nor_stall() {
    let key = CellKey::at(LAT, LON);
    let f = Frame::new(LAT, LON);
    let deck = |id: usize, nodes: &[i64], p: Vec<[f64; 2]>| json!({"id": format!("osm:way:{id}"), "nodeIds": nodes, "coordinates": p, "highway": "footway", "bridge": true, "level": 1});
    let near = |p: &[[f64; 2]]| p.iter().map(|&p| f.to_geo(p)).collect::<Vec<_>>();
    let ring = |r: f64| {
        let p: Vec<[f64; 2]> = (0..=40).map(|k| (k as f64 * std::f64::consts::TAU / 40.0).sin_cos()).map(|(s, c)| [r * c, r * s]).collect();
        road(&f, 1, &(1..=41).collect::<Vec<i64>>(), &p, "residential")
    };
    let far = |id: usize, k: usize| json!({"id": format!("osm:way:{id}"), "nodeIds": [2 * id, 2 * id + 1], "coordinates": [[LON - 80.0, LAT + 0.4 + k as f64 / 1e4], [LON + 80.0, LAT - 0.4 + k as f64 / 1e4]], "highway": "residential", "oneway": "both", "bridge": false, "level": null});
    let star = |n: usize, long: f64| {
        (0..n).map(|k| deck(100 + k, &[7, 1000 + k as i64], near(&[[0.0, 0.0], [long * (k as f64).cos(), long * (k as f64).sin()]]))).collect::<Vec<_>>()
    };
    let mut r = 9;
    let tangle = |id: usize, r: &mut u64| {
        let p: Vec<[f64; 2]> = (0..2000).map(|_| [rnd(r) * 20.0, rnd(r) * 20.0]).collect();
        deck(id, &(0..2000).map(|k| (id * 10_000 + k) as i64).collect::<Vec<_>>(), near(&p))
    };
    let across = |k: usize| {
        deck(500 + k, &[5000 + 2 * k as i64, 5001 + 2 * k as i64], vec![[LON - 80.0, LAT - 0.4 + k as f64 / 1e4], [LON + 80.0, LAT + 0.4 + k as f64 / 1e4]])
    };
    let lines = |n: usize, by: f64| {
        (0..n)
            .map(|k| {
                road(&f, 10 + k, &[9000 + 2 * k as i64, 9001 + 2 * k as i64], &[[k as f64 * by - 9.0, -300.0], [k as f64 * by - 9.0, 300.0]], "residential")
            })
            .collect::<Vec<_>>()
    };
    let along = |id: usize, y: f64| deck(id, &[2 * id as i64, 2 * id as i64 + 1], near(&[[-450.0, y], [450.0, y]]));
    let zigzag = road(
        &f,
        10,
        &(0..9000).map(|k| 50_000 + k).collect::<Vec<i64>>(),
        &(0..9000).map(|k| [k as f64 * 0.1 - 450.0, (k % 2) as f64 * 40.0 - 20.0]).collect::<Vec<_>>(),
        "residential",
    );
    let on_the_ground = |mut w: Value| {
        w["bridge"] = json!(false);
        w["level"] = Value::Null;
        w
    };
    // Seven by seven places, each with thirty streets and thirty bridges a metre apart.
    let (mut grids, mut over) = (vec![], vec![]);
    for k in 0..49 * 30 {
        let (x, y, by) = ((k / 30 % 7) as f64 * 130.0 - 390.0, (k / 210) as f64 * 130.0 - 390.0, (k % 30) as f64);
        grids.push(road(&f, 20_000 + k, &[2 * k as i64, 2 * k as i64 + 1], &[[x + by, y - 40.0], [x + by, y + 70.0]], "residential"));
        over.push(deck(30_000 + k, &[100_000 + 2 * k as i64, 100_001 + 2 * k as i64], near(&[[x - 40.0, y + by], [x + 70.0, y + by]])));
    }
    // Decks from node to node, five metres apart, over eighteen streets.
    let node = |i: usize, k: usize| (200_000 + i * 100 + k) as i64;
    let web = |id: usize, a: [usize; 2], b: [usize; 2]| {
        deck(id, &[node(a[0], a[1]), node(b[0], b[1])], near(&[a, b].map(|[i, k]| [i as f64 * 5.0 - 20.0, k as f64 * 5.0 - 90.0])))
    };
    let net = (0..1296).flat_map(|n| {
        let (i, k) = (n / 36, n % 36);
        [web(40_000 + 2 * n, [i, k], [i + 1, k]), web(40_001 + 2 * n, [i, k], [i, k + 1])]
    });
    // It passes under a bridge two hundred times and is joined to it, so none of that is a crossing. A thousand more nodes lie elsewhere.
    let mut passes: Vec<[f64; 2]> = (0..200).map(|k| [if k % 2 == 0 { -3.0 } else { 3.0 }, 0.0]).collect();
    passes.extend((0..1000).map(|k| [(k % 200) as f64 * 4.0 - 400.0, 40.0 + (k / 200) as f64 * 14.0]));
    passes.push([0.0, 0.0]);
    let passes = road(&f, 11, &(0..1200).map(|k| 70_000 + k).chain([7]).collect::<Vec<i64>>(), &passes, "residential");
    let mut joined: Vec<[f64; 2]> = (0..300).map(|k| [0.01, if k % 2 == 0 { -0.05 } else { 0.05 }]).collect();
    joined.push([0.0, 0.0]);
    let joined = deck(12, &(0..300).map(|k| 80_000 + k).chain([7]).collect::<Vec<i64>>(), near(&joined));
    // One node in very many places, nine kilometres away.
    let away = |n: usize, y: f64| (0..n).map(|k| [9000.0 + (k % 2) as f64, y]).collect::<Vec<_>>();
    let on_one_node = |id: usize| on_the_ground(deck(id, &[7; 2000], near(&away(2000, id as f64))));
    // Bridges over ten streets lead to a node where 25,000 more begin, each of those in a place of its own.
    let mut hub: Vec<Value> = (0..2_400)
        .map(|k| {
            let (x, y) = ((k % 10) as f64 * 90.0 - 406.0, (k / 10) as f64 * 3.7 - 440.0);
            deck(50_000 + k, &[7, 300_000 + k as i64], near(&[[x, y], [x + 12.0, y]]))
        })
        .collect();
    hub.extend((0..25_000).map(|k| {
        let (x, y) = ((k % 160) as f64 * 35.0 - 2800.0, 1200.0 + (k / 160) as f64 * 14.0);
        deck(60_000 + k, &[7, 400_000 + k as i64], near(&[[x, y], [x + 5.0, y]]))
    }));
    let cases: Vec<(&str, Vec<Value>, Vec<Value>)> = vec![
        ("a bridge joined to a street that passes under it 200 times", vec![passes], vec![joined]),
        ("one node 40,000 times in twenty foot streets", vec![], (0..20).map(|k| on_one_node(20 + k)).collect()),
        ("one node 40,000 times in one street", vec![road(&f, 10, &[7; 40_000], &away(40_000, 0.0), "residential")], vec![]),
        (
            "2,400 bridges that lead to 25,000 more",
            (0..10)
                .map(|k| {
                    road(
                        &f,
                        10 + k,
                        &[9000 + 2 * k as i64, 9001 + 2 * k as i64],
                        &[[k as f64 * 90.0 - 400.0, -460.0], [k as f64 * 90.0 - 400.0, 460.0]],
                        "residential",
                    )
                })
                .collect(),
            hub,
        ),
        ("44,100 crossings of bridges and streets", grids, over),
        ("a web of 2,592 decks over eighteen streets", lines(18, 10.0), net.collect()),
        ("a star of 3,000 bridges over a street round its middle", vec![ring(8.0)], star(3000, 60.0)),
        ("a star of 3,000 short bridges over a street round its middle", vec![ring(8.0)], star(3000, 20.0)),
        ("a star of 12,000 streets", vec![], star(12_000, 60.0).into_iter().enumerate().map(|(k, w)| if k % 2 == 0 { w } else { on_the_ground(w) }).collect()),
        ("bridges of 2,000 points in 20 m over forty streets", lines(40, 0.5), (0..3).map(|k| tangle(20 + k, &mut r)).collect()),
        ("bridges across the world over 500 streets", lines(500, 1.0), (0..8).map(across).collect()),
        ("bridges and streets across the world", (0..40).map(|k| far(10 + k, k)).collect(), (0..8).map(across).collect()),
        ("a street of 9,000 points to and fro under thirty bridges", vec![zigzag], (0..30).map(|k| along(600 + k, k as f64 - 15.0)).collect()),
        ("1,500 bridges over 1,500 streets", lines(1500, 0.6), (0..1500).map(|k| along(9000 + k, k as f64 * 0.6 - 450.0)).collect()),
        ("twenty streets of 2,000 points in 20 m", vec![], (0..20).map(|k| tangle(20 + k, &mut r)).map(on_the_ground).collect()),
        (
            "a hundred bridges of 2,000 points side by side",
            vec![],
            (0..100)
                .map(|k| {
                    deck(
                        20 + k,
                        &(0..2000).map(|i| (k * 10_000 + i) as i64).collect::<Vec<_>>(),
                        near(&(0..2000).map(|i| [i as f64 * 0.3 - 300.0, k as f64 * 2.0]).collect::<Vec<_>>()),
                    )
                })
                .collect(),
        ),
    ];
    for (what, mut roads, foot) in cases {
        roads.push(road(&f, 5, &[31, 32], &[[-200.0, 400.0], [200.0, 400.0]], "primary"));
        let mut reply: Value =
            serde_json::from_slice(&scene(roads, vec![house(&f, 3, &[[90.0, 90.0], [99.0, 90.0], [99.0, 99.0], [90.0, 99.0]], None)])).expect("json");
        reply["data"]["schema"] = json!("arxiviq.scene/3");
        reply["data"]["footways"] = json!(foot);
        let began = Instant::now();
        let mut city = City::default();
        city.add(parse_cell(&mut f.clone(), key, reply.to_string().as_bytes(), None).expect(what));
        let c = city.cell(key).expect("cell");
        assert!(mesh_cell(c, &city).vertices.iter().all(|v| v.pos.iter().all(|p| p.is_finite())), "{what}");
        println!("{what}: {:?}, {} streets, {} foot streets, {:?}", began.elapsed(), c.roads.len(), c.paths.len(), c.notes);
        assert!(began.elapsed().as_secs_f64() < 6.0, "{what} took {:?}", began.elapsed());
        assert!(c.buildings.len() == 1 && !c.roads.is_empty(), "{what}");
        // A bridge that was not looked at to its end is not there, and that is said.
        let said = c.notes.iter().any(|n| n.contains("leading to more than a block can hold"));
        assert_eq!(
            said,
            ["44,100", "a star of 3,000 short", "bridges across the world", "1,500 bridges", "2,400 bridges"].iter().any(|w| what.starts_with(w)),
            "{what}: {:?}",
            c.notes
        );
        assert!(!said || c.paths.iter().all(|p| !p.bridge), "{what}");
    }
}

/// Twice as dense as any place on earth, and still nothing is left out: paths ten metres apart both ways, a street every thirty, ten
/// bridges over all those streets, and a hundred and sixty from one point.
#[test]
fn a_crowded_block_keeps_all_of_its_streets() {
    let key = CellKey::at(LAT, LON);
    let f = Frame::new(LAT, LON);
    let across = |n: usize, by: f64, id: usize, kind: &str| {
        let line = |k: usize, turned: bool| {
            let at = k as f64 * by - 450.0;
            let p = [[-450.0, at], [450.0, at]].map(|p| if turned { [p[1], p[0]] } else { p });
            road(
                &f,
                id + 2 * k + turned as usize,
                &[(10 * id + 4 * k + 2 * turned as usize) as i64, (10 * id + 4 * k + 2 * turned as usize + 1) as i64],
                &p,
                kind,
            )
        };
        (0..n).flat_map(|k| [line(k, false), line(k, true)]).collect::<Vec<_>>()
    };
    let mut reply: Value = serde_json::from_slice(&scene(across(30, 30.0, 1000, "residential"), vec![])).expect("json");
    reply["data"]["schema"] = json!("arxiviq.scene/3");
    let mut foot = across(90, 10.0, 5000, "footway");
    let deck = |id: usize, a: [f64; 2], b: [f64; 2]| json!({"id": format!("osm:way:{id}"), "nodeIds": [if id < 7200 { 7 } else { 80_000 + id }, 90_000 + id], "coordinates": [f.to_geo(a), f.to_geo(b)], "highway": "footway", "bridge": true, "level": 1});
    foot.extend((0..160).map(|k| deck(7000 + k, [5.0, 5.0], [5.0 + 40.0 * (k as f64 * 0.0393).cos(), 5.0 + 40.0 * (k as f64 * 0.0393).sin()])));
    foot.extend((0..10).map(|k| deck(7200 + k, [-445.0, k as f64 * 60.0 - 273.0], [445.0, k as f64 * 60.0 - 273.0])));
    reply["data"]["footways"] = json!(foot);
    let cell = parse_cell(&mut f.clone(), key, reply.to_string().as_bytes(), None).expect("cell");
    assert!(!cell.notes.iter().any(|n| n.contains("a block can hold")), "{:?}", cell.notes);
    let bridges = cell.paths.iter().filter(|p| p.bridge).count();
    let counted = [cell.roads.len(), cell.paths.len() - bridges, bridges];
    assert!(counted[0] >= 40 && counted[1] >= 120 && counted[2] >= 35, "{counted:?} streets, foot streets and bridges, {:?}", cell.notes);
}

/// More streets than a block can hold, once for cars and once on foot. What is left out is said, and it does not depend on the order
/// of the reply, since two blocks that both reach there have to leave out the same.
#[test]
fn what_is_too_much_is_left_out_by_number_and_said() {
    let (key, f) = (CellKey::at(LAT, LON), Frame::new(LAT, LON));
    let line = |id: usize, kind: &str| {
        // All over one spot, each a little further on, so that every one can be told by its place.
        let y = (id % 1000) as f64 * 0.02;
        road(&f, id, &[2 * id as i64, 2 * id as i64 + 1], &[[-300.0, y], [300.0, y]], kind)
    };
    for (kind, note) in [
        ("residential", " streets were left out: more than a block can hold."),
        ("footway", " streets for people on foot were left out: more than a block can hold."),
    ] {
        let ways: Vec<Value> = (0..300).map(|k| line(1000 + k * 7 % 300, kind)).collect();
        let left = |ways: Vec<Value>| {
            let (roads, foot) = if kind == "footway" { (vec![], ways) } else { (ways, vec![]) };
            let mut reply: Value = serde_json::from_slice(&scene(roads, vec![])).expect("json");
            reply["data"]["schema"] = json!("arxiviq.scene/3");
            reply["data"]["footways"] = json!(foot);
            let c = parse_cell(&mut f.clone(), key, reply.to_string().as_bytes(), None).expect("cell");
            let mut at: Vec<i32> = c.roads.iter().chain(&c.paths).map(|r| (r.points[0][1] * 100.0).round() as i32).collect();
            at.sort_unstable();
            at.dedup();
            assert!(c.notes.contains(&format!("{}{note}", 300 - at.len())), "{} are left: {:?}", at.len(), c.notes);
            at
        };
        let (one, other) = (left(ways.clone()), left(ways.into_iter().rev().collect()));
        assert!(one == other, "{kind}: {} and {} are left", one.len(), other.len());
        assert!((50..250).contains(&one.len()) && one[0] == 0, "{kind}: {} are left, the first at {}", one.len(), one[0]);
    }
}

/// Twelve streets begin at one node, and the widest two are the last ones in the reply: the crossing still reaches as far as those.
#[test]
fn a_crossing_reaches_to_the_edge_of_its_widest_street() {
    let (key, f) = (CellKey::at(LAT, LON), Frame::new(LAT, LON));
    let arm = |id: usize, turn: f64, width: f64| {
        let (s, c) = turn.to_radians().sin_cos();
        let mut r = road(&f, id, &[7, 1000 + id as i64], &[[0.0, 0.0], [200.0 * c, 200.0 * s]], "residential");
        r["widthM"] = json!(width);
        r
    };
    let mut streets = vec![arm(100, 0.0, 6.0)];
    streets.extend([30.0, 55.0, 120.0, 150.0, 180.0, 210.0, 240.0, 300.0, 330.0].into_iter().enumerate().map(|(k, turn)| arm(101 + k, turn, 4.0)));
    streets.extend([arm(200, 90.0, 24.0), arm(201, 270.0, 24.0)]);
    let mut city = City::default();
    city.add(parse_cell(&mut f.clone(), key, &scene(streets, vec![]), None).expect("cell"));
    let m = mesh_cell(city.cell(key).expect("cell"), &city);
    let east: Vec<_> = m.vertices.iter().filter(|v| v.normal[3] == 1 && v.data[1] == 300 && v.pos[0] > 40.0 && v.pos[0] < 100.0).collect();
    assert!(!east.is_empty());
    for v in east {
        // The street's other end, 200 m out, counts as well.
        assert!((v.data[3] as f32 / 10.0 - (v.pos[0] - 12.0).min(200.0 - v.pos[0])).abs() < 0.15, "{:?} is {} dm from the crossing", v.pos, v.data[3]);
    }
}

/// The nearest wall counts, wherever it stands along a street. One that is mapped as very narrow is told as well when it runs through a house.
#[test]
fn a_street_is_as_wide_as_its_narrowest_gap() {
    let key = CellKey::at(LAT, LON);
    let f = Frame::new(LAT, LON);
    let square = |id: usize, x: f64, y: [f64; 2]| house(&f, id, &[[x, y[0]], [x + 20.0, y[0]], [x + 20.0, y[1]], [x, y[1]]], Some(9.0));
    let look = |width: Option<f64>, houses: Vec<Value>| {
        let mut r = road(&f, 1, &[1, 2], &[[-100.0, 0.0], [100.0, 0.0]], "primary");
        r["widthM"] = json!(width);
        let cell = parse_cell(&mut f.clone(), key, &scene(vec![r], houses), None).expect("cell");
        let told: Vec<String> = cell.notes.iter().filter(|n| n.contains("stretch")).cloned().collect();
        (cell.roads[0].half_width, told)
    };
    let narrowed = "1 street stretches were narrowed to fit between buildings.".to_string();
    let tight = "1 street stretches run closer than 2.4 m to a mapped building or through one.".to_string();
    // First 2.9 m from the middle, further on 2.7 m; then both on the same stretch, one on each side.
    for (second, y) in [(40.0, [2.7, 20.0]), (-60.0, [-20.0, -2.7])] {
        let (half, told) = look(None, vec![square(10, -60.0, [2.9, 20.0]), square(11, second, y)]);
        assert!((half - 2.6).abs() < 0.02, "{half}");
        assert_eq!(told, [narrowed.clone()]);
    }
    for width in [3.0, 4.0, 4.8, 9.0] {
        let (half, told) = look(Some(width), vec![square(10, 40.0, [-10.0, 10.0])]);
        assert!((half - (width as f32 / 2.0).min(2.4)).abs() < 1e-3, "{half}");
        assert_eq!(told, [narrowed.clone(), tight.clone()], "{width} m wide");
    }
    // A very wide street, and a house 12 m from its middle.
    let (half, _) = look(Some(30.0), vec![square(10, 40.0, [12.0, 30.0])]);
    assert!((half - 11.9).abs() < 0.02, "{half}");
}

/// Twenty bridges over a hundred streets each are left out. Ten over one street elsewhere stay.
#[test]
fn a_bridge_over_too_much_takes_no_other_with_it() {
    let key = CellKey::at(LAT, LON);
    let f = Frame::new(LAT, LON);
    let street = |id: usize, x: f64| road(&f, id, &[2 * id as i64, 2 * id as i64 + 1], &[[x, -300.0], [x, 300.0]], "residential");
    let deck = |id: usize, x: [f64; 2], y: f64| json!({"id": format!("osm:way:{id}"), "nodeIds": [2 * id, 2 * id + 1], "coordinates": x.map(|x| f.to_geo([x, y])), "highway": "footway", "bridge": true, "level": 1});
    let streets: Vec<Value> = (0..100).map(|k| street(100 + k, k as f64 * 2.0)).chain([street(300, -150.0)]).collect();
    let mut reply: Value = serde_json::from_slice(&scene(streets, vec![])).expect("json");
    reply["data"]["schema"] = json!("arxiviq.scene/3");
    let long = (0..20).map(|k| deck(1000 + k, [-60.0, 260.0], k as f64 * 10.0 - 250.0));
    reply["data"]["footways"] = json!(long.chain((0..10).map(|k| deck(2000 + k, [-210.0, -90.0], k as f64 * 20.0))).collect::<Vec<_>>());
    let cell = parse_cell(&mut f.clone(), key, reply.to_string().as_bytes(), None).expect("cell");
    assert!(cell.notes.iter().any(|n| n.starts_with("20 foot bridges were left out: crossing")), "{:?}", cell.notes);
    let bridges = cell.paths.iter().filter(|p| p.bridge).count();
    assert!(bridges == 10, "{bridges} bridges, {:?}", cell.notes);
}

#[test]
fn hostile_replies_neither_crash_nor_stall() {
    let key = CellKey::at(LAT, LON);
    let f = Frame::new(LAT, LON);
    let time = |what: &str, s: Vec<u8>, t: Option<Vec<u8>>| {
        let began = Instant::now();
        let mut f = f;
        let cell = parse_cell(&mut f, key, &s, t.as_deref());
        let r = cell.map(|c| {
            let mut city = City::default();
            city.add(c);
            let c = city.cell(key).expect("cell");
            let m = mesh_cell(c, &city);
            assert!(m.vertices.iter().all(|v| v.pos.iter().chain(&v.uv).all(|p| p.is_finite())));
            (c.buildings.len(), c.roads.len(), m.indices.len() / 3, c.notes.clone())
        });
        println!("{what}: {:?} {r:?}", began.elapsed());
        assert!(began.elapsed().as_secs_f64() < 6.0, "{what} took {:?}", began.elapsed());
        r
    };
    let sq = |x: f64, y: f64, s: f64| [[x, y], [x + s, y], [x + s, y + s], [x, y + s]];
    let world = json!({"id": "osm:way:1", "nodeIds": [1, 2, 3], "coordinates": [[-180.0, -90.0], [LON, LAT], [180.0, 90.0]], "highway": "primary", "oneway": "both", "bridge": false, "level": null});
    let r = time(
        "a street across the world",
        scene(vec![world.clone(), road(&f, 2, &[2, 4], &[[0.0, 0.0], [90.0, 0.0]], "residential")], vec![house(&f, 3, &sq(20.0, 20.0, 10.0), None)]),
        None,
    );
    assert!(r.is_ok());
    let zigzag = road(&f, 1, &[1, 2, 3, 4, 5], &[[0.0, 0.0], [200.0, 0.0], [9e5, 9e5], [9e5, 8e5], [-9e5, 9e5]], "primary");
    assert!(time("sharp bends far away", scene(vec![zigzag], vec![]), None).is_ok());
    let mut bridge = world;
    bridge["bridge"] = json!(true);
    bridge["level"] = json!(3);
    assert!(time("a bridge across the world", scene(vec![bridge], vec![]), None).is_ok());
    let wide: Vec<Value> = (0..4).map(|k| house(&f, k + 1, &sq([-19000.0, 19000.0][k % 2], [-19000.0, 19000.0][k / 2], 12.0), None)).collect();
    assert!(time("houses far apart", scene(vec![], wide), None).is_ok());
    let star: Vec<[f64; 2]> = (0..4000)
        .map(|k| {
            let a = k as f64 / 4000.0 * std::f64::consts::TAU;
            let r = 200.0 + 60.0 * (a * 300.0).sin();
            [r * a.cos(), r * a.sin()]
        })
        .collect();
    assert!(time("a building with 4000 corners", scene(vec![], vec![house(&f, 1, &star, None)]), None).is_ok());
    let empty = terrain(&f, key, 33, 10.0, |_, _| None);
    let r = time("terrain with no heights", scene(vec![], vec![house(&f, 1, &sq(0.0, 0.0, 10.0), None)]), Some(empty)).expect("a flat cell");
    assert!(r.0 == 1 && r.3.iter().any(|n| n.contains("flat")));
    let lone = terrain(&f, key, 200, 10.0, |x, y| (x.hypot(y) < 4.0).then_some(150.0));
    assert!(time("terrain with one height", scene(vec![], vec![]), Some(lone)).is_ok());
    let spoke: Vec<Value> = (0..60)
        .map(|k| {
            let a = k as f64 * 0.1047;
            road(&f, k + 1, &[1, k as i64 + 2], &[[0.0, 0.0], [80.0 * a.cos(), 80.0 * a.sin()]], "primary")
        })
        .collect();
    assert!(time("sixty streets at one crossing", scene(spoke, vec![]), None).is_ok());
    let near: Vec<Value> =
        (0..40).map(|k| road(&f, k + 1, &[2 * k as i64 + 1, 2 * k as i64 + 2], &[[-60.0, k as f64 * 0.01], [60.0, k as f64 * -0.013]], "primary")).collect();
    assert!(time("40 streets on top of each other", scene(near, vec![]), None).is_ok());
}

/// The ground must stay under a deck that leaves a hillside, across its whole width.
#[test]
fn a_bridge_on_a_hillside_is_not_buried() {
    let key = CellKey::at(LAT, LON);
    let mut f = Frame::new(LAT, LON);
    let t = terrain(&f, key, 129, 30.0, |x, y| Some(100.0 + 0.15 * y + 0.02 * x));
    let mut deck = road(&f, 2, &[2, 3], &[[-60.0, 0.0], [60.0, 0.0]], "primary");
    deck["bridge"] = json!(true);
    deck["level"] = json!(1);
    let ends = [road(&f, 1, &[1, 2], &[[-160.0, 0.0], [-60.0, 0.0]], "primary"), road(&f, 3, &[3, 4], &[[60.0, 0.0], [160.0, 0.0]], "primary")];
    let mut city = City::default();
    city.add(parse_cell(&mut f, key, &scene([vec![deck], ends.to_vec()].concat(), vec![]), Some(&t)).expect("cell"));
    let m = mesh_cell(city.cell(key).expect("cell"), &city);
    let mut worst = (f64::MIN, [0.0; 2]);
    for i in 0..60 {
        for v in [-5.5, -3.0, 0.1, 3.0, 5.5] {
            let x = -59.1 + 2.0 * i as f64;
            let (g, r) = (top(&m, 0, x, v).expect("ground"), top(&m, 1, x, v).expect("deck"));
            if g - r > worst.0 {
                worst = (g - r, [x, v]);
            }
        }
    }
    assert!(worst.0 < -0.02, "the ground stands {} m above the deck at {:?}", worst.0, worst.1);
}

/// Random streets, houses and hills: nothing may stand above a carriageway and all numbers stay sound.
#[test]
fn random_towns_hold_together() {
    let key = CellKey::at(LAT, LON);
    let mut r = 0x5151_7777;
    for round in 0..12 {
        let mut f = Frame::new(LAT, LON);
        let steep = round as f64 * 1.5;
        let (p, q) = (0.02 + rnd(&mut r) * 0.04, 0.02 + rnd(&mut r) * 0.04);
        let t = terrain(&f, key, 129, 30.0, |x, y| {
            Some(100.0 + steep * (x * p).sin() + steep * (y * q).cos() + rnd(&mut (((x * 97.0 + y * 13.0) as i64 as u64) | 1)) * 0.3)
        });
        let nodes: Vec<[f64; 2]> = (0..60).map(|_| [rnd(&mut r) * 900.0 - 450.0, rnd(&mut r) * 800.0 - 400.0]).collect();
        let kinds = ["motorway", "primary", "secondary", "tertiary", "residential", "service", "footway"];
        let mut roads = Vec::new();
        for id in 0..70 {
            let mut at = (rnd(&mut r) * 60.0) as usize;
            let (mut n, mut c) = (vec![at as i64 + 1], vec![nodes[at]]);
            for _ in 0..3 {
                let near = (0..60)
                    .filter(|&k| !n.contains(&(k as i64 + 1)))
                    .min_by(|&a, &b| {
                        let d = |k: usize| (nodes[k][0] - nodes[at][0]).hypot(nodes[k][1] - nodes[at][1]) * (0.5 + ((k * 7 + id) % 5) as f64);
                        d(a).total_cmp(&d(b))
                    })
                    .expect("node");
                at = near;
                n.push(at as i64 + 1);
                c.push(nodes[at]);
            }
            let mut v = road(&f, id + 1, &n, &c, kinds[id % 7]);
            if id % 9 == 0 {
                v["bridge"] = json!(true);
                v["level"] = json!(1 + id % 2);
            }
            roads.push(v);
        }
        let houses = (0..60)
            .map(|k| {
                let (x, y, a, n) = (rnd(&mut r) * 900.0 - 450.0, rnd(&mut r) * 800.0 - 400.0, rnd(&mut r) * 6.0, 3 + (rnd(&mut r) * 9.0) as usize);
                let ring: Vec<[f64; 2]> = (0..n)
                    .map(|i| {
                        let b = a + i as f64 / n as f64 * std::f64::consts::TAU;
                        let d = 6.0 + rnd(&mut r) * 20.0;
                        [x + d * b.cos(), y + d * b.sin()]
                    })
                    .collect();
                house(&f, k + 1, &ring, (k % 2 == 0).then_some(3.0 + rnd(&mut r) * 60.0))
            })
            .collect();
        let cell = parse_cell(&mut f, key, &scene(roads, houses), Some(&t)).expect("cell");
        let mut city = City::default();
        city.add(cell);
        let c = city.cell(key).expect("cell");
        let m = mesh_cell(c, &city);
        assert!(m.vertices.iter().all(|v| v.pos.iter().chain(&v.uv).all(|p| p.is_finite())) && m.indices.iter().all(|&i| (i as usize) < m.vertices.len()));
        let (mut over, mut open) = (f64::MIN, 0);
        let mut offs = Vec::new();
        for w in c.roads.iter().filter(|r| !r.bridge).step_by(4).flat_map(|r| r.points.windows(2)) {
            let (x, y) = ((w[0][0] * 0.57 + w[1][0] * 0.43) as f64, (w[0][1] * 0.57 + w[1][1] * 0.43) as f64);
            let Some(z) = top(&m, 1, x, y) else {
                open += 1;
                continue;
            };
            let g = (c.ground(x as f32, y as f32) + ROAD_LIFT) as f64;
            let o = top(&m, 0, x, y).map_or(f64::MIN, |g| g - z);
            over = over.max(o);
            offs.push((z - g).abs());
        }
        offs.sort_by(f64::total_cmp);
        // The rest of the samples lie under or on a bridge.
        let usual = offs[offs.len() / 2];
        println!(
            "round {round}: {} triangles, {} samples, {open} open, ground over street {over:.3}, usual gap to the ground {usual:.3}",
            m.indices.len() / 3,
            offs.len()
        );
        assert!(usual < 0.02);
        assert!(over < 0.0 && open == 0, "round {round}: {over} {open}");
    }
}
