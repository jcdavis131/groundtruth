//! Under and on top of what hangs in the air, on ground that climbs: the head stops people and cars, and nobody is moved further than
//! they went by themselves.
use uni_city::{CellKey, City, Frame, parse_cell};
use uni_drop::{Drop, button};
use uni_play::{Car, Input, Player, World};

const NOON: f64 = 1_798_048_800.0;
const DT: f32 = 1.0 / 60.0;
/// Room that people and cars need over their feet.
const ROOM: f32 = 1.9;

/// Edges west, south, east and north, lower edge and height.
type Slab = ([f64; 4], f64, f64);
/// How the slabs are told: each as a building of its own, or all as parts of one, whose outline goes round them.
#[derive(Clone, Copy, PartialEq)]
enum As { Houses, Parts }

fn key() -> CellKey { CellKey::at(40.0, -100.0) }
fn frame() -> Frame { let c = key().centre(); Frame::new(c[0], c[1]) }
fn scene(slabs: &[Slab], how: As) -> String {
    let f = frame();
    let corner = |x: f64, y: f64| { let g = f.to_geo([x, y]); format!("[{:.8},{:.8}]", g[0], g[1]) };
    let ring = |[w, s, e, n]: [f64; 4]| format!("[[{}]]", [corner(w, s), corner(e, s), corner(e, n), corner(w, n), corner(w, s)].join(","));
    let house = |(i, (at, from, height)): (usize, &Slab)| {
        format!(r#"{{"id":"osm:way:{}","rings":{},"heightM":{height},"heightSource":"published","fromM":{from}}}"#, i + 1, ring(*at))
    };
    let mut all: Vec<String> = slabs.iter().enumerate().map(house).collect();
    if how == As::Parts {
        // Each with an outline of its own, for heights count from the lowest ground along it.
        all = slabs.iter().enumerate().map(|(i, (at, from, height))| format!(
            r#"{{"id":"osm:way:{}","rings":{},"heightM":30,"heightSource":"published","partsCover":true,"parts":[{{"rings":{},"heightM":{height},"fromM":{from}}}]}}"#,
            i + 1, ring(*at), ring(*at)
        )).collect();
    }
    format!(r#"{{"data":{{"schema":"arxiviq.scene/3","complete":true,"roads":[],"buildings":[{}]}}}}"#, all.join(","))
}
fn terrain(height: impl Fn(f64, f64) -> f64) -> String {
    let (f, k) = (frame(), 129);
    let [w, s, e, n] = key().bounds();
    let (w, s, e, n) = (w - 0.003, s - 0.003, e + 0.003, n + 0.003);
    let at = |i: usize| f.to_local(w + (e - w) * (i % k) as f64 / (k - 1) as f64, n - (n - s) * (i / k) as f64 / (k - 1) as f64);
    let z: Vec<String> = (0..k * k).map(|i| { let p = at(i); format!("{:.4}", 100.0 + height(p[0], p[1])) }).collect();
    format!(
        r#"{{"data":{{"schema":"arxiviq.terrain/1","status":"ready","grid":{{"width":{k},"height":{k},"bbox":[{w},{s},{e},{n}],"elevationsM":[{}]}}}}}}"#,
        z.join(",")
    )
}
/// Somebody who has just landed in the middle of the cell, where there are no streets.
fn visitor(slabs: &[Slab], how: As, height: impl Fn(f64, f64) -> f64) -> Drop {
    let c = key().centre();
    let mut d = Drop::open(c[0], c[1], 0.0, NOON).unwrap();
    d.cell_add(key(), scene(slabs, how).as_bytes(), Some(terrain(height).as_bytes())).unwrap();
    for _ in 0..420 { d.step(DT, 0, 0.0, 0.0, 0.0, 0.0, 0.0); }
    d
}
fn far(a: [f32; 3], b: [f32; 3]) -> f32 { (a[0] - b[0]).hypot(a[1] - b[1]) }

struct Road<'a>(&'a City, f32);
impl World for Road<'_> {
    fn ground(&self, x: f32, y: f32) -> Option<f32> { self.0.under_wheels(x, y, self.1) }
    fn push_out(&self, x: f32, y: f32, z: f32, r: f32) -> [f32; 2] { if r < 0.1 { self.0.push_walls(x, y, z, r) } else { self.0.push_wheels(x, y, z, r) } }
    fn ray(&self, a: [f32; 3], b: [f32; 3]) -> f32 { self.0.ray(a, b) }
    fn headroom(&self, x: f32, y: f32, z: f32, r: f32) -> Option<f32> { self.0.headroom(x, y, z, r) }
    fn hanging_top(&self, x: f32, y: f32, z: f32) -> Option<f32> { self.0.hanging_top(x, y, z) }
}
fn city(slabs: &[Slab], how: As, height: impl Fn(f64, f64) -> f64) -> City {
    let mut city = City::default();
    city.add(parse_cell(&mut frame(), key(), scene(slabs, how).as_bytes(), Some(terrain(height).as_bytes())).unwrap());
    city
}
fn driver(city: &City, at: [f32; 2]) -> Player { at_the_wheel(city, at, 0.0, 0) }
/// Of a sedan, an SUV, a van or a bus.
fn at_the_wheel(city: &City, at: [f32; 2], heading: f32, kind: u8) -> Player {
    let pos = [at[0], at[1], city.ground(at[0], at[1]).unwrap()];
    let mut p = Player::new(pos, heading);
    p.enter(Car { pos, heading, pitch: 0.0, roll: 0.0, speed: 0.0, steer: 0.0, wheel: 0.0, paint: 0, kind });
    p
}

