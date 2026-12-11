import { sendOwnerOnlyHomeInfraAlert } from "../alerts/dispatcher.ts";
import { getHomeInfraOwnerEmail } from "../auth/oidc.ts";
import { INSTANCE_CONFIG } from "../catalog.ts";
import { invalidateStatusCache } from "../storage.ts";
import {
  listSharedSpaceAdminEmails,
  slugFromSharedSpaceVaultSub,
} from "../tenant/shared-spaces.ts";
import {
  authenticateTenantIngestRequest,
  buildTenantSpaceView,
  ensureTenantSpace,
  getTenantVaultEntry,
  listAllTenantSpaces,
  maybeMigrateLegacyKeysForTenant,
  resolveTenantTargetForSession,
  setTenantVaultEntry,
} from "../tenant/vault.ts";
import type {
  Env,
  HealthState,
  HomeInfraDeadmanEvent,
  HomeInfraDeadmanState,
  HomeInfraHistoryDay,
  HomeInfraPayload,
  HomeInfraStoredSnapshot,
  HomeInfraView,
  PrivateTopologyOverride,
  TenantSpaceRecord,
  UserSession,
} from "../types.ts";
import { jsonResponse, requireTenantSession } from "./http.ts";

const VAULT_SNAPSHOT_KEY = "home_infra:snapshot";
const VAULT_HISTORY_KEY = "home_infra:history";
const VAULT_DEADMAN_KEY = "home_infra:deadman";
const VAULT_TOPOLOGY_KEY = "home_infra:topology";

const HOME_INFRA_SNAPSHOT_TTL_SEC = 30 * 86_400;
const HOME_INFRA_HISTORY_TTL_SEC = 45 * 86_400;
const HOME_INFRA_TOPOLOGY_TTL_SEC = 365 * 86_400;

function defaultHomeInfraDeadman(): HomeInfraDeadmanState {
  return {
    status: "idle",
    staleSince: null,
    lastAlertAt: null,
    lastRecoveryAt: null,
    recentEvents: [],
  };
}

function appendDeadmanEvent(
  events: HomeInfraDeadmanEvent[],
  ev: HomeInfraDeadmanEvent,
): HomeInfraDeadmanEvent[] {
  return [ev, ...events].slice(0, 20);
}

function deriveHomeInfraState(payload: HomeInfraPayload): HealthState {
  const criticalIds = new Set<string>(
    Array.isArray(payload.criticalNodeIds) && payload.criticalNodeIds.length > 0
      ? payload.criticalNodeIds
      : INSTANCE_CONFIG.homeInfra.criticalNodeIds,
  );
  const nonFriendSites = payload.sites.filter((s) => !s.managedFriend);
  const homeSite = nonFriendSites.find((s) => /home/i.test(s.id) || /home/i.test(s.name));
  if (homeSite && !homeSite.connected) {
    return "outage";
  }
  for (const node of payload.localNodes) {
    if (criticalIds.has(node.id) && !node.ok) {
      return "outage";
    }
  }
  const hasDegradedNode = payload.localNodes.some((n) => !n.ok || n.state !== "operational");
  const hasDegradedSite = nonFriendSites.some((s) => !s.connected || s.state !== "operational");
  const hasDegradedBackup = payload.backups.some((b) => !b.ok);
  if (hasDegradedNode || hasDegradedSite || hasDegradedBackup) {
    return "degraded";
  }
  return "operational";
}

function updateHomeInfraHistory(
  history: HomeInfraHistoryDay[],
  dayUtc: string,
  bucket: "ok" | "degraded" | "offline",
): HomeInfraHistoryDay[] {
  const map = new Map<string, HomeInfraHistoryDay>(history.map((d) => [d.dayUtc, { ...d }]));
  const row = map.get(dayUtc) ?? {
    dayUtc,
    totalTicks: 0,
    okTicks: 0,
    degradedTicks: 0,
    offlineTicks: 0,
  };
  row.totalTicks += 1;
  if (bucket === "ok") row.okTicks += 1;
  else if (bucket === "degraded") row.degradedTicks += 1;
  else row.offlineTicks += 1;
  map.set(dayUtc, row);
  return [...map.values()].sort((a, b) => a.dayUtc.localeCompare(b.dayUtc)).slice(-30);
}

