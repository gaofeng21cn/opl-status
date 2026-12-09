import type { Env } from "../src/types.ts";

export function makeEnv(db: D1Database, overrides: Partial<Env> = {}): Env {
  return {
    DB: db,
    APP_ORIGIN: "https://status.example.com",
    OIDC_ISSUER: "https://auth.example.com",
    OIDC_CLIENT_ID: "status-web",
    GCP_PROJECT_ID: "example-status-project",
    GCP_BILLING_ACCOUNT_ID: "000000-000000-000000",
    GCP_BACKUP_BUCKET: "example-status-backups",
    GCP_COMPUTE_ZONE: "us-west1-b",
    GITHUB_RUNNER_REPOS: "",
    TENCENT_MONTHLY_BUDGET_CNY: "1000",
    SESSION_SECRET: "test-session-secret-0123456789abcdef",
    INGEST_TOKEN: "test-ingest-token-0123456789abcdef",
    ...overrides,
  };
}
