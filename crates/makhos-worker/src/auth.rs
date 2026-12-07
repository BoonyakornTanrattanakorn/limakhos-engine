//! Google ID-token verification.
//!
//! OWNERSHIP: api agent. Spec: `docs/cloudflare-migration.md` ("Google sign-in").
//!
//! * Pure part (compiled natively, unit-tested): JWT splitting/decoding, claim checks, JWKS
//!   parsing, Cache-Control parsing, username suggestion candidates.
//! * wasm32 part: JWKS fetch + Cache API, WebCrypto RS256 verify (`crypto.subtle`, see README
//!   "workers-rs API notes" -> "RS256").
//!
//! Test hook: env var `GOOGLE_JWKS_OVERRIDE` (JWKS JSON) replaces the fetch and makes issuer
//! `limakhos-test` acceptable.

use crate::validate::validate_username;
use serde::Deserialize;

pub const GOOGLE_JWKS_URL: &str = "https://www.googleapis.com/oauth2/v3/certs";
pub const TEST_ISSUER: &str = "limakhos-test";
pub const CLOCK_SKEW_SECS: i64 = 60;

/// Reject absurdly large credentials before any parsing work (real Google ID tokens are ~1-2 KB).
pub const MAX_JWT_LEN: usize = 8 * 1024;
/// JWKS cache lifetime bounds (seconds) applied on top of Google's `Cache-Control: max-age`.
pub const JWKS_MIN_TTL_SECS: u64 = 60;
pub const JWKS_MAX_TTL_SECS: u64 = 24 * 60 * 60;
pub const JWKS_DEFAULT_TTL_SECS: u64 = 60 * 60;

/// Claims we care about from a Google ID token payload.
#[derive(Clone, Debug, Deserialize)]
pub struct GoogleClaims {
    pub iss: String,
    pub aud: String,
    pub sub: String,
    pub exp: i64,
    /// Display name, used only to suggest a username; never stored.
    pub name: Option<String>,
    /// Given name, preferred over `name` for the username suggestion; never stored.
    #[serde(default)]
    pub given_name: Option<String>,
}

/// Check issuer / audience / expiry / sub. `allow_test_issuer` is true only when
/// `GOOGLE_JWKS_OVERRIDE` is set.
pub fn check_claims(
    claims: &GoogleClaims,
    now_secs: i64,
    client_id: &str,
    allow_test_issuer: bool,
) -> Result<(), String> {
    let issuer_ok = claims.iss == "accounts.google.com"
        || claims.iss == "https://accounts.google.com"
        || (allow_test_issuer && claims.iss == TEST_ISSUER);
    if !issuer_ok {
        return Err("Invalid token issuer".into());
    }
    if client_id.is_empty() || claims.aud != client_id {
        return Err("Token audience mismatch".into());
    }
    if claims.exp + CLOCK_SKEW_SECS < now_secs {
        return Err("Token expired".into());
    }
    if claims.sub.is_empty() {
        return Err("Token missing subject".into());
    }
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// Pure JWT / JWKS helpers
// ---------------------------------------------------------------------------------------------

/// Decode base64url (RFC 4648 section 5). Padding is optional; any other character is rejected.
pub fn base64url_decode(input: &str) -> Result<Vec<u8>, String> {
    let trimmed = input.trim_end_matches('=');
    // A single leftover sextet (len % 4 == 1) can never be valid base64.
    if trimmed.len() % 4 == 1 {
        return Err("Invalid base64url length".into());
    }
    let mut out = Vec::with_capacity(trimmed.len() * 3 / 4 + 3);
    let mut acc: u32 = 0;
    let mut bits = 0u32;
    for c in trimmed.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'-' => 62,
            b'_' => 63,
            _ => return Err("Invalid base64url data".into()),
        };
        acc = (acc << 6) | v as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    Ok(out)
}

/// JWT header fields we need.
#[derive(Clone, Debug, Deserialize)]
pub struct JwtHeader {
    pub alg: String,
    pub kid: Option<String>,
}

/// A structurally valid, NOT yet signature-verified JWT.
#[derive(Clone, Debug)]
pub struct ParsedJwt {
    pub header: JwtHeader,
    pub claims: GoogleClaims,
    /// `"<header>.<payload>"`, exactly as signed.
    pub signing_input: String,
    /// base64url-decoded signature bytes.
    pub signature: Vec<u8>,
}

