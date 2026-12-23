//! Offline puzzle miner for Makhos 8.
//!
//! There is no corpus of human games, so puzzles are mined from engine self-play. Games are played
//! at a shallow search depth with randomised move choice, which produces natural blunders. Every
//! position is screened with the same shallow search; promising ones are re-checked with a deep
//! search and a solution line is extracted:
//!
//! * the position **before** the blunder (`fen`) was roughly balanced,
//! * the blunder (`setup`) loses a lot according to the deep search,
//! * the opponent of the blunderer then has a *unique* best move at every step of the line
//!   (alternatives are clearly worse), and the line ends with a forced win or a stable material gain.
//!
//! Moves are stored in long notation (`10-15`, `6x15x22x31`), which the web app can apply directly.

use makhos_core::{
    from_fen, resolve_move_notation, to_fen, Color, GameState, Move, PieceKind, Position,
};
use makhos_engine::{
    material_balance, pv_material_profile, Engine, SearchConfig, SearchProgress, TablebaseProbe,
    KING_VALUE, MAN_VALUE, MATE_THRESHOLD,
};
use makhos_tb::LazyTablebase;
use serde::{Deserialize, Serialize};

/// Scores above this are treated as equally "decisive" when judging move uniqueness.
pub const GAP_CAP: i32 = 500;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Puzzle {
    pub id: String,
    /// Position before the opponent's blunder (like lichess: the setup move is played for you).
    pub fen: String,
    /// The blunder, long notation.
    pub setup: String,
    /// Alternating `[player, opponent, player, ...]` in long notation.
    pub solution: Vec<String>,
    pub rating: i32,
    pub themes: Vec<String>,
}

#[derive(Clone, Debug)]
pub struct Params {
    /// Shallow search used to play the games and screen positions.
    pub play_depth: u8,
    pub play_nodes: u64,
    /// Deep search used to confirm candidates and extract lines.
    pub deep_depth: u8,
    pub deep_nodes: u64,
    /// Max |score| (mover's view) of the position before the blunder.
    pub balance_max: i32,
    /// Minimum score drop of the blunder versus the best move, deep search.
    pub swing_min: i32,
    /// Minimum score of the winning move at the first / later player steps.
    pub win_min_first: i32,
    pub win_min_later: i32,
    /// Required gap between best and second best move (scores capped at [`GAP_CAP`]).
    pub margin: i32,
    pub max_player_moves: usize,
    /// Net material (centipawns) the player must be up, relative to the puzzle start, to stop.
    pub min_gain: i32,
    pub max_plies: usize,
    pub max_per_game: usize,
}

impl Default for Params {
    fn default() -> Self {
        Self {
            play_depth: 6,
            play_nodes: 40_000,
            deep_depth: 10,
            deep_nodes: 400_000,
            balance_max: 150,
            swing_min: 250,
            win_min_first: 250,
            win_min_later: 200,
            margin: 150,
            max_player_moves: 5,
            min_gain: 100,
            max_plies: 150,
            max_per_game: 3,
        }
    }
}

/// splitmix64 PRNG (no external dependencies).
#[derive(Clone, Debug)]
pub struct Rng(pub u64);

impl Rng {
    pub fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    pub fn below(&mut self, n: usize) -> usize {
        (self.next_u64() % n.max(1) as u64) as usize
    }

    pub fn unit(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 / (1u64 << 53) as f64
    }
}

#[derive(Clone, Debug)]
pub struct Scored {
    pub mv: Move,
    /// Centipawns from the mover's perspective.
    pub score: i32,
    pub mate_in: Option<i16>,
    pub pv: Vec<Move>,
}

/// Engine plus lazily generated tablebase, one per worker thread.
pub struct Analyzer {
    pub engine: Engine,
    tb: LazyTablebase,
}

impl Default for Analyzer {
    fn default() -> Self {
        Self::new()
    }
}

impl Analyzer {
    pub fn new() -> Self {
        Self {
            engine: Engine::new(),
            tb: LazyTablebase::embedded(),
        }
    }

    /// Score the legal moves (best first). `cap` limits the number of principal variations.
    pub fn score_all(&mut self, pos: &Position, depth: u8, nodes: u64, cap: usize) -> Vec<Scored> {
        let legal = pos.legal_moves();
        if legal.is_empty() {
            return Vec::new();
        }
        let cfg = SearchConfig {
            max_depth: depth,
            max_nodes: Some(nodes),
            max_time_ms: None,
            multipv: legal.len().min(cap).max(1),
            history_hashes: Vec::new(),
            root_moves: None,
            resume: false,
        };
        let res = self
            .engine
            .analyze_with_tb(pos, &cfg, Some(&self.tb as &dyn TablebaseProbe));
        res.lines
            .into_iter()
            .map(|l| Scored {
                mv: l.best_move,
                score: l.score_cp,
                mate_in: l.mate_in,
                pv: l.pv,
            })
            .collect()
    }

