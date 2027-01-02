import { syncBoundOplCloudPushDevices } from "./alerts/dispatcher.ts";
import { handleAdminTokenLogin, handleLogout, handleOidcCallback, startOidcLogin } from "./auth/oidc.ts";
import {
  handleBindOplCloudPushAccount,
  handleCompleteQrPushBind,
  handleCreateQrPushBind,
  handleGetAdminAlerts,
  handleGetQrPushBindStatus,
  handlePutAdminAlerts,
  handleSyncOplCloudPushDevices,
  handleTestAdminAlerts,
  handleUnbindOplCloudPushAccount,
} from "./routes/alerts.ts";
import {
  evaluateAutoCastDeadman,
  handleGetAutoCastLiveFloor,
  handleIngestAutoCastLiveFloor,
  handleIngestAutoCastProduction,
  handleIngestAutoCastPublish,
  handleTestAutoCastAlert,
} from "./routes/autocast.ts";
import { evaluateHomeInfraDeadman, handleIngestHomeInfra, handleTestHomeInfraAlert } from "./routes/home-infra.ts";
import { factory3dSecurityHeaders, jsonResponse, nextUtcMidnightIso, securityHeaders, verifySameOrigin } from "./routes/http.ts";
import { handleIngestHost, handleIngestOplLinkPush } from "./routes/ingest.ts";
import { handleSharedSpacesApi } from "./routes/shared-spaces.ts";
import {
  type CollectionOptions,
  handleAdminBillingSnapshot,
  handleAdminRefresh,
  handleGetAdminRuntime,
  handleStatusApi,
  purgePublicStatusCaches,
  runFullCollection,
} from "./routes/status.ts";
import {
  evaluateAllTenantCloudTargets,
  handlePutTenantCloudTargets,
} from "./routes/tenant-cloud-targets.ts";
import {
  handleCreateTenantDemoSnapshot,
  handleCreateTenantToken,
  handleDeleteTenantToken,
  handleGetTenantSpace,
  handlePutTenantTopology,
  handleUpdateTenantSpace,
} from "./routes/tenant.ts";
import { isD1QuotaError, pruneOldChecks } from "./storage.ts";
import { pruneSupersededEmailTenantSpaces } from "./tenant/vault.ts";
import type { Env } from "./types.ts";
import { EMBEDDED_ASSETS } from "./ui/embedded-assets.generated.ts";

export {
  evaluateAutoCastDeadman,
  evaluateHomeInfraDeadman,
  purgePublicStatusCaches,
  runFullCollection,
  type CollectionOptions,
};

const SPA_HTML_ROUTES = new Set([
  "/",
  "/index.html",
  "/fleet",
  "/fleet/",
  "/home-infra",
  "/home-infra/",
  "/autocast",
  "/autocast/",
  "/alerts",
  "/alerts/",
  "/spaces/new",
  "/spaces/new/",
]);

export function isSpaHtmlPath(path: string): boolean {
  return SPA_HTML_ROUTES.has(path) || /^\/spaces\/[a-zA-Z0-9_-]+\/?$/.test(path);
}

export function tryServeStaticAsset(request: Request, url: URL, method: string): Response | null {
  if (method !== "GET" && method !== "HEAD") return null;
  if (isSpaHtmlPath(url.pathname)) {
    const headers = securityHeaders("text/html; charset=utf-8", "no-cache, must-revalidate");
    return new Response(method === "HEAD" ? null : EMBEDDED_ASSETS.indexHtml, { status: 200, headers });
  }
  return null;
}

export async function tryServeStaticViewAsset(
  request: Request,
  url: URL,
  method: string,
  env: Env,
): Promise<Response | null> {
  if (method !== "GET" && method !== "HEAD") return null;
  const path = url.pathname;
  if (path === "/autocast/3d" || path === "/autocast/pixel") {
    return new Response(null, {
      status: 302,
      headers: { Location: `${path}/${url.search}` },
    });
  }
  if (
    (path.startsWith("/autocast/3d/") || path.startsWith("/autocast/pixel/") || path.startsWith("/autocast/views/")) &&
    env.ASSETS
  ) {
    const normalizedPath = path.endsWith("/") ? `${path}index.html` : path;
    const assetReq = new Request(`${url.origin}${normalizedPath}`, { method, headers: request.headers });
    const assetResp = await env.ASSETS.fetch(assetReq).catch(() => null);
    if (assetResp && (assetResp.status === 200 || assetResp.status === 304)) {
      const isImmutable = path.includes("/assets/") || path.includes("/models/");
      const cacheControl = isImmutable ? "public, max-age=31536000, immutable" : "no-cache, must-revalidate";
      const fallbackType = normalizedPath.endsWith(".html") ? "text/html; charset=utf-8" : "application/octet-stream";
      const contentType = assetResp.headers.get("Content-Type") || fallbackType;
      const headers = new Headers(assetResp.headers);
      factory3dSecurityHeaders(contentType, cacheControl).forEach((value, key) => {
        headers.set(key, value);
      });
      return new Response(method === "HEAD" ? null : assetResp.body, {
        status: assetResp.status,
        headers,
      });
    }
  }
  return null;
}

