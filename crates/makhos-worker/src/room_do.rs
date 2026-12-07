//! `RoomDO` Durable Object glue (wasm32 only). One per game: `ROOM.id_from_name(room_id)`.
//!
//! OWNERSHIP: room agent. All rules live in `room_logic.rs`; this file does storage
//! (`state.storage().sql()`), hibernating WebSockets, alarms, D1 (`game_store`) and LobbyDO calls.
//!
//! Storage (DO SQLite): `meta` (single JSON row, rewritten only on init / seat change / start /
//! finish) and `moves` (one row per move carrying the clocks after it). In-memory state is a
//! `RoomCore` cached in a `RefCell` and rebuilt lazily by replaying the moves after a wake.
//!
//! WebSockets use the hibernation API only (`state.accept_web_socket`); per-socket data (role,
//! name, user id, connection id) lives in the socket attachment, and the live connection counts
//! are always derived from `state.get_websockets()`.
//!
//! RefCell discipline: the cache is never borrowed across an `.await`.

use std::cell::{Cell, RefCell};

use serde::{Deserialize, Serialize};
use worker::wasm_bindgen::JsValue;
use worker::*;

use crate::game_store;
use crate::room_logic::{Connections, ParticipantRole, RoomCore};
use crate::types::{
    ErrorBody, RatingChangesDto, ReserveSeat, RoomEventKind, RoomInit, RoomNotification,
    UserRecord, WsClientMessage, WsServerMessage, LOBBY_NOTIFY_PATH, ROOM_INIT_PATH,
    ROOM_RESERVE_PATH, ROOM_SUMMARY_PATH, USER_HEADER,
};
use crate::validate::hex_encode;

#[derive(Serialize, Deserialize, Clone)]
struct SocketAttachment {
    role: String,
    name: String,
    user_id: Option<i64>,
    /// Random id so a socket can be told apart from the others (e.g. the one that is closing).
    conn: String,
}

#[derive(Deserialize)]
struct MetaRow {
    json: String,
}

pub(crate) fn json_response<T: Serialize>(status: u16, value: &T) -> Result<Response> {
    Ok(Response::from_json(value)?.with_status(status))
}

pub(crate) fn error_response(status: u16, msg: impl Into<String>) -> Result<Response> {
    json_response(status, &ErrorBody { error: msg.into() })
}

/// POST `body` as JSON to a Durable Object stub at the internal `path`.
pub(crate) async fn post_json<T: Serialize>(stub: &Stub, path: &str, body: &T) -> Result<Response> {
    let headers = Headers::new();
    headers.set("Content-Type", "application/json")?;
    let mut init = RequestInit::new();
    init.with_method(Method::Post)
        .with_headers(headers)
        .with_body(Some(JsValue::from_str(
            &serde_json::to_string(body).map_err(|e| Error::RustError(e.to_string()))?,
        )));
    let req = Request::new_with_init(&format!("https://do{path}"), &init)?;
    stub.fetch_with_request(req).await
}

fn random_conn_id() -> String {
    let mut bytes = [0u8; 6];
    if getrandom::getrandom(&mut bytes).is_err() {
        bytes = Date::now().as_millis().to_le_bytes()[..6]
            .try_into()
            .unwrap_or([0; 6]);
    }
    hex_encode(&bytes)
}

fn now_ms() -> u64 {
    Date::now().as_millis()
}

fn bind(v: u64) -> SqlStorageValue {
    SqlStorageValue::Integer(v as i64)
}

/// Close codes 1005/1006/1015 must not be sent in a close frame.
fn echo_close_code(code: usize) -> u16 {
    match code {
        1000..=1003 | 1007..=1014 | 3000..=4999 => code as u16,
        _ => 1000,
    }
}

#[durable_object]
pub struct RoomDO {
    state: State,
    env: Env,
    core: RefCell<Option<RoomCore>>,
    /// Cached scheduled alarm: `None` = unknown (ask storage), `Some(x)` = known value.
    alarm: RefCell<Option<Option<u64>>>,
    /// Last `rev` stamped on a lobby notification (see [`RoomDO::next_rev`]).
    rev: Cell<u64>,
}

