# Cloudflare Workers (Free plan) backend — migration spec

Branch: `feat/cloudflare-workers`. This file is the single source of truth for the agents doing the port.
`crates/makhos-server` (Axum + SQLite) stays in the repo untouched as the reference implementation;
the new backend is `crates/makhos-worker`.

## Free-plan constraints that shape the design

| Limit (per day, resets 00:00 UTC) | Value | Design consequence |
|---|---|---|
| Worker requests | 100,000 | Static assets are free; merge lobby calls into one `/api/lobby` |
| Durable Object requests | 100,000 | Incoming WS messages count 20:1, outgoing free; no app-level keepalive pings |
| DO SQLite rows written | 100,000 | Tightest limit. One row per move; `setAlarm` = 1 row write, so set alarms only when needed |
| DO duration | 13,000 GB-s | **Must use WebSocket Hibernation** (`state.accept_web_socket`), never `ws.accept()` in a DO |
| D1 rows read / written | 5M / 100k | Fine |
| CPU per invocation | 10 ms | No password hashing (Google sign-in). Move validation via `makhos-core` is microseconds |
| Worker bundle | 3 MB compressed | Only `makhos-core` + serde; never pull `makhos-engine` / `makhos-tb` |

Free plan only allows **SQLite-backed** Durable Objects (`new_sqlite_classes` migration).

## Architecture

```
browser ──static──▶ Workers Static Assets (web/dist, free)
browser ──/api/*──▶ Worker (crates/makhos-worker, workers-rs)
                     ├─ D1 "DB": users, sessions, games
                     ├─ LobbyDO (singleton, idFromName("lobby")): matchmaking queue + open room list
                     └─ RoomDO (idFromName(room_id)): one per game, hibernating WebSockets
browser ──/ws/room/:id──▶ Worker ──(upgrade forwarded)──▶ RoomDO
```

- Rust, `worker` crate (workers-rs), built with `worker-build`. Config in `crates/makhos-worker/wrangler.toml`.
- Pure game/room logic lives in modules with **no `worker` dependency** so it is unit-testable natively
  (`cargo test`). Only thin glue modules touch `worker::*`.
- `cargo test --workspace` and the existing CI must stay green.

## Wire protocol — unchanged from makhos-server

REST and WS JSON shapes are copied from `crates/makhos-server/src/{routes.rs,room.rs,db.rs}`
(`RoomSummary`, `RoomStateSnapshot`, `WsClientMessage`, `WsServerMessage`, `CreateRoomResult`,
`UserRecord`, `GameSummary`, `GameDetail`). The web client must keep working with minimal change.
Shared DTOs live in `crates/makhos-worker/src/types.rs`.

### Endpoints

| Method/path | Notes |
|---|---|
| `GET /api/health` | `{status, version}` |
| `POST /api/auth/google` | body `{credential, username?}`. Verifies Google ID token. Known `sub` → `200 {token, user}`. Unknown `sub` without username → `200 {needs_username: true, suggested_username}`. Unknown `sub` with valid free username → `201 {token, user}`. Username taken → `409`. |
| `GET /api/auth/me` | Bearer token → `{user}` |
| `POST /api/auth/logout` | deletes the session |
| `GET /api/lobby` | **new**: `{rooms, leaderboard, recent_games, user}` (`user` null without valid Bearer). Replaces health+me+rooms+leaderboard+games on the client |
| `GET /api/leaderboard`, `GET /api/games`, `GET /api/games/:id/pdn`, `GET /api/rooms`, `POST /api/rooms` | same as makhos-server |
| `GET /ws/room/:id?token=&name=&role=` | Worker resolves the session user from D1, forwards the upgrade to RoomDO with header `X-Limakhos-User` (JSON `UserRecord`, absent for guests). RoomDO never trusts this header from anywhere but the Worker (the DO is not publicly routable, so that holds). |
| `/api/register`, `/api/login`, `/api/tablebase` | **removed** |

### Google sign-in

- Frontend: Google Identity Services button (`https://accounts.google.com/gsi/client`), client ID from
  `VITE_GOOGLE_CLIENT_ID`. The returned `credential` (ID token, RS256 JWT) is POSTed to `/api/auth/google`.
- Worker verifies: RS256 signature against Google JWKS (`https://www.googleapis.com/oauth2/v3/certs`,
  cached per `Cache-Control` max-age via the Cache API), `iss ∈ {accounts.google.com, https://accounts.google.com}`,
  `aud == env.GOOGLE_CLIENT_ID`, `exp` in the future (60 s skew), `sub` present.
- Test hook: if env var `GOOGLE_JWKS_OVERRIDE` (a JWKS JSON string) is set, use it instead of fetching and
  accept issuer `limakhos-test`. Never set it in production `wrangler.toml`; only `.dev.vars` / test runs.
