//! Worker HTTP routes (wasm32 only).
//!
//! OWNERSHIP: api agent. Endpoint contract: `docs/cloudflare-migration.md` ("Endpoints").
//! Logic lives in pure modules (`auth`, `validate`, `types`); this file only translates between
//! `worker::*` and them. Every D1 / Durable Object call here counts against the Free plan, so
//! each endpoint makes the minimum number of calls (guests never touch D1 on `/ws/room/:id`).

use crate::auth::{self, VerifyError};
use crate::db::{self, CreateUser};
use crate::types::{
    AuthResponse, CreateRoomRequest, CreateRoomResult, ErrorBody, GameSummary, GamesResponse,
    GoogleAuthRequest, HealthResponse, LeaderboardResponse, LobbyCreateRequest, LobbyResponse,
    MeResponse, NeedsUsernameResponse, RoomSummary, RoomsResponse, UserRecord, LOBBY_CREATE_PATH,
    LOBBY_ROOMS_PATH, USER_HEADER,
};
use crate::validate::{generate_session_token, is_valid_room_id, validate_username, SESSION_TTL_SECS};
use std::future::Future;
use std::task::Poll;
use worker::wasm_bindgen::JsValue;
use worker::{
    console_error, Context, D1Database, Env, Headers, Method, Request, RequestInit, Response,
    Result, Stub,
};

/// Rows shown on the lobby page / default list sizes (same as the old client calls).
const LOBBY_LEADERBOARD_LIMIT: usize = 20;
const LOBBY_GAMES_LIMIT: usize = 15;
const DEFAULT_LEADERBOARD_LIMIT: usize = 50;
const DEFAULT_GAMES_LIMIT: usize = 25;
const MAX_LIMIT: usize = 100;

const LOBBY_OBJECT_NAME: &str = "lobby";
/// Host part of internal Durable Object URLs; only the path matters.
const DO_ORIGIN: &str = "https://do";

/// JSON error response `{ "error": msg }` with the given status.
pub fn json_error(status: u16, msg: impl Into<String>) -> Result<Response> {
    Ok(Response::from_json(&ErrorBody { error: msg.into() })?.with_status(status))
}

/// Extract `Authorization: Bearer <token>` (case-insensitive scheme), like makhos-server.
pub fn bearer_token(req: &Request) -> Option<String> {
    let v = req.headers().get("Authorization").ok().flatten()?;
    let v = v.trim();
    v.strip_prefix("Bearer ")
        .or_else(|| v.strip_prefix("bearer "))
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
}

// ---- CORS (same permissive policy as makhos-server: any origin) -------------------------------

fn add_cors(resp: &mut Response) {
    let h = resp.headers_mut();
    // Immutable responses (none expected here) are simply left as they are.
    let _ = h.set("Access-Control-Allow-Origin", "*");
    let _ = h.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    let _ = h.set("Access-Control-Allow-Headers", "Authorization, Content-Type");
}

fn preflight() -> Result<Response> {
    let mut resp = Response::empty()?.with_status(204);
    add_cors(&mut resp);
    let _ = resp.headers_mut().set("Access-Control-Max-Age", "86400");
    Ok(resp)
}

// ---- Entry point -------------------------------------------------------------------------------

/// Entry point called from `lib.rs`.
pub async fn handle(req: Request, env: Env, ctx: Context) -> Result<Response> {
    if req.method() == Method::Options {
        return preflight();
    }
    let is_ws = req.path().starts_with("/ws/");
    let mut resp = match route(req, env, ctx).await {
        Ok(r) => r,
        Err(e) => {
            console_error!("unhandled error: {e}");
            json_error(500, "Internal server error")?
        }
    };
    if !is_ws {
        add_cors(&mut resp);
    }
    Ok(resp)
}

