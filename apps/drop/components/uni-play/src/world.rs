//! What the movers ask of the city, with bad answers filtered out in one place.

/// Ground and walls. Heights and positions in local metres: x east, y north, z up.
pub trait World {
    /// Height of the ground, `None` where nothing is loaded.
    fn ground(&self, x: f32, y: f32) -> Option<f32>;
    /// Nearest free position for an upright circle against walls taller than `z + 0.5`.
    fn push_out(&self, x: f32, y: f32, z: f32, radius: f32) -> [f32; 2];
    /// The same for one of the circles of a car whose middle is at `z`: its wheels carry it at `under` there. Whatever is lower than a
    /// house may be over the one and not over the other. What the car is `over`, as `World::over` told it, does not stop it.
    fn push_wheels(&self, x: f32, y: f32, z: f32, _under: f32, radius: f32, _over: &[u64]) -> [f32; 2] {
        self.push_out(x, y, z, radius)
    }
    /// Which way is out, for whoever goes a few centimetres of it and asks again at the next step: the same as `push_wheels` for a circle of
    /// a car, whose `under` and `over` are the `wheels`, else as `push_out`. Where that would take long the world may answer a way that is
    /// not the shortest, or the place itself: `left` is how much it may still look at, for all that is asked in a step of the game, and it
    /// takes off what it did.
    fn way_out(&self, x: f32, y: f32, z: f32, radius: f32, wheels: Option<(f32, &[u64])>, _left: &mut u32) -> [f32; 2] {
        match wheels {
            Some((under, over)) => self.push_wheels(x, y, z, under, radius, over),
            None => self.push_out(x, y, z, radius),
        }
    }
    /// Is there room for the circle where it is, so that `push_wheels` would leave it there if it is one of a car, whose `under` and `over`
    /// are the `wheels`, and else `push_out`? Whoever does not go the way out should not ask which it is.
    fn has_room(&self, x: f32, y: f32, z: f32, radius: f32, wheels: Option<(f32, &[u64])>) -> bool {
        let to = match wheels {
            Some((under, over)) => self.push_wheels(x, y, z, under, radius, over),
            None => self.push_out(x, y, z, radius),
        };
        Safe::way(x, y, to).is_none()
    }
    /// What a car is over, by numbers of the world's own: its middle is at `z`, and each of its circles is told as where it is, how high
    /// its wheels carry it there and its radius. What it was over `before` it may still be over when it is lower than that, and
    /// however `deep` it is if that is asked: then `before` holds only what it has sunk past. All these lists of numbers rise, and none is
    /// in one twice.
    fn over(&self, _z: f32, _circles: &[[f32; 4]], _before: &[u64], _deep: bool) -> Vec<u64> {
        Vec::new()
    }
    /// Highest roof here of what a car is `over`: its wheels stand on it, however far below it they come from.
    fn roof_of(&self, _x: f32, _y: f32, _over: &[u64]) -> Option<f32> {
        None
    }
    /// Share of the way from `from` to `to` that is free of walls and ground, 0..1.
    fn ray(&self, from: [f32; 3], to: [f32; 3]) -> f32;
    /// How high the feet of a circle now at `z` can rise before its head meets something that hangs above it, `None`
    /// where nothing does. `push_out` counts that as a wall once the feet are higher.
    fn headroom(&self, _x: f32, _y: f32, _z: f32, _radius: f32) -> Option<f32> {
        None
    }
    /// Top of the highest thing here that hangs in the air and does not reach above `z`.
    fn hanging_top(&self, _x: f32, _y: f32, _z: f32) -> Option<f32> {
        None
    }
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
        Self::way(x as f32, y as f32, self.0.push_out(x as f32, y as f32, z as f32, radius as f32))
    }
    /// The same for a circle of a car, see `World::push_wheels`.
    pub fn push_wheels(&self, x: f64, y: f64, z: f64, under: f64, radius: f64, over: &[u64]) -> Option<[f64; 2]> {
        Self::way(x as f32, y as f32, self.0.push_wheels(x as f32, y as f32, z as f32, under as f32, radius as f32, over))
    }
    /// Which way is out, see `World::way_out`: not to be gone at once, and maybe none where it is not soon found.
    pub fn way_out(&self, x: f64, y: f64, z: f64, radius: f64, left: &mut u32) -> Option<[f64; 2]> {
        Self::way(x as f32, y as f32, self.0.way_out(x as f32, y as f32, z as f32, radius as f32, None, left))
    }
    /// The same for a circle of a car.
    #[allow(clippy::too_many_arguments)]
    pub fn way_out_wheels(&self, x: f64, y: f64, z: f64, under: f64, radius: f64, over: &[u64], left: &mut u32) -> Option<[f64; 2]> {
        Self::way(x as f32, y as f32, self.0.way_out(x as f32, y as f32, z as f32, radius as f32, Some((under as f32, over)), left))
    }
    pub fn has_room(&self, x: f64, y: f64, z: f64, radius: f64) -> bool {
        self.0.has_room(x as f32, y as f32, z as f32, radius as f32, None)
    }
    /// The same for a circle of a car.
    pub fn room_for_wheels(&self, x: f64, y: f64, z: f64, under: f64, radius: f64, over: &[u64]) -> bool {
        self.0.has_room(x as f32, y as f32, z as f32, radius as f32, Some((under as f32, over)))
    }
    pub fn roof_of(&self, x: f64, y: f64, over: &[u64]) -> Option<f64> {
        self.0.roof_of(x as f32, y as f32, over).filter(|h| h.is_finite()).map(f64::from)
    }
    fn way(x: f32, y: f32, [a, b]: [f32; 2]) -> Option<[f64; 2]> {
        let d = [f64::from(a) - f64::from(x), f64::from(b) - f64::from(y)];
        (d[0].is_finite() && d[1].is_finite() && d[0].hypot(d[1]) > 1e-4).then_some(d)
    }

    /// How high feet at `z` can rise here: never less than `z`, and without end where nothing hangs.
    pub fn headroom(&self, x: f64, y: f64, z: f64, radius: f64) -> f64 {
        let top = self.0.headroom(x as f32, y as f32, z as f32, radius as f32).filter(|h| h.is_finite());
        top.map_or(f64::INFINITY, |h| f64::from(h).max(z))
    }
    pub fn hanging_top(&self, x: f64, y: f64, z: f64) -> Option<f64> {
        self.0.hanging_top(x as f32, y as f32, z as f32).filter(|h| h.is_finite()).map(f64::from)
    }

    /// Is there a building over this point whose roof is above `z`?
    pub fn roof_above(&self, x: f64, y: f64, z: f64) -> bool {
        !self.has_room(x, y, z - OVER, 0.02)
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
