import { invalidateStatusCache } from "../storage.ts";
import {
  buildTenantSpaceView,
  createTenantIngestToken,
  ensureTenantSpace,
  getTenantVaultEntry,
  resolveTenantTargetForSession,
  revokeTenantIngestToken,
  setTenantVaultEntry,
} from "../tenant/vault.ts";
import type { Env, HomeInfraPayload, PrivateTopologyOverride } from "../types.ts";
import { buildHomeInfraView, persistTenantHomeInfraSnapshot } from "./home-infra.ts";
import { jsonResponse, requireTenantSession } from "./http.ts";

const TENANT_TOPOLOGY_TTL_SEC = 365 * 86_400;

export function buildDemoHomeInfraPayload(tenantEmail: string, nowIso: string): HomeInfraPayload {
  const shortOwner = (tenantEmail.split("@")[0] || "member").slice(0, 24);
  return {
    collectorHost: `${shortOwner}-workstation`,
    collectedAt: nowIso,
    wan: {
      status: "online",
      downloadMbps: null,
      uploadMbps: null,
      latencyMs: 9.4,
      clients: 4,
      source: "Demo Preview",
    },
    localNodes: [
      {
        id: "demo-lan-gw",
        name: "局域网默认网关",
        category: "gateway",
        ip: "192.0.2.1",
        ok: true,
        state: "operational",
        latencyMs: 0.8,
        summary: "示例默认路由网关 · 0.8ms",
        metrics: {
          网关地址: "192.0.2.1",
          上联延迟: "9.4ms",
        },
      },
      {
        id: "demo-workstation",
        name: `${shortOwner} 主力工作站`,
        category: "pve",
        ip: "192.0.2.12",
        ok: true,
        state: "operational",
        latencyMs: 0.1,
        summary: "CPU 14.2% · 内存 31% · 磁盘 42%",
        metrics: {
          角色: "主采集节点（示例数据）",
          CPU负载: "1.12 / 0.96 / 0.84",
          内存: "19968 / 65536 MiB (31%)",
          根磁盘: "42.0%",
        },
      },
      {
        id: "demo-nas",
        name: "团队 / 个人 NAS 存储",
        category: "nas",
        ip: "192.0.2.10",
        ok: true,
        state: "operational",
        latencyMs: 1.3,
        summary: "TCP :5000 在线 · 1.3ms",
        metrics: {
          探测目标: "192.0.2.10:5000",
          状态: "示例存储节点在线",
        },
      },
    ],
    sites: [
      {
        id: "primary-home",
        name: `${shortOwner} 私有空间（示例预览）`,
        model: "Auto-Discovered Topology",
        connected: true,
        state: "operational",
        deviceTotal: 3,
        deviceOnline: 3,
        wanSummary: "示例预览 · 保存云端探活地址或启动内网探针后自动替换为真实数据",
        coreDevices: [],
        devices: [],
      },
    ],
    backups: [
      {
        name: "每日增量备份归档（示例）",
        ok: true,
        ageHours: 3.5,
        sizeBytes: 4_294_967_296,
        latestFile: "archive-latest.tar.zst",
        detail: "最近更新 3.5h 前（阈值 26h）",
      },
    ],
    pveHosts: [
      {
        id: "demo-workstation",
        nodeId: "demo-workstation",
        hostName: `${shortOwner}-workstation`,
        displayName: `${shortOwner} 主力工作站`,
        roleLabel: "主采集节点",
        ip: "192.0.2.12",
        isCollector: true,
        ok: true,
        state: "operational",
        load1: 1.12,
        load5: 0.96,
        load15: 0.84,
        cpuPct: 14.2,
        memTotalMib: 65536,
        memAvailMib: 45568,
        diskUsedPct: 42.0,
        tempC: 46.5,
        uptimeSec: 432_000,
      },
    ],
  };
}

export async function handleCreateTenantDemoSnapshot(request: Request, env: Env): Promise<Response> {
  const auth = await requireTenantSession(request, env, { sameOrigin: true });
  if (!auth.ok) return auth.response;
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const target = await resolveTenantTargetForSession(env, auth.session, nowIso);
  const demoPayload = buildDemoHomeInfraPayload(target.tenantEmail, nowIso);
  await persistTenantHomeInfraSnapshot(env, target, demoPayload, nowMs, { skipAlertDispatch: true });
  const homeInfra = await buildHomeInfraView(env, nowMs, auth.session);
  return jsonResponse({
    ok: true,
    demo: true,
    homeInfra,
  });
}

