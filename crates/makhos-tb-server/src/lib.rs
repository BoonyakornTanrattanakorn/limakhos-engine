//! HTTP service over `makhos-tb`.
//!
//! `GET /api/tablebase?fen=<FEN>` answers with the same JSON the old `makhos-server` used:
//!
//! ```json
//! {"available": true, "wdl": "win", "dtz": 1, "best_moves": [{"notation": "4x11", "wdl": "win", "dtz": 1}]}
//! {"available": false, "wdl": null, "dtz": null, "best_moves": []}
//! ```
//!
//! FEN and move notation use `makhos-core`'s TCA 1-32 numbering (`W:W1,2:B25,K30`), with `wdl`/`dtz`
//! from the side to move's point of view. An unparsable FEN is `400 {"error": "..."}`.
//!
//! The backend first consults slices loaded from disk (`makhos-tbgen` output) and then falls back to
//! `LazyTablebase`, which generates 2- and 3-piece endings (and 4-piece king-only endings) on demand.

use axum::{
    extract::{Query, State},
    http::{header, HeaderValue, Method, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use makhos_core::from_fen;
use makhos_tb::{LazyTablebase, TablebaseSet, TbMoveEval, TbProbeDetails, Wdl};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use std::time::Duration;
use tower_http::cors::{AllowOrigin, Any, CorsLayer};

/// Origin allowed by default; override with `LIMAKHOS_TB_CORS_ORIGINS`.
pub const DEFAULT_CORS_ORIGIN: &str = "https://limakhos.tanrattanakorn.com";

pub struct TbBackend {
    loaded: TablebaseSet,
    lazy: Option<LazyTablebase>,
}

impl TbBackend {
    pub fn new(loaded: TablebaseSet, lazy: Option<LazyTablebase>) -> Self {
        Self { loaded, lazy }
    }

    /// Only on-demand generation (2-3 pieces, 4-piece king-only endings).
    pub fn lazy_only() -> Self {
        Self::new(TablebaseSet::new(), Some(LazyTablebase::embedded()))
    }

    /// Only what `loaded` contains (no on-demand generation).
    pub fn loaded_only(loaded: TablebaseSet) -> Self {
        Self::new(loaded, None)
    }

    pub fn probe(&self, pos: &makhos_core::Position) -> Option<TbProbeDetails> {
        self.loaded
            .probe_details(pos)
            .or_else(|| self.lazy.as_ref().and_then(|l| l.probe_details(pos)))
    }
}

#[derive(Clone)]
pub struct AppState {
    pub backend: Arc<TbBackend>,
}

#[derive(Deserialize)]
pub struct TablebaseQuery {
    pub fen: String,
}

#[derive(Serialize)]
pub struct TablebaseResponse {
    pub available: bool,
    pub wdl: Option<Wdl>,
    pub dtz: Option<u8>,
    pub best_moves: Vec<TbMoveEval>,
}

#[derive(Serialize)]
struct ErrorBody {
    error: String,
}

#[derive(Serialize)]
struct HealthResponse {
    status: &'static str,
    version: &'static str,
}

/// Parse a comma-separated origin list. `*` allows any origin.
pub fn cors_layer(origins: &str) -> CorsLayer {
    let layer = CorsLayer::new()
        .allow_methods([Method::GET, Method::OPTIONS])
        .allow_headers(Any)
        .max_age(Duration::from_secs(3600));
    let list: Vec<&str> = origins.split(',').map(str::trim).filter(|s| !s.is_empty()).collect();
    if list.contains(&"*") {
        return layer.allow_origin(Any);
    }
    let values: Vec<HeaderValue> = list
        .iter()
        .filter_map(|o| HeaderValue::from_str(o.trim_end_matches('/')).ok())
        .collect();
    layer.allow_origin(AllowOrigin::list(values))
}

pub fn build_router(state: AppState, cors_origins: &str) -> Router {
    Router::new()
        .route("/api/health", get(health))
        .route("/api/tablebase", get(probe_tablebase))
        .layer(cors_layer(cors_origins))
        .with_state(state)
}

async fn health() -> Json<HealthResponse> {
    Json(HealthResponse { status: "ok", version: env!("CARGO_PKG_VERSION") })
}

async fn probe_tablebase(State(state): State<AppState>, Query(q): Query<TablebaseQuery>) -> Response {
    let pos = match from_fen(&q.fen) {
        Ok(p) => p,
        Err(e) => return (StatusCode::BAD_REQUEST, Json(ErrorBody { error: e })).into_response(),
    };
    // Lazy slice generation can take a while for 4-piece endings; keep it off the async workers.
    let backend = Arc::clone(&state.backend);
    let details = match tokio::task::spawn_blocking(move || backend.probe(&pos)).await {
        Ok(d) => d,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(ErrorBody { error: format!("tablebase probe failed: {e}") }),
            )
                .into_response()
        }
    };
    let body = match details {
        Some(d) => TablebaseResponse {
            available: true,
            wdl: Some(d.wdl),
            dtz: Some(d.dtz),
            best_moves: d.best_moves,
        },
        None => TablebaseResponse { available: false, wdl: None, dtz: None, best_moves: Vec::new() },
    };
    // Tablebase results never change for a given FEN.
    ([(header::CACHE_CONTROL, "public, max-age=86400")], Json(body)).into_response()
}
