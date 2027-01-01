import type {
  AutoCastAccountSummary,
  AutoCastConfigAttribute,
  AutoCastEpisodeStage,
  AutoCastMatrixVaultInfo,
  AutoCastMatrixView,
  AutoCastMediaKind,
  AutoCastReconciledEpisode,
  AutoCastReconciledSeries,
  AutoCastTopicDomainSummary,
  AutoCastView,
} from "../../src/types.ts";
import { badgeClassForState, esc, fmtLocalTime } from "../shared/format.ts";
import { getUiLocale, localizeDynamicText, pickLocale, tr } from "../shared/i18n.ts";
import {
  DEFAULT_LOOPBACK_CONSOLE_URL,
  readLocalReviewConsoleBaseUrl,
  renderEpisodeReviewActionLinksHtml,
  writeLocalReviewConsoleBaseUrl,
} from "../shared/local-review-console.ts";
import { buildLocalReviewSettingsPanelHtml, buildPublishHoldsBannerHtml, resolveHeldLivePendingCount } from "./autocast-holds-panel.ts";
import { bindAutoCastLiveFloorEvents, buildAutoCastLiveFloorHtml } from "./autocast-live-floor.ts";
import {
  installAutoCastViewRegistryGlobal,
  listAutoCastViewPlugins,
  resolveAutoCastViewPlugin,
  resolvePluginBadge,
  resolvePluginHint,
  resolvePluginLabel,
} from "./autocast-view-registry.ts";

installAutoCastViewRegistryGlobal();

export type AutoCastSeriesFilter = "delivered" | "all" | "backlog" | "popular";
export type AutoCastTopicSort = "inventory" | "views" | "saves";
export type AutoCastViewMode = string;
export type AutoCastLiveTransport = "local_sse" | "cloud_pulse" | "snapshot";

export interface AutoCastPageState {
  filter: AutoCastSeriesFilter;
  search: string;
  selectedEpisodeKey: string | null;
  showPendingQueues: boolean;
  notice: string;
  selectedAccountId?: string | null;
  selectedTopicDomainId?: string | null;
  topicSort?: AutoCastTopicSort;
  showAllSeries?: boolean;
  viewMode?: AutoCastViewMode;
  liveTransport?: AutoCastLiveTransport;
  liveCategoryFilter?: string | null;
  liveStageFilter?: string | null;
  liveNodeFilter?: string | null;
  liveAccountFilter?: string | null;
  livePlatformFilter?: string | null;
  livePendingActionFilter?: string | null;
  livePendingExpanded?: boolean;
  livePendingSearch?: string;
  expandedPendingSeriesKey?: string | null;
  selectedLiveEpisodeKey?: string | null;
  liveScheduleAccountFilter?: string | null;
  liveSchedulePlatformFilter?: string | null;
  liveInPlacePlatformFilter?: string | null;
  expandedScheduleDayKey?: string | null;
  liveAlertsEnabled?: boolean;
  showAllFinishedLiveEpisodes?: boolean;
  livePoolsExpanded?: boolean;
  liveRepairFilter?: "all" | "active" | "healed" | null;
  expandedRepairEpisodeKeys?: string[];
  factoryCardOrder?: string[];
  factoryCollapsedCards?: string[];
  showLocalReviewSettings?: boolean;
}

export interface AutoCastRenderCallbacks {
  onStateChange: () => void;
  onTestAlert: (btn: HTMLButtonElement) => Promise<void>;
}

const DEFAULT_VISIBLE_SERIES_LIMIT = 24;

function fmtCompactNum(n: number | null | undefined): string {
  if (typeof n !== "number" || !Number.isFinite(n)) return "--";
  if (getUiLocale() === "en") {
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
    if (n >= 10_000) return `${(n / 1_000).toFixed(n >= 100_000 ? 0 : 1)}k`;
    return n.toLocaleString("en-US");
  }
  if (n >= 10_000) {
    return `${(n / 10_000).toFixed(n >= 100_000 ? 1 : 2)}${tr("万", "0k")}`;
  }
  return n.toLocaleString("zh-CN");
}

function fmtDurationSec(sec: number | null | undefined): string {
  if (typeof sec !== "number" || !Number.isFinite(sec) || sec <= 0) return "";
  if (sec >= 60) {
    const mins = Math.floor(sec / 60);
    const rem = Math.round(sec - mins * 60);
    return `${sec.toFixed(1)}s (${mins}m${String(rem).padStart(2, "0")}s)`;
  }
  return `${sec.toFixed(1)}s`;
}

function formatPlatformLabel(raw: string | undefined): string {
  const key = (raw || "").trim().toLowerCase();
  switch (key) {
    case "xiaohongshu":
    case "rednote":
    case "xhs":
      return tr("小红书", "RedNote");
    case "bilibili":
      return "Bilibili";
    case "douyin":
      return tr("抖音", "Douyin");
    case "wechat_channels":
      return tr("视频号", "WeChat Channels");
    case "wechat_oa":
      return tr("公众号", "WeChat OA");
    case "youtube":
      return "YouTube";
    default:
      return raw || tr("多平台", "Multi-Platform");
  }
}

function formatMediaKindLabel(kind: AutoCastMediaKind | undefined): string {
  switch (kind) {
    case "image_carousel":
      return tr("图文卡", "Carousel");
    case "article":
      return tr("长文", "Article");
    case "deck_pdf":
      return tr("图谱/PDF", "Deck/PDF");
    case "audio":
      return tr("音频", "Audio");
    default:
      return tr("视频", "Video");
  }
}

function formatAccountStatusBadge(acct: Pick<AutoCastAccountSummary, "status" | "statusLabel" | "statusLabelEn">): {
  cls: string;
  label: string;
} {
  const custom = pickLocale(acct.statusLabel, acct.statusLabelEn).trim();
  if (acct.status === "active") {
    return { cls: "badge-ok", label: custom || tr("常态运营", "Active") };
  }
  if (acct.status === "paused") {
    return { cls: "badge-warn", label: custom || tr("暂停休整", "Paused") };
  }
  return { cls: "badge-neutral", label: custom || tr("筹备排产", "In Planning") };
}

function formatVaultCapacityText(vault: AutoCastMatrixVaultInfo | null | undefined): string {
  if (!vault) return "";
  const usedTxt = `${vault.totalVaultGib.toFixed(2)} GiB`;
  if (typeof vault.freeTib === "number" && Number.isFinite(vault.freeTib)) {
    const hasValidTotal =
      typeof vault.totalTib === "number" && Number.isFinite(vault.totalTib) && vault.totalTib >= vault.freeTib;
    const freePair = hasValidTotal
      ? `${vault.freeTib.toFixed(1)} / ${vault.totalTib!.toFixed(1)} TiB`
      : `${vault.freeTib.toFixed(1)} TiB`;
    return tr(`NAS 媒体金库 ${usedTxt}（余 ${freePair}）`, `NAS Media Vault ${usedTxt} (${freePair} free)`);
  }
  return tr(`NAS 媒体金库 ${usedTxt}`, `NAS Media Vault ${usedTxt}`);
}

/**
 * Normalizes every account card onto a strict 4-cell (2x2) standardized profile grid
 * so parallel account cards share identical dimensions and cognitive structure:
 * 1) Persona & Voice  2) Content Focus  3) Target Audience  4) Animation Spec
 */
function resolveAccountStandardProfile(a: AutoCastAccountSummary): AutoCastConfigAttribute[] {
  const rawList = Array.isArray(a.attributes) ? a.attributes.filter((x) => x && x.key && x.value) : [];
  if (rawList.length === 4) {
    return rawList;
  }

  const byKey = new Map<string, AutoCastConfigAttribute>();
  for (const item of rawList) {
    if (!byKey.has(item.key)) byKey.set(item.key, item);
  }

  const pickFirst = (keys: string[]): AutoCastConfigAttribute | undefined => {
    for (const k of keys) {
      const hit = byKey.get(k);
      if (hit) return hit;
    }
    return undefined;
  };

  const aNameZh = a.displayName || a.accountId;
  const aNameEn = a.displayNameEn || aNameZh;
  const platforms = [a.primaryPlatform, ...(a.secondaryPlatforms || [])]
    .filter(Boolean)
    .map((p) => formatPlatformLabel(p))
    .join(" / ");

  const personaHit = pickFirst(["persona_voice", "brand_persona", "persona", "ip_family"]);
  const focusHit = pickFirst(["content_focus", "positioning", "domain"]);
  const audHit = pickFirst(["target_audience", "audience"]);
  const specHit = pickFirst(["animation_spec", "visual_style", "duration_policy", "duration_budget"]);

  const cells: AutoCastConfigAttribute[] = [
    personaHit ?? {
      key: "persona_voice",
      label: tr("形象与音色", "Persona & Voice"),
      labelEn: "Persona & Voice",
      value: tr(`${aNameZh} · 专属主讲音色`, `${aNameEn} · Dedicated Voice`),
      valueEn: `${aNameEn} · Dedicated Voice`,
    },
    focusHit ?? {
      key: "content_focus",
      label: tr("内容定位", "Content Focus"),
      labelEn: "Content Focus",
      value: platforms || tr("专题科普动画", "Thematic Explainer Series"),
      valueEn: platforms || "Thematic Explainer Series",
    },
    audHit ?? {
      key: "target_audience",
      label: tr("目标受众", "Audience"),
      labelEn: "Audience",
      value: (a.audienceLabel || "").trim() || tr("垂直领域读者", "Domain Readers"),
      valueEn: (a.audienceLabelEn || a.audienceLabel || "").trim() || "Domain Readers",
    },
    specHit ?? {
      key: "animation_spec",
      label: tr("动画制式", "Animation Spec"),
      labelEn: "Animation Spec",
      value: tr("2.5D 立体剪纸剧场", "2.5D Papercut Theatre"),
      valueEn: "2.5D Papercut Theatre",
    },
  ];

  // If custom attributes were passed (e.g. 1-3 custom fields) that weren't in standard keys, preserve them in slots
  const usedKeys = new Set(cells.map((c) => c.key));
  let replaceIdx = 1;
  for (const extra of rawList) {
    if (usedKeys.has(extra.key)) continue;
    if (replaceIdx < 4) {
      cells[replaceIdx] = extra;
      usedKeys.add(extra.key);
      replaceIdx += 1;
    }
  }
  return cells;
}

function stageLabel(stage: AutoCastEpisodeStage): string {
  switch (stage) {
    case "live_verified":
      return tr("线上已核验（与母版 SHA-256 一致）", "Live Verified (matches master SHA-256)");
    case "live_outdated":
      return tr("待勘误更新（已有修订母版）", "Revision Queued (updated master staged)");
    case "staged_pending_publish":
      return tr("金库已就绪（待首发入账）", "Vault Staged (awaiting premiere publish)");
    case "local_sealed_only":
      return tr("车间已封存（待同步金库/发布机）", "Sealed Locally (awaiting vault/publish sync)");
    default:
      return tr("在研规划 / 制作中", "In Planning / Production");
  }
}

function pipelineStateLabel(state: AutoCastView["overallState"]): string {
  if (state === "operational") return tr("矩阵运行正常", "Matrix Healthy");
  if (state === "degraded") return tr("存在待办/保护门禁", "Queued / Guarded");
  if (state === "outage") return tr("阻塞或红线告警", "Blocked / Alert");
  return tr("等待首次上报", "Awaiting First Push");
}

function syncBadgeHtml(label: string, mins: number | null, isActive = false): string {
  const sep = tr("：", ": ");
  if (mins === null) {
    return `<span class="badge badge-neutral">${esc(label)}${esc(sep)}${esc(tr("待首次上报", "Awaiting push"))}</span>`;
  }
  if (mins < 15) {
    const val = mins < 1 ? tr("刚刚", "just now") : tr(`${mins.toFixed(1)}m 前`, `${mins.toFixed(1)}m ago`);
    return `<span class="badge badge-ok">${esc(label)}${esc(sep)}${esc(val)}</span>`;
  }
  if (mins < 120) {
    const suffix = isActive ? "" : tr("（空闲）", " (idle)");
    return `<span class="badge ${isActive ? "badge-warn" : "badge-neutral"}">${esc(label)}${esc(sep)}${esc(tr(`${Math.round(mins)}m 前${suffix}`, `${Math.round(mins)}m ago${suffix}`))}</span>`;
  }
  const hrs = (mins / 60).toFixed(1);
  const suffix = isActive ? tr("（失联）", " (stale)") : tr("（休眠静默）", " (sleeping)");
  return `<span class="badge ${isActive ? "badge-bad" : "badge-neutral"}">${esc(label)}${esc(sep)}${esc(tr(`${hrs}h 前${suffix}`, `${hrs}h ago${suffix}`))}</span>`;
}

function aggregateTopicDomainsFromSeries(
  seriesList: AutoCastReconciledSeries[],
  defaultAcctId: string,
): AutoCastTopicDomainSummary[] {
  const map = new Map<
    string,
    AutoCastTopicDomainSummary & { _topics: Set<string>; _vaultBytes: number; _topScore: number }
  >();
  for (const s of seriesList) {
    const domId = (s.topicDomainId || "general_content").trim();
    const domLabel = (s.topicDomainLabel || tr("综合内容专题", "General Content")).trim();
    const domLabelEn = s.topicDomainLabelEn || (domId === "general_content" ? "General Content" : undefined);
    let row = map.get(domId);
    if (!row) {
      row = {
        domainId: domId,
        label: domLabel,
        ...(domLabelEn ? { labelEn: domLabelEn } : {}),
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
        _topics: new Set<string>(),
        _vaultBytes: 0,
        _topScore: -1,
      };
      map.set(domId, row);
    } else if (!row.labelEn && domLabelEn) {
      row.labelEn = domLabelEn;
    }

    const acctId = s.accountId || defaultAcctId;
    if (!row.accountIds.includes(acctId)) row.accountIds.push(acctId);
    const eng = s.engineId || "opl-autocast";
    if (!row.engines.includes(eng)) row.engines.push(eng);
    const mk: AutoCastMediaKind = s.mediaKind || "video";
    if (!row.mediaKinds.includes(mk)) row.mediaKinds.push(mk);
    row._topics.add((s.topicId || s.seriesId).trim());

    const hasDeliv = s.sealedCount > 0 || s.liveVerifiedCount > 0 || s.liveOutdatedCount > 0;
    if (hasDeliv) {
      row.deliveredSeriesCount += 1;
    } else {
      row.planningSeriesCount += 1;
      row.planningEpisodes += s.plannedCount;
    }
    row.plannedEpisodes += s.plannedCount;
    row.sealedEpisodes += s.sealedCount;
    if (s.graduated) row.graduatedSeriesCount += 1;
    row.liveVerifiedEpisodes += s.liveVerifiedCount;
    row.stagedPendingEpisodes += s.stagedPendingCount;
    row.localOnlyEpisodes += s.localOnlyCount;
    row.liveOutdatedEpisodes += s.liveOutdatedCount;
    row._vaultBytes += Number(s.vaultBytes || 0);
    row.views += s.views;
    row.collects += s.collects;
    row.likes += s.likes;
    row.riseFans += s.riseFans;

    const sc = s.views + s.collects * 6 + s.sealedCount;
    if (sc > row._topScore) {
      row._topScore = sc;
      row.topSeriesName = s.displayName;
      row.topSeriesViews = s.views;
    }
  }

  return [...map.values()].map(({ _topics, _vaultBytes, _topScore: _ts, ...rest }) => ({
    ...rest,
    topicCount: _topics.size,
    vaultGib: Math.round((_vaultBytes / 1024 ** 3) * 100) / 100,
    saveRatePct: rest.views > 0 ? Math.round((rest.collects / rest.views) * 10_000) / 100 : 0,
  }));
}

function ensureMatrixView(ac: AutoCastView): AutoCastMatrixView {
  if (ac.matrix && ac.matrix.accounts.length > 0) {
    return ac.matrix;
  }
  const pub = ac.publish;
  const f = ac.funnel;
  const defaultId = pub?.account.accountId || "default";
  const views = pub?.metrics?.totalViews ?? 0;
  const collects = pub?.metrics?.totalCollects ?? 0;
  const likes = pub?.metrics?.totalLikes ?? 0;
  const comments = pub?.metrics?.totalComments ?? 0;
  const shares = pub?.metrics?.totalShares ?? 0;
  const fans = pub?.metrics?.totalRiseFans ?? 0;
  const domains = aggregateTopicDomainsFromSeries(ac.reconciledSeries, defaultId);
  const fallbackAcct: AutoCastAccountSummary = {
    accountId: defaultId,
    displayName: pub?.account.name || tr("默认内容账号", "Primary Account"),
    ...(pub?.account.nameEn ? { displayNameEn: pub.account.nameEn } : {}),
    status: f.sealedEpisodes > 0 || f.liveTotalEpisodes > 0 ? "active" : "planning",
    primaryPlatform: "xiaohongshu",
    secondaryPlatforms: [],
    engines: ["opl-autocast"],
    mediaKinds: ["video"],
    topicDomainCount: domains.length,
    topicCount: ac.reconciledSeries.length || f.totalSeries,
    deliveredSeriesCount: f.totalSeries,
    planningSeriesCount: f.planningSeriesCount ?? 0,
    plannedEpisodes: f.plannedEpisodes + (f.planningEpisodesCount ?? 0),
    sealedEpisodes: f.sealedEpisodes,
    graduatedSeriesCount: f.graduatedSeriesCount,
    liveVerifiedEpisodes: f.liveAlignedEpisodes,
    liveOutdatedEpisodes: f.liveOutdatedEpisodes,
    stagedPendingEpisodes: f.stagedPendingPublishEpisodes,
    localOnlyEpisodes: f.localOnlyEpisodes,
    accountInventoryTotal: pub?.account.inventoryTotal ?? f.liveTotalEpisodes,
    vaultGib: 0,
    runnerState: pub?.runner.state ?? "idle",
    batchLabel: pub?.runner.batchLabel ?? null,
    totalViews: views,
    totalCollects: collects,
    totalLikes: likes,
    totalComments: comments,
    totalShares: shares,
    totalRiseFans: fans,
    saveRatePct: views > 0 ? Math.round((collects / views) * 10_000) / 100 : 0,
  };
  return {
    matrixId: "content-matrix",
    registeredEngines: ["opl-autocast"],
    vault: null,
    accounts: [fallbackAcct],
    topicDomains: domains,
    totalTopicCount: fallbackAcct.topicCount,
  };
}

