//! Pure matchmaking / open-room bookkeeping for LobbyDO. **No `worker` dependency.**
//!
//! OWNERSHIP: lobby agent (implemented by the DO agent). Mirrors `Hub::create_or_matchmake` /
//! `Hub::list_rooms` from `makhos-server/src/room.rs`:
//! * public rooms are matched by (time control, rated flag); a caller never matches their own room
//!   (same `user_id`); the oldest compatible waiting room is joined, otherwise a new room is created;
//! * private rooms are created but never matched;
//! * `RoomNotification`s (`Started`/`Finished`/`Deleted`/`Updated`) keep the list correct.
//!
//! The *listing* (`list_rooms`) shows public rooms that are not finished (waiting and active), newest
//! first, capped at [`MAX_LISTED_ROOMS`], so the web client can offer "join" for open seats and
//! "watch" for running games. Private rooms are tracked (so the lobby knows about them) but never
//! listed: they are reachable by direct link only.
//!
//! Notifications from RoomDOs are separate subrequests and can arrive out of order, so each carries
//! a `rev`; stale ones are ignored and a finished / deleted room is never resurrected.
//!
//! Decisions return data ([`CreatePlan`]) for `lobby_do.rs` to execute (call RoomDO `/init`,
//! `/join-reserved`, persist rows); ids and the clock are injected so tests are deterministic.

use crate::room_logic::{sanitize_guest_name, WAITING_RETENTION_MS};
use crate::types::{
    CreateRoomResult, LobbyCreateRequest, PlayerSeatDto, ReserveSeat, RoomEventKind, RoomInit, RoomNotification,
    RoomStatus, RoomSummary, SeatInit, TimeControl, UserRecord,
};
use makhos_core::Color;
use std::collections::HashMap;

/// At most this many rooms are returned by [`LobbyState::list_rooms`] (newest first).
pub const MAX_LISTED_ROOMS: usize = 50;

/// Rooms older than this are dropped from the list even if no `Deleted` notification arrived.
pub const MAX_ROOM_AGE_SECS: u64 = 48 * 60 * 60;

/// What the glue has to persist after a state change.
#[derive(Clone, Debug)]
pub enum Change {
    None,
    Upsert(RoomSummary),
    Remove(String),
}

/// What `POST /create` has to do.
#[derive(Clone, Debug)]
pub enum CreatePlan {
    /// The caller already waits in this room (matchmaking click twice): nothing to do.
    Existing { room: RoomSummary, assigned: Color },
    /// Seat the caller in the existing open room via RoomDO `/join-reserved`
    /// (`reserve == None`: the caller is anonymous, nothing to seat).
    Join {
        room: RoomSummary,
        color: Color,
        reserve: Option<ReserveSeat>,
    },
    /// Create a brand new room via RoomDO `/init`.
    New {
        init: RoomInit,
        assigned_color: Option<Color>,
    },
}

/// In-memory view of open rooms; LobbyDO persists each row to its SQLite storage.
#[derive(Clone, Debug, Default)]
pub struct LobbyState {
    rooms: Vec<RoomSummary>,
    /// Last notification `rev` applied per room, plus a tombstone once the room is finished or
    /// deleted. In memory only: after a LobbyDO eviction the (millisecond-wide) race window for a
    /// stale notification is simply open again.
    seen: HashMap<String, Seen>,
}

#[derive(Clone, Copy, Debug)]
struct Seen {
    rev: u64,
    /// Finished or deleted: later `Started` / `Updated` notifications are ignored.
    gone: bool,
    /// When the tombstone was made (unix seconds), for pruning.
    ts_secs: u64,
}

pub fn seat_from_caller(user: Option<&UserRecord>, guest_name: Option<&str>) -> SeatInit {
    match user {
        Some(u) => SeatInit {
            name: u.username.clone(),
            user: Some(u.clone()),
        },
        None => SeatInit {
            name: sanitize_guest_name(guest_name),
            user: None,
        },
    }
}

fn seat_dto(seat: &SeatInit) -> PlayerSeatDto {
    PlayerSeatDto {
        name: seat.name.clone(),
        user_id: seat.user.as_ref().map(|u| u.id),
        rating: seat.user.as_ref().map(|u| u.rating),
        connected: false,
    }
}