/// Split and decode a compact JWS. Requires `alg == "RS256"` and a `kid`.
pub fn parse_jwt(token: &str) -> Result<ParsedJwt, String> {
    let token = token.trim();
    if token.is_empty() || token.len() > MAX_JWT_LEN {
        return Err("Malformed token".into());
    }
    let mut parts = token.split('.');
    let (Some(h), Some(p), Some(s), None) = (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return Err("Malformed token".into());
    };
    if h.is_empty() || p.is_empty() || s.is_empty() {
        return Err("Malformed token".into());
    }
    let header: JwtHeader = serde_json::from_slice(&base64url_decode(h)?)
        .map_err(|_| "Malformed token header".to_string())?;
    if header.alg != "RS256" {
        return Err("Unsupported token algorithm".into());
    }
    if header.kid.as_deref().unwrap_or("").is_empty() {
        return Err("Token header missing kid".into());
    }
    let claims: GoogleClaims = serde_json::from_slice(&base64url_decode(p)?)
        .map_err(|_| "Malformed token payload".to_string())?;
    let signature = base64url_decode(s)?;
    Ok(ParsedJwt {
        header,
        claims,
        signing_input: format!("{h}.{p}"),
        signature,
    })
}

/// One key from a JWKS document.
#[derive(Clone, Debug, Deserialize)]
pub struct Jwk {
    pub kid: Option<String>,
    pub kty: String,
    pub alg: Option<String>,
    pub n: Option<String>,
    pub e: Option<String>,
}

#[derive(Deserialize)]
struct JwkSet {
    keys: Vec<Jwk>,
}

/// Parse a JWKS JSON document.
pub fn parse_jwks(json: &str) -> Result<Vec<Jwk>, String> {
    serde_json::from_str::<JwkSet>(json)
        .map(|s| s.keys)
        .map_err(|_| "Invalid JWKS".to_string())
}

/// Find the RS256-capable RSA key with this `kid`; returns its `(n, e)`.
pub fn find_rsa_key<'a>(keys: &'a [Jwk], kid: &str) -> Option<(&'a str, &'a str)> {
    keys.iter()
        .find(|k| {
            k.kid.as_deref() == Some(kid)
                && k.kty == "RSA"
                && k.alg.as_deref().map_or(true, |a| a == "RS256")
        })
        .and_then(|k| Some((k.n.as_deref()?, k.e.as_deref()?)))
}

/// `max-age` seconds from a `Cache-Control` header value, clamped to
/// [`JWKS_MIN_TTL_SECS`]..=[`JWKS_MAX_TTL_SECS`] so a bad header can never make every sign-in
/// re-fetch Google's keys. Defaults to [`JWKS_DEFAULT_TTL_SECS`] when there is no `max-age`.
pub fn jwks_ttl_secs(cache_control: Option<&str>) -> u64 {
    let max_age = cache_control.and_then(|cc| {
        cc.split(',').find_map(|d| {
            let d = d.trim().to_ascii_lowercase();
            d.strip_prefix("max-age=")
                .and_then(|v| v.trim_matches('"').parse::<u64>().ok())
        })
    });
    max_age
        .unwrap_or(JWKS_DEFAULT_TTL_SECS)
        .clamp(JWKS_MIN_TTL_SECS, JWKS_MAX_TTL_SECS)
}

/// Candidate usernames derived from a Google display name: the sanitised name itself (when it has
/// at least 3 usable characters) followed by `name + 4 digits` for each entropy value. Every
/// candidate passes [`validate_username`]. Names without usable ASCII (e.g. Thai) fall back to
/// `player`.
pub fn username_candidates(display_name: Option<&str>, entropies: &[u32]) -> Vec<String> {
    let base: String = display_name
        .unwrap_or("")
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .take(18)
        .collect();
    let usable = base.len() >= 3;
    let base = if usable { base } else { "player".to_string() };
    let mut out = Vec::with_capacity(entropies.len() + 1);
    if usable {
        out.push(base.clone());
    }
    for e in entropies {
        out.push(format!("{base}{:04}", e % 10_000));
    }
    out.retain(|c| validate_username(c).is_ok());
    out
}

/// First candidate whose lower-cased form is not in `taken_lower`; falls back to the last candidate.
pub fn pick_free_username(candidates: &[String], taken_lower: &[String]) -> Option<String> {
    candidates
        .iter()
        .find(|c| !taken_lower.contains(&c.to_ascii_lowercase()))
        .or_else(|| candidates.last())
        .cloned()
}

