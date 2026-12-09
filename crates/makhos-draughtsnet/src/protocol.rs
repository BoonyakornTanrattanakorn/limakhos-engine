//! Wire types for the lidraughts `draughtsnet` HTTP API.
//!
//! Shapes are copied from `JsonApi.scala` (fork branch `limakhos/phase0-build`):
//!
//! * every request body carries `{"draughtsnet": {"version", "python"?, "apikey"}, "scan": {...}}`
//! * acquire: `scan = {"name"}` -> `202` + [`Job`] or `204`
//! * move result: extra field `"move": {"bestmove", "taken"}`
//! * analysis result: `scan` also carries `"options": {"threads", "hash"}`, extra field
//!   `"analysis": [eval | {"skipped": true} | null, ...]`, one entry per position
//! * commentary result: extra field `"commentary": eval`
//! * result POSTs answer like acquire (next job or `204`)

use serde::{Deserialize, Serialize};

/// Protocol version string the server compares to `draughtsnet.client_min_version` ("1.0.0").
pub const PROTOCOL_VERSION: &str = "1.0.0";

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct DraughtsnetInfo {
    pub version: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub python: Option<String>,
    pub apikey: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct EngineOptions {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub threads: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hash: Option<String>,
}

/// The `scan` object. `options` is only sent with analysis results (`FullEngine`).
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct EngineInfo {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub options: Option<EngineOptions>,
}

/// Body of `/acquire` and `/abort/:id`.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct AcquireRequest {
    pub draughtsnet: DraughtsnetInfo,
    pub scan: EngineInfo,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct MoveResult {
    pub bestmove: String,
    pub taken: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct PostMove {
    pub draughtsnet: DraughtsnetInfo,
    pub scan: EngineInfo,
    #[serde(rename = "move")]
    pub mv: MoveResult,
}

/// `Score(cp: Option[Cp], win: Option[Win])`; exactly one is set. Side-to-move perspective.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct Score {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cp: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub win: Option<i32>,
}

impl Score {
    pub fn cp(cp: i32) -> Self {
        Self { cp: Some(cp), win: None }
    }
    pub fn win(moves: i32) -> Self {
        Self { cp: None, win: Some(moves) }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct Evaluation {
    /// Space separated UCI-style moves (see `convert::uci_path`).
    pub pv: String,
    pub score: Score,
    pub time: u64,
    pub nodes: u64,
    pub nps: u64,
    pub depth: u32,
}

/// One entry of the `analysis` array: an evaluation, `{"skipped": true}`, or (as `Option::None`) `null`.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(untagged)]
pub enum AnalysisEntry {
    Skipped { skipped: bool },
    Eval(Evaluation),
}

impl AnalysisEntry {
    pub fn skipped() -> Self {
        AnalysisEntry::Skipped { skipped: true }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct PostAnalysis {
    pub draughtsnet: DraughtsnetInfo,
    pub scan: EngineInfo,
    pub analysis: Vec<Option<AnalysisEntry>>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct PostCommentary {
    pub draughtsnet: DraughtsnetInfo,
    pub scan: EngineInfo,
    pub commentary: Evaluation,
}

/// `Work.Clock(wtime, btime, inc)`: centiseconds for both sides, increment in seconds.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct Clock {
    pub wtime: i64,
    pub btime: i64,
    pub inc: i64,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub struct WorkHeader {
    #[serde(rename = "type")]
    pub kind: String,
    pub id: String,
    #[serde(default)]
    pub level: Option<u8>,
    #[serde(default)]
    pub clock: Option<Clock>,
}

/// Work item returned with `202`: a `work` header plus the flattened `Game` fields.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub struct Job {
    pub work: WorkHeader,
    #[serde(default)]
    pub game_id: String,
    /// Scan position string: side letter (`W`/`B`) followed by 32 chars of `w b W B e`,
    /// indexed by lidraughts field number 1..=32.
    pub position: String,
    /// Variant key (`thai` for this fork; `russian`, `standard`, ... are unsupported here).
    pub variant: String,
    /// Space-separated Scan moves from `position` (empty at game start).
    #[serde(default)]
    pub moves: String,
    /// Analysis only.
    #[serde(default)]
    pub nodes: Option<u64>,
    /// Analysis only: indexes into the `analysis` array that must be answered with `skipped`.
    #[serde(default, rename = "skipPositions")]
    pub skip_positions: Vec<usize>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn info() -> DraughtsnetInfo {
        DraughtsnetInfo {
            version: PROTOCOL_VERSION.into(),
            python: Some("rust/makhos-draughtsnet".into()),
            apikey: "abcd1234".into(),
        }
    }

    #[test]
    fn acquire_request_shape() {
        let req = AcquireRequest {
            draughtsnet: info(),
            scan: EngineInfo { name: "Makhos 0.1.0".into(), options: None },
        };
        assert_eq!(
            serde_json::to_value(&req).unwrap(),
            json!({
                "draughtsnet": {"version": "1.0.0", "python": "rust/makhos-draughtsnet", "apikey": "abcd1234"},
                "scan": {"name": "Makhos 0.1.0"}
            })
        );
    }

    #[test]
    fn python_is_omitted_when_none() {
        let mut i = info();
        i.python = None;
        assert_eq!(
            serde_json::to_value(&i).unwrap(),
            json!({"version": "1.0.0", "apikey": "abcd1234"})
        );
    }

    #[test]
    fn move_job_deserializes() {
        // Shape written by JsonApi.writers.WorkWrites (Move) ++ GameWrites.
        let raw = json!({
            "work": {"type": "move", "id": "Ab3dE6gH", "level": 5,
                     "clock": {"wtime": 30000, "btime": 29000, "inc": 3}},
            "game_id": "qwertyui",
            "position": "Wbbbbbbbbeeeeeeeeeeeeeeeeewwwwwwww",
            "variant": "thai",
            "moves": "21-17 12-16"
        });
        let job: Job = serde_json::from_value(raw).unwrap();
        assert_eq!(job.work.kind, "move");
        assert_eq!(job.work.id, "Ab3dE6gH");
        assert_eq!(job.work.level, Some(5));
        assert_eq!(job.work.clock, Some(Clock { wtime: 30000, btime: 29000, inc: 3 }));
        assert_eq!(job.variant, "thai");
        assert_eq!(job.moves, "21-17 12-16");
        assert!(job.nodes.is_none());
    }

    #[test]
    fn move_job_with_null_clock_and_empty_moves() {
        let raw = r#"{"work":{"type":"move","id":"abcdefgh","level":1,"clock":null},
                      "game_id":"g","position":"W","variant":"thai","moves":""}"#;
        let job: Job = serde_json::from_str(raw).unwrap();
        assert_eq!(job.work.clock, None);
        assert_eq!(job.moves, "");
    }

    #[test]
    fn analysis_job_deserializes() {
        let raw = r#"{"work":{"type":"analysis","id":"abcdefgh"},"nodes":5000000,
                      "skipPositions":[0,3],"game_id":"","position":"W","variant":"thai","moves":"a"}"#;
        let job: Job = serde_json::from_str(raw).unwrap();
        assert_eq!(job.work.kind, "analysis");
        assert_eq!(job.nodes, Some(5_000_000));
        assert_eq!(job.skip_positions, vec![0, 3]);
        assert_eq!(job.game_id, "");
    }

    #[test]
    fn commentary_job_deserializes() {
        let raw = r#"{"work":{"type":"commentary","id":"abcdefgh"},
                      "game_id":"g","position":"W","variant":"thai","moves":""}"#;
        let job: Job = serde_json::from_str(raw).unwrap();
        assert_eq!(job.work.kind, "commentary");
    }

    #[test]
    fn move_result_shape() {
        let req = PostMove {
            draughtsnet: info(),
            scan: EngineInfo { name: "Makhos".into(), options: None },
            mv: MoveResult { bestmove: "2420".into(), taken: "".into() },
        };
        let v = serde_json::to_value(&req).unwrap();
        assert_eq!(v["move"], json!({"bestmove": "2420", "taken": ""}));
        assert!(v.get("mv").is_none());
        // Round-trips like MoveResultReads / PostMoveReads would read it.
        let back: PostMove = serde_json::from_value(v).unwrap();
        assert_eq!(back, req);
    }

    #[test]
    fn analysis_result_shape() {
        let eval = Evaluation {
            pv: "2420 1115".into(),
            score: Score::cp(-15),
            time: 120,
            nodes: 5000,
            nps: 41666,
            depth: 12,
        };
        let req = PostAnalysis {
            draughtsnet: info(),
            scan: EngineInfo {
                name: "Makhos".into(),
                options: Some(EngineOptions { threads: Some("1".into()), hash: Some("8".into()) }),
            },
            analysis: vec![
                Some(AnalysisEntry::Eval(eval)),
                Some(AnalysisEntry::skipped()),
                Some(AnalysisEntry::Eval(Evaluation {
                    pv: String::new(),
                    score: Score::win(3),
                    time: 1,
                    nodes: 1,
                    nps: 1,
                    depth: 1,
                })),
                None,
            ],
        };
        let v = serde_json::to_value(&req).unwrap();
        assert_eq!(v["scan"]["options"], json!({"threads": "1", "hash": "8"}));
        assert_eq!(
            v["analysis"],
            json!([
                {"pv": "2420 1115", "score": {"cp": -15}, "time": 120, "nodes": 5000, "nps": 41666, "depth": 12},
                {"skipped": true},
                {"pv": "", "score": {"win": 3}, "time": 1, "nodes": 1, "nps": 1, "depth": 1},
                null
            ])
        );
        let back: PostAnalysis = serde_json::from_value(v).unwrap();
        assert_eq!(back, req);
    }

    #[test]
    fn commentary_result_shape() {
        let req = PostCommentary {
            draughtsnet: info(),
            scan: EngineInfo { name: "Makhos".into(), options: None },
            commentary: Evaluation {
                pv: "0914".into(),
                score: Score::cp(40),
                time: 5,
                nodes: 10,
                nps: 2000,
                depth: 3,
            },
        };
        let v = serde_json::to_value(&req).unwrap();
        assert_eq!(v["commentary"]["score"], json!({"cp": 40}));
        assert!(v.get("analysis").is_none());
    }
}
