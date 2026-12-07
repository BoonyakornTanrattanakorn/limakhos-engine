//! Limakhos Cloudflare Workers backend. See `docs/cloudflare-migration.md` (spec) and this
//! crate's `README.md` (commands + workers-rs API notes).
//!
//! # Module map and ownership
//!
//! Pure modules (no `worker` dependency, always compiled, `cargo test` natively):
//!
//! | module | status | purpose |
//! |---|---|---|
//! | [`types`] | done (Phase A) | wire DTOs + internal DO messages |
//! | [`glicko2`] | done (Phase A) | rating maths |
//! | [`validate`] | done (Phase A) | username validation, session token helpers |
//! | [`room_logic`] | stub (room agent) | pure room state machine: moves, clocks, flag, resign, snapshot |
//! | [`lobby_logic`] | stub (lobby agent) | pure matchmaking queue / open-room list |
//! | [`auth`] | stub (auth agent) | pure JWT claim checks + (wasm only) JWKS fetch / RS256 verify |
//! | [`game_store`] | stub (room agent) | pure rating-update plan + (wasm only) game-end D1 batch |
//!
//! wasm32-only glue (these modules `use worker::*`; not compiled natively):
//!
//! | module | status | purpose |
//! |---|---|---|
//! | `api` | stub (api agent) | Worker HTTP routes (`/api/*`, `/ws/*`) |
//! | `db` | stub (api agent) | D1 queries (users, sessions, games, leaderboard) |
//! | `room_do` | spike placeholder (room agent) | `RoomDO` Durable Object glue |
//! | `lobby_do` | stub (lobby agent) | `LobbyDO` Durable Object glue |

pub mod auth;
pub mod game_store;
pub mod glicko2;
pub mod lobby_logic;
pub mod room_logic;
pub mod types;
pub mod validate;

#[cfg(target_arch = "wasm32")]
pub mod api;
#[cfg(target_arch = "wasm32")]
pub mod db;
#[cfg(target_arch = "wasm32")]
pub mod lobby_do;
#[cfg(target_arch = "wasm32")]
pub mod room_do;

#[cfg(target_arch = "wasm32")]
pub use lobby_do::LobbyDO;
#[cfg(target_arch = "wasm32")]
pub use room_do::RoomDO;

/// Worker entry point. Routes `/api/*` and `/ws/*` to [`api::handle`]; everything else is served
/// by Workers Static Assets before the Worker runs (`run_worker_first` in `wrangler.toml`).
#[cfg(target_arch = "wasm32")]
#[worker::event(fetch)]
async fn fetch(
    req: worker::Request,
    env: worker::Env,
    ctx: worker::Context,
) -> worker::Result<worker::Response> {
    api::handle(req, env, ctx).await
}
