CREATE TABLE IF NOT EXISTS tenant_spaces (
  tenant_sub TEXT PRIMARY KEY,
  tenant_email TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  stale_threshold_minutes INTEGER NOT NULL DEFAULT 15,
  autocast_stale_minutes INTEGER NOT NULL DEFAULT 20,
  alerts_enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tenant_ingest_tokens (
  token_id TEXT PRIMARY KEY,
  token_sha256 TEXT NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL,
  tenant_sub TEXT NOT NULL,
  tenant_email TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT 'default',
  scopes TEXT NOT NULL DEFAULT 'home_infra,autocast',
  created_at TEXT NOT NULL,
  last_used_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_tenant_ingest_tokens_sub ON tenant_ingest_tokens (tenant_sub);

CREATE TABLE IF NOT EXISTS tenant_vault_entries (
  tenant_sub TEXT NOT NULL,
  entry_key TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY (tenant_sub, entry_key)
);
CREATE INDEX IF NOT EXISTS idx_tenant_vault_expires_at ON tenant_vault_entries (expires_at);
