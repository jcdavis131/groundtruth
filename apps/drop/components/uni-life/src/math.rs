//! Small flat-ground vector helpers and a repeatable random source.

pub type P2 = [f32; 2];
pub type P3 = [f32; 3];

pub fn add(a: P2, b: P2) -> P2 {
    [a[0] + b[0], a[1] + b[1]]
}
pub fn sub(a: P2, b: P2) -> P2 {
    [a[0] - b[0], a[1] - b[1]]
}
pub fn mul(a: P2, k: f32) -> P2 {
    [a[0] * k, a[1] * k]
}
pub fn dot(a: P2, b: P2) -> f32 {
    a[0] * b[0] + a[1] * b[1]
}
/// Positive when `b` points to the left of `a`.
pub fn cross(a: P2, b: P2) -> f32 {
    a[0] * b[1] - a[1] * b[0]
}
pub fn len(a: P2) -> f32 {
    dot(a, a).sqrt()
}
pub fn dist(a: P2, b: P2) -> f32 {
    len(sub(a, b))
}
/// Unit vector, or north for a vector too short to have a direction.
pub fn unit(a: P2) -> P2 {
    let l = len(a);
    if l > 1e-6 { mul(a, 1.0 / l) } else { [0.0, 1.0] }
}
/// The direction a quarter turn clockwise: to the right of travel.
pub fn right(a: P2) -> P2 {
    [a[1], -a[0]]
}
pub fn flat(p: P3) -> P2 {
    [p[0], p[1]]
}
pub fn lerp(a: f32, b: f32, t: f32) -> f32 {
    a + (b - a) * t
}
pub fn lerp3(a: P3, b: P3, t: f32) -> P3 {
    [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)]
}
/// Clockwise from north.
pub fn heading(d: P2) -> f32 {
    d[0].atan2(d[1])
}
pub fn facing(h: f32) -> P2 {
    let (s, c) = h.sin_cos();
    [s, c]
}
/// Smallest signed turn from `a` to `b`.
pub fn turn(a: f32, b: f32) -> f32 {
    use std::f32::consts::{PI, TAU};
    (b - a + PI).rem_euclid(TAU) - PI
}

pub fn mix(mut x: u64) -> u64 {
    x = (x ^ (x >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    x ^ (x >> 31)
}

#[derive(Clone, Debug)]
pub struct Rng(u64);
impl Rng {
    pub fn new(seed: u64) -> Self {
        Rng(mix(seed ^ 0x9e37_79b9_7f4a_7c15))
    }
    pub fn draw(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        mix(self.0)
    }
    /// 0 up to but not including 1.
    pub fn unit(&mut self) -> f32 {
        (self.draw() >> 40) as f32 / (1u64 << 24) as f32
    }
    pub fn range(&mut self, a: f32, b: f32) -> f32 {
        a + (b - a) * self.unit()
    }
    pub fn below(&mut self, n: usize) -> usize {
        (self.draw() % n.max(1) as u64) as usize
    }
}

/// Two rectangles on the ground, each centre, heading, half length, half width. How deep they
/// overlap along the easiest way apart, or 0 when they do not.
pub fn overlap(a: (P2, f32, f32, f32), b: (P2, f32, f32, f32)) -> f32 {
    let d = sub(b.0, a.0);
    let (fa, fb) = (facing(a.1), facing(b.1));
    let axes = [fa, right(fa), fb, right(fb)];
    let mut least = f32::MAX;
    for x in axes {
        let reach = |f: P2, l: f32, w: f32| l * dot(f, x).abs() + w * dot(right(f), x).abs();
        let gap = reach(fa, a.2, a.3) + reach(fb, b.2, b.3) - dot(d, x).abs();
        if gap <= 0.0 {
            return 0.0;
        }
        least = least.min(gap);
    }
    least
}
