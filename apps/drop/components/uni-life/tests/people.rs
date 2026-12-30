mod common;
#[path = "../../uni-city/tests/scene3/mod.rs"]
mod scene3;
use common::*;
use uni_city::Building;
use uni_life::math::*;
use uni_life::{Life, TICK};

#[test]
fn people_keep_to_pavements_at_a_walking_pace_and_out_of_each_other() {
    let city = town();
    let mut life = Life::new(21);
    life.cells_changed(&city);
    let player = [8.0, 60.0, 0.0];
    let (mut steps, mut paces, mut astray, mut close, mut slides) = (0u32, 0.0, 0u32, 0u32, 0u32);
    let mut before = std::collections::BTreeMap::new();
    for t in 0..5400 {
        life.step(&city, player, [0.0; 2], false, TICK);
        let all: Vec<_> = life.walkers().collect();
        for (i, w) in all.iter().enumerate() {
            assert!((1.1..=1.6).contains(&w.pace), "{w:?}");
            let v = len(w.velocity);
            if v > 0.8 {
                paces += v;
                steps += 1;
            }
            let p = flat(w.pos);
            if let Some(q) = before.insert(w.id, p) {
                slides += u32::from(dist(p, q) > 0.12);
            }
            if t % 15 == 0 {
                assert!(city.inside_building(p[0], p[1]).is_none(), "{w:?} in a wall");
                let hit = city.nearest_road(p[0], p[1], 40.0).unwrap();
                let half = city.cell(hit.cell).unwrap().roads[hit.road].half_width;
                astray += u32::from(!w.crossing && hit.distance < half - 0.3);
                close += all[..i].iter().filter(|o| dist(p, flat(o.pos)) < 0.35).count() as u32;
            }
        }
    }
    let (n, seen) = (life.walkers().count(), 360 * life.walkers().count() as u32);
    println!("{n} people, mean pace {:.2}, {astray} on the road and {close} too close of {seen} looks", paces / steps as f32);
    assert!(n >= 60);
    assert!((1.15..1.55).contains(&(paces / steps as f32)));
    assert_eq!(slides, 0, "someone moved faster than walking");
    // Cutting round a corner may brush the kerb line; standing in traffic may not be common.
    assert!(astray * 200 < seen, "{astray} of {seen} looks found someone on the road without crossing");
    assert!(close * 500 < seen, "{close} of {seen} looks found two people in one place");
}

#[test]
fn planted_feet_cover_the_ground_walked() {
    let city = town();
    let mut life = Life::new(22);
    life.cells_changed(&city);
    let player = [8.0, 60.0, 0.0];
    life.step(&city, player, [0.0; 2], false, TICK);
    let one = life.walkers().map(|w| w.id).next().unwrap();
    let find = |life: &Life| {
        let i = life.walkers().position(|w| w.id == one).unwrap();
        *life.movers().iter().filter(|m| m.kind == 10.0).nth(i).unwrap()
    };
    let mut was = find(&life);
    let (mut ground, mut legs) = (0.0, 0.0);
    for _ in 0..300 {
        life.step(&city, player, [0.0; 2], false, TICK);
        let now = find(&life);
        let d = dist(flat(was.pos), flat(now.pos));
        if d > 0.02 {
            ground += d;
            legs += (now.phase - was.phase).rem_euclid(1.0) * uni_life::STRIDE;
        }
        was = now;
    }
    assert!(ground > 5.0, "{ground}");
    assert!((legs / ground - 1.0).abs() < 0.03, "legs cover {legs} m while the body moves {ground} m");
}

#[test]
fn people_step_aside_for_someone_walking_at_them() {
    let city = town();
    // Along the pavement of the wide street, through whoever comes.
    let (mut met, mut least) = (0, f32::MAX);
    for seed in 30..36 {
        let mut life = Life::new(seed);
        life.cells_changed(&city);
        let mut y = -190.0;
        while y < 190.0 {
            y += 1.4 * TICK;
            let player = [7.1, y, 0.2];
            life.step(&city, player, [0.0, 1.4], false, TICK);
            for w in life.walkers() {
                let d = dist(flat(w.pos), flat(player));
                met += u32::from((1.0..1.02).contains(&d));
                least = least.min(d);
            }
        }
    }
    println!("met {met}, nearest {least}");
    assert!(met > 3, "met only {met}");
    assert!(least > 0.4, "walked through someone: {least} m");
}

#[test]
fn people_run_from_a_car_on_the_pavement() {
    let city = town();
    let (mut ran, mut struck, mut near) = (0, 0, 0);
    for seed in 40..46 {
        let mut life = Life::new(seed);
        life.cells_changed(&city);
        let mut hit = std::collections::BTreeSet::new();
        let mut scared = std::collections::BTreeSet::new();
        let mut passed = std::collections::BTreeSet::new();
        let mut y = -190.0;
        while y < 190.0 {
            y += 9.0 * TICK;
            life.step(&city, [7.1, y, 0.2], [0.0, 9.0], true, TICK);
            for w in life.walkers() {
                let d = [w.pos[0] - 7.1, w.pos[1] - y];
                if w.running {
                    scared.insert(w.id);
                }
                if d[1].abs() < 2.3 && d[0].abs() < 6.0 {
                    passed.insert(w.id);
                    if d[0].abs() < 0.9 {
                        hit.insert(w.id);
                    }
                }
            }
        }
        ran += scared.len();
        struck += hit.len();
        near += passed.len();
    }
    println!("{near} passed, {ran} ran, {struck} struck");
    assert!(ran > 10, "{ran} ran");
    // The wall is 1.8 m from the middle of the car on this pavement, so escape is into the road.
    assert!(struck * 5 <= near, "{struck} of {near} struck");
}

