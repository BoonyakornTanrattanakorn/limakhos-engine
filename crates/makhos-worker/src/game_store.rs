//! Game-end persistence: one atomic `DB.batch([...])` that inserts the game row and updates both
//! users' ratings / stats.
//!
//! OWNERSHIP: room agent (called by `room_do.rs` when a game finishes).
//! Port of `makhos-server/src/db.rs::save_game_and_update_ratings`.
//!
//! * Pure part (native tests): [`plan_game_end`] decides the Glicko-2 updates and the rating
//!   fields stored on the game row.
//! * wasm32 part: [`archive_game`] reads the *fresh* users from D1, plans, and runs `db.batch`.
//!
//! Concurrency and idempotency of the batch (see `glue::archive_game`):
//! * The `games` primary key makes the whole batch idempotent: a repeated attempt fails with
//!   `UNIQUE constraint failed` and rolls back, which [`is_duplicate_game_error`] callers treat as
//!   "already archived" (rating changes are then read back from the stored row).
//! * Rated games use optimistic concurrency on the users' `(rating, rd, volatility)`, see below.

use crate::glicko2::{update_pair, Glicko2Rating};
use crate::types::{NewGameRecord, RatingChangesDto, UserRecord};

/// Stat/rating update for one registered user, computed purely.
#[derive(Clone, Debug, PartialEq)]
pub struct UserUpdate {
    pub user_id: i64,
    /// `Some` for rated games between two distinct users (new Glicko-2 values); `None` means only
    /// the win/loss/draw counters change (casual games).
    pub new_rating: Option<Glicko2Rating>,
    /// For rated updates: the `(rating, rd, volatility)` this plan was computed from. The batch
    /// only applies when the stored values still equal these (optimistic concurrency).
    pub old_rating: Option<Glicko2Rating>,
    pub win: i64,
    pub loss: i64,
    pub draw: i64,
}

/// Everything the D1 batch needs.
#[derive(Clone, Debug, PartialEq)]
pub struct GameEndPlan {
    /// Zero, one or two users to UPDATE (before the game row INSERT in the batch).
    pub updates: Vec<UserUpdate>,
    /// `games.light_rating_before / after / dark_rating_before / after`.
    pub light_before: Option<f64>,
    pub light_after: Option<f64>,
    pub dark_before: Option<f64>,
    pub dark_after: Option<f64>,
    /// `Some` only for rated games between two distinct registered users with a final result.
    pub rating_changes: Option<RatingChangesDto>,
}

fn outcome_deltas(score: f64) -> (i64, i64, i64) {
    if (score - 1.0).abs() < 1e-6 {
        (1, 0, 0)
    } else if score.abs() < 1e-6 {
        (0, 1, 0)
    } else {
        (0, 0, 1)
    }
}

/// Decide rating updates for a finished game. `result` is `"1-0" | "0-1" | "1/2-1/2"`; anything
/// else (e.g. `"*"`) yields no updates. `light` / `dark` must be the **fresh** user rows
/// (`None` for guests / unknown ids).
pub fn plan_game_end(
    record: &NewGameRecord,
    light: Option<&UserRecord>,
    dark: Option<&UserRecord>,
) -> GameEndPlan {
    let score_light = match record.result.as_str() {
        "1-0" => Some(1.0),
        "0-1" => Some(0.0),
        "1/2-1/2" => Some(0.5),
        _ => None,
    };

    let mut plan = GameEndPlan {
        updates: Vec::new(),
        light_before: light.map(|u| u.rating),
        light_after: light.map(|u| u.rating),
        dark_before: dark.map(|u| u.rating),
        dark_after: dark.map(|u| u.rating),
        rating_changes: None,
    };

    if let (true, Some(lu), Some(du), Some(s)) = (record.rated, light, dark, score_light) {
        if lu.id != du.id {
            let (nl, nd) = update_pair(&lu.glicko2(), &du.glicko2(), s);
            let (lw, ll, ld) = outcome_deltas(s);
            let (dw, dl, dd) = outcome_deltas(1.0 - s);
            plan.updates.push(UserUpdate {
                user_id: lu.id,
                new_rating: Some(nl),
                old_rating: Some(lu.glicko2()),
                win: lw,
                loss: ll,
                draw: ld,
            });
            plan.updates.push(UserUpdate {
                user_id: du.id,
                new_rating: Some(nd),
                old_rating: Some(du.glicko2()),
                win: dw,
                loss: dl,
                draw: dd,
            });
            plan.light_after = Some(nl.rating);
            plan.dark_after = Some(nd.rating);
            plan.rating_changes = Some(RatingChangesDto {
                light_before: lu.rating,
                light_after: nl.rating,
                dark_before: du.rating,
                dark_after: nd.rating,
            });
        }
        // Same user on both sides of a rated game: nothing changes (like makhos-server).
        return plan;
    }

    // Casual game (or guest involved): still record W/L/D counters for registered users.
    if let Some(s) = score_light {
        if let Some(lu) = light {
            let (w, l, d) = outcome_deltas(s);
            plan.updates.push(UserUpdate {
                user_id: lu.id,
                new_rating: None,
                old_rating: None,
                win: w,
                loss: l,
                draw: d,
            });
        }
        if let Some(du) = dark {
            if Some(du.id) != light.map(|u| u.id) {
                let (w, l, d) = outcome_deltas(1.0 - s);
                plan.updates.push(UserUpdate {
                    user_id: du.id,
                    new_rating: None,
                    old_rating: None,
                    win: w,
                    loss: l,
                    draw: d,
                });
            }
        }
    }
    plan
}

