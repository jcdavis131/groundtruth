// Santa, his sleigh and nine reindeer, sculpted from distance fields and ray marched to sprites.
// Everything is ours: no model, no picture and no library goes in. See README.md for how to run it.
//   santa-art team <w> <h> <frames> <aa> <out.rgba>   one gallop loop, frames below each other
//   santa-art wave ...                                the same with Santa waving
//   santa-art gifts <size> <frames> <aa> <out.rgba>   tumbling presents, one row of frames per kind
use std::f32::consts::{PI, TAU};
use std::ops::{Add, Mul, Neg, Sub};
use std::sync::atomic::{AtomicUsize, Ordering};

#[derive(Clone, Copy, Debug)]
struct V { x: f32, y: f32, z: f32 }
const fn v(x: f32, y: f32, z: f32) -> V { V { x, y, z } }
impl Add for V { type Output = V; fn add(self, o: V) -> V { v(self.x + o.x, self.y + o.y, self.z + o.z) } }
impl Sub for V { type Output = V; fn sub(self, o: V) -> V { v(self.x - o.x, self.y - o.y, self.z - o.z) } }
impl Neg for V { type Output = V; fn neg(self) -> V { v(-self.x, -self.y, -self.z) } }
impl Mul<f32> for V { type Output = V; fn mul(self, k: f32) -> V { v(self.x * k, self.y * k, self.z * k) } }
impl Mul<V> for V { type Output = V; fn mul(self, o: V) -> V { v(self.x * o.x, self.y * o.y, self.z * o.z) } }
fn dot(a: V, b: V) -> f32 { a.x * b.x + a.y * b.y + a.z * b.z }
fn cross(a: V, b: V) -> V { v(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x) }
fn len(a: V) -> f32 { dot(a, a).sqrt() }
fn unit(a: V) -> V { a * (1.0 / len(a).max(1e-9)) }
fn mix(a: f32, b: f32, t: f32) -> f32 { a + (b - a) * t }
fn mixv(a: V, b: V, t: f32) -> V { a + (b - a) * t }
fn sat(x: f32) -> f32 { x.clamp(0.0, 1.0) }
fn step(a: f32, b: f32, x: f32) -> f32 { let t = sat((x - a) / (b - a)); t * t * (3.0 - 2.0 * t) }
fn smin(a: f32, b: f32, k: f32) -> f32 { if k <= 0.0 { return a.min(b); } let h = (k - (a - b).abs()).max(0.0) / k; a.min(b) - h * h * k * 0.25 }
fn smax(a: f32, b: f32, k: f32) -> f32 { -smin(-a, -b, k) }

fn hash(x: i32, y: i32, z: i32) -> f32 {
    let mut h = (x as u32).wrapping_mul(374761393) ^ (y as u32).wrapping_mul(668265263) ^ (z as u32).wrapping_mul(2147483647).wrapping_add(1274126177);
    h = (h ^ (h >> 13)).wrapping_mul(1274126177); h ^= h >> 16; (h & 0xffffff) as f32 / 16777215.0
}
fn noise(p: V) -> f32 {
    let (ix, iy, iz) = (p.x.floor(), p.y.floor(), p.z.floor());
    let f = |t: f32| t * t * (3.0 - 2.0 * t);
    let (fx, fy, fz) = (f(p.x - ix), f(p.y - iy), f(p.z - iz));
    let (ix, iy, iz) = (ix as i32, iy as i32, iz as i32);
    let c = |a, b, c| hash(ix + a, iy + b, iz + c);
    let l = |a: f32, b: f32, t: f32| a + (b - a) * t;
    l(l(l(c(0, 0, 0), c(1, 0, 0), fx), l(c(0, 1, 0), c(1, 1, 0), fx), fy), l(l(c(0, 0, 1), c(1, 0, 1), fx), l(c(0, 1, 1), c(1, 1, 1), fx), fy), fz)
}

