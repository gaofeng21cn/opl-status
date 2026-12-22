import deployConfig from "../../config/deploy.config.json" with { type: "json" };
import {
  type AlertMessageContent,
  deliverLocalApnsSealedBatch,
  deliverLocalEmailChannel,
  getLocalEmailProvider,
  hasLocalApnsCredentials,
  type SealedApnsDeliveryItem,
} from "../alerts/dispatcher.ts";
import { timingSafeEqualStrings } from "../auth/oidc.ts";
import { INSTANCE_CONFIG } from "../catalog.ts";
import { fetchLiveTencentBillingPayload } from "../collectors/tencent-billing.ts";
import type {
  AlertSettings,
  EdgeCapabilitiesSnapshot,
  Env,
  TencentBillingSnapshot,
} from "../types.ts";

const EMAIL_ADDR_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function getLocalEdgeCache(): Cache | null {
  try {
    if (typeof caches !== "undefined" && "default" in caches) {
      return (caches as unknown as { default: Cache }).default;
    }
  } catch {
    // Environments without Cloudflare Cache API (Node / Vitest)
  }
  return null;
}

export function buildEdgeStatusCacheKey(appOrigin: string, windowDays: number): string {
  const base = (appOrigin?.trim() || deployConfig.appOrigin).replace(/\/$/, "");
  return `${base}/__edge_cache/public-status/v1?days=${windowDays}`;
}

export async function purgeLocalEdgeStatusCache(appOrigin: string): Promise<boolean> {
  const cache = getLocalEdgeCache();
  if (!cache) return false;
  await Promise.allSettled([
    cache.delete(buildEdgeStatusCacheKey(appOrigin, 30)),
    cache.delete(buildEdgeStatusCacheKey(appOrigin, 90)),
  ]);
  return true;
}

export function getLocalEdgeCapabilities(env: Env): EdgeCapabilitiesSnapshot {
  return {
    emailProvider: getLocalEmailProvider(env),
    tencentBillingConfigured: Boolean(
      env.TENCENTCLOUD_BILLING_SECRET_ID?.trim() &&
        env.TENCENTCLOUD_BILLING_SECRET_KEY?.trim(),
    ),
    apnsConfigured: hasLocalApnsCredentials(env),
    oidcConfigured: Boolean(env.OIDC_CLIENT_SECRET?.trim()),
    edgeCacheAvailable: Boolean(getLocalEdgeCache()),
  };
}

export function canFederateToEdge(env: Env): boolean {
  return (
    env.RUNTIME_KIND === "gcp-cloud-run" &&
    Boolean(env.APP_ORIGIN?.trim() && env.PRIMARY_PROXY_SECRET?.trim())
  );
}

const edgeCapsCache = new WeakMap<
  Env,
  { caps: EdgeCapabilitiesSnapshot; expiresAtMs: number; staleUntilMs: number }
>();
const edgeCapsInFlight = new WeakMap<Env, Promise<EdgeCapabilitiesSnapshot | null>>();

export async function probeEdgeCapabilities(env: Env): Promise<EdgeCapabilitiesSnapshot | null> {
  if (!canFederateToEdge(env)) return null;
  const nowMs = Date.now();
  const cached = edgeCapsCache.get(env);
  if (cached && cached.expiresAtMs > nowMs) {
    return cached.caps;
  }
  const existingFlight = edgeCapsInFlight.get(env);
  if (existingFlight) {
    return existingFlight;
  }

  const runProbe = (async (): Promise<EdgeCapabilitiesSnapshot | null> => {
    const edgeOrigin = env.APP_ORIGIN.trim().replace(/\/$/, "");
    const authHeaders = {
      Authorization: `Bearer ${env.PRIMARY_PROXY_SECRET!.trim()}`,
      "X-OPL-Edge-Federation": "1",
      "X-OPL-Edge-Email-Relay": "1",
    };

    try {
      const resp = await fetch(`${edgeOrigin}/internal/edge-capability`, {
        method: "GET",
        headers: authHeaders,
        signal: AbortSignal.timeout(4000),
      });
      if (resp.ok) {
        const data = (await resp.json().catch(() => null)) as {
          ok?: boolean;
          capabilities?: EdgeCapabilitiesSnapshot;
        } | null;
        if (data?.ok && data.capabilities) {
          const ts = Date.now();
          edgeCapsCache.set(env, {
            caps: data.capabilities,
            expiresAtMs: ts + 60_000,
            staleUntilMs: ts + 600_000,
          });
          return data.capabilities;
        }
      } else if (resp.status === 404) {
        await resp.body?.cancel();
        const legacyResp = await fetch(`${edgeOrigin}/internal/edge-email`, {
          method: "GET",
          headers: authHeaders,
          signal: AbortSignal.timeout(3500),
        });
        if (legacyResp.ok) {
          const legacy = (await legacyResp.json().catch(() => null)) as {
            ok?: boolean;
            provider?: EdgeCapabilitiesSnapshot["emailProvider"];
          } | null;
          if (legacy?.ok && legacy.provider) {
            const fallbackCaps: EdgeCapabilitiesSnapshot = {
              emailProvider: legacy.provider,
              tencentBillingConfigured: false,
              apnsConfigured: false,
              oidcConfigured: true,
              edgeCacheAvailable: true,
            };
            const ts = Date.now();
            edgeCapsCache.set(env, {
              caps: fallbackCaps,
              expiresAtMs: ts + 30_000,
              staleUntilMs: ts + 300_000,
            });
            return fallbackCaps;
          }
        } else {
          await legacyResp.body?.cancel();
        }
      } else {
        await resp.body?.cancel();
      }
    } catch {
      // Fail-open if edge capability probe is unreachable
    }
    return cached?.caps ?? null;
  })().finally(() => {
    edgeCapsInFlight.delete(env);
  });

  edgeCapsInFlight.set(env, runProbe);
  return runProbe;
}

