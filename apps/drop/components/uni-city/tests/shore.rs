//! Water, ground cover, trees, signals and lamps on a made-up coast.
mod scene3;
use scene3::*;
use uni_city::*;

struct Dice(u64);
impl Dice {
    fn next(&mut self) -> f64 {
        self.0 = self.0.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
        ((self.0 >> 33) as f64) / f64::from(1u32 << 31)
    }
    fn within(&mut self, a: f64, b: f64) -> f64 {
        a + (b - a) * self.next()
    }
}
/// The cell and all round it. Rows further north have cells of another width.
fn nine(l: &Land) -> [CellKey; 9] {
    [(0, 0), (1, 0), (0, -1), (-1, 0), (0, 1), (1, 1), (-1, -1), (1, -1), (-1, 1)].map(|(x, y)| {
        let [lat, lon] = l.key.centre();
        CellKey::at(lat + 0.009 * f64::from(y), lon + (l.key.bounds()[2] - l.key.bounds()[0]) * f64::from(x))
    })
}
fn mesh(city: &City, key: CellKey) -> Mesh {
    mesh_cell(city.cell(key).expect("a cell"), city)
}
fn corners<'a>(m: &'a Mesh, kinds: &'a [i8]) -> impl Iterator<Item = [Vertex; 3]> + 'a {
    m.indices.as_chunks::<3>().0.iter().map(|t| t.map(|i| m.vertices[i as usize])).filter(|t| kinds.contains(&t[0].normal[3]))
}

#[test]
fn neighbours_meet_at_water_and_ground() {
    let l = shore_land();
    let mut keys = nine(&l);
    for _ in 0..2 {
        let city = l.city(&keys);
        let [w, s, e, n] = city.cell(l.key).expect("a cell").area.bounds;
        let (mut wet, mut apart) = (0, 0);
        for (a, b, out) in
            [([e, s], [e, n], [0.004f32, 0.0f32]), ([w, s], [w, n], [0.004, 0.0]), ([w, s], [e, s], [0.0, 0.004]), ([w, n], [e, n], [0.0, 0.004])]
        {
            for k in 1..4000 {
                let t = k as f32 / 4000.0;
                let p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
                let (p, q) = ([p[0] - out[0], p[1] - out[1]], [p[0] + out[0], p[1] + out[1]]);
                let ground = [p, q].map(|p| city.ground(p[0], p[1]).unwrap_or_else(|| panic!("{p:?} {:?}", keys.map(|k| city.cell(k).unwrap().area.bounds))));
                // Here the row to the north has wider cells, so other corners: between them the ground is only as alike as
                // the survey is even, and this one is made to jump by metres where the water starts.
                let other = b[1] == n && a[1] == n;
                let by_water = (-10..=10).any(|d| city.water(p[0] + d as f32 * 1.6, p[1]).is_some());
                let most = match (other, by_water) {
                    // 0.106 at most here; with an even survey over the water 0.009.
                    (true, true) => 0.12,
                    _ => 0.02,
                };
                assert!((ground[0] - ground[1]).abs() < most, "ground {ground:?} at {p:?}");
                match (city.water(p[0], p[1]), city.water(q[0], q[1])) {
                    (Some(a), Some(b)) => {
                        wet += 1;
                        assert!((a - b).abs() < 0.02, "water {a} and {b} at {p:?}");
                    }
                    (None, None) => {}
                    _ => apart += 1,
                }
            }
        }
        assert!(wet > 3000 && apart < 12, "{wet} places in water on both sides, {apart} on one");
        // What is drawn is what the questions answer.
        for key in keys {
            for v in corners(&mesh(&city, key), &[6]).flatten().step_by(7) {
                let c = city.cell(key).expect("a cell").area.bounds;
                if v.pos[2] < -50.0 || v.pos[0] <= c[0] || v.pos[0] >= c[2] || v.pos[1] <= c[1] || v.pos[1] >= c[3] {
                    continue;
                }
                if let Some(z) = city.water(v.pos[0], v.pos[1]) {
                    assert!((z - v.pos[2]).abs() < 0.02 || v.normal[2] < 100, "drawn at {:?}, said to be {z}", v.pos);
                }
            }
        }
        keys.reverse();
    }
}

