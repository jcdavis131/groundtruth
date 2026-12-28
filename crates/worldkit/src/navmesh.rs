//! Navigation kernel, in the spirit of Recast/Detour: derive walkable
//! cells from a heightfield (slope + step-height rules, agent radius by
//! erosion), then A* over the grid with corner-cut prevention and
//! line-of-sight path smoothing (string pulling). Clean-room: this is
//! a grid navmesh, not Recast's polygon mesh — the walkability rules
//! and the search are the kernel; polygonization is the honest partial.

use crate::math::Vec3;
use crate::terrain::Heightfield;
use std::cmp::Ordering;
use std::collections::BinaryHeap;

#[derive(Clone, Copy, Debug)]
pub struct AgentParams {
    /// Max slope (1 - normal.y) the agent can walk.
    pub max_slope: f32,
    /// Max height step between adjacent cells.
    pub max_step: f32,
    /// Clearance in cells: walkable cells within this distance of a
    /// blocked cell are eroded away.
    pub radius_cells: usize,
}

impl Default for AgentParams {
    fn default() -> Self {
        Self {
            max_slope: 0.35,
            max_step: 0.6,
            radius_cells: 1,
        }
    }
}

#[derive(Clone, Debug)]
pub struct NavGrid {
    pub width: usize,
    pub height: usize,
    /// Metres per cell.
    pub cell: f32,
    /// World position of cell (0,0)'s centre.
    pub origin: Vec3,
    pub walkable: Vec<bool>,
    /// Ground height per cell (for path y values).
    pub heights: Vec<f32>,
}

impl NavGrid {
    pub fn new(width: usize, height: usize, cell: f32, origin: Vec3) -> Self {
        Self {
            width,
            height,
            cell,
            origin,
            walkable: vec![true; width * height],
            heights: vec![0.0; width * height],
        }
    }

    /// Build from a heightfield sampled at cell centres. A cell is
    /// walkable when its slope passes and no neighbour step exceeds
    /// max_step; then erosion applies the agent radius.
    pub fn from_heightfield(field: &Heightfield, cell: f32, agent: AgentParams) -> Self {
        let n = (field.world_size / cell).floor() as usize;
        let half = field.world_size * 0.5;
        let mut grid = Self::new(
            n,
            n,
            cell,
            Vec3::new(-half + cell * 0.5, 0.0, -half + cell * 0.5),
        );
        for iz in 0..n {
            for ix in 0..n {
                let (x, z) = grid.cell_world(ix, iz);
                let idx = iz * n + ix;
                grid.heights[idx] = field.height_at(x, z);
                grid.walkable[idx] = field.slope_at(x, z) <= agent.max_slope;
            }
        }
        // Step rule: a cell whose neighbour is much higher/lower is a
        // ledge edge; block the lower side's approach by marking cells
        // with an excessive step to any neighbour unwalkable. (A real
        // navmesh keeps the edge and forbids crossing it; blocking the
        // cell is the grid approximation, stated here honestly.)
        let heights = grid.heights.clone();
        for iz in 0..n {
            for ix in 0..n {
                let h = heights[iz * n + ix];
                for (dx, dz) in [(1i32, 0), (-1, 0), (0, 1), (0, -1)] {
                    let (nx, nz) = (ix as i32 + dx, iz as i32 + dz);
                    if nx < 0 || nz < 0 || nx >= n as i32 || nz >= n as i32 {
                        continue;
                    }
                    if (heights[nz as usize * n + nx as usize] - h).abs() > agent.max_step {
                        grid.walkable[iz * n + ix] = false;
                    }
                }
            }
        }
        grid.erode(agent.radius_cells);
        grid
    }

    /// Erode walkable area by `radius` cells (Chebyshev distance).
    pub fn erode(&mut self, radius: usize) {
        if radius == 0 {
            return;
        }
        let src = self.walkable.clone();
        for iz in 0..self.height {
            for ix in 0..self.width {
                if !src[iz * self.width + ix] {
                    continue;
                }
                let mut blocked = false;
                for dz in -(radius as i32)..=(radius as i32) {
                    for dx in -(radius as i32)..=(radius as i32) {
                        let (nx, nz) = (ix as i32 + dx, iz as i32 + dz);
                        if nx < 0
                            || nz < 0
                            || nx >= self.width as i32
                            || nz >= self.height as i32
                            || !src[nz as usize * self.width + nx as usize]
                        {
                            blocked = true;
                        }
                    }
                }
                if blocked {
                    self.walkable[iz * self.width + ix] = false;
                }
            }
        }
    }

