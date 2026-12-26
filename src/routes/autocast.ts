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
export const AUTOCAST_FENCE_LAG_DEADMAN_MINUTES = 15;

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

function extractEpNumPrefix(raw: string): string {
  const m = String(raw || "").trim().match(/^e?(\d{1,4})(?:[_.\-\s]|$)/i);
  if (!m) return "";
  const n = Number(m[1]);
  return String(n).padStart(n >= 100 ? 3 : 2, "0");
}

function isStandalonePrototypeRow(
  row: AutoCastLedgerEntry,
  occupiedCanonicalNums: Set<string>,
  defaultAcctId: string,
): boolean {
  const acctId = String(row.accountId || defaultAcctId).trim() || defaultAcctId;
  const sName = String(row.seriesDisplayName || "").trim();
  const epDir = String(row.episodeDir || "").trim();
  if (!sName || !epDir) return true;
  const num = extractEpNumPrefix(epDir);
  const lower = epDir.toLowerCase();
  if (epDir.includes("立体剪纸版") || epDir.includes("原型") || lower.includes("pilot") || lower.includes("prototype")) {
    if (!num || occupiedCanonicalNums.has(`${acctId}::${sName}::${num}`) || occupiedCanonicalNums.has(`${sName}::${num}`)) {
      return true;
    }
  }
  return false;
}

function normalizeSha(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const clean = raw.trim().toLowerCase();
  return clean.length >= 12 ? clean : null;
}

function computeMinutesSince(iso: string | null | undefined, nowMs: number): number | null {
  if (!iso) return null;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return null;
  return Math.max(0, Math.round(((nowMs - ts) / 60_000) * 10) / 10);
}

function buildMatrixAggregation(
  prod: AutoCastStoredProductionSnapshot | null,
  pub: AutoCastStoredPublishSnapshot | null,
  reconciledSeries: AutoCastReconciledSeries[],
  defaultAccountId: string,
): AutoCastMatrixView {
  const meta = prod?.matrixMeta ?? null;
  const matrixId = meta?.matrixId?.trim() || "content-matrix";
  const engineSet = new Set<string>(meta?.registeredEngines ?? []);
  for (const s of reconciledSeries) {
    if (s.engineId) engineSet.add(s.engineId);
  }
  if (engineSet.size === 0) {
    engineSet.add("med-autocast");
  }

  const boundAcctsByWs = new Map<string, string[]>();
  const boundAcctsBySt = new Map<string, string[]>();
  for (const acfg of meta?.accounts ?? []) {
    if (!acfg?.accountId) continue;
    const bWs = (acfg.bindings?.workshopId ?? acfg.workshopId ?? "").trim();
    if (bWs) {
      const arr = boundAcctsByWs.get(bWs) ?? [];
      if (!arr.includes(acfg.accountId)) arr.push(acfg.accountId);
      boundAcctsByWs.set(bWs, arr);
    }
    const bSt = (acfg.bindings?.publishStationId ?? acfg.publishStationId ?? "").trim();
    if (bSt) {
      const arr = boundAcctsBySt.get(bSt) ?? [];
      if (!arr.includes(acfg.accountId)) arr.push(acfg.accountId);
      boundAcctsBySt.set(bSt, arr);
    }
  }

  const workshops: AutoCastWorkshopInfo[] = (meta?.workshops ?? []).map((ws) => {
    const mergedAccts = [...(Array.isArray(ws.accountIds) ? ws.accountIds : [])];
    for (const aid of boundAcctsByWs.get(ws.workshopId) ?? []) {
      if (aid && !mergedAccts.includes(aid)) mergedAccts.push(aid);
    }
    return {
      ...ws,
      accountIds: mergedAccts,
      engines: Array.isArray(ws.engines) ? ws.engines : [],
      ...(Array.isArray(ws.studios) ? { studios: ws.studios } : {}),
      ...(Array.isArray(ws.attributes) ? { attributes: ws.attributes } : {}),
    };
  });
  const stationMap = new Map<string, AutoCastPublishStationInfo>();
  for (const st of meta?.publishStations ?? []) {
    if (st?.stationId) {
      const mergedAccts = [...(Array.isArray(st.accountIds) ? st.accountIds : [])];
      for (const aid of boundAcctsBySt.get(st.stationId) ?? []) {
        if (aid && !mergedAccts.includes(aid)) mergedAccts.push(aid);
      }
      stationMap.set(st.stationId, {
        ...st,
        accountIds: mergedAccts,
        ...(Array.isArray(st.attributes) ? { attributes: st.attributes } : {}),
      });
    }
  }
  for (const liveSt of pub?.publishStations ?? []) {
    if (!liveSt?.stationId) continue;
    const prev = stationMap.get(liveSt.stationId);
    const baseAccts =
      Array.isArray(liveSt.accountIds) && liveSt.accountIds.length > 0
        ? [...liveSt.accountIds]
        : [...(prev?.accountIds ?? [])];
    for (const aid of boundAcctsBySt.get(liveSt.stationId) ?? []) {
      if (aid && !baseAccts.includes(aid)) baseAccts.push(aid);
    }
    stationMap.set(liveSt.stationId, {
      ...(prev ?? {}),
      ...liveSt,
      name: liveSt.name || prev?.name || liveSt.stationId,
      ...(liveSt.nameEn || prev?.nameEn ? { nameEn: liveSt.nameEn || prev?.nameEn } : {}),
      ...(liveSt.capabilitySummary || prev?.capabilitySummary
        ? { capabilitySummary: liveSt.capabilitySummary || prev?.capabilitySummary }
        : {}),
      ...(liveSt.capabilitySummaryEn || prev?.capabilitySummaryEn
        ? { capabilitySummaryEn: liveSt.capabilitySummaryEn || prev?.capabilitySummaryEn }
        : {}),
      ...(liveSt.specialty || prev?.specialty ? { specialty: liveSt.specialty || prev?.specialty } : {}),
      ...(liveSt.specialtyEn || prev?.specialtyEn ? { specialtyEn: liveSt.specialtyEn || prev?.specialtyEn } : {}),
      ...(liveSt.attributes || prev?.attributes ? { attributes: liveSt.attributes || prev?.attributes } : {}),
      accountIds: baseAccts,
      nodeSlot: liveSt.nodeSlot ?? prev?.nodeSlot ?? null,
    });
  }
  const publishStations = [...stationMap.values()];

  const workshopByAcct = new Map<string, AutoCastWorkshopInfo>();
  for (const ws of workshops) {
    for (const aid of ws.accountIds) {
      if (aid && !workshopByAcct.has(aid)) workshopByAcct.set(aid, ws);
    }
  }
  const stationByAcct = new Map<string, AutoCastPublishStationInfo>();
  for (const st of publishStations) {
    for (const aid of st.accountIds) {
      if (aid && !stationByAcct.has(aid)) stationByAcct.set(aid, st);
    }
  }

  const acctConfigMap = new Map<string, AutoCastMatrixAccountConfig>();
  const orderedAccountIds: string[] = [];
  const registerAcctId = (id: string) => {
    const clean = id.trim();
    if (clean && !orderedAccountIds.includes(clean)) {
      orderedAccountIds.push(clean);
    }
  };

  for (const acfg of meta?.accounts ?? []) {
    if (acfg?.accountId) {
      acctConfigMap.set(acfg.accountId, acfg);
      registerAcctId(acfg.accountId);
    }
  }
  for (const s of reconciledSeries) {
    registerAcctId(s.accountId || defaultAccountId);
  }
  for (const k of Object.keys(pub?.accountsPublish ?? {})) {
    registerAcctId(k);
  }
  if (orderedAccountIds.length === 0) {
    registerAcctId(defaultAccountId);
  }

  const accounts: AutoCastAccountSummary[] = orderedAccountIds.map((acctId) => {
    const cfg = acctConfigMap.get(acctId);
    const pubSnap = pub?.accountsPublish?.[acctId];
    const isPrimaryPub = acctId === defaultAccountId;

    const acctSeries = reconciledSeries.filter((s) => (s.accountId || defaultAccountId) === acctId);
    const acctEngines = new Set<string>(cfg?.engines ?? []);
    const acctMediaKinds = new Set<AutoCastMediaKind>();
    const acctDomains = new Set<string>();
    const acctTopics = new Set<string>();

    let deliveredSeriesCount = 0;
    let planningSeriesCount = 0;
    let plannedEpisodes = 0;
    let sealedEpisodes = 0;
    let graduatedSeriesCount = 0;
    let liveVerifiedEpisodes = 0;
    let liveOutdatedEpisodes = 0;
    let stagedPendingEpisodes = 0;
    let localOnlyEpisodes = 0;
    let vaultBytes = 0;
    let seriesViewsSum = 0;
    let seriesCollectsSum = 0;
    let seriesLikesSum = 0;
    let seriesFansSum = 0;

    const hasDeclaredChannels = Array.isArray(cfg?.channels) && cfg.channels.length > 0;
    const hasDeclaredEngines = Array.isArray(cfg?.engines) && cfg.engines.length > 0;
    for (const ch of cfg?.channels ?? []) {
      if (ch.engineId) acctEngines.add(ch.engineId);
      if (ch.mediaKind) acctMediaKinds.add(ch.mediaKind);
    }

    for (const s of acctSeries) {
      if (!hasDeclaredEngines && !hasDeclaredChannels && s.engineId) acctEngines.add(s.engineId);
      if (!hasDeclaredChannels && s.mediaKind) acctMediaKinds.add(s.mediaKind);
      if (s.topicDomainId) acctDomains.add(s.topicDomainId);
      if (s.topicId) acctTopics.add(s.topicId);

      const hasDeliv = s.sealedCount > 0 || s.liveVerifiedCount > 0 || s.liveOutdatedCount > 0;
      if (hasDeliv) {
        deliveredSeriesCount += 1;
      } else {
        planningSeriesCount += 1;
      }
      plannedEpisodes += s.plannedCount;
      sealedEpisodes += s.sealedCount;
      if (s.graduated) graduatedSeriesCount += 1;
      liveVerifiedEpisodes += s.liveVerifiedCount;
      liveOutdatedEpisodes += s.liveOutdatedCount;
      stagedPendingEpisodes += s.stagedPendingCount;
      localOnlyEpisodes += s.localOnlyCount;
      vaultBytes += Number(s.vaultBytes || 0);
      seriesViewsSum += s.views;
      seriesCollectsSum += s.collects;
      seriesLikesSum += s.likes;
      seriesFansSum += s.riseFans;
    }

    // Fallback when summary-only snapshot has 0 series rows
    if (acctSeries.length === 0 && isPrimaryPub && prod) {
      deliveredSeriesCount = Number(prod.summary.sealedSeriesCount ?? prod.summary.totalSeries ?? 0);
      planningSeriesCount = Number(prod.summary.planningSeriesCount ?? 0);
      plannedEpisodes = Number(prod.summary.totalPlannedEpisodes ?? 0);
      sealedEpisodes = Number(prod.summary.totalSealedEpisodes ?? 0);
      if (pub) {
        liveVerifiedEpisodes = Number(pub.ledgerSummary.verifiedRows ?? pub.ledgerSummary.totalLiveRows ?? 0);
        stagedPendingEpisodes = Number(pub.queues.pendingFirstPublishCount ?? 0);
      }
    }

    if (acctEngines.size === 0) acctEngines.add("med-autocast");
    if (acctMediaKinds.size === 0) acctMediaKinds.add("video");

    const totalViews =
      pubSnap !== undefined
        ? Number(pubSnap.totalViews || 0)
        : isPrimaryPub && pub?.metrics
          ? Number(pub.metrics.totalViews || 0)
          : seriesViewsSum;
    const totalCollects =
      pubSnap !== undefined
        ? Number(pubSnap.totalCollects || 0)
        : isPrimaryPub && pub?.metrics
          ? Number(pub.metrics.totalCollects || 0)
          : seriesCollectsSum;
    const totalLikes =
      pubSnap !== undefined
        ? Number(pubSnap.totalLikes || 0)
        : isPrimaryPub && pub?.metrics
          ? Number(pub.metrics.totalLikes || 0)
          : seriesLikesSum;
    const totalComments =
      pubSnap !== undefined
        ? Number(pubSnap.totalComments || 0)
        : isPrimaryPub && pub?.metrics
          ? Number(pub.metrics.totalComments || 0)
          : 0;
    const totalShares =
      pubSnap !== undefined
        ? Number(pubSnap.totalShares || 0)
        : isPrimaryPub && pub?.metrics
          ? Number(pub.metrics.totalShares || 0)
          : 0;
    const totalRiseFans =
      pubSnap !== undefined
        ? Number(pubSnap.totalRiseFans || 0)
        : isPrimaryPub && pub?.metrics
          ? Number(pub.metrics.totalRiseFans || 0)
          : seriesFansSum;

    const accountInventoryTotal =
      pubSnap !== undefined
        ? Number(pubSnap.inventoryTotal || 0)
        : isPrimaryPub && pub?.account
          ? Number(pub.account.inventoryTotal || 0)
          : liveVerifiedEpisodes;

    const runnerState =
      pubSnap?.runnerState ??
      (isPrimaryPub && pub?.runner ? pub.runner.state : "idle");
    const batchLabel =
      pubSnap?.batchLabel ??
      (isPrimaryPub && pub?.runner ? (pub.runner.batchLabel ?? pub.runner.activeScript ?? null) : null);

    const vaultGib =
      vaultBytes > 0
        ? Math.round((vaultBytes / 1024 ** 3) * 100) / 100
        : isPrimaryPub && meta?.vault?.totalVaultGib && orderedAccountIds.length === 1
          ? meta.vault.totalVaultGib
          : 0;

    const displayName =
      cfg?.displayName ||
      pubSnap?.displayName ||
      (isPrimaryPub && pub?.account.name ? pub.account.name : acctId);
    const displayNameEn =
      cfg?.displayNameEn ||
      pubSnap?.displayNameEn ||
      (isPrimaryPub && pub?.account.nameEn ? pub.account.nameEn : undefined);

    const status =
      cfg?.status ||
      pubSnap?.status ||
      (sealedEpisodes > 0 || liveVerifiedEpisodes > 0 ? "active" : "planning");

    const saveRatePct = totalViews > 0 ? Math.round((totalCollects / totalViews) * 10_000) / 100 : 0;

    const rawWsId = (cfg?.bindings?.workshopId ?? cfg?.workshopId ?? "").trim();
    const matchedWs =
      (rawWsId ? workshops.find((w) => w.workshopId === rawWsId) : undefined) ??
      workshopByAcct.get(acctId);
    const wsId = rawWsId || matchedWs?.workshopId;
    const wsName = cfg?.workshopName || matchedWs?.name;
    const wsNameEn = cfg?.workshopNameEn || matchedWs?.nameEn;

    const rawStId = (cfg?.bindings?.publishStationId ?? cfg?.publishStationId ?? "").trim();
    const matchedSt =
      (rawStId ? stationMap.get(rawStId) : undefined) ??
      stationByAcct.get(acctId);
    const stId = rawStId || matchedSt?.stationId;
    const stName = cfg?.publishStationName || matchedSt?.name;
    const stNameEn = cfg?.publishStationNameEn || matchedSt?.nameEn;
    const studioIds = cfg?.bindings?.studioIds ?? matchedWs?.studios ?? [];

    return {
      accountId: acctId,
      displayName,
      ...(displayNameEn ? { displayNameEn } : {}),
      status,
      ...(cfg?.statusLabel ? { statusLabel: cfg.statusLabel } : {}),
      ...(cfg?.statusLabelEn ? { statusLabelEn: cfg.statusLabelEn } : {}),
      ...(wsId ? { workshopId: wsId } : {}),
      ...(wsName ? { workshopName: wsName } : {}),
      ...(wsNameEn ? { workshopNameEn: wsNameEn } : {}),
      ...(stId ? { publishStationId: stId } : {}),
      ...(stName ? { publishStationName: stName } : {}),
      ...(stNameEn ? { publishStationNameEn: stNameEn } : {}),
      bindings: {
        workshopId: wsId ?? null,
        publishStationId: stId ?? null,
        studioIds,
      },
      ...(Array.isArray(cfg?.attributes) && cfg.attributes.length > 0 ? { attributes: cfg.attributes } : {}),
      primaryPlatform: cfg?.primaryPlatform || pubSnap?.platform || "xiaohongshu",
      secondaryPlatforms: cfg?.secondaryPlatforms ?? [],
      ...(cfg?.audienceLabel ? { audienceLabel: cfg.audienceLabel } : {}),
      ...(cfg?.audienceLabelEn ? { audienceLabelEn: cfg.audienceLabelEn } : {}),
      engines: [...acctEngines],
      mediaKinds: [...acctMediaKinds],
      ...(Array.isArray(cfg?.channels) && cfg.channels.length > 0 ? { channels: cfg.channels } : {}),
      topicDomainCount: acctDomains.size,
      topicCount: acctTopics.size,
      deliveredSeriesCount,
      planningSeriesCount,
      plannedEpisodes,
      sealedEpisodes,
      graduatedSeriesCount,
      liveVerifiedEpisodes,
      liveOutdatedEpisodes,
      stagedPendingEpisodes,
      localOnlyEpisodes,
      accountInventoryTotal,
      vaultGib,
      runnerState,
      batchLabel,
      totalViews,
      totalCollects,
      totalLikes,
      totalComments,
      totalShares,
      totalRiseFans,
      saveRatePct,
    };
  });

  // Topic Domain Aggregation
  const domainMap = new Map<
    string,
    {
      label: string;
      labelEn?: string;
      accountIds: Set<string>;
      engines: Set<string>;
      mediaKinds: Set<AutoCastMediaKind>;
      topics: Set<string>;
      deliveredSeriesCount: number;
      planningSeriesCount: number;
      plannedEpisodes: number;
      sealedEpisodes: number;
      planningEpisodes: number;
      graduatedSeriesCount: number;
      liveVerifiedEpisodes: number;
      stagedPendingEpisodes: number;
      localOnlyEpisodes: number;
      liveOutdatedEpisodes: number;
      vaultBytes: number;
      views: number;
      collects: number;
      likes: number;
      riseFans: number;
      topSeriesName: string | null;
      topSeriesViews: number;
      topSeriesScore: number;
    }
  >();

  const globalTopics = new Set<string>();

  for (const s of reconciledSeries) {
    const domId = (s.topicDomainId || "general_content").trim();
    const domLabel = (s.topicDomainLabel || "综合内容专题").trim();
    const domLabelEn =
      s.topicDomainLabelEn || (domId === "general_content" ? "General Content" : undefined);
    const topicKey = (s.topicId || s.seriesId).trim();
    if (topicKey) globalTopics.add(topicKey);

    let agg = domainMap.get(domId);
    if (!agg) {
      agg = {
        label: domLabel,
        ...(domLabelEn ? { labelEn: domLabelEn } : {}),
        accountIds: new Set<string>(),
        engines: new Set<string>(),
        mediaKinds: new Set<AutoCastMediaKind>(),
        topics: new Set<string>(),
        deliveredSeriesCount: 0,
        planningSeriesCount: 0,
        plannedEpisodes: 0,
        sealedEpisodes: 0,
        planningEpisodes: 0,
        graduatedSeriesCount: 0,
        liveVerifiedEpisodes: 0,
        stagedPendingEpisodes: 0,
        localOnlyEpisodes: 0,
        liveOutdatedEpisodes: 0,
        vaultBytes: 0,
        views: 0,
        collects: 0,
        likes: 0,
        riseFans: 0,
        topSeriesName: null,
        topSeriesViews: 0,
        topSeriesScore: -1,
      };
      domainMap.set(domId, agg);
    } else if (!agg.labelEn && domLabelEn) {
      agg.labelEn = domLabelEn;
    }

    agg.accountIds.add(s.accountId || defaultAccountId);
    if (s.engineId) agg.engines.add(s.engineId);
    if (s.mediaKind) agg.mediaKinds.add(s.mediaKind);
    if (topicKey) agg.topics.add(topicKey);

    const hasDeliv = s.sealedCount > 0 || s.liveVerifiedCount > 0 || s.liveOutdatedCount > 0;
    if (hasDeliv) {
      agg.deliveredSeriesCount += 1;
    } else {
      agg.planningSeriesCount += 1;
      agg.planningEpisodes += s.plannedCount;
    }
    agg.plannedEpisodes += s.plannedCount;
    agg.sealedEpisodes += s.sealedCount;
    if (s.graduated) agg.graduatedSeriesCount += 1;
    agg.liveVerifiedEpisodes += s.liveVerifiedCount;
    agg.stagedPendingEpisodes += s.stagedPendingCount;
    agg.localOnlyEpisodes += s.localOnlyCount;
    agg.liveOutdatedEpisodes += s.liveOutdatedCount;
    agg.vaultBytes += Number(s.vaultBytes || 0);
    agg.views += s.views;
    agg.collects += s.collects;
    agg.likes += s.likes;
    agg.riseFans += s.riseFans;

    const score = s.views + s.collects * 6 + s.sealedCount;
    if (score > agg.topSeriesScore) {
      agg.topSeriesScore = score;
      agg.topSeriesName = s.displayName;
      agg.topSeriesViews = s.views;
    }
  }

  const topicDomains: AutoCastTopicDomainSummary[] = [...domainMap.entries()]
    .map(([domainId, agg]) => ({
      domainId,
      label: agg.label,
      ...(agg.labelEn ? { labelEn: agg.labelEn } : {}),
      accountIds: [...agg.accountIds],
      engines: agg.engines.size > 0 ? [...agg.engines] : ["med-autocast"],
      mediaKinds: agg.mediaKinds.size > 0 ? [...agg.mediaKinds] : ["video"],
      topicCount: agg.topics.size,
      deliveredSeriesCount: agg.deliveredSeriesCount,
      planningSeriesCount: agg.planningSeriesCount,
      plannedEpisodes: agg.plannedEpisodes,
      sealedEpisodes: agg.sealedEpisodes,
      planningEpisodes: agg.planningEpisodes,
      graduatedSeriesCount: agg.graduatedSeriesCount,
      liveVerifiedEpisodes: agg.liveVerifiedEpisodes,
      stagedPendingEpisodes: agg.stagedPendingEpisodes,
      localOnlyEpisodes: agg.localOnlyEpisodes,
      liveOutdatedEpisodes: agg.liveOutdatedEpisodes,
      vaultGib: Math.round((agg.vaultBytes / 1024 ** 3) * 100) / 100,
      views: agg.views,
      collects: agg.collects,
      likes: agg.likes,
      riseFans: agg.riseFans,
      saveRatePct: agg.views > 0 ? Math.round((agg.collects / agg.views) * 10_000) / 100 : 0,
      topSeriesName: agg.topSeriesName,
      topSeriesViews: agg.topSeriesViews,
    }))
    .sort(
      (a, b) =>
        b.sealedEpisodes - a.sealedEpisodes ||
        b.views - a.views ||
        b.plannedEpisodes - a.plannedEpisodes ||
        a.domainId.localeCompare(b.domainId),
    );

  return {
    matrixId,
    registeredEngines: [...engineSet],
    ...(meta?.dashboardContract ? { dashboardContract: meta.dashboardContract } : {}),
    vault: meta?.vault ?? null,
    ...(workshops.length > 0 ? { workshops } : {}),
    ...(publishStations.length > 0 ? { publishStations } : {}),
    accounts,
    topicDomains,
    totalTopicCount: globalTopics.size,
  };
}

