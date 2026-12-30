//! Heights for houses that the map gives none for: made up from the size of the footprint and from the mapped heights around.

/// A house whose height is mapped: its number on the map, its middle and height in metres, its footprint in square metres.
#[derive(Clone, Copy, Debug)]
pub struct Told {
    pub id: u64,
    pub at: [f64; 2],
    pub area: f64,
    pub height: f64,
}

/// So many mapped heights at least decide between the rules, and so many at most are asked.
const JUDGES: usize = 8;
const ASKED: usize = 200;
/// Another rule than the one from the footprint has to be better by this much. In central Austin the neighbours do
/// just as well on mapped heights, but clearly worse on 196 houses without one that USGS has measured from the air.
const BETTER: f64 = 0.9;
/// Above this a made-up height grows only with the square root: who builds a tower tells the map about it.
const TALL: f64 = 24.0;

/// Height for a footprint that has none, from its area and the mean of the five nearest known heights.
/// Least squares on the logarithms of 322 known heights in central Austin. Ten-fold test there: log error 0.73,
/// against 0.96 for the neighbours alone. In Paris, London or Tokyo it gives about half of what is mapped.
pub fn estimate_height(area: f64, nearby_mean: Option<f64>) -> f32 {
    let a = area.max(1.0).ln();
    let h = match nearby_mean {
        Some(m) => -0.535 + 0.391 * a + 0.246 * m.max(1.0).ln(),
        None => -0.370 + 0.472 * a,
    };
    h.exp().clamp(3.0, 60.0) as f32
}

/// The most a made-up roof on posts is high: the middle one of 47 whose height is mapped in metres, and of the 9 from 1,000 square
/// metres up, in 11 cities.
pub fn canopy_height(area: f64) -> f32 {
    if area < 1000.0 { 5.0 } else { 9.5 }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Rule {
    /// From the footprint, with a little of the neighbours: `estimate_height`.
    Footprint,
    /// As high as the houses around: the middle one of the five nearest.
    Around,
    /// As high as houses of like size around, a little more if larger: the middle one of nine.
    Alike,
}

/// Makes heights up for one block, by the rule that would have told its mapped heights best.
pub struct Guess {
    told: Vec<Told>,
    pub rule: Rule,
}

/// The nearest few, nearest first.
struct Nearest {
    list: [(f64, usize); 9],
    n: usize,
}
impl Nearest {
    const NONE: Nearest = Nearest { list: [(f64::MAX, 0); 9], n: 0 };
    fn add(&mut self, d: f64, k: usize) {
        if d >= self.list[8].0 {
            return;
        }
        let mut i = 8;
        while i > 0 && self.list[i - 1].0 > d {
            self.list[i] = self.list[i - 1];
            i -= 1;
        }
        self.list[i] = (d, k);
        self.n = (self.n + 1).min(9);
    }
}

fn middle(list: &mut [f64]) -> f64 {
    list.sort_unstable_by(f64::total_cmp);
    let m = list.len() / 2;
    if list.len() % 2 == 1 { list[m] } else { (list[m - 1] + list[m]) / 2.0 }
}

impl Guess {
    pub fn new(told: &[Told]) -> Guess {
        let mut told = told.to_vec();
        // Mixed by their numbers: then the first are a fair sample, and the same one in whatever order a reply has them. A few houses
        // more or less change it by as few.
        told.sort_unstable_by_key(|t| t.id.wrapping_mul(0x9e37_79b9_7f4a_7c15));
        let mut guess = Guess { told, rule: Rule::Footprint };
        if guess.told.len() < JUDGES {
            return guess;
        }
        // Each asked house is left out in turn.
        let mut off = [0.0; 3];
        for (i, t) in guess.told.iter().enumerate().take(ASKED) {
            for (sum, h) in off.iter_mut().zip(guess.all(t.area, t.at, i)) {
                *sum += (h / t.height).ln().abs();
            }
        }
        let [footprint, around, alike] = off;
        if around.min(alike) < BETTER * footprint {
            guess.rule = if alike < around { Rule::Alike } else { Rule::Around };
        }
        guess
    }

    pub fn height(&self, area: f64, at: [f64; 2]) -> f32 {
        self.all(area, at, usize::MAX)[self.rule as usize] as f32
    }

    /// What each rule says, in the order of `Rule`, without the mapped house `but`.
    fn all(&self, area: f64, at: [f64; 2], but: usize) -> [f64; 3] {
        let (mut near, mut like) = (Nearest::NONE, Nearest::NONE);
        for (k, t) in self.told.iter().enumerate().filter(|t| t.0 != but) {
            let d = (t.at[0] - at[0]).powi(2) + (t.at[1] - at[1]).powi(2);
            near.add(d, k);
            if t.area < area * 3.0 && area < t.area * 3.0 {
                like.add(d, k);
            }
        }
        let mut five = [0.0; 5];
        let five = &mut five[..near.n.min(5)];
        for (h, n) in five.iter_mut().zip(near.list) {
            *h = self.told[n.1].height;
        }
        let mean = (!five.is_empty()).then(|| five.iter().sum::<f64>() / five.len() as f64);
        let footprint = estimate_height(area, mean) as f64;
        if five.is_empty() {
            return [footprint; 3];
        }
        let from = if like.n >= 3 { like } else { near };
        let mut nine = [0.0; 9];
        let nine = &mut nine[..from.n];
        for (h, n) in nine.iter_mut().zip(from.list) {
            let t = self.told[n.1];
            *h = t.height * (area / t.area).powf(0.2);
        }
        // Next to towers a kiosk stays a kiosk, and no tower is made up that would be the highest far and wide.
        let sober = |h: f64| {
            let h = if h > TALL { (h * TALL).sqrt() } else { h };
            h.min(area / 4.0).clamp(3.0, 60.0)
        };
        [footprint, sober(middle(five)), sober(middle(nine))]
    }
}
