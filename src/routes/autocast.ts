import {
  sendOwnerOnlyHomeInfraAlert,
  sendOwnerOnlyOplLinkAlert,
  type ApnsHttpTransport,
} from "../alerts/dispatcher.ts";
import { getHomeInfraOwnerEmail } from "../auth/oidc.ts";
import { INSTANCE_CONFIG } from "../catalog.ts";
import { invalidateStatusCache } from "../storage.ts";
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
} from "../tenant/vault.ts";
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
} from "../types.ts";
import { jsonResponse, jsonResponseWithEtag, requireTenantSession } from "./http.ts";
import { computeMinutesSince, normalizeSha, reconcileAutoCastSnapshots } from "./autocast-legacy-v2.ts";
import {
  AUTOCAST_FENCE_LAG_DEADMAN_MINUTES,
  buildV3TopicDomains,
  formatFenceLagToken,
  mapV3ActionToStageMeta,
  mergeCanonicalV3Nodes,
  normalizeV3EpisodeStage,
} from "./autocast-formatters.ts";
import {
  actionToStageId,
  buildLiveFloorAlerts,
  buildLiveFloorNodesAndLeases,
  buildLiveFloorRecentFinished,
  buildLiveFloorSchedules,
  buildLiveFloorWorkerPools,
  buildLiveFloorWorkloadsAndStages,
  buildV3BottleneckList,
} from "./autocast-livefloor-ui.ts";

const VAULT_PROD_KEY = "autocast:prod";
const VAULT_PUB_KEY = "autocast:pub";
const VAULT_LIVE_FLOOR_KEY = "autocast:live_floor";
const VAULT_HISTORY_KEY = "autocast:history";
const VAULT_DEADMAN_KEY = "autocast:deadman";
const VAULT_SUMMARY_KEY = "autocast:summary";

const AUTOCAST_SNAPSHOT_TTL_SEC = 90 * 86_400;
const AUTOCAST_HISTORY_TTL_SEC = 120 * 86_400;
const AUTOCAST_NAV_CACHE_TTL_MS = 60_000;
const DEFAULT_AUTOCAST_STALE_MINUTES: number = INSTANCE_CONFIG.autoCast?.staleRunningMinutes ?? 20;
export { AUTOCAST_FENCE_LAG_DEADMAN_MINUTES } from "./autocast-formatters.ts";

const autoCastNavFallbackCache = new WeakMap<
  D1Database,
  Map<string, { value: AutoCastNavSummary | null; cachedUntilMs: number }>
>();

function getAutoCastNavCacheMap(
  db: D1Database,
): Map<string, { value: AutoCastNavSummary | null; cachedUntilMs: number }> {
  let map = autoCastNavFallbackCache.get(db);
  if (!map) {
    map = new Map();
    autoCastNavFallbackCache.set(db, map);
  }
  return map;
}

