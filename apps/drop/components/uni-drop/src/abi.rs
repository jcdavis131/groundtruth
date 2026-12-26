//! Plain C exports. One session per module; the page is single threaded, so the state lives in a thread local.
use crate::{Drop, MODELS, STARS};
use std::cell::RefCell;
use uni_city::{COVER, CellKey, Mesh};

#[derive(Default)]
struct Shared {
    drop: Option<Drop>,
    message: String,
    ints: Vec<i32>,
    words: Vec<u32>,
    floats: Vec<f64>,
    mesh: Option<Mesh>,
    models: Vec<(Vec<uni_life::ModelVertex>, Vec<u32>)>,
}
thread_local!(static STATE: RefCell<Shared> = RefCell::default());

fn with<T>(f: impl FnOnce(&mut Shared) -> T) -> T { STATE.with(|s| f(&mut s.borrow_mut())) }
fn put<T>(to: &mut Vec<T>, from: impl IntoIterator<Item = T>) -> *const T {
    to.clear();
    to.extend(from);
    to.as_ptr()
}
fn pairs(keys: Vec<CellKey>) -> Vec<i32> { std::iter::once(keys.len() as i32).chain(keys.into_iter().flat_map(|k| [k.cx, k.cy])).collect() }

#[unsafe(no_mangle)]
pub extern "C" fn abi() -> i32 { 3 }

/// Memory for the page to write into; give it back with `release` and the same length.
#[unsafe(no_mangle)]
pub extern "C" fn alloc(len: usize) -> *mut u8 { Box::into_raw(vec![0u8; len].into_boxed_slice()).cast() }

/// # Safety
/// `ptr` and `len` must come from one `alloc` call and be released once.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn release(ptr: *mut u8, len: usize) {
    // SAFETY: the caller hands back exactly what `alloc` boxed.
    drop(unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(ptr, len)) });
}

#[unsafe(no_mangle)]
pub extern "C" fn message_ptr() -> *const u8 { with(|s| s.message.as_ptr()) }
#[unsafe(no_mangle)]
pub extern "C" fn message_len() -> usize { with(|s| s.message.len()) }

