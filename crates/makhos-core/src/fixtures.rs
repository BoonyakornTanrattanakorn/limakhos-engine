//! Deterministic JSON fixture generator for cross-checking other implementations of the
//! Thai Draughts (Makhos 8, TCA 2025) rules against `makhos-core`.
//!
//! Enabled by the `fixtures` cargo feature. See `crates/makhos-core/FIXTURES.md` for the schema.
//!
//! Nothing here re-implements rules: every legal move list, FEN string, notation and outcome comes
//! straight from [`Position`], [`GameState`] and [`crate::notation`]. The module only chooses which
//! positions/games to record, using a tiny built-in PRNG (SplitMix64) so output is a pure function
//! of the [`Config`].

use crate::game::{DrawReason, GameOutcome, GameState, WinReason};
use crate::moves::Move;
use crate::notation::{from_fen, to_fen};
use crate::position::{Color, Piece, PieceKind, Position};
use crate::square::{Square, BETWEEN_MASK};
use serde::Serialize;
use std::collections::HashSet;
use std::path::Path;

/// Bump when the JSON schema changes incompatibly.
pub const FORMAT_VERSION: u32 = 1;

/// Default master seed used by the CLI.
pub const DEFAULT_SEED: u64 = 0x4D41_4B48_4F53_0001;

#[derive(Clone, Debug)]
pub struct Config {
    pub seed: u64,
    /// Number of seeded random games to record in `games.json`.
    pub games: usize,
    /// Positions sampled from random games for `moves.json`.
    pub sampled_positions: usize,
    /// Positions drawn from the random-placement generator, per feature bucket scale (1 = default quotas).
    pub scale: usize,
    /// Perft stops deepening for a position once a depth's node count exceeds this budget.
    pub perft_budget: u64,
    /// Maximum perft depth from the start position.
    pub start_perft_depth: u32,
    /// Games longer than this many plies are cut off and marked `truncated`.
    pub max_plies: usize,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            seed: DEFAULT_SEED,
            games: 3000,
            sampled_positions: 600,
            scale: 1,
            perft_budget: 400_000,
            start_perft_depth: 8,
            max_plies: 600,
        }
    }
}

impl Config {
    /// Small configuration used by unit tests.
    pub fn tiny(seed: u64) -> Self {
        Self {
            seed,
            games: 12,
            sampled_positions: 15,
            scale: 0,
            perft_budget: 3_000,
            start_perft_depth: 4,
            max_plies: 300,
        }
    }
}

/// The three generated files, as JSON text.
pub struct Fixtures {
    pub perft: String,
    pub moves: String,
    pub games: String,
}

pub fn generate(cfg: &Config) -> Fixtures {
    let curated = curated_positions();
    let random = random_feature_positions(cfg);
    let sampled = sampled_game_positions(cfg);
    Fixtures {
        perft: gen_perft(cfg, &curated, &random),
        moves: gen_moves(cfg, &curated, &random, &sampled),
        games: gen_games(cfg),
    }
}

pub fn write_to_dir(dir: &Path, fx: &Fixtures) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    std::fs::write(dir.join("perft.json"), &fx.perft)?;
    std::fs::write(dir.join("moves.json"), &fx.moves)?;
    std::fs::write(dir.join("games.json"), &fx.games)?;
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// PRNG
// ---------------------------------------------------------------------------------------------

/// SplitMix64: tiny, well-distributed, trivially portable.
#[derive(Clone, Debug)]
pub struct Rng(u64);

impl Rng {
    pub fn new(seed: u64) -> Self {
        Self(seed)
    }
    pub fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
    /// Uniform integer in `0..n` (`n > 0`), by modulo (bias is irrelevant at these sizes).
    pub fn below(&mut self, n: usize) -> usize {
        (self.next_u64() % n as u64) as usize
    }
    /// True with probability `percent / 100`.
    pub fn chance(&mut self, percent: u64) -> bool {
        self.next_u64() % 100 < percent
    }
    fn shuffle<T>(&mut self, v: &mut [T]) {
        for i in (1..v.len()).rev() {
            let j = self.below(i + 1);
            v.swap(i, j);
        }
    }
}

/// Derive an independent stream per section so changing one section's size never shifts another.
fn sub_rng(seed: u64, salt: u64) -> Rng {
    let mut r = Rng::new(seed ^ salt.wrapping_mul(0xD6E8_FEB8_6659_FD93));
    r.next_u64();
    Rng::new(r.next_u64())
}

