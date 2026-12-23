//! Where solar-system bodies and Earth satellites are at a given instant.
//!
//! Planet elements: E.M. Standish and J.G. Williams (1992), Table 1, published at
//! <https://ssd.jpl.nasa.gov/planets/approx_pos.html>, valid 1800 to 2050.
//! Moon: the largest terms of the ELP-2000/82 series as given by Meeus.
use std::f64::consts::{PI, TAU};
use uni_frames::{AU_M, Instant, J2000, V3, add, ecl_to_equ, scale, unprecess};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Planet {
    Mercury,
    Venus,
    Earth,
    Mars,
    Jupiter,
    Saturn,
    Uranus,
    Neptune,
}

impl Planet {
    pub const ALL: [Planet; 8] = [Self::Mercury, Self::Venus, Self::Earth, Self::Mars, Self::Jupiter, Self::Saturn, Self::Uranus, Self::Neptune];
    pub fn name(self) -> &'static str {
        ["Mercury", "Venus", "Earth", "Mars", "Jupiter", "Saturn", "Uranus", "Neptune"][self as usize]
    }
}

/// a (au), e, I, L, longitude of perihelion, longitude of node (degrees), then rates per century.
const ELEMENTS: [[f64; 12]; 8] = [
    [0.38709927, 0.20563593, 7.00497902, 252.25032350, 77.45779628, 48.33076593, 0.00000037, 0.00001906, -0.00594749, 149472.67411175, 0.16047689, -0.12534081],
    [
        0.72333566,
        0.00677672,
        3.39467605,
        181.97909950,
        131.60246718,
        76.67984255,
        0.00000390,
        -0.00004107,
        -0.00078890,
        58517.81538729,
        0.00268329,
        -0.27769418,
    ],
    [1.00000261, 0.01671123, -0.00001531, 100.46457166, 102.93768193, 0.0, 0.00000562, -0.00004392, -0.01294668, 35999.37244981, 0.32327364, 0.0],
    [1.52371034, 0.09339410, 1.84969142, -4.55343205, -23.94362959, 49.55953891, 0.00001847, 0.00007882, -0.00813131, 19140.30268499, 0.44441088, -0.29257343],
    [5.20288700, 0.04838624, 1.30439695, 34.39644051, 14.72847983, 100.47390909, -0.00011607, -0.00013253, -0.00183714, 3034.74612775, 0.21252668, 0.20469106],
    [9.53667594, 0.05386179, 2.48599187, 49.95424423, 92.59887831, 113.66242448, -0.00125060, -0.00050991, 0.00193609, 1222.49362201, -0.41897216, -0.28867794],
    [19.18916464, 0.04725744, 0.77263783, 313.23810451, 170.95427630, 74.01692503, -0.00196176, -0.00004397, -0.00242939, 428.48202785, 0.40805281, 0.04240589],
    [30.06992276, 0.00859048, 1.77004347, -55.12002969, 44.96476227, 131.78422574, 0.00026291, 0.00005105, 0.00035372, 218.45945325, -0.32241464, -0.00508664],
];

/// Solve Kepler's equation for the eccentric anomaly. Needs `0 <= e < 1`.
pub fn eccentric_anomaly(mean: f64, e: f64) -> f64 {
    let m = (mean + PI).rem_euclid(TAU) - PI;
    // Bisection bounds keep Newton safe for very stretched orbits.
    let (mut lo, mut hi) = (m - e, m + e);
    let mut x = (m + e * m.sin()).clamp(lo, hi);
    for _ in 0..60 {
        let f = x - e * x.sin() - m;
        if f > 0.0 {
            hi = x
        } else {
            lo = x
        }
        let next = x - f / (1.0 - e * x.cos());
        let next = if next >= lo && next <= hi { next } else { 0.5 * (lo + hi) };
        if (next - x).abs() < 1e-15 {
            return next;
        }
        x = next;
    }
    x
}

