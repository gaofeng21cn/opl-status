import {
  sendOwnerOnlyHomeInfraAlert,
  sendOwnerOnlyOplLinkAlert,
  type ApnsHttpTransport,
} from "../../alerts/dispatcher.ts";
import { getHomeInfraOwnerEmail } from "../../auth/oidc.ts";
import { INSTANCE_CONFIG } from "../../catalog.ts";
import {
  invalidateStatusCache,
  MAX_TELEMETRY_FUTURE_SKEW_MS,
  normalizeTelemetryCollectedAt,
} from "../../storage.ts";
import {
  authenticateTenantIngestRequest,
  deleteTenantVaultEntry,
  ensureTenantSpace,
  getTenantVaultEntry,
  listAllTenantSpaces,
  listTenantIngestTokens,
  maybeMigrateLegacyKeysForTenant,
  resolveTenantTargetForSession,
  setTenantVaultEntry,
  updateTenantVaultEntryWithCas,
} from "../../tenant/vault.ts";
import type {
  AutoCastAccountSummary,
  AutoCastDeadmanEvent,
  AutoCastDeadmanFenceNotifiedEntry,
  AutoCastDeadmanState,
  AutoCastEpisodeStage,
  AutoCastHistoryDay,
  AutoCastLedgerEntry,
  AutoCastLiveFloorAlert,
  AutoCastLiveFloorCategory,
  AutoCastLiveFloorEpisode,
  AutoCastLiveFloorInPlaceWave,
  AutoCastLiveFloorNode,
  AutoCastLiveFloorNodeAccountRuntime,
  AutoCastLiveFloorPayload,
  AutoCastLiveFloorPremiereDay,
  AutoCastLiveFloorSlotItem,
  AutoCastLiveFloorWorkerPool,
  AutoCastTopEpisodeTrafficItem,
  AutoCastV3DashboardSnapshot,
  AutoCastV3Lanes,
  AutoCastMatrixAccountConfig,
  AutoCastMatrixView,
  AutoCastMediaKind,
  AutoCastNavSummary,
  AutoCastProductionPayload,
  AutoCastPublishPayload,
  AutoCastPublishStationInfo,
  AutoCastReconciledEpisode,
  AutoCastReconciledSeries,
  AutoCastStoredLiveFloorSnapshot,
  AutoCastStoredProductionSnapshot,
  AutoCastStoredPublishSnapshot,
  AutoCastStyleId,
  AutoCastTopicDomainSummary,
  AutoCastUpgradeCandidate,
  AutoCastWorkshopInfo,
  AutoCastView,
  Env,
  HealthState,
  TenantSpaceRecord,
  UserSession,
} from "../../types.ts";
import { jsonResponse, jsonResponseWithEtag, requireTenantSession } from "../http.ts";
import { computeMinutesSince, normalizeSha, reconcileAutoCastSnapshots } from "../autocast-legacy-v2.ts";
import {
  AUTOCAST_FENCE_LAG_DEADMAN_MINUTES,
  buildV3TopicDomains,
  formatFenceLagToken,
  mapV3ActionToStageMeta,
  mergeCanonicalV3Nodes,
  normalizeV3EpisodeStage,
} from "../autocast-formatters.ts";
import {
  actionToStageId,
  buildLiveFloorAlerts,
  buildLiveFloorNodesAndLeases,
  buildLiveFloorRecentFinished,
  buildLiveFloorSchedules,
  buildLiveFloorWorkerPools,
  buildLiveFloorWorkloadsAndStages,
  buildV3BottleneckList,
} from "../autocast-livefloor-ui.ts";

import {
  AUTOCAST_HISTORY_TTL_SEC, AUTOCAST_NAV_CACHE_TTL_MS, AUTOCAST_SNAPSHOT_TTL_SEC,
  DEFAULT_AUTOCAST_STALE_MINUTES, VAULT_DEADMAN_KEY, VAULT_HISTORY_KEY,
  VAULT_LIVE_FLOOR_KEY, VAULT_PROD_KEY, VAULT_PUB_KEY, VAULT_SUMMARY_KEY,
  autoCastNavFallbackCache,
} from "./constants.ts";
import { computeSecondsSince, deriveV3RunnerState, normalizeV3SnapshotToLiveFloor, projectV3AutoCastView, resolveV3Health } from "./v3-projection.ts";
import { appendDeadmanEvent, defaultAutoCastDeadman, extractOnlineLaggingFenceNodes, reconcileDeadmanFenceLagState, withDeadmanFenceFields, buildFenceLagDeadmanPushPayload } from "./deadman.ts";

export function getAutoCastNavCacheMap(
  db: D1Database,
): Map<string, { value: AutoCastNavSummary | null; cachedUntilMs: number }> {
  let map = autoCastNavFallbackCache.get(db);
  if (!map) {
    map = new Map();
    autoCastNavFallbackCache.set(db, map);
  }
  return map;
}

export function toAutoCastNavSummary(
  overallState: HealthState,
  accountCount: number,
  liveTotalEpisodes: number,
  sealedEpisodes: number,
  runnerState: string,
): AutoCastNavSummary {
  return {
    overallState,
    accountCount,
    liveTotalEpisodes,
    sealedEpisodes,
    runnerState,
  };
}


