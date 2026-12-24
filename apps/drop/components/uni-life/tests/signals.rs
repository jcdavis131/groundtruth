//! Traffic signals and water: who stops, who goes, and that nobody gets wet or stuck.
#[path = "../../uni-city/tests/scene3/mod.rs"]
mod scene3;
use scene3::*;
use std::collections::HashMap;
use uni_city::{City, Prop, kind};
use uni_life::{Life, TICK, car_size};

fn run(life: &mut Life, city: &City, player: [f32; 3], seconds: f32, mut look: impl FnMut(&Life, f64)) {
    for k in 1..=(seconds / TICK) as usize {
        // A hair more than a tick, so that every step is one.
        life.step(city, player, [0.0; 2], false, TICK * 1.000_01);
        look(life, k as f64 * f64::from(TICK));
    }
}
fn on(city: &City, x: f32, y: f32) -> [f32; 3] {
    [x, y, city.surface(x, y, 30.0).expect("loaded")]
}

/// What cars do at the posts: crossings of the line by the signal's phase, and longest wait at a red one.
#[derive(Default)]
struct Watch {
    last: HashMap<(u32, usize), f32>,
    went: usize,
    jumped: Vec<String>,
    held: usize,
    after_green: usize,
    standing: f32,
}
impl Watch {
    fn look(&mut self, city: &City, posts: &[Prop], life: &Life, time: f64) {
        for d in life.drivers() {
            self.standing = self.standing.max(d.still);
            let nose = car_size(d.kind).expect("a car")[0] * 0.5;
            let to = [d.heading.sin(), d.heading.cos()];
            for (i, p) in posts.iter().enumerate() {
                // The post looks at the traffic, which runs the other way with the post on its right.
                let run = [-p.heading.sin(), -p.heading.cos()];
                let o = [d.pos[0] + to[0] * nose - p.pos[0], d.pos[1] + to[1] * nose - p.pos[1]];
                let (along, right) = (o[0] * run[0] + o[1] * run[1], o[0] * run[1] - o[1] * run[0]);
                if to[0] * run[0] + to[1] * run[1] < 0.95 || !(-6.0..0.0).contains(&right) || along.abs() > 25.0 {
                    self.last.remove(&(d.id, i));
                    continue;
                }
                let [group, offset, ..] = p.paint.to_le_bytes();
                let phase = (time + f64::from(offset) * 0.5 + 50.0 - 25.0 * f64::from(group)) % 50.0;
                self.held += usize::from(phase > 24.0 && d.speed < 0.1 && (-6.0..1.0).contains(&along));
                // Two metres past the post nobody is waiting any more.
                if self.last.insert((d.id, i), along).is_some_and(|l| l < 2.0 && along >= 2.0) {
                    self.went += 1;
                    self.after_green += usize::from(phase < 10.0);
                    if phase > 23.5 {
                        self.jumped.push(format!("{:?} at {time:.1} s, phase {phase:.1}, post {i}", d));
                    }
                }
            }
        }
        let _ = city;
    }
}
fn posts(city: &City) -> Vec<Prop> {
    city.cells().flat_map(|c| &c.props).filter(|p| p.kind == kind::SIGNAL).copied().collect()
}

#[test]
fn cars_stop_at_red_and_go_at_green() {
    let l = shore_land();
    let city = l.city(&[l.key]);
    let posts = posts(&city);
    assert_eq!(posts.len(), 8);
    let (mut life, mut w) = (Life::new(4), Watch::default());
    life.cells_changed(&city);
    run(&mut life, &city, on(&city, -60.0, 206.0), 400.0, |life, t| w.look(&city, &posts, life, t));
    println!(
        "{} went, {} of them early in the green, held for {:.0} car seconds, stood at most {:.0} s",
        w.went,
        w.after_green,
        w.held as f32 * TICK,
        w.standing
    );
    assert!(w.jumped.is_empty(), "{} went at red: {:#?}", w.jumped.len(), &w.jumped[..w.jumped.len().min(4)]);
    assert!(w.went > 40 && w.after_green > 10 && w.held as f32 * TICK > 60.0);
}

