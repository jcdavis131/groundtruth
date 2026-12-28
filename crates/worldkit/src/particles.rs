//! Particle emitter kernel, in the spirit of Effekseer: a fixed-capacity
//! structure-of-arrays pool (no allocation after construction), rate and
//! burst emission, cone/direction spawn shapes, gravity + drag, and
//! size/colour-over-life curves. Deterministic for a given seed.
//! Clean-room: no rendering, no trails, no GPU buffers here — the pool
//! exposes plain slices a renderer can upload.

use crate::math::{Rng, Vec3};

/// Piecewise-linear curve over normalized life t in [0, 1].
#[derive(Clone, Debug)]
pub struct Curve {
    /// (t, value) stops, sorted by t.
    pub stops: Vec<(f32, f32)>,
}

impl Curve {
    pub fn constant(v: f32) -> Self {
        Self {
            stops: vec![(0.0, v), (1.0, v)],
        }
    }
    pub fn new(mut stops: Vec<(f32, f32)>) -> Self {
        stops.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
        if stops.is_empty() {
            stops = vec![(0.0, 0.0), (1.0, 0.0)];
        }
        Self { stops }
    }
    pub fn sample(&self, t: f32) -> f32 {
        let t = t.clamp(0.0, 1.0);
        if t <= self.stops[0].0 {
            return self.stops[0].1;
        }
        for w in self.stops.windows(2) {
            let (t0, v0) = w[0];
            let (t1, v1) = w[1];
            if t <= t1 {
                if (t1 - t0).abs() < 1e-9 {
                    return v1;
                }
                return v0 + (v1 - v0) * ((t - t0) / (t1 - t0));
            }
        }
        self.stops[self.stops.len() - 1].1
    }
}

#[derive(Clone, Copy, Debug)]
pub struct EmitterConfig {
    pub position: Vec3,
    pub direction: Vec3,
    /// Cone half-angle in radians; 0 = a straight jet.
    pub spread: f32,
    pub speed: (f32, f32),
    pub lifetime: (f32, f32),
    /// Particles per second for continuous emission.
    pub rate: f32,
    pub gravity: Vec3,
    /// Velocity multiplier per second, 1 = no drag.
    pub drag: f32,
}

impl Default for EmitterConfig {
    fn default() -> Self {
        Self {
            position: Vec3::ZERO,
            direction: Vec3::UP,
            spread: 0.4,
            speed: (2.0, 4.0),
            lifetime: (0.8, 1.6),
            rate: 60.0,
            gravity: Vec3::new(0.0, -2.0, 0.0),
            drag: 0.98,
        }
    }
}

/// SoA pool. `alive` particles occupy the first `alive` slots; death is
/// swap-remove, so iteration order is not spawn order (documented, and
/// fine for additive sprites).
pub struct ParticlePool {
    capacity: usize,
    alive: usize,
    pub positions: Vec<Vec3>,
    pub velocities: Vec<Vec3>,
    age: Vec<f32>,
    life: Vec<f32>,
    seed: Vec<f32>,
    emit_accumulator: f32,
    rng: Rng,
    pub size_curve: Curve,
    pub alpha_curve: Curve,
    /// Total spawned since construction (diagnostics / tests).
    pub total_spawned: u64,
    /// Spawns refused because the pool was full. Never silent.
    pub dropped: u64,
}

impl ParticlePool {
    pub fn new(capacity: usize, seed: u64) -> Self {
        Self {
            capacity,
            alive: 0,
            positions: vec![Vec3::ZERO; capacity],
            velocities: vec![Vec3::ZERO; capacity],
            age: vec![0.0; capacity],
            life: vec![1.0; capacity],
            seed: vec![0.0; capacity],
            emit_accumulator: 0.0,
            rng: Rng::new(seed),
            size_curve: Curve::new(vec![(0.0, 0.1), (0.3, 0.35), (1.0, 0.6)]),
            alpha_curve: Curve::new(vec![(0.0, 0.0), (0.15, 1.0), (0.7, 0.6), (1.0, 0.0)]),
            total_spawned: 0,
            dropped: 0,
        }
    }

    pub fn alive(&self) -> usize {
        self.alive
    }
    pub fn capacity(&self) -> usize {
        self.capacity
    }
    /// Normalized life of slot i in [0, 1]; None when out of range.
    pub fn life_t(&self, i: usize) -> Option<f32> {
        if i < self.alive {
            Some((self.age[i] / self.life[i]).clamp(0.0, 1.0))
        } else {
            None
        }
    }
    pub fn size_at(&self, i: usize) -> Option<f32> {
        self.life_t(i).map(|t| self.size_curve.sample(t))
    }
    pub fn alpha_at(&self, i: usize) -> Option<f32> {
        self.life_t(i).map(|t| self.alpha_curve.sample(t))
    }
    pub fn seed_at(&self, i: usize) -> Option<f32> {
        if i < self.alive {
            Some(self.seed[i])
        } else {
            None
        }
    }