export function upsertHistoryDay(
  existing: AutoCastHistoryDay[],
  dayUtc: string,
  funnel: AutoCastView["funnel"],
  pub: AutoCastStoredPublishSnapshot | null,
): AutoCastHistoryDay[] {
  const map = new Map<string, AutoCastHistoryDay>(existing.map((d) => [d.dayUtc, { ...d }]));
  const prev = map.get(dayUtc);
  const acctPubList = Object.values(pub?.accountsPublish ?? {});
  const aggViews =
    acctPubList.length > 0
      ? acctPubList.reduce((acc, a) => acc + Number(a.totalViews || 0), 0)
      : (pub?.metrics?.totalViews ?? 0);
  const aggCollects =
    acctPubList.length > 0
      ? acctPubList.reduce((acc, a) => acc + Number(a.totalCollects || 0), 0)
      : (pub?.metrics?.totalCollects ?? 0);
  const aggFans =
    acctPubList.length > 0
      ? acctPubList.reduce((acc, a) => acc + Number(a.totalRiseFans || 0), 0)
      : (pub?.metrics?.totalRiseFans ?? 0);

  const nextRow: AutoCastHistoryDay = {
    dayUtc,
    sealedEpisodes: funnel.sealedEpisodes > 0 ? funnel.sealedEpisodes : (prev?.sealedEpisodes ?? 0),
    liveTotalEpisodes: funnel.liveTotalEpisodes > 0 ? funnel.liveTotalEpisodes : (prev?.liveTotalEpisodes ?? 0),
    liveAlignedEpisodes: funnel.liveAlignedEpisodes > 0 ? funnel.liveAlignedEpisodes : (prev?.liveAlignedEpisodes ?? 0),
    papercutLiveEpisodes: funnel.papercutLiveEpisodes > 0 ? funnel.papercutLiveEpisodes : (prev?.papercutLiveEpisodes ?? 0),
    totalViews: Math.max(aggViews, prev?.totalViews ?? 0),
    totalCollects: Math.max(aggCollects, prev?.totalCollects ?? 0),
    totalRiseFans: Math.max(aggFans, prev?.totalRiseFans ?? 0),
  };
  map.set(dayUtc, nextRow);
  return [...map.values()].sort((a, b) => a.dayUtc.localeCompare(b.dayUtc)).slice(-90);
}


export async function readTenantAutoCastBundle(
  env: Env,
  tenantSub: string,
  nowIso: string,
): Promise<{
  production: AutoCastStoredProductionSnapshot | null;
  publish: AutoCastStoredPublishSnapshot | null;
  liveFloor: AutoCastStoredLiveFloorSnapshot | null;
  history: AutoCastHistoryDay[];
  deadman: AutoCastDeadmanState;
}> {
  const [production, publish, liveFloor, historyRaw, deadmanRaw] = await Promise.all([
    getTenantVaultEntry<AutoCastStoredProductionSnapshot>(env, tenantSub, VAULT_PROD_KEY, nowIso),
    getTenantVaultEntry<AutoCastStoredPublishSnapshot>(env, tenantSub, VAULT_PUB_KEY, nowIso),
    getTenantVaultEntry<AutoCastStoredLiveFloorSnapshot>(env, tenantSub, VAULT_LIVE_FLOOR_KEY, nowIso),
    getTenantVaultEntry<AutoCastHistoryDay[]>(env, tenantSub, VAULT_HISTORY_KEY, nowIso),
    getTenantVaultEntry<AutoCastDeadmanState>(env, tenantSub, VAULT_DEADMAN_KEY, nowIso),
  ]);
  return {
    production,
    publish,
    liveFloor,
    history: Array.isArray(historyRaw) ? historyRaw : [],
    deadman: deadmanRaw ?? defaultAutoCastDeadman(),
  };
}