/// Ground that rises to the north, and a slab 40 m deep over it: the further in, the lower.
#[test]
fn where_the_ground_climbs_to_a_low_edge_one_stops() {
    for (rise, from, how) in [(0.05, 3.0, As::Houses), (0.03, 2.8, As::Parts), (0.08, 4.0, As::Parts)] {
        let slab = [([-30.0, 5.0, 30.0, 45.0], from, 14.0)];
        let low = city(&slab, how, |_, y| rise * y).cells().next().map(|c| c.buildings[0].base + c.buildings[0].from).unwrap();
        // On foot, running.
        let mut d = visitor(&slab, how, |_, y| rise * y);
        let mut most = 0.0f32;
        let mut go = |d: &mut Drop, ahead: f32, seconds: usize| for _ in 0..seconds * 60 {
            let was = d.player().pos;
            d.step(DT, button::RUN, ahead, 0.0, 0.0, 0.0, 0.0);
            most = most.max(far(was, d.player().pos));
        };
        go(&mut d, 1.0, 12);
        let [x, y, z] = d.player().pos;
        assert!(x.abs() < 0.1 && y > 15.0 && y < 45.0 && low - z > ROOM && low - z < ROOM + 0.03, "rise {rise}: on foot at {x} {y}, {} m under the edge", low - z);
        go(&mut d, -1.0, 12);
        assert!(d.player().pos[1] < 5.0 && most < 0.12, "and out again to {:?}, at most {most} m in a picture", d.player().pos);
        // At the wheel.
        let city = city(&slab, how, |_, y| rise * y);
        let mut p = driver(&city, [8.0, -30.0]);
        let drive = |p: &mut Player, ahead: f32, seconds: usize| {
            let mut most = 0.0f32;
            for _ in 0..seconds * 60 {
                let was = p.pos;
                p.step(&Road(&city, was[2]), &Input { ahead, ..Default::default() }, DT);
                most = most.max(far(was, p.pos) - was_speed(p) * DT);
            }
            most
        };
        let most = drive(&mut p, 0.4, 20);
        let [x, y, z] = p.pos;
        assert!((x - 8.0).abs() < 0.1 && y > 10.0 && y < 45.0 && low - z > ROOM && low - z < ROOM + 0.2, "rise {rise}: the car at {x} {y}, {} m under the edge", low - z);
        assert!(most < 0.35, "{most} m in a picture more than it drove");
        drive(&mut p, -1.0, 12);
        assert!(p.pos[1] < 5.0, "it backs out again, to {:?}", p.pos);
    }
}
/// What the wheels feel of a road lags behind it. A car that goes aslant would get along under the edge, deeper and deeper.
#[test]
fn a_car_that_goes_aslant_stops_too() {
    let city = city(&[([-60.0, 5.0, 60.0, 80.0], 6.0, 14.0)], As::Parts, |_, y| 0.08 * y.max(0.0));
    for (kind, ahead) in [(0, 0.4), (1, 0.4), (1, 1.0)] {
        let mut p = driver(&city, [8.0, -40.0]);
        let mut car = p.leave(&Road(&city, 0.0)).unwrap();
        (car.kind, car.heading) = (kind, 0.5);
        p.enter(car);
        for _ in 0..900 { p.step(&Road(&city, p.pos[2]), &Input { ahead, ..Default::default() }, DT); }
        let [x, y, z] = p.pos;
        let road = city.ground(x, y).unwrap();
        assert!(x < 65.0 && y > 45.0 && road - z < 0.12, "kind {kind}, {ahead}: at {x} {y}, {} m in its springs", road - z);
    }
}

