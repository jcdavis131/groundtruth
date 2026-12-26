//! A block is made in steps, with pictures drawn in between. Until the last of them the city is as if nothing were coming.
#[path = "../../uni-city/tests/scene3/mod.rs"]
mod scene3;
use scene3::{Land, shore_land};
use uni_city::{CellKey, Mesh};
use uni_drop::{Drop, button};

const NOON: f64 = 1_798_048_800.0; // 2026-12-23 18:00 UTC

fn read(name: &str) -> Vec<u8> { std::fs::read(format!("{}/../../tests-data/austin/{name}.json", env!("CARGO_MANIFEST_DIR"))).unwrap() }
const HOME: CellKey = CellKey { cx: -9399, cy: 3363 };
const EAST: CellKey = CellKey { cx: -9398, cy: 3363 };
fn ready() -> Drop {
    let mut d = Drop::open(30.2672, -97.7431, f64::NAN, NOON).unwrap();
    assert_eq!(d.wanted()[0], HOME);
    d.cell_add(HOME, &read("scene"), Some(&read("terrain"))).unwrap();
    d
}
fn blocks(d: &Drop) -> Vec<CellKey> { d.city().cells().map(|c| c.key).collect() }
/// Steps until the block stands, with a picture after each; `look` is asked after every one but the last.
fn finish(d: &mut Drop, mut look: impl FnMut(&Drop)) -> (Mesh, usize) {
    for n in 1.. {
        if let Some(mesh) = d.cell_step().unwrap() { return (mesh, n); }
        d.step(1.0 / 60.0, button::RUN, 1.0, 0.0, 0.0, 0.0, 0.0);
        assert!(d.draw(1.6).iter().all(|v| v.is_finite()));
        look(d);
    }
    unreachable!()
}

#[test]
fn a_block_being_made_is_not_in_the_city_yet() {
    let (mut d, mut twin) = (ready(), ready());
    d.cell_begin(EAST, &read("scene"), Some(&read("terrain")));
    let (mesh, steps) = finish(&mut d, |d| {
        assert_eq!(blocks(d), [HOME]);
        assert!(d.wanted().contains(&EAST), "it still counts as missing");
    });
    assert!(steps > 30, "only {steps} steps");
    assert!(blocks(&d).contains(&EAST) && !d.wanted().contains(&EAST));
    let whole = twin.cell_add(EAST, &read("scene"), Some(&read("terrain"))).unwrap();
    assert!(mesh.vertices == whole.vertices && mesh.indices == whole.indices, "another mesh in steps than in one go");
    assert!(d.cell_step().unwrap_err().contains("no block is being made"));
}

/// The made-up town with a bridge over its western border, where the surveys of the two blocks disagree by two metres.
fn town() -> (Land, CellKey) {
    let mut l = shore_land();
    l.street("residential", true, &[(950, -640.0, 150.0), (951, -360.0, 150.0)]);
    l.ground = |key, _, _| if key.cx % 2 == 0 { 10.0 } else { 12.0 };
    let west = l.beside(-1, 0);
    (l, west)
}
fn town_drop(l: &Land) -> Drop {
    let [lat, lon] = l.key.centre();
    Drop::open(lat, lon, 0.0, NOON).unwrap()
}

