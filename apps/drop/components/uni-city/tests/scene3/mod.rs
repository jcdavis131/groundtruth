#![allow(dead_code)]
//! Hand-made `arxiviq.scene/3` replies as text, for the tests of every crate here. No JSON library, as only uni-city has one.
use uni_city::{Cell, CellKey, City, Frame, parse_cell};

pub type P = [f64; 2];

pub struct Street {
    pub id: u32,
    pub nodes: Vec<i64>,
    pub points: Vec<P>,
    pub highway: &'static str,
    pub bridge: bool,
    pub tunnel: bool,
    pub oneway: &'static str,
    pub width: Option<f64>,
}

/// Everything in local metres around the middle of the cell `key`; one land, many cells.
pub struct Land {
    pub frame: Frame,
    pub key: CellKey,
    pub streets: Vec<Street>,
    /// Streets for people on foot. A reply without any says nothing of them.
    pub foot: Vec<Street>,
    pub houses: Vec<Vec<P>>,
    pub areas: Vec<(&'static str, Vec<Vec<P>>)>,
    pub lines: Vec<(&'static str, Vec<P>, Option<f64>)>,
    pub trees: Vec<(P, Option<f64>, Option<f64>, u8)>,
    pub signals: Vec<(P, i64)>,
    pub lamps: Vec<P>,
    /// Ground in metres above the sea.
    pub ground: fn(CellKey, f64, f64) -> f64,
}

fn number(v: Option<f64>) -> String {
    v.map_or("null".into(), |v| v.to_string())
}

/// A ring cut to a box, with edges that run back and forth along its border where the ring has several parts, as the server does it.
pub fn cut(ring: &[P], [w, s, e, n]: [f64; 4]) -> Vec<P> {
    let mut ring = ring.to_vec();
    for (axis, at, keep) in [(0, w, 1.0), (0, e, -1.0), (1, s, 1.0), (1, n, -1.0)] {
        let from = std::mem::take(&mut ring);
        for i in 0..from.len() {
            let (a, b) = (from[i], from[(i + 1) % from.len()]);
            let (p, q) = ((a[axis] - at) * keep, (b[axis] - at) * keep);
            if p >= 0.0 {
                ring.push(a);
            }
            if (p > 0.0 && q < 0.0) || (p < 0.0 && q > 0.0) {
                let t = p / (p - q);
                let mut c = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
                c[axis] = at;
                ring.push(c);
            }
        }
    }
    ring
}

impl Land {
    pub fn empty(lat: f64, lon: f64) -> Self {
        let key = CellKey::at(lat, lon);
        let [lat, lon] = key.centre();
        Self {
            frame: Frame::new(lat, lon),
            key,
            streets: vec![],
            foot: vec![],
            houses: vec![],
            areas: vec![],
            lines: vec![],
            trees: vec![],
            signals: vec![],
            lamps: vec![],
            ground: |_, _, _| 5.0,
        }
    }
    pub fn beside(&self, dx: i32, dy: i32) -> CellKey {
        CellKey { cx: self.key.cx + dx, cy: self.key.cy + dy }
    }
    pub fn street(&mut self, highway: &'static str, bridge: bool, points: &[(i64, f64, f64)]) -> &mut Street {
        let id = self.streets.len() as u32 + 1;
        let (nodes, points) = (points.iter().map(|p| p.0).collect(), points.iter().map(|p| [p.1, p.2]).collect());
        self.streets.push(Street { id, nodes, points, highway, bridge, tunnel: false, oneway: "both", width: None });
        self.streets.last_mut().expect("just pushed")
    }
    pub fn on_foot(&mut self, highway: &'static str, bridge: bool, points: &[(i64, f64, f64)]) -> &mut Street {
        let id = self.foot.len() as u32 + 5001;
        let (nodes, points) = (points.iter().map(|p| p.0).collect(), points.iter().map(|p| [p.1, p.2]).collect());
        self.foot.push(Street { id, nodes, points, highway, bridge, tunnel: false, oneway: "both", width: None });
        self.foot.last_mut().expect("just pushed")
    }
    fn geo(&self, p: P) -> String {
        let [lon, lat] = self.frame.to_geo(p);
        format!("[{lon:.7},{lat:.7}]")
    }
    fn list(&self, p: &[P]) -> String {
        format!("[{}]", p.iter().map(|&p| self.geo(p)).collect::<Vec<_>>().join(","))
    }
    /// The reply for one cell, areas cut to its window.
    pub fn scene(&self, key: CellKey) -> Vec<u8> {
        let [w, s, e, n] = key.bounds();
        let (a, b) = (self.frame.to_local(w, s), self.frame.to_local(e, n));
        let window = [a[0] - 66.7, a[1] - 66.7, b[0] + 66.7, b[1] + 66.7];
        let within = |p: P| p[0] > window[0] && p[0] < window[2] && p[1] > window[1] && p[1] < window[3];
        let join = |v: Vec<String>| v.join(",");
        let ring = |r: &[P]| self.list(&r.iter().chain(r.first()).copied().collect::<Vec<_>>());
        let near = |r: &&Street| !cut(&r.points, window).is_empty() || r.points.iter().any(|&p| within(p));
        let foot = self.foot.iter().filter(near).map(|r| {
            format!(
                r#"{{"id":"osm:way:{}","nodeIds":{:?},"coordinates":{},"highway":"{}","bridge":{},"tunnel":{},"level":{},"widthM":{},"widthSource":"unknown"}}"#,
                r.id, r.nodes, self.list(&r.points), r.highway, r.bridge, r.tunnel, if r.bridge { "1" } else { "null" }, number(r.width)
            )
        });
        let foot = join(foot.collect());
        let foot = if foot.is_empty() { foot } else { format!(r#","footways":[{foot}]"#) };
        let roads = self.streets.iter().filter(near).map(|r| {
            format!(
                r#"{{"id":"osm:way:{}","nodeIds":{:?},"coordinates":{},"highway":"{}","oneway":"{}","bridge":{},"tunnel":false,"level":{},"widthM":{},"widthSource":"unknown"}}"#,
                r.id, r.nodes, self.list(&r.points), r.highway, r.oneway, r.bridge, if r.bridge { "1" } else { "null" }, number(r.width)
            )
        });
        let houses = self.houses.iter().enumerate().filter(|(_, h)| h.iter().any(|&p| within(p)));
        let houses = houses.map(|(i, h)| format!(r#"{{"id":"osm:way:{}","rings":[{}],"heightM":12,"heightSource":"published"}}"#, 9000 + i, ring(h)));
        let areas = self.areas.iter().enumerate().filter_map(|(i, (kind, rings))| {
            let rings: Vec<_> = rings.iter().map(|r| cut(r, window)).filter(|r| r.len() > 2).map(|r| ring(&r)).collect();
            (!rings.is_empty()).then(|| format!(r#"{{"id":"osm:way:{}","kind":"{kind}","rings":[{}]}}"#, 7000 + i, rings.join(",")))
        });
        let lines = self.lines.iter().enumerate();
        let lines = lines.map(|(i, (kind, p, wide))| {
            format!(r#"{{"id":"osm:way:{}","kind":"{kind}","coordinates":{},"widthM":{}}}"#, 8000 + i, self.list(p), number(*wide))
        });
        let trees = self.trees.iter().filter(|t| within(t.0)).map(|(p, high, crown, leaf)| {
            let at = self.geo(*p);
            format!("{},{},{},{leaf}]", &at[..at.len() - 1], number(*high), number(*crown))
        });
        let signals = self.signals.iter().filter(|s| within(s.0)).map(|(p, id)| {
            let at = self.geo(*p);
            format!("{},{id}]", &at[..at.len() - 1])
        });
        let lamps = self.lamps.iter().filter(|&&l| within(l)).map(|&l| self.geo(l));
        format!(
            r#"{{"data":{{"schema":"arxiviq.scene/3","cell":{{"cx":{},"cy":{}}},"complete":true,"notes":[],"source":{{"observedAt":"2026-01-01"}},"roads":[{}],"buildings":[{}],"areas":[{}],"lines":[{}],"trees":[{}],"signals":[{}],"lamps":[{}]{foot}}}}}"#,
            key.cx, key.cy, join(roads.collect()), join(houses.collect()), join(areas.collect()), join(lines.collect()), join(trees.collect()), join(signals.collect()), join(lamps.collect())
        )
        .into_bytes()
    }
    /// 117 by 117 samples, eight beyond the cell on each side.
    pub fn terrain(&self, key: CellKey) -> Vec<u8> {
        let [w, s, e, n] = key.bounds();
        let (dx, dy) = ((e - w) / 100.0, (n - s) / 100.0);
        let b = [w - 8.0 * dx, s - 8.0 * dy, e + 8.0 * dx, n + 8.0 * dy];
        let mut z = Vec::with_capacity(117 * 117);
        for j in 0..117 {
            for i in 0..117 {
                let [x, y] = self.frame.to_local(b[0] + dx * i as f64, b[3] - dy * j as f64);
                z.push(format!("{:.2}", (self.ground)(key, x, y)));
            }
        }
        format!(
            r#"{{"data":{{"schema":"arxiviq.terrain/1","status":"ready","grid":{{"width":117,"height":117,"bbox":{b:?},"elevationsM":[{}]}}}}}}"#,
            z.join(",")
        )
        .into_bytes()
    }
    pub fn cell(&self, frame: &mut Frame, key: CellKey) -> Cell {
        parse_cell(frame, key, &self.scene(key), Some(&self.terrain(key))).expect("a cell")
    }
    /// The cells named, added in this order.
    pub fn city(&self, keys: &[CellKey]) -> City {
        let (mut frame, mut city) = (self.frame, City::default());
        for &k in keys {
            city.add(self.cell(&mut frame, k));
        }
        city
    }
}

/// Where the coast of `shore_land` runs.
pub fn coast(y: f64) -> f64 {
    320.0 + 20.0 * (y / 60.0).sin()
}
pub fn river(x: f64) -> f64 {
    -110.0 + 15.0 * (x / 90.0).sin()
}
pub const BRIDGE_X: f64 = -200.0;
pub const FORD_X: f64 = 100.0;
pub const PIER_Y: f64 = 300.0;

/// A town by the sea: a river with an island and a bridge, a street that crosses it with no bridge mapped, a pier street out into
/// the sea, a lake, a stream, a wood over the southern border and two crossings with signals. The survey is noisy over water, and
/// every cell's own survey differs a little.
pub fn shore_land() -> Land {
    let mut l = Land::empty(40.0, -100.0);
    let steps = |a: f64, b: f64, n: usize| (0..=n).map(move |i| a + (b - a) * i as f64 / n as f64);
    let mut sea: Vec<P> = steps(-1600.0, 1600.0, 160).map(|y| [coast(y), y]).collect();
    sea.extend([[1700.0, 1600.0], [1700.0, -1600.0]]);
    l.areas.push(("water", vec![sea]));
    let mut bed: Vec<P> = steps(-1600.0, 345.0, 130).map(|x| [x, river(x) - 28.0]).collect();
    bed.extend(steps(345.0, -1600.0, 130).map(|x| [x, river(x) + 28.0]));
    let island = vec![[-70.0, -122.0], [-20.0, -126.0], [0.0, -112.0], [-25.0, -104.0], [-60.0, -108.0]];
    l.areas.push(("water", vec![bed, island]));
    let lake = (0..40).map(|i| f64::from(i) * std::f64::consts::TAU / 40.0).map(|a| [-380.0 + 55.0 * a.cos(), -350.0 + 40.0 * a.sin()]);
    l.areas.push(("water", vec![lake.collect()]));
    l.lines.push(("stream", vec![[-380.0, -312.0], [-390.0, -220.0], [-370.0, -120.0]], None));
    l.areas.push(("wood", vec![vec![[-150.0, -760.0], [60.0, -760.0], [60.0, -220.0], [-150.0, -240.0]]]));
    l.areas.push(("grass", vec![vec![[120.0, -480.0], [280.0, -480.0], [280.0, -200.0], [120.0, -200.0]]]));

    // Along x, then along y; nodes are 100 * column + row.
    let (xs, ys) = ([-420.0, BRIDGE_X, FORD_X, 220.0], [100.0, 200.0, PIER_Y, 420.0]);
    let id = |i: usize, j: usize| (100 * (i + 1) + j) as i64;
    for (j, &y) in ys.iter().enumerate() {
        let mut p: Vec<_> = (0..4).map(|i| (id(i, j), xs[i], y)).collect();
        p.insert(0, (900 + j as i64, -1200.0, y));
        if j == 2 {
            p.push((990, 430.0, y));
        }
        l.street(if j == 1 { "secondary" } else { "residential" }, false, &p);
    }
    for (i, &x) in xs.iter().enumerate() {
        let mut p: Vec<_> = (0..4).rev().map(|j| (id(i, j), x, ys[j])).collect();
        p.insert(0, (800 + i as i64, x, 1200.0));
        match i {
            1 => {
                p.push((700, x, -60.0));
                l.street("secondary", false, &p);
                l.street("secondary", true, &[(700, x, -60.0), (701, x, -170.0)]);
                l.street("secondary", false, &[(701, x, -170.0), (702, x, -300.0), (703, x, -1200.0)]);
            }
            2 => {
                p.extend([(710, x, -200.0), (712, x, -1200.0)]);
                l.street("residential", false, &p);
            }
            _ => {
                l.street("residential", false, &p);
            }
        }
    }
    l.street("residential", false, &[(702, BRIDGE_X, -300.0), (720, -170.0, -290.0), (721, 90.0, -200.0), (710, FORD_X, -200.0)]);
    for (i, w) in xs.windows(2).enumerate() {
        for h in ys.windows(2) {
            let [a, b, c, d] = [w[0] + 14.0, h[0] + 14.0, w[1] - 14.0, h[1] - 14.0];
            if i < 2 {
                let m = 0.5 * (a + c);
                l.houses.extend([vec![[a, b], [m - 4.0, b], [m - 4.0, d], [a, d]], vec![[m + 4.0, b], [c, b], [c, d], [m + 4.0, d]]]);
            }
        }
    }
    l.signals.extend([([BRIDGE_X, 200.0], id(1, 1)), ([FORD_X, 200.0], id(2, 1))]);
    l.trees.extend([([150.0, 0.0], Some(18.0), Some(9.0), 1), ([160.0, 20.0], None, None, 0), ([170.0, 40.0], None, None, 2), ([180.0, 0.0], None, None, 3)]);
    // In the river, on a carriageway, in a house.
    l.trees.extend([([50.0, -110.0], None, None, 1), ([0.0, 200.0], None, None, 1), ([-380.0, 150.0], None, None, 1)]);
    l.lamps.extend([[-50.0, 206.5], [0.0, 206.5], [50.0, 206.5], [40.0, -110.0], [20.0, 200.0]]);
    l.ground = |key, x, y| {
        let (dry_sea, dry_river) = (coast(y) - x, (y - river(x)).abs() - 28.0);
        // Rises from a low beach; the river lies in a shallow valley.
        let land = 0.8
            + 0.012 * dry_sea.clamp(0.0, 1200.0)
            + (0.03 * dry_river.clamp(0.0, 60.0))
            + 0.8 * (x / 70.0).sin() * (y / 90.0).cos() * (dry_sea / 100.0).clamp(0.0, 1.0);
        let own = 0.15 * f64::from((key.cx * 3 + key.cy * 5).rem_euclid(7) - 3) / 3.0;
        if dry_sea < 0.0 || dry_river < 0.0 { land + 1.5 * (x * 1.7).sin() * (y * 2.3).cos() + own } else { land + own }
    };
    l
}
