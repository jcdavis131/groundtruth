//! Time, coordinate frames, and a scale tree.
//!
//! Vectors are `[f64; 3]`. "J2000" means the mean equator and equinox of J2000,
//! treated as equal to ICRF (they differ by about 0.02 arcsec).
use std::f64::consts::TAU;

pub type V3 = [f64; 3];
pub const AU_M: f64 = 149_597_870_700.0;
pub const PC_M: f64 = 3.085_677_581_491_367e16;
pub const C_KM_S: f64 = 299_792.458;
pub const J2000: f64 = 2_451_545.0;
/// TT - UTC in seconds. 37 leap seconds have applied since 2017-01-01.
pub const TT_MINUS_UTC_S: f64 = 69.184;

pub fn add(a: V3, b: V3) -> V3 {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}
pub fn sub(a: V3, b: V3) -> V3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
pub fn scale(a: V3, k: f64) -> V3 {
    [a[0] * k, a[1] * k, a[2] * k]
}
pub fn dot(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
pub fn norm(a: V3) -> f64 {
    dot(a, a).sqrt()
}
pub fn unit(a: V3) -> V3 {
    scale(a, 1.0 / norm(a))
}
/// Angle between two vectors, degrees. Stable near 0 and 180.
pub fn angle_deg(a: V3, b: V3) -> f64 {
    let (a, b) = (unit(a), unit(b));
    (2.0 * norm(sub(a, b)).atan2(norm(add(a, b)))).to_degrees()
}

/// Rotate the axes about x by `r` radians.
pub fn rot_x(v: V3, r: f64) -> V3 {
    let (s, c) = r.sin_cos();
    [v[0], c * v[1] + s * v[2], -s * v[1] + c * v[2]]
}
pub fn rot_y(v: V3, r: f64) -> V3 {
    let (s, c) = r.sin_cos();
    [c * v[0] - s * v[2], v[1], s * v[0] + c * v[2]]
}
pub fn rot_z(v: V3, r: f64) -> V3 {
    let (s, c) = r.sin_cos();
    [c * v[0] + s * v[1], -s * v[0] + c * v[1], v[2]]
}

/// Unit vector from right ascension and declination, degrees.
pub fn from_radec(ra_deg: f64, dec_deg: f64) -> V3 {
    let ((sa, ca), (sd, cd)) = (ra_deg.to_radians().sin_cos(), dec_deg.to_radians().sin_cos());
    [cd * ca, cd * sa, sd]
}

/// An instant, stored as a UTC Julian date.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Instant {
    pub jd_utc: f64,
}

impl Instant {
    pub fn from_tt(jd_tt: f64) -> Self {
        Self { jd_utc: jd_tt - TT_MINUS_UTC_S / 86_400.0 }
    }
    pub fn from_unix(s: f64) -> Self {
        Self { jd_utc: 2_440_587.5 + s / 86_400.0 }
    }
    pub fn jd_tt(self) -> f64 {
        self.jd_utc + TT_MINUS_UTC_S / 86_400.0
    }
    /// Julian centuries of TT since J2000.
    pub fn centuries(self) -> f64 {
        (self.jd_tt() - J2000) / 36_525.0
    }

    /// Parse `YYYY-MM-DDTHH:MM[:SS[.fff]][Z]`, always UTC. Anything else is an error.
    pub fn parse(text: &str) -> Result<Self, String> {
        let bad = || format!("not a UTC time like 2026-12-23T08:00:00Z: {text:?}");
        let t = text.strip_suffix('Z').unwrap_or(text);
        let (date, clock) = t.split_once('T').ok_or_else(bad)?;
        let digits = |s: &str, len: usize| -> Result<i64, String> {
            if s.len() == len && s.bytes().all(|b| b.is_ascii_digit()) { s.parse().map_err(|_| bad()) } else { Err(bad()) }
        };
        let d: Vec<&str> = date.split('-').collect();
        let c: Vec<&str> = clock.split(':').collect();
        if d.len() != 3 || !(2..=3).contains(&c.len()) {
            return Err(bad());
        }
        let (y, m, day) = (digits(d[0], 4)?, digits(d[1], 2)?, digits(d[2], 2)?);
        let (h, min) = (digits(c[0], 2)?, digits(c[1], 2)?);
        let sec = match c.get(2) {
            None => 0.0,
            Some(s) => {
                let (whole, frac) = s.split_once('.').unwrap_or((s, "0"));
                digits(whole, 2)?;
                digits(frac, frac.len().max(1))?;
                s.parse::<f64>().map_err(|_| bad())?
            }
        };
        let leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0;
        let len = match m {
            1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
            4 | 6 | 9 | 11 => 30,
            2 => 28 + i64::from(leap),
            _ => 0,
        };
        if day < 1 || day > len || h > 23 || min > 59 || sec >= 60.0 {
            return Err(bad());
        }
        // Days since 1970-01-01, proleptic Gregorian.
        let yy = if m <= 2 { y - 1 } else { y };
        let era = yy.div_euclid(400);
        let yoe = yy - era * 400;
        let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + day - 1;
        let days = era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468;
        Ok(Self { jd_utc: 2_440_587.5 + days as f64 + (h as f64 * 3600.0 + min as f64 * 60.0 + sec) / 86_400.0 })
    }
}

