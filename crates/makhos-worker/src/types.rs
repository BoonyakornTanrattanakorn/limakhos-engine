//! Shared wire DTOs and internal DO-to-DO message types.
//!
//! OWNERSHIP: Phase A (scaffold). Fully implemented. The public DTOs are byte-compatible with
//! `crates/makhos-server/src/{room.rs,db.rs,routes.rs}`; do not change field names or serde
//! attributes without checking the web client. Pure module: no `worker` dependency.

use makhos_core::{Color, GameOutcome, PieceKind};
use serde::{Deserialize, Serialize};

// ---------------------------------------------------------------------------
// Time control
// ---------------------------------------------------------------------------

#[derive(Copy, Clone, Eq, PartialEq, Debug, Serialize, Deserialize)]
pub enum TimeControl {
    #[serde(rename = "12+5")]
    Standard12_5,
    #[serde(rename = "5+3")]
    Rapid5_3,
    #[serde(rename = "3+2")]
    Blitz3_2,
    #[serde(rename = "unlimited")]
    Unlimited,
}

impl TimeControl {
    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "12+5" | "standard" => Ok(Self::Standard12_5),
            "5+3" | "rapid" => Ok(Self::Rapid5_3),
            "3+2" | "blitz" => Ok(Self::Blitz3_2),
            "unlimited" | "untimed" | "inf" | "∞" => Ok(Self::Unlimited),
            other => Err(format!(
                "Unsupported time control '{other}' (expected 12+5, 5+3, 3+2, or unlimited)"
            )),
        }
    }

    pub fn id(self) -> &'static str {
        match self {
            Self::Standard12_5 => "12+5",
            Self::Rapid5_3 => "5+3",
            Self::Blitz3_2 => "3+2",
            Self::Unlimited => "unlimited",
        }
    }

    pub fn initial_ms(self) -> u64 {
        match self {
            Self::Standard12_5 => 12 * 60_000,
            Self::Rapid5_3 => 5 * 60_000,
            Self::Blitz3_2 => 3 * 60_000,
            Self::Unlimited => 0,
        }
    }

    pub fn increment_ms(self) -> u64 {
        match self {
            Self::Standard12_5 => 5_000,
            Self::Rapid5_3 => 3_000,
            Self::Blitz3_2 => 2_000,
            Self::Unlimited => 0,
        }
    }

    pub fn is_timed(self) -> bool {
        self.initial_ms() > 0
    }
}

// ---------------------------------------------------------------------------
// Public room / WebSocket DTOs (identical to makhos-server)
// ---------------------------------------------------------------------------