#[unsafe(no_mangle)]
pub extern "C" fn open(lat: f64, lon: f64, heading: f64, unix_s: f64) -> i32 {
    with(|s| match Drop::open(lat, lon, heading, unix_s) {
        Ok(d) => {
            s.drop = Some(d);
            0
        }
        Err(e) => {
            s.message = e;
            1
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn set_time(unix_s: f64) { with(|s| s.drop.iter_mut().for_each(|d| d.set_time(unix_s))) }

#[unsafe(no_mangle)]
pub extern "C" fn wanted() -> *const i32 {
    with(|s| {
        let keys = s.drop.as_ref().map(Drop::wanted).unwrap_or_default();
        put(&mut s.ints, pairs(keys))
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn to_drop() -> *const i32 {
    with(|s| {
        let keys = s.drop.as_ref().map(Drop::to_drop).unwrap_or_default();
        put(&mut s.ints, pairs(keys))
    })
}

/// Latitude, longitude and radius to ask for, then the cell's west, south, east, north in degrees and in local metres.
#[unsafe(no_mangle)]
pub extern "C" fn request(cx: i32, cy: i32) -> *const f64 {
    with(|s| {
        let key = CellKey { cx, cy };
        let round = |v: f64| (v * 1e5).round() / 1e5;
        let [lat, lon] = key.centre();
        let local = s.drop.as_ref().map_or([0.0; 4], |d| d.cell_box(key));
        let all = [round(lat), round(lon), 560.0].into_iter().chain(key.bounds()).chain(local.map(f64::from));
        put(&mut s.floats, all)
    })
}

/// Everybody drives on the left (1) or on the right (0, as after `open`) in the cells begun from now on.
#[unsafe(no_mangle)]
pub extern "C" fn keep_left(left: i32) { with(|s| s.drop.iter_mut().for_each(|d| d.keep_left(left != 0))) }

/// Takes the replies for a cell that `cell_step` then makes; one that was still being made is given up.
///
/// # Safety
/// Each pointer and length must name bytes the page wrote through `alloc`; a terrain length of 0 means none.
/// The bytes are copied: the page may release them right away.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cell_begin(cx: i32, cy: i32, scene: *const u8, scene_len: usize, terrain: *const u8, terrain_len: usize) {
    // SAFETY: promised by the caller; nothing keeps these slices after the call.
    let (scene, terrain) = unsafe { (std::slice::from_raw_parts(scene, scene_len), (terrain_len > 0).then(|| std::slice::from_raw_parts(terrain, terrain_len))) };
    with(|s| s.drop.iter_mut().for_each(|d| d.cell_begin(CellKey { cx, cy }, scene, terrain)))
}
/// A few milliseconds of work on that cell: 0 there is more to do, 1 it stands and `mesh` holds it, -1 it failed, with the reason in the message.
#[unsafe(no_mangle)]
pub extern "C" fn cell_step() -> i32 {
    with(|s| match s.drop.as_mut().ok_or_else(|| "open a place first".to_string()).and_then(Drop::cell_step) {
        Ok(None) => 0,
        Ok(Some(mesh)) => {
            s.mesh = Some(mesh);
            1
        }
        Err(e) => {
            s.message = e;
            -1
        }
    })
}
/// The mesh of the last cell made, valid until the next one is or until `mesh_done`.
#[unsafe(no_mangle)]
pub extern "C" fn mesh() -> *const u32 {
    with(|s| {
        let words = s.mesh.as_ref().map_or([0; 4], |m| [m.vertices.as_ptr() as u32, size_of_val(&m.vertices[..]) as u32, m.indices.as_ptr() as u32, m.indices.len() as u32]);
        put(&mut s.words, words)
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn mesh_done() {
    with(|s| {
        s.mesh = None;
        s.drop.iter_mut().for_each(Drop::layers_done);
    })
}
/// Trees, signals and lamps of the last cell made, valid as long as `mesh`.
#[unsafe(no_mangle)]
pub extern "C" fn props() -> *const u32 {
    with(|s| {
        let words = s.drop.as_ref().map_or([0; 2], |d| [d.props().as_ptr() as u32, d.props().len() as u32]);
        put(&mut s.words, words)
    })
}
/// Ground cover of the last cell made as pointer and side, valid as long as `mesh`. The side is 0 when there is none to read.
#[unsafe(no_mangle)]
pub extern "C" fn cover() -> *const u32 {
    with(|s| {
        let words = s.drop.as_ref().filter(|d| !d.cover().is_empty()).map_or([0; 2], |d| [d.cover().as_ptr() as u32, COVER as u32]);
        put(&mut s.words, words)
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn cell_remove(cx: i32, cy: i32) { with(|s| s.drop.iter_mut().for_each(|d| d.cell_remove(CellKey { cx, cy }))) }

#[unsafe(no_mangle)]
pub extern "C" fn step(dt: f32, buttons: u32, ahead: f32, side: f32, yaw: f32, pitch: f32, up: f32) {
    with(|s| s.drop.iter_mut().for_each(|d| d.step(dt, buttons, ahead, side, yaw, pitch, up)))
}
#[unsafe(no_mangle)]
pub extern "C" fn frame(aspect: f32) -> *const f32 { with(|s| s.drop.as_mut().map_or(std::ptr::null(), |d| d.draw(aspect).as_ptr())) }
#[unsafe(no_mangle)]
pub extern "C" fn movers() -> *const u32 {
    with(|s| {
        let words = s.drop.as_ref().map_or([0; 2], |d| [d.movers().as_ptr() as u32, d.movers().len() as u32]);
        put(&mut s.words, words)
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn model(kind: u32) -> *const u32 {
    with(|s| {
        if s.models.is_empty() { s.models = MODELS.iter().map(|&k| uni_life::model(k)).collect(); }
        let words = MODELS.iter().position(|&k| u32::from(k) == kind).map_or([0; 4], |i| {
            let (v, n) = &s.models[i];
            [v.as_ptr() as u32, size_of_val(&v[..]) as u32, n.as_ptr() as u32, n.len() as u32]
        });
        put(&mut s.words, words)
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn stars() -> *const u32 { with(|s| put(&mut s.words, [STARS.as_ptr() as u32, (STARS.len() / 20) as u32])) }

/// Writes the status as JSON into the message.
#[unsafe(no_mangle)]
pub extern "C" fn status() { with(|s| s.message = s.drop.as_ref().map_or_else(|| "{}".into(), Drop::status)) }