#[test]
fn a_block_made_in_steps_meets_its_neighbour() {
    let (l, west) = town();
    let (mut d, mut alone) = (town_drop(&l), town_drop(&l));
    // Heights count from the first block: it is the same one for both, but one of them has lost it again.
    for d in [&mut d, &mut alone] { d.cell_add(west, &l.scene(west), Some(&l.terrain(west))).unwrap(); }
    alone.cell_remove(west);
    alone.cell_add(l.key, &l.scene(l.key), Some(&l.terrain(l.key))).unwrap();
    d.cell_begin(l.key, &l.scene(l.key), Some(&l.terrain(l.key)));
    finish(&mut d, |_| ());
    let there = d.city().cell(west).unwrap();
    let [_, s, e, n] = there.area.bounds;
    // The largest step along the border in the ground, and the one where the bridge crosses it.
    let gaps = |home: &Drop| {
        let home = home.city().cell(l.key).unwrap();
        let ground = (1..20).map(|k| s + (n - s) * k as f32 / 20.0).map(|y| (home.ground(e, y) - there.ground(e, y)).abs()).fold(0.0, f32::max);
        let deck = |c: &uni_city::Cell| c.roads.iter().filter(|r| r.bridge).flat_map(|r| &r.points).find(|p| (p[0] - e).abs() < 0.1 && (p[1] - 150.0).abs() < 1.0).expect("the bridge at the border")[2];
        (ground, (deck(home) - deck(there)).abs())
    };
    let (before, met) = (gaps(&alone), gaps(&d));
    assert!(before.0 > 1.0 && before.1 > 1.0, "nothing to bend: {before:?}");
    // A bridge's height is kept at samples along it, so there it is a matter of centimetres.
    assert!(met.0 < 0.01 && met.1 < 0.05, "a step at the border: {met:?}");
}

#[test]
fn what_the_page_is_handed_belongs_to_the_last_whole_block() {
    let l = shore_land();
    let [lat, lon] = l.key.centre();
    let mut d = Drop::open(lat, lon, 0.0, NOON).unwrap();
    d.cell_add(l.key, &l.scene(l.key), Some(&l.terrain(l.key))).unwrap();
    let handed = |d: &Drop| (format!("{:?}", d.props()), d.cover().to_vec());
    let (before, next) = (handed(&d), l.beside(0, -1));
    d.cell_begin(next, &l.scene(next), Some(&l.terrain(next)));
    finish(&mut d, |d| assert!(handed(d) == before, "the trees or the ground cover of a block that is not whole"));
    assert!(handed(&d) != before && d.props().len() > 5 && before.1.iter().any(|v| *v > 0));
}

#[test]
fn a_renewed_block_asks_nothing_of_its_old_self() {
    let (l, west) = town();
    // Without heights first and then with them, and the other way round: ground, shores and the bridge stand elsewhere.
    for heights in [true, false] {
        let of = |high: bool| (l.scene(l.key), high.then(|| l.terrain(l.key)));
        let (old, new) = (of(!heights), of(heights));
        let mut made = Vec::new();
        for gone_first in [false, true] {
            let mut d = town_drop(&l);
            // The old one is the first the city would ask.
            d.cell_add(l.key, &old.0, old.1.as_deref()).unwrap();
            d.cell_add(west, &l.scene(west), Some(&l.terrain(west))).unwrap();
            if gone_first { d.cell_remove(l.key); }
            let mesh = d.cell_add(l.key, &new.0, new.1.as_deref()).unwrap();
            made.push((mesh, format!("{:?}", d.city().cell(l.key).unwrap())));
        }
        assert!(made[0].0.vertices == made[1].0.vertices && made[0].0.indices == made[1].0.indices, "another mesh, heights {heights}");
        assert!(made[0].1 == made[1].1, "another block, heights {heights}");
        assert!(made[0].1.contains("roofs: []"), "the city keeps what only the mesh needs");
    }
}

#[test]
fn a_renewed_block_stands_until_the_new_one_is_whole() {
    let mut d = ready();
    let (before, landed) = (d.city().cell(HOME).unwrap().ground(0.0, 0.0), d.player().pos);
    // Down from the sky first, and some steps along the street.
    for _ in 0..600 { d.step(1.0 / 60.0, button::RUN, 1.0, 0.0, 0.0, 0.0, 0.0); }
    let mut stood = landed;
    d.cell_begin(HOME, &read("scene"), None);
    finish(&mut d, |d| {
        stood = d.player().pos;
        assert_eq!(blocks(d), [HOME]);
        assert_eq!(d.city().cell(HOME).unwrap().ground(0.0, 0.0), before, "the old one is gone already");
    });
    // Without heights it is another block, and the player is still where they had walked to, not landed anew.
    assert_eq!(blocks(&d), [HOME]);
    assert!(d.city().cell(HOME).unwrap().grid.is_none());
    assert!((stood[0] - landed[0]).hypot(stood[1] - landed[1]) > 1.0, "hardly moved: {landed:?} to {stood:?}");
    assert!(d.placed() && d.player().pos == stood, "put from {stood:?} to {:?}", d.player().pos);
}

