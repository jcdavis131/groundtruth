//! Joins the city, the sky, the player and the traffic. `Drop` is plain Rust; `abi` is what the page calls.
//! See INTERFACES.md for the layout of everything handed over.
#[cfg(target_arch = "wasm32")]
mod abi;
mod view;

use std::collections::HashMap;
use uni_city::{COVER, Cell, CellKey, City, Frame, Mesh, Meshing, Prop, Reading, kind};
use uni_frames::{AU_M, Instant, Site, V3, dot, norm, scale, sub, unit};
use uni_life::{LEFT_BUS, Life, Mover};
use uni_play::{Car, Eye, Input, Mode, Player, World};

pub const UNIFORMS: usize = 80;
/// Naked-eye stars, five f32 each: J2000 unit vector, Hipparcos magnitude, B-V colour. Built from data/hipparcos_bright.csv.
pub static STARS: &[u8] = include_bytes!("../stars.bin");
pub const MODELS: [u8; 11] = [0, 1, 2, 3, LEFT_BUS, 10, 30, 31, 32, 40, 41];

const KEEP_M: f32 = 1700.0;
const WANT_M: f32 = 800.0;
const NEAR: f32 = 0.12;
const FAR: f32 = 9000.0;
const PAVEMENT: f32 = 2.2;

pub mod button {
    pub const RUN: u32 = 1;
    pub const JUMP: u32 = 2;
    pub const BRAKE: u32 = 4;
    pub const ACTION: u32 = 8;
    pub const CAMERA: u32 = 16;
    pub const FLY: u32 = 32;
}

/// The city as the player at height `z` meets it: a bridge deck only counts for someone who can step on to it.
struct Streets<'a> {
    city: &'a City,
    z: f32,
    /// Water stops whoever walks or drives, not someone flying.
    flying: bool,
    /// Wheels find no foot bridge.
    driving: bool,
}

impl World for Streets<'_> {
    fn ground(&self, x: f32, y: f32) -> Option<f32> { if self.driving { self.city.under_wheels(x, y, self.z) } else { self.city.surface(x, y, self.z) } }
    fn push_out(&self, x: f32, y: f32, z: f32, radius: f32) -> [f32; 2] {
        // A circle this thin is a question about walls and roofs: the shore has neither.
        if self.flying || radius < 0.1 { self.city.push_walls(x, y, z, radius) } else { self.city.push_out(x, y, z, radius) }
    }
    fn push_wheels(&self, x: f32, y: f32, z: f32, under: f32, radius: f32, over: &[u64]) -> [f32; 2] { self.city.push_wheels(x, y, z, under, radius, over) }
    fn way_out(&self, x: f32, y: f32, z: f32, radius: f32, wheels: Option<(f32, &[u64])>, left: &mut u32) -> [f32; 2] { self.city.way_out(x, y, z, radius, !self.flying, wheels, left) }
    fn has_room(&self, x: f32, y: f32, z: f32, radius: f32, wheels: Option<(f32, &[u64])>) -> bool { self.city.has_room(x, y, z, radius, wheels.is_some() || !(self.flying || radius < 0.1), wheels) }
    fn over(&self, z: f32, circles: &[[f32; 4]], before: &[u64], deep: bool) -> Vec<u64> { self.city.over(z, circles, before, deep) }
    fn roof_of(&self, x: f32, y: f32, over: &[u64]) -> Option<f32> { self.city.roof_of(x, y, over) }
    fn ray(&self, from: [f32; 3], to: [f32; 3]) -> f32 { self.city.ray(from, to) }
    fn headroom(&self, x: f32, y: f32, z: f32, radius: f32) -> Option<f32> { self.city.headroom(x, y, z, radius) }
    fn hanging_top(&self, x: f32, y: f32, z: f32) -> Option<f32> { self.city.hanging_top(x, y, z) }
}

