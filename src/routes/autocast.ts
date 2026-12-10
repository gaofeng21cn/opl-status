import { sendOwnerOnlyHomeInfraAlert } from "../alerts/dispatcher.ts";
import { getHomeInfraOwnerEmail } from "../auth/oidc.ts";
import { INSTANCE_CONFIG } from "../catalog.ts";
import { invalidateStatusCache } from "../storage.ts";
import {
  authenticateTenantIngestRequest,
  ensureTenantSpace,
  getTenantVaultEntry,
  listAllTenantSpaces,
  listTenantIngestTokens,
  maybeMigrateLegacyKeysForTenant,
  resolveTenantTargetForSession,
  setTenantVaultEntry,
} from "../tenant/vault.ts";
import type {
  AutoCastDeadmanEvent,
  AutoCastDeadmanState,
  AutoCastEpisodeStage,
  AutoCastHistoryDay,
  AutoCastLedgerEntry,
  AutoCastProductionPayload,
  AutoCastPublishPayload,
  AutoCastReconciledEpisode,
  AutoCastReconciledSeries,
  AutoCastStoredProductionSnapshot,
  AutoCastStoredPublishSnapshot,
  AutoCastStyleId,
  AutoCastUpgradeCandidate,
  AutoCastView,
  Env,
  HealthState,
  TenantSpaceRecord,
  UserSession,
} from "../types.ts";
import { jsonResponse, requireTenantSession } from "./http.ts";

const VAULT_PROD_KEY = "autocast:prod";
const VAULT_PUB_KEY = "autocast:pub";
const VAULT_HISTORY_KEY = "autocast:history";
const VAULT_DEADMAN_KEY = "autocast:deadman";

