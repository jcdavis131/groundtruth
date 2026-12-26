//! Turns the two site replies into a cell.
use crate::cover::{Painter, channel};
use crate::ground::{Grid, Survey};
use crate::poly::{P2, inside, is_simple, ring_area, rings_meet, tidy, triangulate};
use crate::props::{self, RawTree, Site};
use crate::region::Region;
use crate::streets::{self, Way};
use crate::water::{self, Outlines, Water};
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
    // From arxiviq.scene/3 on.
    #[serde(default)]
    areas: Vec<RawArea>,
    #[serde(default)]
    lines: Vec<RawLine>,
    /// Longitude, latitude, height, crown, leaf.
    #[serde(default)]
    trees: Vec<Vec<Option<f64>>>,
    /// Longitude, latitude, OSM node id.
    #[serde(default)]
    signals: Vec<(f64, f64, i64)>,
    #[serde(default)]
    lamps: Vec<[f64; 2]>,
}
#[derive(Deserialize)]
struct RawArea {
    kind: String,
    rings: Vec<Vec<[f64; 2]>>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawLine {
    kind: String,
    coordinates: Vec<[f64; 2]>,
    width_m: Option<f64>,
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
    /// Triangles of the roof, for the cell's own buildings.
    roof: Vec<[u32; 3]>,
}

/// Reads one cell in one go. `frame.z0` is set by the first cell that has terrain. A reply that cannot be read is an error;
/// a single bad outline or street is left out and counted in `notes`.
pub fn parse_cell(frame: &mut Frame, key: CellKey, scene: &[u8], terrain: Option<&[u8]>) -> Result<Cell, String> {
    let mut reading = Reading::open(frame, key, scene, terrain)?;
    loop {
        if let Some(cell) = reading.step() {
            return Ok(cell);
        }
    }
}

/// What the reading of a cell does next.
#[derive(Clone, Copy)]
enum Stage {
    Outlines,
    Streets,
    Water,
    Houses,
    Cover,
    Plants,
    Decks,
}
/// Corners of outlines read in one step: a few milliseconds on a computer.
const CORNERS: usize = 2_500;

/// One cell being read, in steps, so that the page can draw a picture between two of them.
pub struct Reading {
    frame: Frame,
    scene: Scene,
    nature: bool,
    survey: Option<Survey>,
    cell: Cell,
    outlines: Shapes,
    ways: Vec<Way>,
    walls: Vec<([f32; 2], [f32; 2])>,
    calm: Option<water::Heights>,
    notes: Vec<String>,
    /// These come after the notes on houses.
    street_notes: Vec<String>,
    stage: Stage,
    corners: usize,
}
impl Reading {
    /// Takes the replies apart. `frame.z0` is set by the first cell that has terrain.
    pub fn open(frame: &mut Frame, key: CellKey, scene: &[u8], terrain: Option<&[u8]>) -> Result<Self, String> {
        if !(frame.lat0.abs() < 89.0 && frame.lon0.abs() <= 180.0) {
            return Err("the drop point is not a usable latitude and longitude".into());
        }
        let scene: Scene = read("street", scene)?;
        let Some(layout) = scene.schema.strip_prefix("arxiviq.scene/") else {
            return Err(format!("the street reply has the unknown layout {}", scene.schema));
        };
        // The first two layouts know neither water nor plants.
        let nature = !matches!(layout, "1" | "2");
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
        let mut cell = Cell::empty(&frame, key);
        cell.observed = scene.source.as_ref().and_then(|s| s.observed_at.clone());
        if let Some(s) = &survey {
            let [w, south, e, n] = key.bounds();
            let step = (s.bbox[3] - s.bbox[1]) / (s.height - 1) as f64;
            let short = (s.bbox[0] - w).max(s.bbox[1] - south).max(e - s.bbox[2]).max(n - s.bbox[3]);
            if short > step {
                notes.push("The terrain reply does not cover the whole cell; its edge heights are carried on.".into());
            }
            cell.grid = Some(Grid::build(cell.area.bounds, |x, y| open_ground(&frame, Some(s), [x, y])));
        }
        let outlines = Shapes::new(&frame, key, scene.buildings.len());
        Ok(Self {
            frame,
            scene,
            nature,
            survey,
            cell,
            outlines,
            ways: Vec::new(),
            walls: Vec::new(),
            calm: None,
            notes,
            street_notes: Vec::new(),
            stage: Stage::Outlines,
            corners: CORNERS,
        })
    }
    /// With this many corners of outlines read in a step. The cell does not depend on it.
    pub fn at_pace(self, most: usize) -> Self {
        Self { corners: most.max(1), ..self }
    }

