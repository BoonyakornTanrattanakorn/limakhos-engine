//! Puzzle generator CLI.
//!
//! ```text
//! cargo run --release -p makhos-puzzles --bin gen_puzzles -- \
//!     --out web/public/puzzles/puzzles.json --minutes 6 --target 2500
//! cargo run --release -p makhos-puzzles --bin gen_puzzles -- --verify web/public/puzzles/puzzles.json
//! ```

use makhos_core::{from_fen, resolve_move_notation};
use makhos_puzzles::{
    capped, make_id, mine_game, validate_puzzle, Analyzer, Params, Puzzle, Rng, Stats,
};
use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

struct Args {
    out: String,
    minutes: f64,
    target: usize,
    threads: usize,
    seed: u64,
    deep_depth: u8,
    deep_nodes: u64,
    max_games: u64,
    verify: Option<String>,
    no_verify: bool,
}

fn parse_args() -> Args {
    let mut a = Args {
        out: "web/public/puzzles/puzzles.json".into(),
        minutes: 6.0,
        target: 2500,
        threads: std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4),
        seed: 1,
        deep_depth: 14,
        deep_nodes: 2_000_000,
        max_games: u64::MAX,
        verify: None,
        no_verify: false,
    };
    let mut it = std::env::args().skip(1);
    while let Some(flag) = it.next() {
        let mut val = || it.next().unwrap_or_else(|| panic!("{flag} needs a value"));
        match flag.as_str() {
            "--out" => a.out = val(),
            "--minutes" => a.minutes = val().parse().expect("--minutes"),
            "--target" => a.target = val().parse().expect("--target"),
            "--threads" => a.threads = val().parse().expect("--threads"),
            "--seed" => a.seed = val().parse().expect("--seed"),
            "--deep-depth" => a.deep_depth = val().parse().expect("--deep-depth"),
            "--deep-nodes" => a.deep_nodes = val().parse().expect("--deep-nodes"),
            "--max-games" => a.max_games = val().parse().expect("--max-games"),
            "--verify" => a.verify = Some(val()),
            "--no-verify" => a.no_verify = true,
            "-h" | "--help" => {
                eprintln!(
                    "gen_puzzles [--out FILE] [--minutes M] [--target N] [--threads T] [--seed S]\n\
                     \x20           [--deep-depth D] [--deep-nodes N] [--max-games N] [--no-verify] | --verify FILE"
                );
                std::process::exit(0);
            }
            other => panic!("unknown argument {other}"),
        }
    }
    a
}

fn main() {
    let args = parse_args();
    if let Some(path) = &args.verify {
        verify(path, args.deep_depth + 2, args.deep_nodes * 4);
        return;
    }
    generate(&args);
}

