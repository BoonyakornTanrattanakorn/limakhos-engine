//! Pure matchmaking / open-room bookkeeping for LobbyDO. **No `worker` dependency.**
//!
//! OWNERSHIP: lobby agent (implemented by the DO agent). Mirrors `Hub::create_or_matchmake` /
//! `Hub::list_rooms` from `makhos-server/src/room.rs`:
//! * public rooms are matched by (time control, rated flag); a caller never matches their own room
//!   (same `user_id`); the oldest compatible waiting room is joined, otherwise a new room is created;
//! * private rooms are created but never matched;
//! * `RoomNotification`s (`Started`/`Finished`/`Deleted`/`Updated`) keep the list correct.
//!
//! Like `list_rooms` in makhos-server the list holds every room that is not finished (waiting and
//! active rooms, public **and** private), newest first, so the web client can offer "join" for open
//! seats and "watch" for running games.
//!
//! Decisions return data ([`CreatePlan`]) for `lobby_do.rs` to execute (call RoomDO `/init`,
//! `/join-reserved`, persist rows); ids and the clock are injected so tests are deterministic.

use crate::room_logic::{sanitize_guest_name, WAITING_RETENTION_MS};
use crate::types::{
    CreateRoomResult, LobbyCreateRequest, PlayerSeatDto, ReserveSeat, RoomEventKind, RoomInit, RoomNotification,
    RoomStatus, RoomSummary, SeatInit, TimeControl, UserRecord,
};
use makhos_core::Color;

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
        Self { rooms }
    }

    pub fn contains(&self, room_id: &str) -> bool {
        self.rooms.iter().any(|r| r.id == room_id)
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

    /// Insert or replace the cached summary of a room (finished rooms are removed instead).
    pub fn upsert(&mut self, summary: RoomSummary) -> Change {
        if summary.status == RoomStatus::Finished {
            return self.remove(&summary.id);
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

    /// Apply a RoomDO notification to the open-room list.
    pub fn apply_notification(&mut self, n: &RoomNotification) -> Change {
        match n.kind {
            RoomEventKind::Deleted | RoomEventKind::Finished => self.remove(&n.room_id),
            RoomEventKind::Started | RoomEventKind::Updated => match &n.summary {
                Some(s) => self.upsert(s.clone()),
                None => Change::None,
            },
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
        gone
    }

    /// `Hub::list_rooms`: every non-finished room, newest first.
    pub fn list_rooms(&self) -> Vec<RoomSummary> {
        let mut out: Vec<RoomSummary> = self
            .rooms
            .iter()
            .filter(|r| r.status != RoomStatus::Finished)
            .cloned()
            .collect();
        out.sort_by(|a, b| b.created_at.cmp(&a.created_at).then_with(|| a.id.cmp(&b.id)));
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
        });
        assert_eq!(lobby.get("r1").unwrap().moves_count, 9);

        // Finished removes it from the open list.
        let ch = lobby.apply_notification(&RoomNotification {
            room_id: "r1".into(),
            kind: RoomEventKind::Finished,
            summary: None,
        });
        assert!(matches!(ch, Change::Remove(ref id) if id == "r1"));
        assert!(lobby.list_rooms().is_empty());

        // Deleted of an unknown room is a no-op.
        let ch = lobby.apply_notification(&RoomNotification {
            room_id: "zzz".into(),
            kind: RoomEventKind::Deleted,
            summary: None,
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
    fn list_is_newest_first_and_includes_private_and_active() {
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
        assert_eq!(ids, vec!["b", "c", "a"]);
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