export async function resolveFallbackSingleTenant(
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


export async function buildAutoCastView(
  env: Env,
  nowMs: number,
  session?: Pick<UserSession, "sub" | "email"> | null,
  opts: { onlyIfActive?: boolean } = {},
): Promise<AutoCastView | undefined> {
  const nowIso = new Date(nowMs).toISOString();
  const target = session
    ? await resolveTenantTargetForSession(env, session, nowIso)
    : await resolveFallbackSingleTenant(env, nowIso);

  const bundle = await readTenantAutoCastBundle(env, target.tenantSub, nowIso);
  if (opts.onlyIfActive && !bundle.production && !bundle.publish && !bundle.liveFloor) {
    const tokens = await listTenantIngestTokens(env.DB, target.tenantSub);
    const hasExplicitAutoCastToken = tokens.some(
      (t) => t.scopes.includes("autocast") && t.lastUsedAt !== null,
    );
    if (!hasExplicitAutoCastToken) {
      return undefined;
    }
  }

  const staleRunningMinutes = target.space.autocastStaleMinutes || DEFAULT_AUTOCAST_STALE_MINUTES;
  const v3Snap = bundle.liveFloor?.v3Snapshot;
  if (bundle.liveFloor && v3Snap) {
    return projectV3AutoCastView(
      target,
      bundle.liveFloor,
      v3Snap,
      bundle.history,
      bundle.deadman,
      staleRunningMinutes,
      nowMs,
    );
  }
  const rec = reconcileAutoCastSnapshots(bundle.production, bundle.publish, nowMs, staleRunningMinutes);

  return {
    tenantSub: target.tenantSub,
    ownerEmail: target.tenantEmail,
    overallState: rec.overallState,
    headline: rec.headline,
    subheadline: rec.subheadline,
    staleRunningMinutes,
    prodSyncMinutes: computeMinutesSince(bundle.production?.receivedAt, nowMs),
    pubSyncMinutes: computeMinutesSince(bundle.publish?.receivedAt, nowMs),
    liveFloorSyncSeconds: computeSecondsSince(bundle.liveFloor?.receivedAt, nowMs),
    funnel: rec.funnel,
    matrix: rec.matrix,
    // Raw series and ledgerEntries are already reconciled into reconciledSeries; strip them from view responses to cut payload size.
    production: bundle.production ? { ...bundle.production, series: [] } : null,
    publish: bundle.publish ? { ...bundle.publish, ledgerEntries: [] } : null,
    liveFloor: bundle.liveFloor,
    reconciledSeries: rec.reconciledSeries,
    upgradeCandidates: rec.upgradeCandidates,
    history: bundle.history,
    deadman: bundle.deadman,
  };
}

export async function readAutoCastNavSummary(
  env: Env,
  nowMs: number,
  session?: Pick<UserSession, "sub" | "email"> | null,
  opts: { onlyIfActive?: boolean } = {},
): Promise<AutoCastNavSummary | undefined> {
  const nowIso = new Date(nowMs).toISOString();
  const target = session
    ? await resolveTenantTargetForSession(env, session, nowIso)
    : await resolveFallbackSingleTenant(env, nowIso);

  const storedSummary = await getTenantVaultEntry<AutoCastNavSummary>(
    env,
    target.tenantSub,
    VAULT_SUMMARY_KEY,
    nowIso,
  );
  if (storedSummary) {
    return storedSummary;
  }

  const cacheMap = getAutoCastNavCacheMap(env.DB);
  const cached = cacheMap.get(target.tenantSub);
  if (cached && cached.cachedUntilMs > nowMs) {
    return cached.value ?? undefined;
  }

  let hasSnapshotRows = false;
  try {
    const row = await env.DB.prepare(
      `SELECT 1 AS ok FROM tenant_vault_entries
       WHERE tenant_sub = ?1 AND entry_key IN ('autocast:prod', 'autocast:pub', 'autocast:live_floor') AND expires_at > ?2
       LIMIT 1`,
    )
      .bind(target.tenantSub, nowIso)
      .first<{ ok: number }>();
    hasSnapshotRows = row?.ok === 1;
  } catch {
    hasSnapshotRows = true;
  }

  if (!hasSnapshotRows) {
    if (opts.onlyIfActive) {
      const tokens = await listTenantIngestTokens(env.DB, target.tenantSub);
      const hasExplicitAutoCastToken = tokens.some(
        (t) => t.scopes.includes("autocast") && t.lastUsedAt !== null,
      );
      if (!hasExplicitAutoCastToken) {
        cacheMap.set(target.tenantSub, { value: null, cachedUntilMs: nowMs + AUTOCAST_NAV_CACHE_TTL_MS });
        return undefined;
      }
    }
  }

  const fullView = await buildAutoCastView(env, nowMs, session, opts);
  if (!fullView) {
    cacheMap.set(target.tenantSub, { value: null, cachedUntilMs: nowMs + AUTOCAST_NAV_CACHE_TTL_MS });
    return undefined;
  }

  const summary = toAutoCastNavSummary(
    fullView.overallState,
    fullView.matrix?.accounts.length ?? 0,
    fullView.funnel.liveTotalEpisodes,
    fullView.funnel.sealedEpisodes,
    fullView.liveFloor?.v3Snapshot
      ? deriveV3RunnerState(fullView.liveFloor.v3Snapshot)
      : (fullView.publish?.runner.state ?? "idle"),
  );
  cacheMap.set(target.tenantSub, { value: summary, cachedUntilMs: nowMs + AUTOCAST_NAV_CACHE_TTL_MS });
  return summary;
}

export async function clearAutoCastNavSummary(env: Env, tenantSub: string): Promise<void> {
  getAutoCastNavCacheMap(env.DB).delete(tenantSub);
  await deleteTenantVaultEntry(env.DB, tenantSub, VAULT_SUMMARY_KEY);
}

export async function persistAutoCastProductionSnapshot(
  env: Env,
  body: AutoCastProductionPayload,
  nowMs = Date.now(),
  explicitTarget?: { tenantSub: string; tenantEmail: string; space: TenantSpaceRecord },
): Promise<{
  stored: AutoCastStoredProductionSnapshot;
  overallState: HealthState;
  storageMode: "d1" | "memory_fallback";
}> {
  const nowIso = new Date(nowMs).toISOString();
  const target = explicitTarget ?? (await resolveFallbackSingleTenant(env, nowIso));
  const stored: AutoCastStoredProductionSnapshot = {
    ...body,
    collectorHost: body.collectorHost.trim().slice(0, 80),
    collectedAt: body.collectedAt || nowIso,
    receivedAt: nowIso,
  };

  const bundle = await readTenantAutoCastBundle(env, target.tenantSub, nowIso);
  const rec = reconcileAutoCastSnapshots(
    stored,
    bundle.publish,
    nowMs,
    target.space.autocastStaleMinutes || DEFAULT_AUTOCAST_STALE_MINUTES,
  );
  const nextHistory = upsertHistoryDay(bundle.history, nowIso.slice(0, 10), rec.funnel, bundle.publish);
  const navSummary = toAutoCastNavSummary(
    rec.overallState,
    rec.matrix.accounts.length,
    rec.funnel.liveTotalEpisodes,
    rec.funnel.sealedEpisodes,
    bundle.publish?.runner.state ?? "idle",
  );

  const modes = await Promise.all([
    setTenantVaultEntry(env, target.tenantSub, VAULT_PROD_KEY, stored, AUTOCAST_SNAPSHOT_TTL_SEC, nowMs),
    setTenantVaultEntry(env, target.tenantSub, VAULT_HISTORY_KEY, nextHistory, AUTOCAST_HISTORY_TTL_SEC, nowMs),
    setTenantVaultEntry(env, target.tenantSub, VAULT_SUMMARY_KEY, navSummary, AUTOCAST_SNAPSHOT_TTL_SEC, nowMs),
  ]);
  getAutoCastNavCacheMap(env.DB).set(target.tenantSub, {
    value: navSummary,
    cachedUntilMs: nowMs + AUTOCAST_NAV_CACHE_TTL_MS,
  });
  invalidateStatusCache(env.DB);
  return {
    stored,
    overallState: rec.overallState,
    storageMode: modes.includes("memory_fallback") ? "memory_fallback" : "d1",
  };
}

export async function persistAutoCastPublishSnapshot(
  env: Env,
  body: AutoCastPublishPayload,
  nowMs = Date.now(),
  opts: {
    skipAlertDispatch?: boolean;
    target?: { tenantSub: string; tenantEmail: string; space: TenantSpaceRecord };
  } = {},
): Promise<{
  stored: AutoCastStoredPublishSnapshot;
  overallState: HealthState;
  storageMode: "d1" | "memory_fallback";
}> {
  const nowIso = new Date(nowMs).toISOString();
  const target = opts.target ?? (await resolveFallbackSingleTenant(env, nowIso));
  const stored: AutoCastStoredPublishSnapshot = {
    ...body,
    collectorHost: body.collectorHost.trim().slice(0, 80),
    collectedAt: body.collectedAt || nowIso,
    receivedAt: nowIso,
  };

  const bundle = await readTenantAutoCastBundle(env, target.tenantSub, nowIso);
  const rec = reconcileAutoCastSnapshots(
    bundle.production,
    stored,
    nowMs,
    target.space.autocastStaleMinutes || DEFAULT_AUTOCAST_STALE_MINUTES,
  );
  const nextHistory = upsertHistoryDay(bundle.history, nowIso.slice(0, 10), rec.funnel, stored);

  let nextDeadman = bundle.deadman;
  const hasRedline = stored.ledgerSummary.dupNotes > 0 || stored.ledgerSummary.dupEpisodes > 0;

  if (hasRedline && nextDeadman.status !== "alerting" && !opts.skipAlertDispatch && target.space.alertsEnabled) {
    const summaryText = `检测到线上台账重复红线（DUP_NOTES=${stored.ledgerSummary.dupNotes}, DUP_EPS=${stored.ledgerSummary.dupEpisodes}）`;
    let alertRes: { status: "sent" | "partial" | "failed" | "skipped"; detail: string } = {
      status: "skipped",
      detail: "告警未投递",
    };
    try {
      alertRes = await sendOwnerOnlyHomeInfraAlert(env, target.tenantEmail, {
        kind: "stale_alert",
        subject: "[红线告警] 内容矩阵台账检测到重复笔记或剧集 - OPL Status",
        title: "内容矩阵单写者对账红线触发",
        summary: summaryText,
        details: [
          `上报节点：${stored.collectorHost}`,
          `正式系列线上集数：${rec.funnel.liveTotalEpisodes}`,
          `DUP_NOTES：${stored.ledgerSummary.dupNotes} · DUP_EPS：${stored.ledgerSummary.dupEpisodes}`,
        ],
        occurredAt: nowIso,
      });
    } catch {
      alertRes = { status: "failed", detail: "红线通知发送异常" };
    }
    const redlineDeliveryFailed = alertRes.status === "failed";
    nextDeadman = {
      status: redlineDeliveryFailed ? nextDeadman.status : "alerting",
      reason: redlineDeliveryFailed ? nextDeadman.reason : "ledger_redline",
      alertSince: nextDeadman.alertSince ?? nowIso,
      lastAlertAt: redlineDeliveryFailed ? nextDeadman.lastAlertAt : nowIso,
      lastRecoveryAt: nextDeadman.lastRecoveryAt,
      recentEvents: appendDeadmanEvent(nextDeadman.recentEvents, {
        at: nowIso,
        kind: "ledger_redline",
        status: alertRes.status,
        summary: summaryText,
        detail: alertRes.detail,
      }),
    };
  } else if (!hasRedline && stored.runner.state !== "stalled" && nextDeadman.status === "alerting") {
    if (!opts.skipAlertDispatch && target.space.alertsEnabled) {
      let alertRes: { status: "sent" | "partial" | "failed" | "skipped"; detail: string } = {
        status: "skipped",
        detail: "恢复通知未投递",
      };
      try {
        alertRes = await sendOwnerOnlyHomeInfraAlert(env, target.tenantEmail, {
          kind: "recovered",
          subject: "[恢复] 内容发布流水线已恢复正常 - OPL Status",
          title: "内容矩阵产线告警解除",
          summary: `发布节点 ${stored.collectorHost} 已恢复正常上报（当前执行态：${stored.runner.state}，正式系列线上已核验 ${rec.funnel.liveTotalEpisodes} 集）。`,
          details: [
            `原告警起点：${nextDeadman.alertSince ?? "未知"}`,
            `恢复时间：${nowIso}`,
            `正式台账：${rec.funnel.liveTotalEpisodes} 集（DUP_NOTES=0, DUP_EPS=0）`,
          ],
          occurredAt: nowIso,
        });
      } catch {
        alertRes = { status: "failed", detail: "恢复通知发送异常" };
      }
      nextDeadman = {
        status: "ok",
        reason: null,
        alertSince: null,
        lastAlertAt: nextDeadman.lastAlertAt,
        lastRecoveryAt: nowIso,
        recentEvents: appendDeadmanEvent(nextDeadman.recentEvents, {
          at: nowIso,
          kind: "recovered",
          status: alertRes.status,
          summary: `${stored.collectorHost} 流水线恢复正常`,
          detail: alertRes.detail,
        }),
      };
    } else {
      nextDeadman = {
        ...nextDeadman,
        status: "ok",
        reason: null,
        alertSince: null,
      };
    }
  } else if (!hasRedline && nextDeadman.status === "idle") {
    nextDeadman = {
      ...nextDeadman,
      status: "ok",
    };
  }

  const navSummary = toAutoCastNavSummary(
    rec.overallState,
    rec.matrix.accounts.length,
    rec.funnel.liveTotalEpisodes,
    rec.funnel.sealedEpisodes,
    stored.runner.state,
  );
  const modes = await Promise.all([
    setTenantVaultEntry(env, target.tenantSub, VAULT_PUB_KEY, stored, AUTOCAST_SNAPSHOT_TTL_SEC, nowMs),
    setTenantVaultEntry(env, target.tenantSub, VAULT_HISTORY_KEY, nextHistory, AUTOCAST_HISTORY_TTL_SEC, nowMs),
    updateTenantVaultEntryWithCas<AutoCastDeadmanState>(
      env,
      target.tenantSub,
      VAULT_DEADMAN_KEY,
      AUTOCAST_HISTORY_TTL_SEC,
      nowMs,
      (latestRaw) => {
        const cur = latestRaw ?? defaultAutoCastDeadman();
        return {
          ...nextDeadman,
          ...(cur.fenceLaggingSince ? { fenceLaggingSince: cur.fenceLaggingSince } : {}),
          ...(cur.fenceNotifiedNodes ? { fenceNotifiedNodes: cur.fenceNotifiedNodes } : {}),
        };
      },
    ).then(() => "d1" as const),
    setTenantVaultEntry(env, target.tenantSub, VAULT_SUMMARY_KEY, navSummary, AUTOCAST_SNAPSHOT_TTL_SEC, nowMs),
  ]);
  getAutoCastNavCacheMap(env.DB).set(target.tenantSub, {
    value: navSummary,
    cachedUntilMs: nowMs + AUTOCAST_NAV_CACHE_TTL_MS,
  });
  invalidateStatusCache(env.DB);
  return {
    stored,
    overallState: rec.overallState,
    storageMode: modes.includes("memory_fallback") ? "memory_fallback" : "d1",
  };
}

export async function handleIngestAutoCastProduction(request: Request, env: Env): Promise<Response> {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const auth = await authenticateTenantIngestRequest(request, env, "autocast", nowIso);
  if (!auth.ok) {
    return jsonResponse({ error: auth.error }, auth.status);
  }

  let body: AutoCastProductionPayload;
  try {
    body = (await request.json()) as AutoCastProductionPayload;
  } catch {
    return jsonResponse({ error: "invalid_json" }, 400);
  }
  if (
    !body ||
    typeof body.collectorHost !== "string" ||
    !body.collectorHost.trim() ||
    !body.summary ||
    !Array.isArray(body.series)
  ) {
    return jsonResponse({ error: "missing_required_fields" }, 400);
  }

  const res = await persistAutoCastProductionSnapshot(env, body, nowMs, auth);
  return jsonResponse({
    ok: true,
    tenantSub: auth.tenantSub,
    side: "production",
    collectorHost: res.stored.collectorHost,
    accountsCount: res.stored.matrixMeta?.accounts?.length ?? 1,
    seriesCount: res.stored.summary.sealedSeriesCount ?? res.stored.summary.totalSeries,
    planningSeriesCount: res.stored.summary.planningSeriesCount ?? 0,
    sealedEpisodes: res.stored.summary.totalSealedEpisodes,
    overallState: res.overallState,
    receivedAt: res.stored.receivedAt,
    storageMode: res.storageMode,
  });
}

export async function handleIngestAutoCastPublish(request: Request, env: Env): Promise<Response> {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const auth = await authenticateTenantIngestRequest(request, env, "autocast", nowIso);
  if (!auth.ok) {
    return jsonResponse({ error: auth.error }, auth.status);
  }

  let body: AutoCastPublishPayload;
  try {
    body = (await request.json()) as AutoCastPublishPayload;
  } catch {
    return jsonResponse({ error: "invalid_json" }, 400);
  }
  if (
    !body ||
    typeof body.collectorHost !== "string" ||
    !body.collectorHost.trim() ||
    !body.ledgerSummary ||
    !body.runner ||
    !body.gates ||
    !Array.isArray(body.ledgerEntries)
  ) {
    return jsonResponse({ error: "missing_required_fields" }, 400);
  }

  const res = await persistAutoCastPublishSnapshot(env, body, nowMs, { target: auth });
  return jsonResponse({
    ok: true,
    tenantSub: auth.tenantSub,
    side: "publish",
    collectorHost: res.stored.collectorHost,
    liveRows: res.stored.ledgerSummary.totalLiveRows,
    prototypeRows: res.stored.ledgerSummary.prototypeLiveRows ?? 0,
    runnerState: res.stored.runner.state,
    overallState: res.overallState,
    receivedAt: res.stored.receivedAt,
    storageMode: res.storageMode,
  });
}


export async function persistAutoCastLiveFloorSnapshot(
  env: Env,
  body: AutoCastLiveFloorPayload,
  nowMs = Date.now(),
  explicitTarget?: { tenantSub: string; tenantEmail: string; space: TenantSpaceRecord },
  opts: { skipAlertDispatch?: boolean } = {},
): Promise<{
  stored: AutoCastStoredLiveFloorSnapshot;
  ignoredStale: boolean;
  storageMode: "d1" | "memory_fallback";
}> {
  const nowIso = new Date(nowMs).toISOString();
  const target = explicitTarget ?? (await resolveFallbackSingleTenant(env, nowIso));
  const existing = await getTenantVaultEntry<AutoCastStoredLiveFloorSnapshot>(
    env,
    target.tenantSub,
    VAULT_LIVE_FLOOR_KEY,
    nowIso,
  );
  const existingTs = existing?.collectedAt ? Date.parse(existing.collectedAt) : NaN;
  const normIncoming = normalizeTelemetryCollectedAt(body.collectedAt, nowMs);
  const incomingTs = normIncoming.tsMs;
  // SM-R4: Reject out-of-order stale telemetry snapshots, while ignoring poisoned NaN or far-future (>+300s) watermarks.
  const existingWatermarkValid =
    Number.isFinite(existingTs) && existingTs <= nowMs + MAX_TELEMETRY_FUTURE_SKEW_MS;
  if (existing && existingWatermarkValid && Number.isFinite(incomingTs) && incomingTs < existingTs) {
    return {
      stored: existing,
      ignoredStale: true,
      storageMode: "d1",
    };
  }

  const stored: AutoCastStoredLiveFloorSnapshot = {
    ...body,
    schema: body.schema || "opl.autocast_live_floor.v1",
    collectorHost: body.collectorHost.trim().slice(0, 80),
    collectedAt: normIncoming.iso,
    activeWorkCount: Math.max(0, Number(body.activeWorkCount || 0)),
    stages: Array.isArray(body.stages) ? body.stages.slice(0, 12) : [],
    nodes: Array.isArray(body.nodes) ? body.nodes.slice(0, 12) : [],
    workerPools: Array.isArray(body.workerPools) ? body.workerPools.slice(0, 24) : [],
    activeEpisodes: Array.isArray(body.activeEpisodes) ? body.activeEpisodes.slice(0, 48) : [],
    premiereSchedule: Array.isArray(body.premiereSchedule) ? body.premiereSchedule.slice(0, 32) : undefined,
    inPlaceSchedule: Array.isArray(body.inPlaceSchedule) ? body.inPlaceSchedule.slice(0, 16) : undefined,
    alerts: Array.isArray(body.alerts) ? body.alerts.slice(0, 12) : undefined,
    preprodTasks: Array.isArray(body.preprodTasks) ? body.preprodTasks.slice(0, 180) : undefined,
    v3Snapshot: body.v3Snapshot,
    receivedAt: nowIso,
  };

  const mode = await setTenantVaultEntry(
    env,
    target.tenantSub,
    VAULT_LIVE_FLOOR_KEY,
    stored,
    AUTOCAST_SNAPSHOT_TTL_SEC,
    nowMs,
  );

  // V3 single-source cutover: physically purge retired legacy prod/pub zombie keys, refresh nav summary,
  // and clear stale deadman alerts whenever the authoritative V3 state plane reports operational.
  if (stored.v3Snapshot) {
    const v3 = stored.v3Snapshot;
    const health = resolveV3Health(v3);
    const projected = projectV3AutoCastView(
      target,
      stored,
      v3,
      [],
      defaultAutoCastDeadman(),
      target.space.autocastStaleMinutes || DEFAULT_AUTOCAST_STALE_MINUTES,
      nowMs,
    );
    const navSummary = toAutoCastNavSummary(
      health.state,
      projected.matrix?.accounts.length ?? 0,
      projected.funnel.liveTotalEpisodes,
      projected.funnel.sealedEpisodes,
      deriveV3RunnerState(v3),
    );
    const cleanupTasks: Promise<unknown>[] = [
      deleteTenantVaultEntry(env.DB, target.tenantSub, VAULT_PROD_KEY),
      deleteTenantVaultEntry(env.DB, target.tenantSub, VAULT_PUB_KEY),
      setTenantVaultEntry(env, target.tenantSub, VAULT_SUMMARY_KEY, navSummary, AUTOCAST_SNAPSHOT_TTL_SEC, nowMs),
    ];
    await Promise.all(cleanupTasks);
    getAutoCastNavCacheMap(env.DB).set(target.tenantSub, {
      value: navSummary,
      cachedUntilMs: nowMs + AUTOCAST_NAV_CACHE_TTL_MS,
    });

    const curDeadman =
      (await getTenantVaultEntry<AutoCastDeadmanState>(env, target.tenantSub, VAULT_DEADMAN_KEY, nowIso)) ??
      defaultAutoCastDeadman();
    const onlineLagging = extractOnlineLaggingFenceNodes(stored.nodes);
    const shouldDispatchRecovery =
      !(curDeadman.status === "alerting" && curDeadman.reason === "version_fence_lagging") &&
      health.state === "operational" &&
      curDeadman.status === "alerting";
    let recoveryAlertRes: { status: "sent" | "partial" | "failed" | "skipped"; detail: string } = {
      status: "skipped",
      detail: "恢复通知未投递",
    };
    if (shouldDispatchRecovery && !opts.skipAlertDispatch && target.space.alertsEnabled) {
      try {
        recoveryAlertRes = await sendOwnerOnlyHomeInfraAlert(env, target.tenantEmail, {
          kind: "recovered",
          subject: "[恢复] 内容矩阵 V3 状态中枢恢复正常 - OPL Status",
          title: "内容矩阵产线告警解除",
          summary: `V3 状态中枢已恢复正常（${health.headline}）。`,
          details: [
            `原告警起点：${curDeadman.alertSince ?? "未知"}`,
            `恢复时间：${nowIso}`,
            health.subheadline,
          ],
          occurredAt: nowIso,
        });
      } catch {
        recoveryAlertRes = { status: "failed", detail: "恢复通知发送异常" };
      }
    }

    await updateTenantVaultEntryWithCas<AutoCastDeadmanState>(
      env,
      target.tenantSub,
      VAULT_DEADMAN_KEY,
      AUTOCAST_HISTORY_TTL_SEC,
      nowMs,
      (latestRaw) => {
        const cur = latestRaw ?? defaultAutoCastDeadman();
        const reconciledFence = reconcileDeadmanFenceLagState(
          cur.fenceLaggingSince,
          cur.fenceNotifiedNodes,
          onlineLagging,
          nowIso,
        );
        const hasActiveNotifiedFenceLag = Object.keys(reconciledFence.fenceNotifiedNodes).length > 0;

        if (cur.status === "alerting" && cur.reason === "version_fence_lagging") {
          if (!hasActiveNotifiedFenceLag) {
            return withDeadmanFenceFields(
              {
                status: "ok",
                reason: null,
                alertSince: null,
                lastAlertAt: cur.lastAlertAt,
                lastRecoveryAt: nowIso,
                recentEvents: appendDeadmanEvent(cur.recentEvents, {
                  at: nowIso,
                  kind: "recovered",
                  status: "skipped",
                  summary: "在线算力节点版本栅栏已恢复对齐或进入休眠",
                  detail: health.subheadline,
                }),
              },
              reconciledFence.fenceLaggingSince,
              reconciledFence.fenceNotifiedNodes,
            );
          }
          if (!reconciledFence.changed) return null;
          return withDeadmanFenceFields(
            {
              status: cur.status,
              reason: cur.reason,
              alertSince: cur.alertSince,
              lastAlertAt: cur.lastAlertAt,
              lastRecoveryAt: cur.lastRecoveryAt,
              recentEvents: cur.recentEvents,
            },
            reconciledFence.fenceLaggingSince,
            reconciledFence.fenceNotifiedNodes,
          );
        }

        if (health.state === "operational" && cur.status === "alerting") {
          return withDeadmanFenceFields(
            {
              status: hasActiveNotifiedFenceLag ? "alerting" : "ok",
              reason: hasActiveNotifiedFenceLag ? "version_fence_lagging" : null,
              alertSince: hasActiveNotifiedFenceLag ? nowIso : null,
              lastAlertAt: cur.lastAlertAt,
              lastRecoveryAt: nowIso,
              recentEvents: appendDeadmanEvent(cur.recentEvents, {
                at: nowIso,
                kind: "recovered",
                status: recoveryAlertRes.status,
                summary: "V3 状态中枢恢复正常，旧告警已清除",
                detail: recoveryAlertRes.detail,
              }),
            },
            reconciledFence.fenceLaggingSince,
            reconciledFence.fenceNotifiedNodes,
          );
        }

        if (!reconciledFence.changed) return null;
        return withDeadmanFenceFields(
          {
            status: cur.status,
            reason: cur.reason,
            alertSince: cur.alertSince,
            lastAlertAt: cur.lastAlertAt,
            lastRecoveryAt: cur.lastRecoveryAt,
            recentEvents: cur.recentEvents,
          },
          reconciledFence.fenceLaggingSince,
          reconciledFence.fenceNotifiedNodes,
        );
      },
    );
  }

  invalidateStatusCache(env.DB);
  return {
    stored,
    ignoredStale: false,
    storageMode: mode,
  };
}

export async function ingestRawAutoCastLiveFloorSnapshot(
  env: Env,
  rawJson: Record<string, unknown>,
  nowMs: number,
  auth: { tenantSub: string; tenantEmail: string; space: TenantSpaceRecord },
  opts: { skipAlertDispatch?: boolean } = {},
): Promise<
  | {
      ok: true;
      stored: AutoCastStoredLiveFloorSnapshot;
      ignoredStale: boolean;
      storageMode: "d1" | "memory_fallback";
    }
  | { ok: false; error: "missing_required_fields" }
> {
  const nowIso = new Date(nowMs).toISOString();
  const normalizedV3 =
    rawJson && typeof rawJson === "object" ? normalizeV3SnapshotToLiveFloor(rawJson, nowIso) : null;
  const body: AutoCastLiveFloorPayload = normalizedV3 ?? (rawJson as unknown as AutoCastLiveFloorPayload);
  if (
    !body ||
    typeof body.collectorHost !== "string" ||
    !body.collectorHost.trim() ||
    !body.guardian ||
    !body.workloads ||
    !Array.isArray(body.stages) ||
    !Array.isArray(body.nodes) ||
    !Array.isArray(body.workerPools) ||
    !Array.isArray(body.activeEpisodes)
  ) {
    return { ok: false, error: "missing_required_fields" };
  }
  const res = await persistAutoCastLiveFloorSnapshot(env, body, nowMs, auth, opts);
  return { ok: true, ...res };
}

export async function handleIngestAutoCastLiveFloor(request: Request, env: Env): Promise<Response> {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const auth = await authenticateTenantIngestRequest(request, env, "autocast", nowIso);
  if (!auth.ok) {
    return jsonResponse({ error: auth.error }, auth.status);
  }

  let rawJson: Record<string, unknown>;
  try {
    rawJson = (await request.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: "invalid_json" }, 400);
  }
  const rawCollected =
    rawJson && typeof rawJson === "object"
      ? rawJson.collectedAt ?? (rawJson.schema === "opl.autocast.dashboard_snapshot.v3" ? rawJson.generated_at : undefined)
      : undefined;
  const collectedCheck = normalizeTelemetryCollectedAt(rawCollected, nowMs);
  if (collectedCheck.invalid) {
    return jsonResponse({ error: "invalid_collected_at" }, 400);
  }
  if (collectedCheck.clamped) {
    return jsonResponse({ error: "future_collected_at" }, 400);
  }
  const res = await ingestRawAutoCastLiveFloorSnapshot(env, rawJson, nowMs, auth);
  if (!res.ok) {
    return jsonResponse({ error: res.error }, 400);
  }
  return jsonResponse({
    ok: true,
    tenantSub: auth.tenantSub,
    side: "live_floor",
    collectorHost: res.stored.collectorHost,
    activeWorkCount: res.stored.activeWorkCount,
    poolsRunning: res.stored.guardian.poolsRunning,
    ignoredStale: res.ignoredStale,
    receivedAt: res.stored.receivedAt,
    storageMode: res.storageMode,
  });
}

export async function handleGetAutoCastLiveFloor(request: Request, env: Env): Promise<Response> {
  const auth = await requireTenantSession(request, env);
  if (!auth.ok) return auth.response;
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const target = await resolveTenantTargetForSession(env, auth.session, nowIso);
  const liveFloor = await getTenantVaultEntry<AutoCastStoredLiveFloorSnapshot>(
    env,
    target.tenantSub,
    VAULT_LIVE_FLOOR_KEY,
    nowIso,
  );
  const etag = `W/"lf-${target.tenantSub.slice(0, 10)}-${liveFloor?.collectedAt ?? "none"}-${liveFloor?.receivedAt ?? "none"}"`;
  return jsonResponseWithEtag(
    request,
    {
      ok: true,
      generatedAt: nowIso,
      liveFloor,
      liveFloorSyncSeconds: computeSecondsSince(liveFloor?.receivedAt, nowMs),
    },
    etag,
  );
}


