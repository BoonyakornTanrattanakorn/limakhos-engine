use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use http_body_util::BodyExt;
use makhos_tb::TablebaseSet;
use makhos_tb_server::{build_router, AppState, TbBackend, DEFAULT_CORS_ORIGIN};
use serde_json::{json, Value};
use std::sync::Arc;
use tower::ServiceExt;

fn app_with(backend: TbBackend) -> axum::Router {
    build_router(AppState { backend: Arc::new(backend) }, DEFAULT_CORS_ORIGIN)
}

async fn get(app: &axum::Router, uri: &str) -> (StatusCode, axum::http::HeaderMap, Value) {
    let req = Request::builder().method("GET").uri(uri).body(Body::empty()).unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    let headers = resp.headers().clone();
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    (status, headers, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

#[tokio::test]
async fn health_is_ok() {
    let app = app_with(TbBackend::loaded_only(TablebaseSet::new()));
    let (status, _, body) = get(&app, "/api/health").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["status"], "ok");
}

#[tokio::test]
async fn unavailable_without_tablebases_and_bad_fen_is_400() {
    let app = app_with(TbBackend::loaded_only(TablebaseSet::new()));
    let (status, _, body) = get(&app, "/api/tablebase?fen=W:WK4:BK8").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        body,
        json!({"available": false, "wdl": null, "dtz": null, "best_moves": []})
    );

    let (status, _, body) = get(&app, "/api/tablebase?fen=BAD_FEN").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(body["error"].is_string());

    // Missing query parameter is rejected by the extractor.
    let (status, _, _) = get(&app, "/api/tablebase").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn two_piece_king_capture_is_a_win_in_one() {
    // Same expectations as the old makhos-server integration test.
    let app = app_with(TbBackend::loaded_only(TablebaseSet::generate_up_to(2)));
    let (status, headers, body) = get(&app, "/api/tablebase?fen=W:WK4:BK8").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["available"], true);
    assert_eq!(body["wdl"], "win");
    assert_eq!(body["dtz"], 1);
    assert_eq!(body["best_moves"][0]["notation"], "4x11");
    assert_eq!(body["best_moves"][0]["wdl"], "win");
    assert_eq!(body["best_moves"][0]["dtz"], 1);
    assert_eq!(headers[header::CACHE_CONTROL], "public, max-age=86400");
}

#[tokio::test]
async fn lazy_backend_generates_small_endings_on_demand() {
    // No slices on disk: LazyTablebase generates the 2-piece slice on first request.
    let app = app_with(TbBackend::lazy_only());
    let (status, _, body) = get(&app, "/api/tablebase?fen=W:WK4:BK8").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["available"], true);
    assert_eq!(body["wdl"], "win");
    assert_eq!(body["best_moves"][0]["notation"], "4x11");

    // Too many pieces: not covered.
    let (status, _, body) = get(
        &app,
        "/api/tablebase?fen=W:W1,2,3,4,5,6,7,8:B25,26,27,28,29,30,31,32",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["available"], false);
}

#[tokio::test]
async fn known_endgames_win_draw_loss() {
    let app = app_with(TbBackend::lazy_only());

    // Dark man on 18 captures the Light king on 15 (men capture forward): win in 1 for the mover.
    let (status, _, body) = get(&app, "/api/tablebase?fen=B:WK15:B18").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["wdl"], "win");
    assert_eq!(body["dtz"], 1);
    assert_eq!(body["best_moves"][0]["notation"], "18x11");

    // Two lone kings far apart: draw, every move is drawn.
    let (_, _, body) = get(&app, "/api/tablebase?fen=W:WK4:BK32").await;
    assert_eq!(body["available"], true);
    assert_eq!(body["wdl"], "draw");
    assert_eq!(body["dtz"], 0);
    assert_eq!(body["best_moves"][0]["wdl"], "draw");

    // Both kings on the main diagonal with Light to move: Light loses (3-piece slice not needed).
    let (_, _, body) = get(&app, "/api/tablebase?fen=W:WK4:BK29").await;
    assert_eq!(body["wdl"], "loss");
    assert_eq!(body["dtz"], 2);

    // Three pieces: two Light kings against one Dark king on the main diagonal is a win in 2.
    let (_, _, body) = get(&app, "/api/tablebase?fen=W:WK4,K1:BK29").await;
    assert_eq!(body["available"], true);
    assert_eq!(body["wdl"], "win");
    assert_eq!(body["dtz"], 2);
    assert_eq!(body["best_moves"][0]["notation"], "1-15");
}

#[tokio::test]
async fn cors_allows_limakhos_origin_only_by_default() {
    let app = app_with(TbBackend::loaded_only(TablebaseSet::new()));

    let req = Request::builder()
        .uri("/api/tablebase?fen=W:WK4:BK8")
        .header(header::ORIGIN, "https://limakhos.tanrattanakorn.com")
        .body(Body::empty())
        .unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    assert_eq!(
        resp.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN],
        "https://limakhos.tanrattanakorn.com"
    );

    let req = Request::builder()
        .uri("/api/tablebase?fen=W:WK4:BK8")
        .header(header::ORIGIN, "https://evil.example")
        .body(Body::empty())
        .unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    assert!(resp.headers().get(header::ACCESS_CONTROL_ALLOW_ORIGIN).is_none());

    // Preflight.
    let req = Request::builder()
        .method("OPTIONS")
        .uri("/api/tablebase?fen=W:WK4:BK8")
        .header(header::ORIGIN, "https://limakhos.tanrattanakorn.com")
        .header(header::ACCESS_CONTROL_REQUEST_METHOD, "GET")
        .body(Body::empty())
        .unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    assert!(resp.status().is_success());
    assert_eq!(
        resp.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN],
        "https://limakhos.tanrattanakorn.com"
    );
}

#[tokio::test]
async fn cors_origins_are_configurable() {
    let app = build_router(
        AppState { backend: Arc::new(TbBackend::loaded_only(TablebaseSet::new())) },
        "http://localhost:5173, https://other.example/",
    );
    for origin in ["http://localhost:5173", "https://other.example"] {
        let req = Request::builder()
            .uri("/api/health")
            .header(header::ORIGIN, origin)
            .body(Body::empty())
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN], origin);
    }

    let any = build_router(
        AppState { backend: Arc::new(TbBackend::loaded_only(TablebaseSet::new())) },
        "*",
    );
    let req = Request::builder()
        .uri("/api/health")
        .header(header::ORIGIN, "https://anything.example")
        .body(Body::empty())
        .unwrap();
    let resp = any.oneshot(req).await.unwrap();
    assert_eq!(resp.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN], "*");
}
