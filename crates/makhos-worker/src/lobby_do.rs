//! `LobbyDO` Durable Object glue (wasm32 only). Singleton: `LOBBY.id_from_name("lobby")`.
//!
//! OWNERSHIP: lobby agent (implemented by the DO agent). All decisions live in `lobby_logic.rs`;
//! this file only does (de)serialisation, storage, and DO-to-DO fetches (RoomDO `/init`,
//! `/join-reserved`).
//!
//! Internal routes (paths are constants in `types.rs`): `POST /create` (`LobbyCreateRequest` ->
//! `CreateRoomResult`), `GET /rooms` (`RoomsResponse`), `POST /notify` (`RoomNotification`).
//!
//! State: one row per open room in the DO SQLite table `rooms (id, json)`; the full list is cached
//! in a `RefCell` and loaded lazily after eviction. Writes happen only on create / seat fill /
//! start / finish / delete (about four rows per game). The cache is never borrowed across `.await`.

use std::cell::RefCell;

use serde::Deserialize;
use worker::*;

use crate::lobby_logic::{create_result, provisional_summary, Change, CreatePlan, LobbyState};
use crate::room_do::{error_response, json_response, post_json};
use crate::types::{
    LobbyCreateRequest, ReserveSeat, RoomInit, RoomNotification, RoomSummary, RoomsResponse,
    LOBBY_CREATE_PATH, LOBBY_NOTIFY_PATH, LOBBY_ROOMS_PATH, ROOM_INIT_PATH, ROOM_RESERVE_PATH,
};
use crate::validate::{hex_encode, ROOM_ID_BYTES};

#[derive(Deserialize)]
struct RoomRow {
    json: String,
}

fn now_ms() -> u64 {
    Date::now().as_millis()
}

fn new_room_id() -> String {
    let mut bytes = [0u8; ROOM_ID_BYTES];
    if getrandom::getrandom(&mut bytes).is_err() {
        bytes = (now_ms() as u32).to_le_bytes();
    }
    hex_encode(&bytes)
}

#[durable_object]
pub struct LobbyDO {
    state: State,
    env: Env,
    lobby: RefCell<Option<LobbyState>>,
}

impl DurableObject for LobbyDO {
    fn new(state: State, env: Env) -> Self {
        Self {
            state,
            env,
            lobby: RefCell::new(None),
        }
    }

    async fn fetch(&self, mut req: Request) -> Result<Response> {
        match (req.method(), req.path().as_str()) {
            (Method::Post, LOBBY_CREATE_PATH) => {
                let body: LobbyCreateRequest = match req.json().await {
                    Ok(v) => v,
                    Err(e) => return error_response(400, format!("Invalid create body: {e}")),
                };
                self.create(body).await
            }
            (Method::Get, LOBBY_ROOMS_PATH) => {
                self.load()?;
                let gone = self
                    .with_lobby(|l| l.prune_stale(now_ms() / 1000))
                    .unwrap_or_default();
                for id in gone {
                    self.persist(&Change::Remove(id))?;
                }
                let rooms = self.with_lobby(|l| l.list_rooms()).unwrap_or_default();
                json_response(200, &RoomsResponse { rooms })
            }
            (Method::Post, LOBBY_NOTIFY_PATH) => {
                let n: RoomNotification = match req.json().await {
                    Ok(v) => v,
                    Err(e) => return error_response(400, format!("Invalid notification: {e}")),
                };
                self.load()?;
                if let Some(change) = self.with_lobby(|l| l.apply_notification(&n)) {
                    self.persist(&change)?;
                }
                Response::ok("ok")
            }
            _ => error_response(404, "Not found"),
        }
    }
}

impl LobbyDO {
    fn with_lobby<R>(&self, f: impl FnOnce(&mut LobbyState) -> R) -> Option<R> {
        self.lobby.borrow_mut().as_mut().map(f)
    }

    fn load(&self) -> Result<()> {
        if self.lobby.borrow().is_some() {
            return Ok(());
        }
        let sql = self.state.storage().sql();
        sql.exec(
            "CREATE TABLE IF NOT EXISTS rooms (id TEXT PRIMARY KEY, json TEXT NOT NULL)",
            None,
        )?;
        let rows: Vec<RoomRow> = sql.exec("SELECT json FROM rooms", None)?.to_array()?;
        let rooms: Vec<RoomSummary> = rows
            .iter()
            .filter_map(|r| serde_json::from_str(&r.json).ok())
            .collect();
        *self.lobby.borrow_mut() = Some(LobbyState::from_rooms(rooms));
        Ok(())
    }

    fn persist(&self, change: &Change) -> Result<()> {
        let sql = self.state.storage().sql();
        match change {
            Change::None => {}
            Change::Upsert(s) => {
                let json = serde_json::to_string(s).map_err(|e| Error::RustError(e.to_string()))?;
                sql.exec(
                    "INSERT INTO rooms (id, json) VALUES (?, ?) \
                     ON CONFLICT(id) DO UPDATE SET json = excluded.json",
                    Some(vec![s.id.as_str().into(), json.into()]),
                )?;
            }
            Change::Remove(id) => {
                sql.exec("DELETE FROM rooms WHERE id = ?", Some(vec![id.as_str().into()]))?;
            }
        }
        Ok(())
    }

