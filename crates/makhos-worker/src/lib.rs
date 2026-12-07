//! Limakhos Cloudflare Workers backend. See `docs/cloudflare-migration.md` (spec) and this
//! crate's `README.md` (commands + workers-rs API notes).
//!
//! # Module map
//!
//! Pure modules (no `worker` dependency, always compiled, `cargo test` natively):
//!
//! | module | status | purpose |
//! |---|---|---|
//! | [`types`] | done | wire DTOs (REST + WebSocket) and internal Worker/DO messages |
//! | [`glicko2`] | done | Glicko-2 rating maths |
//! | [`validate`] | done | username validation, session token helpers |
//! | [`room_logic`] | done | pure room state machine: seats, moves, clocks, flag, resign, snapshots, cleanup timing |
//! | [`lobby_logic`] | done | pure matchmaking queue and open-room list |
//! | [`auth`] | done | pure JWT claim checks and username suggestions; wasm only: JWKS fetch/cache and RS256 verification via WebCrypto |
//! | [`game_store`] | done | pure game-end plan (rating updates); wasm only: the atomic D1 `batch` that archives a game |
//!
//! wasm32-only glue (these modules `use worker::*`; not compiled natively):
//!
//! | module | status | purpose |
//! |---|---|---|
//! | `api` | done | Worker HTTP routes (`/api/*`) and the `/ws/room/:id` upgrade forwarder |
//! | `db` | done | D1 queries: users, sessions, leaderboard, games |
//! | `room_do` | done | `RoomDO`: one hibernating-WebSocket Durable Object per game, DO SQLite storage, alarms |
//! | `lobby_do` | done | `LobbyDO`: singleton matchmaking queue and open-room list |
//!
//! Integration tests live in `tests/integration.mjs` (see the crate `README.md`).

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
