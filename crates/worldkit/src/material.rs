//! Procedural PBR material graph kernel, in the spirit of Material
//! Maker: a DAG of scalar/colour nodes evaluated per texel into
//! albedo / roughness / metallic / normal, with cycle detection and a
//! topological evaluation order computed once. Clean-room: node kinds
//! are the generic ones every such tool has; no shader codegen here,
//! evaluation is CPU per-sample (the honest partial — a GPU path would
//! compile the same graph to WGSL/GLSL).

use crate::math::{clamp, Vec3};
use crate::noise::Noise;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rgba {
    pub r: f32,
    pub g: f32,
    pub b: f32,
    pub a: f32,
}

impl Rgba {
    pub const fn new(r: f32, g: f32, b: f32, a: f32) -> Self {
        Self { r, g, b, a }
    }
    pub fn grey(v: f32) -> Self {
        Self::new(v, v, v, 1.0)
    }
    pub fn lerp(self, o: Self, t: f32) -> Self {
        let t = clamp(t, 0.0, 1.0);
        Self::new(
            self.r + (o.r - self.r) * t,
            self.g + (o.g - self.g) * t,
            self.b + (o.b - self.b) * t,
            self.a + (o.a - self.a) * t,
        )
    }
    fn map(self, f: impl Fn(f32) -> f32) -> Self {
        Self::new(f(self.r), f(self.g), f(self.b), f(self.a))
    }
}

pub type NodeId = usize;

/// Node kinds. Inputs are indices of earlier-or-any nodes; the graph
/// builder validates and topologically sorts, so forward references in
/// construction order are fine as long as the graph is acyclic.
#[derive(Clone, Debug)]
pub enum Node {
    Const(Rgba),
    /// UV coordinates as colour: r = u, g = v.
    Uv,
    /// fBm noise (scalar, broadcast to rgb), scaled by frequency.
    Noise {
        seed: u32,
        frequency: f32,
        octaves: u32,
    },
    /// Cellular F1 distance as scalar.
    Cellular {
        seed: u32,
        frequency: f32,
    },
    Mix {
        a: NodeId,
        b: NodeId,
        t: NodeId,
    },
    Add(NodeId, NodeId),
    Multiply(NodeId, NodeId),
    Invert(NodeId),
    /// Colour ramp: map input luminance through gradient stops.
    Ramp {
        input: NodeId,
        stops: Vec<(f32, Rgba)>,
    },
    /// Checkerboard with `cells` squares across UV space.
    Checker {
        cells: f32,
        a: Rgba,
        b: Rgba,
    },
    /// Bricks: running-bond pattern; mortar where the brick mask is 0.
    Bricks {
        rows: f32,
        cols: f32,
        mortar: f32,
    },
}