    pub fn cell_world(&self, ix: usize, iz: usize) -> (f32, f32) {
        (
            self.origin.x + ix as f32 * self.cell,
            self.origin.z + iz as f32 * self.cell,
        )
    }
    pub fn world_cell(&self, x: f32, z: f32) -> Option<(usize, usize)> {
        let ix = ((x - self.origin.x) / self.cell).round() as i32;
        let iz = ((z - self.origin.z) / self.cell).round() as i32;
        if ix < 0 || iz < 0 || ix >= self.width as i32 || iz >= self.height as i32 {
            None
        } else {
            Some((ix as usize, iz as usize))
        }
    }
    pub fn is_walkable(&self, ix: usize, iz: usize) -> bool {
        ix < self.width && iz < self.height && self.walkable[iz * self.width + ix]
    }
    pub fn walkable_count(&self) -> usize {
        self.walkable.iter().filter(|w| **w).count()
    }
    fn point(&self, ix: usize, iz: usize) -> Vec3 {
        let (x, z) = self.cell_world(ix, iz);
        Vec3::new(x, self.heights[iz * self.width + ix], z)
    }

    /// Line of sight between two cells: sample along the segment at
    /// half-cell steps; every sample must land on a walkable cell.
    pub fn line_of_sight(&self, a: (usize, usize), b: (usize, usize)) -> bool {
        let (ax, az) = self.cell_world(a.0, a.1);
        let (bx, bz) = self.cell_world(b.0, b.1);
        let dist = ((bx - ax).powi(2) + (bz - az).powi(2)).sqrt();
        let steps = ((dist / (self.cell * 0.5)).ceil() as usize).max(1);
        for i in 0..=steps {
            let t = i as f32 / steps as f32;
            match self.world_cell(ax + (bx - ax) * t, az + (bz - az) * t) {
                Some((ix, iz)) if self.is_walkable(ix, iz) => {}
                _ => return false,
            }
        }
        true
    }

    /// A* path from start to goal cell (inclusive), 8-connected with
    /// corner-cut prevention, then string-pulled with line of sight.
    /// None when either end is unwalkable or no path exists — missing
    /// stays missing, never a straight line through a wall.
    pub fn find_path(&self, start: (usize, usize), goal: (usize, usize)) -> Option<Vec<Vec3>> {
        let cells = self.find_path_cells(start, goal)?;
        Some(
            self.smooth(&cells)
                .iter()
                .map(|&(ix, iz)| self.point(ix, iz))
                .collect(),
        )
    }

