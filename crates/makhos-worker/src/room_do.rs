//! `RoomDO` Durable Object glue (wasm32 only). One per game: `ROOM.id_from_name(room_id)`.
//!
//! OWNERSHIP: room agent. All rules live in `room_logic.rs`; this file does storage
//! (`state.storage().sql()`), hibernating WebSockets, alarms, D1 (`game_store`) and LobbyDO calls.
//!
//! **Current content is a compile-checked SPIKE placeholder** demonstrating the workers-rs 0.9 APIs
//! the real implementation needs (README "workers-rs API notes"): SQLite `sql().exec`,
//! `accept_web_socket` + `serialize_attachment`, `get_websockets`, auto-response, alarm.
//! Replace the bodies; keep the `#[durable_object] pub struct RoomDO` name (wrangler binding class).
//!
//! Remember: `DurableObject` methods take `&self`; use `RefCell` for mutable in-memory state.

use serde::{Deserialize, Serialize};
use worker::*;

#[derive(Serialize, Deserialize)]
struct SocketAttachment {
    role: String,
    name: String,
}

#[durable_object]
pub struct RoomDO {
    state: State,
    #[allow(dead_code)]
    env: Env,
}

impl DurableObject for RoomDO {
    fn new(state: State, env: Env) -> Self {
        // Answered by the runtime without waking the DO (no billed request / no CPU).
        if let Ok(pair) = worker_sys::WebSocketRequestResponsePair::new("ping", "pong") {
            state.set_websocket_auto_response(&pair);
        }
        Self { state, env }
    }

    async fn fetch(&self, req: Request) -> Result<Response> {
        let path = req.path();
        if path.ends_with("/spike/alarm") {
            self.state.storage().set_alarm(500i64).await?;
            return Response::ok("alarm set");
        }
        if path.ends_with("/spike/sql") {
            let sql = self.state.storage().sql();
            sql.exec(
                "CREATE TABLE IF NOT EXISTS spike (n INTEGER PRIMARY KEY, v TEXT)",
                None,
            )?;
            sql.exec(
                "INSERT INTO spike (v) VALUES (?)",
                Some(vec![SqlStorageValue::from("hello")]),
            )?;
            let rows: Vec<serde_json::Value> =
                sql.exec("SELECT n, v FROM spike", None)?.to_array()?;
            return Response::from_json(&rows);
        }
        let is_ws = req
            .headers()
            .get("Upgrade")?
            .map(|v| v.eq_ignore_ascii_case("websocket"))
            .unwrap_or(false);
        if is_ws {
            let pair = WebSocketPair::new()?;
            // NEVER pair.server.accept() in a DO: that disables hibernation.
            self.state.accept_web_socket(&pair.server);
            pair.server.serialize_attachment(SocketAttachment {
                role: "spectator".into(),
                name: "spike".into(),
            })?;
            return Response::from_websocket(pair.client);
        }
        Response::error("RoomDO not implemented", 501)
    }

    async fn websocket_message(
        &self,
        ws: WebSocket,
        message: WebSocketIncomingMessage,
    ) -> Result<()> {
        if let WebSocketIncomingMessage::String(text) = message {
            let who = ws
                .deserialize_attachment::<SocketAttachment>()?
                .map(|a| a.name)
                .unwrap_or_default();
            let n = self.state.get_websockets().len();
            for peer in self.state.get_websockets() {
                peer.send_with_str(format!("{who}: {text} ({n} sockets)"))?;
            }
        }
        Ok(())
    }

    async fn websocket_close(
        &self,
        _ws: WebSocket,
        _code: usize,
        _reason: String,
        _was_clean: bool,
    ) -> Result<()> {
        Ok(())
    }

    async fn websocket_error(&self, _ws: WebSocket, _error: Error) -> Result<()> {
        Ok(())
    }

    async fn alarm(&self) -> Result<Response> {
        console_log!("spike alarm fired");
        for peer in self.state.get_websockets() {
            peer.send_with_str("alarm fired")?;
        }
        Response::ok("alarm")
    }
}