export async function tryServePublicAssetFromBinding(
  request: Request,
  url: URL,
  method: string,
  env: Env,
): Promise<Response | null> {
  if ((method !== "GET" && method !== "HEAD") || !env.ASSETS) return null;
  const path = url.pathname;
  if (
    path.startsWith("/api/") ||
    path.startsWith("/auth/") ||
    path.startsWith("/internal/") ||
    path === "/autocast/3d" ||
    path === "/autocast/pixel" ||
    path.startsWith("/autocast/3d/") ||
    path.startsWith("/autocast/pixel/") ||
    path.startsWith("/autocast/views/")
  ) {
    return null;
  }
  const assetResp = await env.ASSETS.fetch(
    new Request(`${url.origin}${path}${url.search}`, { method, headers: request.headers }),
  ).catch(() => null);
  if (!assetResp || (assetResp.status !== 200 && assetResp.status !== 304)) return null;
  const headers = new Headers(assetResp.headers);
  if (path.startsWith("/chunks/") || path.startsWith("/styles/") || url.searchParams.has("v")) {
    headers.set("Cache-Control", "public, max-age=31536000, immutable");
  }
  return new Response(method === "HEAD" ? null : assetResp.body, {
    status: assetResp.status,
    headers,
  });
}

const TENANT_ROUTES: ReadonlyMap<string, (req: Request, env: Env, ctx?: ExecutionContext) => Promise<Response>> =
  new Map([
    ["GET /api/tenant/space", handleGetTenantSpace],
    ["PUT /api/tenant/space", handleUpdateTenantSpace],
    ["POST /api/tenant/tokens", handleCreateTenantToken],
    ["DELETE /api/tenant/tokens", handleDeleteTenantToken],
    ["PUT /api/tenant/topology", handlePutTenantTopology],
    ["PUT /api/tenant/cloud-targets", handlePutTenantCloudTargets],
    ["POST /api/tenant/demo-snapshot", handleCreateTenantDemoSnapshot],
    ["POST /api/tenant/home-infra/test-alert", handleTestHomeInfraAlert],
    ["POST /api/tenant/autocast/test-alert", handleTestAutoCastAlert],
    ["GET /api/tenant/autocast/live-floor", handleGetAutoCastLiveFloor],
  ]);

const ADMIN_ROUTES: ReadonlyMap<string, (req: Request, env: Env, ctx?: ExecutionContext) => Promise<Response>> =
  new Map([
    ["POST /api/admin/home-infra/test-alert", handleTestHomeInfraAlert],
    ["POST /api/admin/autocast/test-alert", handleTestAutoCastAlert],
    ["GET /api/admin/runtime", handleGetAdminRuntime],
    ["POST /api/admin/refresh", handleAdminRefresh],
    ["POST /api/admin/billing-snapshot", handleAdminBillingSnapshot],
    ["GET /api/admin/alerts", handleGetAdminAlerts],
    ["PUT /api/admin/alerts", handlePutAdminAlerts],
    ["POST /api/admin/alerts/test", handleTestAdminAlerts],
    ["POST /api/admin/alerts/opl-link/bind-account", handleBindOplCloudPushAccount],
    ["POST /api/admin/alerts/opl-link/sync", handleSyncOplCloudPushDevices],
    ["DELETE /api/admin/alerts/opl-link/account", handleUnbindOplCloudPushAccount],
    ["POST /api/admin/alerts/opl-link/qr-bind", handleCreateQrPushBind],
    ["GET /api/admin/alerts/opl-link/qr-bind/status", handleGetQrPushBindStatus],
  ]);