#[test]
fn water_lies_below_its_shore_and_never_on_a_street() {
    let l = shore_land();
    let city = l.city(&nine(&l));
    let mut shores = 0;
    for i in -900..900 {
        for j in -900..900 {
            let p = [i as f32 * 0.7, j as f32 * 0.7];
            let Some(z) = city.water(p[0], p[1]) else { continue };
            for q in [[p[0] + 0.7, p[1]], [p[0], p[1] + 0.7], [p[0] - 0.7, p[1]], [p[0], p[1] - 0.7]] {
                if city.water(q[0], q[1]).is_none() {
                    shores += 1;
                    let ground = city.ground(q[0], q[1]).unwrap_or_else(|| panic!("nothing at {q:?}"));
                    assert!(z < ground + 0.02, "water at {z} over the ground at {ground}, {q:?}");
                }
            }
        }
    }
    assert!(shores > 3000);
    // The street without a bridge and the pier can be driven from end to end.
    for (a, b) in [([FORD_X, 90.0], [FORD_X, -195.0]), ([225.0, PIER_Y], [429.0, PIER_Y]), ([BRIDGE_X, 90.0], [BRIDGE_X, -290.0])] {
        let mut last: Option<f32> = None;
        for k in 0..=1000 {
            let t = f64::from(k) / 1000.0;
            let p = [(a[0] + (b[0] - a[0]) * t) as f32, (a[1] + (b[1] - a[1]) * t) as f32];
            let z = city.surface(p[0], p[1], last.unwrap_or(20.0)).expect("loaded");
            assert!(!city.in_water(p[0], p[1], z), "{p:?} is under water");
            assert_eq!(city.push_out(p[0], p[1], z, 1.2), p, "no room on the street at {p:?}");
            assert!(last.is_none_or(|l| (l - z).abs() < 0.16), "a step from {last:?} to {z} at {p:?}");
            last = Some(z);
        }
    }
    assert!(city.water(BRIDGE_X as f32, -115.0).is_some(), "the river runs on under the bridge");
    assert!(city.water(-30.0, -114.0).is_none() && city.water(-30.0, -140.0).is_some(), "the island is dry");
}