function reconcileAutoCastSnapshots(
  prod: AutoCastStoredProductionSnapshot | null,
  pub: AutoCastStoredPublishSnapshot | null,
  nowMs: number,
  staleRunningMinutes = DEFAULT_AUTOCAST_STALE_MINUTES,
): {
  overallState: HealthState;
  headline: string;
  subheadline: string;
  funnel: AutoCastView["funnel"];
  matrix: AutoCastMatrixView;
  reconciledSeries: AutoCastReconciledSeries[];
  upgradeCandidates: AutoCastUpgradeCandidate[];
} {
  const defaultAccountId =
    prod?.matrixMeta?.accounts?.[0]?.accountId?.trim() ||
    pub?.account?.accountId?.trim() ||
    "default";
  const acctCfgById = new Map<string, AutoCastMatrixAccountConfig>();
  for (const acfg of prod?.matrixMeta?.accounts ?? []) {
    if (acfg?.accountId) acctCfgById.set(acfg.accountId, acfg);
  }

  const rawLedgerRows = pub?.ledgerEntries ?? [];
  const canonicalSeriesNums = new Set<string>();
  for (const row of rawLedgerRows) {
    const rAcct = String(row.accountId || defaultAccountId).trim() || defaultAccountId;
    const sName = String(row.seriesDisplayName || "").trim();
    const epDir = String(row.episodeDir || "").trim();
    const num = extractEpNumPrefix(epDir);
    const lower = epDir.toLowerCase();
    if (
      sName &&
      num &&
      !epDir.includes("立体剪纸版") &&
      !epDir.includes("原型") &&
      !lower.includes("pilot") &&
      !lower.includes("prototype")
    ) {
      canonicalSeriesNums.add(`${rAcct}::${sName}::${num}`);
      if (rAcct === defaultAccountId) {
        canonicalSeriesNums.add(`${sName}::${num}`);
      }
    }
  }

  let filteredPrototypeCount = Number(pub?.ledgerSummary.prototypeLiveRows ?? 0);
  const formalLedgerRows: AutoCastLedgerEntry[] = [];
  for (const row of rawLedgerRows) {
    if (isStandalonePrototypeRow(row, canonicalSeriesNums, defaultAccountId)) {
      if (pub?.ledgerSummary.prototypeLiveRows === undefined) {
        filteredPrototypeCount += 1;
      }
      continue;
    }
    formalLedgerRows.push(row);
  }

  const ledgerByAcctExactKey = new Map<string, AutoCastLedgerEntry>();
  const ledgerByAcctSeriesNum = new Map<string, AutoCastLedgerEntry>();
  const ledgerByExactKey = new Map<string, AutoCastLedgerEntry>();
  const ledgerBySeriesNum = new Map<string, AutoCastLedgerEntry>();
  for (const row of formalLedgerRows) {
    const rAcct = String(row.accountId || defaultAccountId).trim() || defaultAccountId;
    const sName = String(row.seriesDisplayName || "").trim();
    const epDir = String(row.episodeDir || "").trim();
    if (!sName || !epDir) continue;
    ledgerByAcctExactKey.set(`${rAcct}::${sName}::${epDir}`, row);
    const numKey = extractEpNumPrefix(epDir);
    if (numKey && !ledgerByAcctSeriesNum.has(`${rAcct}::${sName}::${numKey}`)) {
      ledgerByAcctSeriesNum.set(`${rAcct}::${sName}::${numKey}`, row);
    }
    if (rAcct === defaultAccountId) {
      ledgerByExactKey.set(`${sName}::${epDir}`, row);
      if (numKey && !ledgerBySeriesNum.has(`${sName}::${numKey}`)) {
        ledgerBySeriesNum.set(`${sName}::${numKey}`, row);
      }
    }
  }

  const stagedByAcctExactSet = new Set<string>();
  const stagedByAcctNumSet = new Set<string>();
  const stagedFirstPublishSet = new Set<string>();
  const stagedFirstPublishNumSet = new Set<string>();
  for (const item of pub?.queues.pendingFirstPublishItems ?? []) {
    const qAcct = String(item.accountId || defaultAccountId).trim() || defaultAccountId;
    const sName = String(item.seriesDisplayName || "").trim();
    const epDir = String(item.episodeDir || "").trim();
    if (!sName) continue;
    if (epDir) stagedByAcctExactSet.add(`${qAcct}::${sName}::${epDir}`);
    const numKey = extractEpNumPrefix(epDir || item.title);
    if (numKey) stagedByAcctNumSet.add(`${qAcct}::${sName}::${numKey}`);
    if (qAcct === defaultAccountId) {
      if (epDir) stagedFirstPublishSet.add(`${sName}::${epDir}`);
      if (numKey) stagedFirstPublishNumSet.add(`${sName}::${numKey}`);
    }
  }

  const trafficByAcctSeries = new Map<
    string,
    { views: number; collects: number; likes: number; riseFans: number }
  >();
  const trafficBySeries = new Map<
    string,
    { views: number; collects: number; likes: number; riseFans: number }
  >();
  for (const m of pub?.metrics?.seriesMetrics ?? []) {
    const mAcct = String(m.accountId || defaultAccountId).trim() || defaultAccountId;
    const sName = String(m.seriesDisplayName || "").trim();
    const tObj = {
      views: Number(m.views || 0),
      collects: Number(m.collects || 0),
      likes: Number(m.likes || 0),
      riseFans: Number(m.riseFans || 0),
    };
    trafficByAcctSeries.set(`${mAcct}::${sName}`, tObj);
    if (mAcct === defaultAccountId) {
      trafficBySeries.set(sName, tObj);
    }
  }

  const reconciledSeries: AutoCastReconciledSeries[] = [];
  const matchedLedgerKeys = new Set<string>();

  let deliveredSeriesCount = 0;
  let planningSeriesCount = 0;
  let planningEpisodesCount = 0;
  let deliveredPlannedEpisodes = 0;
  let sealedEpisodes = 0;
  let liveAlignedEpisodes = 0;
  let liveOutdatedEpisodes = 0;
  let stagedPendingPublishEpisodes = 0;
  let localOnlyEpisodes = 0;
  let papercutSealedEpisodes = 0;
  let papercutLiveEpisodes = 0;
  let graduatedSeriesCount = 0;

  if (prod && Array.isArray(prod.series) && prod.series.length > 0) {
    for (const s of prod.series) {
      const sAccountId = String(s.accountId || defaultAccountId).trim() || defaultAccountId;
      const acctCfg = acctCfgById.get(sAccountId);
      const isDefaultAcct = sAccountId === defaultAccountId;
      const displayName = String(s.displayName || s.seriesId).trim();
      const traffic =
        trafficByAcctSeries.get(`${sAccountId}::${displayName}`) ??
        (isDefaultAcct ? trafficBySeries.get(displayName) : undefined) ?? {
          views: 0,
          collects: 0,
          likes: 0,
          riseFans: 0,
        };
      const recEps: AutoCastReconciledEpisode[] = [];
      let sLiveVerified = 0;
      let sLiveOutdated = 0;
      let sStagedPending = 0;
      let sLocalOnly = 0;
      let sPapercutLive = 0;

      const sortedEps = [...(s.episodes ?? [])].sort((a, b) => a.number - b.number);
      for (const ep of sortedEps) {
        const epDir = String(ep.episodeDir || "").trim();
        const numKey = extractEpNumPrefix(epDir || ep.episodeId) || String(ep.number).padStart(2, "0");
        const acctExactKey = `${sAccountId}::${displayName}::${epDir}`;
        const acctFallbackKey = `${sAccountId}::${displayName}::${numKey}`;
        const exactKey = `${displayName}::${epDir}`;
        const fallbackKey = `${displayName}::${numKey}`;
        const ledgerRow =
          ledgerByAcctExactKey.get(acctExactKey) ??
          ledgerByAcctSeriesNum.get(acctFallbackKey) ??
          (isDefaultAcct ? (ledgerByExactKey.get(exactKey) ?? ledgerBySeriesNum.get(fallbackKey)) : undefined) ??
          null;
        if (ledgerRow) {
          const rAcct = String(ledgerRow.accountId || defaultAccountId).trim() || defaultAccountId;
          matchedLedgerKeys.add(`${rAcct}::${ledgerRow.seriesDisplayName}::${ledgerRow.episodeDir}`);
        }

        const localSha = normalizeSha(ep.videoSha256);
        const liveSha = normalizeSha(ledgerRow?.videoSha256);
        const isSealed = Boolean(ep.hasPackage || localSha);
        if (isSealed) {
          sealedEpisodes += 1;
          if (ep.styleId === "papercut_theatre") papercutSealedEpisodes += 1;
        }

        let stage: AutoCastEpisodeStage = "planned";
        let shaAligned = false;

        if (ledgerRow) {
          shaAligned = !localSha || !liveSha || localSha === liveSha;
          if (shaAligned) {
            stage = "live_verified";
            sLiveVerified += 1;
            liveAlignedEpisodes += 1;
          } else {
            stage = "live_outdated";
            sLiveOutdated += 1;
            liveOutdatedEpisodes += 1;
          }
          if (ledgerRow.styleId === "papercut_theatre") {
            sPapercutLive += 1;
            papercutLiveEpisodes += 1;
          }
        } else if (isSealed) {
          const isStaged =
            stagedByAcctExactSet.has(acctExactKey) ||
            stagedByAcctNumSet.has(acctFallbackKey) ||
            (isDefaultAcct && (stagedFirstPublishSet.has(exactKey) || stagedFirstPublishNumSet.has(fallbackKey)));
          if (isStaged) {
            stage = "staged_pending_publish";
            sStagedPending += 1;
            stagedPendingPublishEpisodes += 1;
          } else {
            stage = "local_sealed_only";
            sLocalOnly += 1;
            localOnlyEpisodes += 1;
          }
        }

        recEps.push({
          episodeId: ep.episodeId,
          number: ep.number,
          title: ep.title,
          episodeDir: epDir || ep.episodeId,
          stage,
          localStyleId: ep.styleId || s.styleId,
          liveStyleId: ledgerRow?.styleId ?? null,
          tier: ep.tier || "standard",
          noteId: ledgerRow?.noteId ?? null,
          localVideoSha12: localSha ? localSha.slice(0, 12) : null,
          liveVideoSha12: liveSha ? liveSha.slice(0, 12) : null,
          shaAligned,
          ...(typeof ep.durationSeconds === "number" ? { durationSeconds: ep.durationSeconds } : {}),
          ...(typeof ep.shotCount === "number" ? { shotCount: ep.shotCount } : {}),
          qaScore50: typeof ep.qaScore50 === "number" ? ep.qaScore50 : null,
        });
      }

      const sPlanned = Math.max(Number(s.plannedCount || 0), recEps.length);
      const sSealed = recEps.filter((e) => e.stage !== "planned").length;
      const sHasAnyDelivery = sSealed > 0 || sLiveVerified > 0 || sLiveOutdated > 0;
      if (sHasAnyDelivery) {
        deliveredSeriesCount += 1;
        deliveredPlannedEpisodes += sPlanned;
      } else {
        planningSeriesCount += 1;
        planningEpisodesCount += sPlanned;
      }
      const graduated = sHasAnyDelivery && sPlanned > 0 && sLiveVerified >= sPlanned && sLiveOutdated === 0;
      if (graduated) graduatedSeriesCount += 1;

      const sDomainId = (s.topicDomainId || "general_content").trim();
      const sDomainLabel = (s.topicDomainLabel || "综合内容专题").trim();
      const sDomainLabelEn =
        s.topicDomainLabelEn || (sDomainId === "general_content" ? "General Content" : undefined);

      reconciledSeries.push({
        seriesId: s.seriesId,
        displayName,
        accountId: sAccountId,
        accountName: acctCfg?.displayName || (isDefaultAcct ? pub?.account.name : undefined) || sAccountId,
        ...(acctCfg?.displayNameEn ? { accountNameEn: acctCfg.displayNameEn } : {}),
        channelId: s.channelId || acctCfg?.channels?.[0]?.channelId || "default",
        engineId: s.engineId || acctCfg?.engines?.[0] || "med-autocast",
        mediaKind: s.mediaKind || acctCfg?.channels?.[0]?.mediaKind || "video",
        topicId: (s.topicId || s.seriesId).trim(),
        topicDomainId: sDomainId,
        topicDomainLabel: sDomainLabel,
        ...(sDomainLabelEn ? { topicDomainLabelEn: sDomainLabelEn } : {}),
        vaultBytes: Number(s.vaultBytes || 0),
        styleId: s.styleId,
        plannedCount: sPlanned,
        sealedCount: sSealed,
        liveVerifiedCount: sLiveVerified,
        liveOutdatedCount: sLiveOutdated,
        stagedPendingCount: sStagedPending,
        localOnlyCount: sLocalOnly,
        papercutLiveCount: sPapercutLive,
        graduated,
        views: traffic.views,
        collects: traffic.collects,
        likes: traffic.likes,
        riseFans: traffic.riseFans,
        episodes: recEps,
      });
    }
  } else if (pub && formalLedgerRows.length > 0) {
    const grouped = new Map<string, AutoCastLedgerEntry[]>();
    for (const row of formalLedgerRows) {
      const rAcct = String(row.accountId || defaultAccountId).trim() || defaultAccountId;
      const gKey = `${rAcct}::${row.seriesDisplayName}`;
      const list = grouped.get(gKey) ?? [];
      list.push(row);
      grouped.set(gKey, list);
    }
    for (const [gKey, rows] of grouped.entries()) {
      const sepIdx = gKey.indexOf("::");
      const rAcct = sepIdx >= 0 ? gKey.slice(0, sepIdx) : defaultAccountId;
      const displayName = sepIdx >= 0 ? gKey.slice(sepIdx + 2) : gKey;
      const traffic =
        trafficByAcctSeries.get(`${rAcct}::${displayName}`) ??
        (rAcct === defaultAccountId ? trafficBySeries.get(displayName) : undefined) ?? {
          views: 0,
          collects: 0,
          likes: 0,
          riseFans: 0,
        };
      const sortedRows = [...rows].sort((a, b) => a.episodeDir.localeCompare(b.episodeDir));
      const eps: AutoCastReconciledEpisode[] = sortedRows.map((r, idx) => {
        const num = Number(extractEpNumPrefix(r.episodeDir) || idx);
        const sha = normalizeSha(r.videoSha256);
        return {
          episodeId: r.episodeDir,
          number: Number.isFinite(num) ? num : idx,
          title: r.episodeDir,
          episodeDir: r.episodeDir,
          stage: "live_verified",
          localStyleId: r.styleId,
          liveStyleId: r.styleId,
          tier: "standard",
          noteId: r.noteId,
          localVideoSha12: sha ? sha.slice(0, 12) : null,
          liveVideoSha12: sha ? sha.slice(0, 12) : null,
          shaAligned: true,
          qaScore50: null,
        };
      });
      const pCut = rows.filter((r) => r.styleId === "papercut_theatre").length;
      const styleId: AutoCastStyleId = pCut >= Math.ceil(rows.length / 2) ? "papercut_theatre" : "paper_collage";
      deliveredSeriesCount += 1;
      deliveredPlannedEpisodes += rows.length;
      sealedEpisodes += rows.length;
      liveAlignedEpisodes += rows.length;
      papercutLiveEpisodes += pCut;
      papercutSealedEpisodes += pCut;
      graduatedSeriesCount += 1;
      reconciledSeries.push({
        seriesId: displayName,
        displayName,
        accountId: rAcct,
        accountName: pub.accountsPublish?.[rAcct]?.displayName || pub.account.name || rAcct,
        channelId: "default",
        engineId: "med-autocast",
        mediaKind: "video",
        topicId: displayName,
        topicDomainId: "general_content",
        topicDomainLabel: "综合内容专题",
        topicDomainLabelEn: "General Content",
        vaultBytes: 0,
        styleId,
        plannedCount: rows.length,
        sealedCount: rows.length,
        liveVerifiedCount: rows.length,
        liveOutdatedCount: 0,
        stagedPendingCount: 0,
        localOnlyCount: 0,
        papercutLiveCount: pCut,
        graduated: true,
        views: traffic.views,
        collects: traffic.collects,
        likes: traffic.likes,
        riseFans: traffic.riseFans,
        episodes: eps,
      });
    }
  }

  if (prod && (!Array.isArray(prod.series) || prod.series.length === 0) && !pub) {
    deliveredSeriesCount = Number(prod.summary.sealedSeriesCount ?? prod.summary.totalSeries ?? 0);
    planningSeriesCount = Number(prod.summary.planningSeriesCount ?? 0);
    planningEpisodesCount = Number(prod.summary.planningEpisodesCount ?? 0);
    deliveredPlannedEpisodes = Number(prod.summary.totalPlannedEpisodes || 0);
    sealedEpisodes = Number(prod.summary.totalSealedEpisodes || 0);
    papercutSealedEpisodes = Number(prod.summary.papercutEpisodes || 0);
  }

  const unmatchedLedgerRows =
    prod && Array.isArray(prod.series) && prod.series.length > 0
      ? Math.max(0, formalLedgerRows.length - matchedLedgerKeys.size)
      : 0;
  const prototypeNotesCount = filteredPrototypeCount + unmatchedLedgerRows;
  const liveTotalEpisodes =
    prod && Array.isArray(prod.series) && prod.series.length > 0
      ? liveAlignedEpisodes + liveOutdatedEpisodes
      : pub
        ? formalLedgerRows.length
        : liveAlignedEpisodes + liveOutdatedEpisodes;
  const totalSeries =
    deliveredSeriesCount ||
    (prod ? Number(prod.summary.sealedSeriesCount ?? prod.summary.totalSeries) : reconciledSeries.length);
  const plannedEpisodes = deliveredPlannedEpisodes || sealedEpisodes;

  const upgradeCandidates: AutoCastUpgradeCandidate[] = reconciledSeries
    .filter((s) => s.sealedCount > 0 && (s.views > 0 || s.collects > 0 || s.liveOutdatedCount > 0))
    .map((s) => {
      const saveRatePct = s.views > 0 ? ((s.collects / s.views) * 100).toFixed(1) : "0.0";
      const priorityScore = Math.round(
        s.views + s.collects * 8 + s.likes * 2 + s.riseFans * 30 + s.liveOutdatedCount * 1000,
      );
      const recommendation =
        s.liveOutdatedCount > 0
          ? `本机有 ${s.liveOutdatedCount} 集勘误更新待同步替换`
          : `播藏率 ${saveRatePct}% · 长尾高需求选题（适合后续延展或精品重做）`;
      return {
        seriesId: s.seriesId,
        displayName: s.displayName,
        ...(s.accountId ? { accountId: s.accountId } : {}),
        ...(s.topicDomainId ? { topicDomainId: s.topicDomainId } : {}),
        ...(s.topicDomainLabel ? { topicDomainLabel: s.topicDomainLabel } : {}),
        ...(s.topicDomainLabelEn ? { topicDomainLabelEn: s.topicDomainLabelEn } : {}),
        currentStyleId: s.styleId,
        episodeCount: s.plannedCount,
        outdatedOrCollageCount: s.liveOutdatedCount,
        views: s.views,
        collects: s.collects,
        likes: s.likes,
        riseFans: s.riseFans,
        priorityScore,
        recommendation,
      };
    })
    .sort((a, b) => b.priorityScore - a.priorityScore)
    .slice(0, 20);

  const matrix = buildMatrixAggregation(prod, pub, reconciledSeries, defaultAccountId);

  let overallState: HealthState = "unknown";
  let headline = "等待双机旁路采集器首次推送产线与台账快照";
  let subheadline = "生产工作台与远端发布节点唤醒后将自动上报最新封存、线上台账与流量数据";

  if (prod || pub) {
    const dupNotes = pub?.ledgerSummary.dupNotes ?? 0;
    const dupEps = pub?.ledgerSummary.dupEpisodes ?? 0;
    const catalogBad = prod ? (prod.summary.qualityDebtCount > 0 || prod.summary.catalogCheckOk === false) : false;
    const runnerState = pub?.runner.state ?? "idle";
    const lastRunRef = pub?.runner.lastActivityAt || pub?.receivedAt || null;
    const runAgeMin = computeMinutesSince(lastRunRef, nowMs);
    const isRunnerStalled =
      runnerState === "stalled" ||
      (runnerState === "running" && runAgeMin !== null && runAgeMin >= staleRunningMinutes);

    const planningSuffix =
      planningSeriesCount > 0 ? ` · 另有 ${planningSeriesCount} 季（${planningEpisodesCount} 集）在研规划中` : "";

    if (dupNotes > 0 || dupEps > 0 || isRunnerStalled) {
      overallState = "outage";
      if (dupNotes > 0 || dupEps > 0) {
        headline = `触发单写者对账红线：检测到重复笔记 (${dupNotes}) 或重复剧集 (${dupEps})`;
        subheadline = "请立即暂停远端批次并核查创作者后台与 content_ledger.json 单写者记录";
      } else {
        headline = `远端发布批次疑似停滞（已超 ${Math.round(runAgeMin ?? staleRunningMinutes)} 分钟无新进度）`;
        subheadline = "请检查远端发布守护进程、浏览器 CDP 标签页与发布执行日志";
      }
    } else if (
      catalogBad ||
      runnerState === "paused" ||
      (pub?.gates.queuePaused ?? false) ||
      (pub?.ledgerSummary.unresolvedTasks ?? 0) > 0 ||
      (stagedPendingPublishEpisodes > 0 &&
        runnerState === "idle" &&
        !(pub?.gates.opencliDaemonActive ?? false))
    ) {
      overallState = "degraded";
      if (catalogBad) {
        headline = "本机已封存交付包存在缺件待核查";
        subheadline = "请在生产工作台运行目录校验核对成片交付文件完整性";
      } else if (runnerState === "paused" || pub?.gates.queuePaused) {
        headline = pub?.runner.pid
          ? `远端发布守护处于配额保护待续态${pub?.gates.pauseReason ? `（${pub.gates.pauseReason}）` : ""}`
          : `远端发布队列处于暂停保护态${pub?.gates.pauseReason ? `（${pub.gates.pauseReason}）` : ""}`;
        subheadline = `正式系列已上线 ${liveTotalEpisodes}/${sealedEpisodes} 集（${totalSeries} 季）· 待续发 ${stagedPendingPublishEpisodes} 集${planningSuffix}`;
      } else {
        headline = `有 ${stagedPendingPublishEpisodes} 集新成片待首发 · 远端 CDP 桥待唤醒`;
        subheadline = `正式系列已封存 ${totalSeries} 季 ${sealedEpisodes} 集 · 线上已核验 ${liveTotalEpisodes} 集${planningSuffix}`;
      }
    } else {
      overallState = "operational";
      const pendingNewTotal = stagedPendingPublishEpisodes + localOnlyEpisodes;
      if (runnerState === "running") {
        const prog =
          typeof pub?.runner.completedInBatch === "number" && typeof pub?.runner.totalInBatch === "number"
            ? `（当前批次 ${pub.runner.completedInBatch}/${pub.runner.totalInBatch}）`
            : "";
        headline = `远端发布流水线正在实时推进${prog} · 正式系列已上线 ${liveTotalEpisodes}/${sealedEpisodes} 集`;
        subheadline = `已封存 ${totalSeries} 季 ${sealedEpisodes} 集 · 待首发 ${stagedPendingPublishEpisodes} 集${planningSuffix}`;
      } else if (pendingNewTotal === 0 && liveOutdatedEpisodes === 0 && sealedEpisodes > 0) {
        headline = `双端全量零差额对齐 · ${totalSeries} 季 ${liveTotalEpisodes} 集全部线上核验通过`;
        subheadline = `本机封存与线上台账 SHA-256 100% 一致 · 零重复笔记${planningSuffix}`;
      } else {
        headline = `产线健康运行 · 已封存 ${totalSeries} 季 ${sealedEpisodes} 集 / 线上已核验 ${liveTotalEpisodes} 集`;
        subheadline = `待发布新集 ${pendingNewTotal} 集${liveOutdatedEpisodes > 0 ? ` · 勘误待替换 ${liveOutdatedEpisodes} 集` : ""}${planningSuffix}`;
      }
    }
  }

  return {
    overallState,
    headline,
    subheadline,
    funnel: {
      totalSeries,
      planningSeriesCount,
      planningEpisodesCount,
      plannedEpisodes,
      sealedEpisodes,
      liveTotalEpisodes,
      prototypeNotesCount,
      liveAlignedEpisodes,
      liveOutdatedEpisodes,
      stagedPendingPublishEpisodes,
      localOnlyEpisodes,
      papercutSealedEpisodes,
      papercutLiveEpisodes,
      graduatedSeriesCount,
    },
    matrix,
    reconciledSeries,
    upgradeCandidates,
  };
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
  if (v3.health) {
    const rawState: string = v3.health.state;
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
  const health = resolveV3Health(v3);
  if (health.reasons.includes("publisher_offline")) return "stalled";
  if ((v3.queue_depth?.active_leases ?? 0) > 0 || (v3.activity?.publisher_online && (v3.throughput?.published_acks ?? 0) > 0)) {
    return "running";
  }
  return "idle";
}

const V3_ACTION_LABELS: Record<string, { zh: string; en: string; stageId: string; stageIndex: number; cat: AutoCastLiveFloorCategory }> = {
  build_audio: { zh: "AI 配音合成", en: "AI Voiceover", stageId: "audio", stageIndex: 4, cat: "remake" },
  build_srt: { zh: "字幕时间轴对齐", en: "Subtitle Alignment", stageId: "srt", stageIndex: 5, cat: "remake" },
  build_video: { zh: "画面渲染封装", en: "Video Rendering", stageId: "video", stageIndex: 6, cat: "remake" },
  build_cover: { zh: "封面封装与质检", en: "Cover & QA Seal", stageId: "cover", stageIndex: 7, cat: "remake" },
  publish_new: { zh: "新片首发", en: "New Premiere", stageId: "publish", stageIndex: 8, cat: "new_publish" },
  swap_cover: { zh: "原位换封面", en: "Cover Swap", stageId: "publish", stageIndex: 8, cat: "in_place_update" },
  swap_copy: { zh: "原位换文案", en: "Copy Sync", stageId: "publish", stageIndex: 8, cat: "in_place_update" },
  swap_carousel: { zh: "原位换图文", en: "Carousel Swap", stageId: "publish", stageIndex: 8, cat: "in_place_update" },
  swap_video: { zh: "原位换视频", en: "Video Swap", stageId: "publish", stageIndex: 8, cat: "in_place_update" },
  republish_deleted: { zh: "重发修复", en: "Republish Repair", stageId: "publish", stageIndex: 8, cat: "in_place_update" },
};

const V3_STAGE_WORD_REPLACEMENTS: Array<[RegExp, string, string]> = [
  [/\bbuild_audio\b/gi, "AI 配音合成", "AI Voiceover"],
  [/\bbuild_srt\b/gi, "字幕时间轴对齐", "Subtitle Alignment"],
  [/\bbuild_video\b/gi, "画面渲染封装", "Video Rendering"],
  [/\bbuild_cover\b/gi, "封面封装与质检", "Cover & QA Seal"],
  [/\bpublish_new\b/gi, "新片首发", "New Premiere"],
  [/\bswap_video\b/gi, "原位换视频", "In-Place Video Swap"],
  [/\bswap_cover\b/gi, "原位换封面", "In-Place Cover Swap"],
  [/\bswap_copy\b/gi, "原位换文案", "In-Place Copy Sync"],
  [/\bswap_carousel\b/gi, "原位换图文", "In-Place Carousel Swap"],
  [/\brepublish_deleted\b/gi, "重发修复", "Republish Repair"],
];

function mapV3ActionToStageMeta(
  actionKind: string,
  opts?: { liveState?: string | null; noteId?: string | null },
): { stageId: string; stageIndex: number; label: string; labelEn: string; cat: AutoCastLiveFloorCategory } {
  const hit = V3_ACTION_LABELS[actionKind];
  const isUnpublishedBuild =
    actionKind.startsWith("build_") &&
    (opts?.liveState === "unpublished" || (!opts?.liveState && opts?.noteId === null));
  if (hit) {
    return {
      stageId: hit.stageId,
      stageIndex: hit.stageIndex,
      label: hit.zh,
      labelEn: hit.en,
      cat: isUnpublishedBuild ? "new_prod" : hit.cat,
    };
  }
  return {
    stageId: "video",
    stageIndex: 6,
    label: actionKind || "处理中",
    labelEn: actionKind || "Processing",
    cat: isUnpublishedBuild ? "new_prod" : "remake",
  };
}

function resolveV3AccountLabels(
  accountId: string,
  snap: AutoCastV3DashboardSnapshot,
): { id: string; displayName: string; displayNameEn: string } {
  const meta = snap.overview?.accounts_meta?.[accountId];
  const acct = snap.accounts?.[accountId];
  const zh = (meta?.display_name || acct?.display_name || accountId).trim();
  const en = (meta?.display_name_en || acct?.display_name_en || meta?.display_name || acct?.display_name || accountId).trim();
  return { id: accountId, displayName: zh, displayNameEn: en };
}

function resolveV3SeriesTitle(seriesId: string, snap: AutoCastV3DashboardSnapshot): string {
  const clean = seriesId.trim();
  if (!clean) return "";
  const hit = (snap.overview?.series || []).find((s) => s.series_id === clean);
  return hit?.display_name || clean;
}

function replaceInternalActionTerms(text: string, lang: "zh" | "en"): string {
  let out = text;
  for (const [re, zh, en] of V3_STAGE_WORD_REPLACEMENTS) {
    out = out.replace(re, lang === "zh" ? zh : en);
  }
  return out;
}

function classifyV3Bottleneck(b: { code?: string; kind?: string; level?: string }): "performance" | "error" | "capacity" {
  if (b.kind === "performance" || b.kind === "error" || b.kind === "capacity") return b.kind;
  const code = String(b.code || "").toLowerCase();
  if (code.startsWith("slow_")) return "performance";
  if (code.startsWith("no_online_") || code.startsWith("capacity_")) return "capacity";
  return "error";
}

function normalizeV3StageIdFromActionOrStage(raw: string): string {
  const clean = String(raw || "").trim().toLowerCase();
  if (clean === "research") return "research";
  if (clean === "script" || clean === "storyboard") return "script";
  if (clean === "assets" || clean === "asset") return "assets";
  if (clean === "build_audio" || clean === "audio") return "audio";
  if (clean === "build_srt" || clean === "srt") return "srt";
  if (clean === "build_video" || clean === "video") return "video";
  if (clean === "build_cover" || clean === "cover") return "cover";
  if (clean === "publish_new" || clean === "swap_video" || clean === "swap_cover" || clean === "swap_copy" || clean === "swap_carousel" || clean === "republish_deleted" || clean === "publish") {
    return "publish";
  }
  return clean;
}

function humanizeNodeRole(rawRole: string): { zh: string; en: string } {
  const tokens = String(rawRole || "")
    .split(/[+,]/)
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
  const zhParts: string[] = [];
  const enParts: string[] = [];
  for (const t of tokens) {
    if (t === "state-hub") {
      zhParts.push("状态中枢");
      enParts.push("State Hub");
    } else if (t === "reconciler") {
      zhParts.push("调度");
      enParts.push("Scheduler");
    } else if (t === "tts-worker" || t === "tts") {
      zhParts.push("AI 配音");
      enParts.push("AI Voiceover");
    } else if (t === "render-worker" || t === "render") {
      zhParts.push("画面渲染");
      enParts.push("Render");
    } else if (t === "publisher") {
      zhParts.push("平台发布");
      enParts.push("Publisher");
    } else {
      zhParts.push(t);
      enParts.push(t);
    }
  }
  return {
    zh: zhParts.length > 0 ? zhParts.join(" · ") : "协同节点",
    en: enParts.length > 0 ? enParts.join(" · ") : "Worker Node",
  };
}

function humanizeEncoder(rawEnc: string): { zh: string; en: string } {
  const clean = rawEnc.trim().toLowerCase();
  if (clean === "h264_videotoolbox") return { zh: "硬件编码加速", en: "Hardware Encode" };
  if (clean === "h264_nvenc") return { zh: "NVIDIA 硬件编码", en: "NVENC Encode" };
  if (clean === "libx264") return { zh: "CPU 软编码", en: "Software Encode" };
  return { zh: rawEnc, en: rawEnc };
}

function parseEpisodeSlugLabel(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const m = /^(\d{1,3})_(.+)$/.exec(trimmed);
  if (m && m[1] && m[2]) return `第 ${Number(m[1])} 集 · ${m[2].replace(/_/g, " ")}`;
  return trimmed.replace(/_/g, " ");
}

function parseDispatchRuntimeState(
  rawState: string,
  snap: AutoCastV3DashboardSnapshot,
): {
  stateKind: "running" | "cooldown" | "warmup" | "idle";
  stateLabel: string;
  stateLabelEn: string;
  actionLabel: string;
  actionLabelEn: string;
  currentItem: string | null;
} {
  const st = String(rawState || "idle").trim();
  const lower = st.toLowerCase();
  if (lower.startsWith("executing:")) {
    const parts = st.split(":");
    const act = (parts[1] || "").trim().toLowerCase();
    const rest = parts.slice(2).join(":").trim();
    let itemLabel: string | null = null;
    const colonSegs = rest.split(":");
    if (colonSegs.length >= 3) {
      const serName = resolveV3SeriesTitle(colonSegs[1] || "", snap);
      const epName = parseEpisodeSlugLabel(colonSegs.slice(2).join(":") || "");
      itemLabel = [serName, epName].filter(Boolean).join(" / ") || rest;
    } else if (rest.includes("/")) {
      const [serSlug, epSlug] = rest.split("/", 2);
      const serName = resolveV3SeriesTitle(serSlug || "", snap);
      const epName = parseEpisodeSlugLabel(epSlug || "");
      itemLabel = [serName, epName].filter(Boolean).join(" / ") || rest;
    } else if (rest) {
      itemLabel = parseEpisodeSlugLabel(rest);
    }
    const metaMap: Record<string, { sl: string; slEn: string; al: string; alEn: string }> = {
      swap_carousel: { sl: "换图文中", slEn: "Swapping Carousel", al: "原位换图文", alEn: "Carousel Swap" },
      swap_video: { sl: "换新中", slEn: "Swapping", al: "原位换视频", alEn: "Video Swap" },
      swap_cover: { sl: "换封面中", slEn: "Swapping Cover", al: "原位换封面", alEn: "Cover Swap" },
      swap_copy: { sl: "换文案中", slEn: "Syncing Copy", al: "原位换文案", alEn: "Copy Sync" },
      republish_deleted: { sl: "重发中", slEn: "Republishing", al: "重发修复", alEn: "Republish Repair" },
      publish_new: { sl: "发布中", slEn: "Publishing", al: "新片首发", alEn: "Premiere" },
    };
    const chosen = metaMap[act] || metaMap.publish_new!;
    return {
      stateKind: "running",
      stateLabel: chosen.sl,
      stateLabelEn: chosen.slEn,
      actionLabel: chosen.al,
      actionLabelEn: chosen.alEn,
      currentItem: itemLabel,
    };
  }
  if (st.startsWith("editing_live") || st.startsWith("publishing")) {
    const isEdit = st.startsWith("editing_live");
    const ref = st.includes(":") ? st.slice(st.indexOf(":") + 1).trim() : "";
    let itemLabel: string | null = null;
    if (ref.includes("/")) {
      const [serSlug, epSlug] = ref.split("/", 2);
      const serName = resolveV3SeriesTitle(serSlug || "", snap);
      const epName = parseEpisodeSlugLabel(epSlug || "");
      itemLabel = [serName, epName].filter(Boolean).join(" / ") || ref;
    } else if (ref) {
      itemLabel = parseEpisodeSlugLabel(ref);
    }
    return {
      stateKind: "running",
      stateLabel: isEdit ? "换新中" : "发布中",
      stateLabelEn: isEdit ? "Swapping" : "Publishing",
      actionLabel: isEdit ? "原位换视频" : "新片首发",
      actionLabelEn: isEdit ? "Video Swap" : "Premiere",
      currentItem: itemLabel,
    };
  }
  const warmupMatch = /^warmup_silent_seed_until_(\d{4}-\d{2}-\d{2})/i.exec(st);
  if (warmupMatch?.[1]) {
    const dateShort = warmupMatch[1].slice(5);
    return {
      stateKind: "warmup",
      stateLabel: `养号至 ${dateShort}`,
      stateLabelEn: `Warm-up until ${dateShort}`,
      actionLabel: "养号静默期",
      actionLabelEn: "Warm-up Silent",
      currentItem: null,
    };
  }
  if (lower.includes("cooldown") || lower.includes("14000")) {
    return {
      stateKind: "cooldown",
      stateLabel: "频控冷却",
      stateLabelEn: "Rate Cooldown",
      actionLabel: "平台频控冷却中",
      actionLabelEn: "Platform cooldown",
      currentItem: null,
    };
  }
  if (lower.includes("pause") || lower.includes("silent")) {
    return {
      stateKind: "warmup",
      stateLabel: "静默待命",
      stateLabelEn: "Silent Standby",
      actionLabel: "静默待命",
      actionLabelEn: "Silent standby",
      currentItem: null,
    };
  }
  if (lower.includes("run") || lower.includes("edit") || lower.includes("publish")) {
    return {
      stateKind: "running",
      stateLabel: "执行中",
      stateLabelEn: "Running",
      actionLabel: "发布处理中",
      actionLabelEn: "Publishing",
      currentItem: null,
    };
  }
  return {
    stateKind: "idle",
    stateLabel: "待命",
    stateLabelEn: "Standby",
    actionLabel: "在线待命",
    actionLabelEn: "Standby",
    currentItem: null,
  };
}

function computeNextDailyWindowIso(baseIso: string): string {
  const baseMs = Date.parse(baseIso);
  const nowMs = Number.isFinite(baseMs) ? baseMs : Date.now();
  const cstOffsetMs = 8 * 3600 * 1000;
  const cstDate = new Date(nowMs + cstOffsetMs);
  const y = cstDate.getUTCFullYear();
  const m = cstDate.getUTCMonth();
  const d = cstDate.getUTCDate();
  const todayTargetMs = Date.UTC(y, m, d, 0, 6, 30) - cstOffsetMs;
  const targetMs = todayTargetMs > nowMs ? todayTargetMs : todayTargetMs + 24 * 3600 * 1000;
  return new Date(targetMs).toISOString();
}

const CANONICAL_FRIENDLY_V3_NODE_IDS = new Set([
  "WS-M5",
  "WS-4090",
  "WS-3090",
  "WS-M4MAX",
  "WS-MBA-M2",
  "WS-M1MAX",
  "WS-IMAC",
  "PUB-03",
]);

function normalizeV3LogicalNodeId(rawWorker: string): string {
  const clean = String(rawWorker || "").trim().toLowerCase();
  if (!clean) return "WS-M5";
  if (clean.startsWith("ws-m5")) return "WS-M5";
  if (clean.startsWith("ws-4090")) return "WS-4090";
  if (clean.startsWith("ws-3090")) return "WS-3090";
  if (clean.startsWith("ws-m4max")) return "WS-M4MAX";
  if (clean.startsWith("ws-mba-m2")) return "WS-MBA-M2";
  if (clean.startsWith("ws-m1max")) return "WS-M1MAX";
  if (clean.startsWith("ws-imac")) return "WS-IMAC";
  if (clean.startsWith("pub-03")) return "PUB-03";
  return clean.toUpperCase();
}

function rankV3WorkstationNode(nodeId: string, role?: string, online?: boolean): number {
  const id = String(nodeId || "").trim().toUpperCase();
  const r = String(role || "").toLowerCase();
  if (id === "WS-M5" || ((r.includes("state-hub") || r.includes("master")) && id !== "PUB-03")) return 0;
  if (id === "WS-4090") return 1;
  if (id === "WS-3090") return 2;
  if (id === "PUB-03" || r.includes("publisher")) return 3;
  if (id === "WS-M4MAX") return 4;
  if (id === "WS-MBA-M2") return 5;
  if (id === "WS-M1MAX") return 6;
  if (id === "WS-IMAC") return 7;
  return online ? 50 : 60;
}

const V3_NODE_STATUS_RANK: Record<string, number> = { online: 3, degraded: 2, sleeping: 1, offline: 0 };

const DEFAULT_V3_TARGET_SUB_ENGINES: Record<string, string> = {
  subtitle_engine: "2.6.0",
  voice_engine: "2.5.0",
  stage_engine: "2.5.0",
  qa_engine: "2.5.0",
  package_engine: "2.5.0",
  asset_engine: "2.1.0",
};

function parseV3SemverTuple(ver: unknown): [number, number, number] {
  const nums = [...String(ver ?? "0.0.0").matchAll(/\d+/g)].slice(0, 3).map((m) => Number(m[0] || 0));
  return [nums[0] ?? 0, nums[1] ?? 0, nums[2] ?? 0];
}

function compareV3Semver(a: unknown, b: unknown): number {
  const ta = parseV3SemverTuple(a);
  const tb = parseV3SemverTuple(b);
  for (let i = 0; i < 3; i += 1) {
    if (ta[i] !== tb[i]) return (ta[i] ?? 0) - (tb[i] ?? 0);
  }
  return 0;
}

function mergeConservativeSubEngineMaps(
  prev: Record<string, unknown>,
  next: Record<string, unknown>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const src of [prev, next]) {
    if (!src || typeof src !== "object" || Array.isArray(src)) continue;
    for (const [k, rawV] of Object.entries(src)) {
      const key = String(k || "").trim();
      const val = typeof rawV === "string" ? rawV.trim() : String(rawV ?? "").trim();
      if (!key || !val) continue;
      if (!(key in out) || compareV3Semver(val, out[key]) < 0) {
        out[key] = val;
      }
    }
  }
  return out;
}

