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
  handleIngestAutoCastProduction,
  handleIngestAutoCastPublish,
  handleTestAutoCastAlert,
} from "./routes/autocast.ts";
import { evaluateHomeInfraDeadman, handleIngestHomeInfra, handleTestHomeInfraAlert } from "./routes/home-infra.ts";
import { jsonResponse, nextUtcMidnightIso, securityHeaders, verifySameOrigin } from "./routes/http.ts";
import { handleIngestHost, handleIngestOplLinkPush } from "./routes/ingest.ts";
import {
  handleAdminBillingSnapshot,
  handleAdminRefresh,
  handleGetAdminRuntime,
  handleStatusApi,
  purgePublicStatusCaches,
  runFullCollection,
  type CollectionOptions,
} from "./routes/status.ts";
import { handleSharedSpacesApi } from "./routes/shared-spaces.ts";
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
import type { Env } from "./types.ts";
import { EMBEDDED_ASSETS } from "./ui/embedded-assets.generated.ts";

export {
  evaluateAutoCastDeadman,
  evaluateHomeInfraDeadman,
  purgePublicStatusCaches,
  runFullCollection,
  type CollectionOptions,
};

const SPA_HTML_ROUTES = new Set(["/", "/index.html", "/home-infra", "/autocast", "/alerts"]);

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

  const isGetOrHead = method === "GET" || method === "HEAD";
  const isSharedSpaceSpaRoute = /^\/spaces\/[a-zA-Z0-9_-]+\/?$/.test(path);
  if (isGetOrHead && (SPA_HTML_ROUTES.has(path) || isSharedSpaceSpaRoute)) {
    return new Response(method === "HEAD" ? null : EMBEDDED_ASSETS.indexHtml, {
      status: 200,
      headers: securityHeaders("text/html; charset=utf-8", "no-cache, must-revalidate"),
    });
  }
  const hasVersionQuery = url.searchParams.has("v");
  const assetCacheControl = hasVersionQuery ? "public, max-age=31536000, immutable" : "no-cache, must-revalidate";
  if (isGetOrHead && path === "/app.js") {
    return new Response(method === "HEAD" ? null : EMBEDDED_ASSETS.appJs, {
      status: 200,
      headers: securityHeaders("application/javascript; charset=utf-8", assetCacheControl),
    });
  }
  if (isGetOrHead && path === "/theme-boot.js") {
    return new Response(method === "HEAD" ? null : EMBEDDED_ASSETS.themeBootJs, {
      status: 200,
      headers: securityHeaders("application/javascript; charset=utf-8", assetCacheControl),
    });
  }
  if (isGetOrHead && path === "/styles.css") {
    return new Response(method === "HEAD" ? null : EMBEDDED_ASSETS.stylesCss, {
      status: 200,
      headers: securityHeaders("text/css; charset=utf-8", assetCacheControl),
    });
  }
  if (isGetOrHead && (path === "/opl-app-icon.webp" || path === "/favicon.webp")) {
    const raw = atob(EMBEDDED_ASSETS.iconWebpBase64);
    const bytes = new Uint8Array(new ArrayBuffer(raw.length));
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return new Response(method === "HEAD" ? null : bytes, {
      status: 200,
      headers: securityHeaders("image/webp", assetCacheControl),
    });
  }
  if (isGetOrHead && path === "/opl-app-icon-dark.webp") {
    const raw = atob(EMBEDDED_ASSETS.iconDarkWebpBase64);
    const bytes = new Uint8Array(new ArrayBuffer(raw.length));
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return new Response(method === "HEAD" ? null : bytes, {
      status: 200,
      headers: securityHeaders("image/webp", assetCacheControl),
    });
  }
  if (isGetOrHead && path === "/apple-touch-icon.png") {
    const raw = atob(EMBEDDED_ASSETS.appleTouchIconBase64);
    const bytes = new Uint8Array(new ArrayBuffer(raw.length));
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return new Response(method === "HEAD" ? null : bytes, {
      status: 200,
      headers: securityHeaders("image/png", assetCacheControl),
    });
  }
  if (isGetOrHead && path === "/opl-og-card.png") {
    const raw = atob(EMBEDDED_ASSETS.ogCardPngBase64);
    const bytes = new Uint8Array(new ArrayBuffer(raw.length));
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return new Response(method === "HEAD" ? null : bytes, {
      status: 200,
      headers: securityHeaders("image/png", assetCacheControl),
    });
  }
  if (isGetOrHead && path === "/manifest.webmanifest") {
    return new Response(method === "HEAD" ? null : EMBEDDED_ASSETS.manifestJson, {
      status: 200,
      headers: securityHeaders("application/manifest+json; charset=utf-8", "public, max-age=3600"),
    });
  }
  if (isGetOrHead && path === "/agents/private-probe.py") {
    return new Response(method === "HEAD" ? null : EMBEDDED_ASSETS.privateProbePy, {
      status: 200,
      headers: securityHeaders("text/x-python; charset=utf-8", "public, max-age=300"),
    });
  }
  if (isGetOrHead && path === "/agents/install-private-probe.sh") {
    return new Response(method === "HEAD" ? null : EMBEDDED_ASSETS.installPrivateProbeSh, {
      status: 200,
      headers: securityHeaders("text/x-shellscript; charset=utf-8", "public, max-age=300"),
    });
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
  if (minute < 5) {
    await pruneOldChecks(env.DB, scheduledTimeMs);
  }
  purgePublicStatusCaches(env.DB, ctx, env);
}