/// Looks down on the banks from all sides: what is seen first has to be a front, not the back of something through a hole.
#[test]
fn nothing_shows_through_the_banks() {
    let l = shore_land();
    let city = l.city(&nine(&l));
    let m = mesh(&city, l.key);
    let [w, s, e, n] = city.cell(l.key).expect("a cell").area.bounds;
    const SIZE: f32 = 6.0;
    let wide = ((e - w) / SIZE) as usize + 3;
    let bin = |v: f32, lo: f32| (((v - lo) / SIZE).floor() + 1.0).clamp(0.0, wide as f32 - 1.0) as usize;
    let mut bins = vec![Vec::new(); wide * wide];
    let tris: Vec<_> = m.indices.as_chunks::<3>().0.iter().map(|t| t.map(|i| m.vertices[i as usize].pos)).collect();
    for (k, t) in tris.iter().enumerate() {
        let ends = |a: usize| t.iter().fold((f32::MAX, f32::MIN), |b, p| (b.0.min(p[a]), b.1.max(p[a])));
        let ((x0, x1), (y0, y1)) = (ends(0), ends(1));
        for j in bin(y0, s)..=bin(y1, s) {
            for i in bin(x0, w)..=bin(x1, w) {
                bins[j * wide + i].push(k);
            }
        }
    }
    let mut dice = Dice(5);
    let (mut looked, mut holes) = (0, Vec::new());
    while looked < 40_000 {
        let p = [dice.within(f64::from(w) + 20.0, f64::from(e) - 20.0) as f32, dice.within(f64::from(s) + 20.0, f64::from(n) - 20.0) as f32];
        let near = |r: f32| {
            (0..8).any(|k| {
                let a = k as f32 * 0.785;
                city.water(p[0] + r * a.cos(), p[1] + r * a.sin()).is_some() != city.water(p[0], p[1]).is_some()
            })
        };
        // Under the bridge the look would start inside its deck.
        if !near(1.5) && !near(4.0) || (f64::from(p[0]) - BRIDGE_X).abs() < 12.0 {
            continue;
        }
        looked += 1;
        let (turn, z) = (dice.within(0.0, std::f64::consts::TAU) as f32, city.water(p[0], p[1]).or(city.ground(p[0], p[1])).expect("loaded"));
        let down = -dice.within(0.35, 3.0) as f32;
        let d = [turn.cos(), turn.sin(), down];
        // From 3 m over the place, at most 9 m on.
        let o = [p[0], p[1], z + 3.0];
        let mut seen: Option<(f32, bool)> = None;
        let mut asked: Vec<usize> = (0..=6)
            .flat_map(|k| {
                let t = k as f32 * 2.0;
                bins[bin(o[1] + d[1] * t, s) * wide + bin(o[0] + d[0] * t, w)].iter().copied()
            })
            .collect();
        asked.sort_unstable();
        asked.dedup();
        for k in asked {
            let [a, b, c] = tris[k];
            let sub = |a: [f32; 3], b: [f32; 3]| [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
            let cross = |a: [f32; 3], b: [f32; 3]| [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
            let dot = |a: [f32; 3], b: [f32; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
            let (u, v) = (sub(b, a), sub(c, a));
            let q = cross(d, v);
            let det = dot(u, q);
            if det.abs() < 1e-9 {
                continue;
            }
            let r = sub(o, a);
            let (f, g) = (dot(r, q) / det, dot(d, cross(r, u)) / det);
            let t = dot(v, cross(r, u)) / det;
            if f >= -1e-4 && g >= -1e-4 && f + g <= 1.0002 && t > 0.0 && seen.is_none_or(|s| t < s.0) {
                seen = Some((t, det > 0.0));
            }
        }
        // Rays that leave the looked-at stretch are no hole.
        match seen {
            Some((_, true)) => {}
            Some((t, false)) => holes.push((p, d, t)),
            None if 5.5 / -down < 12.0 => holes.push((p, d, -1.0)),
            None => {}
        }
    }
    assert!(holes.is_empty(), "{} of {looked} looks went through a hole: {:?}", holes.len(), &holes[..holes.len().min(8)]);
}

#[test]
fn nobody_walks_or_drives_into_the_water() {
    let l = shore_land();
    let city = l.city(&nine(&l));
    let mut dice = Dice(11);
    let mut over = 0;
    for walker in 0..60 {
        let r = if walker % 3 == 0 { 1.0 } else { 0.35 };
        let mut p = if walker % 4 == 0 { [BRIDGE_X as f32, -115.0] } else { [dice.within(-450.0, 450.0) as f32, dice.within(-450.0, 450.0) as f32] };
        let mut z = city.surface(p[0], p[1], 20.0).expect("loaded");
        p = city.push_out(p[0], p[1], z, r);
        let mut turn = dice.within(0.0, std::f64::consts::TAU);
        for _ in 0..4000 {
            turn += dice.within(-0.3, 0.3);
            let step = dice.within(0.02, 0.5);
            let q = [p[0] + (turn.sin() * step) as f32, p[1] + (turn.cos() * step) as f32];
            let q = city.push_out(q[0], q[1], z, r);
            let Some(up) = city.surface(q[0], q[1], z) else {
                turn += 3.0;
                continue;
            };
            assert!(!city.in_water(q[0], q[1], up), "walker {walker} at {q:?}, height {up}, from {p:?}, height {z}");
            assert!((q[0] - p[0]).hypot(q[1] - p[1]) < 2.0, "thrown from {p:?} to {q:?}");
            over += usize::from(city.water(q[0], q[1]).is_some());
            (p, z) = (q, up);
        }
    }
    assert!(over > 100, "nobody was ever on the bridge");
}

#[test]
fn whoever_starts_in_the_water_gets_ashore() {
    let l = shore_land();
    let city = l.city(&nine(&l));
    let mut dice = Dice(3);
    let mut wet = 0;
    for _ in 0..6000 {
        let p = [dice.within(-450.0, 1400.0) as f32, dice.within(-1400.0, 1400.0) as f32];
        let Some(z) = city.water(p[0], p[1]) else { continue };
        wet += 1;
        let q = city.push_out(p[0], p[1], z, 0.35);
        assert!(!city.in_water(q[0], q[1], z) && city.inside_building(q[0], q[1]).is_none(), "{p:?} to {q:?}");
        assert_eq!(city.push_walls(p[0], p[1], z, 0.35), p, "walls alone do not mind");
        // Flying high over it is no swim.
        assert_eq!(city.push_out(p[0], p[1], z + 30.0, 0.35), p);
    }
    assert!(wet > 1500);
}

#[test]
fn middle_of_the_water_knows_how_far_the_shore_is() {
    let l = shore_land();
    let city = l.city(&nine(&l));
    let m = mesh(&city, l.key);
    let mut river_middle = 0;
    for t in corners(&m, &[6]) {
        for (a, b) in [(0, 1), (1, 2), (2, 0)] {
            let far = (t[a].pos[0] - t[b].pos[0]).hypot(t[a].pos[1] - t[b].pos[1]);
            assert!(far < 16.0, "an edge of {far} m");
        }
        for v in t {
            assert!(v.uv == [v.pos[0], v.pos[1]] && v.data[1..] == [0; 3]);
            let (x, y) = (f64::from(v.pos[0]), f64::from(v.pos[1]));
            if (y - river(x)).abs() < 3.0 && (-160.0..-90.0).contains(&x) {
                river_middle += 1;
                assert!((200..=290).contains(&v.data[0]), "{} dm in the middle of the river", v.data[0]);
            }
        }
    }
    assert!(river_middle > 20);
    // A stream has a shore on both sides of every triangle, and still a middle.
    let stream = corners(&m, &[6]).flatten().filter(|v| v.pos[0] < -365.0 && (-300.0..-160.0).contains(&v.pos[1]) && v.data[0] > 4).count();
    assert!(stream > 10, "the stream is all shore");
}

#[test]
fn props_stand_clear_and_look_natural() {
    let l = shore_land();
    let city = l.city(&nine(&l));
    let mut paints = std::collections::HashSet::new();
    let (mut trees, mut lamps) = (0, 0);
    for cell in city.cells() {
        let again = l.city(&[cell.key]);
        let same = again
            .cell(cell.key)
            .expect("a cell")
            .props
            .iter()
            .zip(&cell.props)
            .all(|(a, b)| a.pos[..2] == b.pos[..2] && a.paint == b.paint && a.kind == b.kind);
        assert!(same, "other trees when the cell is alone");
        for p in &cell.props {
            let [x, y, z] = p.pos;
            assert!(city.water(x, y).is_none() && city.inside_building(x, y).is_none(), "{p:?}");
            assert!((city.surface(x, y, z + 0.3).expect("loaded") - z).abs() < 0.02, "{p:?} does not stand on the ground");
            for r in cell.roads.iter().filter(|r| !r.bridge && !r.tunnel) {
                for w in r.points.windows(2) {
                    let (d, o) = ([w[1][0] - w[0][0], w[1][1] - w[0][1]], [x - w[0][0], y - w[0][1]]);
                    let t = ((o[0] * d[0] + o[1] * d[1]) / (d[0] * d[0] + d[1] * d[1])).clamp(0.0, 1.0);
                    assert!((o[0] - d[0] * t).hypot(o[1] - d[1] * t) > r.half_width, "in a carriageway: {p:?}");
                }
            }
            if [kind::BROAD, kind::NEEDLE, kind::PALM].contains(&p.kind) {
                trees += 1;
                paints.insert(p.paint);
                let [r, g, b, a] = p.paint.to_le_bytes();
                assert!(g > b && g >= r && g - b > 14 && a == 255, "not a leaf's colour: {:?}", [r, g, b]);
                assert!((2.0..45.0).contains(&p.high) && (0.5..20.0).contains(&p.wide));
            }
            lamps += usize::from(p.kind == kind::LAMP);
        }
    }
    assert!(trees > 300 && paints.len() > 100, "{trees} trees in {} colours", paints.len());
    assert_eq!(lamps, 3, "one was mapped in the river, one in the middle of a street");
    let home = city.cell(l.key).expect("a cell");
    let at = |x: f32, y: f32| home.props.iter().find(|p| (p.pos[0] - x).hypot(p.pos[1] - y) < 0.5).copied();
    let known = at(150.0, 0.0).expect("a mapped tree");
    assert!((known.high, known.wide, known.kind) == (18.0, 4.5, kind::BROAD), "{known:?}");
    assert!(at(170.0, 40.0).expect("mapped").kind == kind::NEEDLE && at(180.0, 0.0).expect("mapped").kind == kind::PALM);
    assert!(home.notes.iter().any(|n| n.starts_with("3 mapped trees")) && home.notes.iter().any(|n| n.starts_with("2 mapped lamps")), "{:?}", home.notes);
}

#[test]
fn a_cell_of_wood_is_thinned_evenly() {
    let mut l = Land::empty(48.0, 9.0);
    l.areas.push(("wood", vec![vec![[-900.0, -900.0], [900.0, -900.0], [900.0, 900.0], [-900.0, 900.0]]]));
    let city = l.city(&[l.key]);
    let props = &city.cell(l.key).expect("a cell").props;
    assert!((3000..=3500).contains(&props.len()), "{}", props.len());
    let mut part = [0; 16];
    props.iter().for_each(|p| part[((p.pos[0] + 520.0) / 260.0).clamp(0.0, 3.0) as usize * 4 + ((p.pos[1] + 520.0) / 260.0).clamp(0.0, 3.0) as usize] += 1);
    let (least, most) = (part.iter().min().expect("16"), part.iter().max().expect("16"));
    assert!(f64::from(*least) > 0.7 * f64::from(*most), "{part:?}");
    assert!(props.iter().any(|p| p.kind == kind::NEEDLE) && props.iter().any(|p| p.kind == kind::BROAD));
}

#[test]
fn lamps_mapped_on_a_wall_stand_in_front_of_it() {
    let mut l = Land::empty(48.0, 9.0);
    l.houses.push(vec![[0.0, 0.0], [20.0, 0.0], [20.0, 20.0], [0.0, 20.0]]);
    l.lamps.extend([[10.0, 0.0], [20.0, 10.0], [10.0, 10.0]]);
    let city = l.city(&[l.key]);
    let props = &city.cell(l.key).expect("a cell").props;
    assert_eq!(props.len(), 2, "the one inside is left out");
    for (p, out) in props.iter().zip([[0.0f32, -1.0f32], [1.0, 0.0]]) {
        assert!(city.inside_building(p.pos[0], p.pos[1]).is_none());
        assert!(p.heading.sin() * out[0] + p.heading.cos() * out[1] > 0.99, "{p:?} looks at the wall");
    }
}

#[test]
fn signals_face_the_traffic_they_stop() {
    let l = shore_land();
    signals_stand_right(&l.city(&[l.key]), l.key, 1.0);
    // Where everybody drives on the left they stand on the left.
    let (mut frame, mut city) = (l.frame, City::default());
    let mut reading = Reading::open(&mut frame, l.key, &l.scene(l.key), Some(&l.terrain(l.key))).expect("a reply").keep_left(true);
    city.add(std::iter::from_fn(|| Some(reading.step())).flatten().next().expect("a cell"));
    signals_stand_right(&city, l.key, -1.0);
}
/// `hand` is 1 where everybody drives on the right, -1 where on the left.
fn signals_stand_right(city: &City, key: CellKey, hand: f32) {
    let cell = city.cell(key).expect("a cell");
    assert_eq!(cell.crossings.len(), 2);
    for c in &cell.crossings {
        let at = c.nodes[0].1;
        let own: Vec<_> = cell.props.iter().filter(|p| p.kind == kind::SIGNAL && (p.pos[0] - at[0]).hypot(p.pos[1] - at[1]) < 40.0).collect();
        assert_eq!(own.len(), 4, "one for each approach");
        let mut groups = [0; 2];
        for p in own {
            let [group, offset, b, a] = p.paint.to_le_bytes();
            assert_eq!((offset, b, a), (c.offset, 0, 0), "one clock for the whole crossing");
            // Its lamps look along the heading, away from the crossing, at those who come.
            let look = [p.heading.sin(), p.heading.cos()];
            let from = [p.pos[0] - at[0], p.pos[1] - at[1]];
            assert!(look[0] * from[0] + look[1] * from[1] > 3.0, "{p:?} looks at the crossing");
            // At the kerb that drivers going the other way keep to.
            let right = [-look[1] * hand, look[0] * hand];
            let side = from[0] * right[0] + from[1] * right[1];
            let road = city.nearest_road(p.pos[0], p.pos[1], 20.0).expect("a street");
            let half = cell.roads[road.road].half_width;
            assert!(side > half && side < half + 2.0, "{side} m from the middle of a street {half} m to each side");
            assert_eq!(group, c.group(p.heading), "both ways along a street are one group");
            groups[usize::from(group)] += 1;
        }
        assert_eq!(groups, [2, 2]);
        // The contract's clock.
        for (t, g, want) in
            [(0.0, 0, true), (19.9, 0, true), (20.1, 0, false), (24.0, 1, false), (25.1, 1, true), (44.9, 1, true), (45.1, 1, false), (50.1, 0, true)]
        {
            assert_eq!(c.phase(g, t - f64::from(c.offset) * 0.5) < 20.0, want, "group {g} at {t} s");
        }
    }
}

#[test]
fn cover_has_its_north_on_top_and_goes_on_next_door() {
    let l = shore_land();
    let city = l.city(&[]);
    assert!(city.cells().next().is_none());
    let mut frame = l.frame;
    let cells = [l.key, l.beside(0, -1)].map(|k| l.cell(&mut frame, k));
    let pixel = |c: &Cell, x: f32, y: f32, channel: usize| {
        let ([w, s, e, n], map) = (c.area.bounds, c.cover.as_ref().expect("a picture"));
        let (i, j) = (((x - w) / (e - w) * 256.0) as usize, ((n - y) / (n - s) * 256.0) as usize);
        map[(j.min(255) * COVER + i.min(255)) * 4 + channel]
    };
    let home = &cells[0];
    assert_eq!(home.cover.as_ref().expect("a picture").len(), COVER * COVER * 4);
    assert_eq!([0, 1, 2, 3].map(|c| pixel(home, 200.0, -300.0, c)), [255, 0, 0, 0], "grass");
    assert_eq!([0, 1, 2, 3].map(|c| pixel(home, -50.0, -400.0, c)), [0, 255, 0, 0], "wood");
    assert_eq!([0, 1, 2, 3].map(|c| pixel(home, 200.0, 300.0, c)), [0; 4], "nothing in the north");
    let some = home.cover.as_ref().expect("a picture").iter().filter(|v| (1..255).contains(*v)).count();
    assert!(some > 100, "edges are not smooth");
    // The wood runs over the border: last row here, first row there, column by column.
    let line = home.area.bounds[1];
    for x in -200..100 {
        let (a, b) = (pixel(&cells[0], x as f32, line + 1.0, 1), pixel(&cells[1], x as f32, line - 1.0, 1));
        assert!(a.abs_diff(b) < 90, "{a} and {b} at {x}");
        assert!(!(-145..55).contains(&x) || a == 255 && b == 255);
    }
}

#[test]
fn older_layouts_have_none_of_it() {
    let l = shore_land();
    let old = String::from_utf8(l.scene(l.key)).expect("text").replace("scene/3", "scene/2");
    let mut frame = l.frame;
    let cell = parse_cell(&mut frame, l.key, old.as_bytes(), Some(&l.terrain(l.key))).expect("a cell");
    assert!(!cell.has_water() && cell.props.is_empty() && cell.crossings.is_empty() && cell.cover.is_none() && cell.roads.len() > 10);
}

/// Rings and lines nobody would draw: a few seconds of them, always the same ones.
#[test]
fn mangled_shapes_never_break_it() {
    let start = std::time::Instant::now();
    let mut dice = Dice(20_261_223);
    let mut kept = 0;
    for round in 0..400 {
        if start.elapsed().as_secs_f64() > 20.0 {
            println!("stopped after {round} rounds");
            break;
        }
        let mut l = Land::empty([40.0, -33.0, 69.0][round % 3], 20.0);
        l.ground = |_, x, y| 4.0 + 3.0 * (x * 0.013).sin() * (y * 0.011).cos();
        // Whole numbers of squares make edges fall on the lattice and on each other.
        let grid = [0.0, 7.8125, 40.0][round % 3];
        let snap = |v: f64| if grid > 0.0 { (v / grid).round() * grid } else { v };
        for _ in 0..1 + (dice.next() * 4.0) as usize {
            let kind = ["water", "water", "wood", "grass", "nonsense"][(dice.next() * 5.0) as usize];
            let rings = (0..1 + (dice.next() * 4.0) as usize).map(|_| {
                let n = (dice.next() * 40.0) as usize;
                let (cx, cy, size) = (dice.within(-600.0, 600.0), dice.within(-600.0, 600.0), 10f64.powf(dice.within(-2.0, 3.2)));
                let mut ring: Vec<P> = Vec::new();
                for i in 0..n {
                    let p = match (dice.next() * 12.0) as usize {
                        0 if i > 0 => ring[i - 1],
                        1 if i > 1 => ring[i - 2],
                        2 if i > 3 => ring[(dice.next() * i as f64) as usize],
                        3 => [snap(cx), dice.within(-900.0, 900.0)],
                        4 => [cx + size * 1e4, cy],
                        _ => [snap(cx + dice.within(-size, size)), snap(cy + dice.within(-size, size))],
                    };
                    ring.push(p);
                }
                ring
            });
            l.areas.push((kind, rings.collect()));
        }
        for _ in 0..(dice.next() * 3.0) as usize {
            let line = (0..(dice.next() * 12.0) as usize).map(|_| [snap(dice.within(-600.0, 600.0)), snap(dice.within(-600.0, 600.0))]).collect();
            l.lines.push(("river", line, [None, Some(0.0), Some(-3.0), Some(1e9), Some(30.0)][(dice.next() * 5.0) as usize]));
        }
        l.street("residential", false, &[(1, -300.0, 0.0), (2, 0.0, 10.0), (3, 300.0, 0.0)]);
        l.street("residential", round % 2 == 0, &[(4, 0.0, -300.0), (2, 0.0, 10.0), (5, 0.0, 300.0)]);
        l.signals.push(([0.0, 10.0], 2));
        // Every third reply also has numbers that are none, or far too long lists of nothing.
        let mut scene = String::from_utf8(l.scene(l.key)).expect("text");
        if round % 3 == 1 {
            scene = scene.replacen("\"rings\":[[[", "\"rings\":[[],[[1e300,-1e300],[0,0],[1e-300,0]],[[", 1);
        }
        let mut frame = l.frame;
        let Ok(cell) = parse_cell(&mut frame, l.key, scene.as_bytes(), Some(&l.terrain(l.key))) else { panic!("round {round} was refused") };
        kept += usize::from(cell.has_water());
        let mut city = City::default();
        city.add(cell);
        let m = mesh(&city, l.key);
        let bad = m.vertices.iter().find(|v| !v.pos.iter().chain(&v.uv).all(|c| c.is_finite()));
        assert!(bad.is_none(), "round {round}: {bad:?}");
        assert!(m.indices.iter().all(|&i| (i as usize) < m.vertices.len()) && m.indices.len() < 1_800_000, "round {round}: {}", m.indices.len());
        for k in 0..40 {
            let p = [(k * 23 - 460) as f32, ((k * 71) % 920 - 460) as f32];
            let z = city.surface(p[0], p[1], 20.0).expect("loaded");
            let q = city.push_out(p[0], p[1], z, 0.35);
            assert!(q.iter().all(|v| v.is_finite()), "round {round}");
        }
        for x in -300..300 {
            assert!(city.water(x as f32, 10.0 - (x as f32).abs() / 30.0).is_none(), "round {round}: water on the street");
        }
    }
    assert!(kept > 100, "{kept} rounds had water");
}
