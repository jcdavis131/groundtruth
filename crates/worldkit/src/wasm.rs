//! Raw C ABI for the wasm32 build: scalar exports only.
//!
//! Deliberately no wasm-bindgen (zero dependencies) and no allocator
//! exports: every function takes and returns scalars, so the boundary
//! needs no memory management and cannot leak or corrupt host memory.
//! Buffer-shaped kernels (meshes, particle pools) stay native-side
//! until a real consumer designs the shared-memory contract; the
//! TypeScript bridge in apps/map/lib/worldkit mirrors exactly these
//! exports and nothing more.

use crate::noise::{gradient_noise_2d, Noise};
use crate::terrain::SplatRules;

/// ABI version. The TS bridge refuses modules that do not report this.
pub const ABI_VERSION: u32 = 1;

#[no_mangle]
pub extern "C" fn wk_abi_version() -> u32 {
    ABI_VERSION
}

/// Gradient noise in [-1, 1] at (x, y) for a seed.
#[no_mangle]
pub extern "C" fn wk_noise2(x: f32, y: f32, seed: u32) -> f32 {
    gradient_noise_2d(x, y, seed)
}

/// fBm noise in [-1, 1]; octaves clamp to 1..=8 at the boundary.
#[no_mangle]
pub extern "C" fn wk_fbm2(x: f32, y: f32, seed: u32, octaves: u32) -> f32 {
    let noise = Noise {
        seed,
        octaves: octaves.clamp(1, 8),
        ..Noise::default()
    };
    noise.fbm(x, y)
}

/// One splat weight by layer index (0 sand, 1 grass, 2 rock, 3 snow)
/// under the default rules; out-of-range layers return 0.
#[no_mangle]
pub extern "C" fn wk_splat_weight(height: f32, slope: f32, layer: u32) -> f32 {
    let weights = SplatRules::default().weights(height, slope);
    weights.get(layer as usize).copied().unwrap_or(0.0)
}

/// Clipmap level for a viewer distance, matching terrain::Clipmap
/// with the default grid (128 cells, 1 m base cell, 5 levels).
#[no_mangle]
pub extern "C" fn wk_clipmap_level(distance: f32) -> u32 {
    crate::terrain::Clipmap {
        grid: 128,
        base_cell: 1.0,
        levels: 5,
    }
    .level_for_distance(distance)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn abi_surface_behaves() {
        assert_eq!(wk_abi_version(), 1);
        assert!((-1.0..=1.0).contains(&wk_noise2(1.5, -2.5, 42)));
        assert_eq!(wk_noise2(1.5, -2.5, 42), wk_noise2(1.5, -2.5, 42));
        assert!((-1.0..=1.0).contains(&wk_fbm2(0.3, 0.7, 1, 99)));
        let sum: f32 = (0..4).map(|layer| wk_splat_weight(20.0, 0.1, layer)).sum();
        assert!((sum - 1.0).abs() < 1e-5);
        assert_eq!(wk_splat_weight(20.0, 0.1, 9), 0.0);
        assert_eq!(wk_clipmap_level(10.0), 0);
        assert_eq!(wk_clipmap_level(10_000.0), 4);
    }
}