fn generate(args: &Args) {
    let params = Params {
        deep_depth: args.deep_depth,
        deep_nodes: args.deep_nodes,
        ..Params::default()
    };
    let start = Instant::now();
    let deadline = start + Duration::from_secs_f64(args.minutes * 60.0);
    let stop = AtomicBool::new(false);
    let games = AtomicU64::new(0);
    let plies = AtomicU64::new(0);
    let screened = AtomicU64::new(0);
    let found: Mutex<Vec<Puzzle>> = Mutex::new(Vec::new());
    let seen: Mutex<HashSet<String>> = Mutex::new(HashSet::new());

    eprintln!(
        "mining with {} threads for up to {:.1} min (target {})",
        args.threads, args.minutes, args.target
    );

    std::thread::scope(|scope| {
        for t in 0..args.threads {
            let (stop, games, plies, screened, found, seen, params) =
                (&stop, &games, &plies, &screened, &found, &seen, &params);
            scope.spawn(move || {
                let mut an = Analyzer::new();
                let mut rng = Rng(args.seed.wrapping_mul(0x9E37_79B9).wrapping_add(t as u64 * 7919));
                let mut stats = Stats::default();
                while !stop.load(Ordering::Relaxed) {
                    if Instant::now() >= deadline || games.load(Ordering::Relaxed) >= args.max_games {
                        stop.store(true, Ordering::Relaxed);
                        break;
                    }
                    let before = stats.clone();
                    let new = mine_game(&mut an, &mut rng, params, &mut stats);
                    games.fetch_add(1, Ordering::Relaxed);
                    plies.fetch_add(stats.plies - before.plies, Ordering::Relaxed);
                    screened.fetch_add(stats.screened - before.screened, Ordering::Relaxed);
                    if !new.is_empty() {
                        let mut seen = seen.lock().unwrap();
                        let mut found = found.lock().unwrap();
                        for p in new {
                            // Dedupe on the puzzle position itself and on the solved position.
                            let key_a = format!("{}|{}", p.fen, p.setup);
                            let key_b = format!("{}|{}", p.fen, p.solution[0]);
                            if seen.contains(&key_a) || seen.contains(&key_b) {
                                continue;
                            }
                            seen.insert(key_a);
                            seen.insert(key_b);
                            found.push(p);
                        }
                        if found.len() >= args.target {
                            stop.store(true, Ordering::Relaxed);
                        }
                    }
                }
            });
        }

        // Progress reporter
        let (stop, games, plies, screened, found) = (&stop, &games, &plies, &screened, &found);
        scope.spawn(move || {
            while !stop.load(Ordering::Relaxed) {
                std::thread::sleep(Duration::from_secs(15));
                eprintln!(
                    "[{:>5.1}s] games {} plies {} screened {} puzzles {}",
                    start.elapsed().as_secs_f64(),
                    games.load(Ordering::Relaxed),
                    plies.load(Ordering::Relaxed),
                    screened.load(Ordering::Relaxed),
                    found.lock().unwrap().len()
                );
            }
        });
    });

    let mut puzzles = found.into_inner().unwrap();
    eprintln!(
        "done in {:.1}s: {} games, {} candidates -> {} puzzles",
        start.elapsed().as_secs_f64(),
        games.load(Ordering::Relaxed),
        screened.load(Ordering::Relaxed),
        puzzles.len()
    );
    if !args.no_verify {
        let (vd, vn) = (args.deep_depth + 2, args.deep_nodes * 4);
        let t = Instant::now();
        let results = run_checks(&puzzles, vd, vn);
        let before = puzzles.len();
        let mut it = results.into_iter();
        puzzles.retain(|_| it.next().map(|r| r.is_ok()).unwrap_or(false));
        eprintln!(
            "verification at depth {vd} dropped {} of {before} puzzles ({:.1}s)",
            before - puzzles.len(),
            t.elapsed().as_secs_f64()
        );
    }
    finalize(&mut puzzles);
    write_output(&args.out, &puzzles);
}

/// Blend the raw difficulty with the rank within the set so ratings cover a useful spread, assign
/// ids and order puzzles from easiest to hardest.
fn finalize(puzzles: &mut Vec<Puzzle>) {
    puzzles.sort_by(|a, b| a.rating.cmp(&b.rating).then(a.fen.cmp(&b.fen)));
    let n = puzzles.len().max(1) as f64;
    let mut used: HashSet<String> = HashSet::new();
    for (i, p) in puzzles.iter_mut().enumerate() {
        let pct = (i as f64 + 0.5) / n;
        let by_rank = 850.0 + pct * 1350.0;
        p.rating = (0.5 * p.rating as f64 + 0.5 * by_rank).round() as i32;
        let mut salt = 0;
        loop {
            let id = make_id(&p.fen, salt);
            if used.insert(id.clone()) {
                p.id = id;
                break;
            }
            salt += 1;
        }
    }
    puzzles.sort_by(|a, b| a.rating.cmp(&b.rating).then(a.id.cmp(&b.id)));
}

