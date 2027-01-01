import {
  sendOwnerOnlyHomeInfraAlert,
  sendOwnerOnlyOplLinkAlert,
  type ApnsHttpTransport,
} from "../../alerts/dispatcher.ts";
import { getHomeInfraOwnerEmail } from "../../auth/oidc.ts";
import { INSTANCE_CONFIG } from "../../catalog.ts";
import { invalidateStatusCache, normalizeTelemetryCollectedAt } from "../../storage.ts";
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

const VAULT_PROD_KEY = "autocast:prod";
import { DEFAULT_AUTOCAST_STALE_MINUTES } from "./constants.ts";

function nonNegFinite(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function computeSecondsSince(iso: string | null | undefined, nowMs: number): number | null {
  if (!iso) return null;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return null;
  return Math.max(0, Math.round((nowMs - ts) / 1000));
}


function isSnapshotMaintenancePaused(v3: AutoCastV3DashboardSnapshot): boolean {
  if (v3.view_model?.maintenance_pause_active === true) return true;
  if (Array.isArray(v3.active_holds)) {
    return v3.active_holds.some(
      (h) => Boolean(h?.pause_production) && (h.state === "active" || h.state === "canary"),
    );
  }
  return false;
}

export function resolveV3Health(v3: AutoCastV3DashboardSnapshot): {
  state: HealthState;
  headline: string;
  headlineEn: string;
  subheadline: string;
  subheadlineEn: string;
  reasons: string[];
} {
  const maintenancePaused = isSnapshotMaintenancePaused(v3);
  const heldCount = Math.max(
    0,
    Number(
      v3.held_live_pending_count ??
        v3.view_model?.held_live_pending_count ??
        v3.conservation_check?.held_live_pending_count ??
        0,
    ),
  );
  const autoRepairHandlingQuarantines =
    Boolean(v3.quarantine_repair?.enabled) &&
    Number(v3.quarantine_repair?.quarantined_active ?? v3.conservation_check?.quarantined_count ?? 0) > 0 &&
    Number(v3.quarantine_repair?.exhausted_count ?? 0) === 0;
  if (v3.view_model && v3.view_model.version >= 1 && v3.view_model.overall_state) {
    const vm = v3.view_model;
    const vmRaw = vm.overall_state;
    const vmReasons = Array.isArray(vm.health_reasons)
      ? vm.health_reasons
      : Array.isArray(v3.health?.reasons)
        ? v3.health.reasons
        : [];
    const onlyPausedThroughputZero =
      maintenancePaused &&
      vmRaw === "degraded" &&
      vmReasons.length > 0 &&
      vmReasons.every((r) => r === "vault_throughput_zero");
    const vmState: HealthState = onlyPausedThroughputZero
      ? "operational"
      : vmRaw === "operational"
        ? "operational"
        : vmRaw === "degraded"
          ? "degraded"
          : vmRaw === "outage"
            ? "outage"
            : "unknown";
    if (vmState !== "unknown") {
      if (onlyPausedThroughputZero) {
        return {
          state: "operational",
          headline: `质量保护暂停中 · 暂扣 ${heldCount} 集待审`,
          headlineEn: `Quality protection pause active · ${heldCount} episode(s) held`,
          subheadline: vm.subheadline ?? v3.health?.subheadline ?? "生产与发布按暂扣单规则受控暂停",
          subheadlineEn:
            vm.subheadline_en ??
            v3.health?.subheadline_en ??
            "Production and publishing paused intentionally by active hold",
          reasons: [],
        };
      }
      const headline = vm.headline || v3.health?.headline || (vmState === "operational" ? "V4 状态中枢运行平稳" : "V4 状态中枢存在异常");
      const headlineEn = vm.headline_en || v3.health?.headline_en || vm.headline || v3.health?.headline || (vmState === "operational" ? "V4 State Hub healthy" : "V4 State Hub degraded");
      return {
        state: vmState,
        headline,
        headlineEn,
        subheadline: vm.subheadline ?? v3.health?.subheadline ?? "",
        subheadlineEn: vm.subheadline_en ?? v3.health?.subheadline_en ?? vm.subheadline ?? v3.health?.subheadline ?? "",
        reasons: vmReasons,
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
    const onlyPausedThroughputZero =
      maintenancePaused &&
      state === "degraded" &&
      reasons.length > 0 &&
      reasons.every((r) => r === "vault_throughput_zero");
    if (onlyPausedThroughputZero) {
      return {
        state: "operational",
        headline: `质量保护暂停中 · 暂扣 ${heldCount} 集待审`,
        headlineEn: `Quality protection pause active · ${heldCount} episode(s) held`,
        subheadline: v3.health.subheadline || "生产与发布按暂扣单规则受控暂停",
        subheadlineEn:
          v3.health.subheadline_en ||
          "Production and publishing paused intentionally by active hold",
        reasons: [],
      };
    }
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
      headline: "V4 状态守恒不变量异常",
      headlineEn: "V4 conservation invariant drift detected",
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
    headline: `V4 状态中枢运行平稳 · 近 ${tp.window_min} 分钟落盘 ${tp.committed_stages} / 发布回执 ${tp.published_acks}（${dualZh}）`,
    headlineEn: `V4 State Hub healthy · ${tp.committed_stages} commits / ${tp.published_acks} publish acks in ${tp.window_min}m (${dualEn})`,
    subheadline: `守恒恒等 ${cc.aligned_count}/${cc.total_active} 已对齐 · 待制作 ${cc.vault_pending_count} · 平台待同步 ${cc.live_pending_count} · 隔离 ${cc.quarantined_count}`,
    subheadlineEn: `Conserved ${cc.aligned_count}/${cc.total_active} aligned · Vault pending ${cc.vault_pending_count} · Live pending ${cc.live_pending_count} · Quarantined ${cc.quarantined_count}`,
    reasons: [],
  };
}

export function deriveV3RunnerState(v3: AutoCastV3DashboardSnapshot): "idle" | "running" | "stalled" | "paused" {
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

export function projectV3AutoCastView(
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
  const rawFunnelLive =
    vmCons?.live_published !== undefined && Number.isFinite(Number(vmCons.live_published))
      ? nonNegFinite(vmCons.live_published)
      : acctEntries.reduce(
          (acc, a) =>
            acc +
            nonNegFinite(
              a.live_published_count ??
                nonNegFinite(a.aligned_count) +
                  nonNegFinite(a.action_breakdown?.swap_video) +
                  nonNegFinite(a.action_breakdown?.swap_cover) +
                  nonNegFinite(a.action_breakdown?.swap_copy) +
                  nonNegFinite(a.action_breakdown?.swap_carousel),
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
      const canonicalEpisodeKey =
        typeof e.ek === "string" && e.ek.trim()
          ? e.ek.trim()
          : `${s.account_id}:${s.series_id}:${e.id}`;
      const epStyleId = ((typeof e.sty === "string" && e.sty.trim()) || s.style_id || "papercut_theatre") as AutoCastStyleId;
      const holdIds = Array.isArray(e.holds) ? e.holds.map((h) => String(h)).filter(Boolean) : [];
      const isHeld = Boolean(e.held) || holdIds.length > 0;
      return {
        episodeId: e.id,
        episodeKey: canonicalEpisodeKey,
        number: e.n || 1,
        title: e.t || e.id,
        episodeDir: e.id,
        stage,
        ...(e.act ? { pendingAction: e.act } : {}),
        ...(isHeld ? { isHeld: true } : {}),
        ...(holdIds.length > 0 ? { holdIds } : {}),
        ...(typeof e.lr === "string" && e.lr.trim() ? { langRoute: e.lr.trim() } : {}),
        localStyleId: epStyleId,
        liveStyleId: stage === "live_verified" || stage === "live_outdated" ? epStyleId : null,
        tier: "papercut_60s",
        noteId: e.nid || null,
        localVideoSha12: e.sha || null,
        liveVideoSha12: isAligned ? (e.sha || null) : null,
        shaAligned: isAligned,
        ...(typeof e.dur === "number" ? { durationSeconds: e.dur } : {}),
        qaScore50: typeof e.qa === "number" ? e.qa : null,
      };
    });
    const seriesHeldCount =
      typeof s.held_count === "number"
        ? Math.max(0, Number(s.held_count))
        : eps.filter((ep) => ep.isHeld).length;
    const graduated = s.planned_count > 0 && s.live_verified_count === s.planned_count;
    return {
      seriesId: s.series_id,
      displayName: s.display_name || s.series_id,
      accountId: s.account_id,
      accountName: am?.display_name || s.account_id,
      accountNameEn: am?.display_name_en || am?.display_name || s.account_id,
      targetPlatform: s.target_platform || (s.series_id === "bilibili-longform" ? "bilibili" : am?.primary_platform || "xiaohongshu"),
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
      ...(seriesHeldCount > 0 ? { heldCount: seriesHeldCount } : {}),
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
      nonNegFinite(a.action_breakdown?.swap_video) +
      nonNegFinite(a.action_breakdown?.swap_cover) +
      nonNegFinite(a.action_breakdown?.swap_copy) +
      nonNegFinite(a.action_breakdown?.swap_carousel);
    const pubNewCnt = nonNegFinite(a.action_breakdown?.publish_new);
    const warmupSilent = a.warmup_daily_cap === 0;
    const views = nonNegFinite(met?.total_views);
    const collects = nonNegFinite(met?.total_collects);
    const rawByPlat = met?.by_platform;
    let byPlatformInventorySum = 0;
    const byPlatform =
      rawByPlat && typeof rawByPlat === "object"
        ? Object.fromEntries(
            Object.entries(rawByPlat).map(([pk, pv]) => {
              const platInv = nonNegFinite(pv?.account_inventory_total);
              byPlatformInventorySum += platInv;
              return [
                pk,
                {
                  totalViews: nonNegFinite(pv?.total_views),
                  totalCollects: nonNegFinite(pv?.total_collects),
                  totalLikes: nonNegFinite(pv?.total_likes),
                  totalComments: nonNegFinite(pv?.total_comments),
                  totalShares: nonNegFinite(pv?.total_shares),
                  totalRiseFans: nonNegFinite(pv?.total_rise_fans),
                  accountInventoryTotal: platInv,
                  ...(typeof pv?.follower === "number" && Number.isFinite(pv.follower) ? { follower: pv.follower } : {}),
                  refreshedAt: pv?.refreshed_at || null,
                },
              ];
            }),
          )
        : undefined;
    // INV-S03-23: Floor account inventory against by-platform sum and aligned+swap to prevent card inversion.
    const livePub = Math.max(
      nonNegFinite(met?.account_inventory_total),
      nonNegFinite(a.live_published_count),
      nonNegFinite(a.aligned_count) + swapCnt,
      byPlatformInventorySum,
    );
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
      ...(byPlatform && Object.keys(byPlatform).length > 0 ? { byPlatform } : {}),
    };
  });

  const sumAccountInventory = accounts.reduce((acc, acct) => acc + nonNegFinite(acct.accountInventoryTotal), 0);
  const liveTotalEpisodes = Math.max(rawFunnelLive, sumAccountInventory);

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
    ...(t.platform ? { platform: t.platform } : {}),
    seriesDisplayName: t.series_display_name,
    episode: String(idx + 1).padStart(2, "0"),
    title: t.title,
    noteId: typeof t.note_id === "string" ? t.note_id : "",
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
  const pubNodes = v3Nodes.filter(
    (n) => String(n.node_id || "").toUpperCase() === "PUB-03" || String(n.role || "").toLowerCase().includes("publisher"),
  );
  const pubNode = pubNodes.find((n) => String(n.node_id || "").toUpperCase() === "PUB-03") ?? pubNodes[0];
  const hubNode = v3Nodes.find((n) => String(n.role || "").toLowerCase().includes("state-hub")) || v3Nodes.find((n) => typeof (n.slots as Record<string, unknown> | undefined)?.host_disk_free_gib === "number");
  const hubSlots = (hubNode?.slots || {}) as Record<string, unknown>;
  const pubSlots = (pubNode?.slots || {}) as Record<string, unknown>;
  // INV-S10-13: Aggregate pending outbox counts across all publisher nodes.
  // If a node explicitly reports xhs_outbox_pending, sum xhs_outbox_pending + bili_outbox_pending;
  // otherwise use max(outbox_pending, bili_outbox_pending) per node to avoid double-counting legacy Hubs
  // (where ops_scheduler.rs:3545 writes outbox_pending = max(xhs, bili)) while still summing across distinct nodes.
  const totalOutboxPending = pubNodes.reduce((acc, n) => {
    const sl = (n.slots || {}) as Record<string, unknown>;
    const hasExplicitXhs = sl.xhs_outbox_pending !== undefined && sl.xhs_outbox_pending !== null;
    const nodePending = hasExplicitXhs
      ? nonNegFinite(sl.xhs_outbox_pending) + nonNegFinite(sl.bili_outbox_pending)
      : Math.max(nonNegFinite(sl.outbox_pending), nonNegFinite(sl.bili_outbox_pending));
    return acc + nodePending;
  }, 0);
  const busyRenderSlots = onlineComputeNodes.reduce((acc, n) => acc + Number((n.slots as Record<string, unknown> | undefined)?.render_busy || 0), 0);
  const totalRenderSlots = capComputeNodes.reduce((acc, n) => acc + Number((n.slots as Record<string, unknown> | undefined)?.render_total || 0), 0);
  const busyVoiceSlots = onlineComputeNodes.reduce((acc, n) => acc + Number((n.slots as Record<string, unknown> | undefined)?.tts_busy || 0), 0);
  const totalVoiceSlots = capComputeNodes.reduce((acc, n) => acc + Number((n.slots as Record<string, unknown> | undefined)?.tts_total || 0), 0);
  const onlineComputeCount = onlineComputeNodes.length;
  const qaScores = (v3.recent_events || []).map((e) => e.qa_score).filter((x): x is number => typeof x === "number" && x > 0);
  const qaAvg = qaScores.length > 0 ? Math.round((qaScores.reduce((a, b) => a + b, 0) / qaScores.length) * 10) / 10 : null;
  const pubActiveTasks = pubNodes.flatMap((n) => {
    const sl = (n.slots || {}) as Record<string, unknown>;
    return Array.isArray(sl.active_tasks) ? (sl.active_tasks as Array<Record<string, unknown>>) : [];
  });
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
      outboxPending: totalOutboxPending,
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


export function normalizeV3SnapshotToLiveFloor(
  raw: Record<string, unknown>,
  nowIso: string,
): AutoCastLiveFloorPayload | null {
  if (raw.schema !== "opl.autocast.dashboard_snapshot.v3" || typeof raw.conservation_check !== "object" || !raw.conservation_check) {
    return null;
  }
  const snap = raw as unknown as AutoCastV3DashboardSnapshot & { collectorHost?: string; collectedAt?: string };
  const rawCollectedAt = (typeof snap.collectedAt === "string" && snap.collectedAt.trim()) || snap.generated_at || nowIso;
  const nowParsedMs = Date.parse(nowIso);
  const collectedAtIso = normalizeTelemetryCollectedAt(
    rawCollectedAt,
    Number.isFinite(nowParsedMs) ? nowParsedMs : Date.now(),
  ).iso;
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
    collectorHost: (typeof snap.collectorHost === "string" && snap.collectorHost.trim()) || "OPL-V4-STATE-HUB",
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

export interface OnlineLaggingFenceNodeInfo {
  nodeId: string;
  laggingSubEngines: string[];
  signature: string;
}

export interface DueLaggingFenceNodeInfo extends OnlineLaggingFenceNodeInfo {
  sinceIso: string;
  elapsedMs: number;
}