#[test]
fn a_block_given_up_leaves_nothing_behind() {
    let mut d = ready();
    let west = CellKey { cx: HOME.cx - 1, cy: HOME.cy };
    // Another one takes its place.
    d.cell_begin(EAST, &read("scene"), Some(&read("terrain")));
    for _ in 0..20 { assert!(d.cell_step().unwrap().is_none()); }
    d.cell_begin(west, &read("scene"), Some(&read("terrain")));
    finish(&mut d, |_| ());
    assert!(d.city().cell(west).is_some() && d.city().cell(EAST).is_none());
    // Taken away by name; another name does not touch it.
    d.cell_begin(EAST, &read("scene"), Some(&read("terrain")));
    assert!(d.cell_step().unwrap().is_none());
    d.cell_remove(west);
    assert!(d.cell_step().unwrap().is_none(), "the wrong one was given up");
    d.cell_remove(EAST);
    assert!(d.cell_step().is_err());
    assert_eq!(blocks(&d), [HOME]);
    // A renewal that something else takes the place of leaves the old block; taken away by name, both go.
    let before = d.city().cell(HOME).unwrap().ground(0.0, 0.0);
    d.cell_begin(HOME, &read("scene"), None);
    for _ in 0..20 { assert!(d.cell_step().unwrap().is_none()); }
    d.cell_begin(EAST, &read("scene"), Some(&read("terrain")));
    finish(&mut d, |_| ());
    assert_eq!(d.city().cell(HOME).unwrap().ground(0.0, 0.0), before);
    d.cell_begin(HOME, &read("scene"), None);
    assert!(d.cell_step().unwrap().is_none());
    d.cell_remove(HOME);
    assert!(d.cell_step().is_err());
    assert_eq!(blocks(&d), [EAST]);
}

#[test]
fn a_reply_that_cannot_be_read_harms_no_block() {
    let mut d = ready();
    for key in [HOME, EAST] {
        d.cell_begin(key, b"<html>", None);
        let why = loop {
            match d.cell_step() {
                Err(why) => break why,
                Ok(whole) => assert!(whole.is_none()),
            }
        };
        assert!(!why.contains("no block is being made"), "{why}");
        assert!(d.cell_step().unwrap_err().contains("no block is being made"));
        assert_eq!(blocks(&d), [HOME]);
    }
    d.cell_begin(EAST, &read("scene"), Some(&read("terrain")));
    finish(&mut d, |_| ());
    assert!(d.city().cell(EAST).is_some());
}

#[test]
fn a_neighbour_that_goes_on_the_way_does_no_harm() {
    let steps = { let mut d = ready(); d.cell_begin(EAST, &read("scene"), Some(&read("terrain"))); finish(&mut d, |_| ()).1 };
    let west = CellKey { cx: HOME.cx - 1, cy: HOME.cy };
    for at in [1, steps / 4, steps / 2, steps * 3 / 4, steps - 1] {
        let mut d = ready();
        d.cell_add(west, &read("scene"), Some(&read("terrain"))).unwrap();
        d.cell_begin(EAST, &read("scene"), Some(&read("terrain")));
        for _ in 0..at { assert!(d.cell_step().unwrap().is_none()); }
        // First one far away, then the one beside it.
        d.cell_remove(west);
        d.cell_remove(HOME);
        let (mesh, _) = finish(&mut d, |_| ());
        assert!(mesh.vertices.len() > 10_000 && mesh.vertices.iter().all(|v| v.pos.iter().all(|p| p.is_finite())), "after {at} steps");
        assert_eq!(blocks(&d), [EAST]);
    }
}
