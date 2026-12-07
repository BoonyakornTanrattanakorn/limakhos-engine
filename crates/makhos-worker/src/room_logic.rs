//! Pure room state machine: seats, moves, clocks, flag detection, resign, snapshots.
//! **No `worker` dependency** so it is fully unit-testable with `cargo test`.
//!
//! OWNERSHIP: room agent. Port of `makhos-server/src/room.rs` (`Room`, `advance_clock_and_check_timeout`,
//! `snapshot`, move application, outcome/timeout/resign handling) minus everything async/broadcast.
//!
//! Design rules for this module:
//! * Never read the clock: every entry point takes `now_ms: u64` (wall-clock epoch ms), so tests
//!   are deterministic and RoomDO passes `Date.now()`.
//! * Persistable: expose the state as plain serde structs (`RoomMeta`) + an ordered move list so
//!   `room_do.rs` can store one `meta` row and one row per move, and rebuild `GameState` on wake
//!   by replaying moves with `makhos-core`.
//! * "No ticker": `check_timeout(now_ms)` is called before handling every inbound message;
//!   [`RoomCore::next_flag_deadline_ms`] tells the glue when to set the (only-when-needed) alarm.
//! * Output is data, not I/O: methods return values/`Vec<Effect>` the glue turns into broadcasts,
//!   D1 writes (`game_store`) and lobby notifications (`types::RoomNotification`).

use crate::types::{RoomInit, RoomStateSnapshot};

/// The pure room. Fill in fields/methods (seats, `makhos_core::GameState`, clocks, status, ...).
#[derive(Clone, Debug)]
pub struct RoomCore {
    #[allow(dead_code)]
    init: RoomInit,
}

impl RoomCore {
    pub fn new(init: RoomInit) -> Self {
        Self { init }
    }

    /// Placeholder so the type is usable in the scaffold; replace with the real snapshot builder.
    pub fn snapshot(&self, _now_ms: u64) -> RoomStateSnapshot {
        todo!("room agent")
    }
}