/// The summary a freshly initialised room will report: inserted into the list *before* the
/// `/init` call is awaited so concurrent matchmaking requests already see the room.
pub fn provisional_summary(init: &RoomInit) -> RoomSummary {
    let (mut light, mut dark) = (None, None);
    if let Some((color, seat)) = &init.creator {
        match color {
            Color::Light => light = Some(seat_dto(seat)),
            Color::Dark => dark = Some(seat_dto(seat)),
        }
    }
    RoomSummary {
        id: init.room_id.clone(),
        time_control: init.time_control.id().to_string(),
        initial_ms: init.time_control.initial_ms(),
        increment_ms: init.time_control.increment_ms(),
        rated: init.rated,
        private: init.private,
        status: RoomStatus::Waiting,
        light,
        dark,
        spectators: 0,
        moves_count: 0,
        created_at: init.created_at,
    }
}

pub fn ws_path(room_id: &str) -> String {
    format!("/ws/room/{room_id}")
}

pub fn create_result(room: RoomSummary, matched: bool, assigned: Option<Color>) -> CreateRoomResult {
    let ws_path = ws_path(&room.id);
    CreateRoomResult {
        room,
        matched,
        assigned_color: assigned,
        ws_path,
    }
}

impl LobbyState {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn from_rooms(rooms: Vec<RoomSummary>) -> Self {
        Self {
            rooms,
            seen: HashMap::new(),
        }
    }

    /// The id is listed, or was finished / deleted recently (so it must not be handed out again).
    pub fn contains(&self, room_id: &str) -> bool {
        self.rooms.iter().any(|r| r.id == room_id) || self.seen.get(room_id).is_some_and(|s| s.gone)
    }

    pub fn get(&self, room_id: &str) -> Option<&RoomSummary> {
        self.rooms.iter().find(|r| r.id == room_id)
    }

    pub fn len(&self) -> usize {
        self.rooms.len()
    }

    pub fn is_empty(&self) -> bool {
        self.rooms.is_empty()
    }

    /// Insert or replace the cached summary of a room (finished rooms are removed instead, and
    /// rooms known finished / deleted are not re-inserted).
    pub fn upsert(&mut self, summary: RoomSummary) -> Change {
        if summary.status == RoomStatus::Finished {
            self.mark_gone(&summary.id, 0, summary.created_at);
            return self.remove(&summary.id);
        }
        // A room known finished / deleted is never resurrected (late upserts, rollbacks).
        if self.seen.get(&summary.id).is_some_and(|s| s.gone) {
            return Change::None;
        }
        match self.rooms.iter_mut().find(|r| r.id == summary.id) {
            Some(slot) => *slot = summary.clone(),
            None => self.rooms.push(summary.clone()),
        }
        Change::Upsert(summary)
    }

    pub fn remove(&mut self, room_id: &str) -> Change {
        let before = self.rooms.len();
        self.rooms.retain(|r| r.id != room_id);
        if self.rooms.len() == before {
            Change::None
        } else {
            Change::Remove(room_id.to_string())
        }
    }

    fn mark_gone(&mut self, room_id: &str, rev: u64, fallback_secs: u64) {
        let prev = self.seen.get(room_id).map(|s| s.rev).unwrap_or(0);
        let rev = rev.max(prev);
        let ts_secs = if rev > 0 { rev / 1000 } else { fallback_secs };
        self.seen.insert(
            room_id.to_string(),
            Seen {
                rev,
                gone: true,
                ts_secs,
            },
        );
    }

    /// Apply a RoomDO notification to the room list. A notification whose `rev` is not newer than
    /// the last applied one is ignored (out-of-order delivery), and so is any `Started` /
    /// `Updated` for a room already known finished or deleted. `rev == 0` is unversioned: applied
    /// unless the room is known gone.
    pub fn apply_notification(&mut self, n: &RoomNotification) -> Change {
        let seen = self.seen.get(&n.room_id).copied();
        if n.rev > 0 && seen.is_some_and(|s| n.rev <= s.rev) {
            return Change::None;
        }
        match n.kind {
            RoomEventKind::Deleted | RoomEventKind::Finished => {
                self.mark_gone(&n.room_id, n.rev, 0);
                self.remove(&n.room_id)
            }
            RoomEventKind::Started | RoomEventKind::Updated => {
                if seen.is_some_and(|s| s.gone) {
                    return Change::None;
                }
                let Some(summary) = &n.summary else {
                    return Change::None;
                };
                if n.rev > 0 {
                    self.seen.insert(
                        n.room_id.clone(),
                        Seen {
                            rev: n.rev,
                            gone: false,
                            ts_secs: 0,
                        },
                    );
                }
                self.upsert(summary.clone())
            }
        }
    }

