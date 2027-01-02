import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import zlib from "node:zlib";
import deployConfig from "../../config/deploy.config.json" with { type: "json" };
import { handleHttpRequest, handleScheduledRun } from "../api.ts";
import { timingSafeEqualStrings } from "../auth/oidc.ts";
import { CAPABILITIES_CONFIG, INSTANCE_CONFIG } from "../catalog.ts";
import { factory3dSecurityHeaders, securityHeaders } from "../routes/http.ts";
import { createHash } from "node:crypto";
import type { Env } from "../types.ts";
import { GcsGenerationConflictError, GcsSqliteStore } from "./gcs-store.ts";

const STATIC_MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".py": "text/x-python; charset=utf-8",
  ".sh": "text/x-shellscript; charset=utf-8",
  ".glb": "model/gltf-binary",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
};

const nodePublicAssetCache = new Map<string, { bytes: Buffer; etag: string }>();

export function tryServeFactory3dNodeAsset(
  reqUrl: URL,
  method: string,
  publicAssetsRoot = path.resolve(process.cwd(), "dist", "public-assets"),
  ifNoneMatch?: string | null,
): Response | null {
  if (method !== "GET" && method !== "HEAD") return null;
  const pathname = reqUrl.pathname;
  if (pathname === "/autocast/3d" || pathname === "/autocast/pixel") {
    return new Response(null, { status: 302, headers: { Location: `${pathname}/${reqUrl.search}` } });
  }
  if (pathname.startsWith("/api/") || pathname.startsWith("/auth/") || pathname.startsWith("/internal/")) {
    return null;
  }
  let decodedRel: string;
  try { decodedRel = decodeURIComponent(pathname); } catch { return new Response("Bad Request", { status: 400 }); }
  if (decodedRel.includes("..") || decodedRel.includes("\\") || decodedRel.includes("\0") || decodedRel === "/_headers") {
    return new Response("Forbidden", { status: 403 });
  }
  const isFactory = pathname.startsWith("/autocast/3d/") || pathname.startsWith("/autocast/pixel/") || pathname.startsWith("/autocast/views/");
  const isSpaRoute = decodedRel === "/" || decodedRel === "/index.html" || ["/fleet", "/home-infra", "/autocast", "/alerts", "/spaces/new"].includes(decodedRel) || /^\/spaces\/[a-zA-Z0-9_-]+\/?$/.test(decodedRel);
  const relFile = isSpaRoute ? "index.html" : decodedRel.endsWith("/") ? `${decodedRel.slice(1)}index.html` : decodedRel.slice(1);
  const resolvedRoot = path.resolve(publicAssetsRoot);
  const targetPath = path.resolve(resolvedRoot, relFile);
  if (!targetPath.startsWith(`${resolvedRoot}${path.sep}`)) return new Response("Forbidden", { status: 403 });
  if (!fs.existsSync(targetPath) || !fs.statSync(targetPath).isFile()) return null;

  let cached = nodePublicAssetCache.get(targetPath);
  if (!cached) {
    const bytes = fs.readFileSync(targetPath);
    const etag = `"opl-${createHash("sha256").update(bytes).digest("hex").slice(0, 12)}"`;
    cached = { bytes, etag };
    if (nodePublicAssetCache.size < 128) nodePublicAssetCache.set(targetPath, cached);
  }
  const ext = path.extname(targetPath).toLowerCase();
  const contentType = STATIC_MIME_TYPES[ext] ?? "application/octet-stream";
  const isImmutable = pathname.includes("/assets/") || pathname.includes("/models/") || pathname.startsWith("/chunks/") || pathname.startsWith("/styles/") || reqUrl.searchParams.has("v");
  const cacheControl = isSpaRoute ? "no-cache, must-revalidate" : isImmutable ? "public, max-age=31536000, immutable" : pathname === "/manifest.webmanifest" ? "public, max-age=3600" : pathname.startsWith("/agents/") ? "public, max-age=300" : "no-cache, must-revalidate";
  const headers = isFactory ? factory3dSecurityHeaders(contentType, cacheControl) : securityHeaders(contentType, cacheControl);
  headers.set("ETag", cached.etag);
  if (ifNoneMatch && ifNoneMatch.split(",").some((t) => t.trim() === cached!.etag || t.trim() === `W/${cached!.etag}`)) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(method === "HEAD" ? null : new Uint8Array(cached.bytes), { status: 200, headers });
}

