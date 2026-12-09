CREATE TABLE IF NOT EXISTS alert_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  updated_at TEXT NOT NULL,
  updated_by TEXT,
  config_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS alert_deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  event_type TEXT NOT NULL,
  service_id TEXT,
  channel TEXT NOT NULL,
  target_summary TEXT NOT NULL,
  status TEXT NOT NULL,
  detail TEXT
);
CREATE INDEX IF NOT EXISTS idx_alert_deliveries_time
  ON alert_deliveries (id DESC);
