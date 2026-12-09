//! Writes deterministic Thai-draughts fixtures (perft.json, moves.json, games.json).
//!
//! Usage: makhos-fixtures [OUT_DIR] [--seed N] [--games N] [--positions N] [--scale N]
//!        [--perft-budget N] [--start-depth N] [--max-plies N]
//!
//! Build/run with the `fixtures` feature:
//!   cargo run -p makhos-core --features fixtures --release --bin makhos-fixtures -- fixtures/thai

use makhos_core::fixtures::{generate, write_to_dir, Config};
use std::path::PathBuf;

fn main() {
    let mut cfg = Config::default();
    let mut out = PathBuf::from("fixtures/thai");
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        let mut num = |name: &str| -> u64 {
            args.next()
                .and_then(|v| v.parse().ok())
                .unwrap_or_else(|| usage(&format!("{name} needs a number")))
        };
        match a.as_str() {
            "--seed" => cfg.seed = num("--seed"),
            "--games" => cfg.games = num("--games") as usize,
            "--positions" => cfg.sampled_positions = num("--positions") as usize,
            "--scale" => cfg.scale = num("--scale") as usize,
            "--perft-budget" => cfg.perft_budget = num("--perft-budget"),
            "--start-depth" => cfg.start_perft_depth = num("--start-depth") as u32,
            "--max-plies" => cfg.max_plies = num("--max-plies") as usize,
            "-h" | "--help" => usage(""),
            s if s.starts_with('-') => usage(&format!("unknown option {s}")),
            _ => out = PathBuf::from(a),
        }
    }
    let fx = generate(&cfg);
    write_to_dir(&out, &fx).expect("write fixtures");
    for (name, text) in [("perft.json", &fx.perft), ("moves.json", &fx.moves), ("games.json", &fx.games)] {
        eprintln!("{}: {} bytes", out.join(name).display(), text.len());
    }
}

fn usage(msg: &str) -> ! {
    if !msg.is_empty() {
        eprintln!("error: {msg}");
    }
    eprintln!(
        "usage: makhos-fixtures [OUT_DIR=fixtures/thai] [--seed N] [--games N] [--positions N] \
         [--scale N] [--perft-budget N] [--start-depth N] [--max-plies N]"
    );
    std::process::exit(if msg.is_empty() { 0 } else { 2 });
}