// ---------------------------------------------------------------------------------------------
// JSON shapes
// ---------------------------------------------------------------------------------------------

#[derive(Serialize)]
struct Meta {
    format_version: u32,
    generator: String,
    seed: u64,
    file: &'static str,
    note: &'static str,
}

fn meta(cfg: &Config, file: &'static str, note: &'static str) -> Meta {
    Meta {
        format_version: FORMAT_VERSION,
        generator: format!("makhos-core {}", env!("CARGO_PKG_VERSION")),
        seed: cfg.seed,
        file,
        note,
    }
}

#[derive(Serialize, Clone)]
struct OutcomeJson {
    /// PDN result: `1-0`, `0-1`, `1/2-1/2` or `*` (ongoing / truncated).
    result: &'static str,
    /// `win`, `draw` or `ongoing`.
    status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    winner: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<&'static str>,
}

fn color_name(c: Color) -> &'static str {
    match c {
        Color::Light => "light",
        Color::Dark => "dark",
    }
}

fn outcome_json(o: GameOutcome) -> OutcomeJson {
    match o {
        GameOutcome::Ongoing => OutcomeJson {
            result: "*",
            status: "ongoing",
            winner: None,
            reason: None,
        },
        GameOutcome::Win { winner, reason } => OutcomeJson {
            result: o.pdn_result(),
            status: "win",
            winner: Some(color_name(winner)),
            reason: Some(match reason {
                WinReason::NoPieces => "no_pieces",
                WinReason::NoLegalMoves => "no_legal_moves",
                WinReason::Resignation => "resignation",
                WinReason::Timeout => "timeout",
            }),
        },
        GameOutcome::Draw { reason } => OutcomeJson {
            result: o.pdn_result(),
            status: "draw",
            winner: None,
            reason: Some(match reason {
                DrawReason::ThreefoldRepetition => "threefold_repetition",
                DrawReason::SixteenMoveRule => "sixteen_move_rule",
            }),
        },
    }
}

fn write_cases(meta: &Meta, extra: &[(&str, String)], cases: &[String]) -> String {
    let mut out = String::new();
    out.push_str("{\n\"meta\": ");
    out.push_str(&serde_json::to_string(meta).unwrap());
    for (k, v) in extra {
        out.push_str(",\n\"");
        out.push_str(k);
        out.push_str("\": ");
        out.push_str(v);
    }
    out.push_str(",\n\"cases\": [\n");
    out.push_str(&cases.join(",\n"));
    out.push_str("\n]\n}\n");
    out
}

// ---------------------------------------------------------------------------------------------
// Move helpers
// ---------------------------------------------------------------------------------------------

fn sorted_moves(pos: &Position) -> Vec<Move> {
    let mut moves = pos.legal_moves();
    moves.sort_by_key(|m| m.path.iter().map(|s| s.number()).collect::<Vec<_>>());
    moves
}

fn side_str(pos: &Position) -> &'static str {
    color_name(pos.side_to_move)
}

#[derive(Serialize)]
struct MoveJson {
    /// Notation exactly as `GameState` records it: short (`5x30`) unless ambiguous, then long.
    notation: String,
    /// Full step-by-step notation (`5x14x23x30`); equals `notation` for quiet moves.
    long: String,
    /// Official TCA short form (`5x30`); can be ambiguous between several capture routes.
    short: String,
    /// Landing squares including origin and destination.
    path: Vec<u8>,
    /// Captured squares in jump order (empty for quiet moves).
    captures: Vec<u8>,
    promotes: bool,
    /// FEN after the move (includes the `:H` clock when non-zero).
    after: String,
    /// Present only when the move ends the game (as `GameState` would judge it).
    #[serde(skip_serializing_if = "Option::is_none")]
    after_outcome: Option<OutcomeJson>,
}