/// A car stops with its roof at the edge and its wheels a little deeper than they would like: so it must be found again.
#[test]
fn whoever_gets_back_into_a_car_under_a_low_edge_stays_there() {
    let mut held = 0;
    for (rise, from) in [(0.05, 3.0), (0.08, 4.0), (0.12, 5.0)] {
        let city = city(&[([-30.0, 5.0, 30.0, 60.0], from, 14.0)], As::Parts, |_, y| rise * y);
        for ahead in [0.3, 0.4, 0.5, 0.6, 0.7] {
            let mut p = driver(&city, [8.0, -20.0]);
            let drive = |p: &mut Player, ahead: f32| p.step(&Road(&city, p.pos[2]), &Input { ahead, ..Default::default() }, DT);
            for _ in 0..1500 { drive(&mut p, ahead); }
            for _ in 0..120 { drive(&mut p, 0.0); }
            let was = p.pos;
            let road = city.under_wheels(was[0], was[1], was[2]).unwrap();
            held += (was[2] < road - 0.01) as usize;
            let car = p.leave(&Road(&city, was[2])).expect("it stands");
            assert!(far(was, p.pos) < 3.6, "rise {rise}, {ahead}: gets out at {:?}, the car is at {was:?}", p.pos);
            p.enter(car);
            for _ in 0..30 { drive(&mut p, 0.0); }
            assert!(far(was, p.pos) < 0.1, "rise {rise}, {ahead}: {} m from {was:?} to {:?}", far(was, p.pos), p.pos);
        }
    }
    assert!(held > 3, "only {held} cars were held down");
}
fn was_speed(p: &Player) -> f32 { p.car.as_ref().map_or(0.0, |c| c.speed.abs()) }

#[test]
fn a_jump_ends_at_the_underside() {
    for from in [2.0f32, 2.5, 2.8, 3.5] {
        let mut d = visitor(&[([-20.0, -15.0, 20.0, 15.0], from as f64, 12.0)], As::Parts, |_, _| 0.0);
        let at = d.player().pos;
        let (mut top, mut side) = (0.0f32, 0.0f32);
        for k in 0..60 {
            d.step(DT, if k < 3 { button::JUMP } else { 0 }, 0.0, 0.0, 0.0, 0.0, 0.0);
            (top, side) = (top.max(d.player().pos[2] - at[2]), side.max(far(at, d.player().pos)));
        }
        assert!((top - (from - ROOM).min(1.05)).abs() < 0.06, "under {from} m one jumps {top} m");
        assert!(side < 1e-3 && (d.player().pos[2] - at[2]).abs() < 1e-3, "moved {side} m, ends at {:?}", d.player().pos);
    }
}

