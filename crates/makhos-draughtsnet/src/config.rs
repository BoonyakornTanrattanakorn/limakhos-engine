//! Command line / environment configuration.

use std::time::Duration;

pub const DEFAULT_ENDPOINT: &str = "http://localhost:9663/draughtsnet";

pub const USAGE: &str = "\
makhos-draughtsnet - draughtsnet worker for the Limakhos lidraughts fork

USAGE:
    makhos-draughtsnet [OPTIONS]

OPTIONS (each also settable through the environment variable shown):
    --endpoint <URL>          draughtsnet base URL, e.g. https://limakhos.tanrattanakorn.com/draughtsnet
                              [DRAUGHTSNET_ENDPOINT, default http://localhost:9663/draughtsnet]
    --key <KEY>               8-character client key (offline_mode accepts any 8 chars)
                              [DRAUGHTSNET_KEY]
    --concurrency <N>         number of worker threads, each with its own engine and hash table
                              [DRAUGHTSNET_CONCURRENCY, default 1]
    --poll-secs <N>           seconds to wait before re-polling when the queue is empty
                              [DRAUGHTSNET_POLL_SECS, default 2]
    --analysis-nodes <N>      cap on nodes per analysed position (default: use the server's request)
                              [DRAUGHTSNET_ANALYSIS_NODES]
    --analysis-time-ms <N>    cap on milliseconds per analysed position [DRAUGHTSNET_ANALYSIS_TIME_MS]
    --help                    print this message
";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Config {
    /// Base URL without trailing slash, ending in `/draughtsnet`.
    pub endpoint: String,
    pub key: String,
    pub concurrency: usize,
    pub poll_interval: Duration,
    pub analysis_nodes_cap: Option<u64>,
    pub analysis_time_ms: Option<u64>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum ParseOutcome {
    Run(Config),
    Help,
}

impl Config {
    /// Parse `args` (without the program name) with `env` as fallback for unset options.
    pub fn parse<I, F>(args: I, env: F) -> Result<ParseOutcome, String>
    where
        I: IntoIterator<Item = String>,
        F: Fn(&str) -> Option<String>,
    {
        let mut endpoint = env("DRAUGHTSNET_ENDPOINT");
        let mut key = env("DRAUGHTSNET_KEY");
        let mut concurrency = env("DRAUGHTSNET_CONCURRENCY");
        let mut poll = env("DRAUGHTSNET_POLL_SECS");
        let mut nodes = env("DRAUGHTSNET_ANALYSIS_NODES");
        let mut time = env("DRAUGHTSNET_ANALYSIS_TIME_MS");

        let mut it = args.into_iter();
        while let Some(arg) = it.next() {
            // Accept both `--opt value` and `--opt=value`.
            let (name, inline) = match arg.split_once('=') {
                Some((n, v)) if n.starts_with("--") => (n.to_string(), Some(v.to_string())),
                _ => (arg.clone(), None),
            };
            if name == "--help" || name == "-h" {
                return Ok(ParseOutcome::Help);
            }
            let slot = match name.as_str() {
                "--endpoint" => &mut endpoint,
                "--key" => &mut key,
                "--concurrency" => &mut concurrency,
                "--poll-secs" => &mut poll,
                "--analysis-nodes" => &mut nodes,
                "--analysis-time-ms" => &mut time,
                other => return Err(format!("unknown argument: {other}")),
            };
            let value = match inline {
                Some(v) => v,
                None => it.next().ok_or_else(|| format!("{name} needs a value"))?,
            };
            *slot = Some(value);
        }

        let key = key
            .filter(|k| !k.is_empty())
            .ok_or("a client key is required (--key or DRAUGHTSNET_KEY)")?;
        let endpoint = endpoint
            .filter(|e| !e.is_empty())
            .unwrap_or_else(|| DEFAULT_ENDPOINT.to_string());
        let endpoint = endpoint.trim_end_matches('/').to_string();
        if !(endpoint.starts_with("http://") || endpoint.starts_with("https://")) {
            return Err(format!("endpoint must start with http:// or https://: {endpoint}"));
        }

        fn num<T: std::str::FromStr>(name: &str, v: Option<String>) -> Result<Option<T>, String> {
            v.filter(|s| !s.is_empty())
                .map(|s| s.parse::<T>().map_err(|_| format!("{name}: invalid number {s:?}")))
                .transpose()
        }

        let concurrency: usize = num("concurrency", concurrency)?.unwrap_or(1);
        if concurrency == 0 {
            return Err("concurrency must be at least 1".into());
        }
        let poll_secs: u64 = num("poll-secs", poll)?.unwrap_or(2);

        Ok(ParseOutcome::Run(Config {
            endpoint,
            key,
            concurrency,
            poll_interval: Duration::from_secs(poll_secs.max(1)),
            analysis_nodes_cap: num("analysis-nodes", nodes)?,
            analysis_time_ms: num("analysis-time-ms", time)?,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }
    fn no_env(_: &str) -> Option<String> {
        None
    }

    #[test]
    fn defaults_and_flags() {
        let out = Config::parse(args(&["--key", "abcd1234"]), no_env).unwrap();
        let ParseOutcome::Run(c) = out else { panic!() };
        assert_eq!(c.endpoint, DEFAULT_ENDPOINT);
        assert_eq!(c.concurrency, 1);
        assert_eq!(c.poll_interval, Duration::from_secs(2));
        assert_eq!(c.analysis_nodes_cap, None);
    }

    #[test]
    fn env_is_used_and_flags_override() {
        let env = |k: &str| match k {
            "DRAUGHTSNET_KEY" => Some("envkey12".to_string()),
            "DRAUGHTSNET_ENDPOINT" => Some("https://example.org/draughtsnet/".to_string()),
            "DRAUGHTSNET_CONCURRENCY" => Some("4".to_string()),
            _ => None,
        };
        let ParseOutcome::Run(c) = Config::parse(args(&["--concurrency=2", "--analysis-nodes", "100000"]), env).unwrap()
        else {
            panic!()
        };
        assert_eq!(c.key, "envkey12");
        assert_eq!(c.endpoint, "https://example.org/draughtsnet");
        assert_eq!(c.concurrency, 2);
        assert_eq!(c.analysis_nodes_cap, Some(100_000));
    }

    #[test]
    fn errors() {
        assert!(Config::parse(args(&[]), no_env).is_err()); // no key
        assert!(Config::parse(args(&["--key", "k", "--bogus"]), no_env).is_err());
        assert!(Config::parse(args(&["--key", "k", "--concurrency", "0"]), no_env).is_err());
        assert!(Config::parse(args(&["--key", "k", "--concurrency", "x"]), no_env).is_err());
        assert!(Config::parse(args(&["--key", "k", "--endpoint", "ftp://x"]), no_env).is_err());
        assert!(Config::parse(args(&["--key"]), no_env).is_err());
        assert_eq!(Config::parse(args(&["--help"]), no_env).unwrap(), ParseOutcome::Help);
    }
}