/// The `games` row of an already archived game (only the rating columns).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct StoredRatings {
    pub light_before: Option<f64>,
    pub light_after: Option<f64>,
    pub dark_before: Option<f64>,
    pub dark_after: Option<f64>,
}

/// `true` when a D1 batch error is the primary-key conflict of the `games` insert, i.e. this game
/// was already archived by an earlier attempt (the batch rolled back, so nothing was applied twice).
pub fn is_duplicate_game_error(msg: &str) -> bool {
    msg.contains("UNIQUE constraint failed") && msg.contains("games")
}

/// Rebuild the `rating_changes` a previous (successful) attempt produced from the stored row:
/// only rated games between two distinct registered users have them.
pub fn rating_changes_from_row(record: &NewGameRecord, row: &StoredRatings) -> Option<RatingChangesDto> {
    let both_users = matches!((record.light_user_id, record.dark_user_id), (Some(l), Some(d)) if l != d);
    if !record.rated || !both_users {
        return None;
    }
    Some(RatingChangesDto {
        light_before: row.light_before?,
        light_after: row.light_after?,
        dark_before: row.dark_before?,
        dark_after: row.dark_after?,
    })
}

#[cfg(target_arch = "wasm32")]
mod glue {
    use super::{
        is_duplicate_game_error, plan_game_end, rating_changes_from_row, GameEndPlan, StoredRatings,
        UserUpdate,
    };
    use crate::glicko2::Glicko2Rating;
    use crate::types::{NewGameRecord, RatingChangesDto, UserRecord};
    use worker::wasm_bindgen::JsValue;
    use worker::{console_log, D1Database, D1PreparedStatement, Error, Result};

    /// How often the rating part is recomputed when a concurrent game of the same user changed
    /// the ratings between our read and our write.
    const MAX_RATING_ATTEMPTS: usize = 6;

    const USER_COLUMNS: &str = "id, username, rating, rd, volatility, games_played, wins, losses, draws, created_at";

    async fn fetch_user(db: &D1Database, id: Option<i64>) -> Result<Option<UserRecord>> {
        let Some(id) = id else {
            return Ok(None);
        };
        db.prepare(format!("SELECT {USER_COLUMNS} FROM users WHERE id = ?1"))
            .bind(&[JsValue::from_f64(id as f64)])?
            .first::<UserRecord>(None)
            .await
    }

    fn opt_f64(v: Option<f64>) -> JsValue {
        v.map(JsValue::from_f64).unwrap_or(JsValue::NULL)
    }

    fn opt_i64(v: Option<i64>) -> JsValue {
        v.map(|x| JsValue::from_f64(x as f64)).unwrap_or(JsValue::NULL)
    }