    /// One step. The cell comes with the last one; after that there is nothing left to ask for.
    pub fn step(&mut self) -> Option<Cell> {
        let Self { frame, scene, nature, survey, cell, outlines, ways, walls, calm, notes, street_notes, stage, corners } = self;
        let ground = |p: [f64; 2]| open_ground(frame, survey.as_ref(), p);
        *stage = match *stage {
            Stage::Outlines => {
                if outlines.read(frame, cell.key, &scene.buildings, *corners) {
                    outlines.report(notes);
                    Stage::Streets
                } else {
                    Stage::Outlines
                }
            }
            // Water comes before anything that stands on the ground, and after the streets that keep it out.
            Stage::Streets => {
                *ways = self::ways(frame, &scene.roads, *nature, street_notes);
                *walls = outlines.out.iter().flat_map(|s| &s.rings).flat_map(|r| (0..r.len()).map(|i| (r[i], r[(i + 1) % r.len()]))).collect();
                let (narrowed, tight) = streets::narrow(ways, walls, cell.area.exact);
                if narrowed > 0 {
                    street_notes.push(format!("{narrowed} street stretches were narrowed to fit between buildings."));
                }
                if tight > 0 {
                    street_notes.push(format!("{tight} street stretches run closer than 2.4 m to a mapped building or through one."));
                }
                Stage::Water
            }
            Stage::Water => {
                if let Some(mut region) = if *nature { flood(frame, cell, scene, notes) } else { None } {
                    let sea = if survey.is_some() { -frame.z0 } else { 0.0 };
                    let level = water::heights(&region, sea, ground);
                    if let Some(grid) = &mut cell.grid {
                        *grid = level.own(grid.bounds, &level.ground);
                    }
                    let dams = water::dams(ways, &region);
                    if region.subtract(&dams) {
                        let own = level.own(cell.area.bounds, &level.level);
                        cell.area.water = Some(Water::new(region, own));
                    }
                    *calm = survey.is_some().then_some(level);
                }
                Stage::Houses
            }
            Stage::Houses => {
                let near = |x, y| near_ground(cell, calm.as_ref(), ground, x, y);
                let (buildings, known) = houses(scene, &outlines.out, near, notes);
                (cell.buildings, cell.known_heights) = (buildings, known);
                cell.roofs = outlines.out.iter_mut().filter(|s| s.owned).map(|s| core::mem::take(&mut s.roof)).collect();
                notes.append(street_notes);
                if *nature { Stage::Cover } else { Stage::Decks }
            }
            Stage::Cover => {
                cell.cover = cover(frame, cell, scene, notes);
                Stage::Plants
            }
            Stage::Plants => {
                plant(frame, cell, scene, &outlines.out, walls, ways, notes);
                Stage::Decks
            }
            Stage::Decks => {
                // The deck of a bridge that leaves the reply's window is taken to carry on at height.
                let far = 40.0;
                let [w, s, e, n] = cell.area.exact;
                let near = |p: P2| near_ground(cell, calm.as_ref(), ground, p[0] as f32, p[1] as f32);
                streets::heights(ways, [w - far, s - far, e + far, n + far], near);
                let mut area = cell.area.clone();
                let roads = streets::clip(core::mem::take(ways), &mut area, near);
                (cell.roads, cell.area) = (roads, area);
                let tunnels = cell.roads.iter().filter(|r| r.tunnel).count();
                if tunnels > 0 {
                    notes.push(format!("{tunnels} tunnel stretches are not drawn."));
                }
                if !scene.complete {
                    notes.push("The source says its streets or buildings are incomplete here.".into());
                }
                cell.notes = core::mem::take(notes);
                let empty = Cell::empty(frame, cell.key);
                return Some(core::mem::replace(cell, empty));
            }
        };
        None
    }
}

/// Height of the measured ground, or 0 without any.
fn open_ground(frame: &Frame, survey: Option<&Survey>, p: [f64; 2]) -> f32 {
    let Some(s) = survey else { return 0.0 };
    let [lon, lat] = frame.to_geo(p);
    s.at(lon, lat) - frame.z0
}
/// The ground as the cell draws it, and beyond its border as near to that as is known.
fn near_ground(cell: &Cell, calm: Option<&water::Heights>, ground: impl Fn([f64; 2]) -> f32, x: f32, y: f32) -> f32 {
    let [w, s, e, n] = cell.area.bounds;
    if x >= w && x <= e && y >= s && y <= n {
        return cell.ground(x, y);
    }
    let p = [x as f64, y as f64];
    calm.and_then(|c| c.at(p)).unwrap_or_else(|| ground(p))
}

/// The cell's own buildings, and how many of their heights are mapped.
fn houses(scene: &Scene, shapes: &[Shape], near_ground: impl Fn(f32, f32) -> f32, notes: &mut Vec<String>) -> (Vec<Building>, u32) {
    let known: Vec<([f64; 2], f64)> = shapes.iter().filter_map(|s| Some((s.middle, s.known? as f64))).collect();
    if known.is_empty() && shapes.iter().any(|s| s.owned) {
        notes.push("No mapped building heights nearby: all are estimated from footprint size.".into());
    }
    let (mut raised, mut mapped, mut buildings) = (0, 0, Vec::new());
    for s in shapes.iter().filter(|s| s.owned) {
        let raw = &scene.buildings[s.raw];
        let height = s.known.unwrap_or_else(|| estimate_height(s.area, five_nearest(&known, s.middle)));
        let (mut low, mut high) = (f32::MAX, f32::MIN);
        for ring in &s.rings {
            for i in 0..ring.len() {
                let (a, b) = (ring[i], ring[(i + 1) % ring.len()]);
                let parts = ((b[0] - a[0]).hypot(b[1] - a[1]) / 8.0) as usize + 1;
                for k in 0..parts {
                    let t = k as f32 / parts as f32;
                    let z = near_ground(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t);
                    (low, high) = (low.min(z), high.max(z));
                }
            }
        }
        // On a slope a low roof would end up under the uphill ground.
        let least = high - low + 2.4;
        raised += (height < least && s.known.is_some()) as usize;
        let id = number(&raw.id);
        mapped += s.known.is_some() as u32;
        buildings.push(Building {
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
    (buildings, mapped)
}

/// Local points of a list of coordinates; none when one of them is nowhere near the cell.
fn local(frame: &Frame, cell: &Cell, list: &[[f64; 2]]) -> Option<Vec<P2>> {
    let [w, s, ..] = cell.area.exact;
    let points: Vec<P2> = list.iter().map(|p| frame.to_local(p[0], p[1])).collect();
    points.iter().all(|p| (p[0] - w).abs() < 2e4 && (p[1] - s).abs() < 2e4).then_some(points)
}
fn rings(frame: &Frame, cell: &Cell, raw: &RawArea) -> Option<Vec<Vec<P2>>> {
    let rings: Option<Vec<_>> = raw.rings.iter().filter(|r| r.len() >= 3).map(|r| local(frame, cell, r)).collect();
    rings.filter(|r| !r.is_empty())
}

/// Everything mapped as water, whether as an area or as a line with a width.
fn flood(frame: &Frame, cell: &Cell, scene: &Scene, notes: &mut Vec<String>) -> Option<Region> {
    let mut outlines = Outlines::default();
    let mut lost = 0;
    for a in scene.areas.iter().filter(|a| a.kind == "water") {
        lost += usize::from(!rings(frame, cell, a).is_some_and(|r| outlines.area(&r)));
    }
    let mut guessed = 0;
    for l in &scene.lines {
        let known = l.width_m.filter(|w| (0.3..3000.0).contains(w));
        let width = known.unwrap_or_else(|| water::default_width(&l.kind)).max(1.0);
        let sound = local(frame, cell, &l.coordinates).is_some_and(|p| p.len() >= 2 && outlines.line(&p, width));
        lost += usize::from(!sound);
        guessed += usize::from(sound && known.is_none());
    }
    if lost > 0 {
        notes.push(format!("{lost} mapped waters were left out: their outlines are of no use."));
    }
    if guessed > 0 {
        notes.push(format!("The width of {guessed} waterways is a guess."));
    }
    outlines.region(&cell.area.bounds).unwrap_or_else(|()| {
        notes.push("The mapped water is left out: its outlines are too tangled to follow.".into());
        None
    })
}

/// The picture of what covers the ground.
fn cover(frame: &Frame, cell: &Cell, scene: &Scene, notes: &mut Vec<String>) -> Option<Vec<u8>> {
    let mut painter = None;
    let mut lost = 0;
    for a in &scene.areas {
        let Some(channel) = channel(&a.kind) else { continue };
        let painter = painter.get_or_insert_with(|| Painter::new(cell.area.exact));
        lost += usize::from(!rings(frame, cell, a).is_some_and(|r| painter.paint(&r, channel)));
    }
    if lost > 0 {
        notes.push(format!("{lost} mapped green or paved areas were left out: their outlines are of no use."));
    }
    painter.map(Painter::finish)
}
/// Trees, signals and lamps.
fn plant(frame: &Frame, cell: &mut Cell, scene: &Scene, shapes: &[Shape], walls: &[([f32; 2], [f32; 2])], ways: &[Way], notes: &mut Vec<String>) {
    let wood = cell.cover.as_ref().is_some_and(|c| c.as_chunks::<4>().0.iter().any(|p| p[1] >= 128));
    if !wood && scene.trees.is_empty() && scene.signals.is_empty() && scene.lamps.is_empty() {
        return;
    }
    let mut bad = 0;
    let trees: Vec<RawTree> = scene
        .trees
        .iter()
        .filter_map(|t| {
            let number = |k: usize| t.get(k).copied().flatten();
            let (Some(lon), Some(lat)) = (number(0), number(1)) else {
                bad += 1;
                return None;
            };
            let seed = hash(&[(lon * 1e7).round() as i64 as u64, (lat * 1e7).round() as i64 as u64]);
            Some(RawTree { at: frame.to_local(lon, lat), seed, high: number(2), crown: number(3), leaf: number(4).map_or(0, |v| v as u8) })
        })
        .collect();
    if bad > 0 {
        notes.push(format!("{bad} mapped trees have no place."));
    }
    let bodies = shapes.iter().map(|s| &s.rings[..]).collect();
    let site = Site::new(cell.area.exact, walls, bodies, ways, cell.area.water.as_ref());
    let mut all = props::trees(&site, cell.key, &trees, cell.cover.as_deref().filter(|_| wood), notes);
    let ids: Vec<i64> = scene.signals.iter().map(|s| s.2).collect();
    let (posts, crossings) = props::signals(&site, &ids, notes);
    all.extend(posts);
    let lamps: Vec<P2> = scene.lamps.iter().map(|p| frame.to_local(p[0], p[1])).collect();
    all.extend(props::lamps(&site, &lamps, notes));
    (cell.props, cell.crossings) = (all, crossings);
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

/// The outlines of a reply, checked and turned into local points a few at a time.
struct Shapes {
    out: Vec<Shape>,
    next: usize,
    seen: std::collections::HashSet<[i64; 3]>,
    here: [f32; 2],
    dropped: usize,
    twice: usize,
    holes: usize,
    uncovered: usize,
}
impl Shapes {
    fn new(frame: &Frame, key: CellKey, count: usize) -> Self {
        // Measured from the cell, which can be a long drive from the drop point.
        let [lat, lon] = key.centre();
        let here = frame.to_local(lon, lat).map(|v| v as f32);
        Self { out: Vec::with_capacity(count), next: 0, seen: Default::default(), here, dropped: 0, twice: 0, holes: 0, uncovered: 0 }
    }
    /// Reads on until about that many corners are done. True once all are.
    fn read(&mut self, frame: &Frame, key: CellKey, raw: &[RawBuilding], corners: usize) -> bool {
        let mut done = 0;
        while self.next < raw.len() && done < corners {
            let b = &raw[self.next];
            self.one(frame, key, self.next, b);
            done += 4 + b.rings.iter().map(Vec::len).sum::<usize>();
            self.next += 1;
        }
        self.next == raw.len()
    }
    fn one(&mut self, frame: &Frame, key: CellKey, k: usize, b: &RawBuilding) {
        let Some(first) = b.rings.first().filter(|r| r.len() >= 3) else {
            self.dropped += 1;
            return;
        };
        let open = if first[0] == first[first.len() - 1] { &first[1..] } else { &first[..] };
        let mean = open.iter().fold([0.0; 2], |s, p| [s[0] + p[0] / open.len() as f64, s[1] + p[1] / open.len() as f64]);
        let owned = CellKey::at(mean[1], mean[0]) == key;
        let mut rings: Vec<Vec<[f32; 2]>> = Vec::with_capacity(b.rings.len());
        let mut bad = false;
        for (i, ring) in b.rings.iter().enumerate() {
            let mut r: Vec<[f32; 2]> = ring.iter().map(|p| frame.to_local(p[0], p[1]).map(|v| v as f32)).collect();
            let sound = r.iter().all(|p| (p[0] - self.here[0]).abs() < 2e4 && (p[1] - self.here[1]).abs() < 2e4);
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
                self.holes += owned as usize;
            }
        }
        if bad {
            self.dropped += owned as usize;
            return;
        }
        let Some(roof) = triangulate(&rings) else {
            self.uncovered += owned as usize;
            return;
        };
        let area = rings.iter().map(|r| ring_area(r)).sum::<f64>();
        let middle = frame.to_local(mean[0], mean[1]);
        if !self.seen.insert([(middle[0] * 20.0).round() as i64, (middle[1] * 20.0).round() as i64, (area * 4.0).round() as i64]) {
            self.twice += owned as usize;
            return;
        }
        let known = b.height_m.filter(|h| b.height_source.as_deref() != Some("unknown") && (1.0..1000.0).contains(h)).map(|h| h as f32);
        self.out.push(Shape { raw: k, owned, rings, area, middle, known, roof: if owned { roof } else { Vec::new() } });
    }
    fn report(&self, notes: &mut Vec<String>) {
        if self.uncovered > 0 {
            notes.push(format!("{} buildings were left out: no roof could be fitted to their outline.", self.uncovered));
        }
        if self.dropped > 0 {
            notes.push(format!("{} building outlines were left out: they cross themselves or are under 4 square metres.", self.dropped));
        }
        if self.holes > 0 {
            notes.push(format!("{} courtyards were left out: their outlines do not fit inside the building.", self.holes));
        }
        if self.twice > 0 {
            notes.push(format!("{} buildings mapped twice were drawn once.", self.twice));
        }
    }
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

/// `lift` puts a bridge that has no layer on the first one: it has to clear what it was built over.
fn ways(frame: &Frame, raw: &[RawRoad], lift: bool, notes: &mut Vec<String>) -> Vec<Way> {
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
            level: (r.level.unwrap_or(0.0).clamp(-9.0, 9.0) as i8).max(if lift && r.bridge { 1 } else { -9 }),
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
