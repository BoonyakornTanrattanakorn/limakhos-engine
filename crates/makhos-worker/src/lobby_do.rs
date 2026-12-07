//! `LobbyDO` Durable Object glue (wasm32 only). Singleton: `LOBBY.id_from_name("lobby")`.
//!
//! OWNERSHIP: lobby agent. All decisions live in `lobby_logic.rs`; this file only does
//! (de)serialisation, storage, and DO-to-DO fetches (RoomDO `/init`, `/join-reserved`).
//!
//! Internal routes (paths are constants in `types.rs`): `POST /create` (`LobbyCreateRequest` ->
//! `CreateRoomResult`), `GET /rooms` (`RoomsResponse`), `POST /notify` (`RoomNotification`).
//! Must survive eviction: persist open rooms / queue in DO SQLite (mind the 100k rows/day limit).

use worker::*;

#[durable_object]
pub struct LobbyDO {
    #[allow(dead_code)]
    state: State,
    #[allow(dead_code)]
    env: Env,
}

impl DurableObject for LobbyDO {
    fn new(state: State, env: Env) -> Self {
        Self { state, env }
    }

    async fn fetch(&self, _req: Request) -> Result<Response> {
        Response::error("LobbyDO not implemented", 501)
    }
}