    /// `UPDATE users` for one player. Rated updates apply only if the stored
    /// `(rating, rd, volatility)` still equal the values the plan started from **and** this
    /// batch's own guarded game INSERT took effect (`EXISTS games.id`): either both players'
    /// updates and the game row land, or none of them do.
    fn update_statement(db: &D1Database, u: &UserUpdate, game_id: &str) -> Result<D1PreparedStatement> {
        let (w, l, d, id) = (
            JsValue::from_f64(u.win as f64),
            JsValue::from_f64(u.loss as f64),
            JsValue::from_f64(u.draw as f64),
            JsValue::from_f64(u.user_id as f64),
        );
        match (&u.new_rating, &u.old_rating) {
            (Some(r), Some(old)) => db
                .prepare(
                    "UPDATE users SET rating = ?1, rd = ?2, volatility = ?3, \
                     games_played = games_played + 1, \
                     wins = wins + ?4, losses = losses + ?5, draws = draws + ?6 \
                     WHERE id = ?7 AND rating = ?8 AND rd = ?9 AND volatility = ?10 \
                     AND EXISTS (SELECT 1 FROM games WHERE id = ?11)",
                )
                .bind(&[
                    JsValue::from_f64(r.rating),
                    JsValue::from_f64(r.rd),
                    JsValue::from_f64(r.volatility),
                    w,
                    l,
                    d,
                    id,
                    JsValue::from_f64(old.rating),
                    JsValue::from_f64(old.rd),
                    JsValue::from_f64(old.volatility),
                    JsValue::from_str(game_id),
                ]),
            _ => db
                .prepare(
                    "UPDATE users SET games_played = games_played + 1, \
                     wins = wins + ?1, losses = losses + ?2, draws = draws + ?3 \
                     WHERE id = ?4",
                )
                .bind(&[w, l, d, id]),
        }
    }

    const GAME_COLUMNS: &str = "id, light_user_id, dark_user_id, light_name, dark_name, \
         time_control, rated, result, reason, moves_count, pdn, \
         light_rating_before, light_rating_after, dark_rating_before, dark_rating_after, \
         created_at";

    /// `INSERT INTO games`. With `guards` (the rated players' expected ratings) the insert is a
    /// guarded `INSERT .. SELECT .. WHERE <each user still has exactly these ratings>`: it inserts
    /// nothing (0 changes, no error) when a concurrent game changed a rating.
    fn insert_statement(
        db: &D1Database,
        record: &NewGameRecord,
        plan: &GameEndPlan,
        created_at: i64,
        guards: &[(i64, Glicko2Rating)],
    ) -> Result<D1PreparedStatement> {
        let mut binds = vec![
            JsValue::from_str(&record.id),
            opt_i64(record.light_user_id),
            opt_i64(record.dark_user_id),
            JsValue::from_str(&record.light_name),
            JsValue::from_str(&record.dark_name),
            JsValue::from_str(&record.time_control),
            JsValue::from_f64(if record.rated { 1.0 } else { 0.0 }),
            JsValue::from_str(&record.result),
            JsValue::from_str(&record.reason),
            JsValue::from_f64(record.moves_count as f64),
            JsValue::from_str(&record.pdn),
            opt_f64(plan.light_before),
            opt_f64(plan.light_after),
            opt_f64(plan.dark_before),
            opt_f64(plan.dark_after),
            JsValue::from_f64(created_at as f64),
        ];
        let values = (1..=16).map(|i| format!("?{i}")).collect::<Vec<_>>().join(", ");
        if guards.is_empty() {
            return db
                .prepare(format!("INSERT INTO games ({GAME_COLUMNS}) VALUES ({values})"))
                .bind(&binds);
        }
        let mut conds = Vec::with_capacity(guards.len());
        for (i, (user_id, g)) in guards.iter().enumerate() {
            let b = 17 + i * 4;
            conds.push(format!(
                "(SELECT COUNT(*) FROM users WHERE id = ?{} AND rating = ?{} AND rd = ?{} AND volatility = ?{}) = 1",
                b,
                b + 1,
                b + 2,
                b + 3
            ));
            binds.push(JsValue::from_f64(*user_id as f64));
            binds.push(JsValue::from_f64(g.rating));
            binds.push(JsValue::from_f64(g.rd));
            binds.push(JsValue::from_f64(g.volatility));
        }
        db.prepare(format!(
            "INSERT INTO games ({GAME_COLUMNS}) SELECT {values} WHERE {}",
            conds.join(" AND ")
        ))
        .bind(&binds)
    }

