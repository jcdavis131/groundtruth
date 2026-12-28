//! Rigid-body step kernel, in the spirit of Jolt: fixed-timestep
//! semi-implicit integration, sphere bodies, a spatial-hash broadphase,
//! sequential impulse contacts with restitution and Coulomb-style
//! friction, a ground plane, and sleep. Clean-room and deliberately
//! small: spheres and one plane, no joints, no continuous collision,
//! no rotation dynamics. The shape of the step (integrate, broadphase,
//! solve, sleep) is the lesson; the solver depth is the honest partial.

use crate::math::Vec3;
use std::collections::HashMap;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BodyKind {
    Dynamic,
    Static,
}

#[derive(Clone, Copy, Debug)]
pub struct Body {
    pub position: Vec3,
    pub velocity: Vec3,
    pub radius: f32,
    /// Inverse mass; 0 for static bodies.
    pub inv_mass: f32,
    pub restitution: f32,
    pub friction: f32,
    pub kind: BodyKind,
    pub asleep: bool,
    sleep_timer: f32,
}

impl Body {
    pub fn dynamic(position: Vec3, radius: f32, mass: f32) -> Self {
        Self {
            position,
            velocity: Vec3::ZERO,
            radius,
            inv_mass: if mass > 0.0 { 1.0 / mass } else { 0.0 },
            restitution: 0.2,
            friction: 0.5,
            kind: BodyKind::Dynamic,
            asleep: false,
            sleep_timer: 0.0,
        }
    }
    pub fn static_sphere(position: Vec3, radius: f32) -> Self {
        Self {
            inv_mass: 0.0,
            kind: BodyKind::Static,
            ..Self::dynamic(position, radius, 1.0)
        }
    }
    pub fn mass(&self) -> f32 {
        if self.inv_mass > 0.0 {
            1.0 / self.inv_mass
        } else {
            f32::INFINITY
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct StepStats {
    pub broadphase_pairs: usize,
    pub contacts: usize,
    pub awake: usize,
}

pub struct World {
    pub bodies: Vec<Body>,
    pub gravity: Vec3,
    /// Ground plane y = ground_y; bodies rest on it. None disables.
    pub ground_y: Option<f32>,
    pub fixed_dt: f32,
    accumulator: f32,
    /// Speed below which a body may sleep, after `sleep_delay` seconds.
    pub sleep_speed: f32,
    pub sleep_delay: f32,
    pub solver_iterations: u32,
}

impl Default for World {
    fn default() -> Self {
        Self::new()
    }
}

impl World {
    pub fn new() -> Self {
        Self {
            bodies: Vec::new(),
            gravity: Vec3::new(0.0, -9.81, 0.0),
            ground_y: Some(0.0),
            fixed_dt: 1.0 / 60.0,
            accumulator: 0.0,
            sleep_speed: 0.08,
            sleep_delay: 0.5,
            solver_iterations: 4,
        }
    }

    pub fn add(&mut self, body: Body) -> usize {
        self.bodies.push(body);
        self.bodies.len() - 1
    }

    pub fn wake(&mut self, index: usize) {
        if let Some(b) = self.bodies.get_mut(index) {
            b.asleep = false;
            b.sleep_timer = 0.0;
        }
    }

    /// Advance by a variable frame time in fixed steps. Leftover time
    /// carries over; a huge frame is clamped to 0.25 s of simulation so
    /// a hitch cannot spiral. Returns the number of fixed steps run.
    pub fn advance(&mut self, frame_dt: f32) -> usize {
        self.accumulator += frame_dt.clamp(0.0, 0.25);
        let mut steps = 0;
        while self.accumulator >= self.fixed_dt {
            self.step(self.fixed_dt);
            self.accumulator -= self.fixed_dt;
            steps += 1;
        }
        steps
    }

    /// One fixed step. Returns diagnostics for tests and tuning.
    pub fn step(&mut self, dt: f32) -> StepStats {
        // Integrate forces (semi-implicit Euler: velocity, then position).
        for b in &mut self.bodies {
            if b.kind == BodyKind::Dynamic && !b.asleep {
                b.velocity = b.velocity + self.gravity * dt;
                b.position = b.position + b.velocity * dt;
            }
        }
        let pairs = self.broadphase_pairs();
        let mut contacts = 0usize;
        for _ in 0..self.solver_iterations.max(1) {
            contacts = 0;
            for &(i, j) in &pairs {
                if self.solve_pair(i, j) {
                    contacts += 1;
                }
            }
            if let Some(gy) = self.ground_y {
                for i in 0..self.bodies.len() {
                    if self.solve_ground(i, gy) {
                        contacts += 1;
                    }
                }
            }
        }
        // Positional correction once, after velocity iterations, so
        // resting bodies do not sink or jitter.
        for &(i, j) in &pairs {
            self.correct_pair(i, j);
        }
        if let Some(gy) = self.ground_y {
            for b in &mut self.bodies {
                if b.kind == BodyKind::Dynamic && b.position.y - b.radius < gy {
                    b.position.y = gy + b.radius;
                }
            }
        }
        // Sleep bookkeeping.
        let mut awake = 0;
        for b in &mut self.bodies {
            if b.kind != BodyKind::Dynamic {
                continue;
            }
            if b.asleep {
                continue;
            }
            awake += 1;
            if b.velocity.length() < self.sleep_speed {
                b.sleep_timer += dt;
                if b.sleep_timer >= self.sleep_delay {
                    b.asleep = true;
                    b.velocity = Vec3::ZERO;
                }
            } else {
                b.sleep_timer = 0.0;
            }
        }
        StepStats {
            broadphase_pairs: pairs.len(),
            contacts,
            awake,
        }
    }

    /// Spatial-hash broadphase: cell size = largest diameter, each body
    /// checked against its cell and neighbours. Pairs are sorted and
    /// deduplicated so solving order is deterministic.
    pub fn broadphase_pairs(&self) -> Vec<(usize, usize)> {
        let max_r = self.bodies.iter().map(|b| b.radius).fold(0.0f32, f32::max);
        if max_r <= 0.0 {
            return Vec::new();
        }
        let cell = (max_r * 2.0).max(1e-4);
        let key = |p: Vec3| {
            (
                (p.x / cell).floor() as i32,
                (p.y / cell).floor() as i32,
                (p.z / cell).floor() as i32,
            )
        };
        let mut grid: HashMap<(i32, i32, i32), Vec<usize>> = HashMap::new();
        for (i, b) in self.bodies.iter().enumerate() {
            grid.entry(key(b.position)).or_default().push(i);
        }
        let mut pairs = Vec::new();
        for (i, b) in self.bodies.iter().enumerate() {
            let (cx, cy, cz) = key(b.position);
            for dz in -1..=1 {
                for dy in -1..=1 {
                    for dx in -1..=1 {
                        if let Some(bucket) = grid.get(&(cx + dx, cy + dy, cz + dz)) {
                            for &j in bucket {
                                if j <= i {
                                    continue;
                                }
                                let o = &self.bodies[j];
                                if b.inv_mass == 0.0 && o.inv_mass == 0.0 {
                                    continue;
                                }
                                let rr = b.radius + o.radius;
                                if (b.position - o.position).length_sq() < rr * rr {
                                    pairs.push((i, j));
                                }
                            }
                        }
                    }
                }
            }
        }
        pairs.sort_unstable();
        pairs.dedup();
        pairs
    }

    fn solve_pair(&mut self, i: usize, j: usize) -> bool {
        let (a, b) = (self.bodies[i], self.bodies[j]);
        let delta = b.position - a.position;
        let dist = delta.length();
        let rr = a.radius + b.radius;
        if dist >= rr || dist < 1e-9 {
            return false;
        }
        let normal = delta * (1.0 / dist);
        let rel_vel = b.velocity - a.velocity;
        let vn = rel_vel.dot(normal);
        if vn >= 0.0 {
            return true; // touching but separating; still a contact
        }
        let restitution = a.restitution.min(b.restitution);
        let inv_sum = a.inv_mass + b.inv_mass;
        if inv_sum <= 0.0 {
            return false;
        }
        let impulse = -(1.0 + restitution) * vn / inv_sum;
        self.bodies[i].velocity = a.velocity - normal * (impulse * a.inv_mass);
        self.bodies[j].velocity = b.velocity + normal * (impulse * b.inv_mass);
        // Friction: damp tangential relative velocity, capped by the
        // normal impulse times the friction coefficient.
        let (a2, b2) = (self.bodies[i], self.bodies[j]);
        let rel2 = b2.velocity - a2.velocity;
        let tangent = rel2 - normal * rel2.dot(normal);
        let t_len = tangent.length();
        if t_len > 1e-9 {
            let mu = (a.friction * b.friction).sqrt();
            let jt = (t_len / inv_sum).min(mu * impulse.abs());
            let tdir = tangent * (1.0 / t_len);
            self.bodies[i].velocity = a2.velocity + tdir * (jt * a2.inv_mass);
            self.bodies[j].velocity = b2.velocity - tdir * (jt * b2.inv_mass);
        }
        self.wake(i);
        self.wake(j);
        true
    }

    fn correct_pair(&mut self, i: usize, j: usize) {
        let (a, b) = (self.bodies[i], self.bodies[j]);
        let delta = b.position - a.position;
        let dist = delta.length();
        let penetration = a.radius + b.radius - dist;
        if penetration <= 0.0 || dist < 1e-9 {
            return;
        }
        let inv_sum = a.inv_mass + b.inv_mass;
        if inv_sum <= 0.0 {
            return;
        }
        let normal = delta * (1.0 / dist);
        // 80% correction per step: full correction overshoots in stacks.
        let corr = normal * (penetration * 0.8 / inv_sum);
        self.bodies[i].position = a.position - corr * a.inv_mass;
        self.bodies[j].position = b.position + corr * b.inv_mass;
    }

    fn solve_ground(&mut self, i: usize, ground_y: f32) -> bool {
        let b = self.bodies[i];
        if b.kind != BodyKind::Dynamic || b.position.y - b.radius >= ground_y {
            return false;
        }
        if b.velocity.y < 0.0 {
            // Restitution only above a bounce threshold; below it the
            // body settles instead of micro-bouncing forever.
            let bounce = if b.velocity.y < -1.0 {
                -b.velocity.y * b.restitution
            } else {
                0.0
            };
            self.bodies[i].velocity.y = bounce;
        }
        // Ground friction on the horizontal components.
        let keep = (1.0 - b.friction * 0.5).clamp(0.0, 1.0);
        self.bodies[i].velocity.x *= keep;
        self.bodies[i].velocity.z *= keep;
        true
    }

    pub fn total_momentum(&self) -> Vec3 {
        self.bodies
            .iter()
            .filter(|b| b.inv_mass > 0.0)
            .fold(Vec3::ZERO, |acc, b| acc + b.velocity * b.mass())
    }
    pub fn kinetic_energy(&self) -> f32 {
        self.bodies
            .iter()
            .filter(|b| b.inv_mass > 0.0)
            .map(|b| 0.5 * b.mass() * b.velocity.length_sq())
            .sum()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn falls_and_rests_on_ground_then_sleeps() {
        let mut w = World::new();
        let i = w.add(Body::dynamic(Vec3::new(0.0, 3.0, 0.0), 0.5, 1.0));
        for _ in 0..600 {
            w.step(1.0 / 60.0);
        }
        let b = w.bodies[i];
        assert!((b.position.y - 0.5).abs() < 1e-3, "y={}", b.position.y);
        assert!(b.asleep, "body should sleep at rest");
        assert_eq!(b.velocity, Vec3::ZERO);
    }

    #[test]
    fn elastic_head_on_conserves_momentum() {
        let mut w = World::new();
        w.gravity = Vec3::ZERO;
        w.ground_y = None;
        let mut a = Body::dynamic(Vec3::new(-1.0, 0.0, 0.0), 0.5, 1.0);
        a.velocity = Vec3::new(2.0, 0.0, 0.0);
        a.restitution = 1.0;
        a.friction = 0.0;
        let mut b = Body::dynamic(Vec3::new(1.0, 0.0, 0.0), 0.5, 1.0);
        b.velocity = Vec3::new(-2.0, 0.0, 0.0);
        b.restitution = 1.0;
        b.friction = 0.0;
        w.add(a);
        w.add(b);
        let p0 = w.total_momentum();
        let e0 = w.kinetic_energy();
        for _ in 0..120 {
            w.step(1.0 / 60.0);
        }
        let p1 = w.total_momentum();
        assert!((p1 - p0).length() < 1e-3, "momentum {p0:?} -> {p1:?}");
        assert!((w.kinetic_energy() - e0).abs() < 0.05, "energy drift");
        // Equal masses, elastic, head-on: velocities swap.
        assert!(w.bodies[0].velocity.x < -1.9);
        assert!(w.bodies[1].velocity.x > 1.9);
    }

    #[test]
    fn broadphase_finds_only_overlapping_pairs() {
        let mut w = World::new();
        w.add(Body::dynamic(Vec3::ZERO, 1.0, 1.0));
        w.add(Body::dynamic(Vec3::new(1.5, 0.0, 0.0), 1.0, 1.0));
        w.add(Body::dynamic(Vec3::new(50.0, 0.0, 0.0), 1.0, 1.0));
        assert_eq!(w.broadphase_pairs(), vec![(0, 1)]);
    }

    #[test]
    fn advance_runs_fixed_steps_and_clamps_hitches() {
        let mut w = World::new();
        w.add(Body::dynamic(Vec3::new(0.0, 10.0, 0.0), 0.5, 1.0));
        assert_eq!(w.advance(1.0 / 30.0), 2);
        assert_eq!(w.advance(0.0), 0);
        // A 10 s hitch simulates at most 0.25 s = 15 steps.
        assert!(w.advance(10.0) <= 15);
    }

    #[test]
    fn stack_of_three_settles_without_exploding() {
        let mut w = World::new();
        for k in 0..3 {
            w.add(Body::dynamic(
                Vec3::new(0.0, 0.5 + k as f32 * 1.01, 0.0),
                0.5,
                1.0,
            ));
        }
        for _ in 0..900 {
            w.step(1.0 / 60.0);
        }
        for (k, b) in w.bodies.iter().enumerate() {
            assert!(b.position.is_finite());
            let expected = 0.5 + k as f32;
            assert!(
                (b.position.y - expected).abs() < 0.08,
                "body {k} y={} expected ~{expected}",
                b.position.y
            );
        }
    }
}
