use std::collections::HashMap;
use uni_life::{LEFT_BUS, car_size, model};

const KINDS: [u8; 5] = [0, 1, 2, 3, 10];
/// Trees, a signal and a street lamp.
const STANDING: [u8; 5] = [30, 31, 32, 40, 41];

fn key(p: [f32; 3]) -> [i32; 3] {
    p.map(|v| (v * 1e4).round() as i32)
}

/// Shells: triangles joined through shared corners.
fn shells(kind: u8) -> Vec<Vec<[[f32; 3]; 3]>> {
    let (v, n) = model(kind);
    let tris: Vec<[[f32; 3]; 3]> = n.chunks(3).map(|t| [0, 1, 2].map(|k| v[t[k] as usize].pos)).collect();
    let mut up: Vec<usize> = (0..tris.len()).collect();
    fn find(up: &mut [usize], mut i: usize) -> usize {
        while up[i] != i {
            up[i] = up[up[i]];
            i = up[i];
        }
        i
    }
    let mut at: HashMap<[i32; 3], usize> = HashMap::new();
    for (i, t) in tris.iter().enumerate() {
        for p in t {
            let k = *at.entry(key(*p)).or_insert(i);
            let (a, b) = (find(&mut up, i), find(&mut up, k));
            up[a] = b;
        }
    }
    let mut out: HashMap<usize, Vec<_>> = HashMap::new();
    for (i, t) in tris.iter().enumerate() {
        out.entry(find(&mut up, i)).or_default().push(*t);
    }
    out.into_values().collect()
}

#[test]
fn every_part_is_closed_and_faces_out() {
    for kind in KINDS.into_iter().chain(STANDING).chain([LEFT_BUS]) {
        let all = shells(kind);
        assert!(all.len() >= if kind == 41 { 4 } else { 5 });
        for s in all {
            let mut edges: HashMap<([i32; 3], [i32; 3]), i32> = HashMap::new();
            let mut volume = 0.0f64;
            for t in &s {
                let [a, b, c] = t.map(|p| p.map(f64::from));
                volume += a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
                for i in 0..3 {
                    *edges.entry((key(t[i]), key(t[(i + 1) % 3]))).or_default() += 1;
                }
            }
            for ((a, b), n) in &edges {
                assert_eq!(*n, 1, "kind {kind}: edge {a:?} {b:?} used {n} times one way");
                assert_eq!(edges.get(&(*b, *a)), Some(&1), "kind {kind}: open edge {a:?} {b:?}");
            }
            assert!(volume > 1e-6, "kind {kind}: a part of {} triangles is inside out", s.len());
        }
    }
}

#[test]
fn normals_agree_with_the_winding() {
    for kind in KINDS.into_iter().chain(STANDING).chain([LEFT_BUS]) {
        let (v, n) = model(kind);
        for t in n.chunks(3) {
            let p = [0, 1, 2].map(|k| v[t[k] as usize]);
            let (a, b) = ([0, 1, 2].map(|i| p[1].pos[i] - p[0].pos[i]), [0, 1, 2].map(|i| p[2].pos[i] - p[0].pos[i]));
            let f = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
            assert!((f[0] * f[0] + f[1] * f[1] + f[2] * f[2]).sqrt() > 1e-7, "kind {kind}: a triangle with no area at {:?}", p[0].pos);
            for q in p {
                let d: f32 = (0..3).map(|i| f[i] * q.normal[i] as f32).sum();
                assert!(d > 0.0, "kind {kind}: normal against its face at {:?}", q.pos);
            }
        }
    }
}

#[test]
fn sizes_parts_and_budget() {
    for kind in KINDS {
        let (v, n) = model(kind);
        println!("kind {kind}: {} triangles, {} vertices", n.len() / 3, v.len());
        assert!(n.len() / 3 <= 900 && n.len().is_multiple_of(3));
        let reach = |i: usize| v.iter().fold((f32::MAX, f32::MIN), |m, p| (m.0.min(p.pos[i]), m.1.max(p.pos[i])));
        let (x, y, z) = (reach(0), reach(1), reach(2));
        assert!(z.0.abs() < 0.012, "kind {kind} stands at {}", z.0);
        if let Some([long, wide]) = car_size(kind) {
            assert!((y.1 - y.0 - long).abs() < 0.12 && (y.1 + y.0).abs() < 0.1, "{y:?}");
            // Mirrors stick out past the body.
            assert!((x.1 - x.0) >= wide - 0.1 && (x.1 - x.0) < wide + 0.45, "{x:?}");
            for alpha in [255, 200, 150, 100, 90] {
                assert!(v.iter().any(|p| p.colour[3] == alpha), "kind {kind} lacks {alpha}");
            }
            // Lamps at the right ends.
            assert!(v.iter().all(|p| p.colour[3] != 100 || p.pos[1] > long * 0.4));
            assert!(v.iter().all(|p| p.colour[3] != 90 || p.pos[1] < -long * 0.4));
            // Wheels turn about their own middle, and the arch above them is open.
            for id in [1.0, 2.0] {
                let w: Vec<_> = v.iter().filter(|p| p.limb[0] == id).collect();
                let pivot = w[0].limb[1];
                let mid = w.iter().map(|p| p.pos[1]).sum::<f32>() / w.len() as f32;
                assert!(w.iter().all(|p| (p.pos[1] - mid).hypot(p.pos[2] - pivot) < pivot + 0.01));
                let body = v.iter().filter(|p| p.limb[0] == 0.0 && (p.pos[1] - mid).hypot(p.pos[2] - pivot) < pivot);
                assert_eq!(body.count(), 0, "kind {kind}: body inside a wheel");
            }
        } else {
            assert!((1.6..1.9).contains(&(z.1 - z.0)));
            for id in 0..=4 {
                assert!(v.iter().any(|p| p.limb[0] == id as f32), "no limb {id}");
            }
            assert!(v.iter().filter(|p| p.limb[0] == 1.0).all(|p| p.pos[0] < 0.0 && p.limb[1] > 0.8));
        }
    }
    assert!(model(77).1.is_empty());
}

