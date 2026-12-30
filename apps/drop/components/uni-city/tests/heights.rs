//! Heights that are made up where the map has none. `tests-data/heights.json` holds real houses: x, y, footprint, height.
use serde_json::{Value, json};
use uni_city::*;

fn rows(city: &str, kind: &str) -> Vec<Told> {
    let all: Value = serde_json::from_str(include_str!("../../../tests-data/heights.json")).expect("the file");
    let n = |r: &Value, k: usize| r[k].as_f64().expect("a number");
    all[city][kind]
        .as_array()
        .expect("a list")
        .iter()
        .zip(1..)
        .map(|(r, id)| Told { id, at: [n(r, 0), n(r, 1)], area: n(r, 2).max(1.0), height: n(r, 3) })
        .collect()
}
/// Mean error of the logarithm, and by what factor the middle one is too high.
fn off(asked: &[Told], by: impl Fn(&Told) -> f32) -> [f64; 2] {
    let mut l: Vec<f64> = asked.iter().map(|t| (by(t) as f64 / t.height).ln()).collect();
    l.sort_by(f64::total_cmp);
    [l.iter().map(|v| v.abs()).sum::<f64>() / l.len() as f64, l[l.len() / 2].exp()]
}
/// Only the footprint and the mean of the five nearest: how every height was made up before.
fn before(told: &[Told], t: &Told) -> f32 {
    let mut l: Vec<(f64, f64)> = told.iter().map(|k| ((k.at[0] - t.at[0]).powi(2) + (k.at[1] - t.at[1]).powi(2), k.height)).collect();
    l.sort_by(|a, b| a.0.total_cmp(&b.0));
    estimate_height(t.area, Some(l[..5].iter().map(|n| n.1).sum::<f64>() / 5.0))
}
/// Houses in a row, 20 m apart.
fn street(n: usize, area: f64, height: impl Fn(usize) -> f64) -> Vec<Told> {
    (0..n).map(|k| Told { id: k as u64, at: [k as f64 * 20.0, 0.0], area, height: height(k) }).collect()
}

#[test]
fn real_cities_are_no_longer_half_as_high_as_they_are() {
    for city in ["london", "paris", "shinjuku", "hongkong"] {
        // Every fourth height is known, the others are asked.
        let all = rows(city, "told");
        let (told, asked): (Vec<_>, Vec<_>) = all.iter().enumerate().partition(|(k, _)| k % 4 == 0);
        let (told, asked): (Vec<Told>, Vec<Told>) = (told.iter().map(|t| *t.1).collect(), asked.iter().map(|t| *t.1).collect());
        let guess = Guess::new(&told);
        let (now, was) = (off(&asked, |t| guess.height(t.area, t.at)), off(&asked, |t| before(&told, t)));
        println!("{city}: {:?}, error {:.2} -> {:.2}, middle {:.2} -> {:.2}", guess.rule, was[0], now[0], was[1], now[1]);
        assert_ne!(guess.rule, Rule::Footprint, "{city}");
        assert!(was[1] < 0.65, "{city} was too low: {was:?}");
        // Hong Kong stays too low: what is mapped there are towers, and none are made up.
        assert!(now[0] < 0.8 * was[0] && now[1] > 0.6 && now[1] < 1.2, "{city}: {was:?} {now:?}");
    }
}

#[test]
fn austin_keeps_the_rule_that_was_made_there() {
    // 196 houses the map has no height for, as USGS has measured them.
    let (told, asked) = (rows("austin", "told"), rows("austin", "measured"));
    let guess = Guess::new(&told);
    assert_eq!((guess.rule, asked.len()), (Rule::Footprint, 196));
    for t in &asked {
        assert_eq!(guess.height(t.area, t.at).to_bits(), before(&told, t).to_bits());
    }
    assert!(off(&asked, |t| guess.height(t.area, t.at))[0] < 0.4);
}

#[test]
fn a_street_of_equal_houses_is_filled_with_the_same() {
    let told = street(40, 120.0, |_| 12.0);
    let guess = Guess::new(&told);
    assert_eq!((guess.rule, guess.height(120.0, [410.0, 5.0])), (Rule::Around, 12.0));
    // The same with churches between them: a single high one does not decide.
    let church = street(40, 120.0, |k| if k % 9 == 4 { 70.0 } else { 12.0 });
    let guess = Guess::new(&church);
    assert_eq!((guess.rule, guess.height(120.0, [88.0, 5.0])), (Rule::Around, 12.0));
}