    /// Smallest search depth from which the engine's best move is `target` at every deeper depth.
    pub fn depth_to_find(&mut self, pos: &Position, target: &Move, max_depth: u8, nodes: u64) -> u8 {
        let legal = pos.legal_moves();
        let cfg = SearchConfig {
            max_depth,
            max_nodes: Some(nodes),
            max_time_ms: None,
            multipv: 1,
            history_hashes: Vec::new(),
            root_moves: None,
            resume: false,
        };
        let mut hits: Vec<(u8, bool)> = Vec::new();
        let mut cb = |p: SearchProgress<'_>| {
            if let Some(lines) = p.lines {
                if let Some(first) = lines.first() {
                    hits.push((p.depth, &first.best_move == target));
                }
            }
        };
        self.engine.analyze_with_progress(
            pos,
            &cfg,
            Some(&self.tb as &dyn TablebaseProbe),
            None,
            Some(&mut cb),
        );
        let _ = legal;
        let mut found = max_depth.saturating_add(1);
        for (d, hit) in hits.iter().rev() {
            if *hit {
                found = *d;
            } else {
                break;
            }
        }
        found
    }
}

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum Terminal {
    /// The opponent has no pieces left.
    Wipeout,
    /// The opponent has pieces but no legal move (stalemate is a win in Makhos).
    Blockade,
}

/// Terminal state for the side to move: `Some` means the side to move has lost.
pub fn mover_lost(pos: &Position) -> Option<Terminal> {
    if pos.pieces_of(pos.side_to_move) == 0 {
        Some(Terminal::Wipeout)
    } else if pos.legal_moves().is_empty() {
        Some(Terminal::Blockade)
    } else {
        None
    }
}

#[inline]
pub fn capped(score: i32) -> i32 {
    score.min(GAP_CAP)
}

/// True when `best` is a clearly winning score and beats `second` by at least `margin`.
pub fn is_unique_best(best: i32, second: i32, min_best: i32, margin: i32) -> bool {
    best >= min_best && capped(best) - capped(second) >= margin
}

#[derive(Clone, Debug)]
pub struct Line {
    /// Alternating player/opponent moves, starting with the player.
    pub moves: Vec<Move>,
    pub terminal: Option<Terminal>,
    /// Number of legal moves at the first position.
    pub legal_count: usize,
}

fn cashed_in(pos: &Position, a: &[Scored], mover: Color, base_mat: i32, params: &Params) -> bool {
    let gain = material_balance(pos, mover) - base_mat;
    gain >= params.min_gain
        && !pos.has_capture()
        && a[0].score >= params.win_min_later
        && pv_material_profile(pos, &a[0].pv, 4).trough >= 0
}

/// Extract the unique winning line starting at `p` (the position after the blunder).
pub fn build_line(an: &mut Analyzer, p: &Position, params: &Params) -> Option<Line> {
    let player = p.side_to_move;
    let base_mat = material_balance(p, player);
    let mut pos = *p;
    let mut moves: Vec<Move> = Vec::new();
    let mut legal_count = 0usize;

    for step in 0..params.max_player_moves {
        if mover_lost(&pos).is_some() {
            return None;
        }
        let a = an.score_all(&pos, params.deep_depth, params.deep_nodes, usize::MAX);
        if a.is_empty() {
            return None;
        }
        if step == 0 {
            legal_count = a.len();
            if a.len() < 2 {
                return None; // forced / only legal move: trivial
            }
        } else if cashed_in(&pos, &a, player, base_mat, params) {
            return Some(Line {
                moves,
                terminal: None,
                legal_count,
            });
        }
        if a.len() >= 2 {
            let min_best = if step == 0 {
                params.win_min_first
            } else {
                params.win_min_later
            };
            if !is_unique_best(a[0].score, a[1].score, min_best, params.margin) {
                return None;
            }
        } else if a[0].score < params.win_min_later {
            return None;
        }

        let mv = a[0].mv.clone();
        pos = pos.apply_move(&mv);
        moves.push(mv);

        if let Some(t) = mover_lost(&pos) {
            return Some(Line {
                moves,
                terminal: Some(t),
                legal_count,
            });
        }
        if pos.is_sixteen_move_draw() {
            return None;
        }

        let b = an.score_all(&pos, params.deep_depth, params.deep_nodes, usize::MAX);
        let reply = b.first()?.mv.clone();
        pos = pos.apply_move(&reply);
        moves.push(reply);
        if pos.is_sixteen_move_draw() {
            return None;
        }
    }

    // Out of steps: accept only if the final position is already cashed in.
    if mover_lost(&pos).is_some() {
        return None;
    }
    let a = an.score_all(&pos, params.deep_depth, params.deep_nodes, usize::MAX);
    if !a.is_empty() && cashed_in(&pos, &a, player, base_mat, params) {
        return Some(Line {
            moves,
            terminal: None,
            legal_count,
        });
    }
    None
}

