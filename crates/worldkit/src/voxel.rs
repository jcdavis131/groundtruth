//! Voxel greedy meshing kernel, in the spirit of voxel terrain tools
//! (Godot Voxel / voxel meshing generally): exposed faces of a dense
//! material grid are merged into maximal coplanar rectangles of one
//! material, so a flat wall is one quad, not a thousand. Clean-room:
//! the greedy rectangle sweep is the textbook algorithm.
//!
//! Output is quads, not triangles: a renderer expands each quad to two
//! triangles with its own vertex format and UV rule.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Quad {
    pub material: u8,
    /// Face normal axis: 0 = x, 1 = y, 2 = z.
    pub axis: usize,
    /// +1 or -1 along `axis`.
    pub sign: i32,
    /// Voxel coordinates of the quad's minimum corner voxel.
    pub origin: [i32; 3],
    /// Extent along the two tangent axes (in voxel units).
    pub width: u32,
    pub height: u32,
}

impl Quad {
    pub fn area(&self) -> u32 {
        self.width * self.height
    }
    /// The two tangent axes for this quad's normal axis, in the order
    /// width/height measure along.
    pub fn tangent_axes(&self) -> (usize, usize) {
        ((self.axis + 1) % 3, (self.axis + 2) % 3)
    }
}

#[derive(Clone, Debug)]
pub struct VoxelGrid {
    pub dims: [usize; 3],
    /// Row-major x fastest; 0 = empty, anything else is a material id.
    pub cells: Vec<u8>,
}

impl VoxelGrid {
    pub fn new(dims: [usize; 3]) -> Self {
        Self {
            dims,
            cells: vec![0; dims[0] * dims[1] * dims[2]],
        }
    }
    fn index(&self, x: usize, y: usize, z: usize) -> usize {
        (z * self.dims[1] + y) * self.dims[0] + x
    }
    pub fn get(&self, x: i32, y: i32, z: i32) -> u8 {
        if x < 0 || y < 0 || z < 0 {
            return 0;
        }
        let (x, y, z) = (x as usize, y as usize, z as usize);
        if x >= self.dims[0] || y >= self.dims[1] || z >= self.dims[2] {
            return 0;
        }
        self.cells[self.index(x, y, z)]
    }
    pub fn set(&mut self, x: usize, y: usize, z: usize, material: u8) {
        let i = self.index(x, y, z);
        self.cells[i] = material;
    }
    pub fn fill_box(&mut self, min: [usize; 3], max_exclusive: [usize; 3], material: u8) {
        for z in min[2]..max_exclusive[2].min(self.dims[2]) {
            for y in min[1]..max_exclusive[1].min(self.dims[1]) {
                for x in min[0]..max_exclusive[0].min(self.dims[0]) {
                    self.set(x, y, z, material);
                }
            }
        }
    }
    pub fn solid_count(&self) -> usize {
        self.cells.iter().filter(|c| **c != 0).count()
    }

    /// Naive exposed-face count: the area greedy quads must cover.
    pub fn exposed_face_count(&self) -> usize {
        let mut count = 0;
        for z in 0..self.dims[2] as i32 {
            for y in 0..self.dims[1] as i32 {
                for x in 0..self.dims[0] as i32 {
                    if self.get(x, y, z) == 0 {
                        continue;
                    }
                    for (dx, dy, dz) in [
                        (1, 0, 0),
                        (-1, 0, 0),
                        (0, 1, 0),
                        (0, -1, 0),
                        (0, 0, 1),
                        (0, 0, -1),
                    ] {
                        if self.get(x + dx, y + dy, z + dz) == 0 {
                            count += 1;
                        }
                    }
                }
            }
        }
        count
    }