impl Node {
    fn inputs(&self) -> Vec<NodeId> {
        match self {
            Node::Const(_)
            | Node::Uv
            | Node::Noise { .. }
            | Node::Cellular { .. }
            | Node::Checker { .. }
            | Node::Bricks { .. } => Vec::new(),
            Node::Mix { a, b, t } => vec![*a, *b, *t],
            Node::Add(a, b) | Node::Multiply(a, b) => vec![*a, *b],
            Node::Invert(a) => vec![*a],
            Node::Ramp { input, .. } => vec![*input],
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum GraphError {
    Cycle,
    BadInput { node: NodeId, input: NodeId },
    BadOutput(NodeId),
}

pub struct MaterialGraph {
    nodes: Vec<Node>,
    order: Vec<NodeId>,
    pub albedo: NodeId,
    pub roughness: NodeId,
    pub metallic: NodeId,
    /// Height source for normal derivation; None = flat normal.
    pub height: Option<NodeId>,
    pub normal_strength: f32,
}

#[derive(Clone, Copy, Debug)]
pub struct PbrSample {
    pub albedo: Rgba,
    pub roughness: f32,
    pub metallic: f32,
    /// Tangent-space normal, +Z out of the surface.
    pub normal: Vec3,
}

impl MaterialGraph {
    pub fn build(
        nodes: Vec<Node>,
        albedo: NodeId,
        roughness: NodeId,
        metallic: NodeId,
        height: Option<NodeId>,
    ) -> Result<Self, GraphError> {
        for (i, node) in nodes.iter().enumerate() {
            for input in node.inputs() {
                if input >= nodes.len() {
                    return Err(GraphError::BadInput { node: i, input });
                }
            }
        }
        for out in [albedo, roughness, metallic] {
            if out >= nodes.len() {
                return Err(GraphError::BadOutput(out));
            }
        }
        if let Some(h) = height {
            if h >= nodes.len() {
                return Err(GraphError::BadOutput(h));
            }
        }
        // Kahn topological sort; leftover nodes mean a cycle.
        let mut indegree = vec![0usize; nodes.len()];
        let mut dependents: Vec<Vec<NodeId>> = vec![Vec::new(); nodes.len()];
        for (i, node) in nodes.iter().enumerate() {
            for input in node.inputs() {
                indegree[i] += 1;
                dependents[input].push(i);
            }
        }
        let mut ready: Vec<NodeId> = (0..nodes.len()).filter(|i| indegree[*i] == 0).collect();
        let mut order = Vec::with_capacity(nodes.len());
        while let Some(n) = ready.pop() {
            order.push(n);
            for &d in &dependents[n] {
                indegree[d] -= 1;
                if indegree[d] == 0 {
                    ready.push(d);
                }
            }
        }
        if order.len() != nodes.len() {
            return Err(GraphError::Cycle);
        }
        Ok(Self {
            nodes,
            order,
            albedo,
            roughness,
            metallic,
            height,
            normal_strength: 1.0,
        })
    }

    pub fn node_count(&self) -> usize {
        self.nodes.len()
    }

    fn eval_all(&self, u: f32, v: f32) -> Vec<Rgba> {
        let mut values = vec![Rgba::grey(0.0); self.nodes.len()];
        for &i in &self.order {
            values[i] = match &self.nodes[i] {
                Node::Const(c) => *c,
                Node::Uv => Rgba::new(u, v, 0.0, 1.0),
                Node::Noise {
                    seed,
                    frequency,
                    octaves,
                } => {
                    let n = Noise {
                        seed: *seed,
                        frequency: *frequency,
                        octaves: *octaves,
                        ..Noise::default()
                    };
                    Rgba::grey(n.fbm01(u, v))
                }
                Node::Cellular { seed, frequency } => {
                    let (f1, _) = crate::noise::cellular_2d(u * frequency, v * frequency, *seed);
                    Rgba::grey(clamp(f1, 0.0, 1.0))
                }
                Node::Mix { a, b, t } => values[*a].lerp(values[*b], values[*t].r),
                Node::Add(a, b) => {
                    let (x, y) = (values[*a], values[*b]);
                    Rgba::new(x.r + y.r, x.g + y.g, x.b + y.b, x.a + y.a)
                }
                Node::Multiply(a, b) => {
                    let (x, y) = (values[*a], values[*b]);
                    Rgba::new(x.r * y.r, x.g * y.g, x.b * y.b, x.a * y.a)
                }
                Node::Invert(a) => values[*a].map(|c| 1.0 - c),
                Node::Ramp { input, stops } => {
                    let x = values[*input];
                    let lum = 0.2126 * x.r + 0.7152 * x.g + 0.0722 * x.b;
                    ramp_sample(stops, lum)
                }
                Node::Checker { cells, a, b } => {
                    let cx = (u * cells).floor() as i32;
                    let cy = (v * cells).floor() as i32;
                    if (cx + cy).rem_euclid(2) == 0 {
                        *a
                    } else {
                        *b
                    }
                }
                Node::Bricks { rows, cols, mortar } => {
                    let row = (v * rows).floor();
                    let offset = if (row as i32).rem_euclid(2) == 0 {
                        0.0
                    } else {
                        0.5
                    };
                    let fu = (u * cols + offset).fract();
                    let fv = (v * rows).fract();
                    let inside =
                        fu > *mortar && fu < 1.0 - mortar && fv > *mortar && fv < 1.0 - mortar;
                    Rgba::grey(if inside { 1.0 } else { 0.0 })
                }
            };
        }
        values
    }

    fn height_at(&self, u: f32, v: f32) -> f32 {
        match self.height {
            Some(h) => self.eval_all(u, v)[h].r,
            None => 0.0,
        }
    }

    /// Evaluate the PBR outputs at one UV point. The normal comes from
    /// Sobel-style central differences of the height node.
    pub fn sample(&self, u: f32, v: f32) -> PbrSample {
        let values = self.eval_all(u, v);
        let normal = if self.height.is_some() {
            let eps = 1.0 / 256.0;
            let dx = self.height_at(u + eps, v) - self.height_at(u - eps, v);
            let dy = self.height_at(u, v + eps) - self.height_at(u, v - eps);
            Vec3::new(
                -dx * self.normal_strength,
                -dy * self.normal_strength,
                2.0 * eps,
            )
            .normalized()
        } else {
            Vec3::new(0.0, 0.0, 1.0)
        };
        PbrSample {
            albedo: values[self.albedo].map(|c| clamp(c, 0.0, 1.0)),
            roughness: clamp(values[self.roughness].r, 0.0, 1.0),
            metallic: clamp(values[self.metallic].r, 0.0, 1.0),
            normal,
        }
    }

    /// Bake a size x size grid of samples (row-major, v upward).
    pub fn bake(&self, size: usize) -> Vec<PbrSample> {
        let mut out = Vec::with_capacity(size * size);
        for iy in 0..size {
            for ix in 0..size {
                out.push(self.sample(
                    (ix as f32 + 0.5) / size as f32,
                    (iy as f32 + 0.5) / size as f32,
                ));
            }
        }
        out
    }
}

fn ramp_sample(stops: &[(f32, Rgba)], t: f32) -> Rgba {
    if stops.is_empty() {
        return Rgba::grey(t);
    }
    let mut sorted: Vec<(f32, Rgba)> = stops.to_vec();
    sorted.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    if t <= sorted[0].0 {
        return sorted[0].1;
    }
    for w in sorted.windows(2) {
        if t <= w[1].0 {
            let span = (w[1].0 - w[0].0).max(1e-9);
            return w[0].1.lerp(w[1].1, (t - w[0].0) / span);
        }
    }
    sorted[sorted.len() - 1].1
}

/// A worked example: weathered brick — brick mask drives albedo mix and
/// height, noise drives roughness variation. Used by tests and docs.
pub fn weathered_brick() -> MaterialGraph {
    let nodes = vec![
        Node::Bricks {
            rows: 8.0,
            cols: 4.0,
            mortar: 0.06,
        }, // 0 mask
        Node::Const(Rgba::new(0.55, 0.25, 0.18, 1.0)), // 1 brick colour
        Node::Const(Rgba::new(0.75, 0.72, 0.68, 1.0)), // 2 mortar colour
        Node::Mix { a: 2, b: 1, t: 0 },                // 3 albedo base
        Node::Noise {
            seed: 42,
            frequency: 6.0,
            octaves: 4,
        }, // 4 grime
        Node::Ramp {
            input: 4,
            stops: vec![(0.0, Rgba::grey(0.55)), (1.0, Rgba::grey(1.0))],
        }, // 5 albedo tint
        Node::Multiply(3, 5),                          // 6 albedo
        Node::Ramp {
            input: 4,
            stops: vec![(0.0, Rgba::grey(0.95)), (1.0, Rgba::grey(0.7))],
        }, // 7 roughness
        Node::Const(Rgba::grey(0.0)),                  // 8 metallic
    ];
    let mut graph =
        MaterialGraph::build(nodes, 6, 7, 8, Some(0)).expect("example graph is acyclic");
    graph.normal_strength = 0.02;
    graph
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cycle_and_bad_input_are_rejected() {
        let cyclic = vec![
            Node::Invert(1),
            Node::Invert(0),
            Node::Const(Rgba::grey(0.0)),
        ];
        assert_eq!(
            MaterialGraph::build(cyclic, 0, 2, 2, None).err(),
            Some(GraphError::Cycle)
        );
        let bad = vec![Node::Invert(9), Node::Const(Rgba::grey(0.0))];
        assert!(matches!(
            MaterialGraph::build(bad, 0, 1, 1, None).err(),
            Some(GraphError::BadInput { .. })
        ));
    }

    #[test]
    fn checker_alternates() {
        let nodes = vec![
            Node::Checker {
                cells: 2.0,
                a: Rgba::grey(0.0),
                b: Rgba::grey(1.0),
            },
            Node::Const(Rgba::grey(0.5)),
            Node::Const(Rgba::grey(0.0)),
        ];
        let g = MaterialGraph::build(nodes, 0, 1, 2, None).unwrap();
        assert_eq!(g.sample(0.25, 0.25).albedo.r, 0.0);
        assert_eq!(g.sample(0.75, 0.25).albedo.r, 1.0);
        assert_eq!(g.sample(0.75, 0.75).albedo.r, 0.0);
        assert_eq!(g.sample(0.25, 0.25).normal, Vec3::new(0.0, 0.0, 1.0));
    }

    #[test]
    fn brick_example_bakes_in_range_with_variation() {
        let g = weathered_brick();
        let baked = g.bake(32);
        assert_eq!(baked.len(), 1024);
        for s in &baked {
            assert!((0.0..=1.0).contains(&s.albedo.r));
            assert!((0.0..=1.0).contains(&s.roughness));
            assert_eq!(s.metallic, 0.0);
            assert!((s.normal.length() - 1.0).abs() < 1e-4);
            assert!(s.normal.z > 0.0);
        }
        let reds: Vec<f32> = baked.iter().map(|s| s.albedo.r).collect();
        let min = reds.iter().fold(f32::MAX, |a, b| a.min(*b));
        let max = reds.iter().fold(f32::MIN, |a, b| a.max(*b));
        assert!(max - min > 0.1, "albedo should vary: {min}..{max}");
        // Some normals tilt at mortar edges.
        assert!(baked
            .iter()
            .any(|s| s.normal.x.abs() > 0.01 || s.normal.y.abs() > 0.01));
    }

    #[test]
    fn ramp_endpoints_and_midpoint() {
        let stops = vec![
            (0.0, Rgba::new(0.0, 0.0, 0.0, 1.0)),
            (1.0, Rgba::new(1.0, 0.5, 0.0, 1.0)),
        ];
        assert_eq!(ramp_sample(&stops, -1.0).r, 0.0);
        assert!((ramp_sample(&stops, 0.5).g - 0.25).abs() < 1e-6);
        assert_eq!(ramp_sample(&stops, 2.0).r, 1.0);
    }
}