const DEFAULT_CONFIGURED_HOST = (() => {
  try {
    return new URL(deployConfig.appOrigin).host;
  } catch {
    return "localhost";
  }
})();

// Human/control-plane mutations flush synchronously to GCS before returning;
// periodic telemetry pushes (/api/ingest/*) coalesce within a short in-request micro-batch window
// before acknowledging HTTP 200 so Cloud Run CPU throttling never freezes dirty timers until SIGTERM (SM-R3).
const CRITICAL_FLUSH_PREFIXES = ["/api/admin/", "/api/tenant/", "/api/spaces"];
const CRITICAL_FLUSH_PATHS = new Set([
  "/auth/login",
  "/auth/callback",
  "/auth/token-login",
  "/auth/logout",
  "/api/ingest/opl-link-push",
  "/api/push-bind/complete",
]);

function isCriticalMutationPath(method: string, pathname: string): boolean {
  if (method === "GET" || method === "HEAD") {
    return pathname === "/auth/login" || pathname === "/auth/callback";
  }
  if (CRITICAL_FLUSH_PATHS.has(pathname)) return true;
  return CRITICAL_FLUSH_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(prefix));
}

function isCoalescedIngestPath(method: string, pathname: string): boolean {
  return method !== "GET" && method !== "HEAD" && pathname.startsWith("/api/ingest/") && !CRITICAL_FLUSH_PATHS.has(pathname);
}

function isCompressibleContentType(contentType: string): boolean {
  const ct = contentType.toLowerCase();
  return (
    ct.startsWith("text/") ||
    ct.includes("application/javascript") ||
    ct.includes("application/json") ||
    ct.includes("application/manifest+json") ||
    ct.includes("image/svg+xml")
  );
}

