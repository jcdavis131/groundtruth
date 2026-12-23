//! Checked against JPL Horizons replies saved in `tests-data/horizons` before this code was written.
//! Limits were chosen from the published accuracy of each method, not from the errors seen.
use std::path::PathBuf;
use uni_bodies::*;
use uni_frames::*;

fn rows(name: &str) -> Vec<Vec<String>> {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../tests-data/horizons").join(format!("{name}.txt"));
    let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    let body = text.split("$$SOE").nth(1).expect("no start mark").split("$$EOE").next().unwrap();
    let rows: Vec<Vec<String>> = body.lines().filter(|l| !l.trim().is_empty()).map(|l| l.split(',').map(|c| c.trim().to_string()).collect()).collect();
    assert!(!rows.is_empty(), "{name} has no rows");
    rows
}
fn vectors(name: &str) -> Vec<(Instant, V3)> {
    let n = |s: &String| s.parse::<f64>().unwrap();
    rows(name).iter().map(|r| (Instant::from_tt(n(&r[0])), [n(&r[2]), n(&r[3]), n(&r[4])])).collect()
}

#[test]
fn planets_match_jpl() {
    // The table's own stated errors reach 600 arcsec (Saturn) between 1800 and 2050.
    let limit = [60.0, 60.0, 60.0, 120.0, 800.0, 1200.0, 200.0, 100.0];
    let mut checked = 0;
    for (i, p) in Planet::ALL.into_iter().enumerate() {
        for (at, want) in vectors(&format!("planet_{}", i + 1)) {
            let err = angle_deg(planet(p, at).unwrap(), want) * 3600.0;
            println!("{} JD {:.1}: {err:.1} arcsec", p.name(), at.jd_utc);
            assert!(err < limit[i], "{} is off by {err:.1} arcsec", p.name());
            checked += 1;
        }
    }
    assert_eq!(checked, 40);
    assert!(planet(Planet::Mars, Instant { jd_utc: 2_600_000.0 }).is_err());
}

#[test]
fn moon_matches_jpl() {
    let all = vectors("moon");
    assert_eq!(all.len(), 6);
    for (at, want) in all {
        let got = moon(at);
        let (angle, range) = (angle_deg(got, want) * 3600.0, (norm(got) - norm(want)).abs());
        println!("Moon JD {:.1}: {angle:.1} arcsec, {range:.1} km", at.jd_utc);
        assert!(angle < 60.0 && range < 60.0, "{angle:.1} arcsec, {range:.1} km");
    }
}

/// The sky from downtown Austin, end to end: orbit, precession, Earth's turn, the observer's own height.
#[test]
fn austin_sky_matches_jpl() {
    let site = Site::new(30.27119, -97.74725, 150.0).unwrap();
    let mut checked = 0;
    for name in ["sun", "moon", "jupiter", "venus"] {
        for r in rows(&format!("austin_{name}")) {
            let at = horizons_date(&r[0]);
            let numbers: Vec<f64> = r[1..].iter().filter_map(|c| c.parse().ok()).collect();
            let (az, alt) = (numbers[0], numbers[1]);
            let e = scale(earth(at).unwrap(), AU_M);
            let from_earth = match name {
                "sun" => scale(e, -1.0),
                "moon" => scale(moon(at), 1000.0),
                "jupiter" => sub(scale(planet(Planet::Jupiter, at).unwrap(), AU_M), e),
                _ => sub(scale(planet(Planet::Venus, at).unwrap(), AU_M), e),
            };
            let enu = unit(site.enu(sub(from_earth, site.j2000(at)), at));
            let ((sa, ca), (sh, ch)) = (az.to_radians().sin_cos(), alt.to_radians().sin_cos());
            let err = angle_deg(enu, [ch * sa, ch * ca, sh]);
            println!("{name} {}: {:.1} arcsec", r[0], err * 3600.0);
            // A tenth of the Sun's width for Sun and Moon; the planet table is coarser.
            assert!(err < if name == "jupiter" { 0.25 } else { 0.05 }, "{name} {} off by {err:.3} degrees", r[0]);
            checked += 1;
        }
    }
    assert_eq!(checked, 28);
}

#[test]
fn space_station_matches_jpl() {
    let json = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../tests-data/iss_omm.json")).unwrap();
    let iss = Satellite::from_omm(&json).unwrap();
    assert_eq!(iss.epoch, Instant::parse("2026-12-22T17:40:55.742592").unwrap());
    let all = vectors("iss");
    assert_eq!(all.len(), 7);
    for (at, want) in all {
        let err = norm(sub(iss.position(at, 3.0).unwrap(), want));
        println!("ISS JD {:.3}: {err:.2} km", at.jd_utc);
        assert!(err < 15.0, "{err:.2} km");
    }
    assert!(iss.position(Instant::parse("2027-02-01T00:00Z").unwrap(), 3.0).is_err());
    assert!(Satellite::from_omm("{}").is_err());
}

fn horizons_date(text: &str) -> Instant {
    // 2026-Dec-23 00:00
    let months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    let m = months.iter().position(|m| text[5..].starts_with(m)).unwrap() + 1;
    Instant::parse(&format!("{}-{m:02}-{}T{}", &text[..4], &text[9..11], &text[12..17])).unwrap()
}