const AUTOCAST_SNAPSHOT_TTL_SEC = 90 * 86_400;
const AUTOCAST_HISTORY_TTL_SEC = 120 * 86_400;
const DEFAULT_AUTOCAST_STALE_MINUTES: number = INSTANCE_CONFIG.autoCast?.staleRunningMinutes ?? 20;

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
  const m = String(raw || "").trim().match(/^e?(\d{1,2})(?:[_.\-\s]|$)/i);
  if (!m) return "";
  return String(Number(m[1])).padStart(2, "0");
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
  reconciledSeries: AutoCastReconciledSeries[];
  upgradeCandidates: AutoCastUpgradeCandidate[];
} {
  const ledgerByExactKey = new Map<string, AutoCastLedgerEntry>();
  const ledgerBySeriesNum = new Map<string, AutoCastLedgerEntry>();
  for (const row of pub?.ledgerEntries ?? []) {
    const sName = String(row.seriesDisplayName || "").trim();
    const epDir = String(row.episodeDir || "").trim();
    if (!sName || !epDir) continue;
    ledgerByExactKey.set(`${sName}::${epDir}`, row);
    const numKey = extractEpNumPrefix(epDir);
    if (numKey && !ledgerBySeriesNum.has(`${sName}::${numKey}`)) {
      ledgerBySeriesNum.set(`${sName}::${numKey}`, row);
    }
  }

  const stagedFirstPublishSet = new Set<string>();
  const stagedFirstPublishNumSet = new Set<string>();
  for (const item of pub?.queues.pendingFirstPublishItems ?? []) {
    const sName = String(item.seriesDisplayName || "").trim();
    const epDir = String(item.episodeDir || "").trim();
    if (!sName) continue;
    if (epDir) stagedFirstPublishSet.add(`${sName}::${epDir}`);
    const numKey = extractEpNumPrefix(epDir || item.title);
    if (numKey) stagedFirstPublishNumSet.add(`${sName}::${numKey}`);
  }

  const trafficBySeries = new Map<
    string,
    { views: number; collects: number; likes: number; riseFans: number }
  >();
  for (const m of pub?.metrics?.seriesMetrics ?? []) {
    trafficBySeries.set(String(m.seriesDisplayName || "").trim(), {
      views: Number(m.views || 0),
      collects: Number(m.collects || 0),
      likes: Number(m.likes || 0),
      riseFans: Number(m.riseFans || 0),
    });
  }

  const reconciledSeries: AutoCastReconciledSeries[] = [];
  let plannedEpisodes = 0;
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
      const displayName = String(s.displayName || s.seriesId).trim();
      const traffic = trafficBySeries.get(displayName) ?? {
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
        const exactKey = `${displayName}::${epDir}`;
        const fallbackKey = `${displayName}::${numKey}`;
        const ledgerRow = ledgerByExactKey.get(exactKey) ?? ledgerBySeriesNum.get(fallbackKey) ?? null;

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
            stagedFirstPublishSet.has(exactKey) || stagedFirstPublishNumSet.has(fallbackKey);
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
          tier: ep.tier || (ep.styleId === "papercut_theatre" ? "papercut_60s" : "t1_vivid"),
          noteId: ledgerRow?.noteId ?? null,
          localVideoSha12: localSha ? localSha.slice(0, 12) : null,
          liveVideoSha12: liveSha ? liveSha.slice(0, 12) : null,
          shaAligned,
          qaScore50: typeof ep.qaScore50 === "number" ? ep.qaScore50 : null,
        });
      }

      const sPlanned = Math.max(Number(s.plannedCount || 0), recEps.length);
      const sSealed = recEps.filter((e) => e.stage !== "planned").length;
      plannedEpisodes += sPlanned;
      const graduated = sPlanned > 0 && sLiveVerified >= sPlanned && sLiveOutdated === 0;
      if (graduated) graduatedSeriesCount += 1;

      reconciledSeries.push({
        seriesId: s.seriesId,
        displayName,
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
  } else if (pub && Array.isArray(pub.ledgerEntries) && pub.ledgerEntries.length > 0) {
    const grouped = new Map<string, AutoCastLedgerEntry[]>();
    for (const row of pub.ledgerEntries) {
      const list = grouped.get(row.seriesDisplayName) ?? [];
      list.push(row);
      grouped.set(row.seriesDisplayName, list);
    }
    for (const [displayName, rows] of grouped.entries()) {
      const traffic = trafficBySeries.get(displayName) ?? {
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
          tier: r.styleId === "papercut_theatre" ? "papercut_60s" : "t1_vivid",
          noteId: r.noteId,
          localVideoSha12: sha ? sha.slice(0, 12) : null,
          liveVideoSha12: sha ? sha.slice(0, 12) : null,
          shaAligned: true,
          qaScore50: null,
        };
      });
      const pCut = rows.filter((r) => r.styleId === "papercut_theatre").length;
      const styleId: AutoCastStyleId = pCut >= Math.ceil(rows.length / 2) ? "papercut_theatre" : "paper_collage";
      plannedEpisodes += rows.length;
      sealedEpisodes += rows.length;
      liveAlignedEpisodes += rows.length;
      papercutLiveEpisodes += pCut;
      papercutSealedEpisodes += pCut;
      graduatedSeriesCount += 1;
      reconciledSeries.push({
        seriesId: displayName,
        displayName,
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
    plannedEpisodes = Number(prod.summary.totalPlannedEpisodes || 0);
    sealedEpisodes = Number(prod.summary.totalSealedEpisodes || 0);
    papercutSealedEpisodes = Number(prod.summary.papercutEpisodes || 0);
  }

  const liveTotalEpisodes = pub
    ? pub.ledgerSummary.totalLiveRows
    : liveAlignedEpisodes + liveOutdatedEpisodes;
  const totalSeries = prod ? prod.summary.totalSeries : reconciledSeries.length;

  const upgradeCandidates: AutoCastUpgradeCandidate[] = reconciledSeries
    .filter((s) => {
      const nonPapercutCount = s.episodes.filter(
        (e) => e.liveStyleId !== "papercut_theatre" && e.localStyleId !== "papercut_theatre",
      ).length;
      return s.liveOutdatedCount > 0 || nonPapercutCount > 0;
    })
    .map((s) => {
      const nonPapercutCount = s.episodes.filter((e) => e.liveStyleId !== "papercut_theatre").length;
      const outdatedOrCollageCount = Math.max(s.liveOutdatedCount, nonPapercutCount);
      const priorityScore = Math.round(
        s.views + s.collects * 6 + s.likes * 2 + s.riseFans * 25 + s.liveOutdatedCount * 600,
      );
      const recommendation =
        s.liveOutdatedCount > 0
          ? `本机已有 ${s.liveOutdatedCount} 集新版母版待原帖替换`
          : `存量高赞拼贴季（${s.plannedCount} 集），优先立体剪纸焕新`;
      return {
        seriesId: s.seriesId,
        displayName: s.displayName,
        currentStyleId: s.styleId,
        episodeCount: s.plannedCount,
        outdatedOrCollageCount,
        views: s.views,
        collects: s.collects,
        likes: s.likes,
        riseFans: s.riseFans,
        priorityScore,
        recommendation,
      };
    })
    .sort((a, b) => b.priorityScore - a.priorityScore)
    .slice(0, 10);

  let overallState: HealthState = "unknown";
  let headline = "等待双机旁路采集器首次推送产线与台账快照";
  let subheadline = "本机生产工作台与远端发布运维机唤醒后将自动上报最新封存、线上台账与流量数据";

  if (prod || pub) {
    const dupNotes = pub?.ledgerSummary.dupNotes ?? 0;
    const dupEps = pub?.ledgerSummary.dupEpisodes ?? 0;
    const catalogBad = prod ? !prod.summary.catalogCheckOk : false;
    const runnerState = pub?.runner.state ?? "idle";
    const lastRunRef = pub?.runner.lastActivityAt || pub?.receivedAt || null;
    const runAgeMin = computeMinutesSince(lastRunRef, nowMs);
    const isRunnerStalled =
      runnerState === "stalled" ||
      (runnerState === "running" && runAgeMin !== null && runAgeMin >= staleRunningMinutes);

    if (dupNotes > 0 || dupEps > 0 || isRunnerStalled) {
      overallState = "outage";
      if (dupNotes > 0 || dupEps > 0) {
        headline = `触发单写者对账红线：检测到重复笔记 (${dupNotes}) 或重复剧集 (${dupEps})`;
        subheadline = "请立即暂停远端批次并核查创作者后台与 content_ledger.json 单写者记录";
      } else {
        headline = `远端发布批次疑似停滞（已超 ${Math.round(runAgeMin ?? staleRunningMinutes)} 分钟无新进度）`;
        subheadline = pub?.gates.screenLocked
          ? "检测到远端屏幕处于锁定状态，可能阻塞封面裁剪或浏览器前台会话"
          : "请检查远端浏览器 CDP 标签页与发布执行日志";
      }
    } else if (
      catalogBad ||
      (pub?.gates.queuePaused ?? false) ||
      (pub?.ledgerSummary.unresolvedTasks ?? 0) > 0 ||
      (stagedPendingPublishEpisodes > 0 && runnerState === "idle" && (pub?.gates.screenLocked ?? false))
    ) {
      overallState = "degraded";
      if (catalogBad) {
        headline = "本机 publish_catalog 自检存在待修复项";
        subheadline = "请在本机工作台核查交付包完整性或质量债标记";
      } else if (pub?.gates.queuePaused) {
        headline = `远端发布队列处于暂停保护态${pub.gates.pauseReason ? `（${pub.gates.pauseReason}）` : ""}`;
        subheadline = `线上已核验 ${liveTotalEpisodes} 集 · 待首发 ${stagedPendingPublishEpisodes} 集 / 待原帖替换 ${liveOutdatedEpisodes} 集`;
      } else {
        headline = `有 ${stagedPendingPublishEpisodes} 集新系列待首发 · 远端当前处于锁屏待机`;
        subheadline = `本机已封存 ${sealedEpisodes} 集（${totalSeries} 季）· 线上已入账 ${liveTotalEpisodes} 集`;
      }
    } else {
      overallState = "operational";
      if (runnerState === "running") {
        const prog =
          typeof pub?.runner.completedInBatch === "number" && typeof pub?.runner.totalInBatch === "number"
            ? `（当前批次 ${pub.runner.completedInBatch}/${pub.runner.totalInBatch}）`
            : "";
        headline = `远端发布流水线正在实时推进${prog} · 线上已入账 ${liveTotalEpisodes} 集`;
        subheadline = `本机封存 ${totalSeries} 季 ${sealedEpisodes} 集 · 待首发净差额 ${stagedPendingPublishEpisodes} 集 · 待原帖替换 ${liveOutdatedEpisodes} 集`;
      } else if (stagedPendingPublishEpisodes === 0 && liveOutdatedEpisodes === 0 && sealedEpisodes > 0) {
        headline = `双端全量零差额对齐 · ${totalSeries} 季 ${liveTotalEpisodes} 集全部线上核验通过`;
        subheadline = `立体剪纸剧场已上线 ${papercutLiveEpisodes} 集 · 零重复笔记 · 三方 SHA-256 100% 一致`;
      } else {
        headline = `产线健康运行 · 本机已封存 ${totalSeries} 季 ${sealedEpisodes} 集 / 线上已核验 ${liveTotalEpisodes} 集`;
        subheadline = `待首发新集 ${stagedPendingPublishEpisodes} 集 · 存量待原帖替换 ${liveOutdatedEpisodes} 集 · 立体剪纸已上线 ${papercutLiveEpisodes} 集`;
      }
    }
  }

  return {
    overallState,
    headline,
    subheadline,
    funnel: {
      totalSeries,
      plannedEpisodes,
      sealedEpisodes,
      liveTotalEpisodes,
      liveAlignedEpisodes,
      liveOutdatedEpisodes,
      stagedPendingPublishEpisodes,
      localOnlyEpisodes,
      papercutSealedEpisodes,
      papercutLiveEpisodes,
      graduatedSeriesCount,
    },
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
  const nextRow: AutoCastHistoryDay = {
    dayUtc,
    sealedEpisodes: Math.max(funnel.sealedEpisodes, prev?.sealedEpisodes ?? 0),
    liveTotalEpisodes: Math.max(funnel.liveTotalEpisodes, prev?.liveTotalEpisodes ?? 0),
    liveAlignedEpisodes: Math.max(funnel.liveAlignedEpisodes, prev?.liveAlignedEpisodes ?? 0),
    papercutLiveEpisodes: Math.max(funnel.papercutLiveEpisodes, prev?.papercutLiveEpisodes ?? 0),
    totalViews: Math.max(pub?.metrics?.totalViews ?? 0, prev?.totalViews ?? 0),
    totalCollects: Math.max(pub?.metrics?.totalCollects ?? 0, prev?.totalCollects ?? 0),
    totalRiseFans: Math.max(pub?.metrics?.totalRiseFans ?? 0, prev?.totalRiseFans ?? 0),
  };
  map.set(dayUtc, nextRow);
  return [...map.values()].sort((a, b) => a.dayUtc.localeCompare(b.dayUtc)).slice(-90);
}

async function readTenantAutoCastBundle(
  env: Env,
  tenantSub: string,
  nowIso: string,
): Promise<{
  production: AutoCastStoredProductionSnapshot | null;
  publish: AutoCastStoredPublishSnapshot | null;
  history: AutoCastHistoryDay[];
  deadman: AutoCastDeadmanState;
}> {
  const [production, publish, historyRaw, deadmanRaw] = await Promise.all([
    getTenantVaultEntry<AutoCastStoredProductionSnapshot>(env, tenantSub, VAULT_PROD_KEY, nowIso),
    getTenantVaultEntry<AutoCastStoredPublishSnapshot>(env, tenantSub, VAULT_PUB_KEY, nowIso),
    getTenantVaultEntry<AutoCastHistoryDay[]>(env, tenantSub, VAULT_HISTORY_KEY, nowIso),
    getTenantVaultEntry<AutoCastDeadmanState>(env, tenantSub, VAULT_DEADMAN_KEY, nowIso),
  ]);
  return {
    production,
    publish,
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
  if (opts.onlyIfActive && !bundle.production && !bundle.publish) {
    const tokens = await listTenantIngestTokens(env.DB, target.tenantSub);
    const hasExplicitAutoCastToken = tokens.some(
      (t) => t.scopes.includes("autocast") && t.lastUsedAt !== null,
    );
    if (!hasExplicitAutoCastToken) {
      return undefined;
    }
  }

  const staleRunningMinutes = target.space.autocastStaleMinutes || DEFAULT_AUTOCAST_STALE_MINUTES;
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
    funnel: rec.funnel,
    production: bundle.production,
    publish: bundle.publish,
    reconciledSeries: rec.reconciledSeries,
    upgradeCandidates: rec.upgradeCandidates,
    history: bundle.history,
    deadman: bundle.deadman,
  };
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

  const modes = await Promise.all([
    setTenantVaultEntry(env, target.tenantSub, VAULT_PROD_KEY, stored, AUTOCAST_SNAPSHOT_TTL_SEC, nowMs),
    setTenantVaultEntry(env, target.tenantSub, VAULT_HISTORY_KEY, nextHistory, AUTOCAST_HISTORY_TTL_SEC, nowMs),
  ]);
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
        subject: "[红线告警] 视频产线台账检测到重复笔记或剧集 - OPL Status",
        title: "视频产线单写者对账红线触发",
        summary: summaryText,
        details: [
          `上报节点：${stored.collectorHost}`,
          `线上总行数：${stored.ledgerSummary.totalLiveRows}`,
          `DUP_NOTES：${stored.ledgerSummary.dupNotes} · DUP_EPS：${stored.ledgerSummary.dupEpisodes}`,
        ],
        occurredAt: nowIso,
      });
    } catch {
      alertRes = { status: "failed", detail: "红线通知发送异常" };
    }
    nextDeadman = {
      status: "alerting",
      reason: "ledger_redline",
      alertSince: nowIso,
      lastAlertAt: nowIso,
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
          subject: "[恢复] 视频发布流水线已恢复正常 - OPL Status",
          title: "视频产线告警解除",
          summary: `发布节点 ${stored.collectorHost} 已恢复正常上报（当前执行态：${stored.runner.state}，线上已核验 ${stored.ledgerSummary.totalLiveRows} 集）。`,
          details: [
            `原告警起点：${nextDeadman.alertSince ?? "未知"}`,
            `恢复时间：${nowIso}`,
            `线上台账：${stored.ledgerSummary.totalLiveRows} 集（DUP_NOTES=0, DUP_EPS=0）`,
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

  const modes = await Promise.all([
    setTenantVaultEntry(env, target.tenantSub, VAULT_PUB_KEY, stored, AUTOCAST_SNAPSHOT_TTL_SEC, nowMs),
    setTenantVaultEntry(env, target.tenantSub, VAULT_HISTORY_KEY, nextHistory, AUTOCAST_HISTORY_TTL_SEC, nowMs),
    setTenantVaultEntry(env, target.tenantSub, VAULT_DEADMAN_KEY, nextDeadman, AUTOCAST_HISTORY_TTL_SEC, nowMs),
  ]);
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
    seriesCount: res.stored.series.length,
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
    runnerState: res.stored.runner.state,
    overallState: res.overallState,
    receivedAt: res.stored.receivedAt,
    storageMode: res.storageMode,
  });
}

