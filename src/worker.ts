import { getAlertSettings, normalizeAlertSettings, saveAlertSettings } from "./alerts/dispatcher.ts";
import { handleHttpRequest, handleScheduledRun } from "./api.ts";
import { getActiveSession } from "./auth/oidc.ts";
import { computeConfiguredFixedMonthlyCny, TENCENT_STATIC_BASELINE } from "./catalog.ts";
import { handleEdgeCapabilityRequest } from "./edge/federation.ts";
import { persistAutoCastProductionSnapshot, persistAutoCastPublishSnapshot } from "./routes/autocast.ts";
import { persistTenantHomeInfraSnapshot } from "./routes/home-infra.ts";
import { getBillingSnapshot, upsertBillingSnapshot } from "./storage.ts";
import {
  ensureSharedSpacesSchema,
  getSharedSpaceRecord,
  normalizeSharedSpaceSlug,
  sharedSpaceVaultSub,
} from "./tenant/shared-spaces.ts";
import {
  authenticateTenantIngestRequest,
  createTenantIngestToken,
  ensureTenantSpace,
  revokeTenantIngestToken,
  setTenantVaultEntry,
} from "./tenant/vault.ts";
import type {
  AutoCastProductionPayload,
  AutoCastPublishPayload,
  Env,
  HomeInfraPayload,
  PrivateTopologyOverride,
  TencentBillingSnapshot,
} from "./types.ts";

function cloneHeadersWithBackend(source: Headers, backend: string): Headers {
  const headers = new Headers(source);
  headers.set("X-OPL-Backend", backend);
  return headers;
}

function shouldFailoverStatus(method: string, status: number): boolean {
  if (status >= 502) return true;
  if (status >= 500 && (method === "GET" || method === "HEAD")) return true;
  return false;
}

async function mirrorAdminMutationToStandbyD1(
  request: Request,
  path: string,
  method: string,
  bodyBytes: ArrayBuffer,
  env: Env,
): Promise<void> {
  if (bodyBytes.byteLength === 0) return;
  const session = await getActiveSession(request, env);
  if (!session || session.isAdmin === false) return;
  const nowIso = new Date().toISOString();
  const rawJson = JSON.parse(new TextDecoder().decode(bodyBytes)) as Record<string, unknown>;

  if (method === "PUT" && path === "/api/admin/alerts") {
    const existing = await getAlertSettings(env);
    const webhookIn = (rawJson.webhook && typeof rawJson.webhook === "object"
      ? { ...(rawJson.webhook as Record<string, unknown>) }
      : undefined) as Record<string, unknown> | undefined;
    if (webhookIn && !webhookIn.clearUrl && (!webhookIn.url || String(webhookIn.url).trim() === "")) {
      webhookIn.url = existing.webhook.url;
    }
    const merged = webhookIn ? { ...rawJson, webhook: webhookIn } : rawJson;
    const nextSettings = normalizeAlertSettings(merged, existing);
    await saveAlertSettings(env, nextSettings, session.email, nowIso);
    return;
  }

  if (method === "POST" && path === "/api/admin/billing-snapshot") {
    const existing = await getBillingSnapshot<TencentBillingSnapshot>(env.DB, "tencent_cloud");
    const baseBudget = Number(env.TENCENT_MONTHLY_BUDGET_CNY || TENCENT_STATIC_BASELINE.monthlyBudgetCny) || 2500;
    const snapshot: TencentBillingSnapshot = {
      updatedAt: nowIso,
      sourceMode: "manual_snapshot",
      apiConfigured: Boolean(env.TENCENTCLOUD_BILLING_SECRET_ID && env.TENCENTCLOUD_BILLING_SECRET_KEY),
      month: nowIso.slice(0, 7),
      monthlyBudgetCny:
        typeof rawJson.monthlyBudgetCny === "number" && rawJson.monthlyBudgetCny > 0
          ? rawJson.monthlyBudgetCny
          : existing?.monthlyBudgetCny ?? baseBudget,
      balanceCny:
        typeof rawJson.balanceCny === "number" && Number.isFinite(rawJson.balanceCny)
          ? Math.round(rawJson.balanceCny * 100) / 100
          : existing?.balanceCny ?? TENCENT_STATIC_BASELINE.balanceCny,
      monthSpendCny:
        typeof rawJson.monthSpendCny === "number" && Number.isFinite(rawJson.monthSpendCny)
          ? Math.round(rawJson.monthSpendCny * 100) / 100
          : existing?.monthSpendCny ?? TENCENT_STATIC_BASELINE.monthSpendCny,
      fixedMonthlyCny: computeConfiguredFixedMonthlyCny(),
      idleMonthlyCny: 0,
      productBreakdown: existing?.productBreakdown ?? [],
      snapshotNote:
        typeof rawJson.note === "string" && rawJson.note.trim()
          ? rawJson.note.trim()
          : `由 ${session.email} 手工校对更新`,
    };
    await upsertBillingSnapshot(env.DB, "tencent_cloud", "manual_snapshot", snapshot, nowIso);
  }
}

