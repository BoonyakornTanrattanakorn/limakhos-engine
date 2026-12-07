//! Worker HTTP routes (wasm32 only).
//!
//! OWNERSHIP: api agent. Phase A provides the router skeleton, `/api/health` and the JSON helpers.
//! Each endpoint below is its own function so agents can fill them in without touching each other.
//! Endpoint contract: `docs/cloudflare-migration.md` ("Endpoints").

use crate::types::{ErrorBody, HealthResponse};
use worker::{Context, Env, Method, Request, Response, Result};

/// JSON error response `{ "error": msg }` with the given status.
pub fn json_error(status: u16, msg: impl Into<String>) -> Result<Response> {
    Ok(Response::from_json(&ErrorBody { error: msg.into() })?.with_status(status))
}

fn not_implemented(what: &str) -> Result<Response> {
    json_error(501, format!("{what} not implemented yet"))
}

/// Extract `Authorization: Bearer <token>` (case-insensitive scheme), like makhos-server.
pub fn bearer_token(req: &Request) -> Option<String> {
    let v = req.headers().get("Authorization").ok().flatten()?;
    let v = v.trim();
    v.strip_prefix("Bearer ")
        .or_else(|| v.strip_prefix("bearer "))
        .map(|t| t.trim().to_string())
}

/// Entry point called from `lib.rs`.
pub async fn handle(req: Request, env: Env, ctx: Context) -> Result<Response> {
    let path = req.path();
    let method = req.method();
    let segs: Vec<&str> = path.trim_matches('/').split('/').collect();
    match (method, segs.as_slice()) {
        (Method::Get, ["api", "health"]) => health(),
        (Method::Post, ["api", "auth", "google"]) => auth_google(req, env, ctx).await,
        (Method::Get, ["api", "auth", "me"]) => auth_me(req, env).await,
        (Method::Post, ["api", "auth", "logout"]) => auth_logout(req, env).await,
        (Method::Get, ["api", "lobby"]) => lobby(req, env).await,
        (Method::Get, ["api", "leaderboard"]) => leaderboard(req, env).await,
        (Method::Get, ["api", "games"]) => list_games(req, env).await,
        (Method::Get, ["api", "games", id, "pdn"]) => game_pdn(id, env).await,
        (Method::Get, ["api", "rooms"]) => list_rooms(env).await,
        (Method::Post, ["api", "rooms"]) => create_room(req, env).await,
        (Method::Get, ["ws", "room", id]) => ws_room(req, env, id).await,
        _ => json_error(404, "Not found"),
    }
}

// ---- Phase A (done) -------------------------------------------------------------------------

fn health() -> Result<Response> {
    Response::from_json(&HealthResponse {
        status: "ok".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
    })
}

// ---- To implement (api agent) ---------------------------------------------------------------

/// `POST /api/auth/google` — uses `auth::verify_google_id_token`, `db::*`, `validate::*`.
async fn auth_google(_req: Request, _env: Env, _ctx: Context) -> Result<Response> {
    not_implemented("POST /api/auth/google")
}

/// `GET /api/auth/me`.
async fn auth_me(_req: Request, _env: Env) -> Result<Response> {
    not_implemented("GET /api/auth/me")
}

/// `POST /api/auth/logout`.
async fn auth_logout(_req: Request, _env: Env) -> Result<Response> {
    not_implemented("POST /api/auth/logout")
}

/// `GET /api/lobby` — one call: `{rooms (LobbyDO), leaderboard, recent_games, user}`.
async fn lobby(_req: Request, _env: Env) -> Result<Response> {
    not_implemented("GET /api/lobby")
}

/// `GET /api/leaderboard?limit=` (default 50, clamp 1..=100).
async fn leaderboard(_req: Request, _env: Env) -> Result<Response> {
    not_implemented("GET /api/leaderboard")
}

/// `GET /api/games?limit=` (default 25, clamp 1..=100).
async fn list_games(_req: Request, _env: Env) -> Result<Response> {
    not_implemented("GET /api/games")
}

/// `GET /api/games/:id/pdn` -> `GameDetail` or 404.
async fn game_pdn(_id: &str, _env: Env) -> Result<Response> {
    not_implemented("GET /api/games/:id/pdn")
}

/// `GET /api/rooms` -> `RoomsResponse` from LobbyDO `LOBBY_ROOMS_PATH`.
async fn list_rooms(_env: Env) -> Result<Response> {
    not_implemented("GET /api/rooms")
}

/// `POST /api/rooms` -> 201 `CreateRoomResult` (forward a `LobbyCreateRequest` to LobbyDO).
async fn create_room(_req: Request, _env: Env) -> Result<Response> {
    not_implemented("POST /api/rooms")
}

/// `GET /ws/room/:id?token=&name=&role=` — resolve session user from D1, forward the upgrade to
/// `RoomDO` (`ROOM.id_from_name(id)`) with header `types::USER_HEADER` (JSON `UserRecord`).
async fn ws_room(_req: Request, _env: Env, _id: &str) -> Result<Response> {
    not_implemented("GET /ws/room/:id")
}
