//! Terrain: one square lattice per cell, read the same way by the mesh, by feet and by wheels.

/// Squares along each side of a cell, about 7.8 m each.
pub(crate) const SIDE: usize = 128;

/// Ground heights on a lattice that spans the cell's box exactly. Row 0 is the south border.
#[derive(Clone, Debug)]
pub struct Grid {
    pub bounds: [f32; 4],
    pub heights: Vec<f32>,
}
impl Grid {
    pub(crate) fn build(bounds: [f32; 4], mut height: impl FnMut(f64, f64) -> f32) -> Self {
        let mut heights = Vec::with_capacity((SIDE + 1) * (SIDE + 1));
        for j in 0..=SIDE {
            for i in 0..=SIDE {
                let p = node(&bounds, i, j);
                heights.push(height(p[0] as f64, p[1] as f64));
            }
        }
        Self { bounds, heights }
    }
    pub fn node(&self, i: usize, j: usize) -> [f32; 3] {
        let p = node(&self.bounds, i, j);
        [p[0], p[1], self.heights[j * (SIDE + 1) + i]]
    }
    /// Height on the drawn triangles; outside the box the border height carries on.
    #[inline]
    pub fn height(&self, x: f32, y: f32) -> f32 {
        let [w, s, e, n] = self.bounds;
        let fx = ((x - w) / (e - w) * SIDE as f32).clamp(0.0, SIDE as f32);
        let fy = ((y - s) / (n - s) * SIDE as f32).clamp(0.0, SIDE as f32);
        let (i, j) = ((fx as usize).min(SIDE - 1), (fy as usize).min(SIDE - 1));
        let (u, v) = (fx - i as f32, fy - j as f32);
        let k = j * (SIDE + 1) + i;
        let (a, d) = (self.heights[k], self.heights[k + SIDE + 2]);
        if u >= v {
            let b = self.heights[k + 1];
            a + u * (b - a) + v * (d - b)
        } else {
            let c = self.heights[k + SIDE + 1];
            a + v * (c - a) + u * (d - c)
        }
    }
}

pub(crate) fn node(b: &[f32; 4], i: usize, j: usize) -> [f32; 2] {
    let on = |lo: f32, hi: f32, k: usize| if k == SIDE { hi } else { lo + (hi - lo) * (k as f32 / SIDE as f32) };
    [on(b[0], b[2], i), on(b[1], b[3], j)]
}

/// The samples of one terrain reply, still in degrees.
pub(crate) struct Survey {
    pub width: usize,
    pub height: usize,
    pub bbox: [f64; 4],
    /// North row first.
    pub samples: Vec<f32>,
}
impl Survey {
    /// A height that can be ground.
    pub fn sound(v: &f64) -> bool {
        (-500.0..9000.0).contains(v)
    }
    /// Checks a reply and fills gaps from their neighbours. Returns the number of gaps filled.
    pub fn new(width: usize, height: usize, bbox: [f64; 4], raw: &[Option<f64>]) -> Result<(Self, usize), String> {
        if width < 2 || height < 2 || width.checked_mul(height) != Some(raw.len()) {
            return Err(format!("terrain grid of {width} by {height} has {} samples", raw.len()));
        }
        if !bbox.iter().all(|v| v.is_finite()) || bbox[2] <= bbox[0] || bbox[3] <= bbox[1] {
            return Err("terrain box is not a box".into());
        }
        let mut samples: Vec<f32> = raw.iter().map(|v| v.filter(Self::sound).map_or(f32::NAN, |v| v as f32)).collect();
        let gaps: Vec<usize> = (0..samples.len()).filter(|&i| samples[i].is_nan()).collect();
        if gaps.len() == samples.len() {
            return Err("terrain grid has no heights in it".into());
        }
        fill(&mut samples, width, &gaps);
        Ok((Self { width, height, bbox, samples }, gaps.len()))
    }
    /// Bilinear height; outside the grid the edge height carries on.
    pub fn at(&self, lon: f64, lat: f64) -> f32 {
        let fx = ((lon - self.bbox[0]) / (self.bbox[2] - self.bbox[0])).clamp(0.0, 1.0) * (self.width - 1) as f64;
        let fy = ((self.bbox[3] - lat) / (self.bbox[3] - self.bbox[1])).clamp(0.0, 1.0) * (self.height - 1) as f64;
        let (i, j) = ((fx as usize).min(self.width - 2), (fy as usize).min(self.height - 2));
        let (u, v) = ((fx - i as f64) as f32, (fy - j as f64) as f32);
        let k = j * self.width + i;
        let s = &self.samples;
        let top = s[k] + u * (s[k + 1] - s[k]);
        let low = s[k + self.width] + u * (s[k + self.width + 1] - s[k + self.width]);
        top + v * (low - top)
    }
}

fn fill(z: &mut [f32], width: usize, gaps: &[usize]) {
    let around = |k: usize, len: usize| {
        let i = k % width;
        [(i > 0).then(|| k - 1), (i + 1 < width).then(|| k + 1), k.checked_sub(width), (k + width < len).then_some(k + width)]
    };
    let mean = |z: &[f32], k: usize| {
        let (mut sum, mut n) = (0.0, 0.0);
        for q in around(k, z.len()).into_iter().flatten() {
            if !z[q].is_nan() {
                (sum, n) = (sum + z[q], n + 1.0);
            }
        }
        (n > 0.0).then(|| sum / n)
    };
    let mut left = gaps.to_vec();
    while !left.is_empty() {
        let found: Vec<(usize, f32)> = left.iter().filter_map(|&k| mean(z, k).map(|v| (k, v))).collect();
        for &(k, v) in &found {
            z[k] = v;
        }
        left.retain(|&k| z[k].is_nan());
    }
    // Relax the filled part so that it spans the gap instead of stepping in the middle.
    for _ in 0..40 {
        for &k in gaps {
            if let Some(v) = mean(z, k) {
                z[k] = v;
            }
        }
    }
}