/// The street to land on: near the point asked for, on the ground, and not on a scrap cut off from the rest. One for cars, as it
/// has pavements; in a town without any, one for people on foot. How far its pavement is from its middle comes last.
fn landing_street(cell: &Cell) -> Option<([f32; 2], f32, f32)> {
    let beside = |(at, heading, half)| (at, heading, half + 0.5 * PAVEMENT);
    nearest_street(&cell.roads).map(beside).or_else(|| nearest_street(&cell.paths).map(|(at, heading, _)| (at, heading, 0.0)))
}
fn nearest_street(roads: &[uni_city::Road]) -> Option<([f32; 2], f32, f32)> {
    const CUT_OFF_M: f32 = 400.0;
    let mut group: HashMap<i64, i64> = HashMap::new();
    fn root(group: &mut HashMap<i64, i64>, mut n: i64) -> i64 {
        while let Some(&up) = group.get(&n) {
            if up == n { break; }
            let over = group.get(&up).copied().unwrap_or(up);
            group.insert(n, over);
            n = up;
        }
        group.entry(n).or_insert(n);
        n
    }
    let open = |r: &&uni_city::Road| !r.bridge && !r.tunnel && ((1..=3).contains(&r.class) || r.class == uni_city::FOOT) && r.points.len() == r.nodes.len();
    for r in roads.iter().filter(open) {
        for n in r.nodes.windows(2) {
            let (a, b) = (root(&mut group, n[0]), root(&mut group, n[1]));
            group.insert(a, b);
        }
    }
    let mut length: HashMap<i64, f32> = HashMap::new();
    let run = |p: &[[f32; 3]]| (p[1][0] - p[0][0]).hypot(p[1][1] - p[0][1]);
    for r in roads.iter().filter(open) {
        if let Some(&n) = r.nodes.first() { *length.entry(root(&mut group, n)).or_default() += r.points.windows(2).map(run).sum::<f32>(); }
    }
    let longest = length.values().copied().fold(0.0, f32::max);
    let mut best: Option<(f32, [f32; 2], f32, f32)> = None;
    for r in roads.iter().filter(open) {
        let Some(&n) = r.nodes.first() else { continue };
        if length.get(&root(&mut group, n)).copied().unwrap_or(0.0) < CUT_OFF_M.min(longest) { continue; }
        for p in r.points.windows(2) {
            let (d, n) = ([p[1][0] - p[0][0], p[1][1] - p[0][1]], run(p));
            if n < 0.01 { continue; }
            let t = (-(p[0][0] * d[0] + p[0][1] * d[1]) / (n * n)).clamp(0.0, 1.0);
            let at = [p[0][0] + d[0] * t, p[0][1] + d[1] * t];
            let away = at[0].hypot(at[1]);
            if best.is_none_or(|b| away < b.0) { best = Some((away, at, d[0].atan2(d[1]), r.half_width)); }
        }
    }
    best.filter(|b| b.0 < 700.0).map(|(_, at, heading, half)| (at, heading, half))
}

/// Directions in local axes (east, north, up) for one minute at one place.
#[derive(Clone, Copy, Debug)]
pub struct Sky {
    pub sun: V3,
    pub moon: V3,
    pub moon_lit: f64,
    /// J2000 to local, column major.
    pub stars: [f64; 9],
}

pub fn sky(site: Site, at: Instant) -> Result<Sky, String> {
    let me = site.j2000(at);
    let sun = scale(uni_bodies::earth(at)?, -AU_M);
    let moon = scale(uni_bodies::moon(at), 1000.0);
    let look = |v: V3| unit(site.enu(sub(v, me), at));
    // Angle at the Moon between the Sun and Earth.
    let (to_sun, to_earth) = (unit(sub(sun, moon)), unit(scale(moon, -1.0)));
    let mut stars = [0.0; 9];
    for (i, axis) in [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]].into_iter().enumerate() {
        stars[i * 3..i * 3 + 3].copy_from_slice(&site.enu(axis, at));
    }
    debug_assert!(norm(me) > 6.3e6);
    Ok(Sky { sun: look(sun), moon: look(moon), moon_lit: 0.5 * (1.0 + dot(to_sun, to_earth)), stars })
}

