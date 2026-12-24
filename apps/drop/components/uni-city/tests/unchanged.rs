//! Scenes of the first two layouts must give the very same bytes as before water and trees were added.
//! The numbers were recorded from the engine as it was then. They hold for one maths library (Windows); elsewhere the last bit
//! of a sine may differ, so there the test only checks that both layouts agree.
use uni_city::*;

const LAT: f64 = 30.2672;
const LON: f64 = -97.7431;

fn saved(name: &str) -> Vec<u8> {
    std::fs::read(format!("{}/../../tests-data/austin/{name}", env!("CARGO_MANIFEST_DIR"))).expect("a saved reply")
}
fn mix(h: &mut u64, bytes: &[u8]) {
    for &b in bytes {
        *h = (*h ^ u64::from(b)).wrapping_mul(0x100_0000_01b3);
    }
}
fn hash(m: &Mesh) -> u64 {
    let mut h = 0xcbf2_9ce4_8422_2325;
    for v in &m.vertices {
        v.pos.iter().chain(&v.uv).for_each(|f| mix(&mut h, &f.to_le_bytes()));
        v.normal.iter().for_each(|n| mix(&mut h, &n.to_le_bytes()));
        v.data.iter().for_each(|n| mix(&mut h, &n.to_le_bytes()));
        mix(&mut h, &v.spare.to_le_bytes());
    }
    m.indices.iter().for_each(|i| mix(&mut h, &i.to_le_bytes()));
    h
}
fn hashes(scene: &[u8], terrain: Option<&[u8]>) -> Vec<u64> {
    let k = CellKey::at(LAT, LON);
    let mut keys = vec![k];
    keys.extend((-1..=1).flat_map(|x| (-1..=1).map(move |y| (x, y))).filter(|&c| c != (0, 0)).map(|(x, y)| CellKey { cx: k.cx + x, cy: k.cy + y }));
    let (mut frame, mut city) = (Frame::new(LAT, LON), City::default());
    keys.into_iter()
        .map(|key| {
            city.add(parse_cell(&mut frame, key, scene, terrain).expect("a cell"));
            hash(&mesh_cell(city.cell(key).expect("a cell"), &city))
        })
        .collect()
}

const WITH_GROUND: [u64; 9] = [
    0x8da5052dd73700df,
    0xfece447f52b1a04b,
    0x1ca2b2afa7deb367,
    0x5ee8dd1551a3b3ba,
    0xa8a5fc126c7786bb,
    0x83e40759eff6f9bc,
    0xfa5f43f294f22fb9,
    0x3db48f0eb209be,
    0xd55dfdf7bc7fd2bb,
];
const FLAT: [u64; 9] = [
    0xc07b1aa73df6551e,
    0xa455bfa02220927,
    0x84dce2150e0bc562,
    0xe3927286c633e1bb,
    0x34cd5cbbf02a7271,
    0xb0523a2224570792,
    0x51ee2c1419ae7ca6,
    0xebb536c92c3b09b6,
    0xf8ff9d51bc4e1c1b,
];

#[test]
fn old_scenes_give_the_same_bytes() {
    let (two, terrain) = (saved("scene.json"), saved("terrain.json"));
    let one = String::from_utf8(two.clone()).expect("text").replacen("arxiviq.scene/2", "arxiviq.scene/1", 1).into_bytes();
    assert!(one != two);
    for (name, ground, want) in [("with ground", Some(&terrain[..]), WITH_GROUND), ("flat", None, FLAT)] {
        let got = hashes(&two, ground);
        println!("{name}: {got:#x?}");
        assert_eq!(got, hashes(&one, ground), "{name}: the first two layouts differ");
        // Elsewhere the recorded numbers are not checked; this must be run on Windows to mean anything.
        if cfg!(windows) {
            assert_eq!(got, want, "{name}");
        }
    }
}
