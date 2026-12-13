import {
  getTenantVaultEntry,
  listAllTenantSpaces,
  resolveTenantTargetForSession,
  setTenantVaultEntry,
} from "../tenant/vault.ts";
import type {
  Env,
  HomeInfraLocalNode,
  TenantCloudTargetItem,
  TenantCloudTargetsConfig,
  TenantSpaceRecord,
} from "../types.ts";
import {
  buildHomeInfraView,
  clearCloudTargetsProbeResult,
  persistCloudTargetsProbeResult,
  VAULT_CLOUD_TARGETS_KEY,
} from "./home-infra.ts";
import { jsonResponse, requireTenantSession } from "./http.ts";

export { VAULT_CLOUD_TARGETS_KEY };
const CLOUD_TARGETS_TTL_SEC = 365 * 86_400;

export function isSafePublicProbeUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) return false;
  if (host === "::1" || host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd")) return false;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 192 && b === 168) ||
      a >= 224
    ) {
      return false;
    }
  }
  return true;
}

async function probeSingleTarget(item: TenantCloudTargetItem, idx: number): Promise<HomeInfraLocalNode> {
  const t0 = Date.now();
  let ok = false;
  let latencyMs: number | undefined;
  let detail = "探测超时";
  let hostLabel = item.url;
  try {
    hostLabel = new URL(item.url).host;
    const resp = await fetch(item.url, {
      method: "GET",
      redirect: "follow",
      headers: { "User-Agent": "opl-status-private-space-probe/1.0" },
      signal: AbortSignal.timeout(6000),
    });
    latencyMs = Math.max(1, Date.now() - t0);
    ok = resp.status >= 200 && resp.status < 400;
    detail = `HTTP ${resp.status}`;
    await resp.body?.cancel();
  } catch (err) {
    detail = err instanceof Error ? err.message.slice(0, 48) : "连接失败";
  }
  const slug = item.name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || `svc-${idx + 1}`;
  return {
    id: `cloud-${idx + 1}-${slug}`.slice(0, 48),
    name: item.name,
    category: item.category || "service",
    ip: hostLabel,
    ok,
    state: ok ? "operational" : "outage",
    latencyMs,
    summary: `${detail}${typeof latencyMs === "number" ? ` · ${latencyMs}ms` : ""}`,
    metrics: { 探测地址: item.url, 响应状态: detail },
  };
}

export async function runCloudTargetsProbeForSpace(
  env: Env,
  space: TenantSpaceRecord,
  cfg: TenantCloudTargetsConfig,
  nowMs: number,
  _opts: { skipAlertDispatch?: boolean } = {},
): Promise<void> {
  if (!cfg.targets || cfg.targets.length === 0) {
    await clearCloudTargetsProbeResult(env, space.tenantSub, nowMs);
    return;
  }
  const nowIso = new Date(nowMs).toISOString();
  const probedNodes = await Promise.all(cfg.targets.map((t, idx) => probeSingleTarget(t, idx)));
  await persistCloudTargetsProbeResult(
    env,
    { tenantSub: space.tenantSub, tenantEmail: space.tenantEmail, space },
    {
      probedAt: nowIso,
      siteName: cfg.siteName || "我的私有服务空间",
      nodes: probedNodes,
    },
    nowMs,
  );
}

export async function evaluateAllTenantCloudTargets(env: Env, nowMs: number): Promise<void> {
  const nowIso = new Date(nowMs).toISOString();
  const spaces = await listAllTenantSpaces(env.DB);
  for (const space of spaces) {
    const cfg = await getTenantVaultEntry<TenantCloudTargetsConfig>(
      env,
      space.tenantSub,
      VAULT_CLOUD_TARGETS_KEY,
      nowIso,
    );
    if (cfg && Array.isArray(cfg.targets) && cfg.targets.length > 0) {
      await runCloudTargetsProbeForSpace(env, space, cfg, nowMs);
    }
  }
}

export async function handlePutTenantCloudTargets(request: Request, env: Env): Promise<Response> {
  const auth = await requireTenantSession(request, env, { sameOrigin: true });
  if (!auth.ok) return auth.response;

  let body: { siteName?: string; targets?: Array<{ name?: string; url?: string; category?: string }> };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return jsonResponse({ error: "invalid_json" }, 400);
  }

  const rawTargets = Array.isArray(body.targets) ? body.targets.slice(0, 12) : [];
  const normalizedTargets: TenantCloudTargetItem[] = [];
  for (const item of rawTargets) {
    const url = String(item?.url ?? "").trim();
    if (!url) continue;
    if (!isSafePublicProbeUrl(url)) {
      return jsonResponse(
        {
          error: "unsafe_or_private_url",
          message: `云端零探针模式仅支持公网可达的 HTTP/HTTPS 地址（内网地址请使用下方局域网探针上报）：${url}`,
        },
        400,
      );
    }
    const fallbackName = new URL(url).hostname;
    const name = String(item?.name ?? "").trim().slice(0, 48) || fallbackName;
    normalizedTargets.push({
      name,
      url,
      category:
        item?.category === "nas" ||
        item?.category === "pve" ||
        item?.category === "router" ||
        item?.category === "gateway" ||
        item?.category === "power"
          ? item.category
          : "service",
    });
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const target = await resolveTenantTargetForSession(env, auth.session, nowIso);
  const cfg: TenantCloudTargetsConfig = {
    siteName: String(body.siteName ?? "").trim().slice(0, 48) || `${auth.session.email.split("@")[0]} 的私有空间`,
    targets: normalizedTargets,
    updatedAt: nowIso,
  };

  await setTenantVaultEntry(env, target.tenantSub, VAULT_CLOUD_TARGETS_KEY, cfg, CLOUD_TARGETS_TTL_SEC, nowMs);
  if (normalizedTargets.length > 0) {
    await runCloudTargetsProbeForSpace(env, target.space, cfg, nowMs, { skipAlertDispatch: true });
  } else {
    await clearCloudTargetsProbeResult(env, target.tenantSub, nowMs);
  }
  const homeInfra = await buildHomeInfraView(env, nowMs, auth.session);
  return jsonResponse({ ok: true, cloudTargets: cfg, homeInfra });
}