fn move_json(pos: &Position, legal: &[Move], mv: &Move) -> MoveJson {
    // Judge the resulting position with a fresh `GameState`: from a FEN there is no history, and
    // one move cannot create a threefold repetition, so this equals playing the move in-game. It
    // also works when `pos` is itself already over (e.g. clock at 32), where `play_move` refuses.
    let next = pos.apply_move(mv);
    let outcome = GameState::from_position(next).outcome;
    let after_outcome = if outcome.is_over() {
        Some(outcome_json(outcome))
    } else {
        None
    };
    MoveJson {
        notation: mv.disambiguated_notation(legal),
        long: mv.long_notation(),
        short: mv.short_notation(),
        path: mv.path.iter().map(|s| s.number()).collect(),
        captures: mv.captures.iter().map(|s| s.number()).collect(),
        promotes: mv.promotes,
        after: to_fen(&next),
        after_outcome,
    }
}

/// Feature tags describing what a position exercises. Used to select diverse fixtures and recorded
/// in the output so consumers can see why a position is there.
fn tags(pos: &Position, moves: &[Move]) -> Vec<&'static str> {
    let mut t = Vec::new();
    let side = pos.side_to_move;
    let kings = pos.kings_of(side);
    if moves.is_empty() {
        t.push("no_moves");
    }
    if pos.pieces_of(side) == 0 {
        t.push("no_pieces");
    }
    let caps: Vec<&Move> = moves.iter().filter(|m| m.is_capture()).collect();
    if !caps.is_empty() {
        t.push("capture");
        let king_caps = || caps.iter().filter(|m| kings & m.from.bit() != 0);
        if caps.iter().any(|m| m.captures.len() >= 2) {
            t.push("multi_capture");
        }
        if caps.iter().any(|m| m.captures.len() >= 3) {
            t.push("long_capture");
        }
        if king_caps().next().is_some() {
            t.push("king_capture");
        }
        if king_caps().any(|m| m.captures.len() >= 2) {
            t.push("king_multi_capture");
        }
        if caps.iter().any(|m| m.promotes) {
            t.push("promotion_capture");
        }
        let ambiguous = caps.iter().any(|a| {
            caps.iter()
                .filter(|b| a.from == b.from && a.to == b.to)
                .count()
                > 1
        });
        if ambiguous {
            t.push("ambiguous_short");
        }
        if caps.iter().any(|m| recrosses(m)) {
            t.push("recross_emptied_square");
        }
    } else if moves.iter().any(|m| m.promotes) {
        t.push("promotion");
    }
    // A man one step from promotion (Light on 25..=28, Dark on 5..=8).
    let near = match side {
        Color::Light => pos.light_men & 0x0F00_0000,
        Color::Dark => pos.dark_men & 0x0000_00F0,
    };
    if near != 0 {
        t.push("near_promotion");
    }
    if pos.king_only_plies > 0 {
        t.push("king_clock");
    }
    if pos.king_only_plies >= 30 {
        t.push("draw_clock_edge");
    }
    if pos.light_kings | pos.dark_kings != 0 {
        t.push("has_kings");
    }
    t
}

/// True if some jump of the capture crosses a square that was occupied earlier in the same turn
/// (a piece already captured, or the mover's own origin square) and is therefore empty again.
fn recrosses(mv: &Move) -> bool {
    let mut emptied = mv.from.bit();
    for i in 0..mv.captures.len() {
        let between = BETWEEN_MASK[mv.path[i].index()][mv.path[i + 1].index()];
        if between & emptied != 0 {
            return true;
        }
        emptied |= mv.captures[i].bit();
    }
    false
}

// ---------------------------------------------------------------------------------------------
// Position sources
// ---------------------------------------------------------------------------------------------

struct Named {
    id: String,
    fen: String,
}

fn canon(fen: &str) -> String {
    to_fen(&from_fen(fen).unwrap_or_else(|e| panic!("bad curated FEN {fen}: {e}")))
}

