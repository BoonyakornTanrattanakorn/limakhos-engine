//! Pure room state machine: seats, moves, clocks, flag detection, resign, snapshots.
//! **No `worker` dependency** so it is fully unit-testable with `cargo test`.
//!
//! OWNERSHIP: room agent. Port of `makhos-server/src/room.rs` (`Room`, `advance_clock_and_check_timeout`,
//! `snapshot`, move application, outcome/timeout/resign handling) minus everything async/broadcast.
//!
//! Design rules for this module:
//! * Never reads the clock: every entry point takes `now_ms: u64` (wall-clock epoch ms), so tests
//!   are deterministic and RoomDO passes `Date.now()`.
//! * Persistable with very few row writes. The state is one [`RoomMeta`] record (options, seats,
//!   start/finish bookkeeping) plus an ordered list of [`MoveRecord`]s. Every move row also carries
//!   the clocks right after the move and the move time, so the clock state needs **no** meta write
//!   per move: the live clocks are rebuilt from the last move row. [`RoomCore::rebuild`] replays
//!   the moves with `makhos-core`.
//! * "No ticker": [`RoomCore::check_timeout`] is called before handling every inbound message;
//!   [`RoomCore::next_alarm_ms`] tells the glue when to set the (only-when-needed) alarm.
//! * Output is data, not I/O. Mutating calls only change in-memory state and queue what must be
//!   persisted ([`RoomCore::take_persist`]), game-end work ([`RoomCore::take_finalize_job`]) and
//!   lobby notifications ([`RoomCore::take_events`]) for the glue to execute.
//! * Socket connection counts are **not** persisted: the glue derives them from the live
//!   (hibernating) WebSockets and pushes them in with [`RoomCore::set_connections`].

use crate::types::{
    ClocksDto, LastMoveDto, MoveDto, NewGameRecord, PieceDto, PlayerSeatDto, RatingChangesDto,
    ReserveSeat, RoomEventKind, RoomInit, RoomStateSnapshot, RoomStatus, RoomSummary, SeatInit,
    TimeControl, UserRecord,
};
use makhos_core::{to_fen, to_pdn, Color, GameOutcome, GameState, Move, Square};
use serde::{Deserialize, Serialize};

/// A finished room is wiped this long after it finished.
pub const FINISHED_RETENTION_MS: u64 = 60 * 60 * 1000;
/// A room that never started is wiped this long after creation.
pub const WAITING_RETENTION_MS: u64 = 30 * 60 * 1000;
/// A started, unfinished room nobody is connected to is wiped this long after its last activity
/// (timed games are flagged long before that; this catches abandoned untimed games).
pub const ABANDONED_RETENTION_MS: u64 = 24 * 60 * 60 * 1000;
/// First retry delay after a failed D1 archive; doubles per failure up to [`ARCHIVE_RETRY_MAX_MS`].
pub const ARCHIVE_RETRY_MIN_MS: u64 = 30 * 1000;
pub const ARCHIVE_RETRY_MAX_MS: u64 = 10 * 60 * 1000;
/// While an archive attempt is running the room stores "retry no earlier than now + lease", so a
/// DO that is killed mid-await retries after the lease instead of never.
pub const ARCHIVE_ATTEMPT_LEASE_MS: u64 = 60 * 1000;
/// A finished game whose archive keeps failing is wiped (and an error is logged) this long after
/// it finished, so storage cannot leak forever.
pub const ARCHIVE_GIVE_UP_MS: u64 = 24 * 60 * 60 * 1000;

fn color_idx(c: Color) -> usize {
    match c {
        Color::Light => 0,
        Color::Dark => 1,
    }
}

/// Guest display name: trimmed, max 24 chars, `"Guest"` when empty (same as makhos-server).
pub fn sanitize_guest_name(raw: Option<&str>) -> String {
    let trimmed = raw.unwrap_or("").trim();
    if trimmed.is_empty() {
        "Guest".to_string()
    } else {
        trimmed.chars().take(24).collect()
    }
}

fn move_to_dto(mv: &Move, legal: &[Move]) -> MoveDto {
    MoveDto {
        from: mv.from.number(),
        to: mv.to.number(),
        path: mv.path.iter().map(|s| s.number()).collect(),
        captures: mv.captures.iter().map(|s| s.number()).collect(),
        promotes: mv.promotes,
        short_notation: mv.short_notation(),
        long_notation: mv.long_notation(),
        notation: mv.disambiguated_notation(legal),
    }
}

fn last_move_dto(mv: &Move) -> LastMoveDto {
    LastMoveDto {
        from: mv.from.number(),
        to: mv.to.number(),
        path: mv.path.iter().map(|s| s.number()).collect(),
    }
}

// ---------------------------------------------------------------------------
// Roles
// ---------------------------------------------------------------------------

#[derive(Copy, Clone, Eq, PartialEq, Debug)]
pub enum ParticipantRole {
    Player(Color),
    Spectator,
}

impl ParticipantRole {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Player(Color::Light) => "light",
            Self::Player(Color::Dark) => "dark",
            Self::Spectator => "spectator",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "light" => Some(Self::Player(Color::Light)),
            "dark" => Some(Self::Player(Color::Dark)),
            "spectator" => Some(Self::Spectator),
            _ => None,
        }
    }
}

/// Live socket counts per role, supplied by the glue (derived from the hibernating sockets).
#[derive(Copy, Clone, Default, Debug, Eq, PartialEq)]
pub struct Connections {
    pub light: usize,
    pub dark: usize,
    pub spectators: usize,
}

impl Connections {
    pub fn total(&self) -> usize {
        self.light + self.dark + self.spectators
    }

    pub fn player(&self, c: Color) -> usize {
        match c {
            Color::Light => self.light,
            Color::Dark => self.dark,
        }
    }

    pub fn count_role(&mut self, role: ParticipantRole) {
        match role {
            ParticipantRole::Player(Color::Light) => self.light += 1,
            ParticipantRole::Player(Color::Dark) => self.dark += 1,
            ParticipantRole::Spectator => self.spectators += 1,
        }
    }
}

// ---------------------------------------------------------------------------
// Persisted records
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SeatRecord {
    pub user_id: Option<i64>,
    pub name: String,
    pub rating: Option<f64>,
}

impl SeatRecord {
    fn from_init(seat: &SeatInit) -> Self {
        match &seat.user {
            Some(u) => Self {
                user_id: Some(u.id),
                name: u.username.clone(),
                rating: Some(u.rating),
            },
            None => Self {
                user_id: None,
                name: sanitize_guest_name(Some(&seat.name)),
                rating: None,
            },
        }
    }
}

/// The single `meta` row. Rewritten only when something here changes (init, seat change, game
/// start, game finish); **not** per move.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct RoomMeta {
    pub room_id: String,
    pub time_control: TimeControl,
    pub rated: bool,
    pub private: bool,
    /// Unix seconds (as in `RoomSummary::created_at`).
    pub created_at: u64,
    pub light: Option<SeatRecord>,
    pub dark: Option<SeatRecord>,
    pub game_started: bool,
    /// Epoch ms when the game started (clock origin before the first move).
    pub started_at_ms: Option<u64>,
    /// Set when the game finishes by resignation / timeout / any other outcome.
    pub forced_outcome: Option<GameOutcome>,
    pub finished_at_ms: Option<u64>,
    /// Clocks frozen at the end of the game.
    pub final_clocks_ms: Option<[u64; 2]>,
    /// True once the D1 archive write **succeeded** (a failed attempt leaves it false so the
    /// archive is retried; the room is not wiped before that).
    pub archived: bool,
    pub rating_changes: Option<RatingChangesDto>,
    /// Failed archive attempts so far (drives the retry back-off).
    #[serde(default)]
    pub archive_failures: u32,
    /// Do not start another archive attempt before this epoch ms (back-off after a failure, or
    /// the lease of the attempt that is running). `None` before the first attempt.
    #[serde(default)]
    pub archive_retry_at_ms: Option<u64>,
}

/// One row of the `moves` table. Also carries the clock state right after the move.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct MoveRecord {
    /// 1-based ply (primary key).
    pub ply: u32,
    /// Long notation (`5x14x23x30`): resolves uniquely when replayed.
    pub notation: String,
    /// Clocks of both sides right after this move (increment already applied).
    pub light_ms: u64,
    pub dark_ms: u64,
    /// Epoch ms when the move was accepted (start of the opponent's clock run).
    pub at_ms: u64,
}

/// What the glue has to write to storage after an operation.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Persist {
    pub meta: Option<RoomMeta>,
    pub moves: Vec<MoveRecord>,
}

impl Persist {
    pub fn is_empty(&self) -> bool {
        self.meta.is_none() && self.moves.is_empty()
    }
}

/// Result of a client-triggered operation.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Op {
    /// The room state changed: broadcast a fresh snapshot to everybody.
    pub changed: bool,
    /// Error text to send to the requester only.
    pub error: Option<String>,
}

impl Op {
    fn err(msg: impl Into<String>) -> Self {
        Self {
            changed: false,
            error: Some(msg.into()),
        }
    }
    fn ok() -> Self {
        Self {
            changed: true,
            error: None,
        }
    }
}