    /// Ratings stored with an already archived game (`None` when there is no such game).
    async fn stored_ratings(db: &D1Database, game_id: &str) -> Result<Option<StoredRatings>> {
        #[derive(serde::Deserialize)]
        struct Row {
            light_rating_before: Option<f64>,
            light_rating_after: Option<f64>,
            dark_rating_before: Option<f64>,
            dark_rating_after: Option<f64>,
        }
        let row = db
            .prepare(
                "SELECT light_rating_before, light_rating_after, dark_rating_before, dark_rating_after \
                 FROM games WHERE id = ?1",
            )
            .bind(&[JsValue::from_str(game_id)])?
            .first::<Row>(None)
            .await?;
        Ok(row.map(|r| StoredRatings {
            light_before: r.light_rating_before,
            light_after: r.light_rating_after,
            dark_before: r.dark_rating_before,
            dark_after: r.dark_rating_after,
        }))
    }

    /// Archive a finished game. Safe to call again after a failure or a lost response.
    ///
    /// Approach (per attempt, ONE atomic `DB.batch`):
    /// 1. read both users fresh and plan the Glicko-2 update from those values;
    /// 2. batch = `[guarded INSERT game, UPDATE user(s)..]`. For rated games the insert only
    ///    happens while both users still have exactly the `(rating, rd, volatility)` we read, and
    ///    each rating UPDATE additionally requires the same values plus the game row from this very
    ///    batch. D1 runs a batch serially in one transaction, so another game cannot interleave:
    ///    either the game row and **both** updates (rating + W/L/D counters) apply, or none do;
    /// 3. `changes == 0` on the insert means a concurrent game of one of the players ended first
    ///    (our read was stale): nothing was written, so re-read and recompute, up to
    ///    [`MAX_RATING_ATTEMPTS`] times. W/L/D counters are only touched by a batch whose game
    ///    insert took effect, hence never applied twice;
    /// 4. repeats are harmless: an attempt first checks whether the game row exists already, and
    ///    the `games` primary key backs that up: if the batch fails with `UNIQUE constraint
    ///    failed`, an earlier attempt committed (this batch rolled back) and we return the stored
    ///    rating changes instead of failing.
    ///
    /// Casual games have no ratings to protect: their counter updates are relative increments.
    ///
    /// Returns the rating changes (rated 2-user games). `created_at` is unix seconds.
    pub async fn archive_game(
        db: &D1Database,
        record: &NewGameRecord,
        created_at: i64,
    ) -> Result<Option<RatingChangesDto>> {
        for attempt in 1..=MAX_RATING_ATTEMPTS {
            // Already archived (an earlier attempt committed but its answer was lost)? Done. This
            // also keeps the rating UPDATE guards below honest: `EXISTS games.id` must only be
            // satisfied by the row inserted in the batch itself.
            if let Some(row) = stored_ratings(db, &record.id).await? {
                console_log!("game {}: already archived", record.id);
                return Ok(rating_changes_from_row(record, &row));
            }
            let light = fetch_user(db, record.light_user_id).await?;
            let dark = fetch_user(db, record.dark_user_id).await?;
            let plan = plan_game_end(record, light.as_ref(), dark.as_ref());

            let guards: Vec<(i64, Glicko2Rating)> = plan
                .updates
                .iter()
                .filter_map(|u| u.old_rating.map(|old| (u.user_id, old)))
                .collect();
            let mut statements = Vec::with_capacity(plan.updates.len() + 1);
            statements.push(insert_statement(db, record, &plan, created_at, &guards)?);
            for u in &plan.updates {
                statements.push(update_statement(db, u, &record.id)?);
            }

            match db.batch(statements).await {
                Ok(results) => {
                    let inserted = results
                        .first()
                        .and_then(|r| r.meta().ok().flatten())
                        .and_then(|m| m.changes);
                    if guards.is_empty() || inserted != Some(0) {
                        return Ok(plan.rating_changes);
                    }
                    console_log!(
                        "game {}: ratings changed concurrently, recomputing (attempt {attempt})",
                        record.id
                    );
                }
                Err(e) if is_duplicate_game_error(&e.to_string()) => {
                    console_log!("game {}: already archived, treating as success", record.id);
                    let row = stored_ratings(db, &record.id).await?.unwrap_or_default();
                    return Ok(rating_changes_from_row(record, &row));
                }
                Err(e) => return Err(e),
            }
        }
        Err(Error::RustError(format!(
            "game {}: rating update lost {MAX_RATING_ATTEMPTS} races in a row",
            record.id
        )))
    }
}

