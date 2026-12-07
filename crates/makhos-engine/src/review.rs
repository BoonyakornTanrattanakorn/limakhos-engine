//! Helpers for post-game review: short-horizon material tracking along a principal variation.
//!
//! A move is a candidate "sacrifice" (a brilliancy in review terms) when the mover drops material
//! along the engine's best continuation (`trough < 0`) while the search score still holds.

use crate::eval::{KING_VALUE, MAN_VALUE};
use makhos_core::{Color, Move, Position};

/// Number of plies (starting with the reviewed move itself) inspected for material changes.
pub const MATERIAL_PROFILE_PLIES: usize = 4;

/// Material balance (own minus opponent, in centipawns of material only) for `color`.
pub fn material_balance(pos: &Position, color: Color) -> i32 {
    let value = |men: u32, kings: u32| -> i32 {
        men.count_ones() as i32 * MAN_VALUE + kings.count_ones() as i32 * KING_VALUE
    };
    let light = value(pos.light_men, pos.light_kings);
    let dark = value(pos.dark_men, pos.dark_kings);
    match color {
        Color::Light => light - dark,
        Color::Dark => dark - light,
    }
}

/// Material swing of a continuation, relative to the root and from the root mover's perspective.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub struct MaterialProfile {
    /// Lowest relative balance seen after any of the inspected plies (never above 0 is NOT implied:
    /// this is the minimum over the plies, so a pure gain yields a positive value).
    pub trough: i32,
    /// Relative balance after the last inspected ply.
    pub end: i32,
}

/// Follow `pv` (whose first move is played from `root`) for up to `max_plies` plies and report the
/// relative material balance trough and end value from the root mover's perspective.
pub fn pv_material_profile(root: &Position, pv: &[Move], max_plies: usize) -> MaterialProfile {
    let mover = root.side_to_move;
    let base = material_balance(root, mover);
    let mut pos = *root;
    let mut trough = i32::MAX;
    let mut end = 0;
    for mv in pv.iter().take(max_plies) {
        pos = pos.apply_move(mv);
        let rel = material_balance(&pos, mover) - base;
        trough = trough.min(rel);
        end = rel;
    }
    if trough == i32::MAX {
        trough = 0;
    }
    MaterialProfile { trough, end }
}

#[cfg(test)]
mod tests {
    use super::*;
    use makhos_core::{Piece, PieceKind, Square};

    fn sq(n: u8) -> Square {
        Square::new(n).unwrap()
    }

    fn man(color: Color) -> Option<Piece> {
        Some(Piece {
            color,
            kind: PieceKind::Man,
        })
    }

    #[test]
    fn balance_is_symmetric() {
        let pos = Position::start();
        assert_eq!(material_balance(&pos, Color::Light), 0);
        assert_eq!(material_balance(&pos, Color::Dark), 0);

        let mut pos = Position::empty(Color::Light);
        pos.set_piece(sq(10), man(Color::Light));
        pos.set_piece(sq(11), man(Color::Light));
        pos.set_piece(sq(25), man(Color::Dark));
        assert_eq!(material_balance(&pos, Color::Light), MAN_VALUE);
        assert_eq!(material_balance(&pos, Color::Dark), -MAN_VALUE);
    }

    #[test]
    fn profile_matches_replayed_line() {
        let pos = Position::start();
        let mut line = Vec::new();
        let mut cur = pos;
        for _ in 0..3 {
            let legal = cur.legal_moves();
            let mv = legal.first().cloned().expect("start lines have legal moves");
            cur = cur.apply_move(&mv);
            line.push(mv);
        }
        let profile = pv_material_profile(&pos, &line, MATERIAL_PROFILE_PLIES);
        let expected_end = material_balance(&cur, Color::Light);
        assert_eq!(profile.end, expected_end);
        assert!(profile.trough <= profile.end);
    }

    #[test]
    fn empty_pv_has_zero_profile() {
        let profile = pv_material_profile(&Position::start(), &[], MATERIAL_PROFILE_PLIES);
        assert_eq!(profile, MaterialProfile { trough: 0, end: 0 });
    }

    #[test]
    fn plain_capture_counts_as_material_gain() {
        // Light man on 9 may jump the Dark man on 14.
        let mut pos = Position::empty(Color::Light);
        pos.set_piece(sq(9), man(Color::Light));
        pos.set_piece(sq(14), man(Color::Dark));
        pos.set_piece(sq(22), man(Color::Dark));
        let capture = pos
            .legal_moves()
            .into_iter()
            .find(|m| m.is_capture())
            .expect("light must have a capture");
        let gain = pv_material_profile(&pos, std::slice::from_ref(&capture), 1);
        assert_eq!(gain.end, MAN_VALUE * capture.captures.len() as i32);
        assert_eq!(gain.trough, gain.end);
    }
}