/// The step is higher than the head allows: one gets over it with the feet a little in it, but never on to it.
#[test]
fn a_jump_on_to_something_low_ends_at_the_underside_too() {
    let mut d = visitor(&[([-20.0, -15.0, 20.0, 15.0], 2.3, 12.0), ([4.0, -14.0, 9.0, 14.0], 0.0, 0.75)], As::Parts, |_, _| 0.0);
    for k in 0..900 {
        let was = d.player().pos;
        // Off just before it, at full speed.
        d.step(DT, button::RUN | if (3.0..3.4).contains(&was[0]) { button::JUMP } else { 0 }, 0.0, 1.0, 0.0, 0.0, 0.0);
        let now = d.player().pos;
        assert!(far(was, now) < 0.15 && (now[0] > 20.0 || now[2] < 2.3 - ROOM + 0.02), "picture {k}: from {was:?} to {now:?}");
    }
    assert!(d.player().pos[0] > 20.0, "out on the other side: {:?}", d.player().pos);
}

#[test]
fn whoever_flies_lands_on_what_hangs_and_does_not_rise_into_it() {
    // Not quite the same outlines, or they would count as one house mapped twice.
    let (over, within) = ([30.0, -15.0, 70.0, 15.0], [33.0, -12.0, 67.0, 12.0]);
    for (slabs, roof) in [
        (vec![(over, 6.0, 12.0)], 12.0f32),
        (vec![(over, 0.0, 5.0), (within, 15.0, 30.0)], 30.0),
        (vec![(over, 0.0, 40.0), (within, 6.0, 12.0)], 40.0),
        (vec![(over, 0.0, 12.0)], 12.0),
    ] {
        let mut d = visitor(&slabs, As::Houses, |_, _| 0.0);
        d.step(DT, button::FLY, 0.0, 0.0, 0.0, 0.0, 0.0);
        for _ in 0..400 { d.step(DT, 0, 0.0, 0.0, 0.0, 0.0, 1.0); }
        for _ in 0..1500 { let p = d.player().pos; d.step(DT, 0, 0.0, ((50.0 - p[0]) / 8.0).clamp(-1.0, 1.0), 0.0, 0.0, 0.0); }
        d.step(DT, button::FLY, 0.0, 0.0, 0.0, 0.0, 0.0);
        for _ in 0..400 { d.step(DT, 0, 0.0, 0.0, 0.0, 0.0, 0.0); }
        let p = d.player().pos;
        assert!((p[0] - 50.0).abs() < 1.0 && (p[2] - roof).abs() < 0.01, "{slabs:?}: stands at {p:?}");
    }
    // One sinks a little into a roof before one lands.
    for deep in [0.05, 0.25, 0.45] {
        let mut d = visitor(&[(over, 6.0, 12.0)], As::Parts, |_, _| 0.0);
        d.step(DT, button::FLY, 0.0, 0.0, 0.0, 0.0, 0.0);
        for _ in 0..200 { d.step(DT, 0, 0.0, 0.0, 0.0, 0.0, 1.0); }
        for _ in 0..1500 { let p = d.player().pos; d.step(DT, 0, 0.0, ((50.0 - p[0]) / 8.0).clamp(-1.0, 1.0), 0.0, 0.0, 0.0); }
        while d.player().pos[2] > 12.0 - deep { let z = d.player().pos[2]; d.step(DT, 0, 0.0, 0.0, 0.0, 0.0, if z > 14.0 { -1.0 } else { -0.1 }); }
        let was = d.player().pos;
        assert!(was[2] > 11.5, "{was:?}");
        d.step(DT, button::FLY, 0.0, 0.0, 0.0, 0.0, 0.0);
        for _ in 0..400 { d.step(DT, 0, 0.0, 0.0, 0.0, 0.0, 0.0); }
        let p = d.player().pos;
        assert!(far(was, p) < 0.5 && (p[2] - 12.0).abs() < 0.01, "{deep} m deep in it at {was:?}, then at {p:?}");
    }
    let mut d = visitor(&[([-20.0, -15.0, 20.0, 15.0], 8.0, 12.0)], As::Parts, |_, _| 0.0);
    d.step(DT, button::FLY, 0.0, 0.0, 0.0, 0.0, 0.0);
    for _ in 0..300 { d.step(DT, 0, 0.0, 0.0, 0.0, 0.0, 1.0); }
    let p = d.player().pos;
    assert!((p[2] - (8.0 - ROOM)).abs() < 0.05 && p[0].hypot(p[1]) < 0.1, "from below one gets to the underside: {p:?}");
}

