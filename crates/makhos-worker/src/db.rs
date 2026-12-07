//! D1 queries (wasm32 only). Binding name: `DB` (see `wrangler.toml`).
//!
//! OWNERSHIP: api agent (everything except the game-end batch, which lives in `game_store.rs`).
//! Ported from `crates/makhos-server/src/db.rs`. Timestamps are unix **seconds** like makhos-server.
//! Schema: `migrations/0001_init.sql` (`users.google_sub` is never returned in `UserRecord`).
//!
//! Integers are bound as JS numbers (`f64`, exact below 2^53) because `D1Type::Integer` is `i32`.
//! `LIMIT` values are inlined (they are clamped `usize`s, never user text) so SQLite never sees a
//! float where it wants an integer.

use crate::glicko2::Glicko2Rating;
use crate::types::{GameDetail, GameSummary, UserRecord};
use serde::Deserialize;
use worker::wasm_bindgen::JsValue;
use worker::{D1Database, Date, Env, Result};

pub const DB_BINDING: &str = "DB";

const USER_COLS: &str =
    "id, username, rating, rd, volatility, games_played, wins, losses, draws, created_at";
const USER_COLS_U: &str = "u.id, u.username, u.rating, u.rd, u.volatility, u.games_played, \
     u.wins, u.losses, u.draws, u.created_at";
const GAME_COLS: &str = "id, light_user_id, dark_user_id, light_name, dark_name, time_control, \
     rated, result, reason, moves_count, light_rating_before, light_rating_after, \
     dark_rating_before, dark_rating_after, created_at";

pub fn database(env: &Env) -> Result<D1Database> {
    env.d1(DB_BINDING)
}

/// Current unix time in seconds.
pub fn now_secs() -> i64 {
    (Date::now().as_millis() / 1000) as i64
}

fn num(v: i64) -> JsValue {
    JsValue::from_f64(v as f64)
}

fn text(v: &str) -> JsValue {
    JsValue::from_str(v)
}

/// Look up a user by Google `sub`.
pub async fn get_user_by_google_sub(db: &D1Database, sub: &str) -> Result<Option<UserRecord>> {
    db.prepare(format!("SELECT {USER_COLS} FROM users WHERE google_sub = ?1"))
        .bind(&[text(sub)])?
        .first::<UserRecord>(None)
        .await
}

/// Result of [`create_user`].
#[derive(Debug)]
pub enum CreateUser {
    Created(UserRecord),
    /// The username (case-insensitive) is already in use.
    UsernameTaken,
    /// Another request created this Google account first (sign-in race); the caller should log in.
    SubExists,
}

/// Insert a user (rating defaults from `Glicko2Rating::default()`).
pub async fn create_user(db: &D1Database, google_sub: &str, username: &str) -> Result<CreateUser> {
    let def = Glicko2Rating::default();
    let stmt = db
        .prepare(format!(
            "INSERT INTO users (google_sub, username, rating, rd, volatility, created_at) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6) RETURNING {USER_COLS}"
        ))
        .bind(&[
            text(google_sub),
            text(username),
            JsValue::from_f64(def.rating),
            JsValue::from_f64(def.rd),
            JsValue::from_f64(def.volatility),
            num(now_secs()),
        ])?;
    match stmt.first::<UserRecord>(None).await {
        Ok(Some(user)) => Ok(CreateUser::Created(user)),
        Ok(None) => Err(worker::Error::RustError("inserted user missing".into())),
        Err(e) => {
            let msg = e.to_string();
            if msg.contains("UNIQUE constraint failed") {
                if msg.contains("google_sub") {
                    Ok(CreateUser::SubExists)
                } else {
                    Ok(CreateUser::UsernameTaken)
                }
            } else {
                Err(e)
            }
        }
    }
}

/// Which of `candidates` are already taken (returned lower-cased). One query for all candidates.
pub async fn taken_usernames(db: &D1Database, candidates: &[String]) -> Result<Vec<String>> {
    if candidates.is_empty() {
        return Ok(Vec::new());
    }
    #[derive(Deserialize)]
    struct Row {
        username: String,
    }
    let placeholders = (1..=candidates.len())
        .map(|i| format!("?{i}"))
        .collect::<Vec<_>>()
        .join(", ");
    let binds: Vec<JsValue> = candidates.iter().map(|c| text(c)).collect();
    let rows = db
        .prepare(format!("SELECT username FROM users WHERE username IN ({placeholders})"))
        .bind(&binds)?
        .all()
        .await?
        .results::<Row>()?;
    Ok(rows.into_iter().map(|r| r.username.to_ascii_lowercase()).collect())
}