export async function handleHttpRequest(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  if (method === "GET" && path === "/api/health") {
    const dbCheck = await env.DB.prepare("SELECT 1 AS ok").first<{ ok: number }>();
    return jsonResponse({
      ok: dbCheck?.ok === 1,
      service: "opl-status",
      runtime: env.RUNTIME_KIND || "cloudflare-worker",
      time: new Date().toISOString(),
    });
  }

  if (method === "GET" && path === "/api/status") {
    return handleStatusApi(request, env, ctx);
  }
  if (method === "GET" && path === "/auth/login") {
    return startOidcLogin(request, env);
  }
  if (method === "POST" && path === "/auth/token-login") {
    if (!verifySameOrigin(request, env)) {
      return jsonResponse({ error: "invalid_origin" }, 403);
    }
    return handleAdminTokenLogin(request, env);
  }
  if (method === "GET" && path === "/auth/callback") {
    return handleOidcCallback(request, env, async (accessToken, email, nowIso) => {
      await syncBoundOplCloudPushDevices(env, accessToken, email, nowIso);
    });
  }
  if (method === "POST" && path === "/auth/logout") {
    if (!verifySameOrigin(request, env)) {
      return jsonResponse({ error: "invalid_origin" }, 403);
    }
    return handleLogout(request, env);
  }
  if (method === "POST" && path === "/api/ingest/host") {
    return handleIngestHost(request, env, ctx);
  }
  if (method === "POST" && path === "/api/ingest/home-infra") {
    return handleIngestHomeInfra(request, env);
  }
  if (method === "POST" && path === "/api/ingest/autocast/production") {
    return handleIngestAutoCastProduction(request, env);
  }
  if (method === "POST" && path === "/api/ingest/autocast/publish") {
    return handleIngestAutoCastPublish(request, env);
  }
  if (method === "POST" && path === "/api/ingest/autocast/live-floor") {
    return handleIngestAutoCastLiveFloor(request, env);
  }
  if (method === "POST" && path === "/api/ingest/opl-link-push") {
    return handleIngestOplLinkPush(request, env);
  }

  if (path === "/api/spaces" || path.startsWith("/api/spaces/")) {
    try {
      const sharedResp = await handleSharedSpacesApi(request, env);
      if (sharedResp) return sharedResp;
    } catch (err) {
      if (isD1QuotaError(err)) {
        return jsonResponse(
          {
            error: "d1_quota_exceeded",
            message: "Cloudflare D1 免费版今日行读取配额已用尽，该操作将在次日 00:00 UTC 配额重置后恢复。",
            resetsAtUtc: nextUtcMidnightIso(Date.now()),
          },
          503,
        );
      }
      throw err;
    }
  }

  if (path.startsWith("/api/tenant/")) {
    const tenantHandler = TENANT_ROUTES.get(`${method} ${path}`);
    if (tenantHandler) {
      try {
        return await tenantHandler(request, env, ctx);
      } catch (err) {
        if (isD1QuotaError(err)) {
          return jsonResponse(
            {
              error: "d1_quota_exceeded",
              message: "Cloudflare D1 免费版今日行读取配额已用尽，该操作将在次日 00:00 UTC 配额重置后恢复。",
              resetsAtUtc: nextUtcMidnightIso(Date.now()),
            },
            503,
          );
        }
        throw err;
      }
    }
  }

  if (path.startsWith("/api/admin/")) {
    const adminHandler = ADMIN_ROUTES.get(`${method} ${path}`);
    if (adminHandler) {
      try {
        return await adminHandler(request, env, ctx);
      } catch (err) {
        if (isD1QuotaError(err)) {
          return jsonResponse(
            {
              error: "d1_quota_exceeded",
              message: "Cloudflare D1 免费版今日行读取配额已用尽，该管理操作将在次日 00:00 UTC（北京时间 08:00）配额重置后恢复。",
              resetsAtUtc: nextUtcMidnightIso(Date.now()),
            },
            503,
          );
        }
        throw err;
      }
    }
  }

  if (method === "POST" && path === "/api/push-bind/complete") {
    return handleCompleteQrPushBind(request, env);
  }

  const staticResp = tryServeStaticAsset(request, url, method);
  if (staticResp) {
    return staticResp;
  }

  const staticViewResp = await tryServeStaticViewAsset(request, url, method, env);
  if (staticViewResp) {
    return staticViewResp;
  }

  const assetResp = await tryServePublicAssetFromBinding(request, url, method, env);
  if (assetResp) {
    return assetResp;
  }

  return jsonResponse({ error: "not_found" }, 404);
}

export async function handleScheduledRun(
  env: Env,
  scheduledTimeMs: number,
  ctx?: ExecutionContext,
): Promise<void> {
  const nowIso = new Date(scheduledTimeMs).toISOString();
  const minute = new Date(scheduledTimeMs).getUTCMinutes();
  const includeBilling = minute < 5;
  const runGcp = minute % 15 < 5;
  await runFullCollection(env, includeBilling, nowIso, {
    runGcp,
    includeGcpBackups: includeBilling,
    forceGitHubRefresh: false,
  });
  try {
    await evaluateAllTenantCloudTargets(env, scheduledTimeMs);
  } catch {
    // Multi-tenant cloud targets probe is fail-open
  }
  try {
    await evaluateHomeInfraDeadman(env, nowIso);
  } catch {
    // Multi-tenant home-infra deadman check is fail-open
  }
  try {
    await evaluateAutoCastDeadman(env, nowIso);
  } catch {
    // Multi-tenant autocast active-job stall check is fail-open
  }
  try {
    await pruneSupersededEmailTenantSpaces(env.DB);
  } catch {
    // Legacy superseded space cleanup is fail-open
  }
  if (minute < 5) {
    await pruneOldChecks(env.DB, scheduledTimeMs);
  }
  purgePublicStatusCaches(env.DB, ctx, env);
}
