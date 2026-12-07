//! Pure input validation and token helpers shared by `auth.rs` / `api.rs`.
//!
//! OWNERSHIP: Phase A (scaffold). `validate_username` is copied from
//! `makhos-server/src/auth.rs`; the token helpers are implemented here so every module agrees on
//! the format (32 random bytes, lower-case hex, 64 chars).

/// Validate a username (3..=24 ASCII alphanumeric, `_`, `-`). Returns the trimmed name.
pub fn validate_username(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.len() < 3 || trimmed.len() > 24 {
        return Err("Username must be between 3 and 24 characters".to_string());
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err("Username may only contain letters, digits, '_' and '-'".to_string());
    }
    Ok(trimmed.to_string())
}

/// Session lifetime: 30 days.
pub const SESSION_TTL_SECS: i64 = 30 * 24 * 60 * 60;

/// Encode bytes as lower-case hex.
pub fn hex_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

/// Build a session token from 32 bytes of entropy (the caller supplies them; see
/// [`generate_session_token`]). Pure so it can be unit tested.
pub fn session_token_from_bytes(bytes: &[u8; 32]) -> String {
    hex_encode(bytes)
}

/// Generate a cryptographically random 256-bit hex session token.
///
/// On wasm32 this uses `crypto.getRandomValues` (through `getrandom`'s `js` backend); natively it
/// uses the OS RNG. Both are exposed by the `getrandom` crate.
pub fn generate_session_token() -> String {
    let mut bytes = [0u8; 32];
    getrandom::getrandom(&mut bytes).expect("secure random source unavailable");
    session_token_from_bytes(&bytes)
}

/// Sanitise a Google display name into a username suggestion that passes [`validate_username`]
/// (falls back to `player` + digits when nothing usable remains). `entropy` makes it unique-ish.
pub fn suggest_username(display_name: Option<&str>, entropy: u32) -> String {
    let mut base: String = display_name
        .unwrap_or("")
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .take(16)
        .collect();
    if base.len() < 3 {
        base = "player".to_string();
    }
    format!("{base}{:04}", entropy % 10_000)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn username_validation_matches_makhos_server() {
        assert_eq!(validate_username("  Somchai_8 ").unwrap(), "Somchai_8");
        assert!(validate_username("ab").is_err());
        assert!(validate_username(&"a".repeat(25)).is_err());
        assert!(validate_username("bad user!").is_err());
        assert!(validate_username("ok-name_1").is_ok());
    }

    #[test]
    fn session_tokens_are_unique_hex_strings() {
        let t1 = generate_session_token();
        let t2 = generate_session_token();
        assert_eq!(t1.len(), 64);
        assert_ne!(t1, t2);
        assert!(t1.chars().all(|c| c.is_ascii_hexdigit()));
        assert_eq!(session_token_from_bytes(&[0xab; 32]), "ab".repeat(32));
    }

    #[test]
    fn suggested_usernames_are_valid() {
        assert!(validate_username(&suggest_username(Some("Somchai Jaidee"), 42)).is_ok());
        assert!(validate_username(&suggest_username(Some("สมชาย"), 7)).is_ok());
        assert!(validate_username(&suggest_username(None, 123_456)).is_ok());
    }
}