impl DurableObject for RoomDO {
    fn new(state: State, env: Env) -> Self {
        // Pure keepalive without waking the DO (not billed): a literal text frame `ping` is
        // answered with `pong` by the runtime. The JSON `{"type":"ping"}` protocol message still
        // gets a real `pong` with `server_time_ms` from `websocket_message`.
        if let Ok(pair) = worker_sys::WebSocketRequestResponsePair::new("ping", "pong") {
            state.set_websocket_auto_response(&pair);
        }
        Self {
            state,
            env,
            core: RefCell::new(None),
            alarm: RefCell::new(None),
            rev: Cell::new(0),
        }
    }

    async fn fetch(&self, mut req: Request) -> Result<Response> {
        let is_ws = req
            .headers()
            .get("Upgrade")?
            .map(|v| v.eq_ignore_ascii_case("websocket"))
            .unwrap_or(false);
        let path = req.path();
        if is_ws {
            return self.handle_upgrade(req, &path).await;
        }
        match (req.method(), path.as_str()) {
            (Method::Post, ROOM_INIT_PATH) => {
                let init: RoomInit = match req.json().await {
                    Ok(v) => v,
                    Err(e) => return error_response(400, format!("Invalid init body: {e}")),
                };
                self.handle_init(init).await
            }
            (Method::Post, ROOM_RESERVE_PATH) => {
                let reserve: ReserveSeat = match req.json().await {
                    Ok(v) => v,
                    Err(e) => return error_response(400, format!("Invalid body: {e}")),
                };
                self.handle_reserve(reserve).await
            }
            (Method::Get, ROOM_SUMMARY_PATH) => {
                if !self.load()? {
                    return error_response(404, "Room not found");
                }
                self.refresh_connections(None);
                match self.with_core(|c| c.summary()) {
                    Some(summary) => json_response(200, &summary),
                    None => error_response(404, "Room not found"),
                }
            }
            _ => error_response(404, "Not found"),
        }
    }

    async fn websocket_message(&self, ws: WebSocket, message: WebSocketIncomingMessage) -> Result<()> {
        let WebSocketIncomingMessage::String(text) = message else {
            return Ok(());
        };
        if !self.load()? {
            let _ = send_msg(
                &ws,
                &WsServerMessage::Error {
                    message: "Room not found".into(),
                },
            );
            return Ok(());
        }
        let Some(att) = ws.deserialize_attachment::<SocketAttachment>()? else {
            return Ok(());
        };
        let Some(role) = ParticipantRole::parse(&att.role) else {
            return Ok(());
        };
        let now = now_ms();

        let broadcast: bool;
        let mut reply: Option<WsServerMessage> = None;
        let mut want_snapshot = false;

        match serde_json::from_str::<WsClientMessage>(&text) {
            Err(e) => {
                self.refresh_connections(None);
                broadcast = self.with_core(|c| c.check_timeout(now)).unwrap_or(false);
                reply = Some(WsServerMessage::Error {
                    message: format!(
                        "Invalid message (note: mutual draw offers are disallowed under TCA Art. 15): {e}"
                    ),
                });
            }
            Ok(WsClientMessage::Move { move_notation }) => {
                self.refresh_connections(None);
                let op = self
                    .with_core(|c| c.handle_move(role, &move_notation, now))
                    .unwrap_or_default();
                broadcast = op.changed;
                reply = op.error.map(|message| WsServerMessage::Error { message });
            }
            Ok(WsClientMessage::Resign) => {
                self.refresh_connections(None);
                let op = self
                    .with_core(|c| c.handle_resign(role, now))
                    .unwrap_or_default();
                broadcast = op.changed;
                reply = op.error.map(|message| WsServerMessage::Error { message });
            }
            Ok(WsClientMessage::Sync) => {
                self.refresh_connections(None);
                broadcast = self.with_core(|c| c.check_timeout(now)).unwrap_or(false);
                want_snapshot = !broadcast;
            }
            Ok(WsClientMessage::Ping) => {
                self.refresh_connections(None);
                broadcast = self.with_core(|c| c.check_timeout(now)).unwrap_or(false);
                reply = Some(WsServerMessage::Pong { server_time_ms: now });
            }
            Ok(WsClientMessage::Join {
                token,
                guest_name,
                role: new_role,
            }) => {
                self.refresh_connections(None);
                broadcast = self.with_core(|c| c.check_timeout(now)).unwrap_or(false);
                if token.is_some() || guest_name.is_some() || new_role.is_some() {
                    // Identity is fixed by the Worker when the upgrade is forwarded; changing it
                    // over an open socket is not supported (the client reconnects instead).
                    reply = Some(WsServerMessage::Error {
                        message: "Re-joining over an open connection is not supported; reconnect instead"
                            .into(),
                    });
                } else {
                    want_snapshot = !broadcast;
                }
            }
        }

        self.settle(now, broadcast, None).await?;
        if want_snapshot {
            if let Some(state) = self.with_core(|c| c.snapshot(now)) {
                let _ = send_msg(&ws, &WsServerMessage::State { state });
            }
        }
        if let Some(msg) = reply {
            let _ = send_msg(&ws, &msg);
        }
        Ok(())
    }

