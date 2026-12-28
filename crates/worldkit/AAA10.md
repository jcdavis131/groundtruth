# AAA10 — ten world kernels, clean-room Rust

One zero-dependency Rust crate (`crates/worldkit`) plus a thin
TypeScript bridge (`apps/map/lib/worldkit`). Each module takes its
concepts from one reference system and implements the kernel from
scratch. No code, text, or assets were copied from any of them, and
nothing here depends on them; adopting any upstream itself would need
its licence read first, which this change does not do.

## Honest state first

- Not wired into the live site. No page, route, or component imports
  the bridge; no `.wasm` binary is committed; nothing is deployed.
- The crate builds natively and for `wasm32-unknown-unknown`. The wasm
  boundary is a scalar-only C ABI (five functions, no allocator, no
  wasm-bindgen). Only noise, and terrain's splat/clipmap scalars,
  cross it. The other eight kernels are native-only until a real
  consumer designs a shared-memory contract.
- Every module is a kernel, not the reference system. The partial
  column below is the point of this document: it says what each
  module does not do, so nobody mistakes a kernel for the product.

## The ten

| # | Inspiration | Module | Implemented | Honest partial |
| --- | --- | --- | --- | --- |
| 1 | Godot scene and signals | `src/scene.rs` | Generational node arena, sibling-name uniquing, path lookup with `..`, groups, immediate and deferred signals, cycle-refusing reparent | No scripting, no scene file format, no editor, no per-node process callbacks; deliveries are data the caller acts on |
| 2 | Jolt physics | `src/physics.rs` | Fixed-step semi-implicit integration with accumulator, spatial-hash broadphase, sequential impulse contacts with restitution and friction, ground plane, sleep | Spheres and one plane only; no boxes or meshes, no joints, no rotation dynamics, no continuous collision, no multithreading |
| 3 | Effekseer particles | `src/particles.rs` | Fixed-capacity SoA pool, rate and burst emission, cone spawn, gravity and drag, size/alpha life curves, seeded determinism, dropped-spawn counting | No rendering, trails, ribbons, GPU simulation, or effect file format; swap-remove means iteration order is not spawn order |
| 4 | Terrain3D clipmap and splat | `src/terrain.rs` | Bilinear heightfield, analytic normals, snapped clipmap ring layout and level selection, height/slope splat weights summing to 1 | No clipmap mesh generation, texture painting, foliage, or editor; ring vertex budget is an upper bound, not a drawn mesh |
| 5 | Voxel greedy meshing | `src/voxel.rs` | Dense material grid, exposed-face masks merged into maximal same-material quads; quad area always equals naive exposed-face count | No smooth/transvoxel meshing, LOD, streaming, or ambient occlusion; output is quads, a renderer expands them |
| 6 | Material Maker PBR graph | `src/material.rs` | Node DAG with cycle detection and topological evaluation to albedo, roughness, metallic, and height-derived normal; noise, cellular, ramp, checker, brick nodes; bake grid | CPU per-sample evaluation only; no shader codegen, texture inputs, or editor; normal comes from height differences, not a authored normal map |
| 7 | Recast navmesh A* | `src/navmesh.rs` | Walkability from slope, step height, and agent-radius erosion; A* with corner-cut prevention and uphill cost; line-of-sight string pulling | Grid navmesh, not Recast polygon mesh; ledge cells are blocked rather than edge-forbidden; no crowd simulation, off-mesh links, or dynamic obstacles |
| 8 | ozz pose blending | `src/pose.rs` | Joint hierarchy validation, local TRS poses, slerp crossfade, weighted multi-pose blend, keyframe clip sampling, forward kinematics | No IK, animation compression, skinning, or file format; weighted rotation blend is successive slerp, exact for two poses and approximate beyond |
| 9 | meshoptimizer cache, quantize, LOD | `src/mesh.rs` | Greedy vertex-cache reorder with ACMR measurement, 8/16-bit position quantization with stated error bound, vertex-clustering LOD with merge/drop receipts | Cache optimizer scans its candidate frontier (not linear-time); LOD is clustering, not quadric edge collapse, so silhouettes coarsen visibly; no overdraw or fetch optimization |
| 10 | FastNoiseLite noise | `src/noise.rs` | Value, gradient, and cellular noise on a stable integer lattice hash; fBm, ridged, domain warp; ranges and continuity tested | 2D only; no OpenSimplex, no 3D/4D, no tileable mode |

Shared support: `src/math.rs` (Vec3, quaternion, 3x4 transform,
deterministic RNG, lattice hash) and `src/wasm.rs` (the scalar ABI).

## The boundary

Rust exports, mirrored exactly by the TypeScript bridge:

- `wk_abi_version` — bridge refuses a mismatch.
- `wk_noise2`, `wk_fbm2` — noise scalars in [-1, 1].
- `wk_splat_weight` — one splat layer weight; four layers sum to 1.
- `wk_clipmap_level` — clipmap ring for a viewer distance.

The bridge (`apps/map/lib/worldkit/worldkit.ts`) holds the system
manifest with per-system exposure, validates exports by name, throws
`WorldkitUnavailableError` instead of substituting a JavaScript
fallback that would disagree with Rust, and loads only from bytes or
a compiled module the caller supplies. It contains no URL and no
fetch: hosting the module is a deployment decision not yet made.

## Verification (2026-12-28, rustc 1.100)

- `cargo test` in `crates/worldkit`: 54 tests pass, including a
  compose-everything smoke test and property-style checks (greedy
  quad area equals naive area on a random grid, splat weights sum to
  1 across bands, quantization round trip inside its stated bound,
  elastic collision conserves momentum, sealed navmesh goal returns
  no path rather than a fake one).
- `cargo clippy --all-targets -- -D warnings`: clean.
- `cargo build --release --target wasm32-unknown-unknown`: succeeds;
  the module (1,812 bytes at measurement) instantiates in Node and
  its five scalar exports answer. The binary is not committed.
- `vitest run lib/worldkit/worldkit.test.ts`: 11 tests pass, including
  instantiating a hand-assembled fixture module through the real
  loader. The fixture is a test double for the ABI shape, not the
  Rust build, and says so in the test file.
- Strict `tsc --noEmit` over the bridge files: clean.

## What a next step would need (none of it done here)

1. A consumer with a real need, to design the buffer contract
   (meshes, particle pools, paths) instead of inventing one.
2. A hosting and caching decision for the `.wasm` artifact, plus a
   build step in CI that produces it from this crate.
3. Per-kernel depth where the partial column bites: box/mesh
   collision, polygon navmesh, quadric LOD, shader codegen.
4. Cameron's word before any of it touches the live site.