#[cfg(target_arch = "wasm32")]
pub use glue::archive_game;

#[cfg(test)]
mod tests {
    use super::*;

    fn user(id: i64, rating: f64, rd: f64) -> UserRecord {
        UserRecord {
            id,
            username: format!("u{id}"),
            rating,
            rd,
            volatility: 0.06,
            games_played: 0,
            wins: 0,
            losses: 0,
            draws: 0,
            created_at: 0,
        }
    }

    fn record(result: &str, rated: bool, l: Option<i64>, d: Option<i64>) -> NewGameRecord {
        NewGameRecord {
            id: "g1".into(),
            light_user_id: l,
            dark_user_id: d,
            light_name: "L".into(),
            dark_name: "D".into(),
            time_control: "5+3".into(),
            rated,
            result: result.into(),
            reason: "resignation".into(),
            moves_count: 2,
            pdn: "pdn".into(),
        }
    }

    #[test]
    fn rated_win_updates_both_with_glicko_and_counters() {
        let l = user(1, 1500.0, 350.0);
        let d = user(2, 1500.0, 350.0);
        let plan = plan_game_end(&record("1-0", true, Some(1), Some(2)), Some(&l), Some(&d));
        assert_eq!(plan.updates.len(), 2);
        let (ul, ud) = (&plan.updates[0], &plan.updates[1]);
        assert_eq!((ul.user_id, ul.win, ul.loss, ul.draw), (1, 1, 0, 0));
        assert_eq!((ud.user_id, ud.win, ud.loss, ud.draw), (2, 0, 1, 0));
        let (el, ed) = update_pair(&l.glicko2(), &d.glicko2(), 1.0);
        assert_eq!(ul.new_rating, Some(el));
        assert_eq!(ud.new_rating, Some(ed));
        let rc = plan.rating_changes.unwrap();
        assert_eq!(rc.light_before, 1500.0);
        assert!(rc.light_after > 1500.0 && rc.dark_after < 1500.0);
        assert_eq!(plan.light_after, Some(rc.light_after));
        assert_eq!(plan.dark_before, Some(1500.0));
    }

    #[test]
    fn rated_draw_counts_draws_and_moves_unequal_ratings_together() {
        let l = user(1, 1800.0, 80.0);
        let d = user(2, 1400.0, 80.0);
        let plan = plan_game_end(&record("1/2-1/2", true, Some(1), Some(2)), Some(&l), Some(&d));
        assert_eq!(plan.updates[0].draw, 1);
        assert_eq!(plan.updates[1].draw, 1);
        let rc = plan.rating_changes.unwrap();
        assert!(rc.light_after < 1800.0 && rc.dark_after > 1400.0);
    }

    #[test]
    fn casual_game_only_bumps_counters_and_keeps_ratings() {
        let l = user(1, 1500.0, 350.0);
        let d = user(2, 1600.0, 350.0);
        let plan = plan_game_end(&record("0-1", false, Some(1), Some(2)), Some(&l), Some(&d));
        assert_eq!(plan.rating_changes, None);
        assert_eq!(plan.updates.len(), 2);
        assert!(plan.updates.iter().all(|u| u.new_rating.is_none()));
        assert_eq!((plan.updates[0].win, plan.updates[0].loss), (0, 1));
        assert_eq!((plan.updates[1].win, plan.updates[1].loss), (1, 0));
        assert_eq!(plan.light_before, plan.light_after);
        assert_eq!(plan.dark_before, Some(1600.0));
    }

