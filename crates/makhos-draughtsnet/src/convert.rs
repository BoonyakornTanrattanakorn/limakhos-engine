//! Conversions between lidraughts (Scan notation, Pos64 field numbers) and `makhos-core`.
//!
//! # Square numbering
//!
//! * `makhos-core` uses TCA squares 1..=32 from Light's side, square 1 bottom-right
//!   (Light's back rank, left to right: 4 3 2 1; Dark's back rank: 32 31 30 29).
//! * lidraughts `Pos64` uses `field = 4*(y-1) + x` with `y = 1` at the top (rank 8 as seen from
//!   White) and `x` in 1..=4 left to right, so field 1 = b8, 4 = h8, 5 = a7, 29 = a1, 32 = g1.
//!
//! With White = Light at the bottom, a1 (field 29) is TCA 4 and g1 (field 32) is TCA 1, i.e. the two
//! numberings are a straight reversal: `tca = 33 - field`. That mapping lives only in
//! [`field_to_tca`] / [`tca_to_field`].
//!
//! TODO(phase 1): confirm against `docs/limakhos/PHASE1-THAI.md` in the lidraughts fork once it
//! exists (it was absent from branch `limakhos/phase1-thai-variant` when this was written, so the
//! mapping above is derived from `PHASE0-BUILD.md` and `Pos.scala`). If the Thai variant renumbers
//! fields or flips orientation, change these two functions only.

use makhos_core::{Color, Move, Piece, PieceKind, Position, Square};

/// lidraughts field number (1..=32) -> TCA square.
pub fn field_to_tca(field: u8) -> Option<Square> {
    if (1..=32).contains(&field) {
        Square::new(33 - field)
    } else {
        None
    }
}

/// TCA square -> lidraughts field number (1..=32).
pub fn tca_to_field(sq: Square) -> u8 {
    33 - sq.number()
}

/// Two-digit zero-padded field key as used by lidraughts `Pos.key` ("05", "24").
pub fn field_key(sq: Square) -> String {
    format!("{:02}", tca_to_field(sq))
}

/// Parse a Scan position (`Forsyth.exportScanPosition`): side letter then 32 piece chars
/// (`w` white man, `W` white king, `b` black man, `B` black king, `e` empty) for fields 1..=32.
///
/// White maps to Light, Black to Dark. The returned position has `king_only_plies = 0` and
/// `fullmove_number = 1`; replaying the job's moves advances the counters.
pub fn parse_position(s: &str) -> Result<Position, String> {
    let chars: Vec<char> = s.trim().chars().collect();
    if chars.len() != 33 {
        return Err(format!("scan position must have 33 chars, got {}: {s:?}", chars.len()));
    }
    let side = match chars[0] {
        'W' | 'w' => Color::Light,
        'B' | 'b' => Color::Dark,
        c => return Err(format!("invalid side to move {c:?} in scan position")),
    };
    let mut pos = Position::empty(side);
    for (i, &c) in chars[1..].iter().enumerate() {
        let field = (i + 1) as u8;
        let piece = match c {
            'e' | 'E' | '.' => continue,
            'w' => Piece { color: Color::Light, kind: PieceKind::Man },
            'W' => Piece { color: Color::Light, kind: PieceKind::King },
            'b' => Piece { color: Color::Dark, kind: PieceKind::Man },
            'B' => Piece { color: Color::Dark, kind: PieceKind::King },
            other => return Err(format!("invalid piece char {other:?} in scan position")),
        };
        let sq = field_to_tca(field).ok_or_else(|| format!("bad field {field}"))?;
        pos.set_piece(sq, Some(piece));
    }
    Ok(pos)
}

/// Inverse of [`parse_position`] (used by tests and debugging).
pub fn format_position(pos: &Position) -> String {
    let mut out = String::with_capacity(33);
    out.push(match pos.side_to_move {
        Color::Light => 'W',
        Color::Dark => 'B',
    });
    for field in 1..=32u8 {
        let sq = field_to_tca(field).expect("field in range");
        out.push(match pos.piece_at(sq) {
            None => 'e',
            Some(Piece { color: Color::Light, kind: PieceKind::Man }) => 'w',
            Some(Piece { color: Color::Light, kind: PieceKind::King }) => 'W',
            Some(Piece { color: Color::Dark, kind: PieceKind::Man }) => 'b',
            Some(Piece { color: Color::Dark, kind: PieceKind::King }) => 'B',
        });
    }
    out
}

