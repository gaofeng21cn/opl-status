import {
  getTenantVaultEntry,
  listAllTenantSpaces,
  resolveTenantTargetForSession,
  setTenantVaultEntry,
} from "../tenant/vault.ts";
import type {
  Env,
  HomeInfraLocalNode,
  HomeInfraPayload,
  HomeInfraStoredSnapshot,
  TenantCloudTargetItem,
  TenantCloudTargetsConfig,
  TenantSpaceRecord,
} from "../types.ts";
import { buildHomeInfraView, persistTenantHomeInfraSnapshot } from "./home-infra.ts";
import { jsonResponse, requireTenantSession } from "./http.ts";

export const VAULT_CLOUD_TARGETS_KEY = "home_infra:cloud_targets";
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
  opts: { skipAlertDispatch?: boolean } = {},
): Promise<void> {
  if (!cfg.targets || cfg.targets.length === 0) return;
  const nowIso = new Date(nowMs).toISOString();
  const probedNodes = await Promise.all(cfg.targets.map((t, idx) => probeSingleTarget(t, idx)));
  const existingSnap = await getTenantVaultEntry<HomeInfraStoredSnapshot>(
    env,
    space.tenantSub,
    "home_infra:snapshot",
    nowIso,
  );
  const hasFreshLanPush =
    existingSnap &&
    existingSnap.collectorHost !== "opl-cloud-probe" &&
    !existingSnap.collectorHost.endsWith("-workstation") &&
    Date.now() - Date.parse(existingSnap.receivedAt) < 15 * 60_000;

  const rttSamples = probedNodes.filter((n) => typeof n.latencyMs === "number");
  const avgRtt = rttSamples.reduce((s, n) => s + (n.latencyMs ?? 0), 0) / Math.max(1, rttSamples.length);

  let payload: HomeInfraPayload;
  if (hasFreshLanPush && existingSnap) {
    const nonCloudLocals = existingSnap.localNodes.filter((n) => !n.id.startsWith("cloud-"));
    payload = {
      ...existingSnap,
      collectedAt: nowIso,
      localNodes: [...nonCloudLocals, ...probedNodes],
    };
  } else {
    const okCount = probedNodes.filter((n) => n.ok).length;
    const gwNode: HomeInfraLocalNode = {
      id: "cloud-edge-gw",
      name: "云端定时探活网关",
      category: "gateway",
      ip: "Edge Cron (5m)",
      ok: okCount > 0,
      state: okCount === probedNodes.length ? "operational" : okCount > 0 ? "degraded" : "outage",
      latencyMs: avgRtt > 0 ? Math.round(avgRtt) : undefined,
      summary: `在线 ${okCount}/${probedNodes.length} 项私有服务`,
      metrics: { 巡检周期: "每 5 分钟自动探活", 在线率: `${okCount}/${probedNodes.length}` },
    };
    payload = {
      collectorHost: "opl-cloud-probe",
      collectedAt: nowIso,
      wan: {
        status: okCount > 0 ? "online" : "offline",
        downloadMbps: null,
        uploadMbps: null,
        latencyMs: avgRtt > 0 ? Math.round(avgRtt * 10) / 10 : null,
        clients: probedNodes.length,
        source: "Cloud HTTPS Probe",
      },
      localNodes: [gwNode, ...probedNodes],
      sites: [
        {
          id: "primary-home",
          name: cfg.siteName || "我的私有服务空间",
          model: "Zero-Agent Cloud Probe",
          connected: okCount > 0,
          state: okCount === probedNodes.length ? "operational" : okCount > 0 ? "degraded" : "outage",
          deviceTotal: probedNodes.length,
          deviceOnline: okCount,
          wanSummary: `零探针云端巡检 · ${okCount}/${probedNodes.length} 在线`,
          coreDevices: [],
          devices: [],
        },
      ],
      backups: [],
    };
  }

  await persistTenantHomeInfraSnapshot(
    env,
    { tenantSub: space.tenantSub, tenantEmail: space.tenantEmail, space },
    payload,
    nowMs,
    opts,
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
  }
  const homeInfra = await buildHomeInfraView(env, nowMs, auth.session);
  return jsonResponse({ ok: true, cloudTargets: cfg, homeInfra });
}
