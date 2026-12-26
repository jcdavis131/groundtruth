//! Shapes of the cars, of a person, and of the trees, signals and lamps that stand in the street, made here rather than loaded.
//!
//! Model space: x right, y forward, z up, origin on the ground under the middle, metres. `limb` is
//! (id, pivot height). Cars: 0 body, 1 front wheels, 2 rear wheels, turning about their own axle.
//! Person: 0 trunk and head, 1 left leg, 2 right leg, 3 left arm, 4 right arm, swinging about the
//! hip or shoulder. Trees are one high with a crown one in radius, to be scaled; their limb is 0, 0. Signals and lamps
//! are in metres; a signal's lamps look towards +y, and a street lamp's arm reaches that way. Every part is a closed shell wound anticlockwise seen from outside.

use crate::cars::SIZE;
use std::collections::HashMap;
use std::f32::consts::{PI, TAU};

type V = [f32; 3];

#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ModelVertex {
    pub pos: [f32; 3],
    pub normal: [i8; 4],
    /// Alpha says what it is: 255 paint, 200 glass, 150 tyre and trim, 100 head lamp, 90 tail lamp, 50 skin, 40 clothes,
    /// 30 leaves (and hair, trousers and shoes), 20 bark, 80, 81 and 82 the red, amber and green lamp of a signal.
    pub colour: [u8; 4],
    pub limb: [f32; 2],
}

/// Height of the hip and shoulder joints of the person.
pub const HIP: f32 = 0.9;
pub const SHOULDER: f32 = 1.42;

const PAINT: [u8; 4] = [255, 255, 255, 255];
const GLASS: [u8; 4] = [30, 36, 42, 200];
const TRIM: [u8; 4] = [26, 27, 29, 150];
const RUBBER: [u8; 4] = [22, 22, 23, 150];
const METAL: [u8; 4] = [168, 172, 176, 150];
const HEAD: [u8; 4] = [246, 246, 238, 100];
const TAIL: [u8; 4] = [176, 20, 18, 90];

#[derive(Default)]
struct Shape {
    tris: Vec<([V; 3], [u8; 4])>,
    /// First triangle and limb of each part, and the cosine of the sharpest edge that is shaded smooth.
    /// Shading is smooth within a part only.
    parts: Vec<(usize, [f32; 2], f32)>,
}