/// Hand-written positions covering the rule edges called out for the migration.
fn curated_positions() -> Vec<Named> {
    let list: &[(&str, &str)] = &[
        ("start", "W:W1,2,3,4,5,6,7,8:B25,26,27,28,29,30,31,32"),
        ("start-dark-to-move", "B:W1,2,3,4,5,6,7,8:B25,26,27,28,29,30,31,32"),
        // Near promotion / promotion
        ("near-promotion-light", "W:W28,10:B9,20"),
        ("near-promotion-dark", "B:W24,13:B5,22"),
        ("promotion-by-quiet-step", "W:W28:B1"),
        ("promotion-by-capture-stops-turn", "W:W23:B27,18"),
        ("promotion-by-capture-dark", "B:W6:B10,14"),
        ("promotion-capture-with-alternative", "W:W23:B27,18,19"),
        // Men: captures, multi-captures, backward captures
        ("man-single-capture", "W:W1:B6"),
        ("man-double-capture", "W:W1:B6,15"),
        ("man-no-backward-capture", "W:W15:B10"),
        ("man-fork-two-routes", "W:W11:B15,16,23,24"),
        ("man-zigzag-triple", "W:W1:B6,15,23,22,18"),
        // Kings
        ("lone-king-open-board", "W:WK15:B32"),
        ("king-capture-halt", "W:WK1:B15"),
        ("king-multi-capture", "W:WK1:B6,19,23"),
        ("king-two-targets-same-ray", "W:WK4:B11,18"),
        ("king-long-capture", "W:WK3:B7,15,14,23"),
        ("king-vs-men-both-capture", "W:WK10,K20:B14,15,24,21"),
        ("dark-king-multi-capture", "B:W6,10,22,23:BK25"),
        ("mixed-men-and-kings", "W:WK2,7,18:BK26,13,21,27"),
        // Draw-rule edges (the :H clock counts plies since the last capture or man move)
        ("clock-0-kings", "W:WK1,K2:BK31,K32"),
        ("clock-29", "W:WK1,K2:BK31,K32:H29"),
        ("clock-30", "W:WK1,K2:BK31,K32:H30"),
        ("clock-31-light", "W:WK1:BK32:H31"),
        ("clock-31-dark", "B:WK1:BK32:H31"),
        ("clock-32-already-drawn", "W:WK1:BK32:H32"),
        ("clock-31-man-move-resets", "W:WK1,10:BK32:H31"),
        ("clock-31-capture-resets", "W:WK1:B6,K32:H31"),
        ("clock-30-king-capture-resets", "W:WK1:B10,K32:H30"),
        // Terminal positions
        ("no-moves-blocked", "W:W1:B5,6,10"),
        ("no-pieces-light-to-move", "W:W:B5"),
        ("no-pieces-dark-to-move", "B:W5:B"),
        ("one-king-each-far", "W:WK1:BK32"),
        ("three-kings-vs-one", "W:WK1,K2,K3:BK30"),
    ];
    list.iter()
        .map(|(id, fen)| Named {
            id: (*id).to_string(),
            fen: canon(fen),
        })
        .collect()
}

fn random_position(rng: &mut Rng) -> Position {
    let mut squares: Vec<u8> = (1..=32).collect();
    rng.shuffle(&mut squares);
    let nl = 1 + rng.below(8);
    let nd = 1 + rng.below(8);
    let king_pct = [0u64, 20, 40, 70][rng.below(4)];
    let side = if rng.chance(50) { Color::Light } else { Color::Dark };
    let mut pos = Position::empty(side);
    for (i, &n) in squares.iter().take(nl + nd).enumerate() {
        let color = if i < nl { Color::Light } else { Color::Dark };
        let forced_king = match color {
            Color::Light => n >= 29,
            Color::Dark => n <= 4,
        };
        let kind = if forced_king || rng.chance(king_pct) {
            PieceKind::King
        } else {
            PieceKind::Man
        };
        pos.set_piece(Square::new_unchecked(n), Some(Piece { color, kind }));
    }
    let clock = if rng.chance(75) { 0 } else { rng.below(33) as u16 };
    to_clocked(pos, clock)
}

/// 1-3 kings per side, random clock below the 16-move limit.
fn random_kings_position(rng: &mut Rng) -> Position {
    let mut squares: Vec<u8> = (1..=32).collect();
    rng.shuffle(&mut squares);
    let nl = 1 + rng.below(3);
    let nd = 1 + rng.below(3);
    let side = if rng.chance(50) { Color::Light } else { Color::Dark };
    let mut pos = Position::empty(side);
    for (i, &n) in squares.iter().take(nl + nd).enumerate() {
        let color = if i < nl { Color::Light } else { Color::Dark };
        pos.set_piece(Square::new_unchecked(n), Some(Piece { color, kind: PieceKind::King }));
    }
    let clock = if rng.chance(60) { 0 } else { rng.below(28) as u16 };
    // Opening captures are fine; positions that start over are not useful.
    let pos = to_clocked(pos, clock);
    if GameState::from_position(pos).outcome.is_over() {
        return random_kings_position(rng);
    }
    pos
}