    async fn websocket_close(&self, ws: WebSocket, code: usize, reason: String, _was_clean: bool) -> Result<()> {
        let _ = ws.close(Some(echo_close_code(code)), Some(reason));
        self.socket_gone(&ws).await
    }

    async fn websocket_error(&self, ws: WebSocket, _error: Error) -> Result<()> {
        self.socket_gone(&ws).await
    }

    async fn alarm(&self) -> Result<Response> {
        *self.alarm.borrow_mut() = Some(None); // the alarm that just fired is consumed
        if !self.load()? {
            return Response::ok("gone");
        }
        let now = now_ms();
        self.refresh_connections(None);
        if self.with_core(|c| c.cleanup_due(now)).unwrap_or(false) {
            return self.cleanup().await;
        }
        let timed_out = self.with_core(|c| c.check_timeout(now)).unwrap_or(false);
        self.settle(now, timed_out, None).await?;
        Response::ok("ok")
    }
}

// ---------------------------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------------------------

impl RoomDO {
    fn with_core<R>(&self, f: impl FnOnce(&mut RoomCore) -> R) -> Option<R> {
        self.core.borrow_mut().as_mut().map(f)
    }

    fn sql(&self) -> SqlStorage {
        self.state.storage().sql()
    }

    /// Create the tables. Called **only** from `/init`: every other path must leave a DO that
    /// was never initialised (or was cleaned up) without any storage.
    fn ensure_schema(&self) -> Result<()> {
        let sql = self.sql();
        sql.exec(
            "CREATE TABLE IF NOT EXISTS meta (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL)",
            None,
        )?;
        sql.exec(
            "CREATE TABLE IF NOT EXISTS moves (ply INTEGER PRIMARY KEY, notation TEXT NOT NULL, \
             light_ms INTEGER NOT NULL, dark_ms INTEGER NOT NULL, at_ms INTEGER NOT NULL)",
            None,
        )?;
        Ok(())
    }

    /// Make sure the in-memory room is loaded (lazy rebuild after a wake). `false` = this DO was
    /// never initialised (or was cleaned up). Read-only: no DDL, so probing random room ids does
    /// not write anything.
    fn load(&self) -> Result<bool> {
        if self.core.borrow().is_some() {
            return Ok(true);
        }
        let sql = self.sql();
        #[derive(Deserialize)]
        struct TableName {
            #[allow(dead_code)]
            name: String,
        }
        let tables: Vec<TableName> = sql
            .exec(
                "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'meta'",
                None,
            )?
            .to_array()?;
        if tables.is_empty() {
            return Ok(false);
        }
        let rows: Vec<MetaRow> = sql
            .exec("SELECT json FROM meta WHERE id = 1", None)?
            .to_array()?;
        let Some(row) = rows.first() else {
            return Ok(false);
        };
        let meta = serde_json::from_str(&row.json).map_err(|e| Error::RustError(e.to_string()))?;
        let moves: Vec<crate::room_logic::MoveRecord> = sql
            .exec(
                "SELECT ply, notation, light_ms, dark_ms, at_ms FROM moves ORDER BY ply",
                None,
            )?
            .to_array()?;
        let core = RoomCore::rebuild(meta, &moves, now_ms()).map_err(Error::RustError)?;
        console_log!("room {}: rebuilt from storage ({} moves)", core.room_id(), moves.len());
        *self.core.borrow_mut() = Some(core);
        Ok(true)
    }

