//! Pure matchmaking / open-room bookkeeping for LobbyDO. **No `worker` dependency.**
//!
//! OWNERSHIP: lobby agent. Mirrors `Hub::create_or_matchmake` / `Hub::list_rooms` from
//! `makhos-server/src/room.rs`:
//! * public queue keyed by (time control, rated flag); a caller never matches their own room
//!   (same `user_id`); first compatible waiting room is joined, otherwise a new room is created;
//! * private rooms are created but not listed;
//! * `RoomNotification`s (`Started`/`Finished`/`Deleted`/`Updated`) keep the list correct.
//!
//! Decisions return data (`LobbyAction`) for `lobby_do.rs` to execute (call RoomDO `/init`,
//! `/join-reserved`, persist state); ids and clock are injected so tests are deterministic.

use crate::types::{RoomNotification, RoomSummary};

/// In-memory view of open rooms; (de)serialisable so LobbyDO can persist it to its SQLite storage.
#[derive(Clone, Debug, Default)]
pub struct LobbyState {
    pub open_rooms: Vec<RoomSummary>,
}

impl LobbyState {
    pub fn new() -> Self {
        Self::default()
    }

    /// Apply a RoomDO notification to the open-room list.
    pub fn apply_notification(&mut self, _n: &RoomNotification) {
        todo!("lobby agent")
    }
}
