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
    fn push_out(&self, x: f32, y: f32, z: f32, r: f32) -> [f32; 2] { if r < 0.1 { self.0.push_walls(x, y, z, r) } else { self.0.push_out(x, y, z, r) } }
    fn push_wheels(&self, x: f32, y: f32, z: f32, under: f32, r: f32, over: &[u64]) -> [f32; 2] { self.0.push_wheels(x, y, z, under, r, over) }
    fn way_out(&self, x: f32, y: f32, z: f32, r: f32, wheels: Option<(f32, &[u64])>, left: &mut u32) -> [f32; 2] { self.0.way_out(x, y, z, r, true, wheels, left) }
    fn over(&self, z: f32, circles: &[[f32; 4]], before: &[u64], deep: bool) -> Vec<u64> { self.0.over(z, circles, before, deep) }
    fn roof_of(&self, x: f32, y: f32, over: &[u64]) -> Option<f32> { self.0.roof_of(x, y, over) }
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

fn turn_to(from: f32, to: f32) -> f32 { (to - from + std::f32::consts::PI).rem_euclid(std::f32::consts::TAU) - std::f32::consts::PI }
/// Runs to the nearest car of the traffic until it is slow enough to get in.
fn take_a_car(d: &mut Drop) {
    for k in 0..60 * 120 {
        let p = d.player().pos;
        let near = d.movers().iter().filter(|m| m.kind < 10.0).map(|m| [m.pos[0] - p[0], m.pos[1] - p[1]]).min_by(|a, b| a[0].hypot(a[1]).total_cmp(&b[0].hypot(b[1])));
        let Some(to) = near else { d.step(DT, 0, 0.0, 0.0, 0.0, 0.0, 0.0); continue };
        let turn = turn_to(d.player().heading, to[0].atan2(to[1])).clamp(-0.2, 0.2);
        d.step(DT, button::RUN | if k % 20 == 0 && to[0].hypot(to[1]) < 4.4 { button::ACTION } else { 0 }, 1.0, 0.0, turn, 0.0, 0.0);
        if d.player().car.is_some() { return; }
    }
    panic!("no car on the street");
}

