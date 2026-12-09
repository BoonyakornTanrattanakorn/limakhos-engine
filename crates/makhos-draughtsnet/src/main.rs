//! `makhos-draughtsnet`: draughtsnet worker binary. See `--help`.

use makhos_draughtsnet::client::{Client, ClientError};
use makhos_draughtsnet::config::{Config, ParseOutcome, USAGE};
use makhos_draughtsnet::worker::{describe_key_error, worker_loop, Settings, Shared};
use std::sync::Arc;
use std::thread;

fn main() {
    let cfg = match Config::parse(std::env::args().skip(1), |k| std::env::var(k).ok()) {
        Ok(ParseOutcome::Run(c)) => c,
        Ok(ParseOutcome::Help) => {
            print!("{USAGE}");
            return;
        }
        Err(e) => {
            eprintln!("error: {e}\n\n{USAGE}");
            std::process::exit(2);
        }
    };

    let client = Client::new(&cfg.endpoint, &cfg.key);
    match client.key_exists() {
        Ok(true) => {}
        Ok(false) => {
            eprintln!("error: the server does not know this key ({})", cfg.endpoint);
            std::process::exit(1);
        }
        Err(ClientError::Transport(m)) => {
            // The server may simply not be up yet (compose start order); the loop retries.
            eprintln!("warning: could not verify key: {}", describe_key_error(&ClientError::Transport(m)));
        }
        Err(e) => {
            eprintln!("warning: key check failed: {e}");
        }
    }

    let shared = Arc::new(Shared::new(Settings {
        analysis_nodes_cap: cfg.analysis_nodes_cap,
        analysis_time_ms: cfg.analysis_time_ms,
    }));

    {
        let shared = Arc::clone(&shared);
        let client = client.clone();
        ctrlc::set_handler(move || {
            use std::sync::atomic::Ordering;
            if shared.shutdown.swap(true, Ordering::SeqCst) {
                // Second signal: leave immediately.
                std::process::exit(130);
            }
            eprintln!("shutting down; aborting in-flight jobs");
            shared.abort_in_flight(&client);
            // Searches check the shutdown flag, but do not wait for them: the jobs are already handed back.
            std::process::exit(0);
        })
        .expect("failed to install signal handler");
    }

    eprintln!(
        "makhos-draughtsnet {} -> {} with {} worker(s)",
        env!("CARGO_PKG_VERSION"),
        cfg.endpoint,
        cfg.concurrency
    );

    let handles: Vec<_> = (0..cfg.concurrency)
        .map(|idx| {
            let client = client.clone();
            let shared = Arc::clone(&shared);
            let poll = cfg.poll_interval;
            thread::Builder::new()
                .name(format!("worker-{idx}"))
                // The search recurses deeply; give it headroom.
                .stack_size(16 * 1024 * 1024)
                .spawn(move || worker_loop(idx, &client, &shared, poll))
                .expect("failed to spawn worker thread")
        })
        .collect();

    for h in handles {
        let _ = h.join();
    }
}