fn less(a: V, b: V) -> V {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn wedge(a: V, b: V) -> V {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
fn inner(a: V, b: V) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn norm(a: V) -> V {
    let l = inner(a, a).sqrt().max(1e-12);
    a.map(|v| v / l)
}

impl Shape {
    fn part(&mut self, limb: [f32; 2]) {
        self.parts.push((self.tris.len(), limb, 0.76));
    }
    fn soft_part(&mut self, crease: f32) {
        self.parts.push((self.tris.len(), [0.0; 2], crease));
    }
    fn tri(&mut self, a: V, b: V, c: V, colour: [u8; 4]) {
        self.tris.push(([a, b, c], colour));
    }
    fn quad(&mut self, a: V, b: V, c: V, d: V, colour: [u8; 4]) {
        self.tri(a, b, c, colour);
        self.tri(a, c, d, colour);
    }

    /// A thin closed plate standing `out` proud of the four corners, anticlockwise from outside.
    fn plate(&mut self, q: [V; 4], out: f32, colour: [u8; 4]) {
        self.part([0.0; 2]);
        let n = norm(wedge(less(q[1], q[0]), less(q[2], q[0])));
        let up = q.map(|p| [p[0] + n[0] * out, p[1] + n[1] * out, p[2] + n[2] * out]);
        let down = q.map(|p| [p[0] - n[0] * 0.03, p[1] - n[1] * 0.03, p[2] - n[2] * 0.03]);
        self.quad(up[0], up[1], up[2], up[3], colour);
        self.quad(down[3], down[2], down[1], down[0], colour);
        for i in 0..4 {
            let k = (i + 1) % 4;
            self.quad(down[i], down[k], up[k], up[i], colour);
        }
    }

    fn block(&mut self, lo: V, hi: V, colour: [u8; 4]) {
        self.part([0.0; 2]);
        let p = |i: usize| [if i & 1 == 0 { lo[0] } else { hi[0] }, if i & 2 == 0 { lo[1] } else { hi[1] }, if i & 4 == 0 { lo[2] } else { hi[2] }];
        for f in [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]] {
            self.quad(p(f[0]), p(f[1]), p(f[2]), p(f[3]), colour);
        }
    }

    /// Sweeps a side outline (y, z), anticlockwise seen from the right, across the width. `half` gives
    /// the half width at a point; `skin` the colour of outline segment i in column 0 (edge) to 2 (middle).
    fn hull(&mut self, line: &[[f32; 2]], bevel: f32, lamp: f32, half: impl Fn(f32, f32) -> f32, skin: impl Fn(usize, usize) -> [u8; 4]) {
        self.part([0.0; 2]);
        let n = line.len();
        let shrunk: Vec<[f32; 2]> = (0..n)
            .map(|i| {
                let (a, b, c) = (line[(i + n - 1) % n], line[i], line[(i + 1) % n]);
                let side = |p: [f32; 2], q: [f32; 2]| {
                    let d = [q[0] - p[0], q[1] - p[1]];
                    let l = d[0].hypot(d[1]).max(1e-6);
                    [-d[1] / l, d[0] / l]
                };
                let (u, w) = (side(a, b), side(b, c));
                let m = [u[0] + w[0], u[1] + w[1]];
                let k = bevel / (1.0 + u[0] * w[0] + u[1] * w[1]).max(0.5);
                [b[0] + m[0] * k, b[1] + m[1] * k]
            })
            .collect();
        let at = |layer: usize, i: usize| -> V {
            let i = i % n;
            let p = if layer == 0 || layer == 5 { shrunk[i] } else { line[i] };
            let h = half(line[i][0], line[i][1]);
            let x = match layer {
                0 | 5 => h,
                1 | 4 => h - bevel * 0.8,
                _ => h * lamp,
            };
            [if layer < 3 { -x } else { x }, p[0], p[1]]
        };
        for layer in 0..5 {
            for i in 0..n {
                self.quad(at(layer, i), at(layer, i + 1), at(layer + 1, i + 1), at(layer + 1, i), skin(i, layer.min(4 - layer)));
            }
        }
        for [a, b, c] in clip_ears(&shrunk) {
            self.tri(at(5, a), at(5, b), at(5, c), PAINT);
            self.tri(at(0, c), at(0, b), at(0, a), PAINT);
        }
    }

    fn wheel(&mut self, id: f32, x: f32, y: f32, r: f32, wide: f32) {
        const N: usize = 12;
        self.part([id, r]);
        let out = x.signum();
        let ring = |x: f32, r2: f32, i: usize| {
            let (s, c) = (i as f32 * TAU / N as f32).sin_cos();
            [x, y + r2 * c, r + r2 * s]
        };
        let (near, far) = (x + out * wide * 0.5, x - out * wide * 0.5);
        for i in 0..N {
            let mut q = |a: V, b: V, c: V, colour| if out > 0.0 { self.tri(a, b, c, colour) } else { self.tri(a, c, b, colour) };
            let (a, b, c, d) = (ring(near, r, i), ring(near, r, i + 1), ring(far, r, i + 1), ring(far, r, i));
            q(a, c, b, RUBBER);
            q(a, d, c, RUBBER);
            let (e, f) = (ring(near - out * 0.015, r * 0.66, i), ring(near - out * 0.015, r * 0.66, i + 1));
            q(a, b, f, RUBBER);
            q(a, f, e, RUBBER);
            // Alternate spokes and gaps, so that turning shows.
            q(e, f, [near - out * 0.05, y, r], if i % 2 == 0 { METAL } else { TRIM });
            q(d, [far, y, r], c, TRIM);
        }
    }

    /// Stacked rings from bottom to top: middle x, y, z, then half sizes in x and y.
    fn tube(&mut self, limb: [f32; 2], sides: usize, rings: &[[f32; 5]], skin: impl Fn(usize, f32) -> [u8; 4]) {
        self.part(limb);
        let at = |k: usize, i: usize| {
            let r = rings[k];
            let (s, c) = ((i % sides) as f32 * TAU / sides as f32 + PI / sides as f32).sin_cos();
            [r[0] + c * r[3], r[1] + s * r[4], r[2]]
        };
        let last = rings.len() - 1;
        for i in 0..sides {
            let ahead = ((i as f32 + 0.5) * TAU / sides as f32 + PI / sides as f32).sin();
            for k in 0..last {
                self.quad(at(k, i), at(k, i + 1), at(k + 1, i + 1), at(k + 1, i), skin(k, ahead));
            }
            if i > 0 && i + 1 < sides {
                self.tri(at(0, 0), at(0, i + 1), at(0, i), skin(0, 0.0));
                self.tri(at(last, 0), at(last, i), at(last, i + 1), skin(last - 1, 0.0));
            }
        }
    }

    /// Shares vertices, with normals smoothed across edges flatter than about 40 degrees.
    fn finish(self) -> (Vec<ModelVertex>, Vec<u32>) {
        let mut vertices: Vec<ModelVertex> = vec![];
        let mut indices = vec![];
        type Key = ([i32; 3], [i8; 4], [u8; 4], [u32; 2]);
        let mut seen: HashMap<Key, u32> = HashMap::new();
        let key = |p: V| p.map(|v| (v * 1e4).round() as i32);
        for (n, &(from, limb, crease)) in self.parts.iter().enumerate() {
            let tris = &self.tris[from..self.parts.get(n + 1).map_or(self.tris.len(), |p| p.0)];
            let faces: Vec<V> = tris.iter().map(|(t, _)| wedge(less(t[1], t[0]), less(t[2], t[0]))).collect();
            let mut round: HashMap<[i32; 3], Vec<usize>> = HashMap::new();
            for (i, (t, _)) in tris.iter().enumerate() {
                for p in t {
                    round.entry(key(*p)).or_default().push(i);
                }
            }
            for (i, (t, colour)) in tris.iter().enumerate() {
                let own = norm(faces[i]);
                for p in t {
                    let mut sum = [0.0; 3];
                    for &k in &round[&key(*p)] {
                        if inner(norm(faces[k]), own) > crease {
                            sum = [sum[0] + faces[k][0], sum[1] + faces[k][1], sum[2] + faces[k][2]];
                        }
                    }
                    let m = norm(sum).map(|v| (v * 127.0).round() as i8);
                    let normal = [m[0], m[1], m[2], 0];
                    let id = *seen.entry((key(*p), normal, *colour, limb.map(f32::to_bits))).or_insert_with(|| {
                        vertices.push(ModelVertex { pos: *p, normal, colour: *colour, limb });
                        vertices.len() as u32 - 1
                    });
                    indices.push(id);
                }
            }
        }
        (vertices, indices)
    }
}

/// Triangles of a simple outline, anticlockwise.
fn clip_ears(line: &[[f32; 2]]) -> Vec<[usize; 3]> {
    let turn = |a: usize, b: usize, c: usize| {
        let (a, b, c) = (line[a], line[b], line[c]);
        (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
    };
    let mut left: Vec<usize> = (0..line.len()).collect();
    let mut out = vec![];
    while left.len() > 3 {
        let n = left.len();
        // The fattest ear first keeps slivers away.
        let ear = (0..n)
            .filter_map(|i| {
                let (a, b, c) = (left[(i + n - 1) % n], left[i], left[(i + 1) % n]);
                let area = turn(a, b, c);
                let clear =
                    area > 1e-7 && !left.iter().any(|&p| p != a && p != b && p != c && turn(a, b, p) >= 0.0 && turn(b, c, p) >= 0.0 && turn(c, a, p) >= 0.0);
                let d = |p: usize, q: usize| (line[p][0] - line[q][0]).hypot(line[p][1] - line[q][1]);
                clear.then(|| (area / d(a, c).max(d(a, b)).max(d(b, c)).powi(2), i))
            })
            .max_by(|a, b| a.0.total_cmp(&b.0));
        let Some((_, i)) = ear else { break };
        out.push([left[(i + n - 1) % n], left[i], left[(i + 1) % n]]);
        left.remove(i);
    }
    if left.len() == 3 {
        out.push([left[0], left[1], left[2]]);
    }
    out
}

/// What an outline segment is made of.
#[derive(Clone, Copy, PartialEq)]
enum Of {
    Paint,
    Under,
    Front,
    Back,
    Grille,
    Glass,
    Bumper,
}

struct Outline {
    line: Vec<[f32; 2]>,
    of: Vec<Of>,
}
impl Outline {
    fn to(&mut self, y: f32, z: f32, next: Of) -> &mut Self {
        self.line.push([y, z]);
        self.of.push(next);
        self
    }
    /// Over a wheel, from behind it to in front of it, starting and ending at sill height.
    fn arch(&mut self, y: f32, r: f32, sill: f32) -> &mut Self {
        const N: usize = 8;
        let gap = r + 0.07;
        let low = ((sill - r) / gap).asin();
        for i in 0..=N {
            let a = PI - low + (2.0 * low - PI) * i as f32 / N as f32;
            self.to(y + gap * a.cos(), r + gap * a.sin(), Of::Under);
        }
        self
    }
    fn skin(&self, i: usize, column: usize) -> [u8; 4] {
        match (self.of[i], column) {
            (Of::Under, _) => TRIM,
            (Of::Front, 0 | 1) => HEAD,
            (Of::Back, 0 | 1) => TAIL,
            (Of::Front | Of::Grille, _) => TRIM,
            (Of::Bumper, 1..) => TRIM,
            (Of::Glass, 1..) => GLASS,
            _ => PAINT,
        }
    }
}

fn car(kind: usize) -> Shape {
    let [long, wide, base, r] = SIZE[kind];
    let (l, w, b) = (long * 0.5, wide * 0.5, base * 0.5);
    let mut m = Shape::default();
    let mut o = Outline { line: vec![], of: vec![] };
    let sill = if kind == 3 { 0.30 } else { 0.21 + 0.05 * f32::from(u8::from(kind != 0)) };
    o.to(-l + 0.12, sill + 0.05, Of::Under).arch(-b, r, sill).arch(b, r, sill);
    let plan = |y: f32, blunt: f32| 1.0 - blunt * (y.abs() / l).powi(6);
    let tyre = if kind == 3 { 0.30 } else { 0.21 };
    match kind {
        0 | 1 => {
            let up = if kind == 1 { 0.16 } else { 0.0 };
            o.to(l - 0.14, sill + 0.04, Of::Bumper).to(l - 0.01, 0.40 + up * 0.6, Of::Grille).to(l, 0.56 + up, Of::Front).to(l - 0.09, 0.71 + up, Of::Paint);
            o.to(l - 0.55, 0.83 + up, Of::Paint).to(l - 1.25, 0.90 + up, Of::Paint).to(0.0, 0.93 + up, Of::Paint);
            o.to(-l + if kind == 0 { 0.75 } else { 0.4 }, 0.97 + up, Of::Paint).to(-l + 0.06, 0.95 + up, Of::Back).to(-l, 0.73 + up, Of::Paint).to(
                -l + 0.02,
                0.45 + up * 0.5,
                Of::Bumper,
            );
            m.hull(&o.line, 0.07, 0.62, |y, z| w * plan(y, 0.13) * if z > 0.8 + up { 0.955 } else { 1.0 }, |i, c| o.skin(i, c));
            // The cabin: narrower towards the roof.
            let (foot, roof) = (0.88 + up, if kind == 0 { 1.45 } else { 1.70 });
            let (back, rear_top, top, front) = if kind == 0 { (-l + 0.55, -0.95, 0.32, 1.12) } else { (-l + 0.16, -l + 0.50, 0.42, 1.18) };
            let mut h = Outline { line: vec![], of: vec![] };
            h.to(back, foot, Of::Paint).to(front, foot, Of::Glass).to(top, roof - 0.04, Of::Paint).to((top + rear_top) * 0.5, roof, Of::Paint).to(
                rear_top,
                roof - 0.05,
                Of::Glass,
            );
            let lean = move |z: f32| w * 0.93 - (z - foot) * 0.33;
            m.hull(&h.line, 0.05, 0.80, |_, z| lean(z), |i, c| h.skin(i, c));
            let (z0, z1) = (foot + 0.10, roof - 0.12);
            let slope = |y0: f32, y1: f32, z: f32| lerp(y0, y1, (z - foot) / (roof - foot));
            let door = -0.35;
            for (a0, a1, b0, b1) in [
                (door + 0.05, door + 0.05, slope(front, top, z0) - 0.13, slope(front, top, z1) - 0.13),
                (slope(back, rear_top, z0) + 0.20, slope(back, rear_top, z1) + 0.16, door - 0.05, door - 0.05),
            ] {
                let x = |z: f32| lean(z) + 0.002;
                m.plate([[x(z0), a0, z0], [x(z0), b0, z0], [x(z1), b1, z1], [x(z1), a1, z1]], 0.006, GLASS);
                m.plate([[-x(z0), b0, z0], [-x(z0), a0, z0], [-x(z1), a1, z1], [-x(z1), b1, z1]], 0.006, GLASS);
            }
            for s in [-1.0f32, 1.0] {
                let x = [s * (w - 0.10), s * (w + 0.12)];
                m.block([x[0].min(x[1]), 0.80, foot + 0.06], [x[0].max(x[1]), 0.92, foot + 0.20], PAINT);
            }
        }
        2 => {
            o.to(l - 0.12, sill + 0.04, Of::Bumper).to(l, 0.45, Of::Grille).to(l - 0.02, 0.74, Of::Front).to(l - 0.12, 0.98, Of::Paint).to(
                l - 0.78,
                1.20,
                Of::Glass,
            );
            o.to(l - 1.45, 2.02, Of::Paint)
                .to(l - 1.85, 2.16, Of::Paint)
                .to(0.0, 2.20, Of::Paint)
                .to(-l + 0.12, 2.16, Of::Paint)
                .to(-l + 0.03, 1.25, Of::Back)
                .to(-l, 0.85, Of::Paint)
                .to(-l, 0.42, Of::Bumper);
            m.hull(&o.line, 0.07, 0.72, |y, z| w * plan(y.max(0.0), 0.12) * (1.0 - 0.07 * (z - 1.0).max(0.0)), |i, c| o.skin(i, c));
            let x = |z: f32, y: f32| w * plan(y.max(0.0), 0.12) * (1.0 - 0.07 * (z - 1.0).max(0.0)) + 0.004;
            let q = [(l - 2.35, 1.22), (l - 0.98, 1.22), (l - 1.52, 1.90), (l - 2.35, 1.90)];
            m.plate(q.map(|(y, z)| [x(z, y), y, z]), 0.006, GLASS);
            let k = [q[1], q[0], q[3], q[2]];
            m.plate(k.map(|(y, z)| [-x(z, y), y, z]), 0.006, GLASS);
            for s in [-1.0f32, 1.0] {
                let (a, b) = if s > 0.0 { (0.78, 0.10) } else { (-0.10, -0.78) };
                let y = |z: f32| -l + 0.03 + (z - 1.25) * 0.099 - 0.004;
                m.plate([[a, y(1.35), 1.35], [b, y(1.35), 1.35], [b, y(1.92), 1.92], [a, y(1.92), 1.92]], 0.006, GLASS);
                let x = [s * (w - 0.12), s * (w + 0.16)];
                m.block([x[0].min(x[1]), l - 1.10, 1.22], [x[0].max(x[1]), l - 0.98, 1.52], TRIM);
            }
        }
        _ => {
            o.to(l - 0.06, sill + 0.03, Of::Bumper)
                .to(l, 0.62, Of::Front)
                .to(l, 0.92, Of::Paint)
                .to(l - 0.02, 1.15, Of::Glass)
                .to(l - 0.12, 2.55, Of::Grille)
                .to(l - 0.16, 2.90, Of::Paint);
            o.to(l - 0.45, 3.02, Of::Paint).to(-l + 0.35, 3.02, Of::Paint).to(-l + 0.05, 2.85, Of::Paint).to(-l, 1.35, Of::Back).to(-l, 0.95, Of::Paint).to(
                -l,
                0.55,
                Of::Bumper,
            );
            m.hull(&o.line, 0.08, 0.74, |y, _| w * plan(y, 0.05), |i, c| o.skin(i, c));
            let x = w + 0.004;
            for i in 0..5 {
                let (y0, y1) = (-l + 0.75 + i as f32 * 2.0, -l + 0.75 + i as f32 * 2.0 + 1.88);
                m.plate([[-x, y1, 1.30], [-x, y0, 1.30], [-x, y0, 2.45], [-x, y1, 2.45]], 0.006, GLASS);
                // Doors in the second and last bay of the kerb side.
                let z = if i == 2 || i == 4 { 0.42 } else { 1.30 };
                let (y0, y1) = if i == 4 {
                    (4.0, 5.25)
                } else if i == 2 {
                    (y0 + 0.2, y1 - 0.2)
                } else {
                    (y0, y1)
                };
                m.plate([[x, y0, z], [x, y1, z], [x, y1, 2.45], [x, y0, 2.45]], 0.006, GLASS);
            }
            m.block([-0.85, -3.4, 3.0], [0.85, -0.6, 3.22], PAINT);
        }
    }
    // Fills the middle, so that nobody sees daylight through the arches.
    let x = w - tyre - 0.08;
    m.block([-x, -l + 0.35, sill + 0.06], [x, l - 0.35, 2.0 * r + 0.08], TRIM);
    for (id, y) in [(1.0, b), (2.0, -b)] {
        for s in [-1.0, 1.0] {
            m.wheel(id, s * (w - tyre * 0.5 - 0.02), y, r, tyre);
        }
    }
    m
}

fn lerp(a: f32, b: f32, t: f32) -> f32 {
    a + (b - a) * t
}

fn person() -> Shape {
    const SKIN: [u8; 4] = [196, 150, 122, 50];
    const HAIR: [u8; 4] = [52, 38, 30, 30];
    const TOP: [u8; 4] = [255, 255, 255, 40];
    const LEGS: [u8; 4] = [58, 62, 74, 30];
    const SHOE: [u8; 4] = [40, 36, 34, 30];
    let mut m = Shape::default();
    // Hem, waist, chest, shoulders, collar.
    let trunk = [
        [0.0, 0.0, 0.84, 0.165, 0.115],
        [0.0, 0.0, 0.93, 0.17, 0.12],
        [0.0, 0.005, 1.08, 0.15, 0.105],
        [0.0, 0.01, 1.28, 0.185, 0.125],
        [0.0, 0.0, 1.425, 0.19, 0.095],
        [0.0, 0.0, 1.475, 0.085, 0.07],
    ];
    m.tube([0.0; 2], 10, &trunk, |k, _| if k == 0 { LEGS } else { TOP });
    let head = [
        [0.0, 0.0, 1.44, 0.052, 0.055],
        [0.0, 0.012, 1.515, 0.056, 0.062],
        [0.0, 0.028, 1.55, 0.064, 0.082],
        [0.0, 0.018, 1.62, 0.076, 0.098],
        [0.0, 0.008, 1.69, 0.074, 0.098],
        [0.0, 0.0, 1.745, 0.045, 0.06],
    ];
    m.tube([0.0; 2], 9, &head, |k, ahead| if k >= 4 || (k >= 2 && ahead < 0.35) { HAIR } else { SKIN });
    for (id, s) in [(1.0, -1.0f32), (2.0, 1.0)] {
        let x = s * 0.088;
        let leg = [
            [x, -0.012, 0.07, 0.044, 0.05],
            [x, -0.012, 0.30, 0.056, 0.064],
            [x, 0.004, 0.49, 0.058, 0.062],
            [x, 0.0, 0.72, 0.076, 0.084],
            [x * 0.95, 0.0, 0.92, 0.080, 0.095],
        ];
        m.tube([id, HIP], 8, &leg, |_, _| LEGS);
        let shoe = [[x, 0.045, 0.0, 0.046, 0.135], [x, 0.045, 0.045, 0.048, 0.138], [x, 0.005, 0.10, 0.042, 0.07]];
        m.tube([id, HIP], 8, &shoe, |_, _| SHOE);
    }
    for (id, s) in [(3.0, -1.0f32), (4.0, 1.0)] {
        let arm = |x: f32, y: f32, z: f32, a: f32, b: f32| [s * x, y, z, a, b];
        let limb = [
            arm(0.262, 0.075, 0.74, 0.018, 0.026),
            arm(0.264, 0.062, 0.80, 0.026, 0.040),
            arm(0.262, 0.045, 0.875, 0.024, 0.030),
            arm(0.250, 0.0, 1.12, 0.040, 0.044),
            arm(0.226, 0.0, 1.34, 0.050, 0.056),
            arm(0.188, 0.0, 1.43, 0.032, 0.045),
        ];
        m.tube([id, SHOULDER], 7, &limb, |k, _| if k < 2 { SKIN } else { TOP });
    }
    m
}

const LEAF: [u8; 4] = [64, 92, 42, 30];
const NEEDLE: [u8; 4] = [42, 70, 46, 30];
const FROND: [u8; 4] = [84, 110, 50, 30];
const BARK: [u8; 4] = [92, 76, 60, 20];
const POLE: [u8; 4] = [74, 78, 80, 150];
const CASE: [u8; 4] = [26, 28, 27, 150];

/// A number from 0 to 1, always the same for the same two.
fn chance(a: usize, b: usize) -> f32 {
    let mut h = (a as u32).wrapping_mul(0x9E37_79B9) ^ (b as u32).wrapping_add(0x7F4A_7C15).wrapping_mul(0x85EB_CA6B);
    h = (h ^ h >> 15).wrapping_mul(0x2C1B_3C6D);
    h = (h ^ h >> 12).wrapping_mul(0x297A_2D39);
    ((h ^ h >> 15) & 0xFFFF) as f32 / 65535.0
}

impl Shape {
    /// A lump of foliage: a ball of 32 triangles pushed in and out. `size` is half its width and half its height.
    fn lobe(&mut self, seed: usize, at: V, size: [f32; 2], colour: [u8; 4]) {
        self.soft_part(0.2);
        let spin = chance(seed, 99) * TAU;
        let place = |d: V| -> V {
            // Told apart by direction, so that triangles that share a corner share its bump.
            let n = d.map(|v| (v * 2.0).round() as i32 + 2);
            let k = 1.0 + 0.30 * (chance(seed, (n[0] * 25 + n[1] * 5 + n[2]) as usize) - 0.55);
            let (s, c) = spin.sin_cos();
            // Flatter below than above.
            let z = if d[2] < 0.0 { d[2] * 0.8 } else { d[2] };
            [at[0] + (d[0] * c - d[1] * s) * k * size[0], at[1] + (d[0] * s + d[1] * c) * k * size[0], at[2] + z * k * size[1]]
        };
        for corner in 0..8 {
            let side = |bit: usize| if corner >> bit & 1 == 0 { 1.0 } else { -1.0 };
            let (a, b, c) = ([side(0), 0.0, 0.0], [0.0, side(1), 0.0], [0.0, 0.0, side(2)]);
            let (b, c) = if side(0) * side(1) * side(2) > 0.0 { (b, c) } else { (c, b) };
            let half = |p: V, q: V| norm([p[0] + q[0], p[1] + q[1], p[2] + q[2]]);
            let (ab, bc, ca) = (half(a, b), half(b, c), half(c, a));
            for [p, q, r] in [[a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]] {
                self.tri(place(p), place(q), place(r), colour);
            }
        }
    }

    /// Makes what grows exactly one high, and its crown exactly one in radius.
    fn unit(mut self) -> Self {
        let green = |c: &[u8; 4]| c[3] == LEAF[3];
        let (mut wide, mut high) = (0.0f32, 0.0f32);
        for p in self.tris.iter().filter(|t| green(&t.1)).flat_map(|t| t.0) {
            (wide, high) = (wide.max(p[0].hypot(p[1])), high.max(p[2]));
        }
        for p in self.tris.iter_mut().flat_map(|t| &mut t.0) {
            *p = [p[0] / wide, p[1] / wide, p[2] / high];
        }
        self
    }

    /// A round lamp looking towards +y.
    fn lens(&mut self, z: f32, y: [f32; 2], r: f32, colour: [u8; 4]) {
        const N: usize = 10;
        self.part([0.0; 2]);
        let at = |y: f32, i: usize| {
            let (s, c) = ((i % N) as f32 * TAU / N as f32).sin_cos();
            [r * c, y, z + r * s]
        };
        for i in 0..N {
            self.quad(at(y[0], i + 1), at(y[0], i), at(y[1], i), at(y[1], i + 1), CASE);
            if i > 0 && i + 1 < N {
                self.tri(at(y[1], 0), at(y[1], i + 1), at(y[1], i), colour);
                self.tri(at(y[0], 0), at(y[0], i), at(y[0], i + 1), CASE);
            }
        }
    }
}

fn broad_tree() -> Shape {
    let mut m = Shape::default();
    m.tube([0.0; 2], 5, &[[0.0, 0.0, -0.02, 0.095, 0.095], [0.02, 0.01, 0.16, 0.06, 0.06], [0.0, 0.03, 0.52, 0.045, 0.045]], |_, _| BARK);
    m.lobe(1, [0.02, 0.0, 0.62], [0.62, 0.27], LEAF);
    for (i, (away, z, r)) in [(0.50, 0.47, 0.50), (0.46, 0.60, 0.53), (0.52, 0.50, 0.46), (0.42, 0.68, 0.50)].into_iter().enumerate() {
        let (s, c) = (i as f32 * TAU / 4.0 + 0.5 * chance(i, 7)).sin_cos();
        m.lobe(i + 2, [away * c, away * s, z], [r, r * 0.40], LEAF);
    }
    m.lobe(9, [0.10, -0.08, 0.80], [0.44, 0.19], LEAF);
    m.unit()
}

fn needle_tree() -> Shape {
    const TIERS: usize = 6;
    const POINTS: usize = 14;
    let mut m = Shape::default();
    m.tube([0.0; 2], 5, &[[0.0, 0.0, -0.02, 0.10, 0.10], [0.0, 0.0, 0.30, 0.07, 0.07]], |_, _| BARK);
    for t in 0..TIERS {
        let up = t as f32 / TIERS as f32;
        let (foot, r) = (0.12 + 0.76 * up, (1.0 - up).powf(0.85) * (0.94 + 0.12 * chance(t, 3)));
        let tip = if t + 1 == TIERS { 1.0 } else { foot + 0.30 - 0.10 * up };
        let turn = chance(t, 5) * TAU;
        // Boughs hang at their ends and draw in between.
        let ring = |i: usize| {
            let i = i % POINTS;
            let (s, c) = (turn + i as f32 * TAU / POINTS as f32).sin_cos();
            let (far, z) = if i.is_multiple_of(2) { (r * (0.9 + 0.1 * chance(t * 20 + i, 1)), foot - 0.035) } else { (r * 0.66, foot + 0.015) };
            [far * c, far * s, z]
        };
        m.soft_part(0.35);
        for i in 0..POINTS {
            m.tri(ring(i), ring(i + 1), [0.0, 0.0, tip], NEEDLE);
            m.tri(ring(i + 1), ring(i), [0.0, 0.0, foot + 0.06], NEEDLE);
        }
    }
    m.unit()
}

fn palm() -> Shape {
    const FRONDS: usize = 11;
    let mut m = Shape::default();
    let trunk = [[0.0, 0.0, -0.02, 0.11, 0.11], [0.05, 0.0, 0.25, 0.075, 0.075], [0.06, 0.02, 0.58, 0.065, 0.065], [0.0, 0.0, 0.90, 0.07, 0.07]];
    m.tube([0.0; 2], 6, &trunk, |_, _| BARK);
    for i in 0..FRONDS {
        let (s, c) = (i as f32 * TAU / FRONDS as f32 * 1.0 + 0.3 * chance(i, 11)).sin_cos();
        // Every other one stands up more, the rest hang.
        let lift = if i % 2 == 0 { 0.085 } else { 0.02 };
        let long = 0.88 + 0.12 * chance(i, 12);
        // Outwards, half as wide, height of the edges: the rib runs above them.
        let at = [(0.30, 0.085, 0.905 + lift * 0.9), (0.62, 0.125, 0.90 + lift), (0.86, 0.075, 0.845 + lift * 0.6)];
        let place = |far: f32, side: f32, z: f32| [far * long * c - side * s, far * long * s + side * c, z];
        let ring = |k: usize| {
            let (far, half, z) = at[k];
            [place(far, -half, z), place(far, half, z), place(far, 0.0, z + 0.028)]
        };
        let (root, tip) = (place(0.02, 0.0, 0.88), place(1.0, 0.0, 0.775 + lift * 0.4));
        m.soft_part(0.5);
        for e in 0..3 {
            let f = (e + 1) % 3;
            m.tri(root, ring(0)[f], ring(0)[e], FROND);
            for k in 0..2 {
                m.quad(ring(k)[e], ring(k)[f], ring(k + 1)[f], ring(k + 1)[e], FROND);
            }
            m.tri(tip, ring(2)[e], ring(2)[f], FROND);
        }
    }
    m.unit()
}

fn signal() -> Shape {
    let mut m = Shape::default();
    m.tube([0.0; 2], 8, &[[0.0, 0.0, 0.0, 0.11, 0.11], [0.0, 0.0, 0.35, 0.10, 0.10], [0.0, 0.0, 0.42, 0.06, 0.06], [0.0, 0.0, 3.62, 0.055, 0.055]], |_, _| {
        POLE
    });
    m.block([-0.17, 0.09, 2.50], [0.17, 0.30, 3.55], CASE);
    m.block([-0.04, 0.03, 2.75], [0.04, 0.12, 2.83], POLE);
    m.block([-0.04, 0.03, 3.22], [0.04, 0.12, 3.30], POLE);
    for (z, colour) in [(3.36, [200, 30, 24, 80]), (3.025, [214, 146, 30, 81]), (2.69, [40, 176, 96, 82])] {
        m.lens(z, [0.27, 0.325], 0.115, colour);
        m.block([-0.14, 0.28, z + 0.118], [0.14, 0.47, z + 0.142], CASE);
    }
    m
}

fn lamp() -> Shape {
    let mut m = Shape::default();
    m.tube([0.0; 2], 8, &[[0.0, 0.0, 0.0, 0.13, 0.13], [0.0, 0.0, 0.8, 0.11, 0.11], [0.0, 0.0, 0.9, 0.075, 0.075], [0.0, 0.0, 6.9, 0.05, 0.05]], |_, _| POLE);
    // The arm rises a little on its way out.
    m.part([0.0; 2]);
    let ring = |y: f32, z: f32| [[-0.035, y, z - 0.035], [0.035, y, z - 0.035], [0.035, y, z + 0.035], [-0.035, y, z + 0.035]];
    let line = [ring(0.0, 6.70), ring(0.7, 6.95), ring(1.55, 7.02)];
    for w in line.windows(2) {
        for i in 0..4 {
            let k = (i + 1) % 4;
            m.quad(w[0][k], w[0][i], w[1][i], w[1][k], POLE);
        }
    }
    let ([a, b, c, d], [e, f, g, h]) = (line[0], line[2]);
    m.quad(a, b, c, d, POLE);
    m.quad(h, g, f, e, POLE);
    m.block([-0.15, 1.45, 6.99], [0.15, 2.05, 7.10], POLE);
    m.block([-0.12, 1.52, 6.955], [0.12, 1.99, 6.995], [250, 236, 206, 100]);
    m
}

/// Left and right changed over.
fn mirrored((mut vertices, mut triangles): (Vec<ModelVertex>, Vec<u32>)) -> (Vec<ModelVertex>, Vec<u32>) {
    for v in &mut vertices {
        (v.pos[0], v.normal[0]) = (-v.pos[0], v.normal[0].saturating_neg());
    }
    // Seen from outside they must still run anticlockwise.
    triangles.chunks_exact_mut(3).for_each(|t| t.swap(1, 2));
    (vertices, triangles)
}

/// The bus for places where everybody drives on the left: its doors are on the other side. It moves as kind 3 all the same.
pub const LEFT_BUS: u8 = 4;

/// The shape for a mover's or a prop's `kind`; empty for a kind there is no shape for.
pub fn model(kind: u8) -> (Vec<ModelVertex>, Vec<u32>) {
    match kind {
        0..=3 => car(kind as usize).finish(),
        LEFT_BUS => mirrored(model(3)),
        10 => person().finish(),
        30 => broad_tree().finish(),
        31 => needle_tree().finish(),
        32 => palm().finish(),
        40 => signal().finish(),
        41 => lamp().finish(),
        _ => (vec![], vec![]),
    }
}