async fn route(req: Request, env: Env, ctx: Context) -> Result<Response> {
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

fn health() -> Result<Response> {
    Response::from_json(&HealthResponse {
        status: "ok".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
    })
}

// ---- Small helpers -----------------------------------------------------------------------------

/// Poll two futures concurrently and return both outputs (no extra crate needed).
async fn join2<A: Future, B: Future>(a: A, b: B) -> (A::Output, B::Output) {
    let mut a = Box::pin(a);
    let mut b = Box::pin(b);
    let (mut ra, mut rb) = (None, None);
    std::future::poll_fn(|cx| {
        if ra.is_none() {
            if let Poll::Ready(v) = a.as_mut().poll(cx) {
                ra = Some(v);
            }
        }
        if rb.is_none() {
            if let Poll::Ready(v) = b.as_mut().poll(cx) {
                rb = Some(v);
            }
        }
        if ra.is_some() && rb.is_some() {
            Poll::Ready(())
        } else {
            Poll::Pending
        }
    })
    .await;
    (ra.expect("join2 left"), rb.expect("join2 right"))
}

/// `?limit=` clamped to `1..=100` (like makhos-server), `default` when absent or unparsable.
fn query_limit(req: &Request, default: usize) -> usize {
    req.url()
        .ok()
        .and_then(|u| {
            u.query_pairs()
                .find(|(k, _)| k == "limit")
                .and_then(|(_, v)| v.parse::<usize>().ok())
        })
        .unwrap_or(default)
        .clamp(1, MAX_LIMIT)
}

fn query_param(req: &Request, key: &str) -> Option<String> {
    req.url()
        .ok()?
        .query_pairs()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.into_owned())
        .filter(|v| !v.trim().is_empty())
}

/// Resolve an optional session token to its user. A missing / blank token is a guest (`None`); an
/// unknown or expired token also yields `None`, so callers that must not silently downgrade to a
/// guest (the WebSocket upgrade) check for a supplied token themselves.
async fn user_for_token(db: &D1Database, token: Option<&str>) -> Result<Option<UserRecord>> {
    match token {
        Some(t) if !t.trim().is_empty() => db::get_user_by_session(db, t.trim()).await,
        _ => Ok(None),
    }
}

async fn issue_session(db: &D1Database, user: UserRecord) -> Result<AuthResponse> {
    let token = generate_session_token();
    db::create_session(db, user.id, &token, SESSION_TTL_SECS).await?;
    Ok(AuthResponse { token, user })
}

fn lobby_stub(env: &Env) -> Result<Stub> {
    env.durable_object("LOBBY")?
        .id_from_name(LOBBY_OBJECT_NAME)?
        .get_stub()
}

fn do_url(path: &str) -> String {
    format!("{DO_ORIGIN}{path}")
}

async fn lobby_rooms(env: &Env) -> Result<Vec<RoomSummary>> {
    let stub = lobby_stub(env)?;
    let mut resp = stub.fetch_with_str(&do_url(LOBBY_ROOMS_PATH)).await?;
    if resp.status_code() != 200 {
        return Err(worker::Error::RustError(format!(
            "LobbyDO {LOBBY_ROOMS_PATH} returned {}",
            resp.status_code()
        )));
    }
    Ok(resp.json::<RoomsResponse>().await?.rooms)
}

// ---- Auth --------------------------------------------------------------------------------------

