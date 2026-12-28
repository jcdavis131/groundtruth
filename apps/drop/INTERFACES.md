# Drop in: frozen interfaces

A person zooms into a US city on arxiviq.com, presses "Drop in", and stands on the pavement of a city built live from
the site's own `/api/world/scene` and `/api/world/terrain`, with USDA aerial photos on the ground and roofs, the real
sun, moon and stars for that minute, walking, driving, traffic and people. Rust to plain wasm, WebGL2, no libraries in the page.

**Real:** street lines, footprints, ground heights, mapped building heights, aerial photos, sky positions, weather.
**Invented, and said so on the page:** facades, unmapped heights, road widths, kerbs, street furniture, cars, people.
Never add names of people, companies, parcels or business places.

## Space
Local metres, `f32` for drawing and `f64` for conversion: x east, y north, z up. Origin = the drop point, z 0 = NAVD88 0 minus `z0`
(`z0` = ground height at the drop point, or 0 where there is no terrain). Angles in radians; heading clockwise from north (0 = +y, pi/2 = +x).
`Frame::to_local(lon, lat)` is equirectangular with WGS84 curvature radii at the origin latitude; the same everywhere, so data stays consistent.

## Cells
Fixed world grid so that visitors share server caches: row `cy = floor(lat / 0.009)`; `lon_step(cy) = round(0.009 / cos(row centre latitude), 4 decimals)`;
`cx = floor(lon / lon_step)`. About 1 km square. Request = cell centre rounded to 5 decimals, `radius=560`.
Building belongs to the cell holding its outer-ring centroid (vertex mean). Roads are clipped to the cell box so every piece is owned once.