async function resolveFallbackSingleTenant(
  env: Env,
  nowIso: string,
): Promise<{ tenantSub: string; tenantEmail: string; space: TenantSpaceRecord }> {
  const spaces = await listAllTenantSpaces(env.DB);
  if (spaces[0]) {
    return {
      tenantSub: spaces[0].tenantSub,
      tenantEmail: spaces[0].tenantEmail,
      space: spaces[0],
    };
  }
  const ownerEmail = getHomeInfraOwnerEmail(env) || "owner@example.com";
  const tenantSub = env.HOME_INFRA_OWNER_SUB?.trim() || `email:${ownerEmail}`;
  await maybeMigrateLegacyKeysForTenant(env, tenantSub, ownerEmail, nowIso);
  const space = await ensureTenantSpace(env, { tenantSub, tenantEmail: ownerEmail }, nowIso);
  return { tenantSub, tenantEmail: ownerEmail, space };
}

export async function dispatchSpaceHomeInfraAlert(
  env: Env,
  tenantSub: string,
  fallbackEmail: string,
  opts: Parameters<typeof sendOwnerOnlyHomeInfraAlert>[2],
): Promise<{ status: "sent" | "partial" | "failed" | "skipped"; detail: string }> {
  const sharedSlug = slugFromSharedSpaceVaultSub(tenantSub);
  if (!sharedSlug) {
    return sendOwnerOnlyHomeInfraAlert(env, fallbackEmail, opts);
  }
  const adminEmails = await listSharedSpaceAdminEmails(env.DB, sharedSlug);
  if (adminEmails.length === 0) {
    return { status: "skipped", detail: "该共享空间暂无有效管理员收件邮箱" };
  }
  const perAdmin = await Promise.all(
    adminEmails.map((em) => sendOwnerOnlyHomeInfraAlert(env, em, opts)),
  );
  const sentCount = perAdmin.filter((r) => r.status === "sent").length;
  const status =
    sentCount === perAdmin.length
      ? "sent"
      : sentCount > 0
        ? "partial"
        : perAdmin.every((r) => r.status === "skipped")
          ? "skipped"
          : "failed";
  return {
    status,
    detail: perAdmin.map((r, i) => `${adminEmails[i]}: ${r.detail}`).join("; ").slice(0, 300),
  };
}

export async function recordSpaceTestAlertEvent(
  env: Env,
  tenantSub: string,
  summary: string,
  result: { status: "sent" | "partial" | "failed" | "skipped"; detail: string },
  nowMs: number,
): Promise<HomeInfraDeadmanState> {
  const nowIso = new Date(nowMs).toISOString();
  const prev =
    (await getTenantVaultEntry<HomeInfraDeadmanState>(env, tenantSub, VAULT_DEADMAN_KEY, nowIso)) ??
    defaultHomeInfraDeadman();
  const next: HomeInfraDeadmanState = {
    ...prev,
    recentEvents: appendDeadmanEvent(prev.recentEvents, {
      at: nowIso,
      kind: "test",
      status: result.status,
      summary,
      detail: result.detail,
    }),
  };
  await setTenantVaultEntry(env, tenantSub, VAULT_DEADMAN_KEY, next, HOME_INFRA_HISTORY_TTL_SEC, nowMs);
  return next;
}

