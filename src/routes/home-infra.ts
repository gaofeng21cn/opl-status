import { sendOwnerOnlyHomeInfraAlert } from "../alerts/dispatcher.ts";
import { getHomeInfraOwnerEmail, isHomeInfraOwner } from "../auth/oidc.ts";
import { INSTANCE_CONFIG } from "../catalog.ts";
import { getKvCache, isD1QuotaError, setKvCache } from "../storage.ts";
import type {
  Env,
  HealthState,
  HomeInfraDeadmanEvent,
  HomeInfraDeadmanState,
  HomeInfraHistoryDay,
  HomeInfraPayload,
  HomeInfraStoredSnapshot,
  HomeInfraView,
} from "../types.ts";
import { jsonResponse, requireAdminSession, requireBearerToken } from "./http.ts";

const HOME_INFRA_SNAPSHOT_KEY = "home_infra:snapshot:v1";
const HOME_INFRA_HISTORY_KEY = "home_infra:history:v1";
const HOME_INFRA_DEADMAN_KEY = "home_infra:deadman:v1";
const HOME_INFRA_STALE_MINUTES = INSTANCE_CONFIG.homeInfra.staleThresholdMinutes;
const HOME_INFRA_SNAPSHOT_TTL_SEC = 30 * 86_400;
const HOME_INFRA_HISTORY_TTL_SEC = 45 * 86_400;
const HOME_INFRA_CRITICAL_NODE_IDS = new Set<string>(INSTANCE_CONFIG.homeInfra.criticalNodeIds);

interface HomeInfraFallbackState {
  snapshot: HomeInfraStoredSnapshot | null;
  history: HomeInfraHistoryDay[];
  deadman: HomeInfraDeadmanState;
}
const homeInfraMemoryFallback = new WeakMap<D1Database, HomeInfraFallbackState>();

