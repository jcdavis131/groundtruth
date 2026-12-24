//! What grows or lies on the ground, as a picture of the cell.
use crate::poly::P2;

/// Pixels along each side, about 4 m each.
pub const COVER: usize = 256;
/// Lines looked at in every row of pixels.
const FINE: usize = 8;
/// Parts of a pixel across.
const PARTS: f64 = 256.0;
/// Crossings of lines and outlines after which the rest of the areas is left out.
const MOST: usize = 3_000_000;

/// Position of a kind of area in a pixel.
pub(crate) fn channel(kind: &str) -> Option<usize> {
    ["grass", "wood", "sand", "paved"].iter().position(|k| *k == kind)
}

/// Areas painted one after the other; what overlaps in one channel counts once.
pub(crate) struct Painter {
    bounds: [f64; 4],
    /// Change of coverage from pixel to pixel, four channels.
    change: Vec<i32>,
    crossed: Vec<u32>,
    used: usize,
}
impl Painter {
    pub fn new(bounds: [f64; 4]) -> Self {
        Self { bounds, change: vec![0; (COVER + 2) * COVER * 4], crossed: Vec::new(), used: 0 }
    }
    /// Even-odd over all rings. False when there was no room for it.
    pub fn paint(&mut self, rings: &[Vec<P2>], channel: usize) -> bool {
        let [w, s, e, n] = self.bounds;
        let (sx, sy) = (COVER as f64 * PARTS / (e - w), (COVER * FINE) as f64 / (n - s));
        let lines = COVER * FINE;
        self.crossed.clear();
        for ring in rings {
            for (i, &p) in ring.iter().enumerate() {
                let q = ring[(i + 1) % ring.len()];
                // Lines are counted from the north and run through the middle of their share.
                let (a, b) = ([(p[0] - w) * sx, (n - p[1]) * sy - 0.5], [(q[0] - w) * sx, (n - q[1]) * sy - 0.5]);
                let (a, b) = if a[1] <= b[1] { (a, b) } else { (b, a) };
                let (from, to) = (a[1].ceil().max(0.0) as usize, (b[1].ceil().max(0.0) as usize).min(lines));
                if from >= to {
                    continue;
                }
                self.used += to - from;
                if self.used > MOST {
                    return false;
                }
                let slope = (b[0] - a[0]) / (b[1] - a[1]);
                for line in from..to {
                    let x = (a[0] + (line as f64 - a[1]) * slope).clamp(0.0, COVER as f64 * PARTS);
                    self.crossed.push((line as u32) << 17 | x.round() as u32);
                }
            }
        }
        self.crossed.sort_unstable();
        // Closed rings cross every line an even number of times.
        for pair in self.crossed.as_chunks::<2>().0 {
            debug_assert_eq!(pair[0] >> 17, pair[1] >> 17);
            let row = (pair[0] >> 17) as usize / FINE;
            for (at, sign) in [(pair[0] & 0x1_FFFF, 1), (pair[1] & 0x1_FFFF, -1)] {
                let (pixel, part) = ((at / PARTS as u32) as usize, (at % PARTS as u32) as i32);
                let k = (row * (COVER + 2) + pixel) * 4 + channel;
                self.change[k] += sign * (PARTS as i32 - part);
                self.change[k + 4] += sign * part;
            }
        }
        true
    }
    pub fn finish(self) -> Vec<u8> {
        let mut out = vec![0u8; COVER * COVER * 4];
        let whole = PARTS as i32 * FINE as i32;
        for row in 0..COVER {
            let mut sum = [0i32; 4];
            for x in 0..COVER {
                for (c, sum) in sum.iter_mut().enumerate() {
                    *sum += self.change[(row * (COVER + 2) + x) * 4 + c];
                    out[(row * COVER + x) * 4 + c] = ((*sum).clamp(0, whole) * 255 / whole) as u8;
                }
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn paints_shares_of_pixels() {
        let mut p = Painter::new([0.0, 0.0, 1024.0, 1024.0]);
        // Ten metres by eight, its north edge on a row and its east edge in the middle of a pixel, with a hole.
        let ring = |x0: f64, y0: f64, x1: f64, y1: f64| vec![[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
        assert!(p.paint(&[ring(0.0, 1012.0, 10.0, 1020.0), ring(4.0, 1016.0, 8.0, 1020.0)], 1));
        assert!(p.paint(&[ring(500.0, -50.0, 2000.0, 100.0)], 3));
        let out = p.finish();
        let at = |x: usize, row: usize| [0, 1, 2, 3].map(|c| out[(row * COVER + x) * 4 + c]);
        assert_eq!(at(0, 0), [0; 4], "row 0 is the north edge");
        assert_eq!([at(0, 1)[1], at(1, 1)[1], at(2, 1)[1], at(3, 1)[1]], [255, 0, 127, 0]);
        assert_eq!([at(0, 2)[1], at(1, 2)[1], at(2, 2)[1]], [255, 255, 127]);
        assert_eq!([at(124, 255)[3], at(125, 255)[3], at(255, 255)[3], at(255, 231)[3], at(255, 230)[3]], [0, 255, 255, 255, 0]);
    }
}
