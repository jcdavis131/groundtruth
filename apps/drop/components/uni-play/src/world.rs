//! What the movers ask of the city, with bad answers filtered out in one place.

/// Ground and walls. Heights and positions in local metres: x east, y north, z up.
pub trait World {
    /// Height of the ground, `None` where nothing is loaded.
    fn ground(&self, x: f32, y: f32) -> Option<f32>;
    /// Nearest free position for an upright circle against walls taller than `z + 0.5`.
    fn push_out(&self, x: f32, y: f32, z: f32, radius: f32) -> [f32; 2];
    /// Share of the way from `from` to `to` that is free of walls and ground, 0..1.
    fn ray(&self, from: [f32; 3], to: [f32; 3]) -> f32;
}

/// Walls start to count this far above the feet; fixed by `World::push_out`.
const OVER: f64 = 0.5;

pub struct Safe<'a>(pub &'a dyn World);

impl Safe<'_> {
    pub fn ground(&self, x: f64, y: f64) -> Option<f64> {
        self.0.ground(x as f32, y as f32).filter(|g| g.is_finite()).map(f64::from)
    }

    /// How far a circle has to move to be clear, `None` when it already is.
    pub fn push(&self, x: f64, y: f64, z: f64, radius: f64) -> Option<[f64; 2]> {
        let (fx, fy) = (x as f32, y as f32);
        let [a, b] = self.0.push_out(fx, fy, z as f32, radius as f32);
        let d = [f64::from(a) - f64::from(fx), f64::from(b) - f64::from(fy)];
        (d[0].is_finite() && d[1].is_finite() && d[0].hypot(d[1]) > 1e-4).then_some(d)
    }

    /// Is there a building over this point whose roof is above `z`?
    pub fn roof_above(&self, x: f64, y: f64, z: f64) -> bool {
        self.push(x, y, z - OVER, 0.02).is_some()
    }

    /// Height of the roof here, known to be above `lo` and not above `hi`. The trait has no roofs, but walls that stop
    /// counting at a height give it away.
    pub fn roof(&self, x: f64, y: f64, mut lo: f64, mut hi: f64) -> f64 {
        for _ in 0..24 {
            if hi - lo < 0.002 {
                break;
            }
            let mid = 0.5 * (lo + hi);
            if self.roof_above(x, y, mid) { lo = mid } else { hi = mid }
        }
        hi
    }

    /// Land under a bridge deck, for feet or wheels at `z`. A ray that starts in the open must be above the real land,
    /// so whatever is overhead is a deck. Nothing from below the land, nor with no land near, as on a deck under another.
    pub fn below(&self, x: f64, y: f64, z: f64) -> Option<f64> {
        const UP: f64 = 1.0;
        const REACH: f64 = 3.5;
        let t = self.ray([x, y, z + UP], [x, y, z + UP - REACH]);
        (t > 0.0 && t < 1.0).then_some(z + UP - REACH * t)
    }

    pub fn ray(&self, from: [f64; 3], to: [f64; 3]) -> f64 {
        let f = |p: [f64; 3]| [p[0] as f32, p[1] as f32, p[2] as f32];
        let t = f64::from(self.0.ray(f(from), f(to)));
        if t.is_finite() { t.clamp(0.0, 1.0) } else { 0.0 }
    }
}