async function mirrorTenantIngestToStandbyD1(
  request: Request,
  path: string,
  bodyBytes: ArrayBuffer,
  env: Env,
): Promise<void> {
  if (bodyBytes.byteLength === 0) return;
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const scope = path === "/api/ingest/home-infra" ? "home_infra" : "autocast";
  const auth = await authenticateTenantIngestRequest(request, env, scope, nowIso);
  if (!auth.ok) return;
  const rawJson = JSON.parse(new TextDecoder().decode(bodyBytes));
  if (path === "/api/ingest/home-infra") {
    await persistTenantHomeInfraSnapshot(env, auth, rawJson as HomeInfraPayload, nowMs, {
      skipAlertDispatch: true,
    });
  } else if (path === "/api/ingest/autocast/production") {
    await persistAutoCastProductionSnapshot(env, rawJson as AutoCastProductionPayload, nowMs, auth);
  } else if (path === "/api/ingest/autocast/publish") {
    await persistAutoCastPublishSnapshot(env, rawJson as AutoCastPublishPayload, nowMs, {
      skipAlertDispatch: true,
      target: auth,
    });
  }
}

async function mirrorTenantMutationToStandbyD1(
  request: Request,
  path: string,
  method: string,
  reqBodyBytes: ArrayBuffer | undefined,
  respClone: Response | null,
  env: Env,
): Promise<void> {
  const session = await getActiveSession(request, env);
  if (!session) return;
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  if (method === "POST" && path === "/api/tenant/tokens" && respClone) {
    const data = (await respClone.json().catch(() => null)) as {
      ok?: boolean;
      token?: string;
      tokenInfo?: { id?: string; label?: string; scopes?: string[] };
    } | null;
    if (data?.ok && data.token) {
      await createTenantIngestToken(
        env,
        {
          tenantSub: session.sub,
          tenantEmail: session.email,
          label: data.tokenInfo?.label,
          scopes: data.tokenInfo?.scopes,
          explicitRawToken: data.token,
          explicitTokenId: data.tokenInfo?.id,
        },
        nowIso,
      );
    }
    return;
  }

  if (method === "DELETE" && path === "/api/tenant/tokens") {
    const url = new URL(request.url);
    let tokenId = url.searchParams.get("id")?.trim() ?? "";
    if (!tokenId && reqBodyBytes && reqBodyBytes.byteLength > 0) {
      const parsed = JSON.parse(new TextDecoder().decode(reqBodyBytes)) as { id?: string };
      tokenId = String(parsed.id ?? "").trim();
    }
    if (tokenId) {
      await revokeTenantIngestToken(env.DB, session.sub, tokenId);
    }
    return;
  }

  if (method === "POST" && path === "/api/tenant/demo-snapshot") {
    const space = await ensureTenantSpace(env, { tenantSub: session.sub, tenantEmail: session.email }, nowIso);
    const { buildDemoHomeInfraPayload } = await import("./routes/tenant.ts");
    await persistTenantHomeInfraSnapshot(
      env,
      { tenantSub: session.sub, tenantEmail: session.email, space },
      buildDemoHomeInfraPayload(session.email, nowIso),
      nowMs,
      { skipAlertDispatch: true },
    );
    return;
  }

  if (!reqBodyBytes || reqBodyBytes.byteLength === 0) return;
  const rawJson = JSON.parse(new TextDecoder().decode(reqBodyBytes)) as Record<string, unknown>;

  if (method === "PUT" && path === "/api/tenant/space") {
    await ensureTenantSpace(
      env,
      {
        tenantSub: session.sub,
        tenantEmail: session.email,
        displayName: typeof rawJson.displayName === "string" ? rawJson.displayName : undefined,
        staleThresholdMinutes:
          typeof rawJson.staleThresholdMinutes === "number" ? rawJson.staleThresholdMinutes : undefined,
        autocastStaleMinutes:
          typeof rawJson.autocastStaleMinutes === "number" ? rawJson.autocastStaleMinutes : undefined,
        alertsEnabled: typeof rawJson.alertsEnabled === "boolean" ? rawJson.alertsEnabled : undefined,
      },
      nowIso,
    );
  } else if (method === "PUT" && path === "/api/tenant/topology") {
    if (rawJson.topologyConfig === null) {
      await env.DB.prepare(
        `DELETE FROM tenant_vault_entries WHERE tenant_sub = ?1 AND entry_key = 'home_infra:topology'`,
      )
        .bind(session.sub)
        .run();
    } else if (rawJson.topologyConfig && typeof rawJson.topologyConfig === "object") {
      await setTenantVaultEntry(
        env,
        session.sub,
        "home_infra:topology",
        rawJson.topologyConfig as PrivateTopologyOverride,
        365 * 86_400,
        nowMs,
      );
    }
  } else if (method === "PUT" && path === "/api/tenant/cloud-targets") {
    const targets = Array.isArray(rawJson.targets) ? rawJson.targets.slice(0, 12) : [];
    await setTenantVaultEntry(
      env,
      session.sub,
      "home_infra:cloud_targets",
      {
        siteName: typeof rawJson.siteName === "string" ? rawJson.siteName.slice(0, 48) : "我的私有服务空间",
        targets,
        updatedAt: nowIso,
      },
      365 * 86_400,
      nowMs,
    );
  }
}