/// The identity extracted from a verified token.
#[derive(Clone, Debug)]
pub struct GoogleIdentity {
    pub sub: String,
    /// `given_name` (preferred) or `name` claim; only used to suggest a username, never stored.
    pub name: Option<String>,
}

/// Why a credential was not accepted.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum VerifyError {
    /// The token is bad (malformed, wrong signature/issuer/audience, expired): respond 401.
    Invalid(String),
    /// Something on our side failed (misconfiguration, JWKS fetch failure): respond 500/502.
    Internal(String),
}

#[cfg(target_arch = "wasm32")]
mod glue {
    use super::{
        check_claims, find_rsa_key, jwks_ttl_secs, parse_jwks, parse_jwt, GoogleIdentity, Jwk,
        VerifyError, GOOGLE_JWKS_URL,
    };
    use worker::js_sys::{self, Object, Reflect, Uint8Array};
    use worker::wasm_bindgen::{JsCast, JsValue};
    use worker::wasm_bindgen_futures::JsFuture;
    use worker::{Cache, Env, Error, Fetch, Headers, Response, Result};

    fn internal(msg: impl Into<String>) -> VerifyError {
        VerifyError::Internal(msg.into())
    }

    /// Read a plain var or secret as a non-empty string.
    fn env_string(env: &Env, name: &str) -> Option<String> {
        env.var(name)
            .map(|v| v.to_string())
            .or_else(|_| env.secret(name).map(|v| v.to_string()))
            .ok()
            .filter(|s| !s.trim().is_empty())
    }

    /// Cache key of the "JWKS was force-refreshed recently" marker (see [`load_keys`]).
    const REFRESH_MARKER_URL: &str = "https://www.googleapis.com/oauth2/v3/certs?limakhos-refresh-marker=1";
    /// Minimum time between forced refetches (unknown `kid` must not let anybody make this Worker
    /// hammer Google by sending tokens with random key ids).
    const REFRESH_MARKER_TTL_SECS: u32 = 60;

    /// Google's signing keys: `GOOGLE_JWKS_OVERRIDE` if set, else the Cache API, else a fetch
    /// (stored in the Cache API with Google's own `max-age`, clamped).
    ///
    /// `bypass_cache` (used once when a token names a `kid` the cached keys lack, i.e. Google
    /// rotated keys earlier than the cache expiry) skips the cached copy and refetches, but at
    /// most once per [`REFRESH_MARKER_TTL_SECS`] per colo.
    async fn load_keys(env: &Env, bypass_cache: bool) -> std::result::Result<Vec<Jwk>, VerifyError> {
        if let Some(raw) = env_string(env, "GOOGLE_JWKS_OVERRIDE") {
            return parse_jwks(&raw).map_err(|e| internal(format!("GOOGLE_JWKS_OVERRIDE: {e}")));
        }
        let cache = Cache::default();
        let mut use_cache = true;
        if bypass_cache {
            let recently = matches!(cache.get(REFRESH_MARKER_URL, false).await, Ok(Some(_)));
            if !recently {
                use_cache = false;
                let headers = Headers::new();
                let _ = headers.set("Cache-Control", &format!("public, max-age={REFRESH_MARKER_TTL_SECS}"));
                if let Ok(marker) = Response::ok("1") {
                    let _ = cache.put(REFRESH_MARKER_URL, marker.with_headers(headers)).await;
                }
            }
        }
        if use_cache {
            if let Ok(Some(mut hit)) = cache.get(GOOGLE_JWKS_URL, false).await {
                if let Ok(body) = hit.text().await {
                    if let Ok(keys) = parse_jwks(&body) {
                        return Ok(keys);
                    }
                }
            }
        }
        let mut resp = Fetch::Url(
            GOOGLE_JWKS_URL
                .parse()
                .map_err(|_| internal("bad JWKS url"))?,
        )
        .send()
        .await
        .map_err(|e| internal(format!("JWKS fetch failed: {e}")))?;
        if resp.status_code() != 200 {
            return Err(internal(format!("JWKS fetch returned {}", resp.status_code())));
        }
        let ttl = jwks_ttl_secs(resp.headers().get("Cache-Control").ok().flatten().as_deref());
        let body = resp
            .text()
            .await
            .map_err(|e| internal(format!("JWKS read failed: {e}")))?;
        let keys = parse_jwks(&body).map_err(internal)?;

        // Best effort: a cache failure must never fail a sign-in.
        let headers = Headers::new();
        let _ = headers.set("Cache-Control", &format!("public, max-age={ttl}"));
        let _ = headers.set("Content-Type", "application/json");
        if let Ok(to_store) = Response::ok(body) {
            let _ = cache.put(GOOGLE_JWKS_URL, to_store.with_headers(headers)).await;
        }
        Ok(keys)
    }