    /// Mark a seat as taken in the cached summary (before the RoomDO confirmed it) so a concurrent
    /// matchmaking request cannot pick the same seat. Returns the previous summary for rollback.
    pub fn reserve_provisional(
        &mut self,
        room_id: &str,
        color: Color,
        seat: &SeatInit,
    ) -> Option<RoomSummary> {
        let room = self.rooms.iter_mut().find(|r| r.id == room_id)?;
        let before = room.clone();
        match color {
            Color::Light => room.light = Some(seat_dto(seat)),
            Color::Dark => room.dark = Some(seat_dto(seat)),
        }
        Some(before)
    }

    /// Drop rooms whose RoomDO surely deleted itself without a `Deleted` notification arriving.
    /// Returns the ids removed.
    pub fn prune_stale(&mut self, now_secs: u64) -> Vec<String> {
        let mut gone = Vec::new();
        self.rooms.retain(|r| {
            let stale = now_secs > r.created_at.saturating_add(MAX_ROOM_AGE_SECS);
            if stale {
                gone.push(r.id.clone());
            }
            !stale
        });
        // Forget revs of rooms that are no longer listed and tombstones past the room age limit.
        let rooms = &self.rooms;
        self.seen.retain(|id, s| {
            if s.gone {
                s.ts_secs.saturating_add(MAX_ROOM_AGE_SECS) >= now_secs
            } else {
                rooms.iter().any(|r| &r.id == id)
            }
        });
        gone
    }

    /// The public room list: non-finished **public** rooms (waiting to be joined, active to be
    /// watched), newest first, at most [`MAX_LISTED_ROOMS`]. Private rooms are never listed.
    pub fn list_rooms(&self) -> Vec<RoomSummary> {
        let mut out: Vec<RoomSummary> = self
            .rooms
            .iter()
            .filter(|r| !r.private && r.status != RoomStatus::Finished)
            .cloned()
            .collect();
        out.sort_by(|a, b| b.created_at.cmp(&a.created_at).then_with(|| a.id.cmp(&b.id)));
        out.truncate(MAX_LISTED_ROOMS);
        out
    }

    /// Oldest open public waiting room for `tc` / `rated` that still has a free seat and is not
    /// about to be cleaned up.
    fn match_candidate(&self, tc: TimeControl, rated: bool, now_ms: u64) -> Option<&RoomSummary> {
        self.rooms
            .iter()
            .filter(|r| {
                !r.private
                    && r.time_control == tc.id()
                    && r.rated == rated
                    && r.status == RoomStatus::Waiting
                    && (r.light.is_none() || r.dark.is_none())
                    && r.created_at
                        .saturating_mul(1000)
                        .saturating_add(WAITING_RETENTION_MS)
                        > now_ms
            })
            .min_by(|a, b| a.created_at.cmp(&b.created_at).then_with(|| a.id.cmp(&b.id)))
    }

