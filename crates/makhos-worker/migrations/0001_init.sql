-- Limakhos D1 schema. Same as makhos-server/src/db.rs except users: no password_hash,
-- google_sub TEXT NOT NULL UNIQUE (only the Google `sub` is stored; no email / real name).
-- Timestamps are unix seconds.

CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    google_sub TEXT NOT NULL UNIQUE,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    rating REAL NOT NULL DEFAULT 1500.0,
    rd REAL NOT NULL DEFAULT 350.0,
    volatility REAL NOT NULL DEFAULT 0.06,
    games_played INTEGER NOT NULL DEFAULT 0,
    wins INTEGER NOT NULL DEFAULT 0,
    losses INTEGER NOT NULL DEFAULT 0,
    draws INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS games (
    id TEXT PRIMARY KEY,
    light_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    dark_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    light_name TEXT NOT NULL,
    dark_name TEXT NOT NULL,
    time_control TEXT NOT NULL,
    rated INTEGER NOT NULL DEFAULT 0,
    result TEXT NOT NULL,
    reason TEXT NOT NULL,
    moves_count INTEGER NOT NULL,
    pdn TEXT NOT NULL,
    light_rating_before REAL,
    light_rating_after REAL,
    dark_rating_before REAL,
    dark_rating_after REAL,
    created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_users_rating ON users(rating DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_games_created ON games(created_at DESC);
