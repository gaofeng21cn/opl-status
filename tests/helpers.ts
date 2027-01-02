import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Env } from "../src/types.ts";

const TEST_MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".py": "text/x-python; charset=utf-8",
  ".sh": "text/x-shellscript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".webp": "image/webp",
  ".png": "image/png",
  ".glb": "model/gltf-binary",
};

function createTestAssetsBinding(): Fetcher {
  const publicDir = path.resolve(process.cwd(), "dist", "public-assets");
  return {
    async fetch(input: RequestInfo | URL, init?: RequestInit) {
      const req = input instanceof Request ? input : new Request(String(input), init);
      const u = new URL(req.url);
      const rel = decodeURIComponent(u.pathname).replace(/^\/+/, "");
      const fp = path.resolve(publicDir, rel);
      if (!rel || !fp.startsWith(`${publicDir}${path.sep}`) || !fs.existsSync(fp) || !fs.statSync(fp).isFile()) {
        return new Response("Not Found", { status: 404 });
      }
      const bytes = fs.readFileSync(fp);
      const etag = `"opl-${createHash("sha256").update(bytes).digest("hex").slice(0, 12)}"`;
      const ext = path.extname(fp).toLowerCase();
      const headers = new Headers({
        "Content-Type": TEST_MIME_TYPES[ext] ?? "application/octet-stream",
        ETag: etag,
      });
      const inm = req.headers.get("If-None-Match");
      if (inm && inm.split(",").some((t) => t.trim() === etag || t.trim() === `W/${etag}`)) {
        return new Response(null, { status: 304, headers });
      }
      return new Response(req.method === "HEAD" ? null : bytes, { status: 200, headers });
    },
  } as Fetcher;
}

export function makeEnv(db: D1Database, overrides: Partial<Env> = {}): Env {
  return {
    DB: db,
    ASSETS: createTestAssetsBinding(),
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