    fn spawn_one(&mut self, cfg: &EmitterConfig) -> bool {
        if self.alive >= self.capacity {
            self.dropped += 1;
            return false;
        }
        let i = self.alive;
        self.alive += 1;
        // Random direction inside the cone around cfg.direction.
        let dir = cfg.direction.normalized();
        let helper = if dir.y.abs() < 0.9 {
            Vec3::UP
        } else {
            Vec3::new(1.0, 0.0, 0.0)
        };
        let tangent = dir.cross(helper).normalized();
        let bitangent = dir.cross(tangent);
        let angle = self.rng.range(0.0, std::f32::consts::TAU);
        let radius = cfg.spread.tan() * self.rng.next_f32().sqrt();
        let offset = tangent * (radius * angle.cos()) + bitangent * (radius * angle.sin());
        let velocity_dir = (dir + offset).normalized();
        let speed = self.rng.range(cfg.speed.0, cfg.speed.1);
        self.positions[i] = cfg.position;
        self.velocities[i] = velocity_dir * speed;
        self.age[i] = 0.0;
        self.life[i] = self.rng.range(cfg.lifetime.0, cfg.lifetime.1).max(1e-4);
        self.seed[i] = self.rng.next_f32();
        self.total_spawned += 1;
        true
    }

    /// Burst emission: spawn up to `count` now; returns how many spawned.
    pub fn burst(&mut self, cfg: &EmitterConfig, count: usize) -> usize {
        let mut spawned = 0;
        for _ in 0..count {
            if self.spawn_one(cfg) {
                spawned += 1;
            }
        }
        spawned
    }

    /// Advance: continuous emission by rate, then integrate and reap.
    pub fn update(&mut self, cfg: &EmitterConfig, dt: f32) {
        if dt <= 0.0 {
            return;
        }
        self.emit_accumulator += cfg.rate * dt;
        let to_spawn = self.emit_accumulator.floor() as usize;
        self.emit_accumulator -= to_spawn as f32;
        for _ in 0..to_spawn {
            self.spawn_one(cfg);
        }
        let drag_factor = cfg.drag.powf(dt);
        let mut i = 0;
        while i < self.alive {
            self.age[i] += dt;
            if self.age[i] >= self.life[i] {
                // Swap-remove with the last alive particle.
                let last = self.alive - 1;
                self.positions.swap(i, last);
                self.velocities.swap(i, last);
                self.age.swap(i, last);
                self.life.swap(i, last);
                self.seed.swap(i, last);
                self.alive -= 1;
                continue;
            }
            self.velocities[i] = (self.velocities[i] + cfg.gravity * dt) * drag_factor;
            self.positions[i] = self.positions[i] + self.velocities[i] * dt;
            i += 1;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn curve_interpolates_and_clamps() {
        let c = Curve::new(vec![(0.0, 0.0), (0.5, 1.0), (1.0, 0.0)]);
        assert_eq!(c.sample(0.0), 0.0);
        assert!((c.sample(0.25) - 0.5).abs() < 1e-6);
        assert_eq!(c.sample(2.0), 0.0);
        assert_eq!(Curve::constant(3.0).sample(0.7), 3.0);
    }

    #[test]
    fn rate_emission_and_death_reach_steady_state() {
        let cfg = EmitterConfig {
            rate: 100.0,
            lifetime: (1.0, 1.0),
            ..EmitterConfig::default()
        };
        let mut pool = ParticlePool::new(1000, 5);
        for _ in 0..180 {
            pool.update(&cfg, 1.0 / 60.0);
        }
        // ~100 alive at steady state (rate x lifetime), not growing.
        assert!((90..=110).contains(&pool.alive()), "alive {}", pool.alive());
        assert_eq!(pool.dropped, 0);
    }

    #[test]
    fn full_pool_counts_dropped_never_overflows() {
        let cfg = EmitterConfig::default();
        let mut pool = ParticlePool::new(10, 5);
        assert_eq!(pool.burst(&cfg, 25), 10);
        assert_eq!(pool.alive(), 10);
        assert_eq!(pool.dropped, 15);
    }

    #[test]
    fn deterministic_for_a_seed() {
        let cfg = EmitterConfig::default();
        let run = || {
            let mut pool = ParticlePool::new(500, 99);
            for _ in 0..60 {
                pool.update(&cfg, 1.0 / 60.0);
            }
            pool.positions[..pool.alive()].to_vec()
        };
        assert_eq!(run(), run());
    }

    #[test]
    fn cone_spread_bounds_direction() {
        let cfg = EmitterConfig {
            direction: Vec3::UP,
            spread: 0.2,
            speed: (3.0, 3.0),
            ..EmitterConfig::default()
        };
        let mut pool = ParticlePool::new(200, 3);
        pool.burst(&cfg, 200);
        for v in &pool.velocities[..pool.alive()] {
            let cos = v.normalized().dot(Vec3::UP);
            assert!(cos >= 0.2f32.cos() - 1e-4, "cos {cos}");
            assert!((v.length() - 3.0).abs() < 1e-4);
        }
    }

    #[test]
    fn alpha_fades_in_and_out() {
        let cfg = EmitterConfig {
            lifetime: (2.0, 2.0),
            rate: 0.0,
            ..EmitterConfig::default()
        };
        let mut pool = ParticlePool::new(10, 1);
        pool.burst(&cfg, 1);
        assert_eq!(pool.alpha_at(0), Some(0.0));
        pool.update(&cfg, 0.3); // t = 0.15, curve peak
        assert!((pool.alpha_at(0).unwrap() - 1.0).abs() < 1e-4);
    }
}