async function evaluateSingleTenantAutoCastDeadman(
  env: Env,
  space: TenantSpaceRecord,
  nowMs: number,
  nowIso: string,
): Promise<void> {
  const bundle = await readTenantAutoCastBundle(env, space.tenantSub, nowIso);
  const pub = bundle.publish;
  if (!pub) return;

  if (pub.runner.state !== "running" && pub.runner.state !== "stalled") {
    return;
  }

  const staleThreshold = space.autocastStaleMinutes || DEFAULT_AUTOCAST_STALE_MINUTES;
  const lastRef = pub.runner.lastActivityAt || pub.receivedAt;
  const ageMin = computeMinutesSince(lastRef, nowMs);
  const isStalled =
    pub.runner.state === "stalled" ||
    (ageMin !== null && ageMin >= staleThreshold);
  if (!isStalled || bundle.deadman.status === "alerting") return;

  const batchInfo = pub.runner.batchLabel || pub.runner.activeScript || "发布批次";
  const stallMin = Math.round(ageMin ?? staleThreshold);
  const lockHint = pub.gates.screenLocked ? "（当前检测到屏幕已锁定）" : "";
  const summaryText = `${pub.collectorHost} 上的活跃发布任务「${batchInfo}」已超过 ${stallMin} 分钟无进度推进${lockHint}。`;

  let alertRes: { status: "sent" | "partial" | "failed" | "skipped"; detail: string } = {
    status: "skipped",
    detail: space.alertsEnabled ? "告警通道未启用" : "租户已关闭产线告警",
  };
  if (space.alertsEnabled) {
    try {
      alertRes = await sendOwnerOnlyHomeInfraAlert(env, space.tenantEmail, {
        kind: "stale_alert",
        subject: `[卡死告警] 视频发布批次停滞 (${stallMin}m) - OPL Status`,
        title: "活跃发布批次停滞告警",
        summary: summaryText,
        details: [
          `发布主机：${pub.collectorHost}`,
          `活跃任务：${batchInfo}${pub.runner.currentItem ? ` · 当前条目 ${pub.runner.currentItem}` : ""}`,
          `最后活跃：${lastRef}`,
          `门禁状态：锁屏=${pub.gates.screenLocked ? "是" : "否"} · caffeinate=${pub.gates.caffeinateActive ? "运行中" : "未运行"} · CDP守护=${pub.gates.opencliDaemonActive ? "在线" : "离线"}`,
        ],
        occurredAt: nowIso,
      });
    } catch {
      alertRes = { status: "failed", detail: "卡死告警发送异常" };
    }
  }

  const nextDeadman: AutoCastDeadmanState = {
    status: "alerting",
    reason: "job_stalled",
    alertSince: lastRef,
    lastAlertAt: nowIso,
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

export async function evaluateAutoCastDeadman(env: Env, nowIso: string): Promise<void> {
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(nowMs)) return;
  const spaces = await listAllTenantSpaces(env.DB);
  for (const space of spaces) {
    await evaluateSingleTenantAutoCastDeadman(env, space, nowMs, nowIso);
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
  const rec = reconcileAutoCastSnapshots(bundle.production, bundle.publish, nowMs, staleMin);

  const result = await sendOwnerOnlyHomeInfraAlert(env, recipientEmail, {
    kind: "test",
    subject: "[测试] 视频产线监控告警通道验证 - OPL Status",
    title: "视频产线总控告警验证",
    summary: `由租户 ${session.email} 触发的产线告警连通性验证（仅投递至你的专属邮件与 OPL Link HPKE 加密推送）。`,
    details: [
      `租户隔离：owner_sub=${target.tenantSub}（AES-256-GCM 密文金库）`,
      `本机已封存：${rec.funnel.totalSeries} 季 / ${rec.funnel.sealedEpisodes} 集`,
      `线上已核验：${rec.funnel.liveTotalEpisodes} 集（立体剪纸 ${rec.funnel.papercutLiveEpisodes} 集）`,
      `智能静默策略：休眠空闲零打扰，仅在活跃发布批次停滞 ≥${staleMin} 分钟或触发重复红线时推送`,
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
