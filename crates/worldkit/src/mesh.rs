//! Mesh optimization kernel, in the spirit of meshoptimizer: vertex
//! cache reordering (greedy, Forsyth-style scoring), position
//! quantization with a stated error bound, and cluster-based LOD
//! simplification. Clean-room. Honest partials: the cache optimizer
//! scans its candidate frontier each step (fine for editor-size
//! meshes, not meshoptimizer's linear-time machinery), and the LOD is
//! vertex clustering, not quadric-error edge collapse — silhouettes
//! will show it. Both say so where they live.

use crate::math::Vec3;
use std::collections::{BTreeSet, HashMap};

/// Average cache miss ratio: vertex-shader invocations per triangle
/// under a FIFO post-transform cache of `cache_size` entries.
/// Lower is better; 3.0 is no reuse at all, ~0.5 is good.
pub fn acmr(indices: &[u32], cache_size: usize) -> f32 {
    let tris = indices.len() / 3;
    if tris == 0 || cache_size == 0 {
        return 0.0;
    }
    let mut cache: Vec<u32> = Vec::with_capacity(cache_size);
    let mut misses = 0usize;
    for &v in indices {
        if cache.contains(&v) {
            continue;
        }
        misses += 1;
        cache.push(v);
        if cache.len() > cache_size {
            cache.remove(0);
        }
    }
    misses as f32 / tris as f32
}

/// Reorder triangles for vertex-cache locality. The triangle set is
/// unchanged (same triples, same winding); only order changes.
/// Deterministic: ties break toward the lower original index.
pub fn optimize_vertex_cache(indices: &[u32], vertex_count: usize, cache_size: usize) -> Vec<u32> {
    let tri_count = indices.len() / 3;
    if tri_count == 0 {
        return Vec::new();
    }
    let cache_size = cache_size.max(3);
    // Vertex -> triangles adjacency, and remaining valence per vertex.
    let mut adjacency: Vec<Vec<usize>> = vec![Vec::new(); vertex_count];
    let mut valence = vec![0u32; vertex_count];
    for t in 0..tri_count {
        for k in 0..3 {
            let v = indices[t * 3 + k] as usize;
            if v < vertex_count {
                adjacency[v].push(t);
                valence[v] += 1;
            }
        }
    }
    let mut emitted = vec![false; tri_count];
    // Cache, most-recent first, unique entries.
    let mut cache: Vec<u32> = Vec::with_capacity(cache_size);
    let vertex_score = |v: u32, cache: &[u32], valence: &[u32]| -> f32 {
        let remaining = valence.get(v as usize).copied().unwrap_or(0);
        if remaining == 0 {
            return -1.0;
        }
        let cache_score = match cache.iter().position(|c| *c == v) {
            Some(pos) => {
                let t = 1.0 - pos as f32 / cache_size as f32;
                t * t * 2.0
            }
            None => 0.0,
        };
        cache_score + 1.0 / (remaining as f32).sqrt()
    };
    let mut candidates: BTreeSet<usize> = BTreeSet::new();
    let mut out = Vec::with_capacity(indices.len());
    let mut next_seed = 0usize;
    for _ in 0..tri_count {
        if candidates.is_empty() {
            while next_seed < tri_count && emitted[next_seed] {
                next_seed += 1;
            }
            if next_seed >= tri_count {
                break;
            }
            candidates.insert(next_seed);
        }
        // Pick the best-scoring candidate; BTreeSet order makes ties
        // resolve to the lowest original triangle index.
        let mut best = usize::MAX;
        let mut best_score = f32::MIN;
        for &t in &candidates {
            let score: f32 = (0..3)
                .map(|k| vertex_score(indices[t * 3 + k], &cache, &valence))
                .sum();
            if score > best_score {
                best_score = score;
                best = t;
            }
        }
        candidates.remove(&best);
        emitted[best] = true;
        for k in 0..3 {
            let v = indices[best * 3 + k];
            out.push(v);
            if (v as usize) < vertex_count {
                valence[v as usize] = valence[v as usize].saturating_sub(1);
                for &neighbour in &adjacency[v as usize] {
                    if !emitted[neighbour] {
                        candidates.insert(neighbour);
                    }
                }
            }
            // Move-to-front cache update.
            cache.retain(|c| *c != v);
            cache.insert(0, v);
            cache.truncate(cache_size);
        }
    }
    out
}

/// Quantized positions: `bits` per component (8 or 16), stored as u32
/// triples, with the bounds needed to dequantize.
#[derive(Clone, Debug)]
pub struct QuantizedPositions {
    pub bits: u32,
    pub min: Vec3,
    pub extent: Vec3,
    pub data: Vec<[u32; 3]>,
}

