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
import { jsonResponse, nextUtcMidnightIso, securityHeaders, verifySameOrigin } from "./routes/http.ts";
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

const SPA_HTML_ROUTES = new Set(["/", "/index.html", "/fleet", "/home-infra", "/autocast", "/alerts", "/spaces/new"]);

function fnv1aHex(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

const decodedBinaryCache = new Map<string, Uint8Array<ArrayBuffer>>();
const assetEtagCache = new Map<string, string>();

function getDecodedBinaryAsset(key: string, b64: string): Uint8Array<ArrayBuffer> {
  const hit = decodedBinaryCache.get(key);
  if (hit) return hit;
  const raw = atob(b64);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  decodedBinaryCache.set(key, bytes);
  return bytes;
}

function getAssetEtag(key: string, contentSample: string): string {
  const hit = assetEtagCache.get(key);
  if (hit) return hit;
  const tag = `"opl-${fnv1aHex(`${contentSample.length}:${contentSample.slice(0, 512)}:${contentSample.slice(-512)}`)}"`;
  assetEtagCache.set(key, tag);
  return tag;
}

function serveStaticTextAsset(
  request: Request,
  method: string,
  key: string,
  body: string,
  contentType: string,
  cacheControl: string,
): Response {
  const etag = getAssetEtag(key, body);
  const headers = securityHeaders(contentType, cacheControl);
  headers.set("ETag", etag);
  const inm = request.headers.get("If-None-Match");
  if (inm && inm.split(",").some((t) => t.trim() === etag || t.trim() === `W/${etag}`)) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(method === "HEAD" ? null : body, { status: 200, headers });
}

function serveStaticBinaryAsset(
  request: Request,
  method: string,
  key: string,
  b64: string,
  contentType: string,
  cacheControl: string,
): Response {
  const etag = getAssetEtag(key, b64);
  const headers = securityHeaders(contentType, cacheControl);
  headers.set("ETag", etag);
  const inm = request.headers.get("If-None-Match");
  if (inm && inm.split(",").some((t) => t.trim() === etag || t.trim() === `W/${etag}`)) {
    return new Response(null, { status: 304, headers });
  }
  const bytes = method === "HEAD" ? null : getDecodedBinaryAsset(key, b64);
  return new Response(bytes, { status: 200, headers });
}

function getEmbeddedChunkAssets(): Record<string, string> {
  const raw = EMBEDDED_ASSETS as { chunks?: Record<string, string> };
  return raw.chunks && typeof raw.chunks === "object" ? raw.chunks : {};
}

function getEmbeddedCssChunkAssets(): Record<string, string> {
  const raw = EMBEDDED_ASSETS as { cssChunks?: Record<string, string> };
  return raw.cssChunks && typeof raw.cssChunks === "object" ? raw.cssChunks : {};
}

export function tryServeStaticAsset(request: Request, url: URL, method: string): Response | null {
  const isGetOrHead = method === "GET" || method === "HEAD";
  if (!isGetOrHead) return null;
  const path = url.pathname;
  const isSharedSpaceSpaRoute = /^\/spaces\/[a-zA-Z0-9_-]+\/?$/.test(path);
  if (SPA_HTML_ROUTES.has(path) || isSharedSpaceSpaRoute) {
    return serveStaticTextAsset(
      request,
      method,
      "index.html",
      EMBEDDED_ASSETS.indexHtml,
      "text/html; charset=utf-8",
      "no-cache, must-revalidate",
    );
  }
  const hasVersionQuery = url.searchParams.has("v");
  const assetCacheControl = hasVersionQuery ? "public, max-age=31536000, immutable" : "no-cache, must-revalidate";
  if (path === "/app.js") {
    return serveStaticTextAsset(
      request,
      method,
      "app.js",
      EMBEDDED_ASSETS.appJs,
      "application/javascript; charset=utf-8",
      assetCacheControl,
    );
  }
  if (path.startsWith("/chunks/")) {
    const chunkName = path.slice("/chunks/".length);
    const chunkMap = getEmbeddedChunkAssets();
    if (
      chunkName &&
      !chunkName.includes("/") &&
      !chunkName.includes("..") &&
      Object.prototype.hasOwnProperty.call(chunkMap, chunkName)
    ) {
      return serveStaticTextAsset(
        request,
        method,
        `chunks/${chunkName}`,
        chunkMap[chunkName]!,
        "application/javascript; charset=utf-8",
        "public, max-age=31536000, immutable",
      );
    }
    return null;
  }
  if (path === "/theme-boot.js") {
    return serveStaticTextAsset(
      request,
      method,
      "theme-boot.js",
      EMBEDDED_ASSETS.themeBootJs,
      "application/javascript; charset=utf-8",
      assetCacheControl,
    );
  }
  if (path === "/styles.css") {
    return serveStaticTextAsset(
      request,
      method,
      "styles.css",
      EMBEDDED_ASSETS.stylesCss,
      "text/css; charset=utf-8",
      assetCacheControl,
    );
  }
  if (path.startsWith("/styles/")) {
    const cssName = path.slice("/styles/".length);
    const cssMap = getEmbeddedCssChunkAssets();
    if (
      cssName &&
      !cssName.includes("/") &&
      !cssName.includes("..") &&
      Object.prototype.hasOwnProperty.call(cssMap, cssName)
    ) {
      return serveStaticTextAsset(
        request,
        method,
        `styles/${cssName}`,
        cssMap[cssName]!,
        "text/css; charset=utf-8",
        assetCacheControl,
      );
    }
    return null;
  }
  if (path === "/opl-app-icon.webp" || path === "/favicon.webp") {
    return serveStaticBinaryAsset(
      request,
      method,
      "icon.webp",
      EMBEDDED_ASSETS.iconWebpBase64,
      "image/webp",
      assetCacheControl,
    );
  }
  if (path === "/opl-app-icon-dark.webp") {
    return serveStaticBinaryAsset(
      request,
      method,
      "icon-dark.webp",
      EMBEDDED_ASSETS.iconDarkWebpBase64,
      "image/webp",
      assetCacheControl,
    );
  }
  if (path === "/apple-touch-icon.png") {
    return serveStaticBinaryAsset(
      request,
      method,
      "apple-touch-icon.png",
      EMBEDDED_ASSETS.appleTouchIconBase64,
      "image/png",
      assetCacheControl,
    );
  }
  if (path === "/opl-og-card.png") {
    return serveStaticBinaryAsset(
      request,
      method,
      "og-card.png",
      EMBEDDED_ASSETS.ogCardPngBase64,
      "image/png",
      assetCacheControl,
    );
  }
  if (path === "/manifest.webmanifest") {
    return serveStaticTextAsset(
      request,
      method,
      "manifest.webmanifest",
      EMBEDDED_ASSETS.manifestJson,
      "application/manifest+json; charset=utf-8",
      "public, max-age=3600",
    );
  }
  if (path === "/agents/private-probe.py") {
    return serveStaticTextAsset(
      request,
      method,
      "private-probe.py",
      EMBEDDED_ASSETS.privateProbePy,
      "text/x-python; charset=utf-8",
      "public, max-age=300",
    );
  }
  if (path === "/agents/install-private-probe.sh") {
    return serveStaticTextAsset(
      request,
      method,
      "install-private-probe.sh",
      EMBEDDED_ASSETS.installPrivateProbeSh,
      "text/x-shellscript; charset=utf-8",
      "public, max-age=300",
    );
  }
  return null;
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