/// A cell on its way in. The city knows nothing of it before it is whole, so nobody walks into a wall that is not drawn.
enum Coming {
    Replies { scene: Vec<u8>, terrain: Option<Vec<u8>>, left: bool },
    Reading(Box<Reading>),
    Shaping(Box<Cell>, Box<Meshing>),
    Whole(Box<Cell>, Mesh),
}

pub struct Drop {
    frame: Frame,
    city: City,
    life: Life,
    player: Player,
    /// Heading asked for in the address; none means along the street.
    heading: Option<f32>,
    placed: bool,
    landing_z: f32,
    unix_s: f64,
    clock: f64,
    held: u32,
    sky: Sky,
    sky_at: f64,
    movers: Vec<Mover>,
    coming: Option<(CellKey, Coming)>,
    /// Everybody drives on the left in the cells that come from now on.
    left: bool,
    props: Vec<Prop>,
    cover: Vec<u8>,
    pub uniforms: [f32; UNIFORMS],
}

impl Drop {
    pub fn open(lat: f64, lon: f64, heading: f64, unix_s: f64) -> Result<Self, String> {
        let site = Site::new(lat, lon, 0.0)?;
        if lat.abs() > 80.0 { return Err("places above 80 degrees latitude are not supported".into()); }
        if !unix_s.is_finite() { return Err("the time is not a number".into()); }
        let key = CellKey::at(lat, lon);
        let seed = (key.cx as u32).wrapping_mul(0x9E37_79B9) ^ (key.cy as u32).wrapping_mul(0x85EB_CA6B);
        let heading = heading.is_finite().then(|| heading.to_radians() as f32);
        Ok(Self {
            frame: Frame { lat0: lat, lon0: lon, z0: 0.0 },
            city: City::default(),
            life: Life::new(seed),
            player: Player::new([0.0; 3], heading.unwrap_or(0.0)),
            heading,
            placed: false,
            landing_z: 0.0,
            unix_s,
            clock: 0.0,
            held: 0,
            sky: sky(site, Instant::from_unix(unix_s))?,
            sky_at: 0.0,
            movers: Vec::with_capacity(256),
            coming: None,
            left: false,
            props: Vec::new(),
            cover: Vec::new(),
            uniforms: [0.0; UNIFORMS],
        })
    }

    pub fn city(&self) -> &City { &self.city }
    pub fn player(&self) -> &Player { &self.player }
    pub fn sky(&self) -> &Sky { &self.sky }
    pub fn placed(&self) -> bool { self.placed }

    fn place(&self) -> [f64; 2] {
        let [lon, lat] = self.frame.to_geo([self.player.pos[0] as f64, self.player.pos[1] as f64]);
        [lat, lon]
    }
    fn key_at(&self, x: f32, y: f32) -> CellKey {
        let [lon, lat] = self.frame.to_geo([x as f64, y as f64]);
        CellKey::at(lat, lon)
    }
    /// Distance from a point to a cell's box, metres.
    fn away(&self, key: CellKey, x: f32, y: f32) -> f32 {
        let [w, s, e, n] = key.bounds();
        let (a, b) = (self.frame.to_local(w, s), self.frame.to_local(e, n));
        let d = |v: f32, lo: f64, hi: f64| (lo as f32 - v).max(v - hi as f32).max(0.0);
        d(x, a[0], b[0]).hypot(d(y, a[1], b[1]))
    }
    /// Cell box in local metres: west, south, east, north.
    pub fn cell_box(&self, key: CellKey) -> [f32; 4] {
        let [w, s, e, n] = key.bounds();
        let (a, b) = (self.frame.to_local(w, s), self.frame.to_local(e, n));
        [a[0] as f32, a[1] as f32, b[0] as f32, b[1] as f32]
    }

