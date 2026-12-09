CREATE TABLE IF NOT EXISTS service_latest (
  service_id TEXT PRIMARY KEY,
  checked_at TEXT NOT NULL,
  ok INTEGER NOT NULL,
  state TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  latency_ms INTEGER NOT NULL,
  detail_json TEXT,
  prev_ok INTEGER
);

DROP INDEX IF EXISTS idx_service_checks_service_time;
CREATE INDEX IF NOT EXISTS idx_service_checks_checked_at ON service_checks (checked_at);
CREATE INDEX IF NOT EXISTS idx_incidents_service_status_id ON incidents (service_id, status, id DESC);
CREATE INDEX IF NOT EXISTS idx_incidents_started_at ON incidents (started_at DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions (expires_at);
CREATE INDEX IF NOT EXISTS idx_kv_cache_expires_at ON kv_cache (expires_at);

INSERT OR IGNORE INTO service_latest (
  service_id, checked_at, ok, state, status_code, latency_ms, detail_json, prev_ok
)
SELECT service_id, checked_at, ok, state, status_code, latency_ms, detail_json, prev_ok
FROM (
  SELECT
    service_id,
    checked_at,
    ok,
    state,
    status_code,
    latency_ms,
    detail_json,
    LEAD(ok) OVER (PARTITION BY service_id ORDER BY id DESC) AS prev_ok,
    ROW_NUMBER() OVER (PARTITION BY service_id ORDER BY id DESC) AS rn
  FROM service_checks
)
WHERE rn = 1;