/// `POST /api/auth/google`
///
/// * known `sub` -> `200 {token, user}`
/// * unknown `sub`, no username -> `200 {needs_username: true, suggested_username}`
/// * unknown `sub`, valid free username -> `201 {token, user}`; taken -> `409`
async fn auth_google(mut req: Request, env: Env, _ctx: Context) -> Result<Response> {
    let body: GoogleAuthRequest = match req.json().await {
        Ok(b) => b,
        Err(_) => return json_error(400, "Invalid request body"),
    };

    let identity = match auth::verify_google_id_token(&env, &body.credential).await {
        Ok(i) => i,
        Err(VerifyError::Invalid(msg)) => return json_error(401, msg),
        Err(VerifyError::Internal(msg)) => {
            console_error!("google sign-in unavailable: {msg}");
            return json_error(500, "Sign-in is temporarily unavailable");
        }
    };

    let db = db::database(&env)?;
    if let Some(user) = db::get_user_by_google_sub(&db, &identity.sub).await? {
        return Ok(Response::from_json(&issue_session(&db, user).await?)?);
    }

    // First sign-in with this Google account.
    let requested = body.username.as_deref().map(str::trim).filter(|u| !u.is_empty());
    let Some(requested) = requested else {
        let mut entropy = [0u8; 12];
        getrandom::getrandom(&mut entropy).map_err(|e| worker::Error::RustError(e.to_string()))?;
        let entropies: Vec<u32> = entropy
            .chunks(4)
            .map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]]))
            .collect();
        let candidates = auth::username_candidates(identity.name.as_deref(), &entropies);
        let taken = db::taken_usernames(&db, &candidates).await?;
        let suggested = auth::pick_free_username(&candidates, &taken)
            .unwrap_or_else(|| format!("player{:04}", entropies[0] % 10_000));
        return Response::from_json(&NeedsUsernameResponse {
            needs_username: true,
            suggested_username: suggested,
        });
    };

    let username = match validate_username(requested) {
        Ok(u) => u,
        Err(msg) => return json_error(400, msg),
    };
    match db::create_user(&db, &identity.sub, &username).await? {
        CreateUser::Created(user) => {
            Ok(Response::from_json(&issue_session(&db, user).await?)?.with_status(201))
        }
        CreateUser::UsernameTaken => json_error(409, format!("Username '{username}' is already taken")),
        CreateUser::SubExists => match db::get_user_by_google_sub(&db, &identity.sub).await? {
            // Lost a sign-in race against ourselves (double click): just log in.
            Some(user) => Response::from_json(&issue_session(&db, user).await?),
            None => json_error(409, "Account already exists, please try again"),
        },
    }
}

/// `GET /api/auth/me`
async fn auth_me(req: Request, env: Env) -> Result<Response> {
    let Some(token) = bearer_token(&req) else {
        return json_error(401, "Missing Bearer token");
    };
    let db = db::database(&env)?;
    match db::get_user_by_session(&db, &token).await? {
        Some(user) => Response::from_json(&MeResponse { user }),
        None => json_error(401, "Invalid or expired session token"),
    }
}

/// `POST /api/auth/logout` — idempotent; always `200 {"ok": true}`.
async fn auth_logout(req: Request, env: Env) -> Result<Response> {
    if let Some(token) = bearer_token(&req) {
        db::delete_session(&db::database(&env)?, &token).await?;
    }
    Response::from_json(&serde_json::json!({ "ok": true }))
}

// ---- Lobby / lists -----------------------------------------------------------------------------

/// `GET /api/lobby` — one call: `{rooms (LobbyDO), leaderboard, recent_games, user}`. The D1
/// queries and the LobbyDO call run concurrently; if LobbyDO fails the room list degrades to empty.
async fn lobby(req: Request, env: Env) -> Result<Response> {
    let db = db::database(&env)?;
    let token = bearer_token(&req);
    let rooms_fut = async {
        lobby_rooms(&env).await.unwrap_or_else(|e| {
            console_error!("lobby rooms unavailable: {e}");
            Vec::new()
        })
    };
    let ((rooms, leaderboard), (recent_games, user)) = join2(
        join2(rooms_fut, db::leaderboard(&db, LOBBY_LEADERBOARD_LIMIT)),
        join2(
            db::list_recent_games(&db, LOBBY_GAMES_LIMIT),
            user_for_token(&db, token.as_deref()),
        ),
    )
    .await;
    Response::from_json(&LobbyResponse {
        rooms,
        leaderboard: leaderboard?,
        recent_games: recent_games?,
        user: user?,
    })
}

/// `GET /api/leaderboard?limit=` (default 50, clamp 1..=100).
async fn leaderboard(req: Request, env: Env) -> Result<Response> {
    let limit = query_limit(&req, DEFAULT_LEADERBOARD_LIMIT);
    let players = db::leaderboard(&db::database(&env)?, limit).await?;
    Response::from_json(&LeaderboardResponse { players })
}

/// `GET /api/games?limit=` (default 25, clamp 1..=100).
async fn list_games(req: Request, env: Env) -> Result<Response> {
    let limit = query_limit(&req, DEFAULT_GAMES_LIMIT);
    let games: Vec<GameSummary> = db::list_recent_games(&db::database(&env)?, limit).await?;
    Response::from_json(&GamesResponse { games })
}