async function mirrorSharedSpaceMutationToStandbyD1(
  request: Request,
  path: string,
  method: string,
  reqBodyBytes: ArrayBuffer | undefined,
  respClone: Response | null,
  env: Env,
): Promise<void> {
  const match = /^\/api\/spaces\/([a-zA-Z0-9_-]+)(?:\/([a-z-]+))?$/.exec(path.replace(/\/+$/, ""));
  if (!match) return;
  const slug = normalizeSharedSpaceSlug(match[1]);
  const subRoute = match[2] ?? "";
  if (!slug) return;

  const session = await getActiveSession(request, env);
  if (!session) return;
  await ensureSharedSpacesSchema(env.DB);
  const space = await getSharedSpaceRecord(env.DB, slug);
  const vaultSub = sharedSpaceVaultSub(slug);
  const ownerEmail = space?.createdByEmail || session.email;
  const nowIso = new Date().toISOString();

  if (method === "POST" && subRoute === "tokens" && respClone) {
    const data = (await respClone.json().catch(() => null)) as {
      ok?: boolean;
      token?: string;
      tokenInfo?: { id?: string; label?: string; scopes?: string[] };
    } | null;
    if (data?.ok && data.token) {
      await createTenantIngestToken(
        env,
        {
          tenantSub: vaultSub,
          tenantEmail: ownerEmail,
          label: data.tokenInfo?.label,
          scopes: data.tokenInfo?.scopes,
          explicitRawToken: data.token,
          explicitTokenId: data.tokenInfo?.id,
        },
        nowIso,
      );
    }
    return;
  }

  if (method === "DELETE" && subRoute === "tokens") {
    const url = new URL(request.url);
    let tokenId = url.searchParams.get("id")?.trim() ?? "";
    if (!tokenId && reqBodyBytes && reqBodyBytes.byteLength > 0) {
      const parsed = JSON.parse(new TextDecoder().decode(reqBodyBytes)) as { id?: string };
      tokenId = String(parsed.id ?? "").trim();
    }
    if (tokenId) {
      await revokeTenantIngestToken(env.DB, vaultSub, tokenId);
    }
  }
}

