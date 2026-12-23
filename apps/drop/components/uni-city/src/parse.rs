//! Turns the two site replies into a cell.
use crate::ground::{Grid, Survey};
use crate::poly::{inside, is_simple, ring_area, rings_meet, tidy, triangulate};
use crate::streets::{self, Way};
use crate::{Building, Cell, CellKey, Frame, hash};
use serde::Deserialize;
use serde::de::DeserializeOwned;

#[derive(Deserialize)]
struct Wrapped<T> {
    data: T,
}
#[derive(Deserialize)]
struct Scene {
    schema: String,
    #[serde(default)]
    roads: Vec<RawRoad>,
    #[serde(default)]
    buildings: Vec<RawBuilding>,
    #[serde(default)]
    complete: bool,
    source: Option<Source>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Source {
    observed_at: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawRoad {
    id: String,
    node_ids: Vec<i64>,
    coordinates: Vec<[f64; 2]>,
    highway: String,
    oneway: String,
    #[serde(default)]
    bridge: bool,
    #[serde(default)]
    tunnel: Option<bool>,
    level: Option<f64>,
    width_m: Option<f64>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawBuilding {
    id: String,
    rings: Vec<Vec<[f64; 2]>>,
    height_m: Option<f64>,
    height_source: Option<String>,
}
#[derive(Deserialize)]
struct Terrain {
    schema: String,
    status: String,
    grid: Option<RawGrid>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawGrid {
    width: usize,
    height: usize,
    bbox: [f64; 4],
    elevations_m: Vec<Option<f64>>,
}

fn read<T: DeserializeOwned>(what: &str, bytes: &[u8]) -> Result<T, String> {
    match serde_json::from_slice::<Wrapped<T>>(bytes) {
        Ok(w) => Ok(w.data),
        Err(first) => serde_json::from_slice::<T>(bytes).map_err(|_| format!("the {what} reply cannot be read: {first}")),
    }
}

/// Class and default half width, metres, of an OSM highway value.
pub fn road_kind(highway: &str) -> (u8, f32) {
    match highway {
        "motorway" => (0, 7.0),
        "motorway_link" => (0, 4.0),
        "trunk" | "primary" => (1, 6.0),
        "trunk_link" | "primary_link" => (1, 4.0),
        "secondary" => (2, 5.0),
        "tertiary" => (2, 4.2),
        "secondary_link" | "tertiary_link" => (2, 3.6),
        "residential" | "unclassified" | "living_street" => (3, 3.6),
        _ => (4, 2.75),
    }
}

/// Height for a footprint that has none, from its area and the mean of the five nearest known heights.
/// Least squares on the logarithms of 322 known heights in central Austin. Ten-fold test there: log error 0.73,
/// against 0.96 for the neighbours alone. Other cities have not been measured.
pub fn estimate_height(area: f64, nearby_mean: Option<f64>) -> f32 {
    let a = area.max(1.0).ln();
    let h = match nearby_mean {
        Some(m) => -0.535 + 0.391 * a + 0.246 * m.max(1.0).ln(),
        None => -0.370 + 0.472 * a,
    };
    h.exp().clamp(3.0, 60.0) as f32
}

struct Shape {
    raw: usize,
    /// Position among the cell's own buildings, or none for a neighbour's.
    owned: bool,
    rings: Vec<Vec<[f32; 2]>>,
    area: f64,
    middle: [f64; 2],
    known: Option<f32>,
}

/// Reads one cell. `frame.z0` is set by the first cell that has terrain. A reply that cannot be read is an error;
/// a single bad outline or street is left out and counted in `notes`.
pub fn parse_cell(frame: &mut Frame, key: CellKey, scene: &[u8], terrain: Option<&[u8]>) -> Result<Cell, String> {
    if !(frame.lat0.abs() < 89.0 && frame.lon0.abs() <= 180.0) {
        return Err("the drop point is not a usable latitude and longitude".into());
    }
    let scene: Scene = read("street", scene)?;
    if !scene.schema.starts_with("arxiviq.scene/") {
        return Err(format!("the street reply has the unknown layout {}", scene.schema));
    }
    let mut notes = Vec::new();
    let survey = match terrain {
        None => {
            notes.push("No terrain here: the ground is drawn flat.".to_string());
            None
        }
        Some(bytes) => survey(bytes, &mut notes)?,
    };
    if frame.z0.is_nan() {
        frame.z0 = 0.0;
    }
    if let Some(s) = survey.as_ref().filter(|_| frame.z0 == 0.0) {
        let z = s.at(frame.lon0, frame.lat0);
        // Exactly 0 means "not set yet".
        frame.z0 = if z == 0.0 { f32::MIN_POSITIVE } else { z };
    }
    let frame = *frame;
    let ground = |p: [f64; 2]| {
        let Some(s) = &survey else { return 0.0 };
        let [lon, lat] = frame.to_geo(p);
        s.at(lon, lat) - frame.z0
    };
    let mut cell = Cell::empty(&frame, key);
    cell.observed = scene.source.and_then(|s| s.observed_at);
    if let Some(s) = &survey {
        let [w, south, e, n] = key.bounds();
        let step = (s.bbox[3] - s.bbox[1]) / (s.height - 1) as f64;
        let short = (s.bbox[0] - w).max(s.bbox[1] - south).max(e - s.bbox[2]).max(n - s.bbox[3]);
        if short > step {
            notes.push("The terrain reply does not cover the whole cell; its edge heights are carried on.".into());
        }
        cell.grid = Some(Grid::build(cell.area.bounds, |x, y| ground([x, y])));
    }
    let near_ground = |cell: &Cell, x: f32, y: f32| {
        let [w, s, e, n] = cell.area.bounds;
        if x >= w && x <= e && y >= s && y <= n { cell.ground(x, y) } else { ground([x as f64, y as f64]) }
    };

    let mut shapes = shapes(&frame, key, &scene.buildings, &mut notes);
    let known: Vec<([f64; 2], f64)> = shapes.iter().filter_map(|s| Some((s.middle, s.known? as f64))).collect();
    if known.is_empty() && shapes.iter().any(|s| s.owned) {
        notes.push("No mapped building heights nearby: all are estimated from footprint size.".into());
    }
    let mut raised = 0;
    for s in shapes.iter_mut().filter(|s| s.owned) {
        let raw = &scene.buildings[s.raw];
        let height = s.known.unwrap_or_else(|| estimate_height(s.area, five_nearest(&known, s.middle)));
        let (mut low, mut high) = (f32::MAX, f32::MIN);
        for ring in &s.rings {
            for i in 0..ring.len() {
                let (a, b) = (ring[i], ring[(i + 1) % ring.len()]);
                let parts = ((b[0] - a[0]).hypot(b[1] - a[1]) / 8.0) as usize + 1;
                for k in 0..parts {
                    let t = k as f32 / parts as f32;
                    let z = near_ground(&cell, a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t);
                    (low, high) = (low.min(z), high.max(z));
                }
            }
        }
        // On a slope a low roof would end up under the uphill ground.
        let least = high - low + 2.4;
        raised += (height < least && s.known.is_some()) as usize;
        let id = number(&raw.id);
        cell.known_heights += s.known.is_some() as u32;
        cell.buildings.push(Building {
            id,
            rings: s.rings.clone(),
            base: low,
            height: height.max(least),
            height_known: s.known.is_some(),
            seed: hash(&[id]) as u32,
        });
    }
    if raised > 0 {
        notes.push(format!("{raised} mapped heights were raised to clear the uphill side of the building."));
    }

    let mut ways = ways(&frame, &scene.roads, &mut notes);
    let walls: Vec<_> = shapes.iter().flat_map(|s| &s.rings).flat_map(|r| (0..r.len()).map(|i| (r[i], r[(i + 1) % r.len()]))).collect();
    let (narrowed, tight) = streets::narrow(&mut ways, &walls, cell.area.exact);
    if narrowed > 0 {
        notes.push(format!("{narrowed} street stretches were narrowed to fit between buildings."));
    }
    if tight > 0 {
        notes.push(format!("{tight} street stretches run closer than 2.4 m to a mapped building or through one."));
    }
    // The deck of a bridge that leaves the reply's window is taken to carry on at height.
    let far = 40.0;
    let [w, s, e, n] = cell.area.exact;
    streets::heights(&mut ways, [w - far, s - far, e + far, n + far], |p| near_ground(&cell, p[0] as f32, p[1] as f32));
    let mut area = cell.area.clone();
    cell.roads = streets::clip(ways, &mut area, |p| near_ground(&cell, p[0] as f32, p[1] as f32));
    cell.area = area;
    let tunnels = cell.roads.iter().filter(|r| r.tunnel).count();
    if tunnels > 0 {
        notes.push(format!("{tunnels} tunnel stretches are not drawn."));
    }
    if !scene.complete {
        notes.push("The source says its streets or buildings are incomplete here.".into());
    }
    cell.notes = notes;
    Ok(cell)
}

fn survey(bytes: &[u8], notes: &mut Vec<String>) -> Result<Option<Survey>, String> {
    let t: Terrain = read("terrain", bytes)?;
    if t.schema != "arxiviq.terrain/1" {
        return Err(format!("the terrain reply has the unknown layout {}", t.schema));
    }
    let Some(g) = t.grid.filter(|_| t.status != "unavailable") else {
        notes.push("Terrain is unavailable here: the ground is drawn flat.".into());
        return Ok(None);
    };
    if !g.elevations_m.is_empty() && !g.elevations_m.iter().flatten().any(Survey::sound) {
        notes.push("The terrain reply has no heights in it: the ground is drawn flat.".into());
        return Ok(None);
    }
    let (survey, gaps) = Survey::new(g.width, g.height, g.bbox, &g.elevations_m)?;
    if gaps > 0 {
        notes.push(format!("{gaps} missing ground heights were filled from their neighbours."));
    }
    if t.status == "stale" {
        notes.push("The terrain is an older saved copy.".into());
    }
    Ok(Some(survey))
}

fn shapes(frame: &Frame, key: CellKey, raw: &[RawBuilding], notes: &mut Vec<String>) -> Vec<Shape> {
    let (mut dropped, mut twice, mut holes, mut uncovered) = (0, 0, 0, 0);
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::with_capacity(raw.len());
    // Measured from the cell, which can be a long drive from the drop point.
    let [lat, lon] = key.centre();
    let here = frame.to_local(lon, lat).map(|v| v as f32);
    for (k, b) in raw.iter().enumerate() {
        let Some(first) = b.rings.first().filter(|r| r.len() >= 3) else {
            dropped += 1;
            continue;
        };
        let open = if first[0] == first[first.len() - 1] { &first[1..] } else { &first[..] };
        let mean = open.iter().fold([0.0; 2], |s, p| [s[0] + p[0] / open.len() as f64, s[1] + p[1] / open.len() as f64]);
        let owned = CellKey::at(mean[1], mean[0]) == key;
        let mut rings: Vec<Vec<[f32; 2]>> = Vec::with_capacity(b.rings.len());
        let mut bad = false;
        for (i, ring) in b.rings.iter().enumerate() {
            let mut r: Vec<[f32; 2]> = ring.iter().map(|p| frame.to_local(p[0], p[1]).map(|v| v as f32)).collect();
            let sound = r.iter().all(|p| (p[0] - here[0]).abs() < 2e4 && (p[1] - here[1]).abs() < 2e4);
            if sound {
                tidy(&mut r);
            }
            let area = if sound { ring_area(&r) } else { 0.0 };
            let fits = sound && r.len() >= 3 && area.abs() >= if i == 0 { 4.0 } else { 1.0 } && is_simple(&r);
            if (area > 0.0) != (i == 0) {
                r.reverse();
            }
            if i == 0 {
                bad = !fits;
                if bad {
                    break;
                }
                rings.push(r);
            } else if fits
                && inside(&rings[..1], r[0][0], r[0][1])
                && !rings.iter().any(|o| rings_meet(o, &r))
                && !rings[1..].iter().any(|o| {
                    let within = |a: &Vec<[f32; 2]>, p: [f32; 2]| inside(std::slice::from_ref(a), p[0], p[1]);
                    within(o, r[0]) || within(&r, o[0])
                })
            {
                rings.push(r);
            } else {
                holes += owned as usize;
            }
        }
        if bad {
            dropped += owned as usize;
            continue;
        }
        if triangulate(&rings).is_none() {
            uncovered += owned as usize;
            continue;
        }
        let area = rings.iter().map(|r| ring_area(r)).sum::<f64>();
        let middle = frame.to_local(mean[0], mean[1]);
        if !seen.insert([(middle[0] * 20.0).round() as i64, (middle[1] * 20.0).round() as i64, (area * 4.0).round() as i64]) {
            twice += owned as usize;
            continue;
        }
        let known = b.height_m.filter(|h| b.height_source.as_deref() != Some("unknown") && (1.0..1000.0).contains(h)).map(|h| h as f32);
        out.push(Shape { raw: k, owned, rings, area, middle, known });
    }
    if uncovered > 0 {
        notes.push(format!("{uncovered} buildings were left out: no roof could be fitted to their outline."));
    }
    if dropped > 0 {
        notes.push(format!("{dropped} building outlines were left out: they cross themselves or are under 4 square metres."));
    }
    if holes > 0 {
        notes.push(format!("{holes} courtyards were left out: their outlines do not fit inside the building."));
    }
    if twice > 0 {
        notes.push(format!("{twice} buildings mapped twice were drawn once."));
    }
    out
}

fn five_nearest(known: &[([f64; 2], f64)], at: [f64; 2]) -> Option<f64> {
    let mut best = [(f64::MAX, 0.0); 5];
    for &(p, h) in known {
        let d = (p[0] - at[0]).powi(2) + (p[1] - at[1]).powi(2);
        if d >= best[4].0 {
            continue;
        }
        let mut i = 4;
        while i > 0 && best[i - 1].0 > d {
            best[i] = best[i - 1];
            i -= 1;
        }
        best[i] = (d, h);
    }
    let n = known.len().min(5);
    (n > 0).then(|| best[..n].iter().map(|b| b.1).sum::<f64>() / n as f64)
}

fn ways(frame: &Frame, raw: &[RawRoad], notes: &mut Vec<String>) -> Vec<Way> {
    let mut bad = 0;
    let mut order = Vec::with_capacity(raw.len());
    for r in raw {
        if r.node_ids.len() != r.coordinates.len() || !r.coordinates.iter().all(|c| c[0].abs() <= 180.0 && c[1].abs() <= 90.0) {
            bad += 1;
            continue;
        }
        let (class, half) = road_kind(&r.highway);
        let width = r.width_m.filter(|w| (1.5..60.0).contains(w));
        let (mut points, mut nodes) = (Vec::with_capacity(r.node_ids.len()), Vec::with_capacity(r.node_ids.len()));
        for (c, &n) in r.coordinates.iter().zip(&r.node_ids) {
            let p = frame.to_local(c[0], c[1]);
            if points.last().is_some_and(|q: &[f64; 2]| (q[0] - p[0]).hypot(q[1] - p[1]) < 0.02) {
                continue;
            }
            points.push(p);
            nodes.push(n);
        }
        if points.len() < 2 {
            bad += 1;
            continue;
        }
        if r.oneway == "reverse" {
            points.reverse();
            nodes.reverse();
        }
        let way = Way {
            points,
            nodes,
            s: Vec::new(),
            z: Vec::new(),
            half: width.map_or(half, |w| (w as f32 * 0.5).clamp(1.2, 19.0)),
            width_known: width.is_some(),
            class,
            oneway: (r.oneway != "both") as i8,
            bridge: r.bridge,
            tunnel: r.tunnel.unwrap_or(false),
            level: r.level.unwrap_or(0.0).clamp(-9.0, 9.0) as i8,
            reach: [0.0; 2],
        };
        order.push((class, number(&r.id), way));
    }
    // Every cell must put the same streets in the same order, whatever order the reply had.
    order.sort_by_key(|o| (o.0, o.1));
    order.dedup_by_key(|o| o.1);
    if bad > 0 {
        notes.push(format!("{bad} streets were left out: fewer than two usable points."));
    }
    streets::split(order.into_iter().map(|o| o.2).collect())
}

/// "osm:way:123" gives 123. Anything else, relations included, gets a hash with the top bit set.
fn number(id: &str) -> u64 {
    match id.strip_prefix("osm:way:").and_then(|n| n.parse::<u64>().ok()) {
        Some(n) if n < 1 << 63 => n,
        _ => id.bytes().fold(0xcbf2_9ce4_8422_2325u64, |h, b| (h ^ b as u64).wrapping_mul(0x100_0000_01b3)) | 1 << 63,
    }
}