- Store only `google_sub`. No email, no real name. Username chosen by the user, validated exactly like
  `makhos-server/src/auth.rs::validate_username`.
- Session token: 32 random bytes hex (as today), 30-day TTL, stored in D1 `sessions`.

### D1 schema (`crates/makhos-worker/migrations/0001_init.sql`)

Same as `makhos-server/src/db.rs` except `users`: no `password_hash`; add `google_sub TEXT NOT NULL UNIQUE`.
Game end = one atomic `DB.batch([...])`: insert game + update both users' ratings/stats.

## Durable Objects

### RoomDO
- Created via an internal `POST /init` from LobbyDO with the room options; any other request to an
  uninitialised RoomDO → 404 (so `/ws/room/<random>` is rejected).
- Persists in DO SQLite: one `meta` row (options, seats, clocks, status, rating_changes, timestamps)
  and one row per move in `moves`. On wake, rebuild `GameState` by replaying moves with `makhos-core`.
- Clocks: store `clocks_ms` + `active_clock_started_at_ms` (wall-clock epoch ms, `Date.now()`), port
  `advance_clock_and_check_timeout`, increments, and flag logic from `makhos-server/src/room.rs`.
- **No ticker.** Flag detection: (a) every inbound message (`move`, `sync`, `resign`, join) runs the
  timeout check first; the web client sends `sync` when a displayed clock reaches 0; (b) an alarm at the
  side-to-move's flag time is set **only while a player seat has 0 connected sockets**, and cleared/reset
  when both are connected again.
- Cleanup alarm: finished rooms `deleteAll()` 1 h after finishing; waiting rooms that never started are
  deleted after 30 min (and removed from LobbyDO).
- Hibernation: `state.accept_web_socket(ws)`; per-socket role/name/user in `serialize_attachment`.
  Broadcast = iterate `state.get_websockets()`. Seat `connected` = count of live sockets with that role.
  Use `setWebSocketAutoResponse` for any `{"type":"ping"}` keepalive if feasible; otherwise answer `pong`.
- Game end: compute Glicko-2 (port `makhos-server/src/glicko2.rs`), D1 batch, set `rating_changes`,
  broadcast, notify LobbyDO that the room is no longer open.

### LobbyDO
- Holds open public rooms + matchmaking queue (keyed by time control, rated flag), mirroring
  `Hub::create_or_matchmake` / `list_rooms`. Calls RoomDO `/init` and a RoomDO `/join-reserved` (or the
  equivalent) when matching. RoomDO reports `started` / `finished` / `deleted` back so the list stays correct.
- Keep its state in DO SQLite or in memory + storage; it must survive eviction.
- `GET /rooms` lists only public, non-finished rooms (newest first, max 50); private rooms are reachable by link only.
  Notifications carry a `rev`; stale ones and anything after `finished`/`deleted` are ignored.
- Rated rooms never seat guests (they spectate). A finished game is only wiped after its D1 archive succeeded
  (retry alarm with back-off, give up after 24 h).

## Frontend changes (`web/`)
- Replace login/register form with the Google button + first-time username prompt; logout button.
- `refreshOnlineLobby` uses one `GET /api/lobby`.
- Send `sync` when the displayed clock of the side to move hits 0.
- Service worker must never cache `/api/*`, `/ws/*`, or `accounts.google.com`.
- `vite.config.ts` dev proxy points `/api` and `/ws` at `wrangler dev` (port 8787).

## Tests / CI
- Native unit tests for room logic, clocks, glicko, JWT claim checks, username validation.
- Integration: Node script (`crates/makhos-worker/tests/`) runs against `wrangler dev` (local D1 via
  `--local`), signs ID tokens with a test RSA key whose JWKS is in `GOOGLE_JWKS_OVERRIDE`, and ports the
  scenarios from `crates/makhos-server/tests/server_integration.rs` (private room game + PDN archive,
  matchmaking pairs two players, rated game updates ratings, timeout flag, resign, unknown room 404).
- CI job builds the worker and runs the integration script.

## Manual steps (owner)
1. Google Cloud: OAuth consent screen (External, scopes `openid`, `profile`), Web client ID with
   authorized JS origins: production domain, `https://<name>.<account>.workers.dev`, `http://localhost:5173`, `http://localhost:8787`.
2. `wrangler d1 create limakhos` → put the id in `wrangler.toml`; `wrangler d1 migrations apply limakhos --remote`.
3. Set `GOOGLE_CLIENT_ID` var and `VITE_GOOGLE_CLIENT_ID` at build time; `wrangler deploy`.
4. Dashboard alert at ~70 % of DO rows written / day.

## Expected usage (≈5 games/player/day)
~55 DO rows written per game → free tier holds ~1,800 games/day (~700 daily players). 50 daily players ≈ 7 %.