function normalizeNodeSubEnginesMap(raw: unknown): Record<string, string> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = String(k || "").trim();
    const val = typeof v === "string" ? v.trim() : "";
    if (key && val) out[key] = val;
  }
  return Object.keys(out).length > 0 ? out : null;
}

function evaluateNodeSubEngineFence(
  subEngines: Record<string, string>,
  snap: AutoCastV3DashboardSnapshot,
  stagePlugins?: Record<string, string> | null,
): { state: "aligned" | "lagging"; lagging: string[] } {
  const etSub = snap.edition_telemetry?.subEngines || {};
  const etAccts = snap.edition_telemetry?.accounts || {};
  const lagging: string[] = [];
  for (const [engId, fallbackFloor] of Object.entries(DEFAULT_V3_TARGET_SUB_ENGINES)) {
    const floorVer =
      etSub[engId]?.requiredFloorSemver?.trim() ||
      etSub[engId]?.latestSemver?.trim() ||
      fallbackFloor;
    const curVer = subEngines[engId];
    if (curVer && compareV3Semver(curVer, floorVer) < 0) {
      lagging.push(`${engId}:${curVer}<${floorVer}`);
    }
    for (const [aid, acctEd] of Object.entries(etAccts)) {
      const scopedCur = subEngines[`${engId}:${aid}`];
      if (!scopedCur) continue;
      const acctFloor =
        acctEd?.subEngines?.[engId]?.requiredFloorSemver?.trim() ||
        acctEd?.subEngines?.[engId]?.latestSemver?.trim() ||
        "";
      if (acctFloor && compareV3Semver(scopedCur, acctFloor) < 0) {
        lagging.push(`${engId}:${aid}:${scopedCur}<${acctFloor}`);
      }
    }
  }
  if (stagePlugins && typeof stagePlugins === "object") {
    const pluginSummaries = etSub.stage_engine?.stagePlugins || {};
    for (const [pluginId, curVer] of Object.entries(stagePlugins)) {
      const pFloor = pluginSummaries[pluginId]?.requiredFloorSemver?.trim() || "";
      if (pFloor && compareV3Semver(curVer, pFloor) < 0) {
        lagging.push(`stage_plugin:${pluginId}:${curVer}<${pFloor}`);
      }
    }
  }
  return {
    state: lagging.length === 0 ? "aligned" : "lagging",
    lagging,
  };
}