export async function peekOrRefreshEdgeCapabilities(
  env: Env,
  ctx?: ExecutionContext,
): Promise<EdgeCapabilitiesSnapshot | null> {
  if (!canFederateToEdge(env)) return null;
  const nowMs = Date.now();
  const cached = edgeCapsCache.get(env);
  if (cached && cached.expiresAtMs > nowMs) {
    return cached.caps;
  }
  if (cached && cached.staleUntilMs > nowMs) {
    const refreshPromise = probeEdgeCapabilities(env).catch(() => null);
    if (ctx && typeof ctx.waitUntil === "function") {
      ctx.waitUntil(refreshPromise);
    }
    return cached.caps;
  }
  return probeEdgeCapabilities(env);
}

export async function federateEmailViaEdge(
  env: Env,
  email: AlertSettings["email"],
  content: AlertMessageContent,
): Promise<{ status: "sent" | "partial" | "failed" | "skipped"; detail: string }> {
  const edgeOrigin = env.APP_ORIGIN.trim().replace(/\/$/, "");
  const headers = {
    Authorization: `Bearer ${env.PRIMARY_PROXY_SECRET!.trim()}`,
    "Content-Type": "application/json",
    "X-OPL-Edge-Federation": "1",
    "X-OPL-Edge-Email-Relay": "1",
  };
  try {
    let resp = await fetch(`${edgeOrigin}/internal/edge-capability`, {
      method: "POST",
      headers,
      body: JSON.stringify({ action: "send_email", email, content }),
      signal: AbortSignal.timeout(10_000),
    });
    if (resp.status === 404) {
      await resp.body?.cancel();
      resp = await fetch(`${edgeOrigin}/internal/edge-email`, {
        method: "POST",
        headers,
        body: JSON.stringify({ email, content }),
        signal: AbortSignal.timeout(10_000),
      });
    }
    if (!resp.ok) {
      await resp.body?.cancel();
      return { status: "failed", detail: `边缘邮件网关返回 HTTP ${resp.status}` };
    }
    const data = (await resp.json().catch(() => null)) as {
      ok?: boolean;
      status?: "sent" | "partial" | "failed" | "skipped";
      detail?: string;
    } | null;
    if (data?.ok && data.status && typeof data.detail === "string") {
      return { status: data.status, detail: data.detail };
    }
    return { status: "failed", detail: "边缘邮件网关响应格式无效" };
  } catch (err) {
    return {
      status: "failed",
      detail: err instanceof Error ? `边缘邮件网关请求失败: ${err.message}` : "边缘邮件网关请求失败",
    };
  }
}