/// Themes for a puzzle, derived from the actual solution line.
pub fn classify_themes(p: &Position, line: &Line) -> Vec<String> {
    let player = p.side_to_move;
    let mut themes: Vec<&str> = Vec::new();
    let player_moves = line.moves.len().div_ceil(2);

    let total = p.piece_count();
    if total <= 6 {
        themes.push("endgame");
    } else if p.fullmove_number <= 7 {
        themes.push("opening");
    } else {
        themes.push("middlegame");
    }

    let base = material_balance(p, player);
    let mut pos = *p;
    let mut min_after_reply = i32::MAX;
    let (mut multi, mut promo, mut king, mut sac) = (false, false, false, false);
    for (i, mv) in line.moves.iter().enumerate() {
        let is_player = i % 2 == 0;
        if is_player {
            if mv.captures.len() >= 2 {
                multi = true;
            }
            if mv.promotes {
                promo = true;
            }
            if let Some(piece) = pos.piece_at(mv.from) {
                if piece.kind == PieceKind::King {
                    king = true;
                }
            }
        }
        pos = pos.apply_move(mv);
        if !is_player {
            min_after_reply = min_after_reply.min(material_balance(&pos, player) - base);
        }
    }
    if min_after_reply != i32::MAX && min_after_reply <= -MAN_VALUE {
        sac = true;
    }
    let gain = material_balance(&pos, player) - base;

    if multi {
        themes.push("multiCapture");
    }
    if sac {
        themes.push("sacrifice");
    }
    if promo {
        themes.push("promotion");
    }
    if king {
        themes.push("kingTactic");
    }
    if !line.moves[0].is_capture() && !sac {
        themes.push("quietMove");
    }
    match line.terminal {
        Some(Terminal::Wipeout) => themes.push("wipeout"),
        Some(Terminal::Blockade) => themes.push("blockade"),
        None => {}
    }
    themes.push(match player_moves {
        1 => "oneMove",
        2 => "short",
        3 => "long",
        _ => "veryLong",
    });
    if gain >= 3 * MAN_VALUE || line.terminal.is_some() {
        themes.push("crushing");
    } else {
        themes.push("advantage");
    }
    themes.into_iter().map(str::to_string).collect()
}

/// Raw difficulty estimate (before the generator rescales the whole set).
pub fn raw_rating(find_depth: u8, line: &Line, themes: &[String]) -> i32 {
    let has = |t: &str| themes.iter().any(|x| x == t);
    let player_moves = line.moves.len().div_ceil(2) as i32;
    let mut r = 800;
    r += 60 * find_depth.min(11) as i32;
    r += 90 * (player_moves - 1).clamp(0, 4);
    if has("sacrifice") {
        r += 160;
    }
    if has("quietMove") {
        r += 80;
    }
    if has("promotion") {
        r += 30;
    }
    r += 12 * (line.legal_count as i32 - 1).clamp(0, 10);
    r
}

/// Try to turn `q --setup--> p` into a puzzle using deep analysis.
pub fn mine_candidate(
    an: &mut Analyzer,
    q: &Position,
    setup: &Move,
    params: &Params,
) -> Option<(Puzzle, Line)> {
    let p = q.apply_move(setup);
    let aq = an.score_all(q, params.deep_depth, params.deep_nodes, usize::MAX);
    if aq.len() < 2 {
        return None; // the "blunder" was forced
    }
    let best = aq[0].score;
    if best.abs() > params.balance_max {
        return None;
    }
    let played = aq.iter().find(|s| &s.mv == setup)?;
    if best - played.score < params.swing_min {
        return None;
    }
    let line = build_line(an, &p, params)?;
    let themes = classify_themes(&p, &line);
    let first = line.moves.first()?.clone();
    let find_depth = an.depth_to_find(&p, &first, 10, params.deep_nodes);
    let rating = raw_rating(find_depth, &line, &themes);
    let puzzle = Puzzle {
        id: String::new(),
        fen: to_fen(q),
        setup: setup.long_notation(),
        solution: line.moves.iter().map(|m| m.long_notation()).collect(),
        rating,
        themes,
    };
    Some((puzzle, line))
}