    /// Cells not yet loaded, most urgent first: where the player is, then where they are heading.
    pub fn wanted(&self) -> Vec<CellKey> {
        let p = self.player.pos;
        let here = self.key_at(p[0], p[1]);
        let v = self.velocity();
        let ahead = [p[0] + v[0] * 12.0, p[1] + v[1] * 12.0];
        let mut found: Vec<(f32, CellKey)> = Vec::new();
        for i in -2..=2 {
            for j in -2..=2 {
                for from in [[p[0], p[1]], ahead] {
                    let key = self.key_at(from[0] + i as f32 * 0.5 * WANT_M, from[1] + j as f32 * 0.5 * WANT_M);
                    if self.city.cell(key).is_some() || found.iter().any(|f| f.1 == key) { continue; }
                    let rank = if key == here { -1.0 } else { self.away(key, p[0], p[1]).min(self.away(key, ahead[0], ahead[1]) + 60.0) };
                    if rank < WANT_M { found.push((rank, key)); }
                }
            }
        }
        found.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
        found.into_iter().map(|f| f.1).collect()
    }
    pub fn to_drop(&self) -> Vec<CellKey> {
        let p = self.player.pos;
        self.city.cells().map(|c| c.key).filter(|&k| self.away(k, p[0], p[1]) > KEEP_M).collect()
    }

    /// Adds a cell in one go and returns its mesh. `props` and `cover` then speak of this cell.
    pub fn cell_add(&mut self, key: CellKey, scene: &[u8], terrain: Option<&[u8]>) -> Result<Mesh, String> {
        self.cell_begin(key, scene, terrain);
        loop {
            if let Some(mesh) = self.cell_step()? { return Ok(mesh); }
        }
    }
    /// On which side everybody drives in the cells begun from now on, until told otherwise. At first it is the right.
    pub fn keep_left(&mut self, left: bool) { self.left = left; }
    /// Takes the replies for a cell that `cell_step` then makes, in place of any that was still being made.
    pub fn cell_begin(&mut self, key: CellKey, scene: &[u8], terrain: Option<&[u8]>) {
        self.coming = Some((key, Coming::Replies { scene: scene.to_vec(), terrain: terrain.map(<[u8]>::to_vec), left: self.left }));
    }
    /// A few milliseconds of work on the cell begun. Its mesh comes with the last step, which also puts it in the city,
    /// in place of the one with its key. After an error there is no cell being made any more.
    pub fn cell_step(&mut self) -> Result<Option<Mesh>, String> {
        let (key, stage) = self.coming.take().ok_or("no block is being made")?;
        let next = match stage {
            Coming::Replies { scene, terrain, left } => {
                Coming::Reading(Box::new(Reading::open(&mut self.frame, key, &scene, terrain.as_deref())?.keep_left(left)))
            }
            Coming::Reading(mut reading) => match reading.step() {
                None => Coming::Reading(reading),
                Some(cell) => {
                    let cell = Box::new(self.city.meet(cell));
                    let mesh = Box::new(Meshing::new(&cell));
                    Coming::Shaping(cell, mesh)
                }
            },
            Coming::Shaping(cell, mut mesh) => {
                if mesh.step(&cell, &self.city) { Coming::Whole(cell, mesh.into_mesh()) } else { Coming::Shaping(cell, mesh) }
            }
            Coming::Whole(mut cell, mesh) => {
                let first = self.city.cells().next().is_none();
                // A quarter of a megabyte that only the page needs, and only once.
                self.cover = cell.cover.take().unwrap_or_else(|| vec![0; COVER * COVER * 4]);
                self.city.place(*cell);
                self.props.clone_from(&self.city.cell(key).ok_or("the cell was not kept")?.props);
                if first || !self.placed { self.land(); }
                return Ok(Some(mesh));
            }
        };
        self.coming = Some((key, next));
        Ok(None)
    }
    /// Trees, signals and lamps of the last cell added.
    pub fn props(&self) -> &[Prop] { &self.props }
    /// Ground cover of the last cell added: `COVER` by `COVER` pixels RGBA, north row first.
    pub fn cover(&self) -> &[u8] { &self.cover }
    /// Gives back the memory of both.
    pub fn layers_done(&mut self) { (self.props, self.cover) = Default::default(); }
    /// Takes a cell out, and gives up on it if it is being made.
    pub fn cell_remove(&mut self, key: CellKey) {
        self.coming.take_if(|c| c.0 == key);
        self.city.remove(key);
    }

