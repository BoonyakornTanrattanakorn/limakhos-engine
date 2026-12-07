//! Google ID-token verification.
//!
//! OWNERSHIP: auth agent. Spec: `docs/cloudflare-migration.md` ("Google sign-in").
//!
//! * Pure part (compiled natively, unit-tested): JWT splitting, claim checks, JWKS parsing.
//! * wasm32 part: JWKS fetch + Cache API, WebCrypto RS256 verify (`crypto.subtle`, see README
//!   "workers-rs API notes" -> "RS256").
//!
//! Test hook: env var `GOOGLE_JWKS_OVERRIDE` (JWKS JSON) replaces the fetch and makes issuer
//! `limakhos-test` acceptable.

use serde::Deserialize;

pub const GOOGLE_JWKS_URL: &str = "https://www.googleapis.com/oauth2/v3/certs";
pub const TEST_ISSUER: &str = "limakhos-test";
pub const CLOCK_SKEW_SECS: i64 = 60;

/// Claims we care about from a Google ID token payload.
#[derive(Clone, Debug, Deserialize)]
pub struct GoogleClaims {
    pub iss: String,
    pub aud: String,
    pub sub: String,
    pub exp: i64,
    /// Display name, used only to suggest a username; never stored.
    pub name: Option<String>,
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

/// The identity extracted from a verified token.
#[derive(Clone, Debug)]
pub struct GoogleIdentity {
    pub sub: String,
    pub name: Option<String>,
}

#[cfg(target_arch = "wasm32")]
mod glue {
    use super::GoogleIdentity;
    use worker::js_sys::{self, Object, Reflect, Uint8Array};
    use worker::wasm_bindgen::{JsCast, JsValue};
    use worker::wasm_bindgen_futures::JsFuture;
    use worker::{Env, Error, Result};

    /// Verify `credential` (RS256 JWT): signature against JWKS, then [`super::check_claims`].
    pub async fn verify_google_id_token(_env: &Env, _credential: &str) -> Result<GoogleIdentity> {
        todo!("auth agent")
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
}