/// Two crossings 70 m apart, both with signals, on a street with much traffic.
fn row() -> Land {
    let mut l = Land::empty(45.0, 7.0);
    let main = [(1, -900.0, 0.0), (2, -300.0, 0.0), (10, -35.0, 0.0), (11, 35.0, 0.0), (3, 300.0, 0.0), (4, 900.0, 0.0)];
    l.street("primary", false, &main);
    for (k, x) in [(20, -300.0), (30, -35.0), (40, 35.0), (50, 300.0)] {
        let middle = [2, 10, 11, 3][(k / 10 - 2) as usize];
        l.street("secondary", false, &[(k, x, -900.0), (k + 1, x, -250.0), (middle, x, 0.0), (k + 2, x, 250.0), (k + 3, x, 900.0)]);
    }
    for (a, y) in [(1, -250.0), (2, 250.0)] {
        l.street("residential", false, &[(20 + a, -300.0, y), (30 + a, -35.0, y), (40 + a, 35.0, y), (50 + a, 300.0, y)]);
    }
    l.signals.extend([([-35.0, 0.0], 10), ([35.0, 0.0], 11)]);
    l
}

#[test]
fn two_crossings_in_a_row_flow_for_ten_minutes() {
    let l = row();
    let city = l.city(&[l.key]);
    assert_eq!(city.crossings().count(), 2);
    let posts = posts(&city);
    let (mut life, mut w) = (Life::new(9), Watch::default());
    life.cells_changed(&city);
    let mut each = [0; 10];
    run(&mut life, &city, on(&city, 0.0, 12.0), 600.0, |life, t| {
        let before = w.went;
        w.look(&city, &posts, life, t);
        each[((t / 60.0) as usize).min(9)] += w.went - before;
    });
    println!("cars over a line in each minute {each:?}, stood at most {:.0} s", w.standing);
    assert!(w.jumped.is_empty(), "{:#?}", &w.jumped[..w.jumped.len().min(4)]);
    assert!(each.iter().all(|n| *n >= 4), "{each:?}");
    assert!(w.standing < 110.0, "a car stood for {} s", w.standing);
}

#[test]
fn nobody_gets_wet() {
    let l = shore_land();
    let city = l.city(&[l.key, l.beside(1, 0), l.beside(-1, 0), l.beside(0, -1)]);
    let (mut people, mut bridge) = (0, 0);
    for (seed, at) in [(1, [-206.0, -40.0]), (2, [230.0, 292.0]), (3, [106.0, -60.0]), (4, [-190.0, -290.0])] {
        let mut life = Life::new(seed);
        life.cells_changed(&city);
        run(&mut life, &city, on(&city, at[0], at[1]), 150.0, |life, t| {
            for m in life.movers() {
                assert!(!city.in_water(m.pos[0], m.pos[1], m.pos[2]), "seed {seed}, {t} s: {m:?}");
                people += usize::from(m.kind == 10.0);
                bridge += usize::from(city.water(m.pos[0], m.pos[1]).is_some());
            }
        });
    }
    assert!(people > 1000 && bridge > 100, "{people} {bridge}");
}

#[test]
fn signals_leave_nothing_to_chance() {
    let l = shore_land();
    let city = l.city(&[l.key]);
    let play = |start: f64| {
        let mut life = Life::new(7);
        life.cells_changed(&city);
        life.set_clock(start);
        run(&mut life, &city, on(&city, 90.0, 210.0), 60.0, |_, _| {});
        life.movers().iter().flat_map(|m| m.pos.map(f32::to_bits)).collect::<Vec<_>>()
    };
    assert_eq!(play(0.0), play(0.0));
    assert_eq!(play(5.0), play(55.0), "a whole cycle later all is the same");
    assert_ne!(play(0.0), play(25.0), "the clock makes no difference");
}