/// A pile of thin posts comes up round everybody at once, as when a block arrives late. There is no room between them, and to find that out for
/// each would take the better part of a picture: they look only so much, all together.
#[test]
fn a_crowd_in_a_pile_looks_for_a_way_out_within_limits() {
    let mut city = town();
    let mut life = Life::new(24);
    life.cells_changed(&city);
    let player = [8.0, 60.0, 0.0];
    let mut usual = 0;
    for _ in 0..900 {
        life.step(&city, player, [0.0; 2], false, TICK);
        usual = usual.max(life.counts().looked);
    }
    let plain = city.cells().next().unwrap().clone();
    let mut cell = plain.clone();
    for (n, w) in life.walkers().enumerate() {
        let [x, y] = flat(w.pos);
        for k in 0..900 {
            let (x, y) = (x + ((k % 30) as f32 - 14.7) * 0.4, y + ((k / 30) as f32 - 14.7) * 0.4);
            cell.buildings.push(Building { height: 3.0, whole: 3.0, ..house((10_000 + 900 * n + k) as u64, x, y, x + 0.25, y + 0.25) });
        }
    }
    city.add(cell);
    let mut most = 0;
    for _ in 0..90 {
        life.step(&city, player, [0.0; 2], false, TICK);
        most = most.max(life.counts().looked);
    }
    println!("{usual} on the pavements, {most} in the pile, {} people", life.counts().people);
    assert!(usual < 3_000, "{usual}");
    assert!((60_000..=120_000).contains(&most), "{most}");
    // Each step has the same to spend, and when the pile is gone little of it is used.
    city.add(plain);
    life.step(&city, player, [0.0; 2], false, TICK);
    assert!(life.counts().looked < 3_000, "{} after it", life.counts().looked);
}

/// Houses stand close to the northern kerb of a street. Who comes there has room for their shoulders, not only for their feet.
#[test]
fn nobody_comes_with_a_shoulder_in_a_wall() {
    let mut l = scene3::Land::empty(45.4339, 12.3379);
    l.street("residential", false, &[(1, -300.0, 0.0), (2, 0.0, 0.0), (3, 300.0, 0.0)]).width = Some(7.0);
    l.houses.push(vec![[-300.0, 5.0], [300.0, 5.0], [300.0, 15.0], [-300.0, 15.0]]);
    let city = l.city(&[l.key]);
    let (mut came, mut worst) = (0, 0.0f32);
    for seed in 0..8 {
        let mut life = Life::new(seed);
        life.cells_changed(&city);
        let mut known = std::collections::BTreeSet::new();
        for t in 0..1200 {
            life.step(&city, [1.4 * t as f32 * TICK - 30.0, 0.0, 0.2], [1.4, 0.0], false, TICK);
            for w in life.walkers().filter(|w| known.insert(w.id) && w.pos[1] > 0.0) {
                came += 1;
                worst = worst.max(dist(city.push_out(w.pos[0], w.pos[1], w.pos[2], 0.27), flat(w.pos)));
            }
        }
    }
    println!("{came} came, at most {worst:.3} m in the wall");
    assert!(came > 50 && worst < 0.1, "{came} came, at most {worst} m in the wall");
}

/// Railings round each block, less than a shoulder's width in from the kerb: there is nowhere to stand and wait, and so nobody crosses.
#[test]
fn nobody_crosses_where_there_is_no_room_to_wait() {
    let crossing = |railings: bool| {
        let mut cell = town().cells().next().unwrap().clone();
        cell.buildings.clear();
        let (across, along) = ([3.6, 5.0, 6.0, 5.0, 3.6], [5.0, 3.6, 6.0, 3.6, 4.2]);
        for (i, k) in (0..16).map(|n| (n / 4, n % 4)).filter(|_| railings) {
            let at = |i: usize| (i as f32 - 2.0) * 105.0;
            let round = |by: f32| {
                let (w, e) = (at(i) + across[i] + by, at(i + 1) - across[i + 1] - by);
                let (s, n) = (at(k) + along[k] + by, at(k + 1) - along[k + 1] - by);
                vec![[w, s], [e, s], [e, n], [w, n]]
            };
            let rail = house((i * 4 + k + 1) as u64, 0.0, 0.0, 1.0, 1.0);
            cell.buildings.push(Building { rings: vec![round(0.72), round(0.8)], height: 1.2, whole: 1.2, ..rail });
        }
        let mut city = uni_city::City::default();
        city.add(cell);
        let mut life = Life::new(8);
        life.cells_changed(&city);
        let mut over = [0u32; 2];
        for _ in 0..1800 {
            life.step(&city, [8.0, 60.0, 0.0], [0.0; 2], false, TICK);
            life.walkers().for_each(|w| over[usize::from(w.crossing)] += 1);
        }
        over
    };
    let (free, held) = (crossing(false), crossing(true));
    println!("{free:?} without and {held:?} with railings, on and off the pavement");
    // The few that are left are on the lanes round the town, which have no railings.
    assert!(free[1] > 5000 && held[0] > 100_000 && held[1] * 20 < free[1], "{free:?} {held:?}");
}