fn to_clocked(mut pos: Position, clock: u16) -> Position {
    pos.king_only_plies = clock;
    pos
}

/// Quota per primary tag, in priority order (a position is bucketed under its first matching tag).
const BUCKETS: &[(&str, usize)] = &[
    ("recross_emptied_square", 40),
    ("promotion_capture", 60),
    ("ambiguous_short", 60),
    ("king_multi_capture", 120),
    ("long_capture", 60),
    ("multi_capture", 100),
    ("king_capture", 80),
    ("promotion", 40),
    ("near_promotion", 50),
    ("draw_clock_edge", 30),
    ("no_moves", 15),
    ("has_kings", 60),
    ("", 60),
];

fn random_feature_positions(cfg: &Config) -> Vec<Named> {
    let mut rng = sub_rng(cfg.seed, 1);
    let mut counts = vec![0usize; BUCKETS.len()];
    let quota = |q: usize| q * cfg.scale;
    let total: usize = BUCKETS.iter().map(|(_, q)| quota(*q)).sum();
    let mut seen: HashSet<String> = HashSet::new();
    let mut out = Vec::new();
    let mut attempts = 0usize;
    while out.len() < total && attempts < 2_000_000 {
        attempts += 1;
        let pos = random_position(&mut rng);
        let moves = pos.legal_moves();
        let tg = tags(&pos, &moves);
        let Some(b) = BUCKETS
            .iter()
            .position(|(t, _)| t.is_empty() || tg.contains(t))
        else {
            continue;
        };
        if counts[b] >= quota(BUCKETS[b].1) {
            continue;
        }
        let fen = to_fen(&pos);
        if !seen.insert(fen.clone()) {
            continue;
        }
        counts[b] += 1;
        out.push(Named {
            id: format!("rand-{}-{:03}", if BUCKETS[b].0.is_empty() { "plain" } else { BUCKETS[b].0 }, counts[b]),
            fen,
        });
    }
    out
}

fn sampled_game_positions(cfg: &Config) -> Vec<Named> {
    let mut rng = sub_rng(cfg.seed, 2);
    let mut seen: HashSet<String> = HashSet::new();
    let mut out: Vec<Named> = Vec::new();
    let mut game_no = 0usize;
    while out.len() < cfg.sampled_positions && game_no < 100_000 {
        let policy = Policy::for_index(game_no);
        game_no += 1;
        let mut game = GameState::new();
        let mut ply = 0usize;
        while !game.outcome.is_over() && ply < cfg.max_plies {
            let legal = game.legal_moves();
            // Sample roughly every 9th ply, skipping the (already curated) start position.
            if ply > 0 && rng.chance(11) {
                let fen = to_fen(&game.position);
                if seen.insert(fen.clone()) && out.len() < cfg.sampled_positions {
                    out.push(Named {
                        id: format!("game-{:04}-ply-{}", game_no - 1, ply),
                        fen,
                    });
                }
            }
            let mv = policy.pick(&legal, &game.position, &mut rng);
            game.play_move(&mv).unwrap();
            ply += 1;
        }
    }
    out
}

// ---------------------------------------------------------------------------------------------
// perft.json
// ---------------------------------------------------------------------------------------------

#[derive(Serialize)]
struct PerftCase {
    id: String,
    fen: String,
    side: &'static str,
    tags: Vec<&'static str>,
    /// `nodes[i]` is the leaf count at depth `i + 1`.
    nodes: Vec<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    divide: Option<Vec<(String, u64)>>,
}

fn perft_series(pos: &Position, max_depth: u32, budget: u64) -> Vec<u64> {
    let mut v = Vec::new();
    for d in 1..=max_depth {
        let n = pos.perft(d);
        v.push(n);
        if n == 0 || n > budget {
            break;
        }
    }
    v
}