export function buildNodeEnv(db: D1Database, rawEnv: NodeJS.ProcessEnv = process.env): Env {
  return {
    DB: db,
    APP_ORIGIN: rawEnv.APP_ORIGIN?.trim() || deployConfig.appOrigin,
    OIDC_ISSUER: rawEnv.OIDC_ISSUER?.trim() || deployConfig.oidc.issuer,
    OIDC_CLIENT_ID: rawEnv.OIDC_CLIENT_ID?.trim() || deployConfig.oidc.clientId,
    ALLOWED_ADMIN_EMAILS: rawEnv.ALLOWED_ADMIN_EMAILS?.trim() || undefined,
    HOME_INFRA_OWNER_EMAIL: rawEnv.HOME_INFRA_OWNER_EMAIL?.trim() || INSTANCE_CONFIG.homeInfra.defaultOwnerEmail,
    HOME_INFRA_OWNER_SUB: rawEnv.HOME_INFRA_OWNER_SUB?.trim() || undefined,
    HOME_INFRA_INGEST_TOKEN: rawEnv.HOME_INFRA_INGEST_TOKEN?.trim() || undefined,
    AUTOCAST_INGEST_TOKEN: rawEnv.AUTOCAST_INGEST_TOKEN?.trim() || undefined,
    TENANT_VAULT_KEY: rawEnv.TENANT_VAULT_KEY?.trim() || undefined,
    ADMIN_ACCESS_TOKEN: rawEnv.ADMIN_ACCESS_TOKEN?.trim() || undefined,
    ADMIN_TOKEN_EMAIL: rawEnv.ADMIN_TOKEN_EMAIL?.trim() || undefined,
    GCP_PROJECT_ID: rawEnv.GCP_PROJECT_ID?.trim() || deployConfig.primary.projectId,
    GCP_BILLING_ACCOUNT_ID: rawEnv.GCP_BILLING_ACCOUNT_ID?.trim() || deployConfig.primary.billingAccountId,
    GCP_BACKUP_BUCKET: rawEnv.GCP_BACKUP_BUCKET?.trim() || deployConfig.primary.backupBucket,
    GCP_COMPUTE_ZONE: rawEnv.GCP_COMPUTE_ZONE?.trim() || deployConfig.primary.computeZone,
    GITHUB_RUNNER_REPOS:
      rawEnv.GITHUB_RUNNER_REPOS?.trim() || CAPABILITIES_CONFIG.collectors.githubRunners.defaultRepos.join(","),
    TENCENT_MONTHLY_BUDGET_CNY: rawEnv.TENCENT_MONTHLY_BUDGET_CNY?.trim() || "2500",
    SESSION_SECRET: rawEnv.SESSION_SECRET?.trim() || "",
    INGEST_TOKEN: rawEnv.INGEST_TOKEN?.trim() || "",
    OIDC_CLIENT_SECRET: rawEnv.OIDC_CLIENT_SECRET?.trim() || undefined,
    GCP_READONLY_SA_JSON: rawEnv.GCP_READONLY_SA_JSON?.trim() || undefined,
    TENCENTCLOUD_BILLING_SECRET_ID: rawEnv.TENCENTCLOUD_BILLING_SECRET_ID?.trim() || undefined,
    TENCENTCLOUD_BILLING_SECRET_KEY: rawEnv.TENCENTCLOUD_BILLING_SECRET_KEY?.trim() || undefined,
    GITHUB_RUNNERS_TOKEN: rawEnv.GITHUB_RUNNERS_TOKEN?.trim() || undefined,
    ALERT_EMAIL_FROM: rawEnv.ALERT_EMAIL_FROM?.trim() || INSTANCE_CONFIG.brand.defaultAlertFromAddress,
    ALERT_EMAIL_API_KEY: rawEnv.ALERT_EMAIL_API_KEY?.trim() || undefined,
    APNS_TEAM_ID: rawEnv.APNS_TEAM_ID?.trim() || undefined,
    APNS_KEY_ID: rawEnv.APNS_KEY_ID?.trim() || undefined,
    APNS_PRIVATE_KEY: rawEnv.APNS_PRIVATE_KEY?.trim() || undefined,
    APNS_BUNDLE_ID: rawEnv.APNS_BUNDLE_ID?.trim() || undefined,
    APNS_SANDBOX: rawEnv.APNS_SANDBOX?.trim() || undefined,
    RUNTIME_KIND: rawEnv.RUNTIME_KIND?.trim() || "gcp-cloud-run",
    ALLOWED_ORIGINS: rawEnv.ALLOWED_ORIGINS?.trim() || undefined,
    PRIMARY_PROXY_SECRET: rawEnv.PRIMARY_PROXY_SECRET?.trim() || undefined,
    PRIMARY_HANDLE_AUTH: rawEnv.PRIMARY_HANDLE_AUTH?.trim() || undefined,
    CRON_SECRET: rawEnv.CRON_SECRET?.trim() || undefined,
    GCP_USE_METADATA_AUTH: rawEnv.GCP_USE_METADATA_AUTH?.trim() || "true",
    STATE_GCS_BUCKET: rawEnv.STATE_GCS_BUCKET?.trim() || undefined,
    STATE_GCS_OBJECT: rawEnv.STATE_GCS_OBJECT?.trim() || undefined,
  };
}

function readNodeRequestBody(req: http.IncomingMessage): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer | string) => {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    });
    req.on("end", () => resolve(new Uint8Array(Buffer.concat(chunks))));
    req.on("error", reject);
  });
}

function nodeHeadersToWeb(raw: http.IncomingHttpHeaders): Headers {
  const headers = new Headers();
  for (const [k, v] of Object.entries(raw)) {
    if (v === undefined) continue;
    if (Array.isArray(v)) {
      for (const item of v) headers.append(k, item);
    } else {
      headers.set(k, v);
    }
  }
  return headers;
}

