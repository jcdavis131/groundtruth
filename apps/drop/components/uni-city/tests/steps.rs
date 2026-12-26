//! A cell is read and meshed in steps, so that the page can draw pictures in between. How much is done in a step changes nothing.
mod scene3;
use scene3::*;
use uni_city::*;

fn saved(name: &str) -> Vec<u8> {
    std::fs::read(format!("{}/../../tests-data/austin/{name}", env!("CARGO_MANIFEST_DIR"))).expect("a saved reply")
}
/// The cell and its mesh, and the steps they took; `most` as for `at_pace`.
fn made(frame: &mut Frame, city: &City, key: CellKey, replies: &[Vec<u8>; 2], most: Option<usize>) -> (Cell, Mesh, [usize; 2]) {
    let mut steps = [0; 2];
    let mut reading = Reading::open(frame, key, &replies[0], Some(&replies[1])).expect("a cell");
    if let Some(most) = most {
        reading = reading.at_pace(most);
    }
    let cell = loop {
        steps[0] += 1;
        if let Some(cell) = reading.step() {
            break cell;
        }
    };
    let cell = city.meet(cell);
    let mut meshing = Meshing::new(&cell);
    if let Some(most) = most {
        meshing = meshing.at_pace(most);
    }
    while !meshing.step(&cell, city) {
        steps[1] += 1;
    }
    (cell, meshing.into_mesh(), steps)
}

#[test]
fn how_much_is_done_in_a_step_changes_nothing() {
    let austin = CellKey::at(30.2672, -97.7431);
    let east = CellKey { cx: austin.cx + 1, cy: austin.cy };
    let (land, replies) = (shore_land(), [saved("scene.json"), saved("terrain.json")]);
    let shore = |key| [land.scene(key), land.terrain(key)];
    for (name, at, cells) in [
        ("Austin", Frame::new(30.2672, -97.7431), [(austin, replies.clone()), (east, replies)]),
        ("coast", land.frame, [(land.key, shore(land.key)), (land.beside(1, 0), shore(land.beside(1, 0)))]),
    ] {
        let (mut frame, mut city) = (at, City::default());
        for (key, replies) in &cells {
            let (cell, mesh, usual) = made(&mut frame, &city, *key, replies, None);
            for most in [1, 700, usize::MAX] {
                let (other, again, steps) = made(&mut frame, &city, *key, replies, Some(most));
                println!("{name} {key:?}: {usual:?} steps, {steps:?} with {most}");
                match most {
                    1 => assert!(steps[0] >= usual[0] && steps[1] > usual[1], "{name}: the pace is not kept"),
                    usize::MAX => assert!(steps[0] <= usual[0] && steps[1] < usual[1], "{name}: the pace is not kept"),
                    _ => (),
                }
                assert!(mesh.vertices == again.vertices && mesh.indices == again.indices, "{name}: another mesh with {most} in a step");
                assert!(format!("{cell:?}") == format!("{other:?}"), "{name}: another cell with {most} in a step");
            }
            city.add(cell);
            let whole = mesh_cell(city.cell(*key).expect("a cell"), &city);
            assert!(whole.vertices == mesh.vertices && whole.indices == mesh.indices, "{name}: another mesh once it is in the city");
        }
    }
}
