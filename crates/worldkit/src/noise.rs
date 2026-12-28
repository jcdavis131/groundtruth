//! Procedural noise kernel, in the spirit of FastNoiseLite: value and
//! gradient (Perlin-style) noise, fBm / ridged fractal sums, domain warp
//! and cellular (Worley) F1/F2. Clean-room: the algorithms are the public
//! textbook ones, implemented here from scratch on an integer lattice hash
//! so results are identical on native and wasm32.

use crate::math::{hash2, smoothstep};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NoiseKind {
    Value,
    Gradient,
    Cellular,
}

#[derive(Clone, Copy, Debug)]
pub struct Noise {
    pub seed: u32,
    pub kind: NoiseKind,
    /// World units per lattice cell at octave 0 (frequency = 1 / period
    /// in FastNoiseLite terms; here callers pass already-scaled coords
    /// to `sample` and frequency multiplies them).
    pub frequency: f32,
    pub octaves: u32,
    pub lacunarity: f32,
    pub gain: f32,
}

impl Default for Noise {
    fn default() -> Self {
        Self {
            seed: 1337,
            kind: NoiseKind::Gradient,
            frequency: 1.0,
            octaves: 4,
            lacunarity: 2.0,
            gain: 0.5,
        }
    }
}

fn lattice_value(ix: i32, iy: i32, seed: u32) -> f32 {
    // Hash to [-1, 1].
    (hash2(ix, iy, seed) >> 8) as f32 / (1u32 << 23) as f32 - 1.0
}

fn fade(t: f32) -> f32 {
    t * t * t * (t * (t * 6.0 - 15.0) + 10.0)
}

/// Value noise: smooth interpolation of hashed lattice values.
pub fn value_noise_2d(x: f32, y: f32, seed: u32) -> f32 {
    let (ix, iy) = (x.floor() as i32, y.floor() as i32);
    let (fx, fy) = (x - ix as f32, y - iy as f32);
    let (u, v) = (fade(fx), fade(fy));
    let a = lattice_value(ix, iy, seed);
    let b = lattice_value(ix + 1, iy, seed);
    let c = lattice_value(ix, iy + 1, seed);
    let d = lattice_value(ix + 1, iy + 1, seed);
    let top = a + (b - a) * u;
    let bot = c + (d - c) * u;
    top + (bot - top) * v
}

const GRADIENTS: [(f32, f32); 8] = [
    (1.0, 0.0),
    (-1.0, 0.0),
    (0.0, 1.0),
    (0.0, -1.0),
    (
        std::f32::consts::FRAC_1_SQRT_2,
        std::f32::consts::FRAC_1_SQRT_2,
    ),
    (
        -std::f32::consts::FRAC_1_SQRT_2,
        std::f32::consts::FRAC_1_SQRT_2,
    ),
    (
        std::f32::consts::FRAC_1_SQRT_2,
        -std::f32::consts::FRAC_1_SQRT_2,
    ),
    (
        -std::f32::consts::FRAC_1_SQRT_2,
        -std::f32::consts::FRAC_1_SQRT_2,
    ),
];

/// Gradient noise: dot of hashed unit gradients with corner offsets.
/// Output is scaled into roughly [-1, 1].
pub fn gradient_noise_2d(x: f32, y: f32, seed: u32) -> f32 {
    let (ix, iy) = (x.floor() as i32, y.floor() as i32);
    let (fx, fy) = (x - ix as f32, y - iy as f32);
    let (u, v) = (fade(fx), fade(fy));
    let corner = |cx: i32, cy: i32| -> f32 {
        let g = GRADIENTS[(hash2(cx, cy, seed) & 7) as usize];
        g.0 * (x - cx as f32) + g.1 * (y - cy as f32)
    };
    let a = corner(ix, iy);
    let b = corner(ix + 1, iy);
    let c = corner(ix, iy + 1);
    let d = corner(ix + 1, iy + 1);
    let top = a + (b - a) * u;
    let bot = c + (d - c) * u;
    // Max |dot| at a cell centre is about 0.707; scale toward [-1, 1]
    // and clamp the rare overshoot so the documented range holds.
    ((top + (bot - top) * v) * std::f32::consts::SQRT_2).clamp(-1.0, 1.0)
}

/// Cellular noise: returns (F1, F2) distances to the nearest and second
/// nearest feature points, in lattice units.
pub fn cellular_2d(x: f32, y: f32, seed: u32) -> (f32, f32) {
    let (ix, iy) = (x.floor() as i32, y.floor() as i32);
    let (mut f1, mut f2) = (f32::MAX, f32::MAX);
    for cy in iy - 1..=iy + 1 {
        for cx in ix - 1..=ix + 1 {
            let h = hash2(cx, cy, seed);
            let px = cx as f32 + (h & 0xFFFF) as f32 / 65535.0;
            let py = cy as f32 + (h >> 16) as f32 / 65535.0;
            let d = ((x - px) * (x - px) + (y - py) * (y - py)).sqrt();
            if d < f1 {
                f2 = f1;
                f1 = d;
            } else if d < f2 {
                f2 = d;
            }
        }
    }
    (f1, f2)
}