fn write_output(path: &str, puzzles: &[Puzzle]) {
    let mut out = String::new();
    out.push_str("{\"version\":1,\"count\":");
    out.push_str(&puzzles.len().to_string());
    out.push_str(",\"puzzles\":[\n");
    for (i, p) in puzzles.iter().enumerate() {
        out.push_str(&serde_json::to_string(p).unwrap());
        out.push_str(if i + 1 < puzzles.len() { ",\n" } else { "\n" });
    }
    out.push_str("]}\n");
    if let Some(dir) = std::path::Path::new(path).parent() {
        std::fs::create_dir_all(dir).ok();
    }
    std::fs::write(path, &out).expect("write output");
    eprintln!("wrote {} puzzles ({} KB) to {}", puzzles.len(), out.len() / 1024, path);

    let mut hist = [0usize; 8];
    for p in puzzles {
        hist[(((p.rating - 700) / 200).clamp(0, 7)) as usize] += 1;
    }
    eprintln!("rating histogram (700.. step 200): {hist:?}");
    let mut counts: std::collections::BTreeMap<&str, usize> = Default::default();
    for p in puzzles {
        for t in &p.themes {
            *counts.entry(t.as_str()).or_default() += 1;
        }
    }
    eprintln!("themes: {counts:?}");
}

#[derive(serde::Deserialize)]
struct FileFormat {
    puzzles: Vec<Puzzle>,
}

/// Check all puzzles in parallel; returns one `Result` per puzzle (same order).
fn run_checks(puzzles: &[Puzzle], depth: u8, nodes: u64) -> Vec<Result<(), String>> {
    let params = Params::default();
    let next = AtomicU64::new(0);
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
    let results: Mutex<Vec<Result<(), String>>> = Mutex::new(vec![Ok(()); puzzles.len()]);
    std::thread::scope(|scope| {
        for _ in 0..threads {
            scope.spawn(|| {
                let mut an = Analyzer::new();
                loop {
                    let i = next.fetch_add(1, Ordering::Relaxed) as usize;
                    if i >= puzzles.len() {
                        break;
                    }
                    let r = check_one(&mut an, &puzzles[i], depth, nodes, &params);
                    if r.is_err() {
                        results.lock().unwrap()[i] = r;
                    }
                }
            });
        }
    });
    results.into_inner().unwrap()
}

/// Re-check every stored puzzle with the rules engine and a deeper, larger search.
fn verify(path: &str, depth: u8, nodes: u64) {
    let text = std::fs::read_to_string(path).expect("read puzzles file");
    let file: FileFormat = serde_json::from_str(&text).expect("parse puzzles file");
    let mut ids = HashSet::new();
    for p in &file.puzzles {
        assert!(ids.insert(p.id.clone()), "duplicate id {}", p.id);
    }
    let results = run_checks(&file.puzzles, depth, nodes);
    let mut bad = 0;
    for (p, r) in file.puzzles.iter().zip(&results) {
        if let Err(e) = r {
            eprintln!("FAIL {}: {e}", p.id);
            bad += 1;
        }
    }
    eprintln!("verified {} puzzles at depth {depth}: {bad} failures", file.puzzles.len());
    if bad > 0 {
        std::process::exit(1);
    }
}

fn check_one(
    an: &mut Analyzer,
    p: &Puzzle,
    depth: u8,
    nodes: u64,
    params: &Params,
) -> Result<(), String> {
    let (after_setup, _end) = validate_puzzle(p)?;
    let q = from_fen(&p.fen)?;
    let _ = resolve_move_notation(&p.setup, &q.legal_moves())?;
    let mut pos = after_setup;
    for (i, tok) in p.solution.iter().enumerate() {
        let mv = resolve_move_notation(tok, &pos.legal_moves())?;
        if i % 2 == 0 {
            let a = an.score_all(&pos, depth, nodes, usize::MAX);
            if a.len() >= 2 {
                if a[0].mv != mv {
                    return Err(format!(
                        "step {i}: engine prefers {} over {}",
                        a[0].mv.long_notation(),
                        tok
                    ));
                }
                if capped(a[0].score) - capped(a[1].score) < params.margin / 2 {
                    return Err(format!(
                        "step {i}: not unique ({} vs {})",
                        a[0].score, a[1].score
                    ));
                }
            }
        }
        pos = pos.apply_move(&mv);
    }
    Ok(())
}