export async function handleGetTenantSpace(request: Request, env: Env): Promise<Response> {
  const auth = await requireTenantSession(request, env);
  if (!auth.ok) return auth.response;
  const nowIso = new Date().toISOString();
  const space = await buildTenantSpaceView(env, auth.session, nowIso);
  const topologyConfig = await getTenantVaultEntry<PrivateTopologyOverride>(
    env,
    auth.session.sub,
    "home_infra:topology",
    nowIso,
  );
  return jsonResponse({
    ok: true,
    space,
    hasCustomTopology: Boolean(topologyConfig),
  });
}

export async function handleUpdateTenantSpace(request: Request, env: Env): Promise<Response> {
  const auth = await requireTenantSession(request, env, { sameOrigin: true });
  if (!auth.ok) return auth.response;
  let body: {
    displayName?: string;
    staleThresholdMinutes?: number;
    autocastStaleMinutes?: number;
    alertsEnabled?: boolean;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return jsonResponse({ error: "invalid_json" }, 400);
  }
  const nowIso = new Date().toISOString();
  await ensureTenantSpace(
    env,
    {
      tenantSub: auth.session.sub,
      tenantEmail: auth.session.email,
      displayName: body.displayName,
      staleThresholdMinutes: body.staleThresholdMinutes,
      autocastStaleMinutes: body.autocastStaleMinutes,
      alertsEnabled: body.alertsEnabled,
    },
    nowIso,
  );
  invalidateStatusCache(env.DB);
  const space = await buildTenantSpaceView(env, auth.session, nowIso);
  return jsonResponse({ ok: true, space });
}

export async function handleCreateTenantToken(request: Request, env: Env): Promise<Response> {
  const auth = await requireTenantSession(request, env, { sameOrigin: true });
  if (!auth.ok) return auth.response;
  let body: { label?: string; scopes?: string[] | string } = {};
  try {
    body = (await request.json().catch(() => ({}))) as typeof body;
  } catch {
    body = {};
  }
  const nowIso = new Date().toISOString();
  const created = await createTenantIngestToken(
    env,
    {
      tenantSub: auth.session.sub,
      tenantEmail: auth.session.email,
      label: body.label,
      scopes: body.scopes,
    },
    nowIso,
  );
  const space = await buildTenantSpaceView(env, auth.session, nowIso);
  return jsonResponse({
    ok: true,
    token: created.token,
    tokenInfo: created.info,
    space,
  });
}

export async function handleDeleteTenantToken(request: Request, env: Env): Promise<Response> {
  const auth = await requireTenantSession(request, env, { sameOrigin: true });
  if (!auth.ok) return auth.response;
  const url = new URL(request.url);
  let tokenId = url.searchParams.get("id")?.trim() ?? "";
  if (!tokenId) {
    const body = (await request.json().catch(() => ({}))) as { id?: string };
    tokenId = String(body.id ?? "").trim();
  }
  if (!tokenId) {
    return jsonResponse({ error: "missing_token_id" }, 400);
  }
  const deleted = await revokeTenantIngestToken(env.DB, auth.session.sub, tokenId);
  const space = await buildTenantSpaceView(env, auth.session, new Date().toISOString());
  return jsonResponse({ ok: true, deleted, space });
}

export async function handlePutTenantTopology(request: Request, env: Env): Promise<Response> {
  const auth = await requireTenantSession(request, env, { sameOrigin: true });
  if (!auth.ok) return auth.response;
  let body: { topologyConfig?: PrivateTopologyOverride | null };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return jsonResponse({ error: "invalid_json" }, 400);
  }
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  await ensureTenantSpace(
    env,
    { tenantSub: auth.session.sub, tenantEmail: auth.session.email },
    nowIso,
  );
  if (body.topologyConfig === null) {
    await env.DB.prepare(
      `DELETE FROM tenant_vault_entries WHERE tenant_sub = ?1 AND entry_key = 'home_infra:topology'`,
    )
      .bind(auth.session.sub)
      .run();
    return jsonResponse({ ok: true, cleared: true });
  }
  if (!body.topologyConfig || typeof body.topologyConfig !== "object") {
    return jsonResponse({ error: "invalid_topology_config" }, 400);
  }
  const storageMode = await setTenantVaultEntry(
    env,
    auth.session.sub,
    "home_infra:topology",
    body.topologyConfig,
    TENANT_TOPOLOGY_TTL_SEC,
    nowMs,
  );
  return jsonResponse({ ok: true, storageMode });
}
