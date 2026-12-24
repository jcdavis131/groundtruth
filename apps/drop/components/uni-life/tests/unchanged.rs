//! Where there are no signals, traffic and people do exactly what they did before signals were added.
//! Recorded from the crate as it was then, on Windows; another maths library may differ in the last bit.
mod common;
use common::*;
use uni_city::City;
use uni_life::{Life, TICK};

fn trace(city: &City, seed: u32, player: [f32; 3]) -> u64 {
    let mut life = Life::new(seed);
    life.cells_changed(city);
    let mut h = 0xcbf2_9ce4_8422_2325u64;
    for t in 0..3600 {
        life.step(city, player, [0.0; 2], false, TICK);
        if t % 30 == 0 {
            for m in life.movers() {
                let words = [m.pos[0].to_bits(), m.pos[1].to_bits(), m.pos[2].to_bits(), m.heading.to_bits(), m.kind.to_bits(), m.paint, m.phase.to_bits()];
                for w in words {
                    h = (h ^ u64::from(w)).wrapping_mul(0x100_0000_01b3);
                }
            }
        }
    }
    h
}

#[test]
fn streets_without_signals_live_as_before() {
    let got = [trace(&town(), 5, [8.0, 60.0, 0.0]), trace(&austin(), 7, [6.0, 0.0, 0.0])];
    println!("{got:#x?}");
    // Elsewhere nothing is checked here; this must be run on Windows to mean anything.
    if cfg!(windows) {
        assert_eq!(got, [0x1a3b_6e22_4cdd_2c51, 0x4b34_c941_093e_191a]);
    }
}
