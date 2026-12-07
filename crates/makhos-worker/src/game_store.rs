//! Game-end persistence: one atomic `DB.batch([...])` that inserts the game row and updates both
//! users' ratings / stats.
//!
//! OWNERSHIP: room agent (called by `room_do.rs` when a game finishes).
//! Port of `makhos-server/src/db.rs::save_game_and_update_ratings`.
//!
//! * Pure part (native tests): [`plan_game_end`] decides the Glicko-2 updates and the rating
//!   fields stored on the game row.
//! * wasm32 part: [`archive_game`] reads the *fresh* users from D1, plans, and runs `db.batch`.

use crate::glicko2::{update_pair, Glicko2Rating};
use crate::types::{NewGameRecord, RatingChangesDto, UserRecord};

/// Stat/rating update for one registered user, computed purely.
#[derive(Clone, Debug, PartialEq)]
pub struct UserUpdate {
    pub user_id: i64,
    /// `Some` for rated games between two distinct users (new Glicko-2 values); `None` means only
    /// the win/loss/draw counters change (casual games).
    pub new_rating: Option<Glicko2Rating>,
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
                win: lw,
                loss: ll,
                draw: ld,
            });
            plan.updates.push(UserUpdate {
                user_id: du.id,
                new_rating: Some(nd),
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
                    win: w,
                    loss: l,
                    draw: d,
                });
            }
        }
    }
    plan
}

#[cfg(target_arch = "wasm32")]
mod glue {
    use super::{plan_game_end, GameEndPlan, UserUpdate};
    use crate::types::{NewGameRecord, RatingChangesDto, UserRecord};
    use worker::wasm_bindgen::JsValue;
    use worker::{D1Database, D1PreparedStatement, Result};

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

    fn update_statement(db: &D1Database, u: &UserUpdate) -> Result<D1PreparedStatement> {
        let (w, l, d, id) = (
            JsValue::from_f64(u.win as f64),
            JsValue::from_f64(u.loss as f64),
            JsValue::from_f64(u.draw as f64),
            JsValue::from_f64(u.user_id as f64),
        );
        match &u.new_rating {
            Some(r) => db
                .prepare(
                    "UPDATE users SET rating = ?1, rd = ?2, volatility = ?3, \
                     games_played = games_played + 1, \
                     wins = wins + ?4, losses = losses + ?5, draws = draws + ?6 \
                     WHERE id = ?7",
                )
                .bind(&[
                    JsValue::from_f64(r.rating),
                    JsValue::from_f64(r.rd),
                    JsValue::from_f64(r.volatility),
                    w,
                    l,
                    d,
                    id,
                ]),
            None => db
                .prepare(
                    "UPDATE users SET games_played = games_played + 1, \
                     wins = wins + ?1, losses = losses + ?2, draws = draws + ?3 \
                     WHERE id = ?4",
                )
                .bind(&[w, l, d, id]),
        }
    }

    fn insert_statement(
        db: &D1Database,
        record: &NewGameRecord,
        plan: &GameEndPlan,
        created_at: i64,
    ) -> Result<D1PreparedStatement> {
        db.prepare(
            "INSERT INTO games (\
                id, light_user_id, dark_user_id, light_name, dark_name, \
                time_control, rated, result, reason, moves_count, pdn, \
                light_rating_before, light_rating_after, dark_rating_before, dark_rating_after, \
                created_at\
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
        )
        .bind(&[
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
        ])
    }

    /// Archive a finished game: read both users fresh from D1 (their stored ratings may have
    /// changed since the seats were filled), compute the update plan, then run one atomic
    /// `DB.batch([UPDATE users.., INSERT game])`. Returns the rating changes (rated 2-user games).
    ///
    /// `created_at` is unix seconds.
    pub async fn archive_game(
        db: &D1Database,
        record: &NewGameRecord,
        created_at: i64,
    ) -> Result<Option<RatingChangesDto>> {
        let light = fetch_user(db, record.light_user_id).await?;
        let dark = fetch_user(db, record.dark_user_id).await?;
        let plan = plan_game_end(record, light.as_ref(), dark.as_ref());

        let mut statements = Vec::with_capacity(plan.updates.len() + 1);
        for u in &plan.updates {
            statements.push(update_statement(db, u)?);
        }
        statements.push(insert_statement(db, record, &plan, created_at)?);
        db.batch(statements).await?;
        Ok(plan.rating_changes)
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
