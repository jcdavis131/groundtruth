//! Real streets, footprints and ground turned into a walkable city. See INTERFACES.md.
//! Lines, outlines, ground and mapped heights are data; widths, unmapped heights, kerbs and bridge lifts are guesses.
mod city;
mod cover;
mod ground;
mod heights;
mod index;
mod mesh;
mod parse;
mod poly;
mod props;
mod region;
mod streets;
mod sweep;
mod water;

pub use city::{City, RoadHit};
pub use cover::COVER;
pub use ground::Grid;
pub use heights::{Guess, Rule, Told, canopy_height, estimate_height};
pub use mesh::{Mesh, Meshing, Vertex, mesh_cell};
pub use parse::{Reading, parse_cell, road_kind};
pub use poly::{ring_area, triangulate};
pub use props::{Crossing, Prop, kind};

pub(crate) use mesh::circle;

/// Metres between the draped ground and the road surface drawn on it.
pub const ROAD_LIFT: f32 = 0.06;
pub const KERB_HEIGHT: f32 = 0.14;
pub const PAVEMENT_WIDTH: f32 = 2.2;
/// Class of a street for people on foot. It is paved and as high as a pavement.
pub const FOOT: u8 = 5;
const ROW: f64 = 0.009;

/// Local metres around the drop point. `z0` is unset while it is 0 or NaN; the first cell with terrain sets it.
#[derive(Clone, Copy, Debug)]
pub struct Frame {
    pub lat0: f64,
    pub lon0: f64,
    pub z0: f32,
}
impl Frame {
    pub fn new(lat0: f64, lon0: f64) -> Self {
        Self { lat0, lon0, z0: 0.0 }
    }
    /// Metres per degree of longitude and latitude at the origin.
    fn metres(&self) -> [f64; 2] {
        const A: f64 = 6_378_137.0;
        const E2: f64 = 0.006_694_379_990_141_316;
        let (sin, cos) = self.lat0.to_radians().sin_cos();
        let w = 1.0 - E2 * sin * sin;
        [(A / w.sqrt() * cos).to_radians(), (A * (1.0 - E2) / (w * w.sqrt())).to_radians()]
    }
    pub fn to_local(&self, lon: f64, lat: f64) -> [f64; 2] {
        let k = self.metres();
        [(lon - self.lon0) * k[0], (lat - self.lat0) * k[1]]
    }
    /// Longitude and latitude of a local point.
    pub fn to_geo(&self, p: [f64; 2]) -> [f64; 2] {
        let k = self.metres();
        [self.lon0 + p[0] / k[0], self.lat0 + p[1] / k[1]]
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Debug)]
pub struct CellKey {
    pub cx: i32,
    pub cy: i32,
}
impl CellKey {
    fn lon_step(cy: i32) -> f64 {
        (ROW / ((cy as f64 + 0.5) * ROW).to_radians().cos() * 1e4).round() / 1e4
    }
    pub fn at(lat: f64, lon: f64) -> Self {
        let cy = (lat / ROW).floor() as i32;
        Self { cx: (lon / Self::lon_step(cy)).floor() as i32, cy }
    }
    /// Latitude and longitude of the middle.
    pub fn centre(self) -> [f64; 2] {
        [(self.cy as f64 + 0.5) * ROW, (self.cx as f64 + 0.5) * Self::lon_step(self.cy)]
    }
    /// West, south, east, north in degrees.
    pub fn bounds(self) -> [f64; 4] {
        let step = Self::lon_step(self.cy);
        [self.cx as f64 * step, self.cy as f64 * ROW, (self.cx + 1) as f64 * step, (self.cy + 1) as f64 * ROW]
    }
}

/// A stretch of street between two crossings, or up to the cell border.
/// Points run in the direction of travel, so `oneway` is 1 or 0. `points` z is the ground under the
/// road, or the deck of a bridge; the drawn surface is `ROAD_LIFT` higher.
#[derive(Clone, Debug)]
pub struct Road {
    pub points: Vec<[f32; 3]>,
    /// OSM node id; negative for points added at a border or along a long segment. Both cells give a border point the same id.
    pub nodes: Vec<i64>,
    pub half_width: f32,
    pub width_known: bool,
    /// 0 motorway, 1 primary/trunk, 2 secondary/tertiary, 3 residential/unclassified, 4 service/other; `FOOT` among a cell's `paths`.
    pub class: u8,
    pub oneway: i8,
    pub bridge: bool,
    pub tunnel: bool,
    pub level: i8,
}

/// Whom a building stops. It is decided once, by the ground along and inside its own outline, and holds for people and for wheels.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stop {
    /// An ordinary house: whoever does not stand on top of it.
    House,
    /// Nobody: it is low all over, and one steps on to it.
    Step,
    /// Everybody who stands on the ground beside it. If it begins above the ground, there is no room below it anywhere.
    Wall,
    /// It hangs in the air: whoever has no room below it, and is not on top of it.
    Head,
}