/// Resolve one Scan move token against the legal moves.
///
/// Scan tokens (lidraughts `Move.toScanMove`, non-padded field numbers):
/// * quiet: `from-to`
/// * capture: `fromxtoxtaken1xtaken2...` (origin, final landing square, then the captured squares)
///
/// A bare `fromxto` capture is accepted when it is unambiguous.
pub fn parse_scan_move(token: &str, legal: &[Move]) -> Result<Move, String> {
    let token = token.trim();
    let nums = |sep: char| -> Result<Vec<Square>, String> {
        token
            .split(sep)
            .map(|p| {
                let n: u8 = p.trim().parse().map_err(|_| format!("bad scan move {token:?}"))?;
                field_to_tca(n).ok_or_else(|| format!("field {n} out of range in {token:?}"))
            })
            .collect()
    };

    if token.contains('x') {
        let sqs = nums('x')?;
        if sqs.len() < 2 {
            return Err(format!("bad scan capture {token:?}"));
        }
        let (from, to) = (sqs[0], sqs[1]);
        let taken_mask = sqs[2..].iter().fold(0u32, |m, s| m | s.bit());
        let mut candidates = legal.iter().filter(|m| {
            m.is_capture()
                && m.from == from
                && m.to == to
                && (sqs.len() == 2
                    || (m.captures.len() == sqs.len() - 2
                        && m.captures.iter().fold(0u32, |a, s| a | s.bit()) == taken_mask))
        });
        let first = candidates.next().ok_or_else(|| format!("no legal capture for {token:?}"))?;
        if sqs.len() == 2 && candidates.next().is_some() {
            return Err(format!("ambiguous capture {token:?}"));
        }
        // Remaining candidates (same set of captured pieces, different order) lead to the
        // same position, so the first is as good as any.
        Ok(first.clone())
    } else if token.contains('-') {
        let sqs = nums('-')?;
        if sqs.len() != 2 {
            return Err(format!("bad scan move {token:?}"));
        }
        legal
            .iter()
            .find(|m| !m.is_capture() && m.from == sqs[0] && m.to == sqs[1])
            .cloned()
            .ok_or_else(|| format!("illegal move {token:?}"))
    } else {
        Err(format!("unrecognised scan move {token:?}"))
    }
}

/// `bestmove` of a move result: origin and destination as two-digit lidraughts keys ("2420").
/// For multi-captures this is the origin and the *final* landing square; the server resolves the
/// full path from `taken` (see `RoundDuct`'s `DraughtsnetPlay` handler).
pub fn bestmove(mv: &Move) -> String {
    format!("{}{}", field_key(mv.from), field_key(mv.to))
}

/// `taken` of a move result: concatenated two-digit keys of the captured squares (empty for quiet moves).
pub fn taken(mv: &Move) -> String {
    mv.captures.iter().map(|s| field_key(*s)).collect()
}

/// Full UCI-style string for PV lines: origin followed by every landing square
/// (`Uci.Move.uci` with a capture list), or just origin+destination for non-captures and
/// single captures. TODO(phase 3 integration): verify the server's `Uci.readList` accepts the
/// multi-jump form for Thai once Phase 1 lands.
pub fn uci_path(mv: &Move) -> String {
    if mv.path.len() > 2 {
        mv.path.iter().map(|s| field_key(*s)).collect()
    } else {
        bestmove(mv)
    }
}

/// Replay a job's moves from `start`. Returns the final position, every position along the way
/// (index 0 = start, length = moves + 1), and the matching list of Zobrist hashes.
pub struct Replay {
    pub positions: Vec<Position>,
    pub hashes: Vec<u64>,
    pub moves: Vec<Move>,
}