    fn streets(&self) -> Streets<'_> {
        Streets { city: &self.city, z: if self.player.arriving() { self.landing_z } else { self.player.pos[2] }, flying: matches!(self.player.mode, Mode::Fly), driving: matches!(self.player.mode, Mode::Drive) }
    }
    /// What feet would stand on away from streets: the ground, or the water over it.
    fn level(&self, x: f32, y: f32) -> Option<f32> {
        let ground = self.city.ground(x, y)?;
        Some(self.city.water(x, y).map_or(ground, |w| w.min(ground)))
    }

    /// Where there is no street to look along: the way that is open furthest, so that nobody lands facing a wall.
    fn widest_view(&self, feet: [f32; 3]) -> f32 {
        const WAYS: usize = 16;
        const FAR_M: f32 = 150.0;
        let turn = |k: usize| k as f32 * std::f32::consts::TAU / WAYS as f32;
        let clear: [f32; WAYS] = std::array::from_fn(|k| {
            let (east, north) = turn(k).sin_cos();
            self.city.ray([feet[0], feet[1], feet[2] + 2.5], [feet[0] + east * FAR_M, feet[1] + north * FAR_M, feet[2] + 6.0])
        });
        // Its neighbours count as well: a gap between two houses is not a view.
        let open = |k: usize| clear[k] + 0.5 * (clear[(k + 1) % WAYS] + clear[(k + WAYS - 1) % WAYS]);
        turn((0..WAYS).fold(0, |best, k| if open(k) > open(best) + 1e-3 { k } else { best }))
    }

    /// Puts the player on the pavement of the nearest street once there is ground under them.
    fn land(&mut self) {
        let Some(ground) = self.level(0.0, 0.0) else { return };
        let (mut spot, mut along) = ([0.0f32, 0.0], None);
        let [lon, lat] = self.frame.to_geo([0.0, 0.0]);
        if let Some((at, heading, side)) = self.city.cell(CellKey::at(lat, lon)).and_then(landing_street) {
            let right = [heading.cos(), -heading.sin()];
            // The side of the street that the chosen point is on, unless a building stands there.
            let sign = if right[0] * at[0] + right[1] * at[1] > 0.0 { -1.0 } else { 1.0 };
            let place = |s: f32| [at[0] + right[0] * side * s, at[1] + right[1] * side * s];
            spot = [sign, -sign].map(place).into_iter().find(|p| self.city.room_near(p[0], p[1], ground, 0.35, 0.3)).unwrap_or(at);
            along = Some(heading);
        }
        let z = self.level(spot[0], spot[1]).unwrap_or(ground);
        let free = self.city.push_out(spot[0], spot[1], z, 0.35);
        let low = self.city.ground(free[0], free[1]).unwrap_or(z);
        let z = self.city.surface(free[0], free[1], low + 0.2).unwrap_or(low);
        self.landing_z = z;
        self.player = Player::new([free[0], free[1], z], self.heading.or(along).unwrap_or_else(|| self.widest_view([free[0], free[1], z])));
        self.player.arrive(260.0);
        self.placed = true;
        // Nobody sees a picture yet: the traffic may take its time once.
        while !self.life.tend(&self.city, self.player.pos, f32::INFINITY) {}
    }

    fn velocity(&self) -> [f32; 2] {
        let (speed, heading) = match &self.player.car {
            Some(car) => (car.speed, car.heading),
            None => (self.player.speed, self.player.heading),
        };
        [heading.sin() * speed, heading.cos() * speed]
    }

    pub fn set_time(&mut self, unix_s: f64) {
        if unix_s.is_finite() {
            self.unix_s = unix_s - self.clock;
            self.sky_at = f64::NEG_INFINITY;
        }
    }
    /// The clock the cars see the signals by; the picture has it as uniform 19.
    pub fn signal_clock(&self) -> f64 { self.life.clock() }
    pub fn now(&self) -> f64 { self.unix_s + self.clock }

    #[allow(clippy::too_many_arguments)]
    pub fn step(&mut self, dt: f32, buttons: u32, ahead: f32, side: f32, yaw: f32, pitch: f32, up: f32) {
        let dt = if dt.is_finite() { dt.clamp(0.0, 0.25) } else { 0.0 };
        self.clock += dt as f64;
        let pressed = buttons & !self.held;
        self.held = buttons;
        if self.clock - self.sky_at > 2.0 {
            let [lat, lon] = self.place();
            if let Ok(s) = Site::new(lat, lon, 0.0).and_then(|site| sky(site, Instant::from_unix(self.now()))) { self.sky = s; }
            self.sky_at = self.clock;
        }
        if !self.placed { return; }
        let on = |bit| buttons & bit != 0;
        let clean = |v: f32| if v.is_finite() { v } else { 0.0 };
        let input = Input {
            ahead: clean(ahead).clamp(-1.0, 1.0), side: clean(side).clamp(-1.0, 1.0), yaw: clean(yaw), pitch: clean(pitch), up: clean(up).clamp(-1.0, 1.0),
            run: on(button::RUN), jump: on(button::JUMP), brake: on(button::BRAKE),
            action: pressed & button::ACTION != 0, camera: pressed & button::CAMERA != 0, fly: pressed & button::FLY != 0,
        };
        // Never walk off the loaded world: the edge holds until the next cell is in.
        let before = (self.player.pos, self.player.car);
        if input.action { self.door(); }
        let Streets { z, flying, driving, .. } = self.streets();
        self.player.step(&Streets { city: &self.city, z, flying, driving }, &input, dt);
        if self.city.ground(self.player.pos[0], self.player.pos[1]).is_none() {
            self.player.pos = before.0;
            self.player.speed = 0.0;
            if let (Some(car), Some(old)) = (self.player.car.as_mut(), before.1) { *car = Car { speed: 0.0, ..old }; }
        }
        // The signals run by the clock the page draws them with.
        self.life.set_clock(self.clock - dt as f64);
        self.life.tend(&self.city, self.player.pos, dt);
        self.life.step(&self.city, self.player.pos, self.velocity(), self.player.car.is_some(), dt);
        self.gather();
    }

    /// Get into the nearest free car, or out of this one.
    fn door(&mut self) {
        if self.player.car.is_some() {
            let Streets { z, flying, driving, .. } = self.streets();
            if let Some(car) = self.player.leave(&Streets { city: &self.city, z, flying, driving }) { self.life.give_car(as_mover(&car)); }
        } else if let Some(m) = self.life.take_car(self.player.pos, 4.5) {
            // A car from here, and it stays one across a border.
            self.player.right_seat = self.city.cell(self.key_at(m.pos[0], m.pos[1])).is_some_and(|c| c.left);
            self.player.enter(Car { pos: m.pos, heading: m.heading, pitch: m.pitch, roll: 0.0, speed: 0.0, steer: 0.0, wheel: m.phase, paint: m.paint, kind: m.kind as u8 });
        }
    }

    fn gather(&mut self) {
        self.movers.clear();
        self.movers.extend_from_slice(self.life.movers());
        let p = &self.player;
        // Squeezed against a wall, the camera would look out from inside the body.
        if p.hide_body(&self.streets()) { return; }
        match &p.car {
            Some(car) => self.movers.push(as_mover(car)),
            None if matches!(p.mode, Mode::Walk) && !p.arriving() => {
                self.movers.push(Mover { pos: p.pos, heading: p.heading, pitch: 0.0, kind: 10.0, paint: 0xFF_5A_3C_2E, phase: p.stride })
            }
            _ => {}
        }
    }
    pub fn movers(&self) -> &[Mover] { &self.movers }

    pub fn eye(&self) -> Eye {
        if self.placed { self.player.eye(&self.streets()) } else { Eye { pos: [0.0, 0.0, 300.0], heading: self.heading.unwrap_or(0.0), pitch: -0.6, fov: 1.1 } }
    }

    pub fn draw(&mut self, aspect: f32) -> &[f32; UNIFORMS] {
        let aspect = if aspect.is_finite() { aspect.clamp(0.2, 6.0) } else { 1.6 };
        let eye = self.eye();
        let (view, inverse) = view::camera(&eye, aspect, NEAR, FAR);
        let f = |v: V3| [v[0] as f32, v[1] as f32, v[2] as f32];
        let u = &mut self.uniforms;
        let p = self.player.pos;
        u[..16].copy_from_slice(&view);
        u[16..19].copy_from_slice(&eye.pos);
        u[19] = (self.clock % 86_400.0) as f32;
        u[20..23].copy_from_slice(&f(self.sky.sun));
        u[23] = self.sky.sun[2].asin() as f32;
        u[24..27].copy_from_slice(&f(self.sky.moon));
        u[27] = self.sky.moon_lit as f32;
        for (to, from) in u[28..37].iter_mut().zip(self.sky.stars) { *to = from as f32; }
        u[37] = NEAR;
        u[38] = FAR;
        u[39] = match self.player.mode { Mode::Walk => 0.0, Mode::Drive => 1.0, Mode::Fly => 2.0 };
        u[40..56].copy_from_slice(&inverse);
        u[56..59].copy_from_slice(&p);
        u[59] = f32::from(u8::from(self.player.first_person));
        // By night the Moon casts the shadows.
        let light = if self.sky.sun[2] > -0.02 || self.sky.moon[2] < 0.02 { f(self.sky.sun) } else { f(self.sky.moon) };
        u[60..76].copy_from_slice(&view::shadow(light, p, 160.0, 2048.0));
        u[76] = eye.fov;
        &self.uniforms
    }

    pub fn status(&self) -> String {
        let [lat, lon] = self.place();
        let (mut known, mut total, mut trees, mut signals, mut water) = (0, 0, 0, 0, false);
        for c in self.city.cells() {
            known += c.known_heights as usize;
            total += c.houses();
            signals += c.props.iter().filter(|p| p.kind == kind::SIGNAL).count();
            trees += c.props.iter().filter(|p| [kind::BROAD, kind::NEEDLE, kind::PALM].contains(&p.kind)).count();
            water |= c.has_water();
        }
        let mode = match self.player.mode { Mode::Walk => "walk", Mode::Drive => "drive", Mode::Fly => "fly" };
        let speed = self.player.car.map_or(self.player.speed, |c| c.speed);
        let can_enter = self.player.car.is_none() && self.life.movers().iter().any(|m| {
            m.kind < 10.0 && (m.pos[2] - self.player.pos[2]).abs() < 2.5 && (m.pos[0] - self.player.pos[0]).hypot(m.pos[1] - self.player.pos[1]) < 4.5
        });
        format!(
            r#"{{"placed":{},"mode":"{mode}","speed":{speed:.2},"heading":{:.4},"lat":{lat:.6},"lon":{lon:.6},"z":{:.2},"cells":{},"heightsKnown":{known},"buildings":{total},"trees":{trees},"signals":{signals},"water":{water},"nearCar":{can_enter},"sunAltitude":{:.3},"unix":{:.0}}}"#,
            self.placed, self.player.heading, self.player.pos[2] + self.frame.z0, self.city.cells().count(), self.sky.sun[2].asin().to_degrees(), self.now()
        )
    }
    pub fn cell_notes(&self, key: CellKey) -> Option<&Cell> { self.city.cell(key) }
}