    /// Port of `Hub::create_or_matchmake` as a pure decision. `new_room_id` is only used for
    /// [`CreatePlan::New`]; `now_ms` is wall-clock epoch ms.
    pub fn plan_create(
        &self,
        req: &LobbyCreateRequest,
        new_room_id: &str,
        now_ms: u64,
    ) -> Result<CreatePlan, String> {
        let tc = TimeControl::parse(&req.time_control)?;
        let caller_uid = req.creator_user.as_ref().map(|u| u.id);
        let has_identity = req.creator_user.is_some() || req.guest_name.is_some();

        if !req.private {
            if let Some(room) = self.match_candidate(tc, req.rated, now_ms) {
                let held = |s: &Option<crate::types::PlayerSeatDto>| {
                    caller_uid.is_some() && s.as_ref().and_then(|s| s.user_id) == caller_uid
                };
                if held(&room.light) || held(&room.dark) {
                    let assigned = if held(&room.light) { Color::Light } else { Color::Dark };
                    return Ok(CreatePlan::Existing {
                        room: room.clone(),
                        assigned,
                    });
                }
                let color = if room.light.is_none() { Color::Light } else { Color::Dark };
                let reserve = has_identity.then(|| ReserveSeat {
                    color,
                    seat: seat_from_caller(req.creator_user.as_ref(), req.guest_name.as_deref()),
                });
                return Ok(CreatePlan::Join {
                    room: room.clone(),
                    color,
                    reserve,
                });
            }
        }

        // New room. Public rooms and signed-in creators of private rooms are seated right away
        // (a guest creator of a private room claims a seat when their socket connects).
        let seat_creator = if req.private {
            req.creator_user.is_some()
        } else {
            has_identity
        };
        let color = req.preferred_color.unwrap_or(Color::Light);
        let creator = seat_creator.then(|| {
            (
                color,
                seat_from_caller(req.creator_user.as_ref(), req.guest_name.as_deref()),
            )
        });
        let assigned_color = if !req.private && has_identity {
            Some(color)
        } else {
            req.preferred_color
        };
        Ok(CreatePlan::New {
            init: RoomInit {
                room_id: new_room_id.to_string(),
                time_control: tc,
                rated: req.rated,
                private: req.private,
                created_at: now_ms / 1000,
                creator,
            },
            assigned_color,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::PlayerSeatDto;

    const NOW: u64 = 1_700_000_000_000;

    fn user(id: i64, name: &str) -> UserRecord {
        UserRecord {
            id,
            username: name.into(),
            rating: 1500.0,
            rd: 350.0,
            volatility: 0.06,
            games_played: 0,
            wins: 0,
            losses: 0,
            draws: 0,
            created_at: 0,
        }
    }

    fn req(tc: &str, private: bool, rated: bool, user: Option<UserRecord>, guest: Option<&str>) -> LobbyCreateRequest {
        LobbyCreateRequest {
            time_control: tc.into(),
            private,
            rated,
            preferred_color: None,
            creator_user: user,
            guest_name: guest.map(str::to_string),
        }
    }

    fn seat(name: &str, uid: Option<i64>) -> Option<PlayerSeatDto> {
        Some(PlayerSeatDto {
            name: name.into(),
            user_id: uid,
            rating: None,
            connected: false,
        })
    }

    /// Execute a `New` plan the way LobbyDO does: the room appears in the list as waiting.
    fn materialize(state: &mut LobbyState, plan: &CreatePlan) -> RoomSummary {
        let CreatePlan::New { init, .. } = plan else {
            panic!("expected New, got {plan:?}");
        };
        let summary = provisional_summary(init);
        state.upsert(summary.clone());
        summary
    }

    #[test]
    fn matchmaking_pairs_two_players_into_the_same_room() {
        let mut lobby = LobbyState::new();
        let alice = user(1, "Alice");
        let bob = user(2, "Bob");

        let p1 = lobby.plan_create(&req("3+2", false, true, Some(alice), None), "room0001", NOW).unwrap();
        let CreatePlan::New { assigned_color, .. } = &p1 else { panic!("{p1:?}") };
        assert_eq!(*assigned_color, Some(Color::Light));
        let created = materialize(&mut lobby, &p1);
        assert_eq!(created.light.as_ref().unwrap().name, "Alice");

        let p2 = lobby.plan_create(&req("3+2", false, true, Some(bob), None), "room0002", NOW + 5_000).unwrap();
        let CreatePlan::Join { room, color, reserve } = p2 else { panic!("expected Join") };
        assert_eq!(room.id, "room0001");
        assert_eq!(color, Color::Dark);
        let reserve = reserve.unwrap();
        assert_eq!(reserve.color, Color::Dark);
        assert_eq!(reserve.seat.name, "Bob");
        assert_eq!(reserve.seat.user.unwrap().id, 2);
    }

    #[test]
    fn matchmaking_never_matches_a_user_with_themselves() {
        let mut lobby = LobbyState::new();
        let alice = user(1, "Alice");
        let p1 = lobby.plan_create(&req("5+3", false, false, Some(alice.clone()), None), "room0001", NOW).unwrap();
        materialize(&mut lobby, &p1);
        let p2 = lobby.plan_create(&req("5+3", false, false, Some(alice), None), "room0002", NOW + 1).unwrap();
        match p2 {
            CreatePlan::Existing { room, assigned } => {
                assert_eq!(room.id, "room0001");
                assert_eq!(assigned, Color::Light);
            }
            other => panic!("expected Existing, got {other:?}"),
        }
    }

    #[test]
    fn matchmaking_respects_time_control_rated_flag_and_privacy() {
        let mut lobby = LobbyState::new();
        let p = lobby.plan_create(&req("5+3", false, true, None, Some("A")), "r1", NOW).unwrap();
        materialize(&mut lobby, &p);
        // Different time control -> new room.
        let p = lobby.plan_create(&req("3+2", false, true, None, Some("B")), "r2", NOW).unwrap();
        assert!(matches!(p, CreatePlan::New { .. }));
        // Same time control but casual vs rated -> new room.
        let p = lobby.plan_create(&req("5+3", false, false, None, Some("B")), "r3", NOW).unwrap();
        assert!(matches!(p, CreatePlan::New { .. }));
        // Aliases normalise ("rapid" == "5+3").
        let p = lobby.plan_create(&req("rapid", false, true, None, Some("B")), "r4", NOW).unwrap();
        assert!(matches!(p, CreatePlan::Join { .. }));
        // Private requests never join public rooms.
        let p = lobby.plan_create(&req("5+3", true, true, None, Some("B")), "r5", NOW).unwrap();
        assert!(matches!(p, CreatePlan::New { .. }));
    }

    #[test]
    fn private_rooms_are_never_matched_into() {
        let mut lobby = LobbyState::new();
        let p = lobby.plan_create(&req("5+3", true, false, Some(user(1, "A")), None), "priv", NOW).unwrap();
        materialize(&mut lobby, &p);
        let p = lobby.plan_create(&req("5+3", false, false, None, Some("B")), "pub", NOW).unwrap();
        assert!(matches!(p, CreatePlan::New { .. }));
    }

    #[test]
    fn oldest_waiting_room_wins() {
        let mut lobby = LobbyState::new();
        for (id, at) in [("newer", NOW / 1000 + 20), ("older", NOW / 1000 + 10)] {
            lobby.upsert(RoomSummary {
                id: id.into(),
                time_control: "5+3".into(),
                initial_ms: 300_000,
                increment_ms: 3_000,
                rated: false,
                private: false,
                status: RoomStatus::Waiting,
                light: seat(id, None),
                dark: None,
                spectators: 0,
                moves_count: 0,
                created_at: at,
            });
        }
        let p = lobby.plan_create(&req("5+3", false, false, None, Some("C")), "x", NOW + 30_000).unwrap();
        let CreatePlan::Join { room, .. } = p else { panic!() };
        assert_eq!(room.id, "older");
    }

    #[test]
    fn caller_joins_the_free_light_seat_when_creator_sat_dark() {
        let mut lobby = LobbyState::new();
        let mut r = req("5+3", false, false, None, Some("A"));
        r.preferred_color = Some(Color::Dark);
        let p = lobby.plan_create(&r, "r1", NOW).unwrap();
        let CreatePlan::New { assigned_color, init } = &p else { panic!() };
        assert_eq!(*assigned_color, Some(Color::Dark));
        assert_eq!(init.creator.as_ref().unwrap().0, Color::Dark);
        materialize(&mut lobby, &p);
        let p = lobby.plan_create(&req("5+3", false, false, None, Some("B")), "r2", NOW).unwrap();
        let CreatePlan::Join { color, .. } = p else { panic!() };
        assert_eq!(color, Color::Light);
    }

    #[test]
    fn provisional_reservation_blocks_a_concurrent_match() {
        let mut lobby = LobbyState::new();
        let p = lobby.plan_create(&req("5+3", false, false, None, Some("A")), "r1", NOW).unwrap();
        materialize(&mut lobby, &p);
        let bob = req("5+3", false, false, None, Some("B"));
        let CreatePlan::Join { room, color, reserve } = lobby.plan_create(&bob, "r2", NOW).unwrap() else { panic!() };
        let before = lobby.reserve_provisional(&room.id, color, &reserve.unwrap().seat).unwrap();
        assert!(before.dark.is_none());
        // While B's reservation is in flight, C does not get the same room.
        let carol = req("5+3", false, false, None, Some("C"));
        assert!(matches!(lobby.plan_create(&carol, "r3", NOW).unwrap(), CreatePlan::New { .. }));
        assert_eq!(lobby.get("r1").unwrap().dark.as_ref().unwrap().name, "B");
    }

    #[test]
    fn anonymous_caller_joining_does_not_reserve_a_seat() {
        let mut lobby = LobbyState::new();
        let p = lobby.plan_create(&req("5+3", false, false, None, Some("A")), "r1", NOW).unwrap();
        materialize(&mut lobby, &p);
        let p = lobby.plan_create(&req("5+3", false, false, None, None), "r2", NOW).unwrap();
        let CreatePlan::Join { reserve, color, .. } = p else { panic!() };
        assert!(reserve.is_none());
        assert_eq!(color, Color::Dark);
    }

    #[test]
    fn private_room_seating_rules() {
        let lobby = LobbyState::new();
        // Signed-in creator: seated on the preferred colour (default light).
        let mut r = req("12+5", true, true, Some(user(1, "Alice")), None);
        r.preferred_color = Some(Color::Dark);
        let CreatePlan::New { init, assigned_color } = lobby.plan_create(&r, "p1", NOW).unwrap() else { panic!() };
        assert!(init.private && init.rated);
        assert_eq!(init.creator.as_ref().unwrap().0, Color::Dark);
        assert_eq!(assigned_color, Some(Color::Dark));
        assert_eq!(init.created_at, NOW / 1000);
        // Guest creator: not seated, assigned colour is just the preference.
        let r = req("12+5", true, false, None, Some("Guesty"));
        let CreatePlan::New { init, assigned_color } = lobby.plan_create(&r, "p2", NOW).unwrap() else { panic!() };
        assert!(init.creator.is_none());
        assert_eq!(assigned_color, None);
        // Public with nothing identifying: no seat, no colour.
        let r = req("5+3", false, false, None, None);
        let CreatePlan::New { init, assigned_color } = lobby.plan_create(&r, "p3", NOW).unwrap() else { panic!() };
        assert!(init.creator.is_none() && assigned_color.is_none());
    }

    #[test]
    fn guest_names_are_sanitised() {
        let lobby = LobbyState::new();
        let r = req("5+3", false, false, None, Some("   "));
        let CreatePlan::New { init, .. } = lobby.plan_create(&r, "p", NOW).unwrap() else { panic!() };
        assert_eq!(init.creator.unwrap().1.name, "Guest");
        let long = "n".repeat(50);
        let r = req("5+3", false, false, None, Some(&long));
        let CreatePlan::New { init, .. } = lobby.plan_create(&r, "p", NOW).unwrap() else { panic!() };
        assert_eq!(init.creator.unwrap().1.name.len(), 24);
    }

    #[test]
    fn unknown_time_control_is_an_error_with_the_server_message() {
        let lobby = LobbyState::new();
        let err = lobby.plan_create(&req("1+0", false, false, None, None), "x", NOW).unwrap_err();
        assert!(err.contains("Unsupported time control"));
    }

    #[test]
    fn expired_waiting_rooms_are_not_matched() {
        let mut lobby = LobbyState::new();
        let p = lobby.plan_create(&req("5+3", false, false, None, Some("A")), "old", NOW).unwrap();
        materialize(&mut lobby, &p);
        let later = NOW + WAITING_RETENTION_MS + 1_000;
        let p = lobby.plan_create(&req("5+3", false, false, None, Some("B")), "new", later).unwrap();
        assert!(matches!(p, CreatePlan::New { .. }));
    }

    #[test]
    fn notifications_keep_the_list_correct() {
        let mut lobby = LobbyState::new();
        let p = lobby.plan_create(&req("5+3", false, false, None, Some("A")), "r1", NOW).unwrap();
        let mut summary = materialize(&mut lobby, &p);
        assert_eq!(lobby.list_rooms().len(), 1);

        // Started: stays listed (so it can be watched) but is no longer matchable.
        summary.status = RoomStatus::Active;
        summary.dark = seat("B", None);
        let ch = lobby.apply_notification(&RoomNotification {
            room_id: "r1".into(),
            kind: RoomEventKind::Started,
            summary: Some(summary.clone()),
            rev: 0,
        });
        assert!(matches!(ch, Change::Upsert(_)));
        assert_eq!(lobby.list_rooms()[0].status, RoomStatus::Active);
        let p = lobby.plan_create(&req("5+3", false, false, None, Some("C")), "r2", NOW).unwrap();
        assert!(matches!(p, CreatePlan::New { .. }));

        // Updated refreshes the cached summary.
        summary.moves_count = 9;
        lobby.apply_notification(&RoomNotification {
            room_id: "r1".into(),
            kind: RoomEventKind::Updated,
            summary: Some(summary.clone()),
            rev: 0,
        });
        assert_eq!(lobby.get("r1").unwrap().moves_count, 9);

        // Finished removes it from the open list.
        let ch = lobby.apply_notification(&RoomNotification {
            room_id: "r1".into(),
            kind: RoomEventKind::Finished,
            summary: None,
            rev: 0,
        });
        assert!(matches!(ch, Change::Remove(ref id) if id == "r1"));
        assert!(lobby.list_rooms().is_empty());

        // Deleted of an unknown room is a no-op.
        let ch = lobby.apply_notification(&RoomNotification {
            room_id: "zzz".into(),
            kind: RoomEventKind::Deleted,
            summary: None,
            rev: 0,
        });
        assert!(matches!(ch, Change::None));
    }

    #[test]
    fn upserting_a_finished_summary_removes_the_room() {
        let mut lobby = LobbyState::new();
        let p = lobby.plan_create(&req("5+3", false, false, None, Some("A")), "r1", NOW).unwrap();
        let mut s = materialize(&mut lobby, &p);
        s.status = RoomStatus::Finished;
        assert!(matches!(lobby.upsert(s), Change::Remove(ref id) if id == "r1"));
        assert!(lobby.is_empty());
    }

    #[test]
    fn list_is_newest_first_excludes_private_and_includes_active_public() {
        let mut lobby = LobbyState::new();
        for (id, at, private, status) in [
            ("a", 100u64, false, RoomStatus::Waiting),
            ("b", 300, true, RoomStatus::Waiting),
            ("c", 200, false, RoomStatus::Active),
        ] {
            lobby.upsert(RoomSummary {
                id: id.into(),
                time_control: "5+3".into(),
                initial_ms: 300_000,
                increment_ms: 3_000,
                rated: false,
                private,
                status,
                light: None,
                dark: None,
                spectators: 0,
                moves_count: 0,
                created_at: at,
            });
        }
        let ids: Vec<_> = lobby.list_rooms().into_iter().map(|r| r.id).collect();
        assert_eq!(ids, vec!["c", "a"], "private room b is not listed; the active public one is");
        // ...but it is still tracked (a direct join still works) and never matchmade into.
        assert!(lobby.contains("b"));
    }

    fn public_room(id: &str, created_at: u64, status: RoomStatus) -> RoomSummary {
        RoomSummary {
            id: id.into(),
            time_control: "5+3".into(),
            initial_ms: 300_000,
            increment_ms: 3_000,
            rated: false,
            private: false,
            status,
            light: None,
            dark: None,
            spectators: 0,
            moves_count: 0,
            created_at,
        }
    }

    #[test]
    fn list_is_capped_to_the_newest_rooms() {
        let mut lobby = LobbyState::new();
        for i in 0..(MAX_LISTED_ROOMS as u64 + 25) {
            lobby.upsert(public_room(&format!("r{i:03}"), 1_000 + i, RoomStatus::Waiting));
        }
        let list = lobby.list_rooms();
        assert_eq!(list.len(), MAX_LISTED_ROOMS);
        assert_eq!(list[0].id, format!("r{:03}", MAX_LISTED_ROOMS + 24), "newest first");
        assert_eq!(list.last().unwrap().id, "r025", "the 25 oldest are cut");
        // Everything is still known to the lobby (matchmaking sees all of it).
        assert_eq!(lobby.len(), MAX_LISTED_ROOMS + 25);
    }

    fn note(id: &str, kind: RoomEventKind, rev: u64, room: Option<&RoomSummary>) -> RoomNotification {
        RoomNotification {
            room_id: id.into(),
            kind,
            summary: room.cloned(),
            rev,
        }
    }

    #[test]
    fn a_late_started_or_updated_never_resurrects_a_finished_room() {
        let mut lobby = LobbyState::new();
        let waiting = public_room("r1", NOW / 1000, RoomStatus::Waiting);
        let mut active = waiting.clone();
        active.status = RoomStatus::Active;
        lobby.upsert(waiting.clone());
        // Arrival order: Finished(30) first, then the older Started(20) and Updated(10).
        assert!(matches!(
            lobby.apply_notification(&note("r1", RoomEventKind::Finished, 30, None)),
            Change::Remove(_)
        ));
        assert!(matches!(
            lobby.apply_notification(&note("r1", RoomEventKind::Started, 20, Some(&active))),
            Change::None
        ));
        assert!(matches!(
            lobby.apply_notification(&note("r1", RoomEventKind::Updated, 10, Some(&waiting))),
            Change::None
        ));
        assert!(lobby.list_rooms().is_empty() && lobby.is_empty());
        // Even an unversioned (rev 0) or newer-rev Started cannot revive a finished room.
        assert!(matches!(
            lobby.apply_notification(&note("r1", RoomEventKind::Started, 0, Some(&active))),
            Change::None
        ));
        assert!(matches!(
            lobby.apply_notification(&note("r1", RoomEventKind::Updated, 99, Some(&active))),
            Change::None
        ));
        assert!(lobby.is_empty());
        // Direct upserts (rollback, join response) do not revive it either; the id is reserved.
        assert!(matches!(lobby.upsert(active.clone()), Change::None));
        assert!(lobby.contains("r1") && lobby.is_empty());
        // Same for Deleted.
        lobby.upsert(public_room("r2", NOW / 1000, RoomStatus::Waiting));
        lobby.apply_notification(&note("r2", RoomEventKind::Deleted, 5, None));
        assert!(matches!(
            lobby.apply_notification(&note("r2", RoomEventKind::Updated, 4, Some(&waiting))),
            Change::None
        ));
        assert!(lobby.is_empty());
        // Tombstones expire with the room age limit.
        lobby.prune_stale(NOW / 1000 + MAX_ROOM_AGE_SECS + 100);
        assert!(!lobby.contains("r1") && !lobby.contains("r2"));
    }

    #[test]
    fn stale_updates_of_a_live_room_are_ignored() {
        let mut lobby = LobbyState::new();
        let mut v1 = public_room("r1", NOW / 1000, RoomStatus::Waiting);
        v1.moves_count = 1;
        let mut v2 = v1.clone();
        v2.moves_count = 2;
        lobby.apply_notification(&note("r1", RoomEventKind::Updated, 20, Some(&v2)));
        assert!(matches!(
            lobby.apply_notification(&note("r1", RoomEventKind::Updated, 10, Some(&v1))),
            Change::None
        ));
        assert!(matches!(
            lobby.apply_notification(&note("r1", RoomEventKind::Updated, 20, Some(&v1))),
            Change::None
        ));
        assert_eq!(lobby.get("r1").unwrap().moves_count, 2);
        // Unversioned notifications keep the old behaviour.
        lobby.apply_notification(&note("r1", RoomEventKind::Updated, 0, Some(&v1)));
        assert_eq!(lobby.get("r1").unwrap().moves_count, 1);
    }

    #[test]
    fn stale_rooms_are_pruned() {
        let mut lobby = LobbyState::new();
        let p = lobby.plan_create(&req("5+3", false, false, None, Some("A")), "r1", NOW).unwrap();
        materialize(&mut lobby, &p);
        assert!(lobby.prune_stale(NOW / 1000 + 60).is_empty());
        assert_eq!(lobby.prune_stale(NOW / 1000 + MAX_ROOM_AGE_SECS + 1), vec!["r1".to_string()]);
        assert!(lobby.is_empty());
    }

    #[test]
    fn create_result_uses_the_makhos_server_ws_path() {
        let room = RoomSummary {
            id: "abc12345".into(),
            time_control: "5+3".into(),
            initial_ms: 0,
            increment_ms: 0,
            rated: false,
            private: false,
            status: RoomStatus::Waiting,
            light: None,
            dark: None,
            spectators: 0,
            moves_count: 0,
            created_at: 1,
        };
        let r = create_result(room, false, Some(Color::Light));
        assert_eq!(r.ws_path, "/ws/room/abc12345");
        let v = serde_json::to_value(&r).unwrap();
        assert_eq!(v["assigned_color"], "light");
        assert_eq!(v["matched"], false);
    }
}
