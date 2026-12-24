//! Times on big cells kept outside the repository. Give scenes as `name:cx:cy:path;name:cx:cy:path|ground path` in
//! UNI_SCENES (soft invented hills where no ground is named), then
//! cargo test --release -p uni-city --test heavy -- --ignored --nocapture
use std::time::Instant;
use uni_city::*;

/// 117 by 117 samples, eight beyond the cell on each side, over soft invented hills.
fn terrain(key: CellKey) -> Vec<u8> {
    let [w, s, e, n] = key.bounds();
    let (dx, dy) = ((e - w) / 100.0, (n - s) / 100.0);
    let mut z = Vec::new();
    for j in 0..117 {
        for i in 0..117 {
            let (x, y) = (i as f64 * 0.09, j as f64 * 0.09);
            z.push(format!("{:.2}", 20.0 + 4.0 * (x * 0.8).sin() + 3.0 * (y * 0.9).cos() + 0.4 * (x * 5.0).sin() * (y * 4.0).sin()));
        }
    }
    let b = [w - 8.0 * dx, s - 8.0 * dy, e + 8.0 * dx, n + 8.0 * dy];
    format!(r#"{{"data":{{"schema":"arxiviq.terrain/1","status":"ready","grid":{{"width":117,"height":117,"bbox":{b:?},"elevationsM":[{}]}}}}}}"#, z.join(","))
        .into_bytes()
}

/// What must hold in any place: nothing stands or walks in the water, on a carriageway or in a house, and streets are dry.
fn sound(city: &City, key: CellKey) {
    let cell = city.cell(key).expect("a cell");
    for p in &cell.props {
        let [x, y, z] = p.pos;
        assert!(p.pos.iter().all(|v| v.is_finite()) && city.water(x, y).is_none() && city.inside_building(x, y).is_none(), "{p:?}");
        let clear = cell.roads.iter().filter(|r| !r.tunnel && !r.bridge).all(|r| {
            r.points.windows(2).all(|w| {
                let (d, o) = ([w[1][0] - w[0][0], w[1][1] - w[0][1]], [x - w[0][0], y - w[0][1]]);
                let t = ((o[0] * d[0] + o[1] * d[1]) / (d[0] * d[0] + d[1] * d[1]).max(1e-9)).clamp(0.0, 1.0);
                (o[0] - d[0] * t).hypot(o[1] - d[1] * t) > r.half_width
            })
        });
        assert!(clear, "on a carriageway: {p:?}");
        assert!((z - city.ground(x, y).expect("in the cell")).abs() < 0.5, "{p:?} floats");
    }
    for r in cell.roads.iter().filter(|r| !r.tunnel && !r.bridge) {
        for p in &r.points {
            assert!(city.water(p[0], p[1]).is_none(), "water on street {:?}", r.nodes);
        }
    }
    let [w, s, e, n] = cell.area.bounds;
    let (mut far, mut wet, mut slow) = (0.0f32, 0, 0.0f64);
    for k in 0..4000 {
        let (x, y) = (w + (e - w) * (k as f32 * 0.618_034).fract(), s + (n - s) * (k as f32 * 0.754_877_7).fract());
        let z = city.water(x, y).or(city.ground(x, y)).expect("in the cell");
        let t = Instant::now();
        let q = city.push_out(x, y, z, 0.3);
        slow = slow.max(t.elapsed().as_secs_f64() * 1e3);
        far = far.max((q[0] - x).hypot(q[1] - y));
        // From near the edge nothing free is nearer; looked for in 32 directions. Deep starts only get a near one.
        let d = (q[0] - x).hypot(q[1] - y);
        for i in (0..32).filter(|_| (0.05..2.5).contains(&d)) {
            let (sin, cos) = (i as f32 * core::f32::consts::TAU / 32.0).sin_cos();
            let near = [x + cos * (d * 0.8 - 0.02), y + sin * (d * 0.8 - 0.02)];
            assert!(city.push_out(near[0], near[1], z, 0.3) != near, "from {x} {y} {z}: {near:?} is nearer than {q:?}");
        }
        wet += usize::from(city.in_water(q[0], q[1], z) || city.inside_building(q[0], q[1]).is_some_and(|roof| roof > z + 0.5));
    }
    println!("  pushed out of 4000 places: furthest {far:.0} m, {wet} still in water or a wall, slowest {slow:.2} ms");
}

#[test]
#[ignore = "a measurement on files outside the repository, named in UNI_SCENES"]
fn big_cells() {
    let list = std::env::var("UNI_SCENES").expect("UNI_SCENES names the scenes");
    for entry in list.split(';') {
        let mut parts = entry.splitn(4, ':');
        let mut next = || parts.next().expect("name:cx:cy:path");
        let (name, cx, cy, path) = (next(), next().parse().expect("cx"), next().parse().expect("cy"), next());
        let (path, ground) = path.split_once('|').map_or((path, None), |(p, g)| (p, Some(g)));
        let (key, scene) = (CellKey { cx, cy }, std::fs::read(path).expect("a scene"));
        let land = ground.map_or_else(|| terrain(key), |g| std::fs::read(g).expect("a ground"));
        let [lat, lon] = key.centre();
        let mut best = [f64::MAX; 4];
        let mut last = String::new();
        for _ in 0..5 {
            let mut frame = Frame::new(lat, lon);
            let t = Instant::now();
            let cell = parse_cell(&mut frame, key, &scene, Some(&land)).expect("a cell");
            let parse = t.elapsed().as_secs_f64() * 1e3;
            let notes = cell.notes.clone();
            let mut city = City::default();
            let t = Instant::now();
            city.add(cell);
            let add = t.elapsed().as_secs_f64() * 1e3;
            let t = Instant::now();
            let mesh = mesh_cell(city.cell(key).expect("a cell"), &city);
            let made = t.elapsed().as_secs_f64() * 1e3;
            for (b, v) in best.iter_mut().zip([parse, add, made, parse + add + made]) {
                *b = b.min(v);
            }
            let mut kinds = [0; 8];
            mesh.indices.as_chunks::<3>().0.iter().for_each(|i| kinds[mesh.vertices[i[0] as usize].normal[3] as usize] += 1);
            assert!(mesh.indices.len() / 3 < 400_000);
            sound(&city, key);
            let cell = city.cell(key).expect("a cell");
            let props = [30.0, 31.0, 32.0, 40.0, 41.0].map(|k| cell.props.iter().filter(|p| p.kind == k).count());
            let share = |c: usize| {
                cell.cover.as_ref().map_or(0.0, |m| m.iter().skip(c).step_by(4).map(|&v| f64::from(v)).sum::<f64>() / (2.55 * (COVER * COVER) as f64))
            };
            println!("  props {props:?}, {} crossings with signals, cover % {:.1?}, water {}", cell.crossings.len(), [0, 1, 2, 3].map(share), cell.has_water());
            last = format!("{} triangles, {} vertices, by kind {kinds:?}\n  {notes:?}", mesh.indices.len() / 3, mesh.vertices.len());
        }
        println!("{name}: parse {:.1} add {:.1} mesh {:.1} all {:.1} ms; {last}", best[0], best[1], best[2], best[3]);
    }
}