fn as_mover(car: &Car) -> Mover {
    Mover { pos: car.pos, heading: car.heading, pitch: car.pitch, kind: car.kind as f32, paint: car.paint, phase: car.wheel }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Whoever goes only a little of the way out is led the same way as whoever goes all of it: also off the water on foot and at the wheel,
    /// and not in the air. And there is room where nobody is led away from, also for a circle so thin that it only asks about walls.
    #[test]
    fn a_little_of_the_way_is_the_same_way() {
        let key = CellKey::at(40.0, -100.0);
        let c = key.centre();
        let mut frame = Frame::new(c[0], c[1]);
        let ring = |[w, s, e, n]: [f64; 4]| {
            let corners = [[w, s], [e, s], [e, n], [w, n], [w, s]].map(|p| { let g = frame.to_geo(p); format!("[{:.8},{:.8}]", g[0], g[1]) });
            format!("[[{}]]", corners.join(","))
        };
        // Two houses in a pond, one of them of two parts.
        let part = |at: [f64; 4], height: f64| format!(r#"{{"rings":{},"heightM":{height}}}"#, ring(at));
        let text = format!(
            r#"{{"data":{{"schema":"arxiviq.scene/3","complete":true,"roads":[],"areas":[{{"id":"osm:way:9","kind":"water","rings":{}}}],"buildings":[{{"id":"osm:way:1","rings":{},"heightM":9,"heightSource":"published"}},{{"id":"osm:way:2","rings":{},"heightM":9,"heightSource":"published","partsCover":true,"parts":[{},{}]}}]}}}}"#,
            ring([-20.0, -12.0, 20.0, 12.0]), ring([-12.0, -3.0, -4.0, 3.0]), ring([4.0, -3.0, 12.0, 3.0]), part([4.0, -3.0, 8.0, 3.0], 5.0), part([8.0, -3.0, 12.0, 3.0], 9.0)
        );
        let mut city = City::default();
        city.add(uni_city::parse_cell(&mut frame, key, text.as_bytes(), None).unwrap());
        let mut n = [[0; 3]; 3];
        for k in 0..3000 {
            let [x, y] = [(k % 61) as f32 * 0.75 - 22.5, (k / 61) as f32 * 0.55 - 13.5];
            let (z, r) = ([0.0, 4.7][k % 2], [0.4, 0.92, 1.2][k % 3]);
            let over = if k % 5 == 0 { city.over(z, &[[x, y, z, r]], &[], true) } else { vec![] };
            for (who, flying, driving) in [(0, false, false), (1, true, false), (2, false, true)] {
                let w = Streets { city: &city, z, flying, driving };
                let all = if driving { w.push_wheels(x, y, z, z + 0.3, r, &over) } else { w.push_out(x, y, z, r) };
                let mut left = 300_000;
                assert_eq!(w.way_out(x, y, z, r, driving.then_some((z + 0.3, &over[..])), &mut left), all, "{who} at {x}, {y}, {z}, {r} m wide");
                let dry = city.push_walls(x, y, z, r);
                assert_eq!(w.has_room(x, y, z, r, driving.then_some((z + 0.3, &over[..]))), all == [x, y], "{who} at {x}, {y}, {z}, {r} m wide");
                if !driving {
                    assert_eq!(w.has_room(x, y, z, 0.02, None), w.push_out(x, y, z, 0.02) == [x, y], "{who} at {x}, {y}, {z}");
                }
                n[who][0] += u32::from(all != [x, y]);
                n[who][2] += u32::from(left < 300_000);
                n[who][1] += u32::from(!driving && all != dry || driving && all != [x, y] && dry == [x, y]);
            }
        }
        assert!(n.iter().all(|n| n[0] > 100) && n[0][1] > 100 && n[1][1] == 0 && n[1][2] > 10 && n[2][1] > 100, "{n:?}");
    }
}