/// Store a session. Expired sessions of the same user are purged in the same round trip.
pub async fn create_session(db: &D1Database, user_id: i64, token: &str, ttl_secs: i64) -> Result<()> {
    let now = now_secs();
    let purge = db
        .prepare("DELETE FROM sessions WHERE user_id = ?1 AND expires_at <= ?2")
        .bind(&[num(user_id), num(now)])?;
    let insert = db
        .prepare("INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?1, ?2, ?3, ?4)")
        .bind(&[text(token), num(user_id), num(now), num(now + ttl_secs)])?;
    db.batch(vec![purge, insert]).await?;
    Ok(())
}

/// Resolve a non-expired session token to its user (expired sessions are treated as absent).
pub async fn get_user_by_session(db: &D1Database, token: &str) -> Result<Option<UserRecord>> {
    db.prepare(format!(
        "SELECT {USER_COLS_U} FROM sessions s JOIN users u ON u.id = s.user_id \
         WHERE s.token = ?1 AND s.expires_at > ?2"
    ))
    .bind(&[text(token), num(now_secs())])?
    .first::<UserRecord>(None)
    .await
}

pub async fn delete_session(db: &D1Database, token: &str) -> Result<()> {
    db.prepare("DELETE FROM sessions WHERE token = ?1")
        .bind(&[text(token)])?
        .run()
        .await?;
    Ok(())
}

pub async fn leaderboard(db: &D1Database, limit: usize) -> Result<Vec<UserRecord>> {
    db.prepare(format!(
        "SELECT {USER_COLS} FROM users ORDER BY rating DESC, games_played DESC, id ASC LIMIT {limit}"
    ))
    .all()
    .await?
    .results::<UserRecord>()
}

/// A `games` row; D1 returns `rated` as 0/1.
#[derive(Deserialize)]
struct GameRow {
    id: String,
    light_user_id: Option<i64>,
    dark_user_id: Option<i64>,
    light_name: String,
    dark_name: String,
    time_control: String,
    rated: i64,
    result: String,
    reason: String,
    moves_count: i64,
    light_rating_before: Option<f64>,
    light_rating_after: Option<f64>,
    dark_rating_before: Option<f64>,
    dark_rating_after: Option<f64>,
    created_at: i64,
    /// Only selected by [`get_game_pdn`].
    #[serde(default)]
    pdn: Option<String>,
}

impl From<GameRow> for GameSummary {
    fn from(r: GameRow) -> Self {
        GameSummary {
            id: r.id,
            light_user_id: r.light_user_id,
            dark_user_id: r.dark_user_id,
            light_name: r.light_name,
            dark_name: r.dark_name,
            time_control: r.time_control,
            rated: r.rated != 0,
            result: r.result,
            reason: r.reason,
            moves_count: r.moves_count,
            light_rating_before: r.light_rating_before,
            light_rating_after: r.light_rating_after,
            dark_rating_before: r.dark_rating_before,
            dark_rating_after: r.dark_rating_after,
            created_at: r.created_at,
        }
    }
}

pub async fn list_recent_games(db: &D1Database, limit: usize) -> Result<Vec<GameSummary>> {
    let rows = db
        .prepare(format!(
            "SELECT {GAME_COLS} FROM games ORDER BY created_at DESC, rowid DESC LIMIT {limit}"
        ))
        .all()
        .await?
        .results::<GameRow>()?;
    Ok(rows.into_iter().map(GameSummary::from).collect())
}

pub async fn get_game_pdn(db: &D1Database, game_id: &str) -> Result<Option<GameDetail>> {
    let row = db
        .prepare(format!("SELECT {GAME_COLS}, pdn FROM games WHERE id = ?1"))
        .bind(&[text(game_id)])?
        .first::<GameRow>(None)
        .await?;
    Ok(row.map(|mut r| {
        let pdn = r.pdn.take().unwrap_or_default();
        GameDetail {
            summary: r.into(),
            pdn,
        }
    }))
}
