//! D1 queries (wasm32 only). Binding name: `DB` (see `wrangler.toml`).
//!
//! OWNERSHIP: api agent (everything except the game-end batch, which lives in `game_store.rs`).
//! Port from `crates/makhos-server/src/db.rs`. Timestamps are unix **seconds** like makhos-server.
//! Schema: `migrations/0001_init.sql` (`users.google_sub` is never returned in `UserRecord`).

#![allow(unused_variables)]

use crate::types::{GameDetail, GameSummary, UserRecord};
use worker::{D1Database, Env, Result};

pub const DB_BINDING: &str = "DB";

pub fn database(env: &Env) -> Result<D1Database> {
    env.d1(DB_BINDING)
}

/// Look up a user by Google `sub`.
pub async fn get_user_by_google_sub(db: &D1Database, sub: &str) -> Result<Option<UserRecord>> {
    todo!("api agent")
}

/// Insert a user (rating defaults from `Glicko2Rating::default()`); `Ok(None)` if the username is taken.
pub async fn create_user(db: &D1Database, google_sub: &str, username: &str) -> Result<Option<UserRecord>> {
    todo!("api agent")
}

pub async fn username_taken(db: &D1Database, username: &str) -> Result<bool> {
    todo!("api agent")
}

pub async fn create_session(db: &D1Database, user_id: i64, token: &str, ttl_secs: i64) -> Result<()> {
    todo!("api agent")
}

/// Resolve a non-expired session token to its user.
pub async fn get_user_by_session(db: &D1Database, token: &str) -> Result<Option<UserRecord>> {
    todo!("api agent")
}

pub async fn delete_session(db: &D1Database, token: &str) -> Result<()> {
    todo!("api agent")
}

pub async fn leaderboard(db: &D1Database, limit: usize) -> Result<Vec<UserRecord>> {
    todo!("api agent")
}

pub async fn list_recent_games(db: &D1Database, limit: usize) -> Result<Vec<GameSummary>> {
    todo!("api agent")
}

pub async fn get_game_pdn(db: &D1Database, game_id: &str) -> Result<Option<GameDetail>> {
    todo!("api agent")
}