pub fn obliquity(t: f64) -> f64 {
    ((84_381.448 - 46.8150 * t) / 3600.0).to_radians()
}
/// Ecliptic to equatorial axes, for the ecliptic and equator of the same date.
pub fn ecl_to_equ(v: V3, t: f64) -> V3 {
    rot_x(v, -obliquity(t))
}

fn precession_angles(t: f64) -> (f64, f64, f64) {
    let s = |x: f64| (x / 3600.0).to_radians();
    (
        s(2306.2181 * t + 0.30188 * t * t + 0.017998 * t.powi(3)),
        s(2306.2181 * t + 1.09468 * t * t + 0.018203 * t.powi(3)),
        s(2004.3109 * t - 0.42665 * t * t - 0.041833 * t.powi(3)),
    )
}
/// J2000 to the mean equator of date (IAU 1976). Nutation (under 20 arcsec) is left out.
pub fn precess(v: V3, t: f64) -> V3 {
    let (zeta, z, theta) = precession_angles(t);
    rot_z(rot_y(rot_z(v, -zeta), theta), -z)
}
pub fn unprecess(v: V3, t: f64) -> V3 {
    let (zeta, z, theta) = precession_angles(t);
    rot_z(rot_y(rot_z(v, z), -theta), zeta)
}

/// Greenwich mean sidereal angle, radians. UTC stands in for UT1 (under 0.9 s apart).
pub fn gmst(at: Instant) -> f64 {
    let d = at.jd_utc - J2000;
    let t = d / 36_525.0;
    (280.460_618_37 + 360.985_647_366_29 * d + 0.000_387_933 * t * t).to_radians().rem_euclid(TAU)
}

/// A place on Earth: degrees and metres above the WGS84 ellipsoid.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Site {
    pub lat: f64,
    pub lon: f64,
    pub height_m: f64,
}

impl Site {
    pub fn new(lat: f64, lon: f64, height_m: f64) -> Result<Self, String> {
        if lat.abs() <= 90.0 && lon.abs() <= 180.0 && height_m.is_finite() {
            Ok(Self { lat, lon, height_m })
        } else {
            Err(format!("not a place on Earth: {lat}, {lon}, {height_m}"))
        }
    }
    /// Earth-fixed position, metres.
    pub fn ecef(self) -> V3 {
        let (a, e2) = (6_378_137.0, 6.694_379_990_14e-3);
        let ((sp, cp), (sl, cl)) = (self.lat.to_radians().sin_cos(), self.lon.to_radians().sin_cos());
        let n = a / (1.0 - e2 * sp * sp).sqrt();
        [(n + self.height_m) * cp * cl, (n + self.height_m) * cp * sl, (n * (1.0 - e2) + self.height_m) * sp]
    }
    /// Position relative to Earth's centre on J2000 axes, metres.
    pub fn j2000(self, at: Instant) -> V3 {
        unprecess(rot_z(self.ecef(), -gmst(at)), at.centuries())
    }
    /// A J2000 direction as local east, north, up.
    pub fn enu(self, v: V3, at: Instant) -> V3 {
        let v = rot_z(precess(v, at.centuries()), gmst(at));
        let ((sp, cp), (sl, cl)) = (self.lat.to_radians().sin_cos(), self.lon.to_radians().sin_cos());
        [-sl * v[0] + cl * v[1], -sp * cl * v[0] - sp * sl * v[1] + cp * v[2], cp * cl * v[0] + cp * sl * v[1] + sp * v[2]]
    }
}

/// Azimuth (north 0, east 90) and altitude of an east-north-up vector, degrees. No refraction.
pub fn az_alt(enu: V3) -> (f64, f64) {
    (enu[0].atan2(enu[1]).to_degrees().rem_euclid(360.0), enu[2].atan2(enu[0].hypot(enu[1])).to_degrees())
}

