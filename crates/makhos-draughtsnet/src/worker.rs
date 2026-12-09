//! Job handling (pure, testable) and the acquire/process/submit loop.

use crate::client::{Client, ClientError};
use crate::convert::{self, Replay};
use crate::protocol::*;
use makhos_core::Position;
use makhos_engine::{choose_ai_move_with_tb, Engine, SearchConfig, TablebaseProbe};
use makhos_tb::LazyTablebase;
use std::collections::HashSet;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// The only variant key this worker plays. Must match the key of the Thai variant in the fork.
pub const SUPPORTED_VARIANT: &str = "thai";
/// Matches `Engine::new()` (655,360 entries x 16 bytes = ~8 MB hash table).
pub const HASH_MB: usize = 8;
/// Depth ceiling for analysis; the engine's hard limit is 64 plies.
pub const ANALYSIS_MAX_DEPTH: u8 = 30;
/// Used when a commentary job (which carries no node budget) is requested.
pub const COMMENTARY_NODES: u64 = 500_000;

#[derive(Debug, PartialEq, Eq)]
pub enum JobError {
    /// Variant or job type we cannot handle: hand the job back with `/abort`.
    Unsupported(String),
    /// Position or moves could not be parsed or replayed.
    Invalid(String),
    /// Shutdown requested mid-job.
    Aborted,
}