#[derive(Default, Clone, Debug)]
pub struct Stats {
    pub games: u64,
    pub plies: u64,
    pub screened: u64,
    pub puzzles: u64,
}

struct Prev {
    pos: Position,
    mv: Move,
    best: i32,
    legal: usize,
}

/// Play one randomised self-play game and return all puzzles found in it.
pub fn mine_game(an: &mut Analyzer, rng: &mut Rng, params: &Params, stats: &mut Stats) -> Vec<Puzzle> {
    an.engine.clear_tt();
    let mut found: Vec<Puzzle> = Vec::new();
    let mut game = GameState::new();
    let random_plies = 2 + rng.below(7);
    let temperature = 30.0 + rng.unit() * 90.0;
    let mut prev: Option<Prev> = None;

    stats.games += 1;
    for ply in 0..params.max_plies {
        if game.outcome.is_over() {
            break;
        }
        stats.plies += 1;
        let pos = game.position;
        let legal = pos.legal_moves();
        if ply < random_plies {
            let mv = legal[rng.below(legal.len())].clone();
            let _ = game.play_move(&mv);
            prev = None;
            continue;
        }

        let scored = an.score_all(&pos, params.play_depth, params.play_nodes, 4);
        if scored.is_empty() {
            break;
        }

        if let Some(pv) = &prev {
            if scored.len() >= 2
                && pv.legal >= 2
                && pv.best.abs() <= params.balance_max + 100
                && scored[0].score >= 150
                && capped(scored[0].score) - capped(scored[1].score) >= 80
                && pv.best + scored[0].score >= 200
                && found.len() < params.max_per_game
            {
                stats.screened += 1;
                if let Some((puzzle, _)) = mine_candidate(an, &pv.pos, &pv.mv, params) {
                    stats.puzzles += 1;
                    found.push(puzzle);
                }
            }
        }

        // Decided game: stop early, it will not produce balanced "before" positions.
        if scored[0].score.abs() >= 700 && ply >= 8 {
            break;
        }

        let idx = choose_softmax(&scored, temperature, rng);
        let mv = scored[idx].mv.clone();
        prev = Some(Prev {
            pos,
            mv: mv.clone(),
            best: scored[0].score,
            legal: legal.len(),
        });
        if game.play_move(&mv).is_err() {
            break;
        }
    }
    found
}

fn choose_softmax(scored: &[Scored], temperature: f64, rng: &mut Rng) -> usize {
    if scored.len() == 1 {
        return 0;
    }
    // Occasional uniformly random pick among the candidates produces real blunders.
    if rng.unit() < 0.07 {
        return rng.below(scored.len());
    }
    let best = scored[0].score.min(1000) as f64;
    let weights: Vec<f64> = scored
        .iter()
        .map(|s| (-(best - s.score.clamp(-1000, 1000) as f64) / temperature).exp())
        .collect();
    let total: f64 = weights.iter().sum();
    let mut x = rng.unit() * total;
    for (i, w) in weights.iter().enumerate() {
        x -= w;
        if x <= 0.0 {
            return i;
        }
    }
    0
}

/// Replay a stored puzzle with the rules engine: every move must be legal and alternate sides.
/// Returns the position after the setup move and the final position.
pub fn validate_puzzle(p: &Puzzle) -> Result<(Position, Position), String> {
    let q = from_fen(&p.fen)?;
    if to_fen(&q) != p.fen {
        return Err(format!("fen does not round-trip: {}", p.fen));
    }
    if p.solution.is_empty() {
        return Err("empty solution".into());
    }
    let setup = resolve_move_notation(&p.setup, &q.legal_moves())?;
    let after_setup = q.apply_move(&setup);
    let player = after_setup.side_to_move;
    let mut pos = after_setup;
    for (i, tok) in p.solution.iter().enumerate() {
        let expected_side = if i % 2 == 0 { player } else { player.opponent() };
        if pos.side_to_move != expected_side {
            return Err(format!("wrong side to move at solution step {i}"));
        }
        let mv = resolve_move_notation(tok, &pos.legal_moves())?;
        if mv.long_notation() != *tok {
            return Err(format!("move {tok} is not in long notation"));
        }
        pos = pos.apply_move(&mv);
    }
    Ok((after_setup, pos))
}