## crate `uni-city` (deps: uni-frames, serde, serde_json)
```rust
pub struct Frame { pub lat0: f64, pub lon0: f64, pub z0: f32 }  // to_local(lon,lat)->[f64;2], to_geo([f64;2])->[f64;2] (lon,lat)
#[derive(Clone,Copy,PartialEq,Eq,Hash,PartialOrd,Ord,Debug)] pub struct CellKey { pub cx: i32, pub cy: i32 }
impl CellKey { pub fn at(lat:f64,lon:f64)->Self; pub fn centre(self)->[f64;2] /*lat,lon*/; pub fn bounds(self)->[f64;4] /*w,s,e,n*/ }
pub struct Road { pub points: Vec<[f32;3]>, pub nodes: Vec<i64> /* OSM id, or negative unique at a clip */, pub half_width: f32, pub width_known: bool,
                  pub class: u8 /*0 motorway,1 primary/trunk,2 secondary/tertiary,3 residential/unclassified,4 service/other*/, pub oneway: i8 /*1,-1,0*/, pub bridge: bool, pub tunnel: bool, pub level: i8 }
pub struct Building { pub id: u64, pub rings: Vec<Vec<[f32;2]>> /*outer CCW, holes CW, not closed*/, pub base: f32 /*lowest ground at outline*/, pub height: f32, pub height_known: bool, pub seed: u32 }
pub struct Cell { pub key: CellKey, pub roads: Vec<Road>, pub buildings: Vec<Building>, pub grid: Option<Grid>, pub notes: Vec<String>, pub observed: Option<String>, pub known_heights: u32 }
pub fn parse_cell(frame:&mut Frame /* first cell sets z0 */, key: CellKey, scene:&[u8], terrain: Option<&[u8]>) -> Result<Cell,String>;
#[derive(Default)] pub struct City { .. }   // cells + spatial index
impl City { pub fn add(&mut self, cell: Cell); pub fn remove(&mut self, key: CellKey); pub fn cell(&self,key)->Option<&Cell>; pub fn cells(&self)->impl Iterator<Item=&Cell>;
  pub fn ground(&self,x:f32,y:f32)->Option<f32>;                       // terrain only; None outside loaded cells; no-terrain cells give 0
  pub fn inside_building(&self,x:f32,y:f32)->Option<f32>;               // roof height if inside a footprint
  pub fn push_out(&self, x:f32,y:f32,z:f32, radius:f32)->[f32;2];       // nearest free position for a circle against walls taller than z+0.5; robust to deep starts and corners
  pub fn ray(&self, from:[f32;3], to:[f32;3])->f32;                    // 0..1 fraction free of walls and ground, for the camera
  pub fn nearest_road(&self,x:f32,y:f32,max:f32)->Option<RoadHit>; }   // RoadHit{cell,road,segment,point:[f32;3],heading:f32,distance:f32}
pub struct Mesh { pub vertices: Vec<Vertex>, pub indices: Vec<u32> }
#[repr(C)] pub struct Vertex { pub pos:[f32;3], pub uv:[f32;2], pub normal:[i8;4] /*w = kind*/, pub data:[u16;4] }   // 36 bytes
pub fn mesh_cell(cell:&Cell, city:&City)->Mesh;
```
Vertex kinds (`normal.w`): 0 ground, 1 road, 2 pavement/kerb, 3 wall, 4 roof, 5 road paint (unused by default: shader paints roads).
- wall: `uv` = (metres along the whole ring from its first corner, metres above base); `data` = [seed & 65535, height in dm, this wall's length in dm, distance of its start along the ring in dm]. One quad per edge, base sunk 1 m.
- roof: `uv` = local x,y; data = [seed, height dm, 0, 0]. Triangulated with holes, own code. Add a 0.6 m parapet wall for buildings over 9 m (kind 3 rules, data[2]=0 marks parapet).
- road: strips draped on the ground (+0.06 m), resampled every 8 m or less; `uv` = (metres along, signed metres across); data = [class, half width in cm, oneway+1, metres to nearest end in dm capped 65535]. Pavement both sides for class 1..3, 2.2 m wide, raised 0.14 m with a kerb face, left out where it would cross another road's carriageway.
- ground: the terrain grid, clipped to the cell, sunk 0.35 m under carriageways so it never pokes through; uv = local x,y.
Target: Austin cell under 60 ms native, under 250k triangles.

## crate `uni-play` (deps: none)
```rust
pub trait World { fn ground(&self,x:f32,y:f32)->Option<f32>; fn push_out(&self,x:f32,y:f32,z:f32,radius:f32)->[f32;2]; fn ray(&self,from:[f32;3],to:[f32;3])->f32;
  fn headroom(&self,x:f32,y:f32,z:f32,radius:f32)->Option<f32> { None }  // how high feet now at z can rise before the head meets something that hangs there
  fn hanging_top(&self,x:f32,y:f32,z:f32)->Option<f32> { None }          // top of the highest thing here that hangs in the air and does not reach above z
  fn push_wheels(&self,x:f32,y:f32,z:f32,under:f32,radius:f32)->[f32;2] { self.push_out(x,y,z,radius) }  // for one circle of a car: z its middle, under how high its wheels carry it here
  fn bridge(&self,x:f32,y:f32,z:f32)->bool { false } }                      // is what carries a wheel here a bridge, and not the ground?
#[derive(Default,Clone,Copy)] pub struct Input { pub ahead:f32, pub side:f32, pub yaw:f32 /*rad this step*/, pub pitch:f32, pub run:bool, pub jump:bool, pub brake:bool, pub action:bool /*edge*/, pub camera:bool /*edge*/, pub fly:bool /*edge*/, pub up:f32 }
pub enum Mode { Walk, Drive, Fly }
pub struct Car { pub pos:[f32;3], pub heading:f32, pub pitch:f32, pub roll:f32, pub speed:f32, pub steer:f32, pub wheel:f32 /*spin rad*/, pub paint:u32, pub kind:u8 }
pub struct Player { pub mode:Mode, pub pos:[f32;3] /*feet*/, pub heading:f32, pub pitch:f32, pub speed:f32, pub stride:f32 /*0..1 gait phase*/, pub car:Option<Car>, pub first_person:bool, .. }
pub struct Eye { pub pos:[f32;3], pub heading:f32, pub pitch:f32, pub fov:f32 }
impl Player { pub fn new(pos,heading)->Self; pub fn step(&mut self, world:&dyn World, input:&Input, dt:f32); pub fn eye(&self, world:&dyn World)->Eye; pub fn enter(&mut self, car:Car); pub fn leave(&mut self, world:&dyn World)->Option<Car>; }
```
Fixed internal steps of 1/120 s with interpolation; same inputs give the same path at 30, 60 and 144 Hz. Bicycle-model car with tyre slip limits, load transfer, suspension over the ground under four wheels. Walk 1.5 m/s, run 5 m/s, jump, step up 0.35 m. Descent: `Player::arrive(height)` starts above and eases to the pavement in about 4 s.

## crate `uni-life` (deps: uni-city)
```rust
#[repr(C)] pub struct Mover { pub pos:[f32;3], pub heading:f32, pub pitch:f32, pub kind:f32 /*0 sedan,1 suv,2 van,3 bus,10 person*/, pub paint:u32 /*rgba8*/, pub phase:f32 /*wheel spin rad or stride 0..1*/ }  // 32 bytes
pub struct Life { .. }
impl Life { pub fn new(seed:u32)->Self; pub fn cells_changed(&mut self, city:&City); /* joins the streets of all cells at once */
  pub fn tend(&mut self, city:&City, player:[f32;3], seconds:f32)->bool; /* joins those of the cells around the player, with the work of that many seconds (INFINITY: all of it); true when done */ pub fn step(&mut self, city:&City, player:[f32;3], player_velocity:[f32;2], player_is_car:bool, dt:f32); pub fn movers(&self)->&[Mover];
  pub fn take_car(&mut self, near:[f32;3], reach:f32)->Option<Mover>;  /* parked or stopped car becomes the player's */ pub fn give_car(&mut self, m:Mover); }
pub fn model(kind:u8)->(Vec<ModelVertex>,Vec<u32>);  // #[repr(C)] ModelVertex{pos:[f32;3],normal:[i8;4],colour:[u8;4]/*a:255 paint,200 glass,150 tyre,100 head lamp,90 tail lamp,50 skin,40 clothes*/,limb:[f32;2]/*limb id, pivot height*/} 28 bytes; about 900 triangles or fewer
```
Traffic on the joined road graph (shared OSM node ids), on the right or, in cells with `left`, on the left: there lanes, turns, right of way and parked cars are an exact mirror image, and a car crossing a border changes sides at the next crossing, on a street with one way not at all. lane keeping, IDM following, stops for the player; at crossings whoever can be through what two ways share before the other comes near drives first, whoever comes second drives up to that place and waits there, and cars follow each other where two ways have become one, and all of that is still agreed when the streets are joined anew: a car whose lane has moved slides over to it within some seconds, and one with no lane left within 7 m is taken away at once, seen or not; parked cars along class 3 streets; people on pavements. Up to 90 cars and 120 people within 350 m, spawned out of sight; nothing beyond.
The game calls `tend` once a picture with the time the picture stands: a cell joins the network of streets 600 m from the player, and the old network carries the traffic until the next is whole. The next is made with about 1 ms of work per sixtieth of a second on average. The longest step in a fast flight over Austin took 5 to 7 ms at 60 pictures a second, 6 to 9 ms at 30 and 11 to 13 ms at 20 (busy desktop processor): a few stages and the change-over cannot be divided, and the work per picture grows with its time. What was begun is finished before anything newer is looked at. A cell more than 900 m away is left out of the next network. Flying away from it is no reason to make one; taking it out of the city at 1700 m is, if it was still in. All crossings of a network together have one limit, `TOIL`, for the pairs that their turns are: every turn is compared with every other of its crossing. The crossings with the fewest come first, and those that are left without get no turns: no car sets out for such a crossing, one that is on its way there waits at the line until nobody sees it, and one that is on the crossing at that moment is gone at once. Many middling crossings in a made-up block can take a real one's turns in the block beside it. Nine recorded blocks of Tokyo need a third of the limit. It knows the number of the turns, not their length: a made-up reply of 12 kB, 600 turns of a kilometre each through short streets that the crossing has swallowed, still holds one step for 50 s, and one of 0.11 MB, 18 smaller crossings of that kind in one place, takes 2 GB of memory and ends the engine. Joining all loaded cells at every change took 0.5 s and more over a dense city. Deterministic from seed + address.

## wasm `uni-drop` (owner: integrator) and page
Exports: `memory`, `alloc(len)->ptr`, `release(ptr,len)`, `abi()->i32` (=3), `message_ptr/message_len` (UTF-8 of the last error or JSON status),
`open(lat,lon,heading,unix_s:f64)->i32`, `wanted()->ptr` (i32: n, then cx,cy pairs, most urgent first, cells not loaded), `request(cx,cy)->ptr` (f64 lat, lon, radius),
`keep_left(left:i32)` (cells begun from now on are in a place where everybody drives on the left (1) or on the right (0, as after `open`); it changes traffic, signal posts, the driver's seat and door; a page may ask whether the export is there), `cell_begin(cx,cy,scene_ptr,scene_len,terrain_ptr,terrain_len)` (copies the replies; a cell still being made is given up), `cell_step()->i32` (a few milliseconds of work on it: 0 more to do, 1 it stands and `mesh()` holds it, -1 failed, reason in message; until 1 the city does not know the cell, and one it replaces stays), `mesh()->ptr` (u32: vptr,vbytes,iptr,icount), `cell_remove(cx,cy)`, `to_drop()->ptr` (i32 n, pairs: cells now far away),
`step(dt, buttons:u32, ahead, side, yaw, pitch, up)`, `frame(aspect)->ptr` (f32 uniforms below), `movers()->ptr` (u32: ptr,count), `model(kind)->ptr` (u32: vptr,vbytes,iptr,icount), `stars()->ptr` (u32: ptr,count; each star f32 x,y,z J2000, magnitude, b-v), `status()` (JSON in message: mode, speed, lat, lon, street heading, heights known/total).
Button bits: 1 run, 2 jump, 4 brake, 8 action, 16 camera, 32 fly, 64 lights.
Frame uniforms (f32): 0-15 view-projection (column major, clip z -1..1), 16-18 eye, 19 time s, 20-22 sun direction (local), 23 sun altitude rad, 24-26 moon direction, 27 moon lit fraction, 28-36 J2000-to-local rotation (column major 3x3), 37 near, 38 far, 39 mode (0 walk,1 drive,2 fly), 40-55 inverse view-projection, 56-58 player position, 59 first person (0/1), 60-75 sun shadow matrix (texel-snapped, 160 m box around the player), 76 fov.
`web/look.js`: `export function createLook(gl, options)` -> `{ addCell(key,{vertices:Uint8Array,indices:Uint32Array,box:[w,s,e,n] /*local metres of the aerial picture*/, street:{left,white} /*everybody drives on the left; the line between the directions is white, not yellow; both false when left out*/}), takeCell(key,cell) /* the same in steps: a generator; only its first step reads what it is given, and the cell is drawn after its last */, setAerial(key, ImageBitmap|canvas), removeCell(key), setModels([{kind,vertices,indices}]) /* 4 is the bus with its doors on the left: drawn for movers of kind 3 that stand in a cell with `street.left` */, setStars(Float32Array), draw({u:Float32Array, movers:Uint8Array, moverCount, weather:{cloud 0..1, wet 0..1, visibilityM, wind}, width, height, spare /* ms a picture for the maps of the ground around the player; without it they are made at once */}), stats() -> {drawCalls,triangles,textureBytes,bufferBytes}, dispose() }`.
`web/net.js`: `export function createNet({api, onProgress})` -> `{ cell({lat,lon,radius}, signal) -> {scene:Uint8Array, terrain:Uint8Array|null, terrainNote}, aerial(bounds[w,s,e,n], signal) -> {bitmap, date, credit}, weather(lat,lon) }`. At most 2 scene requests at once, honours Retry-After, backs off, cancels. Aerial = `/api/terrain?op=naip&lon&lat` for the newest item id, then z17 `@2x.jpg` tiles from `https://planetarycomputer.microsoft.com/api/data/v1/item/tiles/WebMercatorQuad/{z}/{x}/{y}@2x.jpg?collection=naip&item={id}&assets=image&asset_bidx=image%7C1,2,3`, resampled to the box on a 2048 canvas.
`web/main.js` + `web/index.html`: joins them; `?lat=&lon=&heading=&from=` in the address; back link to the globe at the same place.

## Since ABI 2 (additions of CELL3.md; everything above still holds)
`uni-city`
```rust
#[repr(C)] pub struct Prop { pub pos:[f32;3], pub heading:f32, pub high:f32, pub kind:f32, pub paint:u32, pub wide:f32 }  // 32 bytes; `kind::{BROAD 30, NEEDLE 31, PALM 32, SIGNAL 40, LAMP 41}`
pub struct Crossing { pub nodes:Vec<(i64,[f32;2])>, pub axis:f32, pub offset:u8 /*half seconds*/ }   // one clock per crossing: signal nodes within 40 m
impl Crossing { pub fn group(&self, heading:f32 /*direction of travel*/)->u8; pub fn phase(&self, group:u8, time:f64)->f32; }  // phase 0..20 green, 20..23 amber, then red to 50
Cell { .., pub props:Vec<Prop>, pub crossings:Vec<Crossing>, pub cover:Option<Vec<u8>> /*COVER*COVER*4, None when nothing is mapped*/ }
impl Cell { pub fn water(&self,x,y)->Option<f32>; pub fn has_water(&self)->bool; }
impl City { pub fn water(&self,x:f32,y:f32)->Option<f32>;                  // height of the surface; bridges do not count, the water runs on under them
  pub fn in_water(&self,x:f32,y:f32,z:f32)->bool;                         // feet at z are in it: not on a bridge, not more than 2.5 m over the bank
  pub fn surface(&self,x:f32,y:f32,z:f32)->Option<f32>;                   // now also the water's surface
  pub fn push_out(..);                                                    // shores are low walls, the sides of a bridge over water too
  pub fn under_wheels(&self,x:f32,y:f32,z:f32)->Option<f32>;               // as surface, but no deck for people on foot
  pub fn push_walls(&self,x:f32,y:f32,z:f32,radius:f32)->[f32;2];          // walls alone, as push_out was: for roofs and for flying
  pub fn push_wheels(&self,x:f32,y:f32,z:f32,under:f32,radius:f32)->[f32;2]; // push_out for one circle of a car, z its middle: tops of parts against `under`, how high the car is carried here
  pub fn bridge(&self,x:f32,y:f32,z:f32)->bool;                            // is what carries a tyre at height z a bridge?
  pub fn headroom(..); pub fn hanging_top(..);                             // for `World`; None where nothing hangs in the air
  pub fn crossings(&self)->impl Iterator<Item=&Crossing>; }
```
- Vertex kind 6, water: `uv` = local x,y; `data[0]` = decimetres to the shore. It is cut to the ground's squares (under 8 m), narrow streams get a middle vertex. Beyond 60 m the distance is only a lower bound near the cell's border, so that neighbours agree. Banks and bed are kind 0; a short skirt hangs from the surface along the border.
- Water height: lowest survey heights nearby, averaged, 0.35 m under the ground of every corner; both neighbours work it out from the shared window, and `City::add` bends a new cell's water to its neighbours as it does the ground. A street that is no bridge or tunnel stays dry with a 1 m shoulder. Widths where none is mapped: river 20 m, canal 10 m, others 2.5 m.
- **Buildings made of parts** (`parts` in CELL3.md; a reply without them gives the same city as ever, bit for bit). `Building.from` is the lower edge above `base` (0 = stands on the ground), for parts and for whole buildings (`fromM`). Each part is a `Building` of its own in `Cell.buildings`, behind the outline if that is drawn too: same `id`, `seed` and `base`, `part: true`, `whole` = height of the highest of them. `Cell::houses()` and `status()` count such a building once, and its height as mapped if its own is or those of all parts are. When the ground is moved to meet a neighbour's, all of it moves alike. What begins above the ground has walls from its lower edge and an underside, and `ray` ends there; `inside_building` leaves out what one can walk under from a pavement, 0.2 m above the ground. Where the ground climbs towards it, people and cars stop as soon as less than 1.9 m is left below it (a car's springs give 0.1 m), a jump ends at the underside, and whoever comes down from the air lands on it. Whom a building stops is decided once, when its ground is known, and kept as `Building.stop`; people and every circle of a car read that one answer. It goes by the ground along and inside the outline of the part itself, not of its whole building, which may go on up or down a hill:
  - `House`, every building that stands on the ground and is no part: whoever has its top more than 0.5 m above their feet.
  - `Step`, a top nowhere more than 0.4 m above the ground: nobody.
  - `Wall`, any other: everybody beside it. If it is lower it is raised to 0.75 m above the highest ground, for one would walk over it there and be inside of it where the ground falls away. It may begin above the ground, as long as nobody finds 1.9 m of room below it anywhere. Where it reaches over into the next block it is raised to the ground there too, as soon as both are loaded (`meet`, `place`); a block that is drawn already is not drawn again for that. A step stays one there, however high it is over that ground.
  - `Head`, what hangs higher somewhere: whoever has it less than 1.9 m above their feet and is not on top of it.
  - For a car the top of a wall or a head is measured at each of its circles against the height at which its wheels carry it there (`Rig::carried`, `push_wheels`), while houses, shores and edges overhead are measured at its middle: a bus is 12 m long, and on a slope its front would be over a wall before its middle has come down to it. That height is the plane through what is under the four wheels where the car is at this moment, so that one place has one answer, and not what is under the circle: the end of a car on a bridge reaches out over the edge, and a part that is wholly below the bridge is nothing to it. A quarter of a metre is added, for a kerb under one wheel tips the plane. Under a wheel in the air the ground counts as far as 2.5 m below its place in the car, for there it will come down. Where a bridge carries another wheel (`World::bridge`) it does not: the wheel is out over the edge, and counts where the car holds it. So a car that has left the road, over a crest, on a slope of 40 % and more or off the side of a bridge, and comes down on a low part, or tips over the edge on to it, is put beside it, as it is with an ordinary house.
  - Streets, trees and lamps keep clear of parts that begin lower than 2.5 m, and not of the outline when the parts cover it. `Vertex.spare` of a wall is `whole` in dm if the part is lower than that, else 0: the page picks the style of the front by it, so that all parts of a building look alike.
- **Streets for people on foot** (`footways` in CELL3.md; a reply without them gives the same city as ever, bit for bit). They are a list of their own, `Cell { .., pub paths: Vec<Road> }` with `class` `FOOT` (5), so that nothing made for cars ever meets them: not lanes, not junctions, not signals.
  - Width, when none is mapped: 5 m for `pedestrian`, 1.5 m for `path`, 2 m for `footway` and `steps`; never under 1.2 m, and narrowed between houses as streets are. The usual widths are invented.
  - Drawn as pavement (kind 2), 0.2 m over the ground like one, with a kerb where nothing adjoins, and laid after all else, so that they only fill what streets and pavements leave open. `surface` gives that height.
  - A foot bridge has a deck as other bridges have, and leaves 4.5 m of room over every street it crosses that is on the ground or on a lower level. It rises to that as gently as its ends allow, each side for itself, at the most like steps (0.6 m a metre). An end that leads nowhere on the map comes down to the ground, unless it would have to be steeper than steps, or stands at a house and would have to be steeper than 0.16 m a metre: then it leads into a house and stays up. A bridge with no room to rise is left out, and `notes` says how many. Bridges for cars do not do this yet, so one may still hang low over a foot bridge.
  - Steps that touch a foot bridge belong to it and set how high it can stand. They begin at the edge of its deck.
  - Feet step on to a foot deck up to 0.34 m above them. Wheels find none: a car asks `under_wheels`, which in every lane gives what `surface` gives without foot streets. Foot tunnels and passages through houses are read, but not drawn.
  - Where one runs along the water it keeps a dry shoulder of 0.3 m, not 1 m: a quay is often no wider than the way on it. Invented trees in woods keep 0.8 m away.
- **The side everybody drives on** belongs to the cell, `Cell { .., pub left: bool }`, because a border can lie between two cells. `Reading::open(..)?.keep_left(true)` sets it; no reply says it, the page has to. Without it the city is the same as ever, bit for bit.
- Props: tree `paint` = leaf colour. `heading` of a signal is where its lamps look (towards the drivers it stops), of a lamp where its arm reaches. Heights are right once the cell is in a `City`. A lamp mapped on a house wall becomes a post in front of it.

`uni-life`: `set_clock(seconds)` before each `step` gives the time before that step (the page's clock, uniform 19); `clock()` reads it. `model(kind)` also serves 30, 31, 32, 40, 41, and 4 (`LEFT_BUS`): the bus with its doors on the left, for drawing movers of kind 3 where everybody drives on the left; signals and lamps look towards +y. Tunnels under water carry no cars. People also use `Cell::paths`, one for every 28 m as on pavements: they turn into them from a pavement within 4 m, cross their nodes in any direction, step aside for each other and turn back at dead ends. Cars never do, and their number does not depend on them.

`uni-drop`: `props()`, `cover()` and the status fields as in CELL3.md; `mesh_done` frees both along with the mesh. `cover()` gives side 0 only when there is nothing to read (before any cell, after `mesh_done`). Where there is no street for cars nearby, the visitor lands in the middle of the nearest street for people on foot, looking along it. A cell without any lands the visitor at the nearest dry, clear place to the point asked for, facing north unless a heading was given.