    /// Live socket counts per role; `exclude` leaves out the socket that is closing.
    fn counts(&self, exclude: Option<&str>) -> Connections {
        let mut c = Connections::default();
        for ws in self.state.get_websockets() {
            if let Ok(Some(att)) = ws.deserialize_attachment::<SocketAttachment>() {
                if exclude == Some(att.conn.as_str()) {
                    continue;
                }
                if let Some(role) = ParticipantRole::parse(&att.role) {
                    c.count_role(role);
                }
            }
        }
        c
    }

    fn refresh_connections(&self, exclude: Option<&str>) {
        let c = self.counts(exclude);
        self.with_core(|core| core.set_connections(c));
    }

    fn write_moves(&self, moves: &[crate::room_logic::MoveRecord]) -> Result<()> {
        let sql = self.sql();
        for m in moves {
            sql.exec(
                "INSERT OR REPLACE INTO moves (ply, notation, light_ms, dark_ms, at_ms) VALUES (?, ?, ?, ?, ?)",
                Some(vec![
                    bind(m.ply as u64),
                    m.notation.as_str().into(),
                    bind(m.light_ms),
                    bind(m.dark_ms),
                    bind(m.at_ms),
                ]),
            )?;
        }
        Ok(())
    }

    fn write_meta(&self, meta: &crate::room_logic::RoomMeta) -> Result<()> {
        let json = serde_json::to_string(meta).map_err(|e| Error::RustError(e.to_string()))?;
        self.sql().exec(
            "INSERT INTO meta (id, json) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json",
            Some(vec![json.into()]),
        )?;
        Ok(())
    }

    /// Send a message to every live socket except `except` (a connection id).
    fn fanout(&self, json: &str, except: Option<&str>) {
        for ws in self.state.get_websockets() {
            if let Some(ex) = except {
                if matches!(ws.deserialize_attachment::<SocketAttachment>(), Ok(Some(a)) if a.conn == ex) {
                    continue;
                }
            }
            let _ = ws.send_with_str(json);
        }
    }

    /// Write the queued move rows and (if changed) the meta row.
    fn flush(&self) -> Result<()> {
        if let Some(persist) = self.with_core(|c| c.take_persist()) {
            self.write_moves(&persist.moves)?;
            if let Some(meta) = &persist.meta {
                self.write_meta(meta)?;
            }
        }
        Ok(())
    }

    /// Next lobby-notification revision: strictly increasing within this room (wall clock, bumped
    /// when two notifications fall in the same millisecond), assigned synchronously with the state
    /// it describes so the lobby can order notifications that arrive out of order.
    fn next_rev(&self, now: u64) -> u64 {
        let r = self.rev.get().saturating_add(1).max(now);
        self.rev.set(r);
        r
    }

