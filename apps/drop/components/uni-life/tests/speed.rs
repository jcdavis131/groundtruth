mod common;
use common::*;
use std::time::Instant;
use uni_life::Life;

/// Run with --release --ignored --nocapture. Times single frames at 60 a second with the full count.
#[test]
#[ignore = "a measurement, only meaningful in a release build"]
fn speed() {
    let mut nine = uni_city::City::default();
    austin_cells().into_iter().for_each(|c| nine.add(c));
    println!("{} cells of Austin", nine.cells().count());
    for (name, city, player) in [("austin, all cells", nine, [6.0, 0.0, 0.0]), ("town", town(), [8.0, 60.0, 0.0]), ("austin", austin(), [6.0, 0.0, 0.0])] {
        let t = Instant::now();
        let mut life = Life::new(3);
        life.cells_changed(&city);
        println!("{name}: streets joined in {:.2} ms", t.elapsed().as_secs_f64() * 1e3);
        let t = Instant::now();
        life.step(&city, player, [0.0; 2], false, 0.04);
        println!("{name}: first step {:.2} ms, {:?}", t.elapsed().as_secs_f64() * 1e3, life.counts());
        let mut times: Vec<f64> = (0..7200)
            .map(|i| {
                // Driving to and fro at 15 m/s, so that refreshes on the way are counted too.
                let y = ((i as f32 * 0.25).rem_euclid(400.0) - 200.0).abs() - 100.0;
                let player = [player[0], y, player[2]];
                let t = Instant::now();
                life.step(&city, player, [0.0, 15.0], true, 1.0 / 60.0);
                t.elapsed().as_secs_f64() * 1e3
            })
            .collect();
        let mean = times.iter().sum::<f64>() / times.len() as f64;
        times.sort_by(f64::total_cmp);
        let t = Instant::now();
        life.cells_changed(&city);
        println!("{name}: joined again with traffic in {:.2} ms", t.elapsed().as_secs_f64() * 1e3);
        println!("{name}: step mean {mean:.4} ms, 99% {:.4}, worst {:.4}; {:?}", times[7128], times[7199], life.counts());
        assert!(times[7128] < 0.5);
    }
}