#[test]
fn no_daylight_over_the_wheels() {
    for kind in 0..4 {
        let (v, n) = model(kind);
        let wheel = v.iter().filter(|p| p.limb[0] == 1.0);
        let (sum, count) = wheel.clone().fold((0.0, 0.0), |s, p| (s.0 + p.pos[1], s.1 + 1.0));
        // Straight through sideways, between the tyre and the top of its arch.
        let (y, z) = (sum / count, 2.0 * wheel.clone().next().unwrap().limb[1] + 0.035);
        let stops = n.chunks(3).filter(|t| {
            let p = [0, 1, 2].map(|k| v[t[k] as usize].pos);
            let side = [0, 1, 2].map(|i| {
                let (a, b) = (p[i], p[(i + 1) % 3]);
                (b[1] - a[1]) * (z - a[2]) - (b[2] - a[2]) * (y - a[1])
            });
            side.iter().all(|s| *s > 0.0) || side.iter().all(|s| *s < 0.0)
        });
        assert!(stops.count() >= 2, "kind {kind}: one can look through above the wheel at {y} {z}");
    }
}

#[test]
fn trees_are_unit_sized_and_cheap() {
    for kind in [30, 31, 32] {
        let (v, n) = model(kind);
        println!("kind {kind}: {} triangles, {} vertices", n.len() / 3, v.len());
        assert!((100..=250).contains(&(n.len() / 3)));
        let high = v.iter().map(|p| p.pos[2]).fold(f32::MIN, f32::max);
        let wide = v.iter().filter(|p| p.colour[3] == 30).map(|p| p.pos[0].hypot(p.pos[1])).fold(0.0, f32::max);
        assert!((high - 1.0).abs() < 1e-4 && (wide - 1.0).abs() < 1e-4, "kind {kind} is {high} high and {wide} wide");
        assert!(v.iter().all(|p| [30, 20].contains(&p.colour[3]) && p.limb == [0.0; 2]));
        assert!(v.iter().any(|p| p.colour[3] == 20 && p.pos[2] <= 0.0), "kind {kind}: the trunk does not reach the ground");
        // Room to walk under or beside the crown, except for a needle tree.
        let low = v.iter().filter(|p| p.colour[3] == 30).map(|p| p.pos[2]).fold(f32::MAX, f32::min);
        assert!(kind == 31 || low > 0.2, "kind {kind}: leaves down to {low}");
    }
}

#[test]
fn a_signal_has_three_lamps_that_look_ahead() {
    let (v, n) = model(40);
    let mut last = f32::MAX;
    for code in [80, 81, 82] {
        let lamp: Vec<_> = v.iter().filter(|p| p.colour[3] == code).collect();
        assert!(lamp.len() >= 6 && lamp.iter().all(|p| p.normal[1] > 120), "lamp {code} looks elsewhere");
        let z = lamp.iter().map(|p| p.pos[2]).sum::<f32>() / lamp.len() as f32;
        assert!(z < last && (2.2..4.0).contains(&z), "red on top, green below");
        last = z;
        // Nothing of the housing in front of it.
        let y = lamp[0].pos[1];
        let covered = n.chunks(3).any(|t| {
            let p = [0, 1, 2].map(|k| v[t[k] as usize]);
            p[0].colour[3] != code && p.iter().all(|q| q.pos[1] > y + 1e-3 && (q.pos[2] - z).abs() < 0.1)
        });
        assert!(!covered);
    }
    let (v, _) = model(41);
    let lens: Vec<_> = v.iter().filter(|p| p.colour[3] == 100).collect();
    assert!(!lens.is_empty() && lens.iter().all(|p| p.pos[1] > 1.0 && p.pos[2] > 5.0), "the lamp hangs over the street");
}

#[test]
fn a_bus_has_its_doors_at_the_kerb() {
    // Its windows start 1.3 m up, its doors well below.
    let doors = |kind: u8| {
        let low = model(kind).0.into_iter().filter(|p| p.colour[3] == 200 && p.normal[0].abs() > 100 && p.pos[2] < 0.6);
        low.map(|p| p.pos[0]).collect::<Vec<_>>()
    };
    let (right, left) = (doors(3), doors(LEFT_BUS));
    assert!(right.len() >= 4 && right.iter().all(|x| *x > 1.0), "{right:?}");
    assert!(left.len() == right.len() && left.iter().all(|x| *x < -1.0), "{left:?}");
}
