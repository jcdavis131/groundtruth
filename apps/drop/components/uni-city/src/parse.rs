//! Turns the two site replies into a cell.
use crate::city::{HEAD, LOW, STEP};
use crate::cover::{Painter, channel};
use crate::ground::{Grid, SIDE, Survey};
use crate::heights::{Guess, Told, canopy_height};
use crate::index::{BIN, closest, dist2};
use crate::poly::{P2, inside, is_simple, ring_area, rings_meet, tidy, triangulate};
use crate::props::{self, RawTree, Site};
use crate::region::Region;
use crate::streets::{self, Crowd, Way};
use crate::water::{self, Outlines, Water};
use crate::{Building, Cell, CellKey, FOOT, Frame, KERB_HEIGHT, ROAD_LIFT, Stop, hash};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::value::RawValue;
use std::collections::{HashMap, HashSet};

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
    /// Streets for people on foot; replies had none before they were asked for. Each is read on its own, as one that cannot be
    /// read is no reason to go without the city.
    footways: Option<Vec<Box<RawValue>>>,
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
struct RawPath {
    id: String,
    node_ids: Vec<i64>,
    coordinates: Vec<[f64; 2]>,
    highway: String,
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
    /// "roof" for a roof on posts. Any other says nothing here.
    kind: Option<String>,
    /// Its lower edge above the ground, for what hangs in the air.
    from_m: Option<f64>,
    /// What the building is made of, if the map tells: a `RawPart` each, read on its own, as streets for people on foot are.
    parts: Option<Vec<Box<RawValue>>>,
    /// The parts are all of it, and its outline is not drawn.
    parts_cover: Option<bool>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawPart {
    rings: Vec<Vec<[f64; 2]>>,
    height_m: Option<f64>,
    from_m: Option<f64>,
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

/// Default half width, metres, of a street for people on foot.
fn path_kind(highway: &str) -> f32 {
    match highway {
        "pedestrian" => 2.5,
        "path" => 0.75,
        _ => 1.0,
    }
}

struct Shape {
    raw: usize,
    /// Position among the cell's own buildings, or none for a neighbour's.
    owned: bool,
    rings: Vec<Vec<[f32; 2]>>,
    area: f64,
    middle: [f64; 2],
    known: Option<f32>,
    /// Of its lower edge: more than 0 for a bridge between houses, or a tower that begins on another's roof.
    from: f32,
    /// Triangles of the roof, for the cell's own buildings.
    roof: Vec<[u32; 3]>,
    parts: Vec<Part>,
    /// The parts are all of it.
    covered: bool,
    /// A roof on posts: one walks through below it.
    open: bool,
}
struct Part {
    rings: Vec<Vec<[f32; 2]>>,
    from: f32,
    /// None is as high as the building.
    top: Option<f32>,
    roof: Vec<[u32; 3]>,
}
/// Nobody walks or drives below a part that hangs lower than this.
const CLEAR: f32 = 2.5;
/// A roof on posts is so thick.
const SLAB: f32 = 0.4;
/// How many corners the parts of buildings may have in one square of the search, `BIN` metres wide: each part counts with all of its own,
/// and with four at least, in every square that the box around it touches. Whoever drives above them asks about each of them many times in
/// a picture, about its corners and about the part itself. The fullest square found on a map so far has 2,995 (the cathedral of
/// Strasbourg, which has 1,470 or more wherever one is dropped in).
const PILE: u32 = 4_000;
/// Squares from the middle of a block to the edge of the count. What lies further out counts there.
const HALF: i32 = 64;
impl Shape {
    /// Is the outline drawn?
    fn drawn(&self) -> bool {
        !self.covered || self.parts.is_empty()
    }
    /// Without its parts, and standing on the ground. Returns 1 for one of the cell's own.
    fn flatten(&mut self) -> usize {
        self.parts.clear();
        self.from = 0.0;
        self.open = false;
        self.owned as usize
    }
    /// The outlines of what stands on the ground.
    fn feet(&self) -> impl Iterator<Item = &Vec<Vec<[f32; 2]>>> {
        let whole = (self.drawn() && !self.open).then_some((self.from, &self.rings));
        whole.into_iter().chain(self.parts.iter().map(|p| (p.from, &p.rings))).filter(|(from, _)| *from < CLEAR).map(|(_, rings)| rings)
    }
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
    Paths,
    Water,
    Banks,
    Shore,
    Houses,
    Cover,
    Plants,
    Decks,
}
/// Corners of outlines read in one step: a few milliseconds on a computer.
const CORNERS: usize = 2_500;
/// Rows of squares in which the shore is looked for in one step, at that pace.
const SHORE_ROWS: usize = 25;

/// One cell being read, in steps, so that the page can draw a picture between two of them.
pub struct Reading {
    frame: Frame,
    scene: Scene,
    nature: bool,
    survey: Option<Survey>,
    cell: Cell,
    outlines: Shapes,
    ways: Vec<Way>,
    paths: Vec<Way>,
    walls: Vec<([f32; 2], [f32; 2])>,
    /// What is mapped as water, on its way to being the cell's.
    flooded: Option<(Region, water::Heights)>,
    boxes: water::Boxes,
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
            paths: Vec::new(),
            walls: Vec::new(),
            flooded: None,
            boxes: water::Boxes::default(),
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

    /// On which side everybody drives in this cell: the replies do not say. Without this it is the right.
    pub fn keep_left(mut self, left: bool) -> Self {
        self.cell.left = left;
        self
    }

    /// One step. The cell comes with the last one; after that there is nothing left to ask for.
    pub fn step(&mut self) -> Option<Cell> {
        let Self { frame, scene, nature, survey, cell, outlines, ways, paths, walls, flooded, boxes, calm, notes, street_notes, stage, corners } = self;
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
                *ways = self::ways(frame, &scene.roads, *nature, cell.area.exact, street_notes);
                *walls = outlines.out.iter().flat_map(Shape::feet).flatten().flat_map(|r| (0..r.len()).map(|i| (r[i], r[(i + 1) % r.len()]))).collect();
                let (narrowed, tight) = streets::narrow(ways, walls, cell.area.exact);
                if narrowed > 0 {
                    street_notes.push(format!("{narrowed} street stretches were narrowed to fit between buildings."));
                }
                if tight > 0 {
                    street_notes.push(format!("{tight} street stretches run closer than 2.4 m to a mapped building or through one."));
                }
                if scene.footways.as_ref().is_none_or(|f| f.is_empty()) { Stage::Water } else { Stage::Paths }
            }
            Stage::Paths => {
                *paths = self::paths(frame, scene.footways.as_deref().unwrap_or_default(), ways, cell.area.exact, street_notes);
                let (narrowed, _) = streets::narrow(paths, walls, cell.area.exact);
                if narrowed > 0 {
                    street_notes.push(format!("{narrowed} streets for people on foot were narrowed to fit between buildings."));
                }
                Stage::Water
            }
            Stage::Water => {
                *flooded = if *nature { flood(frame, cell, scene, notes) } else { None }.map(|region| {
                    let sea = if survey.is_some() { -frame.z0 } else { 0.0 };
                    let level = water::heights(&region, sea, ground);
                    if let Some(grid) = &mut cell.grid {
                        *grid = level.own(grid.bounds, &level.ground);
                    }
                    (region, level)
                });
                if flooded.is_some() { Stage::Banks } else { Stage::Houses }
            }
            Stage::Banks => {
                if let Some((mut region, level)) = flooded.take() {
                    let mut dams = water::dams(ways, &region);
                    dams.extend(water::dams(paths, &region));
                    if region.subtract(&dams) {
                        *flooded = Some((region, level));
                    } else {
                        *calm = survey.is_some().then_some(level);
                    }
                }
                if flooded.is_some() { Stage::Shore } else { Stage::Houses }
            }
            Stage::Shore => {
                if let Some((region, level)) = flooded.take() {
                    let own = level.own(cell.area.bounds, &level.level);
                    cell.area.water = Some(Water::new(region, own));
                    *calm = survey.is_some().then_some(level);
                }
                let whole = cell.area.water.as_mut().is_none_or(|w| w.find_shore(boxes, corners.div_ceil(CORNERS / SHORE_ROWS)));
                if whole { Stage::Houses } else { Stage::Shore }
            }
            Stage::Houses => {
                let near = |x, y| near_ground(cell, calm.as_ref(), ground, x, y);
                let (buildings, known, open) = houses(scene, &outlines.out, &cell.area.bounds, near, notes);
                (cell.buildings, cell.known_heights) = (buildings, known);
                if !open.is_empty() {
                    let bodies = outlines.out.iter().flat_map(Shape::feet).map(|rings| &rings[..]).collect();
                    let site = Site::new(cell.area.exact, walls, bodies, [ways, paths], cell.area.water.as_ref());
                    // Where two roofs meet, the post of the higher one carries the lower one too.
                    let roof = |k: u32| &cell.buildings[k as usize];
                    let mut order: Vec<(f32, u64, usize)> = open.iter().enumerate().map(|(i, &k)| (roof(k).base + roof(k).from, roof(k).id, i)).collect();
                    order.sort_unstable_by(|a, b| b.0.total_cmp(&a.0).then(a.1.cmp(&b.1)));
                    let (mut stood, mut posts) = (HashMap::new(), vec![Vec::new(); open.len()]);
                    let (mut looked, mut bare) = (0, 0);
                    for (_, _, i) in order {
                        if looked < props::MOST_PLACES {
                            posts[i] = props::posts(&site, &roof(open[i]).rings[0], &mut stood, &mut looked);
                        } else {
                            bare += 1;
                        }
                    }
                    if bare > 0 {
                        notes.push(format!("{bare} roof{} no posts: there are too many in this cell.", if bare == 1 { " has" } else { "s have" }));
                    }
                    cell.posts = open.into_iter().zip(posts).collect();
                }
                for s in outlines.out.iter_mut().filter(|s| s.owned) {
                    let whole = s.drawn().then(|| core::mem::take(&mut s.roof));
                    cell.roofs.extend(whole.into_iter().chain(s.parts.iter_mut().map(|p| core::mem::take(&mut p.roof))));
                }
                notes.append(street_notes);
                if *nature { Stage::Cover } else { Stage::Decks }
            }
            Stage::Cover => {
                cell.cover = cover(frame, cell, scene, notes);
                Stage::Plants
            }
            Stage::Plants => {
                plant(frame, cell, scene, &outlines.out, walls, [ways, paths], notes);
                Stage::Decks
            }
            Stage::Decks => {
                // The deck of a bridge that leaves the reply's window is taken to carry on at height.
                let far = 40.0;
                let [w, s, e, n] = cell.area.exact;
                let near = |p: P2| near_ground(cell, calm.as_ref(), ground, p[0] as f32, p[1] as f32);
                let window = [w - far, s - far, e + far, n + far];
                // At a house: inside of its walls, or no more than 2 m in front of them.
                let house = |p: P2| {
                    let p = [p[0] as f32, p[1] as f32];
                    let by = |i: usize, a: [f32; 2], b: [f32; 2]| a[i].min(b[i]) < p[i] + 2.0 && a[i].max(b[i]) > p[i] - 2.0;
                    walls.iter().any(|&(a, b)| by(0, a, b) && by(1, a, b) && dist2(p, closest(p, a, b).0) < 4.0)
                        || outlines.out.iter().flat_map(Shape::feet).any(|rings| inside(rings, p[0], p[1]))
                };
                streets::heights(ways, window, &[], near, house);
                let [low, many] = streets::heights(paths, window, ways, near, house);
                if low > 0 {
                    notes.push(format!("{low} foot bridge{} left out: too short to rise over the street below.", if low == 1 { " was" } else { "s were" }));
                }
                if many > 0 {
                    notes.push(format!(
                        "{many} foot bridge{} left out: crossing or leading to more than a block can hold.",
                        if many == 1 { " was" } else { "s were" }
                    ));
                }
                let (roads, foot) = (streets::clip(core::mem::take(ways), cell.area.exact, near), streets::clip(core::mem::take(paths), cell.area.exact, near));
                (cell.roads, cell.area.ways, cell.area.origin) = roads;
                (cell.paths, cell.area.foot, cell.area.foot_origin) = foot;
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

/// The cell's own buildings, how many of their heights are mapped, and which of them are roofs that one walks below.
fn houses(
    scene: &Scene,
    shapes: &[Shape],
    bounds: &[f32; 4],
    near_ground: impl Fn(f32, f32) -> f32,
    notes: &mut Vec<String>,
) -> (Vec<Building>, u32, Vec<u32>) {
    let told: Vec<Told> =
        shapes.iter().filter_map(|s| Some(Told { id: number(&scene.buildings[s.raw].id), at: s.middle, area: s.area, height: s.known? as f64 })).collect();
    let guess = Guess::new(&told);
    if told.is_empty() && shapes.iter().any(|s| s.owned) {
        notes.push("No mapped building heights nearby: all are estimated from footprint size.".into());
    }
    let (mut raised, mut mapped, mut buildings, mut open) = (0, 0, Vec::new(), Vec::new());
    let most =
        across(shapes.iter().filter(|s| s.owned).flat_map(|s| s.parts.iter().map(|p| &p.rings).chain((s.from > 0.0 || s.open).then_some(&s.rings))), bounds);
    for s in shapes.iter().filter(|s| s.owned) {
        let raw = &scene.buildings[s.raw];
        let height = s.known.unwrap_or_else(|| {
            let height = guess.height(s.area, s.middle);
            if raw.kind.as_deref() == Some("roof") { height.min(canopy_height(s.area)) } else { height }
        });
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
        let above = |x: f32, y: f32| near_ground(x, y) - low;
        // On a slope a low roof would end up under the uphill ground.
        let least = if s.open { ground_of(&s.rings, bounds, most, above).1 + CLEAR + SLAB } else { high - low + 2.4 };
        raised += (height < least && s.known.is_some() && s.from == 0.0 && s.drawn()) as usize;
        let id = number(&raw.id);
        let one = |rings: &Vec<Vec<[f32; 2]>>, height: f32, known: bool| Building {
            id,
            rings: rings.clone(),
            base: low,
            height,
            from: 0.0,
            part: false,
            stop: Stop::House,
            whole: height,
            height_known: known,
            seed: hash(&[id]) as u32,
        };
        let known = s.known.is_some();
        let first = buildings.len();
        if s.drawn() {
            let height = height.max(if s.from == 0.0 {
                least
            } else if known {
                0.0
            } else {
                s.from + 3.0
            });
            if s.open {
                open.push(first as u32);
            }
            let from = if s.open { height - SLAB } else { s.from };
            let (height, stop) = if from > 0.0 { stops(&s.rings, bounds, most, from, height, above) } else { (height, Stop::House) };
            buildings.push(Building { from, stop, ..one(&s.rings, height, known) });
        }
        mapped += (known || !s.drawn() && s.parts.iter().all(|p| p.top.is_some())) as u32;
        buildings.extend(s.parts.iter().map(|p| {
            let (top, stop) = stops(&p.rings, bounds, most, p.from, p.top.unwrap_or(height.max(least)), above);
            Building { from: p.from, part: true, stop, ..one(&p.rings, top, known || p.top.is_some()) }
        }));
        let whole = buildings[first..].iter().map(|b| b.height).fold(0.0, f32::max);
        buildings[first..].iter_mut().for_each(|b| b.whole = whole);
    }
    if raised > 0 {
        notes.push(format!("{raised} mapped heights were raised to clear the uphill side of the building."));
    }
    (buildings, mapped, open)
}

/// Whom something stops that need not rise a storey above the ground, such as a step or a terrace, and how high its top is then. One
/// walks over it where it is low; if the ground then falls away until it is a wall, somebody would be inside of it. So it is a step all
/// over or made a wall all round.
fn stops(rings: &[Vec<[f32; 2]>], bounds: &[f32; 4], most: i32, from: f32, top: f32, ground: impl Fn(f32, f32) -> f32) -> (f32, Stop) {
    let (low, high) = ground_of(rings, bounds, most, ground);
    // What stands on the ground may be low, but not below it. What begins higher up and lies in the hill there stays in it.
    let top = if from > 0.0 { top } else { top.max(high + 0.1) };
    if top <= low + LOW {
        return (top, Stop::Step);
    }
    let room = from > 0.0 && from >= low + STEP + HEAD;
    (top.max(clear_of(high)), if room { Stop::Head } else { Stop::Wall })
}
/// The least height at which the top of a wall stops whoever stands on a pavement over this ground.
pub(crate) fn clear_of(ground: f32) -> f32 {
    ground + ROAD_LIFT + KERB_HEIGHT + STEP + 0.05
}
/// How many points of the ground are asked across one outline at most: all there are. Only thousands of outlines as large as the block would
/// take long, which no map has; then it is every other point of those over 120 m, and fewer still of larger ones.
pub(crate) fn across<'a>(outlines: impl Iterator<Item = &'a Vec<Vec<[f32; 2]>>>, bounds: &[f32; 4]) -> i32 {
    let points = |rings: &Vec<Vec<[f32; 2]>>| {
        let (from, to) = extent(&rings[0]);
        [0, 1].map(|k| (to[k] - from[k]) / (bounds[k + 2] - bounds[k]) * SIDE as f32 + 1.0).iter().product::<f32>()
    };
    if outlines.map(points).sum::<f32>() < 1e6 { i32::MAX } else { 16 }
}
/// South-west and north-east corner of the box around a ring.
pub(crate) fn extent(ring: &[[f32; 2]]) -> ([f32; 2], [f32; 2]) {
    ring.iter().fold(([f32::MAX; 2], [f32::MIN; 2]), |(a, b), p| ([a[0].min(p[0]), a[1].min(p[1])], [b[0].max(p[0]), b[1].max(p[1])]))
}
/// Lowest and highest ground along an outline and inside it. The ground is made of triangles between the points of a lattice over `bounds`,
/// so it is nowhere higher or lower than at a corner of the outline, where its edge goes from one triangle to the next, or at one of those
/// points inside of it. Of those about `most` are asked across an outline, see `across`.
pub(crate) fn ground_of(rings: &[Vec<[f32; 2]>], bounds: &[f32; 4], most: i32, ground: impl Fn(f32, f32) -> f32) -> (f32, f32) {
    let size = [0, 1].map(|k| (bounds[k + 2] - bounds[k]) / SIDE as f32);
    let (mut low, mut high) = (f32::MAX, f32::MIN);
    for ring in rings {
        for (i, &a) in ring.iter().enumerate() {
            let b = ring[(i + 1) % ring.len()];
            let mut ask = |t: f32| {
                let z = ground(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t);
                (low, high) = (low.min(z), high.max(z));
            };
            ask(0.0);
            // Triangles meet along the columns of the lattice, along its rows, and along one diagonal of each square.
            let [(u, du), (v, dv)] = [0, 1].map(|k| ((a[k] - bounds[k]) / size[k], (b[k] - a[k]) / size[k]));
            for (start, by) in [(u, du), (v, dv), (u - v, du - dv)].into_iter().filter(|l| l.1 != 0.0) {
                let (first, last) = (start.min(start + by).ceil() as i32, start.max(start + by).floor() as i32);
                (first..=last).for_each(|k| ask(((k as f32 - start) / by).clamp(0.0, 1.0)));
            }
        }
    }
    let (from, to) = extent(&rings[0]);
    let points = |axis: usize| {
        let (start, every) = (bounds[axis], size[axis]);
        let (first, last) = (((from[axis] - start) / every).ceil() as i32, ((to[axis] - start) / every).floor() as i32);
        (first..=last).step_by(1 + ((last - first).max(0) / most) as usize).map(move |k| start + every * k as f32)
    };
    for (x, y) in points(0).flat_map(|x| points(1).map(move |y| (x, y))) {
        let z = ground(x, y);
        if (z < low || z > high) && inside(rings, x, y) {
            (low, high) = (low.min(z), high.max(z));
        }
    }
    (low, high)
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
fn plant(frame: &Frame, cell: &mut Cell, scene: &Scene, shapes: &[Shape], walls: &[([f32; 2], [f32; 2])], ways: [&[Way]; 2], notes: &mut Vec<String>) {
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
    // No tree and no lamp grows through a roof, whoever walks below it.
    let roofs = || shapes.iter().filter(|s| s.open).map(|s| &s.rings);
    let bodies = shapes.iter().flat_map(Shape::feet).chain(roofs()).map(|rings| &rings[..]).collect();
    let edges = roofs().flatten().flat_map(|r| (0..r.len()).map(|i| (r[i], r[(i + 1) % r.len()])));
    let walls: Vec<_> = walls.iter().copied().chain(edges).collect();
    let site = Site::new(cell.area.exact, &walls, bodies, ways, cell.area.water.as_ref());
    let mut all = props::trees(&site, cell.key, &trees, cell.cover.as_deref().filter(|_| wood), notes);
    let ids: Vec<i64> = scene.signals.iter().map(|s| s.2).collect();
    let (posts, crossings) = props::signals(&site, &ids, cell.left, notes);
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
    /// The parts read of the building that is next, once its outline is.
    parts: Option<usize>,
    seen: HashSet<[i64; 3]>,
    here: [f32; 2],
    dropped: usize,
    twice: usize,
    holes: usize,
    uncovered: usize,
    odd: usize,
    /// Corners in each square, of all buildings that are not too much alone, and of the one read last. Empty until there is a part.
    piles: [Vec<u32>; 2],
    /// Of `out`, looked at for squares that are too full.
    looked: usize,
    piled: usize,
}
impl Shapes {
    fn new(frame: &Frame, key: CellKey, count: usize) -> Self {
        // Measured from the cell, which can be a long drive from the drop point.
        let [lat, lon] = key.centre();
        let here = frame.to_local(lon, lat).map(|v| v as f32);
        Self {
            out: Vec::with_capacity(count),
            next: 0,
            parts: None,
            seen: Default::default(),
            here,
            dropped: 0,
            twice: 0,
            holes: 0,
            uncovered: 0,
            odd: 0,
            piles: Default::default(),
            looked: 0,
            piled: 0,
        }
    }
    /// Reads on until about that many corners are done. True once all are.
    fn read(&mut self, frame: &Frame, key: CellKey, raw: &[RawBuilding], corners: usize) -> bool {
        let mut done = 0;
        while self.next < raw.len() && done < corners {
            let b = &raw[self.next];
            let parts = b.parts.as_deref().unwrap_or_default();
            let mut k = self.parts.unwrap_or_else(|| {
                let before = self.out.len();
                self.one(frame, key, self.next, b);
                done += 4 + b.rings.iter().map(Vec::len).sum::<usize>();
                // Without its outline nobody knows whose they are.
                if self.out.len() > before { 0 } else { parts.len() }
            });
            while k < parts.len() && done < corners {
                done += self.part(frame, &parts[k]);
                k += 1;
            }
            self.parts = (k < parts.len()).then_some(k);
            if self.parts.is_none() {
                done += self.settle();
                self.next += 1;
            }
        }
        if self.next < raw.len() {
            return false;
        }
        while !self.piles[0].is_empty() && self.looked < self.out.len() {
            if done >= corners {
                return false;
            }
            done += self.look();
        }
        true
    }
    fn one(&mut self, frame: &Frame, key: CellKey, k: usize, b: &RawBuilding) {
        let Some(first) = b.rings.first().filter(|r| r.len() >= 3) else {
            self.dropped += 1;
            return;
        };
        let open = if first[0] == first[first.len() - 1] { &first[1..] } else { &first[..] };
        let mean = open.iter().fold([0.0; 2], |s, p| [s[0] + p[0] / open.len() as f64, s[1] + p[1] / open.len() as f64]);
        let owned = CellKey::at(mean[1], mean[0]) == key;
        let Some(rings) = self.rings(frame, &b.rings, 4.0, owned) else {
            self.dropped += owned as usize;
            return;
        };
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
        let from = b.from_m.map_or(0.0, |f| f as f32).max(0.0);
        let from = if from < 1000.0 && known.is_none_or(|h| h - from >= 0.1) { from } else { 0.0 };
        // One that is mapped too low to walk under stays a block.
        let bare = b.parts.as_ref().is_none_or(Vec::is_empty) && from == 0.0;
        let open = b.kind.as_deref() == Some("roof") && bare && known.is_none_or(|h| h - SLAB >= CLEAR);
        let roof = if owned { roof } else { Vec::new() };
        self.out.push(Shape { raw: k, owned, rings, area, middle, known, from, roof, parts: Vec::new(), covered: b.parts_cover == Some(true), open });
    }
    /// One more part of the building read last. Returns how much work it was, in corners.
    fn part(&mut self, frame: &Frame, raw: &RawValue) -> usize {
        let owned = self.out.last().is_some_and(|s| s.owned);
        let Ok(p) = serde_json::from_slice::<RawPart>(raw.get().as_bytes()) else {
            self.odd += owned as usize;
            return 4 + raw.get().len() / 40;
        };
        let work = 4 + p.rings.iter().map(Vec::len).sum::<usize>();
        let made = self.part_of(frame, &p);
        match (made, self.out.last_mut()) {
            (Some(mut part), Some(s)) => {
                let [x, y] = part.rings[0][0];
                let more = [ring_area(&part.rings[0]) as f32 * 40.0, part.from * 100.0, part.top.unwrap_or(0.0) * 100.0].map(|v| v.round() as u64);
                if self.seen.insert([(x * 20.0).round() as i64, (y * 20.0).round() as i64, hash(&[s.raw as u64, more[0], more[1], more[2]]) as i64]) {
                    if !owned {
                        part.roof = Vec::new();
                    }
                    s.parts.push(part);
                }
            }
            _ => self.odd += owned as usize,
        }
        work
    }
    /// The squares that the parts of a building touch, or its outline if it hangs: numbers of `piles`, each with the corners of the part.
    fn squares<'a>(here: [f32; 2], s: &'a Shape) -> impl Iterator<Item = (usize, u32)> + 'a {
        // Counted from where the frame begins, so that two blocks have the same squares.
        let at = move |v: f32, k: usize| ((v / BIN).floor() as i32 - (here[k] / BIN).floor() as i32 + HALF).clamp(0, 2 * HALF - 1);
        s.parts.iter().map(|p| &p.rings).chain((s.from > 0.0 || s.open).then_some(&s.rings)).flat_map(move |rings| {
            let ((a, b), n) = (extent(&rings[0]), rings.iter().map(Vec::len).sum::<usize>().max(4) as u32);
            (at(a[1], 1)..=at(b[1], 1)).flat_map(move |j| (at(a[0], 0)..=at(b[0], 0)).map(move |i| ((j * 2 * HALF + i) as usize, n)))
        })
    }
    /// Now that all parts of the building read last are known: if they fill a square alone, it is one block. Otherwise they count for those
    /// that they touch. Returns how much work it was, in corners.
    fn settle(&mut self) -> usize {
        let Some(s) = self.out.last_mut().filter(|s| s.raw == self.next && (s.from > 0.0 || s.open || !s.parts.is_empty())) else { return 0 };
        let [all, own] = &mut self.piles;
        if all.is_empty() {
            (*all, *own) = (vec![0; (4 * HALF * HALF) as usize], vec![0; (4 * HALF * HALF) as usize]);
        }
        let mut work = 0;
        let fits = Self::squares(self.here, s).all(|(k, n)| {
            work += 1;
            own[k] = own[k].saturating_add(n);
            own[k] <= PILE
        });
        for (k, n) in Self::squares(self.here, s).take(work) {
            own[k] = 0;
            all[k] = all[k].saturating_add(if fits { n } else { 0 });
        }
        if !fits {
            self.piled += s.flatten();
        }
        work / 50
    }
    /// One more building: where a square is too full with all that touch it, each of them is one block. It depends neither on their order nor
    /// on which of them are the cell's own, so the next block finds the same wherever it knows the same buildings.
    fn look(&mut self) -> usize {
        let s = &mut self.out[self.looked];
        let mut work = 0;
        let full = Self::squares(self.here, s).any(|(k, _)| {
            work += 1;
            self.piles[0][k] > PILE
        });
        if full {
            self.piled += s.flatten();
        }
        self.looked += 1;
        work / 50
    }
    fn part_of(&mut self, frame: &Frame, p: &RawPart) -> Option<Part> {
        let from = p.from_m.unwrap_or(0.0).max(0.0) as f32;
        let top = p.height_m.map(|h| h as f32);
        if !top.map_or(from == 0.0, |top| top < 1000.0 && top - from >= 0.1) {
            return None;
        }
        let rings = self.rings(frame, &p.rings, 0.05, false)?;
        // Parts reach over the outline here and there, but not to the next street.
        let reach = |rings: &[Vec<[f32; 2]>]| {
            rings[0].iter().fold([f32::MAX, f32::MAX, f32::MIN, f32::MIN], |b, p| [b[0].min(p[0]), b[1].min(p[1]), b[2].max(p[0]), b[3].max(p[1])])
        };
        let (own, all) = (reach(&rings), reach(&self.out.last()?.rings));
        if own[0] < all[0] - 20.0 || own[1] < all[1] - 20.0 || own[2] > all[2] + 20.0 || own[3] > all[3] + 20.0 {
            return None;
        }
        let roof = triangulate(&rings)?;
        Some(Part { rings, from, top, roof })
    }
    /// The rings of an outline as local points, those of its courtyards behind it. None if it crosses itself or is smaller than `least`.
    fn rings(&mut self, frame: &Frame, raw: &[Vec<[f64; 2]>], least: f64, count: bool) -> Option<Vec<Vec<[f32; 2]>>> {
        let mut rings: Vec<Vec<[f32; 2]>> = Vec::with_capacity(raw.len());
        for (i, ring) in raw.iter().enumerate() {
            let mut r: Vec<[f32; 2]> = ring.iter().map(|p| frame.to_local(p[0], p[1]).map(|v| v as f32)).collect();
            let sound = r.iter().all(|p| (p[0] - self.here[0]).abs() < 2e4 && (p[1] - self.here[1]).abs() < 2e4);
            if sound {
                tidy(&mut r);
            }
            let area = if sound { ring_area(&r) } else { 0.0 };
            let fits = sound && r.len() >= 3 && area.abs() >= if i == 0 { least } else { least.min(1.0) } && is_simple(&r);
            if (area > 0.0) != (i == 0) {
                r.reverse();
            }
            if i == 0 {
                if !fits {
                    return None;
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
                self.holes += count as usize;
            }
        }
        (!rings.is_empty()).then_some(rings)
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
        if self.piled > 0 {
            notes.push(format!("{} buildings are one block each: too many parts were mapped in one place.", self.piled));
        }
        if self.odd > 0 {
            notes.push(format!("{} building parts were left out: their outlines or heights cannot be used.", self.odd));
        }
    }
}

/// `lift` puts a bridge that has no layer on the first one: it has to clear what it was built over.
fn ways(frame: &Frame, raw: &[RawRoad], lift: bool, block: [f64; 4], notes: &mut Vec<String>) -> Vec<Way> {
    let mut bad = 0;
    let mut order = Vec::with_capacity(raw.len());
    for r in raw {
        let Some((mut points, mut nodes)) = line(frame, &r.coordinates, &r.node_ids) else {
            bad += 1;
            continue;
        };
        let (class, half) = road_kind(&r.highway);
        let width = r.width_m.filter(|w| (1.5..60.0).contains(w));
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
            stairs: false,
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
    let (all, mut crowd) = (order.len(), Crowd::new(block, Crowd::FOR_CARS));
    order.retain(|o| crowd.holds(&o.2.points));
    if order.len() < all {
        notes.push(format!("{} streets were left out: more than a block can hold.", all - order.len()));
    }
    streets::split(order.into_iter().map(|o| o.2).collect(), &HashSet::new(), block)
}
/// Local points and their nodes; none when fewer than two are of use.
fn line(frame: &Frame, coordinates: &[[f64; 2]], node_ids: &[i64]) -> Option<(Vec<P2>, Vec<i64>)> {
    if node_ids.len() != coordinates.len() || !coordinates.iter().all(|c| c[0].abs() <= 180.0 && c[1].abs() <= 90.0) {
        return None;
    }
    let (mut points, mut nodes) = (Vec::with_capacity(node_ids.len()), Vec::with_capacity(node_ids.len()));
    for (c, &n) in coordinates.iter().zip(node_ids) {
        let p = frame.to_local(c[0], c[1]);
        if points.last().is_some_and(|q: &P2| (q[0] - p[0]).hypot(q[1] - p[1]) < 0.02) {
            continue;
        }
        points.push(p);
        nodes.push(n);
    }
    (points.len() > 1).then_some((points, nodes))
}
/// The streets for people on foot, split where they meet each other or one of the `streets`.
fn paths(frame: &Frame, raw: &[Box<RawValue>], streets: &[Way], block: [f64; 4], notes: &mut Vec<String>) -> Vec<Way> {
    // No way in OpenStreetMap has more points than this.
    const MOST: usize = 2_000;
    let mut order = Vec::with_capacity(raw.len());
    for r in raw {
        let Ok(r) = serde_json::from_slice::<RawPath>(r.get().as_bytes()) else { continue };
        if r.node_ids.len() > MOST {
            continue;
        }
        let Some((points, nodes)) = line(frame, &r.coordinates, &r.node_ids) else { continue };
        let width = r.width_m.filter(|w| (0.5..60.0).contains(w));
        let way = Way {
            points,
            nodes,
            s: Vec::new(),
            z: Vec::new(),
            half: width.map_or_else(|| path_kind(&r.highway), |w| (w as f32 * 0.5).clamp(0.6, 10.0)),
            width_known: width.is_some(),
            class: FOOT,
            oneway: 0,
            bridge: r.bridge,
            tunnel: r.tunnel.unwrap_or(false),
            level: (r.level.unwrap_or(0.0).clamp(-9.0, 9.0) as i8).max(if r.bridge { 1 } else { -9 }),
            stairs: false,
            reach: [0.0; 2],
        };
        order.push((number(&r.id), r.highway == "steps" && !way.bridge && !way.tunnel, way));
    }
    if order.len() < raw.len() {
        notes
            .push(format!("{} streets for people on foot were left out: unreadable, or without two usable points, or with too many.", raw.len() - order.len()));
    }
    // Every cell must put them in the same order, whatever order the reply had.
    order.sort_by_key(|o| o.0);
    order.dedup_by_key(|o| o.0);
    let (all, mut crowd) = (order.len(), Crowd::new(block, Crowd::ON_FOOT));
    order.retain(|o| crowd.holds(&o.2.points));
    if order.len() < all {
        notes.push(format!("{} streets for people on foot were left out: more than a block can hold.", all - order.len()));
    }
    // Steps that lead up to a bridge hang in the air as it does.
    let decks: HashSet<i64> = streets.iter().chain(order.iter().map(|o| &o.2)).filter(|w| w.raised()).flat_map(|w| w.nodes.iter().copied()).collect();
    for (_, _, way) in order.iter_mut().filter(|o| o.1) {
        if [way.nodes.first(), way.nodes.last()].into_iter().flatten().any(|n| decks.contains(n)) {
            (way.bridge, way.level, way.stairs) = (true, 1, true);
        }
    }
    let streets = streets.iter().filter(|w| !w.tunnel).flat_map(|w| w.nodes.iter().copied()).collect();
    streets::split(order.into_iter().map(|o| o.2).collect(), &streets, block)
}

/// "osm:way:123" gives 123. Anything else, relations included, gets a hash with the top bit set.
fn number(id: &str) -> u64 {
    match id.strip_prefix("osm:way:").and_then(|n| n.parse::<u64>().ok()) {
        Some(n) if n < 1 << 63 => n,
        _ => id.bytes().fold(0xcbf2_9ce4_8422_2325u64, |h, b| (h ^ b as u64).wrapping_mul(0x100_0000_01b3)) | 1 << 63,
    }
}
