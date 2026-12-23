//! Camera and shadow matrices, column major, clip depth -1 to 1.
use uni_play::Eye;

type M4 = [f32; 16];

fn mul(a: &M4, b: &M4) -> M4 { std::array::from_fn(|i| (0..4).map(|k| a[k * 4 + i % 4] * b[i / 4 * 4 + k]).sum()) }
fn dot(a: [f32; 3], b: [f32; 3]) -> f32 { a[0] * b[0] + a[1] * b[1] + a[2] * b[2] }
fn cross(a: [f32; 3], b: [f32; 3]) -> [f32; 3] { [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]] }

/// Rows of the view rotation: right, up, back.
fn axes(eye: &Eye) -> [[f32; 3]; 3] {
    let ((sh, ch), (sp, cp)) = (eye.heading.sin_cos(), eye.pitch.sin_cos());
    let (right, ahead) = ([ch, -sh, 0.0], [sh * cp, ch * cp, sp]);
    [right, cross(right, ahead), [-ahead[0], -ahead[1], -ahead[2]]]
}

/// View-projection and its inverse. `fov` is the vertical angle.
pub fn camera(eye: &Eye, aspect: f32, near: f32, far: f32) -> (M4, M4) {
    let [r, u, b] = axes(eye);
    let e = eye.pos;
    let view = [r[0], u[0], b[0], 0.0, r[1], u[1], b[1], 0.0, r[2], u[2], b[2], 0.0, -dot(r, e), -dot(u, e), -dot(b, e), 1.0];
    let back = [r[0], r[1], r[2], 0.0, u[0], u[1], u[2], 0.0, b[0], b[1], b[2], 0.0, e[0], e[1], e[2], 1.0];
    let t = 1.0 / (0.5 * eye.fov).tan();
    let (p, q) = ((far + near) / (near - far), 2.0 * far * near / (near - far));
    let project = [t / aspect, 0.0, 0.0, 0.0, 0.0, t, 0.0, 0.0, 0.0, 0.0, p, -1.0, 0.0, 0.0, q, 0.0];
    let unproject = [aspect / t, 0.0, 0.0, 0.0, 0.0, 1.0 / t, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0 / q, 0.0, 0.0, -1.0, p / q];
    (mul(&project, &view), mul(&back, &unproject))
}

/// Orthographic light box of `size` metres around `centre`, moved in whole shadow pixels so edges do not crawl.
pub fn shadow(light: [f32; 3], centre: [f32; 3], size: f32, pixels: f32) -> M4 {
    // A light at the horizon would stretch shadows without end.
    let mut l = [light[0], light[1], light[2].max(0.06)];
    let n = dot(l, l).sqrt();
    l = l.map(|v| v / n);
    let h = l[0].hypot(l[1]).max(1e-6);
    let right = [l[1] / h, -l[0] / h, 0.0];
    let up = cross(l, right);
    let step = size / pixels;
    let snap = |v: f32| (v / step).floor() * step;
    let (cx, cy, cz) = (snap(dot(right, centre)), snap(dot(up, centre)), dot(l, centre));
    let (s, depth) = (2.0 / size, 1.0 / 600.0);
    [
        right[0] * s, up[0] * s, -l[0] * depth, 0.0, right[1] * s, up[1] * s, -l[1] * depth, 0.0, right[2] * s, up[2] * s, -l[2] * depth, 0.0,
        -cx * s, -cy * s, cz * depth, 1.0,
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn apply(m: &M4, v: [f32; 3]) -> [f32; 4] { std::array::from_fn(|i| m[i] * v[0] + m[4 + i] * v[1] + m[8 + i] * v[2] + m[12 + i]) }

    #[test]
    fn camera_looks_where_it_heads() {
        // Facing east: a point to the east is centred, one to the south is on the right, one above is up.
        let eye = Eye { pos: [10.0, 20.0, 2.0], heading: std::f32::consts::FRAC_PI_2, pitch: 0.0, fov: 1.0 };
        let (m, back) = camera(&eye, 1.5, 0.1, 5000.0);
        let c = apply(&m, [60.0, 20.0, 2.0]);
        assert!(c[3] > 49.9 && (c[0] / c[3]).abs() < 1e-5 && (c[1] / c[3]).abs() < 1e-5);
        assert!(apply(&m, [60.0, 10.0, 2.0])[0] > 0.0 && apply(&m, [60.0, 20.0, 9.0])[1] > 0.0);
        let (near, far) = (apply(&m, [10.1, 20.0, 2.0]), apply(&m, [5010.0, 20.0, 2.0]));
        assert!((near[2] / near[3] + 1.0).abs() < 1e-3 && (far[2] / far[3] - 1.0).abs() < 1e-3);
        let p = apply(&m, [40.0, 25.0, 7.0]);
        let q = apply(&back, [p[0] / p[3], p[1] / p[3], p[2] / p[3]]);
        for (a, b) in [40.0, 25.0, 7.0].iter().zip(q) { assert!((a - b / q[3]).abs() < 0.1, "{a} {}", b / q[3]); }
    }

    #[test]
    fn shadow_box_is_centred_steady_and_ordered() {
        let light = [0.4, -0.6, 0.7];
        let m = shadow(light, [100.0, 50.0, 3.0], 160.0, 2048.0);
        let c = apply(&m, [100.0, 50.0, 3.0]);
        assert!(c[0].abs() < 0.002 && c[1].abs() < 0.002);
        assert!(apply(&m, [100.0, 50.0, 30.0])[2] < c[2], "higher things are nearer the light");
        // A step of the player moves the box by whole pixels.
        let moved = shadow(light, [100.013, 50.02, 3.0], 160.0, 2048.0);
        for i in [12, 13] {
            let pixels = (moved[i] - m[i]) * 1024.0;
            assert!((pixels - pixels.round()).abs() < 0.02, "{pixels}");
        }
        assert!(shadow([0.0, 0.0, 1.0], [0.0; 3], 160.0, 2048.0).iter().all(|v| v.is_finite()));
    }
}
