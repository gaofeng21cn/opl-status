/**
 * Legacy V1/V2 dual-snapshot reconciliation & matrix aggregation fallback.
 *
 * Isolated from the active V3 StateHub single-source ViewModel path in `autocast.ts`.
 * Retained solely for backward compatibility with older prod/pub push payloads.
 */
import { INSTANCE_CONFIG } from "../catalog.ts";
import type {
  AutoCastAccountSummary,
  AutoCastEpisodeStage,
  AutoCastLedgerEntry,
  AutoCastMatrixAccountConfig,
  AutoCastMatrixView,
  AutoCastMediaKind,
  AutoCastPublishStationInfo,
  AutoCastReconciledEpisode,
  AutoCastReconciledSeries,
  AutoCastStoredProductionSnapshot,
  AutoCastStoredPublishSnapshot,
  AutoCastStyleId,
  AutoCastTopicDomainSummary,
  AutoCastUpgradeCandidate,
  AutoCastView,
  AutoCastWorkshopInfo,
  HealthState,
} from "../types.ts";

const DEFAULT_AUTOCAST_STALE_MINUTES: number = INSTANCE_CONFIG.autoCast?.staleRunningMinutes ?? 20;

export function extractEpNumPrefix(raw: string): string {
  const m = String(raw || "").trim().match(/^e?(\d{1,4})(?:[_.\-\s]|$)/i);
  if (!m) return "";
  const n = Number(m[1]);
  return String(n).padStart(n >= 100 ? 3 : 2, "0");
}

export function isStandalonePrototypeRow(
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

export function normalizeSha(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const clean = raw.trim().toLowerCase();
  return clean.length >= 12 ? clean : null;
}

export function computeMinutesSince(iso: string | null | undefined, nowMs: number): number | null {
  if (!iso) return null;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return null;
  return Math.max(0, Math.round(((nowMs - ts) / 60_000) * 10) / 10);
}

export function buildMatrixAggregation(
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

export function reconcileAutoCastSnapshots(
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
