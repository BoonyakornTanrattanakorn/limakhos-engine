//! Blocking HTTP client for the lidraughts `draughtsnet` endpoints.

use crate::protocol::*;
use serde::Serialize;
use std::fmt;
use std::time::Duration;

pub const ENGINE_NAME: &str = concat!("Makhos ", env!("CARGO_PKG_VERSION"));
pub const CLIENT_ID: &str = concat!("rust/makhos-draughtsnet ", env!("CARGO_PKG_VERSION"));

#[derive(Debug)]
pub enum ClientError {
    /// 401/403: bad or unknown key.
    Unauthorized(String),
    /// Any other non-success status.
    Http(u16, String),
    /// Connection, DNS, TLS or timeout failure.
    Transport(String),
    /// The server answered 2xx but the body was not a valid work item.
    Decode(String),
}

impl fmt::Display for ClientError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ClientError::Unauthorized(m) => write!(f, "unauthorized: {m}"),
            ClientError::Http(c, m) => write!(f, "HTTP {c}: {m}"),
            ClientError::Transport(m) => write!(f, "transport error: {m}"),
            ClientError::Decode(m) => write!(f, "bad response: {m}"),
        }
    }
}

impl std::error::Error for ClientError {}

#[derive(Clone)]
pub struct Client {
    agent: ureq::Agent,
    /// Base URL ending in `/draughtsnet`, no trailing slash.
    base: String,
    key: String,
}

impl Client {
    pub fn new(base: &str, key: &str) -> Self {
        let agent = ureq::AgentBuilder::new()
            .timeout_connect(Duration::from_secs(10))
            .timeout(Duration::from_secs(60))
            .user_agent(CLIENT_ID)
            .build();
        Self { agent, base: base.trim_end_matches('/').to_string(), key: key.to_string() }
    }

    fn info(&self) -> DraughtsnetInfo {
        DraughtsnetInfo {
            version: PROTOCOL_VERSION.to_string(),
            python: Some(CLIENT_ID.to_string()),
            apikey: self.key.clone(),
        }
    }

    pub fn base_engine(&self) -> EngineInfo {
        EngineInfo { name: ENGINE_NAME.to_string(), options: None }
    }

    pub fn full_engine(&self, hash_mb: usize) -> EngineInfo {
        EngineInfo {
            name: ENGINE_NAME.to_string(),
            options: Some(EngineOptions {
                threads: Some("1".to_string()),
                hash: Some(hash_mb.to_string()),
            }),
        }
    }

    pub fn acquire_request(&self) -> AcquireRequest {
        AcquireRequest { draughtsnet: self.info(), scan: self.base_engine() }
    }

    /// `GET /key/:key` - `Ok(true)` when the server knows the key.
    pub fn key_exists(&self) -> Result<bool, ClientError> {
        let url = format!("{}/key/{}", self.base, self.key);
        match self.agent.get(&url).call() {
            Ok(_) => Ok(true),
            Err(ureq::Error::Status(404, _)) => Ok(false),
            Err(e) => Err(map_err(e)),
        }
    }

    /// `POST /acquire`.
    pub fn acquire(&self) -> Result<Option<Job>, ClientError> {
        self.post_for_job("acquire", &self.acquire_request())
    }

    /// `POST /move/:id` - answers with the next job, if any.
    pub fn post_move(&self, id: &str, mv: MoveResult) -> Result<Option<Job>, ClientError> {
        let body = PostMove { draughtsnet: self.info(), scan: self.base_engine(), mv };
        self.post_for_job(&format!("move/{id}"), &body)
    }

    /// `POST /analysis/:id` - answers with the next job, if any.
    pub fn post_analysis(
        &self,
        id: &str,
        analysis: Vec<Option<AnalysisEntry>>,
        hash_mb: usize,
    ) -> Result<Option<Job>, ClientError> {
        let body = PostAnalysis {
            draughtsnet: self.info(),
            scan: self.full_engine(hash_mb),
            analysis,
        };
        self.post_for_job(&format!("analysis/{id}"), &body)
    }

    /// `POST /commentary/:id` - answers with the next job, if any.
    pub fn post_commentary(&self, id: &str, commentary: Evaluation) -> Result<Option<Job>, ClientError> {
        let body = PostCommentary { draughtsnet: self.info(), scan: self.base_engine(), commentary };
        self.post_for_job(&format!("commentary/{id}"), &body)
    }

    /// `POST /abort/:id` - hands the job back to the queue (used on shutdown and for unsupported work).
    pub fn abort(&self, id: &str) -> Result<(), ClientError> {
        let url = format!("{}/abort/{}", self.base, id);
        self.agent
            .post(&url)
            .send_json(self.acquire_request())
            .map(|_| ())
            .map_err(map_err)
    }

    fn post_for_job<B: Serialize>(&self, path: &str, body: &B) -> Result<Option<Job>, ClientError> {
        let url = format!("{}/{}", self.base, path);
        let resp = self.agent.post(&url).send_json(body).map_err(map_err)?;
        if resp.status() == 204 {
            return Ok(None);
        }
        let job: Job = resp.into_json().map_err(|e| ClientError::Decode(e.to_string()))?;
        Ok(Some(job))
    }
}

fn map_err(e: ureq::Error) -> ClientError {
    match e {
        ureq::Error::Status(code, resp) => {
            let body = resp.into_string().unwrap_or_default();
            let body: String = body.chars().take(300).collect();
            if code == 401 || code == 403 {
                ClientError::Unauthorized(body)
            } else {
                ClientError::Http(code, body)
            }
        }
        ureq::Error::Transport(t) => ClientError::Transport(t.to_string()),
    }
}