export async function federateTencentBillingViaEdge(
  env: Env,
  nowIso: string,
  existing: TencentBillingSnapshot | null,
): Promise<TencentBillingSnapshot | null> {
  if (!canFederateToEdge(env)) return null;
  const edgeOrigin = env.APP_ORIGIN.trim().replace(/\/$/, "");
  try {
    const resp = await fetch(`${edgeOrigin}/internal/edge-capability`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.PRIMARY_PROXY_SECRET!.trim()}`,
        "Content-Type": "application/json",
        "X-OPL-Edge-Federation": "1",
      },
      body: JSON.stringify({
        action: "collect_tencent_billing",
        nowIso,
        existing,
      }),
      signal: AbortSignal.timeout(12_000),
    });
    if (!resp.ok) {
      await resp.body?.cancel();
      return null;
    }
    const data = (await resp.json().catch(() => null)) as {
      ok?: boolean;
      snapshot?: TencentBillingSnapshot;
    } | null;
    if (data?.ok && data.snapshot) {
      return data.snapshot;
    }
  } catch {
    // Fail-open so primary falls back to existing/baseline snapshot
  }
  return null;
}

export async function federateApnsViaEdge(
  env: Env,
  items: SealedApnsDeliveryItem[],
): Promise<{ status: "sent" | "failed" | "skipped"; targetSummary: string; detail: string } | null> {
  if (!canFederateToEdge(env)) return null;
  const edgeOrigin = env.APP_ORIGIN.trim().replace(/\/$/, "");
  try {
    const resp = await fetch(`${edgeOrigin}/internal/edge-capability`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.PRIMARY_PROXY_SECRET!.trim()}`,
        "Content-Type": "application/json",
        "X-OPL-Edge-Federation": "1",
      },
      body: JSON.stringify({ action: "send_apns", items }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!resp.ok) {
      await resp.body?.cancel();
      return null;
    }
    const data = (await resp.json().catch(() => null)) as {
      ok?: boolean;
      status?: "sent" | "failed" | "skipped";
      targetSummary?: string;
      detail?: string;
    } | null;
    if (data?.ok && data.status && typeof data.targetSummary === "string" && typeof data.detail === "string") {
      return { status: data.status, targetSummary: data.targetSummary, detail: data.detail };
    }
  } catch {
    // Fail-open
  }
  return null;
}