/// Places nested inside places, each offset stored in metres from its parent.
///
/// One f64 coordinate cannot hold a street and a galaxy at once: at 100 Mpc its
/// step is hundreds of millions of metres. Here a separation is summed only up to
/// the closest shared parent, so nearby things keep full precision at any distance.
#[derive(Debug, Clone, Default)]
pub struct ScaleTree {
    nodes: Vec<(Option<usize>, V3, String)>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NodeId(usize);

impl ScaleTree {
    pub fn root(name: &str) -> (Self, NodeId) {
        (Self { nodes: vec![(None, [0.0; 3], name.into())] }, NodeId(0))
    }
    pub fn add(&mut self, parent: NodeId, offset_m: V3, name: &str) -> Result<NodeId, String> {
        if parent.0 >= self.nodes.len() {
            return Err("unknown parent".into());
        }
        if !offset_m.iter().all(|x| x.is_finite()) {
            return Err(format!("{name}: offset is not finite"));
        }
        self.nodes.push((Some(parent.0), offset_m, name.into()));
        Ok(NodeId(self.nodes.len() - 1))
    }
    pub fn name(&self, id: NodeId) -> &str {
        &self.nodes[id.0].2
    }
    pub fn len(&self) -> usize {
        self.nodes.len()
    }
    pub fn is_empty(&self) -> bool {
        self.nodes.is_empty()
    }
    fn chain(&self, id: NodeId) -> Vec<usize> {
        std::iter::successors(Some(id.0), |&i| self.nodes[i].0).collect()
    }
    /// Vector from `from` to `to`, metres.
    pub fn between(&self, from: NodeId, to: NodeId) -> V3 {
        let (mut a, mut b) = (self.chain(from), self.chain(to));
        while let (Some(x), Some(y)) = (a.last(), b.last()) {
            if x != y {
                break;
            }
            a.pop();
            b.pop();
        }
        // Largest offsets first, so that small ones are not lost early.
        let sum = |c: &[usize]| c.iter().rev().fold([0.0; 3], |s, &i| add(s, self.nodes[i].1));
        sub(sum(&b), sum(&a))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_time_and_rejects_nonsense() {
        assert_eq!(Instant::parse("2000-01-01T12:00:00Z").unwrap().jd_utc, J2000);
        assert_eq!(Instant::parse("1970-01-01T00:00").unwrap().jd_utc, 2_440_587.5);
        assert_eq!(Instant::parse("2026-12-23T00:00:00Z").unwrap().jd_utc, 2_461_397.5);
        assert_eq!(Instant::parse("2024-02-29T00:00:00Z").unwrap().jd_utc, 2_460_369.5);
        for bad in [
            "",
            "2026-12-23",
            "2026-13-01T00:00Z",
            "2026-02-29T00:00Z",
            "2026-12-23T24:00Z",
            "2026-12-23T00:00+01:00",
            "2026-12-23T00:00:60Z",
            "2026-1-2T00:00Z",
            "2026-12-23T00:00:1e1Z",
        ] {
            assert!(Instant::parse(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn precession_round_trips_and_moves_the_pole() {
        let v = unit([0.3, -0.5, 0.8]);
        assert!(norm(sub(unprecess(precess(v, 0.27), 0.27), v)) < 1e-15);
        // General precession carries the pole about 20.04 arcsec a year.
        let moved = angle_deg([0.0, 0.0, 1.0], precess([0.0, 0.0, 1.0], 1.0)) * 3600.0;
        assert!((moved - 2003.8).abs() < 1.0, "{moved}");
    }

    #[test]
    fn local_axes_point_the_right_way() {
        let (s, at) = (Site::new(30.27119, -97.74725, 0.0).unwrap(), Instant::parse("2026-12-23T08:00:00Z").unwrap());
        assert!(az_alt(s.enu(s.j2000(at), at)).1 > 89.7);
        let pole = unprecess([0.0, 0.0, 1.0], at.centuries());
        let (az, alt) = az_alt(s.enu(pole, at));
        assert!((alt - 30.27119).abs() < 1e-9 && !(1e-6..=359.999_999).contains(&az), "{az} {alt}");
        assert!(Site::new(91.0, 0.0, 0.0).is_err() && Site::new(0.0, f64::NAN, 0.0).is_err());
    }

    #[test]
    fn a_millimetre_survives_beside_a_galaxy() {
        let (mut t, root) = ScaleTree::root("cosmos");
        let galaxy = t.add(root, [100e6 * PC_M, 3e6 * PC_M, 0.0], "galaxy").unwrap();
        let street = t.add(galaxy, [8_000.0 * PC_M, 0.0, 0.0], "street").unwrap();
        let a = t.add(street, [1.0, 2.0, 3.0], "a").unwrap();
        let b = t.add(street, [1.001, 2.0, 3.0], "b").unwrap();
        assert!((norm(t.between(a, b)) - 0.001).abs() < 1e-12);
        // The control: one flat coordinate loses the millimetre completely.
        let flat = 100e6 * PC_M + 8_000.0 * PC_M;
        assert_eq!((flat + 1.001) - (flat + 1.0), 0.0);
        assert!((norm(t.between(root, a)) / (100e6 * PC_M) - 1.0).abs() < 1e-3);
        assert_eq!(t.between(a, root), scale(t.between(root, a), -1.0));
        assert!(t.add(root, [f64::NAN, 0.0, 0.0], "bad").is_err());
    }
}