function getHomeInfraFallback(db: D1Database): HomeInfraFallbackState {
  let entry = homeInfraMemoryFallback.get(db);
  if (!entry) {
    entry = {
      snapshot: null,
      history: [],
      deadman: defaultHomeInfraDeadman(),
    };
    homeInfraMemoryFallback.set(db, entry);
  }
  return entry;
}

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
  const nonFriendSites = payload.sites.filter((s) => !s.managedFriend);
  const homeSite = nonFriendSites.find((s) => /home/i.test(s.id) || /home/i.test(s.name));
  if (homeSite && !homeSite.connected) {
    return "outage";
  }
  for (const node of payload.localNodes) {
    if (HOME_INFRA_CRITICAL_NODE_IDS.has(node.id) && !node.ok) {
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

export async function buildHomeInfraView(env: Env, nowMs: number): Promise<HomeInfraView> {
  const nowIso = new Date(nowMs).toISOString();
  let snapshot: HomeInfraStoredSnapshot | null;
  let historyRaw: HomeInfraHistoryDay[] | null;
  let deadmanRaw: HomeInfraDeadmanState | null;
  try {
    [snapshot, historyRaw, deadmanRaw] = await Promise.all([
      getKvCache<HomeInfraStoredSnapshot>(env.DB, HOME_INFRA_SNAPSHOT_KEY, nowIso),
      getKvCache<HomeInfraHistoryDay[]>(env.DB, HOME_INFRA_HISTORY_KEY, nowIso),
      getKvCache<HomeInfraDeadmanState>(env.DB, HOME_INFRA_DEADMAN_KEY, nowIso),
    ]);
  } catch (err) {
    if (!isD1QuotaError(err)) throw err;
    const fb = getHomeInfraFallback(env.DB);
    snapshot = fb.snapshot;
    historyRaw = fb.history;
    deadmanRaw = fb.deadman;
  }
  const deadman = deadmanRaw ?? defaultHomeInfraDeadman();
  const history = Array.isArray(historyRaw) ? historyRaw : [];
  let staleMinutes: number | null = null;
  if (snapshot?.receivedAt) {
    const diffMs = nowMs - Date.parse(snapshot.receivedAt);
    if (Number.isFinite(diffMs)) {
      staleMinutes = Math.max(0, Math.round((diffMs / 60_000) * 10) / 10);
    }
  }
  const isStale = staleMinutes !== null && staleMinutes >= HOME_INFRA_STALE_MINUTES;
  const overallState: HealthState = !snapshot
    ? "unknown"
    : isStale || deadman.status === "stale"
      ? "outage"
      : snapshot.derivedState;
  return {
    ownerEmail: getHomeInfraOwnerEmail(env),
    staleThresholdMinutes: HOME_INFRA_STALE_MINUTES,
    staleMinutes,
    isStale,
    overallState,
    snapshot,
    history,
    deadman,
  };
}

export async function handleIngestHomeInfra(request: Request, env: Env): Promise<Response> {
  const expectedToken = env.HOME_INFRA_INGEST_TOKEN?.trim() || env.INGEST_TOKEN?.trim() || "";
  const authError = await requireBearerToken(request, expectedToken);
  if (authError) return authError;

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

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const normalized: HomeInfraStoredSnapshot = {
    collectorHost: body.collectorHost.trim().slice(0, 80),
    collectedAt: body.collectedAt || nowIso,
    receivedAt: nowIso,
    wan: body.wan,
    localNodes: body.localNodes,
    sites: body.sites,
    backups: Array.isArray(body.backups) ? body.backups : [],
    pveHosts: Array.isArray(body.pveHosts) ? body.pveHosts : undefined,
    collector: body.collector,
    derivedState: deriveHomeInfraState(body),
  };

  let storageMode: "d1" | "memory_fallback" = "d1";
  let historyRaw: HomeInfraHistoryDay[] | null = null;
  let deadmanRaw: HomeInfraDeadmanState | null = null;
  try {
    [historyRaw, deadmanRaw] = await Promise.all([
      getKvCache<HomeInfraHistoryDay[]>(env.DB, HOME_INFRA_HISTORY_KEY, nowIso),
      getKvCache<HomeInfraDeadmanState>(env.DB, HOME_INFRA_DEADMAN_KEY, nowIso),
    ]);
  } catch (err) {
    if (!isD1QuotaError(err)) throw err;
    storageMode = "memory_fallback";
    const fb = getHomeInfraFallback(env.DB);
    historyRaw = fb.history;
    deadmanRaw = fb.deadman;
  }
  const bucket: "ok" | "degraded" | "offline" =
    normalized.derivedState === "operational"
      ? "ok"
      : normalized.derivedState === "outage"
        ? "offline"
        : "degraded";
  const nextHistory = updateHomeInfraHistory(Array.isArray(historyRaw) ? historyRaw : [], nowIso.slice(0, 10), bucket);

  let nextDeadman: HomeInfraDeadmanState = deadmanRaw ?? defaultHomeInfraDeadman();
  if (nextDeadman.status === "stale") {
    const ownerEmail = getHomeInfraOwnerEmail(env);
    let alertRes: { status: "sent" | "partial" | "failed" | "skipped"; detail: string } = {
      status: "skipped",
      detail: "恢复通知未投递",
    };
    try {
      alertRes = await sendOwnerOnlyHomeInfraAlert(env, ownerEmail, {
        kind: "recovered",
        subject: "[恢复] 家庭及多站点网络与存储采集心跳已恢复 - OPL Status",
        title: "家庭网络与存储基础设施心跳恢复",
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

  homeInfraMemoryFallback.set(env.DB, {
    snapshot: normalized,
    history: nextHistory,
    deadman: nextDeadman,
  });

  if (storageMode === "d1") {
    try {
      await Promise.all([
        setKvCache(env.DB, HOME_INFRA_SNAPSHOT_KEY, normalized, HOME_INFRA_SNAPSHOT_TTL_SEC, nowMs),
        setKvCache(env.DB, HOME_INFRA_HISTORY_KEY, nextHistory, HOME_INFRA_HISTORY_TTL_SEC, nowMs),
        setKvCache(env.DB, HOME_INFRA_DEADMAN_KEY, nextDeadman, HOME_INFRA_HISTORY_TTL_SEC, nowMs),
      ]);
    } catch (err) {
      if (!isD1QuotaError(err)) throw err;
      storageMode = "memory_fallback";
    }
  }

  return jsonResponse({
    ok: true,
    collectorHost: normalized.collectorHost,
    derivedState: normalized.derivedState,
    receivedAt: nowIso,
    storageMode,
  });
}

export async function evaluateHomeInfraDeadman(env: Env, nowIso: string): Promise<void> {
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(nowMs)) return;

  let usingFallback = false;
  let snapshot: HomeInfraStoredSnapshot | null;
  try {
    snapshot = await getKvCache<HomeInfraStoredSnapshot>(env.DB, HOME_INFRA_SNAPSHOT_KEY, nowIso);
  } catch (err) {
    if (!isD1QuotaError(err)) throw err;
    usingFallback = true;
    snapshot = getHomeInfraFallback(env.DB).snapshot;
  }
  if (!snapshot?.receivedAt) return;

  const staleMs = nowMs - Date.parse(snapshot.receivedAt);
  if (!Number.isFinite(staleMs) || staleMs < HOME_INFRA_STALE_MINUTES * 60_000) return;

  let historyRaw: HomeInfraHistoryDay[] | null;
  let deadmanRaw: HomeInfraDeadmanState | null;
  if (usingFallback) {
    const fb = getHomeInfraFallback(env.DB);
    historyRaw = fb.history;
    deadmanRaw = fb.deadman;
  } else {
    try {
      [historyRaw, deadmanRaw] = await Promise.all([
        getKvCache<HomeInfraHistoryDay[]>(env.DB, HOME_INFRA_HISTORY_KEY, nowIso),
        getKvCache<HomeInfraDeadmanState>(env.DB, HOME_INFRA_DEADMAN_KEY, nowIso),
      ]);
    } catch (err) {
      if (!isD1QuotaError(err)) throw err;
      usingFallback = true;
      const fb = getHomeInfraFallback(env.DB);
      historyRaw = fb.history;
      deadmanRaw = fb.deadman;
    }
  }
  const nextHistory = updateHomeInfraHistory(Array.isArray(historyRaw) ? historyRaw : [], nowIso.slice(0, 10), "offline");
  const fbEntry = getHomeInfraFallback(env.DB);
  fbEntry.history = nextHistory;
  if (!usingFallback) {
    try {
      await setKvCache(env.DB, HOME_INFRA_HISTORY_KEY, nextHistory, HOME_INFRA_HISTORY_TTL_SEC, nowMs);
    } catch (err) {
      if (!isD1QuotaError(err)) throw err;
      usingFallback = true;
    }
  }

  const deadman = deadmanRaw ?? defaultHomeInfraDeadman();
  if (deadman.status === "stale") return;

  const staleMin = Math.round(staleMs / 60_000);
  const ownerEmail = getHomeInfraOwnerEmail(env);
  let alertRes: { status: "sent" | "partial" | "failed" | "skipped"; detail: string } = {
    status: "skipped",
    detail: "死信邮件通道未启用",
  };
  try {
    alertRes = await sendOwnerOnlyHomeInfraAlert(env, ownerEmail, {
      kind: "stale_alert",
      subject: "[告警] 家庭及多站点网络与存储采集失联 - OPL Status",
      title: "家庭网络与存储基础设施失联告警",
      summary: `采集节点 ${snapshot.collectorHost} 已超过 ${staleMin} 分钟未上报心跳（可能家庭断网、停电或采集器离线）。`,
      details: [
        `最后上报：${snapshot.receivedAt}`,
        `超时阈值：${HOME_INFRA_STALE_MINUTES} 分钟`,
        `采集宿主机：${snapshot.collectorHost}`,
      ],
      occurredAt: nowIso,
    });
  } catch {
    alertRes = { status: "failed", detail: "死信通知发送异常" };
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
  fbEntry.deadman = nextDeadman;
  if (!usingFallback) {
    try {
      await setKvCache(env.DB, HOME_INFRA_DEADMAN_KEY, nextDeadman, HOME_INFRA_HISTORY_TTL_SEC, nowMs);
    } catch (err) {
      if (!isD1QuotaError(err)) throw err;
    }
  }
}

export async function handleTestHomeInfraAlert(request: Request, env: Env): Promise<Response> {
  const auth = await requireAdminSession(request, env, { sameOrigin: true });
  if (!auth.ok) return auth.response;
  const { session } = auth;
  if (!isHomeInfraOwner(session, env)) {
    return jsonResponse({ error: "forbidden_owner_only" }, 403);
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const ownerEmail = getHomeInfraOwnerEmail(env);
  const result = await sendOwnerOnlyHomeInfraAlert(env, ownerEmail, {
    kind: "test",
    subject: "[测试] 家庭网络与存储私人告警通道验证 - OPL Status",
    title: "家庭基础设施私人告警验证",
    summary: `由所有者 ${session.email} 手动触发的私人告警连通性验证（仅发送至 ${ownerEmail}，不进全局审计流）。`,
    details: [
      `收件人隔离：仅 ${ownerEmail}`,
      `死信阈值：${HOME_INFRA_STALE_MINUTES} 分钟未收到内网推送自动告警`,
    ],
    occurredAt: nowIso,
  });

  const prevDeadman =
    (await getKvCache<HomeInfraDeadmanState>(env.DB, HOME_INFRA_DEADMAN_KEY, nowIso)) ?? defaultHomeInfraDeadman();
  const nextDeadman: HomeInfraDeadmanState = {
    ...prevDeadman,
    recentEvents: appendDeadmanEvent(prevDeadman.recentEvents, {
      at: nowIso,
      kind: "test",
      status: result.status,
      summary: `私人告警测试（仅 ${ownerEmail}）`,
      detail: result.detail,
    }),
  };
  await setKvCache(env.DB, HOME_INFRA_DEADMAN_KEY, nextDeadman, HOME_INFRA_HISTORY_TTL_SEC, nowMs);
  return jsonResponse({ ok: true, result, deadman: nextDeadman });
}