    /// Greedy mesh: for each of the 6 face directions and each slice
    /// along its axis, build a 2D mask of exposed faces and merge it
    /// into maximal same-material rectangles.
    pub fn greedy_mesh(&self) -> Vec<Quad> {
        let mut quads = Vec::new();
        for axis in 0..3 {
            let u_axis = (axis + 1) % 3;
            let v_axis = (axis + 2) % 3;
            for sign in [1i32, -1] {
                for slice in 0..self.dims[axis] {
                    let (nu, nv) = (self.dims[u_axis], self.dims[v_axis]);
                    // Mask of material ids whose face on this side is exposed.
                    let mut mask = vec![0u8; nu * nv];
                    for v in 0..nv {
                        for u in 0..nu {
                            let mut coord = [0i32; 3];
                            coord[axis] = slice as i32;
                            coord[u_axis] = u as i32;
                            coord[v_axis] = v as i32;
                            let material = self.get(coord[0], coord[1], coord[2]);
                            if material == 0 {
                                continue;
                            }
                            let mut neighbour = coord;
                            neighbour[axis] += sign;
                            if self.get(neighbour[0], neighbour[1], neighbour[2]) == 0 {
                                mask[v * nu + u] = material;
                            }
                        }
                    }
                    // Greedy rectangle merge over the mask.
                    for v in 0..nv {
                        let mut u = 0;
                        while u < nu {
                            let material = mask[v * nu + u];
                            if material == 0 {
                                u += 1;
                                continue;
                            }
                            // Grow width along u.
                            let mut width = 1;
                            while u + width < nu && mask[v * nu + u + width] == material {
                                width += 1;
                            }
                            // Grow height while whole rows match.
                            let mut height = 1;
                            'grow: while v + height < nv {
                                for du in 0..width {
                                    if mask[(v + height) * nu + u + du] != material {
                                        break 'grow;
                                    }
                                }
                                height += 1;
                            }
                            for dv in 0..height {
                                for du in 0..width {
                                    mask[(v + dv) * nu + u + du] = 0;
                                }
                            }
                            let mut origin = [0i32; 3];
                            origin[axis] = slice as i32;
                            origin[u_axis] = u as i32;
                            origin[v_axis] = v as i32;
                            quads.push(Quad {
                                material,
                                axis,
                                sign,
                                origin,
                                width: width as u32,
                                height: height as u32,
                            });
                            u += width;
                        }
                    }
                }
            }
        }
        quads
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::math::Rng;

    #[test]
    fn single_cube_is_six_quads() {
        let mut g = VoxelGrid::new([3, 3, 3]);
        g.set(1, 1, 1, 1);
        let quads = g.greedy_mesh();
        assert_eq!(quads.len(), 6);
        assert!(quads.iter().all(|q| q.area() == 1));
    }

    #[test]
    fn solid_block_merges_to_six_big_quads() {
        let mut g = VoxelGrid::new([8, 8, 8]);
        g.fill_box([1, 1, 1], [5, 4, 6], 2); // 4 x 3 x 5 block
        let quads = g.greedy_mesh();
        assert_eq!(quads.len(), 6, "{quads:?}");
        let area: u32 = quads.iter().map(|q| q.area()).sum();
        assert_eq!(area as usize, g.exposed_face_count());
        assert_eq!(area, 2 * (4 * 3 + 4 * 5 + 3 * 5));
    }

    #[test]
    fn materials_do_not_merge_across() {
        let mut g = VoxelGrid::new([4, 1, 1]);
        g.set(0, 0, 0, 1);
        g.set(1, 0, 0, 1);
        g.set(2, 0, 0, 2);
        g.set(3, 0, 0, 2);
        let quads = g.greedy_mesh();
        // Top faces: two quads (one per material), not one.
        let tops: Vec<&Quad> = quads
            .iter()
            .filter(|q| q.axis == 1 && q.sign == 1)
            .collect();
        assert_eq!(tops.len(), 2);
        assert!(tops.iter().all(|q| q.area() == 2));
    }

    #[test]
    fn greedy_area_always_equals_naive_area() {
        // Random blobby grid: merging may change quad count, never area.
        let mut rng = Rng::new(1234);
        let mut g = VoxelGrid::new([12, 10, 12]);
        for z in 0..12 {
            for y in 0..10 {
                for x in 0..12 {
                    if rng.next_f32() < 0.35 {
                        g.set(x, y, z, 1 + (rng.next_u64() % 3) as u8);
                    }
                }
            }
        }
        let quads = g.greedy_mesh();
        let area: u32 = quads.iter().map(|q| q.area()).sum();
        assert_eq!(area as usize, g.exposed_face_count());
        assert!(
            quads.len() < g.exposed_face_count(),
            "greedy should merge something"
        );
    }

    #[test]
    fn empty_grid_meshes_to_nothing() {
        let g = VoxelGrid::new([4, 4, 4]);
        assert!(g.greedy_mesh().is_empty());
        assert_eq!(g.exposed_face_count(), 0);
    }
}