export async function buildHomeInfraViewForVaultTarget(
  env: Env,
  nowMs: number,
  targetInput: { tenantSub: string; tenantEmail: string; displayName?: string },
  opts: { includeTokens?: boolean } = {},
): Promise<HomeInfraView> {
  const nowIso = new Date(nowMs).toISOString();
  const space = await ensureTenantSpace(
    env,
    {
      tenantSub: targetInput.tenantSub,
      tenantEmail: targetInput.tenantEmail,
      displayName: targetInput.displayName,
    },
    nowIso,
  );
  const includeTokens = opts.includeTokens !== false;
  const [rawSnap, historyRaw, deadmanRaw, savedTopology, tenantSpace, cloudTargets] = await Promise.all([
    getTenantVaultEntry<HomeInfraStoredSnapshot>(env, targetInput.tenantSub, VAULT_SNAPSHOT_KEY, nowIso),
    getTenantVaultEntry<HomeInfraHistoryDay[]>(env, targetInput.tenantSub, VAULT_HISTORY_KEY, nowIso),
    getTenantVaultEntry<HomeInfraDeadmanState>(env, targetInput.tenantSub, VAULT_DEADMAN_KEY, nowIso),
    getTenantVaultEntry<PrivateTopologyOverride>(env, targetInput.tenantSub, VAULT_TOPOLOGY_KEY, nowIso),
    includeTokens
      ? buildTenantSpaceView(env, { sub: targetInput.tenantSub, email: targetInput.tenantEmail }, nowIso)
      : Promise.resolve(undefined),
    includeTokens
      ? getTenantVaultEntry<HomeInfraView["cloudTargets"]>(env, targetInput.tenantSub, "home_infra:cloud_targets", nowIso)
      : Promise.resolve(null),
  ]);

  const snapshot: HomeInfraStoredSnapshot | null = rawSnap
    ? {
        ...rawSnap,
        ...(rawSnap.topologyConfig || !savedTopology ? {} : { topologyConfig: savedTopology }),
      }
    : null;

  const staleThreshold = space.staleThresholdMinutes || INSTANCE_CONFIG.homeInfra.staleThresholdMinutes;
  const deadman = deadmanRaw ?? defaultHomeInfraDeadman();
  const history = Array.isArray(historyRaw) ? historyRaw : [];
  let staleMinutes: number | null = null;
  if (snapshot?.receivedAt) {
    const diffMs = nowMs - Date.parse(snapshot.receivedAt);
    if (Number.isFinite(diffMs)) {
      staleMinutes = Math.max(0, Math.round((diffMs / 60_000) * 10) / 10);
    }
  }
  const isStale = staleMinutes !== null && staleMinutes >= staleThreshold;
  const overallState: HealthState = !snapshot
    ? "unknown"
    : isStale || deadman.status === "stale"
      ? "outage"
      : snapshot.derivedState;

  return {
    tenantSub: targetInput.tenantSub,
    ownerEmail: targetInput.tenantEmail,
    staleThresholdMinutes: staleThreshold,
    staleMinutes,
    isStale,
    overallState,
    snapshot,
    history,
    deadman,
    ...(tenantSpace ? { tenantSpace } : {}),
    cloudTargets: cloudTargets ?? null,
  };
}

export async function buildHomeInfraView(
  env: Env,
  nowMs: number,
  session?: Pick<UserSession, "sub" | "email"> | null,
): Promise<HomeInfraView> {
  const nowIso = new Date(nowMs).toISOString();
  const target = session
    ? await resolveTenantTargetForSession(env, session, nowIso)
    : await resolveFallbackSingleTenant(env, nowIso);
  return buildHomeInfraViewForVaultTarget(env, nowMs, target);
}