/// Material in centipawns for display / debugging.
pub fn material_str(pos: &Position) -> String {
    format!(
        "L:{}m+{}k D:{}m+{}k (man={}, king={})",
        pos.light_men.count_ones(),
        pos.light_kings.count_ones(),
        pos.dark_men.count_ones(),
        pos.dark_kings.count_ones(),
        MAN_VALUE,
        KING_VALUE
    )
}

/// True if a score is a proven forced win.
pub fn is_mate_score(score: i32) -> bool {
    score > MATE_THRESHOLD
}

/// Stable id from the position: 5 chars of base62 derived from the FEN hash.
pub fn make_id(fen: &str, salt: u32) -> String {
    const ALPHABET: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
    let mut h: u64 = 0xcbf2_9ce4_8422_2325 ^ salt as u64;
    for b in fen.bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    let mut r = Rng(h);
    (0..5)
        .map(|_| ALPHABET[r.below(ALPHABET.len())] as char)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uniqueness_rule() {
        assert!(is_unique_best(400, 100, 250, 150));
        assert!(!is_unique_best(400, 300, 250, 150));
        assert!(!is_unique_best(200, -50, 250, 150)); // not winning enough
        // Both decisive: capped, so not unique even though raw gap is large.
        assert!(!is_unique_best(29_000, 700, 250, 150));
        assert!(is_unique_best(29_000, 300, 250, 150));
    }

    #[test]
    fn ids_are_stable_and_five_chars() {
        let a = make_id("W:W1,2:B31,32", 0);
        assert_eq!(a, make_id("W:W1,2:B31,32", 0));
        assert_ne!(a, make_id("W:W1,2:B31,32", 1));
        assert_eq!(a.len(), 5);
    }

    #[test]
    fn validate_accepts_legal_line_and_rejects_bad_ones() {
        // Light men 6 and 10 sacrifice-combo position: after Dark's setup move 26-22 ... use start.
        let q = Position::start();
        let l1 = q.legal_moves()[0].clone();
        let p1 = q.apply_move(&l1);
        let d1 = p1.legal_moves()[0].clone();
        let p2 = p1.apply_move(&d1);
        let l2 = p2.legal_moves()[0].clone();
        let puzzle = Puzzle {
            id: "x".into(),
            fen: to_fen(&q),
            setup: l1.long_notation(),
            solution: vec![d1.long_notation(), l2.long_notation()],
            rating: 1000,
            themes: vec![],
        };
        let (after_setup, end) = validate_puzzle(&puzzle).expect("legal");
        assert_eq!(after_setup, p1);
        assert_eq!(end, p2.apply_move(&l2));

        let mut bad = puzzle.clone();
        bad.solution = vec!["1-5".into()];
        assert!(validate_puzzle(&bad).is_err());
        let mut empty = puzzle.clone();
        empty.solution.clear();
        assert!(validate_puzzle(&empty).is_err());
    }

    #[test]
    fn engine_finds_unique_sacrifice_line() {
        // From the handcrafted Kon Makhos set: 10-15! 19x10 6x15x22x31 wins Dark's whole army.
        let p = from_fen("W:W1,6,10,11:B18,19,26").unwrap();
        let mut an = Analyzer::new();
        let params = Params {
            deep_depth: 8,
            deep_nodes: 100_000,
            ..Params::default()
        };
        let line = build_line(&mut an, &p, &params).expect("unique winning line");
        assert_eq!(line.moves[0].long_notation(), "10-15");
        let themes = classify_themes(&p, &line);
        assert!(themes.iter().any(|t| t == "sacrifice"), "{themes:?}");
        assert!(themes.iter().any(|t| t == "multiCapture"), "{themes:?}");
    }

    #[test]
    fn forced_single_move_is_never_a_puzzle() {
        // Light's only legal move is the capture 9x18.
        let p = from_fen("W:W9:B14").unwrap();
        assert_eq!(p.legal_moves().len(), 1);
        let mut an = Analyzer::new();
        assert!(build_line(&mut an, &p, &Params::default()).is_none());
    }

    #[test]
    fn mining_a_few_games_yields_valid_puzzles() {
        let mut an = Analyzer::new();
        let mut rng = Rng(7);
        let params = Params {
            deep_depth: 8,
            deep_nodes: 80_000,
            ..Params::default()
        };
        let mut stats = Stats::default();
        for _ in 0..6 {
            for p in mine_game(&mut an, &mut rng, &params, &mut stats) {
                validate_puzzle(&p).expect("mined puzzle replays legally");
                assert!(p.themes.iter().any(|t| ["oneMove", "short", "long", "veryLong"].contains(&t.as_str())));
            }
        }
        assert!(stats.games == 6 && stats.plies > 50);
    }
}