    fn room_stub(&self, id: &str) -> Result<Stub> {
        self.env.durable_object("ROOM")?.id_from_name(id)?.get_stub()
    }

    /// `POST /create`: private room, matchmaking join, or new public room.
    async fn create(&self, req: LobbyCreateRequest) -> Result<Response> {
        self.load()?;
        for _attempt in 0..6 {
            let now = now_ms();
            let id = new_room_id();
            let plan = self
                .with_lobby(|l| {
                    if l.contains(&id) {
                        return None;
                    }
                    Some(l.plan_create(&req, &id, now))
                })
                .flatten();
            let plan = match plan {
                None => continue, // id collision with a listed room
                Some(Err(msg)) => return error_response(400, msg),
                Some(Ok(p)) => p,
            };

            match plan {
                CreatePlan::Existing { room, assigned } => {
                    return json_response(200, &create_result(room, false, Some(assigned)));
                }
                CreatePlan::Join { room, color, reserve: None } => {
                    // Anonymous caller: nothing to seat (same as makhos-server).
                    let matched = room.light.is_some() && room.dark.is_some();
                    return json_response(200, &create_result(room, matched, Some(color)));
                }
                CreatePlan::Join { room, color, reserve: Some(reserve) } => {
                    if let Some(res) = self.join_existing(room, color, reserve).await? {
                        return Ok(res);
                    }
                    // Candidate is gone / full: it was dropped from the list, try again.
                }
                CreatePlan::New { init, assigned_color } => {
                    if let Some(res) = self.init_new(init, assigned_color).await? {
                        return Ok(res);
                    }
                    // Room id collision inside RoomDO storage: try another id.
                }
            }
        }
        error_response(503, "Could not allocate a room, please retry")
    }

    /// Seat the caller in an open room. `Ok(None)` = the room cannot be joined (removed from list).
    async fn join_existing(
        &self,
        room: RoomSummary,
        color: makhos_core::Color,
        reserve: ReserveSeat,
    ) -> Result<Option<Response>> {
        // Make the seat look taken right away so a concurrent request picks another room.
        let before = self
            .with_lobby(|l| l.reserve_provisional(&room.id, color, &reserve.seat))
            .flatten();
        let resp = post_json(&self.room_stub(&room.id)?, ROOM_RESERVE_PATH, &reserve).await;
        let mut resp = match resp {
            Ok(r) => r,
            Err(e) => {
                self.rollback(before);
                return Err(e);
            }
        };
        match resp.status_code() {
            200 => {
                let summary: RoomSummary = resp.json().await?;
                let matched = summary.light.is_some() && summary.dark.is_some();
                if let Some(change) = self.with_lobby(|l| l.upsert(summary.clone())) {
                    self.persist(&change)?;
                }
                Ok(Some(json_response(
                    200,
                    &create_result(summary, matched, Some(color)),
                )?))
            }
            404 | 409 => {
                // Room deleted / started / seat taken meanwhile: drop it and let the caller retry.
                if let Some(change) = self.with_lobby(|l| l.remove(&room.id)) {
                    self.persist(&change)?;
                }
                Ok(None)
            }
            other => {
                self.rollback(before);
                Ok(Some(error_response(
                    502,
                    format!("Room service returned status {other}"),
                )?))
            }
        }
    }

    fn rollback(&self, before: Option<RoomSummary>) {
        if let Some(prev) = before {
            self.with_lobby(|l| l.upsert(prev));
        }
    }

    /// Create the RoomDO for a new room. `Ok(None)` = id collision, caller retries.
    async fn init_new(
        &self,
        init: RoomInit,
        assigned_color: Option<makhos_core::Color>,
    ) -> Result<Option<Response>> {
        // Visible to concurrent matchmaking requests before the (awaited) init completes.
        let provisional = provisional_summary(&init);
        self.with_lobby(|l| l.upsert(provisional));
        let resp = post_json(&self.room_stub(&init.room_id)?, ROOM_INIT_PATH, &init).await;
        let mut resp = match resp {
            Ok(r) => r,
            Err(e) => {
                self.with_lobby(|l| l.remove(&init.room_id));
                return Err(e);
            }
        };
        match resp.status_code() {
            201 | 200 => {
                let summary: RoomSummary = resp.json().await?;
                if let Some(change) = self.with_lobby(|l| l.upsert(summary.clone())) {
                    self.persist(&change)?;
                }
                Ok(Some(json_response(
                    200,
                    &create_result(summary, false, assigned_color),
                )?))
            }
            409 => {
                self.with_lobby(|l| l.remove(&init.room_id));
                Ok(None)
            }
            other => {
                self.with_lobby(|l| l.remove(&init.room_id));
                Ok(Some(error_response(
                    502,
                    format!("Room service returned status {other}"),
                )?))
            }
        }
    }
}