#[derive(Clone, Debug)]
pub struct Building {
    pub id: u64,
    /// Outer ring counter-clockwise, holes clockwise, not closed.
    pub rings: Vec<Vec<[f32; 2]>>,
    /// Lowest ground at the outline.
    pub base: f32,
    /// Of the roof, above `base`.
    pub height: f32,
    /// Of the lower edge, above `base`: 0 for what stands on the ground, more for what hangs in the air.
    pub from: f32,
    /// One of the parts of a building. They come one after the other, behind the outline if that is drawn too, with the same id and base.
    pub part: bool,
    pub stop: Stop,
    /// Height of the highest part, or its own if there are none: all parts of a building are drawn in one style.
    pub whole: f32,
    pub height_known: bool,
    pub seed: u32,
}

/// Do two that follow each other belong to one building?
fn together(a: &Building, b: &Building) -> bool {
    b.part && a.id == b.id
}

#[derive(Clone, Debug)]
pub struct Cell {
    pub key: CellKey,
    /// Everybody drives on the left here.
    pub left: bool,
    pub roads: Vec<Road>,
    /// Streets, ways, steps and bridges for people on foot, apart from the others: no car ever finds them.
    pub paths: Vec<Road>,
    pub buildings: Vec<Building>,
    /// None where there is no terrain: the ground is then flat at 0.
    pub grid: Option<Grid>,
    pub notes: Vec<String>,
    pub observed: Option<String>,
    pub known_heights: u32,
    pub area: Area,
    /// Trees, traffic signals and lamps. Their heights are right once the cell is in a `City`.
    pub props: Vec<Prop>,
    /// Crossings with traffic signals, in and just around the cell.
    pub crossings: Vec<Crossing>,
    /// `COVER` by `COVER` pixels RGBA over the cell's box, north row first: share of grass, wood, sand and paving. None when nothing is mapped.
    pub cover: Option<Vec<u8>>,
    /// Triangles of each building's roof, found while its outline was checked. Only the mesh needs them: a placed cell has none.
    pub(crate) roofs: Vec<Vec<[u32; 3]>>,
    /// The roofs that one walks below, in the order of `buildings`: which of them, and where its posts stand. Like lamps these stop nobody.
    pub posts: Vec<(u32, Vec<[f32; 2]>)>,
}
impl Cell {
    /// A flat cell with nothing on it.
    pub fn empty(frame: &Frame, key: CellKey) -> Self {
        let area = Area::new(frame, key);
        Self {
            key,
            left: false,
            roads: Vec::new(),
            paths: Vec::new(),
            buildings: Vec::new(),
            grid: None,
            notes: Vec::new(),
            observed: None,
            known_heights: 0,
            area,
            props: Vec::new(),
            crossings: Vec::new(),
            cover: None,
            roofs: Vec::new(),
            posts: Vec::new(),
        }
    }
    /// How many buildings there are: one of several parts counts once.
    pub fn houses(&self) -> usize {
        self.buildings.chunk_by(together).count()
    }
    /// Ground height, held at the border value outside the cell.
    pub fn ground(&self, x: f32, y: f32) -> f32 {
        self.grid.as_ref().map_or(0.0, |g| g.height(x, y))
    }
    /// Height of the water's surface at a place in the cell, none on dry land.
    pub fn water(&self, x: f32, y: f32) -> Option<f32> {
        self.area.water.as_ref().filter(|w| w.holds(x, y)).map(|w| w.height(x, y))
    }
    pub fn has_water(&self) -> bool {
        self.area.water.is_some()
    }
}

/// The cell's box in local metres, and the uncut streets in and just around it that the mesh is built from.
#[derive(Clone, Debug)]
pub struct Area {
    /// West, south, east, north.
    pub bounds: [f32; 4],
    pub(crate) exact: [f64; 4],
    pub(crate) ways: Vec<streets::Way>,
    /// For each of the cell's roads: its way and where on it the road starts, metres.
    pub(crate) origin: Vec<(u32, f64)>,
    /// The same for the cell's `paths`.
    pub(crate) foot: Vec<streets::Way>,
    pub(crate) foot_origin: Vec<(u32, f64)>,
    pub(crate) water: Option<water::Water>,
}
impl Area {
    pub fn new(frame: &Frame, key: CellKey) -> Self {
        let [w, s, e, n] = key.bounds();
        let (a, b) = (frame.to_local(w, s), frame.to_local(e, n));
        Self {
            bounds: [a[0] as f32, a[1] as f32, b[0] as f32, b[1] as f32],
            exact: [a[0], a[1], b[0], b[1]],
            ways: Vec::new(),
            origin: Vec::new(),
            foot: Vec::new(),
            foot_origin: Vec::new(),
            water: None,
        }
    }
}

pub(crate) fn hash(parts: &[u64]) -> u64 {
    let mut h = 0xcbf2_9ce4_8422_2325u64;
    for &p in parts {
        h = (h ^ p).wrapping_mul(0x9E37_79B9_7F4A_7C15);
        h ^= h >> 29;
    }
    h = h.wrapping_mul(0xBF58_476D_1CE4_E5B9);
    h ^ (h >> 32)
}