    /// Verify `credential` (RS256 JWT): signature against JWKS, then [`check_claims`].
    pub async fn verify_google_id_token(
        env: &Env,
        credential: &str,
    ) -> std::result::Result<GoogleIdentity, VerifyError> {
        let jwt = parse_jwt(credential).map_err(VerifyError::Invalid)?;
        let client_id = env_string(env, "GOOGLE_CLIENT_ID")
            .ok_or_else(|| internal("GOOGLE_CLIENT_ID is not configured"))?;
        let test_mode = env_string(env, "GOOGLE_JWKS_OVERRIDE").is_some();

        let mut keys = load_keys(env, false).await?;
        let kid = jwt.header.kid.as_deref().unwrap_or_default();
        if find_rsa_key(&keys, kid).is_none() && !test_mode {
            // Unknown key id with a cached JWKS: Google may have rotated its keys. Refetch once
            // (bypassing the cache) before rejecting the token.
            keys = load_keys(env, true).await?;
        }
        let (n, e) = find_rsa_key(&keys, kid)
            .ok_or_else(|| VerifyError::Invalid("Unknown token signing key".into()))?;
        let ok = verify_rs256(n, e, jwt.signing_input.as_bytes(), &jwt.signature)
            .await
            .map_err(|e| VerifyError::Invalid(format!("Signature check failed: {e}")))?;
        if !ok {
            return Err(VerifyError::Invalid("Invalid token signature".into()));
        }

        let now_secs = (worker::Date::now().as_millis() / 1000) as i64;
        check_claims(&jwt.claims, now_secs, &client_id, test_mode).map_err(VerifyError::Invalid)?;

        let name = jwt
            .claims
            .given_name
            .filter(|s| !s.trim().is_empty())
            .or(jwt.claims.name);
        Ok(GoogleIdentity {
            sub: jwt.claims.sub,
            name,
        })
    }

    /// RS256 (RSASSA-PKCS1-v1_5 + SHA-256) signature check with the runtime's native WebCrypto.
    ///
    /// `n` / `e` are the base64url strings straight from the JWKS key (WebCrypto accepts them
    /// as-is in a JWK); `data` is `"<header>.<payload>"` as ASCII bytes; `signature` is the
    /// base64url-DECODED third JWT segment. Runs natively in the runtime: negligible CPU, no
    /// pure-Rust bignum crate (which would bloat the bundle and burn the 10 ms CPU budget).
    ///
    /// SPIKE: verified end-to-end against a Node-signed token during Phase A.
    pub async fn verify_rs256(n: &str, e: &str, data: &[u8], signature: &[u8]) -> Result<bool> {
        let set = |o: &Object, k: &str, v: JsValue| {
            Reflect::set(o, &JsValue::from_str(k), &v).map(|_| ())
        };
        let js_err = |v: JsValue| Error::RustError(format!("webcrypto: {v:?}"));

        let jwk = Object::new();
        set(&jwk, "kty", "RSA".into()).map_err(js_err)?;
        set(&jwk, "alg", "RS256".into()).map_err(js_err)?;
        set(&jwk, "n", n.into()).map_err(js_err)?;
        set(&jwk, "e", e.into()).map_err(js_err)?;
        set(&jwk, "ext", true.into()).map_err(js_err)?;

        let algo = Object::new();
        set(&algo, "name", "RSASSA-PKCS1-v1_5".into()).map_err(js_err)?;
        set(&algo, "hash", "SHA-256".into()).map_err(js_err)?;

        let global: web_sys::WorkerGlobalScope = js_sys::global().unchecked_into();
        let subtle = global.crypto().map_err(js_err)?.subtle();
        let usages = js_sys::Array::of1(&"verify".into());
        let key = JsFuture::from(
            subtle
                .import_key_with_object("jwk", &jwk, &algo, false, &usages)
                .map_err(js_err)?,
        )
        .await
        .map_err(js_err)?
        .unchecked_into::<web_sys::CryptoKey>();

        let sig = Uint8Array::from(signature);
        let payload = Uint8Array::from(data);
        let ok = JsFuture::from(
            subtle
                .verify_with_object_and_buffer_source_and_buffer_source(&algo, &key, &sig, &payload)
                .map_err(js_err)?,
        )
        .await
        .map_err(js_err)?;
        Ok(ok.as_bool().unwrap_or(false))
    }
}

