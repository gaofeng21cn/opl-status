ALTER TABLE sessions ADD COLUMN notification_email TEXT;
ALTER TABLE sessions ADD COLUMN notification_email_verified INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sessions ADD COLUMN oidc_access_token TEXT;