/// Position in au on J2000 equatorial axes. Angles in degrees.
fn orbit(a: f64, e: f64, inc: f64, node: f64, arg: f64, mean: f64) -> V3 {
    let x = eccentric_anomaly(mean.to_radians(), e);
    let (px, py) = (a * (x.cos() - e), a * (1.0 - e * e).sqrt() * x.sin());
    let ((sw, cw), (so, co), (si, ci)) = (arg.to_radians().sin_cos(), node.to_radians().sin_cos(), inc.to_radians().sin_cos());
    ecl_to_equ(
        [
            (cw * co - sw * so * ci) * px + (-sw * co - cw * so * ci) * py,
            (cw * so + sw * co * ci) * px + (-sw * so + cw * co * ci) * py,
            sw * si * px + cw * si * py,
        ],
        0.0,
    )
}

/// Sun-centred position, au. `Earth` here is the Earth-Moon barycentre; see [`earth`].
/// Refuses dates outside 1800 to 2050, where the source table does not apply.
pub fn planet(p: Planet, at: Instant) -> Result<V3, String> {
    let t = at.centuries();
    if !(-2.0..=0.5001).contains(&t) {
        return Err(format!("planet table covers 1800 to 2050, not JD {}", at.jd_utc));
    }
    let k = ELEMENTS[p as usize];
    let v: [f64; 6] = std::array::from_fn(|i| k[i] + k[i + 6] * t);
    Ok(orbit(v[0], v[1], v[2], v[5], v[4] - v[5], v[3] - v[4]))
}

/// The Earth's own centre, au from the Sun.
pub fn earth(at: Instant) -> Result<V3, String> {
    Ok(add(planet(Planet::Earth, at)?, scale(moon(at), -1000.0 / AU_M / (1.0 + 81.300_57))))
}

// D, M, M', F, longitude (1e-6 deg, sine), distance (m, cosine)
const LON: [[i32; 6]; 32] = [
    [0, 0, 1, 0, 6288774, -20905355],
    [2, 0, -1, 0, 1274027, -3699111],
    [2, 0, 0, 0, 658314, -2955968],
    [0, 0, 2, 0, 213618, -569925],
    [0, 1, 0, 0, -185116, 48888],
    [0, 0, 0, 2, -114332, -3149],
    [2, 0, -2, 0, 58793, 246158],
    [2, -1, -1, 0, 57066, -152138],
    [2, 0, 1, 0, 53322, -170733],
    [2, -1, 0, 0, 45758, -204586],
    [0, 1, -1, 0, -40923, -129620],
    [1, 0, 0, 0, -34720, 108743],
    [0, 1, 1, 0, -30383, 104755],
    [2, 0, 0, -2, 15327, 10321],
    [0, 0, 1, 2, -12528, 0],
    [0, 0, 1, -2, 10980, 79661],
    [4, 0, -1, 0, 10675, -34782],
    [0, 0, 3, 0, 10034, -23210],
    [4, 0, -2, 0, 8548, -21636],
    [2, 1, -1, 0, -7888, 24208],
    [2, 1, 0, 0, -6766, 30824],
    [1, 0, -1, 0, -5163, -8379],
    [1, 1, 0, 0, 4987, -16675],
    [2, -1, 1, 0, 4036, -12831],
    [2, 0, 2, 0, 3994, -10445],
    [4, 0, 0, 0, 3861, -11650],
    [2, 0, -3, 0, 3665, 14403],
    [0, 1, -2, 0, -2689, -7003],
    [2, 0, -1, 2, -2602, 0],
    [2, -1, -2, 0, 2390, 10056],
    [1, 0, 1, 0, -2348, 6322],
    [2, -2, 0, 0, 2236, -9884],
];
// D, M, M', F, latitude (1e-6 deg, sine)
const LAT: [[i32; 5]; 20] = [
    [0, 0, 0, 1, 5128122],
    [0, 0, 1, 1, 280602],
    [0, 0, 1, -1, 277693],
    [2, 0, 0, -1, 173237],
    [2, 0, -1, 1, 55413],
    [2, 0, -1, -1, 46271],
    [2, 0, 0, 1, 32573],
    [0, 0, 2, 1, 17198],
    [2, 0, 1, -1, 9266],
    [0, 0, 2, -1, 8822],
    [2, -1, 0, -1, 8216],
    [2, 0, -2, -1, 4324],
    [2, 0, 1, 1, 4200],
    [2, 1, 0, -1, -3359],
    [2, -1, -1, 1, 2463],
    [2, -1, 0, 1, 2211],
    [2, -1, -1, -1, 2065],
    [0, 1, -1, -1, -1870],
    [4, 0, -1, -1, 1828],
    [0, 1, 0, 1, -1794],
];