const V3_SUB_ENGINE_ALERT_NAMES: Record<string, { zh: string; en: string }> = {
  subtitle_engine: { zh: "字幕引擎", en: "Subtitle" },
  voice_engine: { zh: "配音引擎", en: "Voice" },
  stage_engine: { zh: "舞台引擎", en: "Stage" },
  qa_engine: { zh: "审片引擎", en: "QA" },
  package_engine: { zh: "封包引擎", en: "Package" },
  asset_engine: { zh: "素材引擎", en: "Asset" },
};

const V3_STAGE_PLUGIN_ALERT_NAMES: Record<string, { zh: string; en: string }> = {
  papercut_theatre: { zh: "立体剪纸", en: "Papercut" },
  motion_editorial: { zh: "信息杂志", en: "Editorial" },
  manim_mechanism: { zh: "Manim 动力学", en: "Manim" },
  three_npr_3d: { zh: "3D 剖面", en: "3D NPR" },
  stage_chrome: { zh: "舞台外框", en: "Chrome" },
  paper_theatre: { zh: "早期纸剧场", en: "Paper Legacy" },
};

function formatFenceLagToken(rawTok: string, locale: "zh" | "en"): string {
  const m = String(rawTok || "").trim().match(/^([a-z0-9_:.-]+):([^<]+)<(.+)$/i);
  if (!m) return String(rawTok || "").trim();
  const rawEngId = m[1] || "";
  const [baseEngId = "", scopedAcct = ""] = rawEngId.split(":", 2);
  const curV = m[2] || "";
  const reqV = m[3] || "";
  if (baseEngId === "stage_plugin") {
    const pNames = V3_STAGE_PLUGIN_ALERT_NAMES[scopedAcct];
    if (locale === "zh") {
      return `舞台插件 [${pNames?.zh || scopedAcct}] v${curV}（需 v${reqV}+）`;
    }
    return `Stage Plugin [${pNames?.en || scopedAcct}] v${curV} (requires v${reqV}+)`;
  }
  const acctSuffix = scopedAcct ? ` [${scopedAcct}]` : "";
  const names = V3_SUB_ENGINE_ALERT_NAMES[baseEngId];
  if (locale === "zh") {
    const lbl = `${names?.zh || baseEngId}${acctSuffix}`;
    return `${lbl} v${curV}（需 v${reqV}+）`;
  }
  const lblEn = `${names?.en || baseEngId}${acctSuffix}`;
  return `${lblEn} v${curV} (requires v${reqV}+)`;
}

function buildOnlineFenceLaggingAlert(
  nodes: AutoCastLiveFloorNode[],
  timestamp: string,
): AutoCastLiveFloorAlert | null {
  const laggingOnline = nodes.filter(
    (n) => n.online && n.nodeId !== "PUB-03" && n.versionFenceState === "lagging",
  );
  if (laggingOnline.length === 0) return null;
  const sig = laggingOnline
    .map((n) => `${n.nodeId}:${(n.laggingSubEngines || []).join(",")}`)
    .join("|");
  const nodeIdsZh = laggingOnline.map((n) => n.nodeId).join("、");
  const nodeIdsEn = laggingOnline.map((n) => n.nodeId).join(", ");
  const title =
    laggingOnline.length === 1
      ? `在线算力节点 ${nodeIdsZh} 子引擎版本落后，已被版本栅栏自动拦截`
      : `${laggingOnline.length} 台在线算力节点（${nodeIdsZh}）子引擎版本落后，已被版本栅栏自动拦截`;
  const titleEn =
    laggingOnline.length === 1
      ? `Online compute node ${nodeIdsEn} sub-engine lagging — automatically fenced out`
      : `${laggingOnline.length} online compute nodes (${nodeIdsEn}) lagging — automatically fenced out`;
  const detailZhParts = laggingOnline.map((n) => {
    const items = (n.laggingSubEngines || []).map((t) => formatFenceLagToken(t, "zh")).join("、");
    return items ? `${n.nodeId}：${items}` : n.nodeId;
  });
  const detailEnParts = laggingOnline.map((n) => {
    const items = (n.laggingSubEngines || []).map((t) => formatFenceLagToken(t, "en")).join(", ");
    return items ? `${n.nodeId}: ${items}` : n.nodeId;
  });
  return {
    id: `v3_version_fence_lagging:${sig}`,
    level: "warn",
    title,
    titleEn,
    detail: `${detailZhParts.join("；")} · 新任务已自动切流至达标节点，同步工作台清单后热重载即恢复`,
    detailEn: `${detailEnParts.join("; ")} · Jobs routed to aligned nodes; sync workbench manifest to hot-reload`,
    timestamp,
  };
}

function mergeCanonicalV3Nodes(nodes: AutoCastV3DashboardSnapshot["nodes"]): AutoCastV3DashboardSnapshot["nodes"] {
  const map = new Map<string, AutoCastV3DashboardSnapshot["nodes"][number]>();
  for (const n of nodes || []) {
    const rawId = String(n.node_id || "").trim();
    if (!rawId) continue;
    const key = normalizeV3LogicalNodeId(rawId);
    if (!key) continue;
    const prev = map.get(key);
    if (!prev) {
      map.set(key, {
        ...n,
        node_id: key,
        capabilities: Array.isArray(n.capabilities) ? [...n.capabilities] : [],
        slots: n.slots && typeof n.slots === "object" ? { ...n.slots } : {},
      });
      continue;
    }
    const roleSet = new Set<string>();
    for (const raw of [prev.role, n.role]) {
      for (const seg of String(raw || "").split(/[+,]/)) {
        const clean = seg.trim();
        if (clean) roleSet.add(clean);
      }
    }
    const capSet = new Set<string>([...(prev.capabilities || []), ...(n.capabilities || [])]);
    const mergedSlots: Record<string, unknown> = { ...(prev.slots || {}) };
    for (const [k, v] of Object.entries(n.slots || {})) {
      if (v === null || v === undefined) continue;
      const pv = mergedSlots[k];
      if (pv === null || pv === undefined) {
        mergedSlots[k] = v;
      } else if ((k === "sub_engines" || k === "stage_plugins") && typeof v === "object" && typeof pv === "object" && !Array.isArray(v) && !Array.isArray(pv)) {
        mergedSlots[k] = mergeConservativeSubEngineMaps(pv as Record<string, unknown>, v as Record<string, unknown>);
      } else if (k === "subprocess_mode") {
        mergedSlots[k] = Boolean(pv && v);
      } else if (Array.isArray(v)) {
        mergedSlots[k] = v.length > 0 ? v : Array.isArray(pv) ? pv : v;
      } else if (typeof v === "object" && typeof pv === "object" && !Array.isArray(pv)) {
        mergedSlots[k] = { ...(pv as Record<string, unknown>), ...(v as Record<string, unknown>) };
      } else if (k === "render_ok" || k === "tts_ok") {
        mergedSlots[k] = Boolean(pv || v);
      } else if (["render_busy", "render_total", "tts_busy", "tts_total", "publish_busy", "publish_profiles", "outbox_pending"].includes(k)) {
        mergedSlots[k] = Math.max(Number(pv || 0), Number(v || 0));
      } else {
        mergedSlots[k] = v;
      }
    }
    const prevRank = V3_NODE_STATUS_RANK[prev.status] ?? 0;
    const nextRank = V3_NODE_STATUS_RANK[n.status] ?? 0;
    const prevTs = Date.parse(prev.last_seen_at || "");
    const nextTs = Date.parse(n.last_seen_at || "");
    map.set(key, {
      ...prev,
      role: [...roleSet].join("+") || prev.role,
      capabilities: [...capSet],
      slots: mergedSlots,
      runtime_manifest_sha256: prev.runtime_manifest_sha256 || n.runtime_manifest_sha256 || null,
      gpu_temp_c: prev.gpu_temp_c ?? n.gpu_temp_c ?? null,
      mem_used_gib: prev.mem_used_gib ?? n.mem_used_gib ?? null,
      status: nextRank > prevRank ? n.status : prev.status,
      last_seen_at: Number.isFinite(nextTs) && (!Number.isFinite(prevTs) || nextTs >= prevTs) ? n.last_seen_at : prev.last_seen_at,
    });
  }
  return [...map.values()].sort((a, b) => {
    const ra = rankV3WorkstationNode(a.node_id, a.role, a.status === "online");
    const rb = rankV3WorkstationNode(b.node_id, b.role, b.status === "online");
    if (ra !== rb) return ra - rb;
    return a.node_id.localeCompare(b.node_id);
  });
}

function normalizeV3EpisodeStage(raw: string): AutoCastEpisodeStage {
  if (raw === "live_verified" || raw === "live_outdated" || raw === "staged_pending_publish" || raw === "local_sealed_only" || raw === "planned") {
    return raw;
  }
  if (raw === "quarantined") return "local_sealed_only";
  return "local_sealed_only";
}