fn gen_perft(cfg: &Config, curated: &[Named], random: &[Named]) -> String {
    let mut cases: Vec<String> = Vec::new();
    let mut push = |id: &str, fen: &str, max_depth: u32, divide_depth: Option<u32>, budget: u64| {
        let pos = from_fen(fen).unwrap();
        let moves = pos.legal_moves();
        let divide = divide_depth.map(|d| {
            sorted_moves(&pos)
                .iter()
                .map(|m| {
                    (
                        m.disambiguated_notation(&moves),
                        pos.apply_move(m).perft(d - 1),
                    )
                })
                .collect()
        });
        let case = PerftCase {
            id: id.to_string(),
            fen: to_fen(&pos),
            side: side_str(&pos),
            tags: tags(&pos, &moves),
            nodes: perft_series(&pos, max_depth, budget),
            divide,
        };
        cases.push(serde_json::to_string(&case).unwrap());
    };

    // Start position: deep, with a per-move divide at depth 4.
    let start = &curated[0];
    push(&start.id, &start.fen, cfg.start_perft_depth, Some(4.min(cfg.start_perft_depth)), u64::MAX);
    for n in &curated[1..] {
        push(&n.id, &n.fen, 8, None, cfg.perft_budget);
    }
    // A representative slice of the random feature positions: every 4th.
    for n in random.iter().step_by(4) {
        push(&n.id, &n.fen, 6, None, cfg.perft_budget);
    }

    write_cases(
        &meta(
            cfg,
            "perft.json",
            "Pure move-generation node counts. Perft ignores game-end rules (no threefold, no 16-move \
             draw, no early stop on a terminal position other than having no legal moves).",
        ),
        &[],
        &cases,
    )
}

// ---------------------------------------------------------------------------------------------
// moves.json
// ---------------------------------------------------------------------------------------------

#[derive(Serialize)]
struct MovesCase {
    id: String,
    fen: String,
    side: &'static str,
    tags: Vec<&'static str>,
    /// Outcome of a fresh `GameState` created from this FEN (no history, so no repetition).
    initial_outcome: OutcomeJson,
    /// Raw move generation, sorted ascending by `path`. Empty if the side to move has no legal move.
    /// Listed even when `initial_outcome` is already over (e.g. `:H32`), where `GameState` itself
    /// would refuse to play.
    moves: Vec<MoveJson>,
}

fn gen_moves(cfg: &Config, curated: &[Named], random: &[Named], sampled: &[Named]) -> String {
    let mut seen: HashSet<String> = HashSet::new();
    let mut cases = Vec::new();
    for n in curated.iter().chain(random).chain(sampled) {
        if !seen.insert(n.fen.clone()) {
            continue;
        }
        let pos = from_fen(&n.fen).unwrap();
        let legal = sorted_moves(&pos);
        let case = MovesCase {
            id: n.id.clone(),
            fen: n.fen.clone(),
            side: side_str(&pos),
            tags: tags(&pos, &legal),
            initial_outcome: outcome_json(GameState::from_position(pos).outcome),
            moves: legal.iter().map(|m| move_json(&pos, &legal, m)).collect(),
        };
        cases.push(serde_json::to_string(&case).unwrap());
    }
    write_cases(
        &meta(
            cfg,
            "moves.json",
            "Full legal move list per FEN (mandatory capture applied, all capture routes of any length). \
             Moves are sorted by `path`, not in generation order: compare as sets.",
        ),
        &[],
        &cases,
    )
}

// ---------------------------------------------------------------------------------------------
// games.json
// ---------------------------------------------------------------------------------------------

#[derive(Clone, Copy, Debug)]
enum Policy {
    Uniform,
    PromotionBias,
    KingBias,
    CaptureBias,
    /// Prefers moves that return to an already-visited position (drives threefold repetition).
    RepeatBias,
}

impl Policy {
    fn for_index(i: usize) -> Self {
        match i % 8 {
            0..=3 => Policy::Uniform,
            4 | 5 => Policy::KingBias,
            6 => Policy::PromotionBias,
            _ => Policy::CaptureBias,
        }
    }
    fn name(self) -> &'static str {
        match self {
            Policy::Uniform => "uniform",
            Policy::PromotionBias => "promotion_bias",
            Policy::KingBias => "king_bias",
            Policy::CaptureBias => "capture_bias",
            Policy::RepeatBias => "repeat_bias",
        }
    }
    fn pick(self, legal: &[Move], pos: &Position, rng: &mut Rng) -> Move {
        let kings = pos.kings_of(pos.side_to_move);
        let preferred: Vec<&Move> = match self {
            Policy::Uniform => Vec::new(),
            Policy::PromotionBias => legal.iter().filter(|m| m.promotes).collect(),
            Policy::KingBias => legal.iter().filter(|m| kings & m.from.bit() != 0).collect(),
            Policy::CaptureBias => legal.iter().filter(|m| m.is_capture()).collect(),
            // Needs game history; handled in `play_random`.
            Policy::RepeatBias => Vec::new(),
        };
        if !preferred.is_empty() && rng.chance(85) {
            return preferred[rng.below(preferred.len())].clone();
        }
        legal[rng.below(legal.len())].clone()
    }
}