#[test]
fn a_few_mapped_heights_decide_nothing() {
    for n in 1..8 {
        let told = street(n, 120.0, |_| 12.0);
        let guess = Guess::new(&told);
        let nearest: Vec<f64> = told.iter().take(5).map(|t| t.height).collect();
        let mean = nearest.iter().sum::<f64>() / nearest.len() as f64;
        assert_eq!((guess.rule, guess.height(300.0, [0.0, 9.0])), (Rule::Footprint, estimate_height(300.0, Some(mean))));
    }
    assert_ne!(Guess::new(&street(8, 120.0, |_| 12.0)).rule, Rule::Footprint);
    assert_eq!(Guess::new(&[]).height(300.0, [0.0, 9.0]), estimate_height(300.0, None));
}

#[test]
fn sheds_and_towers_side_by_side_each_ask_their_own_kind() {
    // Behind every tower of 900 m² and 90 m stands a house of 100 m² and 9 m.
    let mut told = street(30, 900.0, |_| 90.0);
    told.extend(street(30, 100.0, |_| 9.0).iter().map(|t| Told { id: t.id + 30, at: [t.at[0], 30.0], ..*t }));
    // One of them has a tower of its own, or a slip of the pen: it does not decide.
    told[40].height = 40.0;
    let guess = Guess::new(&told);
    assert_eq!(guess.rule, Rule::Alike);
    assert!((guess.height(100.0, [205.0, 15.0]) - 9.0).abs() < 0.01);
    // A tower the map says nothing about is not made up as high as those it does tell about.
    assert!((guess.height(900.0, [205.0, 15.0]) - (90.0f32 * 24.0).sqrt()).abs() < 0.01);
    // Of its kind a larger one is a little higher.
    assert!((guess.height(200.0, [205.0, 15.0]) - 9.0 * 2f32.powf(0.2)).abs() < 0.01);
    // Two halls far away are too few to ask: a third one goes by the nine houses that are nearest, all small ones here.
    told.extend([0.0, 200.0].map(|x| Told { id: 1000 + x as u64, at: [5000.0 + x, 5000.0], area: 9000.0, height: 40.0 }));
    let guess = Guess::new(&told);
    assert_eq!(guess.rule, Rule::Alike);
    assert!((guess.height(9000.0, [205.0, 300.0]) - 9.0 * 90f32.powf(0.2)).abs() < 0.01);
}

#[test]
fn beside_towers_a_kiosk_stays_a_kiosk() {
    let told = street(40, 900.0, |_| 200.0);
    let guess = Guess::new(&told);
    assert_ne!(guess.rule, Rule::Footprint);
    assert_eq!([1.0, 12.0, 20.0, 60.0].map(|a| guess.height(a, [210.0, 9.0])), [3.0, 3.0, 5.0, 15.0]);
    assert_eq!(guess.height(5000.0, [210.0, 9.0]), 60.0);
}

#[test]
fn the_engine_makes_heights_up_this_way() {
    let key = CellKey::at(48.0, 2.0);
    let c = key.centre();
    let mut frame = Frame::new(c[0], c[1]);
    let house = |frame: &Frame, k: usize, height: Option<f64>| {
        let (x, y) = ((k % 8) as f64 * 30.0 - 100.0, (k / 8) as f64 * 30.0 - 100.0);
        let ring: Vec<Value> =
            [[0.0, 0.0], [12.0, 0.0], [12.0, 10.0], [0.0, 10.0], [0.0, 0.0]].iter().map(|p| json!(frame.to_geo([x + p[0], y + p[1]]))).collect();
        json!({"id": format!("osm:way:{}", k + 1), "rings": [ring], "heightM": height, "heightSource": if height.is_some() { "published" } else { "unknown" }})
    };
    let list: Vec<Value> = (0..40).map(|k| house(&frame, k, (k % 3 != 0).then_some(18.0))).collect();
    let reply =
        json!({"data": {"schema": "arxiviq.scene/3", "complete": true, "roads": [], "buildings": list, "source": {"observedAt": "2026-01-01"}}}).to_string();
    let cell = parse_cell(&mut frame, key, reply.as_bytes(), None).expect("a cell");
    assert_eq!((cell.buildings.len(), cell.known_heights), (40, 26));
    for b in &cell.buildings {
        assert!((b.height - 18.0).abs() < 0.05, "{} {}", b.id, b.height);
        assert_eq!(b.height_known, (b.id - 1) % 3 != 0, "it is still told apart from a mapped one");
    }
}