/// `GET /api/games/:id/pdn` -> `GameDetail` or 404.
async fn game_pdn(id: &str, env: Env) -> Result<Response> {
    match db::get_game_pdn(&db::database(&env)?, id).await? {
        Some(detail) => Response::from_json(&detail),
        None => json_error(404, format!("Game '{id}' not found")),
    }
}

// ---- Rooms -------------------------------------------------------------------------------------

/// `GET /api/rooms` -> `RoomsResponse` from LobbyDO.
async fn list_rooms(env: Env) -> Result<Response> {
    match lobby_rooms(&env).await {
        Ok(rooms) => Response::from_json(&RoomsResponse { rooms }),
        Err(e) => {
            console_error!("list rooms failed: {e}");
            json_error(502, "Lobby unavailable")
        }
    }
}

/// `POST /api/rooms` -> 201 `CreateRoomResult` (forwards a `LobbyCreateRequest` to LobbyDO).
async fn create_room(mut req: Request, env: Env) -> Result<Response> {
    let token = bearer_token(&req);
    let body: CreateRoomRequest = match req.json().await {
        Ok(b) => b,
        Err(_) => return json_error(400, "Invalid request body"),
    };
    // Validate before touching D1 / the Durable Object: bad input costs nothing.
    let user = match &token {
        Some(_) => user_for_token(&db::database(&env)?, token.as_deref()).await?,
        None => None,
    };
    let lobby_req: LobbyCreateRequest = match body.into_lobby_request(user) {
        Ok(r) => r,
        Err(msg) => return json_error(400, msg),
    };

    let headers = Headers::new();
    headers.set("Content-Type", "application/json")?;
    let mut init = RequestInit::new();
    init.with_method(Method::Post)
        .with_headers(headers)
        .with_body(Some(JsValue::from_str(&serde_json::to_string(&lobby_req)?)));
    let do_req = Request::new_with_init(&do_url(LOBBY_CREATE_PATH), &init)?;

    let mut resp = lobby_stub(&env)?.fetch_with_request(do_req).await?;
    let status = resp.status_code();
    if !(200..300).contains(&status) {
        let message = resp
            .json::<ErrorBody>()
            .await
            .map(|b| b.error)
            .unwrap_or_else(|_| "Could not create room".to_string());
        // Client mistakes pass through; anything else is our problem.
        let status = if (400..500).contains(&status) { status } else { 502 };
        return json_error(status, message);
    }
    let result: CreateRoomResult = resp.json().await?;
    Ok(Response::from_json(&result)?.with_status(201))
}

/// `GET /ws/room/:id?token=&name=&role=` — resolve the session user, forward the upgrade to the
/// room's Durable Object with `USER_HEADER` (JSON `UserRecord`; any client-supplied value is
/// stripped), and return its response untouched (so an unknown room's 404 flows through).
async fn ws_room(req: Request, env: Env, id: &str) -> Result<Response> {
    let is_upgrade = req
        .headers()
        .get("Upgrade")?
        .map(|v| v.eq_ignore_ascii_case("websocket"))
        .unwrap_or(false);
    if !is_upgrade {
        return json_error(426, "Expected WebSocket upgrade");
    }
    if !is_valid_room_id(id) {
        return json_error(404, format!("Room '{id}' not found"));
    }

    let token = query_param(&req, "token").or_else(|| bearer_token(&req));
    let user = match &token {
        Some(_) => user_for_token(&db::database(&env)?, token.as_deref()).await?,
        None => None,
    };
    if token.is_some() && user.is_none() {
        // A token was supplied but does not resolve (expired, logged out, forged): do not let the
        // client silently play on as a guest; it must sign in again.
        return json_error(401, "Invalid or expired session token");
    }

    let mut fwd = req.clone_mut()?;
    {
        let headers = fwd.headers_mut()?;
        headers.delete(USER_HEADER)?;
        if let Some(user) = &user {
            headers.set(USER_HEADER, &serde_json::to_string(user)?)?;
        }
    }
    let stub = env.durable_object("ROOM")?.id_from_name(id)?.get_stub()?;
    stub.fetch_with_request(fwd).await
}