    #[test]
    fn rated_game_with_a_guest_is_treated_as_casual() {
        let l = user(1, 1500.0, 350.0);
        let plan = plan_game_end(&record("1-0", true, Some(1), None), Some(&l), None);
        assert_eq!(plan.rating_changes, None);
        assert_eq!(plan.updates.len(), 1);
        assert_eq!(plan.updates[0].user_id, 1);
        assert_eq!(plan.updates[0].win, 1);
        assert!(plan.updates[0].new_rating.is_none());
        assert_eq!(plan.dark_before, None);
        assert_eq!(plan.dark_after, None);
    }

    #[test]
    fn same_user_on_both_sides_changes_nothing_when_rated_and_counts_once_when_casual() {
        let u = user(7, 1500.0, 350.0);
        let rated = plan_game_end(&record("1-0", true, Some(7), Some(7)), Some(&u), Some(&u));
        assert!(rated.updates.is_empty());
        assert_eq!(rated.rating_changes, None);
        assert_eq!(rated.light_after, Some(1500.0));
        let casual = plan_game_end(&record("1-0", false, Some(7), Some(7)), Some(&u), Some(&u));
        assert_eq!(casual.updates.len(), 1);
    }

    #[test]
    fn unfinished_result_produces_no_updates() {
        let l = user(1, 1500.0, 350.0);
        let d = user(2, 1500.0, 350.0);
        let plan = plan_game_end(&record("*", true, Some(1), Some(2)), Some(&l), Some(&d));
        assert!(plan.updates.is_empty());
        assert_eq!(plan.rating_changes, None);
    }

    #[test]
    fn rated_updates_carry_the_ratings_they_were_computed_from() {
        let l = user(1, 1500.0, 350.0);
        let d = user(2, 1620.0, 120.0);
        let plan = plan_game_end(&record("1-0", true, Some(1), Some(2)), Some(&l), Some(&d));
        assert_eq!(plan.updates[0].old_rating, Some(l.glicko2()));
        assert_eq!(plan.updates[1].old_rating, Some(d.glicko2()));
        // Casual updates are relative counter bumps: no optimistic guard needed.
        let casual = plan_game_end(&record("1-0", false, Some(1), Some(2)), Some(&l), Some(&d));
        assert!(casual.updates.iter().all(|u| u.old_rating.is_none()));
    }

    #[test]
    fn duplicate_archive_errors_are_recognised() {
        assert!(is_duplicate_game_error("D1_ERROR: UNIQUE constraint failed: games.id: SQLITE_CONSTRAINT"));
        assert!(!is_duplicate_game_error("UNIQUE constraint failed: users.username"));
        assert!(!is_duplicate_game_error("D1_ERROR: no such table: games"));
    }

    #[test]
    fn rating_changes_are_rebuilt_from_the_stored_row() {
        let row = StoredRatings {
            light_before: Some(1500.0),
            light_after: Some(1516.0),
            dark_before: Some(1500.0),
            dark_after: Some(1484.0),
        };
        let rated = record("1-0", true, Some(1), Some(2));
        let rc = rating_changes_from_row(&rated, &row).unwrap();
        assert_eq!((rc.light_before, rc.light_after, rc.dark_before, rc.dark_after), (1500.0, 1516.0, 1500.0, 1484.0));
        assert_eq!(rating_changes_from_row(&record("1-0", false, Some(1), Some(2)), &row), None);
        assert_eq!(rating_changes_from_row(&record("1-0", true, Some(1), None), &row), None);
        assert_eq!(rating_changes_from_row(&record("1-0", true, Some(3), Some(3)), &row), None);
        assert_eq!(rating_changes_from_row(&rated, &StoredRatings::default()), None);
    }

    #[test]
    fn plan_uses_the_fresh_ratings_it_is_given_not_stale_seat_ratings() {
        // Seats saw 1500; D1 now says 1700 -> the plan must start from 1700.
        let l = user(1, 1700.0, 100.0);
        let d = user(2, 1500.0, 100.0);
        let plan = plan_game_end(&record("0-1", true, Some(1), Some(2)), Some(&l), Some(&d));
        let rc = plan.rating_changes.unwrap();
        assert_eq!(rc.light_before, 1700.0);
        assert!(rc.light_after < 1700.0);
    }
}
