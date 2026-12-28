//! Terrain kernel, in the spirit of Terrain3D: a heightfield with
//! bilinear sampling and analytic normals, geometry-clipmap level
//! selection with snapped ring origins, and height/slope splat weights
//! that always sum to 1. Clean-room: no editor, no texture painting,
//! no GPU clipmap mesh here — the level/origin arithmetic and the
//! splat rules are the reusable kernel.

use crate::math::{clamp, smoothstep, Vec3};

/// Row-major height grid over a square world extent centred on origin.
#[derive(Clone, Debug)]
pub struct Heightfield {
    pub size: usize,       // samples per side
    pub world_size: f32,   // metres across
    pub heights: Vec<f32>, // size * size
}

impl Heightfield {
    pub fn new(size: usize, world_size: f32, heights: Vec<f32>) -> Option<Self> {
        if size < 2 || heights.len() != size * size || world_size <= 0.0 {
            return None;
        }
        Some(Self {
            size,
            world_size,
            heights,
        })
    }

    /// Build from a height function of world (x, z).
    pub fn from_fn(size: usize, world_size: f32, f: impl Fn(f32, f32) -> f32) -> Self {
        let mut heights = Vec::with_capacity(size * size);
        let half = world_size * 0.5;
        for iz in 0..size {
            for ix in 0..size {
                let x = -half + world_size * ix as f32 / (size - 1) as f32;
                let z = -half + world_size * iz as f32 / (size - 1) as f32;
                heights.push(f(x, z));
            }
        }
        Self {
            size,
            world_size,
            heights,
        }
    }

    fn grid_coords(&self, x: f32, z: f32) -> (f32, f32) {
        let half = self.world_size * 0.5;
        let gx = (x + half) / self.world_size * (self.size - 1) as f32;
        let gz = (z + half) / self.world_size * (self.size - 1) as f32;
        (
            clamp(gx, 0.0, (self.size - 1) as f32),
            clamp(gz, 0.0, (self.size - 1) as f32),
        )
    }

    fn at(&self, ix: usize, iz: usize) -> f32 {
        self.heights[iz.min(self.size - 1) * self.size + ix.min(self.size - 1)]
    }

    /// Bilinear height; outside the extent the edge height is held
    /// (clamped), never extrapolated.
    pub fn height_at(&self, x: f32, z: f32) -> f32 {
        let (gx, gz) = self.grid_coords(x, z);
        let (ix, iz) = (gx.floor() as usize, gz.floor() as usize);
        let (fx, fz) = (gx - ix as f32, gz - iz as f32);
        let a = self.at(ix, iz);
        let b = self.at(ix + 1, iz);
        let c = self.at(ix, iz + 1);
        let d = self.at(ix + 1, iz + 1);
        let top = a + (b - a) * fx;
        let bot = c + (d - c) * fx;
        top + (bot - top) * fz
    }

    /// Surface normal from central differences of the sampled height.
    pub fn normal_at(&self, x: f32, z: f32) -> Vec3 {
        let eps = self.world_size / (self.size - 1) as f32;
        let dx = self.height_at(x + eps, z) - self.height_at(x - eps, z);
        let dz = self.height_at(x, z + eps) - self.height_at(x, z - eps);
        Vec3::new(-dx, 2.0 * eps, -dz).normalized()
    }

    /// Slope as 1 - normal.y: 0 flat, approaching 1 on a cliff.
    pub fn slope_at(&self, x: f32, z: f32) -> f32 {
        1.0 - self.normal_at(x, z).y
    }
}

/// One clipmap ring: a square grid of `grid` cells per side at `cell`
/// metres per cell, snapped so its origin stays on cell boundaries of
/// the next-coarser level (that snapping is what stops swimming).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ClipLevel {
    pub level: u32,
    pub cell: f32,
    pub extent: f32, // metres across the ring
    pub origin_x: f32,
    pub origin_z: f32,
}

#[derive(Clone, Copy, Debug)]
pub struct Clipmap {
    /// Cells per ring side (e.g. 128). Rings are nested squares.
    pub grid: u32,
    /// Finest cell size in metres.
    pub base_cell: f32,
    pub levels: u32,
}

impl Clipmap {
    /// Ring layout centred (snapped) on the viewer. Level L has cell
    /// base_cell * 2^L and covers grid * cell metres; its origin snaps
    /// to multiples of the next level's cell so rings stay registered.
    pub fn rings(&self, viewer_x: f32, viewer_z: f32) -> Vec<ClipLevel> {
        (0..self.levels)
            .map(|level| {
                let cell = self.base_cell * (1u32 << level) as f32;
                let extent = cell * self.grid as f32;
                let snap = cell * 2.0;
                let origin_x = ((viewer_x - extent * 0.5) / snap).floor() * snap;
                let origin_z = ((viewer_z - extent * 0.5) / snap).floor() * snap;
                ClipLevel {
                    level,
                    cell,
                    extent,
                    origin_x,
                    origin_z,
                }
            })
            .collect()
    }

    /// Finest level whose ring covers a point at `distance` from the
    /// viewer; the coarsest level when beyond every ring.
    pub fn level_for_distance(&self, distance: f32) -> u32 {
        for level in 0..self.levels {
            let half_extent = self.base_cell * (1u32 << level) as f32 * self.grid as f32 * 0.5;
            if distance <= half_extent {
                return level;
            }
        }
        self.levels.saturating_sub(1)
    }

    /// Total vertices if every ring were a full grid: the budget number
    /// a renderer plans buffers with (rings share the inner hole in a
    /// real clipmap mesh; this is the honest upper bound).
    pub fn vertex_budget(&self) -> usize {
        let side = (self.grid + 1) as usize;
        side * side * self.levels as usize
    }
}

