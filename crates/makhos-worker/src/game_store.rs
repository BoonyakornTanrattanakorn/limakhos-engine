//! Game-end persistence: one atomic `DB.batch([...])` that inserts the game row and updates both
//! users' ratings / stats (rated games between two distinct registered users only).
//!
//! OWNERSHIP: room agent (called by `room_do.rs` when a game finishes).
//! Port of `makhos-server/src/db.rs::save_game_and_update_ratings`.
//!
//! * Pure part (native tests): [`plan_game_end`] decides the Glicko-2 updates and rating changes.
//! * wasm32 part: [`save_game`] turns the plan into prepared statements and runs `db.batch`.

use crate::types::{NewGameRecord, RatingChangesDto, UserRecord};

/// Rating/stat updates for one user, computed purely.
#[derive(Clone, Debug, PartialEq)]
pub struct UserUpdate {
    pub user_id: i64,
    pub rating: f64,
    pub rd: f64,
    pub volatility: f64,
    pub win: i64,
    pub loss: i64,
    pub draw: i64,
}

/// Everything the D1 batch needs.
#[derive(Clone, Debug, PartialEq)]
pub struct GameEndPlan {
    /// `Some` only for rated games between two distinct registered users with a decisive/drawn result.
    pub updates: Option<(UserUpdate, UserUpdate)>,
    pub rating_changes: Option<RatingChangesDto>,
}

/// Decide rating updates for a finished game. `result` is `"1-0" | "0-1" | "1/2-1/2"`; anything
/// else (e.g. `"*"`) yields no updates.
pub fn plan_game_end(
    _record: &NewGameRecord,
    _light: Option<&UserRecord>,
    _dark: Option<&UserRecord>,
) -> GameEndPlan {
    todo!("room agent: port from makhos-server db.rs (update_pair + outcome_deltas)")
}

#[cfg(target_arch = "wasm32")]
mod glue {
    use super::GameEndPlan;
    use crate::types::NewGameRecord;
    use worker::{D1Database, Result};

    /// Run the atomic batch: INSERT game (+ rating before/after) and UPDATE both users.
    /// `created_at` is unix seconds.
    pub async fn save_game(
        _db: &D1Database,
        _record: &NewGameRecord,
        _plan: &GameEndPlan,
        _created_at: i64,
    ) -> Result<()> {
        todo!("room agent")
    }
}

#[cfg(target_arch = "wasm32")]
pub use glue::save_game;