impl Noise {
    fn base(&self, x: f32, y: f32, seed: u32) -> f32 {
        match self.kind {
            NoiseKind::Value => value_noise_2d(x, y, seed),
            NoiseKind::Gradient => gradient_noise_2d(x, y, seed),
            // Map F1 in [0, ~1.4] onto [-1, 1] so fractal sums compose.
            NoiseKind::Cellular => (cellular_2d(x, y, seed).0 * 1.4 - 1.0).clamp(-1.0, 1.0),
        }
    }

    /// One octave at the configured frequency. Range [-1, 1].
    pub fn sample(&self, x: f32, y: f32) -> f32 {
        self.base(x * self.frequency, y * self.frequency, self.seed)
    }

    /// Fractal Brownian motion, amplitude-normalized to [-1, 1].
    pub fn fbm(&self, x: f32, y: f32) -> f32 {
        let octaves = self.octaves.max(1);
        let (mut amp, mut freq, mut sum, mut norm) = (1.0f32, self.frequency, 0.0f32, 0.0f32);
        for i in 0..octaves {
            sum += amp * self.base(x * freq, y * freq, self.seed.wrapping_add(i * 101));
            norm += amp;
            amp *= self.gain;
            freq *= self.lacunarity;
        }
        (sum / norm).clamp(-1.0, 1.0)
    }

    /// Ridged fractal: sharp crests where the base noise crosses zero.
    /// Range [0, 1].
    pub fn ridged(&self, x: f32, y: f32) -> f32 {
        let octaves = self.octaves.max(1);
        let (mut amp, mut freq, mut sum, mut norm) = (1.0f32, self.frequency, 0.0f32, 0.0f32);
        for i in 0..octaves {
            let n = 1.0
                - self
                    .base(x * freq, y * freq, self.seed.wrapping_add(i * 101))
                    .abs();
            sum += amp * n * n;
            norm += amp;
            amp *= self.gain;
            freq *= self.lacunarity;
        }
        (sum / norm).clamp(0.0, 1.0)
    }

    /// Domain-warped fBm: offset the sample point by two fBm fields.
    /// Range [-1, 1]. `strength` is in input coordinate units.
    pub fn warped_fbm(&self, x: f32, y: f32, strength: f32) -> f32 {
        let wx = self.fbm(x + 5.2, y + 1.3);
        let wy = self.fbm(x - 1.7, y + 8.3);
        self.fbm(x + strength * wx, y + strength * wy)
    }

    /// Convenience remap to [0, 1] with an optional contrast curve.
    pub fn fbm01(&self, x: f32, y: f32) -> f32 {
        smoothstep(-1.0, 1.0, self.fbm(x, y))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn grid(n: &Noise, f: impl Fn(&Noise, f32, f32) -> f32) -> Vec<f32> {
        let mut out = Vec::new();
        for iy in 0..64 {
            for ix in 0..64 {
                out.push(f(n, ix as f32 * 0.11, iy as f32 * 0.11));
            }
        }
        out
    }

    #[test]
    fn ranges_hold_for_every_kind() {
        for kind in [NoiseKind::Value, NoiseKind::Gradient, NoiseKind::Cellular] {
            let n = Noise {
                kind,
                ..Noise::default()
            };
            for v in grid(&n, |n, x, y| n.fbm(x, y)) {
                assert!((-1.0..=1.0).contains(&v), "{kind:?} fbm {v}");
            }
            for v in grid(&n, |n, x, y| n.ridged(x, y)) {
                assert!((0.0..=1.0).contains(&v), "{kind:?} ridged {v}");
            }
            for v in grid(&n, |n, x, y| n.warped_fbm(x, y, 0.8)) {
                assert!((-1.0..=1.0).contains(&v), "{kind:?} warped {v}");
            }
        }
    }

    #[test]
    fn deterministic_and_seed_sensitive() {
        let a = Noise::default();
        let b = Noise {
            seed: 999,
            ..Noise::default()
        };
        assert_eq!(a.fbm(1.25, -3.5), a.fbm(1.25, -3.5));
        let va = grid(&a, |n, x, y| n.fbm(x, y));
        let vb = grid(&b, |n, x, y| n.fbm(x, y));
        let differing = va.iter().zip(&vb).filter(|(x, y)| x != y).count();
        assert!(
            differing > va.len() * 9 / 10,
            "seeds barely differ: {differing}"
        );
    }

    #[test]
    fn continuous_no_lattice_seams() {
        let n = Noise::default();
        // Walk across several lattice boundaries; steps stay small.
        let mut prev = n.fbm(0.0, 0.37);
        for i in 1..2000 {
            let v = n.fbm(i as f32 * 0.005, 0.37);
            assert!((v - prev).abs() < 0.05, "jump at {i}: {prev} -> {v}");
            prev = v;
        }
    }

    #[test]
    fn cellular_f2_never_below_f1() {
        for iy in 0..32 {
            for ix in 0..32 {
                let (f1, f2) = cellular_2d(ix as f32 * 0.31, iy as f32 * 0.31, 7);
                assert!(f1 <= f2 && f1 >= 0.0);
            }
        }
    }

    #[test]
    fn fbm_has_variance_not_a_constant() {
        let n = Noise::default();
        let vs = grid(&n, |n, x, y| n.fbm(x, y));
        let mean = vs.iter().sum::<f32>() / vs.len() as f32;
        let var = vs.iter().map(|v| (v - mean) * (v - mean)).sum::<f32>() / vs.len() as f32;
        assert!(var > 0.01, "variance {var}");
        assert!(mean.abs() < 0.2, "mean {mean}");
    }
}