/// Splat rules: four layers (sand, grass, rock, snow by convention)
/// blended by height bands and slope. Weights always sum to 1.
#[derive(Clone, Copy, Debug)]
pub struct SplatRules {
    pub sand_max_height: f32,
    pub snow_min_height: f32,
    pub rock_min_slope: f32,
    pub band_softness: f32,
}

impl Default for SplatRules {
    fn default() -> Self {
        Self {
            sand_max_height: 2.0,
            snow_min_height: 60.0,
            rock_min_slope: 0.35,
            band_softness: 4.0,
        }
    }
}

impl SplatRules {
    /// Returns [sand, grass, rock, snow], normalized.
    pub fn weights(&self, height: f32, slope: f32) -> [f32; 4] {
        let soft = self.band_softness.max(1e-4);
        let sand = 1.0 - smoothstep(self.sand_max_height, self.sand_max_height + soft, height);
        let snow = smoothstep(self.snow_min_height - soft, self.snow_min_height, height);
        let rock = smoothstep(self.rock_min_slope, self.rock_min_slope + 0.25, slope);
        // Rock wins on steep ground regardless of band; snow yields to
        // rock on cliffs; grass fills whatever is left.
        let rock_w = rock;
        let snow_w = snow * (1.0 - rock);
        let sand_w = sand * (1.0 - rock) * (1.0 - snow);
        let grass_w = (1.0 - rock_w - snow_w - sand_w).max(0.0);
        let total = sand_w + grass_w + rock_w + snow_w;
        if total <= 1e-9 {
            return [0.0, 1.0, 0.0, 0.0];
        }
        [
            sand_w / total,
            grass_w / total,
            rock_w / total,
            snow_w / total,
        ]
    }

    pub fn weights_at(&self, field: &Heightfield, x: f32, z: f32) -> [f32; 4] {
        self.weights(field.height_at(x, z), field.slope_at(x, z))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bilinear_height_and_edge_clamp() {
        // Plane h = x + 2z over [-10, 10]^2.
        let f = Heightfield::from_fn(21, 20.0, |x, z| x + 2.0 * z);
        assert!((f.height_at(3.0, -2.0) - (-1.0)).abs() < 1e-4);
        assert!((f.height_at(0.5, 0.25) - 1.0).abs() < 1e-4);
        // Outside: edge held, not extrapolated.
        assert_eq!(f.height_at(100.0, 0.0), f.height_at(10.0, 0.0));
    }

    #[test]
    fn normal_of_plane_and_flat() {
        let flat = Heightfield::from_fn(9, 8.0, |_, _| 5.0);
        assert_eq!(flat.normal_at(0.0, 0.0), Vec3::UP);
        assert_eq!(flat.slope_at(1.0, 1.0), 0.0);
        let ramp = Heightfield::from_fn(41, 40.0, |x, _| x);
        let n = ramp.normal_at(0.0, 0.0);
        // 45-degree ramp: normal (-1, 1, 0) / sqrt(2).
        assert!(
            (n.x + std::f32::consts::FRAC_1_SQRT_2).abs() < 1e-3,
            "{n:?}"
        );
        assert!((n.y - std::f32::consts::FRAC_1_SQRT_2).abs() < 1e-3);
    }

    #[test]
    fn clipmap_rings_double_and_snap() {
        let clip = Clipmap {
            grid: 128,
            base_cell: 1.0,
            levels: 5,
        };
        let rings = clip.rings(1000.3, -500.7);
        assert_eq!(rings.len(), 5);
        for (i, ring) in rings.iter().enumerate() {
            assert_eq!(ring.cell, (1u32 << i) as f32);
            assert_eq!(ring.extent, ring.cell * 128.0);
            // Origin snapped to twice the cell size.
            let snap = ring.cell * 2.0;
            assert!((ring.origin_x / snap).fract().abs() < 1e-4);
            assert!((ring.origin_z / snap).fract().abs() < 1e-4);
            // Viewer inside every ring.
            assert!(ring.origin_x <= 1000.3 && 1000.3 <= ring.origin_x + ring.extent);
        }
        assert_eq!(clip.level_for_distance(10.0), 0);
        assert_eq!(clip.level_for_distance(200.0), 2);
        assert_eq!(clip.level_for_distance(100_000.0), 4);
        assert_eq!(clip.vertex_budget(), 129 * 129 * 5);
    }

    #[test]
    fn splat_weights_sum_to_one_and_pick_bands() {
        let rules = SplatRules::default();
        for height in [-5.0, 0.0, 2.0, 10.0, 40.0, 60.0, 120.0] {
            for slope in [0.0, 0.2, 0.5, 0.9] {
                let w = rules.weights(height, slope);
                let sum: f32 = w.iter().sum();
                assert!((sum - 1.0).abs() < 1e-5, "h={height} s={slope} w={w:?}");
                assert!(w.iter().all(|v| *v >= 0.0));
            }
        }
        assert!(rules.weights(0.0, 0.0)[0] > 0.9, "beach is sand");
        assert!(rules.weights(20.0, 0.0)[1] > 0.9, "meadow is grass");
        assert!(rules.weights(20.0, 0.9)[2] > 0.9, "cliff is rock");
        assert!(rules.weights(100.0, 0.0)[3] > 0.9, "summit is snow");
        assert!(
            rules.weights(100.0, 0.9)[2] > rules.weights(100.0, 0.9)[3],
            "rock beats snow on cliffs"
        );
    }
}