impl QuantizedPositions {
    /// Worst-case per-component error after a round trip: half a step.
    pub fn max_error(&self) -> Vec3 {
        let steps = ((1u64 << self.bits) - 1) as f32;
        Vec3::new(
            self.extent.x / steps * 0.5,
            self.extent.y / steps * 0.5,
            self.extent.z / steps * 0.5,
        )
    }
    pub fn dequantize(&self) -> Vec<Vec3> {
        let steps = ((1u64 << self.bits) - 1) as f32;
        self.data
            .iter()
            .map(|q| {
                Vec3::new(
                    self.min.x + q[0] as f32 / steps * self.extent.x,
                    self.min.y + q[1] as f32 / steps * self.extent.y,
                    self.min.z + q[2] as f32 / steps * self.extent.z,
                )
            })
            .collect()
    }
    /// Bytes the quantized form occupies vs 12 bytes/vertex for f32x3.
    pub fn byte_size(&self) -> usize {
        self.data.len() * 3 * (self.bits as usize / 8)
    }
}

pub fn quantize_positions(positions: &[Vec3], bits: u32) -> QuantizedPositions {
    let bits = bits.clamp(2, 16);
    let mut min = Vec3::new(f32::MAX, f32::MAX, f32::MAX);
    let mut max = Vec3::new(f32::MIN, f32::MIN, f32::MIN);
    for p in positions {
        min = Vec3::new(min.x.min(p.x), min.y.min(p.y), min.z.min(p.z));
        max = Vec3::new(max.x.max(p.x), max.y.max(p.y), max.z.max(p.z));
    }
    if positions.is_empty() {
        min = Vec3::ZERO;
        max = Vec3::ZERO;
    }
    let extent = max - min;
    let steps = ((1u64 << bits) - 1) as f32;
    let quant = |v: f32, lo: f32, ext: f32| -> u32 {
        if ext <= 1e-12 {
            0
        } else {
            (((v - lo) / ext) * steps).round().clamp(0.0, steps) as u32
        }
    };
    let data = positions
        .iter()
        .map(|p| {
            [
                quant(p.x, min.x, extent.x),
                quant(p.y, min.y, extent.y),
                quant(p.z, min.z, extent.z),
            ]
        })
        .collect();
    QuantizedPositions {
        bits,
        min,
        extent,
        data,
    }
}

#[derive(Clone, Debug)]
pub struct LodMesh {
    pub positions: Vec<Vec3>,
    pub indices: Vec<u32>,
    /// Vertices merged away / triangles dropped, for the receipt.
    pub merged_vertices: usize,
    pub dropped_triangles: usize,
}

/// Vertex-clustering simplification: vertices falling in one grid cell
/// of `cell_size` metres collapse to their centroid; degenerate and
/// duplicate triangles are dropped. Larger cell = coarser LOD.
pub fn simplify_cluster(positions: &[Vec3], indices: &[u32], cell_size: f32) -> LodMesh {
    let cell = cell_size.max(1e-6);
    let mut cell_of: HashMap<(i32, i32, i32), usize> = HashMap::new();
    let mut sums: Vec<(Vec3, u32)> = Vec::new();
    let mut remap = vec![0u32; positions.len()];
    for (i, p) in positions.iter().enumerate() {
        let key = (
            (p.x / cell).floor() as i32,
            (p.y / cell).floor() as i32,
            (p.z / cell).floor() as i32,
        );
        let slot = *cell_of.entry(key).or_insert_with(|| {
            sums.push((Vec3::ZERO, 0));
            sums.len() - 1
        });
        sums[slot].0 = sums[slot].0 + *p;
        sums[slot].1 += 1;
        remap[i] = slot as u32;
    }
    let out_positions: Vec<Vec3> = sums
        .iter()
        .map(|(sum, count)| *sum * (1.0 / *count as f32))
        .collect();
    let mut seen: BTreeSet<[u32; 3]> = BTreeSet::new();
    let mut out_indices = Vec::new();
    let mut dropped = 0usize;
    for tri in indices.as_chunks::<3>().0 {
        let mapped = [
            remap[tri[0] as usize],
            remap[tri[1] as usize],
            remap[tri[2] as usize],
        ];
        if mapped[0] == mapped[1] || mapped[1] == mapped[2] || mapped[0] == mapped[2] {
            dropped += 1;
            continue;
        }
        let mut key = mapped;
        key.sort_unstable();
        if !seen.insert(key) {
            dropped += 1;
            continue;
        }
        out_indices.extend_from_slice(&mapped);
    }
    LodMesh {
        merged_vertices: positions.len() - out_positions.len(),
        dropped_triangles: dropped,
        positions: out_positions,
        indices: out_indices,
    }
}