/// A bus is 12 m long: on a slope its front is over a low wall before its middle has come down to it, and its rear is still on a step when
/// the ground has taken its middle below.
#[test]
fn low_parts_beside_a_slope_throw_no_car_whatever_its_length() {
    let pi = std::f32::consts::PI;
    let (mut over, mut stopped) = ([0; 4], [0; 4]);
    for kind in 0..4u8 { for fall in [0.1, 0.4] { for (from, top) in [(0.0, 0.4), (0.0, 0.6), (0.0, 1.5), (0.0, 2.4), (0.25, 0.7), (0.25, 2.0)] { for way in 0..4 { for turn in [0.0f32, 0.6] {
        // Down on to it, down from it, and along above it and below it.
        let (at, start, heading, hill): ([f64; 4], [f32; 2], f32, Box<dyn Fn(f64, f64) -> f64>) = match way {
            0 => ([-30.0, -30.0, 30.0, 0.0], [0.0, 30.0], pi + turn, Box::new(move |_, y| fall * y.max(0.0))),
            1 => ([-30.0, 0.0, 30.0, 16.0], [0.0, 30.0], pi + turn, Box::new(move |_, y| fall * y.min(0.0))),
            2 => ([-20.0, -40.0, -8.0, 40.0], [0.0, 30.0], pi + turn, Box::new(move |_, y| fall * y)),
            _ => ([8.0, -40.0, 20.0, 40.0], [0.0, -30.0], turn, Box::new(move |x, _| fall * x)),
        };
        let city = city(&[(at, from, top)], As::Parts, hill);
        let mut p = at_the_wheel(&city, start, heading, kind);
        for k in 0..540 {
            let (was, speed) = (p.pos, was_speed(&p));
            p.step(&Road(&city, was[2]), &Input { ahead: 1.0, ..Default::default() }, DT);
            let more = far(was, p.pos) - speed.max(was_speed(&p)) * DT;
            assert!(more < 0.36, "kind {kind}, slab from {from} to {top}, fall {fall}, way {way}, turn {turn}, picture {k}: {more} m more than it drove, from {was:?} to {:?}", p.pos);
        }
        // The first way ends on level ground: a step is driven over, anything higher is not.
        if way == 0 && turn == 0.0 { *if p.pos[1] < -10.0 { &mut over } else { &mut stopped }.get_mut(kind as usize).unwrap() += if top == 0.4 { 1 } else { 100 }; }
    } } } } }
    assert_eq!((over, stopped), ([2; 4], [1000; 4]), "steps driven over and walls that stopped them, for each kind");
}