    /// Everything that follows a state-changing event, in order: game-end archive, storage
    /// writes, broadcast, alarm bookkeeping, lobby notification.
    async fn settle(&self, now: u64, broadcast: bool, except: Option<&str>) -> Result<()> {
        let mut broadcast = broadcast;
        // 1. Game end (first attempt or a due retry). Everything that makes the end durable is
        //    written BEFORE awaiting D1: the moves, the meta (finish time, outcome, clocks,
        //    `archived = false`, the attempt lease) and an alarm to retry, so a DO killed in the
        //    middle of the await resumes the archive instead of replaying a live game or losing it.
        if let Some(job) = self.with_core(|c| c.take_finalize_job(now)).flatten() {
            self.flush()?;
            let desired = self.with_core(|c| c.next_alarm_ms(now)).flatten();
            self.sync_alarm(desired).await?;
            match self.archive(&job, now).await {
                Ok(rating_changes) => {
                    // Players learn the new ratings (also after a retry that succeeded later).
                    broadcast |= rating_changes.is_some();
                    self.with_core(|c| c.apply_archive_success(rating_changes));
                }
                Err(e) => {
                    let failures = self
                        .with_core(|c| c.apply_archive_failure(now_ms()))
                        .unwrap_or(0);
                    console_error!(
                        "room {}: archive attempt {failures} failed, will retry: {e}",
                        job.id
                    );
                }
            }
        }

        // 2. Persist (meta only if it changed, plus new move rows) and queue the follow-ups.
        let Some((events, summary, desired)) =
            self.with_core(|c| (c.take_events(), c.summary(), c.next_alarm_ms(now)))
        else {
            return Ok(());
        };
        // The rev is stamped together with the summary, before any further await, so it follows
        // the order of the states even when settles of this room interleave.
        let rev = self.next_rev(now);
        self.flush()?;

        // 3. Broadcast.
        if broadcast {
            if let Some(state) = self.with_core(|c| c.snapshot(now)) {
                if let Ok(json) = serde_json::to_string(&WsServerMessage::State { state }) {
                    self.fanout(&json, except);
                }
            }
        }

        // 4. Alarm: set it only when the desired time differs from what is scheduled.
        self.sync_alarm(desired).await?;

        // 5. Lobby notification (one per settle: the most significant event).
        let kind = if events.contains(&RoomEventKind::Finished) {
            Some(RoomEventKind::Finished)
        } else if events.contains(&RoomEventKind::Started) {
            Some(RoomEventKind::Started)
        } else if events.contains(&RoomEventKind::Updated) {
            Some(RoomEventKind::Updated)
        } else {
            None
        };
        if let Some(kind) = kind {
            self.notify_lobby(RoomNotification {
                room_id: summary.id.clone(),
                kind,
                summary: Some(summary),
                rev,
            })
            .await;
        }
        Ok(())
    }

    /// One D1 archive attempt (idempotent, see `game_store::archive_game`).
    async fn archive(
        &self,
        job: &crate::types::NewGameRecord,
        now: u64,
    ) -> std::result::Result<Option<RatingChangesDto>, String> {
        let db = self
            .env
            .d1("DB")
            .map_err(|e| format!("D1 binding unavailable: {e}"))?;
        game_store::archive_game(&db, job, (now / 1000) as i64)
            .await
            .map_err(|e| e.to_string())
    }

    /// Schedule `desired`; never touches storage when it already matches. A stale alarm with no
    /// current need is left alone (it will fire harmlessly) because clearing costs a row write.
    async fn sync_alarm(&self, desired: Option<u64>) -> Result<()> {
        let Some(want) = desired else {
            return Ok(());
        };
        let known = *self.alarm.borrow();
        let current = match known {
            Some(v) => v,
            None => self.state.storage().get_alarm().await?.map(|t| t as u64),
        };
        if current != Some(want) {
            let date = worker::js_sys::Date::new(&worker::js_sys::Number::from(want as f64));
            self.state.storage().set_alarm(ScheduledTime::new(date)).await?;
        }
        *self.alarm.borrow_mut() = Some(Some(want));
        Ok(())
    }

    async fn notify_lobby(&self, n: RoomNotification) {
        let res: Result<()> = async {
            let stub = self.env.durable_object("LOBBY")?.id_from_name("lobby")?.get_stub()?;
            post_json(&stub, LOBBY_NOTIFY_PATH, &n).await?;
            Ok(())
        }
        .await;
        if let Err(e) = res {
            console_error!("room {}: lobby notify failed: {e}", n.room_id);
        }
    }

    async fn handle_init(&self, init: RoomInit) -> Result<Response> {
        if self.load()? {
            return error_response(409, "Room already exists");
        }
        let now = now_ms();
        self.ensure_schema()?;
        let core = RoomCore::new(init);
        let summary = core.summary();
        *self.core.borrow_mut() = Some(core);
        self.settle(now, false, None).await?;
        json_response(201, &summary)
    }

    async fn handle_reserve(&self, reserve: ReserveSeat) -> Result<Response> {
        if !self.load()? {
            return error_response(404, "Room not found");
        }
        let now = now_ms();
        self.refresh_connections(None);
        match self.with_core(|c| c.reserve_seat(&reserve).map(|_| c.summary())) {
            Some(Ok(summary)) => {
                self.settle(now, false, None).await?;
                json_response(200, &summary)
            }
            Some(Err(msg)) => error_response(409, msg),
            None => error_response(404, "Room not found"),
        }
    }

