-- Eliminate per-row device_records writes on unchanged/existing devices,
-- remove redundant indexes, and cover session_records leaderboard scans.

DROP TRIGGER IF EXISTS register_usage_device;
DROP TRIGGER IF EXISTS register_usage_device_update;
DROP TRIGGER IF EXISTS register_evidence_device_before_insert;
DROP TRIGGER IF EXISTS register_accounting_device_before_insert;

CREATE TRIGGER IF NOT EXISTS register_usage_device_before_insert
BEFORE INSERT ON usage_records
FOR EACH ROW
WHEN NOT EXISTS (
  SELECT 1 FROM device_records
  WHERE user_id = NEW.user_id AND device_id = NEW.device_id
) AND NOT EXISTS (
  SELECT 1 FROM device_revocations
  WHERE user_id = NEW.user_id AND device_id = NEW.device_id
)
BEGIN
  INSERT OR IGNORE INTO device_records (user_id, device_id)
  VALUES (NEW.user_id, NEW.device_id);
END;

CREATE TRIGGER IF NOT EXISTS register_evidence_device_before_insert
BEFORE INSERT ON usage_evidence
FOR EACH ROW
WHEN NEW.total_tokens > 0 AND NOT EXISTS (
  SELECT 1 FROM device_records
  WHERE user_id = NEW.user_id AND device_id = NEW.device_id
) AND NOT EXISTS (
  SELECT 1 FROM device_revocations
  WHERE user_id = NEW.user_id AND device_id = NEW.device_id
)
BEGIN
  INSERT OR IGNORE INTO device_records (user_id, device_id)
  VALUES (NEW.user_id, NEW.device_id);
END;

CREATE TRIGGER IF NOT EXISTS register_accounting_device_before_insert
BEFORE INSERT ON usage_details
FOR EACH ROW
WHEN NOT EXISTS (
  SELECT 1 FROM device_records
  WHERE user_id = NEW.user_id AND device_id = NEW.device_id
) AND (NEW.event_id = '' OR EXISTS (
  SELECT 1 FROM usage_evidence
  WHERE user_id = NEW.user_id AND device_id = NEW.device_id AND event_id = NEW.event_id AND total_tokens > 0
)) AND NOT EXISTS (
  SELECT 1 FROM device_revocations
  WHERE user_id = NEW.user_id AND device_id = NEW.device_id
)
BEGIN
  INSERT OR IGNORE INTO device_records (user_id, device_id)
  VALUES (NEW.user_id, NEW.device_id);
END;

CREATE INDEX IF NOT EXISTS idx_session_user_time_duration
  ON session_records(user_id, started_at, duration_seconds);
DROP INDEX IF EXISTS idx_session_user_time;

DROP INDEX IF EXISTS idx_usage_device;
DROP INDEX IF EXISTS idx_invite_code;
DROP INDEX IF EXISTS idx_org_slug;
DROP INDEX IF EXISTS idx_org_members_org;
DROP INDEX IF EXISTS idx_snapshot_season;
DROP INDEX IF EXISTS idx_season_teams_season;
DROP INDEX IF EXISTS idx_stm_season;
DROP INDEX IF EXISTS idx_member_snapshot_season;