export function renderAutoCastPage(
  root: HTMLElement,
  data: { generatedAt: string; autoCast: AutoCastView },
  state: AutoCastPageState,
  callbacks: AutoCastRenderCallbacks,
): void {
  const validFilters = new Set<AutoCastSeriesFilter>(["delivered", "all", "backlog", "popular"]);
  if (!validFilters.has(state.filter)) {
    state.filter = "delivered";
  }
  const validTopicSorts = new Set<AutoCastTopicSort>(["inventory", "views", "saves"]);
  const topicSort: AutoCastTopicSort =
    state.topicSort && validTopicSorts.has(state.topicSort) ? state.topicSort : "inventory";

  const ac = data.autoCast;
  const prod = ac.production;
  const pub = ac.publish;
  const matrixView = ensureMatrixView(ac);
  const accounts = matrixView.accounts;
  const defaultAcctId = accounts[0]?.accountId || "default";
  const runnerActive = pub?.runner.state === "running" || pub?.runner.state === "stalled";

  const activeAccountId =
    state.selectedAccountId && accounts.some((a) => a.accountId === state.selectedAccountId)
      ? state.selectedAccountId
      : null;
  if (state.selectedAccountId && !activeAccountId) {
    state.selectedAccountId = null;
  }

  const acctScopedSeries = activeAccountId
    ? ac.reconciledSeries.filter((s) => (s.accountId || defaultAcctId) === activeAccountId)
    : ac.reconciledSeries;

  const topicDomainsForAccount: AutoCastTopicDomainSummary[] = activeAccountId
    ? aggregateTopicDomainsFromSeries(acctScopedSeries, defaultAcctId)
    : matrixView.topicDomains;

  const activeDomainId =
    state.selectedTopicDomainId && topicDomainsForAccount.some((d) => d.domainId === state.selectedTopicDomainId)
      ? state.selectedTopicDomainId
      : null;
  if (state.selectedTopicDomainId && !activeDomainId) {
    state.selectedTopicDomainId = null;
  }

  const selectedAcct = activeAccountId ? accounts.find((a) => a.accountId === activeAccountId) ?? null : null;
  const selectedDomain = activeDomainId
    ? topicDomainsForAccount.find((d) => d.domainId === activeDomainId) ?? null
    : null;

  const dc = matrixView.dashboardContract;
  const panelTitle =
    pickLocale(dc?.panelTitle, dc?.panelTitleEn).trim() ||
    tr("多账号内容产线与分发总控", "Content Matrix Production & Dispatch Control");

  const v3Snap = ac.liveFloor?.v3Snapshot;
  const isV3Mode = Boolean(v3Snap);
  const matrixBadgeHtml =
    prod || pub || isV3Mode
      ? `<span class="badge badge-neutral">${esc(tr(`${accounts.length} 账号 · ${Math.max(matrixView.topicDomains.length, 1)} 主题域`, `${accounts.length} Acct(s) · ${Math.max(matrixView.topicDomains.length, 1)} Domain(s)`))}</span>`
      : "";

  const displayHeadline = ac.headlineEn ? pickLocale(ac.headline, ac.headlineEn) : localizeDynamicText(ac.headline);
  const displaySubheadline = ac.subheadlineEn
    ? pickLocale(ac.subheadline, ac.subheadlineEn)
    : localizeDynamicText(ac.subheadline);
  const statusReasonTooltip = `${displayHeadline} — ${displaySubheadline}`;

  const v3SyncBadgeHtml = (() => {
    const syncSec = ac.liveFloorSyncSeconds ?? null;
    if (syncSec === null) {
      return `<span class="badge badge-neutral">${esc(tr("V4 状态中枢：待同步", "V4 State Hub: pending"))}</span>`;
    }
    const staleLimitSec = Math.max(60, (ac.staleRunningMinutes || 20) * 60);
    const cls = syncSec >= staleLimitSec ? "badge-bad" : syncSec <= 120 ? "badge-ok" : "badge-neutral";
    const ageText =
      syncSec < 60
        ? tr(`${syncSec}s 前`, `${syncSec}s ago`)
        : syncSec < 3600
          ? tr(`${Math.round(syncSec / 60)}m 前`, `${Math.round(syncSec / 60)}m ago`)
          : tr(`${(syncSec / 3600).toFixed(1)}h 前（失联）`, `${(syncSec / 3600).toFixed(1)}h ago (stale)`);
    return `<span class="badge ${cls}">${esc(tr(`V4 状态中枢：${ageText}`, `V4 State Hub: ${ageText}`))}</span>`;
  })();

  const configuredConsoleBaseUrl = readLocalReviewConsoleBaseUrl();
  const reviewSettingsHtml = buildLocalReviewSettingsPanelHtml(Boolean(state.showLocalReviewSettings));
  const overviewHoldsBannerHtml = buildPublishHoldsBannerHtml(v3Snap);

  const headerHtml = `
    <section class="home-page-head">
      <div class="home-page-title-block">
        <div class="region-title-row">
          <h1>${esc(panelTitle)}</h1>
          <span class="badge badge-neutral">${esc(tr("私有空间", "Private Space"))}</span>
          ${matrixBadgeHtml}
          <span class="badge ${badgeClassForState(ac.overallState)}" title="${esc(statusReasonTooltip)}">${esc(pipelineStateLabel(ac.overallState))}</span>
        </div>
        <p class="region-subtitle">${esc(displayHeadline)} — ${esc(displaySubheadline)}</p>
      </div>
      <div class="home-page-actions">
        ${
          isV3Mode
            ? v3SyncBadgeHtml
            : `${syncBadgeHtml(tr("生产车间", "Workshop"), ac.prodSyncMinutes, false)}
        ${syncBadgeHtml(tr("发布工位", "Publish Ops"), ac.pubSyncMinutes, Boolean(runnerActive))}`
        }
        <button type="button" id="ac-toggle-review-settings-btn" class="btn btn-sm ${configuredConsoleBaseUrl ? "btn-toggle-active" : ""}" aria-expanded="${state.showLocalReviewSettings ? "true" : "false"}">${esc(configuredConsoleBaseUrl ? tr("本地审片台 ✓", "Local Review ✓") : tr("本地审片设置", "Local Review Setup"))}</button>
        <button type="button" id="test-autocast-alert-btn" class="btn btn-sm">${esc(tr("测试产线告警", "Test Pipeline Alert"))}</button>
      </div>
    </section>
  `;

  const bindLocalReviewSettingsEvents = () => {
    root.querySelector<HTMLButtonElement>("#ac-toggle-review-settings-btn")?.addEventListener("click", () => {
      state.showLocalReviewSettings = !state.showLocalReviewSettings;
      callbacks.onStateChange();
    });
    root.querySelector<HTMLButtonElement>("#ac-close-review-settings-btn")?.addEventListener("click", () => {
      state.showLocalReviewSettings = false;
      callbacks.onStateChange();
    });
    root.querySelector<HTMLButtonElement>("#ac-fill-loopback-console-btn")?.addEventListener("click", () => {
      const inp = root.querySelector<HTMLInputElement>("#ac-local-console-url-input");
      if (inp) inp.value = DEFAULT_LOOPBACK_CONSOLE_URL;
    });
    const saveUrlFromInput = () => {
      const inp = root.querySelector<HTMLInputElement>("#ac-local-console-url-input");
      if (!inp) return;
      const res = writeLocalReviewConsoleBaseUrl(inp.value);
      if (!res.ok) {
        state.notice = res.errorMessage;
        callbacks.onStateChange();
        return;
      }
      state.notice = res.normalized
        ? tr(`已在本机浏览器启用本地审片台深链（${res.normalized}）`, `Local Review Console enabled in browser (${res.normalized})`)
        : tr("已清除本地审片台地址并隐藏深链入口", "Cleared Local Review Console URL and hid deep-links");
      state.showLocalReviewSettings = false;
      callbacks.onStateChange();
    };
    root.querySelector<HTMLButtonElement>("#ac-save-console-url-btn")?.addEventListener("click", saveUrlFromInput);
    root.querySelector<HTMLInputElement>("#ac-local-console-url-input")?.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        saveUrlFromInput();
      }
    });
    root.querySelector<HTMLButtonElement>("#ac-clear-console-url-btn")?.addEventListener("click", () => {
      writeLocalReviewConsoleBaseUrl("");
      state.notice = tr("已清除本地审片台地址并隐藏深链入口", "Cleared Local Review Console URL and hid deep-links");
      state.showLocalReviewSettings = false;
      callbacks.onStateChange();
    });
  };

  const noticeHtml = state.notice
    ? `<div class="notice-bar home-notice-bar" role="status">${esc(localizeDynamicText(state.notice))}</div>`
    : "";

  if (!prod && !pub && !ac.liveFloor) {
    root.innerHTML = `
      ${headerHtml}
      ${noticeHtml}
      ${reviewSettingsHtml}
      <section class="section-card">
        <h2>${esc(tr("等待产线采集器首次推送", "Awaiting Initial Pipeline Telemetry Push"))}</h2>
        <p class="home-empty-hint">${tr("租户加密接收总线已就绪（<code>/api/ingest/autocast/production</code> 与 <code>/api/ingest/autocast/publish</code>），签发包含 <code>autocast</code> 权限域的 <code>opls_</code> 令牌并推送快照后将自动点亮多账号矩阵。", "Encrypted tenant ingest endpoints (<code>/api/ingest/autocast/production</code> and <code>/api/ingest/autocast/publish</code>) are ready. Issue an <code>opls_</code> token with the <code>autocast</code> scope to light up the multi-account matrix.")}</p>
      </section>
    `;
    root.querySelector<HTMLButtonElement>("#test-autocast-alert-btn")?.addEventListener("click", async (ev) => {
      await callbacks.onTestAlert(ev.currentTarget as HTMLButtonElement);
    });
    bindLocalReviewSettingsEvents();
    return;
  }

  const availablePlugins = listAutoCastViewPlugins();
  const activePlugin = resolveAutoCastViewPlugin(state.viewMode ?? "overview");
  const viewMode: AutoCastViewMode = activePlugin.id;
  const activeStreamsCount = ac.liveFloor?.activeWorkCount ?? (runnerActive ? 1 : 0);
  const sealedCountFmt = ac.funnel.sealedEpisodes.toLocaleString("en-US");
  const resolvePluginGroup = (pl: (typeof availablePlugins)[number]) =>
    pl.group ?? (pl.kind === "iframe" ? "spatial" : "data");
  const modeSwitcherHtml = `
    <div class="ac-mode-bar" role="tablist" aria-label="${esc(tr("矩阵总览、实时产线与空间视图切换", "Overview, Live Pipeline & Spatial View Switcher"))}">
      <div class="ac-mode-tabs">
        ${availablePlugins
          .map((pl, idx) => {
            const isActive = viewMode === pl.id;
            const prevPlugin = idx > 0 ? (availablePlugins[idx - 1] ?? null) : null;
            const needsDivider =
              prevPlugin !== null && resolvePluginGroup(prevPlugin) !== resolvePluginGroup(pl);
            const dividerHtml = needsDivider
              ? `<span class="ac-mode-divider" role="separator" aria-orientation="vertical"></span>`
              : "";
            const liveDot =
              pl.id === "factory"
                ? `<span class="ac-lf-tab-dot ${activeStreamsCount > 0 ? "is-live" : ""}"></span>`
                : "";
            const badgeText =
              pl.id === "overview"
                ? tr(
                    `${sealedCountFmt} 篇`,
                    `${sealedCountFmt} ${ac.funnel.sealedEpisodes === 1 ? "Item" : "Items"}`,
                  )
                : pl.id === "factory"
                  ? activeStreamsCount > 0
                    ? tr(`${activeStreamsCount} 项运行中`, `${activeStreamsCount} Active`)
                    : tr("待命", "Standby")
                  : resolvePluginBadge(pl).trim();
            const extraCls = pl.id === "workshop3d" ? " ac-mode-tab-3d" : pl.id === "pixel" ? " ac-mode-tab-pixel" : "";
            const badgeCls =
              pl.id === "factory"
                ? `ac-mode-badge ${activeStreamsCount > 0 ? "is-live " : ""}tabular`
                : pl.id === "overview"
                  ? "ac-mode-badge tabular"
                  : "ac-mode-badge";
            const badgeHtml = badgeText ? `<span class="${badgeCls}">${esc(badgeText)}</span>` : "";
            return `${dividerHtml}<button type="button" role="tab" class="ac-mode-tab${extraCls} ${isActive ? "is-active" : ""}" data-ac-view-mode="${esc(pl.id)}" aria-selected="${isActive ? "true" : "false"}">
              <span class="ac-mode-tab-label">${liveDot}<span>${esc(resolvePluginLabel(pl))}</span></span>
              ${badgeHtml}
            </button>`;
          })
          .join("")}
      </div>
      <div class="ac-mode-hint">
        ${esc(resolvePluginHint(activePlugin))}
      </div>
    </div>
  `;

  const bindModeSwitchButtons = () => {
    root.querySelectorAll<HTMLButtonElement>("[data-ac-view-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextPlugin = resolveAutoCastViewPlugin(btn.dataset.acViewMode);
        if (nextPlugin.id !== (state.viewMode ?? "overview")) {
          state.viewMode = nextPlugin.id;
          try {
            const nextUrl = new URL(window.location.href);
            if (nextPlugin.queryValue) nextUrl.searchParams.set("view", nextPlugin.queryValue);
            else nextUrl.searchParams.delete("view");
            window.history.replaceState(window.history.state, "", `${nextUrl.pathname}${nextUrl.search}`);
          } catch {
            // Ignore URL sync in headless DOM unit tests
          }
          callbacks.onStateChange();
        }
      });
    });
  };

  const prevTableScrollLefts = Array.from(root.querySelectorAll<HTMLElement>(".ac-table-wrap")).map(
    (el) => el.scrollLeft,
  );
  const restoreTableScrollLefts = () => {
    if (prevTableScrollLefts.length === 0) return;
    root.querySelectorAll<HTMLElement>(".ac-table-wrap").forEach((el, idx) => {
      const saved = prevTableScrollLefts[idx];
      if (typeof saved === "number" && saved > 0) {
        el.scrollLeft = saved;
      }
    });
  };

  const vault = matrixView.vault;
  const dupNotes = pub?.ledgerSummary.dupNotes ?? 0;
  const dupEps = pub?.ledgerSummary.dupEpisodes ?? 0;
  const unresolved = pub?.ledgerSummary.unresolvedTasks ?? 0;
  const alignRate =
    ac.funnel.liveTotalEpisodes > 0
      ? ((ac.funnel.liveAlignedEpisodes / ac.funnel.liveTotalEpisodes) * 100).toFixed(1)
      : "100.0";
  const ledgerHealthy = dupNotes === 0 && dupEps === 0 && unresolved === 0;
  const redlineBannerHtml = isV3Mode
    ? ac.overallState === "outage"
      ? `
      <section class="section-card ac-alert-card" style="margin-bottom:16px" role="alert">
        <div class="section-head">
          <div>
            <h2>${esc(displayHeadline)}</h2>
            <p class="region-subtitle" style="margin:2px 0 0">${esc(displaySubheadline)}</p>
          </div>
          <span class="badge badge-bad">${esc(tr("告警详情", "Alert Detail"))}</span>
        </div>
      </section>
    `
      : ""
    : !ledgerHealthy || ac.overallState === "outage"
      ? `
      <section class="section-card ac-alert-card" style="margin-bottom:16px" role="alert">
        <div class="section-head">
          <div>
            <h2>${esc(
              !ledgerHealthy
                ? tr("台账对账异常待核查", "Ledger Reconciliation Attention Required")
                : displayHeadline,
            )}</h2>
            <p class="region-subtitle" style="margin:2px 0 0">${esc(
              !ledgerHealthy
                ? tr(
                    `触发原因：重复笔记 ${dupNotes} · 重复剧集 ${dupEps} · 待复核任务 ${unresolved} · 当前 SHA 对齐率 ${alignRate}%`,
                    `Trigger: Duplicate notes ${dupNotes} · Duplicate episodes ${dupEps} · Unresolved tasks ${unresolved} · SHA parity ${alignRate}%`,
                  )
                : displaySubheadline,
            )}</p>
          </div>
          <span class="badge badge-bad">${esc(tr("告警详情", "Alert Detail"))}</span>
        </div>
      </section>
    `
      : "";

  if (activePlugin.kind === "iframe" && activePlugin.entry) {
    let passDemo = false;
    try {
      passDemo = new URLSearchParams(window.location.search).get("demo") === "1";
    } catch {
      passDemo = false;
    }
    const sep = activePlugin.entry.includes("?") ? "&" : "?";
    const iframeSrc = passDemo
      ? `${activePlugin.entry}${sep}embed=1&demo=1`
      : `${activePlugin.entry}${sep}embed=1`;
    const pluginLabel = resolvePluginLabel(activePlugin);
    root.innerHTML = [
      headerHtml,
      noticeHtml,
      reviewSettingsHtml,
      modeSwitcherHtml,
      redlineBannerHtml,
      `<section class="section-card ac-3d-stage-card" aria-label="${esc(pluginLabel)}">
        <iframe
          class="ac-3d-iframe"
          data-ac-view-plugin="${esc(activePlugin.id)}"
          src="${esc(iframeSrc)}"
          title="${esc(`AutoCast ${pluginLabel}`)}"
          allow="fullscreen"
          loading="eager"
        ></iframe>
      </section>`,
    ].join("");
    root.querySelector<HTMLButtonElement>("#test-autocast-alert-btn")?.addEventListener("click", async (ev) => {
      await callbacks.onTestAlert(ev.currentTarget as HTMLButtonElement);
    });
    bindLocalReviewSettingsEvents();
    bindModeSwitchButtons();
    return;
  }

  if (viewMode === "factory") {
    root.innerHTML = [
      headerHtml,
      noticeHtml,
      reviewSettingsHtml,
      modeSwitcherHtml,
      redlineBannerHtml,
      buildAutoCastLiveFloorHtml(ac, state),
    ].join("");
    restoreTableScrollLefts();
    root.querySelector<HTMLButtonElement>("#test-autocast-alert-btn")?.addEventListener("click", async (ev) => {
      await callbacks.onTestAlert(ev.currentTarget as HTMLButtonElement);
    });
    bindLocalReviewSettingsEvents();
    bindModeSwitchButtons();
    bindAutoCastLiveFloorEvents(root, state, callbacks);
    return;
  }

  // Quick Cognitive Navigation & Essential Infrastructure Bar (replaces raw engine registry dump)
  const quickNavHtml = (() => {
    const vaultLabel = formatVaultCapacityText(vault);
    const vaultPill = vaultLabel ? `<span class="ac-arch-chip tabular">${esc(vaultLabel)}</span>` : "";
    const parityPill = isV3Mode && v3Snap
      ? `<span class="ac-arch-chip ${v3Snap.invariants_ok ? "is-healthy" : "is-warn"} tabular">${esc(
          v3Snap.invariants_ok
            ? tr(
                `V4 守恒恒等 · ${v3Snap.conservation_check.aligned_count}/${v3Snap.conservation_check.total_active} 已对齐`,
                `V4 Conserved · ${v3Snap.conservation_check.aligned_count}/${v3Snap.conservation_check.total_active} Aligned`,
              )
            : tr("V4 守恒不变量异常", "V4 Invariant Drift"),
        )}</span>`
      : `<span class="ac-arch-chip ${ledgerHealthy ? "is-healthy" : "is-warn"} tabular">${esc(
          ledgerHealthy
            ? tr(`三方 SHA 对账 ${alignRate}% · 零冲突`, `Tri-Party SHA ${alignRate}% · 0 Conflicts`)
            : tr(`台账告警：重复 ${dupNotes + dupEps} · 待核 ${unresolved}`, `Ledger Alert: ${dupNotes + dupEps} Dup · ${unresolved} Open`),
        )}</span>`;
    return `
      <nav class="ac-nav-strip" aria-label="${esc(tr("大屏分区快速定位与基础设施水位", "Section Quick Jump & Infrastructure Summary"))}">
        <div class="ac-jump-links">
          <span class="ac-jump-label">${esc(tr("快速定位：", "Jump to:"))}</span>
          <a href="#ac-sec-kpis" class="ac-jump-pill" data-ac-jump="ac-sec-kpis">${esc(tr("核心水位", "Core KPIs"))}</a>
          <a href="#ac-sec-accounts" class="ac-jump-pill" data-ac-jump="ac-sec-accounts">${esc(tr("账号矩阵", "Accounts"))}</a>
          <a href="#ac-sec-lanes" class="ac-jump-pill" data-ac-jump="ac-sec-lanes">${esc(tr("车间与发布", "Workshops & Ops"))}</a>
          <a href="#ac-sec-series" class="ac-jump-pill" data-ac-jump="ac-sec-series">${esc(tr("专题对账", "Series Audit"))}</a>
          <a href="#ac-sec-topics" class="ac-jump-pill" data-ac-jump="ac-sec-topics">${esc(tr("主题分布", "Topic Domains"))}</a>
          <a href="#ac-sec-traffic" class="ac-jump-pill" data-ac-jump="ac-sec-traffic">${esc(tr("热门流量榜", "Top Traffic"))}</a>
        </div>
        <div class="ac-arch-group">
          ${vaultPill}
          ${parityPill}
        </div>
      </nav>
    `;
  })();

  // Active Scope Banner (when Account or Topic Domain filter is active)
  const scopeBannerHtml =
    selectedAcct || selectedDomain
      ? `
      <div class="ac-scope-banner" role="region" aria-label="${esc(tr("当前矩阵筛选范围", "Active Matrix Filter Scope"))}">
        <div class="ac-scope-tags">
          <strong>${esc(tr("当前筛选视角：", "Active Scope:"))}</strong>
          ${
            selectedAcct
              ? `<span class="badge badge-ok">${esc(tr("账号：", "Account: "))}${esc(pickLocale(selectedAcct.displayName, selectedAcct.displayNameEn))}</span>${selectedAcct.workshopId ? `<span class="badge badge-neutral mono">${esc(selectedAcct.workshopId)}</span>` : ""}${selectedAcct.publishStationId ? `<span class="badge badge-neutral mono">${esc(selectedAcct.publishStationId)}</span>` : ""}`
              : ""
          }
          ${
            selectedDomain
              ? `<span class="badge badge-ok">${esc(tr("主题域：", "Topic Domain: "))}${esc(pickLocale(selectedDomain.label, selectedDomain.labelEn))}</span>`
              : ""
          }
        </div>
        <div class="ac-scope-tags">
          ${
            selectedDomain
              ? `<button type="button" id="ac-clear-domain-btn" class="btn btn-sm">${esc(tr("清除主题筛选", "Clear Topic"))}</button>`
              : ""
          }
          <button type="button" id="ac-reset-scope-btn" class="btn btn-sm">${esc(tr("返回全域总览", "Reset All Scopes"))}</button>
        </div>
      </div>
    `
      : "";

  // 1. Scoped KPI Funnel computation (Top Section #ac-sec-kpis)
  const allAccountsViews = accounts.reduce((acc, a) => acc + a.totalViews, 0);
  const allAccountsCollects = accounts.reduce((acc, a) => acc + a.totalCollects, 0);
  const allAccountsLikes = accounts.reduce((acc, a) => acc + a.totalLikes, 0);
  const allAccountsFans = accounts.reduce((acc, a) => acc + a.totalRiseFans, 0);
  const allAccountsInventoryNotes = accounts.reduce((acc, a) => acc + a.accountInventoryTotal, 0);

  const scopedMetrics = (() => {
    if (selectedDomain) {
      return {
        totalSeries: selectedDomain.deliveredSeriesCount,
        graduatedSeriesCount: selectedDomain.graduatedSeriesCount,
        planningSeries: selectedDomain.planningSeriesCount,
        planningEps: selectedDomain.planningEpisodes,
        plannedEpisodes: selectedDomain.plannedEpisodes - selectedDomain.planningEpisodes,
        sealedEpisodes: selectedDomain.sealedEpisodes,
        liveTotalEpisodes: selectedDomain.liveVerifiedEpisodes + selectedDomain.liveOutdatedEpisodes,
        liveAlignedEpisodes: selectedDomain.liveVerifiedEpisodes,
        liveOutdatedEpisodes: selectedDomain.liveOutdatedEpisodes,
        stagedPendingPublishEpisodes: selectedDomain.stagedPendingEpisodes,
        localOnlyEpisodes: selectedDomain.localOnlyEpisodes,
        inventoryNotesTotal: selectedDomain.liveVerifiedEpisodes + selectedDomain.liveOutdatedEpisodes,
        scopeBadgeLabel: pickLocale(selectedDomain.label, selectedDomain.labelEn),
        totalViews: selectedDomain.views,
        totalCollects: selectedDomain.collects,
        totalLikes: selectedDomain.likes,
        totalRiseFans: selectedDomain.riseFans,
      };
    }
    if (selectedAcct) {
      return {
        totalSeries: selectedAcct.deliveredSeriesCount,
        graduatedSeriesCount: selectedAcct.graduatedSeriesCount,
        planningSeries: selectedAcct.planningSeriesCount,
        planningEps: Math.max(0, selectedAcct.plannedEpisodes - selectedAcct.sealedEpisodes),
        plannedEpisodes: selectedAcct.sealedEpisodes || selectedAcct.plannedEpisodes,
        sealedEpisodes: selectedAcct.sealedEpisodes,
        liveTotalEpisodes: selectedAcct.liveVerifiedEpisodes + selectedAcct.liveOutdatedEpisodes,
        liveAlignedEpisodes: selectedAcct.liveVerifiedEpisodes,
        liveOutdatedEpisodes: selectedAcct.liveOutdatedEpisodes,
        stagedPendingPublishEpisodes: selectedAcct.stagedPendingEpisodes,
        localOnlyEpisodes: selectedAcct.localOnlyEpisodes,
        inventoryNotesTotal: selectedAcct.accountInventoryTotal,
        scopeBadgeLabel: pickLocale(selectedAcct.displayName, selectedAcct.displayNameEn),
        totalViews: selectedAcct.totalViews,
        totalCollects: selectedAcct.totalCollects,
        totalLikes: selectedAcct.totalLikes,
        totalRiseFans: selectedAcct.totalRiseFans,
      };
    }
    const f = ac.funnel;
    const mViews = allAccountsViews > 0 ? allAccountsViews : (pub?.metrics?.totalViews ?? 0);
    const mCollects = allAccountsCollects > 0 ? allAccountsCollects : (pub?.metrics?.totalCollects ?? 0);
    const mLikes = allAccountsLikes > 0 ? allAccountsLikes : (pub?.metrics?.totalLikes ?? 0);
    const mFans = allAccountsFans > 0 ? allAccountsFans : (pub?.metrics?.totalRiseFans ?? 0);
    const invNotes =
      allAccountsInventoryNotes > 0 ? allAccountsInventoryNotes : (pub?.account.inventoryTotal ?? 0);
    return {
      totalSeries: f.totalSeries,
      graduatedSeriesCount: f.graduatedSeriesCount,
      planningSeries: f.planningSeriesCount ?? 0,
      planningEps: f.planningEpisodesCount ?? 0,
      plannedEpisodes: f.plannedEpisodes,
      sealedEpisodes: f.sealedEpisodes,
      liveTotalEpisodes: f.liveTotalEpisodes,
      liveAlignedEpisodes: f.liveAlignedEpisodes,
      liveOutdatedEpisodes: f.liveOutdatedEpisodes,
      stagedPendingPublishEpisodes: f.stagedPendingPublishEpisodes,
      localOnlyEpisodes: f.localOnlyEpisodes,
      inventoryNotesTotal: invNotes,
      scopeBadgeLabel:
        accounts.length > 1
          ? tr(`${accounts.length} 个矩阵账号合计`, `${accounts.length} Matrix Accounts`)
          : pickLocale(accounts[0]?.displayName, accounts[0]?.displayNameEn) || tr("创作者账号", "Creator Account"),
      totalViews: mViews,
      totalCollects: mCollects,
      totalLikes: mLikes,
      totalRiseFans: mFans,
    };
  })();

  const totalBase = Math.max(
    scopedMetrics.plannedEpisodes,
    scopedMetrics.sealedEpisodes,
    scopedMetrics.liveTotalEpisodes,
    1,
  );
  const pctVerified = Math.min(100, (scopedMetrics.liveAlignedEpisodes / totalBase) * 100);
  const pctOutdated = Math.min(100 - pctVerified, (scopedMetrics.liveOutdatedEpisodes / totalBase) * 100);
  const pctStaged = Math.min(
    100 - pctVerified - pctOutdated,
    (scopedMetrics.stagedPendingPublishEpisodes / totalBase) * 100,
  );
  const pctLocal = Math.min(
    100 - pctVerified - pctOutdated - pctStaged,
    (scopedMetrics.localOnlyEpisodes / totalBase) * 100,
  );
  const pendingNewTotal = scopedMetrics.stagedPendingPublishEpisodes + scopedMetrics.localOnlyEpisodes;
  const backlogTotal = pendingNewTotal + scopedMetrics.liveOutdatedEpisodes;
  const saveRatePct =
    scopedMetrics.totalViews > 0
      ? `${((scopedMetrics.totalCollects / scopedMetrics.totalViews) * 100).toFixed(2)}%`
      : "--";

  const card4ScopeSuffix = (() => {
    if (selectedDomain) return "";
    if (selectedAcct) {
      const platEntries = Object.entries(selectedAcct.byPlatform || {}).filter(([, pm]) => pm.totalViews > 0 || pm.accountInventoryTotal > 0);
      if (platEntries.length <= 1) return "";
      const parts = platEntries.map(([pk, pm]) => `${formatPlatformLabel(pk)} ${fmtCompactNum(pm.totalViews)}`);
      return ` · ${parts.join(" / ")}`;
    }
    const metricAccts = accounts.filter((a) => a.totalViews > 0 || a.totalCollects > 0);
    const platSet = new Set<string>();
    for (const a of metricAccts.length > 0 ? metricAccts : accounts) {
      const bpKeys = Object.entries(a.byPlatform || {})
        .filter(([, pm]) => pm.totalViews > 0 || pm.accountInventoryTotal > 0)
        .map(([pk]) => pk);
      if (bpKeys.length > 0) {
        for (const pk of bpKeys) platSet.add(pk);
      } else if (a.primaryPlatform) {
        platSet.add(a.primaryPlatform);
      }
    }
    if (metricAccts.length <= 1 && platSet.size <= 1) return "";
    const platLabel = [...platSet].map((p) => formatPlatformLabel(p)).join("+");
    return tr(
      ` · ${metricAccts.length || accounts.length}号·${platLabel}`,
      ` · ${metricAccts.length || accounts.length} accts · ${platLabel}`,
    );
  })();

  const card4AccountsTooltip = !selectedDomain && !selectedAcct && accounts.length > 1
    ? accounts
        .filter((a) => a.totalViews > 0 || a.accountInventoryTotal > 0)
        .map((a) => `${pickLocale(a.displayName, a.displayNameEn)}: ${fmtCompactNum(a.totalViews)}`)
        .join(" · ")
    : "";

  const vaultSubSuffix =
    vault && !selectedDomain
      ? typeof vault.freeTib === "number"
        ? tr(
            ` · 金库 ${(selectedAcct ? selectedAcct.vaultGib : vault.totalVaultGib).toFixed(2)} GiB（余 ${vault.freeTib.toFixed(1)} TiB）`,
            ` · Vault ${(selectedAcct ? selectedAcct.vaultGib : vault.totalVaultGib).toFixed(2)} GiB (${vault.freeTib.toFixed(1)} TiB free)`,
          )
        : tr(
            ` · 金库 ${(selectedAcct ? selectedAcct.vaultGib : vault.totalVaultGib).toFixed(2)} GiB`,
            ` · Vault ${(selectedAcct ? selectedAcct.vaultGib : vault.totalVaultGib).toFixed(2)} GiB`,
          )
      : "";

  const funnelHtml = `
    <section id="ac-sec-kpis" class="ac-funnel-grid" aria-label="${esc(tr("矩阵产线漏斗与交付水位", "Matrix Delivery & Playback Funnel"))}">
      <div class="ac-kpi-card">
        <div class="ac-kpi-head">
          <span>${esc(tr("1 · 已封存母版库存", "1 · Sealed Master Inventory"))}</span>
          <span class="badge ${prod?.summary.catalogCheckOk !== false ? "badge-ok" : "badge-warn"}">${esc(prod?.summary.catalogCheckOk !== false ? tr("金库 0 缺漏", "0 Missing Files") : tr("交付待核", "Verify Package"))}</span>
        </div>
        <div class="ac-kpi-val tabular">${scopedMetrics.sealedEpisodes}<small>${esc(tr(`篇 / ${scopedMetrics.totalSeries} 专题`, ` items / ${scopedMetrics.totalSeries} series`))}</small></div>
        <div class="ac-kpi-sub">${tr(`已完结上线 <strong>${scopedMetrics.graduatedSeriesCount}/${scopedMetrics.totalSeries}</strong> 专题`, `Graduated live: <strong>${scopedMetrics.graduatedSeriesCount}/${scopedMetrics.totalSeries}</strong> series`)}${esc(vaultSubSuffix)}</div>
        <div class="ac-progress-track">
          <div class="ac-progress-seg ac-seg-verified" style="width:${Math.min(100, (scopedMetrics.sealedEpisodes / totalBase) * 100).toFixed(1)}%"></div>
        </div>
      </div>

      <div class="ac-kpi-card">
        <div class="ac-kpi-head">
          <span>${esc(tr("2 · 线上核验对齐", "2 · Live Verified Parity"))}</span>
          <span class="badge ${scopedMetrics.liveTotalEpisodes >= scopedMetrics.sealedEpisodes && scopedMetrics.sealedEpisodes > 0 ? "badge-ok" : "badge-neutral"}">${esc(scopedMetrics.scopeBadgeLabel)}</span>
        </div>
        <div class="ac-kpi-val tabular">${scopedMetrics.liveTotalEpisodes}<small>${esc(tr(`篇 / ${scopedMetrics.totalSeries} 专题`, ` items / ${scopedMetrics.totalSeries} series`))}</small></div>
        <div class="ac-kpi-sub">${tr(`母版指纹一致 <strong>${scopedMetrics.liveAlignedEpisodes}</strong> 篇 · 账号笔记 ${scopedMetrics.inventoryNotesTotal > 0 ? scopedMetrics.inventoryNotesTotal : "--"} 条`, `SHA-256 matched: <strong>${scopedMetrics.liveAlignedEpisodes}</strong> items · Total ${scopedMetrics.inventoryNotesTotal > 0 ? scopedMetrics.inventoryNotesTotal : "--"} notes`)}</div>
        <div class="ac-progress-track">
          <div class="ac-progress-seg ac-seg-verified" style="width:${pctVerified.toFixed(1)}%"></div>
          <div class="ac-progress-seg ac-seg-outdated" style="width:${pctOutdated.toFixed(1)}%"></div>
          <div class="ac-progress-seg ac-seg-staged" style="width:${pctStaged.toFixed(1)}%"></div>
          <div class="ac-progress-seg ac-seg-local" style="width:${pctLocal.toFixed(1)}%"></div>
        </div>
      </div>

      <div class="ac-kpi-card">
        <div class="ac-kpi-head">
          <span>${esc(tr("3 · 待发队列与在研", "3 · Backlog & R&D Pipeline"))}</span>
          <span class="badge ${backlogTotal === 0 ? "badge-ok" : "badge-warn"}">${esc(backlogTotal === 0 ? tr("存量 100% 对齐", "100% Synced") : tr(`${backlogTotal} 篇待推进`, `${backlogTotal} queued`))}</span>
        </div>
        <div class="ac-kpi-val tabular">${pendingNewTotal}<small>${esc(tr("待首发", " queued"))}</small>${scopedMetrics.liveOutdatedEpisodes > 0 ? ` + ${scopedMetrics.liveOutdatedEpisodes}<small>${esc(tr("待更新", " rev"))}</small>` : ` · ${scopedMetrics.planningEps}<small>${esc(tr("篇在研", " in R&D"))}</small>`}</div>
        <div class="ac-kpi-sub">${esc(tr(`金库待发 ${scopedMetrics.stagedPendingPublishEpisodes} 篇 · 待同步 ${scopedMetrics.localOnlyEpisodes} 篇${scopedMetrics.planningSeries > 0 ? ` · 新规划 ${scopedMetrics.planningSeries} 专题` : ""}`, `Vault staged ${scopedMetrics.stagedPendingPublishEpisodes} · Unsynced ${scopedMetrics.localOnlyEpisodes}${scopedMetrics.planningSeries > 0 ? ` · Planning ${scopedMetrics.planningSeries} series` : ""}`))}</div>
        <div class="ac-progress-track">
          <div class="ac-progress-seg ac-seg-verified" style="width:${backlogTotal === 0 && scopedMetrics.sealedEpisodes > 0 ? "100" : "0"}%"></div>
          <div class="ac-progress-seg ac-seg-staged" style="width:${backlogTotal > 0 ? ((scopedMetrics.stagedPendingPublishEpisodes / backlogTotal) * 100).toFixed(1) : "0"}%"></div>
          <div class="ac-progress-seg ac-seg-local" style="width:${backlogTotal > 0 ? ((scopedMetrics.localOnlyEpisodes / backlogTotal) * 100).toFixed(1) : "0"}%"></div>
          <div class="ac-progress-seg ac-seg-outdated" style="width:${backlogTotal > 0 ? ((scopedMetrics.liveOutdatedEpisodes / backlogTotal) * 100).toFixed(1) : "0"}%"></div>
        </div>
      </div>

      <div class="ac-kpi-card"${card4AccountsTooltip ? ` title="${esc(card4AccountsTooltip)}"` : ""}>
        <div class="ac-kpi-head">
          <span>${esc(tr("4 · 播放与收藏转化", "4 · Views & Save Conversion"))}</span>
          <span class="badge badge-ok">${esc(tr(`播藏率 ${saveRatePct}`, `Save Rate ${saveRatePct}`))}</span>
        </div>
        <div class="ac-kpi-val tabular">${scopedMetrics.totalViews > 0 ? fmtCompactNum(scopedMetrics.totalViews) : "--"}<small>${esc(tr("播放", " views"))}</small></div>
        <div class="ac-kpi-sub">${tr(`累计收藏 <strong>${scopedMetrics.totalCollects > 0 ? fmtCompactNum(scopedMetrics.totalCollects) : "--"}</strong> · 点赞 <strong>${scopedMetrics.totalLikes > 0 ? fmtCompactNum(scopedMetrics.totalLikes) : "--"}</strong>`, `Total saves <strong>${scopedMetrics.totalCollects > 0 ? fmtCompactNum(scopedMetrics.totalCollects) : "--"}</strong> · Likes <strong>${scopedMetrics.totalLikes > 0 ? fmtCompactNum(scopedMetrics.totalLikes) : "--"}</strong>`)}${esc(card4ScopeSuffix)}</div>
        <div class="ac-progress-track">
          <div class="ac-progress-seg ac-seg-verified" style="width:${scopedMetrics.totalViews > 0 ? "100" : "0"}%"></div>
        </div>
      </div>
    </section>
  `;

  // 2. Account Matrix Section (#ac-sec-accounts — 5-Row Subgrid Aligned Cards)
  const accountScopePillsHtml = `
    <div class="ac-filter-pills" role="tablist" aria-label="${esc(tr("账号矩阵视角切换", "Account Matrix Scope"))}">
      <button type="button" class="btn btn-sm ${!activeAccountId ? "btn-toggle-active" : ""}" data-ac-acct="">${esc(tr(`全部账号 (${accounts.length})`, `All Accounts (${accounts.length})`))}</button>
      ${accounts
        .map((a) => {
          const aName = pickLocale(a.displayName, a.displayNameEn);
          const countHint =
            a.sealedEpisodes > 0
              ? tr(`${a.sealedEpisodes}篇`, `${a.sealedEpisodes} items`)
              : tr(`筹备${a.plannedEpisodes}篇`, `Plan ${a.plannedEpisodes}`);
          return `<button type="button" class="btn btn-sm ${activeAccountId === a.accountId ? "btn-toggle-active" : ""}" data-ac-acct="${esc(a.accountId)}">${esc(aName)} <span class="mono" style="opacity:0.75">(${esc(countHint)})</span></button>`;
        })
        .join("")}
    </div>
  `;

  const accountCardsHtml = accounts
    .map((a) => {
      const aName = pickLocale(a.displayName, a.displayNameEn);
      const stMeta = formatAccountStatusBadge(a);
      const isSelected = activeAccountId === a.accountId;
      const platforms = [a.primaryPlatform, ...(a.secondaryPlatforms || [])]
        .filter(Boolean)
        .map((p) => formatPlatformLabel(p))
        .join(" / ");
      const profileCells = resolveAccountStandardProfile(a);
      const baseEps = Math.max(a.plannedEpisodes, a.sealedEpisodes, a.liveVerifiedEpisodes, 1);
      const wLive = Math.min(100, (a.liveVerifiedEpisodes / baseEps) * 100);
      const wStaged = Math.min(100 - wLive, (a.stagedPendingEpisodes / baseEps) * 100);
      const wLocal = Math.min(100 - wLive - wStaged, (a.localOnlyEpisodes / baseEps) * 100);
      const wPlan = Math.max(0, 100 - wLive - wStaged - wLocal);

      const invHeadline =
        a.sealedEpisodes > 0
          ? `${a.sealedEpisodes} ${tr(`篇 / ${a.deliveredSeriesCount} 专题`, `items / ${a.deliveredSeriesCount} sr`)}`
          : tr(`规划 ${a.planningSeriesCount} 专题 (${a.plannedEpisodes} 篇)`, `Plan ${a.planningSeriesCount} sr (${a.plannedEpisodes} items)`);
      const liveHeadline =
        a.liveVerifiedEpisodes > 0 || a.sealedEpisodes > 0
          ? `${a.liveVerifiedEpisodes}/${a.sealedEpisodes || a.plannedEpisodes}`
          : tr("待首批投产", "Pre-launch");

      const attrsGridHtml = `<div class="ac-attr-grid">${profileCells
        .map(
          (attr) => `<div class="ac-attr-item" data-attr-key="${esc(attr.key)}">
            <span class="ac-attr-k">${esc(pickLocale(attr.label, attr.labelEn))}</span>
            <span class="ac-attr-v">${esc(pickLocale(attr.value, attr.valueEn))}</span>
          </div>`,
        )
        .join("")}</div>`;

      const scopeSummaryTag =
        a.vaultGib > 0
          ? tr(`${a.topicDomainCount} 主题域 · ${a.topicCount} 选题 · ${a.vaultGib.toFixed(2)} GiB`, `${a.topicDomainCount} Domains · ${a.topicCount} Topics · ${a.vaultGib.toFixed(2)} GiB`)
          : tr(`${a.topicDomainCount} 主题域 · ${a.topicCount} 选题`, `${a.topicDomainCount} Domains · ${a.topicCount} Topics`);

      return `
        <article role="button" tabindex="0" class="ac-account-card ${isSelected ? "is-selected" : ""}" data-ac-acct-card="${esc(a.accountId)}" aria-pressed="${isSelected ? "true" : "false"}">
          <div class="ac-account-head">
            <div class="ac-account-head-main">
              <div class="ac-account-title">${esc(aName)}</div>
              <div class="ac-account-meta">${esc(platforms)}</div>
            </div>
            <span class="badge ${stMeta.cls}">${esc(stMeta.label)}</span>
          </div>

          <div class="ac-account-tags">
            ${
              a.workshopId
                ? `<span class="ac-mini-tag is-workshop">${esc(a.workshopName ? `${a.workshopId} · ${pickLocale(a.workshopName, a.workshopNameEn)}` : a.workshopId)}</span>`
                : ""
            }
            ${
              a.publishStationId
                ? `<span class="ac-mini-tag is-station">${esc(a.publishStationName ? `${a.publishStationId} · ${pickLocale(a.publishStationName, a.publishStationNameEn)}` : a.publishStationId)}</span>`
                : ""
            }
            <span class="ac-mini-tag tabular">${esc(scopeSummaryTag)}</span>
          </div>

          ${attrsGridHtml}

          <div class="ac-progress-track" title="${esc(tr(`线上核验 ${a.liveVerifiedEpisodes} · 待发 ${a.stagedPendingEpisodes + a.localOnlyEpisodes}`, `Live ${a.liveVerifiedEpisodes} · Queued ${a.stagedPendingEpisodes + a.localOnlyEpisodes}`))}">
            <div class="ac-progress-seg ac-seg-verified" style="width:${wLive.toFixed(1)}%"></div>
            <div class="ac-progress-seg ac-seg-staged" style="width:${wStaged.toFixed(1)}%"></div>
            <div class="ac-progress-seg ac-seg-local" style="width:${wLocal.toFixed(1)}%"></div>
            <div class="ac-progress-seg ac-seg-planned" style="width:${a.sealedEpisodes === 0 ? wPlan.toFixed(1) : "0"}%"></div>
          </div>

          <div class="ac-account-metrics">
            <div class="ac-acct-stat">
              <div class="k">${esc(tr("封存 / 规划", "Sealed / Planned"))}</div>
              <div class="v tabular">${esc(invHeadline)}</div>
            </div>
            <div class="ac-acct-stat">
              <div class="k">${esc(tr("线上对齐", "Live Parity"))}</div>
              <div class="v tabular">${esc(liveHeadline)}</div>
            </div>
            <div class="ac-acct-stat"${a.byPlatform && Object.keys(a.byPlatform).length > 1 ? ` title="${esc(Object.entries(a.byPlatform).map(([pk, pm]) => `${formatPlatformLabel(pk)} ${fmtCompactNum(pm.totalViews)}`).join(" · "))}"` : ""}>
              <div class="k">${esc(tr("累计播放", "Total Views"))}</div>
              <div class="v tabular">${a.totalViews > 0 ? fmtCompactNum(a.totalViews) : "--"}</div>
            </div>
            <div class="ac-acct-stat">
              <div class="k">${esc(tr("收藏 / 播藏率", "Saves / Rate"))}</div>
              <div class="v tabular">${a.totalCollects > 0 ? `${fmtCompactNum(a.totalCollects)} (${a.saveRatePct.toFixed(2)}%)` : "--"}</div>
            </div>
          </div>
        </article>
      `;
    })
    .join("");

  const accountGridColsClass = accounts.length === 3 ? "is-tri-grid" : "";
  const accountMatrixSectionHtml = `
    <section id="ac-sec-accounts" class="section-card" style="margin-bottom:16px" aria-label="${esc(tr("矩阵账号与产线绑定总览", "Account Matrix & Pipeline Bindings"))}">
      <div class="section-head">
        <div>
          <h2>${esc(tr("账号矩阵与产线绑定", "Account Matrix & Pipeline Bindings"))}</h2>
          <p class="region-subtitle" style="margin:2px 0 0">${esc(tr("统一 2.5D 立体剪纸制式，仅区分专属主讲形象、音色与受众领域；点击任意账号卡可联动筛选全局", "Unified 2.5D papercut standard differing only by host persona, voice, and audience focus; click any card to filter"))}</p>
        </div>
        ${accountScopePillsHtml}
      </div>
      <div class="ac-account-grid ${accountGridColsClass}">${accountCardsHtml}</div>
    </section>
  `;

  // 3. Symmetric Operational Lanes (#ac-sec-lanes: Production Workshops vs Publish Dispatch Stations — 4-Row Subgrid)
  const globalPlanningSeries = ac.funnel.planningSeriesCount ?? 0;
  const globalPlanningEps = ac.funnel.planningEpisodesCount ?? 0;

  const prodLaneHtml = (() => {
    if (!prod && ac.v3Lanes?.workshop) {
      const vw = ac.v3Lanes.workshop;
      const workshopsList = matrixView.workshops ?? [];
      const acctByIdMap = new Map(accounts.map((a) => [a.accountId, a]));
      const workshopBaysHtml =
        workshopsList.length > 0
          ? `<div class="ac-bays-grid" aria-label="${esc(tr("生产车间工位阵列", "Production Workshop Bays"))}">${workshopsList
              .map((ws) => {
                const wsAccts = ws.accountIds
                  .map((aid) => acctByIdMap.get(aid))
                  .filter((x): x is AutoCastAccountSummary => Boolean(x));
                const wsSealed = wsAccts.reduce((s, a) => s + a.sealedEpisodes, 0);
                const wsAcctLabel = wsAccts.map((a) => pickLocale(a.displayName, a.displayNameEn)).join(" + ");
                return `<div class="ac-bay-card">
                  <div class="ac-bay-top">
                    <span class="ac-bay-code">${esc(ws.workshopId)}</span>
                    <span class="ac-mini-tag">${esc(tr("常态运行", "Active"))}</span>
                  </div>
                  <div class="ac-bay-name">${esc(pickLocale(ws.name, ws.nameEn))}</div>
                  <div class="ac-bay-meta">${esc(wsAcctLabel ? `${wsAcctLabel} · ${tr(`封存 ${wsSealed} 篇`, `Sealed ${wsSealed}`)}` : tr("通用待命", "Ready"))}</div>
                </div>`;
              })
              .join("")}</div>`
          : `<div class="ac-bays-empty"></div>`;
      const vaultGateText =
        vault && typeof vault.freeTib === "number"
          ? typeof vault.totalTib === "number"
            ? tr(`余 ${vault.freeTib.toFixed(1)} / ${vault.totalTib.toFixed(1)} TiB`, `${vault.freeTib.toFixed(1)} / ${vault.totalTib.toFixed(1)} TiB free`)
            : tr(`余 ${vault.freeTib.toFixed(1)} TiB`, `${vault.freeTib.toFixed(1)} TiB free`)
          : vault
            ? tr(`已占 ${vault.totalVaultGib.toFixed(2)} GiB`, `${vault.totalVaultGib.toFixed(2)} GiB used`)
            : "--";
      return `
        <div class="ac-lane-card">
          <div class="ac-lane-header">
            <div>
              <h2 class="ac-lane-title">
                <span class="status-dot status-${vw.online ? "operational" : "degraded"}"></span>
                <span>${esc(tr("多车间生产总控集群", "Multi-Workshop Production Cluster"))} · V4</span>
              </h2>
              <p class="ac-lane-sub">${esc(tr("实时集群槽位汇总 · NAS 单副本母版金库交接", "Live cluster slots · NAS single-master vault handoff"))}</p>
            </div>
            <div class="ac-lane-head-actions">
              <button type="button" class="btn btn-sm" data-ac-view-mode="factory">${esc(tr("实时流水线 →", "Live Floor →"))}</button>
              <span class="badge ${vw.online ? "badge-ok" : "badge-warn"} tabular">${esc(tr(`${vw.activeNodes}/${vw.totalNodes} 节点在线`, `${vw.activeNodes}/${vw.totalNodes} Online`))}</span>
            </div>
          </div>
          ${workshopBaysHtml}
          <div class="ac-runner-box ${vw.busyRenderSlots + vw.busyVoiceSlots > 0 ? "is-running" : ""}">
            <div class="ac-runner-top">
              <span class="ac-runner-title">${esc(pickLocale(vw.latestSummary, vw.latestSummaryEn))}</span>
              <span class="badge badge-ok tabular">${esc(tr(`渲染 ${vw.busyRenderSlots}/${vw.totalRenderSlots} · 配音 ${vw.busyVoiceSlots}/${vw.totalVoiceSlots}`, `Render ${vw.busyRenderSlots}/${vw.totalRenderSlots} · Voice ${vw.busyVoiceSlots}/${vw.totalVoiceSlots}`))}</span>
            </div>
            <div class="ac-kpi-sub">
              ${tr(`已封存 <strong>${ac.funnel.totalSeries} 专题 / ${ac.funnel.sealedEpisodes} 篇</strong>`, `Sealed: <strong>${ac.funnel.totalSeries} series / ${ac.funnel.sealedEpisodes} items</strong>`)}
              ${typeof vw.qaAvg === "number" ? tr(` · 质检均分 <strong>${vw.qaAvg.toFixed(1)} / 50</strong>`, ` · QA avg <strong>${vw.qaAvg.toFixed(1)} / 50</strong>`) : ""}
            </div>
          </div>
          <div class="ac-gates-grid">
            <div class="ac-gate-pill ${vw.totalRenderSlots > 0 ? "gate-ok" : "gate-warn"}">
              <span class="ac-gate-label">${esc(tr("1 · 实时渲染槽位", "1 · Live Render Slots"))}</span>
              <span class="ac-gate-val tabular">${esc(`${vw.busyRenderSlots} / ${vw.totalRenderSlots}`)}</span>
            </div>
            <div class="ac-gate-pill ${!vault || typeof vault.freeTib !== "number" || vault.freeTib >= 1 ? "gate-ok" : "gate-warn"}">
              <span class="ac-gate-label">${esc(tr("2 · NAS 金库余量", "2 · NAS Vault Capacity"))}</span>
              <span class="ac-gate-val tabular">${esc(vaultGateText)}</span>
            </div>
            <div class="ac-gate-pill ${v3Snap?.invariants_ok ? "gate-ok" : "gate-bad"}">
              <span class="ac-gate-label">${esc(tr("3 · V4 守恒断言", "3 · V4 Conservation"))}</span>
              <span class="ac-gate-val tabular">${esc(v3Snap?.invariants_ok ? tr(`${ac.funnel.liveAlignedEpisodes}/${ac.funnel.plannedEpisodes} 对齐`, `${ac.funnel.liveAlignedEpisodes}/${ac.funnel.plannedEpisodes} aligned`) : tr("待复核", "Check"))}</span>
            </div>
            <div class="ac-gate-pill ${(vw.hostDiskFreeGib ?? 100) >= 25 ? "gate-ok" : "gate-warn"}">
              <span class="ac-gate-label">${esc(tr("4 · 主控主机磁盘", "4 · Hub Host Disk"))}</span>
              <span class="ac-gate-val tabular">${esc(typeof vw.hostDiskFreeGib === "number" ? tr(`${vw.hostDiskFreeGib.toFixed(0)} GiB 可用 (${(vw.hostDiskUsedPct ?? 0).toFixed(0)}%)`, `${vw.hostDiskFreeGib.toFixed(0)} GiB free (${(vw.hostDiskUsedPct ?? 0).toFixed(0)}%)`) : "--")}</span>
            </div>
          </div>
        </div>
      `;
    }
    if (!prod) {
      return `
        <div class="ac-lane-card">
          <div class="ac-lane-header">
            <div>
              <h2 class="ac-lane-title"><span class="status-dot status-unknown"></span>${esc(tr("生产车间集群（Workshops）", "Production Workshop Cluster"))}</h2>
              <p class="ac-lane-sub">${esc(tr("等待车间节点推送图纸目录与 NAS 金库母版快照", "Awaiting blueprint catalog & NAS vault master snapshot from workshop node"))}</p>
            </div>
          </div>
          <div></div>
          <div></div>
          <div></div>
        </div>
      `;
    }
    const wave = prod.activeWave;
    const vitals = prod.hostVitals;
    const workshopsList = matrixView.workshops ?? [];
    const focusedWs = selectedAcct?.workshopId
      ? workshopsList.find((w) => w.workshopId === selectedAcct.workshopId) ?? null
      : null;
    const prodTitleText = focusedWs
      ? `${focusedWs.workshopId} · ${pickLocale(focusedWs.name, focusedWs.nameEn)}`
      : workshopsList.length > 0
        ? `${tr("多车间生产总控集群", "Multi-Workshop Production Cluster")} · OPL-WS-FLEET`
        : `${tr("生产车间节点", "Production Workshop")} · ${prod.collectorHost}`;
    const acctByIdMap = new Map(accounts.map((a) => [a.accountId, a]));
    const workshopBaysHtml =
      workshopsList.length > 0
        ? `<div class="ac-bays-grid" aria-label="${esc(tr("生产车间工位阵列", "Production Workshop Bays"))}">${workshopsList
            .map((ws) => {
              const isFocus = focusedWs?.workshopId === ws.workshopId;
              const wsAccts = ws.accountIds
                .map((aid) => acctByIdMap.get(aid))
                .filter((x): x is AutoCastAccountSummary => Boolean(x));
              const wsSealed = wsAccts.reduce((s, a) => s + a.sealedEpisodes, 0);
              const wsPlanned = wsAccts.reduce((s, a) => s + a.plannedEpisodes, 0);
              const wsAcctLabel = wsAccts.map((a) => pickLocale(a.displayName, a.displayNameEn)).join(" + ");
              const wsStateLabel =
                ws.status === "standby"
                  ? tr("待命排产", "Standby")
                  : ws.status === "planning"
                    ? tr("筹备中", "Planning")
                    : tr("常态运行", "Active");
              const wsVolLabel =
                wsSealed > 0
                  ? tr(`封存 ${wsSealed} 篇`, `Sealed ${wsSealed}`)
                  : wsPlanned > 0
                    ? tr(`规划 ${wsPlanned} 篇`, `Plan ${wsPlanned}`)
                    : tr("通用待命", "Ready");
              return `<div class="ac-bay-card ${isFocus ? "is-focused" : ""}">
                <div class="ac-bay-top">
                  <span class="ac-bay-code">${esc(ws.workshopId)}</span>
                  <span class="ac-mini-tag">${esc(wsStateLabel)}</span>
                </div>
                <div class="ac-bay-name">${esc(pickLocale(ws.name, ws.nameEn))}</div>
                <div class="ac-bay-meta">${esc(wsAcctLabel ? `${wsAcctLabel} · ${wsVolLabel}` : wsVolLabel)}</div>
              </div>`;
            })
            .join("")}</div>`
        : `<div class="ac-bays-empty"></div>`;

    const waveHeadline = localizeDynamicText(
      wave?.wave || prod.summary.latestWaveLabel || tr("当前矩阵封存基线", "Current Matrix Sealed Baseline"),
    );
    const waveStageText = wave?.stage
      ? localizeDynamicText(wave.stage)
      : globalPlanningSeries > 0
        ? tr(`${globalPlanningSeries} 个新专题在研中`, `${globalPlanningSeries} series in active R&D`)
        : tr("已交付专题全量封存", "All delivered series sealed");

    const vaultFreeGateVal =
      vault && typeof vault.freeTib === "number"
        ? typeof vault.totalTib === "number" && vault.totalTib >= vault.freeTib
          ? tr(`余 ${vault.freeTib.toFixed(1)} / ${vault.totalTib.toFixed(1)} TiB`, `${vault.freeTib.toFixed(1)} / ${vault.totalTib.toFixed(1)} TiB free`)
          : tr(`余 ${vault.freeTib.toFixed(1)} TiB（已占 ${vault.totalVaultGib.toFixed(2)} GiB）`, `${vault.freeTib.toFixed(1)} TiB free (${vault.totalVaultGib.toFixed(2)} GiB used)`)
        : vault
          ? tr(`已占 ${vault.totalVaultGib.toFixed(2)} GiB`, `${vault.totalVaultGib.toFixed(2)} GiB used`)
          : "--";
    const vaultFreeOk = !vault || typeof vault.freeTib !== "number" || vault.freeTib >= 1.0;

    return `
      <div class="ac-lane-card">
        <div class="ac-lane-header">
          <div>
            <h2 class="ac-lane-title">
              <span class="status-dot status-${prod.summary.catalogCheckOk ? "operational" : "degraded"}"></span>
              <span>${esc(prodTitleText)}</span>
            </h2>
            <p class="ac-lane-sub">${esc(tr("2.5D 立体剪纸制作车间 · NAS 单副本母版金库交接", "2.5D papercut production bays · NAS single-master media vault handoff"))}</p>
          </div>
          <div class="ac-lane-head-actions">
            <button type="button" class="btn btn-sm" data-ac-view-mode="factory">${esc(tr("实时流水线 →", "Live Floor →"))}</button>
            <span class="badge badge-neutral">${fmtLocalTime(prod.collectedAt)}</span>
          </div>
        </div>

        ${workshopBaysHtml}

        <div class="ac-runner-box">
          <div class="ac-runner-top">
            <span class="ac-runner-title">${esc(waveHeadline)}</span>
            <span class="badge badge-ok">${esc(waveStageText)}</span>
          </div>
          <div class="ac-kpi-sub">
            ${tr(`已封存 <strong>${ac.funnel.totalSeries} 专题 / ${ac.funnel.sealedEpisodes} 篇</strong>`, `Sealed: <strong>${ac.funnel.totalSeries} series / ${ac.funnel.sealedEpisodes} items</strong>`)}${globalPlanningSeries > 0 ? tr(` · 在研 <strong>${globalPlanningSeries} 专题 / ${globalPlanningEps} 篇</strong>`, ` · R&D: <strong>${globalPlanningSeries} series / ${globalPlanningEps} items</strong>`) : ""}
            ${typeof prod.summary.latestWaveQaAvg === "number" ? tr(` · 质检均分 <strong>${prod.summary.latestWaveQaAvg.toFixed(1)} / 50</strong>`, ` · QA avg <strong>${prod.summary.latestWaveQaAvg.toFixed(1)} / 50</strong>`) : ""}
          </div>
          ${wave?.note ? `<div class="ac-kpi-sub">${esc(localizeDynamicText(wave.note))}</div>` : ""}
        </div>

        <div class="ac-gates-grid" aria-label="${esc(tr("生产与金库健康门禁", "Workshop & Vault Health Gates"))}">
          <div class="ac-gate-pill ${prod.summary.catalogCheckOk && prod.summary.qualityDebtCount === 0 ? "gate-ok" : "gate-warn"}">
            <span class="ac-gate-label">${esc(tr("1 · 金库母版校验", "1 · Master Package Gate"))}</span>
            <span class="ac-gate-val">${esc(prod.summary.catalogCheckOk && prod.summary.qualityDebtCount === 0 ? tr("已封存母版 0 缺漏", "0 missing master files") : tr(`${prod.summary.qualityDebtCount} 项待核`, `${prod.summary.qualityDebtCount} open`))}</span>
          </div>
          <div class="ac-gate-pill ${vaultFreeOk ? "gate-ok" : "gate-warn"}">
            <span class="ac-gate-label">${esc(tr("2 · NAS 金库余量", "2 · NAS Vault Capacity"))}</span>
            <span class="ac-gate-val tabular">${esc(vaultFreeGateVal)}</span>
          </div>
          <div class="ac-gate-pill ${ledgerHealthy ? "gate-ok" : "gate-bad"}">
            <span class="ac-gate-label">${esc(tr("3 · 三方对账防线", "3 · Tri-Party SHA Parity"))}</span>
            <span class="ac-gate-val tabular">${esc(ledgerHealthy ? tr(`${alignRate}% 一致 · 0 重复`, `${alignRate}% aligned · 0 dup`) : tr(`重复 ${dupNotes + dupEps} · 待核 ${unresolved}`, `${dupNotes + dupEps} dup · ${unresolved} open`))}</span>
          </div>
          <div class="ac-gate-pill ${(vitals?.diskFreeGib ?? 100) >= 25 ? "gate-ok" : "gate-warn"}">
            <span class="ac-gate-label">${esc(tr("4 · 车间主机磁盘", "4 · Workshop Host Disk"))}</span>
            <span class="ac-gate-val tabular">${esc(vitals ? tr(`${vitals.diskFreeGib.toFixed(0)} GiB 可用 (${vitals.diskUsedPct.toFixed(0)}%)`, `${vitals.diskFreeGib.toFixed(0)} GiB free (${vitals.diskUsedPct.toFixed(0)}%)`) : "--")}</span>
          </div>
        </div>
      </div>
    `;
  })();

  const pubLaneHtml = (() => {
    if (!pub && ac.v3Lanes?.publisher) {
      const vp = ac.v3Lanes.publisher;
      const stationsList = matrixView.publishStations ?? [];
      const acctMapForPub = new Map(accounts.map((a) => [a.accountId, a]));
      const publishBaysHtml =
        stationsList.length > 0
          ? `<div class="ac-bays-grid" aria-label="${esc(tr("发布总控台工位阵列", "Publish Dispatch Stations"))}">${stationsList
              .map((st) => {
                const stAccts = st.accountIds
                  .map((aid) => acctMapForPub.get(aid))
                  .filter((x): x is AutoCastAccountSummary => Boolean(x));
                const stLive = stAccts.reduce((s, a) => s + a.liveVerifiedEpisodes, 0);
                const stQueued = stAccts.reduce((s, a) => s + a.stagedPendingEpisodes + a.localOnlyEpisodes, 0);
                const stAcctNames = stAccts.map((a) => pickLocale(a.displayName, a.displayNameEn)).join(" + ");
                const stRunState = st.runnerState || vp.state;
                const stBadge =
                  stRunState === "running"
                    ? tr("发布中", "Running")
                    : stRunState === "stalled"
                      ? tr("失联", "Offline")
                      : tr("在线待命", "Standby");
                return `<div class="ac-bay-card">
                  <div class="ac-bay-top">
                    <span class="ac-bay-code">${esc(st.stationId)}</span>
                    <span class="ac-mini-tag">${esc(stBadge)}</span>
                  </div>
                  <div class="ac-bay-name">${esc(pickLocale(st.name, st.nameEn))}</div>
                  <div class="ac-bay-meta">${esc(stAcctNames ? `${stAcctNames} · ${tr(`对齐 ${stLive} · 待发 ${stQueued}`, `Aligned ${stLive} · Q ${stQueued}`)}` : tr("待启用", "Standby"))}</div>
                </div>`;
              })
              .join("")}</div>`
          : `<div class="ac-bays-empty"></div>`;
      return `
        <div class="ac-lane-card">
          <div class="ac-lane-header">
            <div>
              <h2 class="ac-lane-title">
                <span class="status-dot status-${vp.online ? "operational" : "outage"}"></span>
                <span>${esc(tr("矩阵多工位发布总控", "Multi-Station Publish Dispatch"))} · V4</span>
              </h2>
              <p class="ac-lane-sub">${esc(tr("独立会话并发发布 · 本地 Outbox 幂等回执", "Isolated parallel publish · idempotent local outbox acks"))}</p>
            </div>
            <div class="ac-lane-head-actions">
              <span class="badge ${vp.state === "running" ? "badge-ok" : vp.state === "stalled" ? "badge-bad" : "badge-neutral"} tabular">${esc(vp.state === "running" ? tr(`推进中 · 近1h ${vp.publishedLastHour} 笔`, `Active · ${vp.publishedLastHour} acks/1h`) : vp.state === "stalled" ? tr("心跳离线", "Offline") : tr("空闲待命", "Standby"))}</span>
            </div>
          </div>
          ${publishBaysHtml}
          <div class="ac-runner-box ${vp.state === "running" ? "is-running" : vp.state === "stalled" ? "is-stalled" : ""}">
            <div class="ac-runner-top">
              <span class="ac-runner-title">${esc(vp.batchLabel || (vp.online ? tr("发布调度在线运行中", "Publisher dispatch online") : tr("发布调度等待心跳", "Awaiting publisher heartbeat")))}</span>
              <span class="mono" style="font-size:12px;color:var(--text-muted)">${esc(tr(`在途 ${vp.activeTasksCount} 项`, `${vp.activeTasksCount} active`))}</span>
            </div>
            ${vp.currentItem ? `<div class="ac-kpi-sub">${esc(tr("当前处理：", "Current: "))}<strong>${esc(vp.currentItem)}</strong></div>` : ""}
            ${
              vp.recentSummaries.length > 0
                ? `<div class="ac-log-tail">${esc(vp.recentSummaries.join("\n"))}</div>`
                : `<div class="ac-kpi-sub">${esc(tr(`近 1 小时已确认回执 ${vp.publishedLastHour} 笔`, `${vp.publishedLastHour} publish acks confirmed in last 1h`))}</div>`
            }
          </div>
          <div class="ac-gates-grid">
            <div class="ac-gate-pill ${vp.online ? "gate-ok" : "gate-bad"}">
              <span class="ac-gate-label">${esc(tr("1 · 发布节点心跳", "1 · Publisher Heartbeat"))}</span>
              <span class="ac-gate-val">${esc(vp.online ? tr("在线（免解锁自动运行）", "Online (Unattended)") : tr("超时离线!", "Offline!"))}</span>
            </div>
            <div class="ac-gate-pill ${vp.outboxPending === 0 ? "gate-ok" : "gate-warn"}">
              <span class="ac-gate-label">${esc(tr("2 · Outbox 回执队列", "2 · Outbox Ack Queue"))}</span>
              <span class="ac-gate-val tabular">${esc(vp.outboxPending === 0 ? tr("0 积压 · 实时落库", "0 pending") : tr(`${vp.outboxPending} 条待重放`, `${vp.outboxPending} pending`))}</span>
            </div>
            <div class="ac-gate-pill gate-ok">
              <span class="ac-gate-label">${esc(tr("3 · 近 1h 吞吐回执", "3 · 1h Publish Acks"))}</span>
              <span class="ac-gate-val tabular">${esc(tr(`${vp.publishedLastHour} 笔`, `${vp.publishedLastHour} acks`))}</span>
            </div>
            <div class="ac-gate-pill ${(vp.diskFreeGib ?? 100) >= 20 ? "gate-ok" : "gate-warn"}">
              <span class="ac-gate-label">${esc(tr("4 · 工位主机磁盘", "4 · Station Host Disk"))}</span>
              <span class="ac-gate-val tabular">${esc(typeof vp.diskFreeGib === "number" ? tr(`${vp.diskFreeGib.toFixed(0)} GiB 可用 (${(vp.diskUsedPct ?? 0).toFixed(0)}%)`, `${vp.diskFreeGib.toFixed(0)} GiB free (${(vp.diskUsedPct ?? 0).toFixed(0)}%)`) : "--")}</span>
            </div>
          </div>
        </div>
      `;
    }
    if (!pub) {
      return `
        <div class="ac-lane-card">
          <div class="ac-lane-header">
            <div>
              <h2 class="ac-lane-title"><span class="status-dot status-unknown"></span>${esc(tr("发布调度工位集群（Dispatch Stations）", "Publish Dispatch Stations"))}</h2>
              <p class="ac-lane-sub">${esc(tr("等待发布工位节点推送台账与探针心跳", "Awaiting ledger & runner heartbeat from publish dispatch node"))}</p>
            </div>
          </div>
          <div></div>
          <div></div>
          <div></div>
        </div>
      `;
    }
    const r = pub.runner;
    const g = pub.gates;
    const runnerDot =
      r.state === "running"
        ? "operational"
        : r.state === "stalled"
          ? "outage"
          : r.state === "paused"
            ? "degraded"
            : "operational";
    const runnerBadgeLabel =
      r.state === "running"
        ? tr("RUNNING · 发布中", "RUNNING · Publishing")
        : r.state === "stalled"
          ? tr("STALLED · 疑似停滞", "STALLED · No Progress")
          : r.state === "paused"
            ? r.pid
              ? tr("QUOTA WAIT · 配额待续", "QUOTA WAIT · Cooldown")
              : tr("PAUSED · 队列暂停", "PAUSED · Queue Held")
            : tr("IDLE · 空闲待命", "IDLE · Standby");
    const runnerBoxCls =
      r.state === "running" ? "is-running" : r.state === "stalled" ? "is-stalled" : "";
    const batchPct =
      typeof r.completedInBatch === "number" && typeof r.totalInBatch === "number" && r.totalInBatch > 0
        ? Math.min(100, Math.round((r.completedInBatch / r.totalInBatch) * 100))
        : null;
    const lockOwnedByActiveRunner = Boolean(r.pid) || r.state === "running" || r.state === "paused";
    const pendingTotalQueue = pub.queues.pendingFirstPublishItems.length + pub.queues.pendingUpdatesItems.length;

    const stationsList = matrixView.publishStations ?? [];
    const focusedSt = selectedAcct?.publishStationId
      ? stationsList.find((st) => st.stationId === selectedAcct.publishStationId) ?? null
      : null;
    const pubTitleText = focusedSt
      ? `${focusedSt.stationId} · ${pickLocale(focusedSt.name, focusedSt.nameEn)}`
      : stationsList.length > 0
        ? `${tr("矩阵多工位发布总控", "Multi-Station Publish Dispatch")} · OPL-PUB-FLEET`
        : `${tr("发布调度工位", "Publish Dispatch Station")} · ${pub.collectorHost}`;
    const acctMapForPub = new Map(accounts.map((a) => [a.accountId, a]));
    const publishBaysHtml =
      stationsList.length > 0
        ? `<div class="ac-bays-grid" aria-label="${esc(tr("发布总控台工位阵列", "Publish Dispatch Stations"))}">${stationsList
            .map((st) => {
              const isFocus = focusedSt?.stationId === st.stationId;
              const stAccts = st.accountIds
                .map((aid) => acctMapForPub.get(aid))
                .filter((x): x is AutoCastAccountSummary => Boolean(x));
              const stLive = stAccts.reduce((s, a) => s + a.liveVerifiedEpisodes, 0);
              const stQueued = stAccts.reduce((s, a) => s + a.stagedPendingEpisodes + a.localOnlyEpisodes, 0);
              const stAcctNames = stAccts.map((a) => pickLocale(a.displayName, a.displayNameEn)).join(" + ");
              const stRunState = st.runnerState || "idle";
              const stStateBadge =
                stRunState === "running"
                  ? tr("发布中", "Running")
                  : stRunState === "paused"
                    ? tr("配额待续", "Cooldown")
                    : st.online === false
                      ? tr("镜像在线", "Git Mirror")
                      : tr("在线待命", "Standby");
              const stVolLabel =
                stLive > 0 || stQueued > 0
                  ? tr(`已上 ${stLive} 篇${stQueued > 0 ? ` · 待发 ${stQueued}` : ""}`, `Live ${stLive}${stQueued > 0 ? ` · Queued ${stQueued}` : ""}`)
                  : tr("待首测启用", "Pre-launch");
              return `<div class="ac-bay-card ${isFocus ? "is-focused" : ""}">
                <div class="ac-bay-top">
                  <span class="ac-bay-code">${esc(st.stationId)}</span>
                  <span class="ac-mini-tag">${esc(stStateBadge)}</span>
                </div>
                <div class="ac-bay-name">${esc(pickLocale(st.name, st.nameEn))}</div>
                <div class="ac-bay-meta">${esc(stAcctNames ? `${stAcctNames} · ${stVolLabel}` : stVolLabel)}</div>
              </div>`;
            })
            .join("")}</div>`
        : `<div class="ac-bays-empty"></div>`;

    const cdpSessionOk = g.opencliDaemonActive || (!g.screenLocked && r.state !== "running");
    const cdpSessionVal = g.opencliDaemonActive
      ? g.screenLocked
        ? tr("在线（锁屏免解锁就绪）", "Online (Lock-Free Ready)")
        : tr("守护在线（已解锁）", "Daemon Online (Unlocked)")
      : g.screenLocked
        ? tr("已锁屏（CDP 待唤醒）", "Locked (CDP Standby)")
        : tr("已解锁（CDP 待唤醒）", "Unlocked (CDP Standby)");

    const lockStaleBad = g.batchLockHeld && !lockOwnedByActiveRunner;
    const lockSleepVal = lockStaleBad
      ? tr("残留锁占用!", "Stale lock held!")
      : g.batchLockHeld
        ? g.caffeinateActive
          ? tr("批次持锁 · 防休眠激活", "Batch locked · Sleep inhibit on")
          : tr("守护持锁待续", "Held by daemon")
        : g.caffeinateActive
          ? tr("无锁空闲 · 防休眠常驻", "Clear · caffeinate on")
          : tr("无锁空闲（随系统休眠）", "Clear (OS sleep allowed)");

    return `
      <div class="ac-lane-card">
        <div class="ac-lane-header">
          <div>
            <h2 class="ac-lane-title">
              <span class="status-dot status-${runnerDot}"></span>
              <span>${esc(pubTitleText)}</span>
            </h2>
            <p class="ac-lane-sub">${esc(tr("独立浏览器会话隔离 · 账号级单写者台账与指标同步", "Isolated browser profiles · per-account single-writer ledger & metrics sync"))}</p>
          </div>
          <div class="ac-lane-head-actions">
            ${
              pendingTotalQueue > 0
                ? `<button type="button" id="ac-toggle-queues-btn" class="btn btn-sm">${esc(
                    state.showPendingQueues
                      ? tr("收起清单", "Hide Queue")
                      : tr(`待发清单 (${pendingTotalQueue})`, `Queue (${pendingTotalQueue})`),
                  )}</button>`
                : ""
            }
            <span class="badge ${r.state === "stalled" ? "badge-bad" : r.state === "running" ? "badge-ok" : r.state === "paused" ? "badge-warn" : "badge-neutral"}">${esc(runnerBadgeLabel)}</span>
          </div>
        </div>

        ${publishBaysHtml}

        <div class="ac-runner-box ${runnerBoxCls}">
          <div class="ac-runner-top">
            <span class="ac-runner-title">${esc(r.batchLabel || r.activeScript || tr("无活跃发布进程", "No active publish batch"))}</span>
            <span class="mono" style="font-size:12px;color:var(--text-muted)">
              ${esc(r.pid ? `PID ${r.pid}` : tr("进程空闲", "Idle"))}
              ${typeof r.completedInBatch === "number" && typeof r.totalInBatch === "number" ? esc(tr(` · 已入账 ${r.completedInBatch}/${r.totalInBatch} (${batchPct}%)`, ` · Committed ${r.completedInBatch}/${r.totalInBatch} (${batchPct}%)`)) : ""}
            </span>
          </div>
          ${
            batchPct !== null
              ? `<div class="ac-progress-track"><div class="ac-progress-seg ac-seg-staged" style="width:${batchPct}%"></div></div>`
              : ""
          }
          ${r.currentItem ? `<div class="ac-kpi-sub">${esc(r.state === "paused" ? tr("待续焦点：", "Resume target: ") : tr("当前处理：", "Current item: "))}<strong>${esc(r.currentItem)}</strong></div>` : ""}
          ${
            r.logTail && r.logTail.length > 0
              ? `<div class="ac-log-tail">${esc(r.logTail.join("\n"))}</div>`
              : `<div class="ac-kpi-sub">${tr(`待首发队列 <strong>${pub.queues.pendingFirstPublishCount}</strong> 篇${pub.queues.pendingFirstPublishWave ? `（${esc(pub.queues.pendingFirstPublishWave)}）` : ""}${pub.queues.pendingUpdatesCount > 0 ? ` · 修订待更 <strong>${pub.queues.pendingUpdatesCount}</strong> 篇` : " · 存量已发布作品全部对齐"}`, `Premiere queue: <strong>${pub.queues.pendingFirstPublishCount}</strong> items${pub.queues.pendingFirstPublishWave ? ` (${esc(pub.queues.pendingFirstPublishWave)})` : ""}${pub.queues.pendingUpdatesCount > 0 ? ` · Revisions queued: <strong>${pub.queues.pendingUpdatesCount}</strong>` : " · All existing live items aligned"}`)}</div>`
          }
        </div>

        <div class="ac-gates-grid" aria-label="${esc(tr("发布工位前置门禁红绿灯", "Publish Station Preflight Gates"))}">
          <div class="ac-gate-pill ${cdpSessionOk ? "gate-ok" : "gate-warn"}">
            <span class="ac-gate-label">${esc(tr("1 · 免解锁浏览器桥", "1 · Lock-Free CDP Session"))}</span>
            <span class="ac-gate-val">${esc(cdpSessionVal)}</span>
          </div>
          <div class="ac-gate-pill ${lockStaleBad ? "gate-bad" : "gate-ok"}">
            <span class="ac-gate-label">${esc(tr("2 · 并发锁与防休眠", "2 · Writer Lock & Sleep"))}</span>
            <span class="ac-gate-val">${esc(lockSleepVal)}</span>
          </div>
          <div class="ac-gate-pill ${g.queuePaused ? "gate-warn" : "gate-ok"}">
            <span class="ac-gate-label">${esc(tr("3 · 配额与队列闸门", "3 · Quota & Queue Gate"))}</span>
            <span class="ac-gate-val">${esc(g.queuePaused ? `${tr("保护待续", "Paused")}${g.pauseReason ? ` (${localizeDynamicText(g.pauseReason)})` : ""}` : tr("正常放行", "Open"))}</span>
          </div>
          <div class="ac-gate-pill ${(g.diskFreeGib ?? 100) >= 20 ? "gate-ok" : "gate-warn"}">
            <span class="ac-gate-label">${esc(tr("4 · 工位主机磁盘", "4 · Station Host Disk"))}</span>
            <span class="ac-gate-val tabular">${esc(typeof g.diskFreeGib === "number" ? tr(`${g.diskFreeGib.toFixed(0)} GiB 可用 (${(g.diskUsedPct ?? 0).toFixed(0)}%)`, `${g.diskFreeGib.toFixed(0)} GiB free (${(g.diskUsedPct ?? 0).toFixed(0)}%)`) : "--")}</span>
          </div>
        </div>
      </div>
    `;
  })();

  // Scoped series collection (filtered by Account + Topic Domain)
  const scopedAllSeries = acctScopedSeries.filter((s) =>
    activeDomainId ? (s.topicDomainId || "general_content") === activeDomainId : true,
  );
  const scopedSeriesNamesSet = new Set(scopedAllSeries.map((s) => s.displayName));

  const pendingQueueTableHtml = (() => {
    if (!state.showPendingQueues || !pub) return "";
    const combined = [
      ...pub.queues.pendingFirstPublishItems,
      ...pub.queues.pendingUpdatesItems,
    ].filter((item) => {
      if (activeAccountId && (item.accountId || defaultAcctId) !== activeAccountId) return false;
      if (activeDomainId && !scopedSeriesNamesSet.has(item.seriesDisplayName)) return false;
      return true;
    });
    if (combined.length === 0) return "";
    const rowsHtml = combined
      .slice(0, 48)
      .map(
        (item) => `
        <tr>
          <td><span class="badge ${item.kind === "first_publish" ? "badge-ok" : "badge-warn"}">${esc(item.kind === "first_publish" ? tr("新篇首发", "Premiere") : tr("修订更新", "Revision"))}</span></td>
          <td><strong>${esc(item.seriesDisplayName)}</strong></td>
          <td>${esc(item.episodeDir)}</td>
          <td>${esc(item.title)}</td>
          <td class="mono">${esc(item.wave || item.bucket || "--")}</td>
          <td class="mono">${esc(item.noteId ? item.noteId.slice(0, 12) : item.syncedOnDisk === false ? tr("缺文件!", "Missing!") : tr("金库就绪", "Vault Ready"))}</td>
        </tr>
      `,
      )
      .join("");
    return `
      <section class="section-card" style="margin-bottom:16px">
        <div class="section-head">
          <h2>${esc(tr("待执行交接队列（单写者串行消费）", "Handoff Queue Details (Single-Writer Serial)"))}</h2>
          <span class="badge badge-neutral">${esc(tr(`共 ${combined.length} 条待办`, `${combined.length} queued`))}</span>
        </div>
        <div class="ac-table-wrap">
          <table class="ac-table">
            <thead>
              <tr>
                <th>${esc(tr("类型", "Type"))}</th>
                <th>${esc(tr("专题 / 系列", "Series"))}</th>
                <th>${esc(tr("交付目录", "Item Dir"))}</th>
                <th>${esc(tr("发布标题", "Title"))}</th>
                <th>${esc(tr("波次", "Wave"))}</th>
                <th>${esc(tr("目标 Note / 金库", "Target Note / Vault"))}</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      </section>
    `;
  })();

  // Compact 14-Day Trajectory Strip (redlineBannerHtml is shared across factory & overview views above)

  const historyStripHtml = (() => {
    if (!ac.history || ac.history.length === 0) return "";
    const recent = ac.history.slice(-14);
    const items = recent
      .map(
        (d) => `
        <div class="ac-history-pill">
          <span class="k mono">${esc(d.dayUtc.slice(5))}</span>
          <span class="v tabular">${d.liveTotalEpisodes}<small>${esc(tr("线上", "live"))}</small></span>
          <span class="s tabular">${esc(tr(`封 ${d.sealedEpisodes}`, `S ${d.sealedEpisodes}`))}</span>
        </div>
      `,
      )
      .join("");
    return `
      <div class="ac-history-bar" aria-label="${esc(tr("近期每日封存与上线水位轨迹", "Recent Daily Sealed & Live Trajectory"))}">
        <span class="ac-history-label">${esc(tr("近 14 日产出轨迹", "14-Day Trajectory"))}</span>
        <div class="ac-history-track">${items}</div>
      </div>
    `;
  })();

  // 4. Series Reconciliation Matrix (#ac-sec-series — Default Capped to 24 Cards + Instant Full Search)
  const deliveredSeriesList = scopedAllSeries.filter(
    (s) => s.sealedCount > 0 || s.liveVerifiedCount > 0 || s.liveOutdatedCount > 0,
  );
  const planningScopedSeriesCount = scopedAllSeries.length - deliveredSeriesList.length;
  const backlogSeriesCount = scopedAllSeries.filter(
    (s) => s.stagedPendingCount > 0 || s.liveOutdatedCount > 0 || s.localOnlyCount > 0,
  ).length;
  const topPopularIds = new Set(
    [...deliveredSeriesList]
      .filter((s) => s.views > 0 || s.collects > 0)
      .sort((a, b) => b.collects * 6 + b.views - (a.collects * 6 + a.views))
      .slice(0, 20)
      .map((s) => s.seriesId),
  );

  const effectiveSeriesFilter: AutoCastSeriesFilter =
    state.filter === "delivered" && deliveredSeriesList.length === 0 && planningScopedSeriesCount > 0
      ? "all"
      : state.filter;

  let selectedInfo: { series: AutoCastReconciledSeries; ep: AutoCastReconciledEpisode } | null = null;
  if (state.selectedEpisodeKey) {
    for (const s of ac.reconciledSeries) {
      for (const ep of s.episodes) {
        if (
          `${s.accountId || defaultAcctId}::${s.seriesId}::${ep.episodeId}` === state.selectedEpisodeKey ||
          `${s.seriesId}::${ep.episodeId}` === state.selectedEpisodeKey
        ) {
          selectedInfo = { series: s, ep };
          break;
        }
      }
      if (selectedInfo) break;
    }
  }

  const buildSeriesGridAndFooter = (rawQuery: string): { gridHtml: string; footerHtml: string } => {
    const query = rawQuery.trim().toLowerCase();
    const filteredSeries = scopedAllSeries.filter((s) => {
      const isDelivered = s.sealedCount > 0 || s.liveVerifiedCount > 0 || s.liveOutdatedCount > 0;
      if (effectiveSeriesFilter === "delivered") {
        if (!isDelivered) return false;
      } else if (effectiveSeriesFilter === "backlog") {
        const hasDiff = s.stagedPendingCount > 0 || s.liveOutdatedCount > 0 || s.localOnlyCount > 0;
        if (!hasDiff) return false;
      } else if (effectiveSeriesFilter === "popular") {
        if (!topPopularIds.has(s.seriesId)) return false;
      }
      if (!query) return true;
      const domText = `${s.topicDomainLabel || ""} ${s.topicDomainLabelEn || ""}`.toLowerCase();
      if (
        s.displayName.toLowerCase().includes(query) ||
        s.seriesId.toLowerCase().includes(query) ||
        domText.includes(query)
      ) {
        return true;
      }
      return s.episodes.some((e) => e.title.toLowerCase().includes(query) || e.episodeDir.toLowerCase().includes(query));
    });

    const sortedSeries = [...filteredSeries].sort((a, b) => {
      const aPend = a.stagedPendingCount + a.liveOutdatedCount + a.localOnlyCount;
      const bPend = b.stagedPendingCount + b.liveOutdatedCount + b.localOnlyCount;
      if (aPend !== bPend) return bPend - aPend;
      const aDeliv = a.sealedCount > 0 ? 1 : 0;
      const bDeliv = b.sealedCount > 0 ? 1 : 0;
      if (aDeliv !== bDeliv) return bDeliv - aDeliv;
      return (
        b.collects * 4 +
        b.views -
        (a.collects * 4 + a.views) ||
        a.displayName.localeCompare(b.displayName, "zh-CN")
      );
    });

    const shouldCapSeries = !query && !state.showAllSeries && sortedSeries.length > DEFAULT_VISIBLE_SERIES_LIMIT;
    const visibleSeries = shouldCapSeries ? sortedSeries.slice(0, DEFAULT_VISIBLE_SERIES_LIMIT) : sortedSeries;

    const cardsHtml = visibleSeries
      .map((s) => {
        const hasBacklog = s.stagedPendingCount > 0 || s.liveOutdatedCount > 0 || s.localOnlyCount > 0;
        const isPlanningOnly = s.sealedCount === 0 && s.liveVerifiedCount === 0;
        const isAllSealedPendingFirst =
          s.liveVerifiedCount === 0 && s.sealedCount > 0 && s.sealedCount >= s.plannedCount;
        const statusPillText = isPlanningOnly
          ? tr(`在研 ${s.plannedCount} 篇`, `Planning ${s.plannedCount}`)
          : s.graduated
            ? tr(`${s.liveVerifiedCount}/${s.plannedCount} 已上线`, `${s.liveVerifiedCount}/${s.plannedCount} Live`)
            : isAllSealedPendingFirst
              ? tr(`已封存 ${s.sealedCount}/${s.plannedCount} · 待发`, `Sealed ${s.sealedCount}/${s.plannedCount} · Queued`)
              : s.liveVerifiedCount === 0 && s.sealedCount > 0
                ? tr(`封存中 ${s.sealedCount}/${s.plannedCount}`, `Sealing ${s.sealedCount}/${s.plannedCount}`)
                : tr(`已上 ${s.liveVerifiedCount}/${s.plannedCount}`, `Live ${s.liveVerifiedCount}/${s.plannedCount}`);
        const domLabel = pickLocale(s.topicDomainLabel, s.topicDomainLabelEn);
        const acctLabel = pickLocale(s.accountName, s.accountNameEn);
        const matchedEpisodes: string[] = [];
        const cellsHtml = s.episodes
          .map((ep) => {
            const epKey = `${s.accountId || defaultAcctId}::${s.seriesId}::${ep.episodeId}`;
            const isSel = state.selectedEpisodeKey === epKey;
            const label = String(ep.number).padStart(2, "0");
            const isEpHit =
              query.length > 0 &&
              (ep.title.toLowerCase().includes(query) || ep.episodeDir.toLowerCase().includes(query));
            if (isEpHit && matchedEpisodes.length < 2) {
              matchedEpisodes.push(`#${label} ${ep.title}`);
            }
            const durTip = fmtDurationSec(ep.durationSeconds);
            const holdTip = ep.isHeld ? ` | ${tr("已暂扣 (Hold)", "Held")}` : "";
            const tip = `${s.displayName} · ${label} ${ep.title}${durTip ? ` (${durTip})` : ""} | ${stageLabel(ep.stage)}${holdTip}${ep.noteId ? ` | Note ${ep.noteId}` : ""}`;
            return `<button type="button" class="ac-ep-cell ac-stage-${esc(ep.stage)} ${ep.isHeld ? "is-held" : ""} ${isSel ? "is-selected" : ""} ${isEpHit ? "is-search-hit" : ""}" data-ep-key="${esc(epKey)}" title="${esc(tip)}">${esc(label)}</button>`;
          })
          .join("");

        const matchHintHtml =
          matchedEpisodes.length > 0
            ? `<div class="ac-search-match-hint" title="${esc(matchedEpisodes.join(" · "))}">${esc(tr("命中单集：", "Matched: "))}${esc(matchedEpisodes.join(" · "))}</div>`
            : "";
        const seriesHeldCount = Number(s.heldCount || 0);

        return `
          <div class="ac-series-card ${hasBacklog ? "has-backlog" : ""}">
            <div class="ac-series-top">
              <div class="ac-series-name">${esc(s.displayName)}</div>
              <span class="ac-style-tag ${s.graduated ? "is-papercut" : ""}">${esc(statusPillText)}</span>
            </div>
            <div class="ac-series-tags">
              ${!activeAccountId && accounts.length > 1 && acctLabel ? `<span class="ac-mini-tag">${esc(acctLabel)}</span>` : ""}
              ${domLabel ? `<span class="ac-mini-tag">${esc(domLabel)}</span>` : ""}
              ${s.mediaKind && s.mediaKind !== "video" ? `<span class="ac-mini-tag">${esc(formatMediaKindLabel(s.mediaKind))}</span>` : ""}
              ${seriesHeldCount > 0 ? `<span class="ac-mini-tag is-hold tabular">${esc(tr(`暂扣 ${seriesHeldCount}`, `Held ${seriesHeldCount}`))}</span>` : ""}
            </div>
            <div class="ac-series-ep-body">
              <div class="ac-ep-cells">${cellsHtml}</div>
              ${matchHintHtml}
            </div>
            <div class="ac-series-foot">
              <span class="tabular">${esc(isPlanningOnly ? tr("排产筹备中", "In Planning") : tr(`核验 ${s.liveVerifiedCount}/${s.plannedCount} 篇${s.stagedPendingCount > 0 ? ` · 待发 ${s.stagedPendingCount}` : ""}${s.liveOutdatedCount > 0 ? ` · 待更 ${s.liveOutdatedCount}` : ""}`, `Verified ${s.liveVerifiedCount}/${s.plannedCount}${s.stagedPendingCount > 0 ? ` · Queued ${s.stagedPendingCount}` : ""}${s.liveOutdatedCount > 0 ? ` · Rev ${s.liveOutdatedCount}` : ""}`))}</span>
              <span class="tabular">${esc(s.views > 0 ? `▶ ${fmtCompactNum(s.views)} · ★ ${fmtCompactNum(s.collects)}` : isPlanningOnly ? tr("待投产", "Pre-launch") : tr("待首发/累积中", "Staged / Accumulating"))}</span>
            </div>
          </div>
        `;
      })
      .join("");

    const gridHtml =
      cardsHtml || `<div class="ac-kpi-sub">${esc(tr("无匹配当前筛选条件的专题", "No series match the active filter"))}</div>`;

    const footerHtml =
      !query && sortedSeries.length > DEFAULT_VISIBLE_SERIES_LIMIT
        ? `
        <div class="ac-series-more-bar">
          <button type="button" id="ac-toggle-all-series-btn" class="btn btn-sm">
            ${esc(
              state.showAllSeries
                ? tr(`收起至前 ${DEFAULT_VISIBLE_SERIES_LIMIT} 个专题`, `Collapse to Top ${DEFAULT_VISIBLE_SERIES_LIMIT} Series`)
                : tr(`展开全部 ${sortedSeries.length} 个专题（当前展示前 ${DEFAULT_VISIBLE_SERIES_LIMIT} 项）`, `Show All ${sortedSeries.length} Series (Showing Top ${DEFAULT_VISIBLE_SERIES_LIMIT})`),
            )}
          </button>
        </div>
      `
        : "";
    return { gridHtml, footerHtml };
  };

  const initialSeriesRender = buildSeriesGridAndFooter(state.search);
  const globalHeldPendingCount = resolveHeldLivePendingCount(v3Snap);

  const inspectorHtml = selectedInfo
    ? (() => {
        const durFormatted = fmtDurationSec(selectedInfo.ep.durationSeconds);
        const shotFormatted =
          typeof selectedInfo.ep.shotCount === "number" && selectedInfo.ep.shotCount > 0
            ? tr(`${selectedInfo.ep.shotCount} 镜`, `${selectedInfo.ep.shotCount} shots`)
            : "";
        const canonicalEpKey =
          selectedInfo.ep.episodeKey ||
          `${selectedInfo.series.accountId || defaultAcctId}:${selectedInfo.series.seriesId}:${selectedInfo.ep.episodeId}`;
        const reviewActionsHtml = renderEpisodeReviewActionLinksHtml(canonicalEpKey, configuredConsoleBaseUrl);
        const isPublishPendingStage =
          selectedInfo.ep.stage === "live_outdated" || selectedInfo.ep.stage === "staged_pending_publish";
        const holdStatusHtml = selectedInfo.ep.isHeld
          ? ` · <span class="ac-lf-mini-pill is-hold">${esc(tr("已暂扣（Hold）", "Held"))}</span>${selectedInfo.ep.holdIds && selectedInfo.ep.holdIds.length > 0 ? ` <code class="mono">${esc(selectedInfo.ep.holdIds.join(", "))}</code>` : ""}`
          : isPublishPendingStage && globalHeldPendingCount > 0
            ? ` · <span class="ac-lf-mini-pill is-done">${esc(tr("可发布待同步", "Releasable"))}</span>`
            : "";
        return `
      <div class="ac-ep-inspector" role="region" aria-label="${esc(tr("选中作品对账详情", "Selected Item Reconciliation Details"))}">
        <div>
          <strong>${esc(selectedInfo.series.displayName)} · ${esc(tr(`#${String(selectedInfo.ep.number).padStart(2, "0")}：`, `#${String(selectedInfo.ep.number).padStart(2, "0")}: `))}${esc(selectedInfo.ep.title)}</strong>
          <div class="ac-kpi-sub" style="margin-top:3px">
            ${esc(tr("状态：", "Stage: "))}<strong>${esc(stageLabel(selectedInfo.ep.stage))}</strong>${holdStatusHtml}
            ${selectedInfo.series.engineId ? ` · ${esc(tr("引擎：", "Engine: "))}<code>${esc(selectedInfo.series.engineId)}</code>` : ""}
            ${durFormatted ? ` · ${esc(tr("时长：", "Duration: "))}<strong>${esc(durFormatted)}</strong>` : ""}
            ${shotFormatted ? ` · ${esc(tr("镜头：", "Shots: "))}<strong>${esc(shotFormatted)}</strong>` : ""}
            ${selectedInfo.ep.localVideoSha12 ? ` · ${esc(tr("金库母版 SHA：", "Vault Master SHA: "))}<code>${esc(selectedInfo.ep.localVideoSha12)}</code>` : ""}
            ${selectedInfo.ep.liveVideoSha12 ? ` · ${esc(tr("线上台账 SHA：", "Live Ledger SHA: "))}<code>${esc(selectedInfo.ep.liveVideoSha12)}</code>` : ""}
            ${selectedInfo.ep.noteId ? ` · Note ID: <code>${esc(selectedInfo.ep.noteId)}</code>` : ""}
            ${selectedInfo.ep.qaScore50 !== null ? ` · ${esc(tr("质检分：", "QA Score: "))}<strong>${selectedInfo.ep.qaScore50}/50</strong>` : ""}
          </div>
        </div>
        <div class="ac-ep-inspector-actions">
          ${reviewActionsHtml}
          <button type="button" id="ac-clear-ep-btn" class="btn btn-sm">${esc(tr("关闭详情", "Close"))}</button>
        </div>
      </div>
    `;
      })()
    : "";

  const matrixSectionHtml = `
    <section id="ac-sec-series" class="section-card" style="margin-bottom:16px" aria-label="${esc(tr("专题全景对账矩阵", "Series Reconciliation Matrix"))}">
      <div class="section-head">
        <div>
          <h2>${esc(tr(`专题对账明细（已交付 ${deliveredSeriesList.length} 专题 / ${scopedMetrics.sealedEpisodes} 篇${planningScopedSeriesCount > 0 ? ` · 在研 ${planningScopedSeriesCount} 专题` : ""}）`, `Series Audit Matrix (Delivered ${deliveredSeriesList.length} Series / ${scopedMetrics.sealedEpisodes} Items${planningScopedSeriesCount > 0 ? ` · Planning ${planningScopedSeriesCount} Series` : ""})`))}</h2>
          <p class="region-subtitle" style="margin:2px 0 0">${esc(tr("支持即时检索全库专题或单集；点击任意编号色块可核验时长、镜头、SHA-256 指纹与线上 Note ID", "Instant search across all series and items; click any cell to inspect duration, shots, SHA-256 parity, and Note ID"))}</p>
        </div>
      </div>

      <div class="ac-matrix-toolbar">
        <div class="ac-filter-pills" role="tablist" aria-label="${esc(tr("专题筛选", "Series Filters"))}">
          <button type="button" class="btn btn-sm ${effectiveSeriesFilter === "delivered" ? "btn-toggle-active" : ""}" data-ac-filter="delivered">${esc(tr(`已交付专题 (${deliveredSeriesList.length})`, `Delivered Series (${deliveredSeriesList.length})`))}</button>
          ${
            planningScopedSeriesCount > 0
              ? `<button type="button" class="btn btn-sm ${effectiveSeriesFilter === "all" ? "btn-toggle-active" : ""}" data-ac-filter="all">${esc(tr(`全部含在研 (${scopedAllSeries.length})`, `All incl. Planning (${scopedAllSeries.length})`))}</button>`
              : ""
          }
          <button type="button" class="btn btn-sm ${effectiveSeriesFilter === "backlog" ? "btn-toggle-active" : ""}" data-ac-filter="backlog">${esc(tr(`有待发/待同步 (${backlogSeriesCount})`, `Has Backlog (${backlogSeriesCount})`))}</button>
          <button type="button" class="btn btn-sm ${effectiveSeriesFilter === "popular" ? "btn-toggle-active" : ""}" data-ac-filter="popular">${esc(tr(`高收藏热门 (${topPopularIds.size})`, `Top Saved (${topPopularIds.size})`))}</button>
        </div>
        <input type="search" id="ac-series-search" class="ac-search-input" placeholder="${esc(tr("搜索专题、主题或单集标题…", "Search series, topic, or item…"))}" value="${esc(state.search)}" aria-label="${esc(tr("搜索专题或单篇作品", "Search series or items"))}" />
      </div>

      <div class="ac-legend-row">
        <span><i class="ac-legend-dot ac-stage-live_verified"></i>${esc(tr(`线上已核验 (${scopedMetrics.liveAlignedEpisodes})`, `Live Verified (${scopedMetrics.liveAlignedEpisodes})`))}</span>
        <span><i class="ac-legend-dot ac-stage-staged_pending_publish"></i>${esc(tr(`金库待首发 (${scopedMetrics.stagedPendingPublishEpisodes})`, `Vault Staged (${scopedMetrics.stagedPendingPublishEpisodes})`))}</span>
        <span><i class="ac-legend-dot ac-stage-local_sealed_only"></i>${esc(tr(`车间待同步 (${scopedMetrics.localOnlyEpisodes})`, `Workshop Unsynced (${scopedMetrics.localOnlyEpisodes})`))}</span>
        ${scopedMetrics.liveOutdatedEpisodes > 0 ? `<span><i class="ac-legend-dot ac-stage-live_outdated"></i>${esc(tr(`修订待更新 (${scopedMetrics.liveOutdatedEpisodes})`, `Revision Queued (${scopedMetrics.liveOutdatedEpisodes})`))}</span>` : ""}
        ${scopedMetrics.planningEps > 0 ? `<span><i class="ac-legend-dot ac-stage-planned"></i>${esc(tr(`在研规划 (${scopedMetrics.planningEps})`, `In Planning (${scopedMetrics.planningEps})`))}</span>` : ""}
      </div>

      ${inspectorHtml}

      <div id="ac-series-grid-mount" class="ac-series-grid" style="margin-top:12px">
        ${initialSeriesRender.gridHtml}
      </div>
      <div id="ac-series-more-mount">${initialSeriesRender.footerHtml}</div>
    </section>
  `;

  // 5. Multi-Topic Inventory & Playback Aggregation Matrix (#ac-sec-topics)
  const topicMatrixSectionHtml = (() => {
    if (topicDomainsForAccount.length === 0) return "";

    const sortedDomains = [...topicDomainsForAccount].sort((a, b) => {
      if (topicSort === "views") {
        return b.views - a.views || b.collects - a.collects || b.sealedEpisodes - a.sealedEpisodes;
      }
      if (topicSort === "saves") {
        return b.collects - a.collects || b.saveRatePct - a.saveRatePct || b.views - a.views;
      }
      return (
        b.sealedEpisodes + b.planningEpisodes - (a.sealedEpisodes + a.planningEpisodes) ||
        b.views - a.views ||
        a.domainId.localeCompare(b.domainId)
      );
    });

    const maxDomEps = Math.max(
      1,
      ...sortedDomains.map((d) => Math.max(d.sealedEpisodes + d.planningEpisodes, d.plannedEpisodes, 1)),
    );
    const sumDomViews = Math.max(
      1,
      sortedDomains.reduce((acc, d) => acc + d.views, 0),
    );
    const maxDomViews = Math.max(1, ...sortedDomains.map((d) => d.views));

    const acctNameById = new Map(
      accounts.map((a) => [a.accountId, pickLocale(a.displayName, a.displayNameEn)]),
    );

    const rowsHtml = sortedDomains
      .map((d) => {
        const isSel = activeDomainId === d.domainId;
        const domTitle = pickLocale(d.label, d.labelEn);
        const totalDomEps = Math.max(d.sealedEpisodes + d.planningEpisodes, d.plannedEpisodes, 1);
        const scaleRatio = Math.min(100, (totalDomEps / maxDomEps) * 100);
        const pLive = (d.liveVerifiedEpisodes / totalDomEps) * scaleRatio;
        const pStaged = (d.stagedPendingEpisodes / totalDomEps) * scaleRatio;
        const pLocal = (d.localOnlyEpisodes / totalDomEps) * scaleRatio;
        const pPlan = (d.planningEpisodes / totalDomEps) * scaleRatio;

        const viewBarPct = d.views > 0 ? Math.max(4, Math.min(100, (d.views / maxDomViews) * 100)) : 0;
        const viewSharePct = d.views > 0 ? ((d.views / sumDomViews) * 100).toFixed(1) : "0.0";
        const pendingDom = d.stagedPendingEpisodes + d.localOnlyEpisodes;

        const seriesCountSummary = [
          d.deliveredSeriesCount > 0 ? tr(`${d.deliveredSeriesCount} 专题交付`, `${d.deliveredSeriesCount} sealed sr`) : "",
          d.planningSeriesCount > 0 ? tr(`${d.planningSeriesCount} 专题在研`, `${d.planningSeriesCount} R&D sr`) : "",
        ]
          .filter(Boolean)
          .join(" + ");

        const invSummaryText =
          d.sealedEpisodes > 0
            ? tr(
                `封存 ${d.sealedEpisodes} 篇 · 已上 ${d.liveVerifiedEpisodes}${pendingDom > 0 ? ` · 待发 ${pendingDom}` : ""}`,
                `Sealed ${d.sealedEpisodes} · Live ${d.liveVerifiedEpisodes}${pendingDom > 0 ? ` · Queued ${pendingDom}` : ""}`,
              )
            : tr(`在研规划 ${d.planningEpisodes} 篇`, `Planning ${d.planningEpisodes} items`);

        return `
          <tr class="ac-topic-row ${isSel ? "is-selected" : ""}" data-ac-domain="${esc(d.domainId)}" title="${esc(tr("点击按该主题域筛选专题与热门作品", "Click to filter series and top items by this topic domain"))}">
            <td>
              <div class="ac-topic-title">
                <span>${esc(domTitle)}</span>
                ${isSel ? `<span class="badge badge-ok">${esc(tr("已筛选", "Active"))}</span>` : ""}
              </div>
              <div class="ac-topic-sub">
                <span>${esc(tr(`${d.topicCount} 选题`, `${d.topicCount} topics`))} · ${esc(seriesCountSummary)}</span>
                ${
                  !activeAccountId && accounts.length > 1
                    ? d.accountIds
                        .map((aid) => `<span class="ac-mini-tag">${esc(acctNameById.get(aid) || aid)}</span>`)
                        .join("")
                    : ""
                }
              </div>
            </td>
            <td style="min-width:190px">
              <div class="tabular" style="font-size:12px;font-weight:600">${esc(invSummaryText)}${d.vaultGib > 0 ? ` <span style="font-weight:400;color:var(--text-muted)">(${d.vaultGib.toFixed(2)} GiB)</span>` : ""}</div>
              <div class="ac-metric-bar-wrap">
                <div class="ac-progress-seg ac-seg-verified" style="width:${pLive.toFixed(1)}%"></div>
                <div class="ac-progress-seg ac-seg-staged" style="width:${pStaged.toFixed(1)}%"></div>
                <div class="ac-progress-seg ac-seg-local" style="width:${pLocal.toFixed(1)}%"></div>
                <div class="ac-progress-seg ac-seg-planned" style="width:${pPlan.toFixed(1)}%"></div>
              </div>
            </td>
            <td class="num" style="min-width:140px">
              <div class="tabular" style="font-weight:700">${d.views > 0 ? fmtCompactNum(d.views) : "--"}${d.views > 0 ? ` <span style="font-weight:400;font-size:11px;color:var(--text-muted)">(${viewSharePct}%)</span>` : ""}</div>
              <div class="ac-metric-bar-wrap" style="justify-content:flex-end">
                <div class="ac-metric-bar-fill" style="width:${viewBarPct.toFixed(1)}%"></div>
              </div>
            </td>
            <td class="num">
              <div class="tabular" style="font-weight:700">${d.collects > 0 ? fmtCompactNum(d.collects) : "--"}</div>
              <div class="ac-kpi-sub tabular">${d.views > 0 ? `${esc(tr("播藏率", "Save"))} ${d.saveRatePct.toFixed(2)}%` : "--"}</div>
            </td>
            <td class="num">
              <div class="tabular">${d.likes > 0 ? fmtCompactNum(d.likes) : "--"}${d.riseFans > 0 ? ` <span style="color:var(--ok);font-size:11px">(+${fmtCompactNum(d.riseFans)})</span>` : ""}</div>
              <div class="ac-kpi-sub">${d.topSeriesName ? esc(d.topSeriesName) : "--"}</div>
            </td>
          </tr>
        `;
      })
      .join("");

    return `
      <section id="ac-sec-topics" class="section-card" style="margin-bottom:16px" aria-label="${esc(tr("主题域库存与播放指标分布", "Topic Domain Inventory & Playback Matrix"))}">
        <div class="section-head">
          <div>
            <h2>${esc(tr(`主题域库存与转化分布（共 ${sortedDomains.length} 个主题域）`, `Topic Domain Inventory & Conversion (${sortedDomains.length} Domains)`))}</h2>
            <p class="region-subtitle" style="margin:2px 0 0">${esc(tr("对比各主题域的内容储备厚度与播放收藏转化；点击任意行可联动筛选专题与榜单", "Compare content depth and save conversion across topic domains; click any row to filter"))}</p>
          </div>
          <div class="ac-filter-pills" role="tablist" aria-label="${esc(tr("主题域排序方式", "Topic Domain Sort Mode"))}">
            <button type="button" class="btn btn-sm ${topicSort === "inventory" ? "btn-toggle-active" : ""}" data-ac-topic-sort="inventory">${esc(tr("按库存规模", "By Inventory"))}</button>
            <button type="button" class="btn btn-sm ${topicSort === "views" ? "btn-toggle-active" : ""}" data-ac-topic-sort="views">${esc(tr("按累计播放", "By Views"))}</button>
            <button type="button" class="btn btn-sm ${topicSort === "saves" ? "btn-toggle-active" : ""}" data-ac-topic-sort="saves">${esc(tr("按收藏转化", "By Saves"))}</button>
          </div>
        </div>
        <div class="ac-table-wrap">
          <table class="ac-table">
            <thead>
              <tr>
                <th>${esc(tr("主题域 / 选题与归属账号", "Topic Domain / Topics & Accounts"))}</th>
                <th>${esc(tr("库存结构（已上 / 待发 / 在研）", "Inventory (Live / Queued / R&D)"))}</th>
                <th class="num">${esc(tr("累计播放（占比）", "Total Views (Share)"))}</th>
                <th class="num">${esc(tr("累计收藏 / 播藏率", "Saves / Save Rate"))}</th>
                <th class="num">${esc(tr("点赞（涨粉）/ 代表专题", "Likes (Fans) / Top Series"))}</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      </section>
    `;
  })();

  // 6. Audience Traffic & Evergreen Topic Compass (#ac-sec-traffic — Aligned Dual Panes)
  const compassHtml = (() => {
    const metrics = pub?.metrics;
    const topEps = (ac.topEpisodes ?? metrics?.topEpisodes ?? []).filter((e) => {
      if (activeAccountId && (e.accountId || defaultAcctId) !== activeAccountId) return false;
      if (activeDomainId && !scopedSeriesNamesSet.has(e.seriesDisplayName)) return false;
      return true;
    });
    const topSeries = (ac.upgradeCandidates ?? []).filter((c) => {
      if (activeAccountId && (c.accountId || defaultAcctId) !== activeAccountId) return false;
      if (activeDomainId && (c.topicDomainId || "general_content") !== activeDomainId) return false;
      return true;
    });

    const hasTrafficInScope = scopedMetrics.totalViews > 0 || scopedMetrics.totalCollects > 0;
    const snapTimeRaw = ac.metricsRefreshedAt || metrics?.refreshedAt || null;
    const snapTimeLabel = snapTimeRaw ? fmtLocalTime(snapTimeRaw) : tr("待同步", "awaiting sync");

    return `
      <section id="ac-sec-traffic" class="section-card" aria-label="${esc(tr("热门作品与高收藏选题榜单", "Top Performing Items & Evergreen Series"))}">
        <div class="section-head">
          <div>
            <h2>${esc(tr("热门作品与高收藏专题榜单", "Top Performing Items & Most-Saved Series"))}</h2>
            <p class="region-subtitle" style="margin:2px 0 0">${esc(tr(`创作者后台指标快照（${snapTimeLabel}），定位高播藏长尾选题以指导后续排产`, `Creator console metrics snapshot (${snapTimeLabel}) highlighting high-save evergreen topics`))}</p>
          </div>
          ${
            hasTrafficInScope
              ? `<span class="badge badge-ok">${esc(scopedMetrics.scopeBadgeLabel)}</span>`
              : `<span class="badge badge-neutral">${esc(tr("当前视角暂无线上流量快照", "No live traffic in active scope"))}</span>`
          }
        </div>

        ${
          hasTrafficInScope
            ? `
          <div class="ac-guardrail-grid is-five-cols">
            <div class="ac-guard-cell"><div class="k">${esc(tr("累计总播放", "Total Views"))}</div><div class="v tabular">${fmtCompactNum(scopedMetrics.totalViews)}</div></div>
            <div class="ac-guard-cell"><div class="k">${esc(tr("累计总收藏", "Total Saves"))}</div><div class="v tabular">${fmtCompactNum(scopedMetrics.totalCollects)}</div></div>
            <div class="ac-guard-cell"><div class="k">${esc(tr("累计总点赞", "Total Likes"))}</div><div class="v tabular">${fmtCompactNum(scopedMetrics.totalLikes)}</div></div>
            <div class="ac-guard-cell"><div class="k">${esc(tr("单篇带动涨粉", "Attributed Followers"))}</div><div class="v tabular">+${fmtCompactNum(scopedMetrics.totalRiseFans)}</div></div>
            <div class="ac-guard-cell"><div class="k">${esc(tr("平均播藏转化率", "Avg Save-to-View Rate"))}</div><div class="v tabular">${saveRatePct}</div></div>
          </div>
        `
            : ""
        }

        <div class="ac-compass-split">
          <div class="ac-compass-pane">
            <h3 class="ac-pane-title">${esc(tr("高转化代表单篇 Top 10", "Top 10 High-Conversion Items"))}</h3>
            <div class="ac-table-wrap ac-pane-table-wrap">
              <table class="ac-table">
                <thead>
                  <tr>
                    <th>${esc(tr("专题 / 作品标题", "Series / Title"))}</th>
                    <th class="num">${esc(tr("播放", "Views"))}</th>
                    <th class="num">${esc(tr("收藏", "Saves"))}</th>
                    <th class="num">${esc(tr("涨粉", "Followers"))}</th>
                    <th class="num">${esc(tr("均播秒", "Avg Watch"))}</th>
                  </tr>
                </thead>
                <tbody>
                  ${
                    topEps.length > 0
                      ? topEps
                          .slice(0, 10)
                          .map(
                            (e) => `
                          <tr>
                            <td>
                              <strong>${esc(e.seriesDisplayName)}</strong>
                              <div class="ac-kpi-sub">${esc(e.title)}</div>
                            </td>
                            <td class="num">${fmtCompactNum(e.views)}</td>
                            <td class="num">${fmtCompactNum(e.collects)}</td>
                            <td class="num">+${fmtCompactNum(e.riseFans)}</td>
                            <td class="num">${typeof e.avgViewTimeSec === "number" ? `${e.avgViewTimeSec.toFixed(1)}s` : "--"}</td>
                          </tr>
                        `,
                          )
                          .join("")
                      : `<tr><td colspan="5" class="ac-kpi-sub">${esc(tr("当前筛选范围内暂无单篇流量明细", "No item traffic rows in the active filter scope"))}</td></tr>`
                  }
                </tbody>
              </table>
            </div>
          </div>

          <div class="ac-compass-pane">
            <h3 class="ac-pane-title">${esc(tr("高收藏热门专题 Top 10", "Top 10 Most-Saved Series"))}</h3>
            <div class="ac-table-wrap ac-pane-table-wrap">
              <table class="ac-table">
                <thead>
                  <tr>
                    <th>${esc(tr("热门专题", "Series"))}</th>
                    <th class="num">${esc(tr("累计播放", "Views"))}</th>
                    <th class="num">${esc(tr("累计收藏", "Saves"))}</th>
                    <th>${esc(tr("长尾反馈洞察", "Evergreen Signal"))}</th>
                  </tr>
                </thead>
                <tbody>
                  ${
                    topSeries.length > 0
                      ? topSeries
                          .slice(0, 10)
                          .map(
                            (c) => `
                          <tr>
                            <td>
                              <strong>${esc(c.displayName)}</strong>
                              <div class="ac-kpi-sub">${esc(tr(`共 ${c.episodeCount} 篇`, `${c.episodeCount} items`))}</div>
                            </td>
                            <td class="num">${fmtCompactNum(c.views)}</td>
                            <td class="num">${fmtCompactNum(c.collects)}</td>
                            <td><span class="ac-kpi-sub">${esc(localizeDynamicText(c.recommendation))}</span></td>
                          </tr>
                        `,
                          )
                          .join("")
                      : `<tr><td colspan="4" class="ac-kpi-sub">${esc(tr("当前筛选范围内暂无专题流量榜单", "No series traffic rankings in the active filter scope"))}</td></tr>`
                  }
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </section>
    `;
  })();

  root.innerHTML = [
    headerHtml,
    noticeHtml,
    reviewSettingsHtml,
    modeSwitcherHtml,
    quickNavHtml,
    overviewHoldsBannerHtml,
    scopeBannerHtml,
    funnelHtml,
    accountMatrixSectionHtml,
    `<section id="ac-sec-lanes" class="ac-lanes-grid" aria-label="${esc(tr("车间与工位实时运行态势", "Workshop & Station Live Operational Lanes"))}">${prodLaneHtml}${pubLaneHtml}</section>`,
    pendingQueueTableHtml,
    redlineBannerHtml,
    historyStripHtml,
    matrixSectionHtml,
    topicMatrixSectionHtml,
    compassHtml,
  ].join("");
  restoreTableScrollLefts();

  root.querySelector<HTMLButtonElement>("#test-autocast-alert-btn")?.addEventListener("click", async (ev) => {
    await callbacks.onTestAlert(ev.currentTarget as HTMLButtonElement);
  });
  bindLocalReviewSettingsEvents();
  bindModeSwitchButtons();

  const jumpLinks = Array.from(root.querySelectorAll<HTMLAnchorElement>("[data-ac-jump]"));
  const setActiveJumpPill = (activeId: string) => {
    jumpLinks.forEach((lk) => lk.classList.toggle("is-active", lk.dataset.acJump === activeId));
  };
  jumpLinks.forEach((link) => {
    link.addEventListener("click", (ev) => {
      const targetId = link.dataset.acJump;
      if (!targetId) return;
      setActiveJumpPill(targetId);
      const el = root.querySelector<HTMLElement>(`#${targetId}`);
      if (el && typeof el.scrollIntoView === "function") {
        ev.preventDefault();
        el.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    });
  });
  if (typeof IntersectionObserver === "function" && jumpLinks.length > 0) {
    const prevObs = (root as unknown as { __acJumpObs?: IntersectionObserver }).__acJumpObs;
    prevObs?.disconnect();
    const obs = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((en) => en.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
        if (visible?.target?.id) {
          setActiveJumpPill(visible.target.id);
        }
      },
      { rootMargin: "-84px 0px -65% 0px", threshold: 0.05 },
    );
    jumpLinks.forEach((lk) => {
      const sec = lk.dataset.acJump ? root.querySelector<HTMLElement>(`#${lk.dataset.acJump}`) : null;
      if (sec) obs.observe(sec);
    });
    (root as unknown as { __acJumpObs?: IntersectionObserver }).__acJumpObs = obs;
  }

  root.querySelector<HTMLButtonElement>("#ac-toggle-queues-btn")?.addEventListener("click", () => {
    state.showPendingQueues = !state.showPendingQueues;
    callbacks.onStateChange();
  });

  const bindSeriesMountEvents = () => {
    root.querySelector<HTMLButtonElement>("#ac-toggle-all-series-btn")?.addEventListener("click", () => {
      state.showAllSeries = !state.showAllSeries;
      callbacks.onStateChange();
    });
    root.querySelectorAll<HTMLButtonElement>("#ac-series-grid-mount [data-ep-key]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.dataset.epKey || null;
        state.selectedEpisodeKey = state.selectedEpisodeKey === key ? null : key;
        callbacks.onStateChange();
      });
    });
  };
  bindSeriesMountEvents();

  const toggleAccountScope = (acctIdRaw: string) => {
    const nextAcct = acctIdRaw.trim() || null;
    state.selectedAccountId = state.selectedAccountId === nextAcct ? null : nextAcct;
    state.selectedEpisodeKey = null;
    callbacks.onStateChange();
  };

  root.querySelectorAll<HTMLButtonElement>("[data-ac-acct]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const raw = btn.dataset.acAcct || "";
      if (!raw) {
        if (state.selectedAccountId !== null) {
          state.selectedAccountId = null;
          state.selectedEpisodeKey = null;
          callbacks.onStateChange();
        }
      } else {
        toggleAccountScope(raw);
      }
    });
  });

  root.querySelectorAll<HTMLElement>("[data-ac-acct-card]").forEach((card) => {
    card.addEventListener("click", () => {
      const raw = card.dataset.acAcctCard || "";
      if (raw) toggleAccountScope(raw);
    });
    card.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        const raw = card.dataset.acAcctCard || "";
        if (raw) toggleAccountScope(raw);
      }
    });
  });

  root.querySelectorAll<HTMLElement>("[data-ac-domain]").forEach((row) => {
    row.addEventListener("click", () => {
      const domId = row.dataset.acDomain || null;
      state.selectedTopicDomainId = state.selectedTopicDomainId === domId ? null : domId;
      state.selectedEpisodeKey = null;
      callbacks.onStateChange();
    });
  });

  root.querySelectorAll<HTMLButtonElement>("[data-ac-topic-sort]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextSort = btn.dataset.acTopicSort as AutoCastTopicSort;
      if (nextSort && nextSort !== state.topicSort) {
        state.topicSort = nextSort;
        callbacks.onStateChange();
      }
    });
  });

  root.querySelector<HTMLButtonElement>("#ac-clear-domain-btn")?.addEventListener("click", () => {
    state.selectedTopicDomainId = null;
    state.selectedEpisodeKey = null;
    callbacks.onStateChange();
  });

  root.querySelector<HTMLButtonElement>("#ac-reset-scope-btn")?.addEventListener("click", () => {
    state.selectedAccountId = null;
    state.selectedTopicDomainId = null;
    state.selectedEpisodeKey = null;
    callbacks.onStateChange();
  });

  root.querySelectorAll<HTMLButtonElement>("[data-ac-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.dataset.acFilter as AutoCastSeriesFilter;
      if (next && next !== state.filter) {
        state.filter = next;
        callbacks.onStateChange();
      }
    });
  });

  const searchInput = root.querySelector<HTMLInputElement>("#ac-series-search");
  searchInput?.addEventListener("input", () => {
    state.search = searchInput.value;
    const gridMount = root.querySelector<HTMLElement>("#ac-series-grid-mount");
    const moreMount = root.querySelector<HTMLElement>("#ac-series-more-mount");
    if (gridMount && moreMount) {
      const updated = buildSeriesGridAndFooter(state.search);
      gridMount.innerHTML = updated.gridHtml;
      moreMount.innerHTML = updated.footerHtml;
      bindSeriesMountEvents();
      return;
    }
    callbacks.onStateChange();
  });

  root.querySelector<HTMLButtonElement>("#ac-clear-ep-btn")?.addEventListener("click", () => {
    state.selectedEpisodeKey = null;
    callbacks.onStateChange();
  });
}