export async function persistTenantHomeInfraSnapshot(
  env: Env,
  target: { tenantSub: string; tenantEmail: string; space: TenantSpaceRecord },
  body: HomeInfraPayload,
  nowMs = Date.now(),
  opts: { skipAlertDispatch?: boolean } = {},
): Promise<{
  stored: HomeInfraStoredSnapshot;
  storageMode: "d1" | "memory_fallback";
}> {
  const nowIso = new Date(nowMs).toISOString();
  const [historyRaw, deadmanRaw, savedTopology] = await Promise.all([
    getTenantVaultEntry<HomeInfraHistoryDay[]>(env, target.tenantSub, VAULT_HISTORY_KEY, nowIso),
    getTenantVaultEntry<HomeInfraDeadmanState>(env, target.tenantSub, VAULT_DEADMAN_KEY, nowIso),
    getTenantVaultEntry<PrivateTopologyOverride>(env, target.tenantSub, VAULT_TOPOLOGY_KEY, nowIso),
  ]);

  const effectiveTopology =
    body.topologyConfig && typeof body.topologyConfig === "object"
      ? body.topologyConfig
      : savedTopology ?? undefined;

  const normalized: HomeInfraStoredSnapshot = {
    collectorHost: body.collectorHost.trim().slice(0, 80),
    collectedAt: body.collectedAt || nowIso,
    receivedAt: nowIso,
    wan: body.wan,
    localNodes: body.localNodes,
    sites: body.sites,
    backups: Array.isArray(body.backups) ? body.backups : [],
    pveHosts: Array.isArray(body.pveHosts) ? body.pveHosts : undefined,
    criticalNodeIds: Array.isArray(body.criticalNodeIds) ? body.criticalNodeIds : undefined,
    ...(effectiveTopology ? { topologyConfig: effectiveTopology } : {}),
    collector: body.collector,
    derivedState: deriveHomeInfraState(body),
  };

  const bucket: "ok" | "degraded" | "offline" =
    normalized.derivedState === "operational"
      ? "ok"
      : normalized.derivedState === "outage"
        ? "offline"
        : "degraded";
  const nextHistory = updateHomeInfraHistory(
    Array.isArray(historyRaw) ? historyRaw : [],
    nowIso.slice(0, 10),
    bucket,
  );

  let nextDeadman: HomeInfraDeadmanState = deadmanRaw ?? defaultHomeInfraDeadman();
  if (nextDeadman.status === "stale") {
    let alertRes: { status: "sent" | "partial" | "failed" | "skipped"; detail: string } = {
      status: "skipped",
      detail: "恢复通知未投递",
    };
    if (!opts.skipAlertDispatch && target.space.alertsEnabled) {
      try {
        alertRes = await dispatchSpaceHomeInfraAlert(env, target.tenantSub, target.tenantEmail, {
          kind: "recovered",
          subject: "[恢复] 私有网络与存储基础设施心跳已恢复 - OPL Status",
          title: "私有网络与存储基础设施心跳恢复",
          summary: `采集节点 ${normalized.collectorHost} 已恢复正常心跳推送，多站点探针当前状态：${normalized.derivedState}。`,
          details: [
            `原失联起点：${nextDeadman.staleSince ?? "未知"}`,
            `恢复时间：${nowIso}`,
            `站点与本地节点数：${normalized.sites.length} 站点 / ${normalized.localNodes.length} 本地节点`,
          ],
          occurredAt: nowIso,
        });
      } catch {
        alertRes = { status: "failed", detail: "恢复通知发送异常" };
      }
    }
    nextDeadman = {
      status: "ok",
      staleSince: null,
      lastAlertAt: nextDeadman.lastAlertAt,
      lastRecoveryAt: nowIso,
      recentEvents: appendDeadmanEvent(nextDeadman.recentEvents, {
        at: nowIso,
        kind: "recovered",
        status: alertRes.status,
        summary: `${normalized.collectorHost} 心跳恢复`,
        detail: alertRes.detail,
      }),
    };
  } else {
    nextDeadman = {
      ...nextDeadman,
      status: "ok",
      staleSince: null,
    };
  }

  const writes: Array<Promise<"d1" | "memory_fallback">> = [
    setTenantVaultEntry(env, target.tenantSub, VAULT_SNAPSHOT_KEY, normalized, HOME_INFRA_SNAPSHOT_TTL_SEC, nowMs),
    setTenantVaultEntry(env, target.tenantSub, VAULT_HISTORY_KEY, nextHistory, HOME_INFRA_HISTORY_TTL_SEC, nowMs),
    setTenantVaultEntry(env, target.tenantSub, VAULT_DEADMAN_KEY, nextDeadman, HOME_INFRA_HISTORY_TTL_SEC, nowMs),
  ];
  if (body.topologyConfig && typeof body.topologyConfig === "object") {
    writes.push(
      setTenantVaultEntry(
        env,
        target.tenantSub,
        VAULT_TOPOLOGY_KEY,
        body.topologyConfig,
        HOME_INFRA_TOPOLOGY_TTL_SEC,
        nowMs,
      ),
    );
  }
  const modes = await Promise.all(writes);
  const storageMode = modes.includes("memory_fallback") ? "memory_fallback" : "d1";
  invalidateStatusCache(env.DB);
  return { stored: normalized, storageMode };
}