/// A place and three directions; `out` takes a local point to the world, `inn` the other way.
#[derive(Clone, Copy)]
struct Frame { o: V, x: V, y: V, z: V, s: f32 }
impl Frame {
    fn out(&self, p: V) -> V { self.o + (self.x * p.x + self.y * p.y + self.z * p.z) * self.s }
    fn dir(&self, p: V) -> V { self.x * p.x + self.y * p.y + self.z * p.z }
    fn inn(&self, p: V) -> V { let q = (p - self.o) * (1.0 / self.s); v(dot(q, self.x), dot(q, self.y), dot(q, self.z)) }
    fn at(&self, o: V, yaw: f32, pitch: f32, roll: f32) -> Frame {
        // yaw turns forward (x) toward the near side (-z); pitch lifts the nose; roll leans to the near side
        let (sy, cy) = yaw.sin_cos(); let (sp, cp) = pitch.sin_cos(); let (sr, cr) = roll.sin_cos();
        let f = v(cy * cp, sp, -sy * cp); let u0 = v(-cy * sp, cp, sy * sp); let l0 = v(sy, 0.0, cy);
        let u = u0 * cr - l0 * sr; let l = l0 * cr + u0 * sr;
        Frame { o: self.out(o), x: self.dir(f), y: self.dir(u), z: self.dir(l), s: self.s }
    }
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Mat { None, Hide, Mane, Antler, Hoof, Nose, RedNose, Eye, Tail, Gold, Paint, Cloth, WhiteFur, Skin, Beard, Leather, Glove, Sack, Rope, Seat, Lamp, Gift(u8), Cane, Lips }

enum Prim {
    Cone { a: V, b: V, ra: f32, rb: f32 },
    Ell { f: Frame, r: V },
    Ring { f: Frame, big: f32, small: f32 },
    Block { f: Frame, h: V, r: f32 },
    /// The sleigh's own shapes, in its frame.
    Shell(Frame), Runner(Frame), Cushion(Frame),
}
struct Group { mat: Mat, k: f32, prims: Vec<Prim>, frame: Frame, rough: (f32, f32), c: V, r: f32 }
struct Obj { groups: Vec<Group>, c: V, r: f32 }

fn cone(p: V, a: V, b: V, r1: f32, r2: f32) -> f32 {
    let ba = b - a; let l2 = dot(ba, ba).max(1e-8); let rr = r1 - r2; let a2 = l2 - rr * rr; let il2 = 1.0 / l2;
    let pa = p - a; if a2 <= 0.0 { return if r1 > r2 { len(pa) - r1 } else { len(p - b) - r2 }; }
    let y = dot(pa, ba); let z = y - l2; let q = pa * l2 - ba * y; let x2 = dot(q, q); let y2 = y * y * l2; let z2 = z * z * l2;
    let k = rr.signum() * rr * rr * x2;
    if z.signum() * a2 * z2 > k { return (x2 + z2).sqrt() * il2 - r2; }
    if y.signum() * a2 * y2 < k { return (x2 + y2).sqrt() * il2 - r1; }
    ((x2 * a2 * il2).sqrt() + y * rr) * il2 - r1
}

/// Signed distance to a drawn outline, or plain distance to a line, looked up from a table.
struct Table { x0: f32, y0: f32, d: f32, w: usize, h: usize, v: Vec<f32> }
impl Table {
    fn new(pts: &[(f32, f32)], closed: bool) -> Table {
        let line = spline(pts, closed, 10);
        let (x0, y0, d, w, h) = (-2.2f32, -1.4f32, 0.02f32, 220usize, 160usize);
        let mut out = Vec::with_capacity(w * h);
        for j in 0..h { for i in 0..w {
            let (px, py) = (x0 + i as f32 * d, y0 + j as f32 * d); let mut best = 1e9f32; let mut inside = false;
            let n = line.len(); let m = if closed { n } else { n - 1 };
            for a in 0..m {
                let (p, q) = (line[a], line[(a + 1) % n]); let (ex, ey) = (q.0 - p.0, q.1 - p.1);
                let t = sat(((px - p.0) * ex + (py - p.1) * ey) / (ex * ex + ey * ey).max(1e-9));
                best = best.min(((px - p.0 - ex * t).powi(2) + (py - p.1 - ey * t).powi(2)).sqrt());
                if closed && (p.1 > py) != (q.1 > py) && px < (q.0 - p.0) * (py - p.1) / (q.1 - p.1) + p.0 { inside = !inside; }
            }
            out.push(if inside { -best } else { best });
        } }
        Table { x0, y0, d, w, h, v: out }
    }
    fn at(&self, x: f32, y: f32) -> f32 {
        let (fx, fy) = ((x - self.x0) / self.d, (y - self.y0) / self.d);
        let (cx, cy) = (fx.clamp(0.0, self.w as f32 - 1.001), fy.clamp(0.0, self.h as f32 - 1.001));
        let (i, j) = (cx as usize, cy as usize); let (u, w) = (cx - i as f32, cy - j as f32);
        let g = |a: usize, b: usize| self.v[b * self.w + a];
        mix(mix(g(i, j), g(i + 1, j), u), mix(g(i, j + 1), g(i + 1, j + 1), u), w) + ((fx - cx).abs() + (fy - cy).abs()) * self.d * 0.7
    }
}
fn spline(p: &[(f32, f32)], closed: bool, n: usize) -> Vec<(f32, f32)> {
    let m = p.len() as i32; let g = |i: i32| if closed { p[i.rem_euclid(m) as usize] } else { p[i.clamp(0, m - 1) as usize] };
    let mut out = vec![]; let last = if closed { m } else { m - 1 };
    for i in 0..last { for k in 0..n {
        let t = k as f32 / n as f32; let (a, b, c, d) = (g(i - 1), g(i), g(i + 1), g(i + 2));
        let f = |a: f32, b: f32, c: f32, d: f32| 0.5 * (2.0 * b + (c - a) * t + (2.0 * a - 5.0 * b + 4.0 * c - d) * t * t + (3.0 * b - a - 3.0 * c + d) * t * t * t);
        out.push((f(a.0, b.0, c.0, d.0), f(a.1, b.1, c.1, d.1)));
    } }
    if !closed { out.push(p[p.len() - 1]); }
    out
}

struct Tables { side: Table, inner: Table, runner: Table, scroll: Table }
impl Tables {
    fn new() -> Tables {
        Tables {
            // a deep, high-backed sleigh with a dash that curls forward
            side: Table::new(&[(-1.30, 0.98), (-1.12, 0.92), (-0.98, 0.60), (-0.66, 0.36), (-0.10, 0.26), (0.40, 0.30), (0.74, 0.52), (0.96, 0.84), (1.18, 0.98), (1.38, 0.86), (1.34, 0.70), (1.20, 0.72),
                (1.14, 0.44), (1.02, 0.02), (0.78, -0.26), (0.36, -0.38), (-0.40, -0.38), (-0.90, -0.28), (-1.20, 0.04), (-1.38, 0.52), (-1.46, 0.86)], true),
            inner: Table::new(&[(-1.24, 1.30), (-1.14, 0.60), (-0.94, 0.02), (-0.60, -0.22), (0.55, -0.22), (0.86, 0.06), (1.00, 0.55), (0.98, 1.30), (0.0, 1.36)], true),
            runner: Table::new(&[(-1.62, -0.52), (-1.50, -0.70), (-1.20, -0.76), (-0.40, -0.78), (0.60, -0.78), (1.10, -0.72), (1.50, -0.48), (1.70, -0.12), (1.60, 0.18), (1.38, 0.18), (1.32, 0.00), (1.44, -0.06)], false),
            scroll: Table::new(&[(-1.00, 0.10), (-0.72, -0.12), (-0.40, -0.06), (-0.30, 0.10), (-0.44, 0.16), (-0.50, 0.06), (-0.36, -0.10), (0.00, -0.18), (0.36, -0.10), (0.50, 0.06), (0.42, 0.18), (0.28, 0.10), (0.38, -0.04), (0.66, 0.02), (0.84, 0.28), (0.98, 0.58)], false),
        }
    }
}

struct Scene { objs: Vec<Obj>, t: Tables, lights: Vec<(V, V, f32)> }

const HALF: f32 = 0.52;
impl Scene {
    fn shell(&self, q: V) -> f32 {
        let wide = 1.0 + 0.16 * q.y; let z = q.z / wide;
        let side = self.t.side.at(q.x, q.y); let round = 0.05;
        let (a, b) = (side + round, z.abs() - HALF + round);
        let body = a.max(b).min(0.0) + (a.max(0.0).powi(2) + b.max(0.0).powi(2)).sqrt() - round;
        let hole = self.t.inner.at(q.x, q.y).max(z.abs() - HALF + 0.09);
        // raised gold: the rim and a scroll
        let raise = 0.014 * step(-0.075, -0.055, side) + 0.012 * step(0.030, 0.016, self.t.scroll.at(q.x, q.y));
        smax(body, -hole, 0.03) - if z.abs() > HALF - 0.05 { raise } else { 0.0 }
    }
    fn prim(&self, g: &Prim, p: V) -> f32 {
        match g {
            Prim::Cone { a, b, ra, rb } => cone(p, *a, *b, *ra, *rb),
            Prim::Ell { f, r } => { let q = f.inn(p); let i = v(1.0 / r.x, 1.0 / r.y, 1.0 / r.z); let a = q * i; let k0 = len(a); let k1 = len(a * i); if k1 < 1e-6 { return -r.x.min(r.y).min(r.z) * f.s; } k0 * (k0 - 1.0) / k1 * f.s }
            Prim::Ring { f, big, small } => { let q = f.inn(p); let a = (q.y * q.y + q.z * q.z).sqrt() - big; ((a * a + q.x * q.x).sqrt() - small) * f.s }
            Prim::Block { f, h, r } => { let q = f.inn(p); let a = v(q.x.abs() - h.x + r, q.y.abs() - h.y + r, q.z.abs() - h.z + r); (len(v(a.x.max(0.0), a.y.max(0.0), a.z.max(0.0))) + a.x.max(a.y).max(a.z).min(0.0) - r) * f.s }
            Prim::Shell(f) => self.shell(f.inn(p)) * f.s * 0.92,
            Prim::Runner(f) => { let q = f.inn(p); let a = self.t.runner.at(q.x, q.y); let b = q.z.abs() - 0.46; let flat = ((a * a + b * b).sqrt() - 0.042).max(0.0); flat * f.s }
            Prim::Cushion(f) => { let q = f.inn(p); let a = v((q.x + 0.42).abs() - 0.42, (q.y - 0.02).abs() - 0.12, q.z.abs() - 0.36); (len(v(a.x.max(0.0), a.y.max(0.0), a.z.max(0.0))) - 0.07) * f.s }
        }
    }
    fn group(&self, g: &Group, p: V) -> f32 {
        let mut d = 1e9f32;
        for (i, q) in g.prims.iter().enumerate() { let e = self.prim(q, p); d = if i == 0 { e } else { smin(d, e, g.k) }; }
        if g.rough.1 > 0.0 && d < 0.09 {
            let q = g.frame.inn(p) * g.rough.0;
            let n = match g.mat {
                Mat::Beard => noise(v(q.x, q.y * 0.35, q.z)) * 0.65 + noise(q * 2.3) * 0.35,
                Mat::Cloth => noise(v(q.x + q.y * 0.6, q.y, q.z)) * 0.8,
                Mat::Sack => (noise(v(q.x * 1.2, q.y * 0.35, q.z * 1.2)) - 0.2).abs() * 1.1,
                _ => noise(q) * 0.6 + noise(q * 2.1) * 0.4,
            };
            d -= (n - 0.5) * 2.0 * g.rough.1;
        }
        d
    }
    fn map(&self, p: V) -> (f32, usize, usize) {
        let mut best = (1e9f32, usize::MAX, 0);
        for (i, o) in self.objs.iter().enumerate() {
            let b = len(p - o.c) - o.r;
            if b > best.0 { continue; }
            if b > 0.12 { best = (b, usize::MAX, 0); continue; }
            for (j, g) in o.groups.iter().enumerate() {
                let b = len(p - g.c) - g.r;
                if b > best.0 { continue; }
                if b > 0.10 { best = (b, usize::MAX, 0); continue; }
                let d = self.group(g, p);
                if d < best.0 { best = (d, i, j); }
            }
        }
        best
    }
    fn d(&self, p: V) -> f32 { self.map(p).0 }
}

fn cap(a: V, b: V, ra: f32, rb: f32) -> Prim { Prim::Cone { a, b, ra, rb } }
fn ball(f: &Frame, c: V, r: V) -> Prim { Prim::Ell { f: f.at(c, 0.0, 0.0, 0.0), r } }

impl Group {
    fn new(mat: Mat, k: f32, frame: Frame, rough: (f32, f32), prims: Vec<Prim>) -> Group {
        let mut b: Vec<(V, f32)> = vec![];
        for q in &prims { match q {
            Prim::Cone { a, b: e, ra, rb } => { b.push((*a, *ra)); b.push((*e, *rb)); }
            Prim::Ell { f, r } => b.push((f.o, r.x.max(r.y).max(r.z) * f.s)),
            Prim::Ring { f, big, small } => b.push((f.o, (big + small) * f.s)),
            Prim::Block { f, h, .. } => b.push((f.o, len(*h) * f.s)),
            Prim::Shell(f) => b.push((f.out(v(-0.05, 0.3, 0.0)), 1.62 * f.s)),
            Prim::Runner(f) => b.push((f.out(v(0.05, -0.3, 0.0)), 1.82 * f.s)),
            Prim::Cushion(f) => b.push((f.out(v(-0.42, 0.0, 0.0)), 0.72 * f.s)),
        } }
        let (c, r) = bound(&b);
        Group { mat, k, prims, frame, rough, c, r: r + k * 0.3 + rough.1 + 0.02 }
    }
}
fn bound(b: &[(V, f32)]) -> (V, f32) {
    let (mut lo, mut hi) = (v(1e9, 1e9, 1e9), v(-1e9, -1e9, -1e9));
    for (c, r) in b { lo = v(lo.x.min(c.x - r), lo.y.min(c.y - r), lo.z.min(c.z - r)); hi = v(hi.x.max(c.x + r), hi.y.max(c.y + r), hi.z.max(c.z + r)); }
    let c = (lo + hi) * 0.5; (c, b.iter().map(|(p, r)| len(*p - c) + r).fold(0.0, f32::max))
}
fn obj(groups: Vec<Group>) -> Obj { let (c, r) = bound(&groups.iter().map(|g| (g.c, g.r)).collect::<Vec<_>>()); Obj { groups, c, r } }

/// One reindeer in mid-gallop. Local x is forward, y up, z to the far side; the body is about one unit long.
fn deer(f: Frame, t: f32, red: bool) -> (Obj, V) {
    let w = (t * TAU).sin(); let w2 = (t * TAU + 1.1).sin();
    let f = f.at(v(0.0, 0.035 * w, 0.0), 0.0, 0.05 * w2, 0.0);
    let deg = PI / 180.0; let o = |p: V| f.out(p); let s = f.s;
    let mut hide = vec![
        cap(o(v(0.30, 0.03, 0.0)), o(v(-0.30, 0.05, 0.0)), 0.215 * s, 0.195 * s),
        ball(&f, v(0.05, -0.05, 0.0), v(0.36, 0.185, 0.185)),
        ball(&f, v(0.33, -0.02, 0.0), v(0.185, 0.235, 0.18)),
        ball(&f, v(-0.36, 0.06, 0.0), v(0.17, 0.19, 0.18)),
    ];
    let nod = 0.06 * (t * TAU + 2.4).sin();
    let neck = f.at(v(0.38, 0.12, 0.0), 0.0, 52.0 * deg + nod, 0.0);
    let head = neck.at(v(0.46, 0.0, 0.0), 0.0, -78.0 * deg - nod * 0.6, 0.0);
    hide.push(cap(neck.out(v(0.0, 0.0, 0.0)), head.out(v(-0.02, 0.0, 0.0)), 0.150 * s, 0.088 * s));
    hide.push(cap(head.out(v(0.02, 0.01, 0.0)), head.out(v(0.24, -0.012, 0.0)), 0.105 * s, 0.062 * s));
    hide.push(ball(&head, v(0.05, 0.035, 0.0), v(0.105, 0.08, 0.092)));
    hide.push(cap(head.out(v(0.08, -0.05, 0.0)), head.out(v(0.22, -0.055, 0.0)), 0.055 * s, 0.038 * s));
    let mut hoof = vec![];
    // legs: a rotary gallop, stretched out behind and folded on the way forward
    for (front, z, ph) in [(true, -0.105, 0.02), (true, 0.105, 0.14), (false, -0.105, 0.50), (false, 0.105, 0.62)] {
        let a = TAU * (t + ph); let sw = a.sin(); let fold = a.cos().max(0.0);
        let dir = |q: f32| v((q * deg).sin(), -(q * deg).cos(), 0.0);
        if front {
            let up = 12.0 + 50.0 * sw; let lo = up - 12.0 - 88.0 * fold; let ho = lo + 12.0 - 30.0 * fold;
            let p0 = v(0.33, -0.10, z); let p1 = p0 + dir(up) * 0.27; let p2 = p1 + dir(lo) * 0.27; let p3 = p2 + dir(ho) * 0.075;
            hide.push(cap(o(p0), o(p1), 0.088 * s, 0.050 * s)); hide.push(cap(o(p1), o(p2), 0.048 * s, 0.031 * s));
            hoof.push(cap(o(p2 + dir(ho) * 0.012), o(p3), 0.034 * s, 0.044 * s));
        } else {
            let up = 8.0 + 46.0 * sw; let ti = up - 46.0 - 26.0 * fold; let lo = up - 2.0 + 14.0 * fold - 30.0 * (-a.cos()).max(0.0) * 0.4; let ho = lo - 8.0;
            let p0 = v(-0.34, 0.02, z); let p1 = p0 + dir(up + 18.0) * 0.23; let p2 = p1 + dir(ti) * 0.23; let p3 = p2 + dir(lo) * 0.23; let p4 = p3 + dir(ho) * 0.075;
            hide.push(cap(o(p0), o(p1), 0.128 * s, 0.076 * s)); hide.push(cap(o(p1), o(p2), 0.070 * s, 0.038 * s)); hide.push(cap(o(p2), o(p3), 0.036 * s, 0.030 * s));
            hoof.push(cap(o(p3 + dir(ho) * 0.012), o(p4), 0.034 * s, 0.044 * s));
        }
    }
    for z in [-1.0f32, 1.0] { hide.push(Prim::Ell { f: head.at(v(-0.03, 0.085, 0.115 * z), -0.7 * z, 0.35, 0.9 * z), r: v(0.035, 0.028, 0.095) }); }
    let mut horn = vec![];
    for z in [-1.0f32, 1.0] {
        let g = |x: f32, y: f32, q: f32| neck.o + (f.x * x + f.y * y + f.z * (q * z)) * s;
        let base = head.out(v(0.0, 0.085, 0.045 * z)) - neck.o; let b = v(dot(base, f.x), dot(base, f.y), dot(base, f.z) * z) * (1.0 / s);
        let q = |x: f32, y: f32, c: f32| g(b.x + x, b.y + y, b.z + c);
        let line = [q(0.0, 0.0, 0.0), q(-0.11, 0.13, 0.08), q(-0.17, 0.30, 0.17), q(-0.11, 0.47, 0.22), q(0.03, 0.60, 0.21)];
        for (i, r) in [(0, 0.029), (1, 0.026), (2, 0.023), (3, 0.019)] { horn.push(cap(line[i], line[i + 1], r * s, (r - 0.004) * s)); }
        for (from, to) in [(line[1], q(0.06, 0.24, 0.10)), (line[2], q(-0.30, 0.40, 0.20)), (line[3], q(-0.20, 0.60, 0.26)), (line[3], q(0.08, 0.46, 0.27)), (line[4], q(0.12, 0.61, 0.17))] { horn.push(cap(from, to, 0.018 * s, 0.009 * s)); }
    }
    let nose = head.out(v(0.305, 0.004, 0.0));
    let mut groups = vec![
        Group::new(Mat::Hide, 0.075 * s, f, (34.0, 0.0050 * s), hide),
        Group::new(Mat::Mane, 0.09 * s, f, (24.0, 0.016 * s), vec![
            cap(neck.out(v(0.02, -0.085, 0.0)), neck.out(v(0.30, -0.050, 0.0)), 0.115 * s, 0.062 * s), ball(&f, v(0.45, -0.02, 0.0), v(0.085, 0.16, 0.115))]),
        Group::new(Mat::Tail, 0.05 * s, f, (26.0, 0.012 * s), vec![cap(o(v(-0.50, 0.12, 0.0)), o(v(-0.62, 0.21 + 0.03 * w, 0.0)), 0.058 * s, 0.040 * s)]),
        Group::new(Mat::Antler, 0.022 * s, f, (30.0, 0.0015 * s), horn),
        Group::new(Mat::Hoof, 0.0, f, (0.0, 0.0), hoof),
        Group::new(if red { Mat::RedNose } else { Mat::Nose }, 0.0, head, (0.0, 0.0), vec![ball(&head, v(0.298, 0.002, 0.0), if red { v(0.062, 0.058, 0.062) } else { v(0.036, 0.034, 0.045) })]),
        Group::new(Mat::Eye, 0.0, head, (0.0, 0.0), vec![ball(&head, v(0.105, 0.045, -0.082), v(0.027, 0.031, 0.020)), ball(&head, v(0.105, 0.045, 0.082), v(0.027, 0.031, 0.020))]),
        // harness: a red collar and girth with golden bells
        Group::new(Mat::Cloth, 0.0, f, (0.0, 0.0), vec![
            Prim::Ring { f: f.at(v(0.36, 0.10, 0.0), 0.0, 0.55, 0.0), big: 0.215, small: 0.028 },
            Prim::Ring { f: f.at(v(0.02, 0.005, 0.0), 0.0, 0.0, 0.0), big: 0.222, small: 0.022 }]),
    ];
    let c = f.at(v(0.36, 0.10, 0.0), 0.0, 0.55, 0.0);
    groups.push(Group::new(Mat::Gold, 0.0, f, (0.0, 0.0), (0..7).map(|i| { let a = (i as f32 - 3.0) * 0.50 + PI; ball(&c, v(0.03, a.cos() * 0.235, a.sin() * 0.235), v(0.034, 0.034, 0.034)) }).collect()));
    (obj(groups), nose)
}

fn sleigh(f: Frame, wave: Option<f32>, t: f32, eye: V) -> (Vec<Obj>, [V; 2], V) {
    let o = |x: f32, y: f32, z: f32| f.out(v(x, y, z)); let s = f.s;
    let mut out = vec![];
    let mut struts = vec![];
    for z in [-1.0f32, 1.0] { for x in [-0.86f32, 0.0, 0.80] { struts.push(cap(o(x, -0.77, 0.46 * z), o(x * 0.9, -0.34, 0.40 * z), 0.028 * s, 0.040 * s)); } }
    struts.push(cap(o(0.80, -0.62, -0.46), o(0.80, -0.62, 0.46), 0.022 * s, 0.022 * s)); struts.push(cap(o(-0.86, -0.62, -0.46), o(-0.86, -0.62, 0.46), 0.022 * s, 0.022 * s));
    let lamp = o(1.30, 1.02, -0.44); let lamp2 = o(1.30, 1.02, 0.44); let back = o(-1.36, 1.05, -0.50);
    out.push(obj(vec![
        Group::new(Mat::Paint, 0.0, f, (0.0, 0.0), vec![Prim::Shell(f)]),
        Group::new(Mat::Gold, 0.02 * s, f, (0.0, 0.0), { let mut q = vec![Prim::Runner(f)]; q.extend(struts); q }),
        Group::new(Mat::Seat, 0.0, f, (0.0, 0.0), vec![Prim::Cushion(f), Prim::Block { f: f.at(v(-1.02, 0.56, 0.0), 0.0, -0.30, 0.0), h: v(0.09, 0.46, 0.40), r: 0.07 }]),
        Group::new(Mat::Lamp, 0.0, f, (0.0, 0.0), vec![ball(&f, v(1.30, 1.10, -0.44), v(0.062, 0.078, 0.062)), ball(&f, v(1.30, 1.10, 0.44), v(0.062, 0.078, 0.062))]),
        Group::new(Mat::Gold, 0.0, f, (0.0, 0.0), vec![cap(lamp, o(1.30, 1.03, -0.44), 0.040 * s, 0.048 * s), cap(lamp2, o(1.30, 1.03, 0.44), 0.040 * s, 0.048 * s), cap(o(1.30, 1.18, -0.44), o(1.30, 1.22, -0.44), 0.044 * s, 0.012 * s), cap(o(1.30, 1.18, 0.44), o(1.30, 1.22, 0.44), 0.044 * s, 0.012 * s),
            Prim::Ell { f: f.at(v(-1.36, 1.05, -0.52), 0.0, 0.0, 0.0), r: v(0.06, 0.06, 0.06) }, Prim::Ell { f: f.at(v(-1.36, 1.05, 0.52), 0.0, 0.0, 0.0), r: v(0.06, 0.06, 0.06) }]),
    ])); let _ = back;
    // the sack and what sticks out of it
    let sk = f.at(v(-0.66, 0.70, 0.12), 0.0, 0.16, 0.0);
    let bx = |x: f32, y: f32, z: f32, yaw: f32, tilt: f32, h: f32| Prim::Block { f: f.at(v(x, y, z), yaw, tilt, 0.12), h: v(h, h, h), r: 0.018 };
    out.push(obj(vec![
        Group::new(Mat::Sack, 0.16 * s, sk, (7.0, 0.020 * s), vec![ball(&sk, v(0.0, 0.02, 0.0), v(0.44, 0.46, 0.42)), ball(&sk, v(-0.05, 0.34, 0.0), v(0.32, 0.30, 0.32)), cap(sk.out(v(-0.08, 0.50, 0.0)), sk.out(v(-0.12, 0.74, 0.0)), 0.20 * s, 0.25 * s)]),
        Group::new(Mat::Rope, 0.0, sk, (0.0, 0.0), vec![Prim::Ring { f: Frame { x: sk.dir(unit(v(-0.15, 1.0, 0.0))), y: sk.dir(unit(v(1.0, 0.15, 0.0))), z: sk.z, o: sk.out(v(-0.09, 0.57, 0.0)), s }, big: 0.215, small: 0.026 }]),
    ]));
    for (k, p) in [(0u8, (-0.90, 1.44, -0.06, 0.5, 0.35, 0.150)), (1, (-0.62, 1.42, 0.16, -0.3, -0.25, 0.135)), (2, (-1.00, 0.86, -0.36, 0.25, 0.18, 0.150)), (3, (0.52, 0.08, -0.22, 0.4, 0.0, 0.165)), (1, (0.62, 0.02, 0.20, -0.2, 0.05, 0.150))] {
        let q = f.at(v(p.0, p.1, p.2), p.3, p.4, 0.12);
        out.push(obj(vec![Group::new(Mat::Gift(k), 0.0, q, (0.0, 0.0), vec![bx(p.0, p.1, p.2, p.3, p.4, p.5)]),
            Group::new(Mat::Gift(k + 10), 0.02, q, (0.0, 0.0), [-1.0f32, 1.0].iter().map(|z| Prim::Ring { f: q.at(v(0.0, p.5 + 0.035, 0.05 * z), 0.9 * z, 0.0, 0.35 * z), big: 0.046, small: 0.018 }).collect())]));
    }
    out.push(obj(vec![Group::new(Mat::Cane, 0.03 * s, f, (0.0, 0.0), { let g = |x: f32, y: f32| o(-1.18 - x, 1.36 + y, 0.10); vec![cap(g(-0.05, -0.55), g(0.03, 0.26), 0.036 * s, 0.036 * s), cap(g(0.03, 0.26), g(0.09, 0.36), 0.036 * s, 0.036 * s), cap(g(0.09, 0.36), g(0.19, 0.36), 0.036 * s, 0.036 * s), cap(g(0.19, 0.36), g(0.23, 0.27), 0.036 * s, 0.036 * s)] })]));

    // Santa: he sits half turned to us; the near hand waves or rests on the side, the far one has the reins
    let look = f.inn(eye); let to = (-look.z).atan2(look.x); // yaw of the viewer in the sleigh's frame
    let body = f.at(v(0.10, 0.24, 0.0), to * 0.34, -0.04, 0.0);
    let hd = f.at(v(0.12, 1.12, 0.0) + v(0.0, 0.008 * (t * TAU).sin(), 0.0), to * 0.80, 0.10, 0.07 * (t * TAU).sin() * if wave.is_some() { 1.0 } else { 0.3 });
    let b = |x: f32, y: f32, z: f32| body.out(v(x, y, z)); let hd = Frame { s: s * 1.12, ..hd }; let h = |x: f32, y: f32, z: f32| hd.out(v(x, y, z));
    let hold = o(0.80, 0.76, 0.14); let far_sh = b(0.0, 0.56, 0.31); let far_el = b(0.22, 0.34, 0.44);
    let near_sh = b(0.02, 0.56, -0.31);
    let (near_el, near_hand) = match wave {
        Some(w) => { let a = 0.40 * (w * TAU * 2.0).sin(); let e = b(0.40, 0.56, -0.44); (e, e + (body.y * (0.42 * (a + 0.30).cos()) + body.x * (0.42 * (a + 0.30).sin()) + body.z * -0.05) * s) }
        None => (b(0.20, 0.36, -0.40), o(0.72, 0.74, -0.22)),
    };
    let glove = |hand: V, from: V, up: V| { let d = unit(hand - from); let side = unit(cross(d, up)); vec![cap(hand - d * 0.02, hand + d * (0.13 * s), 0.082 * s, 0.076 * s), cap(hand + side * (0.05 * s), hand + side * (0.115 * s) + d * (0.06 * s), 0.036 * s, 0.032 * s)] };
    let cuff = |hand: V, from: V| { let d = unit(hand - from); cap(hand - d * (0.12 * s), hand - d * (0.06 * s), 0.100 * s, 0.100 * s) };
    let mut gloves = glove(hold, far_el, f.y); gloves.extend(glove(near_hand, near_el, if wave.is_some() { body.z } else { body.x }));
    let wind = 0.05 * (t * TAU).sin(); let wind2 = 0.05 * (t * TAU + 1.3).sin();
    let tip1 = h(-0.17, 0.44, 0.02); let tip2 = tip1 + (f.x * -0.24 + f.y * (0.02 + wind)) * s; let tip3 = tip2 + (f.x * -0.20 + f.y * (-0.10 + wind2)) * s;
    out.push(obj(vec![
        Group::new(Mat::Cloth, 0.11 * s, body, (6.0, 0.010 * s), vec![
            ball(&body, v(0.0, 0.20, 0.0), v(0.37, 0.40, 0.40)), ball(&body, v(-0.02, 0.50, 0.0), v(0.27, 0.27, 0.33)),
            cap(near_sh, near_el, 0.150 * s, 0.112 * s), cap(near_el, near_hand, 0.112 * s, 0.088 * s),
            cap(far_sh, far_el, 0.150 * s, 0.118 * s), cap(far_el, hold, 0.118 * s, 0.092 * s),
            cap(o(0.20, 0.16, -0.15), o(0.64, 0.14, -0.17), 0.155 * s, 0.125 * s), cap(o(0.20, 0.16, 0.17), o(0.64, 0.14, 0.17), 0.155 * s, 0.125 * s)]),
        Group::new(Mat::WhiteFur, 0.05 * s, body, (38.0, 0.013 * s), vec![
            cuff(near_hand, near_el), cuff(hold, far_el),
            cap(b(0.375, 0.14, 0.0), b(0.27, 0.62, 0.0), 0.055 * s, 0.055 * s),
            Prim::Ring { f: Frame { x: body.dir(unit(v(0.05, 1.0, 0.0))), y: body.x, z: body.z, o: b(0.0, 0.70, 0.0), s }, big: 0.185, small: 0.070 }]),
        Group::new(Mat::Leather, 0.0, body, (0.0, 0.0), vec![Prim::Ring { f: Frame { x: body.y, y: body.x, z: body.z, o: b(0.0, 0.17, 0.0), s }, big: 0.385, small: 0.036 }]),
        Group::new(Mat::Gold, 0.0, body, (0.0, 0.0), vec![Prim::Ring { f: body.at(v(0.415, 0.17, 0.0), 0.0, 0.0, 0.0), big: 0.062, small: 0.016 }]),
        Group::new(Mat::Glove, 0.04 * s, body, (0.0, 0.0), gloves),
    ]));
    let s = s * 1.12; // a slightly larger head reads better from far away
    out.push(obj(vec![
        Group::new(Mat::Skin, 0.045 * s, hd, (0.0, 0.0), vec![ball(&hd, v(0.0, 0.02, 0.0), v(0.200, 0.225, 0.195)), ball(&hd, v(0.150, -0.030, -0.085), v(0.070, 0.062, 0.066)), ball(&hd, v(0.150, -0.030, 0.085), v(0.070, 0.062, 0.066)), ball(&hd, v(0.222, 0.012, 0.0), v(0.054, 0.050, 0.052)), ball(&hd, v(0.0, 0.0, -0.200), v(0.035, 0.055, 0.03)), ball(&hd, v(0.0, 0.0, 0.200), v(0.035, 0.055, 0.03))]),
        Group::new(Mat::Beard, 0.07 * s, hd, (30.0, 0.016 * s), vec![
            ball(&hd, v(0.075, -0.225, 0.0), v(0.170, 0.200, 0.205)), ball(&hd, v(0.120, -0.390, 0.0), v(0.115, 0.170, 0.130)),
            cap(h(0.02, -0.02, -0.195), h(0.08, -0.18, -0.16), 0.050 * s, 0.075 * s), cap(h(0.02, -0.02, 0.195), h(0.08, -0.18, 0.16), 0.050 * s, 0.075 * s),
            ball(&hd, v(-0.09, -0.10, 0.0), v(0.150, 0.150, 0.190))]),
        Group::new(Mat::Beard, 0.03 * s, hd, (24.0, 0.010 * s), vec![cap(h(0.232, -0.055, -0.012), h(0.170, -0.105, -0.135), 0.043 * s, 0.020 * s), cap(h(0.232, -0.055, 0.012), h(0.170, -0.105, 0.135), 0.043 * s, 0.020 * s),
            cap(h(0.196, 0.126, -0.040), h(0.186, 0.146, -0.078), 0.017 * s, 0.018 * s), cap(h(0.186, 0.146, -0.078), h(0.156, 0.126, -0.122), 0.018 * s, 0.012 * s), cap(h(0.196, 0.126, 0.040), h(0.186, 0.146, 0.078), 0.017 * s, 0.018 * s), cap(h(0.186, 0.146, 0.078), h(0.156, 0.126, 0.122), 0.018 * s, 0.012 * s)]),
        Group::new(Mat::Lips, 0.0, hd, (0.0, 0.0), vec![ball(&hd, v(0.222, -0.122, 0.0), v(0.026, 0.020, 0.066))]),
        Group::new(Mat::Eye, 0.0, hd, (0.0, 0.0), vec![ball(&hd, v(0.180, 0.062, -0.074), v(0.026, 0.036, 0.027)), ball(&hd, v(0.180, 0.062, 0.074), v(0.026, 0.036, 0.027))]),
        Group::new(Mat::Cloth, 0.10 * s, hd, (7.0, 0.010 * s), vec![ball(&hd, v(-0.025, 0.215, 0.0), v(0.195, 0.150, 0.195)), cap(h(-0.05, 0.27, 0.0), tip1, 0.155 * s, 0.110 * s), cap(tip1, tip2, 0.105 * s, 0.068 * s), cap(tip2, tip3, 0.064 * s, 0.038 * s)]),
        Group::new(Mat::WhiteFur, 0.03 * s, hd, (38.0, 0.013 * s), vec![Prim::Ring { f: Frame { x: hd.dir(unit(v(-0.22, 1.0, 0.0))), y: hd.dir(unit(v(1.0, 0.22, 0.0))), z: hd.z, o: h(-0.005, 0.155, 0.0), s }, big: 0.172, small: 0.060 }, Prim::Ell { f: Frame { o: tip3, ..hd }, r: v(0.085, 0.085, 0.085) }]),
    ]));
    let _ = lamp;
    (out, [hold, near_hand], o(1.30, 1.10, -0.44))
}

struct Cam { eye: V, x: V, y: V, z: V, f: f32, cx: f32, cy: f32 }
impl Cam {
    fn ray(&self, u: f32, w: f32) -> V { unit(self.z * self.f + self.x * (u - self.cx) + self.y * (self.cy - w)) }
    fn see(&self, p: V) -> (f32, f32) { let q = p - self.eye; let z = dot(q, self.z); (self.cx + self.f * dot(q, self.x) / z, self.cy - self.f * dot(q, self.y) / z) }
}

/// The way the team flies: `s` units ahead of the sleigh, curving round so that the leaders show their side.
fn path(s: f32, t: f32) -> Frame {
    let mut p = v(1.42, -0.62, 5.0); let n = 40; let ds = s / n as f32; let mut a = 0.0; let mut pitch = 0.0;
    for i in 0..n {
        let q = (i as f32 + 0.5) * ds; a = (46.0 + 6.2 * q.min(7.0)) * PI / 180.0; pitch = 0.12 + 0.012 * q;
        p = p + v(-a.sin() * pitch.cos(), pitch.sin(), a.cos() * pitch.cos()) * ds;
    }
    if s == 0.0 { a = 46.0 * PI / 180.0; pitch = 0.12; }
    let wave = |s: f32| 0.055 * (t * TAU - s * 0.85).sin();
    let pitch = pitch + (wave(s + 0.05) - wave(s - 0.05)) / 0.1;
    let f = v(-a.sin() * pitch.cos(), pitch.sin(), a.cos() * pitch.cos()); let l = v(a.cos(), 0.0, a.sin()); let u = cross(l, f);
    let u = if u.y < 0.0 { -u } else { u };
    Frame { o: p + v(0.0, wave(s), 0.0), x: f, y: u, z: l, s: 1.0 }
}

fn scene(t: f32, wave: bool, eye: V) -> (Scene, V) {
    let (mut objs, hands, lamp) = sleigh(path(0.0, t), if wave { Some(t) } else { None }, t, eye);
    let mut line = vec![path(1.25, t).out(v(0.0, -0.05, 0.0))]; let mut left = vec![hands[0]]; let mut right = vec![if wave { hands[0] } else { hands[1] }];
    let rows = [2.35f32, 3.55, 4.75, 5.95]; let size = 0.86;
    for (i, s) in rows.iter().enumerate() {
        for z in [-0.40f32, 0.40] {
            let mut f = path(*s, t).at(v(0.0, 0.0, z), 0.0, 0.0, 0.0); f.s = size;
            let ph = t + 0.17 * i as f32 + if z > 0.0 { 0.38 } else { 0.0 };
            objs.push(deer(f, ph, false).0);
            let side = f.out(v(0.22, 0.24, 0.0)); if z < 0.0 { right.push(side) } else { left.push(side) }
        }
        line.push(path(*s + 0.10, t).out(v(0.0, -0.02, 0.0)));
    }
    let mut f = path(7.15, t); f.s = size; let (r, nose) = deer(f, t + 0.55, true); objs.push(r);
    line.push(f.out(v(-0.15, 0.02, 0.0)));
    for l in [line, left, right] { objs.push(obj(l.windows(2).map(|w| Group::new(Mat::Rope, 0.0, f, (0.0, 0.0), vec![cap(w[0], w[1], 0.013, 0.013)])).collect())); }
    (Scene { objs, t: Tables::new(), lights: vec![(nose, v(1.0, 0.10, 0.06), 0.30), (lamp, v(1.0, 0.62, 0.25), 0.22)] }, nose)
}

/// Colour, gloss (0 matt to 1), sharpness of the gloss, metal, fuzz at the edges, own light.
struct Skin { c: V, gloss: f32, sharp: f32, metal: f32, fuzz: f32, glow: f32 }
fn paint(sc: &Scene, g: &Group, p: V) -> Skin {
    let q = g.frame.inn(p);
    let k = |c: V, gloss: f32, sharp: f32, metal: f32, fuzz: f32| Skin { c, gloss, sharp, metal, fuzz, glow: 0.0 };
    match g.mat {
        Mat::Hide => {
            let n = noise(q * 9.0) * 0.5 + noise(q * 40.0) * 0.5;
            let mut c = mixv(v(0.20, 0.090, 0.038), v(0.33, 0.160, 0.070), n);
            c = mixv(c, v(0.56, 0.40, 0.26), step(-0.12, -0.24, q.y) * step(-0.34, -0.22, q.y) * 0.7);   // pale belly
            c = mixv(c, v(0.70, 0.56, 0.42), step(-0.46, -0.56, q.x) * step(-0.12, 0.02, q.y) * 0.7);                              // rump patch
            c = mixv(c, v(0.075, 0.036, 0.020), step(-0.30, -0.60, q.y) * 0.8);                          // dark stockings
            k(c, 0.10, 14.0, 0.0, 0.55)
        }
        Mat::Mane => k(mixv(v(0.60, 0.48, 0.36), v(0.82, 0.72, 0.60), noise(q * 22.0)), 0.05, 10.0, 0.0, 0.7),
        Mat::Tail => k(v(0.95, 0.91, 0.84), 0.05, 10.0, 0.0, 0.7),
        Mat::Antler => k(mixv(v(0.38, 0.25, 0.14), v(0.66, 0.50, 0.32), noise(q * 11.0)), 0.25, 26.0, 0.0, 0.15),
        Mat::Hoof => k(v(0.050, 0.035, 0.030), 0.45, 40.0, 0.0, 0.1),
        Mat::Nose => k(v(0.030, 0.022, 0.022), 0.8, 60.0, 0.0, 0.0),
        Mat::RedNose => Skin { c: v(0.95, 0.04, 0.03), gloss: 0.8, sharp: 70.0, metal: 0.0, fuzz: 0.0, glow: 0.95 },
        Mat::Eye => { let z = q.z.abs() - 0.074; let g = v(q.x - 0.204, q.y - 0.076, z - 0.006 * -q.z.signum()); let l = step(0.013, 0.009, len(g)); Skin { c: mixv(v(0.020, 0.012, 0.010), v(1.0, 1.0, 1.0), l), gloss: 1.0, sharp: 160.0, metal: 0.0, fuzz: 0.0, glow: l * 0.8 } }
        Mat::Gold => k(v(1.0, 0.70, 0.27), 1.0, 60.0, 1.0, 0.0),
        Mat::Paint => {
            let wide = 1.0 + 0.16 * q.y; let z = (q.z / wide).abs(); let side = sc.t.side.at(q.x, q.y);
            if z > HALF - 0.04 && (side > -0.062 || sc.t.scroll.at(q.x, q.y) < 0.024) || (side > -0.02 && z > HALF - 0.09) { return k(v(1.0, 0.70, 0.27), 1.0, 60.0, 1.0, 0.0); }
            if z < HALF - 0.085 && side < -0.02 { return k(v(0.30, 0.035, 0.035), 0.2, 20.0, 0.0, 0.3); }
            k(mixv(v(0.36, 0.006, 0.012), v(0.56, 0.014, 0.018), step(-0.3, 0.8, q.y)), 0.9, 110.0, 0.0, 0.0)
        }
        Mat::Seat => { let tuft = ((q.y * 16.0).sin() * (q.z * 14.0).sin()).abs(); k(v(0.030, 0.17, 0.085) * (0.7 + 0.5 * tuft), 0.15, 16.0, 0.0, 0.6) }
        Mat::Cloth => k(mixv(v(0.46, 0.010, 0.016), v(0.64, 0.024, 0.026), noise(q * 30.0)), 0.10, 14.0, 0.0, 0.55),
        Mat::WhiteFur => k(v(0.96, 0.95, 0.93) * (0.88 + 0.12 * noise(q * 34.0)), 0.04, 8.0, 0.0, 0.8),
        Mat::Beard => k(v(0.97, 0.96, 0.94) * (0.84 + 0.16 * noise(v(q.x * 40.0, q.y * 9.0, q.z * 40.0))), 0.10, 14.0, 0.0, 0.6),
        Mat::Skin => { let ch = (-(len(v(q.x - 0.19, q.y + 0.035, q.z.abs() - 0.095)) / 0.075).powi(2)).exp(); let ns = (-(len(v(q.x - 0.25, q.y - 0.010, q.z)) / 0.055).powi(2)).exp(); k(mixv(v(0.93, 0.60, 0.45), v(0.93, 0.27, 0.22), sat(ch * 0.75 + ns * 0.7)), 0.25, 26.0, 0.0, 0.35) }
        Mat::Lips => k(v(0.55, 0.08, 0.08), 0.4, 40.0, 0.0, 0.1),
        Mat::Leather => k(v(0.030, 0.026, 0.026), 0.6, 50.0, 0.0, 0.0),
        Mat::Glove => k(v(0.035, 0.22, 0.10), 0.12, 14.0, 0.0, 0.5),
        Mat::Sack => { let weave = 0.86 + 0.14 * ((q.x * 95.0 + q.z * 95.0).sin() * (q.y * 95.0).sin()); k(mixv(v(0.25, 0.135, 0.055), v(0.40, 0.235, 0.105), noise(q * 6.0)) * weave, 0.06, 10.0, 0.0, 0.35) }
        Mat::Rope => k(v(0.72, 0.42, 0.13), 0.3, 24.0, 0.2, 0.2),
        Mat::Lamp => Skin { c: v(1.0, 0.72, 0.32), gloss: 0.3, sharp: 40.0, metal: 0.0, fuzz: 0.0, glow: 1.5 },
        Mat::Cane => { let a = ((q.y * 1.0 + q.x * 0.45 + q.z * 0.3) * 38.0).sin(); k(if a > 0.0 { v(0.80, 0.03, 0.04) } else { v(0.95, 0.94, 0.92) }, 0.7, 90.0, 0.0, 0.0) }
        Mat::Gift(n) => {
            let (a, b) = match n % 10 { 0 => (v(0.03, 0.30, 0.62), v(0.95, 0.95, 0.97)), 1 => (v(0.03, 0.42, 0.18), v(0.88, 0.05, 0.05)), 2 => (v(0.80, 0.04, 0.06), v(1.0, 0.74, 0.28)), _ => (v(0.52, 0.16, 0.62), v(1.0, 0.78, 0.30)) };
            let band = q.x.abs() < 0.030 || q.z.abs() < 0.030 && q.y.abs() > 0.0 || n >= 10;
            let dots = ((q.x * 42.0).sin() * (q.y * 42.0).sin() * (q.z * 42.0).cos()).abs() > 0.72;
            k(if band { b } else if dots { mixv(a, v(1.0, 1.0, 1.0), 0.45) } else { a }, 0.5, 50.0, if band && n % 10 >= 2 { 0.6 } else { 0.0 }, 0.05)
        }
        Mat::None => k(v(1.0, 0.0, 1.0), 0.0, 1.0, 0.0, 0.0),
    }
}

/// What a shiny thing mirrors: a night sky with a warm glow below and two soft lamps.
fn sky(d: V) -> V {
    let mut c = mixv(v(0.16, 0.10, 0.07), v(0.10, 0.15, 0.30), step(-0.3, 0.6, d.y));
    let lamp = |l: V, w: f32| step(w, w + 0.10, dot(d, unit(l)));
    c = c + v(1.7, 1.45, 1.15) * lamp(v(-0.5, 0.75, -0.55), 0.80) + v(0.5, 0.75, 1.3) * lamp(v(0.75, 0.35, 0.45), 0.84);
    c + v(0.7, 0.5, 0.35) * (step(0.02, 0.10, d.y) * step(0.26, 0.14, d.y)) * 0.6
}

fn shade(sc: &Scene, p: V, rd: V, i: usize, j: usize) -> V {
    let e = 0.0022; let h = [v(1.0, -1.0, -1.0), v(-1.0, -1.0, 1.0), v(-1.0, 1.0, -1.0), v(1.0, 1.0, 1.0)];
    let mut n = v(0.0, 0.0, 0.0); for k in h { n = n + k * sc.d(p + k * e); } let n = unit(n);
    let m = paint(sc, &sc.objs[i].groups[j], p);
    let key = unit(v(-0.50, 0.78, -0.62)); let rim = unit(v(0.62, 0.46, 0.66)); let view = -rd;
    let mut sh = 1.0f32; let mut t = 0.03; for _ in 0..22 { let d = sc.d(p + n * 0.012 + key * t); sh = sh.min(sat(0.5 + 0.5 * d / (0.075 * t))); if sh < 0.01 { break; } t += d.clamp(0.025, 0.20); if t > 2.6 { break; } }
    let sh = sh * sh * (3.0 - 2.0 * sh);
    let mut ao = 0.0; let mut w = 1.0; for k in 1..6 { let r = 0.035 * k as f32 * (1.0 + 0.3 * k as f32); ao += w * (r - sc.d(p + n * r)).max(0.0) / r; w *= 0.62; } let ao = sat(1.0 - 0.52 * ao);
    let nl = dot(n, key); let wrap = 0.28 * m.fuzz; let kd = sat((nl + wrap) / (1.0 + wrap)) * mix(sh, 1.0, 0.0);
    let fr = (1.0 - sat(dot(n, view))).powi(4);
    let up = 0.5 + 0.5 * n.y;
    let mut light = v(2.55, 2.28, 1.95) * kd + mixv(v(0.34, 0.22, 0.20), v(0.42, 0.50, 0.78), up) * (0.85 * ao);
    let back = sat(dot(n, rim) + 0.15) * ao; light = light + v(0.55, 0.80, 1.35) * (back * 0.9);
    for (q, c, r) in &sc.lights { let to = *q - p; let d2 = dot(to, to); if d2 > 0.0 { light = light + *c * (r * sat(dot(n, unit(to)) * 0.7 + 0.3) / (d2 + 0.03) * ao.max(0.3)).min(3.0); } }
    let mut c = m.c * light * (1.0 - 0.85 * m.metal);
    let hv = unit(key + view); let spec = sat(dot(n, hv)).powf(m.sharp) * m.gloss * sh * (nl > 0.0) as u8 as f32;
    let rv = unit(rim + view); let spec2 = sat(dot(n, rv)).powf(m.sharp * 0.6) * m.gloss * 0.5;
    let tint = mixv(v(1.0, 1.0, 1.0), m.c, m.metal);
    c = c + tint * v(1.0, 0.94, 0.85) * (spec * 1.9) + tint * v(0.6, 0.8, 1.2) * spec2;
    let refl = sky(rd - n * (2.0 * dot(rd, n)));
    c = c + tint * refl * ((m.metal * 0.85 + (1.0 - m.metal) * m.gloss * (0.05 + 0.75 * fr)) * (0.35 + 0.65 * ao));
    c = c + mixv(m.c, v(0.75, 0.85, 1.1), 0.5) * (fr * m.fuzz * 0.75 * ao);
    c + m.c * (m.glow * (0.75 + 0.45 * sat(dot(n, view))))
}

fn tone(c: V) -> [f32; 3] {
    let f = |x: f32| { let x = x.max(0.0) * 0.78; let y = (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14); sat(y).powf(1.0 / 2.2) };
    [f(c.x), f(c.y), f(c.z)]
}

fn trace(sc: &Scene, eye: V, rd: V, far: f32) -> Option<V> {
    // straight past everything?
    if !sc.objs.iter().any(|o| { let q = o.c - eye; let t = dot(q, rd); t > 0.0 && dot(q, q) - t * t < o.r * o.r }) { return None; }
    let mut t = 0.5; for _ in 0..150 { let (d, i, j) = sc.map(eye + rd * t); if d < 0.0009 * t.min(3.0) && i != usize::MAX { return Some(shade(sc, eye + rd * t, rd, i, j)); } t += (d * 0.82).max(0.0006); if t > far { break; } }
    None
}

fn picture(sc: &Scene, cam: &Cam, w: usize, h: usize, aa: usize) -> Vec<u8> {
    let next = AtomicUsize::new(0); let rows: Vec<std::sync::Mutex<Vec<u8>>> = (0..h).map(|_| std::sync::Mutex::new(vec![])).collect();
    let workers = std::env::var("THREADS").ok().and_then(|s| s.parse().ok()).unwrap_or(3);
    std::thread::scope(|s| { for _ in 0..workers { s.spawn(|| loop {
        let y = next.fetch_add(1, Ordering::Relaxed); if y >= h { break; }
        let mut row = Vec::with_capacity(w * 4);
        for x in 0..w {
            let (mut c, mut a) = ([0.0f32; 3], 0.0f32);
            for j in 0..aa { for i in 0..aa {
                let (u, q) = (x as f32 + (i as f32 + 0.5) / aa as f32, y as f32 + (j as f32 + 0.5) / aa as f32);
                if let Some(k) = trace(sc, cam.eye, cam.ray(u, q), 24.0) { let k = tone(k); for z in 0..3 { c[z] += k[z]; } a += 1.0; }
            } }
            let n = (aa * aa) as f32; for z in 0..3 { row.push((if a > 0.0 { c[z] / a } else { 0.0 } * 255.0 + 0.5) as u8); } row.push((a / n * 255.0 + 0.5) as u8);
        }
        *rows[y].lock().unwrap() = row;
    }); } });
    rows.into_iter().flat_map(|r| r.into_inner().unwrap()).collect()
}

fn camera(w: f32, h: f32) -> Cam {
    let eye = v(0.0, 1.12, 0.0); let z = unit(v(-0.045, -0.205, 1.0)); let x = unit(cross(v(0.0, 1.0, 0.0), z)); let y = cross(z, x);
    Cam { eye, x, y, z, f: w * 0.665, cx: w * 0.5, cy: h * 0.5 - w * 0.058 }
}

fn main() {
    let a: Vec<String> = std::env::args().collect(); let n = |i: usize| a[i].parse::<usize>().unwrap();
    let only: Option<usize> = std::env::var("ONLY").ok().and_then(|s| s.parse().ok());
    let mut out = vec![];
    if a[1] == "gifts" {
        let (size, frames, aa) = (n(2), n(3), n(4));
        for k in 0..4u8 { for i in 0..frames {
            let t = i as f32 / frames as f32; let base = Frame { o: v(0.0, 0.0, 3.0), x: v(1.0, 0.0, 0.0), y: v(0.0, 1.0, 0.0), z: v(0.0, 0.0, 1.0), s: 1.0 };
            let q = base.at(v(0.0, 0.0, 0.0), t * TAU, 0.45 + 0.30 * (t * TAU).sin(), 0.30 * (t * TAU).cos()); let h = 0.16;
            let g = vec![Group::new(Mat::Gift(k), 0.0, q, (0.0, 0.0), vec![Prim::Block { f: q, h: v(h, h, h), r: 0.018 }]),
                Group::new(Mat::Gift(k + 10), 0.02, q, (0.0, 0.0), [-1.0f32, 1.0].iter().map(|z| Prim::Ring { f: q.at(v(0.0, h + 0.035, 0.05 * z), 0.9 * z, 0.0, 0.35 * z), big: 0.052, small: 0.020 }).collect())];
            let sc = Scene { objs: vec![obj(g)], t: Tables::new(), lights: vec![] };
            let cam = Cam { eye: v(0.0, 0.0, 0.0), x: v(1.0, 0.0, 0.0), y: v(0.0, 1.0, 0.0), z: v(0.0, 0.0, 1.0), f: size as f32 * 4.3, cx: size as f32 * 0.5, cy: size as f32 * 0.5 };
            out.extend(picture(&sc, &cam, size, size, aa));
        } }
        std::fs::write(&a[5], out).unwrap(); return;
    }
    let (w, h, frames, aa) = (n(2), n(3), n(4), n(5)); let cam = camera(w as f32, h as f32); let mut noses = vec![];
    for i in 0..frames {
        let (sc, nose) = scene(i as f32 / frames as f32, a[1] == "wave", cam.eye); let p = cam.see(nose); noses.push(format!("[{:.1}, {:.1}]", p.0, p.1));
        if only.is_some_and(|o| o != i) { continue; }
        out.extend(picture(&sc, &cam, w, h, aa));
    }
    let f = path(0.0, 0.0); let p = |q: V| { let s = cam.see(f.out(q)); format!("[{:.1}, {:.1}]", s.0, s.1) };
    println!("{{\"noses\": [{}], \"anchor\": {}, \"trail\": {}}}", noses.join(", "), p(v(-0.45, -0.80, -0.46)), p(v(-1.70, -0.52, 0.0)));
    std::fs::write(&a[6], out).unwrap();
}