function toAutoCastNavSummary(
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

function defaultAutoCastDeadman(): AutoCastDeadmanState {
  return {
    status: "idle",
    reason: null,
    alertSince: null,
    lastAlertAt: null,
    lastRecoveryAt: null,
    recentEvents: [],
  };
}

function appendDeadmanEvent(
  events: AutoCastDeadmanEvent[],
  ev: AutoCastDeadmanEvent,
): AutoCastDeadmanEvent[] {
  return [ev, ...events].slice(0, 20);
}

function upsertHistoryDay(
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

function computeSecondsSince(iso: string | null | undefined, nowMs: number): number | null {
  if (!iso) return null;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return null;
  return Math.max(0, Math.round((nowMs - ts) / 1000));
}

async function readTenantAutoCastBundle(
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

function resolveV3Health(v3: AutoCastV3DashboardSnapshot): {
  state: HealthState;
  headline: string;
  headlineEn: string;
  subheadline: string;
  subheadlineEn: string;
  reasons: string[];
} {
  const autoRepairHandlingQuarantines =
    Boolean(v3.quarantine_repair?.enabled) &&
    Number(v3.quarantine_repair?.quarantined_active ?? v3.conservation_check?.quarantined_count ?? 0) > 0 &&
    Number(v3.quarantine_repair?.exhausted_count ?? 0) === 0;
  if (v3.view_model && v3.view_model.version >= 1 && v3.view_model.overall_state) {
    const vm = v3.view_model;
    const vmRaw = vm.overall_state;
    const vmState: HealthState =
      vmRaw === "operational" ? "operational" : vmRaw === "degraded" ? "degraded" : vmRaw === "outage" ? "outage" : "unknown";
    if (vmState !== "unknown") {
      const headline = vm.headline || v3.health?.headline || (vmState === "operational" ? "V3 状态中枢运行平稳" : "V3 状态中枢存在异常");
      const headlineEn = vm.headline_en || v3.health?.headline_en || vm.headline || v3.health?.headline || (vmState === "operational" ? "V3 State Hub healthy" : "V3 State Hub degraded");
      return {
        state: vmState,
        headline,
        headlineEn,
        subheadline: vm.subheadline ?? v3.health?.subheadline ?? "",
        subheadlineEn: vm.subheadline_en ?? v3.health?.subheadline_en ?? vm.subheadline ?? v3.health?.subheadline ?? "",
        reasons: Array.isArray(vm.health_reasons) ? vm.health_reasons : Array.isArray(v3.health?.reasons) ? v3.health.reasons : [],
      };
    }
  }
  if (v3.health) {
    const rawState: string =
      (v3.view_model && v3.view_model.version >= 1 && v3.view_model.overall_state)
        ? v3.view_model.overall_state
        : v3.health.state;
    const state: HealthState =
      rawState === "operational"
        ? "operational"
        : rawState === "degraded"
          ? "degraded"
          : rawState === "outage"
            ? "outage"
            : "unknown";
    const reasons = Array.isArray(v3.health.reasons) ? v3.health.reasons : [];
    const onlyAutoHealingQuarantine =
      autoRepairHandlingQuarantines &&
      state === "outage" &&
      reasons.length === 1 &&
      reasons[0] === "quarantined_episodes";
    if (state !== "unknown" && !onlyAutoHealingQuarantine) {
      return {
        state,
        headline: v3.health.headline,
        headlineEn: v3.health.headline_en || v3.health.headline,
        subheadline: v3.health.subheadline,
        subheadlineEn: v3.health.subheadline_en || v3.health.subheadline,
        reasons,
      };
    }
  }
  const cc = v3.conservation_check;
  if (!v3.invariants_ok) {
    return {
      state: "outage",
      headline: "V3 状态守恒不变量异常",
      headlineEn: "V3 conservation invariant drift detected",
      subheadline: `分区合计 ${cc.sum_partitions} 与活跃集数 ${cc.total_active} 不一致或存在重复租约`,
      subheadlineEn: `Partition sum ${cc.sum_partitions} differs from active episodes ${cc.total_active} or duplicate leases exist`,
      reasons: ["invariant_drift"],
    };
  }
  if (cc.quarantined_count > 0 && !autoRepairHandlingQuarantines) {
    return {
      state: "outage",
      headline: `隔离区存在 ${cc.quarantined_count} 集异常剧集待复核`,
      headlineEn: `${cc.quarantined_count} episode(s) quarantined for review`,
      subheadline: "其余产线队列继续推进，请排查隔离条目",
      subheadlineEn: "Remaining queues keep running; inspect quarantined episodes",
      reasons: ["quarantined_episodes"],
    };
  }
  if (cc.blocked_compliance_count > 0) {
    return {
      state: "outage",
      headline: `合规闸门拦截 ${cc.blocked_compliance_count} 集待修`,
      headlineEn: `${cc.blocked_compliance_count} episode(s) blocked by compliance gate`,
      subheadline: "对应剧集已阻断进入发布队列",
      subheadlineEn: "Blocked episodes are held back from publish queues",
      reasons: ["compliance_blocked"],
    };
  }
  const tp = v3.throughput;
  const hasDualRateFields = tp.stages_per_hour !== undefined || tp.sealed_ep_per_hour !== undefined;
  const dualZh = hasDualRateFields
    ? typeof tp.stages_per_hour === "number" && tp.stages_per_hour > 0
      ? typeof tp.sealed_ep_per_hour === "number" && tp.sealed_ep_per_hour > 0
        ? `成片 ${tp.sealed_ep_per_hour} 集/时 · 工序 ${tp.stages_per_hour} 次/时`
        : `成片封装中 · 工序 ${tp.stages_per_hour} 次/时`
      : "成片 0 集/时 · 工序 0 次/时"
    : `${tp.ep_per_hour} 集/小时`;
  const dualEn = hasDualRateFields
    ? typeof tp.stages_per_hour === "number" && tp.stages_per_hour > 0
      ? typeof tp.sealed_ep_per_hour === "number" && tp.sealed_ep_per_hour > 0
        ? `sealed ${tp.sealed_ep_per_hour} ep/h · stages ${tp.stages_per_hour}/h`
        : `sealing · stages ${tp.stages_per_hour}/h`
      : "sealed 0 ep/h · stages 0/h"
    : `${tp.ep_per_hour} ep/h`;
  return {
    state: "operational",
    headline: `V3 状态中枢运行平稳 · 近 ${tp.window_min} 分钟落盘 ${tp.committed_stages} / 发布回执 ${tp.published_acks}（${dualZh}）`,
    headlineEn: `V3 State Hub healthy · ${tp.committed_stages} commits / ${tp.published_acks} publish acks in ${tp.window_min}m (${dualEn})`,
    subheadline: `守恒恒等 ${cc.aligned_count}/${cc.total_active} 已对齐 · 待制作 ${cc.vault_pending_count} · 平台待同步 ${cc.live_pending_count} · 隔离 ${cc.quarantined_count}`,
    subheadlineEn: `Conserved ${cc.aligned_count}/${cc.total_active} aligned · Vault pending ${cc.vault_pending_count} · Live pending ${cc.live_pending_count} · Quarantined ${cc.quarantined_count}`,
    reasons: [],
  };
}

function deriveV3RunnerState(v3: AutoCastV3DashboardSnapshot): "idle" | "running" | "stalled" | "paused" {
  const vmState = v3.view_model && v3.view_model.version >= 1 ? v3.view_model.runner_state : undefined;
  if (vmState === "idle" || vmState === "running" || vmState === "stalled" || vmState === "paused") {
    return vmState as "idle" | "running" | "stalled" | "paused";
  }
  const health = resolveV3Health(v3);
  if (health.reasons.includes("publisher_offline")) return "stalled";
  if ((v3.queue_depth?.active_leases ?? 0) > 0 || (v3.activity?.publisher_online && (v3.throughput?.published_acks ?? 0) > 0)) {
    return "running";
  }
  return "idle";
}

function projectV3AutoCastView(
  target: { tenantSub: string; tenantEmail: string },
  liveFloor: AutoCastStoredLiveFloorSnapshot,
  v3: AutoCastV3DashboardSnapshot,
  history: AutoCastHistoryDay[],
  deadman: AutoCastDeadmanState,
  staleRunningMinutes: number,
  nowMs: number,
): AutoCastView {
  const health = resolveV3Health(v3);
  const cc = v3.conservation_check;
  const vmCons = v3.view_model && v3.view_model.version >= 1 ? v3.view_model.conservation : undefined;
  const vmFleet = v3.view_model && v3.view_model.version >= 1 ? v3.view_model.fleet_summary : undefined;
  const ov = v3.overview;
  const acctsMeta = ov?.accounts_meta || {};
  const acctEntries = Object.values(v3.accounts || {});
  const defaultAcctId = acctEntries[0]?.account_id || "default";

  const totalActive = vmCons?.total_active !== undefined ? Number(vmCons.total_active) : Number(cc.total_active || 0);
  const alignedCount = vmCons?.aligned !== undefined ? Number(vmCons.aligned) : Number(cc.aligned_count || 0);
  const vaultPendingCount = vmCons?.vault_pending !== undefined ? Number(vmCons.vault_pending) : Number(cc.vault_pending_count || 0);
  const quarantinedCount = vmCons?.quarantined !== undefined ? Number(vmCons.quarantined) : Number(cc.quarantined_count || 0);

  const totalSeries = acctEntries.reduce((acc, a) => acc + Number(a.series_count || 0), 0) || (ov?.series?.length ?? 0);
  const vmTotals = v3.view_model && v3.view_model.version >= 1 ? v3.view_model.action_totals : undefined;
  const totalPublishNew =
    vmTotals?.publish_new !== undefined
      ? Number(vmTotals.publish_new)
      : acctEntries.reduce((acc, a) => acc + Number(a.action_breakdown?.publish_new || 0), 0);
  const totalSwap =
    vmTotals?.swap_total !== undefined
      ? Number(vmTotals.swap_total)
      : acctEntries.reduce(
          (acc, a) =>
            acc +
            Number(a.action_breakdown?.swap_video || 0) +
            Number(a.action_breakdown?.swap_cover || 0) +
            Number(a.action_breakdown?.swap_copy || 0) +
            Number(a.action_breakdown?.swap_carousel || 0),
          0,
        );
  const liveTotalEpisodes =
    vmCons?.live_published !== undefined
      ? Number(vmCons.live_published)
      : acctEntries.reduce(
          (acc, a) =>
            acc +
            Number(
              a.live_published_count ??
                a.aligned_count +
                  Number(a.action_breakdown?.swap_video || 0) +
                  Number(a.action_breakdown?.swap_cover || 0) +
                  Number(a.action_breakdown?.swap_copy || 0) +
                  Number(a.action_breakdown?.swap_carousel || 0),
            ),
          0,
        );
  const sealedEpisodes =
    vmCons?.sealed_ready !== undefined
      ? Number(vmCons.sealed_ready)
      : Math.max(0, totalActive - vaultPendingCount - quarantinedCount);
  const runnerState = deriveV3RunnerState(v3);

  const reconciledSeries: AutoCastReconciledSeries[] = (ov?.series || []).map((s) => {
    const am = acctsMeta[s.account_id];
    const eps: AutoCastReconciledEpisode[] = (s.episodes || []).map((e) => {
      const stage = normalizeV3EpisodeStage(e.st);
      const isAligned = stage === "live_verified";
      return {
        episodeId: e.id,
        number: e.n || 1,
        title: e.t || e.id,
        episodeDir: e.id,
        stage,
        ...(e.act ? { pendingAction: e.act } : {}),
        localStyleId: (s.style_id || "papercut_theatre") as AutoCastStyleId,
        liveStyleId: stage === "live_verified" || stage === "live_outdated" ? ((s.style_id || "papercut_theatre") as AutoCastStyleId) : null,
        tier: "papercut_60s",
        noteId: e.nid || null,
        localVideoSha12: e.sha || null,
        liveVideoSha12: isAligned ? (e.sha || null) : null,
        shaAligned: isAligned,
        ...(typeof e.dur === "number" ? { durationSeconds: e.dur } : {}),
        qaScore50: typeof e.qa === "number" ? e.qa : null,
      };
    });
    const graduated = s.planned_count > 0 && s.live_verified_count === s.planned_count;
    return {
      seriesId: s.series_id,
      displayName: s.display_name || s.series_id,
      accountId: s.account_id,
      accountName: am?.display_name || s.account_id,
      accountNameEn: am?.display_name_en || am?.display_name || s.account_id,
      engineId: s.engine_id || "opl-autocast",
      mediaKind: s.media_kind || "video",
      topicDomainId: s.topic_domain_id || "general_content",
      topicDomainLabel: s.topic_domain_label || "综合科普专题",
      topicDomainLabelEn: s.topic_domain_label_en || "General Content",
      styleId: (s.style_id || "papercut_theatre") as AutoCastStyleId,
      editionLabel: s.edition_label || null,
      editionLabelEn: s.edition_label_en || null,
      firstPublishedAt: s.first_published_at || null,
      scheduledPremiereDate: s.scheduled_premiere_date || null,
      plannedCount: s.planned_count,
      sealedCount: s.sealed_count,
      liveVerifiedCount: s.live_verified_count,
      liveOutdatedCount: s.live_outdated_count,
      stagedPendingCount: s.staged_pending_count,
      localOnlyCount: s.local_only_count,
      papercutLiveCount: s.live_verified_count + s.live_outdated_count,
      graduated,
      views: Number(s.views || 0),
      collects: Number(s.collects || 0),
      likes: Number(s.likes || 0),
      riseFans: Number(s.rise_fans || 0),
      episodes: eps,
    };
  });

  const topicDomains = buildV3TopicDomains(reconciledSeries, defaultAcctId);
  const topicCountByAcct = new Map<string, Set<string>>();
  for (const s of reconciledSeries) {
    const aid = s.accountId || defaultAcctId;
    const set = topicCountByAcct.get(aid) ?? new Set<string>();
    set.add(s.topicDomainId || "general_content");
    topicCountByAcct.set(aid, set);
  }

  const accounts: AutoCastAccountSummary[] = acctEntries.map((a) => {
    const am = acctsMeta[a.account_id];
    const met = am?.metrics;
    const acctSealed = Math.max(0, a.vault_ready_count ?? a.total_active - a.vault_pending_count - Number(a.quarantined_count || 0));
    const swapCnt =
      Number(a.action_breakdown?.swap_video || 0) +
      Number(a.action_breakdown?.swap_cover || 0) +
      Number(a.action_breakdown?.swap_copy || 0) +
      Number(a.action_breakdown?.swap_carousel || 0);
    const pubNewCnt = Number(a.action_breakdown?.publish_new || 0);
    const livePub = Number(met?.account_inventory_total ?? a.live_published_count ?? a.aligned_count + swapCnt);
    const warmupSilent = a.warmup_daily_cap === 0;
    const views = Number(met?.total_views || 0);
    const collects = Number(met?.total_collects || 0);
    return {
      accountId: a.account_id,
      displayName: am?.display_name || a.display_name || a.account_id,
      displayNameEn: am?.display_name_en || am?.display_name || a.display_name || a.account_id,
      status: warmupSilent ? "paused" : (am?.status || "active"),
      statusLabel: warmupSilent ? "养号静默期" : (am?.status_label || "运行中"),
      statusLabelEn: warmupSilent ? "Warmup Silent" : (am?.status_label_en || "Active"),
      workshopId: am?.workshop_id || undefined,
      publishStationId: am?.publish_station_id || undefined,
      audienceLabel: am?.audience_label || undefined,
      audienceLabelEn: am?.audience_label_en || undefined,
      attributes: Array.isArray(am?.attributes) ? am!.attributes! : undefined,
      primaryPlatform: am?.primary_platform || "xiaohongshu",
      secondaryPlatforms: Array.isArray(am?.secondary_platforms) ? am!.secondary_platforms! : [],
      engines: ["opl-autocast"],
      mediaKinds: (() => {
        const set = new Set<AutoCastMediaKind>(["video"]);
        if (Number(a.action_breakdown?.swap_carousel || 0) > 0) set.add("image_carousel");
        for (const rs of reconciledSeries) {
          if (rs.accountId === a.account_id && rs.mediaKind) set.add(rs.mediaKind);
        }
        return [...set];
      })(),
      topicDomainCount: topicCountByAcct.get(a.account_id)?.size ?? 0,
      topicCount: Number(a.series_count || 0),
      deliveredSeriesCount: Number(a.series_count || 0),
      planningSeriesCount: 0,
      plannedEpisodes: a.total_active,
      sealedEpisodes: acctSealed,
      graduatedSeriesCount: reconciledSeries.filter((s) => s.accountId === a.account_id && s.graduated).length,
      liveVerifiedEpisodes: a.aligned_count,
      liveOutdatedEpisodes: swapCnt,
      stagedPendingEpisodes: pubNewCnt,
      localOnlyEpisodes: a.vault_pending_count,
      accountInventoryTotal: livePub,
      vaultGib: Number(am?.vault_gib || 0),
      runnerState: warmupSilent ? "paused" : runnerState,
      batchLabel: null,
      totalViews: views,
      totalCollects: collects,
      totalLikes: Number(met?.total_likes || 0),
      totalComments: Number(met?.total_comments || 0),
      totalShares: Number(met?.total_shares || 0),
      totalRiseFans: Number(met?.total_rise_fans || 0),
      saveRatePct: views > 0 ? Math.round((collects / views) * 10_000) / 100 : 0,
    };
  });

  const workshops: AutoCastWorkshopInfo[] = (ov?.matrix_meta?.workshops || []).map((ws) => ({
    workshopId: ws.workshop_id,
    name: ws.name,
    nameEn: ws.name_en,
    capabilitySummary: ws.capability_summary,
    capabilitySummaryEn: ws.capability_summary_en,
    studios: ws.studios,
    engines: ws.engines || ["opl-autocast"],
    nodeSlot: ws.node_slot || null,
    status: ws.status || "active",
    attributes: ws.attributes,
    accountIds: accounts.filter((a) => a.workshopId === ws.workshop_id).map((a) => a.accountId),
  }));

  const publishStations: AutoCastPublishStationInfo[] = (ov?.matrix_meta?.publish_stations || []).map((st) => ({
    stationId: st.station_id,
    name: st.name,
    nameEn: st.name_en,
    role: st.role,
    capabilitySummary: st.capability_summary,
    capabilitySummaryEn: st.capability_summary_en,
    nodeSlot: st.node_slot || null,
    attributes: st.attributes,
    runnerState: st.role === "primary_unified" ? runnerState : "idle",
    online: st.role === "primary_unified" ? Boolean(v3.activity?.publisher_online) : true,
    accountIds: accounts.filter((a) => a.publishStationId === st.station_id).map((a) => a.accountId),
  }));

  const matrix: AutoCastMatrixView = {
    matrixId: ov?.matrix_meta?.matrix_id || "content-matrix-v3",
    registeredEngines: ov?.matrix_meta?.registered_engines || ["opl-autocast"],
    dashboardContract: ov?.matrix_meta?.dashboard_contract
      ? {
          panelTitle: ov.matrix_meta.dashboard_contract.panel_title,
          panelTitleEn: ov.matrix_meta.dashboard_contract.panel_title_en,
          itemUnit: ov.matrix_meta.dashboard_contract.item_unit,
          itemUnitEn: ov.matrix_meta.dashboard_contract.item_unit_en,
          seriesUnit: ov.matrix_meta.dashboard_contract.series_unit,
          seriesUnitEn: ov.matrix_meta.dashboard_contract.series_unit_en,
          openAttributes: ov.matrix_meta.dashboard_contract.open_attributes,
        }
      : undefined,
    vault: v3.vault
      ? {
          vaultId: v3.vault.vault_id || "content-vault",
          totalVaultGib: Number(v3.vault.total_vault_gib || 0),
          totalTib: typeof v3.vault.total_tib === "number" ? v3.vault.total_tib : null,
          freeTib: typeof v3.vault.free_tib === "number" ? v3.vault.free_tib : null,
        }
      : null,
    workshops,
    publishStations,
    accounts,
    topicDomains,
    totalTopicCount: totalSeries,
  };

  const upgradeCandidates: AutoCastUpgradeCandidate[] = reconciledSeries
    .filter((s) => s.sealedCount > 0 && (s.views > 0 || s.collects > 0 || s.liveOutdatedCount > 0))
    .map((s) => {
      const saveRatePct = s.views > 0 ? ((s.collects / s.views) * 100).toFixed(1) : "0.0";
      const priorityScore = Math.round(
        s.views + s.collects * 8 + s.likes * 2 + s.riseFans * 30 + s.liveOutdatedCount * 1000,
      );
      return {
        seriesId: s.seriesId,
        displayName: s.displayName,
        accountId: s.accountId,
        topicDomainId: s.topicDomainId,
        topicDomainLabel: s.topicDomainLabel,
        topicDomainLabelEn: s.topicDomainLabelEn,
        currentStyleId: s.styleId,
        episodeCount: s.plannedCount,
        outdatedOrCollageCount: s.liveOutdatedCount,
        views: s.views,
        collects: s.collects,
        likes: s.likes,
        riseFans: s.riseFans,
        priorityScore,
        recommendation:
          s.liveOutdatedCount > 0
            ? `本机有 ${s.liveOutdatedCount} 集勘误更新待同步替换`
            : `播藏率 ${saveRatePct}% · 长尾高需求选题（适合后续延展或精品重做）`,
      };
    })
    .sort((a, b) => b.priorityScore - a.priorityScore)
    .slice(0, 20);

  const topEpisodes: AutoCastTopEpisodeTrafficItem[] = (ov?.top_episodes || []).map((t, idx) => ({
    accountId: t.account_id,
    seriesDisplayName: t.series_display_name,
    episode: String(idx + 1).padStart(2, "0"),
    title: t.title,
    noteId: "",
    views: Number(t.views || 0),
    likes: Number(t.likes || 0),
    collects: Number(t.collects || 0),
    riseFans: Number(t.rise_fans || 0),
    avgViewTimeSec: typeof t.avg_view_time_sec === "number" ? t.avg_view_time_sec : null,
  }));

  const v3Nodes = mergeCanonicalV3Nodes(v3.nodes || []);
  const computeNodes = v3Nodes.filter(
    (n) =>
      String(n.node_id || "").toUpperCase() !== "PUB-03" &&
      (!String(n.role || "").toLowerCase().includes("publisher") || String(n.role || "").toLowerCase().includes("render")),
  );
  const onlineComputeNodes = computeNodes.filter((n) => n.status === "online");
  const capComputeNodes = onlineComputeNodes.length > 0 ? onlineComputeNodes : computeNodes;
  const pubNode = v3Nodes.find((n) => String(n.node_id || "").toUpperCase() === "PUB-03" || String(n.role || "").toLowerCase().includes("publisher"));
  const hubNode = v3Nodes.find((n) => String(n.role || "").toLowerCase().includes("state-hub")) || v3Nodes.find((n) => typeof (n.slots as Record<string, unknown> | undefined)?.host_disk_free_gib === "number");
  const hubSlots = (hubNode?.slots || {}) as Record<string, unknown>;
  const pubSlots = (pubNode?.slots || {}) as Record<string, unknown>;
  const busyRenderSlots = onlineComputeNodes.reduce((acc, n) => acc + Number((n.slots as Record<string, unknown> | undefined)?.render_busy || 0), 0);
  const totalRenderSlots = capComputeNodes.reduce((acc, n) => acc + Number((n.slots as Record<string, unknown> | undefined)?.render_total || 0), 0);
  const busyVoiceSlots = onlineComputeNodes.reduce((acc, n) => acc + Number((n.slots as Record<string, unknown> | undefined)?.tts_busy || 0), 0);
  const totalVoiceSlots = capComputeNodes.reduce((acc, n) => acc + Number((n.slots as Record<string, unknown> | undefined)?.tts_total || 0), 0);
  const onlineComputeCount = onlineComputeNodes.length;
  const qaScores = (v3.recent_events || []).map((e) => e.qa_score).filter((x): x is number => typeof x === "number" && x > 0);
  const qaAvg = qaScores.length > 0 ? Math.round((qaScores.reduce((a, b) => a + b, 0) / qaScores.length) * 10) / 10 : null;
  const pubActiveTasks = Array.isArray(pubSlots.active_tasks) ? (pubSlots.active_tasks as Array<Record<string, unknown>>) : [];
  const pubRecent = (v3.recent_events || [])
    .filter((e) => e.event_type === "published_ack")
    .slice(0, 4)
    .map((e) => `[${mapV3ActionToStageMeta(e.action_kind).label}] ${e.series_display_name || e.series_id} · ${e.title || e.episode_key}`);

  const v3Lanes: AutoCastV3Lanes = {
    workshop: {
      online: vmFleet ? vmFleet.online_compute_nodes > 0 : onlineComputeCount > 0,
      activeNodes: vmFleet ? Number(vmFleet.online_compute_nodes) : onlineComputeCount,
      totalNodes: vmFleet ? Math.max(Number(vmFleet.total_compute_nodes), 1) : Math.max(computeNodes.length, 1),
      busyRenderSlots: vmFleet ? Number(vmFleet.busy_render_slots) : busyRenderSlots,
      totalRenderSlots: vmFleet ? Number(vmFleet.total_render_slots) : totalRenderSlots,
      busyVoiceSlots: vmFleet ? Number(vmFleet.busy_voice_slots) : busyVoiceSlots,
      totalVoiceSlots: vmFleet ? Number(vmFleet.total_voice_slots) : totalVoiceSlots,
      qaAvg,
      hostDiskFreeGib: typeof hubSlots.host_disk_free_gib === "number" ? hubSlots.host_disk_free_gib : null,
      hostDiskUsedPct: typeof hubSlots.host_disk_used_pct === "number" ? hubSlots.host_disk_used_pct : null,
      latestSummary:
        v3.throughput.stages_per_hour !== undefined || v3.throughput.sealed_ep_per_hour !== undefined
          ? typeof v3.throughput.stages_per_hour === "number" && v3.throughput.stages_per_hour > 0
            ? typeof v3.throughput.sealed_ep_per_hour === "number" && v3.throughput.sealed_ep_per_hour > 0
              ? `活跃 ${v3.throughput.active_burst_min ?? v3.throughput.window_min}m 落盘 ${v3.throughput.committed_stages} 次 · 成片 ${v3.throughput.sealed_ep_per_hour} 集/时 · 工序 ${v3.throughput.stages_per_hour} 次/时`
              : `活跃 ${v3.throughput.active_burst_min ?? v3.throughput.window_min}m 落盘 ${v3.throughput.committed_stages} 次 · 成片封装中 · 工序 ${v3.throughput.stages_per_hour} 次/时`
            : `近 ${v3.throughput.window_min} 分钟落盘 ${v3.throughput.committed_stages} 次 · 成片 0 集/时 · 工序 0 次/时`
          : `近 ${v3.throughput.window_min} 分钟落盘 ${v3.throughput.committed_stages} 次 · 速率 ${v3.throughput.ep_per_hour} 集/小时`,
      latestSummaryEn:
        v3.throughput.stages_per_hour !== undefined || v3.throughput.sealed_ep_per_hour !== undefined
          ? typeof v3.throughput.stages_per_hour === "number" && v3.throughput.stages_per_hour > 0
            ? typeof v3.throughput.sealed_ep_per_hour === "number" && v3.throughput.sealed_ep_per_hour > 0
              ? `Active ${v3.throughput.active_burst_min ?? v3.throughput.window_min}m: ${v3.throughput.committed_stages} commits · ${v3.throughput.sealed_ep_per_hour} ep/h · ${v3.throughput.stages_per_hour} stages/h`
              : `Active ${v3.throughput.active_burst_min ?? v3.throughput.window_min}m: ${v3.throughput.committed_stages} commits · sealing · ${v3.throughput.stages_per_hour} stages/h`
            : `${v3.throughput.committed_stages} commits in ${v3.throughput.window_min}m · 0 ep/h · 0 stages/h`
          : `${v3.throughput.committed_stages} commits in ${v3.throughput.window_min}m · ${v3.throughput.ep_per_hour} ep/h`,
    },
    publisher: {
      online: vmFleet ? Boolean(vmFleet.publisher_online) : Boolean(v3.activity?.publisher_online),
      state: runnerState,
      activeTasksCount: pubActiveTasks.length,
      outboxPending: Number(pubSlots.outbox_pending || 0),
      publishedLastHour: Number(v3.throughput?.published_acks || 0),
      currentItem: pubActiveTasks[0] ? String(pubActiveTasks[0].episode_title || "") : null,
      batchLabel: null,
      diskFreeGib: typeof pubSlots.disk_free_gib === "number" ? pubSlots.disk_free_gib : null,
      diskUsedPct: typeof pubSlots.disk_used_pct === "number" ? pubSlots.disk_used_pct : null,
      recentSummaries: pubRecent,
    },
  };

  return {
    tenantSub: target.tenantSub,
    ownerEmail: target.tenantEmail,
    overallState: health.state,
    headline: health.headline,
    headlineEn: health.headlineEn,
    subheadline: health.subheadline,
    subheadlineEn: health.subheadlineEn,
    staleRunningMinutes,
    prodSyncMinutes: null,
    pubSyncMinutes: null,
    liveFloorSyncSeconds: computeSecondsSince(liveFloor.receivedAt, nowMs),
    funnel: {
      totalSeries,
      planningSeriesCount: 0,
      planningEpisodesCount: 0,
      plannedEpisodes: totalActive,
      sealedEpisodes,
      liveTotalEpisodes,
      prototypeNotesCount: 0,
      liveAlignedEpisodes: alignedCount,
      liveOutdatedEpisodes: totalSwap,
      stagedPendingPublishEpisodes: totalPublishNew,
      localOnlyEpisodes: vaultPendingCount,
      papercutSealedEpisodes: sealedEpisodes,
      papercutLiveEpisodes: liveTotalEpisodes,
      graduatedSeriesCount: reconciledSeries.filter((s) => s.graduated).length,
    },
    matrix,
    production: null,
    publish: null,
    liveFloor,
    reconciledSeries,
    upgradeCandidates,
    topEpisodes,
    metricsRefreshedAt: ov?.metrics_refreshed_at || null,
    v3Lanes,
    history,
    deadman,
  };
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
    setTenantVaultEntry(env, target.tenantSub, VAULT_DEADMAN_KEY, nextDeadman, AUTOCAST_HISTORY_TTL_SEC, nowMs),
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

export function normalizeV3SnapshotToLiveFloor(
  raw: Record<string, unknown>,
  nowIso: string,
): AutoCastLiveFloorPayload | null {
  if (raw.schema !== "opl.autocast.dashboard_snapshot.v3" || typeof raw.conservation_check !== "object" || !raw.conservation_check) {
    return null;
  }
  const snap = raw as unknown as AutoCastV3DashboardSnapshot & { collectorHost?: string; collectedAt?: string };
  const collectedAtIso = (typeof snap.collectedAt === "string" && snap.collectedAt.trim()) || snap.generated_at || nowIso;
  const vm = snap.view_model && snap.view_model.version >= 1 ? snap.view_model : undefined;
  const cc = snap.conservation_check;
  const accts = Object.values(snap.accounts || {});
  const mergedNodes = mergeCanonicalV3Nodes(snap.nodes || []);
  const onlineNodes = mergedNodes.filter((n) => n.status === "online");
  const v3Health = resolveV3Health(snap);

  const { bnList, bnByStage } = buildV3BottleneckList(snap, v3Health.state);
  const mappedAlerts = buildLiveFloorAlerts(snap, bnList, nowIso);
  const nodesRes = buildLiveFloorNodesAndLeases(snap, mergedNodes, onlineNodes, nowIso);
  if (nodesRes.fenceLagAlert && !mappedAlerts.some((a) => a.id.startsWith("v3_version_fence_lagging"))) {
    const firstNonCritIdx = mappedAlerts.findIndex((a) => a.level !== "critical");
    if (firstNonCritIdx < 0) mappedAlerts.push(nodesRes.fenceLagAlert);
    else mappedAlerts.splice(firstNonCritIdx, 0, nodesRes.fenceLagAlert);
    if (mappedAlerts.length > 12) mappedAlerts.length = 12;
  }

  const recentFinished = buildLiveFloorRecentFinished(snap);
  const collectedAtMs = Date.parse(collectedAtIso);
  const nowRefMs = Number.isFinite(collectedAtMs) ? collectedAtMs : Date.parse(nowIso);
  const activeCooldowns = (Array.isArray(snap.worker_health) ? snap.worker_health : []).filter((w) => {
    if (!w || Number(w.consecutive_failures || 0) <= 0) return false;
    if (typeof w.cooldown_until !== "string" || !w.cooldown_until.trim()) return false;
    const untilMs = Date.parse(w.cooldown_until);
    return Number.isFinite(untilMs) && untilMs > nowRefMs;
  });
  const activeCooldownsByAction = new Map<string, (typeof activeCooldowns)[number]>();
  for (const w of activeCooldowns) {
    const ak = String(w.action_kind || "").trim();
    if (!ak) continue;
    const prev = activeCooldownsByAction.get(ak);
    if (!prev || Number(w.consecutive_failures || 0) > Number(prev.consecutive_failures || 0)) {
      activeCooldownsByAction.set(ak, w);
    }
  }
  const activeCooldownsByStage = new Map<string, (typeof activeCooldowns)[number]>();
  for (const [ak, w] of activeCooldownsByAction.entries()) {
    const sid = actionToStageId(ak);
    const prev = activeCooldownsByStage.get(sid);
    if (!prev || Number(w.consecutive_failures || 0) > Number(prev.consecutive_failures || 0)) {
      activeCooldownsByStage.set(sid, w);
    }
  }
  const calcAgeSec = (isoStr?: string | null): number | null => {
    if (typeof isoStr !== "string" || !isoStr.trim()) return null;
    const t = Date.parse(isoStr);
    if (!Number.isFinite(t) || !Number.isFinite(nowRefMs)) return null;
    return Math.max(0, Math.round((nowRefMs - t) / 1000));
  };
  const pubNodeLive = nodesRes.liveNodes.find((n) => n.nodeId === "PUB-03");
  const publisherOnline = Boolean(vm?.fleet_summary?.publisher_online ?? snap.activity?.publisher_online ?? pubNodeLive?.online);

  const workerPools = buildLiveFloorWorkerPools(
    snap,
    accts,
    nodesRes.liveNodes,
    nodesRes.runningEpisodes,
    activeCooldownsByAction,
    publisherOnline,
    calcAgeSec,
  );
  const { inPlaceSchedule, premiereSchedule } = buildLiveFloorSchedules(snap);
  const { workloads, stages, activeWorkCount } = buildLiveFloorWorkloadsAndStages({
    snap,
    vm,
    accts,
    collectedAtIso,
    bnByStage,
    activeCooldownsByStage,
    runningEpisodes: nodesRes.runningEpisodes,
    nodesRes,
  });

  const preprodTasks = Array.isArray(snap.preprod?.tasks)
    ? snap.preprod!.tasks!.map((t) => {
        const meta = snap.overview?.accounts_meta?.[t.account_id];
        const acct = snap.accounts?.[t.account_id];
        const zh = (meta?.display_name || acct?.display_name || t.account_id).trim();
        const en = (meta?.display_name_en || acct?.display_name_en || zh).trim();
        return {
          ...t,
          account_display_name: t.account_display_name || zh,
          account_display_name_en: t.account_display_name_en || en,
        };
      })
    : [];
  const totalActive = vm?.conservation?.total_active !== undefined ? Number(vm.conservation.total_active) : Number(cc.total_active || 0);
  const alignedCount = vm?.conservation?.aligned !== undefined ? Number(vm.conservation.aligned) : Number(cc.aligned_count || 0);
  const sumPartitions = vm?.conservation?.sum_partitions !== undefined ? Number(vm.conservation.sum_partitions) : Number(cc.sum_partitions || 0);
  const invariantsOk = vm?.conservation?.ok !== undefined ? Boolean(vm.conservation.ok) : Boolean(snap.invariants_ok);

  return {
    schema: "opl.autocast.dashboard_snapshot.v3",
    collectorHost: (typeof snap.collectorHost === "string" && snap.collectorHost.trim()) || "OPL-V3-STATE-HUB",
    collectedAt: collectedAtIso,
    activeWorkCount,
    guardian: {
      online: invariantsOk,
      vaultMounted: Boolean(snap.vault?.vault_mounted ?? true),
      uptimeSeconds: 0,
      managedPoolsTotal: Math.max(1, workerPools.length || mergedNodes.length),
      poolsRunning: workerPools.filter((p) => p.state === "running").length,
      poolsCompleted: alignedCount,
      totalAutoHeals: Number(snap.quarantine_repair?.repaired_total || 0),
      lastHealSummary: invariantsOk
        ? Number(snap.quarantine_repair?.repaired_total || 0) > 0
          ? `状态守恒已校验 (${sumPartitions} / ${totalActive}) · 自动修复已自愈 ${Number(snap.quarantine_repair?.repaired_total || 0)} 集`
          : `状态守恒已校验 (${sumPartitions} / ${totalActive})`
        : "状态守恒待复核",
      lastHealSummaryEn: invariantsOk
        ? Number(snap.quarantine_repair?.repaired_total || 0) > 0
          ? `Conservation verified (${sumPartitions} / ${totalActive}) · Auto-healed ${Number(snap.quarantine_repair?.repaired_total || 0)}`
          : `Conservation verified (${sumPartitions} / ${totalActive})`
        : "Conservation check needs review",
    },
    workloads,
    stages,
    nodes: nodesRes.liveNodes,
    workerPools,
    activeEpisodes: [...nodesRes.runningEpisodes, ...recentFinished].slice(0, 48),
    ...(inPlaceSchedule.length > 0 ? { inPlaceSchedule } : {}),
    ...(premiereSchedule.length > 0 ? { premiereSchedule } : {}),
    ...(mappedAlerts.length > 0 ? { alerts: mappedAlerts } : {}),
    ...(preprodTasks.length > 0 ? { preprodTasks } : {}),
    v3Snapshot: snap,
  };
}

interface OnlineLaggingFenceNodeInfo {
  nodeId: string;
  laggingSubEngines: string[];
  signature: string;
}

interface DueLaggingFenceNodeInfo extends OnlineLaggingFenceNodeInfo {
  sinceIso: string;
  elapsedMs: number;
}

function extractOnlineLaggingFenceNodes(
  nodes: AutoCastLiveFloorNode[] | undefined,
): OnlineLaggingFenceNodeInfo[] {
  if (!Array.isArray(nodes)) return [];
  const out: OnlineLaggingFenceNodeInfo[] = [];
  for (const n of nodes) {
    if (!n || !n.online || n.nodeId === "PUB-03" || n.versionFenceState !== "lagging") continue;
    const laggingSubEngines = Array.isArray(n.laggingSubEngines) ? [...n.laggingSubEngines] : [];
    out.push({
      nodeId: n.nodeId,
      laggingSubEngines,
      signature: laggingSubEngines.join(",") || "lagging",
    });
  }
  return out;
}

function areStringRecordsEqual(
  a: Record<string, string> | undefined,
  b: Record<string, string>,
): boolean {
  const aObj = a ?? {};
  const aKeys = Object.keys(aObj);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  return bKeys.every((k) => aObj[k] === b[k]);
}

function areNotifiedRecordsEqual(
  a: Record<string, AutoCastDeadmanFenceNotifiedEntry> | undefined,
  b: Record<string, AutoCastDeadmanFenceNotifiedEntry>,
): boolean {
  const aObj = a ?? {};
  const aKeys = Object.keys(aObj);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  return bKeys.every(
    (k) => aObj[k]?.alertedAt === b[k]?.alertedAt && aObj[k]?.signature === b[k]?.signature,
  );
}

function reconcileDeadmanFenceLagState(
  prevSince: Record<string, string> | undefined,
  prevNotified: Record<string, AutoCastDeadmanFenceNotifiedEntry> | undefined,
  onlineLagging: OnlineLaggingFenceNodeInfo[],
  defaultSinceIso: string,
): {
  fenceLaggingSince: Record<string, string>;
  fenceNotifiedNodes: Record<string, AutoCastDeadmanFenceNotifiedEntry>;
  changed: boolean;
} {
  const nextSince: Record<string, string> = {};
  const nextNotified: Record<string, AutoCastDeadmanFenceNotifiedEntry> = {};
  for (const item of onlineLagging) {
    const existingSince = prevSince?.[item.nodeId];
    nextSince[item.nodeId] =
      existingSince && Number.isFinite(Date.parse(existingSince)) ? existingSince : defaultSinceIso;
    const existingNotif = prevNotified?.[item.nodeId];
    if (existingNotif) {
      nextNotified[item.nodeId] = existingNotif;
    }
  }
  const changed =
    !areStringRecordsEqual(prevSince, nextSince) ||
    !areNotifiedRecordsEqual(prevNotified, nextNotified);
  return {
    fenceLaggingSince: nextSince,
    fenceNotifiedNodes: nextNotified,
    changed,
  };
}

function withDeadmanFenceFields(
  base: Omit<AutoCastDeadmanState, "fenceLaggingSince" | "fenceNotifiedNodes">,
  fenceLaggingSince: Record<string, string>,
  fenceNotifiedNodes: Record<string, AutoCastDeadmanFenceNotifiedEntry>,
): AutoCastDeadmanState {
  return {
    ...base,
    ...(Object.keys(fenceLaggingSince).length > 0 ? { fenceLaggingSince } : {}),
    ...(Object.keys(fenceNotifiedNodes).length > 0 ? { fenceNotifiedNodes } : {}),
  };
}

function buildFenceLagDeadmanPushPayload(dueNodes: DueLaggingFenceNodeInfo[]): {
  title: string;
  summary: string;
  details: string[];
  earliestSinceIso: string;
} {
  const sortedByAge = [...dueNodes].sort((a, b) => b.elapsedMs - a.elapsedMs);
  const earliestSinceIso = sortedByAge[0]?.sinceIso ?? new Date().toISOString();
  const maxMinutes = Math.max(
    AUTOCAST_FENCE_LAG_DEADMAN_MINUTES,
    Math.floor((sortedByAge[0]?.elapsedMs ?? 0) / 60_000),
  );
  const nodeIdsZh = dueNodes.map((d) => d.nodeId).join("、");
  const title =
    dueNodes.length === 1
      ? `算力节点 ${nodeIdsZh} 版本栅栏持续落后 (${maxMinutes}m)`
      : `${dueNodes.length} 台算力节点（${nodeIdsZh}）版本栅栏持续落后 (${maxMinutes}m)`;
  const summary =
    dueNodes.length === 1
      ? `在线算力节点 ${nodeIdsZh} 子引擎版本落后已持续 ${maxMinutes} 分钟（超过 ${AUTOCAST_FENCE_LAG_DEADMAN_MINUTES} 分钟阈值），已被版本栅栏持续拦截，请同步工作台清单触发热重载。`
      : `${dueNodes.length} 台在线算力节点（${nodeIdsZh}）子引擎版本落后已持续超过 ${AUTOCAST_FENCE_LAG_DEADMAN_MINUTES} 分钟，已被版本栅栏持续拦截，请同步工作台清单触发热重载。`;
  const details = dueNodes.map((d) => {
    const durMin = Math.max(AUTOCAST_FENCE_LAG_DEADMAN_MINUTES, Math.floor(d.elapsedMs / 60_000));
    const items = d.laggingSubEngines.map((t) => formatFenceLagToken(t, "zh")).join("、");
    return items
      ? `${d.nodeId}（持续 ${durMin}m，自 ${d.sinceIso}）：${items}`
      : `${d.nodeId}（持续 ${durMin}m，自 ${d.sinceIso}）`;
  });
  return { title, summary, details, earliestSinceIso };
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
  const incomingTs = body.collectedAt ? Date.parse(body.collectedAt) : NaN;
  // SM-R4: Reject out-of-order stale telemetry snapshots so older pulses never overwrite newer stage state.
  if (existing && Number.isFinite(existingTs) && Number.isFinite(incomingTs) && incomingTs < existingTs) {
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
    collectedAt: body.collectedAt || nowIso,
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
    const reconciledFence = reconcileDeadmanFenceLagState(
      curDeadman.fenceLaggingSince,
      curDeadman.fenceNotifiedNodes,
      onlineLagging,
      nowIso,
    );
    const hasActiveNotifiedFenceLag = Object.keys(reconciledFence.fenceNotifiedNodes).length > 0;

    if (curDeadman.status === "alerting" && curDeadman.reason === "version_fence_lagging") {
      if (!hasActiveNotifiedFenceLag) {
        const nextDeadman = withDeadmanFenceFields(
          {
            status: "ok",
            reason: null,
            alertSince: null,
            lastAlertAt: curDeadman.lastAlertAt,
            lastRecoveryAt: nowIso,
            recentEvents: appendDeadmanEvent(curDeadman.recentEvents, {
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
        await setTenantVaultEntry(env, target.tenantSub, VAULT_DEADMAN_KEY, nextDeadman, AUTOCAST_HISTORY_TTL_SEC, nowMs);
      } else if (reconciledFence.changed) {
        const nextDeadman = withDeadmanFenceFields(
          {
            status: curDeadman.status,
            reason: curDeadman.reason,
            alertSince: curDeadman.alertSince,
            lastAlertAt: curDeadman.lastAlertAt,
            lastRecoveryAt: curDeadman.lastRecoveryAt,
            recentEvents: curDeadman.recentEvents,
          },
          reconciledFence.fenceLaggingSince,
          reconciledFence.fenceNotifiedNodes,
        );
        await setTenantVaultEntry(env, target.tenantSub, VAULT_DEADMAN_KEY, nextDeadman, AUTOCAST_HISTORY_TTL_SEC, nowMs);
      }
    } else if (health.state === "operational" && curDeadman.status === "alerting") {
      let alertRes: { status: "sent" | "partial" | "failed" | "skipped"; detail: string } = {
        status: "skipped",
        detail: "恢复通知未投递",
      };
      if (!opts.skipAlertDispatch && target.space.alertsEnabled) {
        try {
          alertRes = await sendOwnerOnlyHomeInfraAlert(env, target.tenantEmail, {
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
          alertRes = { status: "failed", detail: "恢复通知发送异常" };
        }
      }
      const nextDeadman = withDeadmanFenceFields(
        {
          status: hasActiveNotifiedFenceLag ? "alerting" : "ok",
          reason: hasActiveNotifiedFenceLag ? "version_fence_lagging" : null,
          alertSince: hasActiveNotifiedFenceLag ? nowIso : null,
          lastAlertAt: curDeadman.lastAlertAt,
          lastRecoveryAt: nowIso,
          recentEvents: appendDeadmanEvent(curDeadman.recentEvents, {
            at: nowIso,
            kind: "recovered",
            status: alertRes.status,
            summary: "V3 状态中枢恢复正常，旧告警已清除",
            detail: alertRes.detail,
          }),
        },
        reconciledFence.fenceLaggingSince,
        reconciledFence.fenceNotifiedNodes,
      );
      await setTenantVaultEntry(env, target.tenantSub, VAULT_DEADMAN_KEY, nextDeadman, AUTOCAST_HISTORY_TTL_SEC, nowMs);
    } else if (reconciledFence.changed) {
      const nextDeadman = withDeadmanFenceFields(
        {
          status: curDeadman.status,
          reason: curDeadman.reason,
          alertSince: curDeadman.alertSince,
          lastAlertAt: curDeadman.lastAlertAt,
          lastRecoveryAt: curDeadman.lastRecoveryAt,
          recentEvents: curDeadman.recentEvents,
        },
        reconciledFence.fenceLaggingSince,
        reconciledFence.fenceNotifiedNodes,
      );
      await setTenantVaultEntry(env, target.tenantSub, VAULT_DEADMAN_KEY, nextDeadman, AUTOCAST_HISTORY_TTL_SEC, nowMs);
    }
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

async function evaluateSingleTenantAutoCastDeadman(
  env: Env,
  space: TenantSpaceRecord,
  nowMs: number,
  nowIso: string,
  opts?: { apnsTransport?: ApnsHttpTransport },
): Promise<void> {
  const bundle = await readTenantAutoCastBundle(env, space.tenantSub, nowIso);
  const staleThreshold = space.autocastStaleMinutes || DEFAULT_AUTOCAST_STALE_MINUTES;

  // V3 single-source deadman: checks telemetry disconnection, authoritative V3 outages,
  // and sustained (>15m) online compute node versionFenceState === "lagging" (OPL Link push).
  if (bundle.liveFloor?.v3Snapshot) {
    const v3 = bundle.liveFloor.v3Snapshot;
    const syncAgeMin = computeMinutesSince(bundle.liveFloor.receivedAt, nowMs);
    const isDisconnected = syncAgeMin !== null && syncAgeMin >= staleThreshold;
    const health = resolveV3Health(v3);
    const isV3Outage = health.state === "outage";
    const onlineLagging = extractOnlineLaggingFenceNodes(bundle.liveFloor.nodes);
    const reconciledFence = reconcileDeadmanFenceLagState(
      bundle.deadman.fenceLaggingSince,
      bundle.deadman.fenceNotifiedNodes,
      onlineLagging,
      bundle.liveFloor.receivedAt || nowIso,
    );

    if (!isDisconnected && !isV3Outage) {
      const fenceThresholdMs = AUTOCAST_FENCE_LAG_DEADMAN_MINUTES * 60_000;
      const dueNodes: DueLaggingFenceNodeInfo[] = [];
      for (const item of onlineLagging) {
        const sinceIso = reconciledFence.fenceLaggingSince[item.nodeId] || nowIso;
        const sinceMs = Date.parse(sinceIso);
        const elapsedMs = Number.isFinite(sinceMs) ? Math.max(0, nowMs - sinceMs) : 0;
        if (elapsedMs > fenceThresholdMs && !reconciledFence.fenceNotifiedNodes[item.nodeId]) {
          dueNodes.push({ ...item, sinceIso, elapsedMs });
        }
      }

      if (dueNodes.length > 0) {
        const payload = buildFenceLagDeadmanPushPayload(dueNodes);
        let pushRes: { status: "sent" | "failed" | "skipped"; targetSummary: string; detail: string } = {
          status: "skipped",
          targetSummary: "0 台设备",
          detail: space.alertsEnabled ? "告警通道未启用" : "租户已关闭产线告警",
        };
        if (space.alertsEnabled) {
          try {
            pushRes = await sendOwnerOnlyOplLinkAlert(env, space.tenantEmail, {
              eventType: "incident_open",
              serviceId: "autocast-version-fence",
              title: payload.title,
              summary: payload.summary,
              details: payload.details,
              occurredAt: nowIso,
              ...(opts?.apnsTransport ? { apnsTransport: opts.apnsTransport } : {}),
            });
          } catch {
            pushRes = { status: "failed", targetSummary: "OPL Link", detail: "版本栅栏落后推送发送异常" };
          }
        }

        const deliveryFailed = space.alertsEnabled && pushRes.status === "failed";
        const nextNotified = { ...reconciledFence.fenceNotifiedNodes };
        if (!deliveryFailed) {
          for (const d of dueNodes) {
            nextNotified[d.nodeId] = { alertedAt: nowIso, signature: d.signature };
          }
        }
        const nextDeadman = withDeadmanFenceFields(
          {
            status: deliveryFailed ? bundle.deadman.status : "alerting",
            reason: deliveryFailed ? bundle.deadman.reason : "version_fence_lagging",
            alertSince: deliveryFailed
              ? bundle.deadman.alertSince
              : bundle.deadman.reason === "version_fence_lagging" && bundle.deadman.alertSince
                ? bundle.deadman.alertSince
                : payload.earliestSinceIso,
            lastAlertAt: deliveryFailed ? bundle.deadman.lastAlertAt : nowIso,
            lastRecoveryAt: bundle.deadman.lastRecoveryAt,
            recentEvents: appendDeadmanEvent(bundle.deadman.recentEvents, {
              at: nowIso,
              kind: "version_fence_lagging",
              status: pushRes.status,
              summary: payload.title,
              detail: pushRes.detail,
            }),
          },
          reconciledFence.fenceLaggingSince,
          nextNotified,
        );
        await setTenantVaultEntry(env, space.tenantSub, VAULT_DEADMAN_KEY, nextDeadman, AUTOCAST_HISTORY_TTL_SEC, nowMs);
        invalidateStatusCache(env.DB);
        return;
      }

      const hasActiveNotifiedFenceLag = Object.keys(reconciledFence.fenceNotifiedNodes).length > 0;
      if (bundle.deadman.status === "alerting") {
        if (hasActiveNotifiedFenceLag && bundle.deadman.reason === "version_fence_lagging") {
          if (reconciledFence.changed) {
            const nextDeadman = withDeadmanFenceFields(
              {
                status: bundle.deadman.status,
                reason: bundle.deadman.reason,
                alertSince: bundle.deadman.alertSince,
                lastAlertAt: bundle.deadman.lastAlertAt,
                lastRecoveryAt: bundle.deadman.lastRecoveryAt,
                recentEvents: bundle.deadman.recentEvents,
              },
              reconciledFence.fenceLaggingSince,
              reconciledFence.fenceNotifiedNodes,
            );
            await setTenantVaultEntry(env, space.tenantSub, VAULT_DEADMAN_KEY, nextDeadman, AUTOCAST_HISTORY_TTL_SEC, nowMs);
            invalidateStatusCache(env.DB);
          }
          return;
        }

        const nextDeadman = withDeadmanFenceFields(
          {
            status: hasActiveNotifiedFenceLag ? "alerting" : "ok",
            reason: hasActiveNotifiedFenceLag ? "version_fence_lagging" : null,
            alertSince: hasActiveNotifiedFenceLag ? nowIso : null,
            lastAlertAt: bundle.deadman.lastAlertAt,
            lastRecoveryAt: nowIso,
            recentEvents: appendDeadmanEvent(bundle.deadman.recentEvents, {
              at: nowIso,
              kind: "recovered",
              status: "skipped",
              summary:
                bundle.deadman.reason === "version_fence_lagging"
                  ? "在线算力节点版本栅栏已恢复对齐或进入休眠"
                  : "V3 状态中枢遥测与健康态已恢复正常",
              detail: health.subheadline,
            }),
          },
          reconciledFence.fenceLaggingSince,
          reconciledFence.fenceNotifiedNodes,
        );
        await setTenantVaultEntry(env, space.tenantSub, VAULT_DEADMAN_KEY, nextDeadman, AUTOCAST_HISTORY_TTL_SEC, nowMs);
        invalidateStatusCache(env.DB);
        return;
      }

      if (reconciledFence.changed) {
        const nextDeadman = withDeadmanFenceFields(
          {
            status: bundle.deadman.status,
            reason: bundle.deadman.reason,
            alertSince: bundle.deadman.alertSince,
            lastAlertAt: bundle.deadman.lastAlertAt,
            lastRecoveryAt: bundle.deadman.lastRecoveryAt,
            recentEvents: bundle.deadman.recentEvents,
          },
          reconciledFence.fenceLaggingSince,
          reconciledFence.fenceNotifiedNodes,
        );
        await setTenantVaultEntry(env, space.tenantSub, VAULT_DEADMAN_KEY, nextDeadman, AUTOCAST_HISTORY_TTL_SEC, nowMs);
        invalidateStatusCache(env.DB);
      }
      return;
    }

    if (bundle.deadman.status === "alerting" && bundle.deadman.reason !== "version_fence_lagging") return;

    const reason = isDisconnected ? "telemetry_disconnected" : "v3_health_outage";
    const subject = isDisconnected
      ? `[遥测中断] V3 状态中枢超过 ${Math.round(syncAgeMin ?? staleThreshold)} 分钟未上报 - OPL Status`
      : `[红线告警] ${health.headline} - OPL Status`;
    const title = isDisconnected ? "V3 状态中枢遥测同步中断" : health.headline;
    const summaryText = isDisconnected
      ? `已超过 ${Math.round(syncAgeMin ?? staleThreshold)} 分钟未收到 V3 状态中枢快照（最后接收：${bundle.liveFloor.receivedAt}）。`
      : health.subheadline;
    const details = isDisconnected
      ? [
          `最后接收时间：${bundle.liveFloor.receivedAt}`,
          `阈值：${staleThreshold} 分钟`,
        ]
      : [
          `触发原因：${health.reasons.join(", ") || "v3_outage"}`,
          `快照时间：${v3.generated_at}`,
        ];

    let alertRes: { status: "sent" | "partial" | "failed" | "skipped"; detail: string } = {
      status: "skipped",
      detail: space.alertsEnabled ? "告警通道未启用" : "租户已关闭产线告警",
    };
    if (space.alertsEnabled) {
      try {
        alertRes = await sendOwnerOnlyHomeInfraAlert(env, space.tenantEmail, {
          kind: "stale_alert",
          subject,
          title,
          summary: summaryText,
          details,
          occurredAt: nowIso,
        });
      } catch {
        alertRes = { status: "failed", detail: "V3 告警发送异常" };
      }
    }

    const deliveryFailed = space.alertsEnabled && alertRes.status === "failed";
    const nextDeadman = withDeadmanFenceFields(
      {
        status: deliveryFailed ? bundle.deadman.status : "alerting",
        reason: deliveryFailed ? bundle.deadman.reason : reason,
        alertSince: isDisconnected ? bundle.liveFloor.receivedAt : (v3.generated_at || nowIso),
        lastAlertAt: deliveryFailed ? bundle.deadman.lastAlertAt : nowIso,
        lastRecoveryAt: bundle.deadman.lastRecoveryAt,
        recentEvents: appendDeadmanEvent(bundle.deadman.recentEvents, {
          at: nowIso,
          kind: "job_stalled",
          status: alertRes.status,
          summary: title,
          detail: alertRes.detail,
        }),
      },
      reconciledFence.fenceLaggingSince,
      reconciledFence.fenceNotifiedNodes,
    );
    await setTenantVaultEntry(env, space.tenantSub, VAULT_DEADMAN_KEY, nextDeadman, AUTOCAST_HISTORY_TTL_SEC, nowMs);
    invalidateStatusCache(env.DB);
    return;
  }

  const pub = bundle.publish;
  if (!pub) return;

  if (pub.runner.state !== "running" && pub.runner.state !== "stalled") {
    return;
  }

  const lastRef = pub.runner.lastActivityAt || pub.receivedAt;
  const ageMin = computeMinutesSince(lastRef, nowMs);
  const isStalled =
    pub.runner.state === "stalled" ||
    (ageMin !== null && ageMin >= staleThreshold);
  if (!isStalled || bundle.deadman.status === "alerting") return;

  const batchInfo = pub.runner.batchLabel || pub.runner.activeScript || "发布批次";
  const stallMin = Math.round(ageMin ?? staleThreshold);
  const summaryText = `${pub.collectorHost} 上的活跃发布任务「${batchInfo}」已超过 ${stallMin} 分钟无进度推进。`;

  let alertRes: { status: "sent" | "partial" | "failed" | "skipped"; detail: string } = {
    status: "skipped",
    detail: space.alertsEnabled ? "告警通道未启用" : "租户已关闭产线告警",
  };
  if (space.alertsEnabled) {
    try {
      alertRes = await sendOwnerOnlyHomeInfraAlert(env, space.tenantEmail, {
        kind: "stale_alert",
        subject: `[卡死告警] 内容发布批次停滞 (${stallMin}m) - OPL Status`,
        title: "活跃发布批次停滞告警",
        summary: summaryText,
        details: [
          `发布主机：${pub.collectorHost}`,
          `活跃任务：${batchInfo}${pub.runner.currentItem ? ` · 当前条目 ${pub.runner.currentItem}` : ""}`,
          `最后活跃：${lastRef}`,
          `门禁状态：caffeinate=${pub.gates.caffeinateActive ? "运行中" : "未运行"} · CDP守护=${pub.gates.opencliDaemonActive ? "在线" : "离线"}`,
        ],
        occurredAt: nowIso,
      });
    } catch {
      alertRes = { status: "failed", detail: "卡死告警发送异常" };
    }
  }

  const stallDeliveryFailed = space.alertsEnabled && alertRes.status === "failed";
  const nextDeadman: AutoCastDeadmanState = {
    status: stallDeliveryFailed ? bundle.deadman.status : "alerting",
    reason: stallDeliveryFailed ? bundle.deadman.reason : "job_stalled",
    alertSince: lastRef,
    lastAlertAt: stallDeliveryFailed ? bundle.deadman.lastAlertAt : nowIso,
    lastRecoveryAt: bundle.deadman.lastRecoveryAt,
    recentEvents: appendDeadmanEvent(bundle.deadman.recentEvents, {
      at: nowIso,
      kind: "job_stalled",
      status: alertRes.status,
      summary: `${batchInfo} 停滞超过 ${stallMin} 分钟`,
      detail: alertRes.detail,
    }),
  };

  await setTenantVaultEntry(env, space.tenantSub, VAULT_DEADMAN_KEY, nextDeadman, AUTOCAST_HISTORY_TTL_SEC, nowMs);
  invalidateStatusCache(env.DB);
}

export async function evaluateAutoCastDeadman(
  env: Env,
  nowIso: string,
  opts?: { apnsTransport?: ApnsHttpTransport },
): Promise<void> {
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(nowMs)) return;
  const spaces = await listAllTenantSpaces(env.DB);
  for (const space of spaces) {
    await evaluateSingleTenantAutoCastDeadman(env, space, nowMs, nowIso, opts);
  }
}

export async function handleTestAutoCastAlert(request: Request, env: Env): Promise<Response> {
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
  const bundle = await readTenantAutoCastBundle(env, target.tenantSub, nowIso);
  const staleMin = target.space.autocastStaleMinutes || DEFAULT_AUTOCAST_STALE_MINUTES;
  const v3Proj =
    bundle.liveFloor && bundle.liveFloor.v3Snapshot
      ? projectV3AutoCastView(
          target,
          bundle.liveFloor,
          bundle.liveFloor.v3Snapshot,
          bundle.history,
          bundle.deadman,
          staleMin,
          nowMs,
        )
      : null;
  const rec = v3Proj ?? reconcileAutoCastSnapshots(bundle.production, bundle.publish, nowMs, staleMin);
  const acctCount = rec.matrix?.accounts.length ?? 0;
  const topicCount = rec.matrix?.topicDomains.length ?? 0;

  const result = await sendOwnerOnlyHomeInfraAlert(env, recipientEmail, {
    kind: "test",
    subject: "[测试] 内容矩阵产线监控告警通道验证 - OPL Status",
    title: "内容矩阵产线总控告警验证",
    summary: `由租户 ${session.email} 触发的产线告警连通性验证（仅投递至你的专属邮件与 OPL Link HPKE 加密推送）。`,
    details: [
      `租户隔离：owner_sub=${target.tenantSub}（AES-256-GCM 密文金库）`,
      `纳管账号：${acctCount} 个 · 主题域：${topicCount} 个`,
      `正式已交付：${rec.funnel.totalSeries} 季 / ${rec.funnel.sealedEpisodes} 集`,
      `线上已核验：${rec.funnel.liveTotalEpisodes} 集（对齐 ${rec.funnel.liveAlignedEpisodes} 集）`,
      `智能静默策略：仅在 V3 状态中枢遥测中断 ≥${staleMin} 分钟或中枢报告 outage 时推送`,
    ],
    occurredAt: nowIso,
  });

  const nextDeadman: AutoCastDeadmanState = {
    ...bundle.deadman,
    recentEvents: appendDeadmanEvent(bundle.deadman.recentEvents, {
      at: nowIso,
      kind: "test",
      status: result.status,
      summary: `产线监控告警测试（仅 ${recipientEmail}）`,
      detail: result.detail,
    }),
  };
  await setTenantVaultEntry(env, target.tenantSub, VAULT_DEADMAN_KEY, nextDeadman, AUTOCAST_HISTORY_TTL_SEC, nowMs);
  invalidateStatusCache(env.DB);
  return jsonResponse({ ok: true, result, deadman: nextDeadman });
}