    async fn handle_upgrade(&self, req: Request, path: &str) -> Result<Response> {
        if !self.load()? {
            let id = path.rsplit('/').next().unwrap_or("");
            return error_response(404, format!("Room '{id}' not found"));
        }
        let url = req.url()?;
        let (mut name, mut role_q) = (None, None);
        for (k, v) in url.query_pairs() {
            match k.as_ref() {
                "name" => name = Some(v.into_owned()),
                "role" => role_q = Some(v.into_owned()),
                _ => {}
            }
        }
        let user: Option<UserRecord> = req
            .headers()
            .get(USER_HEADER)?
            .and_then(|raw| serde_json::from_str(&raw).ok());

        let now = now_ms();
        self.refresh_connections(None);
        // Charge the clock before seating anybody (a flag found here is covered by the broadcast).
        self.with_core(|c| c.check_timeout(now));
        let Some((role, display_name)) =
            self.with_core(|c| c.join(user.as_ref(), name.as_deref(), role_q.as_deref(), now))
        else {
            return error_response(404, "Room not found");
        };

        let pair = WebSocketPair::new()?;
        // Hibernation API only: never `pair.server.accept()` in a DO.
        self.state.accept_web_socket(&pair.server);
        let conn = random_conn_id();
        pair.server.serialize_attachment(SocketAttachment {
            role: role.as_str().to_string(),
            name: display_name.clone(),
            user_id: user.as_ref().map(|u| u.id),
            conn: conn.clone(),
        })?;

        // Others get the fresh state; the new socket gets `welcome` first (below).
        self.settle(now, true, Some(&conn)).await?;
        if let Some(state) = self.with_core(|c| c.snapshot(now)) {
            let room_id = state.room_id.clone();
            send_msg(
                &pair.server,
                &WsServerMessage::Welcome {
                    room_id,
                    your_role: role.as_str().to_string(),
                    your_name: display_name,
                    state,
                },
            )?;
        }
        Response::from_websocket(pair.client)
    }

    /// A socket closed or errored: recount without it, tell the others, maybe (re)schedule alarms.
    async fn socket_gone(&self, ws: &WebSocket) -> Result<()> {
        if !self.load()? {
            return Ok(());
        }
        let conn = ws
            .deserialize_attachment::<SocketAttachment>()
            .ok()
            .flatten()
            .map(|a| a.conn);
        let now = now_ms();
        self.refresh_connections(conn.as_deref());
        self.with_core(|c| c.note_activity(now));
        self.settle(now, true, conn.as_deref()).await
    }

    /// Cleanup alarm: tell the lobby, close sockets, wipe storage.
    async fn cleanup(&self) -> Result<Response> {
        let room_id = self.with_core(|c| c.room_id().to_string()).unwrap_or_default();
        if let Some(record) = self.with_core(|c| c.archive_missing().then(|| c.archive_record())).flatten() {
            // Only reached after ARCHIVE_GIVE_UP_MS of failed retries: keep what is needed to
            // restore the game by hand rather than leaking storage forever.
            console_error!(
                "room {room_id}: giving up archiving the finished game, it is lost from D1: {}",
                serde_json::to_string(&record).unwrap_or_default()
            );
        }
        let rev = self.next_rev(now_ms());
        self.notify_lobby(RoomNotification {
            room_id,
            kind: RoomEventKind::Deleted,
            summary: None,
            rev,
        })
        .await;
        for ws in self.state.get_websockets() {
            let _ = ws.close(Some(1000), Some("Room closed"));
        }
        *self.core.borrow_mut() = None;
        self.state.storage().delete_all().await?;
        *self.alarm.borrow_mut() = Some(None);
        Response::ok("deleted")
    }
}

fn send_msg(ws: &WebSocket, msg: &WsServerMessage) -> Result<()> {
    let json = serde_json::to_string(msg).map_err(|e| Error::RustError(e.to_string()))?;
    ws.send_with_str(json)
}