#[derive(Serialize)]
struct GameCase {
    id: usize,
    kind: &'static str,
    policy: &'static str,
    /// Starting FEN (the standard start position unless this game began elsewhere).
    start: String,
    /// Notation exactly as `GameState` records it (short, or long when ambiguous), alternating sides
    /// starting with `start`'s side to move.
    moves: Vec<String>,
    plies: usize,
    outcome: OutcomeJson,
    final_fen: String,
    /// Number of times the final position (same pieces + side to move) occurred in this game.
    final_repetitions: usize,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    truncated: bool,
}

fn record_game(id: usize, kind: &'static str, policy: &'static str, game: &GameState, truncated: bool) -> GameCase {
    GameCase {
        id,
        kind,
        policy,
        start: to_fen(&game.initial_position),
        moves: game.notations.clone(),
        plies: game.notations.len(),
        outcome: outcome_json(game.outcome),
        final_fen: to_fen(&game.position),
        final_repetitions: game.repetition_count(),
        truncated,
    }
}

fn play_random(
    start: Position,
    policy: Policy,
    rng: &mut Rng,
    max_plies: usize,
) -> (GameState, bool) {
    let mut game = GameState::from_position(start);
    while !game.outcome.is_over() {
        if game.notations.len() >= max_plies {
            return (game, true);
        }
        let legal = game.legal_moves();
        let mv = match policy {
            Policy::RepeatBias => {
                let repeats: Vec<&Move> = legal
                    .iter()
                    .filter(|m| game.position_hashes.contains(&game.position.apply_move(m).hash))
                    .collect();
                if !repeats.is_empty() && rng.chance(90) {
                    repeats[rng.below(repeats.len())].clone()
                } else {
                    legal[rng.below(legal.len())].clone()
                }
            }
            _ => policy.pick(&legal, &game.position, rng),
        };
        game.play_move(&mv).unwrap();
    }
    (game, false)
}

/// Hand-written games that pin down specific game-end rules.
fn scripted_games() -> Vec<(&'static str, Vec<&'static str>)> {
    vec![
        // Threefold repetition: both kings shuffle back and forth (third occurrence at ply 8).
        (
            "W:WK1:BK32",
            vec!["1-6", "32-27", "6-1", "27-32", "1-6", "32-27", "6-1", "27-32"],
        ),
        // 16-move rule reached by king moves from a clock of 28.
        ("W:WK1:BK32:H28", vec!["1-6", "32-27", "6-10", "27-23"]),
        // Clock of 31 then a king move: draw. A man move would have reset it.
        ("W:WK1,10:BK32:H31", vec!["10-14"]),
        ("W:WK1:BK32:H31", vec!["1-6"]),
        // Capture ends the game: no pieces left.
        ("W:W1:B6", vec!["1x10"]),
        // Promotion by capture then immediate loss for lack of moves/pieces.
        ("W:W23:B27", vec!["23x32"]),
        // Quiet move that leaves the opponent's only man blocked (no legal moves).
        ("W:W1,20:B5", vec!["20-24"]),
    ]
}