export async function federateEdgeCachePurge(env: Env): Promise<void> {
  if (!canFederateToEdge(env)) return;
  const edgeOrigin = env.APP_ORIGIN.trim().replace(/\/$/, "");
  try {
    const resp = await fetch(`${edgeOrigin}/internal/edge-capability`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.PRIMARY_PROXY_SECRET!.trim()}`,
        "Content-Type": "application/json",
        "X-OPL-Edge-Federation": "1",
      },
      body: JSON.stringify({ action: "purge_edge_cache" }),
      signal: AbortSignal.timeout(3500),
    });
    await resp.body?.cancel();
  } catch {
    // Best-effort edge cache invalidation
  }
}

export async function handleEdgeCapabilityRequest(request: Request, env: Env): Promise<Response> {
  const jsonHeaders = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "private, no-store",
    "X-OPL-Backend": "edge-capability",
  };
  const expectedSecret = env.PRIMARY_PROXY_SECRET?.trim() ?? "";
  if (!expectedSecret) {
    return new Response(JSON.stringify({ error: "proxy_secret_unconfigured" }), {
      status: 503,
      headers: jsonHeaders,
    });
  }
  const auth = request.headers.get("Authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!token || !(await timingSafeEqualStrings(token, expectedSecret))) {
    return new Response(JSON.stringify({ error: "unauthorized" }), {
      status: 401,
      headers: jsonHeaders,
    });
  }

  const method = request.method.toUpperCase();
  if (method === "GET") {
    const caps = getLocalEdgeCapabilities(env);
    return new Response(
      JSON.stringify({
        ok: true,
        provider: caps.emailProvider, // backward-compatible field
        capabilities: caps,
      }),
      { status: 200, headers: jsonHeaders },
    );
  }

  if (method !== "POST") {
    return new Response(JSON.stringify({ error: "method_not_allowed" }), {
      status: 405,
      headers: jsonHeaders,
    });
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return new Response(JSON.stringify({ error: "invalid_json" }), {
      status: 400,
      headers: jsonHeaders,
    });
  }

  const action = typeof body.action === "string" ? body.action : "send_email";

  if (action === "purge_edge_cache") {
    const purged = await purgeLocalEdgeStatusCache(env.APP_ORIGIN);
    return new Response(JSON.stringify({ ok: true, purged }), { status: 200, headers: jsonHeaders });
  }

  if (action === "collect_tencent_billing") {
    if (!env.TENCENTCLOUD_BILLING_SECRET_ID?.trim() || !env.TENCENTCLOUD_BILLING_SECRET_KEY?.trim()) {
      return new Response(JSON.stringify({ error: "tencent_billing_unconfigured_on_edge" }), {
        status: 404,
        headers: jsonHeaders,
      });
    }
    const nowIso = typeof body.nowIso === "string" && body.nowIso ? body.nowIso : new Date().toISOString();
    const existing =
      body.existing && typeof body.existing === "object"
        ? (body.existing as TencentBillingSnapshot)
        : null;
    const snapshot = await fetchLiveTencentBillingPayload(env, nowIso, existing);
    return new Response(JSON.stringify({ ok: true, snapshot }), {
      status: 200,
      headers: jsonHeaders,
    });
  }

  if (action === "send_apns") {
    if (!hasLocalApnsCredentials(env)) {
      return new Response(JSON.stringify({ error: "apns_unconfigured_on_edge" }), {
        status: 404,
        headers: jsonHeaders,
      });
    }
    const rawItems = Array.isArray(body.items) ? body.items : [];
    const items: SealedApnsDeliveryItem[] = rawItems
      .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
      .map((x) => ({
        name: String(x.name ?? "iPhone").slice(0, 60),
        apnsToken: String(x.apnsToken ?? "").trim().toLowerCase(),
        sandbox: Boolean(x.sandbox),
        encB64Url: String(x.encB64Url ?? ""),
        ctB64Url: String(x.ctB64Url ?? ""),
      }))
      .filter((x) => /^(?:[0-9a-f]{2}){16,256}$/.test(x.apnsToken) && x.encB64Url && x.ctB64Url);

    const res = await deliverLocalApnsSealedBatch(env, items);
    return new Response(JSON.stringify({ ok: true, ...res }), {
      status: 200,
      headers: jsonHeaders,
    });
  }

  if (action === "send_email") {
    const rawEmail = body.email as Partial<AlertSettings["email"]> | undefined;
    const rawContent = body.content as Partial<AlertMessageContent> | undefined;
    if (
      !rawEmail ||
      typeof rawEmail !== "object" ||
      !Array.isArray(rawEmail.recipients) ||
      !rawContent ||
      typeof rawContent !== "object" ||
      typeof rawContent.subject !== "string" ||
      typeof rawContent.bodyText !== "string" ||
      typeof rawContent.bodyHtml !== "string"
    ) {
      return new Response(JSON.stringify({ error: "invalid_payload" }), {
        status: 400,
        headers: jsonHeaders,
      });
    }
    const recipients = [
      ...new Set(
        rawEmail.recipients
          .map((x) => String(x).trim().toLowerCase())
          .filter((x) => EMAIL_ADDR_RE.test(x)),
      ),
    ];
    const fromAddressRaw = typeof rawEmail.fromAddress === "string" ? rawEmail.fromAddress.trim() : "";
    const fromAddress = EMAIL_ADDR_RE.test(fromAddressRaw)
      ? fromAddressRaw
      : env.ALERT_EMAIL_FROM?.trim() || INSTANCE_CONFIG.brand.defaultAlertFromAddress;
    const fromName =
      typeof rawEmail.fromName === "string" && rawEmail.fromName.trim()
        ? rawEmail.fromName.trim().slice(0, 80)
        : INSTANCE_CONFIG.brand.defaultAlertFromName;

    const replyToRaw = typeof rawContent.replyTo === "string" ? rawContent.replyTo.trim() : "";
    const sanitizedHeaders: Record<string, string> = {};
    if (rawContent.headers && typeof rawContent.headers === "object") {
      for (const [hk, hv] of Object.entries(rawContent.headers)) {
        if (/^[A-Za-z0-9-]+$/.test(hk) && typeof hv === "string" && hv.trim() && !/[\r\n]/.test(hv)) {
          sanitizedHeaders[hk] = hv.trim().slice(0, 240);
        }
      }
    }

    const content: AlertMessageContent = {
      eventType:
        rawContent.eventType === "incident_open" ||
        rawContent.eventType === "incident_resolved" ||
        rawContent.eventType === "test"
          ? rawContent.eventType
          : "incident_open",
      serviceId: typeof rawContent.serviceId === "string" ? rawContent.serviceId : null,
      title: typeof rawContent.title === "string" ? rawContent.title : rawContent.subject,
      subject: rawContent.subject,
      bodyText: rawContent.bodyText,
      bodyHtml: rawContent.bodyHtml,
      ...(EMAIL_ADDR_RE.test(replyToRaw) ? { replyTo: replyToRaw } : {}),
      ...(Object.keys(sanitizedHeaders).length > 0 ? { headers: sanitizedHeaders } : {}),
    };

    const delivery = await deliverLocalEmailChannel(
      env,
      { email: { enabled: true, fromAddress, fromName, recipients } },
      content,
    );
    return new Response(
      JSON.stringify({ ok: true, status: delivery.status, detail: delivery.detail }),
      { status: 200, headers: jsonHeaders },
    );
  }

  return new Response(JSON.stringify({ error: "unsupported_action" }), {
    status: 400,
    headers: jsonHeaders,
  });
}