export async function handleIngestHomeInfra(request: Request, env: Env): Promise<Response> {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const auth = await authenticateTenantIngestRequest(request, env, "home_infra", nowIso);
  if (!auth.ok) {
    return jsonResponse({ error: auth.error }, auth.status);
  }

  let body: HomeInfraPayload;
  try {
    body = (await request.json()) as HomeInfraPayload;
  } catch {
    return jsonResponse({ error: "invalid_json" }, 400);
  }
  if (
    !body ||
    typeof body.collectorHost !== "string" ||
    !body.collectorHost.trim() ||
    typeof body.collectedAt !== "string" ||
    !Array.isArray(body.localNodes) ||
    !Array.isArray(body.sites)
  ) {
    return jsonResponse({ error: "missing_required_fields" }, 400);
  }

  const res = await persistTenantHomeInfraSnapshot(env, auth, body, nowMs);
  return jsonResponse({
    ok: true,
    tenantSub: auth.tenantSub,
    collectorHost: res.stored.collectorHost,
    derivedState: res.stored.derivedState,
    receivedAt: nowIso,
    storageMode: res.storageMode,
  });
}

async function evaluateSingleTenantHomeInfraDeadman(
  env: Env,
  space: TenantSpaceRecord,
  nowMs: number,
  nowIso: string,
): Promise<void> {
  const snapshot = await getTenantVaultEntry<HomeInfraStoredSnapshot>(
    env,
    space.tenantSub,
    VAULT_SNAPSHOT_KEY,
    nowIso,
  );
  if (!snapshot?.receivedAt) return;

  const staleThreshold = space.staleThresholdMinutes || INSTANCE_CONFIG.homeInfra.staleThresholdMinutes;
  const staleMs = nowMs - Date.parse(snapshot.receivedAt);
  if (!Number.isFinite(staleMs) || staleMs < staleThreshold * 60_000) return;

  const [historyRaw, deadmanRaw] = await Promise.all([
    getTenantVaultEntry<HomeInfraHistoryDay[]>(env, space.tenantSub, VAULT_HISTORY_KEY, nowIso),
    getTenantVaultEntry<HomeInfraDeadmanState>(env, space.tenantSub, VAULT_DEADMAN_KEY, nowIso),
  ]);

  const nextHistory = updateHomeInfraHistory(
    Array.isArray(historyRaw) ? historyRaw : [],
    nowIso.slice(0, 10),
    "offline",
  );
  await setTenantVaultEntry(env, space.tenantSub, VAULT_HISTORY_KEY, nextHistory, HOME_INFRA_HISTORY_TTL_SEC, nowMs);

  const deadman = deadmanRaw ?? defaultHomeInfraDeadman();
  if (deadman.status === "stale") return;

  const staleMin = Math.round(staleMs / 60_000);
  let alertRes: { status: "sent" | "partial" | "failed" | "skipped"; detail: string } = {
    status: "skipped",
    detail: space.alertsEnabled ? "死信邮件通道未启用" : "租户已关闭私有死信告警",
  };
  if (space.alertsEnabled) {
    try {
      alertRes = await dispatchSpaceHomeInfraAlert(env, space.tenantSub, space.tenantEmail, {
        kind: "stale_alert",
        subject: "[告警] 私有网络与存储基础设施采集失联 - OPL Status",
        title: "私有网络与存储基础设施失联告警",
        summary: `采集节点 ${snapshot.collectorHost} 已超过 ${staleMin} 分钟未上报心跳（可能断网、停电或采集器离线）。`,
        details: [
          `最后上报：${snapshot.receivedAt}`,
          `超时阈值：${staleThreshold} 分钟`,
          `采集宿主机：${snapshot.collectorHost}`,
        ],
        occurredAt: nowIso,
      });
    } catch {
      alertRes = { status: "failed", detail: "死信通知发送异常" };
    }
  }

  const nextDeadman: HomeInfraDeadmanState = {
    status: "stale",
    staleSince: snapshot.receivedAt,
    lastAlertAt: nowIso,
    lastRecoveryAt: deadman.lastRecoveryAt,
    recentEvents: appendDeadmanEvent(deadman.recentEvents, {
      at: nowIso,
      kind: "stale_alert",
      status: alertRes.status,
      summary: `${snapshot.collectorHost} 超过 ${staleMin} 分钟未上报心跳`,
      detail: alertRes.detail,
    }),
  };
  await setTenantVaultEntry(env, space.tenantSub, VAULT_DEADMAN_KEY, nextDeadman, HOME_INFRA_HISTORY_TTL_SEC, nowMs);
}