export async function handleWorkerFetch(
  request: Request,
  env: Env,
  ctx?: ExecutionContext,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method.toUpperCase();

    if (method === "GET" && path === "/api/health" && url.searchParams.get("backend") === "edge") {
      const localResp = await handleHttpRequest(request, env, ctx);
      return new Response(localResp.body, {
        status: localResp.status,
        statusText: localResp.statusText,
        headers: cloneHeadersWithBackend(localResp.headers, "edge"),
      });
    }

    if (path === "/internal/edge-capability" || path === "/internal/edge-email") {
      return await handleEdgeCapabilityRequest(request, env);
    }

    const primaryOrigin = env.PRIMARY_ORIGIN?.trim().replace(/\/$/, "") ?? "";
    if (!primaryOrigin) {
      return await handleHttpRequest(request, env, ctx);
    }

    if (
      (path === "/auth/login" || path === "/auth/callback" || path === "/auth/token-login") &&
      env.PRIMARY_HANDLE_AUTH !== "true"
    ) {
      const edgeAuthResp = await handleHttpRequest(request, env, ctx);
      if (path === "/auth/callback" && edgeAuthResp.status === 302) {
        const setCookies =
          typeof edgeAuthResp.headers.getSetCookie === "function"
            ? edgeAuthResp.headers.getSetCookie()
            : [edgeAuthResp.headers.get("Set-Cookie") ?? ""];
        const sidHeader = setCookies.find((c) => c.startsWith("opl_status_sid=") && !c.includes("Max-Age=0"));
        const sidPair = sidHeader?.split(";")[0]?.trim() ?? "";
        if (sidPair) {
          const syncHeaders = new Headers({
            Cookie: sidPair,
            Origin: url.origin,
            "X-Forwarded-Host": url.host,
            "X-Forwarded-Proto": url.protocol.replace(/:$/, "") || "https",
          });
          if (env.PRIMARY_PROXY_SECRET?.trim()) {
            syncHeaders.set("X-OPL-Edge-Proxy", env.PRIMARY_PROXY_SECRET.trim());
          }
          try {
            const syncResp = await fetch(`${primaryOrigin}/api/admin/alerts/opl-link/sync`, {
              method: "POST",
              headers: syncHeaders,
              signal: AbortSignal.timeout(3500),
            });
            await syncResp.body?.cancel();
          } catch {
            // Fail-open if primary auto-sync on login times out
          }
        }
      }
      return new Response(edgeAuthResp.body, {
        status: edgeAuthResp.status,
        statusText: edgeAuthResp.statusText,
        headers: cloneHeadersWithBackend(edgeAuthResp.headers, "edge-auth"),
      });
    }

    const hasBody = method !== "GET" && method !== "HEAD";
    const bodyBuffer = hasBody ? await request.arrayBuffer() : undefined;

    const targetUrl = `${primaryOrigin}${path}${url.search}`;
    const fwdHeaders = new Headers();
    request.headers.forEach((value, key) => {
      if (key.toLowerCase() === "host") return;
      fwdHeaders.set(key, value);
    });
    fwdHeaders.set("X-Forwarded-Host", url.host);
    fwdHeaders.set("X-Forwarded-Proto", url.protocol.replace(/:$/, "") || "https");
    if (env.PRIMARY_PROXY_SECRET?.trim()) {
      fwdHeaders.set("X-OPL-Edge-Proxy", env.PRIMARY_PROXY_SECRET.trim());
    }

    const parsedTimeout = Number(env.PRIMARY_TIMEOUT_MS);
    const baseTimeout = Number.isFinite(parsedTimeout) && parsedTimeout > 0 ? parsedTimeout : 8000;
    const isColdTolerantMutation = path === "/api/admin/refresh" || path.startsWith("/api/ingest/");
    const timeoutMs = isColdTolerantMutation ? Math.max(baseTimeout, 20_000) : baseTimeout;

    let failoverReason = "";
    try {
      const upstreamResp = await fetch(targetUrl, {
        method,
        headers: fwdHeaders,
        body: bodyBuffer && bodyBuffer.byteLength > 0 ? bodyBuffer.slice(0) : undefined,
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!shouldFailoverStatus(method, upstreamResp.status)) {
        if (upstreamResp.ok && ctx && typeof ctx.waitUntil === "function") {
          if (
            bodyBuffer &&
            ((method === "PUT" && path === "/api/admin/alerts") ||
              (method === "POST" && path === "/api/admin/billing-snapshot"))
          ) {
            ctx.waitUntil(
              mirrorAdminMutationToStandbyD1(request, path, method, bodyBuffer.slice(0), env).catch(() => undefined),
            );
          } else if (
            bodyBuffer &&
            method === "POST" &&
            (path === "/api/ingest/home-infra" ||
              path === "/api/ingest/autocast/production" ||
              path === "/api/ingest/autocast/publish")
          ) {
            ctx.waitUntil(
              mirrorTenantIngestToStandbyD1(request, path, bodyBuffer.slice(0), env).catch(() => undefined),
            );
          } else if (
            path.startsWith("/api/tenant/") &&
            (method === "POST" || method === "PUT" || method === "DELETE")
          ) {
            const respCopy = method === "POST" && path === "/api/tenant/tokens" ? upstreamResp.clone() : null;
            ctx.waitUntil(
              mirrorTenantMutationToStandbyD1(
                request,
                path,
                method,
                bodyBuffer ? bodyBuffer.slice(0) : undefined,
                respCopy,
                env,
              ).catch(() => undefined),
            );
          } else if (
            path.startsWith("/api/spaces/") &&
            (method === "POST" || method === "DELETE") &&
            path.replace(/\/+$/, "").endsWith("/tokens")
          ) {
            const respCopy = method === "POST" ? upstreamResp.clone() : null;
            ctx.waitUntil(
              mirrorSharedSpaceMutationToStandbyD1(
                request,
                path,
                method,
                bodyBuffer ? bodyBuffer.slice(0) : undefined,
                respCopy,
                env,
              ).catch(() => undefined),
            );
          }
        }
        return new Response(upstreamResp.body, {
          status: upstreamResp.status,
          statusText: upstreamResp.statusText,
          headers: cloneHeadersWithBackend(upstreamResp.headers, "primary"),
        });
      }
      await upstreamResp.body?.cancel();
      failoverReason = `upstream_http_${upstreamResp.status}`;
    } catch (err) {
      failoverReason = err instanceof Error ? err.message : String(err);
    }

    console.warn(
      JSON.stringify({
        message: "primary_http_failover",
        path,
        method,
        reason: failoverReason,
      }),
    );

    const replayReq = hasBody
      ? new Request(request.url, {
          method,
          headers: request.headers,
          body: bodyBuffer && bodyBuffer.byteLength > 0 ? bodyBuffer.slice(0) : undefined,
        })
      : request;
    const fallbackResp = await handleHttpRequest(replayReq, env, ctx);
    return new Response(fallbackResp.body, {
      status: fallbackResp.status,
      statusText: fallbackResp.statusText,
      headers: cloneHeadersWithBackend(fallbackResp.headers, "fallback"),
    });
  } catch (err) {
    console.error(
      JSON.stringify({
        message: "unhandled_fetch_error",
        path: new URL(request.url).pathname,
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    return new Response(JSON.stringify({ error: "internal_error" }), {
      status: 500,
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, no-store" },
    });
  }
}

export async function handleWorkerScheduled(
  scheduledTimeMs: number,
  env: Env,
  ctx?: ExecutionContext,
): Promise<void> {
  const primaryOrigin = env.PRIMARY_ORIGIN?.trim().replace(/\/$/, "") ?? "";
  if (primaryOrigin) {
    let healthy = false;
    let reason = "";
    try {
      const resp = await fetch(`${primaryOrigin}/api/health`, {
        method: "GET",
        headers: { "User-Agent": "opl-status-edge-cron-guard/1.0" },
        signal: AbortSignal.timeout(8000),
      });
      if (resp.ok) {
        const data = (await resp.json().catch(() => null)) as { ok?: boolean } | null;
        if (data?.ok === true) {
          healthy = true;
        } else {
          reason = "health_payload_not_ok";
        }
      } else {
        await resp.body?.cancel();
        reason = `health_http_${resp.status}`;
      }
    } catch (err) {
      reason = err instanceof Error ? err.message : String(err);
    }

    if (healthy) {
      return;
    }

    console.warn(
      JSON.stringify({
        message: "primary_cron_failover",
        reason,
      }),
    );
  }

  await handleScheduledRun(env, scheduledTimeMs, ctx);
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return handleWorkerFetch(request, env, ctx);
  },

  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      handleWorkerScheduled(controller.scheduledTime, env, ctx).catch((err) => {
        console.error(
          JSON.stringify({
            message: "scheduled_collection_failed",
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }),
    );
  },
} satisfies ExportedHandler<Env>;