function buildV3TopicDomains(seriesList: AutoCastReconciledSeries[], defaultAcctId: string): AutoCastTopicDomainSummary[] {
  const map = new Map<string, AutoCastTopicDomainSummary>();
  for (const s of seriesList) {
    const domId = (s.topicDomainId || "general_content").trim();
    const domLabel = (s.topicDomainLabel || "综合科普专题").trim();
    const domLabelEn = s.topicDomainLabelEn || (domId === "general_content" ? "General Content" : domLabel);
    let row = map.get(domId);
    if (!row) {
      row = {
        domainId: domId,
        label: domLabel,
        labelEn: domLabelEn,
        accountIds: [],
        engines: [],
        mediaKinds: [],
        topicCount: 0,
        deliveredSeriesCount: 0,
        planningSeriesCount: 0,
        plannedEpisodes: 0,
        sealedEpisodes: 0,
        planningEpisodes: 0,
        graduatedSeriesCount: 0,
        liveVerifiedEpisodes: 0,
        stagedPendingEpisodes: 0,
        localOnlyEpisodes: 0,
        liveOutdatedEpisodes: 0,
        vaultGib: 0,
        views: 0,
        collects: 0,
        likes: 0,
        riseFans: 0,
        saveRatePct: 0,
        topSeriesName: null,
        topSeriesViews: 0,
      };
      map.set(domId, row);
    }
    const aid = s.accountId || defaultAcctId;
    if (!row.accountIds.includes(aid)) row.accountIds.push(aid);
    const eng = s.engineId || "opl-autocast";
    if (!row.engines.includes(eng)) row.engines.push(eng);
    const mk: AutoCastMediaKind = s.mediaKind || "video";
    if (!row.mediaKinds.includes(mk)) row.mediaKinds.push(mk);
    row.topicCount += 1;
    row.deliveredSeriesCount += 1;
    row.plannedEpisodes += s.plannedCount;
    row.sealedEpisodes += s.sealedCount;
    if (s.graduated) row.graduatedSeriesCount += 1;
    row.liveVerifiedEpisodes += s.liveVerifiedCount;
    row.liveOutdatedEpisodes += s.liveOutdatedCount;
    row.stagedPendingEpisodes += s.stagedPendingCount;
    row.localOnlyEpisodes += s.localOnlyCount;
    row.views += s.views;
    row.collects += s.collects;
    row.likes += s.likes;
    row.riseFans += s.riseFans;
    if (s.views > row.topSeriesViews) {
      row.topSeriesViews = s.views;
      row.topSeriesName = s.displayName;
    }
  }
  return [...map.values()].map((d) => ({
    ...d,
    saveRatePct: d.views > 0 ? Math.round((d.collects / d.views) * 10_000) / 100 : 0,
  }));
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
  const ov = v3.overview;
  const acctsMeta = ov?.accounts_meta || {};
  const acctEntries = Object.values(v3.accounts || {});
  const defaultAcctId = acctEntries[0]?.account_id || "default";

  const totalSeries = acctEntries.reduce((acc, a) => acc + Number(a.series_count || 0), 0) || (ov?.series?.length ?? 0);
  const totalPublishNew = acctEntries.reduce((acc, a) => acc + Number(a.action_breakdown?.publish_new || 0), 0);
  const totalSwap = acctEntries.reduce(
    (acc, a) =>
      acc +
      Number(a.action_breakdown?.swap_video || 0) +
      Number(a.action_breakdown?.swap_cover || 0) +
      Number(a.action_breakdown?.swap_copy || 0) +
      Number(a.action_breakdown?.swap_carousel || 0),
    0,
  );
  const liveTotalEpisodes = acctEntries.reduce(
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
  const sealedEpisodes = Math.max(0, cc.total_active - cc.vault_pending_count - Number(cc.quarantined_count || 0));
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
      online: onlineComputeCount > 0,
      activeNodes: onlineComputeCount,
      totalNodes: Math.max(computeNodes.length, 1),
      busyRenderSlots,
      totalRenderSlots,
      busyVoiceSlots,
      totalVoiceSlots,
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
      online: Boolean(v3.activity?.publisher_online),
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
      plannedEpisodes: cc.total_active,
      sealedEpisodes,
      liveTotalEpisodes,
      prototypeNotesCount: 0,
      liveAlignedEpisodes: cc.aligned_count,
      liveOutdatedEpisodes: totalSwap,
      stagedPendingPublishEpisodes: totalPublishNew,
      localOnlyEpisodes: cc.vault_pending_count,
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
  const cc = snap.conservation_check;
  const qd = snap.queue_depth || { vault_pending: 0, live_pending: 0, active_leases: 0, quarantined: 0 };
  const tp = snap.throughput || { window_min: 60, committed_stages: 0, published_acks: 0, ep_per_hour: 0, by_action: {} };
  const accts = Object.values(snap.accounts || {});
  const totalBuildAudio = accts.reduce((acc, a) => acc + Number(a.action_breakdown?.build_audio || 0), 0);
  const totalBuildSrt = accts.reduce((acc, a) => acc + Number(a.action_breakdown?.build_srt || 0), 0);
  const totalBuildVideo = accts.reduce((acc, a) => acc + Number(a.action_breakdown?.build_video || 0), 0);
  const totalBuildCover = accts.reduce((acc, a) => acc + Number(a.action_breakdown?.build_cover || 0), 0);
  const totalPublishNew = accts.reduce((acc, a) => acc + Number(a.action_breakdown?.publish_new || 0), 0);
  const totalSwapVideo = accts.reduce((acc, a) => acc + Number(a.action_breakdown?.swap_video || 0), 0);
  const totalSwapCover = accts.reduce((acc, a) => acc + Number(a.action_breakdown?.swap_cover || 0), 0);
  const totalSwapCopy = accts.reduce((acc, a) => acc + Number(a.action_breakdown?.swap_copy || 0), 0);
  const totalSwapCarousel = accts.reduce((acc, a) => acc + Number(a.action_breakdown?.swap_carousel || 0), 0);
  const totalRepublish = accts.reduce((acc, a) => acc + Number(a.action_breakdown?.republish_deleted || 0), 0);
  const totalSwap = totalSwapVideo + totalSwapCover + totalSwapCopy + totalSwapCarousel + totalRepublish;

  const mergedNodes = mergeCanonicalV3Nodes(snap.nodes || []);
  const onlineNodes = mergedNodes.filter((n) => n.status === "online");

  const v3Health = resolveV3Health(snap);
  const rawBnList = Array.isArray(snap.bottlenecks) ? snap.bottlenecks : [];
  const retryStages = new Set(
    rawBnList
      .filter((x) => String(x.code || "").trim().toLowerCase().startsWith("retry_"))
      .map((x) => normalizeV3StageIdFromActionOrStage(String(x.stage || ""))),
  );
  const recentEventsList = Array.isArray(snap.recent_events) ? snap.recent_events : [];
  const bnList = rawBnList.map((b) => {
    const kind = classifyV3Bottleneck(b);
    const codeLower = String(b.code || "").trim().toLowerCase();
    const stageNorm = normalizeV3StageIdFromActionOrStage(String(b.stage || ""));
    const rawActionKey = String(b.stage || "").trim();
    const actionTp = tp.by_action?.[rawActionKey];
    const recoverySuccessCount =
      Number(actionTp?.committed || 0) + Number(actionTp?.published_ack || 0);
    const stageRecentEvents = recentEventsList.filter((ev) => String(ev.action_kind || "").trim() === rawActionKey);
    const hasTrailingFailure = (() => {
      if (stageRecentEvents.length === 0) return false;
      let latestFailMs = -1;
      let latestOkMs = -1;
      for (const ev of stageRecentEvents) {
        const ts = Date.parse(String(ev.created_at || ""));
        const t = Number.isFinite(ts) ? ts : 0;
        if (ev.event_type === "failed" || ev.event_type === "quarantined") {
          if (t >= latestFailMs) latestFailMs = t;
        } else if (ev.event_type === "committed" || ev.event_type === "published_ack") {
          if (t >= latestOkMs) latestOkMs = t;
        }
      }
      return latestFailMs >= 0 && latestFailMs >= latestOkMs;
    })();
    const hasRecentRecoveryEvidence = recentEventsList.length > 0 && !hasTrailingFailure;
    const recoveredFail =
      codeLower.startsWith("fail_") &&
      cc.quarantined_count === 0 &&
      !retryStages.has(stageNorm) &&
      v3Health.state === "operational" &&
      recoverySuccessCount >= 3 &&
      hasRecentRecoveryEvidence;
    const rawTitleZh = String(b.title || b.code || "");
    const rawTitleEn = String(b.title_en || b.title || b.code || "");
    const rawDetailZh = String(b.detail || "");
    const rawDetailEn = String(b.detail_en || b.detail || "");
    const cleanTitleZh = replaceInternalActionTerms(rawTitleZh, "zh");
    const cleanTitleEn = replaceInternalActionTerms(rawTitleEn, "en");
    const baseDetailZh = replaceInternalActionTerms(rawDetailZh, "zh");
    const baseDetailEn = replaceInternalActionTerms(rawDetailEn, "en");
    const recoveryNoteZh = `近窗口已连续恢复成功 ${recoverySuccessCount} 次`;
    const recoveryNoteEn = `Recovered with ${recoverySuccessCount} recent completions`;
    const cleanDetailZh = recoveredFail
      ? [baseDetailZh, recoveryNoteZh].filter(Boolean).join(" · ")
      : baseDetailZh;
    const cleanDetailEn = recoveredFail
      ? [baseDetailEn, recoveryNoteEn].filter(Boolean).join(" · ")
      : baseDetailEn;
    return {
      ...b,
      kind,
      recoveredFail,
      stageNorm,
      level: (
        recoveredFail
          ? "info"
          : kind === "performance"
            ? "info"
            : b.level === "critical"
              ? "critical"
              : "warn"
      ) as "critical" | "warn" | "info",
      title: cleanTitleZh,
      title_en: cleanTitleEn,
      detail: cleanDetailZh,
      detail_en: cleanDetailEn,
    };
  });

  const bnByStage = new Map<string, typeof bnList>();
  for (const b of bnList) {
    if (!b.stageNorm) continue;
    const arr = bnByStage.get(b.stageNorm) ?? [];
    arr.push(b);
    bnByStage.set(b.stageNorm, arr);
  }

  const suppressAutoHealingQuarantineAlert =
    Boolean(snap.quarantine_repair?.enabled) &&
    Number(snap.quarantine_repair?.quarantined_active ?? snap.conservation_check?.quarantined_count ?? 0) > 0 &&
    Number(snap.quarantine_repair?.exhausted_count ?? 0) === 0;
  const mappedAlerts: AutoCastLiveFloorAlert[] = [
    ...(Array.isArray(snap.alerts) ? snap.alerts : [])
      .filter((a) => !(suppressAutoHealingQuarantineAlert && a.code === "quarantined_episodes"))
      .map((a) => ({
      id: String(a.code || "v3_alert"),
      level: (a.level === "critical" ? "critical" : a.level === "warn" ? "warn" : "ok") as AutoCastLiveFloorAlert["level"],
      title: replaceInternalActionTerms(String(a.title || a.code || "Status"), "zh"),
      ...(a.title_en ? { titleEn: replaceInternalActionTerms(a.title_en, "en") } : {}),
      detail: replaceInternalActionTerms(String(a.detail || ""), "zh"),
      ...(a.detail_en ? { detailEn: replaceInternalActionTerms(a.detail_en, "en") } : {}),
      ...(a.problem_type ? { problemType: String(a.problem_type) } : {}),
      ...(a.failure_domain ? { failureDomain: String(a.failure_domain) } : {}),
      ...(a.auto_repair_tier ? { autoRepairTier: String(a.auto_repair_tier) } : {}),
      ...(Array.isArray(a.chips) ? { chips: a.chips.map((c) => String(c)) } : {}),
      ...(Array.isArray(a.chips_en) ? { chipsEn: a.chips_en.map((c) => String(c)) } : {}),
      ...(a.action_hint ? { actionHint: String(a.action_hint) } : {}),
      ...(a.action_hint_en ? { actionHintEn: String(a.action_hint_en) } : {}),
      ...(a.raw_diagnostic ? { rawDiagnostic: String(a.raw_diagnostic) } : {}),
      timestamp: snap.generated_at || nowIso,
    })),
    ...bnList
      .filter((b) => b.kind !== "performance" || b.recoveredFail)
      .slice(0, 8)
      .map((b) => ({
        id: String(b.code || "v3_bn"),
        level: (b.recoveredFail ? "perf" : b.level === "critical" ? "critical" : "warn") as AutoCastLiveFloorAlert["level"],
        title: b.title,
        titleEn: b.title_en,
        detail: b.detail,
        detailEn: b.detail_en,
        ...(b.problem_type ? { problemType: String(b.problem_type) } : {}),
        ...(b.failure_domain ? { failureDomain: String(b.failure_domain) } : {}),
        ...(b.auto_repair_tier ? { autoRepairTier: String(b.auto_repair_tier) } : {}),
        ...(Array.isArray(b.chips) ? { chips: b.chips.map((c) => String(c)) } : {}),
        ...(Array.isArray(b.chips_en) ? { chipsEn: b.chips_en.map((c) => String(c)) } : {}),
        ...(b.action_hint ? { actionHint: String(b.action_hint) } : {}),
        ...(b.action_hint_en ? { actionHintEn: String(b.action_hint_en) } : {}),
        ...(b.raw_diagnostic ? { rawDiagnostic: String(b.raw_diagnostic) } : {}),
        timestamp: snap.generated_at || nowIso,
      })),
  ].slice(0, 12);

  const PUBLISH_STAGE_ACTIONS = new Set([
    "publish_new",
    "swap_video",
    "swap_cover",
    "swap_copy",
    "swap_carousel",
    "republish_deleted",
  ]);
  const isParkedPublishBackoffLease = (lease: Record<string, unknown>): boolean => {
    if (!PUBLISH_STAGE_ACTIONS.has(String(lease.action_kind || ""))) return false;
    const hbMs = typeof lease.heartbeat_at === "string" ? Date.parse(lease.heartbeat_at) : NaN;
    const expMs = typeof lease.expires_at === "string" ? Date.parse(lease.expires_at) : NaN;
    return Number.isFinite(hbMs) && Number.isFinite(expMs) && expMs - hbMs > 1200_000;
  };
  const rawLeases = (snap.active_leases || []).filter(
    (lease) => !isParkedPublishBackoffLease(lease as unknown as Record<string, unknown>),
  );
  const assignedLeaseNodes: string[] = rawLeases.map((lease) =>
    normalizeV3LogicalNodeId(String(lease.worker_node || "worker")),
  );
  const explicitVoiceCountByNode = new Map<string, number>();
  const explicitRenderCountByNode = new Map<string, number>();
  rawLeases.forEach((lease, idx) => {
    const nodeId = assignedLeaseNodes[idx]!;
    const meta = mapV3ActionToStageMeta(String(lease.action_kind || ""));
    if (meta.stageId === "audio") {
      explicitVoiceCountByNode.set(nodeId, (explicitVoiceCountByNode.get(nodeId) || 0) + 1);
    } else if (meta.stageId === "srt" || meta.stageId === "video" || meta.stageId === "cover") {
      explicitRenderCountByNode.set(nodeId, (explicitRenderCountByNode.get(nodeId) || 0) + 1);
    }
  });
  const m5Merged = mergedNodes.find((n) => n.node_id === "WS-M5");
  const m5Slots = (m5Merged?.slots || {}) as Record<string, unknown>;
  const m5TtsCap = m5Merged?.status === "online" ? Math.max(0, Number(m5Slots.tts_busy || 0)) : 0;
  const m5RenderCap = m5Merged?.status === "online" ? Math.max(0, Number(m5Slots.render_busy || 0)) : 0;
  const gpuOverflowCandidates = onlineNodes
    .filter((n) => n.node_id !== "WS-M5" && n.node_id !== "PUB-03" && !String(n.role || "").toLowerCase().includes("publisher"))
    .sort((a, b) => {
      const aGpu = Number((a.slots as Record<string, unknown> | undefined)?.gpu_util_pct || 0);
      const bGpu = Number((b.slots as Record<string, unknown> | undefined)?.gpu_util_pct || 0);
      if (bGpu !== aGpu) return bGpu - aGpu;
      const rank = (id: string) => (id === "WS-4090" ? 0 : id === "WS-3090" ? 1 : 2);
      return rank(a.node_id) - rank(b.node_id);
    });
  const voiceDeficitByNode = new Map<string, number>();
  const renderDeficitByNode = new Map<string, number>();
  for (const cand of gpuOverflowCandidates) {
    const sl = (cand.slots || {}) as Record<string, unknown>;
    const vDef = Math.max(0, Number(sl.tts_busy || 0) - (explicitVoiceCountByNode.get(cand.node_id) || 0));
    const rDef = Math.max(0, Number(sl.render_busy || 0) - (explicitRenderCountByNode.get(cand.node_id) || 0));
    if (vDef > 0) voiceDeficitByNode.set(cand.node_id, vDef);
    if (rDef > 0) renderDeficitByNode.set(cand.node_id, rDef);
  }
  let m5VoiceKept = 0;
  let m5RenderKept = 0;
  rawLeases.forEach((lease, idx) => {
    const rawWn = String(lease.worker_node || "").trim();
    if (assignedLeaseNodes[idx] !== "WS-M5") return;
    if (!/-voice-slot-|-render-slot-/i.test(rawWn)) return;
    const meta = mapV3ActionToStageMeta(String(lease.action_kind || ""));
    if (meta.stageId === "audio") {
      if (m5VoiceKept < m5TtsCap) {
        m5VoiceKept += 1;
        return;
      }
      const targetCand = gpuOverflowCandidates.find((c) => (voiceDeficitByNode.get(c.node_id) || 0) > 0);
      if (targetCand) {
        assignedLeaseNodes[idx] = targetCand.node_id;
        voiceDeficitByNode.set(targetCand.node_id, (voiceDeficitByNode.get(targetCand.node_id) || 1) - 1);
      } else {
        m5VoiceKept += 1;
      }
    } else if (meta.stageId === "srt" || meta.stageId === "video" || meta.stageId === "cover") {
      if (m5RenderKept < m5RenderCap) {
        m5RenderKept += 1;
        return;
      }
      const targetCand = gpuOverflowCandidates.find((c) => (renderDeficitByNode.get(c.node_id) || 0) > 0);
      if (targetCand) {
        assignedLeaseNodes[idx] = targetCand.node_id;
        renderDeficitByNode.set(targetCand.node_id, (renderDeficitByNode.get(targetCand.node_id) || 1) - 1);
      } else {
        m5RenderKept += 1;
      }
    }
  });

  const leasesByNode = new Map<string, Array<Record<string, unknown>>>();
  const leasesByStage = new Map<string, number>();
  rawLeases.forEach((lease, idx) => {
    const wnKey = assignedLeaseNodes[idx]!;
    const arr = leasesByNode.get(wnKey) ?? [];
    arr.push(lease);
    leasesByNode.set(wnKey, arr);
    const meta = mapV3ActionToStageMeta(String(lease.action_kind || ""));
    leasesByStage.set(meta.stageId, (leasesByStage.get(meta.stageId) || 0) + 1);
  });

  let sumOnlineTtsBusy = 0;
  let sumOnlineRenderBusy = 0;
  let sumPubActiveTasks = 0;
  const pubHeartbeatFallbackEpisodes: AutoCastLiveFloorEpisode[] = [];

  const liveNodes: AutoCastLiveFloorNode[] = mergedNodes.map((n) => {
    const sl = (n.slots || {}) as Record<string, unknown>;
    const roleLower = String(n.role || "").toLowerCase();
    const isPub = roleLower.includes("publisher");
    const hasRenderCap = roleLower.includes("render") || Boolean(sl.render_ok) || Number(sl.render_total || 0) > 0;
    const renderBusy = Number(sl.render_busy || 0);
    const renderTotal = Number(sl.render_total || (isPub ? 2 : 1));
    const ttsBusy = sl.tts_busy !== undefined ? Number(sl.tts_busy || 0) : null;
    const ttsTotal = sl.tts_total !== undefined ? Number(sl.tts_total || 0) : null;
    const pubActive = Array.isArray(sl.active_tasks) ? (sl.active_tasks as Array<Record<string, unknown>>) : [];
    const nodeLeases = leasesByNode.get(n.node_id.toUpperCase()) || [];
    const isOnline = n.status === "online";

    if (isOnline) {
      if (ttsBusy && ttsBusy > 0) sumOnlineTtsBusy += ttsBusy;
      if (hasRenderCap && renderBusy > 0) sumOnlineRenderBusy += renderBusy;
      if (isPub && pubActive.length > 0) sumPubActiveTasks += pubActive.length;
    }

    const accountsRuntimeRaw =
      sl.accounts_runtime && typeof sl.accounts_runtime === "object"
        ? (sl.accounts_runtime as Record<string, Record<string, unknown>>)
        : null;
    const accountsRuntime: AutoCastLiveFloorNodeAccountRuntime[] = accountsRuntimeRaw
      ? Object.entries(accountsRuntimeRaw).map(([aid, st]) => {
          const acctLbl = resolveV3AccountLabels(aid, snap);
          const parsed = parseDispatchRuntimeState(String(st.dispatch_state || "idle"), snap);
          const rawCur = typeof st.current_item === "string" && st.current_item.trim() ? st.current_item.trim() : null;
          return {
            accountId: aid,
            displayName: acctLbl.displayName,
            displayNameEn: acctLbl.displayNameEn,
            stateKind: parsed.stateKind,
            stateLabel: parsed.stateLabel,
            stateLabelEn: parsed.stateLabelEn,
            currentItem: rawCur || parsed.currentItem,
            sessionVerified: Number(st.live_edits_verified_in_session || 0),
            loggedIn: Boolean(st.logged_in_verified),
          };
        })
      : [];

    const nodeLeaseAccountIds = new Set(
      nodeLeases
        .map((l) => String(l.account_id || String(l.episode_key || "").split(":")[0] || ""))
        .filter(Boolean),
    );
    const effectivePubActive = isPub
      ? pubActive.filter((t) => {
          const aid = String(t.account_id || "");
          return !aid || !nodeLeaseAccountIds.has(aid);
        })
      : pubActive;

    const slotItems: AutoCastLiveFloorSlotItem[] = [
      ...effectivePubActive.map((t, idx) => {
        const aid = String(t.account_id || "");
        const acctLbl = aid ? resolveV3AccountLabels(aid, snap) : { id: "", displayName: "", displayNameEn: "" };
        const rawDispatch = String(t.dispatch_state || t.action_label || "");
        const parsed = parseDispatchRuntimeState(rawDispatch, snap);
        const seriesName = typeof t.series_id === "string" && t.series_id.trim() ? resolveV3SeriesTitle(t.series_id, snap) : "";
        const epTitleRaw = typeof t.episode_title === "string" ? t.episode_title.trim() : "";
        const cleanEpOnly =
          epTitleRaw && !epTitleRaw.includes("editing_live") && !epTitleRaw.includes("publishing_")
            ? parseEpisodeSlugLabel(epTitleRaw) || epTitleRaw
            : parsed.currentItem || "活跃任务";
        const cleanEpOnlyEn =
          epTitleRaw && !epTitleRaw.includes("editing_live") && !epTitleRaw.includes("publishing_")
            ? cleanEpOnly
            : parsed.currentItem || "Active item";
        const cleanTitle = [seriesName, cleanEpOnly].filter(Boolean).join(" / ") || cleanEpOnly;
        const cleanTitleEn = [seriesName, cleanEpOnlyEn].filter(Boolean).join(" / ") || cleanEpOnlyEn;
        const rawAction = String(t.action_kind || t.action_label || "");
        const mappedAct = V3_ACTION_LABELS[rawAction];
        const actZh = mappedAct?.zh || parsed.actionLabel;
        const actEn = mappedAct?.en || parsed.actionLabelEn;
        const isBusy = Boolean(t.busy ?? true);
        if (isPub && n.node_id === "PUB-03" && isBusy) {
          const slashIdx = cleanEpOnly.indexOf(" / ");
          const fallbackSeriesZh =
            seriesName || (slashIdx > 0 ? cleanEpOnly.slice(0, slashIdx).trim() : actZh || acctLbl.displayName || "线上同步");
          const fallbackSeriesEn =
            seriesName || (slashIdx > 0 ? cleanEpOnly.slice(0, slashIdx).trim() : actEn || acctLbl.displayNameEn || "Live Sync");
          const fallbackEpZh = !seriesName && slashIdx > 0 ? cleanEpOnly.slice(slashIdx + 3).trim() : cleanEpOnly;
          const fallbackEpEn = !seriesName && slashIdx > 0 ? cleanEpOnlyEn.slice(slashIdx + 3).trim() : cleanEpOnlyEn;
          pubHeartbeatFallbackEpisodes.push({
            key: `pub:${n.node_id}:${aid || "default"}:${idx}`,
            accountId: aid || "default",
            accountLabel: acctLbl.displayName || aid || "default",
            accountLabelEn: acctLbl.displayNameEn || acctLbl.displayName || aid || "default",
            seriesTitle: fallbackSeriesZh,
            seriesTitleEn: fallbackSeriesEn,
            episodeTitle: fallbackEpZh,
            episodeTitleEn: fallbackEpEn,
            category: (actEn === "Premiere" || rawAction === "publish_new" ? "new_publish" : "in_place_update") as AutoCastLiveFloorCategory,
            nodeId: n.node_id,
            stageIndex: 8,
            stageId: "publish",
            stepLabel: actZh,
            stepLabelEn: actEn || actZh,
            status: "running" as const,
            startedAt: typeof t.started_at === "string" ? t.started_at : null,
            detail: `${actZh} · ${n.node_id}`,
            detailEn: `${actEn || actZh} · ${n.node_id}`,
          });
        }
        return {
          slotLabel: `发布槽 ${idx + 1}`,
          slotLabelEn: `Pub ${idx + 1}`,
          busy: isBusy,
          accountLabel: acctLbl.displayName || null,
          accountLabelEn: acctLbl.displayNameEn || null,
          episodeTitle: cleanTitle,
          episodeTitleEn: cleanTitleEn,
          actionLabel: actZh,
          actionLabelEn: actEn,
          startedAt: typeof t.started_at === "string" ? t.started_at : null,
        };
      }),
      ...nodeLeases.map((l, idx) => {
        const meta = mapV3ActionToStageMeta(String(l.action_kind || ""), {
          liveState: typeof l.live_state === "string" ? l.live_state : null,
          noteId: l.note_id === null ? null : typeof l.note_id === "string" ? l.note_id : undefined,
        });
        const epKey = String(l.episode_key || "");
        const parts = epKey.split(":");
        const aid = String(l.account_id || parts[0] || "");
        const acctLbl = aid ? resolveV3AccountLabels(aid, snap) : { id: "", displayName: "", displayNameEn: "" };
        const serDisp = String(l.series_display_name || (parts[1] ? resolveV3SeriesTitle(parts[1], snap) : ""));
        const epDisp = String(l.title || (parts[2] ? parseEpisodeSlugLabel(parts[2]) : epKey));
        const combinedTitle = serDisp && !epDisp.includes(serDisp) ? `${serDisp} / ${epDisp}` : epDisp;
        const pubSlotIdx = effectivePubActive.length + idx + 1;
        return {
          slotLabel: meta.stageId === "audio" ? `配音 ${idx + 1}` : isPub ? `发布槽 ${pubSlotIdx}` : `工位 ${idx + 1}`,
          slotLabelEn: meta.stageId === "audio" ? `Voice ${idx + 1}` : isPub ? `Pub ${pubSlotIdx}` : `Slot ${idx + 1}`,
          busy: true,
          accountLabel: acctLbl.displayName || null,
          accountLabelEn: acctLbl.displayNameEn || null,
          episodeTitle: combinedTitle,
          episodeTitleEn: combinedTitle,
          actionLabel: meta.label,
          actionLabelEn: meta.labelEn,
          startedAt: typeof l.claimed_at === "string" ? l.claimed_at : null,
        };
      }),
    ];

    const isVoiceItem = (si: AutoCastLiveFloorSlotItem): boolean =>
      si.slotLabel.startsWith("配音") || (si.slotLabelEn || "").toLowerCase().startsWith("voice");
    const matchedVoiceSlots = slotItems.filter(isVoiceItem).length;
    const matchedRenderSlots = isPub ? 0 : slotItems.filter((si) => si.busy && !isVoiceItem(si)).length;
    const gpuPctVal = typeof sl.gpu_util_pct === "number" ? sl.gpu_util_pct : null;
    const vramUsedVal = typeof sl.vram_used_mib === "number" ? sl.vram_used_mib : null;
    const vramTotalVal = typeof sl.vram_total_mib === "number" ? sl.vram_total_mib : null;
    const gpuHintZh = [
      gpuPctVal !== null ? `GPU ${gpuPctVal.toFixed(0)}%` : "",
      vramUsedVal !== null && vramTotalVal && vramTotalVal > 0
        ? `显存 ${(vramUsedVal / 1024).toFixed(1)}/${(vramTotalVal / 1024).toFixed(0)}G`
        : "",
    ].filter(Boolean).join(" · ");
    const gpuHintEn = [
      gpuPctVal !== null ? `GPU ${gpuPctVal.toFixed(0)}%` : "",
      vramUsedVal !== null && vramTotalVal && vramTotalVal > 0
        ? `VRAM ${(vramUsedVal / 1024).toFixed(1)}/${(vramTotalVal / 1024).toFixed(0)}G`
        : "",
    ].filter(Boolean).join(" · ");
    const gpuImpliesVoiceBusy =
      isOnline &&
      !isPub &&
      matchedVoiceSlots === 0 &&
      matchedRenderSlots === 0 &&
      renderBusy === 0 &&
      gpuPctVal !== null &&
      gpuPctVal >= 25 &&
      vramUsedVal !== null &&
      vramUsedVal >= 4096;
    if (isOnline && !isPub) {
      const targetVoiceSlots = Math.max(ttsBusy ?? 0, gpuImpliesVoiceBusy ? 1 : 0);
      for (let i = matchedVoiceSlots; i < targetVoiceSlots; i += 1) {
        slotItems.push({
          slotLabel: `配音 ${i + 1}`,
          slotLabelEn: `Voice ${i + 1}`,
          busy: true,
          accountLabel: null,
          accountLabelEn: null,
          episodeTitle: gpuHintZh ? `AI 配音合成中（${gpuHintZh}）` : "AI 配音合成中",
          episodeTitleEn: gpuHintEn ? `AI Voiceover active (${gpuHintEn})` : "AI Voiceover active",
          actionLabel: "GPU 配音分片运行中",
          actionLabelEn: "GPU voice shard busy",
          startedAt: null,
        });
      }
      if (hasRenderCap) {
        for (let i = matchedRenderSlots; i < renderBusy; i += 1) {
          slotItems.push({
            slotLabel: `渲染 ${i + 1}`,
            slotLabelEn: `Render ${i + 1}`,
            busy: true,
            accountLabel: null,
            accountLabelEn: null,
            episodeTitle: gpuHintZh ? `24fps 画面渲染中（${gpuHintZh}）` : "24fps 画面渲染中",
            episodeTitleEn: gpuHintEn ? `24fps rendering active (${gpuHintEn})` : "24fps rendering active",
            actionLabel: "渲染工位运行中",
            actionLabelEn: "Render slot busy",
            startedAt: null,
          });
        }
      }
    }
    const effectiveVoiceBusy =
      ttsTotal && ttsTotal > 0
        ? Math.min(ttsTotal, Math.max(ttsBusy ?? 0, gpuImpliesVoiceBusy ? 1 : 0))
        : undefined;

    const roleHum = humanizeNodeRole(n.role);
    const summaryParts: string[] = [];
    const summaryPartsEn: string[] = [];
    if (sl.render_encoder) {
      const enc = humanizeEncoder(String(sl.render_encoder));
      summaryParts.push(enc.zh);
      summaryPartsEn.push(enc.en);
    }
    if (typeof sl.render_jobs_completed === "number") {
      summaryParts.push(`累计渲染 ${sl.render_jobs_completed} 集`);
      summaryPartsEn.push(`${sl.render_jobs_completed} rendered`);
    }
    if (typeof sl.outbox_pending === "number" && sl.outbox_pending > 0) {
      summaryParts.push(`待回传回执 ${sl.outbox_pending} 笔`);
      summaryPartsEn.push(`${sl.outbox_pending} receipt(s) queued`);
    }
    if (typeof sl.host_disk_free_gib === "number") {
      summaryParts.push(`磁盘余 ${sl.host_disk_free_gib.toFixed(0)}G`);
      summaryPartsEn.push(`Disk ${sl.host_disk_free_gib.toFixed(0)}G free`);
    } else if (typeof sl.disk_free_gib === "number") {
      summaryParts.push(`磁盘余 ${sl.disk_free_gib.toFixed(0)}G`);
      summaryPartsEn.push(`Disk ${sl.disk_free_gib.toFixed(0)}G free`);
    }
    if (summaryParts.length === 0) {
      summaryParts.push(roleHum.zh);
      summaryPartsEn.push(roleHum.en);
    }

    const statusChipZh = isOnline ? "在线" : n.status === "sleeping" ? "休眠待命" : "离线";
    const statusChipEn = isOnline ? "ONLINE" : n.status === "sleeping" ? "SLEEPING" : "OFFLINE";

    const subEngines = normalizeNodeSubEnginesMap(sl.sub_engines);
    const stagePlugins = normalizeNodeSubEnginesMap(sl.stage_plugins);
    const subprocessMode = typeof sl.subprocess_mode === "boolean" ? sl.subprocess_mode : null;
    const hotReloadProtocol =
      typeof sl.hot_reload_protocol === "string" && sl.hot_reload_protocol.trim()
        ? sl.hot_reload_protocol.trim()
        : null;
    const runtimeManifestSha =
      typeof n.runtime_manifest_sha256 === "string" && n.runtime_manifest_sha256.trim()
        ? n.runtime_manifest_sha256.trim()
        : null;
    const renderManifestSha =
      typeof sl.render_manifest_sha256 === "string" && sl.render_manifest_sha256.trim()
        ? sl.render_manifest_sha256.trim()
        : null;
    const paperTheatreSha =
      typeof sl.paper_theatre_sha256 === "string" && sl.paper_theatre_sha256.trim()
        ? sl.paper_theatre_sha256.trim()
        : null;
    const fenceEval = !isPub && (subEngines || stagePlugins) ? evaluateNodeSubEngineFence(subEngines || {}, snap, stagePlugins) : null;

    return {
      nodeId: n.node_id,
      title: CANONICAL_FRIENDLY_V3_NODE_IDS.has(n.node_id) ? "" : n.node_id,
      titleEn: CANONICAL_FRIENDLY_V3_NODE_IDS.has(n.node_id) ? "" : n.node_id,
      role: roleHum.zh,
      roleEn: roleHum.en,
      chipLabel: statusChipEn,
      online: isOnline,
      state: isOnline ? "operational" : n.status === "sleeping" ? "unknown" : "degraded",
      busySlots: isPub ? Math.max(pubActive.length, slotItems.filter((si) => si.busy).length) : renderBusy,
      totalSlots: isPub ? Math.max(Number(sl.publish_profiles || 3), 1) : Math.max(renderTotal, 1),
      ...(effectiveVoiceBusy !== undefined && ttsTotal && ttsTotal > 0 ? { voiceBusy: effectiveVoiceBusy, voiceTotal: ttsTotal } : {}),
      ...(typeof sl.cpu_load1 === "number" ? { cpuLoad1: sl.cpu_load1 } : {}),
      ...(typeof n.mem_used_gib === "number" ? { memUsedGib: n.mem_used_gib } : typeof sl.mem_used_gib === "number" ? { memUsedGib: sl.mem_used_gib } : {}),
      ...(typeof sl.mem_total_gib === "number" ? { memTotalGib: sl.mem_total_gib } : {}),
      ...(typeof sl.gpu_name === "string" ? { gpuName: sl.gpu_name } : {}),
      ...(typeof sl.gpu_util_pct === "number" ? { gpuUtilPct: sl.gpu_util_pct } : {}),
      ...(typeof sl.vram_used_mib === "number" ? { vramUsedMib: sl.vram_used_mib } : {}),
      ...(typeof sl.vram_total_mib === "number" ? { vramTotalMib: sl.vram_total_mib } : {}),
      ...(typeof n.gpu_temp_c === "number" ? { tempC: n.gpu_temp_c } : typeof sl.gpu_temp_c === "number" ? { tempC: sl.gpu_temp_c } : {}),
      activeTaskSummary: summaryParts.join(" · ") || statusChipZh,
      activeTaskSummaryEn: summaryPartsEn.join(" · "),
      slotLabels: slotItems.map((si) => si.slotLabel),
      slotItems,
      ...(accountsRuntime.length > 0 ? { accountsRuntime } : {}),
      ...(subEngines ? { subEngines } : {}),
      ...(stagePlugins ? { stagePlugins } : {}),
      ...(subprocessMode !== null ? { subprocessMode } : {}),
      ...(hotReloadProtocol ? { hotReloadProtocol } : {}),
      ...(runtimeManifestSha ? { runtimeManifestSha } : {}),
      ...(renderManifestSha ? { renderManifestSha } : {}),
      ...(paperTheatreSha ? { paperTheatreSha } : {}),
      ...(fenceEval ? { versionFenceState: fenceEval.state, laggingSubEngines: fenceEval.lagging } : {}),
    };
  });

  const fenceLagAlert = buildOnlineFenceLaggingAlert(liveNodes, snap.generated_at || nowIso);
  if (fenceLagAlert && !mappedAlerts.some((a) => a.id.startsWith("v3_version_fence_lagging"))) {
    const firstNonCritIdx = mappedAlerts.findIndex((a) => a.level !== "critical");
    if (firstNonCritIdx < 0) {
      mappedAlerts.push(fenceLagAlert);
    } else {
      mappedAlerts.splice(firstNonCritIdx, 0, fenceLagAlert);
    }
    if (mappedAlerts.length > 12) mappedAlerts.length = 12;
  }

  const nonPubLiveNodes = liveNodes.filter((n) => n.nodeId !== "PUB-03");
  const onlineNonPubLiveNodes = nonPubLiveNodes.filter((n) => n.online);
  const capLiveNodes = onlineNonPubLiveNodes.length > 0 ? onlineNonPubLiveNodes : nonPubLiveNodes;
  const totalTtsCap = Math.max(
    1,
    capLiveNodes.reduce((acc, n) => acc + (n.voiceTotal || 0), 0) || 4,
  );
  const totalRenderCap = Math.max(
    1,
    capLiveNodes.reduce((acc, n) => acc + n.totalSlots, 0) || 7,
  );
  const totalPubCap = Math.max(
    1,
    liveNodes.find((n) => n.nodeId === "PUB-03")?.totalSlots || 3,
  );

  const runningEpisodes: AutoCastLiveFloorEpisode[] = [
    ...rawLeases.map((l, idx) => {
      const epKey = String(l.episode_key || "");
      const parts = epKey.split(":");
      const aid = String(l.account_id || parts[0] || "default");
      const acctLbl = resolveV3AccountLabels(aid, snap);
      const serTitle = String(l.series_display_name || (parts[1] ? resolveV3SeriesTitle(parts[1], snap) : epKey));
      const epTitle = String(l.title || (parts[2] ? parseEpisodeSlugLabel(parts[2]) : epKey));
      const meta = mapV3ActionToStageMeta(String(l.action_kind || ""), {
        liveState: typeof l.live_state === "string" ? l.live_state : null,
        noteId: l.note_id === null ? null : typeof l.note_id === "string" ? l.note_id : undefined,
      });
      const logicalNode = assignedLeaseNodes[idx] || normalizeV3LogicalNodeId(String(l.worker_node || "WS-M5"));
      return {
        key: `lease:${String(l.lease_id || epKey)}`,
        accountId: aid,
        accountLabel: acctLbl.displayName,
        accountLabelEn: acctLbl.displayNameEn,
        seriesTitle: serTitle,
        seriesTitleEn: serTitle,
        episodeTitle: epTitle,
        episodeTitleEn: epTitle,
        category: meta.cat,
        nodeId: logicalNode,
        stageIndex: meta.stageIndex,
        stageId: meta.stageId,
        stepLabel: meta.label,
        stepLabelEn: meta.labelEn,
        status: "running" as const,
        startedAt: typeof l.claimed_at === "string" ? l.claimed_at : null,
        detail: `${meta.label} · ${logicalNode}`,
        detailEn: `${meta.labelEn} · ${logicalNode}`,
      };
    }),
    ...pubHeartbeatFallbackEpisodes,
  ];

  type V3RecentEv = NonNullable<AutoCastV3DashboardSnapshot["recent_events"]>[number];
  const hasExplicitSealed = Array.isArray(snap.recent_sealed) && snap.recent_sealed.length > 0;
  const rawFinishedCandidates = hasExplicitSealed
    ? snap.recent_sealed!
    : (snap.recent_events || [])
        .filter((ev) => ev.event_type !== "claimed" && ev.event_type !== "retried")
        .slice()
        .sort((a, b) => {
          const rank = (ev: V3RecentEv): number => {
            if (ev.event_type === "committed" && (ev.action_kind === "build_video" || ev.action_kind === "build_cover")) {
              return 0;
            }
            if (ev.event_type !== "failed" && ev.event_type !== "quarantined") return 1;
            return 2;
          };
          const dr = rank(a) - rank(b);
          if (dr !== 0) return dr;
          return String(b.created_at || "").localeCompare(String(a.created_at || ""));
        });
  const seenFinishedKeys = new Set<string>();
  const dedupedFinishedEvents: V3RecentEv[] = [];
  for (const ev of rawFinishedCandidates) {
    const dk = String(ev.episode_key || ev.event_id || "");
    if (dk && seenFinishedKeys.has(dk)) continue;
    if (dk) seenFinishedKeys.add(dk);
    dedupedFinishedEvents.push(ev);
    if (dedupedFinishedEvents.length >= 24) break;
  }

  const alignedEpisodeKeys = new Set<string>();
  const alignedNoteIds = new Set<string>();
  for (const s of snap.overview?.series || []) {
    for (const ep of s.episodes || []) {
      if (ep.st === "live_verified") {
        alignedEpisodeKeys.add(`${s.account_id}:${s.series_id}:${ep.id}`);
        if (ep.nid) alignedNoteIds.add(String(ep.nid));
      }
    }
  }

  const recentFinished: AutoCastLiveFloorEpisode[] = dedupedFinishedEvents.map((ev) => {
    const meta = mapV3ActionToStageMeta(ev.action_kind, {
      liveState: ev.live_state,
      noteId: ev.note_id,
    });
    const isFailureEv = ev.event_type === "failed" || ev.event_type === "quarantined";
    const isCoverSealed =
      !isFailureEv &&
      (hasExplicitSealed || ev.cover_fresh === true || ev.action_kind === "build_cover" || ev.event_type === "published_ack");
    const isLiveAligned =
      !isFailureEv &&
      (ev.event_type === "published_ack" ||
        ev.next_action === "aligned" ||
        alignedEpisodeKeys.has(String(ev.episode_key || "")) ||
        (Boolean(ev.note_id) && ev.next_action == null && alignedNoteIds.has(String(ev.note_id))));
    const resolvedStageIndex = isLiveAligned ? 8 : isCoverSealed ? Math.max(meta.stageIndex, 7) : meta.stageIndex;
    const resolvedStageId = isLiveAligned
      ? "publish"
      : resolvedStageIndex === 7 && meta.stageIndex < 7
        ? "cover"
        : meta.stageId;
    const acctLbl = resolveV3AccountLabels(ev.account_id, snap);
    const durStr = typeof ev.duration_ms === "number" ? `${(ev.duration_ms / 1000).toFixed(1)}s` : "";
    const detailZh = [meta.label, durStr, ev.note_id ? `笔记 ${ev.note_id.slice(0, 8)}` : ""].filter(Boolean).join(" · ");
    const detailEn = [meta.labelEn, durStr, ev.note_id ? `Note ${ev.note_id.slice(0, 8)}` : ""].filter(Boolean).join(" · ");
    return {
      key: `ev:${ev.event_id}`,
      accountId: ev.account_id,
      accountLabel: acctLbl.displayName,
      accountLabelEn: acctLbl.displayNameEn,
      seriesTitle: ev.series_display_name || ev.series_id,
      seriesTitleEn: ev.series_display_name || ev.series_id,
      episodeTitle: ev.title || ev.episode_key,
      episodeTitleEn: ev.title || ev.episode_key,
      category: meta.cat,
      nodeId: normalizeV3LogicalNodeId(String(ev.worker_node || "WS-M5")),
      stageIndex: resolvedStageIndex,
      stageId: resolvedStageId,
      stepLabel: meta.label,
      stepLabelEn: meta.labelEn,
      status: isFailureEv ? "attention" : "sealed",
      startedAt: ev.created_at,
      qaScore50: typeof ev.qa_score === "number" ? ev.qa_score : null,
      noteId: ev.note_id || null,
      detail: detailZh,
      detailEn,
    };
  });

  const collectedAtMs = Date.parse(collectedAtIso);
  const nowRefMs = Number.isFinite(collectedAtMs) ? collectedAtMs : Date.parse(nowIso);
  const actionToStageId = (actionKind: string): string => {
    switch (actionKind) {
      case "build_audio":
        return "audio";
      case "build_srt":
        return "srt";
      case "build_video":
        return "video";
      case "build_cover":
        return "cover";
      default:
        return "publish";
    }
  };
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
  const pubNodeLive = liveNodes.find((n) => n.nodeId === "PUB-03");
  const publisherOnline = Boolean(snap.activity?.publisher_online ?? pubNodeLive?.online);

  const workerPools: AutoCastLiveFloorWorkerPool[] = accts.flatMap((a) => {
    const acctLbl = resolveV3AccountLabels(a.account_id, snap);
    const ab = a.action_breakdown || {};
    const out: AutoCastLiveFloorWorkerPool[] = [];
    const buildRem = Number(ab.build_audio || 0) + Number(ab.build_srt || 0) + Number(ab.build_video || 0) + Number(ab.build_cover || 0);
    const acctQuarantined = Math.max(0, Number(a.quarantined_count || 0));
    if (buildRem > 0 || acctQuarantined > 0 || (a.vault_ready_count ?? 0) > 0) {
      const remPartsZh = [
        Number(ab.build_audio || 0) > 0 ? `配音 ${ab.build_audio}` : "",
        Number(ab.build_srt || 0) > 0 ? `字幕 ${ab.build_srt}` : "",
        Number(ab.build_video || 0) > 0 ? `渲染 ${ab.build_video}` : "",
        Number(ab.build_cover || 0) > 0 ? `封面 ${ab.build_cover}` : "",
        acctQuarantined > 0 ? `隔离 ${acctQuarantined}` : "",
      ].filter(Boolean);
      const remPartsEn = [
        Number(ab.build_audio || 0) > 0 ? `Voice ${ab.build_audio}` : "",
        Number(ab.build_srt || 0) > 0 ? `Subtitles ${ab.build_srt}` : "",
        Number(ab.build_video || 0) > 0 ? `Render ${ab.build_video}` : "",
        Number(ab.build_cover || 0) > 0 ? `Cover ${ab.build_cover}` : "",
        acctQuarantined > 0 ? `Quarantined ${acctQuarantined}` : "",
      ].filter(Boolean);
      const unpubBuild = Number(a.unpublished_build_pending_count || 0);
      const isNewProdPool = buildRem > 0 && unpubBuild >= Math.ceil(buildRem / 2);
      const acctComputeLeases = runningEpisodes.filter(
        (e) =>
          e.accountId === a.account_id &&
          (e.stageId === "audio" || e.stageId === "srt" || e.stageId === "video" || e.stageId === "cover"),
      );
      const pendingActions = (["build_audio", "build_srt", "build_video", "build_cover"] as const).filter(
        (ak) => Number(ab[ak] || 0) > 0,
      );
      let blockingCooldown: (typeof activeCooldowns)[number] | undefined;
      for (const ak of pendingActions) {
        const hit = activeCooldownsByAction.get(ak);
        if (hit && (!blockingCooldown || Number(hit.consecutive_failures || 0) > Number(blockingCooldown.consecutive_failures || 0))) {
          blockingCooldown = hit;
        }
      }
      const fallbackStageId =
        Number(ab.build_audio || 0) > 0
          ? "audio"
          : Number(ab.build_srt || 0) > 0
            ? "srt"
            : Number(ab.build_cover || 0) > 0 || acctQuarantined > 0
              ? "cover"
              : "video";

      let poolState: AutoCastLiveFloorWorkerPool["state"];
      let poolNodeId = "";
      let poolMachineZh: string | undefined;
      let poolMachineEn: string | undefined;
      let poolWorkers = 0;
      let poolStageId = fallbackStageId;
      let poolCurrentItem: string | null = null;
      let poolHeartbeatAgeSec: number | null = null;
      let poolDetailZh = remPartsZh.length > 0 ? `待处理：${remPartsZh.join(" · ")}` : "全部母版已就绪入库";
      let poolDetailEn = remPartsEn.length > 0 ? `Pending: ${remPartsEn.join(" · ")}` : "All masters ready in vault";

      if (acctComputeLeases.length > 0) {
        const lead = acctComputeLeases[0]!;
        const distinctNodes = Array.from(new Set(acctComputeLeases.map((e) => e.nodeId).filter(Boolean)));
        poolState = "running";
        poolWorkers = acctComputeLeases.length;
        poolNodeId = distinctNodes[0] || "";
        if (distinctNodes.length > 1) {
          poolMachineZh = `${distinctNodes.length} 台协同工作站`;
          poolMachineEn = `${distinctNodes.length} active workstations`;
        }
        poolStageId = lead.stageId;
        poolCurrentItem = lead.episodeTitle;
        const ages = acctComputeLeases
          .map((e) => calcAgeSec(e.startedAt))
          .filter((v): v is number => v !== null);
        poolHeartbeatAgeSec = ages.length > 0 ? Math.min(...ages) : 0;
      } else if (buildRem > 0) {
        if (blockingCooldown) {
          poolState = "cooldown";
          poolWorkers = 0;
          poolNodeId = normalizeV3LogicalNodeId(String(blockingCooldown.worker_node || ""));
          poolMachineZh = "冷却重试中（待恢复）";
          poolMachineEn = "Cooldown retry";
          const fails = Number(blockingCooldown.consecutive_failures || 0);
          poolDetailZh = `${poolDetailZh} · 连续失败 ${fails} 次，冷却中`;
          poolDetailEn = `${poolDetailEn} · ${fails} consecutive failures, cooling down`;
          poolStageId = actionToStageId(String(blockingCooldown.action_kind || ""));
        } else {
          poolState = "queued";
          poolWorkers = 0;
          poolNodeId = "";
          poolMachineZh = "暂无工位认领";
          poolMachineEn = "No active slot";
        }
      } else if (acctQuarantined > 0) {
        poolState = "backoff";
        poolWorkers = 0;
        poolNodeId = "";
        poolMachineZh = "自动修复站接管";
        poolMachineEn = "Auto-Repair Station";
      } else {
        poolState = "completed";
        poolWorkers = 0;
        poolNodeId = "";
        poolMachineZh = "片库已就绪";
        poolMachineEn = "Vault ready";
      }

      out.push({
        poolId: `${a.account_id}-vault`,
        label: `${acctLbl.displayName} · ${isNewProdPool ? "新片排产" : "片库生产"}`,
        labelEn: `${acctLbl.displayNameEn} · ${isNewProdPool ? "New Production" : "Vault Production"}`,
        nodeId: poolNodeId,
        ...(poolMachineZh ? { machineLabel: poolMachineZh } : {}),
        ...(poolMachineEn ? { machineLabelEn: poolMachineEn } : {}),
        category: isNewProdPool ? "new_prod" : "remake",
        state: poolState,
        workers: poolWorkers,
        completedCount: Math.max(0, a.total_active - a.vault_pending_count - acctQuarantined),
        totalCount: a.total_active,
        restartCount: 0,
        ...(poolCurrentItem ? { currentItem: poolCurrentItem } : {}),
        currentStageId: poolStageId,
        heartbeatAgeSec: poolHeartbeatAgeSec,
        detail: poolDetailZh,
        detailEn: poolDetailEn,
      });
    }
    const swapRem = Number(ab.swap_video || 0) + Number(ab.swap_cover || 0) + Number(ab.swap_copy || 0) + Number(ab.swap_carousel || 0) + Number(ab.republish_deleted || 0);
    if (swapRem > 0) {
      const swapPartsZh = [
        Number(ab.swap_video || 0) > 0 ? `换视频 ${ab.swap_video}` : "",
        Number(ab.swap_cover || 0) > 0 ? `换封面 ${ab.swap_cover}` : "",
        Number(ab.swap_copy || 0) > 0 ? `换文案 ${ab.swap_copy}` : "",
        Number(ab.swap_carousel || 0) > 0 ? `换图文 ${ab.swap_carousel}` : "",
        Number(ab.republish_deleted || 0) > 0 ? `重发 ${ab.republish_deleted}` : "",
      ].filter(Boolean);
      const swapPartsEn = [
        Number(ab.swap_video || 0) > 0 ? `Video ${ab.swap_video}` : "",
        Number(ab.swap_cover || 0) > 0 ? `Cover ${ab.swap_cover}` : "",
        Number(ab.swap_copy || 0) > 0 ? `Copy ${ab.swap_copy}` : "",
        Number(ab.swap_carousel || 0) > 0 ? `Carousel ${ab.swap_carousel}` : "",
        Number(ab.republish_deleted || 0) > 0 ? `Republish ${ab.republish_deleted}` : "",
      ].filter(Boolean);
      const acctPubLeases = runningEpisodes.filter((e) => e.accountId === a.account_id && e.stageId === "publish");
      const acctPubRuntimeRunning = Boolean(
        pubNodeLive?.accountsRuntime?.some((ar) => ar.accountId === a.account_id && ar.stateKind === "running"),
      );
      const isPubActive = acctPubLeases.length > 0 || acctPubRuntimeRunning;
      const pubAges = acctPubLeases
        .map((e) => calcAgeSec(e.startedAt))
        .filter((v): v is number => v !== null);
      out.push({
        poolId: `${a.account_id}-swap`,
        label: `${acctLbl.displayName} · 线上换新`,
        labelEn: `${acctLbl.displayNameEn} · Live Swaps`,
        nodeId: "PUB-03",
        category: "in_place_update",
        state: isPubActive ? "running" : publisherOnline ? "standby" : "offline",
        workers: acctPubLeases.length > 0 ? acctPubLeases.length : acctPubRuntimeRunning ? 1 : 0,
        completedCount: a.aligned_count,
        totalCount: a.aligned_count + swapRem,
        restartCount: 0,
        currentStageId: "publish",
        heartbeatAgeSec: pubAges.length > 0 ? Math.min(...pubAges) : null,
        detail: swapPartsZh.join(" · "),
        detailEn: swapPartsEn.join(" · "),
      });
    }
    return out;
  });

  const inPlaceSchedule: AutoCastLiveFloorInPlaceWave[] = (snap.schedules?.in_place || []).map((w, idx) => {
    const acctLbl = resolveV3AccountLabels(w.account_id, snap);
    return {
      waveId: w.wave_id,
      order: idx + 1,
      accountLabel: w.account_label || acctLbl.displayName,
      accountLabelEn: w.account_label_en || acctLbl.displayNameEn,
      mediaLabel: String(w.wave_id || "").toLowerCase().includes("carousel") || String(w.wave_title || "").includes("图文") ? "图文" : "视频 / 封面",
      mediaLabelEn: String(w.wave_id || "").toLowerCase().includes("carousel") || String(w.wave_title || "").includes("图文") ? "Carousel" : "Video / Cover",
      waveTitle: w.wave_title,
      waveTitleEn: w.wave_title_en || w.wave_title,
      seriesSummary: `已对齐 ${w.completed} / 共 ${w.total} 集`,
      seriesSummaryEn: `${w.completed} / ${w.total} aligned`,
      total: w.total,
      completed: w.completed,
      readyOnVault: w.ready_on_vault,
      remaining: w.remaining,
      status: w.status === "running" ? "swapping_now" : w.status,
      statusLabel: w.status === "running" ? "推进中" : w.status === "done" ? "已对齐" : "待命",
      statusLabelEn: w.status === "running" ? "Running" : w.status === "done" ? "Aligned" : "Standby",
      machineLabel: "MacBook Pro Core i9 · 独立发布站",
      machineLabelEn: "MacBook Pro Core i9 · Publish Station",
      etaLabel: w.eta_label,
      etaLabelEn: w.eta_label_en || w.eta_label,
    };
  });

  const premiereSchedule: AutoCastLiveFloorPremiereDay[] = (snap.schedules?.premiere || []).map((p) => {
    const acctLbl = resolveV3AccountLabels(p.account_id, snap);
    return {
      dayKey: p.day_key,
      isoDate: p.iso_date,
      dayOffset: p.day_offset,
      dateLabel: p.iso_date,
      dateLabelEn: p.iso_date,
      accountId: p.account_id,
      accountLabel: p.account_label || acctLbl.displayName,
      accountLabelEn: p.account_label_en || acctLbl.displayNameEn,
      episodeCount: p.episode_count,
      cumulativeAfter: p.cumulative_after,
      accountTotalQueued: p.account_total_queued,
      seriesSummary: p.series_summary,
      seriesSummaryEn: p.series_summary,
      ...(Array.isArray(p.series_breakdown) && p.series_breakdown.length > 0
        ? { seriesBreakdown: p.series_breakdown, seriesBreakdownEn: p.series_breakdown }
        : {}),
      firstEpisodeTitle: p.first_episode_title,
      firstEpisodeTitleEn: p.first_episode_title,
      lastEpisodeTitle: p.last_episode_title,
      lastEpisodeTitleEn: p.last_episode_title,
    };
  });

  const audioActive = Math.max(leasesByStage.get("audio") || 0, sumOnlineTtsBusy);
  const srtActive = leasesByStage.get("srt") || 0;
  const coverActive = leasesByStage.get("cover") || 0;
  const videoActive = Math.max(leasesByStage.get("video") || 0, Math.max(0, sumOnlineRenderBusy - srtActive - coverActive));
  const pubActiveCount = Math.max(leasesByStage.get("publish") || 0, sumPubActiveTasks);

  const stageDiag = (stageId: string, activeCnt: number, capSlots: number, queuedCnt = 0): {
    bottleneck: boolean;
    bottleneckKind: "capacity" | "slow" | "error" | null;
    bottleneckLabel: string | null;
    bottleneckLabelEn: string | null;
  } => {
    const items = bnByStage.get(stageId) || [];
    if (items.some((x) => x.kind === "error" && !x.recoveredFail)) {
      return { bottleneck: true, bottleneckKind: "error", bottleneckLabel: "有报错", bottleneckLabelEn: "ERRORS" };
    }
    const cd = activeCooldownsByStage.get(stageId);
    if (queuedCnt > 0 && cd && Number(cd.consecutive_failures || 0) >= 3) {
      return { bottleneck: true, bottleneckKind: "error", bottleneckLabel: "冷却报错", bottleneckLabelEn: "COOLDOWN ERR" };
    }
    if (activeCnt > 0 && activeCnt >= capSlots) {
      return { bottleneck: true, bottleneckKind: "capacity", bottleneckLabel: "满载", bottleneckLabelEn: "FULL" };
    }
    if ((activeCnt > 0 || queuedCnt > 0) && items.some((x) => x.kind === "performance")) {
      return { bottleneck: true, bottleneckKind: "slow", bottleneckLabel: "耗时偏高", bottleneckLabelEn: "SLOW AVG" };
    }
    return { bottleneck: false, bottleneckKind: null, bottleneckLabel: null, bottleneckLabelEn: null };
  };

  const avgSecFor = (keys: string[]): number | null => {
    let best: number | null = null;
    for (const k of keys) {
      const ms = tp.by_action?.[k]?.avg_duration_ms;
      if (typeof ms === "number" && Number.isFinite(ms) && ms > 0) {
        const s = Math.round(ms / 100) / 10;
        if (best === null || s > best) best = s;
      }
    }
    return best;
  };

  const avgRtfFor = (keys: string[]): number | null => {
    let best: number | null = null;
    for (const k of keys) {
      const rtf = tp.by_action?.[k]?.avg_rtf;
      if (typeof rtf === "number" && Number.isFinite(rtf) && rtf > 0) {
        const r = Math.round(rtf * 100) / 100;
        if (best === null || r > best) best = r;
      }
    }
    return best;
  };

  const winMin = tp.window_min || 60;
  const audioDone = Number(tp.by_action?.build_audio?.committed || 0);
  const srtDone = Number(tp.by_action?.build_srt?.committed || 0);
  const videoDone = Number(tp.by_action?.build_video?.committed || 0);
  const coverDone = Number(tp.by_action?.build_cover?.committed || 0);
  const pubDone = Number(tp.published_acks || 0);

  const audioAvg = avgSecFor(["build_audio"]);
  const audioRtf = avgRtfFor(["build_audio"]);
  const srtAvg = avgSecFor(["build_srt"]);
  const videoAvg = avgSecFor(["build_video"]);
  const videoRtf = avgRtfFor(["build_video"]);
  const coverAvg = avgSecFor(["build_cover"]);
  const pubAvg = avgSecFor(["swap_video", "swap_cover", "swap_copy", "swap_carousel", "publish_new"]);

  const audioDiag = stageDiag("audio", audioActive, totalTtsCap, totalBuildAudio);
  const srtDiag = stageDiag("srt", srtActive, totalRenderCap, totalBuildSrt);
  const videoDiag = stageDiag("video", videoActive, totalRenderCap, totalBuildVideo);
  const coverDiag = stageDiag("cover", coverActive, totalRenderCap, totalBuildCover);
  const pubDiag = stageDiag("publish", pubActiveCount, totalPubCap, cc.live_pending_count);

  const pubBreakdown = [
    totalSwapVideo > 0 ? { key: "swap_video", label: "换视频", labelEn: "Video swap", count: totalSwapVideo } : null,
    totalSwapCover > 0 ? { key: "swap_cover", label: "换封面", labelEn: "Cover swap", count: totalSwapCover } : null,
    totalSwapCopy > 0 ? { key: "swap_copy", label: "换文案", labelEn: "Copy sync", count: totalSwapCopy } : null,
    totalSwapCarousel > 0 ? { key: "swap_carousel", label: "换图文", labelEn: "Carousel swap", count: totalSwapCarousel } : null,
    totalPublishNew > 0 ? { key: "publish_new", label: "待首发", labelEn: "Premiere", count: totalPublishNew } : null,
    totalRepublish > 0 ? { key: "republish_deleted", label: "重发", labelEn: "Republish", count: totalRepublish } : null,
  ].filter((x): x is { key: string; label: string; labelEn: string; count: number } => Boolean(x));

  const sampleNamesForStage = (stageId: string): string[] =>
    runningEpisodes
      .filter((e) => e.stageId === stageId)
      .map((e) => e.episodeTitle)
      .slice(0, 2);

  const audioSampleNames = sampleNamesForStage("audio");
  const srtSampleNames = sampleNamesForStage("srt");
  const videoSampleNames = sampleNamesForStage("video");
  const coverSampleNames = sampleNamesForStage("cover");
  const pubSampleNames = sampleNamesForStage("publish");

  const vaultSubZh = accts.map((a) => {
    const lbl = resolveV3AccountLabels(a.account_id, snap);
    const acctQuar = Math.max(0, Number(a.quarantined_count || 0));
    const ready = Math.max(0, a.total_active - a.vault_pending_count - acctQuar);
    if (acctQuar > 0) {
      return `${lbl.displayName}：${ready} / ${a.total_active}（隔离 ${acctQuar}）`;
    }
    return `${lbl.displayName}：${ready} / ${a.total_active}${a.vault_pending_count === 0 ? " ✓" : ""}`;
  });
  const vaultSubEn = accts.map((a) => {
    const lbl = resolveV3AccountLabels(a.account_id, snap);
    const acctQuar = Math.max(0, Number(a.quarantined_count || 0));
    const ready = Math.max(0, a.total_active - a.vault_pending_count - acctQuar);
    if (acctQuar > 0) {
      return `${lbl.displayNameEn}: ${ready} / ${a.total_active} (${acctQuar} quarantined)`;
    }
    return `${lbl.displayNameEn}: ${ready} / ${a.total_active}${a.vault_pending_count === 0 ? " ✓" : ""}`;
  });
  const quarantinedTotal = Math.max(0, Number(cc.quarantined_count || 0));
  const quarantineAutoHealing =
    quarantinedTotal > 0 &&
    Boolean(
      snap.quarantine_repair?.enabled &&
        (snap.quarantine_repair?.in_flight ||
          Number(snap.quarantine_repair?.queued_count || 0) > 0 ||
          Number(snap.quarantine_repair?.cooldown_retry_count || 0) > 0),
    );

  const totalSyncing = totalSwapVideo + totalSwapCover + totalSwapCopy + totalSwapCarousel + totalRepublish;
  const totalPremiere = totalPublishNew;
  const totalBlocked = Number(cc.quarantined_count || 0) + Number(cc.blocked_compliance_count || 0);
  const totalLivePublished = Number(cc.aligned_count || 0) + totalSyncing;
  const liveAlignPct =
    totalLivePublished > 0 ? ((Number(cc.aligned_count || 0) / totalLivePublished) * 100).toFixed(1) : "100.0";

  const alignSubZh = accts.map((a) => {
    const lbl = resolveV3AccountLabels(a.account_id, snap);
    if (a.aligned_count >= a.total_active) {
      return `${lbl.displayName}：${a.aligned_count} / ${a.total_active} ✓`;
    }
    const ab = a.action_breakdown || {};
    const acctSwap =
      Number(ab.swap_video || 0) + Number(ab.swap_cover || 0) + Number(ab.swap_copy || 0) + Number(ab.swap_carousel || 0) + Number(ab.republish_deleted || 0);
    const acctPrem = Number(ab.publish_new || 0);
    const acctBuild = Number(a.vault_pending_count || 0);
    const acctBlock = Number(a.quarantined_count || 0) + Number(a.blocked_compliance_count || 0);
    const isWarmup =
      (typeof a.warmup_daily_cap === "number" && a.warmup_daily_cap > 0) ||
      Number(snap.warmup_status?.[a.account_id]?.daily_cap || 0) > 0;
    const reasons: string[] = [];
    if (acctSwap > 0) reasons.push(`换 ${acctSwap}`);
    if (acctPrem > 0) reasons.push(isWarmup ? `养号排期 ${acctPrem}` : `排期首发 ${acctPrem}`);
    if (acctBuild > 0) reasons.push(`待产 ${acctBuild}`);
    if (acctBlock > 0) reasons.push(`异常 ${acctBlock}`);
    return `${lbl.displayName}：${a.aligned_count}/${a.total_active}${reasons.length > 0 ? ` · ${reasons.join(" / ")}` : ""}`;
  });
  const alignSubEn = accts.map((a) => {
    const lbl = resolveV3AccountLabels(a.account_id, snap);
    if (a.aligned_count >= a.total_active) {
      return `${lbl.displayNameEn}: ${a.aligned_count} / ${a.total_active} ✓`;
    }
    const ab = a.action_breakdown || {};
    const acctSwap =
      Number(ab.swap_video || 0) + Number(ab.swap_cover || 0) + Number(ab.swap_copy || 0) + Number(ab.swap_carousel || 0) + Number(ab.republish_deleted || 0);
    const acctPrem = Number(ab.publish_new || 0);
    const acctBuild = Number(a.vault_pending_count || 0);
    const acctBlock = Number(a.quarantined_count || 0) + Number(a.blocked_compliance_count || 0);
    const isWarmup =
      (typeof a.warmup_daily_cap === "number" && a.warmup_daily_cap > 0) ||
      Number(snap.warmup_status?.[a.account_id]?.daily_cap || 0) > 0;
    const reasons: string[] = [];
    if (acctSwap > 0) reasons.push(`${acctSwap} swap`);
    if (acctPrem > 0) reasons.push(isWarmup ? `${acctPrem} warmup` : `${acctPrem} queued`);
    if (acctBuild > 0) reasons.push(`${acctBuild} build`);
    if (acctBlock > 0) reasons.push(`${acctBlock} blocked`);
    return `${lbl.displayNameEn}: ${a.aligned_count}/${a.total_active}${reasons.length > 0 ? ` · ${reasons.join(" / ")}` : ""}`;
  });

  const swapSubZh = accts
    .filter((a) => Number(a.action_breakdown?.swap_video || 0) + Number(a.action_breakdown?.swap_cover || 0) + Number(a.action_breakdown?.swap_copy || 0) + Number(a.action_breakdown?.swap_carousel || 0) + Number(a.action_breakdown?.republish_deleted || 0) > 0)
    .map((a) => {
      const lbl = resolveV3AccountLabels(a.account_id, snap);
      const ab = a.action_breakdown || {};
      const parts = [
        Number(ab.swap_video || 0) > 0 ? `视频 ${ab.swap_video}` : "",
        Number(ab.swap_cover || 0) > 0 ? `封面 ${ab.swap_cover}` : "",
        Number(ab.swap_copy || 0) > 0 ? `文案 ${ab.swap_copy}` : "",
        Number(ab.swap_carousel || 0) > 0 ? `图文 ${ab.swap_carousel}` : "",
        Number(ab.republish_deleted || 0) > 0 ? `重发 ${ab.republish_deleted}` : "",
      ].filter(Boolean);
      return `${lbl.displayName}：${parts.join(" · ")}`;
    });
  const swapSubEn = accts
    .filter((a) => Number(a.action_breakdown?.swap_video || 0) + Number(a.action_breakdown?.swap_cover || 0) + Number(a.action_breakdown?.swap_copy || 0) + Number(a.action_breakdown?.swap_carousel || 0) + Number(a.action_breakdown?.republish_deleted || 0) > 0)
    .map((a) => {
      const lbl = resolveV3AccountLabels(a.account_id, snap);
      const ab = a.action_breakdown || {};
      const parts = [
        Number(ab.swap_video || 0) > 0 ? `video ${ab.swap_video}` : "",
        Number(ab.swap_cover || 0) > 0 ? `cover ${ab.swap_cover}` : "",
        Number(ab.swap_copy || 0) > 0 ? `copy ${ab.swap_copy}` : "",
        Number(ab.swap_carousel || 0) > 0 ? `carousel ${ab.swap_carousel}` : "",
        Number(ab.republish_deleted || 0) > 0 ? `republish ${ab.republish_deleted}` : "",
      ].filter(Boolean);
      return `${lbl.displayNameEn}: ${parts.join(" · ")}`;
    });

  const premSubZh = accts
    .filter((a) => Number(a.action_breakdown?.publish_new || 0) > 0)
    .map((a) => {
      const lbl = resolveV3AccountLabels(a.account_id, snap);
      const warmup = snap.warmup_status?.[a.account_id];
      const suffix = warmup?.target_unlock_date ? `（${warmup.target_unlock_date.slice(5)} 解锁）` : "";
      return `${lbl.displayName}：${a.action_breakdown?.publish_new || 0} 集${suffix}`;
    });
  const premSubEn = accts
    .filter((a) => Number(a.action_breakdown?.publish_new || 0) > 0)
    .map((a) => {
      const lbl = resolveV3AccountLabels(a.account_id, snap);
      const warmup = snap.warmup_status?.[a.account_id];
      const suffix = warmup?.target_unlock_date ? ` (opens ${warmup.target_unlock_date.slice(5)})` : "";
      return `${lbl.displayNameEn}: ${a.action_breakdown?.publish_new || 0}${suffix}`;
    });

  const computeInFlight = audioActive + srtActive + videoActive + coverActive;
  const alignPct = cc.total_active > 0 ? ((cc.aligned_count / cc.total_active) * 100).toFixed(1) : "100.0";
  const nextWindowIso = computeNextDailyWindowIso(collectedAtIso);

  const totalSeriesCount =
    accts.reduce((acc, a) => acc + Number(a.series_count || 0), 0) ||
    (snap.overview?.series?.length ?? 0);
  const totalPlannedEps = accts.reduce((acc, a) => acc + Number(a.total_planned || 0), 0);
  const pp = snap.preprod;
  const ppResearch = pp?.research;
  const ppScript = pp?.script;
  const ppAssets = pp?.assets;

  const researchActive = Number(ppResearch?.active_count || 0);
  const researchQueued = Number(ppResearch?.queued_count ?? totalPlannedEps);
  const researchBlocked = Number(ppResearch?.blocked_count || 0);
  const researchSeriesCovered = Number(ppResearch?.series_covered ?? totalSeriesCount);
  const researchSummaryZh = ppResearch?.summary || `已立项并建档 ${researchSeriesCovered} 季`;
  const researchSummaryEn = ppResearch?.summary_en || `${researchSeriesCovered} series documented`;

  const scriptActive = Number(ppScript?.active_count || 0);
  const scriptQueued = Number(ppScript?.queued_count ?? cc.blocked_compliance_count);
  const scriptBlocked = Number(ppScript?.blocked_count ?? cc.blocked_compliance_count);
  const scriptEpsReady = Number(ppScript?.episodes_ready ?? Math.max(0, cc.total_active - cc.blocked_compliance_count));
  const scriptSummaryZh =
    ppScript?.summary ||
    (cc.blocked_compliance_count === 0
      ? `在制脚本与分镜 ${cc.total_active}/${cc.total_active} 已就绪 · 合规全过`
      : `脚本与分镜就绪 ${scriptEpsReady}/${cc.total_active} · 合规待修 ${cc.blocked_compliance_count} 集`);
  const scriptSummaryEn =
    ppScript?.summary_en ||
    (cc.blocked_compliance_count === 0
      ? `${cc.total_active}/${cc.total_active} scripts & storyboards ready · Compliance OK`
      : `${scriptEpsReady}/${cc.total_active} ready · ${cc.blocked_compliance_count} compliance blocked`);

  const assetsActive = Number(ppAssets?.active_count || 0);
  const assetsQueued = Number(ppAssets?.queued_count || 0);
  const assetsBlocked = Number(ppAssets?.blocked_count || 0);
  const assetsCuratedTotal = Number(ppAssets?.curated_assets_total || 0);
  const assetsSummaryZh =
    ppAssets?.summary ||
    (assetsCuratedTotal > 0 ? `剪纸素材 ${assetsCuratedTotal} 件` : "角色与场景剪纸素材已就绪");
  const assetsSummaryEn =
    ppAssets?.summary_en ||
    (assetsCuratedTotal > 0 ? `${assetsCuratedTotal} cutouts ready` : "Character & scene cutout assets ready");

  const lp = tp.live_publish;
  const pubLiveSyncing = Boolean(lp?.is_actively_syncing) || pubActiveCount > 0;
  const isColdStartSingleSample =
    lp?.rate_per_hour === 1 &&
    (lp?.median_sec_per_item === null || lp?.median_sec_per_item === undefined) &&
    Number(lp?.real_acks_60m ?? 0) <= 1;
  const pubRatePerHr =
    !isColdStartSingleSample && typeof lp?.rate_per_hour === "number" && lp.rate_per_hour > 0
      ? lp.rate_per_hour
      : null;
  const pubMedianSec =
    typeof lp?.median_sec_per_item === "number" && lp.median_sec_per_item > 0
      ? Math.round(lp.median_sec_per_item)
      : pubAvg;
  const pubProgressPct =
    cc.total_active > 0
      ? Math.min(100, Math.round((cc.aligned_count / cc.total_active) * 1000) / 10)
      : 0;
  const pubEtaHours =
    !isColdStartSingleSample && typeof lp?.eta_hours === "number" && lp.eta_hours > 0 ? lp.eta_hours : null;
  const pubEtaLabelZh = pubEtaHours !== null ? `预计 ${pubEtaHours}h` : null;
  const pubEtaLabelEn = pubEtaHours !== null ? `~${pubEtaHours}h left` : null;
  const pubLastTitle = lp?.last_ack_title ? String(lp.last_ack_title).trim() : "";
  const pubLastActLabelZh = pubLastTitle ? `刚完成：${pubLastTitle}` : null;
  const pubLastActLabelEn = pubLastTitle ? `Last: ${pubLastTitle}` : null;
  const pubSyncProgressZh = `已同步 ${cc.aligned_count}/${cc.total_active} · 待同步 ${cc.live_pending_count}`;
  const pubSyncProgressEn = `${cc.aligned_count}/${cc.total_active} synced · ${cc.live_pending_count} pending`;
  const pubReal15m = typeof lp?.real_acks_15m === "number" ? lp.real_acks_15m : null;
  const pubReal60m = typeof lp?.real_acks_60m === "number" ? lp.real_acks_60m : null;
  const pubWinLabelZh =
    pubReal15m !== null && pubReal60m !== null
      ? `近15m ${pubReal15m}篇 · 近60m ${pubReal60m}篇`
      : `近 ${winMin}m 回执 ${pubDone} 笔`;
  const pubWinLabelEn =
    pubReal15m !== null && pubReal60m !== null
      ? `${pubReal15m} in 15m · ${pubReal60m} in 60m`
      : `${pubDone} acks in ${winMin}m`;
  const pubDetailPartsZh = [
    pubMedianSec ? `均约 ${pubMedianSec}s/篇` : null,
    pubEtaLabelZh,
    pubLastActLabelZh,
  ].filter(Boolean);
  const pubDetailPartsEn = [
    pubMedianSec ? `~${pubMedianSec}s/item` : null,
    pubEtaLabelEn,
    pubLastActLabelEn,
  ].filter(Boolean);
  const pubBacklogSummaryZh = `待同步 ${cc.live_pending_count} 集 · 换视频 ${totalSwapVideo} · 换封面 ${totalSwapCover}${totalSwapCopy > 0 ? ` · 换文案 ${totalSwapCopy}` : ""}${totalSwapCarousel > 0 ? ` · 换图文 ${totalSwapCarousel}` : ""} · 首发 ${totalPublishNew}`;
  const pubBacklogSummaryEn = `${cc.live_pending_count} queued · Video ${totalSwapVideo} · Cover ${totalSwapCover}${totalSwapCopy > 0 ? ` · Copy ${totalSwapCopy}` : ""}${totalSwapCarousel > 0 ? ` · Carousel ${totalSwapCarousel}` : ""} · Premiere ${totalPublishNew}`;

  const preprodTasks = Array.isArray(pp?.tasks)
    ? pp!.tasks!.map((t) => {
        const lbl = resolveV3AccountLabels(t.account_id, snap);
        return {
          ...t,
          account_display_name: t.account_display_name || lbl.displayName,
          account_display_name_en: t.account_display_name_en || lbl.displayNameEn,
        };
      })
    : [];

  return {
    schema: "opl.autocast.dashboard_snapshot.v3",
    collectorHost: (typeof snap.collectorHost === "string" && snap.collectorHost.trim()) || "OPL-V3-STATE-HUB",
    collectedAt: collectedAtIso,
    activeWorkCount: Math.max(runningEpisodes.length, computeInFlight + pubActiveCount, Number(qd.active_leases || 0)),
    guardian: {
      online: Boolean(snap.invariants_ok),
      vaultMounted: Boolean(snap.vault?.vault_mounted ?? true),
      uptimeSeconds: 0,
      managedPoolsTotal: Math.max(1, workerPools.length || mergedNodes.length),
      poolsRunning: workerPools.filter((p) => p.state === "running").length,
      poolsCompleted: cc.aligned_count,
      totalAutoHeals: Number(snap.quarantine_repair?.repaired_total || 0),
      lastHealSummary: snap.invariants_ok
        ? Number(snap.quarantine_repair?.repaired_total || 0) > 0
          ? `状态守恒已校验 (${cc.sum_partitions} / ${cc.total_active}) · 自动修复已自愈 ${Number(snap.quarantine_repair?.repaired_total || 0)} 集`
          : `状态守恒已校验 (${cc.sum_partitions} / ${cc.total_active})`
        : "状态守恒待复核",
      lastHealSummaryEn: snap.invariants_ok
        ? Number(snap.quarantine_repair?.repaired_total || 0) > 0
          ? `Conservation verified (${cc.sum_partitions} / ${cc.total_active}) · Auto-healed ${Number(snap.quarantine_repair?.repaired_total || 0)}`
          : `Conservation verified (${cc.sum_partitions} / ${cc.total_active})`
        : "Conservation check needs review",
    },
    workloads: {
      remake: {
        total: cc.total_active,
        completed: Math.max(0, cc.total_active - cc.vault_pending_count - quarantinedTotal),
        inFlight: computeInFlight,
        remaining: cc.vault_pending_count,
        ...(quarantinedTotal > 0 ? { quarantined: quarantinedTotal, quarantineAutoHealing } : {}),
        etaLabel:
          cc.vault_pending_count === 0
            ? quarantinedTotal > 0
              ? quarantineAutoHealing
                ? `常规队列已清空 · 隔离自愈中 ${quarantinedTotal} 集`
                : `常规队列已清空 · 隔离待修 ${quarantinedTotal} 集`
              : "片库母版全部就绪 ✓"
            : tp.stages_per_hour !== undefined || tp.sealed_ep_per_hour !== undefined
              ? typeof tp.stages_per_hour === "number" && tp.stages_per_hour > 0
                ? typeof tp.sealed_ep_per_hour === "number" && tp.sealed_ep_per_hour > 0
                  ? `成片 ${tp.sealed_ep_per_hour} 集/时 · 工序 ${tp.stages_per_hour} 次/时`
                  : `成片封装中 · 工序 ${tp.stages_per_hour} 次/时`
                : computeInFlight > 0
                  ? "首集测速采样中 · 工序运行中"
                  : "成片 0 集/时 · 工序 0 次/时"
              : `速率 ${tp.ep_per_hour} 集/小时`,
        etaLabelEn:
          cc.vault_pending_count === 0
            ? quarantinedTotal > 0
              ? quarantineAutoHealing
                ? `Build queue clear · Auto-healing ${quarantinedTotal} quarantined`
                : `Build queue clear · ${quarantinedTotal} quarantined`
              : "All vault masters ready ✓"
            : tp.stages_per_hour !== undefined || tp.sealed_ep_per_hour !== undefined
              ? typeof tp.stages_per_hour === "number" && tp.stages_per_hour > 0
                ? typeof tp.sealed_ep_per_hour === "number" && tp.sealed_ep_per_hour > 0
                  ? `${tp.sealed_ep_per_hour} ep/h · ${tp.stages_per_hour} stages/h`
                  : `Sealing 1st ep · ${tp.stages_per_hour} stages/h`
                : computeInFlight > 0
                  ? "Sampling active batch…"
                  : "0 ep/h · 0 stages/h"
              : `${tp.ep_per_hour} ep/h`,
        reason: `待配音 ${totalBuildAudio} · 待字幕 ${totalBuildSrt} · 待渲染 ${totalBuildVideo} · 待封面 ${totalBuildCover}${quarantinedTotal > 0 ? ` · 隔离 ${quarantinedTotal}` : ""}`,
        reasonEn: `Voice ${totalBuildAudio} · Subtitles ${totalBuildSrt} · Render ${totalBuildVideo} · Cover ${totalBuildCover}${quarantinedTotal > 0 ? ` · Quarantined ${quarantinedTotal}` : ""}`,
        subItems: vaultSubZh,
        subItemsEn: vaultSubEn,
      },
      newProd: {
        total: cc.total_active,
        completed: cc.aligned_count,
        inFlight: computeInFlight + pubActiveCount,
        remaining: Math.max(0, cc.total_active - cc.aligned_count),
        etaLabel:
          cc.aligned_count >= cc.total_active
            ? "全矩阵 100% 已对齐 ✓"
            : [
                cc.vault_pending_count === 0 && totalBlocked === 0 ? "全库就绪" : null,
                totalSyncing > 0 ? `换新 ${totalSyncing}` : null,
                totalPremiere > 0 ? `排期首发 ${totalPremiere}` : null,
                cc.vault_pending_count > 0 ? `待产 ${cc.vault_pending_count}` : null,
                totalBlocked > 0 ? `异常 ${totalBlocked}` : null,
              ]
                .filter(Boolean)
                .join(" · ") || `对齐率 ${alignPct}% · ${tp.ep_per_hour} 集/小时`,
        etaLabelEn:
          cc.aligned_count >= cc.total_active
            ? "100% matrix aligned ✓"
            : [
                cc.vault_pending_count === 0 && totalBlocked === 0 ? "Vault ready" : null,
                totalSyncing > 0 ? `${totalSyncing} swap` : null,
                totalPremiere > 0 ? `${totalPremiere} scheduled` : null,
                cc.vault_pending_count > 0 ? `${cc.vault_pending_count} build` : null,
                totalBlocked > 0 ? `${totalBlocked} blocked` : null,
              ]
                .filter(Boolean)
                .join(" · ") || `${alignPct}% aligned · ${tp.ep_per_hour} ep/h`,
        note: `共 ${cc.total_active} 集：已线上对齐 ${cc.aligned_count} 集（已发对齐率 ${liveAlignPct}% · 含未首发总占比 ${alignPct}%），原位换新/重发 ${totalSyncing} 集，片库就绪排期首发 ${totalPremiere} 集，待生产 ${cc.vault_pending_count} 集，异常隔离 ${totalBlocked} 集`,
        noteEn: `${cc.total_active} total: ${cc.aligned_count} aligned (${liveAlignPct}% of live, ${alignPct}% overall), ${totalSyncing} swapping/republish, ${totalPremiere} vault-ready queued for premiere, ${cc.vault_pending_count} building, ${totalBlocked} blocked`,
        subItems: alignSubZh,
        subItemsEn: alignSubEn,
        breakdown: {
          aligned: Number(cc.aligned_count || 0),
          syncing: totalSyncing,
          premiereQueued: totalPremiere,
          vaultPending: Number(cc.vault_pending_count || 0),
          blocked: totalBlocked,
          livePublished: totalLivePublished,
        },
      },
      inPlaceUpdate: {
        total: totalSwap + cc.aligned_count,
        completed: cc.aligned_count,
        readyOnVault: totalSwap,
        inFlight: pubActiveCount,
        remaining: totalSwap,
        etaLabel: `近 ${winMin}m 回执 ${pubDone} 笔`,
        etaLabelEn: `${pubDone} acks in ${winMin}m`,
        note: `待换视频 ${totalSwapVideo} · 待换封面 ${totalSwapCover}${totalSwapCopy > 0 ? ` · 待换文案 ${totalSwapCopy}` : ""}${totalSwapCarousel > 0 ? ` · 待换图文 ${totalSwapCarousel}` : ""}${totalRepublish > 0 ? ` · 待重发 ${totalRepublish}` : ""}`,
        noteEn: `Video ${totalSwapVideo} · Cover ${totalSwapCover}${totalSwapCopy > 0 ? ` · Copy ${totalSwapCopy}` : ""}${totalSwapCarousel > 0 ? ` · Carousel ${totalSwapCarousel}` : ""}${totalRepublish > 0 ? ` · Republish ${totalRepublish}` : ""}`,
        subItems: swapSubZh,
        subItemsEn: swapSubEn,
      },
      newPublish: {
        totalQueued: totalPublishNew,
        dailyQuotaPerAccount: 50,
        activeAccounts: accts.length,
        nextWindowIso,
        nextWindowLabel: `待首发队列 ${totalPublishNew} 集 · 每日 00:06 自动开闸`,
        nextWindowLabelEn: `${totalPublishNew} queued · 00:06 CST daily rollout`,
        subItems: premSubZh,
        subItemsEn: premSubEn,
      },
    },
    stages: [
      {
        id: "research",
        index: 1,
        phase: "preprod",
        name: "选题调研与证据",
        nameEn: "Research & Evidence",
        activeCount: researchActive,
        queuedCount: researchQueued,
        completedToday: researchSeriesCovered,
        completedWindowLabel: `已建档 ${researchSeriesCovered} 季`,
        completedWindowLabelEn: `${researchSeriesCovered} series ready`,
        capacitySlots: Math.max(1, researchActive + researchQueued),
        bottleneck: researchBlocked > 0,
        bottleneckKind: researchBlocked > 0 ? "error" : null,
        bottleneckLabel: researchBlocked > 0 ? "有阻塞" : null,
        bottleneckLabelEn: researchBlocked > 0 ? "BLOCKED" : null,
        detail: researchSummaryZh,
        detailEn: researchSummaryEn,
      },
      {
        id: "script",
        index: 2,
        phase: "preprod",
        name: "脚本与分镜编写",
        nameEn: "Script & Storyboard",
        activeCount: scriptActive,
        queuedCount: scriptQueued,
        completedToday: scriptEpsReady,
        completedWindowLabel: `合规就绪 ${scriptEpsReady} 集`,
        completedWindowLabelEn: `${scriptEpsReady} eps ready`,
        capacitySlots: Math.max(1, scriptActive + scriptQueued),
        bottleneck: scriptBlocked > 0,
        bottleneckKind: scriptBlocked > 0 ? "error" : null,
        bottleneckLabel: scriptBlocked > 0 ? "待修合规" : null,
        bottleneckLabelEn: scriptBlocked > 0 ? "COMPLIANCE" : null,
        detail: scriptSummaryZh,
        detailEn: scriptSummaryEn,
      },
      {
        id: "assets",
        index: 3,
        phase: "preprod",
        name: "视觉与剪纸素材",
        nameEn: "Visual & Cutout Assets",
        activeCount: assetsActive,
        queuedCount: assetsQueued,
        completedToday: assetsCuratedTotal,
        completedWindowLabel: assetsCuratedTotal > 0 ? `素材库 ${assetsCuratedTotal} 件` : "素材已就绪",
        completedWindowLabelEn: assetsCuratedTotal > 0 ? `${assetsCuratedTotal} assets` : "Assets ready",
        capacitySlots: Math.max(1, assetsActive + assetsQueued),
        bottleneck: assetsBlocked > 0,
        bottleneckKind: assetsBlocked > 0 ? "error" : null,
        bottleneckLabel: assetsBlocked > 0 ? "缺素材" : null,
        bottleneckLabelEn: assetsBlocked > 0 ? "MISSING" : null,
        detail: assetsSummaryZh,
        detailEn: assetsSummaryEn,
      },
      {
        id: "audio",
        index: 4,
        phase: "production",
        name: "AI 配音合成",
        nameEn: "AI Voiceover",
        activeCount: audioActive,
        queuedCount: totalBuildAudio,
        avgDurationSec: audioAvg,
        completedToday: audioDone,
        completedWindowLabel: `近 ${winMin}m 完成 ${audioDone} 集`,
        completedWindowLabelEn: `${audioDone} in ${winMin}m`,
        capacitySlots: totalTtsCap,
        ...audioDiag,
        detail: audioAvg
          ? audioRtf !== null
            ? `均耗 ${audioAvg}s/集 · ${audioRtf.toFixed(2)}×实时`
            : `均耗 ${audioAvg}s/集`
          : audioActive > 0 && totalBuildAudio === 0
            ? `工位 ${audioActive}/${totalTtsCap} 占用 · 返修合成中`
            : `待合成 ${totalBuildAudio} 集`,
        detailEn: audioAvg
          ? audioRtf !== null
            ? `Avg ${audioAvg}s/item · ${audioRtf.toFixed(2)}x RT`
            : `Avg ${audioAvg}s/item`
          : audioActive > 0 && totalBuildAudio === 0
            ? `Slots ${audioActive}/${totalTtsCap} busy · Synthesizing`
            : `${totalBuildAudio} queued`,
        ...(audioSampleNames.length > 0 ? { sampleEpisodes: audioSampleNames, sampleEpisodesEn: audioSampleNames } : {}),
      },
      {
        id: "srt",
        index: 5,
        phase: "production",
        name: "字幕时间轴对齐",
        nameEn: "Subtitle Alignment",
        activeCount: srtActive,
        queuedCount: totalBuildSrt,
        avgDurationSec: srtAvg,
        completedToday: srtDone,
        completedWindowLabel: `近 ${winMin}m 完成 ${srtDone} 集`,
        completedWindowLabelEn: `${srtDone} in ${winMin}m`,
        capacitySlots: totalRenderCap,
        ...srtDiag,
        detail: srtAvg
          ? `均耗 ${srtAvg}s/集`
          : srtActive > 0 && totalBuildSrt === 0
            ? `工位 ${srtActive}/${totalRenderCap} 占用 · 返修对齐中`
            : `待对齐 ${totalBuildSrt} 集`,
        detailEn: srtAvg
          ? `Avg ${srtAvg}s/item`
          : srtActive > 0 && totalBuildSrt === 0
            ? `Slots ${srtActive}/${totalRenderCap} busy · Aligning`
            : `${totalBuildSrt} queued`,
        ...(srtSampleNames.length > 0 ? { sampleEpisodes: srtSampleNames, sampleEpisodesEn: srtSampleNames } : {}),
      },
      {
        id: "video",
        index: 6,
        phase: "production",
        name: "画面渲染封装",
        nameEn: "Video Rendering",
        activeCount: videoActive,
        queuedCount: totalBuildVideo,
        avgDurationSec: videoAvg,
        completedToday: videoDone,
        completedWindowLabel: `近 ${winMin}m 完成 ${videoDone} 集`,
        completedWindowLabelEn: `${videoDone} in ${winMin}m`,
        capacitySlots: totalRenderCap,
        ...videoDiag,
        detail: videoAvg
          ? videoRtf !== null
            ? `均耗 ${videoAvg}s/集 · ${videoRtf.toFixed(2)}×实时`
            : `均耗 ${videoAvg}s/集`
          : videoActive > 0 && totalBuildVideo === 0
            ? `工位 ${videoActive}/${totalRenderCap} 占用 · 返修重渲中`
            : `待渲染 ${totalBuildVideo} 集`,
        detailEn: videoAvg
          ? videoRtf !== null
            ? `Avg ${videoAvg}s/item · ${videoRtf.toFixed(2)}x RT`
            : `Avg ${videoAvg}s/item`
          : videoActive > 0 && totalBuildVideo === 0
            ? `Slots ${videoActive}/${totalRenderCap} busy · Re-rendering`
            : `${totalBuildVideo} queued`,
        ...(videoSampleNames.length > 0 ? { sampleEpisodes: videoSampleNames, sampleEpisodesEn: videoSampleNames } : {}),
      },
      {
        id: "cover",
        index: 7,
        phase: "production",
        name: "封面质检与入库",
        nameEn: "Cover, QA & Vault",
        activeCount: coverActive,
        queuedCount: totalBuildCover,
        avgDurationSec: coverAvg,
        completedToday: coverDone,
        completedWindowLabel: `近 ${winMin}m 完成 ${coverDone} 集`,
        completedWindowLabelEn: `${coverDone} in ${winMin}m`,
        capacitySlots: totalRenderCap,
        ...coverDiag,
        detail: coverAvg
          ? `均耗 ${coverAvg}s/集`
          : coverActive > 0 && totalBuildCover === 0
            ? `工位 ${coverActive}/${totalRenderCap} 占用 · 质检封装中`
            : `待封面质检 ${totalBuildCover} 集`,
        detailEn: coverAvg
          ? `Avg ${coverAvg}s/item`
          : coverActive > 0 && totalBuildCover === 0
            ? `Slots ${coverActive}/${totalRenderCap} busy · Checking`
            : `${totalBuildCover} queued`,
        ...(coverSampleNames.length > 0 ? { sampleEpisodes: coverSampleNames, sampleEpisodesEn: coverSampleNames } : {}),
      },
      {
        id: "publish",
        index: 8,
        phase: "production",
        name: "平台发布与同步",
        nameEn: "Platform Live Sync",
        activeCount: pubActiveCount,
        queuedCount: cc.live_pending_count,
        queuedBreakdown: pubBreakdown,
        avgDurationSec: pubMedianSec,
        liveSyncing: pubLiveSyncing,
        ratePerHour: pubRatePerHr,
        etaLabel: pubEtaLabelZh,
        etaLabelEn: pubEtaLabelEn,
        progressPct: pubProgressPct,
        lastActivityLabel: pubLastActLabelZh,
        lastActivityLabelEn: pubLastActLabelEn,
        syncProgressLabel: pubSyncProgressZh,
        syncProgressLabelEn: pubSyncProgressEn,
        completedToday: pubReal60m ?? pubDone,
        completedWindowLabel: pubWinLabelZh,
        completedWindowLabelEn: pubWinLabelEn,
        capacitySlots: totalPubCap,
        ...pubDiag,
        detail: pubDetailPartsZh.length > 0 ? `${pubDetailPartsZh.join(" · ")} | ${pubBacklogSummaryZh}` : pubBacklogSummaryZh,
        detailEn: pubDetailPartsEn.length > 0 ? `${pubDetailPartsEn.join(" · ")} | ${pubBacklogSummaryEn}` : pubBacklogSummaryEn,
        ...(pubSampleNames.length > 0 ? { sampleEpisodes: pubSampleNames, sampleEpisodesEn: pubSampleNames } : {}),
      },
    ],
    nodes: liveNodes,
    workerPools,
    activeEpisodes: [...runningEpisodes, ...recentFinished].slice(0, 48),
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