/// Bus shelters and canopies beside towers. The map calls them roofs, and would else have them stand there as houses of their size.
#[test]
fn a_roof_is_low_whatever_stands_around_it() {
    let key = CellKey::at(48.0, 2.0);
    let c = key.centre();
    let mut frame = Frame::new(c[0], c[1]);
    let mut list = Vec::new();
    let mut add = |frame: &Frame, x: f64, y: f64, [wide, deep]: [f64; 2], height: Option<f64>, kind: Option<&str>| {
        let ring: Vec<Value> =
            [[0.0, 0.0], [wide, 0.0], [wide, deep], [0.0, deep], [0.0, 0.0]].iter().map(|p| json!(frame.to_geo([x + p[0], y + p[1]]))).collect();
        let mut b = json!({"id": format!("osm:way:{}", list.len() + 1), "rings": [ring], "heightM": height, "heightSource": if height.is_some() { "published" } else { "unknown" }});
        if let Some(kind) = kind {
            b["kind"] = json!(kind);
        }
        list.push(b);
    };
    for k in 0..40 {
        add(&frame, (k % 8) as f64 * 30.0 - 100.0, (k / 8) as f64 * 30.0 - 200.0, [20.0, 12.0], Some(60.0), None);
    }
    add(&frame, -150.0, 0.0, [80.0, 2.4], None, Some("roof"));
    add(&frame, -150.0, 40.0, [80.0, 2.4], None, None);
    add(&frame, -150.0, 80.0, [40.0, 24.9], None, Some("roof"));
    add(&frame, -150.0, 120.0, [40.0, 25.1], None, Some("roof"));
    add(&frame, -150.0, 160.0, [4.0, 2.0], None, Some("roof"));
    add(&frame, -50.0, 0.0, [30.0, 20.0], Some(18.0), Some("roof"));
    add(&frame, -50.0, 40.0, [80.0, 2.4], None, Some("roofless"));
    add(&frame, -50.0, 80.0, [30.0, 20.0], None, Some("roof"));
    add(&frame, -50.0, 120.0, [40.0, 30.0], None, Some("roof"));
    list[47]["fromM"] = json!(6.0);
    let yard: Vec<Value> =
        [[10.0, 5.0], [10.0, 20.0], [30.0, 20.0], [30.0, 5.0], [10.0, 5.0]].iter().map(|p| json!(frame.to_geo([p[0] - 50.0, p[1] + 120.0]))).collect();
    list[48]["rings"].as_array_mut().expect("rings").push(json!(yard));
    let reply =
        json!({"data": {"schema": "arxiviq.scene/3", "complete": true, "roads": [], "buildings": list, "source": {"observedAt": "2026-01-01"}}}).to_string();
    let cell = parse_cell(&mut frame, key, reply.as_bytes(), None).expect("a cell");
    let of = |id: u64| cell.buildings.iter().find(|b| b.id == id).map(|b| (b.height, b.height_known)).expect("the building");
    let house = of(42).0;
    assert!(house > 30.0, "a house of that size is made up among them: {house} m");
    assert_eq!(
        [of(41), of(43), of(44), of(45)],
        [(5.0, false), (5.0, false), (9.5, false), (3.0, false)],
        "at most 5 m, from 1,000 square metres on 9.5; never raised"
    );
    assert_eq!((of(46), of(47)), ((18.0, true), (house, false)), "a mapped height stays, and a kind it does not know changes nothing");
    assert_eq!(of(48), (9.0, false), "one that begins at 6 m still has 3 m of its own");
    assert_eq!(of(49), (5.0, false), "1,200 square metres around a courtyard of 300 are 900");
    assert_eq!(cell.known_heights, 41);
}

