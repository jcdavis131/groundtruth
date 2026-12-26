//! Streets for people on foot, as a net of their own: no car ever finds them. Where one meets a street with pavements it
//! ends on the pavement, and people turn from the one into the other.

use crate::math::*;
use crate::net::{Near, Net, PAVEMENT, Way, blank, in_street};
use std::collections::HashMap;
use uni_city::{CellKey, City};

/// How far from the middle of the pavement a foot street may end and still lead onto it.
const NEAR: f32 = 4.0;
/// Furthest that the street it meets may take from a foot street.
const MOUTH: f32 = 30.0;

/// Where a foot street leads onto a pavement: `s` metres along that edge, on its right (1) or left (-1).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Mouth {
    pub edge: u32,
    pub side: f32,
    pub s: f32,
}

#[derive(Clone, Debug)]
pub struct Lane {
    /// The line among the net's paths.
    pub path: u32,
    pub half: f32,
    /// Its node at the start and at the end.
    pub nodes: [u32; 2],
    /// Metres at each end that lie in another street.
    pub trim: [f32; 2],
    pub mouth: [Option<Mouth>; 2],
    /// Of use to somebody walking: not all of it lies in another street or in a tunnel, and no cars drive over it.
    pub open: bool,
    bridge: bool,
}

#[derive(Clone, Debug, Default)]
pub struct Foot {
    pub lanes: Vec<Lane>,
    /// The lanes at each node, and whether they end there.
    pub nodes: Vec<Vec<(u32, bool)>>,
    /// The mouths on each edge, with the lane and which end of it.
    pub mouths: HashMap<u32, Vec<(Mouth, u32, bool)>>,
}

impl Lane {
    /// How far off its middle somebody walks who keeps `inset` metres from the kerb of a pavement.
    fn aside(&self, inset: f32) -> f32 {
        (inset / PAVEMENT).clamp(0.0, 1.0) * (self.half - 0.35).max(0.0)
    }
    /// The first or last place to walk on, metres along.
    pub fn end(&self, net: &Net, at_b: bool) -> f32 {
        if at_b { net.paths[self.path as usize].len - self.trim[1] } else { self.trim[0] }
    }
}

impl Net {
    /// A place on a foot street for somebody walking its way (1) or against it (-1), who keeps to the right.
    pub fn on_foot(&self, lane: u32, s: f32, way: f32, inset: f32) -> P2 {
        let l = &self.foot.lanes[lane as usize];
        add(flat(self.at(l.path, s)), mul(right(self.along(l.path, s)), way * l.aside(inset)))
    }

    /// Takes over the foot street of this number, and says about how long that took. None when there are no more.
    pub(crate) fn foot_street(&mut self, city: &City, blocks: &[CellKey], ids: &mut HashMap<i64, u32>, number: usize) -> Option<usize> {
        let mut before = 0;
        let road = blocks.iter().filter_map(|&b| city.cell(b)).find_map(|c| {
            let found = c.paths.get(number - before);
            before += if found.is_none() { c.paths.len() } else { 0 };
            found
        })?;
        let mut points: Vec<P3> = Vec::with_capacity(road.points.len());
        for p in road.points.iter().filter(|p| p.iter().all(|v| v.abs() < 1e5)) {
            if points.last().is_none_or(|q| dist(flat(*q), flat(*p)) > 0.05) {
                points.push(*p);
            }
        }
        let (Some(&a), Some(&b), true) = (road.nodes.first(), road.nodes.last(), points.len() > 1) else { return Some(1) };
        let lane = self.foot.lanes.len() as u32;
        let nodes = [a, b].map(|id| {
            let fresh = self.foot.nodes.len() as u32;
            let n = *ids.entry(id).or_insert(fresh);
            if n == fresh {
                self.foot.nodes.push(vec![]);
            }
            n
        });
        for (k, n) in nodes.into_iter().enumerate() {
            self.foot.nodes[n as usize].push((lane, k == 1));
        }
        let len = points.windows(2).map(|w| dist(flat(w[0]), flat(w[1]))).sum();
        let path = self.push(&points, 0.0, len, blank(Way::Centre));
        let half = if road.half_width.is_finite() { road.half_width.clamp(0.5, 10.0) } else { 1.0 };
        self.foot.lanes.push(Lane { path, half, nodes, trim: [0.0; 2], mouth: [None; 2], open: !road.tunnel, bridge: road.bridge });
        Some(points.len())
    }

