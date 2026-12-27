-- Drop legacy Projects index on session_records (Projects retired in 023-retire-features.sql).
-- Frees ~100-140 MB in D1 and cuts session_records write amplification by 25%.
-- Leaderboard session scans fall back to idx_session_user_time_duration(user_id, started_at, duration_seconds).

DROP INDEX IF EXISTS idx_session_user_source_project;
