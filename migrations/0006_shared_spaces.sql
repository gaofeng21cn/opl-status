CREATE TABLE IF NOT EXISTS shared_spaces (
  slug TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  visibility_mode TEXT NOT NULL DEFAULT 'members_only',
  viewer_domains TEXT NOT NULL DEFAULT '',
  hide_ip_for_viewers INTEGER NOT NULL DEFAULT 1,
  created_by_sub TEXT NOT NULL,
  created_by_email TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS shared_space_members (
  space_slug TEXT NOT NULL,
  member_email TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'viewer',
  added_by_email TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (space_slug, member_email)
);
CREATE INDEX IF NOT EXISTS idx_shared_space_members_email ON shared_space_members (member_email);
