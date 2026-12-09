CREATE TABLE IF NOT EXISTS service_checks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  service_id TEXT NOT NULL,
  checked_at TEXT NOT NULL,
  ok INTEGER NOT NULL,
  state TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  latency_ms INTEGER NOT NULL,
  detail_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_service_checks_service_time
  ON service_checks (service_id, checked_at DESC);

CREATE TABLE IF NOT EXISTS daily_rollups (
  day_utc TEXT NOT NULL,
  service_id TEXT NOT NULL,
  total_checks INTEGER NOT NULL DEFAULT 0,
  ok_checks INTEGER NOT NULL DEFAULT 0,
  degraded_checks INTEGER NOT NULL DEFAULT 0,
  fail_checks INTEGER NOT NULL DEFAULT 0,
  latency_sum_ms INTEGER NOT NULL DEFAULT 0,
  latency_max_ms INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (day_utc, service_id)
);

CREATE TABLE IF NOT EXISTS incidents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  service_id TEXT NOT NULL,
  visibility TEXT NOT NULL,
  severity TEXT NOT NULL,
  status TEXT NOT NULL,
  started_at TEXT NOT NULL,
  resolved_at TEXT,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  fail_streak INTEGER NOT NULL DEFAULT 2
);
CREATE INDEX IF NOT EXISTS idx_incidents_status_time
  ON incidents (status, started_at DESC);

CREATE TABLE IF NOT EXISTS host_snapshots (
  host_id TEXT PRIMARY KEY,
  region TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  payload_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS billing_snapshots (
  provider TEXT PRIMARY KEY,
  updated_at TEXT NOT NULL,
  source_mode TEXT NOT NULL,
  payload_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  session_hash TEXT PRIMARY KEY,
  sub TEXT NOT NULL,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS kv_cache (
  cache_key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