/// The next reply for the same block may have its houses in another order. None of them may have grown by then.
#[test]
fn it_does_not_matter_in_which_order_the_houses_come() {
    let key = CellKey::at(51.5, -0.12);
    let c = key.centre();
    let mut frame = Frame::new(c[0], c[1]);
    for city in ["london", "paris"] {
        let all = rows(city, "told");
        let middle = [0, 1].map(|k| all.iter().map(|t| t.at[k]).sum::<f64>() / all.len() as f64);
        let mut list: Vec<Value> = all.iter().zip(1..).map(|(t, id)| {
            let (x, y, h) = (t.at[0] - middle[0], t.at[1] - middle[1], 0.5 * t.area.sqrt());
            let ring = [[-h, -h], [h, -h], [h, h], [-h, h], [-h, -h]].map(|p| json!(frame.to_geo([x + p[0], y + p[1]])));
            let known = id % 4 != 0;
            json!({"id": format!("osm:way:{id}"), "rings": [ring], "heightM": known.then_some(t.height), "heightSource": if known { "published" } else { "unknown" }})
        }).collect();
        let mut read = |list: &[Value]| {
            let reply = json!({"data": {"schema": "arxiviq.scene/3", "complete": true, "roads": [], "buildings": list}}).to_string();
            let cell = parse_cell(&mut frame, key, reply.as_bytes(), None).expect("a cell");
            let mut all: Vec<(u64, f32)> = cell.buildings.iter().map(|b| (b.id, b.height)).collect();
            all.sort_by_key(|b| b.0);
            (cell.known_heights, all)
        };
        let first = read(&list);
        assert!(first.0 > 250 && first.1.len() > first.0 as usize + 80, "{city}: {} of {}", first.0, first.1.len());
        let mut seed = 7u64;
        for round in 0..20 {
            for k in (1..list.len()).rev() {
                seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
                list.swap(k, (seed >> 33) as usize % (k + 1));
            }
            assert!(read(&list) == first, "{city}, order {round}");
        }
    }
}

/// Which houses judge goes by their numbers. They are enough for the same rule to win whatever numbers the houses have.
#[test]
fn it_does_not_matter_which_numbers_the_houses_have() {
    for (city, rule) in [("london", Rule::Around), ("paris", Rule::Alike), ("shinjuku", Rule::Alike), ("hongkong", Rule::Alike), ("austin", Rule::Footprint)] {
        let mut told = rows(city, "told");
        for round in 1..=60 {
            told.iter_mut().for_each(|t| t.id += 1_000_000);
            assert_eq!(Guess::new(&told).rule, rule, "{city}, numbers {round}");
        }
    }
}

/// One quarter is mapped in one go, and its houses have numbers in a row. The others are asked as well.
#[test]
fn the_quarter_that_was_mapped_first_does_not_judge_alone() {
    let mut told = street(200, 120.0, |_| 12.0);
    assert_eq!(Guess::new(&told).rule, Rule::Around);
    // Elsewhere stand towers with small houses between them.
    let other = (0..400).map(|k| {
        let (area, height) = [(900.0, 90.0), (100.0, 9.0)][k % 2];
        Told { id: 200 + k as u64, at: [(k / 2) as f64 * 20.0, 5000.0 + (k % 2) as f64 * 30.0], area, height }
    });
    told.extend(other);
    assert_eq!(Guess::new(&told).rule, Rule::Alike);
}

#[test]
fn odd_houses_do_not_break_it() {
    let spot = Told { id: 0, at: [0.0; 2], area: 1e-9, height: 1.0 };
    let told: Vec<Told> = (0..300).map(|k| Told { area: [1e-9, 1.0, 1e9][k % 3], height: [1.0, 999.0][k % 2], ..spot }).collect();
    let guess = Guess::new(&told);
    for (area, at) in [(0.0, [0.0; 2]), (1e-12, [1e9, -1e9]), (1e12, [0.0; 2]), (50.0, [0.0; 2])] {
        let h = guess.height(area, at);
        assert!((3.0..=60.0).contains(&h), "{h}");
    }
}