/// A subdivided grid mesh (positions + indices), for tests and demos.
pub fn grid_mesh(cells: usize, size: f32) -> (Vec<Vec3>, Vec<u32>) {
    let side = cells + 1;
    let mut positions = Vec::with_capacity(side * side);
    for iz in 0..side {
        for ix in 0..side {
            positions.push(Vec3::new(
                ix as f32 / cells as f32 * size,
                0.0,
                iz as f32 / cells as f32 * size,
            ));
        }
    }
    let mut indices = Vec::new();
    for iz in 0..cells {
        for ix in 0..cells {
            let a = (iz * side + ix) as u32;
            let b = a + 1;
            let c = a + side as u32;
            let d = c + 1;
            indices.extend_from_slice(&[a, c, b, b, c, d]);
        }
    }
    (positions, indices)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::math::Rng;

    #[test]
    fn acmr_of_unshared_triangles_is_three() {
        let indices: Vec<u32> = (0..30).collect();
        assert!((acmr(&indices, 32) - 3.0).abs() < 1e-6);
        assert_eq!(acmr(&[], 32), 0.0);
    }

    #[test]
    fn cache_optimization_improves_shuffled_grid() {
        let (positions, indices) = grid_mesh(24, 24.0);
        // Shuffle triangle order deterministically: terrible locality.
        let mut tris: Vec<[u32; 3]> = indices
            .as_chunks::<3>()
            .0
            .iter()
            .map(|c| [c[0], c[1], c[2]])
            .collect();
        let mut rng = Rng::new(7);
        for i in (1..tris.len()).rev() {
            let j = (rng.next_u64() % (i as u64 + 1)) as usize;
            tris.swap(i, j);
        }
        let shuffled: Vec<u32> = tris.iter().flat_map(|t| t.iter().copied()).collect();
        let before = acmr(&shuffled, 32);
        let optimized = optimize_vertex_cache(&shuffled, positions.len(), 32);
        let after = acmr(&optimized, 32);
        assert!(after < before * 0.6, "acmr {before} -> {after}");
        assert!(after < 1.0, "acmr {after}");
        // Same triangle set, only reordered.
        let mut a: Vec<[u32; 3]> = shuffled
            .as_chunks::<3>()
            .0
            .iter()
            .map(|c| [c[0], c[1], c[2]])
            .collect();
        let mut b: Vec<[u32; 3]> = optimized
            .as_chunks::<3>()
            .0
            .iter()
            .map(|c| [c[0], c[1], c[2]])
            .collect();
        a.sort();
        b.sort();
        assert_eq!(a, b);
    }

    #[test]
    fn quantization_round_trip_within_stated_error() {
        let mut rng = Rng::new(11);
        let positions: Vec<Vec3> = (0..500)
            .map(|_| {
                Vec3::new(
                    rng.range(-50.0, 50.0),
                    rng.range(0.0, 30.0),
                    rng.range(-50.0, 50.0),
                )
            })
            .collect();
        for bits in [8u32, 16] {
            let q = quantize_positions(&positions, bits);
            let back = q.dequantize();
            let bound = q.max_error();
            for (orig, restored) in positions.iter().zip(&back) {
                assert!((orig.x - restored.x).abs() <= bound.x + 1e-6);
                assert!((orig.y - restored.y).abs() <= bound.y + 1e-6);
                assert!((orig.z - restored.z).abs() <= bound.z + 1e-6);
            }
            assert_eq!(q.byte_size(), 500 * 3 * (bits as usize / 8));
        }
        // 16-bit over 100 m: sub-millimetre steps.
        let q = quantize_positions(&positions, 16);
        assert!(q.max_error().x < 0.001);
    }

    #[test]
    fn cluster_lod_reduces_and_stays_valid() {
        let (positions, indices) = grid_mesh(32, 32.0);
        let lod = simplify_cluster(&positions, &indices, 4.0);
        assert!(
            lod.positions.len() < positions.len() / 4,
            "{}",
            lod.positions.len()
        );
        assert!(lod.indices.len() < indices.len() / 4);
        assert!(lod.merged_vertices > 0 && lod.dropped_triangles > 0);
        for tri in lod.indices.as_chunks::<3>().0 {
            assert!(tri[0] != tri[1] && tri[1] != tri[2] && tri[0] != tri[2]);
            assert!(tri.iter().all(|v| (*v as usize) < lod.positions.len()));
        }
        // A tiny cell size is nearly lossless on a 1 m grid.
        let fine = simplify_cluster(&positions, &indices, 0.1);
        assert_eq!(fine.positions.len(), positions.len());
        assert_eq!(fine.indices.len(), indices.len());
    }
}