// ---------------------------------------------------------------------------
// RoomCore
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct RoomCore {
    meta: RoomMeta,
    game: GameState,
    last_move: Option<LastMoveDto>,
    /// Live clocks (as of `active_started_ms` for the side to move).
    clocks_ms: [u64; 2],
    active_started_ms: Option<u64>,
    conns: Connections,
    meta_dirty: bool,
    pending_moves: Vec<MoveRecord>,
    finalize_pending: bool,
    events: Vec<RoomEventKind>,
    /// Last move / join / disconnect (epoch ms); in-memory only (rebuilt from the last move row).
    last_activity_ms: u64,
}

impl RoomCore {
    /// Build a fresh room from the LobbyDO's init message. The creator seat (if any) is filled.
    pub fn new(init: RoomInit) -> Self {
        let tc = init.time_control;
        let init_created_ms = init.created_at.saturating_mul(1000);
        let (mut light, mut dark) = (None, None);
        if let Some((color, seat)) = &init.creator {
            // A guest never holds a seat of a rated room (the lobby does not create such rooms).
            let guest_in_rated = init.rated && seat.user.is_none();
            let rec = SeatRecord::from_init(seat);
            if !guest_in_rated {
                match color {
                    Color::Light => light = Some(rec),
                    Color::Dark => dark = Some(rec),
                }
            }
        }
        let meta = RoomMeta {
            room_id: init.room_id,
            time_control: tc,
            rated: init.rated,
            private: init.private,
            created_at: init.created_at,
            light,
            dark,
            game_started: false,
            started_at_ms: None,
            forced_outcome: None,
            finished_at_ms: None,
            final_clocks_ms: None,
            archived: false,
            rating_changes: None,
            archive_failures: 0,
            archive_retry_at_ms: None,
        };
        Self {
            meta,
            game: GameState::new(),
            last_move: None,
            clocks_ms: [tc.initial_ms(), tc.initial_ms()],
            active_started_ms: None,
            conns: Connections::default(),
            meta_dirty: true,
            pending_moves: Vec::new(),
            finalize_pending: false,
            events: Vec::new(),
            last_activity_ms: init_created_ms,
        }
    }

    /// Rebuild the in-memory room from storage by replaying `moves` (ordered by ply).
    ///
    /// If the replayed game is over but the meta never recorded the end (the DO died between the
    /// last move row and the meta write), the end is recorded now (`finished_at_ms = now_ms`) and
    /// queued for archiving, a lobby `Finished` event and, later, cleanup.
    pub fn rebuild(mut meta: RoomMeta, moves: &[MoveRecord], now_ms: u64) -> Result<Self, String> {
        let tc = meta.time_control;
        let mut game = GameState::new();
        for (i, rec) in moves.iter().enumerate() {
            if rec.ply as usize != i + 1 {
                return Err(format!("Corrupt move list: expected ply {}, got {}", i + 1, rec.ply));
            }
            game.play_notation(&rec.notation)
                .map_err(|e| format!("Replay failed at ply {}: {e}", rec.ply))?;
        }
        if let Some(outcome) = meta.forced_outcome {
            game.outcome = outcome;
        }
        let last_move = game.history.last().map(last_move_dto);

        let (clocks_ms, active_started_ms) = if let Some(fin) = meta.final_clocks_ms {
            (fin, None)
        } else if let Some(last) = moves.last() {
            let active = (tc.is_timed() && meta.game_started && !game.outcome.is_over())
                .then_some(last.at_ms);
            ([last.light_ms, last.dark_ms], active)
        } else {
            let active = (tc.is_timed() && meta.game_started && !game.outcome.is_over())
                .then_some(meta.started_at_ms)
                .flatten();
            ([tc.initial_ms(), tc.initial_ms()], active)
        };

        let mut meta_dirty = false;
        let mut events = Vec::new();
        if game.outcome.is_over() && meta.finished_at_ms.is_none() {
            meta.finished_at_ms = Some(now_ms);
            meta.final_clocks_ms = Some(clocks_ms);
            meta.forced_outcome = Some(game.outcome);
            meta_dirty = true;
            events.push(RoomEventKind::Finished);
        }
        // A finished game whose D1 archive never completed is retried (after its back-off).
        let finalize_pending = meta.finished_at_ms.is_some() && !meta.archived;
        let last_activity_ms = moves
            .last()
            .map(|m| m.at_ms)
            .or(meta.started_at_ms)
            .unwrap_or_else(|| meta.created_at.saturating_mul(1000));

        Ok(Self {
            meta,
            game,
            last_move,
            clocks_ms,
            active_started_ms,
            conns: Connections::default(),
            meta_dirty,
            pending_moves: Vec::new(),
            finalize_pending,
            events,
            last_activity_ms,
        })
    }

    // ---- accessors ------------------------------------------------------------------------

    pub fn meta(&self) -> &RoomMeta {
        &self.meta
    }

    pub fn game(&self) -> &GameState {
        &self.game
    }

    pub fn room_id(&self) -> &str {
        &self.meta.room_id
    }

    pub fn connections(&self) -> Connections {
        self.conns
    }

    pub fn set_connections(&mut self, conns: Connections) {
        self.conns = conns;
    }

    /// Record activity (a socket closed, a message arrived...) for abandoned-room cleanup.
    pub fn note_activity(&mut self, now_ms: u64) {
        self.last_activity_ms = self.last_activity_ms.max(now_ms);
    }

    pub fn status(&self) -> RoomStatus {
        if self.game.outcome.is_over() {
            RoomStatus::Finished
        } else if self.meta.game_started {
            RoomStatus::Active
        } else {
            RoomStatus::Waiting
        }
    }

    pub fn is_finished(&self) -> bool {
        self.game.outcome.is_over()
    }

    fn seat(&self, c: Color) -> &Option<SeatRecord> {
        match c {
            Color::Light => &self.meta.light,
            Color::Dark => &self.meta.dark,
        }
    }

    fn seat_mut(&mut self, c: Color) -> &mut Option<SeatRecord> {
        match c {
            Color::Light => &mut self.meta.light,
            Color::Dark => &mut self.meta.dark,
        }
    }

    fn seat_dto(&self, c: Color) -> Option<PlayerSeatDto> {
        self.seat(c).as_ref().map(|s| PlayerSeatDto {
            name: s.name.clone(),
            user_id: s.user_id,
            rating: s.rating,
            connected: self.conns.player(c) > 0,
        })
    }

    // ---- queued side effects --------------------------------------------------------------

    /// Drain what must be written to storage (meta only if it changed + new move rows).
    pub fn take_persist(&mut self) -> Persist {
        Persist {
            meta: std::mem::take(&mut self.meta_dirty).then(|| self.meta.clone()),
            moves: std::mem::take(&mut self.pending_moves),
        }
    }

    /// Lobby-relevant transitions (`Started`, `Finished`, `Updated` for seat changes).
    pub fn take_events(&mut self) -> Vec<RoomEventKind> {
        std::mem::take(&mut self.events)
    }

    /// Game-end archive work. Returns the job when an attempt is due and none is running: the
    /// first time after the game ends, then again after each failure once its back-off elapsed.
    /// Taking the job stores a lease in the meta (`archive_retry_at_ms`, persisted by the glue
    /// **before** it awaits D1), so a DO killed mid-attempt retries after the lease. Report the
    /// result with [`apply_archive_success`] / [`apply_archive_failure`].
    pub fn take_finalize_job(&mut self, now_ms: u64) -> Option<NewGameRecord> {
        if !self.finalize_pending {
            return None;
        }
        let done = self.meta.finished_at_ms?;
        if now_ms >= done.saturating_add(ARCHIVE_GIVE_UP_MS) {
            return None; // given up: the cleanup alarm wipes the room
        }
        if self.meta.archive_retry_at_ms.is_some_and(|t| now_ms < t) {
            return None;
        }
        self.finalize_pending = false;
        self.meta.archive_retry_at_ms = Some(now_ms.saturating_add(ARCHIVE_ATTEMPT_LEASE_MS));
        self.meta_dirty = true;
        Some(self.game_record())
    }

    /// True for a finished game whose archive never succeeded.
    pub fn archive_missing(&self) -> bool {
        self.meta.finished_at_ms.is_some() && !self.meta.archived
    }

    /// The record that would be archived (for the error log when the archive is given up on).
    pub fn archive_record(&self) -> NewGameRecord {
        self.game_record()
    }

    fn game_record(&self) -> NewGameRecord {
        let light_name = self
            .meta
            .light
            .as_ref()
            .map(|s| s.name.clone())
            .unwrap_or_else(|| "Light".to_string());
        let dark_name = self
            .meta
            .dark
            .as_ref()
            .map(|s| s.name.clone())
            .unwrap_or_else(|| "Dark".to_string());
        let reason = match self.game.outcome {
            GameOutcome::Win { reason, .. } => serde_json::to_value(reason)
                .ok()
                .and_then(|v| v.as_str().map(str::to_string))
                .unwrap_or_else(|| "win".to_string()),
            GameOutcome::Draw { reason } => serde_json::to_value(reason)
                .ok()
                .and_then(|v| v.as_str().map(str::to_string))
                .unwrap_or_else(|| "draw".to_string()),
            GameOutcome::Ongoing => "ongoing".to_string(),
        };
        let event = format!(
            "Limakhos {} ({})",
            if self.meta.rated { "Rated" } else { "Casual" },
            self.meta.time_control.id()
        );
        let pdn = to_pdn(&self.game, &event, &light_name, &dark_name);
        NewGameRecord {
            id: self.meta.room_id.clone(),
            light_user_id: self.meta.light.as_ref().and_then(|s| s.user_id),
            dark_user_id: self.meta.dark.as_ref().and_then(|s| s.user_id),
            light_name,
            dark_name,
            time_control: self.meta.time_control.id().to_string(),
            rated: self.meta.rated,
            result: self.game.outcome.pdn_result().to_string(),
            reason,
            moves_count: self.game.history.len() as i64,
            pdn,
        }
    }

