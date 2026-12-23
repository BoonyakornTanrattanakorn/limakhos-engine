-- Index matching the leaderboard query (src/db.rs `leaderboard`):
--   SELECT .. FROM users ORDER BY rating DESC, games_played DESC, id ASC LIMIT n
-- so /api/lobby reads only the top rows instead of scanning and sorting every user.
-- It also serves the plain `ORDER BY rating DESC` prefix, so the single-column index from 0001
-- is redundant.
CREATE INDEX IF NOT EXISTS idx_users_leaderboard ON users(rating DESC, games_played DESC, id ASC);
DROP INDEX IF EXISTS idx_users_rating;
