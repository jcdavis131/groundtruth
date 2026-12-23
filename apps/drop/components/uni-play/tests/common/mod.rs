#![allow(dead_code)]
use uni_play::*;

/// A building: middle, half sizes, turn, roof height.
pub struct Block {
    pub at: [f32; 2],
    pub half: [f32; 2],
    pub turn: f32,
    pub top: f32,
}

impl Block {
    fn local(&self, x: f32, y: f32) -> [f32; 2] {
        let (s, c) = self.turn.sin_cos();
        let (dx, dy) = (x - self.at[0], y - self.at[1]);
        [dx * c + dy * s, -dx * s + dy * c]
    }
    fn turned(&self, d: [f32; 2]) -> [f32; 2] {
        let (s, c) = self.turn.sin_cos();
        [d[0] * c - d[1] * s, d[0] * s + d[1] * c]
    }
    /// Metres inside the outline, negative outside.
    pub fn depth(&self, x: f32, y: f32) -> f32 {
        let l = self.local(x, y);
        let (a, b) = (self.half[0] - l[0].abs(), self.half[1] - l[1].abs());
        if a < 0.0 && b < 0.0 { -a.hypot(b) } else { a.min(b) }
    }
    fn way_out(&self, x: f32, y: f32, r: f32) -> Option<([f32; 2], f32)> {
        let l = self.local(x, y);
        let near = [l[0].clamp(-self.half[0], self.half[0]), l[1].clamp(-self.half[1], self.half[1])];
        let d = [l[0] - near[0], l[1] - near[1]];
        let far = d[0].hypot(d[1]);
        if far >= r {
            return None;
        }
        let (n, deep) = if far > 1e-6 {
            ([d[0] / far, d[1] / far], r - far)
        } else {
            let (a, b) = (self.half[0] - l[0].abs(), self.half[1] - l[1].abs());
            if a < b { ([l[0].signum(), 0.0], a + r) } else { ([0.0, l[1].signum()], b + r) }
        };
        Some((self.turned([n[0] * deep, n[1] * deep]), deep))
    }
}

pub struct Town {
    pub blocks: Vec<Block>,
    pub land: fn(f32, f32) -> Option<f32>,
}

pub fn flat(_: f32, _: f32) -> Option<f32> {
    Some(0.0)
}

impl World for Town {
    fn ground(&self, x: f32, y: f32) -> Option<f32> {
        (self.land)(x, y)
    }
    fn push_out(&self, x: f32, y: f32, z: f32, radius: f32) -> [f32; 2] {
        let mut p = [x, y];
        for _ in 0..12 {
            let worst = self.blocks.iter().filter(|b| b.top > z + 0.5).filter_map(|b| b.way_out(p[0], p[1], radius)).max_by(|a, b| a.1.total_cmp(&b.1));
            let Some((d, deep)) = worst else { break };
            if deep < 1e-5 {
                break;
            }
            let k = 1.0 + 1e-4 / deep;
            p = [p[0] + d[0] * k, p[1] + d[1] * k];
        }
        p
    }
    fn ray(&self, from: [f32; 3], to: [f32; 3]) -> f32 {
        let at = |t: f32| [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t, from[2] + (to[2] - from[2]) * t];
        let mut best = 1.0f32;
        for b in &self.blocks {
            let (a, c) = (b.local(from[0], from[1]), b.local(to[0], to[1]));
            let (mut lo, mut hi) = (0.0f32, 1.0f32);
            for i in 0..2 {
                let d = c[i] - a[i];
                if d.abs() < 1e-9 {
                    if a[i].abs() > b.half[i] {
                        hi = -1.0
                    }
                    continue;
                }
                let (p, q) = ((-b.half[i] - a[i]) / d, (b.half[i] - a[i]) / d);
                lo = lo.max(p.min(q));
                hi = hi.min(p.max(q));
            }
            if lo < hi && at(lo)[2].min(at(hi)[2]) < b.top {
                best = best.min(lo)
            }
        }
        for n in 1..=24 {
            let t = n as f32 / 24.0;
            let p = at(t);
            if t < best && self.ground(p[0], p[1]).is_some_and(|g| p[2] < g) {
                best = (n - 1) as f32 / 24.0
            }
        }
        best
    }
}

pub fn open() -> Town {
    Town { blocks: vec![], land: flat }
}

/// Streets 12 m wide between blocks of turned and square buildings, with some alleys narrower than a car.
pub fn town() -> Town {
    let mut blocks = vec![];
    for i in -8..8 {
        for j in -8..8 {
            let n = (i * 7 + j * 13_i32).rem_euclid(5) as f32;
            let at = [i as f32 * 40.0 + 20.0, j as f32 * 40.0 + 20.0];
            if n == 4.0 {
                blocks.push(Block { at: [at[0] - 7.9, at[1]], half: [6.0, 14.0], turn: 0.0, top: 9.0 });
                blocks.push(Block { at: [at[0] + 6.9, at[1]], half: [7.0, 14.0], turn: 0.0, top: 20.0 });
            } else {
                blocks.push(Block { at, half: [14.0 - n, 11.0 + n * 0.5], turn: n * 0.21, top: 6.0 + n * 9.0 });
            }
        }
    }
    Town { blocks, land: flat }
}

pub fn hill(_: f32, y: f32) -> Option<f32> {
    Some(y * 0.15)
}
pub fn kerb(x: f32, _: f32) -> Option<f32> {
    Some(if x > 0.0 { 0.14 } else { 0.0 })
}

pub fn car(pos: [f32; 3], heading: f32, speed: f32, kind: u8) -> Car {
    Car { pos, heading, pitch: 0.0, roll: 0.0, speed, steer: 0.0, wheel: 0.0, paint: 7, kind }
}
pub fn driver(pos: [f32; 3], heading: f32, speed: f32, kind: u8) -> Player {
    let mut p = Player::new([pos[0] - 2.0, pos[1], pos[2]], heading);
    p.enter(car(pos, heading, speed, kind));
    p
}
/// Seconds at 60 frames each.
pub fn run(p: &mut Player, w: &Town, i: &Input, secs: f32) {
    for _ in 0..(secs * 60.0).round() as i32 {
        p.step(w, i, 1.0 / 60.0)
    }
}
pub fn dist(a: [f32; 3], b: [f32; 3]) -> f32 {
    ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2) + (a[2] - b[2]).powi(2)).sqrt()
}

pub struct Dice(pub u32);
impl Dice {
    pub fn roll(&mut self) -> f32 {
        self.0 = self.0.wrapping_mul(1664525).wrapping_add(1013904223);
        (self.0 >> 16) as f32 / 65536.0
    }
}