export async function evaluateHomeInfraDeadman(env: Env, nowIso: string): Promise<void> {
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(nowMs)) return;

  let spaces = await listAllTenantSpaces(env.DB);
  if (spaces.length === 0) {
    const legacyEmail = getHomeInfraOwnerEmail(env);
    if (legacyEmail) {
      const legacySub = env.HOME_INFRA_OWNER_SUB?.trim() || `email:${legacyEmail}`;
      const migrated = await maybeMigrateLegacyKeysForTenant(env, legacySub, legacyEmail, nowIso);
      if (migrated) {
        spaces = await listAllTenantSpaces(env.DB);
      }
    }
  }
  for (const space of spaces) {
    await evaluateSingleTenantHomeInfraDeadman(env, space, nowMs, nowIso);
  }
}

export async function handleTestHomeInfraAlert(request: Request, env: Env): Promise<Response> {
  const auth = await requireTenantSession(request, env, { sameOrigin: true });
  if (!auth.ok) return auth.response;
  const { session } = auth;

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const target = await resolveTenantTargetForSession(env, session, nowIso);
  const recipientEmail =
    session.notificationEmailVerified && session.notificationEmail
      ? session.notificationEmail
      : target.tenantEmail;

  const result = await sendOwnerOnlyHomeInfraAlert(env, recipientEmail, {
    kind: "test",
    subject: "[测试] 私有基础设施告警通道验证 - OPL Status",
    title: "私有基础设施告警验证",
    summary: `由租户 ${session.email} 手动触发的私有空间告警连通性验证（仅发送至 ${recipientEmail}，不进全局审计流）。`,
    details: [
      `租户隔离：owner_sub=${target.tenantSub}（AES-256-GCM 密文金库）`,
      `收件人隔离：仅 ${recipientEmail}`,
      `死信阈值：${target.space.staleThresholdMinutes} 分钟未收到推送自动告警`,
    ],
    occurredAt: nowIso,
  });

  const prevDeadman =
    (await getTenantVaultEntry<HomeInfraDeadmanState>(env, target.tenantSub, VAULT_DEADMAN_KEY, nowIso)) ??
    defaultHomeInfraDeadman();
  const nextDeadman: HomeInfraDeadmanState = {
    ...prevDeadman,
    recentEvents: appendDeadmanEvent(prevDeadman.recentEvents, {
      at: nowIso,
      kind: "test",
      status: result.status,
      summary: `私人告警测试（仅 ${recipientEmail}）`,
      detail: result.detail,
    }),
  };
  await setTenantVaultEntry(env, target.tenantSub, VAULT_DEADMAN_KEY, nextDeadman, HOME_INFRA_HISTORY_TTL_SEC, nowMs);
  return jsonResponse({ ok: true, result, deadman: nextDeadman });
}