    pub fn find_path_cells(
        &self,
        start: (usize, usize),
        goal: (usize, usize),
    ) -> Option<Vec<(usize, usize)>> {
        if !self.is_walkable(start.0, start.1) || !self.is_walkable(goal.0, goal.1) {
            return None;
        }
        let idx = |ix: usize, iz: usize| iz * self.width + ix;
        let heuristic = |ix: usize, iz: usize| -> f32 {
            let dx = ix as f32 - goal.0 as f32;
            let dz = iz as f32 - goal.1 as f32;
            (dx * dx + dz * dz).sqrt()
        };
        #[derive(PartialEq)]
        struct Open {
            f: f32,
            cell: (usize, usize),
        }
        impl Eq for Open {}
        impl PartialOrd for Open {
            fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
                Some(self.cmp(other))
            }
        }
        impl Ord for Open {
            fn cmp(&self, other: &Self) -> Ordering {
                // Min-heap by f via reversed comparison.
                other.f.partial_cmp(&self.f).unwrap_or(Ordering::Equal)
            }
        }
        let mut g_score = vec![f32::INFINITY; self.width * self.height];
        let mut came_from: Vec<Option<(usize, usize)>> = vec![None; self.width * self.height];
        let mut open = BinaryHeap::new();
        g_score[idx(start.0, start.1)] = 0.0;
        open.push(Open {
            f: heuristic(start.0, start.1),
            cell: start,
        });
        while let Some(Open { cell, .. }) = open.pop() {
            if cell == goal {
                let mut path = vec![goal];
                let mut cur = goal;
                while let Some(prev) = came_from[idx(cur.0, cur.1)] {
                    path.push(prev);
                    cur = prev;
                }
                path.reverse();
                return Some(path);
            }
            let g = g_score[idx(cell.0, cell.1)];
            for dz in -1i32..=1 {
                for dx in -1i32..=1 {
                    if dx == 0 && dz == 0 {
                        continue;
                    }
                    let (nx, nz) = (cell.0 as i32 + dx, cell.1 as i32 + dz);
                    if nx < 0 || nz < 0 || nx >= self.width as i32 || nz >= self.height as i32 {
                        continue;
                    }
                    let (nx, nz) = (nx as usize, nz as usize);
                    if !self.is_walkable(nx, nz) {
                        continue;
                    }
                    // No cutting corners through blocked orthogonal cells.
                    if dx != 0 && dz != 0 {
                        let side_a = (cell.0 as i32 + dx) as usize;
                        let side_b = (cell.1 as i32 + dz) as usize;
                        if !self.is_walkable(side_a, cell.1) || !self.is_walkable(cell.0, side_b) {
                            continue;
                        }
                    }
                    let step = if dx != 0 && dz != 0 {
                        std::f32::consts::SQRT_2
                    } else {
                        1.0
                    };
                    // Mild uphill penalty so paths prefer gentle ground.
                    let climb =
                        (self.heights[idx(nx, nz)] - self.heights[idx(cell.0, cell.1)]).max(0.0);
                    let tentative = g + step + climb * 0.5;
                    if tentative < g_score[idx(nx, nz)] {
                        g_score[idx(nx, nz)] = tentative;
                        came_from[idx(nx, nz)] = Some(cell);
                        open.push(Open {
                            f: tentative + heuristic(nx, nz),
                            cell: (nx, nz),
                        });
                    }
                }
            }
        }
        None
    }

    /// String pulling: greedily skip ahead while line of sight holds.
    pub fn smooth(&self, cells: &[(usize, usize)]) -> Vec<(usize, usize)> {
        if cells.len() <= 2 {
            return cells.to_vec();
        }
        let mut out = vec![cells[0]];
        let mut anchor = 0;
        let mut probe = 2;
        while probe < cells.len() {
            if self.line_of_sight(cells[anchor], cells[probe]) {
                probe += 1;
            } else {
                out.push(cells[probe - 1]);
                anchor = probe - 1;
                probe = anchor + 2;
            }
        }
        out.push(cells[cells.len() - 1]);
        out
    }

    /// Total path length in metres (horizontal).
    pub fn path_length(path: &[Vec3]) -> f32 {
        path.windows(2)
            .map(|w| {
                let d = w[1] - w[0];
                (d.x * d.x + d.z * d.z).sqrt()
            })
            .sum()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn maze() -> NavGrid {
        // 11x11, wall down the middle with a gap at row 8.
        let mut g = NavGrid::new(11, 11, 1.0, Vec3::ZERO);
        for iz in 0..11 {
            if iz != 8 {
                g.walkable[iz * 11 + 5] = false;
            }
        }
        g
    }

    #[test]
    fn path_goes_through_the_gap() {
        let g = maze();
        let path = g.find_path((1, 1), (9, 1)).expect("path exists");
        assert!(path.len() >= 3);
        // Some waypoint must be at the gap row (z = 8) near the wall.
        assert!(
            path.iter()
                .any(|p| (p.z - 8.0).abs() < 1.5 && (p.x - 5.0).abs() < 2.0),
            "{path:?}"
        );
        let len = NavGrid::path_length(&path);
        assert!(len > 14.0 && len < 22.0, "length {len}");
    }

    #[test]
    fn sealed_goal_returns_none_not_a_fake_path() {
        let mut g = maze();
        g.walkable[8 * 11 + 5] = false; // close the gap
        assert!(g.find_path((1, 1), (9, 1)).is_none());
        assert!(g.find_path((5, 1), (9, 1)).is_none(), "start in wall");
    }

    #[test]
    fn open_field_path_smooths_to_two_points() {
        let g = NavGrid::new(20, 20, 1.0, Vec3::ZERO);
        let path = g.find_path((0, 0), (19, 19)).unwrap();
        assert_eq!(path.len(), 2, "{path:?}");
    }

    #[test]
    fn heightfield_walkability_slope_step_and_erosion() {
        // Flat plain with a steep cone in the middle.
        let field = Heightfield::from_fn(65, 64.0, |x, z| {
            let d = (x * x + z * z).sqrt();
            (20.0 - d).max(0.0)
        });
        let grid = NavGrid::from_heightfield(&field, 1.0, AgentParams::default());
        // Cone flanks are 45 degrees: centre blocked, far corner open.
        assert!(!grid.is_walkable(32, 32));
        assert!(grid.is_walkable(2, 2));
        assert!(grid.walkable_count() > 1000);
        // A path around the cone exists.
        assert!(grid.find_path((2, 32), (61, 32)).is_some());
    }

    #[test]
    fn erosion_closes_a_one_cell_door_for_a_wide_agent() {
        let mut g = maze();
        g.erode(1);
        // Gap cell (5,8) touches wall cells, so a radius-1 agent loses it.
        assert!(!g.is_walkable(5, 8));
        assert!(g.find_path((1, 1), (9, 1)).is_none());
    }
}