#[derive(Copy, Clone, Eq, PartialEq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RoomStatus {
    Waiting,
    Active,
    Finished,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PieceDto {
    pub square: u8,
    pub color: Color,
    pub kind: PieceKind,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct MoveDto {
    pub from: u8,
    pub to: u8,
    pub path: Vec<u8>,
    pub captures: Vec<u8>,
    pub promotes: bool,
    pub short_notation: String,
    pub long_notation: String,
    pub notation: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct LastMoveDto {
    pub from: u8,
    pub to: u8,
    pub path: Vec<u8>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PlayerSeatDto {
    pub name: String,
    pub user_id: Option<i64>,
    pub rating: Option<f64>,
    pub connected: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ClocksDto {
    pub light: u64,
    pub dark: u64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct RatingChangesDto {
    pub light_before: f64,
    pub light_after: f64,
    pub dark_before: f64,
    pub dark_after: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RoomSummary {
    pub id: String,
    pub time_control: String,
    pub initial_ms: u64,
    pub increment_ms: u64,
    pub rated: bool,
    pub private: bool,
    pub status: RoomStatus,
    pub light: Option<PlayerSeatDto>,
    pub dark: Option<PlayerSeatDto>,
    pub spectators: usize,
    pub moves_count: usize,
    pub created_at: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RoomStateSnapshot {
    pub room_id: String,
    pub status: RoomStatus,
    pub time_control: String,
    pub initial_ms: u64,
    pub increment_ms: u64,
    pub rated: bool,
    pub private: bool,
    pub light: Option<PlayerSeatDto>,
    pub dark: Option<PlayerSeatDto>,
    pub spectators: usize,
    pub fen: String,
    pub side_to_move: Color,
    pub king_only_plies: u16,
    pub fullmove_number: u32,
    pub hash: String,
    pub pieces: Vec<PieceDto>,
    pub has_capture: bool,
    pub legal_moves: Vec<MoveDto>,
    pub outcome: GameOutcome,
    pub notations: Vec<String>,
    pub last_move: Option<LastMoveDto>,
    pub clocks_ms: ClocksDto,
    pub pdn: String,
    pub server_time_ms: u64,
    pub rating_changes: Option<RatingChangesDto>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum WsClientMessage {
    Join {
        token: Option<String>,
        guest_name: Option<String>,
        role: Option<String>,
    },
    Move {
        #[serde(rename = "move")]
        move_notation: String,
    },
    Resign,
    Sync,
    Ping,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum WsServerMessage {
    Welcome {
        room_id: String,
        your_role: String,
        your_name: String,
        state: RoomStateSnapshot,
    },
    State {
        state: RoomStateSnapshot,
    },
    Error {
        message: String,
    },
    Pong {
        server_time_ms: u64,
    },
}

/// Response of `POST /api/rooms`. (makhos-server only derives `Serialize`; `Deserialize` is added
/// because LobbyDO returns it to the Worker as JSON.)
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CreateRoomResult {
    pub room: RoomSummary,
    pub matched: bool,
    pub assigned_color: Option<Color>,
    pub ws_path: String,
}

// ---------------------------------------------------------------------------
// Users / games (D1 row shapes, identical to makhos-server minus password)
// ---------------------------------------------------------------------------

/// Public user record. Never contains `google_sub` (that column is only read by `auth`/`db`).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct UserRecord {
    pub id: i64,
    pub username: String,
    pub rating: f64,
    pub rd: f64,
    pub volatility: f64,
    pub games_played: i64,
    pub wins: i64,
    pub losses: i64,
    pub draws: i64,
    pub created_at: i64,
}

impl UserRecord {
    pub fn glicko2(&self) -> crate::glicko2::Glicko2Rating {
        crate::glicko2::Glicko2Rating::new(self.rating, self.rd, self.volatility)
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct GameSummary {
    pub id: String,
    pub light_user_id: Option<i64>,
    pub dark_user_id: Option<i64>,
    pub light_name: String,
    pub dark_name: String,
    pub time_control: String,
    pub rated: bool,
    pub result: String,
    pub reason: String,
    pub moves_count: i64,
    pub light_rating_before: Option<f64>,
    pub light_rating_after: Option<f64>,
    pub dark_rating_before: Option<f64>,
    pub dark_rating_after: Option<f64>,
    pub created_at: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct GameDetail {
    pub summary: GameSummary,
    pub pdn: String,
}

/// Input to the game-end D1 batch (`game_store.rs`). Same fields as makhos-server `NewGameRecord`.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct NewGameRecord {
    pub id: String,
    pub light_user_id: Option<i64>,
    pub dark_user_id: Option<i64>,
    pub light_name: String,
    pub dark_name: String,
    pub time_control: String,
    pub rated: bool,
    pub result: String,
    pub reason: String,
    pub moves_count: i64,
    pub pdn: String,
}

// ---------------------------------------------------------------------------
// REST request / response bodies (Worker `api.rs`)
// ---------------------------------------------------------------------------

/// `{ "error": "..." }` body used for every non-2xx JSON response.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ErrorBody {
    pub error: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct HealthResponse {
    pub status: String,
    pub version: String,
}

/// Body of `POST /api/auth/google`.
#[derive(Clone, Debug, Deserialize)]
pub struct GoogleAuthRequest {
    pub credential: String,
    pub username: Option<String>,
}

/// `200 {token, user}` / `201 {token, user}`.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct AuthResponse {
    pub token: String,
    pub user: UserRecord,
}

/// `200 {needs_username: true, suggested_username}` for an unknown Google `sub`.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct NeedsUsernameResponse {
    pub needs_username: bool,
    pub suggested_username: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct MeResponse {
    pub user: UserRecord,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct LeaderboardResponse {
    pub players: Vec<UserRecord>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct GamesResponse {
    pub games: Vec<GameSummary>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RoomsResponse {
    pub rooms: Vec<RoomSummary>,
}

/// `GET /api/lobby`: replaces health + me + rooms + leaderboard + games on the client.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct LobbyResponse {
    pub rooms: Vec<RoomSummary>,
    pub leaderboard: Vec<UserRecord>,
    pub recent_games: Vec<GameSummary>,
    pub user: Option<UserRecord>,
}

/// Body of `POST /api/rooms` (same as makhos-server `CreateRoomRequest`).
#[derive(Clone, Debug, Deserialize)]
pub struct CreateRoomRequest {
    #[serde(default = "default_time_control")]
    pub time_control: String,
    pub mode: Option<String>,
    pub private: Option<bool>,
    pub rated: Option<bool>,
    pub color: Option<String>,
    pub guest_name: Option<String>,
}

fn default_time_control() -> String {
    "5+3".to_string()
}

impl CreateRoomRequest {
    /// Validate and normalise into the request LobbyDO expects, mirroring makhos-server's
    /// `create_room` handler: `private` wins over `mode`, otherwise only `matchmake`/`queue`
    /// modes are public (default private); `color` is `light`/`dark` (anything else = no
    /// preference); `rated` defaults to "the caller is signed in" and a guest can never create
    /// a rated room. `Err` is a 400 message (unsupported time control).
    pub fn into_lobby_request(self, user: Option<UserRecord>) -> Result<LobbyCreateRequest, String> {
        let tc = TimeControl::parse(&self.time_control)?;
        let private = if let Some(p) = self.private {
            p
        } else if let Some(m) = &self.mode {
            !m.eq_ignore_ascii_case("matchmake") && !m.eq_ignore_ascii_case("queue")
        } else {
            true
        };
        let preferred_color = match self.color.as_deref().map(str::trim) {
            Some(c) if c.eq_ignore_ascii_case("light") => Some(Color::Light),
            Some(c) if c.eq_ignore_ascii_case("dark") => Some(Color::Dark),
            _ => None,
        };
        let rated = self.rated.unwrap_or(user.is_some()) && user.is_some();
        Ok(LobbyCreateRequest {
            time_control: tc.id().to_string(),
            private,
            rated,
            preferred_color,
            creator_user: user,
            guest_name: self.guest_name,
        })
    }
}

#[cfg(test)]
mod create_request_tests {
    use super::*;

    fn req(json: &str) -> CreateRoomRequest {
        serde_json::from_str(json).unwrap()
    }

    fn user() -> UserRecord {
        UserRecord {
            id: 7,
            username: "alice".into(),
            rating: 1500.0,
            rd: 350.0,
            volatility: 0.06,
            games_played: 0,
            wins: 0,
            losses: 0,
            draws: 0,
            created_at: 1,
        }
    }

    #[test]
    fn create_request_defaults_match_makhos_server() {
        let r = req("{}").into_lobby_request(None).unwrap();
        assert_eq!(r.time_control, "5+3");
        assert!(r.private && !r.rated && r.preferred_color.is_none() && r.creator_user.is_none());
        let r = req("{}").into_lobby_request(Some(user())).unwrap();
        assert!(r.private && r.rated);
        assert_eq!(r.creator_user.unwrap().id, 7);
    }

    #[test]
    fn create_request_private_mode_color_and_rated_rules() {
        let r = req(r#"{"mode":"Matchmake","time_control":"blitz"}"#).into_lobby_request(None).unwrap();
        assert!(!r.private);
        assert_eq!(r.time_control, "3+2");
        assert!(!req(r#"{"mode":"queue"}"#).into_lobby_request(None).unwrap().private);
        assert!(req(r#"{"mode":"challenge"}"#).into_lobby_request(None).unwrap().private);
        // explicit `private` beats `mode`
        assert!(req(r#"{"mode":"queue","private":true}"#).into_lobby_request(None).unwrap().private);
        assert!(!req(r#"{"mode":"x","private":false}"#).into_lobby_request(None).unwrap().private);
        let r = req(r#"{"color":" DARK "}"#).into_lobby_request(None).unwrap();
        assert_eq!(r.preferred_color, Some(Color::Dark));
        assert_eq!(req(r#"{"color":"random"}"#).into_lobby_request(None).unwrap().preferred_color, None);
        // guests can never create rated rooms; users can opt out
        assert!(!req(r#"{"rated":true}"#).into_lobby_request(None).unwrap().rated);
        assert!(req(r#"{"rated":true}"#).into_lobby_request(Some(user())).unwrap().rated);
        assert!(!req(r#"{"rated":false}"#).into_lobby_request(Some(user())).unwrap().rated);
        assert!(req(r#"{"time_control":"7+7"}"#).into_lobby_request(None).is_err());
    }
}

/// Query string of `GET /ws/room/:id`.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct WsQuery {
    pub token: Option<String>,
    pub name: Option<String>,
    pub role: Option<String>,
}

// ---------------------------------------------------------------------------
// Internal DO <-> Worker <-> DO messages (never seen by the browser)
// ---------------------------------------------------------------------------

/// Header the Worker sets on the forwarded WebSocket upgrade: JSON-encoded [`UserRecord`].
/// Absent for guests. RoomDO is not publicly routable, so it may trust this header.
pub const USER_HEADER: &str = "X-Limakhos-User";

/// Internal path on RoomDO: `POST /init` with [`RoomInit`] (called by LobbyDO).
pub const ROOM_INIT_PATH: &str = "/init";
/// Internal path on RoomDO: `POST /join-reserved` with [`ReserveSeat`] (called by LobbyDO when matching).
pub const ROOM_RESERVE_PATH: &str = "/join-reserved";
/// Internal path on RoomDO: `GET /summary` returns [`RoomSummary`] (404 if uninitialised).
pub const ROOM_SUMMARY_PATH: &str = "/summary";
/// Internal path on LobbyDO: `POST /create` with [`LobbyCreateRequest`] returns [`CreateRoomResult`].
pub const LOBBY_CREATE_PATH: &str = "/create";
/// Internal path on LobbyDO: `GET /rooms` returns [`RoomsResponse`] (open public rooms).
pub const LOBBY_ROOMS_PATH: &str = "/rooms";
/// Internal path on LobbyDO: `POST /notify` with [`RoomNotification`] (called by RoomDO).
pub const LOBBY_NOTIFY_PATH: &str = "/notify";

/// A seat reservation: who takes a colour when LobbyDO creates/matches a room.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SeatInit {
    pub name: String,
    /// `None` for guests.
    pub user: Option<UserRecord>,
}

/// Options LobbyDO sends to a fresh RoomDO (`POST /init`).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RoomInit {
    pub room_id: String,
    pub time_control: TimeControl,
    pub rated: bool,
    pub private: bool,
    /// Unix seconds (matches `RoomSummary::created_at`).
    pub created_at: u64,
    /// Creator seat, if the creator is being seated immediately (matchmaking or colour chosen).
    pub creator: Option<(Color, SeatInit)>,
}

/// LobbyDO -> RoomDO: seat a second player (`POST /join-reserved`).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ReserveSeat {
    pub color: Color,
    pub seat: SeatInit,
}

/// Parsed/validated create request handed from the Worker to LobbyDO (`POST /create`).
/// Mirrors makhos-server `CreateRoomOptions`.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct LobbyCreateRequest {
    pub time_control: String,
    pub private: bool,
    pub rated: bool,
    pub preferred_color: Option<Color>,
    pub creator_user: Option<UserRecord>,
    pub guest_name: Option<String>,
}

/// What happened to a room, reported by RoomDO to LobbyDO (`POST /notify`) so the open-room list
/// stays correct.
#[derive(Copy, Clone, Eq, PartialEq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RoomEventKind {
    /// Second seat filled and the game started: no longer joinable.
    Started,
    /// Game ended (result decided).
    Finished,
    /// RoomDO wiped its storage (cleanup alarm); drop it from the lobby.
    Deleted,
    /// Seat/spectator/connection change; refresh the cached summary.
    Updated,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RoomNotification {
    pub room_id: String,
    pub kind: RoomEventKind,
    /// Fresh summary (absent for `Deleted`).
    pub summary: Option<RoomSummary>,
    /// Monotonically increasing per room (epoch ms, bumped so it never repeats): the lobby
    /// ignores a notification whose `rev` is not newer than the last one it applied, because
    /// separate subrequests may arrive out of order. `0` = unversioned (always applied).
    #[serde(default)]
    pub rev: u64,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn time_control_round_trips_through_json_and_parse() {
        for tc in [
            TimeControl::Standard12_5,
            TimeControl::Rapid5_3,
            TimeControl::Blitz3_2,
            TimeControl::Unlimited,
        ] {
            let json = serde_json::to_string(&tc).unwrap();
            assert_eq!(json, format!("\"{}\"", tc.id()));
            assert_eq!(serde_json::from_str::<TimeControl>(&json).unwrap(), tc);
            assert_eq!(TimeControl::parse(tc.id()).unwrap(), tc);
        }
        assert_eq!(TimeControl::parse(" Blitz ").unwrap(), TimeControl::Blitz3_2);
        assert!(TimeControl::parse("1+0").is_err());
        assert!(!TimeControl::Unlimited.is_timed());
        assert_eq!(TimeControl::Rapid5_3.initial_ms(), 300_000);
        assert_eq!(TimeControl::Rapid5_3.increment_ms(), 3_000);
    }

    #[test]
    fn ws_client_messages_parse_like_makhos_server() {
        let m: WsClientMessage = serde_json::from_str(r#"{"type":"move","move":"11-15"}"#).unwrap();
        assert!(matches!(m, WsClientMessage::Move { move_notation } if move_notation == "11-15"));
        let m: WsClientMessage = serde_json::from_str(r#"{"type":"join","role":"spectator"}"#).unwrap();
        assert!(matches!(m, WsClientMessage::Join { role: Some(r), .. } if r == "spectator"));
        assert!(matches!(
            serde_json::from_str::<WsClientMessage>(r#"{"type":"sync"}"#).unwrap(),
            WsClientMessage::Sync
        ));
        assert!(matches!(
            serde_json::from_str::<WsClientMessage>(r#"{"type":"ping"}"#).unwrap(),
            WsClientMessage::Ping
        ));
    }

    #[test]
    fn ws_server_messages_serialize_tagged_snake_case() {
        let json = serde_json::to_string(&WsServerMessage::Error { message: "x".into() }).unwrap();
        assert_eq!(json, r#"{"type":"error","message":"x"}"#);
        let json = serde_json::to_string(&WsServerMessage::Pong { server_time_ms: 5 }).unwrap();
        assert_eq!(json, r#"{"type":"pong","server_time_ms":5}"#);
    }

    #[test]
    fn room_status_is_snake_case() {
        assert_eq!(serde_json::to_string(&RoomStatus::Waiting).unwrap(), "\"waiting\"");
        assert_eq!(serde_json::to_string(&RoomStatus::Finished).unwrap(), "\"finished\"");
    }

    #[test]
    fn internal_messages_round_trip() {
        let init = RoomInit {
            room_id: "abc".into(),
            time_control: TimeControl::Blitz3_2,
            rated: true,
            private: false,
            created_at: 1,
            creator: Some((
                Color::Light,
                SeatInit {
                    name: "guest".into(),
                    user: None,
                },
            )),
        };
        let s = serde_json::to_string(&init).unwrap();
        let back: RoomInit = serde_json::from_str(&s).unwrap();
        assert_eq!(back.time_control, TimeControl::Blitz3_2);
        assert_eq!(back.creator.unwrap().0, Color::Light);
        let n = RoomNotification {
            room_id: "abc".into(),
            kind: RoomEventKind::Deleted,
            summary: None,
            rev: 7,
        };
        assert!(serde_json::to_string(&n).unwrap().contains("\"deleted\""));
        // `rev` is optional on the wire (older senders).
        let old: RoomNotification =
            serde_json::from_str(r#"{"room_id":"abc","kind":"deleted","summary":null}"#).unwrap();
        assert_eq!(old.rev, 0);
    }
}
