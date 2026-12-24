//! A street of any length in the map data costs no more than the part of it that is in the cell.
mod scene3;
use scene3::*;
use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};
use uni_city::*;

struct Counted;
static NOW: AtomicUsize = AtomicUsize::new(0);
static MOST: AtomicUsize = AtomicUsize::new(0);
// SAFETY: every call goes to the system allocator unchanged; only sizes are counted.
unsafe impl GlobalAlloc for Counted {
    unsafe fn alloc(&self, l: Layout) -> *mut u8 {
        MOST.fetch_max(NOW.fetch_add(l.size(), Relaxed) + l.size(), Relaxed);
        unsafe { System.alloc(l) }
    }
    unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
        NOW.fetch_sub(l.size(), Relaxed);
        unsafe { System.dealloc(p, l) }
    }
}
#[global_allocator]
static ALLOCATOR: Counted = Counted;

/// Most bytes held at once beyond what was held before, and the cell.
fn cost(l: &Land) -> (usize, Cell) {
    let (scene, land, mut frame) = (l.scene(l.key), l.terrain(l.key), l.frame);
    let before = NOW.load(Relaxed);
    MOST.store(before, Relaxed);
    let cell = parse_cell(&mut frame, l.key, &scene, Some(&land)).expect("a cell");
    let most = MOST.load(Relaxed) - before;
    let (a, b) = (cell.area.bounds, &cell.props);
    assert!(b.iter().all(|p| p.pos[0] >= a[0] && p.pos[0] <= a[2] && p.pos[1] >= a[1] && p.pos[1] <= a[3]));
    (most, cell)
}

#[test]
fn a_very_long_street_costs_little() {
    let land = |reach: f64| {
        let mut l = Land::empty(40.0, -100.0);
        let k = reach / 300.0;
        l.street("primary", false, &[(1, -300.0 * k, -290.0 * k), (2, 300.0 * k, 290.0 * k)]);
        l.street("service", false, &[(3, 200.0, -300.0), (4, 200.0, 0.0), (5, 200.0 + reach, 1.0)]);
        // One beside the street, one just inside it, one in the middle of it.
        l.trees = [[0.0, 60.0], [0.0, 7.0], [0.0, 0.0]].map(|p| (p, None, None, 1)).to_vec();
        l
    };
    let ((short, a), (long, b)) = (cost(&land(700.0)), cost(&land(50_000.0)));
    println!("most memory: {short} bytes with short streets, {long} with long ones");
    assert!(long < short + 4_000_000, "{short} bytes with short streets, {long} with long ones");
    let places = |c: &Cell| c.props.iter().filter(|p| p.high > 1.0).map(|p| p.pos).collect::<Vec<_>>();
    let (a, b) = (places(&a), places(&b));
    assert!(!a.is_empty() && a.len() == b.len(), "{a:?} {b:?}");
    assert!(a.iter().zip(&b).all(|(p, q)| (0..3).all(|k| (p[k] - q[k]).abs() < 0.05)), "{a:?} {b:?}");
}