/// The same in the whole game: somebody takes a car from the street and drives it down on to a low terrace.
#[test]
fn a_car_from_the_street_stops_at_a_low_terrace() {
    let hill = |_: f64, y: f64| 0.4 * (y - 6.0).max(0.0);
    let turn_to = |from: f32, to: f32| (to - from + std::f32::consts::PI).rem_euclid(std::f32::consts::TAU) - std::f32::consts::PI;
    for top in [0.6, 1.0] {
        let f = frame();
        let line: Vec<String> = [-140.0, -40.0, 40.0, 140.0].iter().map(|&x| { let g = f.to_geo([x, 50.0]); format!("[{:.8},{:.8}]", g[0], g[1]) }).collect();
        let road = format!(r#""roads":[{{"id":"osm:way:900","nodeIds":[1,2,3,4],"coordinates":[{}],"highway":"residential","oneway":"both","bridge":false,"tunnel":false,"level":null}}]"#, line.join(","));
        let scene = scene(&[([-150.0, -40.0, 150.0, 0.0], 0.0, top)], As::Parts).replace(r#""roads":[]"#, &road);
        let c = key().centre();
        let mut d = Drop::open(c[0], c[1], 0.0, NOON).unwrap();
        d.cell_add(key(), scene.as_bytes(), Some(terrain(hill).as_bytes())).unwrap();
        for _ in 0..420 { d.step(DT, 0, 0.0, 0.0, 0.0, 0.0, 0.0); }
        for k in 0..60 * 120 {
            let p = d.player().pos;
            let near = d.movers().iter().filter(|m| m.kind < 10.0).map(|m| [m.pos[0] - p[0], m.pos[1] - p[1]]).min_by(|a, b| a[0].hypot(a[1]).total_cmp(&b[0].hypot(b[1])));
            let Some(to) = near else { d.step(DT, 0, 0.0, 0.0, 0.0, 0.0, 0.0); continue };
            let turn = turn_to(d.player().heading, to[0].atan2(to[1])).clamp(-0.2, 0.2);
            d.step(DT, button::RUN | if k % 20 == 0 && to[0].hypot(to[1]) < 4.4 { button::ACTION } else { 0 }, 1.0, 0.0, turn, 0.0, 0.0);
            if d.player().car.is_some() { break; }
        }
        assert!(d.player().car.is_some(), "no car on the street");
        // South, down the hill.
        for k in 0..60 * 40 {
            let (was, speed, heading) = (d.player().pos, was_speed(d.player()), d.player().car.map_or(0.0, |c| c.heading));
            d.step(DT, 0, 1.0, (2.0 * turn_to(heading, std::f32::consts::PI)).clamp(-1.0, 1.0), 0.0, 0.0, 0.0);
            let more = far(was, d.player().pos) - speed.max(was_speed(d.player())) * DT;
            assert!(more < 0.36, "terrace of {top} m, picture {k}: {more} m more than it drove, from {was:?} to {:?}", d.player().pos);
        }
        let y = d.player().pos[1];
        assert!((0.9..9.0).contains(&y), "terrace of {top} m: the car ends at {:?}", d.player().pos);
    }
}

/// One building of a tower and something low, on ground that is not level: how high the low part is above the ground around it says
/// nothing about how high it is above the lowest ground of the building. Cars of all four kinds drive over what people step over, on a
/// street, off its pavement and back; and they stop where people do.
#[test]
fn a_low_part_of_a_larger_building_is_a_step_or_a_wall_by_its_own_ground() {
    let block = |tower: [f64; 4], low: [f64; 4], top: f64, street: Option<f64>, height: &dyn Fn(f64, f64) -> f64| {
        let f = frame();
        let corner = |x: f64, y: f64| { let g = f.to_geo([x, y]); format!("[{:.8},{:.8}]", g[0], g[1]) };
        let ring = |[w, s, e, n]: [f64; 4]| format!("[[{}]]", [corner(w, s), corner(e, s), corner(e, n), corner(w, n), corner(w, s)].join(","));
        let all = [tower[0].min(low[0]), tower[1].min(low[1]), tower[2].max(low[2]), tower[3].max(low[3])];
        let road = street.map_or(String::new(), |y| format!(
            r#"{{"id":"osm:way:900","nodeIds":[1,2,3,4],"coordinates":[{}],"highway":"residential","oneway":"both","bridge":false,"tunnel":false,"level":null}}"#,
            [-120.0, -40.0, 40.0, 120.0].map(|x| corner(x, y)).join(",")
        ));
        let scene = format!(
            r#"{{"data":{{"schema":"arxiviq.scene/3","complete":true,"roads":[{road}],"buildings":[{{"id":"osm:way:1","rings":{},"heightM":30,"heightSource":"published","partsCover":true,"parts":[{{"rings":{},"heightM":30,"fromM":0}},{{"rings":{},"heightM":{top},"fromM":0}}]}}]}}}}"#,
            ring(all), ring(tower), ring(low)
        );
        let mut city = City::default();
        city.add(parse_cell(&mut frame(), key(), scene.as_bytes(), Some(terrain(height).as_bytes())).unwrap());
        city
    };
    // How far it is moved beyond its own way, at the most, in `seconds` in which it is steered like this.
    let drive = |city: &City, p: &mut Player, seconds: usize, side: &dyn Fn(usize) -> f32| {
        let mut most = 0.0f32;
        for k in 0..seconds * 60 {
            let (was, speed) = (p.pos, was_speed(p));
            p.step(&Road(city, was[2]), &Input { ahead: 0.4, side: side(k), ..Default::default() }, DT);
            most = most.max(far(was, p.pos) - speed.max(was_speed(p)) * DT);
        }
        most
    };
    let east = std::f32::consts::FRAC_PI_2;
    // The step lies 2 m higher than the ground under the tower. The street has a pavement 0.2 m above the ground.
    for top in [0.12, 0.3] {
        let city = block([-30.0, -40.0, 30.0, -5.0], [-30.0, 0.0, 30.0, 40.0], 2.0 + top, Some(20.0), &|_, y| 2.0 * ((y + 20.0) / 10.0).clamp(0.0, 1.0));
        for kind in 0..4 {
            for lane in [20.0, 23.0, 24.5, 32.0] {
                let mut p = at_the_wheel(&city, [-60.0, lane], east, kind);
                let most = drive(&city, &mut p, 14, &|_| 0.0);
                assert!(most < 0.36 && p.pos[0] > 35.0, "kind {kind} over a step of {top} m at {lane}: {most} m more than it drove, to {:?}", p.pos);
            }
            for (i, turn) in [0.15, 0.3, 0.6, 1.0, -0.15, -0.3, -0.6, -1.0].into_iter().enumerate() {
                let (from, long) = (330 + 25 * i, 40 + 15 * i);
                let mut p = at_the_wheel(&city, [-60.0, if i % 2 == 0 { 23.0 } else { 17.0 }], east, kind);
                let most = drive(&city, &mut p, 14, &|k| if (from..from + long).contains(&k) { turn } else { 0.0 });
                assert!(most < 0.36, "kind {kind}, {turn} off the pavement on to a step of {top} m: {most} m more than it drove, to {:?}", p.pos);
            }
        }
    }
    // In a hollow 1 m deep the same height above the building's lowest edge is a wall of 1.3 m.
    let city = block([-60.0, -60.0, -50.0, 60.0], [-20.0, -5.0, 60.0, 15.0], 0.3, None, &|x, y| -(1.0 - ((x.hypot(y) - 30.0) / 10.0).clamp(0.0, 1.0)));
    for kind in 0..4 {
        let mut p = at_the_wheel(&city, [3.0, -25.0], 0.0, kind);
        let most = drive(&city, &mut p, 8, &|_| 0.0);
        assert!(most < 0.36 && p.pos[1] < -5.0, "kind {kind} at a wall in a hollow: {most} m more than it drove, to {:?}", p.pos);
    }
}

/// Made-up places over hills full of slabs, some on legs, some low and hardly above the ground: whoever runs, jumps and drives about in
/// them never moves further in a picture than they went, and never ends inside something.
#[test]
fn nobody_is_thrown_about_on_hills_full_of_slabs() {
    let mut seed = 7u64;
    let mut dice = move || { seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407); ((seed >> 33) as f64 / (1u64 << 31) as f64).fract() };
    let (mut walked, mut driven, mut low, mut within) = (0.0f32, 0.0f32, 0, 0);
    for place in 0..40 {
        let how = [As::Houses, As::Parts][place % 2];
        // Where it is nearly level, what is low stays a step and is walked and driven over.
        let steep = [1.0, 1.0, 0.1][place % 3];
        let hill = |x: f64, y: f64| steep * (2.5 * (x / 17.0).sin() * (y / 23.0).cos() + 0.03 * x);
        let mut slabs: Vec<Slab> = Vec::new();
        for _ in 0..90 {
            let (x, y) = (dice() * 200.0 - 100.0, dice() * 200.0 - 100.0);
            let (w, h, from) = (4.0 + dice() * 30.0, 4.0 + dice() * 30.0, 1.0 + dice() * 5.0);
            // Both begin in the middle, which stays free for a bus.
            if x < 4.0 && x + w > -10.0 && y < 8.0 && y + h > -8.0 { continue; }
            slabs.push(([x, y, x + w, y + h], from, from + 0.2 + dice() * 6.0));
            if dice() < 0.3 { slabs.push(([x, y, x + 1.5, y + h], 0.0, from)); }
            if dice() < 0.3 { slabs.push(([x + w, y, x + w + 6.0, y + h], 0.0, 0.1 + dice() * (0.2 + 1.3 * steep))); }
        }
        let mut d = visitor(&slabs, how, hill);
        let mut turn = 0.0;
        for k in 0..60 * 60 {
            if k % 45 == 0 { turn = (dice() * 0.16 - 0.08) as f32; }
            let was = d.player().pos;
            d.step(DT, button::RUN | if k % 100 < 3 { button::JUMP } else { 0 }, 1.0, 0.0, turn, 0.0, 0.0);
            let now = d.player().pos;
            let step = far(was, now);
            // Who drops past the edge of a roof is put beside it: by no more than half a body.
            assert!(step < 5.0 * 1.08 * DT + 0.35, "place {place}, picture {k}: {step} m from {was:?} to {now:?}");
            // What is shown follows the feet softly, and may be a centimetre above them.
            let q = d.city().push_walls(now[0], now[1], now[2] - 0.015, 0.05);
            assert!((q[0] - now[0]).hypot(q[1] - now[1]) < 0.15, "place {place}, picture {k}: inside something at {now:?}");
            low += d.city().headroom(now[0], now[1], now[2], 0.35).is_some_and(|top| top - now[2] < 0.3) as usize;
            let over = |([w, s, e, n], from, _): &Slab| *from == 0.0 && (*w..*e).contains(&(now[0] as f64)) && (*s..*n).contains(&(now[1] as f64));
            within += slabs.iter().any(over) as usize;
            walked += step;
        }
        let city = city(&slabs, how, hill);
        let mut p = at_the_wheel(&city, [0.0, 0.0], 0.0, (place / 2 % 4) as u8);
        let mut steer = 0.0;
        for k in 0..60 * 60 {
            if k % 50 == 0 { steer = (dice() * 2.0 - 1.0) as f32; }
            // Backwards for a while now and then, as anybody does who is stuck.
            let ahead = if k % 400 < 280 { 0.5 } else { -0.7 };
            let (was, speed) = (p.pos, was_speed(&p));
            p.step(&Road(&city, was[2]), &Input { ahead, side: steer, ..Default::default() }, DT);
            let step = far(was, p.pos);
            assert!(step < speed.max(was_speed(&p)) * DT + 0.6, "place {place}, picture {k}: the car goes {step} m at {speed} m/s from {was:?} to {:?}", p.pos);
            driven += step;
        }
    }
    assert!(walked > 40.0 * 60.0 && driven > 40.0 * 40.0 && low > 1000 && within > 100, "walked {walked} m, drove {driven} m, {low} pictures with a low ceiling, {within} over or on something low");
}