fn gen_games(cfg: &Config) -> String {
    let mut rng = sub_rng(cfg.seed, 3);
    let mut cases: Vec<GameCase> = Vec::new();
    let mut start_pool_rng = sub_rng(cfg.seed, 4);

    for i in 0..cfg.games {
        // Every 10th game (offset 2) is a kings-only endgame steered toward repetition; every 5th
        // game (offset 4) starts from a random middlegame/endgame position; the rest start normally.
        let kings_only = i % 10 == 2;
        let policy = if kings_only { Policy::RepeatBias } else { Policy::for_index(i) };
        let start = if kings_only {
            random_kings_position(&mut start_pool_rng)
        } else if i % 5 == 4 {
            loop {
                let p = random_position(&mut start_pool_rng);
                if !GameState::from_position(p).outcome.is_over() {
                    break p;
                }
            }
        } else {
            Position::start()
        };
        let kind = if start == Position::start() { "random_from_start" } else { "random_from_position" };
        let kind = if kings_only { "random_kings_endgame" } else { kind };
        let (game, truncated) = play_random(start, policy, &mut rng, cfg.max_plies);
        cases.push(record_game(i, kind, policy.name(), &game, truncated));
    }

    for (fen, line) in scripted_games() {
        let mut game = GameState::from_position(from_fen(fen).unwrap());
        for tok in line {
            game.play_notation(tok)
                .unwrap_or_else(|e| panic!("scripted game {fen}: {tok}: {e}"));
        }
        let id = cases.len();
        cases.push(record_game(id, "scripted", "scripted", &game, false));
    }

    // Summary of outcomes so consumers can sanity-check coverage.
    let mut stats: std::collections::BTreeMap<String, usize> = std::collections::BTreeMap::new();
    for c in &cases {
        let key = match (&c.outcome.winner, c.outcome.reason) {
            (Some(w), Some(r)) => format!("win:{w}:{r}"),
            (None, Some(r)) => format!("draw:{r}"),
            _ => "ongoing".to_string(),
        };
        *stats.entry(key).or_insert(0) += 1;
    }
    let stats_json = serde_json::to_string(&stats).unwrap();

    let lines: Vec<String> = cases.iter().map(|c| serde_json::to_string(c).unwrap()).collect();
    write_cases(
        &meta(
            cfg,
            "games.json",
            "Seeded random games replayed through GameState. `moves` are the exact notation strings \
             GameState records; replay each against the legal moves of the running position.",
        ),
        &[("outcome_counts", stats_json)],
        &lines,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generator_is_deterministic_for_a_small_seed() {
        let cfg = Config::tiny(42);
        let a = generate(&cfg);
        let b = generate(&cfg);
        assert_eq!(a.perft, b.perft);
        assert_eq!(a.moves, b.moves);
        assert_eq!(a.games, b.games);
        // A different seed must change the seeded sections.
        let c = generate(&Config::tiny(43));
        assert_ne!(a.games, c.games);
    }

    #[test]
    fn output_is_valid_json_with_expected_shape() {
        let fx = generate(&Config::tiny(7));
        for (text, key) in [(&fx.perft, "cases"), (&fx.moves, "cases"), (&fx.games, "cases")] {
            let v: serde_json::Value = serde_json::from_str(text).expect("valid JSON");
            assert_eq!(v["meta"]["format_version"], FORMAT_VERSION);
            assert!(v[key].as_array().is_some_and(|a| !a.is_empty()));
        }
        let perft: serde_json::Value = serde_json::from_str(&fx.perft).unwrap();
        let start = &perft["cases"][0];
        assert_eq!(start["id"], "start");
        assert_eq!(start["nodes"][0], 7);
        assert_eq!(start["nodes"][1], 49);
    }

    #[test]
    fn scripted_games_hit_the_intended_rules() {
        let fx = generate(&Config::tiny(1));
        let v: serde_json::Value = serde_json::from_str(&fx.games).unwrap();
        let reasons: Vec<String> = v["cases"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|c| c["kind"] == "scripted")
            .map(|c| c["outcome"]["reason"].as_str().unwrap_or("").to_string())
            .collect();
        assert!(reasons.contains(&"threefold_repetition".to_string()));
        assert!(reasons.contains(&"sixteen_move_rule".to_string()));
        assert!(reasons.contains(&"no_pieces".to_string()));
        assert!(reasons.contains(&"no_legal_moves".to_string()));
    }

    #[test]
    fn curated_positions_cover_the_requested_edge_cases() {
        let moves = |fen: &str| sorted_moves(&from_fen(fen).unwrap());
        // Promotion during a capture ends the turn even if the new king could keep jumping.
        let m = moves("W:W23:B27,18");
        assert_eq!(m.len(), 1);
        assert_eq!(m[0].long_notation(), "23x32");
        assert!(m[0].promotes);
        // Clock edge: FEN at 32 plies is already drawn.
        let g = GameState::from_position(from_fen("W:WK1:BK32:H32").unwrap());
        assert_eq!(g.outcome, GameOutcome::Draw { reason: DrawReason::SixteenMoveRule });
    }
}
