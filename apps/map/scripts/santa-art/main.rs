// Santa, his sleigh and nine reindeer as modelling clay, sculpted from distance fields and ray marched to sprites.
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

/// How far a thumb pressed the clay in, with the lines of its skin. At most one in a cell of a third of a unit.
fn thumb(l: V) -> f32 {
    let cell = 0.34; let g = l * (1.0 / cell); let i = v(g.x.floor(), g.y.floor(), g.z.floor()); let (x, y, z) = (i.x as i32, i.y as i32, i.z as i32);
    if hash(x + 31, y + 17, z + 5) < 0.55 { return 0.0; }
    let c = i + v(0.36 + 0.28 * hash(x, y, z), 0.36 + 0.28 * hash(y, z, x), 0.36 + 0.28 * hash(z, x, y)); let e = g - c; let r = len(v(e.x * 1.3, e.y, e.z));
    if r > 0.36 { return 0.0; }
    // the lines bend round a point beside the print
    let fade = step(0.36, 0.18, r); let far = len(e + v(0.42, 0.55, 0.30)); fade * (((far * cell / 0.024 + noise(g * 2.6) * 1.8) * TAU).sin() * 0.0010 - 0.0042)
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
enum Mat { Hide(u8), Muzzle, Antler, Hoof, Nose, RedNose, Eye, Tail, Gold, Paint, Cloth, Fleece, Skin, Beard, Mouth, Leather, Glove, Sack, Rope, Seat, Lamp, Gift(u8), Cane, Teddy, Knit(u8), KnitEnd(u8) }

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

/// `boil` moves the dents a little from pose to pose, as when somebody touched the clay in between.
struct Scene { objs: Vec<Obj>, t: Tables, lights: Vec<(V, V, f32)>, boil: V }

const HALF: f32 = 0.52;
impl Scene {
    fn shell(&self, q: V) -> f32 {
        let wide = 1.0 + 0.16 * q.y; let z = q.z / wide;
        let side = self.t.side.at(q.x, q.y); let round = 0.05;
        let (a, b) = (side + round, z.abs() - HALF + round);
        let body = a.max(b).min(0.0) + (a.max(0.0).powi(2) + b.max(0.0).powi(2)).sqrt() - round;
        let hole = self.t.inner.at(q.x, q.y).max(z.abs() - HALF + 0.09);
        // raised gold: the rim and a scroll
        let raise = 0.034 * step(-0.115, -0.075, side) + 0.026 * step(0.050, 0.022, self.t.scroll.at(q.x, q.y));
        smax(body, -hole, 0.03) - raise * step(HALF - 0.085, HALF - 0.030, z.abs())
    }
    fn prim(&self, g: &Prim, p: V) -> f32 {
        match g {
            Prim::Cone { a, b, ra, rb } => cone(p, *a, *b, *ra, *rb),
            Prim::Ell { f, r } => { let q = f.inn(p); let i = v(1.0 / r.x, 1.0 / r.y, 1.0 / r.z); let a = q * i; let k0 = len(a); let k1 = len(a * i); if k1 < 1e-6 { return -r.x.min(r.y).min(r.z) * f.s; } k0 * (k0 - 1.0) / k1 * f.s }
            Prim::Ring { f, big, small } => { let q = f.inn(p); let a = (q.y * q.y + q.z * q.z).sqrt() - big; ((a * a + q.x * q.x).sqrt() - small) * f.s }
            Prim::Block { f, h, r } => { let q = f.inn(p); let a = v(q.x.abs() - h.x + r, q.y.abs() - h.y + r, q.z.abs() - h.z + r); (len(v(a.x.max(0.0), a.y.max(0.0), a.z.max(0.0))) + a.x.max(a.y).max(a.z).min(0.0) - r) * f.s }
            Prim::Shell(f) => self.shell(f.inn(p)) * f.s * 0.92,
            Prim::Runner(f) => { let q = f.inn(p); let a = self.t.runner.at(q.x, q.y); let b = q.z.abs() - 0.46; let flat = (a * a + b * b).sqrt() - 0.066; flat * f.s }
            Prim::Cushion(f) => { let q = f.inn(p); let a = v((q.x + 0.42).abs() - 0.42, (q.y - 0.02).abs() - 0.12, q.z.abs() - 0.36); (len(v(a.x.max(0.0), a.y.max(0.0), a.z.max(0.0))) - 0.07) * f.s }
        }
    }
    fn group(&self, g: &Group, p: V) -> f32 {
        let mut d = 1e9f32;
        for (i, q) in g.prims.iter().enumerate() { let e = self.prim(q, p); d = if i == 0 { e } else { smin(d, e, g.k) }; }
        if g.rough.1 > 0.0 && d < 0.09 {
            let l = g.frame.inn(p); let q = l * g.rough.0 + self.boil;
            // hands were here: soft dents, and now and then a thumb
            d -= (noise(q) * 0.65 + noise(q * 2.2) * 0.35 - 0.5) * 2.0 * g.rough.1 + thumb(l) * g.frame.s;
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

/// One reindeer in mid-gallop, short legged and round. Local x is forward, y up, z to the far side. `who` 0 is Rudolph.
fn deer(f: Frame, t: f32, who: usize, view: V) -> (Obj, V) {
    let red = who == 0;
    let w = (t * TAU).sin(); let w2 = (t * TAU + 1.1).sin();
    let f = f.at(v(0.0, 0.055 * w, 0.0), 0.0, 0.08 * w2, 0.0);
    let deg = PI / 180.0; let o = |p: V| f.out(p); let s = f.s;
    let mut hide = vec![
        cap(o(v(0.24, 0.02, 0.0)), o(v(-0.26, 0.02, 0.0)), 0.250 * s, 0.245 * s),
        ball(&f, v(-0.02, -0.06, 0.0), v(0.38, 0.245, 0.255)),
    ];
    let nod = 0.09 * (t * TAU + 2.4).sin();
    let neck = f.at(v(0.32, 0.14, 0.0), 0.0, 58.0 * deg + nod, 0.0);
    // each looks its own way; most have seen us
    let look = f.inn(view); let yaw = (-look.z).atan2(look.x) * [0.42f32, 0.55, 0.34, 0.30, 0.50, 0.58, 0.40, 0.36, 0.52][who];
    let head = neck.at(v(0.40, 0.0, 0.0), yaw, -52.0 * deg - nod * 0.6, 0.0);
    hide.push(cap(neck.out(v(0.0, 0.0, 0.0)), neck.out(v(0.36, 0.0, 0.0)), 0.170 * s, 0.125 * s));
    hide.push(ball(&head, v(0.03, 0.03, 0.0), v(0.185, 0.165, 0.165)));
    let mut hoof = vec![];
    // legs: a rotary gallop, stretched out behind and folded on the way forward
    for (front, z, ph) in [(true, -0.130, 0.02), (true, 0.130, 0.14), (false, -0.130, 0.50), (false, 0.130, 0.62)] {
        let a = TAU * (t + ph); let sw = a.sin(); let fold = a.cos().max(0.0);
        let dir = |q: f32| v((q * deg).sin(), -(q * deg).cos(), 0.0);
        let (p0, up, lo) = if front { let up = 14.0 + 52.0 * sw; (v(0.24, -0.12, z), up, up - 8.0 - 82.0 * fold) } else { let up = 4.0 + 50.0 * sw; (v(-0.26, -0.10, z), up, up - 14.0 - 60.0 * fold) };
        let p1 = p0 + dir(up) * 0.17; let p2 = p1 + dir(lo) * 0.16; let p3 = p2 + dir(lo + 6.0) * 0.055;
        hide.push(cap(o(p0), o(p1), 0.115 * s, 0.076 * s)); hide.push(cap(o(p1), o(p2), 0.074 * s, 0.060 * s));
        hoof.push(cap(o(p2 + dir(lo) * 0.02), o(p3), 0.066 * s, 0.076 * s));
    }
    for z in [-1.0f32, 1.0] { hide.push(Prim::Ell { f: head.at(v(-0.07, 0.10, 0.175 * z), -0.5 * z, 0.25, 0.75 * z), r: v(0.050, 0.040, 0.115) }); }
    let mut horn = vec![];
    for z in [-1.0f32, 1.0] {
        let q = |x: f32, y: f32, c: f32| head.out(v(-0.03 + x, 0.15 + y, (0.075 + c) * z));
        for (a, b) in [(q(0.0, 0.0, 0.0), q(-0.05, 0.15, 0.07)), (q(-0.05, 0.15, 0.07), q(-0.03, 0.31, 0.10)), (q(-0.04, 0.13, 0.06), q(0.10, 0.23, 0.12)), (q(-0.045, 0.21, 0.08), q(-0.16, 0.30, 0.14))] { horn.push(cap(a, b, 0.036 * s, 0.030 * s)); }
    }
    let at = if red { v(0.405, 0.020, 0.0) } else { v(0.385, 0.020, 0.0) };
    let ring = neck.at(v(0.10, 0.0, 0.0), 0.0, 0.0, 0.0); let clay = (11.0, 0.0075 * s);
    let back = neck.out(v(0.10, 0.17, -0.06)); let flow = f.at(f.inn(back), 0.22, 2.75 + 0.14 * w2, 0.0);
    let k = (who % 4) as u8;
    let mut groups = vec![
        Group::new(Mat::Hide(if red { 0 } else { 1 + (who % 3) as u8 }), 0.060 * s, f, clay, hide),
        Group::new(Mat::Muzzle, 0.03 * s, head, clay, vec![ball(&head, v(0.235, -0.045, 0.0), v(0.150, 0.120, 0.150))]),
        Group::new(Mat::Tail, 0.03 * s, f, clay, vec![ball(&f, v(-0.51, 0.13 + 0.02 * w, 0.0), v(0.090, 0.085, 0.080)), ball(&f, v(-0.56, 0.18 + 0.03 * w, 0.0), v(0.060, 0.060, 0.055))]),
        Group::new(Mat::Antler, 0.030 * s, f, (16.0, 0.004 * s), horn),
        Group::new(Mat::Hoof, 0.0, f, (11.0, 0.004 * s), hoof),
        Group::new(if red { Mat::RedNose } else { Mat::Nose }, 0.0, head, (0.0, 0.0), vec![ball(&head, at, if red { v(0.092, 0.088, 0.092) } else { v(0.056, 0.050, 0.066) })]),
        // a knitted scarf, its end in the wind, and one strap for the reins with a bell
        Group::new(Mat::Knit(k), 0.0, ring, (16.0, 0.006 * s), vec![Prim::Ring { f: ring, big: 0.150, small: 0.062 }]),
        Group::new(Mat::KnitEnd(k), 0.02 * s, flow, (16.0, 0.006 * s), vec![Prim::Block { f: flow.at(v(0.15, 0.0, 0.0), 0.0, 0.10 * w, 0.0), h: v(0.17, 0.026, 0.062), r: 0.025 }]),
        Group::new(Mat::Leather, 0.0, f, (0.0, 0.0), vec![Prim::Ring { f: f.at(v(-0.04, -0.015, 0.0), 0.0, 0.0, 0.0), big: 0.268, small: 0.024 }]),
        Group::new(Mat::Gold, 0.0, f, (0.0, 0.0), vec![ball(&f, v(-0.04, 0.19, -0.215), v(0.050, 0.050, 0.050))]),
    ];
    for z in [-1.0f32, 1.0] { groups.push(eye(&head, v(0.135, 0.150, 0.064 * z), 0.074, view, 0.60)); }
    (obj(groups), head.out(at))
}
/// A white bead with a dark pupil. It looks where the head points (`at_us` 0) or at the camera (1).
fn eye(head: &Frame, c: V, r: f32, view: V, at_us: f32) -> Group { let o = head.out(c); let x = unit(mixv(head.x, unit(view - o), at_us)); let z = unit(cross(x, head.y)); let e = Frame { o, x, y: cross(z, x), z, s: head.s }; Group::new(Mat::Eye, 0.0, e, (0.0, 0.0), vec![Prim::Ell { f: e, r: v(r, r, r) }]) }


fn sleigh(f: Frame, wave: Option<f32>, t: f32, view: V) -> (Vec<Obj>, [V; 2], V) {
    let o = |x: f32, y: f32, z: f32| f.out(v(x, y, z)); let s = f.s;
    let mut out = vec![];
    let mut struts = vec![];
    for z in [-1.0f32, 1.0] { for x in [-0.86f32, 0.0, 0.80] { struts.push(cap(o(x, -0.77, 0.46 * z), o(x * 0.9, -0.34, 0.40 * z), 0.050 * s, 0.062 * s)); } }
    for x in [0.80f32, -0.86] { struts.push(cap(o(x, -0.62, -0.46), o(x, -0.62, 0.46), 0.036 * s, 0.036 * s)); }
    let mut knobs = vec![]; let mut lamps = vec![]; let mut caps = vec![];
    for z in [-1.0f32, 1.0] {
        lamps.push(ball(&f, v(1.29, 1.135, 0.44 * z), v(0.088, 0.105, 0.088)));
        for a in 0..4 { let (y, x) = (a as f32 * PI * 0.5 + 0.5).sin_cos(); caps.push(cap(o(1.29 + 0.090 * x, 1.04, 0.44 * z + 0.090 * y), o(1.29 + 0.080 * x, 1.235, 0.44 * z + 0.080 * y), 0.016 * s, 0.016 * s)); }
        caps.push(cap(o(1.29, 1.00, 0.44 * z), o(1.29, 1.02, 0.44 * z), 0.080 * s, 0.092 * s)); caps.push(cap(o(1.29, 1.240, 0.44 * z), o(1.29, 1.31, 0.44 * z), 0.082 * s, 0.020 * s));
        knobs.push(ball(&f, v(-1.36, 1.05, 0.52 * z), v(0.095, 0.095, 0.095)));
    }
    out.push(obj(vec![
        Group::new(Mat::Paint, 0.0, f, (7.0, 0.008 * s), vec![Prim::Shell(f)]),
        Group::new(Mat::Gold, 0.03 * s, f, (10.0, 0.006 * s), { let mut q = vec![Prim::Runner(f)]; q.extend(struts); q }),
        Group::new(Mat::Seat, 0.0, f, (9.0, 0.006 * s), vec![Prim::Cushion(f), Prim::Block { f: f.at(v(-1.02, 0.56, 0.0), 0.0, -0.30, 0.0), h: v(0.09, 0.46, 0.40), r: 0.07 }]),
        Group::new(Mat::Lamp, 0.0, f, (0.0, 0.0), lamps), Group::new(Mat::Leather, 0.0, f, (12.0, 0.004 * s), caps),
        Group::new(Mat::Gold, 0.0, f, (12.0, 0.004 * s), knobs),
    ]));
    // the sack and what looks out of it
    let sk = f.at(v(-0.70, 0.70, 0.10), 0.0, 0.16, 0.0); let clay = (8.0, 0.010 * s);
    let bx = |x: f32, y: f32, z: f32, yaw: f32, tilt: f32, h: f32| Prim::Block { f: f.at(v(x, y, z), yaw, tilt, 0.12), h: v(h, h, h), r: 0.038 };
    out.push(obj(vec![
        Group::new(Mat::Sack, 0.16 * s, sk, clay, vec![ball(&sk, v(0.0, 0.02, 0.0), v(0.45, 0.46, 0.43)), ball(&sk, v(-0.05, 0.34, 0.0), v(0.33, 0.30, 0.33)), cap(sk.out(v(-0.08, 0.50, 0.0)), sk.out(v(-0.12, 0.70, 0.0)), 0.20 * s, 0.27 * s)]),
        Group::new(Mat::Rope, 0.0, sk, (0.0, 0.0), vec![Prim::Ring { f: Frame { x: sk.dir(unit(v(-0.15, 1.0, 0.0))), y: sk.dir(unit(v(1.0, 0.15, 0.0))), z: sk.z, o: sk.out(v(-0.09, 0.55, 0.0)), s }, big: 0.220, small: 0.036 }]),
    ]));
    for (k, p) in [(0u8, (-1.06, 1.46, 0.02, 0.5, 0.35, 0.155)), (1, (-0.62, 1.40, 0.26, -0.3, -0.25, 0.135)), (2, (-1.02, 0.86, -0.36, 0.25, 0.18, 0.155)), (3, (0.52, 0.08, -0.22, 0.4, 0.0, 0.165)), (1, (0.62, 0.02, 0.20, -0.2, 0.05, 0.150))] {
        let q = f.at(v(p.0, p.1, p.2), p.3, p.4, 0.12);
        out.push(obj(vec![Group::new(Mat::Gift(k), 0.0, q, (11.0, 0.006 * s), vec![bx(p.0, p.1, p.2, p.3, p.4, p.5)]),
            Group::new(Mat::Gift(k + 10), 0.02, q, (0.0, 0.0), [-1.0f32, 1.0].iter().map(|z| Prim::Ring { f: q.at(v(0.0, p.5 + 0.035, 0.055 * z), 0.9 * z, 0.0, 0.35 * z), big: 0.050, small: 0.026 }).collect())]));
    }
    out.push(obj(vec![Group::new(Mat::Cane, 0.03 * s, f, (12.0, 0.004 * s), { let g = |x: f32, y: f32| o(-0.98 - x, 1.36 + y, 0.26); vec![cap(g(-0.05, -0.55), g(0.03, 0.26), 0.050 * s, 0.050 * s), cap(g(0.03, 0.26), g(0.09, 0.36), 0.050 * s, 0.050 * s), cap(g(0.09, 0.36), g(0.19, 0.36), 0.050 * s, 0.050 * s), cap(g(0.19, 0.36), g(0.23, 0.27), 0.050 * s, 0.050 * s)] })]));
    let look = f.inn(view); let to = (-look.z).atan2(look.x); // yaw of the viewer in the sleigh's frame
    // a teddy bear holds on to the rim of the sack
    let tb = f.at(v(-0.76, 1.50 + 0.012 * (t * TAU + 2.0).sin(), -0.20), to * 0.92, 0.02, 0.06 * (t * TAU + 1.0).sin());
    out.push(obj(vec![
        Group::new(Mat::Teddy, 0.03 * s, tb, (13.0, 0.006 * s), vec![ball(&tb, v(0.0, 0.0, 0.0), v(0.135, 0.125, 0.145)), ball(&tb, v(-0.01, 0.110, -0.110), v(0.034, 0.055, 0.055)), ball(&tb, v(-0.01, 0.110, 0.110), v(0.034, 0.055, 0.055)),
            ball(&tb, v(-0.03, -0.17, 0.0), v(0.11, 0.12, 0.12)), ball(&tb, v(0.10, -0.15, -0.14), v(0.055, 0.050, 0.050)), ball(&tb, v(0.10, -0.15, 0.14), v(0.055, 0.050, 0.050))]),
        Group::new(Mat::Muzzle, 0.0, tb, (0.0, 0.0), vec![ball(&tb, v(0.115, -0.035, 0.0), v(0.058, 0.050, 0.062))]),
        Group::new(Mat::Nose, 0.0, tb, (0.0, 0.0), vec![ball(&tb, v(0.170, -0.018, 0.0), v(0.020, 0.018, 0.024)), ball(&tb, v(0.122, 0.030, -0.048), v(0.018, 0.021, 0.018)), ball(&tb, v(0.122, 0.030, 0.048), v(0.018, 0.021, 0.018))]),
    ]));

    // Santa: he sits half turned to us; the near hand waves or holds the reins, the far one always holds them
    let body = f.at(v(0.12, 0.24, 0.0), to * 0.34, -0.04, 0.0);
    let big = 1.46; let bob = (t * TAU).sin();
    let hd = f.at(v(0.16, 1.24 + 0.012 * bob, 0.0), to * 0.84, 0.05, 0.08 * bob * if wave.is_some() { 1.0 } else { 0.4 }); let hd = Frame { s: s * big, ..hd };
    let b = |x: f32, y: f32, z: f32| body.out(v(x, y, z)); let h = |x: f32, y: f32, z: f32| hd.out(v(x, y, z));
    let hold = o(0.82, 0.78, 0.16); let far_sh = b(0.0, 0.52, 0.30); let far_el = b(0.24, 0.34, 0.42);
    let near_sh = b(0.02, 0.52, -0.31);
    let (near_el, near_hand) = match wave {
        Some(w) => { let a = 0.38 * (w * TAU * 2.0).sin(); let e = b(0.50, 0.42, -0.55); (e, e + (body.y * (0.47 * (a + 0.40).cos()) + body.x * (0.47 * (a + 0.40).sin()) + body.z * -0.12) * s) }
        None => (b(0.22, 0.34, -0.42), o(0.74, 0.76, -0.22)),
    };
    let mitten = |hand: V, from: V, up: V| { let d = unit(hand - from); let side = unit(cross(d, up)); vec![cap(hand - d * 0.02, hand + d * (0.13 * s), 0.108 * s, 0.112 * s), cap(hand + side * (0.06 * s), hand + side * (0.145 * s) + d * (0.075 * s), 0.052 * s, 0.050 * s)] };
    let cuff = |hand: V, from: V| { let d = unit(hand - from); cap(hand - d * (0.13 * s), hand - d * (0.07 * s), 0.126 * s, 0.126 * s) };
    let mut mittens = mitten(hold, far_el, f.y); mittens.extend(mitten(near_hand, near_el, if wave.is_some() { body.z } else { body.x }));
    let wind = 0.06 * bob; let wind2 = 0.06 * (t * TAU + 1.3).sin();
    let tip1 = h(-0.16, 0.48, 0.02); let tip2 = tip1 + (f.x * -0.30 + f.y * (0.00 + wind)) * s; let tip3 = tip2 + (f.x * -0.20 + f.y * (-0.20 + wind2)) * s;
    let clay = (7.0, 0.010 * s); let neck = Frame { x: body.dir(unit(v(0.10, 1.0, 0.0))), y: body.x, z: body.z, o: b(0.02, 0.66, 0.0), s };
    let end = Frame { x: body.dir(unit(v(0.20, -1.0, 0.0))), y: body.dir(unit(v(1.0, 0.20, 0.0))), z: body.z, o: b(0.315, 0.60, -0.17), s };
    out.push(obj(vec![
        Group::new(Mat::Cloth, 0.11 * s, body, clay, vec![
            ball(&body, v(0.0, 0.20, 0.0), v(0.41, 0.42, 0.42)), ball(&body, v(-0.02, 0.48, 0.0), v(0.31, 0.30, 0.35)),
            cap(near_sh, near_el, 0.165 * s, 0.135 * s), cap(near_el, near_hand, 0.135 * s, 0.108 * s),
            cap(far_sh, far_el, 0.165 * s, 0.138 * s), cap(far_el, hold, 0.138 * s, 0.108 * s),
            cap(o(0.20, 0.16, -0.15), o(0.64, 0.14, -0.17), 0.165 * s, 0.135 * s), cap(o(0.20, 0.16, 0.17), o(0.64, 0.14, 0.17), 0.165 * s, 0.135 * s)]),
        Group::new(Mat::Fleece, 0.03 * s, body, (13.0, 0.012 * s), vec![cuff(near_hand, near_el), cuff(hold, far_el)]),
        Group::new(Mat::Knit(1), 0.0, neck, (15.0, 0.008 * s), vec![Prim::Ring { f: neck, big: 0.245, small: 0.098 }]),
        Group::new(Mat::KnitEnd(1), 0.0, end, (15.0, 0.008 * s), vec![Prim::Block { f: end.at(v(0.17, 0.0, 0.0), 0.0, 0.05 * bob, 0.0), h: v(0.21, 0.040, 0.095), r: 0.036 }]),
        Group::new(Mat::Leather, 0.0, body, (0.0, 0.0), vec![Prim::Ring { f: Frame { x: body.y, y: body.x, z: body.z, o: b(0.0, 0.15, 0.0), s }, big: 0.405, small: 0.050 }]),
        Group::new(Mat::Gold, 0.0, body, (0.0, 0.0), vec![Prim::Ring { f: body.at(v(0.445, 0.15, 0.0), 0.0, 0.0, 0.0), big: 0.070, small: 0.026 }]),
        Group::new(Mat::Glove, 0.04 * s, body, (11.0, 0.007 * s), mittens),
    ]));
    let s = s * big; // a big head reads from far away
    let mut curls = vec![ball(&hd, v(0.050, -0.225, 0.0), v(0.170, 0.170, 0.215)), ball(&hd, v(-0.09, -0.10, 0.0), v(0.150, 0.150, 0.215))];
    for z in [-1.0f32, 1.0] {
        curls.push(cap(h(0.02, 0.02, 0.215 * z), h(0.06, -0.12, 0.205 * z), 0.046 * s, 0.070 * s));
        for (x, y, c, r) in [(0.115, -0.185, 0.190, 0.066), (0.150, -0.285, 0.135, 0.072), (0.150, -0.375, 0.055, 0.070)] { curls.push(ball(&hd, v(x, y, c * z), v(r, r, r))); }
    }
    curls.push(ball(&hd, v(0.195, -0.285, 0.0), v(0.062, 0.062, 0.070)));
    let mut face = vec![]; let mut brow = vec![]; let mut tash = vec![];
    face.push(ball(&hd, v(0.0, 0.035, 0.0), v(0.225, 0.265, 0.230))); face.push(ball(&hd, v(0.268, 0.002, 0.0), v(0.078, 0.074, 0.080)));
    for z in [-1.0f32, 1.0] {
        face.push(ball(&hd, v(0.168, -0.018, 0.124 * z), v(0.084, 0.074, 0.088))); face.push(ball(&hd, v(0.0, 0.0, 0.232 * z), v(0.040, 0.060, 0.036)));
        // a round brow, lifted: glad to see you
        brow.push(cap(h(0.176, 0.219, 0.036 * z), h(0.162, 0.237, 0.078 * z), 0.026 * s, 0.031 * s)); brow.push(cap(h(0.162, 0.237, 0.078 * z), h(0.136, 0.212, 0.128 * z), 0.031 * s, 0.022 * s));
        tash.push(cap(h(0.262, -0.082, 0.022 * z), h(0.205, -0.092, 0.120 * z), 0.046 * s, 0.040 * s)); tash.push(cap(h(0.205, -0.092, 0.120 * z), h(0.150, -0.050, 0.196 * z), 0.040 * s, 0.018 * s));
    }
    out.push(obj(vec![
        Group::new(Mat::Skin, 0.025 * s, hd, (9.0, 0.005 * s), face),
        Group::new(Mat::Beard, 0.030 * s, hd, (12.0, 0.007 * s), curls),
        Group::new(Mat::Beard, 0.020 * s, hd, (12.0, 0.004 * s), tash),
        Group::new(Mat::Beard, 0.0, hd, (14.0, 0.003 * s), brow),
        Group::new(Mat::Mouth, 0.02 * s, hd, (0.0, 0.0), vec![cap(h(0.194, -0.126, -0.104), h(0.234, -0.170, 0.0), 0.030 * s, 0.058 * s), cap(h(0.234, -0.170, 0.0), h(0.194, -0.126, 0.104), 0.058 * s, 0.030 * s)]),
        eye(&hd, v(0.186, 0.108, -0.065), 0.071, view, 0.75), eye(&hd, v(0.186, 0.108, 0.065), 0.067, view, 0.75),
        Group::new(Mat::Cloth, 0.08 * s, hd, clay, vec![ball(&hd, v(-0.045, 0.322, 0.0), v(0.200, 0.140, 0.208)), cap(h(-0.06, 0.37, 0.0), tip1, 0.150 * s, 0.100 * s), cap(tip1, tip2, 0.098 * s, 0.066 * s), cap(tip2, tip3, 0.064 * s, 0.040 * s)]),
        Group::new(Mat::Fleece, 0.02 * s, hd, (13.0, 0.009 * s), vec![Prim::Ring { f: Frame { x: hd.dir(unit(v(-0.34, 1.0, 0.0))), y: hd.dir(unit(v(1.0, 0.34, 0.0))), z: hd.z, o: h(-0.035, 0.268, 0.0), s }, big: 0.198, small: 0.068 }, Prim::Ell { f: Frame { o: tip3, ..hd }, r: v(0.088, 0.088, 0.088) }]),
    ]));
    (out, [hold, near_hand], o(1.29, 1.13, -0.44))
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

fn scene(t: f32, wave: bool, eye: V) -> (Scene, V, V) {
    let (mut objs, hands, lamp) = sleigh(path(0.0, t), if wave { Some(t) } else { None }, t, eye);
    let mut line = vec![path(1.25, t).out(v(0.0, -0.05, 0.0))]; let mut left = vec![hands[0]]; let mut right = vec![if wave { hands[0] } else { hands[1] }];
    let rows = [2.35f32, 3.55, 4.75, 5.95]; let size = 0.86;
    for (i, s) in rows.iter().enumerate() {
        for z in [-0.40f32, 0.40] {
            let mut f = path(*s, t).at(v(0.0, 0.0, z), 0.0, 0.0, 0.0); f.s = size;
            let ph = t + 0.17 * i as f32 + if z > 0.0 { 0.38 } else { 0.0 };
            objs.push(deer(f, ph, 1 + 2 * i + (z > 0.0) as usize, eye).0);
            let side = f.out(v(0.22, 0.24, 0.0)); if z < 0.0 { right.push(side) } else { left.push(side) }
        }
        line.push(path(*s + 0.10, t).out(v(0.0, -0.02, 0.0)));
    }
    let mut f = path(7.15, t); f.s = size; let (r, nose) = deer(f, t + 0.55, 0, eye); objs.push(r);
    line.push(f.out(v(-0.15, 0.02, 0.0)));
    for l in [line, left, right] { objs.push(obj(l.windows(2).map(|w| Group::new(Mat::Rope, 0.0, f, (0.0, 0.0), vec![cap(w[0], w[1], 0.017, 0.017)])).collect())); }
    (Scene { objs, t: Tables::new(), lights: vec![(nose, v(1.0, 0.10, 0.06), 0.30), (lamp, v(1.0, 0.55, 0.20), 0.62)], boil: v((t * 97.0).sin(), (t * 61.0).cos(), (t * 43.0).sin()) * 0.16 }, nose, lamp)
}

/// Colour, gloss (0 matt to 1), sharpness of the gloss, metal, fuzz at the edges, own light.
struct Skin { c: V, gloss: f32, sharp: f32, metal: f32, fuzz: f32, glow: f32 }
fn paint(sc: &Scene, g: &Group, p: V) -> Skin {
    let q = g.frame.inn(p);
    // clay: matt, a little waxy, never quite one colour
    let clay = |c: V| Skin { c: c * (0.90 + 0.20 * noise(q * 7.0)), gloss: 0.10, sharp: 9.0, metal: 0.0, fuzz: 0.28, glow: 0.0 };
    let knit = |k: u8, along: f32, rib: f32| {
        let (a, b) = [(v(0.55, 0.035, 0.030), v(0.90, 0.80, 0.62)), (v(0.055, 0.270, 0.140), v(0.92, 0.82, 0.62)), (v(0.78, 0.42, 0.060), v(0.50, 0.060, 0.040)), (v(0.080, 0.270, 0.400), v(0.90, 0.80, 0.62))][k as usize % 4];
        let c = if along.rem_euclid(1.0) < 0.62 { a } else { b }; let mut m = clay(c * (0.80 + 0.26 * (rib * TAU).sin().abs())); m.fuzz = 0.5; m.gloss = 0.05; m
    };
    match g.mat {
        Mat::Hide(k) => {
            let c = [v(0.40, 0.185, 0.075), v(0.36, 0.165, 0.070), v(0.30, 0.130, 0.055), v(0.43, 0.215, 0.100)][k as usize % 4];
            clay(mixv(c, v(0.70, 0.49, 0.30), step(-0.17, -0.25, q.y) * step(0.36, 0.28, q.x.abs()) * step(-0.36, -0.28, q.y)))
        }
        Mat::Muzzle => { let smile = (q.y + 0.098 - 1.6 * (q.x - 0.31).max(-0.2).powi(2) - 0.9 * q.z * q.z).abs(); clay(if smile < 0.015 && q.x > 0.15 { v(0.16, 0.05, 0.03) } else { v(0.80, 0.60, 0.40) }) }
        Mat::Tail => clay(v(0.92, 0.85, 0.72)),
        Mat::Antler => clay(v(0.66, 0.44, 0.24)),
        Mat::Hoof => clay(v(0.110, 0.060, 0.040)),
        Mat::Nose => Skin { gloss: 0.5, sharp: 30.0, ..clay(v(0.045, 0.026, 0.022)) },
        Mat::RedNose => Skin { c: v(0.95, 0.05, 0.035), gloss: 0.5, sharp: 40.0, metal: 0.0, fuzz: 0.0, glow: 0.95 },
        Mat::Eye => {
            let d = unit(q); let white = step(0.850, 0.872, d.x); let spark = step(0.976, 0.984, dot(d, unit(v(0.90, 0.30, -0.16))));
            Skin { c: mixv(mixv(v(0.96, 0.93, 0.87), v(0.022, 0.014, 0.012), white), v(1.0, 1.0, 1.0), spark), gloss: 0.55, sharp: 60.0, metal: 0.0, fuzz: 0.05, glow: spark * 0.7 + (1.0 - white) * 0.10 }
        }
        Mat::Gold => clay(v(0.80, 0.345, 0.040)),
        Mat::Paint => {
            let wide = 1.0 + 0.16 * q.y; let z = (q.z / wide).abs(); let side = sc.t.side.at(q.x, q.y);
            if z > HALF - 0.04 && (side > -0.092 || sc.t.scroll.at(q.x, q.y) < 0.036) || (side > -0.02 && z > HALF - 0.09) { return clay(v(0.80, 0.345, 0.040)); }
            clay(if z < HALF - 0.085 && side < -0.02 { v(0.25, 0.035, 0.030) } else { v(0.40, 0.020, 0.022) })
        }
        Mat::Seat => clay(v(0.050, 0.200, 0.110)),
        Mat::Cloth => clay(v(0.56, 0.026, 0.026)),
        Mat::Fleece => Skin { fuzz: 0.5, gloss: 0.06, ..clay(v(0.95, 0.90, 0.80)) },
        Mat::Beard => Skin { fuzz: 0.4, gloss: 0.10, ..clay(v(0.96, 0.92, 0.84)) },
        Mat::Skin => {
            let ch = (-(len(v(q.x - 0.23, q.y + 0.020, q.z.abs() - 0.150)) / 0.105).powi(2)).exp(); let ns = (-(len(v(q.x - 0.33, q.y - 0.002, q.z)) / 0.100).powi(2)).exp();
            clay(mixv(v(0.88, 0.50, 0.33), v(0.86, 0.17, 0.11), sat(ch * 1.05 + ns * 0.95)))
        }
        Mat::Mouth => {
            let y = q.y + 0.166 - 4.0 * q.z * q.z; let gap = ((q.z / 0.036).rem_euclid(1.0) - 0.5).abs() > 0.45;
            clay(if y > 0.006 { if gap { v(0.62, 0.52, 0.42) } else { v(0.96, 0.92, 0.82) } } else if y < -0.020 { v(0.95, 0.34, 0.30) } else { v(0.14, 0.012, 0.012) })
        }
        Mat::Leather => clay(v(0.085, 0.045, 0.030)),
        Mat::Glove => clay(v(0.060, 0.270, 0.140)),
        Mat::Sack => {
            // a patch, sewn on
            let (a, b) = ((q.x - 0.02).abs(), (q.y - 0.04).abs()); let near = q.z < 0.0 && a < 0.15 && b < 0.13; let seam = near && (a > 0.125 || b > 0.105) && ((q.x + q.y) * 26.0).rem_euclid(1.0) < 0.55;
            clay(if seam { v(0.90, 0.80, 0.62) } else if near { v(0.62, 0.20, 0.070) } else { v(0.44, 0.255, 0.115) })
        }
        Mat::Teddy => Skin { fuzz: 0.5, ..clay(v(0.60, 0.30, 0.095)) },
        Mat::Rope => clay(v(0.74, 0.47, 0.18)),
        Mat::Lamp => Skin { c: v(1.0, 0.44, 0.075), gloss: 0.2, sharp: 40.0, metal: 0.0, fuzz: 0.0, glow: 1.25 },
        Mat::Cane => { let a = ((q.y * 1.0 + q.x * 0.45 + q.z * 0.3) * 26.0).sin(); clay(if a > 0.0 { v(0.66, 0.035, 0.035) } else { v(0.94, 0.89, 0.80) }) }
        Mat::Knit(k) => { let a = q.z.atan2(q.y) / TAU; knit(k, a * 9.0, a * 34.0) }
        Mat::KnitEnd(k) => knit(k, q.x * 8.0, q.z * 26.0),
        Mat::Gift(n) => {
            let (a, b) = match n % 10 { 0 => (v(0.090, 0.330, 0.480), v(0.94, 0.88, 0.76)), 1 => (v(0.090, 0.340, 0.170), v(0.66, 0.045, 0.040)), 2 => (v(0.78, 0.42, 0.070), v(0.58, 0.040, 0.040)), _ => (v(0.48, 0.150, 0.360), v(0.92, 0.66, 0.24)) };
            let band = q.x.abs() < 0.036 || q.z.abs() < 0.036 && q.y.abs() > 0.0 || n >= 10;
            let dots = ((q.x * 32.0).sin() * (q.y * 32.0).sin() * (q.z * 32.0).cos()).abs() > 0.62;
            clay(if band { b } else if dots { mixv(a, v(0.94, 0.88, 0.76), 0.7) } else { a })
        }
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
    let nl = dot(n, key); let wrap = 0.28 * m.fuzz; let kd = sat((nl + wrap) / (1.0 + wrap)) * mix(sh, 1.0, 0.14); // clay lets a little light through
    let fr = (1.0 - sat(dot(n, view))).powi(4);
    let up = 0.5 + 0.5 * n.y;
    let mut light = v(2.20, 1.86, 1.42) * kd + mixv(v(0.44, 0.27, 0.19), v(0.50, 0.50, 0.62), up) * (0.90 * ao);
    let back = sat(dot(n, rim) + 0.15) * ao; light = light + v(0.62, 0.66, 0.95) * (back * 0.8);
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
    Cam { eye, x, y, z, f: w * 0.665, cx: w * 0.5, cy: h - w * 0.328 }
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
            let g = vec![Group::new(Mat::Gift(k), 0.0, q, (11.0, 0.007), vec![Prim::Block { f: q, h: v(h, h, h), r: 0.040 }]),
                Group::new(Mat::Gift(k + 10), 0.02, q, (0.0, 0.0), [-1.0f32, 1.0].iter().map(|z| Prim::Ring { f: q.at(v(0.0, h + 0.035, 0.05 * z), 0.9 * z, 0.0, 0.35 * z), big: 0.056, small: 0.028 }).collect())];
            let sc = Scene { objs: vec![obj(g)], t: Tables::new(), lights: vec![], boil: v(0.0, 0.0, 0.0) };
            let cam = Cam { eye: v(0.0, 0.0, 0.0), x: v(1.0, 0.0, 0.0), y: v(0.0, 1.0, 0.0), z: v(0.0, 0.0, 1.0), f: size as f32 * 4.3, cx: size as f32 * 0.5, cy: size as f32 * 0.5 };
            out.extend(picture(&sc, &cam, size, size, aa));
        } }
        std::fs::write(&a[5], out).unwrap(); return;
    }
    let (w, h, frames, aa) = (n(2), n(3), n(4), n(5)); let cam = camera(w as f32, h as f32); let (mut noses, mut lamps) = (vec![], vec![]);
    for i in 0..frames {
        let (sc, nose, lamp) = scene(i as f32 / frames as f32, a[1] == "wave", cam.eye); for (list, q) in [(&mut noses, nose), (&mut lamps, lamp)] { let p = cam.see(q); list.push(format!("[{:.1}, {:.1}]", p.0, p.1)); }
        if only.is_some_and(|o| o != i) { continue; }
        out.extend(picture(&sc, &cam, w, h, aa));
    }
    let f = path(0.0, 0.0); let p = |q: V| { let s = cam.see(f.out(q)); format!("[{:.1}, {:.1}]", s.0, s.1) };
    println!("{{\"noses\": [{}], \"lamps\": [{}], \"anchor\": {}, \"trail\": {}}}", noses.join(", "), lamps.join(", "), p(v(-0.45, -0.80, -0.46)), p(v(-1.70, -0.52, 0.0)));
    std::fs::write(&a[6], out).unwrap();
}
