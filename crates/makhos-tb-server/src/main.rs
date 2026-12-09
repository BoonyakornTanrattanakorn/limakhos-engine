//! `makhos-tb-server`: tablebase HTTP service.
//!
//! Environment:
//! * `LIMAKHOS_TB_BIND`          listen address (default `0.0.0.0:8081`)
//! * `LIMAKHOS_TB_DIR`           directory of `makhos-tbgen` slices to load (default `data/tablebases`; may not exist)
//! * `LIMAKHOS_TB_LAZY`          `0`/`false` disables on-demand generation of small endings (default on)
//! * `LIMAKHOS_TB_CORS_ORIGINS`  comma-separated allowed origins, or `*`
//!                               (default `https://limakhos.tanrattanakorn.com`)

use makhos_tb::TablebaseSet;
use makhos_tb_server::{build_router, AppState, TbBackend, DEFAULT_CORS_ORIGIN};
use std::path::Path;
use std::sync::Arc;
use tokio::net::TcpListener;
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() {
    let filter = EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| EnvFilter::new("makhos_tb_server=info,tower_http=info"));
    tracing_subscriber::fmt().with_env_filter(filter).init();

    let bind = std::env::var("LIMAKHOS_TB_BIND").unwrap_or_else(|_| "0.0.0.0:8081".to_string());
    let tb_dir = std::env::var("LIMAKHOS_TB_DIR").unwrap_or_else(|_| "data/tablebases".to_string());
    let lazy = !matches!(
        std::env::var("LIMAKHOS_TB_LAZY").ok().as_deref(),
        Some("0") | Some("false") | Some("no")
    );
    let origins = std::env::var("LIMAKHOS_TB_CORS_ORIGINS").unwrap_or_else(|_| DEFAULT_CORS_ORIGIN.to_string());

    let loaded = match TablebaseSet::load_dir(Path::new(&tb_dir)) {
        Ok(set) => {
            if set.is_empty() {
                tracing::info!(tb_dir = %tb_dir, "no tablebase slices on disk");
            } else {
                tracing::info!(
                    tb_dir = %tb_dir,
                    slices = set.slice_count(),
                    max_pieces = set.max_pieces(),
                    "loaded tablebases"
                );
            }
            set
        }
        Err(err) => {
            tracing::warn!(tb_dir = %tb_dir, error = %err, "failed to load tablebases from disk");
            TablebaseSet::new()
        }
    };
    let backend = if lazy {
        TbBackend::new(loaded, Some(makhos_tb::LazyTablebase::embedded()))
    } else {
        TbBackend::loaded_only(loaded)
    };

    let app = build_router(AppState { backend: Arc::new(backend) }, &origins);
    let listener = TcpListener::bind(&bind).await.expect("failed to bind TCP listener");
    tracing::info!(bind = %bind, lazy, cors = %origins, "makhos-tb-server listening");

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
        .expect("server error");
}

/// Resolve on Ctrl-C or (on Unix) SIGTERM, which is what `docker stop` sends.
async fn shutdown_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        let mut term = signal(SignalKind::terminate()).expect("failed to install SIGTERM handler");
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {}
            _ = term.recv() => {}
        }
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
    tracing::info!("shutting down");
}
