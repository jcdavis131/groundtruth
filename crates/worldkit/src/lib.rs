//! worldkit — clean-room, zero-dependency Rust kernels for arXivIQ's
//! world layer, one module per inspiration. See AAA10.md for the map
//! from each of the ten reference systems to what is implemented here,
//! what is partial, and what is deliberately not claimed.
//!
//! Nothing here is wired into the live site. The crate builds natively
//! (cargo test) and for wasm32-unknown-unknown (scalar C ABI in
//! `wasm`); no .wasm binary is committed and no page loads one yet.

pub mod material;
pub mod math;
pub mod mesh;
pub mod navmesh;
pub mod noise;
pub mod particles;
pub mod physics;
pub mod pose;
pub mod scene;
pub mod terrain;
pub mod voxel;
pub mod wasm;

/// The ten systems, in AAA10.md order. The TypeScript bridge carries
/// the same list; a test on each side pins the count and the ids.
pub const SYSTEMS: [&str; 10] = [
    "scene",
    "physics",
    "particles",
    "terrain",
    "voxel",
    "material",
    "navmesh",
    "pose",
    "mesh",
    "noise",
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ten_systems_unique() {
        assert_eq!(SYSTEMS.len(), 10);
        let mut sorted = SYSTEMS.to_vec();
        sorted.sort_unstable();
        sorted.dedup();
        assert_eq!(sorted.len(), 10);
    }

    /// End-to-end smoke: noise terrain -> splat + navmesh path, voxel
    /// block -> greedy mesh -> cache order + LOD, material bake, pose
    /// blend, particles, physics rest, scene signal. One pass proving
    /// the kernels compose, not just compile.
    #[test]
    fn kernels_compose() {
        use math::Vec3;
        // Terrain from noise.
        let noise = noise::Noise {
            frequency: 0.02,
            ..noise::Noise::default()
        };
        let field = terrain::Heightfield::from_fn(65, 128.0, |x, z| 18.0 + noise.fbm(x, z) * 10.0);
        let rules = terrain::SplatRules::default();
        let w = rules.weights_at(&field, 0.0, 0.0);
        assert!((w.iter().sum::<f32>() - 1.0).abs() < 1e-5);
        let grid = navmesh::NavGrid::from_heightfield(
            &field,
            2.0,
            navmesh::AgentParams {
                radius_cells: 0,
                ..navmesh::AgentParams::default()
            },
        );
        assert!(grid.walkable_count() > 0);

        // Voxel -> quads; mesh optimize + LOD on a grid.
        let mut voxels = voxel::VoxelGrid::new([6, 6, 6]);
        voxels.fill_box([1, 1, 1], [5, 3, 5], 1);
        assert_eq!(voxels.greedy_mesh().len(), 6);
        let (positions, indices) = mesh::grid_mesh(16, 16.0);
        let optimized = mesh::optimize_vertex_cache(&indices, positions.len(), 32);
        assert!(mesh::acmr(&optimized, 32) <= mesh::acmr(&indices, 32) + 0.01);
        assert!(
            mesh::simplify_cluster(&positions, &indices, 2.0)
                .indices
                .len()
                < indices.len()
        );

        // Material, pose, particles, physics, scene.
        assert_eq!(material::weathered_brick().bake(8).len(), 64);
        let skel = pose::Skeleton::build(vec![
            pose::Joint {
                name: "root".into(),
                parent: None,
            },
            pose::Joint {
                name: "tip".into(),
                parent: Some(0),
            },
        ])
        .unwrap();
        let mut pose_a = pose::Pose::identity(2);
        pose_a.locals[1].translation = Vec3::new(1.0, 0.0, 0.0);
        let blended = pose::Pose::blend(&pose_a, &pose::Pose::identity(2), 0.5);
        assert_eq!(
            pose::joint_positions(&skel, &blended)[1],
            Vec3::new(0.5, 0.0, 0.0)
        );

        let cfg = particles::EmitterConfig::default();
        let mut pool = particles::ParticlePool::new(256, 1);
        pool.update(&cfg, 0.5);
        assert!(pool.alive() > 0);

        let mut world = physics::World::new();
        world.add(physics::Body::dynamic(Vec3::new(0.0, 2.0, 0.0), 0.5, 1.0));
        for _ in 0..300 {
            world.step(1.0 / 60.0);
        }
        assert!((world.bodies[0].position.y - 0.5).abs() < 1e-3);

        let mut scene = scene::Scene::new();
        let root = scene.add_node(None, "World").unwrap();
        let child = scene.add_node(Some(root), "Player").unwrap();
        assert!(scene.connect(child, "spawned", root, false));
        assert_eq!(
            scene.emit(child, "spawned", scene::SignalArg::None).len(),
            1
        );
    }
}
