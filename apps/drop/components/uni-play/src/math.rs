//! Small easing helpers. `damp`, `smooth` and `toward` follow proofs/movers/src/math.rs, commit 8a728c9.

pub const PI: f64 = std::f64::consts::PI;
pub const TAU: f64 = std::f64::consts::TAU;
pub const G: f64 = 9.81;

pub fn lerp(a: f64, b: f64, t: f64) -> f64 {
    a + (b - a) * t
}
pub fn lerp3(a: [f64; 3], b: [f64; 3], t: f64) -> [f64; 3] {
    [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)]
}
/// Exponential approach that does not depend on the frame rate.
pub fn damp(a: f64, b: f64, k: f64, dt: f64) -> f64 {
    b + (a - b) * (-k * dt).exp()
}
pub fn toward(a: f64, b: f64, most: f64) -> f64 {
    a + (b - a).clamp(-most, most)
}
pub fn smooth(lo: f64, hi: f64, x: f64) -> f64 {
    let t = ((x - lo) / (hi - lo)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}
/// Like `smooth` on 0..1 but with no jump in acceleration at the ends.
pub fn smoother(t: f64) -> f64 {
    let t = t.clamp(0.0, 1.0);
    t * t * t * (t * (t * 6.0 - 15.0) + 10.0)
}
pub fn wrap(a: f64) -> f64 {
    // The remainder is exact, so even an absurd angle ends in range.
    let a = a % TAU;
    a - TAU * ((a + PI) / TAU).floor()
}

/// `damp` toward a target that moved evenly from `from` to `to` during `dt`. Exact, so uneven frame times do not shake it.
pub fn follow(y: f64, from: f64, to: f64, k: f64, dt: f64) -> f64 {
    if k * dt < 1e-6 {
        return y;
    }
    let behind = (to - from) / (dt * k);
    to - behind + (y - from + behind) * (-k * dt).exp()
}