    /// The D1 archive succeeded (or was already there): record the rating changes (rated
    /// 2-user games) and the seats' new ratings, and mark the game archived.
    pub fn apply_archive_success(&mut self, rating_changes: Option<RatingChangesDto>) {
        if let Some(rc) = &rating_changes {
            if let Some(s) = &mut self.meta.light {
                s.rating = Some(rc.light_after);
            }
            if let Some(s) = &mut self.meta.dark {
                s.rating = Some(rc.dark_after);
            }
        }
        self.meta.rating_changes = rating_changes;
        self.meta.archived = true;
        self.meta.archive_failures = 0;
        self.meta.archive_retry_at_ms = None;
        self.finalize_pending = false;
        self.meta_dirty = true;
    }

    /// The D1 archive failed: stay unarchived and retry after an exponential back-off (30 s
    /// doubling up to 10 min). Returns the failure count.
    pub fn apply_archive_failure(&mut self, now_ms: u64) -> u32 {
        self.meta.archive_failures = self.meta.archive_failures.saturating_add(1);
        let shift = (self.meta.archive_failures - 1).min(16);
        let delay = (ARCHIVE_RETRY_MIN_MS << shift).min(ARCHIVE_RETRY_MAX_MS);
        self.meta.archive_retry_at_ms = Some(now_ms.saturating_add(delay));
        self.finalize_pending = true;
        self.meta_dirty = true;
        self.meta.archive_failures
    }

    // ---- seats ----------------------------------------------------------------------------

    /// LobbyDO matchmaking: put a second player on a seat before any socket connects.
    pub fn reserve_seat(&mut self, req: &ReserveSeat) -> Result<(), String> {
        if self.is_finished() || self.meta.game_started {
            return Err("Room is no longer open".to_string());
        }
        if self.seat(req.color).is_some() {
            return Err("Seat is already taken".to_string());
        }
        if self.meta.rated && req.seat.user.is_none() {
            return Err("Guests cannot play rated games".to_string());
        }
        *self.seat_mut(req.color) = Some(SeatRecord::from_init(&req.seat));
        self.meta_dirty = true;
        Ok(())
    }

    /// Port of `Hub::join_room` (role assignment). `conns` must already be the live counts of the
    /// *other* sockets; this call counts the joining socket in. Callers run [`check_timeout`]
    /// first. Returns the role and display name.
    pub fn join(
        &mut self,
        user: Option<&UserRecord>,
        guest_name: Option<&str>,
        requested_role: Option<&str>,
        now_ms: u64,
    ) -> (ParticipantRole, String) {
        let wants_spectator = requested_role
            .map(|r| r.eq_ignore_ascii_case("spectator"))
            .unwrap_or(false);
        let display_name = match user {
            Some(u) => u.username.clone(),
            None => sanitize_guest_name(guest_name),
        };

        let mut seated_new = false;
        let role = if wants_spectator {
            ParticipantRole::Spectator
        } else if let Some(u) = user {
            let mine = [Color::Light, Color::Dark]
                .into_iter()
                .find(|&c| self.seat(c).as_ref().and_then(|s| s.user_id) == Some(u.id));
            if let Some(c) = mine {
                let seat = self.seat_mut(c).as_mut().unwrap();
                if seat.rating != Some(u.rating) {
                    seat.rating = Some(u.rating);
                    self.meta_dirty = true;
                }
                ParticipantRole::Player(c)
            } else if let Some(c) = self.pick_open_color() {
                *self.seat_mut(c) = Some(SeatRecord {
                    user_id: Some(u.id),
                    name: u.username.clone(),
                    rating: Some(u.rating),
                });
                seated_new = true;
                ParticipantRole::Player(c)
            } else {
                ParticipantRole::Spectator
            }
        } else {
            // Guest: claim a reserved / disconnected guest seat with the same name first.
            // Rated rooms never seat a guest: they can only watch.
            let claim = [Color::Light, Color::Dark].into_iter().find(|&c| {
                self.seat(c)
                    .as_ref()
                    .map(|s| s.user_id.is_none() && s.name == display_name)
                    .unwrap_or(false)
                    && self.conns.player(c) == 0
            });
            if self.meta.rated {
                ParticipantRole::Spectator
            } else if let Some(c) = claim {
                ParticipantRole::Player(c)
            } else if let Some(c) = self.pick_open_color() {
                *self.seat_mut(c) = Some(SeatRecord {
                    user_id: None,
                    name: display_name.clone(),
                    rating: None,
                });
                seated_new = true;
                ParticipantRole::Player(c)
            } else {
                ParticipantRole::Spectator
            }
        };

        self.conns.count_role(role);
        self.note_activity(now_ms);
        if seated_new {
            self.meta_dirty = true;
            self.events.push(RoomEventKind::Updated);
        }
        self.maybe_start_game(now_ms);
        (role, display_name)
    }

    fn pick_open_color(&self) -> Option<Color> {
        if self.meta.light.is_none() {
            Some(Color::Light)
        } else if self.meta.dark.is_none() {
            Some(Color::Dark)
        } else {
            None
        }
    }

    fn maybe_start_game(&mut self, now_ms: u64) {
        if self.meta.game_started || self.game.outcome.is_over() {
            return;
        }
        if self.meta.light.is_some()
            && self.meta.dark.is_some()
            && self.conns.light > 0
            && self.conns.dark > 0
        {
            self.meta.game_started = true;
            self.meta.started_at_ms = Some(now_ms);
            self.meta_dirty = true;
            if self.meta.time_control.is_timed() {
                self.active_started_ms = Some(now_ms);
            }
            self.events.push(RoomEventKind::Started);
        }
    }

    // ---- clocks ---------------------------------------------------------------------------

    fn is_clock_running(&self) -> bool {
        self.meta.game_started && !self.game.outcome.is_over() && self.meta.time_control.is_timed()
    }

    /// Clocks as displayed at `now_ms` (the side to move is charged for the elapsed time).
    pub fn effective_clocks(&self, now_ms: u64) -> ClocksDto {
        let mut light = self.clocks_ms[0];
        let mut dark = self.clocks_ms[1];
        if self.is_clock_running() {
            if let Some(started) = self.active_started_ms {
                let elapsed = now_ms.saturating_sub(started);
                match self.game.position.side_to_move {
                    Color::Light => light = light.saturating_sub(elapsed),
                    Color::Dark => dark = dark.saturating_sub(elapsed),
                }
            }
        }
        ClocksDto { light, dark }
    }

    /// Port of `advance_clock_and_check_timeout`: charge elapsed time to the side to move and flag
    /// it if its clock hit zero. Returns `true` if the game just ended on time.
    pub fn check_timeout(&mut self, now_ms: u64) -> bool {
        if !self.is_clock_running() {
            return false;
        }
        let side = self.game.position.side_to_move;
        let idx = color_idx(side);
        if let Some(started) = self.active_started_ms {
            let elapsed = now_ms.saturating_sub(started);
            self.clocks_ms[idx] = self.clocks_ms[idx].saturating_sub(elapsed);
        }
        self.active_started_ms = Some(now_ms);
        if self.clocks_ms[idx] == 0 {
            let _ = self.game.flag_timeout(side);
            self.finalize_if_over(now_ms);
            return true;
        }
        false
    }

    /// Epoch ms when the side to move flags if nobody moves (timed, running games only).
    pub fn flag_deadline_ms(&self) -> Option<u64> {
        if !self.is_clock_running() {
            return None;
        }
        let started = self.active_started_ms?;
        let idx = color_idx(self.game.position.side_to_move);
        Some(started.saturating_add(self.clocks_ms[idx]))
    }

