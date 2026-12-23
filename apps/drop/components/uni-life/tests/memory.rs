//! A frame must not ask for memory once traffic is under way.

mod common;
use common::*;
use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};
use uni_life::Life;

struct Counting;
static ASKED: AtomicUsize = AtomicUsize::new(0);
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, l: Layout) -> *mut u8 {
        ASKED.fetch_add(1, Relaxed);
        unsafe { System.alloc(l) }
    }
    unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
        unsafe { System.dealloc(p, l) }
    }
    unsafe fn realloc(&self, p: *mut u8, l: Layout, n: usize) -> *mut u8 {
        ASKED.fetch_add(1, Relaxed);
        unsafe { System.realloc(p, l, n) }
    }
}
#[global_allocator]
static HEAP: Counting = Counting;

#[test]
fn frames_ask_for_no_memory() {
    let city = town();
    let mut life = Life::new(3);
    life.cells_changed(&city);
    let frame = |life: &mut Life, i: usize| {
        // Up and down the street at the wheel, quickly and then at a crawl that people walk round.
        let slow = i / 1800 % 2 == 1;
        let v = if slow { 1.5 } else { 15.0 };
        let y = ((i as f32 * v / 60.0).rem_euclid(400.0) - 200.0).abs() - 100.0;
        life.step(&city, [if slow { 2.5 } else { 8.0 }, y, 0.0], [0.0, v], true, 1.0 / 60.0);
    };
    (0..7200).for_each(|i| frame(&mut life, i));
    let before = ASKED.load(Relaxed);
    (7200..14400).for_each(|i| frame(&mut life, i));
    let asked = ASKED.load(Relaxed) - before;
    println!("{asked} requests for memory in 7200 frames");
    // Lists may still grow to a new longest now and then; no frame may allocate as a habit.
    assert!(asked < 20, "{asked} requests for memory in 7200 frames");
}