    /// Finds where the foot street of this number leaves the streets it meets, and the pavement there.
    pub(crate) fn foot_mouths(&mut self, city: &City, near: &Near, number: usize) {
        let Lane { path, bridge, open: true, .. } = self.foot.lanes[number] else { return };
        let len = self.paths[path as usize].len;
        for at_b in [false, true] {
            let along = |k: f32| if at_b { len - k } else { k };
            // Streets about the end, at its height; a service road has no pavement, and people walk over it.
            let end = self.at(path, along(0.0));
            let around: Vec<u32> = (0..self.edges.len() as u32)
                .filter(|&i| {
                    let e = &self.edges[i as usize];
                    let [w, s, a, n] = self.paths[e.centre as usize].bounds;
                    let m = e.half + PAVEMENT + MOUTH;
                    e.class < 4 && !e.tunnel && end[0] > w - m && end[0] < a + m && end[1] > s - m && end[1] < n + m
                })
                .collect();
            let taken = |p: P3| {
                around.iter().any(|&i| {
                    let e = &self.edges[i as usize];
                    let (s, away) = self.nearest(e.centre, flat(p));
                    away < e.half + 0.5 * PAVEMENT && (self.at(e.centre, s)[2] - p[2]).abs() < 2.0
                })
            };
            if !taken(end) {
                continue;
            }
            let most = (len - 0.5).min(MOUTH);
            let mut k = 0.0;
            while k < most && taken(self.at(path, along(k))) {
                k += 0.25;
            }
            if k >= most {
                self.foot.lanes[number].trim = [len; 2];
                break;
            }
            let p = self.at(path, along(k));
            let mut best: Option<(f32, Mouth)> = None;
            for &i in around.iter().filter(|&&i| !self.edges[i as usize].inner) {
                let e = &self.edges[i as usize];
                let (from, to) = (self.corner(i, false), self.corner(i, true));
                if from > to {
                    continue;
                }
                let s = self.nearest(e.centre, flat(p)).0.clamp(from, to);
                for (side, _) in [1.0, -1.0].into_iter().zip(e.walk).filter(|x| x.1) {
                    let away = dist(flat(p), self.beside(i, s, side, 0.5 * PAVEMENT));
                    let level = (self.at(e.centre, s)[2] - p[2]).abs() < 2.0;
                    if level && away < NEAR && best.is_none_or(|b| away < b.0) {
                        best = Some((away, Mouth { edge: i, side, s }));
                    }
                }
            }
            // Not over the street, for want of a pavement on this side of it.
            let best = best.map(|b| b.1).filter(|m| {
                let to = self.beside(m.edge, m.s, m.side, 0.5 * PAVEMENT);
                !(1..4).any(|q| in_street(city, add(flat(p), mul(sub(to, flat(p)), q as f32 / 4.0)), p[2]))
            });
            let lane = &mut self.foot.lanes[number];
            (lane.trim[usize::from(at_b)], lane.mouth[usize::from(at_b)]) = (k, best);
            if let Some(m) = best {
                self.foot.mouths.entry(m.edge).or_default().push((m, number as u32, at_b));
            }
        }
        // Both ends may have taken all of a short one, and a bridge may stand too low over it.
        let [from, to] = [false, true].map(|at_b| self.foot.lanes[number].end(self, at_b));
        let steps = ((to - from) / 3.0).ceil().max(1.0) as usize;
        let on = |k: usize| self.at(path, lerp(from, to, k as f32 / steps as f32));
        let open = from + 0.5 < to && !(0..=steps).map(on).any(|p| self.driven_over(near, bridge, None, flat(p), p[2]));
        let lane = &mut self.foot.lanes[number];
        lane.open = open;
        if !lane.open {
            self.foot.mouths.values_mut().for_each(|v| v.retain(|m| m.1 != number as u32));
        }
    }
}