#[cfg(target_arch = "wasm32")]
pub use glue::{verify_google_id_token, verify_rs256};

#[cfg(test)]
mod tests {
    use super::*;

    fn claims() -> GoogleClaims {
        GoogleClaims {
            iss: "https://accounts.google.com".into(),
            aud: "cid".into(),
            sub: "123".into(),
            exp: 1_000,
            name: None,
            given_name: None,
        }
    }

    #[test]
    fn accepts_valid_claims_and_skew() {
        assert!(check_claims(&claims(), 1_000, "cid", false).is_ok());
        assert!(check_claims(&claims(), 1_059, "cid", false).is_ok());
        assert!(check_claims(&claims(), 1_061, "cid", false).is_err());
    }

    #[test]
    fn rejects_bad_issuer_audience_sub() {
        let mut c = claims();
        c.iss = "evil.com".into();
        assert!(check_claims(&c, 0, "cid", false).is_err());
        c.iss = TEST_ISSUER.into();
        assert!(check_claims(&c, 0, "cid", false).is_err());
        assert!(check_claims(&c, 0, "cid", true).is_ok());
        assert!(check_claims(&claims(), 0, "other", false).is_err());
        assert!(check_claims(&claims(), 0, "", false).is_err());
        let mut c = claims();
        c.sub.clear();
        assert!(check_claims(&c, 0, "cid", false).is_err());
    }

    /// Standard base64url (no padding) encoder used only to build test fixtures.
    fn b64(data: &[u8]) -> String {
        const A: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
        let mut out = String::new();
        for chunk in data.chunks(3) {
            let n = chunk.iter().enumerate().fold(0u32, |a, (i, b)| a | (*b as u32) << (16 - 8 * i));
            for i in 0..=chunk.len() {
                out.push(A[((n >> (18 - 6 * i)) & 63) as usize] as char);
            }
        }
        out
    }

    fn token(header: &str, payload: &str, sig: &[u8]) -> String {
        format!("{}.{}.{}", b64(header.as_bytes()), b64(payload.as_bytes()), b64(sig))
    }

    #[test]
    fn base64url_round_trips_and_rejects_garbage() {
        for len in 0..40usize {
            let data: Vec<u8> = (0..len).map(|i| (i * 37 + 11) as u8).collect();
            assert_eq!(base64url_decode(&b64(&data)).unwrap(), data, "len {len}");
        }
        assert_eq!(base64url_decode("-_-_").unwrap(), vec![0xfb, 0xff, 0xbf]);
        assert_eq!(base64url_decode("aGk=").unwrap(), b"hi");
        assert!(base64url_decode("a+b/").is_err());
        assert!(base64url_decode("a b").is_err());
        assert!(base64url_decode("abcde").is_err());
    }

    #[test]
    fn parses_a_well_formed_jwt() {
        let t = token(
            r#"{"alg":"RS256","kid":"k1","typ":"JWT"}"#,
            r#"{"iss":"https://accounts.google.com","aud":"cid","sub":"42","exp":99,"name":"Somchai J","given_name":"Somchai","email":"x@y.z"}"#,
            &[1, 2, 3, 4],
        );
        let p = parse_jwt(&t).unwrap();
        assert_eq!(p.header.kid.as_deref(), Some("k1"));
        assert_eq!(p.claims.sub, "42");
        assert_eq!(p.claims.given_name.as_deref(), Some("Somchai"));
        assert_eq!(p.signature, vec![1, 2, 3, 4]);
        assert_eq!(p.signing_input, t.rsplit_once('.').unwrap().0);
    }