function firstHeaderToken(val: string | string[] | undefined): string {
  if (!val) return "";
  const raw = Array.isArray(val) ? (val[0] ?? "") : val;
  return raw.split(",")[0]?.trim() ?? "";
}

const staticGzipCache = new Map<string, Buffer>();

async function sendWebResponse(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  webResp: Response,
): Promise<void> {
  res.statusCode = webResp.status;
  const setCookies =
    typeof webResp.headers.getSetCookie === "function" ? webResp.headers.getSetCookie() : [];

  webResp.headers.forEach((value, key) => {
    if (key.toLowerCase() === "set-cookie") return;
    res.setHeader(key, value);
  });
  if (setCookies.length > 0) {
    res.setHeader("set-cookie", setCookies);
  }
  if (req.method?.toUpperCase() === "HEAD" || webResp.status === 304 || webResp.status === 204) {
    res.end();
    return;
  }

  const rawBuf = Buffer.from(await webResp.arrayBuffer());
  const acceptEnc = String(req.headers["accept-encoding"] ?? "");
  const contentType = String(webResp.headers.get("content-type") ?? "");
  const alreadyEncoded = webResp.headers.has("content-encoding");

  if (
    !alreadyEncoded &&
    rawBuf.byteLength >= 1024 &&
    /\bgzip\b/i.test(acceptEnc) &&
    isCompressibleContentType(contentType)
  ) {
    const etag = webResp.headers.get("etag");
    let gz: Buffer | undefined = etag ? staticGzipCache.get(etag) : undefined;
    if (!gz) {
      gz = zlib.gzipSync(rawBuf, { level: zlib.constants.Z_BEST_SPEED });
      if (etag && staticGzipCache.size < 16) {
        staticGzipCache.set(etag, gz);
      }
    }
    res.setHeader("Content-Encoding", "gzip");
    res.setHeader("Vary", "Accept-Encoding");
    res.setHeader("Content-Length", gz.byteLength);
    res.end(gz);
    return;
  }

  res.setHeader("Content-Length", rawBuf.byteLength);
  res.end(rawBuf);
}

function makeExecutionContext(): { ctx: ExecutionContext; flushTasks: () => Promise<void> } {
  const pending: Promise<unknown>[] = [];
  const ctx: ExecutionContext = {
    waitUntil(promise: Promise<unknown>) {
      pending.push(Promise.resolve(promise).catch(() => undefined));
    },
    passThroughOnException() {
      // no-op in Node runtime
    },
  } as ExecutionContext;
  return {
    ctx,
    async flushTasks() {
      if (pending.length === 0) return;
      const tasks = pending.splice(0, pending.length);
      await Promise.allSettled(tasks);
    },
  };
}