impl Replay {
    pub fn last(&self) -> &Position {
        self.positions.last().expect("replay always has the start position")
    }
}

pub fn replay(start: Position, moves: &str) -> Result<Replay, String> {
    let mut positions = vec![start];
    let mut hashes = vec![start.hash];
    let mut played = Vec::new();
    for (i, token) in moves.split_whitespace().enumerate() {
        let cur = *positions.last().unwrap();
        let legal = cur.legal_moves();
        let mv = parse_scan_move(token, &legal).map_err(|e| format!("ply {}: {e}", i + 1))?;
        let next = cur.apply_move(&mv);
        hashes.push(next.hash);
        positions.push(next);
        played.push(mv);
    }
    Ok(Replay { positions, hashes, moves: played })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sq(n: u8) -> Square {
        Square::new(n).unwrap()
    }

    #[test]
    fn field_tca_mapping_matches_board_geometry() {
        // Rank 1 (White's back rank, a1 c1 e1 g1) = fields 29..=32 = TCA 4 3 2 1.
        assert_eq!(field_to_tca(29), Some(sq(4)));
        assert_eq!(field_to_tca(30), Some(sq(3)));
        assert_eq!(field_to_tca(31), Some(sq(2)));
        assert_eq!(field_to_tca(32), Some(sq(1)));
        // Rank 8 (b8 d8 f8 h8) = fields 1..=4 = TCA 32 31 30 29.
        assert_eq!(field_to_tca(1), Some(sq(32)));
        assert_eq!(field_to_tca(4), Some(sq(29)));
        // Rank 2 (b2 d2 f2 h2) = fields 25..=28 = TCA 8 7 6 5.
        assert_eq!(field_to_tca(25), Some(sq(8)));
        assert_eq!(field_to_tca(28), Some(sq(5)));
        // Main diagonal a1..h8 = fields 29, 25(b2), 22(c3)... = TCA 4,8,11,...,29.
        assert_eq!(field_to_tca(29).map(|s| s.number()), Some(4));
        assert_eq!(field_to_tca(4).map(|s| s.number()), Some(29));
        assert_eq!(field_to_tca(0), None);
        assert_eq!(field_to_tca(33), None);
    }

    #[test]
    fn field_tca_round_trip() {
        for n in 1..=32u8 {
            let s = sq(n);
            assert_eq!(field_to_tca(tca_to_field(s)), Some(s));
        }
    }

    #[test]
    fn field_keys_are_zero_padded() {
        assert_eq!(field_key(sq(32)), "01");
        assert_eq!(field_key(sq(1)), "32");
        assert_eq!(field_key(sq(23)), "10");
    }

    #[test]
    fn start_position_round_trips() {
        // Light/White men on TCA 1..=8 = fields 25..=32; Dark/Black men on TCA 25..=32 = fields 1..=8.
        let expected = format!("W{}{}{}", "b".repeat(8), "e".repeat(16), "w".repeat(8));
        let pos = parse_position(&expected).unwrap();
        let start = Position::start();
        assert_eq!(pos.light_men, start.light_men);
        assert_eq!(pos.dark_men, start.dark_men);
        assert_eq!(pos.side_to_move, Color::Light);
        assert_eq!(pos.hash, start.hash);
        assert_eq!(format_position(&start), expected);
    }

    #[test]
    fn kings_and_side_to_move_parse() {
        // White king on field 29 (a1 = TCA 4), black man on field 2 (d8 = TCA 31), Black to move.
        let mut s = vec!['e'; 32];
        s[28] = 'W';
        s[1] = 'b';
        let text: String = std::iter::once('B').chain(s).collect();
        let pos = parse_position(&text).unwrap();
        assert_eq!(pos.side_to_move, Color::Dark);
        assert_eq!(pos.piece_at(sq(4)), Some(Piece { color: Color::Light, kind: PieceKind::King }));
        assert_eq!(pos.piece_at(sq(31)), Some(Piece { color: Color::Dark, kind: PieceKind::Man }));
        assert_eq!(format_position(&pos), text);
    }

    #[test]
    fn bad_positions_are_rejected() {
        assert!(parse_position("W").is_err());
        assert!(parse_position(&format!("X{}", "e".repeat(32))).is_err());
        assert!(parse_position(&format!("W{}", "z".repeat(32))).is_err());
    }

    #[test]
    fn scan_quiet_move_in_lidraughts_numbers() {
        // TCA 6-10 (Light man) is fields 27-23.
        let start = Position::start();
        let legal = start.legal_moves();
        let mv = parse_scan_move("27-23", &legal).unwrap();
        assert_eq!((mv.from, mv.to), (sq(6), sq(10)));
        assert_eq!(bestmove(&mv), "2723");
        assert_eq!(taken(&mv), "");
        assert!(parse_scan_move("1-5", &legal).is_err());
        assert!(parse_scan_move("27-22", &legal).is_err());
        assert!(parse_scan_move("garbage", &legal).is_err());
    }

    #[test]
    fn scan_capture_with_taken_squares() {
        // TCA: Light man on 5 captures 9, 18, 26 -> lands on 30: 5x14x23x30.
        let mut pos = Position::empty(Color::Light);
        let man = |c| Some(Piece { color: c, kind: PieceKind::Man });
        pos.set_piece(sq(5), man(Color::Light));
        pos.set_piece(sq(9), man(Color::Dark));
        pos.set_piece(sq(18), man(Color::Dark));
        pos.set_piece(sq(26), man(Color::Dark));
        let legal = pos.legal_moves();
        assert_eq!(legal.len(), 1);
        let mv = &legal[0];
        assert_eq!(mv.long_notation(), "5x14x23x30");

        // In lidraughts fields: from 28, to 3, taken 24, 15, 7 (any order).
        let token = "28x3x24x15x7";
        let parsed = parse_scan_move(token, &legal).unwrap();
        assert_eq!(&parsed, mv);
        let permuted = parse_scan_move("28x3x7x15x24", &legal).unwrap();
        assert_eq!(&permuted, mv);
        // Wrong taken set is rejected.
        assert!(parse_scan_move("28x3x24x15x8", &legal).is_err());

        assert_eq!(bestmove(mv), "2803");
        let t = taken(mv);
        assert_eq!(t.len(), 6);
        let mut parts: Vec<&str> = (0..t.len()).step_by(2).map(|i| &t[i..i + 2]).collect();
        parts.sort();
        assert_eq!(parts, vec!["07", "15", "24"]);
        assert_eq!(uci_path(mv), "28191003");
    }

    #[test]
    fn bare_capture_is_accepted_when_unambiguous() {
        let mut pos = Position::empty(Color::Light);
        pos.set_piece(sq(1), Some(Piece { color: Color::Light, kind: PieceKind::Man }));
        pos.set_piece(sq(6), Some(Piece { color: Color::Dark, kind: PieceKind::Man }));
        let legal = pos.legal_moves();
        // TCA 1x10 = fields 32x23.
        let mv = parse_scan_move("32x23", &legal).unwrap();
        assert_eq!(mv.long_notation(), "1x10");
        // taken = TCA 6 = field 27.
        assert_eq!(taken(&mv), "27");
        assert_eq!(bestmove(&mv), "3223");
        assert_eq!(uci_path(&mv), "3223");
        let with_taken = parse_scan_move("32x23x27", &legal).unwrap();
        assert_eq!(with_taken, mv);
    }

    #[test]
    fn replay_applies_moves_and_tracks_hashes() {
        let start = Position::start();
        // TCA 6-10, 27-23 -> Dark 27-23 in TCA is fields 6-10.
        let r = replay(start, "27-23 6-10").unwrap();
        assert_eq!(r.moves.len(), 2);
        assert_eq!(r.positions.len(), 3);
        assert_eq!(r.hashes.len(), 3);
        assert_eq!(r.last().side_to_move, Color::Light);
        assert_eq!(r.last().hash, *r.hashes.last().unwrap());
        assert!(replay(start, "27-23 6-11").is_err());
        assert_eq!(replay(start, "").unwrap().positions.len(), 1);
    }
}