    #[test]
    fn rejects_malformed_or_unsupported_jwts() {
        let payload = r#"{"iss":"i","aud":"a","sub":"s","exp":1}"#;
        assert!(parse_jwt("").is_err());
        assert!(parse_jwt("a.b").is_err());
        assert!(parse_jwt("a.b.c.d").is_err());
        assert!(parse_jwt("..").is_err());
        assert!(parse_jwt(&token(r#"{"alg":"none","kid":"k"}"#, payload, &[1])).is_err());
        assert!(parse_jwt(&token(r#"{"alg":"HS256","kid":"k"}"#, payload, &[1])).is_err());
        assert!(parse_jwt(&token(r#"{"alg":"RS256"}"#, payload, &[1])).is_err());
        assert!(parse_jwt(&token(r#"{"alg":"RS256","kid":"k"}"#, r#"{"iss":"x"}"#, &[1])).is_err());
        assert!(parse_jwt(&token("not json", payload, &[1])).is_err());
        assert!(parse_jwt(&"a".repeat(MAX_JWT_LEN + 1)).is_err());
        assert!(parse_jwt(&token(r#"{"alg":"RS256","kid":"k"}"#, payload, &[1])).is_ok());
    }

    #[test]
    fn jwks_parsing_and_key_lookup() {
        let jwks = r#"{"keys":[
            {"kid":"a","kty":"RSA","alg":"RS256","use":"sig","n":"nn","e":"AQAB"},
            {"kid":"b","kty":"EC","alg":"ES256","crv":"P-256","x":"x","y":"y"},
            {"kid":"c","kty":"RSA","n":"n3","e":"AQAB"},
            {"kid":"d","kty":"RSA","alg":"RS512","n":"n4","e":"AQAB"}]}"#;
        let keys = parse_jwks(jwks).unwrap();
        assert_eq!(find_rsa_key(&keys, "a"), Some(("nn", "AQAB")));
        assert_eq!(find_rsa_key(&keys, "b"), None);
        assert_eq!(find_rsa_key(&keys, "c"), Some(("n3", "AQAB")));
        assert_eq!(find_rsa_key(&keys, "d"), None);
        assert_eq!(find_rsa_key(&keys, "zzz"), None);
        assert!(parse_jwks("{}").is_err());
        assert!(parse_jwks("nope").is_err());
    }

    #[test]
    fn jwks_ttl_follows_max_age_within_bounds() {
        assert_eq!(jwks_ttl_secs(Some("public, max-age=19829, must-revalidate, no-transform")), 19_829);
        assert_eq!(jwks_ttl_secs(Some("max-age=0")), JWKS_MIN_TTL_SECS);
        assert_eq!(jwks_ttl_secs(Some("MAX-AGE=999999999")), JWKS_MAX_TTL_SECS);
        assert_eq!(jwks_ttl_secs(Some("no-store")), JWKS_DEFAULT_TTL_SECS);
        assert_eq!(jwks_ttl_secs(None), JWKS_DEFAULT_TTL_SECS);
    }

    #[test]
    fn username_candidates_are_valid_and_pick_first_free() {
        let c = username_candidates(Some("Somchai Jaidee"), &[12_345, 99, 7]);
        assert_eq!(c, vec!["SomchaiJaidee", "SomchaiJaidee2345", "SomchaiJaidee0099", "SomchaiJaidee0007"]);
        assert!(c.iter().all(|u| validate_username(u).is_ok()));
        // Long names are truncated so base + 4 digits stays within 24 chars.
        let long = username_candidates(Some(&"x".repeat(60)), &[1]);
        assert!(long.iter().all(|u| validate_username(u).is_ok()));
        // Thai / empty / too-short names fall back to "player" + digits.
        assert_eq!(username_candidates(Some("สมชาย"), &[7]), vec!["player0007"]);
        assert_eq!(username_candidates(None, &[8]), vec!["player0008"]);
        assert_eq!(username_candidates(Some("ab"), &[9]), vec!["player0009"]);

        let taken = vec!["somchaijaidee".to_string(), "somchaijaidee2345".to_string()];
        assert_eq!(pick_free_username(&c, &taken).as_deref(), Some("SomchaiJaidee0099"));
        assert_eq!(pick_free_username(&c, &[]).as_deref(), Some("SomchaiJaidee"));
        let all: Vec<String> = c.iter().map(|u| u.to_ascii_lowercase()).collect();
        assert_eq!(pick_free_username(&c, &all).as_deref(), Some("SomchaiJaidee0007"));
        assert_eq!(pick_free_username(&[], &[]), None);
    }
}