/// The Moon's centre from Earth's centre, km, J2000 axes.
pub fn moon(at: Instant) -> V3 {
    let t = at.centuries();
    let r = |a: f64, b: f64, c: f64| (a + b * t + c * t * t).rem_euclid(360.0).to_radians();
    let l = r(218.3164477, 481267.88123421, -0.0015786);
    let args = [
        r(297.8501921, 445267.1114034, -0.0018819),
        r(357.5291092, 35999.0502909, -0.0001536),
        r(134.9633964, 477198.8675055, 0.0087414),
        r(93.2720950, 483202.0175233, -0.0036539),
    ];
    let ecc = 1.0 - 0.002516 * t - 0.0000074 * t * t;
    let phase = |k: &[i32]| (0..4).map(|i| k[i] as f64 * args[i]).sum::<f64>();
    let weight = |k: &[i32], v: i32| v as f64 * ecc.powi(k[1].abs());
    let (a1, a2, a3) = (r(119.75, 131.849, 0.0), r(53.09, 479264.290, 0.0), r(313.45, 481266.484, 0.0));
    let mut lon = 3958.0 * a1.sin() + 1962.0 * (l - args[3]).sin() + 318.0 * a2.sin();
    let mut lat = -2235.0 * l.sin() + 382.0 * a3.sin() + 175.0 * (a1 - args[3]).sin() + 175.0 * (a1 + args[3]).sin();
    let mut dist = 385_000.56;
    for k in &LON {
        lon += weight(k, k[4]) * phase(k).sin();
        dist += weight(k, k[5]) * phase(k).cos() / 1000.0;
    }
    for k in &LAT {
        lat += weight(k, k[4]) * phase(k).sin();
    }
    let ((sl, cl), (sb, cb)) = ((l + (lon * 1e-6).to_radians()).sin_cos(), (lat * 1e-6).to_radians().sin_cos());
    unprecess(ecl_to_equ(scale([cb * cl, cb * sl, sb], dist), t), t)
}

/// Sun-orbiting elements at one epoch (heliocentric, J2000 ecliptic, degrees, au).
#[derive(Debug, Clone, PartialEq)]
pub struct SmallBody {
    pub name: String,
    pub epoch_tdb: f64,
    pub a: f64,
    pub e: f64,
    pub inc: f64,
    pub node: f64,
    pub arg: f64,
    pub mean: f64,
    pub h_mag: f64,
    pub diameter_km: Option<f64>,
}

impl SmallBody {
    /// Sun-centred au. An unperturbed ellipse: error grows with time from the epoch.
    pub fn position(&self, at: Instant) -> V3 {
        let n = 0.985_607_668_601_425 / self.a.powf(1.5);
        orbit(self.a, self.e, self.inc, self.node, self.arg, self.mean + n * (at.jd_tt() - self.epoch_tdb))
    }
}

/// An Earth satellite with its published mean elements, moved by SGP4.
pub struct Satellite {
    pub name: String,
    pub norad_id: u64,
    pub epoch: Instant,
    constants: sgp4::Constants,
}

impl Satellite {
    /// From one CelesTrak OMM record in JSON.
    pub fn from_omm(json: &str) -> Result<Self, String> {
        let e: sgp4::Elements = serde_json::from_str(json).map_err(|x| x.to_string())?;
        // `sgp4` counts from its own epoch in years; keep ours as a plain instant.
        let epoch = Instant { jd_utc: J2000 + e.epoch() * 365.25 };
        Ok(Self {
            name: e.object_name.clone().unwrap_or_else(|| e.norad_id.to_string()),
            norad_id: e.norad_id,
            epoch,
            constants: sgp4::Constants::from_elements(&e).map_err(|x| x.to_string())?,
        })
    }
    /// Earth-centred km on J2000 axes. Refuses more than `max_days` from the epoch.
    pub fn position(&self, at: Instant, max_days: f64) -> Result<V3, String> {
        let days = at.jd_utc - self.epoch.jd_utc;
        if days.abs() > max_days {
            return Err(format!("{}: elements are {days:.1} days away", self.name));
        }
        let p = self.constants.propagate(sgp4::MinutesSinceEpoch(days * 1440.0)).map_err(|x| x.to_string())?;
        Ok(unprecess(p.position, at.centuries()))
    }
}
