# makhos-worker

Cloudflare Workers backend for Limakhos (Worker + Durable Objects + D1), written in Rust with
[workers-rs](https://github.com/cloudflare/workers-rs) `worker 0.9.0`. The spec is
`docs/cloudflare-migration.md`; `crates/makhos-server` is the reference implementation.

## Workspace arrangement

`crates/makhos-worker` is **excluded from the root cargo workspace** (`exclude` in the root
`Cargo.toml`) and has its own `[workspace]` + `Cargo.lock` + `target/`. Reasons: `worker 0.9` needs
`wasm-bindgen 0.2.130` (a different version than the web wasm build uses), and a separate lockfile
keeps the two from constraining each other. Consequences:

* `cargo test --workspace` at the repo root does **not** include this crate (and is unaffected by it).
* CI needs a separate step for the worker crate (see below).
* Pure modules are natively testable: the `worker` / `web-sys` deps are
  `[target.'cfg(target_arch = "wasm32")'.dependencies]`, and every glue module / item is
  `#[cfg(target_arch = "wasm32")]`. Natively the crate is just `makhos-core` + serde.

## Commands (run from `crates/makhos-worker`)

| Task | Command |
|---|---|
| Native unit tests (pure modules) | `cargo test` |
| Type-check the wasm glue quickly | `cargo check --target wasm32-unknown-unknown` |
| Build the worker (wasm + shim) | `worker-build --release` (or `npm run build`) -> `build/worker/shim.mjs` |
| Local dev server (port 8787) | `npx wrangler dev --local` (or `npm run dev`); builds via `[build] command`, rebuilds on `src/` changes (~1-2 min with wasm-opt) |
| Apply D1 migrations locally | `npx wrangler d1 migrations apply limakhos --local` |
| Bundle size / dry-run deploy | `npx wrangler deploy --dry-run --outdir build/dryrun` |
| Deploy | `npx wrangler deploy` (after D1 id is set, see `wrangler.toml` TODO) |

Prerequisites: Rust + `wasm32-unknown-unknown` target, `cargo install worker-build --locked`
(0.9.0, downloads `wasm-opt`/`esbuild` on first run), Node + `npm install` (pins `wrangler` 4.171.0;
npm 12 blocks install scripts, so `package.json` has an `allowScripts` entry for `esbuild` and
`workerd`; if `wrangler dev` fails to start the runtime run `npm rebuild workerd esbuild`).

Local secrets/vars: copy `.dev.vars.example` to `.dev.vars` (git-ignored).

CI suggestion: `cd crates/makhos-worker && cargo test && cargo check --target wasm32-unknown-unknown`,
then `worker-build --release` + the integration script (not written yet; `npm run test:integration`
is a placeholder).

Do **not** put `strip = true` in the cargo profile (worker-build README: it breaks later steps).
The release profile is `opt-level = "s"`, `lto = true`.

## Module map and ownership

Pure (native tests): `types` (done), `glicko2` (done), `validate` (done), `room_logic` (room agent),
`lobby_logic` (lobby agent), `auth` (pure claim checks done; `verify_google_id_token` is the auth
agent's), `game_store` (pure `plan_game_end` is the room agent's).
wasm32-only glue: `api`, `db` (api agent), `room_do`, `game_store::save_game` (room agent), `lobby_do`
(lobby agent). `lib.rs` has the `#[event(fetch)]` entry which calls `api::handle`.

Rule: anything with logic goes in a pure module that takes `now_ms` / ids as arguments; glue files
only translate between `worker::*` and those pure functions.

## Bundle size (skeleton, release, wasm-opt)

`wrangler deploy --dry-run`: **Total Upload 390.99 KiB / gzip 104.28 KiB** (wasm 352 KB + shim 48 KB)
vs the 3 MB compressed Free limit. This is the skeleton; `makhos-core` is mostly dead-stripped until
the room logic uses it, so expect growth, but there is a lot of headroom as long as
`makhos-engine` / `makhos-tb` are never added.

## workers-rs API notes (worker 0.9.0, verified in source and, where marked, at runtime)

Verified at runtime with `wrangler dev --local` (workerd 1.20261201.1): `/api/health`, DO SQLite
`exec`, hibernating WebSocket accept + attachment + broadcast + auto-response, DO alarm, RS256
WebCrypto verify. The DO spike lives in `src/room_do.rs`; `auth::verify_rs256` is in `src/auth.rs`.

General
* Entry: `#[worker::event(fetch)] async fn f(req: Request, env: Env, ctx: Context) -> Result<Response>`.
  Panic hook is installed by the crate (`init.rs`). Re-exports: `worker::{js_sys, wasm_bindgen, wasm_bindgen_futures, web_sys, worker_sys}`
  (use those instead of adding direct deps; the only direct dep is `web-sys` to enable `Crypto`/`SubtleCrypto`/`CryptoKey`).
* Env: `env.d1("DB")`, `env.durable_object("ROOM")`, `env.var("NAME")? .to_string()`, `env.secret(..)`.
* Request: `req.path()`, `req.method()`, `req.url()?` (a `url::Url`; `.query_pairs()`), `req.query::<T>()?`,
  `req.headers().get("X")?: Option<String>`, `req.headers_mut()?.set(k, v)?`, `req.json::<T>().await?` (needs `mut req`),
  `req.text()`. Response: `Response::from_json(&v)?.with_status(n)`, `Response::ok(s)`, `Response::error(msg, status)`,
  `Response::from_websocket(ws)`, `.with_headers(h)`. Time: `worker::Date::now().as_millis() -> u64` (epoch ms).
* Randomness: `getrandom 0.2` with feature `js` (used by `validate::generate_session_token`).

Durable Objects
* `#[durable_object] pub struct RoomDO { state: State, env: Env }` + `impl DurableObject for RoomDO`
  with `fn new(state: State, env: Env) -> Self` (sync) and `async fn fetch/alarm/websocket_message/websocket_close/websocket_error`
  (all take `&self`, so use `RefCell`/`Cell` for mutable in-memory state). Unimplemented handlers panic, so
  implement `websocket_*` and `alarm` for any class that uses them.
* Call a DO: `env.durable_object("ROOM")?.id_from_name(name)?.get_stub()?` (or `.get_by_name(name)?`), then
  `stub.fetch_with_request(req).await` / `stub.fetch_with_str(url)`. DO-internal request URLs may be any
  `https://do/<path>`; only the path matters. Use `Request::new_with_init(url, &RequestInit)` for JSON POSTs.
* **SQLite storage**: `let sql = state.storage().sql();`
  `sql.exec("SELECT ... WHERE a = ?", Some(vec![SqlStorageValue::from(1i64), "x".into()]))? -> SqlCursor`
  (pass `None` for no bindings; sync, no `.await`). Read: `cursor.to_array::<T>()? -> Vec<T>` (T: Deserialize,
  e.g. `serde_json::Value` or a struct), `cursor.one::<T>()?`, `cursor.rows_written()` / `rows_read()` (use these
  to watch the 100k rows/day budget). `SqlStorageValue` impls `From<i32/i64/f64/bool/&str/String/Vec<u8>/Option<T>>`.
  Integers are JS numbers: stay below 2^53 (epoch ms is fine). `sql.exec` for DDL runs on every wake, so use
  `CREATE TABLE IF NOT EXISTS`. `state.storage().delete_all().await?` wipes everything (cleanup). KV-style
  `storage().get/put/delete` also exist (async).
* **Hibernation**: `state.accept_web_socket(&pair.server)` (or `accept_websocket_with_tags(ws, &["light"])`) with
  `let pair = WebSocketPair::new()?;` then `Response::from_websocket(pair.client)`. Never call `ws.accept()` in a DO.
  Per-socket data surviving hibernation: `ws.serialize_attachment(value)?` / `ws.deserialize_attachment::<T>()? -> Option<T>`
  (<= 2 KB; re-call `serialize_attachment` to update). Broadcast: `state.get_websockets() -> Vec<WebSocket>`,
  `state.get_websockets_with_tag("light")`, `state.get_tags(&ws)`; `ws.send_with_str(s)`, `ws.send(&serializable)`,
  `ws.close(Some(code), Some("reason"))`. Handlers: `websocket_message(&self, ws: WebSocket, msg: WebSocketIncomingMessage)`
  (`WebSocketIncomingMessage::String(String) | Binary(Vec<u8>)`), `websocket_close(&self, ws, code: usize, reason: String, was_clean: bool)`,
  `websocket_error(&self, ws, error)`. After the close handler runs the closed socket may still be in
  `get_websockets()` for that call, so exclude it when counting "connected".
* **Auto-response** (answered without waking the DO, no billing): `worker_sys::WebSocketRequestResponsePair::new("ping", "pong")?`
  then `state.set_websocket_auto_response(&pair)` in `new()`. It is a fixed string pair (exact-match of the raw text
  frame), so it cannot carry `server_time_ms`; the current protocol's `{"type":"ping"}` -> `{"type":"pong","server_time_ms":..}`
  therefore needs either a client change (send literal `ping`, ignore `pong`) or a real handler.
* **Alarms**: `state.storage().set_alarm(x).await?` where `x: impl Into<ScheduledTime>`. **`i64` / `Duration` mean an
  OFFSET from now** (ms), not an absolute time. For an absolute epoch-ms deadline use
  `ScheduledTime::new(js_sys::Date::new(&js_sys::Number::from(deadline_ms as f64)))` (or a chrono `DateTime<Utc>`).
  `get_alarm().await? -> Option<i64>` (epoch ms), `delete_alarm().await?`. `alarm(&self) -> Result<Response>` is the handler.
  Each `set_alarm` is one row written.

D1 (feature `d1` enabled)
* `let db = env.d1("DB")?;` `db.prepare(sql).bind(&[JsValue...])?` or the macro
  `worker::query!(&db, "SELECT .. WHERE a = ?1 AND b = ?2", &a, &b)?` (serde-serialises args; `Option` -> NULL).
* Read: `stmt.first::<T>(None).await? -> Option<T>` (`first(Some("col"))` for one column), `stmt.all().await?.results::<T>()?`,
  `stmt.raw::<T>().await?`, write: `stmt.run().await?` (`result.meta()?` has `changes`, `last_row_id`).
* **Batch** (atomic, one round trip): `db.batch(vec![stmt1, stmt2, stmt3]).await? -> Vec<D1Result>`; all statements
  commit or none do. `D1PreparedStatement::bind` consumes the statement; `bind_refs` reuses it.
* A UNIQUE violation surfaces as an `Err` whose message contains `UNIQUE constraint failed`.

Cache API (JWKS caching)
* `let cache = worker::Cache::default();` (or `Cache::open(name).await`),
  `cache.get(url_str, false).await? -> Option<Response>`,
  `cache.put(url_str, response).await?` - the response needs `Cache-Control: max-age=N` (build it with
  `Response::from_json(..)?.with_headers(h)`); only GET keys; the default cache is per-colo and best effort.
  `cache.delete(key, false)`. Note: under `wrangler dev --local` the cache works but is not shared with prod.

RS256 verification (Google ID tokens) - recommendation
* Use the runtime's WebCrypto, **not** a Rust RSA crate (bundle size and the 10 ms CPU limit).
  `auth::verify_rs256(n, e, signing_input_bytes, signature_bytes)` is implemented and was verified (valid and
  tampered signature) against a Node-generated key: it builds a JWK `{kty:RSA, alg:RS256, n, e, ext:true}`,
  `crypto.subtle.importKey("jwk", .., {name:"RSASSA-PKCS1-v1_5", hash:"SHA-256"}, false, ["verify"])`, then
  `subtle.verify(algo, key, sig, data)`. Remaining auth work: split the JWT, base64url-decode header/payload/signature
  (write a tiny decoder; no crate needed), pick the key by `kid` from the JWKS (`GOOGLE_JWKS_OVERRIDE` or fetch
  `https://www.googleapis.com/oauth2/v3/certs` through `Cache`/`Fetch`), require `alg == "RS256"`, then `auth::check_claims`.
  Outbound fetch: `worker::Fetch::Url(url).send().await?` (`Fetch::Request(req)` for custom requests).

Gotchas
* Static assets: only paths in `run_worker_first` (`/api/*`, `/ws/*`) reach the Worker; any other path is served
  from `web/dist` (or the SPA fallback), so debug routes must live under `/api/`.
* `web/dist` must exist for `wrangler dev` / `deploy --dry-run` (the `[assets]` directory is read at startup).
* Worker `fetch` handlers need `mut req` to read the body (`req.json().await`).
* Free plan CPU is 10 ms: no loops over big data, no hashing; JSON (de)serialisation of a snapshot is fine.