export function createNodeRequestHandler(
  env: Env,
  store: GcsSqliteStore,
): (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void> {
  const parsedCoalesceMs = Number(process.env.INGEST_FLUSH_COALESCE_MS);
  const ingestFlushCoalesceMs = Number.isFinite(parsedCoalesceMs)
    ? Math.max(20, Math.min(2000, Math.round(parsedCoalesceMs)))
    : 250;
  return async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    try {
      const proto = firstHeaderToken(req.headers["x-forwarded-proto"]) || "https";
      const host =
        firstHeaderToken(req.headers["x-forwarded-host"]) ||
        firstHeaderToken(req.headers.host) ||
        DEFAULT_CONFIGURED_HOST;
      const reqUrl = new URL(req.url || "/", `${proto}://${host}`);
      const method = (req.method || "GET").toUpperCase();
      const headers = nodeHeadersToWeb(req.headers);

      // SM-R1 / SM-R3: Once fenced by a newer GCS generation writer, never report healthy or
      // acknowledge mutating/cron requests into doomed local SQLite; return 503 so Cloudflare
      // Worker fails over cleanly while this container drains and recycles.
      if (store.isFenced()) {
        if ((method === "GET" || method === "HEAD") && reqUrl.pathname === "/api/health") {
          await sendWebResponse(
            req,
            res,
            new Response(
              JSON.stringify({
                ok: false,
                service: "opl-status",
                runtime: env.RUNTIME_KIND || "gcp-cloud-run",
                fenced: true,
                error: "gcs_writer_fenced",
                time: new Date().toISOString(),
              }),
              {
                status: 503,
                headers: {
                  "Content-Type": "application/json; charset=utf-8",
                  "Cache-Control": "private, no-store",
                  "Retry-After": "2",
                },
              },
            ),
          );
          return;
        }
        if (method !== "GET" && method !== "HEAD") {
          await sendWebResponse(
            req,
            res,
            new Response(
              JSON.stringify({
                ok: false,
                fenced: true,
                error: "gcs_writer_fenced_recycling",
              }),
              {
                status: 503,
                headers: {
                  "Content-Type": "application/json; charset=utf-8",
                  "Cache-Control": "private, no-store",
                  "Retry-After": "2",
                },
              },
            ),
          );
          return;
        }
      }

      const { ctx, flushTasks } = makeExecutionContext();

      const factory3dResp = tryServeFactory3dNodeAsset(reqUrl, method, undefined, headers.get("if-none-match"));
      if (factory3dResp) {
        await sendWebResponse(req, res, factory3dResp);
        return;
      }

      if (method === "POST" && reqUrl.pathname === "/internal/cron") {
        const expectedSecret = env.CRON_SECRET?.trim() ?? "";
        if (!expectedSecret) {
          await sendWebResponse(
            req,
            res,
            new Response(JSON.stringify({ error: "cron_secret_unconfigured" }), {
              status: 503,
              headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, no-store" },
            }),
          );
          return;
        }
        const auth = headers.get("Authorization") ?? "";
        const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
        if (!token || !(await timingSafeEqualStrings(token, expectedSecret))) {
          await sendWebResponse(
            req,
            res,
            new Response(JSON.stringify({ error: "unauthorized" }), {
              status: 401,
              headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, no-store" },
            }),
          );
          return;
        }

        const nowMs = Date.now();
        const nowIso = new Date(nowMs).toISOString();
        if (store.shouldRefreshHeartbeat(nowMs)) {
          await store.flushNow("pre_probe");
        }
        await handleScheduledRun(env, nowMs, ctx);
        await flushTasks();
        await store.writeDailyBackupIfDue(nowIso).catch((err) => {
          console.error(
            JSON.stringify({
              message: "gcs_daily_backup_failed",
              error: err instanceof Error ? err.message : String(err),
            }),
          );
        });
        const flushed = await store.flushNow("cron");
        await sendWebResponse(
          req,
          res,
          new Response(
            JSON.stringify({
              ok: true,
              runtime: env.RUNTIME_KIND || "gcp-cloud-run",
              flushed,
              time: nowIso,
            }),
            {
              status: 200,
              headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, no-store" },
            },
          ),
        );
        return;
      }

      if (
        method === "POST" &&
        reqUrl.pathname === "/api/admin/refresh" &&
        store.shouldRefreshHeartbeat(Date.now())
      ) {
        await store.flushNow("pre_probe");
      }

      const hasBody = method !== "GET" && method !== "HEAD";
      const bodyBytes = hasBody ? await readNodeRequestBody(req) : undefined;
      const webReq = new Request(reqUrl.toString(), {
        method,
        headers,
        body:
          bodyBytes && bodyBytes.byteLength > 0
            ? (bodyBytes.buffer.slice(bodyBytes.byteOffset, bodyBytes.byteOffset + bodyBytes.byteLength) as ArrayBuffer)
            : undefined,
      });

      const webResp = await handleHttpRequest(webReq, env, ctx);
      await flushTasks();
      if (store.isDirty()) {
        if (isCriticalMutationPath(method, reqUrl.pathname)) {
          await store.flushNow("critical_mutation").catch((err) => {
            if (err instanceof GcsGenerationConflictError || store.isFenced()) {
              throw err;
            }
            console.error(
              JSON.stringify({
                message: "gcs_critical_flush_failed",
                path: reqUrl.pathname,
                error: err instanceof Error ? err.message : String(err),
              }),
            );
          });
        } else if (isCoalescedIngestPath(method, reqUrl.pathname)) {
          await store.flushCoalesced("ingest_commit", ingestFlushCoalesceMs).catch((err) => {
            if (err instanceof GcsGenerationConflictError || store.isFenced()) {
              throw err;
            }
            console.error(
              JSON.stringify({
                message: "gcs_ingest_flush_failed",
                path: reqUrl.pathname,
                error: err instanceof Error ? err.message : String(err),
              }),
            );
          });
        }
      }
      await sendWebResponse(req, res, webResp);
    } catch (err) {
      const isFenceErr = err instanceof GcsGenerationConflictError || store.isFenced();
      console.error(
        JSON.stringify({
          message: isFenceErr ? "node_server_fenced_conflict" : "node_server_unhandled_error",
          path: req.url ?? "/",
          error: err instanceof Error ? err.message : String(err),
        }),
      );
      if (!res.headersSent) {
        res.statusCode = isFenceErr ? 503 : 500;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.setHeader("Cache-Control", "private, no-store");
        if (isFenceErr) {
          res.setHeader("Retry-After", "2");
        }
        res.end(JSON.stringify({ error: isFenceErr ? "gcs_writer_fenced_recycling" : "internal_error" }));
      } else {
        res.end();
      }
    }
  };
}

function resolveMigrationsDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, "../migrations"),
    path.resolve(here, "../../migrations"),
    path.resolve(process.cwd(), "migrations"),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "0001_init.sql"))) return dir;
  }
  return path.resolve(process.cwd(), "migrations");
}

export async function startNodeServer(): Promise<void> {
  let server: http.Server | null = null;
  let shuttingDown = false;

  const recycleOnFence = async (err: GcsGenerationConflictError) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.error(
      JSON.stringify({
        message: "opl_status_node_fenced_recycling",
        expectedGeneration: err.expectedGeneration,
        error: err.message,
      }),
    );
    const forceExitTimer = setTimeout(() => {
      store.close();
      process.exit(1);
    }, 3000);
    forceExitTimer.unref();
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    store.close();
    process.exit(1);
  };

  const store = new GcsSqliteStore({
    bucket: process.env.STATE_GCS_BUCKET,
    objectName: process.env.STATE_GCS_OBJECT || "state/opl-status.db",
    localPath: process.env.STATE_LOCAL_PATH || "/tmp/opl-status.db",
    migrationsDir: resolveMigrationsDir(),
    onFenced: (err) => {
      void recycleOnFence(err);
    },
  });

  const bootState = await store.restoreOnBoot();
  const db = store.openDatabase();
  const env = buildNodeEnv(db);
  const handler = createNodeRequestHandler(env, store);
  const port = Number(process.env.PORT || "8080") || 8080;

  server = http.createServer((req, res) => {
    void handler(req, res);
  });

  await new Promise<void>((resolve) => {
    server!.listen(port, "0.0.0.0", () => {
      console.log(
        JSON.stringify({
          message: "opl_status_node_started",
          port,
          bootState,
          bucket: store.bucket || null,
          generation: store.getRemoteGeneration(),
          runtime: env.RUNTIME_KIND,
        }),
      );
      resolve();
    });
  });

  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(JSON.stringify({ message: "opl_status_node_shutting_down", signal }));
    const forceShutdownTimer = setTimeout(() => {
      store.close();
      process.exit(0);
    }, 8000);
    forceShutdownTimer.unref();
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    if (!store.isFenced()) {
      try {
        await store.flushNow(`shutdown_${signal}`);
      } catch (err) {
        console.error(
          JSON.stringify({
            message: "gcs_shutdown_flush_failed",
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }
    }
    store.close();
    process.exit(0);
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

const isEntrypoint = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]!).href;
if (isEntrypoint) {
  void startNodeServer().catch((err) => {
    console.error(
      JSON.stringify({
        message: "opl_status_node_fatal_boot",
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    process.exit(1);
  });
}
