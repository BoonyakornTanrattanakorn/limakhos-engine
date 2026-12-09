//! End-to-end client test against a tiny in-process mock of the lidraughts draughtsnet endpoints.

use makhos_draughtsnet::client::Client;
use makhos_draughtsnet::convert::format_position;
use makhos_draughtsnet::worker::{handle_job, JobResult, Settings};
use makhos_core::Position;
use makhos_engine::Engine;
use makhos_tb::LazyTablebase;
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::mpsc;
use std::thread;

struct Recorded {
    method: String,
    path: String,
    body: Value,
}

/// Serves `responses` (status, body) in order, one connection each, and reports every request.
fn mock_server(responses: Vec<(u16, String)>) -> (String, mpsc::Receiver<Recorded>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        for (status, body) in responses {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = Vec::new();
            let mut tmp = [0u8; 4096];
            let (head_end, content_len) = loop {
                let n = stream.read(&mut tmp).unwrap();
                if n == 0 {
                    break (buf.len(), 0);
                }
                buf.extend_from_slice(&tmp[..n]);
                if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    let head = String::from_utf8_lossy(&buf[..pos]).to_lowercase();
                    let len = head
                        .lines()
                        .find_map(|l| l.strip_prefix("content-length:"))
                        .and_then(|v| v.trim().parse::<usize>().ok())
                        .unwrap_or(0);
                    break (pos + 4, len);
                }
            };
            while buf.len() < head_end + content_len {
                let n = stream.read(&mut tmp).unwrap();
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&tmp[..n]);
            }
            let head = String::from_utf8_lossy(&buf[..head_end]).to_string();
            let mut first = head.lines().next().unwrap().split_whitespace();
            let method = first.next().unwrap().to_string();
            let path = first.next().unwrap().to_string();
            let req_body = serde_json::from_slice(&buf[head_end..head_end + content_len]).unwrap_or(Value::Null);
            tx.send(Recorded { method, path, body: req_body }).unwrap();

            let reason = match status {
                202 => "Accepted",
                204 => "No Content",
                404 => "Not Found",
                401 => "Unauthorized",
                _ => "OK",
            };
            let resp = format!(
                "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            stream.write_all(resp.as_bytes()).unwrap();
        }
    });
    (format!("http://{addr}/draughtsnet"), rx)
}

#[test]
fn acquire_play_and_submit_move() {
    let job = json!({
        "work": {"type": "move", "id": "Ab3dE6gH", "level": 3, "clock": null},
        "game_id": "gameid12",
        "position": format_position(&Position::start()),
        "variant": "thai",
        "moves": ""
    });
    let (base, rx) = mock_server(vec![(202, job.to_string()), (204, String::new())]);
    let client = Client::new(&base, "abcd1234");

    let got = client.acquire().unwrap().expect("a job");
    let req = rx.recv().unwrap();
    assert_eq!((req.method.as_str(), req.path.as_str()), ("POST", "/draughtsnet/acquire"));
    assert_eq!(req.body["draughtsnet"]["apikey"], "abcd1234");
    assert_eq!(req.body["draughtsnet"]["version"], "1.0.0");
    assert!(req.body["scan"]["name"].as_str().unwrap().starts_with("Makhos"));

    let tb = LazyTablebase::embedded();
    let mut engine = Engine::new();
    let result = handle_job(&got, &mut engine, &tb, &Settings::default(), 1, &|| false).unwrap();
    let JobResult::Move(mv) = result else { panic!("expected a move") };

    let next = client.post_move(&got.work.id, mv.clone()).unwrap();
    assert!(next.is_none());
    let req = rx.recv().unwrap();
    assert_eq!(req.path, "/draughtsnet/move/Ab3dE6gH");
    assert_eq!(req.body["move"]["bestmove"], mv.bestmove);
    assert_eq!(req.body["move"]["taken"], "");
    assert_eq!(req.body["draughtsnet"]["apikey"], "abcd1234");
}

#[test]
fn empty_queue_key_check_and_abort() {
    let (base, rx) = mock_server(vec![(204, String::new()), (404, String::new()), (200, String::new())]);
    let client = Client::new(&base, "abcd1234");
    assert!(client.acquire().unwrap().is_none());
    assert_eq!(rx.recv().unwrap().path, "/draughtsnet/acquire");

    assert_eq!(client.key_exists().unwrap(), false);
    let req = rx.recv().unwrap();
    assert_eq!((req.method.as_str(), req.path.as_str()), ("GET", "/draughtsnet/key/abcd1234"));

    client.abort("Ab3dE6gH").unwrap();
    let req = rx.recv().unwrap();
    assert_eq!(req.path, "/draughtsnet/abort/Ab3dE6gH");
    assert_eq!(req.body["draughtsnet"]["apikey"], "abcd1234");
}

#[test]
fn analysis_submission_and_unauthorized() {
    let (base, rx) = mock_server(vec![(204, String::new()), (401, "{\"error\":\"nope\"}".to_string())]);
    let client = Client::new(&base, "abcd1234");

    let next = client
        .post_analysis(
            "abcdefgh",
            vec![Some(makhos_draughtsnet::protocol::AnalysisEntry::skipped()), None],
            8,
        )
        .unwrap();
    assert!(next.is_none());
    let req = rx.recv().unwrap();
    assert_eq!(req.path, "/draughtsnet/analysis/abcdefgh");
    assert_eq!(req.body["scan"]["options"], json!({"threads": "1", "hash": "8"}));
    assert_eq!(req.body["analysis"], json!([{"skipped": true}, null]));

    let err = client.acquire().unwrap_err();
    assert!(matches!(err, makhos_draughtsnet::client::ClientError::Unauthorized(_)));
    let _ = rx.recv();
}