    /// When the next DO alarm must fire, if at all (pure):
    /// * finished room: `finished + 1 h` (cleanup);
    /// * never-started room: `created + 30 min` (cleanup; pushed out by 30 min when someone is
    ///   still connected at that moment);
    /// * running timed game with a player seat that has **no** live socket: the flag deadline of
    ///   the side to move (connected clients run the clock via `sync`; nobody is there otherwise);
    /// * started game with no socket at all: `last activity + 24 h` (abandoned-room cleanup).
    pub fn next_alarm_ms(&self, now_ms: u64) -> Option<u64> {
        if let Some(done) = self.meta.finished_at_ms {
            if self.meta.archived {
                return Some(done.saturating_add(FINISHED_RETENTION_MS));
            }
            // Not archived yet: the archive retry (or its lease expiring), at the latest the
            // give-up cleanup. A retry time in the past means an attempt is running right now.
            let give_up = done.saturating_add(ARCHIVE_GIVE_UP_MS);
            let retry = match self.meta.archive_retry_at_ms {
                Some(t) if t > now_ms => t,
                Some(_) => now_ms.saturating_add(ARCHIVE_RETRY_MIN_MS),
                None => done.saturating_add(ARCHIVE_RETRY_MIN_MS).max(now_ms),
            };
            return Some(retry.min(give_up));
        }
        if self.game.outcome.is_over() {
            return None;
        }
        if !self.meta.game_started {
            let d = self
                .meta
                .created_at
                .saturating_mul(1000)
                .saturating_add(WAITING_RETENTION_MS);
            return Some(if d <= now_ms {
                now_ms.saturating_add(WAITING_RETENTION_MS)
            } else {
                d
            });
        }
        let flag = if self.conns.light == 0 || self.conns.dark == 0 {
            self.flag_deadline_ms()
        } else {
            None
        };
        let abandon = (self.conns.total() == 0)
            .then(|| self.last_activity_ms.saturating_add(ABANDONED_RETENTION_MS));
        match (flag, abandon) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (a, b) => a.or(b),
        }
    }

    /// True when the room should wipe its storage now.
    pub fn cleanup_due(&self, now_ms: u64) -> bool {
        if let Some(done) = self.meta.finished_at_ms {
            // Never wipe a game that was not archived (it would be lost), until we give up.
            let keep = if self.meta.archived {
                FINISHED_RETENTION_MS
            } else {
                ARCHIVE_GIVE_UP_MS
            };
            return now_ms >= done.saturating_add(keep);
        }
        if !self.meta.game_started {
            let d = self
                .meta
                .created_at
                .saturating_mul(1000)
                .saturating_add(WAITING_RETENTION_MS);
            return now_ms >= d && self.conns.total() == 0;
        }
        // Started but unfinished: abandoned by everybody for a day.
        self.conns.total() == 0
            && now_ms >= self.last_activity_ms.saturating_add(ABANDONED_RETENTION_MS)
    }

    // ---- gameplay -------------------------------------------------------------------------

    fn finalize_if_over(&mut self, now_ms: u64) {
        if !self.game.outcome.is_over() || self.meta.finished_at_ms.is_some() {
            return;
        }
        self.active_started_ms = None;
        self.meta.finished_at_ms = Some(now_ms);
        self.meta.final_clocks_ms = Some(self.clocks_ms);
        self.meta.forced_outcome = Some(self.game.outcome);
        self.meta_dirty = true;
        self.finalize_pending = true;
        self.events.push(RoomEventKind::Finished);
    }

    pub fn handle_move(&mut self, role: ParticipantRole, notation: &str, now_ms: u64) -> Op {
        let color = match role {
            ParticipantRole::Player(c) => c,
            ParticipantRole::Spectator => return Op::err("Spectators cannot make moves"),
        };
        if self.check_timeout(now_ms) {
            return Op {
                changed: true,
                error: Some("Game ended on time".to_string()),
            };
        }
        if self.game.outcome.is_over() {
            return Op::err("Game is already over");
        }
        if !self.meta.game_started {
            return Op::err("Waiting for opponent to join");
        }
        if self.game.position.side_to_move != color {
            return Op::err("It is not your turn");
        }
        let mv = match self.game.play_notation(notation) {
            Ok(mv) => mv,
            Err(e) => return Op::err(e),
        };
        self.last_move = Some(last_move_dto(&mv));
        if self.meta.time_control.is_timed() {
            let idx = color_idx(color);
            self.clocks_ms[idx] =
                self.clocks_ms[idx].saturating_add(self.meta.time_control.increment_ms());
            self.active_started_ms = Some(now_ms);
        }
        self.note_activity(now_ms);
        self.pending_moves.push(MoveRecord {
            ply: self.game.history.len() as u32,
            notation: mv.long_notation(),
            light_ms: self.clocks_ms[0],
            dark_ms: self.clocks_ms[1],
            at_ms: now_ms,
        });
        self.finalize_if_over(now_ms);
        Op::ok()
    }

    pub fn handle_resign(&mut self, role: ParticipantRole, now_ms: u64) -> Op {
        let color = match role {
            ParticipantRole::Player(c) => c,
            ParticipantRole::Spectator => return Op::err("Spectators cannot resign"),
        };
        if self.check_timeout(now_ms) {
            return Op {
                changed: true,
                error: Some("Game already ended on time".to_string()),
            };
        }
        if let Err(e) = self.game.resign(color) {
            return Op::err(e);
        }
        self.finalize_if_over(now_ms);
        Op::ok()
    }

    // ---- views ----------------------------------------------------------------------------

    pub fn summary(&self) -> RoomSummary {
        RoomSummary {
            id: self.meta.room_id.clone(),
            time_control: self.meta.time_control.id().to_string(),
            initial_ms: self.meta.time_control.initial_ms(),
            increment_ms: self.meta.time_control.increment_ms(),
            rated: self.meta.rated,
            private: self.meta.private,
            status: self.status(),
            light: self.seat_dto(Color::Light),
            dark: self.seat_dto(Color::Dark),
            spectators: self.conns.spectators,
            moves_count: self.game.history.len(),
            created_at: self.meta.created_at,
        }
    }

    pub fn snapshot(&self, now_ms: u64) -> RoomStateSnapshot {
        let pos = &self.game.position;
        let legal = self.game.legal_moves();
        let has_capture = legal.first().map(|m| m.is_capture()).unwrap_or(false);

        let mut pieces = Vec::with_capacity(16);
        for sq_num in 1u8..=32 {
            let sq = Square::new_unchecked(sq_num);
            if let Some(p) = pos.piece_at(sq) {
                pieces.push(PieceDto {
                    square: sq_num,
                    color: p.color,
                    kind: p.kind,
                });
            }
        }

        let light_name = self
            .meta
            .light
            .as_ref()
            .map(|s| s.name.as_str())
            .unwrap_or("Light");
        let dark_name = self
            .meta
            .dark
            .as_ref()
            .map(|s| s.name.as_str())
            .unwrap_or("Dark");
        let pdn = to_pdn(
            &self.game,
            &format!("Limakhos ({})", self.meta.time_control.id()),
            light_name,
            dark_name,
        );

        RoomStateSnapshot {
            room_id: self.meta.room_id.clone(),
            status: self.status(),
            time_control: self.meta.time_control.id().to_string(),
            initial_ms: self.meta.time_control.initial_ms(),
            increment_ms: self.meta.time_control.increment_ms(),
            rated: self.meta.rated,
            private: self.meta.private,
            light: self.seat_dto(Color::Light),
            dark: self.seat_dto(Color::Dark),
            spectators: self.conns.spectators,
            fen: to_fen(pos),
            side_to_move: pos.side_to_move,
            king_only_plies: pos.king_only_plies,
            fullmove_number: pos.fullmove_number,
            hash: pos.hash.to_string(),
            pieces,
            has_capture,
            legal_moves: legal.iter().map(|m| move_to_dto(m, &legal)).collect(),
            outcome: self.game.outcome,
            notations: self.game.notations.clone(),
            last_move: self.last_move.clone(),
            clocks_ms: self.effective_clocks(now_ms),
            pdn,
            server_time_ms: now_ms,
            rating_changes: self.meta.rating_changes.clone(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use makhos_core::WinReason;

    const T0: u64 = 1_700_000_000_000;

    fn user(id: i64, name: &str, rating: f64) -> UserRecord {
        UserRecord {
            id,
            username: name.to_string(),
            rating,
            rd: 350.0,
            volatility: 0.06,
            games_played: 0,
            wins: 0,
            losses: 0,
            draws: 0,
            created_at: 0,
        }
    }

    fn init(tc: TimeControl, creator: Option<(Color, SeatInit)>) -> RoomInit {
        RoomInit {
            room_id: "abcd1234".into(),
            time_control: tc,
            rated: false,
            private: true,
            created_at: T0 / 1000,
            creator,
        }
    }

    fn seat_user(u: &UserRecord) -> SeatInit {
        SeatInit {
            name: u.username.clone(),
            user: Some(u.clone()),
        }
    }

    /// Two guests connect to a fresh room and the game starts at `T0`.
    fn started_room(tc: TimeControl) -> (RoomCore, ParticipantRole, ParticipantRole) {
        let mut room = RoomCore::new(init(tc, None));
        let (a, _) = room.join(None, Some("G1"), None, T0);
        let (b, _) = room.join(None, Some("G2"), None, T0);
        assert_eq!(room.status(), RoomStatus::Active);
        (room, a, b)
    }

    #[test]
    fn guests_get_light_then_dark_then_spectator() {
        let mut room = RoomCore::new(init(TimeControl::Rapid5_3, None));
        assert_eq!(room.status(), RoomStatus::Waiting);
        let (r1, n1) = room.join(None, Some("  Alice  "), None, T0);
        assert_eq!(r1, ParticipantRole::Player(Color::Light));
        assert_eq!(n1, "Alice");
        assert_eq!(room.status(), RoomStatus::Waiting);
        let (r2, _) = room.join(None, Some("Bob"), None, T0);
        assert_eq!(r2, ParticipantRole::Player(Color::Dark));
        assert_eq!(room.status(), RoomStatus::Active);
        let (r3, _) = room.join(None, Some("Carol"), None, T0);
        assert_eq!(r3, ParticipantRole::Spectator);
        let (r4, n4) = room.join(None, None, Some("Spectator"), T0);
        assert_eq!(r4, ParticipantRole::Spectator);
        assert_eq!(n4, "Guest");
        assert_eq!(room.connections().spectators, 2);
    }

    #[test]
    fn guest_name_is_truncated_to_24_chars() {
        assert_eq!(sanitize_guest_name(Some(&"x".repeat(40))).len(), 24);
        assert_eq!(sanitize_guest_name(Some("   ")), "Guest");
        assert_eq!(sanitize_guest_name(None), "Guest");
    }

    #[test]
    fn signed_in_creator_seat_is_reclaimed_by_user_id() {
        let alice = user(1, "Alice", 1500.0);
        let bob = user(2, "Bob", 1600.0);
        let mut room = RoomCore::new(init(
            TimeControl::Rapid5_3,
            Some((Color::Dark, seat_user(&alice))),
        ));
        // Bob arrives first and gets the open Light seat; Alice later gets her reserved Dark seat.
        let (rb, _) = room.join(Some(&bob), None, None, T0);
        assert_eq!(rb, ParticipantRole::Player(Color::Light));
        let (ra, _) = room.join(Some(&alice), None, None, T0);
        assert_eq!(ra, ParticipantRole::Player(Color::Dark));
        assert_eq!(room.status(), RoomStatus::Active);
        // Same user from a second tab keeps the same seat.
        let (ra2, _) = room.join(Some(&alice), None, None, T0);
        assert_eq!(ra2, ParticipantRole::Player(Color::Dark));
    }

    #[test]
    fn disconnected_guest_reclaims_seat_by_name_only_when_unconnected() {
        let mut room = RoomCore::new(init(TimeControl::Unlimited, None));
        room.join(None, Some("A"), None, T0);
        room.join(None, Some("B"), None, T0);
        // B disconnects (glue recounts sockets).
        room.set_connections(Connections {
            light: 1,
            dark: 0,
            spectators: 0,
        });
        // An unrelated guest cannot take the occupied-by-name seat.
        let (stranger, _) = room.join(None, Some("C"), None, T0 + 1);
        assert_eq!(stranger, ParticipantRole::Spectator);
        // B comes back under the same name and reclaims Dark.
        let (b2, _) = room.join(None, Some("B"), None, T0 + 2);
        assert_eq!(b2, ParticipantRole::Player(Color::Dark));
        // While Light is still connected, a second "A" is a spectator.
        let (a2, _) = room.join(None, Some("A"), None, T0 + 3);
        assert_eq!(a2, ParticipantRole::Spectator);
    }

    #[test]
    fn reserve_seat_fills_second_seat_and_rejects_taken_or_started() {
        let alice = user(1, "Alice", 1500.0);
        let bob = user(2, "Bob", 1500.0);
        let mut room = RoomCore::new(init(
            TimeControl::Blitz3_2,
            Some((Color::Light, seat_user(&alice))),
        ));
        let req = ReserveSeat {
            color: Color::Dark,
            seat: seat_user(&bob),
        };
        room.reserve_seat(&req).unwrap();
        assert!(room.reserve_seat(&req).is_err());
        let s = room.summary();
        assert_eq!(s.light.as_ref().unwrap().name, "Alice");
        assert_eq!(s.dark.as_ref().unwrap().user_id, Some(2));
        assert!(!s.dark.unwrap().connected);
        assert_eq!(s.status, RoomStatus::Waiting);
        // Both connect -> started; further reservations are refused.
        room.join(Some(&alice), None, None, T0);
        room.join(Some(&bob), None, None, T0);
        assert_eq!(room.status(), RoomStatus::Active);
        let carol = user(3, "Carol", 1500.0);
        assert!(room
            .reserve_seat(&ReserveSeat {
                color: Color::Dark,
                seat: seat_user(&carol)
            })
            .is_err());
    }

    #[test]
    fn game_starts_only_when_both_seats_have_sockets() {
        let mut room = RoomCore::new(init(TimeControl::Rapid5_3, None));
        room.join(None, Some("A"), None, T0);
        let (_, _) = room.join(None, Some("B"), None, T0);
        assert!(room.meta().game_started);
        assert_eq!(room.meta().started_at_ms, Some(T0));

        // Reserved-but-not-connected second seat does not start the game.
        let alice = user(1, "Alice", 1500.0);
        let bob = user(2, "Bob", 1500.0);
        let mut r2 = RoomCore::new(init(
            TimeControl::Rapid5_3,
            Some((Color::Light, seat_user(&alice))),
        ));
        r2.reserve_seat(&ReserveSeat {
            color: Color::Dark,
            seat: seat_user(&bob),
        })
        .unwrap();
        r2.join(Some(&alice), None, None, T0);
        assert_eq!(r2.status(), RoomStatus::Waiting);
        r2.join(Some(&bob), None, None, T0 + 10);
        assert_eq!(r2.status(), RoomStatus::Active);
        assert_eq!(r2.meta().started_at_ms, Some(T0 + 10));
    }

    #[test]
    fn move_rules_errors_match_makhos_server() {
        let (mut room, light, dark) = started_room(TimeControl::Rapid5_3);
        let op = room.handle_move(ParticipantRole::Spectator, "6-10", T0);
        assert_eq!(op.error.as_deref(), Some("Spectators cannot make moves"));
        let op = room.handle_move(dark, "27-23", T0 + 10);
        assert_eq!(op.error.as_deref(), Some("It is not your turn"));
        let op = room.handle_move(light, "1-5", T0 + 10);
        assert!(op.error.unwrap().contains("Illegal"), "illegal move rejected");
        assert!(!op.changed);
        let op = room.handle_move(light, "6-10", T0 + 10);
        assert!(op.changed && op.error.is_none());
        assert_eq!(room.game().position.side_to_move, Color::Dark);
        let op = room.handle_resign(ParticipantRole::Spectator, T0 + 20);
        assert_eq!(op.error.as_deref(), Some("Spectators cannot resign"));

        // Waiting room: moves refused.
        let mut w = RoomCore::new(init(TimeControl::Rapid5_3, None));
        let (a, _) = w.join(None, Some("A"), None, T0);
        let op = w.handle_move(a, "6-10", T0);
        assert_eq!(op.error.as_deref(), Some("Waiting for opponent to join"));
    }

    #[test]
    fn clocks_charge_the_mover_and_add_the_increment() {
        let (mut room, light, dark) = started_room(TimeControl::Rapid5_3);
        // Light thinks for 4 s, then moves: 300000 - 4000 + 3000.
        let op = room.handle_move(light, "6-10", T0 + 4_000);
        assert!(op.error.is_none());
        let snap = room.snapshot(T0 + 4_000);
        assert_eq!(snap.clocks_ms.light, 299_000);
        assert_eq!(snap.clocks_ms.dark, 300_000);
        // Dark's clock now runs from T0+4000.
        let snap = room.snapshot(T0 + 9_000);
        assert_eq!(snap.clocks_ms.dark, 295_000);
        assert_eq!(snap.clocks_ms.light, 299_000);
        let op = room.handle_move(dark, "27-23", T0 + 9_000);
        assert!(op.error.is_none());
        let snap = room.snapshot(T0 + 9_000);
        assert_eq!(snap.clocks_ms.dark, 298_000);
        assert_eq!(snap.notations, vec!["6-10", "27-23"]);
        assert_eq!(snap.last_move.unwrap().to, 23);
    }

    #[test]
    fn check_timeout_is_idempotent_between_moves_and_flags_at_zero() {
        let (mut room, _light, _dark) = started_room(TimeControl::Blitz3_2);
        assert!(!room.check_timeout(T0 + 100_000));
        assert!(!room.check_timeout(T0 + 100_000));
        // 100 s elapsed once (not twice).
        assert_eq!(room.snapshot(T0 + 100_000).clocks_ms.light, 80_000);
        assert!(!room.check_timeout(T0 + 179_999));
        assert!(room.check_timeout(T0 + 180_000));
        assert_eq!(room.status(), RoomStatus::Finished);
        assert_eq!(
            room.game().outcome,
            GameOutcome::Win {
                winner: Color::Dark,
                reason: WinReason::Timeout
            }
        );
        // Second call is a no-op.
        assert!(!room.check_timeout(T0 + 200_000));
        let job = room.take_finalize_job(T0 + 180_000).unwrap();
        assert_eq!(job.result, "0-1");
        assert_eq!(job.reason, "timeout");
        assert!(room.take_finalize_job(T0 + 180_000).is_none());
    }

    #[test]
    fn move_after_flag_time_is_rejected_and_game_ends_on_time() {
        let (mut room, light, _dark) = started_room(TimeControl::Blitz3_2);
        let op = room.handle_move(light, "6-10", T0 + 181_000);
        assert!(op.changed);
        assert_eq!(op.error.as_deref(), Some("Game ended on time"));
        assert_eq!(room.status(), RoomStatus::Finished);
        assert!(room.game().history.is_empty());
        let snap = room.snapshot(T0 + 181_000);
        assert_eq!(snap.clocks_ms.light, 0);
    }

    #[test]
    fn untimed_rooms_never_flag() {
        let (mut room, light, _dark) = started_room(TimeControl::Unlimited);
        assert!(!room.check_timeout(T0 + 10_000_000_000));
        assert!(room.handle_move(light, "6-10", T0 + 10_000_000_000).error.is_none());
        assert_eq!(room.snapshot(T0 + 20_000_000_000).clocks_ms.light, 0);
        assert_eq!(room.flag_deadline_ms(), None);
    }

    #[test]
    fn resign_finishes_and_queues_finalize_and_events() {
        let (mut room, light, dark) = started_room(TimeControl::Rapid5_3);
        room.take_events();
        room.handle_move(light, "6-10", T0 + 1_000);
        room.handle_move(dark, "27-23", T0 + 2_000);
        let op = room.handle_resign(dark, T0 + 3_000);
        assert!(op.changed && op.error.is_none());
        assert_eq!(room.status(), RoomStatus::Finished);
        let snap = room.snapshot(T0 + 4_000);
        assert_eq!(
            snap.outcome,
            GameOutcome::Win {
                winner: Color::Light,
                reason: WinReason::Resignation
            }
        );
        assert!(snap.legal_moves.is_empty());
        // Clocks are frozen after the end.
        assert_eq!(room.snapshot(T0 + 999_999).clocks_ms.light, snap.clocks_ms.light);
        assert_eq!(room.take_events(), vec![RoomEventKind::Finished]);
        let job = room.take_finalize_job(T0 + 3_000).unwrap();
        assert_eq!(job.result, "1-0");
        assert_eq!(job.reason, "resignation");
        assert_eq!(job.moves_count, 2);
        assert!(job.pdn.contains("1. 6-10 27-23 1-0"), "pdn: {}", job.pdn);
        assert_eq!(job.light_name, "G1");
        // Further actions are rejected.
        assert_eq!(
            room.handle_resign(light, T0 + 5_000).error.as_deref(),
            Some("Game is already over")
        );
        assert_eq!(
            room.handle_move(light, "10-14", T0 + 5_000).error.as_deref(),
            Some("Game is already over")
        );
    }

    #[test]
    fn archive_result_sets_rating_changes_and_seat_ratings() {
        let alice = user(1, "Alice", 1500.0);
        let bob = user(2, "Bob", 1500.0);
        let mut room = RoomCore::new(init(
            TimeControl::Rapid5_3,
            Some((Color::Light, seat_user(&alice))),
        ));
        room.reserve_seat(&ReserveSeat {
            color: Color::Dark,
            seat: seat_user(&bob),
        })
        .unwrap();
        let (a, _) = room.join(Some(&alice), None, None, T0);
        room.join(Some(&bob), None, None, T0);
        room.handle_resign(a, T0 + 10);
        let job = room.take_finalize_job(T0 + 10).unwrap();
        assert_eq!(job.light_user_id, Some(1));
        assert_eq!(job.result, "0-1");
        let rc = RatingChangesDto {
            light_before: 1500.0,
            light_after: 1400.0,
            dark_before: 1500.0,
            dark_after: 1600.0,
        };
        room.apply_archive_success(Some(rc.clone()));
        let snap = room.snapshot(T0 + 20);
        assert_eq!(snap.rating_changes, Some(rc));
        assert_eq!(snap.light.unwrap().rating, Some(1400.0));
        assert_eq!(snap.dark.unwrap().rating, Some(1600.0));
        assert!(room.meta().archived);
    }

    #[test]
    fn persist_batches_are_minimal() {
        let (mut room, light, dark) = started_room(TimeControl::Rapid5_3);
        // init + seats + start all collapse into one meta write.
        let p = room.take_persist();
        assert!(p.meta.is_some() && p.moves.is_empty());
        assert!(room.take_persist().is_empty());
        // A move writes one move row and no meta.
        room.handle_move(light, "6-10", T0 + 1_000);
        let p = room.take_persist();
        assert!(p.meta.is_none());
        assert_eq!(p.moves.len(), 1);
        assert_eq!(p.moves[0].ply, 1);
        assert_eq!(p.moves[0].notation, "6-10");
        assert_eq!(p.moves[0].light_ms, 300_000 - 1_000 + 3_000);
        assert_eq!(p.moves[0].at_ms, T0 + 1_000);
        // A rejected move writes nothing.
        room.handle_move(light, "6-10", T0 + 1_500);
        assert!(room.take_persist().is_empty());
        // Re-joining as the same signed-in-less guest after a disconnect changes no meta.
        room.set_connections(Connections {
            light: 1,
            dark: 0,
            spectators: 0,
        });
        room.join(None, Some("G2"), None, T0 + 2_000);
        assert!(room.take_persist().is_empty());
        // Finishing: last move row + one meta row.
        room.handle_move(dark, "27-23", T0 + 3_000);
        room.handle_resign(dark, T0 + 4_000);
        let p = room.take_persist();
        assert_eq!(p.moves.len(), 1);
        assert!(p.meta.unwrap().finished_at_ms.is_some());
    }

    #[test]
    fn rebuild_replays_moves_and_restores_clocks() {
        let (mut room, light, dark) = started_room(TimeControl::Rapid5_3);
        let mut meta = room.take_persist().meta.unwrap();
        let mut moves = Vec::new();
        for (i, (who, mv, at)) in [(light, "6-10", 2_000u64), (dark, "27-23", 5_000), (light, "10-14", 9_000)]
            .into_iter()
            .enumerate()
        {
            let op = room.handle_move(who, mv, T0 + at);
            assert!(op.error.is_none(), "{i}: {:?}", op.error);
            moves.extend(room.take_persist().moves);
        }
        let snap_before = room.snapshot(T0 + 12_000);

        // Wake after eviction.
        let mut woke = RoomCore::rebuild(meta.clone(), &moves, T0 + 20_000).unwrap();
        woke.set_connections(room.connections());
        let snap_after = woke.snapshot(T0 + 12_000);
        assert_eq!(
            serde_json::to_value(&snap_before).unwrap(),
            serde_json::to_value(&snap_after).unwrap()
        );
        assert_eq!(woke.status(), RoomStatus::Active);
        // And the rebuilt room keeps charging the right side.
        assert!(woke.handle_move(dark, "23-18", T0 + 13_000).error.is_none());

        // Finished meta: outcome and frozen clocks survive.
        room.handle_resign(dark, T0 + 15_000);
        meta = room.take_persist().meta.unwrap();
        let fin = RoomCore::rebuild(meta, &moves, T0 + 20_000).unwrap();
        assert!(fin.is_finished());
        assert_eq!(
            fin.snapshot(T0 + 99_000).clocks_ms.light,
            room.snapshot(T0 + 99_000).clocks_ms.light
        );
        assert_eq!(fin.meta().finished_at_ms, Some(T0 + 15_000));
        // Not archived yet -> the job is re-armed.
        let mut fin = fin;
        assert!(fin.take_finalize_job(T0 + 20_000).is_some());
    }

    #[test]
    fn rebuild_with_no_moves_uses_started_at_for_the_clock() {
        let (mut room, _l, _d) = started_room(TimeControl::Blitz3_2);
        let meta = room.take_persist().meta.unwrap();
        let mut woke = RoomCore::rebuild(meta, &[], T0).unwrap();
        assert_eq!(woke.snapshot(T0 + 10_000).clocks_ms.light, 170_000);
        assert!(woke.check_timeout(T0 + 180_000));
    }

    #[test]
    fn rebuild_rejects_a_corrupt_move_list() {
        let (mut room, light, _d) = started_room(TimeControl::Rapid5_3);
        let meta = room.take_persist().meta.unwrap();
        room.handle_move(light, "6-10", T0 + 1);
        let mut moves = room.take_persist().moves;
        moves[0].notation = "1-5".into();
        assert!(RoomCore::rebuild(meta.clone(), &moves, T0).is_err());
        moves[0].notation = "6-10".into();
        moves[0].ply = 2;
        assert!(RoomCore::rebuild(meta, &moves, T0).is_err());
    }

    #[test]
    fn rebuild_replays_multi_capture_long_notation() {
        // Play a real game until a capture happens, then verify the replay matches.
        let mut game = GameState::new();
        let mut list = Vec::new();
        let mut saw_capture = false;
        for _ in 0..60 {
            let legal = game.legal_moves();
            if legal.is_empty() || game.outcome.is_over() {
                break;
            }
            // Prefer captures (to exercise long notation), else the first move.
            let mv = legal
                .iter()
                .max_by_key(|m| m.captures.len())
                .unwrap()
                .clone();
            saw_capture |= mv.is_capture();
            list.push(MoveRecord {
                ply: list.len() as u32 + 1,
                notation: mv.long_notation(),
                light_ms: 0,
                dark_ms: 0,
                at_ms: 0,
            });
            game.play_move(&mv).unwrap();
        }
        assert!(saw_capture);
        let meta = RoomCore::new(init(TimeControl::Unlimited, None)).meta().clone();
        let core = RoomCore::rebuild(meta, &list, T0).unwrap();
        assert_eq!(core.game().position.hash, game.position.hash);
        assert_eq!(core.game().notations, game.notations);
        assert_eq!(core.game().outcome, game.outcome);
    }

    /// Cost of the wake path (replay + snapshot) for a long game; the Free plan allows 10 ms CPU
    /// per invocation. Run with `cargo test --release -- --ignored --nocapture replay_cost`.
    #[test]
    #[ignore]
    fn replay_cost_for_a_long_game() {
        let mut game = GameState::new();
        let mut list = Vec::new();
        for i in 0..400usize {
            let legal = game.legal_moves();
            if legal.is_empty() || game.outcome.is_over() {
                break;
            }
            let mv = legal[i % legal.len()].clone();
            list.push(MoveRecord {
                ply: list.len() as u32 + 1,
                notation: mv.long_notation(),
                light_ms: 0,
                dark_ms: 0,
                at_ms: 0,
            });
            game.play_move(&mv).unwrap();
        }
        let meta = RoomCore::new(init(TimeControl::Unlimited, None)).meta().clone();
        let t = std::time::Instant::now();
        let core = RoomCore::rebuild(meta, &list, T0).unwrap();
        let replay = t.elapsed();
        let t = std::time::Instant::now();
        let snap = core.snapshot(T0);
        let snapshot = t.elapsed();
        let t = std::time::Instant::now();
        let json = serde_json::to_string(&snap).unwrap();
        let ser = t.elapsed();
        println!(
            "plies={} replay={replay:?} snapshot={snapshot:?} serialize={ser:?} json_bytes={}",
            list.len(),
            json.len()
        );
    }

    #[test]
    fn snapshot_json_shape_matches_makhos_server() {
        let (room, _l, _d) = started_room(TimeControl::Rapid5_3);
        let v = serde_json::to_value(room.snapshot(T0)).unwrap();
        let obj = v.as_object().unwrap();
        for key in [
            "room_id",
            "status",
            "time_control",
            "initial_ms",
            "increment_ms",
            "rated",
            "private",
            "light",
            "dark",
            "spectators",
            "fen",
            "side_to_move",
            "king_only_plies",
            "fullmove_number",
            "hash",
            "pieces",
            "has_capture",
            "legal_moves",
            "outcome",
            "notations",
            "last_move",
            "clocks_ms",
            "pdn",
            "server_time_ms",
            "rating_changes",
        ] {
            assert!(obj.contains_key(key), "missing {key}");
        }
        assert_eq!(obj.len(), 25);
        assert_eq!(v["status"], "active");
        assert_eq!(v["side_to_move"], "light");
        assert_eq!(v["outcome"]["type"], "ongoing");
        assert_eq!(v["legal_moves"].as_array().unwrap().len(), 7);
        assert_eq!(v["pieces"].as_array().unwrap().len(), 16);
        assert_eq!(v["clocks_ms"]["light"], 300_000);
        assert_eq!(v["light"]["connected"], true);
        assert_eq!(v["server_time_ms"], T0);
        let lm = &v["legal_moves"][0];
        for key in ["from", "to", "path", "captures", "promotes", "short_notation", "long_notation", "notation"] {
            assert!(lm.get(key).is_some(), "legal move missing {key}");
        }
        assert!(v["last_move"].is_null() && v["rating_changes"].is_null());
        assert!(v["pdn"].as_str().unwrap().contains("[Event \"Limakhos (5+3)\"]"));
    }

    #[test]
    fn summary_reflects_connections() {
        let (mut room, _l, _d) = started_room(TimeControl::Rapid5_3);
        let s = room.summary();
        assert_eq!(s.status, RoomStatus::Active);
        assert!(s.light.as_ref().unwrap().connected);
        room.set_connections(Connections {
            light: 0,
            dark: 1,
            spectators: 3,
        });
        let s = room.summary();
        assert!(!s.light.unwrap().connected);
        assert_eq!(s.spectators, 3);
        assert_eq!(s.created_at, T0 / 1000);
    }

    #[test]
    fn events_for_lobby() {
        let mut room = RoomCore::new(init(TimeControl::Rapid5_3, None));
        assert!(room.take_events().is_empty());
        room.join(None, Some("A"), None, T0);
        assert_eq!(room.take_events(), vec![RoomEventKind::Updated]);
        room.join(None, Some("B"), None, T0);
        assert_eq!(
            room.take_events(),
            vec![RoomEventKind::Updated, RoomEventKind::Started]
        );
        // A spectator joining notifies nothing.
        room.join(None, Some("C"), Some("spectator"), T0);
        assert!(room.take_events().is_empty());
    }

    // ---- alarm planning ---------------------------------------------------------------------

    #[test]
    fn alarm_for_waiting_room_is_created_plus_30_minutes() {
        let mut room = RoomCore::new(init(TimeControl::Rapid5_3, None));
        let created_ms = T0 / 1000 * 1000;
        assert_eq!(room.next_alarm_ms(T0), Some(created_ms + 30 * 60_000));
        assert!(!room.cleanup_due(T0 + 29 * 60_000));
        assert!(room.cleanup_due(T0 + 30 * 60_000));
        // Somebody is still waiting at the deadline: not wiped, pushed out.
        room.join(None, Some("A"), None, T0);
        let late = T0 + 31 * 60_000;
        assert!(!room.cleanup_due(late));
        assert_eq!(room.next_alarm_ms(late), Some(late + 30 * 60_000));
    }

    #[test]
    fn no_alarm_while_both_players_are_connected() {
        let (room, _l, _d) = started_room(TimeControl::Rapid5_3);
        assert_eq!(room.next_alarm_ms(T0 + 1), None);
        assert!(!room.cleanup_due(T0 + 99_999_999));
    }

    #[test]
    fn flag_alarm_only_when_a_player_seat_has_no_connection() {
        let (mut room, light, _d) = started_room(TimeControl::Rapid5_3);
        room.handle_move(light, "6-10", T0 + 5_000);
        // Dark to move, dark's clock 300 s running since T0+5000; dark seat disconnected.
        room.set_connections(Connections {
            light: 1,
            dark: 0,
            spectators: 0,
        });
        assert_eq!(room.next_alarm_ms(T0 + 6_000), Some(T0 + 5_000 + 300_000));
        // Light disconnected instead: deadline is still dark's (side to move).
        room.set_connections(Connections {
            light: 0,
            dark: 1,
            spectators: 0,
        });
        assert_eq!(room.flag_deadline_ms(), Some(T0 + 305_000));
        assert_eq!(room.next_alarm_ms(T0 + 6_000), Some(T0 + 305_000));
        // Both back: cleared.
        room.set_connections(Connections {
            light: 1,
            dark: 1,
            spectators: 0,
        });
        assert_eq!(room.next_alarm_ms(T0 + 6_000), None);
        // Untimed game never needs a flag alarm; with one seat still connected, no alarm at all.
        let (mut u, _l, _d) = started_room(TimeControl::Unlimited);
        u.set_connections(Connections {
            light: 1,
            dark: 0,
            spectators: 0,
        });
        assert_eq!(u.next_alarm_ms(T0), None);
        // ...but a started room that everybody left is wiped a day after the last activity.
        u.set_connections(Connections::default());
        assert_eq!(u.next_alarm_ms(T0), Some(T0 + ABANDONED_RETENTION_MS));
        assert!(!u.cleanup_due(T0 + ABANDONED_RETENTION_MS - 1));
        assert!(u.cleanup_due(T0 + ABANDONED_RETENTION_MS));
        u.note_activity(T0 + 1_000);
        assert_eq!(u.next_alarm_ms(T0), Some(T0 + 1_000 + ABANDONED_RETENTION_MS));
        u.set_connections(Connections {
            light: 1,
            dark: 0,
            spectators: 0,
        });
        assert!(!u.cleanup_due(T0 + 10 * ABANDONED_RETENTION_MS));
    }

    #[test]
    fn firing_the_flag_alarm_ends_the_game_and_schedules_cleanup() {
        let (mut room, _l, _d) = started_room(TimeControl::Blitz3_2);
        room.set_connections(Connections::default());
        let deadline = room.next_alarm_ms(T0 + 1).unwrap();
        assert_eq!(deadline, T0 + 180_000);
        assert!(!room.check_timeout(deadline - 1));
        assert!(room.check_timeout(deadline));
        // Until the archive succeeded the alarm is the archive safety net, not the 1 h cleanup.
        assert_eq!(room.next_alarm_ms(deadline), Some(deadline + ARCHIVE_RETRY_MIN_MS));
        assert!(room.take_finalize_job(deadline).is_some());
        room.apply_archive_success(None);
        assert_eq!(room.next_alarm_ms(deadline), Some(deadline + FINISHED_RETENTION_MS));
        assert!(!room.cleanup_due(deadline + FINISHED_RETENTION_MS - 1));
        assert!(room.cleanup_due(deadline + FINISHED_RETENTION_MS));
    }

    // ---- game-end durability ----------------------------------------------------------------

    /// A finished (resigned) room with its end already written to storage and the archive job taken.
    fn resigned_room() -> (RoomCore, NewGameRecord) {
        let (mut room, light, _d) = started_room(TimeControl::Rapid5_3);
        room.handle_move(light, "6-10", T0 + 1_000);
        room.handle_resign(light, T0 + 2_000);
        let job = room.take_finalize_job(T0 + 2_000).expect("job at game end");
        (room, job)
    }

    #[test]
    fn failed_archive_is_not_marked_archived_and_schedules_a_retry_without_cleanup() {
        let (mut room, job) = resigned_room();
        assert_eq!(job.result, "0-1");
        // The finish is in the meta handed to the glue *before* D1 is awaited.
        let meta = room.take_persist().meta.expect("meta persisted before the D1 await");
        assert_eq!(meta.finished_at_ms, Some(T0 + 2_000));
        assert!(meta.forced_outcome.is_some());
        assert!(!meta.archived);
        assert_eq!(meta.archive_retry_at_ms, Some(T0 + 2_000 + ARCHIVE_ATTEMPT_LEASE_MS));
        // While the attempt runs: no second job, an alarm at the lease, no cleanup.
        assert!(room.take_finalize_job(T0 + 2_001).is_none());
        assert_eq!(room.next_alarm_ms(T0 + 2_001), Some(T0 + 2_000 + ARCHIVE_ATTEMPT_LEASE_MS));
        assert!(!room.cleanup_due(T0 + 2_001));

        // D1 fails: still unarchived, retry in 30 s, nothing wiped (not even after the 1 h retention).
        let fail_at = T0 + 3_000;
        assert_eq!(room.apply_archive_failure(fail_at), 1);
        assert!(!room.meta().archived && room.meta().rating_changes.is_none());
        assert!(room.archive_missing());
        let p = room.take_persist();
        assert_eq!(p.meta.unwrap().archive_retry_at_ms, Some(fail_at + ARCHIVE_RETRY_MIN_MS));
        assert_eq!(room.next_alarm_ms(fail_at), Some(fail_at + ARCHIVE_RETRY_MIN_MS));
        assert!(!room.cleanup_due(T0 + 2_000 + FINISHED_RETENTION_MS + 1));
        assert!(!room.cleanup_due(T0 + 2_000 + ARCHIVE_GIVE_UP_MS - 1));
        // Not due before the back-off elapsed, due right after.
        assert!(room.take_finalize_job(fail_at + ARCHIVE_RETRY_MIN_MS - 1).is_none());
        let retry = room.take_finalize_job(fail_at + ARCHIVE_RETRY_MIN_MS).expect("retry job");
        assert_eq!(retry.id, job.id);

        // Success finally: archived, normal 1 h cleanup applies from the finish time.
        room.apply_archive_success(None);
        assert!(room.meta().archived && room.meta().archive_retry_at_ms.is_none());
        assert_eq!(room.next_alarm_ms(T0 + 4_000), Some(T0 + 2_000 + FINISHED_RETENTION_MS));
        assert!(room.cleanup_due(T0 + 2_000 + FINISHED_RETENTION_MS));
        assert!(room.take_finalize_job(T0 + 99_000_000).is_none());
    }

    #[test]
    fn archive_retry_backs_off_exponentially_and_gives_up_after_a_day() {
        let (mut room, _job) = resigned_room();
        let mut now = T0 + 3_000;
        let mut delays = Vec::new();
        for _ in 0..7 {
            room.apply_archive_failure(now);
            let at = room.meta().archive_retry_at_ms.unwrap();
            delays.push(at - now);
            now = at;
            assert!(room.take_finalize_job(now).is_some());
        }
        assert_eq!(
            delays,
            vec![30_000, 60_000, 120_000, 240_000, 480_000, 600_000, 600_000],
            "doubling, capped at 10 min"
        );
        // Past the give-up point there is no further attempt and the room may be wiped.
        room.apply_archive_failure(now);
        let give_up = T0 + 2_000 + ARCHIVE_GIVE_UP_MS;
        assert!(room.take_finalize_job(give_up).is_none());
        assert!(!room.cleanup_due(give_up - 1));
        assert!(room.cleanup_due(give_up));
        assert!(room.next_alarm_ms(give_up - 1_000).unwrap() <= give_up);
    }

    #[test]
    fn rebuild_after_a_crash_between_move_row_and_meta_write_records_the_end() {
        // Play a deterministic game to its natural end (no resign/flag), then hand `rebuild` a
        // meta that never recorded it: the DO died between the last move row and the meta write.
        let mut game = GameState::new();
        let mut list = Vec::new();
        for _ in 0..600 {
            if game.outcome.is_over() {
                break;
            }
            let legal = game.legal_moves();
            let idx = list.len() * 7 % legal.len();
            let mv = legal[idx].clone();
            list.push(MoveRecord {
                ply: list.len() as u32 + 1,
                notation: mv.long_notation(),
                light_ms: 111,
                dark_ms: 222,
                at_ms: T0 + list.len() as u64,
            });
            game.play_move(&mv).unwrap();
        }
        assert!(game.outcome.is_over(), "the scripted game must end naturally");
        let mut meta = RoomCore::new(init(TimeControl::Rapid5_3, None)).meta().clone();
        meta.game_started = true;
        meta.started_at_ms = Some(T0);
        let now = T0 + 5_000_000;
        let mut room = RoomCore::rebuild(meta, &list, now).unwrap();
        assert!(room.is_finished());
        assert_eq!(room.meta().finished_at_ms, Some(now));
        assert_eq!(room.meta().final_clocks_ms, Some([111, 222]));
        assert!(room.meta().forced_outcome.is_some());
        assert_eq!(room.take_events(), vec![RoomEventKind::Finished]);
        assert!(room.take_persist().meta.is_some(), "the recorded end is persisted");
        assert_eq!(room.next_alarm_ms(now), Some(now + ARCHIVE_RETRY_MIN_MS));
        let job = room.take_finalize_job(now).expect("archived later");
        assert_eq!(job.moves_count, list.len() as i64);
        room.apply_archive_success(None);
        assert_eq!(room.next_alarm_ms(now), Some(now + FINISHED_RETENTION_MS));
    }

    #[test]
    fn rebuild_of_an_unarchived_finished_room_rearms_the_job_and_keeps_the_back_off() {
        let (mut room, _job) = resigned_room();
        room.apply_archive_failure(T0 + 3_000);
        let meta = room.take_persist().meta.unwrap();
        let moves = vec![MoveRecord {
            ply: 1,
            notation: "6-10".into(),
            light_ms: 0,
            dark_ms: 0,
            at_ms: T0 + 1_000,
        }];
        let mut woke = RoomCore::rebuild(meta, &moves, T0 + 4_000).unwrap();
        assert!(woke.is_finished() && woke.take_events().is_empty(), "no second Finished event");
        assert!(woke.take_finalize_job(T0 + 4_000).is_none(), "still backing off");
        assert!(woke.take_finalize_job(T0 + 3_000 + ARCHIVE_RETRY_MIN_MS).is_some());
    }

    // ---- guests in rated rooms ---------------------------------------------------------------

    fn rated_init(creator: Option<(Color, SeatInit)>) -> RoomInit {
        RoomInit {
            rated: true,
            ..init(TimeControl::Rapid5_3, creator)
        }
    }

    #[test]
    fn guests_only_spectate_rated_rooms() {
        let alice = user(1, "Alice", 1500.0);
        let mut room = RoomCore::new(rated_init(Some((Color::Light, seat_user(&alice)))));
        // The open dark seat is not for a guest...
        let (g, _) = room.join(None, Some("Randy"), None, T0);
        assert_eq!(g, ParticipantRole::Spectator);
        assert!(room.meta().dark.is_none(), "no guest seat was created");
        assert_eq!(room.status(), RoomStatus::Waiting);
        assert!(room.take_events().is_empty());
        // ...but a signed-in user takes it and the game starts.
        let bob = user(2, "Bob", 1500.0);
        let (a, _) = room.join(Some(&alice), None, None, T0);
        let (b, _) = room.join(Some(&bob), None, None, T0);
        assert_eq!((a, b), (ParticipantRole::Player(Color::Light), ParticipantRole::Player(Color::Dark)));
        assert_eq!(room.status(), RoomStatus::Active);
        // Two guests in a fresh rated room: both spectate.
        let mut empty = RoomCore::new(rated_init(None));
        assert_eq!(empty.join(None, Some("A"), None, T0).0, ParticipantRole::Spectator);
        assert_eq!(empty.join(None, Some("B"), None, T0).0, ParticipantRole::Spectator);
        assert!(empty.meta().light.is_none() && empty.meta().dark.is_none());
    }

    #[test]
    fn guest_reservation_and_guest_creator_are_refused_for_rated_rooms() {
        let alice = user(1, "Alice", 1500.0);
        let mut room = RoomCore::new(rated_init(Some((Color::Light, seat_user(&alice)))));
        let guest = ReserveSeat {
            color: Color::Dark,
            seat: SeatInit {
                name: "Randy".into(),
                user: None,
            },
        };
        assert!(room.reserve_seat(&guest).is_err());
        assert!(room.meta().dark.is_none());
        let bob = user(2, "Bob", 1500.0);
        room.reserve_seat(&ReserveSeat {
            color: Color::Dark,
            seat: seat_user(&bob),
        })
        .unwrap();
        // A guest creator is never seated in a rated room, but is in a casual one.
        let guest_creator = SeatInit {
            name: "Randy".into(),
            user: None,
        };
        let rated = RoomCore::new(rated_init(Some((Color::Light, guest_creator.clone()))));
        assert!(rated.meta().light.is_none());
        let casual = RoomCore::new(init(TimeControl::Rapid5_3, Some((Color::Light, guest_creator))));
        assert!(casual.meta().light.is_some());
        // A casual room still seats guests.
        let mut c = RoomCore::new(init(TimeControl::Rapid5_3, None));
        assert_eq!(c.join(None, Some("G"), None, T0).0, ParticipantRole::Player(Color::Light));
        assert!(c
            .reserve_seat(&ReserveSeat {
                color: Color::Dark,
                seat: SeatInit {
                    name: "H".into(),
                    user: None
                }
            })
            .is_ok());
    }

    #[test]
    fn meta_round_trips_through_json() {
        let (mut room, light, _d) = started_room(TimeControl::Rapid5_3);
        room.handle_resign(light, T0 + 5);
        let meta = room.take_persist().meta.unwrap();
        let s = serde_json::to_string(&meta).unwrap();
        let back: RoomMeta = serde_json::from_str(&s).unwrap();
        assert_eq!(back, meta);
        let mv = MoveRecord {
            ply: 1,
            notation: "6-10".into(),
            light_ms: 1,
            dark_ms: 2,
            at_ms: 3,
        };
        let back: MoveRecord = serde_json::from_str(&serde_json::to_string(&mv).unwrap()).unwrap();
        assert_eq!(back, mv);
    }
}