impl std::fmt::Display for JobError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            JobError::Unsupported(m) => write!(f, "unsupported: {m}"),
            JobError::Invalid(m) => write!(f, "invalid job: {m}"),
            JobError::Aborted => write!(f, "aborted"),
        }
    }
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Settings {
    pub analysis_nodes_cap: Option<u64>,
    pub analysis_time_ms: Option<u64>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum JobResult {
    Move(MoveResult),
    Analysis(Vec<Option<AnalysisEntry>>),
    Commentary(Evaluation),
}

fn load(job: &Job) -> Result<Replay, JobError> {
    if job.variant != SUPPORTED_VARIANT {
        return Err(JobError::Unsupported(format!("variant {:?}", job.variant)));
    }
    let start = convert::parse_position(&job.position).map_err(JobError::Invalid)?;
    convert::replay(start, &job.moves).map_err(JobError::Invalid)
}

/// Play a computer move at the job's level (1-8, see `makhos_engine::levels`).
pub fn play_move(
    job: &Job,
    engine: &mut Engine,
    tb: &dyn TablebaseProbe,
    seed: u64,
) -> Result<MoveResult, JobError> {
    let replay = load(job)?;
    let level = job.work.level.unwrap_or(1).clamp(1, 8);
    let pos = *replay.last();
    let (mv, _) = choose_ai_move_with_tb(engine, &pos, &replay.hashes, level, seed, Some(tb))
        .ok_or_else(|| JobError::Invalid("no legal move in position".into()))?;
    Ok(MoveResult { bestmove: convert::bestmove(&mv), taken: convert::taken(&mv) })
}

/// Evaluate one position. Side-to-move perspective; a position with no legal moves is a loss
/// for the side to move and is reported as `win: 0` (the server drops such entries).
pub fn evaluate_position(
    engine: &mut Engine,
    pos: &Position,
    history: &[u64],
    max_nodes: u64,
    max_time_ms: Option<u64>,
    tb: &dyn TablebaseProbe,
    abort: &dyn Fn() -> bool,
) -> Result<Evaluation, JobError> {
    if pos.legal_moves().is_empty() {
        return Ok(Evaluation { pv: String::new(), score: Score::win(0), time: 0, nodes: 0, nps: 0, depth: 0 });
    }
    let cfg = SearchConfig {
        max_depth: ANALYSIS_MAX_DEPTH,
        max_nodes: Some(max_nodes),
        max_time_ms,
        multipv: 1,
        history_hashes: history.to_vec(),
        root_moves: None,
        resume: false,
    };
    let started = Instant::now();
    let clock = || started.elapsed().as_secs_f64() * 1000.0;
    let res = engine.analyze_with_controls(pos, &cfg, Some(tb), Some(&clock), None, Some(abort));
    if abort() {
        return Err(JobError::Aborted);
    }
    let line = res
        .lines
        .first()
        .ok_or_else(|| JobError::Invalid("engine returned no line".into()))?;
    let time = started.elapsed().as_millis() as u64;
    let score = match line.mate_in {
        Some(n) => Score::win(n as i32),
        None => Score::cp(line.score_cp),
    };
    Ok(Evaluation {
        pv: line.pv.iter().map(convert::uci_path).collect::<Vec<_>>().join(" "),
        score,
        time,
        nodes: res.nodes,
        nps: res.nodes.saturating_mul(1000) / time.max(1),
        depth: res.depth as u32,
    })
}

fn node_budget(requested: Option<u64>, default: u64, s: &Settings) -> u64 {
    let n = requested.unwrap_or(default);
    s.analysis_nodes_cap.map_or(n, |cap| n.min(cap))
}

/// Per-ply analysis: one entry for each of the `moves + 1` positions, `skipped` where the server
/// asked for it.
pub fn analyse(
    job: &Job,
    engine: &mut Engine,
    tb: &dyn TablebaseProbe,
    settings: &Settings,
    abort: &dyn Fn() -> bool,
) -> Result<Vec<Option<AnalysisEntry>>, JobError> {
    let replay = load(job)?;
    let nodes = node_budget(job.nodes, 2_000_000, settings);
    let mut out = Vec::with_capacity(replay.positions.len());
    for (i, pos) in replay.positions.iter().enumerate() {
        if abort() {
            return Err(JobError::Aborted);
        }
        if job.skip_positions.contains(&i) {
            out.push(Some(AnalysisEntry::skipped()));
            continue;
        }
        let eval = evaluate_position(engine, pos, &replay.hashes[..=i], nodes, settings.analysis_time_ms, tb, abort)?;
        out.push(Some(AnalysisEntry::Eval(eval)));
    }
    Ok(out)
}

/// Commentary: evaluate the current (final) position of the job.
pub fn commentary(
    job: &Job,
    engine: &mut Engine,
    tb: &dyn TablebaseProbe,
    settings: &Settings,
    abort: &dyn Fn() -> bool,
) -> Result<Evaluation, JobError> {
    let replay = load(job)?;
    let nodes = node_budget(job.nodes, COMMENTARY_NODES, settings);
    evaluate_position(engine, replay.last(), &replay.hashes, nodes, settings.analysis_time_ms, tb, abort)
}

pub fn handle_job(
    job: &Job,
    engine: &mut Engine,
    tb: &dyn TablebaseProbe,
    settings: &Settings,
    seed: u64,
    abort: &dyn Fn() -> bool,
) -> Result<JobResult, JobError> {
    match job.work.kind.as_str() {
        "move" => play_move(job, engine, tb, seed).map(JobResult::Move),
        "analysis" => analyse(job, engine, tb, settings, abort).map(JobResult::Analysis),
        "commentary" => commentary(job, engine, tb, settings, abort).map(JobResult::Commentary),
        other => Err(JobError::Unsupported(format!("work type {other:?}"))),
    }
}

/// State shared by all worker threads and the shutdown handler.
pub struct Shared {
    pub shutdown: AtomicBool,
    /// Ids of jobs currently being worked on (aborted on shutdown).
    pub in_flight: Mutex<HashSet<String>>,
    pub tb: LazyTablebase,
    pub settings: Settings,
}

impl Shared {
    pub fn new(settings: Settings) -> Self {
        Self {
            shutdown: AtomicBool::new(false),
            in_flight: Mutex::new(HashSet::new()),
            tb: LazyTablebase::embedded(),
            settings,
        }
    }

    pub fn is_shutdown(&self) -> bool {
        self.shutdown.load(Ordering::SeqCst)
    }

    /// Hand all in-flight jobs back to the server.
    pub fn abort_in_flight(&self, client: &Client) {
        let ids: Vec<String> = self.in_flight.lock().map(|g| g.iter().cloned().collect()).unwrap_or_default();
        for id in ids {
            match client.abort(&id) {
                Ok(()) => eprintln!("aborted job {id}"),
                Err(e) => eprintln!("failed to abort job {id}: {e}"),
            }
        }
    }
}

fn sleep_interruptible(shared: &Shared, total: Duration) {
    let step = Duration::from_millis(100);
    let mut left = total;
    while !left.is_zero() && !shared.is_shutdown() {
        let d = step.min(left);
        std::thread::sleep(d);
        left -= d;
    }
}

fn seed_for(worker: usize) -> u64 {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    nanos ^ ((worker as u64 + 1).wrapping_mul(0x9E37_79B9_7F4A_7C15))
}

/// Acquire -> process -> submit loop for one worker thread. Returns when shutdown is requested.
pub fn worker_loop(idx: usize, client: &Client, shared: &Shared, poll: Duration) {
    let mut engine = Engine::new();
    let mut next: Option<Job> = None;
    let mut error_backoff = Duration::from_secs(1);

    while !shared.is_shutdown() {
        let job = match next.take() {
            Some(j) => j,
            None => match client.acquire() {
                Ok(Some(j)) => {
                    error_backoff = Duration::from_secs(1);
                    j
                }
                Ok(None) => {
                    error_backoff = Duration::from_secs(1);
                    sleep_interruptible(shared, poll);
                    continue;
                }
                Err(e) => {
                    eprintln!("[worker {idx}] acquire failed: {e}; retrying in {error_backoff:?}");
                    sleep_interruptible(shared, error_backoff);
                    error_backoff = (error_backoff * 2).min(Duration::from_secs(30));
                    continue;
                }
            },
        };
        next = run_job(idx, client, shared, &mut engine, &job);
    }
}

/// Process one job and submit its result. Returns the next job when the server piggybacks one.
fn run_job(idx: usize, client: &Client, shared: &Shared, engine: &mut Engine, job: &Job) -> Option<Job> {
    let id = job.work.id.clone();
    if let Ok(mut g) = shared.in_flight.lock() {
        g.insert(id.clone());
    }
    let started = Instant::now();
    eprintln!(
        "[worker {idx}] job {id} type={} game={} variant={} level={:?}",
        job.work.kind, job.game_id, job.variant, job.work.level
    );

    let abort = || shared.is_shutdown();
    let seed = seed_for(idx);
    let outcome = catch_unwind(AssertUnwindSafe(|| {
        handle_job(job, engine, &shared.tb, &shared.settings, seed, &abort)
    }));

    let next = match outcome {
        Ok(Ok(result)) => {
            let sent = match result {
                JobResult::Move(m) => client.post_move(&id, m),
                JobResult::Analysis(a) => client.post_analysis(&id, a, HASH_MB),
                JobResult::Commentary(c) => client.post_commentary(&id, c),
            };
            match sent {
                Ok(next) => {
                    eprintln!("[worker {idx}] job {id} done in {:?}", started.elapsed());
                    next
                }
                Err(e) => {
                    // The server re-queues unanswered work after a timeout.
                    eprintln!("[worker {idx}] job {id}: submit failed: {e}");
                    None
                }
            }
        }
        Ok(Err(JobError::Aborted)) => None,
        Ok(Err(e)) => {
            eprintln!("[worker {idx}] job {id}: {e}; aborting job");
            if let Err(e) = client.abort(&id) {
                eprintln!("[worker {idx}] abort of {id} failed: {e}");
            }
            None
        }
        Err(_) => {
            eprintln!("[worker {idx}] job {id}: engine panicked; aborting job and resetting engine");
            *engine = Engine::new();
            let _ = client.abort(&id);
            None
        }
    };

    if let Ok(mut g) = shared.in_flight.lock() {
        g.remove(&id);
    }
    next
}

/// Convenience used by `main` to classify a failed key check.
pub fn describe_key_error(e: &ClientError) -> String {
    match e {
        ClientError::Transport(m) => format!("cannot reach the server: {m}"),
        other => other.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use makhos_core::{Color, Piece, PieceKind, Square};

    fn sq(n: u8) -> Square {
        Square::new(n).unwrap()
    }

    fn job(kind: &str, position: &str, moves: &str) -> Job {
        Job {
            work: WorkHeader { kind: kind.into(), id: "abcdefgh".into(), level: Some(4), clock: None },
            game_id: "g".into(),
            position: position.into(),
            variant: "thai".into(),
            moves: moves.into(),
            nodes: Some(20_000),
            skip_positions: vec![],
        }
    }

    fn start_str() -> String {
        convert::format_position(&Position::start())
    }

    fn never() -> bool {
        false
    }

    #[test]
    fn move_job_returns_a_legal_move_in_lidraughts_notation() {
        let tb = LazyTablebase::embedded();
        let mut engine = Engine::new();
        for level in 1..=8u8 {
            let mut j = job("move", &start_str(), "");
            j.work.level = Some(level);
            let res = play_move(&j, &mut engine, &tb, 7).unwrap();
            assert_eq!(res.bestmove.len(), 4);
            assert_eq!(res.taken, "");
            // Light's opening moves go from fields 25..=28 to 21..=24 (TCA 5..8 -> 9..12).
            let from: u8 = res.bestmove[..2].parse().unwrap();
            let to: u8 = res.bestmove[2..].parse().unwrap();
            assert!((25..=28).contains(&from), "from {from} at level {level}");
            assert!((21..=24).contains(&to), "to {to} at level {level}");
        }
    }

    #[test]
    fn move_job_reports_captured_squares() {
        // Light king on TCA 4 (field 29) must capture Dark man on TCA 18 (field 15) landing on TCA 22 (field 11).
        let mut pos = Position::empty(Color::Light);
        pos.set_piece(sq(4), Some(Piece { color: Color::Light, kind: PieceKind::King }));
        pos.set_piece(sq(18), Some(Piece { color: Color::Dark, kind: PieceKind::Man }));
        let tb = LazyTablebase::embedded();
        let mut engine = Engine::new();
        let j = job("move", &convert::format_position(&pos), "");
        let res = play_move(&j, &mut engine, &tb, 1).unwrap();
        assert_eq!(res, MoveResult { bestmove: "2911".into(), taken: "15".into() });
    }

    #[test]
    fn move_job_follows_move_history() {
        let tb = LazyTablebase::embedded();
        let mut engine = Engine::new();
        // Light 6-10 (fields 27-23), Dark 27-23 (fields 6-10), now Light to move again.
        let j = job("move", &start_str(), "27-23 6-10");
        let res = play_move(&j, &mut engine, &tb, 3).unwrap();
        assert_eq!(res.bestmove.len(), 4);
    }

    #[test]
    fn unsupported_variant_and_bad_input_are_reported() {
        let tb = LazyTablebase::embedded();
        let mut engine = Engine::new();
        let mut j = job("move", &start_str(), "");
        j.variant = "russian".into();
        assert!(matches!(play_move(&j, &mut engine, &tb, 1), Err(JobError::Unsupported(_))));
        let j = job("move", "garbage", "");
        assert!(matches!(play_move(&j, &mut engine, &tb, 1), Err(JobError::Invalid(_))));
        let j = job("move", &start_str(), "1-2");
        assert!(matches!(play_move(&j, &mut engine, &tb, 1), Err(JobError::Invalid(_))));
        let j = job("bogus", &start_str(), "");
        let s = Settings::default();
        assert!(matches!(
            handle_job(&j, &mut engine, &tb, &s, 1, &never),
            Err(JobError::Unsupported(_))
        ));
    }

    #[test]
    fn analysis_returns_one_entry_per_position_with_skips() {
        let tb = LazyTablebase::embedded();
        let mut engine = Engine::new();
        let mut j = job("analysis", &start_str(), "27-23 6-10 28-24");
        j.nodes = Some(5_000);
        j.skip_positions = vec![1];
        let out = analyse(&j, &mut engine, &tb, &Settings::default(), &never).unwrap();
        assert_eq!(out.len(), 4);
        assert_eq!(out[1], Some(AnalysisEntry::skipped()));
        for (i, e) in out.iter().enumerate() {
            if i == 1 {
                continue;
            }
            let Some(AnalysisEntry::Eval(ev)) = e else { panic!("entry {i} not an eval: {e:?}") };
            assert!(ev.depth >= 1);
            assert!(!ev.pv.is_empty());
            assert!(ev.score.cp.is_some() ^ ev.score.win.is_some());
            // PV first move is a 4-digit lidraughts move for the side to move.
            assert!(ev.pv.split(' ').all(|m| m.len() >= 4 && m.len() % 2 == 0));
        }
    }

    #[test]
    fn analysis_reports_forced_wins_and_terminal_positions() {
        let tb = LazyTablebase::embedded();
        let mut engine = Engine::new();
        // Light king on 4 can take the lone Dark man on 18: forced win in 1.
        let mut pos = Position::empty(Color::Light);
        pos.set_piece(sq(4), Some(Piece { color: Color::Light, kind: PieceKind::King }));
        pos.set_piece(sq(18), Some(Piece { color: Color::Dark, kind: PieceKind::Man }));
        // Light 4x22 (fields 29x11x15) leaves Dark without pieces (terminal).
        let mut j = job("analysis", &convert::format_position(&pos), "29x11x15");
        j.nodes = Some(5_000);
        let out = analyse(&j, &mut engine, &tb, &Settings::default(), &never).unwrap();
        assert_eq!(out.len(), 2);
        let Some(AnalysisEntry::Eval(first)) = &out[0] else { panic!() };
        assert_eq!(first.score, Score::win(1));
        assert_eq!(first.pv, "2911");
        let Some(AnalysisEntry::Eval(last)) = &out[1] else { panic!() };
        assert_eq!(last.score, Score::win(0));
        assert_eq!(last.pv, "");
    }

    #[test]
    fn analysis_stops_when_aborted() {
        let tb = LazyTablebase::embedded();
        let mut engine = Engine::new();
        let j = job("analysis", &start_str(), "27-23");
        let res = analyse(&j, &mut engine, &tb, &Settings::default(), &|| true);
        assert_eq!(res, Err(JobError::Aborted));
    }

    #[test]
    fn node_cap_applies() {
        let s = Settings { analysis_nodes_cap: Some(1000), analysis_time_ms: None };
        assert_eq!(node_budget(Some(5_000_000), 1, &s), 1000);
        assert_eq!(node_budget(None, 500, &s), 500);
        assert_eq!(node_budget(Some(10), 500, &Settings::default()), 10);
    }

    #[test]
    fn commentary_job_evaluates_final_position() {
        let tb = LazyTablebase::embedded();
        let mut engine = Engine::new();
        let mut j = job("commentary", &start_str(), "27-23");
        j.nodes = None;
        let s = Settings { analysis_nodes_cap: Some(3_000), analysis_time_ms: None };
        let res = handle_job(&j, &mut engine, &tb, &s, 1, &never).unwrap();
        let JobResult::Commentary(ev) = res else { panic!() };
        assert!(!ev.pv.is_empty());
    }
}