/// The same in the whole game: somebody takes a car from the street and drives it down on to a low terrace.
#[test]
fn a_car_from_the_street_stops_at_a_low_terrace() {
    let hill = |_: f64, y: f64| 0.4 * y.max(0.0);
    for top in [0.6, 1.0] {
        let f = frame();
        let line: Vec<String> = [-140.0, -40.0, 40.0, 140.0].iter().map(|&x| { let g = f.to_geo([x, 50.0]); format!("[{:.8},{:.8}]", g[0], g[1]) }).collect();
        let road = format!(r#""roads":[{{"id":"osm:way:900","nodeIds":[1,2,3,4],"coordinates":[{}],"highway":"residential","oneway":"both","bridge":false,"tunnel":false,"level":null}}]"#, line.join(","));
        let scene = scene(&[([-150.0, -40.0, 150.0, 0.0], 0.0, top)], As::Parts).replace(r#""roads":[]"#, &road);
        let c = key().centre();
        let mut d = Drop::open(c[0], c[1], 0.0, NOON).unwrap();
        d.cell_add(key(), scene.as_bytes(), Some(terrain(hill).as_bytes())).unwrap();
        for _ in 0..420 { d.step(DT, 0, 0.0, 0.0, 0.0, 0.0, 0.0); }
        take_a_car(&mut d);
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

/// Up on a bridge and there with the nose out over its edge, above a part of a building that is lower than the bridge.
#[test]
fn a_car_from_the_street_looks_over_the_edge_of_a_bridge() {
    for top in [3.0, 3.5] {
        let f = frame();
        let road = |id: usize, from: f64, to: f64, bridge: bool| {
            let line = [from, to].map(|x| { let g = f.to_geo([x, 20.0]); format!("[{:.8},{:.8}]", g[0], g[1]) }).join(",");
            let level = if bridge { "1" } else { "null" };
            format!(r#"{{"id":"osm:way:{id}","nodeIds":[{id},{}],"coordinates":[{line}],"highway":"residential","oneway":"both","bridge":{bridge},"tunnel":false,"level":{level}}}"#, id + 1)
        };
        let roads = [road(1, -300.0, 40.0, false), road(2, 40.0, 380.0, true), road(3, 380.0, 480.0, false)].join(",");
        let scene = scene(&[([165.0, -40.0, 320.0, 80.0], 0.0, top)], As::Parts).replace(r#""roads":[]"#, &format!(r#""roads":[{roads}]"#));
        let (flat, c) = (terrain(|_, _| 0.0), key().centre());
        let half = parse_cell(&mut frame(), key(), scene.as_bytes(), Some(flat.as_bytes())).unwrap().roads.iter().find(|r| r.bridge).unwrap().half_width + 2.2;
        let mut d = Drop::open(c[0], c[1], 0.0, NOON).unwrap();
        d.cell_add(key(), scene.as_bytes(), Some(flat.as_bytes())).unwrap();
        for _ in 0..420 { d.step(DT, 0, 0.0, 0.0, 0.0, 0.0, 0.0); }
        take_a_car(&mut d);
        let long = [4.7, 4.75, 5.7][d.player().car.unwrap().kind as usize];
        // Along the street and up, then slowly to the right until a wheel is over the edge, and back again, or down: as long as the car is as
        // high as the bridge, what is below it is nothing to it.
        let (mut out, mut back) = (0.0f32, 0);
        for k in 0..60 * 120 {
            let ([x, y, z], speed, heading) = (d.player().pos, was_speed(d.player()), d.player().car.map_or(0.0, |c| c.heading));
            let turning = x > 200.0;
            if turning {
                out = out.max(20.0 - half - (y + 0.5 * long * heading.cos()));
                back += usize::from(out > 0.9);
                if back > 90 || z < 4.9 { break; }
            }
            let ahead = if back > 0 { -0.5 } else if speed > if turning { 1.0 } else if x > 120.0 { 4.0 } else { 9.0 } { -0.2 } else { 0.3 };
            let to = if turning { std::f32::consts::PI } else { 0.5 * std::f32::consts::PI - (0.1 * (20.0 - y)).atan() };
            d.step(DT, 0, ahead, if back > 0 { 0.0 } else { (2.0 * turn_to(heading, to)).clamp(-1.0, 1.0) }, 0.0, 0.0, 0.0);
            let more = far([x, y, z], d.player().pos) - speed.max(was_speed(d.player())) * DT;
            assert!(more < 0.36, "part of {top} m, picture {k}: {more} m more than it drove, from {:?} to {:?}", [x, y, z], d.player().pos);
        }
        assert!(out > 1.0 && back > 30, "part of {top} m: only {out} m out over the edge for {back} pictures, at the end at {:?}", d.player().pos);
    }
}

/// The same with a part that is somewhat lower than the bridge or a good deal: along the edge and over it, the car lands on its roof. There
/// one gets out, finds the car where it was left, drives on, and off the roof at its other end.
#[test]
fn a_car_from_the_street_goes_over_the_edge_of_a_bridge_on_to_a_roof() {
    for top in [4.9, 3.0] {
        let f = frame();
        let road = |id: usize, from: f64, to: f64, bridge: bool| {
            let line = [from, to].map(|x| { let g = f.to_geo([x, 20.0]); format!("[{:.8},{:.8}]", g[0], g[1]) }).join(",");
            let level = if bridge { "1" } else { "null" };
            format!(r#"{{"id":"osm:way:{id}","nodeIds":[{id},{}],"coordinates":[{line}],"highway":"residential","oneway":"both","bridge":{bridge},"tunnel":false,"level":{level}}}"#, id + 1)
        };
        let roads = [road(1, -300.0, 40.0, false), road(2, 40.0, 380.0, true), road(3, 380.0, 480.0, false)].join(",");
        let scene = scene(&[([165.0, -40.0, 320.0, 80.0], 0.0, top)], As::Parts).replace(r#""roads":[]"#, &format!(r#""roads":[{roads}]"#));
        let (flat, c) = (terrain(|_, _| 0.0), key().centre());
        let mut d = Drop::open(c[0], c[1], 0.0, NOON).unwrap();
        d.cell_add(key(), scene.as_bytes(), Some(flat.as_bytes())).unwrap();
        for _ in 0..420 { d.step(DT, 0, 0.0, 0.0, 0.0, 0.0, 0.0); }
        take_a_car(&mut d);
        let kind = d.player().car.unwrap().kind;
        // One picture: nobody moves further than they drive.
        let go = |d: &mut Drop, buttons: u32, ahead: f32, to: f32| {
            let (was, speed) = (d.player().pos, was_speed(d.player()));
            let side = d.player().car.map_or(0.0, |c| (2.0 * turn_to(c.heading, to)).clamp(-1.0, 1.0));
            d.step(DT, buttons, ahead, side, 0.0, 0.0, 0.0);
            let more = far(was, d.player().pos) - speed.max(was_speed(d.player())) * DT;
            assert!(more < 0.36, "part of {top} m: {more} m more than it drove, from {was:?} to {:?}", d.player().pos);
        };
        let east = 0.5 * std::f32::consts::PI;
        for _ in 0..60 * 120 {
            let ([x, y, _], speed) = (d.player().pos, was_speed(d.player()));
            if y < 8.0 || x > 300.0 { break; }
            go(&mut d, 0, if speed > if x > 120.0 { 4.0 } else { 9.0 } { -0.2 } else { 0.3 }, east + if x > 200.0 { 0.2 } else { -(0.1 * (20.0 - y)).atan() });
        }
        for _ in 0..120 { go(&mut d, button::BRAKE, 0.0, 2.0 * east); }
        let on = d.player().pos;
        assert!(on[1] < 8.0 && (on[2] - top as f32).abs() < 0.1, "part of {top} m: it stands at {on:?}");
        // Out, about, and in again.
        d.step(DT, button::ACTION, 0.0, 0.0, 0.0, 0.0, 0.0);
        for _ in 0..180 { d.step(DT, 0, 0.0, 0.0, 0.0, 0.0, 0.0); }
        let me = d.player().pos;
        assert!(d.player().car.is_none() && far(on, me) > 1.0 && far(on, me) < 4.5 && (me[2] - top as f32).abs() < 0.05, "part of {top} m: car at {on:?}, driver at {me:?}");
        let left: Vec<_> = d.movers().iter().filter(|m| m.kind == f32::from(kind) && far(m.pos, on) < 0.05).map(|m| m.pos[2] - on[2]).collect();
        assert!(left.len() == 1 && left[0].abs() < 0.05, "part of {top} m: the car left at {on:?} is seen {left:?}");
        d.step(DT, button::ACTION, 0.0, 0.0, 0.0, 0.0, 0.0);
        for _ in 0..60 { go(&mut d, button::BRAKE, 0.0, 2.0 * east); }
        let again = d.player().pos;
        assert!(d.player().car.is_some() && far(on, again) < 0.05 && (again[2] - on[2]).abs() < 0.05, "part of {top} m: left at {on:?}, found at {again:?}");
        // The block is sent again while it stands there.
        d.cell_add(key(), scene.as_bytes(), Some(flat.as_bytes())).unwrap();
        for _ in 0..60 { go(&mut d, button::BRAKE, 0.0, 2.0 * east); }
        let same = d.player().pos;
        assert!(far(on, same) < 0.05 && (same[2] - on[2]).abs() < 0.05, "part of {top} m: at {again:?} before the block came again, then at {same:?}");
        // Slowly on until its middle is over the outer edge. It leans there, and is found leaning.
        for _ in 0..60 * 60 {
            if d.player().pos[1] < -39.9 { break; }
            let ahead = if was_speed(d.player()) > 1.0 { -0.1 } else { 0.2 };
            go(&mut d, 0, ahead, 2.0 * east);
        }
        for _ in 0..240 { go(&mut d, button::BRAKE, 0.0, 2.0 * east); }
        let leaning = d.player().car.unwrap();
        assert!(leaning.pos[1] < -40.1 && leaning.pitch < -0.4 && leaning.pos[2] < top as f32 - 0.6, "part of {top} m: it stands at {leaning:?}");
        d.step(DT, button::ACTION, 0.0, 0.0, 0.0, 0.0, 0.0);
        for _ in 0..60 { d.step(DT, 0, 0.0, 0.0, 0.0, 0.0, 0.0); }
        let me = d.player().pos;
        assert!(d.player().car.is_none() && far(leaning.pos, me) < 4.5 && (me[2] - top as f32).abs() < 0.05, "part of {top} m: car at {leaning:?}, driver at {me:?}");
        d.step(DT, button::ACTION, 0.0, 0.0, 0.0, 0.0, 0.0);
        for _ in 0..60 { go(&mut d, button::BRAKE, 0.0, 2.0 * east); }
        let found = d.player().car.unwrap();
        assert!(far(leaning.pos, found.pos) < 0.1 && (leaning.pos[2] - found.pos[2]).abs() < 0.1 && (leaning.pitch - found.pitch).abs() < 0.05, "part of {top} m: left at {leaning:?}, found at {found:?}");
        for _ in 0..60 * 40 {
            if d.player().pos[1] < -52.0 { break; }
            let ahead = if was_speed(d.player()) > 6.0 { -0.2 } else { 0.4 };
            go(&mut d, 0, ahead, 2.0 * east);
        }
        // It bounces, as after any such fall.
        for _ in 0..60 * 6 { go(&mut d, button::BRAKE, 0.0, 2.0 * east); }
        let end = d.player().pos;
        assert!(end[1] < -45.0 && end[2].abs() < 0.3, "part of {top} m: it leaves the roof and ends at {end:?}");
    }
}

/// Where nothing is told in parts, getting into a car is what it always was: also on a hill, and in a picture too short for a step of the
/// game, as fast screens have them. The car is level then, and the first step sets it on its road.
#[test]
fn a_car_on_a_hill_without_parts_is_level_until_its_first_step() {
    let f = frame();
    let line = [-300.0, 300.0].map(|x| { let g = f.to_geo([x, 20.0]); format!("[{:.8},{:.8}]", g[0], g[1]) }).join(",");
    let road = format!(r#""roads":[{{"id":"osm:way:900","nodeIds":[1,2],"coordinates":[{line}],"highway":"residential","oneway":"both","bridge":false,"tunnel":false,"level":null}}]"#);
    let (scene, hill, c) = (scene(&[], As::Houses).replace(r#""roads":[]"#, &road), terrain(|x, _| 0.1 * x), key().centre());
    let mut d = Drop::open(c[0], c[1], 0.0, NOON).unwrap();
    d.cell_add(key(), scene.as_bytes(), Some(hill.as_bytes())).unwrap();
    for _ in 0..420 { d.step(DT, 0, 0.0, 0.0, 0.0, 0.0, 0.0); }
    take_a_car(&mut d);
    for _ in 0..240 { d.step(DT, button::BRAKE, 0.0, 0.0, 0.0, 0.0, 0.0); }
    let left = d.player().car.unwrap();
    assert!(left.pitch.abs() > 0.09, "it stands along the hill: {left:?}");
    d.step(DT, button::ACTION, 0.0, 0.0, 0.0, 0.0, 0.0);
    for _ in 0..60 { d.step(DT, 0, 0.0, 0.0, 0.0, 0.0, 0.0); }
    assert!(d.player().car.is_none());
    d.step(1e-4, button::ACTION, 0.0, 0.0, 0.0, 0.0, 0.0);
    assert_eq!(d.player().car.unwrap().pitch, 0.0, "in the first picture");
    for _ in 0..3 { d.step(DT, 0, 0.0, 0.0, 0.0, 0.0, 0.0); }
    let found = d.player().car.unwrap();
    assert!((found.pitch - left.pitch).abs() < 0.01, "left at {left:?}, found at {found:?}");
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

/// A bridge over the middle of the cell on ground that climbs to the east, 260 m long, and there parts of buildings.
fn bridge(climb: f64, slabs: &[Slab]) -> City {
    let line = |x: f64| { let g = frame().to_geo([x, 0.0]); format!("[{:.8},{:.8}]", g[0], g[1]) };
    let road = |id: u32, a: f64, b: f64, over: bool| format!(
        r#"{{"id":"osm:way:{id}","nodeIds":[{id},{}],"coordinates":[{},{}],"highway":"residential","oneway":"both","bridge":{over},"tunnel":false,"level":{}}}"#,
        id + 1, line(a), line(b), if over { "1" } else { "null" }
    );
    let roads = format!(r#""roads":[{}]"#, [road(1, -190.0, -130.0, false), road(2, -130.0, 130.0, true), road(3, 130.0, 190.0, false)].join(","));
    let mut city = City::default();
    let text = scene(slabs, As::Parts).replace(r#""roads":[]"#, &roads);
    city.add(parse_cell(&mut frame(), key(), text.as_bytes(), Some(terrain(|x, _| climb * x).as_bytes())).unwrap());
    city
}
/// Whoever turns and backs about on a bridge has an end of the car out over its edge again and again. What is wholly below the bridge there,
/// standing or hanging, is not what the car meets: it goes as it goes without it, picture by picture.
#[test]
fn what_is_below_a_bridge_is_nothing_to_a_car_on_it() {
    let mut seed = 5u64;
    let mut dice = move |a: f64, b: f64| { seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407); a + (b - a) * ((seed >> 33) as f64 / (1u64 << 31) as f64) };
    let (mut runs, mut over_the_edge) = ([0; 4], [0; 4]);
    for case in 0..240 {
        let (kind, hangs, climb) = (case % 4, case / 4 % 2 == 1, if case / 8 % 2 == 0 { 0.0 } else { dice(-0.16, 0.16) });
        let bare = bridge(climb, &[]);
        let deck = |x: f64| f64::from(bare.under_wheels(x as f32, 0.0, 99.0).unwrap());
        let (x, y, w, d) = (dice(-90.0, 90.0), dice(-10.0, 10.0), dice(2.0, 40.0), dice(2.0, 30.0));
        let low = (0..=60).map(|i| x + (0.5 * w + 7.0) * (i as f64 / 30.0 - 1.0)).filter(|x| x.abs() < 129.0).map(deck).fold(f64::MAX, f64::min);
        // Its top is a hand's breadth to 3 m below the lowest deck near it, and is measured from its lowest ground.
        let ground = climb * (x - 0.5 * w * climb.signum());
        let top = low - dice(0.1, if case % 3 == 0 { 0.4 } else { 3.0 }) - ground;
        let from = if hangs { 0.4 * top } else { 0.0 };
        if top < 0.6 { continue; }
        let with = bridge(climb, &[([x - 0.5 * w, y - 0.5 * d, x + 0.5 * w, y + 0.5 * d], from, top)]);
        let b = &with.cells().next().unwrap().buildings[0];
        assert!(b.part && f64::from(b.from) == f64::from(from as f32));
        if f64::from(b.base + b.height) > low - 0.05 { continue; } // raised over the hill
        let half = with.cells().next().unwrap().roads.iter().find(|r| r.bridge).unwrap().half_width + 2.2;
        let at = [(x + dice(-0.5, 0.5) * (w + 8.0)).clamp(-120.0, 120.0) as f32, dice(-1.5, 1.5) as f32];
        let heading = (dice(-1.0, 1.0) + std::f64::consts::FRAC_PI_2 * dice(-1.0, 1.0).signum()) as f32;
        let mut cars = [&bare, &with].map(|city| {
            let pos = [at[0], at[1], city.under_wheels(at[0], at[1], 99.0).unwrap()];
            let mut p = Player::new(pos, heading);
            p.enter(Car { pos, heading, pitch: 0.0, roll: 0.0, speed: 0.0, steer: 0.0, wheel: 0.0, paint: 0, kind: kind as u8 });
            p
        });
        let (mut ahead, mut side) = (0.0, 0.0);
        runs[kind] += 1;
        let mut out = false;
        for k in 0..60 * 8 {
            if k % 50 == 0 {
                ahead = if was_speed(&cars[0]) > 4.0 { -0.5 } else { (dice(0.15, 0.7) * dice(-1.0, 1.5).signum()) as f32 };
                side = dice(-1.0, 1.0) as f32;
            }
            let was = cars[1].pos;
            for (p, city) in cars.iter_mut().zip([&bare, &with]) { p.step(&Road(city, p.pos[2]), &Input { ahead, side, ..Default::default() }, DT); }
            // Until a wheel leaves the bridge.
            let car = cars[0].car.unwrap();
            let [track, base] = [[1.56, 2.8], [1.64, 2.86], [1.7, 3.5], [2.1, 6.4]][kind];
            let (s, c) = car.heading.sin_cos();
            let place = |lx: f32, ly: f32| [car.pos[0] + s * ly + c * lx, car.pos[1] + c * ly - s * lx];
            let on = |[x, y]: [f32; 2]| x.abs() < 129.5 && y.abs() < half - 0.02;
            if ![[-0.5, 0.5], [0.5, 0.5], [-0.5, -0.5], [0.5, -0.5]].iter().all(|&[x, y]| on(place(x * track, y * base))) { break; }
            let long = [4.7, 4.75, 5.7, 12.0][kind];
            out |= !on(place(0.0, 0.5 * long)) || !on(place(0.0, -0.5 * long));
            assert_eq!(cars[1].pos, cars[0].pos, "case {case}, kind {kind}, picture {k}: from {was:?}, {:?} from {} to {} under a deck of {low} m", b.stop, b.base + b.from, b.base + b.height);
        }
        over_the_edge[kind] += out as u32;
    }
    assert!(runs.iter().all(|n| *n > 25) && over_the_edge.iter().all(|n| *n > 8), "{runs:?} drives, {over_the_edge:?} with an end over the edge");
}

/// A wheel goes over the edge of a bridge for a moment, and the car comes back or goes down. Below the bridge, as high as it is or somewhat
/// lower, stands a part of a building: the car is over it then, lands on it, and is never put aside by it.
#[test]
fn a_car_with_a_wheel_over_the_edge_of_a_bridge_is_not_thrown_by_what_is_below() {
    let mut seed = 11u64;
    let mut dice = move |a: f64, b: f64| { seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407); a + (b - a) * ((seed >> 33) as f64 / (1u64 << 31) as f64) };
    let (mut back, mut down) = ([0; 4], [0; 4]);
    for (climb, below, hangs) in [(0.0, 0.16, false), (0.0, 0.66, true), (0.12, 0.05, false)] {
        // On a hill a wide one would be raised over the ground at its upper end.
        let x = if climb == 0.0 { [-20.0, 20.0] } else { [-9.0, 9.0] };
        let deck = |x: f64| f64::from(bridge(climb, &[]).under_wheels(x as f32, 0.0, 99.0).unwrap());
        // Its top is measured from its lowest ground, and is that much lower than the lowest place of the bridge over it.
        let top = deck(x[0]) - below - climb * x[0];
        let city = bridge(climb, &[([x[0], -20.0, x[1], 20.0], if hangs { 0.5 * top } else { 0.0 }, top)]);
        let b = &city.cells().next().unwrap().buildings[0];
        assert!(b.part && f64::from(b.base + b.height) < deck(x[0]), "{climb}");
        let half = city.cells().next().unwrap().roads.iter().find(|r| r.bridge).unwrap().half_width + 2.2;
        for case in 0..240 {
            let kind = case % 4;
            let [track, base] = [[1.56, 2.8], [1.64, 2.86], [1.7, 3.5], [2.1, 6.4]][kind];
            // Along the edge and slowly over it, on the left of the bridge or on the right.
            let up = dice(-1.0, 1.0).signum() as f32;
            let (y, lean) = (half - 0.5 * track - 0.3, dice(0.04, 0.22) as f32);
            let pos = [x[0] as f32 + dice(0.0, 6.0) as f32, up * y];
            let mut p = Player::new([pos[0], pos[1], 0.0], 0.0);
            let z = city.under_wheels(pos[0], pos[1], 99.0).unwrap();
            let heading = 0.5 * std::f32::consts::PI - up * lean;
            p.enter(Car { pos: [pos[0], pos[1], z], heading, pitch: 0.0, roll: 0.0, speed: dice(3.0, 9.0) as f32, steer: 0.0, wheel: 0.0, paint: 0, kind: kind as u8 });
            // A third of them do not come back.
            let (far_out, mut most_out) = (if case / 4 % 3 == 0 { f32::MAX } else { dice(0.05, 0.9) as f32 }, 0.0f32);
            for k in 0..60 * 9 {
                let (at, speed) = (p.pos, was_speed(&p));
                // Back again as soon as a wheel is that far out.
                let side = if most_out > far_out { up } else { 0.0 };
                p.step(&Road(&city, at[2]), &Input { ahead: 0.2, side, ..Default::default() }, DT);
                let more = far(at, p.pos) - speed.max(was_speed(&p)) * DT;
                assert!(more < 0.36, "climb {climb}, case {case}, kind {kind}, picture {k}: {more} m more than it drove, from {at:?} to {:?}, top {}", p.pos, b.base + b.height);
                let car = p.car.unwrap();
                let (s, c) = car.heading.sin_cos();
                let out = [[-0.5, 0.5], [0.5, 0.5], [-0.5, -0.5], [0.5, -0.5]].map(|[x, y]| up * (car.pos[1] + c * y * base - s * x * track) - half).into_iter().fold(f32::MIN, f32::max);
                most_out = most_out.max(out);
                // It never sinks into the part, and may well be off the bridge for the rest of the time.
                assert!(p.pos[0] < x[0] as f32 + 3.3 || p.pos[0] > x[1] as f32 - 3.3 || p.pos[2] > b.base + b.height - 0.5, "climb {climb}, case {case}, kind {kind}, picture {k}: at {:?}, top {}", p.pos, b.base + b.height);
                if up * car.pos[1] > half + 3.5 { down[kind] += 1; break; }
                if most_out > far_out && out < -0.3 { back[kind] += 1; break; }
            }
        }
    }
    assert!(back.iter().all(|n| *n >= 5) && down.iter().all(|n| *n >= 5), "{back:?} came back, {down:?} went down on to it");
}

/// Over the edge of a bridge at any angle on to a part that begins below it: the rear of the car falls off the bridge when the front is on
/// the roof, or the front reaches over its far end. In the end each wheel is on the roof or beside the part, none is inside, and whoever
/// gets out and in again finds the car where it stood. (Here how far it leans to the side is kept as well. The game does not keep that, and
/// a car that hung sideways over an edge may be put beside it when somebody gets in.)
#[test]
fn a_car_that_drops_off_a_bridge_has_no_wheel_inside_what_is_beside_it() {
    let mut seed = 3u64;
    let mut dice = move |a: f64, b: f64| { seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407); a + (b - a) * ((seed >> 33) as f64 / (1u64 << 31) as f64) };
    let (mut on, mut across) = ([0; 4], 0);
    for case in 0..400 {
        let kind = case % 4;
        let (deep, top, long) = (dice(4.0, 14.0), dice(2.5, 4.9), dice(20.0, 60.0));
        let slab = [-0.5 * long, 4.8, 0.5 * long, 5.8 + deep];
        let city = bridge(0.0, &[(slab, 0.0, top)]);
        let (x, y, lean) = (dice(-0.5, 0.0) * long, dice(-1.0, 2.0), dice(0.1, 1.2) as f32);
        let z = city.under_wheels(x as f32, y as f32, 99.0).unwrap();
        let (pos, heading) = ([x as f32, y as f32, z], 0.5 * std::f32::consts::PI - lean);
        let mut p = Player::new(pos, heading);
        p.enter(Car { pos, heading, pitch: 0.0, roll: 0.0, speed: 0.0, steer: 0.0, wheel: 0.0, paint: 0, kind: kind as u8 });
        let (gas, go) = (dice(0.3, 0.9) as f32, dice(120.0, 420.0) as usize);
        let mut calm = 0;
        for k in 0..go + 60 * 12 {
            let (at, speed) = (p.pos, was_speed(&p));
            let input = if k < go { Input { ahead: gas, ..Default::default() } } else { Input { brake: true, ..Default::default() } };
            p.step(&Road(&city, at[2]), &input, DT);
            calm = if (p.pos[2] - at[2]).abs() < 1e-3 { calm + 1 } else { 0 };
            let more = far(at, p.pos) - speed.max(was_speed(&p)) * DT;
            assert!(more < 0.36, "case {case}, kind {kind}, picture {k}: {more} m more than it drove, from {at:?} to {:?}, slab {slab:.1?}, top {top}", p.pos);
        }
        let inside = |car: &Car| {
            let [track, base] = [[1.56, 2.8], [1.64, 2.86], [1.7, 3.5], [2.1, 6.4]][kind];
            let (s, c) = car.heading.sin_cos();
            [[-0.5, 0.5], [0.5, 0.5], [-0.5, -0.5], [0.5, -0.5]].map(|[x, y]: [f32; 2]| {
                let (lx, ly) = (x * track, y * base);
                let q = [car.pos[0] + s * ly + c * lx, car.pos[1] + c * ly - s * lx, car.pos[2] + car.pitch.sin() * ly - car.roll.sin() * lx];
                let within = f64::from(q[0]) > slab[0] + 0.1 && f64::from(q[0]) < slab[2] - 0.1 && f64::from(q[1]) > slab[1] + 0.1 && f64::from(q[1]) < slab[3] - 0.1;
                within.then_some(f64::from(q[2]) - top)
            })
        };
        let car = p.car.unwrap();
        let wheels = inside(&car);
        assert!(wheels.iter().flatten().all(|h| *h > -0.4), "case {case}, kind {kind}: stands at {car:?} with its wheels at {wheels:.2?} from the roof, slab {slab:.1?}, top {top}");
        let up = wheels.iter().flatten().filter(|h| **h < 0.4).count();
        if up == 0 || was_speed(&p) > 0.1 || calm < 30 { continue; }
        on[kind] += 1;
        across += usize::from(up < 4);
        let left = p.leave(&Road(&city, p.pos[2])).unwrap();
        for _ in 0..30 { p.step(&Road(&city, p.pos[2]), &Input::default(), DT); }
        p.enter(left);
        for _ in 0..60 { p.step(&Road(&city, p.pos[2]), &Input { brake: true, ..Default::default() }, DT); }
        // One that leans as far as cars do creeps on, brakes or not.
        assert!(far(p.pos, car.pos) < 0.03 + 2.0 * was_speed(&p) && (p.pos[2] - car.pos[2]).abs() < 0.1, "case {case}, kind {kind}: left at {:?}, found at {:?}, top {top}", car.pos, p.pos);
    }
    assert!(on.iter().all(|n| *n > 8) && across > 8, "{on:?} end on the roof, {across} of them not with all wheels");
}
/// Parts side by side, of one height or of several, on the ground or across a bridge and higher than that: whoever drives about up there, and
/// down from one on to the next, is never put aside.
#[test]
fn a_car_that_drives_about_on_roofs_side_by_side_is_never_put_aside() {
    let mut seed = 5u64;
    let mut dice = move |a: f64, b: f64| { seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407); a + (b - a) * ((seed >> 33) as f64 / (1u64 << 31) as f64) };
    let (mut up, mut down) = ([0; 4], [0; 4]);
    for case in 0..480 {
        let (kind, across, level) = (case % 4, case / 4 % 2 == 1, case / 8 % 2 == 1);
        // The bridge is 5 m high here.
        let top = if across { dice(5.3, 6.5) } else { dice(1.0, 6.0) };
        let (deep, along) = (dice(4.0, 20.0), dice(0.0, 1.0) < 0.5);
        let mut at = -dice(5.0, 20.0);
        let mut slabs: Vec<Slab> = Vec::new();
        for _ in 0..8 {
            let wide = dice(0.6, 9.0);
            let top = if level { top } else { (top + if dice(0.0, 1.0) < 0.5 { dice(-0.3, 0.3) } else { dice(-1.5, 1.5) }).max(0.8) };
            slabs.push((if along { [at, -deep, at + wide, deep] } else { [-deep, at, deep, at + wide] }, 0.0, top));
            at += wide;
        }
        let city = bridge(0.0, if across { &slabs } else { &[] });
        let city = if across { city } else { self::city(&slabs, As::Parts, |_, _| 0.0) };
        let highest = slabs.iter().map(|s| s.2).fold(5.1, f64::max) as f32;
        let (pos, heading) = ([0.0, 0.0, highest + 0.2], dice(-3.1, 3.1) as f32);
        let mut p = Player::new(pos, heading);
        p.enter(Car { pos, heading, pitch: 0.0, roll: 0.0, speed: 0.0, steer: 0.0, wheel: 0.0, paint: 0, kind: kind as u8 });
        let (mut ahead, mut side) = (0.0, 0.0);
        for k in 0..60 * 10 {
            if k % 45 == 0 { (ahead, side) = ((dice(0.15, 0.8) * if dice(0.0, 1.0) < 0.65 { 1.0 } else { -1.0 }) as f32, dice(-1.0, 1.0) as f32); }
            let (was, speed) = (p.pos, was_speed(&p));
            let v = p.car.unwrap().speed;
            let input = Input { ahead: if k < 30 { 0.0 } else if speed > 6.0 { -0.2 * v.signum() } else { ahead }, side, ..Default::default() };
            p.step(&Road(&city, was[2]), &input, DT);
            let more = far(was, p.pos) - speed.max(was_speed(&p)) * DT;
            assert!(k < 3 || more < 0.36, "case {case}, kind {kind}, picture {k}: {more} m more than it drove, from {was:?} to {:?}, {slabs:.1?}", p.pos);
            let on = slabs.iter().any(|([w, s, e, n], _, top)| (*w..*e).contains(&(p.pos[0] as f64)) && (*s..*n).contains(&(p.pos[1] as f64)) && (p.pos[2] as f64 - top).abs() < 0.1);
            up[kind] += usize::from(on);
        }
        down[kind] += usize::from(p.pos[2] < 0.3);
    }
    assert!(up.iter().all(|n| *n > 9000) && down.iter().all(|n| *n > 9), "{up:?} pictures up there, {down:?} end on the ground");
    // Straight along a row of them, 0.6 m above the bridge or a metre above the ground: one drives from one on to the next as on a street.
    for (across, top) in [(true, 5.7), (false, 1.0)] {
        let slabs: Vec<Slab> = (0..6).map(|k| ([-15.0 + 5.0 * f64::from(k), -4.0, -10.0 + 5.0 * f64::from(k), 4.0], 0.0, top)).collect();
        let city = if across { bridge(0.0, &slabs) } else { self::city(&slabs, As::Parts, |_, _| 0.0) };
        for kind in 0..4 {
            let (pos, heading) = ([-7.0, 0.0, top as f32], std::f32::consts::FRAC_PI_2);
            let mut p = Player::new(pos, heading);
            p.enter(Car { pos, heading, pitch: 0.0, roll: 0.0, speed: 0.0, steer: 0.0, wheel: 0.0, paint: 0, kind });
            let mut slowest = f32::MAX;
            for _ in 0..60 * 20 {
                if p.pos[0] > 8.0 { break; }
                let speed = was_speed(&p);
                p.step(&Road(&city, p.pos[2]), &Input { ahead: if speed > 4.0 { 0.0 } else { 0.4 }, ..Default::default() }, DT);
                if p.pos[0] > 0.0 { slowest = slowest.min(was_speed(&p)); }
            }
            assert!(p.pos[0] > 8.0 && slowest > 2.0 && (p.pos[2] - top as f32).abs() < 0.1, "kind {kind}, roofs at {top} m, across a bridge {across}: at {:?}, once at {slowest} m/s", p.pos);
        }
    }
}

/// A car from the street can stand with a corner in a wall. It is put beside it as ever, and does not drive through it.
#[test]
fn a_car_that_is_found_in_a_wall_is_not_over_it() {
    let city = city(&[([-10.0, 5.0, 10.0, 25.0], 0.0, 6.0)], As::Parts, |_, _| 0.0);
    for kind in 0..4u8 {
        let long = [4.7, 4.75, 5.7, 12.0][kind as usize];
        let mut p = at_the_wheel(&city, [0.0, 5.3 - 0.5 * long], 0.0, kind);
        for _ in 0..60 * 4 { p.step(&Road(&city, p.pos[2]), &Input { ahead: 1.0, ..Default::default() }, DT); }
        assert!(p.pos[1] + 0.5 * long < 5.05, "kind {kind}: {:?}", p.pos);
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

/// 900 small parts in one spot and a hundred round it in each of the four squares around a place, as many as there may be.
fn pins([x, y]: [f64; 2]) -> Vec<Slab> {
    let mut seed = 5u64;
    let mut dice = move || { seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407); (seed >> 33) as f64 / (1u64 << 31) as f64 };
    let pin = |e: f64, n: f64, top: f64| ([x + e, y + n, x + e + 0.25, y + n + 0.25], 0.0, top);
    let mut all = Vec::new();
    for [e, n] in [[-12.0, -12.0], [0.0, -12.0], [-12.0, 0.0], [0.0, 0.0f64]] {
        for k in 0..900 { all.push(pin(e + 5.8 + 0.06 * f64::from(k % 7), n + 5.8 + 0.06 * f64::from(k / 7 % 7), 30.0 - 0.012 * f64::from(k / 49))); }
        for k in 0..100 { let [x, y] = [k % 10, k / 10].map(|k| 1.2 * f64::from(k) + 0.3 + 0.3 * dice()); all.push(pin(e + x, n + y, 4.3 + 0.2 * dice())); }
    }
    all
}
/// One building that covers all of these parts.
fn one(slabs: &[Slab], around: [f64; 4]) -> String {
    let f = frame();
    let ring = |[w, s, e, n]: [f64; 4]| {
        let corners: Vec<String> = [[w, s], [e, s], [e, n], [w, n], [w, s]].iter().map(|p| { let g = f.to_geo(*p); format!("[{:.8},{:.8}]", g[0], g[1]) }).collect();
        format!("[[{}]]", corners.join(","))
    };
    let parts: Vec<String> = slabs.iter().map(|(at, from, height)| format!(r#"{{"rings":{},"heightM":{height},"fromM":{from}}}"#, ring(*at))).collect();
    let whole = format!(r#"{{"id":"osm:way:1","rings":{},"heightM":40,"heightSource":"published","partsCover":true,"parts":[{}]}}"#, ring(around), parts.join(","));
    format!(r#"{{"data":{{"schema":"arxiviq.scene/3","complete":true,"roads":[],"buildings":[{whole}]}}}}"#)
}
/// Counts how often somebody is told all of the way out and it is longer than a metre, and how often it was not soon found which way it is.
struct Told<'a>(Road<'a>, std::cell::Cell<[u32; 2]>);
impl Told<'_> { fn count(&self, k: usize, is: bool) { let mut n = self.1.get(); n[k] += u32::from(is); self.1.set(n); } }
impl World for Told<'_> {
    fn ground(&self, x: f32, y: f32) -> Option<f32> { self.0.ground(x, y) }
    fn push_out(&self, x: f32, y: f32, z: f32, r: f32) -> [f32; 2] { let q = self.0.push_out(x, y, z, r); self.count(0, (q[0] - x).hypot(q[1] - y) > 1.0); q }
    fn push_wheels(&self, x: f32, y: f32, z: f32, under: f32, r: f32, over: &[u64]) -> [f32; 2] { let q = self.0.push_wheels(x, y, z, under, r, over); self.count(0, (q[0] - x).hypot(q[1] - y) > 1.0); q }
    fn way_out(&self, x: f32, y: f32, z: f32, r: f32, wheels: Option<(f32, &[u64])>, left: &mut u32) -> [f32; 2] { let q = self.0.way_out(x, y, z, r, wheels, left); self.count(1, *left == 0); q }
    fn over(&self, z: f32, circles: &[[f32; 4]], before: &[u64], deep: bool) -> Vec<u64> { self.0.over(z, circles, before, deep) }
    fn roof_of(&self, x: f32, y: f32, over: &[u64]) -> Option<f32> { self.0.roof_of(x, y, over) }
    fn ray(&self, a: [f32; 3], b: [f32; 3]) -> f32 { self.0.ray(a, b) }
    fn headroom(&self, x: f32, y: f32, z: f32, r: f32) -> Option<f32> { self.0.headroom(x, y, z, r) }
    fn hanging_top(&self, x: f32, y: f32, z: f32) -> Option<f32> { self.0.hanging_top(x, y, z) }
}
/// A car that has come down among them stands there for good. To ask for all of the way out in every picture once took half a second each
/// time. Now it asks which way that is, and once it has stopped bouncing
/// on its springs, in less than four seconds, it does so every second only.
#[test]
fn a_car_that_rests_in_the_fullest_place_there_may_be_does_not_look_for_all_of_the_way() {
    let mut city = City::default();
    city.add(parse_cell(&mut frame(), key(), one(&pins([0.0; 2]), [-24.0, -24.0, 24.0, 24.0]).as_bytes(), Some(terrain(|_, _| 0.0).as_bytes())).unwrap());
    for kind in 0..4u8 { for (at, heading) in [([-3.0, 2.5], 0.0f32), ([-0.9, 1.2], 0.7)] {
        let pos = [at[0], at[1], 4.6];
        let mut p = Player::new(pos, heading);
        p.enter(Car { pos, heading, pitch: 0.0, roll: 0.0, speed: 0.0, steer: 0.0, wheel: 0.0, paint: 0, kind });
        let (mut all, mut asked) = (0, [0; 2]);
        for k in 0..540 {
            let w = Told(Road(&city, p.pos[2]), Default::default());
            p.step(&w, &Input::default(), DT);
            let [whole, vain] = w.1.get();
            all += whole;
            asked[usize::from(k >= 240)] += u32::from(vain > 0);
        }
        assert!(all <= 1 && asked[0] > 0 && asked[1] <= 6 && p.pos[2] < 4.3, "kind {kind} from {pos:?} to {:?}: {all}, {asked:?}", p.pos);
    } }
}
/// Somebody who hovers among them, in the whole game, is led out from between walls that are too close, a little at each picture and until
/// there is room, as beside a house. What that takes is limited (`in_the_air_one_looks_much_at_once_but_not_for_long` in uni-play).
#[test]
fn whoever_hovers_in_the_fullest_place_there_may_be_is_led_out_of_it() {
    let c = key().centre();
    let mut moved = [0.0f32; 2];
    for (k, slabs) in [pins([36.0, 0.0]), vec![([33.0, -3.0, 35.5, 3.0], 0.0, 4.5)]].iter().enumerate() {
        let mut d = Drop::open(c[0], c[1], 0.0, NOON).unwrap();
        d.cell_add(key(), one(slabs, [12.0, -24.0, 60.0, 24.0]).as_bytes(), Some(terrain(|_, _| 0.0).as_bytes())).unwrap();
        for _ in 0..420 { d.step(DT, 0, 0.0, 0.0, 0.0, 0.0, 0.0); }
        d.step(DT, button::FLY, 0.0, 0.0, 0.0, 0.0, 0.0);
        for _ in 0..200 { d.step(DT, 0, 0.0, 0.0, 0.0, 0.0, 1.0); }
        for _ in 0..1500 { let p = d.player().pos; d.step(DT, 0, 0.0, ((36.0 - p[0]) / 8.0).clamp(-1.0, 1.0), 0.0, 0.0, 0.0); }
        for _ in 0..900 {
            let was = d.player().pos;
            d.step(DT, 0, 0.0, 0.0, 0.0, 0.0, ((2.0 - was[2]) / 4.0).clamp(-1.0, 1.0));
            let p = d.player().pos;
            assert!((p[0] - was[0]).hypot(p[1] - was[1]) < 0.055, "from {was:?} to {p:?}");
        }
        let p = d.player().pos;
        assert!((p[2] - 2.0).abs() < 0.1 && p[1].abs() < 0.1, "{p:?}");
        moved[k] = (p[0] - 36.0).abs();
    }
    // Out of all four squares of 12 m, and from the one house until the wall is 1.2 m away.
    assert!((12.3..13.2).contains(&moved[0]) && (moved[1] - 0.7).abs() < 0.05, "{moved:?}");
}

/// A roof on posts, told without a lower edge: one lands, runs and drives below it as if it were not there.
#[test]
fn below_a_roof_on_posts_one_passes() {
    let roof = |[w, s, e, n]: [f64; 4]| scene(&[([w, s, e, n], 0.0, 5.0)], As::Houses).replace(r#""fromM":0"#, r#""kind":"roof""#);
    let open = scene(&[], As::Houses);
    let run = |text: &str| {
        let c = key().centre();
        let mut d = Drop::open(c[0], c[1], 0.0, NOON).unwrap();
        d.cell_add(key(), text.as_bytes(), None).unwrap();
        let mut track = Vec::new();
        for k in 0..1200 {
            d.step(DT, if k > 420 { button::RUN } else { 0 }, if k > 420 { 1.0 } else { 0.0 }, 0.0, 0.0, 0.0, 0.0);
            track.push(d.player().pos);
        }
        track
    };
    // Over the place where one lands, and on the way.
    for at in [[-30.0, -20.0, 30.0, 20.0], [-30.0, 20.0, 30.0, 45.0]] {
        assert!(roof(at).contains("roof"));
        let track = run(&roof(at));
        assert_eq!(track, run(&open), "{at:?}");
        assert!(track[1199][1] > 50.0, "through and out again: {:?}", track[1199]);
    }
    let city = |text: &str| {
        let mut city = City::default();
        city.add(parse_cell(&mut frame(), key(), text.as_bytes(), None).unwrap());
        city
    };
    let (below, free) = (city(&roof([-30.0, 5.0, 30.0, 45.0])), city(&open));
    for kind in 0..4 {
        let drive = |city: &City| {
            let mut p = at_the_wheel(city, [8.0, -30.0], 0.0, kind);
            for _ in 0..1200 { p.step(&Road(city, p.pos[2]), &Input { ahead: 0.6, ..Default::default() }, DT); }
            p.pos
        };
        assert_eq!(drive(&below), drive(&free), "kind {kind}");
        assert!(drive(&below)[1] > 60.0);
    }
}
