import type {
  AutoCastAccountSummary,
  AutoCastConfigAttribute,
  AutoCastEpisodeStage,
  AutoCastMatrixView,
  AutoCastMediaKind,
  AutoCastReconciledEpisode,
  AutoCastReconciledSeries,
  AutoCastTopicDomainSummary,
  AutoCastView,
} from "../../src/types.ts";
import { badgeClassForState, esc, fmtLocalTime } from "../shared/format.ts";
import { getUiLocale, localizeDynamicText, pickLocale, tr } from "../shared/i18n.ts";

export type AutoCastSeriesFilter = "delivered" | "all" | "backlog" | "popular";
export type AutoCastTopicSort = "inventory" | "views" | "saves";

export interface AutoCastPageState {
  filter: AutoCastSeriesFilter;
  search: string;
  selectedEpisodeKey: string | null;
  showPendingQueues: boolean;
  notice: string;
  selectedAccountId?: string | null;
  selectedTopicDomainId?: string | null;
  topicSort?: AutoCastTopicSort;
}

export interface AutoCastRenderCallbacks {
  onStateChange: () => void;
  onTestAlert: (btn: HTMLButtonElement) => Promise<void>;
}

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
    return { cls: "badge-ok", label: custom || tr("主力运营中", "Active") };
  }
  if (acct.status === "paused") {
    return { cls: "badge-warn", label: custom || tr("暂停休整", "Paused") };
  }
  return { cls: "badge-neutral", label: custom || tr("筹备立项", "In Planning") };
}

function resolveAccountSplitAttributes(a: AutoCastAccountSummary): AutoCastConfigAttribute[] {
  if (Array.isArray(a.attributes) && a.attributes.length > 0) {
    return a.attributes;
  }
  const platforms = [a.primaryPlatform, ...(a.secondaryPlatforms || [])]
    .filter(Boolean)
    .map((p) => formatPlatformLabel(p))
    .join(" / ");
  const items: AutoCastConfigAttribute[] = [];
  if (platforms) {
    items.push({
      key: "distribution_platforms",
      label: tr("分发平台", "Platforms"),
      labelEn: "Platforms",
      value: platforms,
      valueEn: platforms,
    });
  }
  const aud = pickLocale(a.audienceLabel, a.audienceLabelEn).trim();
  if (aud) {
    items.push({
      key: "target_audience",
      label: tr("受众定位", "Audience"),
      labelEn: "Audience",
      value: aud,
      valueEn: a.audienceLabelEn || aud,
    });
  }
  return items;
}

function stageLabel(stage: AutoCastEpisodeStage): string {
  switch (stage) {
    case "live_verified":
      return tr("线上已核验（与母版 SHA-256 一致）", "Live Verified (matches master SHA-256)");
    case "live_outdated":
      return tr("待勘误更新（已有修订母版）", "Revision Queued (updated master staged)");
    case "staged_pending_publish":
      return tr("金库/远端已就绪（待首发入账）", "Vault Staged (awaiting premiere publish)");
    case "local_sealed_only":
      return tr("仅车间封存（待同步至金库/发布机）", "Sealed Locally (awaiting vault/publish sync)");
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

  const matrixBadgeHtml =
    prod || pub
      ? `<span class="badge badge-neutral">${esc(tr(`${accounts.length} 账号 · ${Math.max(matrixView.topicDomains.length, 1)} 主题域`, `${accounts.length} Acct(s) · ${Math.max(matrixView.topicDomains.length, 1)} Domain(s)`))}</span>`
      : "";

  const headerHtml = `
    <section class="home-page-head">
      <div class="home-page-title-block">
        <div class="region-title-row">
          <h1>${esc(panelTitle)}</h1>
          <span class="badge badge-neutral">${esc(tr("私有空间", "Private Vault"))} · ${esc(ac.ownerEmail)} · AES-256-GCM</span>
          ${matrixBadgeHtml}
          <span class="badge ${badgeClassForState(ac.overallState)}">${esc(pipelineStateLabel(ac.overallState))}</span>
        </div>
        <p class="region-subtitle">${esc(localizeDynamicText(ac.headline))} — ${esc(localizeDynamicText(ac.subheadline))}</p>
      </div>
      <div class="home-page-actions">
        ${syncBadgeHtml(tr("生产车间", "Workshop"), ac.prodSyncMinutes, false)}
        ${syncBadgeHtml(tr("发布工位", "Publish Ops"), ac.pubSyncMinutes, Boolean(runnerActive))}
        <button type="button" id="test-autocast-alert-btn" class="btn btn-sm">${esc(tr("测试产线告警", "Test Pipeline Alert"))}</button>
      </div>
    </section>
  `;

  const noticeHtml = state.notice
    ? `<div class="notice-bar home-notice-bar" role="status">${esc(localizeDynamicText(state.notice))}</div>`
    : "";

  if (!prod && !pub) {
    root.innerHTML = `
      ${headerHtml}
      ${noticeHtml}
      <section class="section-card">
        <h2>${esc(tr("等待产线采集器首次推送", "Awaiting Initial Pipeline Telemetry Push"))}</h2>
        <p class="home-empty-hint">${tr("租户加密接收总线已就绪（<code>/api/ingest/autocast/production</code> 与 <code>/api/ingest/autocast/publish</code>），签发包含 <code>autocast</code> 权限域的 <code>opls_</code> 令牌并推送快照后将自动点亮多账号配置驱动矩阵。", "Encrypted tenant ingest endpoints (<code>/api/ingest/autocast/production</code> and <code>/api/ingest/autocast/publish</code>) are ready. Issue an <code>opls_</code> token with the <code>autocast</code> scope to light up the config-driven content matrix.")}</p>
      </section>
    `;
    root.querySelector<HTMLButtonElement>("#test-autocast-alert-btn")?.addEventListener("click", async (ev) => {
      await callbacks.onTestAlert(ev.currentTarget as HTMLButtonElement);
    });
    return;
  }

  // 1. Account & Engine Matrix Section
  const vault = matrixView.vault;
  const archStripHtml = (() => {
    const engineChips = matrixView.registeredEngines
      .map((eng) => `<span class="ac-arch-chip mono">${esc(eng)}</span>`)
      .join("");
    const vaultChip = vault
      ? `<span class="ac-arch-chip">${esc(tr(`NAS 媒体金库 ${vault.totalVaultGib.toFixed(2)} GiB${typeof vault.freeTib === "number" ? `（余 ${vault.freeTib.toFixed(1)} TiB）` : ""}`, `NAS Media Vault ${vault.totalVaultGib.toFixed(2)} GiB${typeof vault.freeTib === "number" ? ` (${vault.freeTib.toFixed(1)} TiB free)` : ""}`))}</span>`
      : "";
    const scratchChip =
      vault && typeof vault.studioScratchMib === "number"
        ? `<span class="ac-arch-chip">${esc(vault.studioScratchMib === 0 ? tr("车间本地暂存 0 MiB（纯图纸）", "Workshop Scratch 0 MiB (Blueprints Only)") : tr(`车间暂存 ${vault.studioScratchMib.toFixed(0)} MiB`, `Workshop Scratch ${vault.studioScratchMib.toFixed(0)} MiB`))}</span>`
        : "";
    const wsCount = matrixView.workshops?.length ?? 0;
    const stCount = matrixView.publishStations?.length ?? 0;
    const topoChip =
      wsCount > 0 || stCount > 0
        ? `<span class="ac-arch-chip">${esc(tr(`动态拓扑：${wsCount} 生产车间 · ${stCount} 发布工位（配置解耦）`, `Topology: ${wsCount} Workshops · ${stCount} Stations (Config-Bound)`))}</span>`
        : "";
    return `
      <div class="ac-arch-strip">
        <div class="ac-arch-group">
          <span>${esc(tr("注册引擎：", "Registered Engines:"))}</span>
          ${engineChips}
          ${topoChip}
        </div>
        <div class="ac-arch-group">
          ${vaultChip}
          ${scratchChip}
          <span class="ac-arch-chip">${esc(tr(`纳管选题 ${matrixView.totalTopicCount} 项`, `${matrixView.totalTopicCount} Tracked Topics`))}</span>
        </div>
      </div>
    `;
  })();

  const accountScopePillsHtml = `
    <div class="ac-filter-pills" role="tablist" aria-label="${esc(tr("账号矩阵视角切换", "Account Matrix Scope"))}">
      <button type="button" class="btn btn-sm ${!activeAccountId ? "btn-toggle-active" : ""}" data-ac-acct="">${esc(tr(`全部矩阵账号 (${accounts.length})`, `All Matrix Accounts (${accounts.length})`))}</button>
      ${accounts
        .map((a) => {
          const aName = pickLocale(a.displayName, a.displayNameEn);
          const countHint =
            a.sealedEpisodes > 0
              ? tr(`${a.sealedEpisodes}篇`, `${a.sealedEpisodes}items`)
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
      const splitAttrs = resolveAccountSplitAttributes(a);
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

      const attrsGridHtml =
        splitAttrs.length > 0
          ? `<div class="ac-attr-grid">${splitAttrs
              .slice(0, 6)
              .map(
                (attr) => `<div class="ac-attr-item" data-attr-key="${esc(attr.key)}">
                  <span class="ac-attr-k">${esc(pickLocale(attr.label, attr.labelEn))}</span>
                  <span class="ac-attr-v">${esc(pickLocale(attr.value, attr.valueEn))}</span>
                </div>`,
              )
              .join("")}</div>`
          : "";

      return `
        <button type="button" class="ac-account-card ${isSelected ? "is-selected" : ""}" data-ac-acct-card="${esc(a.accountId)}" aria-pressed="${isSelected ? "true" : "false"}">
          <div class="ac-account-head">
            <div>
              <div class="ac-account-title">
                <span>${esc(aName)}</span>
                <span class="ac-mini-tag mono">${esc(a.accountId)}</span>
              </div>
              <div class="ac-account-meta">
                ${esc(platforms)}${a.channels && a.channels.length > 0 ? ` · ${esc(tr(`${a.channels.length} 条内容管线`, `${a.channels.length} Channel(s)`))}` : ""}
              </div>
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
            ${a.engines.map((eng) => `<span class="ac-mini-tag is-engine mono">${esc(eng)}</span>`).join("")}
            ${a.mediaKinds.map((mk) => `<span class="ac-mini-tag">${esc(formatMediaKindLabel(mk))}</span>`).join("")}
            <span class="ac-mini-tag">${esc(tr(`${a.topicDomainCount} 主题域 · ${a.topicCount} 选题`, `${a.topicDomainCount} Domains · ${a.topicCount} Topics`))}</span>
            ${a.vaultGib > 0 ? `<span class="ac-mini-tag tabular">${esc(`${a.vaultGib.toFixed(2)} GiB`)}</span>` : ""}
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
              <div class="k">${esc(tr("封存 / 规划库存", "Sealed / Planned"))}</div>
              <div class="v tabular">${esc(invHeadline)}</div>
            </div>
            <div class="ac-acct-stat">
              <div class="k">${esc(tr("线上对齐进度", "Live Parity"))}</div>
              <div class="v tabular">${esc(liveHeadline)}</div>
            </div>
            <div class="ac-acct-stat">
              <div class="k">${esc(tr("累计播放", "Total Views"))}</div>
              <div class="v tabular">${a.totalViews > 0 ? fmtCompactNum(a.totalViews) : "--"}</div>
            </div>
            <div class="ac-acct-stat">
              <div class="k">${esc(tr("累计收藏 / 播藏率", "Saves / Save Rate"))}</div>
              <div class="v tabular">${a.totalCollects > 0 ? `${fmtCompactNum(a.totalCollects)} (${a.saveRatePct.toFixed(2)}%)` : "--"}</div>
            </div>
          </div>
        </button>
      `;
    })
    .join("");

  const accountMatrixSectionHtml = `
    <section class="section-card" style="margin-bottom:16px" aria-label="${esc(tr("多账号配置与产线绑定总览", "Config-Driven Account & Pipeline Matrix"))}">
      <div class="section-head">
        <div>
          <h2>${esc(tr("多账号配置与动态产线矩阵", "Config-Driven Multi-Account & Engine Matrix"))}</h2>
          <p class="region-subtitle" style="margin:2px 0 0">${esc(tr("账号属性、车间绑定与发布工位全部由配置文件驱动；点击任意卡片可按单账号下钻筛选", "Account attributes, workshop bindings, and dispatch stations are driven by declarative config; click any card to scope"))}</p>
        </div>
        ${accountScopePillsHtml}
      </div>
      ${archStripHtml}
      <div class="ac-account-grid">${accountCardsHtml}</div>
    </section>
  `;

  // Active Scope Banner (when Account or Topic Domain filter is active)
  const scopeBannerHtml =
    selectedAcct || selectedDomain
      ? `
      <div class="ac-scope-banner" role="region" aria-label="${esc(tr("当前矩阵筛选范围", "Active Matrix Filter Scope"))}">
        <div class="ac-scope-tags">
          <strong>${esc(tr("当前下钻视角：", "Active Scope:"))}</strong>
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

  // Scoped KPI Funnel computation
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

  const funnelHtml = `
    <section class="ac-funnel-grid" aria-label="${esc(tr("矩阵产线漏斗与交付水位", "Matrix Delivery & Playback Funnel"))}">
      <div class="ac-kpi-card">
        <div class="ac-kpi-head">
          <span>${esc(tr("1 · 已封存交付库存", "1 · Sealed Master Inventory"))}</span>
          <span class="badge ${prod?.summary.catalogCheckOk !== false ? "badge-ok" : "badge-warn"}">${esc(prod?.summary.catalogCheckOk !== false ? tr("金库 0 缺漏", "0 Missing Files") : tr("交付待核", "Verify Package"))}</span>
        </div>
        <div class="ac-kpi-val tabular">${scopedMetrics.sealedEpisodes}<small>${esc(tr(`篇 / ${scopedMetrics.totalSeries} 专题`, ` items / ${scopedMetrics.totalSeries} series`))}</small></div>
        <div class="ac-kpi-sub">${tr(`已完结上线 <strong>${scopedMetrics.graduatedSeriesCount}/${scopedMetrics.totalSeries}</strong> 专题${scopedMetrics.planningSeries > 0 ? ` · 在研 ${scopedMetrics.planningSeries} 专题 (${scopedMetrics.planningEps} 篇)` : ""}`, `Graduated live: <strong>${scopedMetrics.graduatedSeriesCount}/${scopedMetrics.totalSeries}</strong> series${scopedMetrics.planningSeries > 0 ? ` · Planning ${scopedMetrics.planningSeries} series (${scopedMetrics.planningEps} items)` : ""}`)}</div>
        <div class="ac-progress-track">
          <div class="ac-progress-seg ac-seg-verified" style="width:${Math.min(100, (scopedMetrics.sealedEpisodes / totalBase) * 100).toFixed(1)}%"></div>
        </div>
      </div>

      <div class="ac-kpi-card">
        <div class="ac-kpi-head">
          <span>${esc(tr("2 · 线上已发布对齐", "2 · Live Verified Parity"))}</span>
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
          <span>${esc(tr("3 · 待发队列与在研管线", "3 · Backlog & R&D Pipeline"))}</span>
          <span class="badge ${backlogTotal === 0 ? "badge-ok" : "badge-warn"}">${esc(backlogTotal === 0 ? tr("存量 100% 对齐", "100% Synced") : tr(`${backlogTotal} 篇待推进`, `${backlogTotal} queued`))}</span>
        </div>
        <div class="ac-kpi-val tabular">${pendingNewTotal}<small>${esc(tr("待首发", " queued"))}</small>${scopedMetrics.liveOutdatedEpisodes > 0 ? ` + ${scopedMetrics.liveOutdatedEpisodes}<small>${esc(tr("待更新", " rev"))}</small>` : ` · ${scopedMetrics.planningEps}<small>${esc(tr("篇在研", " in R&D"))}</small>`}</div>
        <div class="ac-kpi-sub">${esc(tr(`金库就绪待发 ${scopedMetrics.stagedPendingPublishEpisodes} 篇 · 待同步 ${scopedMetrics.localOnlyEpisodes} 篇${scopedMetrics.planningSeries > 0 ? ` · 新规划 ${scopedMetrics.planningSeries} 专题` : ""}`, `Vault staged ${scopedMetrics.stagedPendingPublishEpisodes} · Unsynced ${scopedMetrics.localOnlyEpisodes}${scopedMetrics.planningSeries > 0 ? ` · Planning ${scopedMetrics.planningSeries} series` : ""}`))}</div>
        <div class="ac-progress-track">
          <div class="ac-progress-seg ac-seg-verified" style="width:${backlogTotal === 0 && scopedMetrics.sealedEpisodes > 0 ? "100" : "0"}%"></div>
          <div class="ac-progress-seg ac-seg-staged" style="width:${backlogTotal > 0 ? ((scopedMetrics.stagedPendingPublishEpisodes / backlogTotal) * 100).toFixed(1) : "0"}%"></div>
          <div class="ac-progress-seg ac-seg-local" style="width:${backlogTotal > 0 ? ((scopedMetrics.localOnlyEpisodes / backlogTotal) * 100).toFixed(1) : "0"}%"></div>
          <div class="ac-progress-seg ac-seg-outdated" style="width:${backlogTotal > 0 ? ((scopedMetrics.liveOutdatedEpisodes / backlogTotal) * 100).toFixed(1) : "0"}%"></div>
        </div>
      </div>

      <div class="ac-kpi-card">
        <div class="ac-kpi-head">
          <span>${esc(tr("4 · 播放与收藏转化指标", "4 · Views & Save Conversion"))}</span>
          <span class="badge badge-ok">${esc(tr(`播藏率 ${saveRatePct}`, `Save Rate ${saveRatePct}`))}</span>
        </div>
        <div class="ac-kpi-val tabular">${scopedMetrics.totalViews > 0 ? fmtCompactNum(scopedMetrics.totalViews) : "--"}<small>${esc(tr("播放", " views"))}</small></div>
        <div class="ac-kpi-sub">${tr(`累计收藏 <strong>${scopedMetrics.totalCollects > 0 ? fmtCompactNum(scopedMetrics.totalCollects) : "--"}</strong> · 点赞 <strong>${scopedMetrics.totalLikes > 0 ? fmtCompactNum(scopedMetrics.totalLikes) : "--"}</strong>`, `Total saves <strong>${scopedMetrics.totalCollects > 0 ? fmtCompactNum(scopedMetrics.totalCollects) : "--"}</strong> · Likes <strong>${scopedMetrics.totalLikes > 0 ? fmtCompactNum(scopedMetrics.totalLikes) : "--"}</strong>`)}</div>
        <div class="ac-progress-track">
          <div class="ac-progress-seg ac-seg-verified" style="width:${scopedMetrics.totalViews > 0 ? "100" : "0"}%"></div>
        </div>
      </div>
    </section>
  `;

  // 2. Multi-Topic Inventory & Playback Aggregation Matrix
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
          <tr class="ac-topic-row ${isSel ? "is-selected" : ""}" data-ac-domain="${esc(d.domainId)}" title="${esc(tr("点击按该主题域筛选下方系列与热门作品", "Click to filter series and top items by this topic domain"))}">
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
                ${d.engines.map((eng) => `<span class="ac-mini-tag is-engine mono">${esc(eng)}</span>`).join("")}
                ${d.mediaKinds.map((mk) => `<span class="ac-mini-tag">${esc(formatMediaKindLabel(mk))}</span>`).join("")}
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
      <section class="section-card" style="margin-bottom:16px" aria-label="${esc(tr("多主题域库存与播放指标聚合矩阵", "Multi-Topic Inventory & Playback Aggregation Matrix"))}">
        <div class="section-head">
          <div>
            <h2>${esc(tr(`多主题域库存与播放聚合矩阵（共 ${sortedDomains.length} 个主题域）`, `Multi-Topic Inventory & Playback Matrix (${sortedDomains.length} Topic Domains)`))}</h2>
            <p class="region-subtitle" style="margin:2px 0 0">${esc(tr("聚合展示各主题域的选题规模、引擎产出与播放收藏转化；点击任意行可联动下钻筛选", "Aggregates topic volume, engine outputs, and views/save conversion per domain; click any row to drill down"))}</p>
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
                <th>${esc(tr("主题域 / 覆盖选题与引擎", "Topic Domain / Topics & Engines"))}</th>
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

  const globalPlanningSeries = ac.funnel.planningSeriesCount ?? 0;
  const globalPlanningEps = ac.funnel.planningEpisodesCount ?? 0;

  const prodLaneHtml = (() => {
    if (!prod) {
      return `
        <div class="ac-lane-card">
          <div class="ac-lane-header">
            <div>
              <h2 class="ac-lane-title"><span class="status-dot status-unknown"></span>${esc(tr("生产车间集群（Workshops）", "Production Workshop Cluster"))}</h2>
              <p class="ac-lane-sub">${esc(tr("等待车间节点采集器推送图纸索引与 NAS 金库交付快照", "Awaiting blueprint catalog & NAS vault delivery snapshot from workshop node"))}</p>
            </div>
          </div>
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
              const wsCap = pickLocale(ws.capabilitySummary || ws.specialty, ws.capabilitySummaryEn || ws.specialtyEn);
              const wsVolLabel =
                wsSealed > 0
                  ? tr(`封存 ${wsSealed} 篇`, `Sealed ${wsSealed}`)
                  : wsPlanned > 0
                    ? tr(`规划 ${wsPlanned} 篇`, `Plan ${wsPlanned}`)
                    : tr("通用待命", "Standby");
              const wsAttrsHtml =
                ws.attributes && ws.attributes.length > 0
                  ? `<div class="ac-bay-attrs">${ws.attributes
                      .slice(0, 3)
                      .map(
                        (at) =>
                          `<span class="ac-mini-tag">${esc(pickLocale(at.label, at.labelEn))}: ${esc(pickLocale(at.value, at.valueEn))}</span>`,
                      )
                      .join("")}</div>`
                  : "";
              return `<div class="ac-bay-card ${isFocus ? "is-focused" : ""}">
                <div class="ac-bay-top">
                  <span class="ac-bay-code">${esc(ws.workshopId)}</span>
                  ${ws.nodeSlot ? `<span class="ac-mini-tag mono">${esc(ws.nodeSlot)}</span>` : ""}
                </div>
                <div class="ac-bay-name">${esc(pickLocale(ws.name, ws.nameEn))}</div>
                <div class="ac-bay-meta">${esc(wsAcctLabel ? `${wsAcctLabel} · ${wsVolLabel}` : wsVolLabel)}</div>
                ${wsCap ? `<div class="ac-bay-meta">${esc(wsCap)}</div>` : ""}
                ${wsAttrsHtml}
              </div>`;
            })
            .join("")}</div>`
        : "";
    const waveHeadline = localizeDynamicText(
      wave?.wave || prod.summary.latestWaveLabel || tr("当前矩阵封存基线", "Current Matrix Sealed Baseline"),
    );
    const waveStageText = wave?.stage
      ? localizeDynamicText(wave.stage)
      : globalPlanningSeries > 0
        ? tr(`${globalPlanningSeries} 个新专题在研中`, `${globalPlanningSeries} series in active R&D`)
        : tr("已交付专题全量封存", "All delivered series sealed");
    return `
      <div class="ac-lane-card">
        <div class="ac-lane-header">
          <div>
            <h2 class="ac-lane-title">
              <span class="status-dot status-${prod.summary.catalogCheckOk ? "operational" : "degraded"}"></span>
              <span>${esc(prodTitleText)}</span>
            </h2>
            <p class="ac-lane-sub">${esc(tr("车间与账号主题配置解耦 · Git 图纸索引 · NAS 单副本媒体金库交接", "Workshops decoupled from account themes · Git blueprints · NAS media vault handoff"))}</p>
          </div>
          <span class="badge badge-neutral">${fmtLocalTime(prod.collectedAt)}</span>
        </div>

        ${workshopBaysHtml}

        <div class="ac-runner-box">
          <div class="ac-runner-top">
            <span class="ac-runner-title">${esc(waveHeadline)}</span>
            <span class="badge badge-ok">${esc(waveStageText)}</span>
          </div>
          <div class="ac-kpi-sub">
            ${tr(`正式已封存 <strong>${ac.funnel.totalSeries} 专题 / ${ac.funnel.sealedEpisodes} 篇</strong>`, `Official sealed: <strong>${ac.funnel.totalSeries} series / ${ac.funnel.sealedEpisodes} items</strong>`)}${globalPlanningSeries > 0 ? tr(` · 在研规划 <strong>${globalPlanningSeries} 专题 / ${globalPlanningEps} 篇</strong>`, ` · Planned R&D: <strong>${globalPlanningSeries} series / ${globalPlanningEps} items</strong>`) : ""}
            ${typeof prod.summary.latestWaveQaAvg === "number" ? tr(` · 多模态质检均分 <strong>${prod.summary.latestWaveQaAvg.toFixed(1)} / 50</strong>`, ` · Multimodal QA avg <strong>${prod.summary.latestWaveQaAvg.toFixed(1)} / 50</strong>`) : ""}
          </div>
          ${wave?.note ? `<div class="ac-kpi-sub">${esc(localizeDynamicText(wave.note))}</div>` : ""}
        </div>

        <div class="ac-gates-grid">
          <div class="ac-gate-pill ${prod.summary.catalogCheckOk ? "gate-ok" : "gate-bad"}">
            <span class="ac-gate-label">${esc(tr("金库交付门禁", "Vault Catalog Gate"))}</span>
            <span class="ac-gate-val">${esc(prod.summary.catalogCheckOk ? tr("已封存母版 0 缺漏", "0 missing master files") : tr("存在缺件待核", "Missing artifacts"))}</span>
          </div>
          <div class="ac-gate-pill ${prod.summary.qualityDebtCount === 0 ? "gate-ok" : "gate-warn"}">
            <span class="ac-gate-label">${esc(tr("交付完整性债", "Quality Debt"))}</span>
            <span class="ac-gate-val">${esc(prod.summary.qualityDebtCount === 0 ? tr("0 项清零", "0 items") : tr(`${prod.summary.qualityDebtCount} 项待补`, `${prod.summary.qualityDebtCount} open`))}</span>
          </div>
          <div class="ac-gate-pill ${(vitals?.diskFreeGib ?? 100) >= 25 ? "gate-ok" : "gate-warn"}">
            <span class="ac-gate-label">${esc(tr("车间磁盘余量", "Workshop Free Disk"))}</span>
            <span class="ac-gate-val">${esc(vitals ? tr(`${vitals.diskFreeGib.toFixed(0)} GiB 可用 (${vitals.diskUsedPct.toFixed(0)}%)`, `${vitals.diskFreeGib.toFixed(0)} GiB free (${vitals.diskUsedPct.toFixed(0)}%)`) : "--")}</span>
          </div>
        </div>
      </div>
    `;
  })();

  const pubLaneHtml = (() => {
    if (!pub) {
      return `
        <div class="ac-lane-card">
          <div class="ac-lane-header">
            <div>
              <h2 class="ac-lane-title"><span class="status-dot status-unknown"></span>${esc(tr("发布调度工位集群（Dispatch Stations）", "Publish Dispatch Stations"))}</h2>
              <p class="ac-lane-sub">${esc(tr("等待发布工位节点推送台账与探针心跳", "Awaiting ledger & runner heartbeat from publish dispatch node"))}</p>
            </div>
          </div>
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
        ? tr("RUNNING · 实时发布中", "RUNNING · Publishing")
        : r.state === "stalled"
          ? tr("STALLED · 疑似卡死", "STALLED · No Progress")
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
              const stCap = pickLocale(st.capabilitySummary || st.specialty, st.capabilitySummaryEn || st.specialtyEn);
              const stRunState = st.runnerState || "idle";
              const stStateBadge =
                stRunState === "running"
                  ? tr("发布中", "Running")
                  : stRunState === "paused"
                    ? tr("配额待续", "Cooldown")
                    : st.online === false
                      ? tr("镜像在线", "Git Mirror")
                      : tr("在线待命", "Standby");
              const stAttrsHtml =
                st.attributes && st.attributes.length > 0
                  ? `<div class="ac-bay-attrs">${st.attributes
                      .slice(0, 3)
                      .map(
                        (at) =>
                          `<span class="ac-mini-tag">${esc(pickLocale(at.label, at.labelEn))}: ${esc(pickLocale(at.value, at.valueEn))}</span>`,
                      )
                      .join("")}</div>`
                  : "";
              return `<div class="ac-bay-card ${isFocus ? "is-focused" : ""}">
                <div class="ac-bay-top">
                  <span class="ac-bay-code">${esc(st.stationId)}</span>
                  <span class="ac-mini-tag">${esc(stStateBadge)}${st.nodeSlot ? ` · ${esc(st.nodeSlot)}` : ""}</span>
                </div>
                <div class="ac-bay-name">${esc(pickLocale(st.name, st.nameEn))}</div>
                <div class="ac-bay-meta">${esc(stAcctNames || st.stationId)}</div>
                <div class="ac-bay-meta">${esc(tr(`已核验 ${stLive} 篇${stQueued > 0 ? ` · 待发 ${stQueued}` : ""}`, `Live ${stLive}${stQueued > 0 ? ` · Queued ${stQueued}` : ""}`))}</div>
                ${stCap ? `<div class="ac-bay-meta">${esc(stCap)}</div>` : ""}
                ${stAttrsHtml}
              </div>`;
            })
            .join("")}</div>`
        : "";

    return `
      <div class="ac-lane-card">
        <div class="ac-lane-header">
          <div>
            <h2 class="ac-lane-title">
              <span class="status-dot status-${runnerDot}"></span>
              <span>${esc(pubTitleText)}</span>
            </h2>
            <p class="ac-lane-sub">${esc(tr("工位载体可热切换 · 账号级单写者台账隔离 · NAS /tmp 按需拉取", "Hot-swappable station nodes · per-account single-writer ledger · NAS /tmp staging"))}</p>
          </div>
          <span class="badge ${r.state === "stalled" ? "badge-bad" : r.state === "running" ? "badge-ok" : r.state === "paused" ? "badge-warn" : "badge-neutral"}">${esc(runnerBadgeLabel)}</span>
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
          <div class="ac-gate-pill ${g.screenLocked && !g.opencliDaemonActive ? "gate-warn" : "gate-ok"}">
            <span class="ac-gate-label">${esc(tr("1 · 屏幕锁状态", "1 · Screen Lock"))}</span>
            <span class="ac-gate-val">${esc(g.screenLocked ? (g.opencliDaemonActive ? tr("已锁屏 (免解锁就绪)", "Locked (Lock-Free Ready)") : tr("已锁屏 (Locked)", "Locked")) : tr("已解锁 (Unlocked)", "Unlocked"))}</span>
          </div>
          <div class="ac-gate-pill ${g.caffeinateActive ? "gate-ok" : r.state === "running" || r.state === "paused" ? "gate-warn" : ""}">
            <span class="ac-gate-label">${esc(tr("2 · 防休眠保活", "2 · Sleep Inhibit"))}</span>
            <span class="ac-gate-val">${esc(g.caffeinateActive ? tr("caffeinate 激活", "caffeinate active") : tr("未激活（随系统休眠）", "Inactive (OS sleep allowed)"))}</span>
          </div>
          <div class="ac-gate-pill ${g.opencliDaemonActive ? "gate-ok" : r.state === "running" ? "gate-bad" : ""}">
            <span class="ac-gate-label">${esc(tr("3 · 浏览器 CDP 桥", "3 · Browser CDP Bridge"))}</span>
            <span class="ac-gate-val">${esc(g.opencliDaemonActive ? tr("守护进程在线", "Daemon online") : tr("待唤醒", "Standby"))}</span>
          </div>
          <div class="ac-gate-pill ${g.batchLockHeld && !lockOwnedByActiveRunner ? "gate-bad" : "gate-ok"}">
            <span class="ac-gate-label">${esc(tr("4 · 单写者并发锁", "4 · Single-Writer Lock"))}</span>
            <span class="ac-gate-val">${esc(g.batchLockHeld ? (r.state === "running" ? tr("当前批次持有", "Held by active batch") : lockOwnedByActiveRunner ? tr("守护进程持有 (待续)", "Held by daemon (waiting)") : tr("残留锁占用!", "Stale lock held!")) : tr("无锁空闲", "Clear"))}</span>
          </div>
          <div class="ac-gate-pill ${g.queuePaused ? "gate-warn" : "gate-ok"}">
            <span class="ac-gate-label">${esc(tr("5 · 队列暂停闸门", "5 · Queue Pause Gate"))}</span>
            <span class="ac-gate-val">${esc(g.queuePaused ? `${tr("保护待续", "Paused")}${g.pauseReason ? ` (${g.pauseReason})` : ""}` : tr("正常放行", "Open"))}</span>
          </div>
          <div class="ac-gate-pill ${g.diskFreeGib >= 20 ? "gate-ok" : "gate-warn"}">
            <span class="ac-gate-label">${esc(tr("6 · 工位机磁盘", "6 · Station Host Disk"))}</span>
            <span class="ac-gate-val">${esc(tr(`${g.diskFreeGib.toFixed(0)} GiB 可用 (${g.diskUsedPct.toFixed(0)}%)`, `${g.diskFreeGib.toFixed(0)} GiB free (${g.diskUsedPct.toFixed(0)}%)`))}</span>
          </div>
        </div>

        ${
          pendingTotalQueue > 0
            ? `
            <div>
              <button type="button" id="ac-toggle-queues-btn" class="btn btn-sm">
                ${esc(state.showPendingQueues ? tr("收起待发交接清单", "Hide Handoff Queue") : tr(`展开待执行清单（共 ${pendingTotalQueue} 篇）`, `Show Handoff Queue (${pendingTotalQueue} items)`))}
              </button>
            </div>
          `
            : ""
        }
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
          <h2>${esc(tr("交接队列明细（单写者串行消费）", "Handoff Queue Details (Single-Writer Serial)"))}</h2>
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

  const dupNotes = pub?.ledgerSummary.dupNotes ?? 0;
  const dupEps = pub?.ledgerSummary.dupEpisodes ?? 0;
  const unresolved = pub?.ledgerSummary.unresolvedTasks ?? 0;
  const alignRate =
    ac.funnel.liveTotalEpisodes > 0
      ? ((ac.funnel.liveAlignedEpisodes / ac.funnel.liveTotalEpisodes) * 100).toFixed(1)
      : "100.0";

  const historyStripHtml = (() => {
    if (!ac.history || ac.history.length === 0) return "";
    const recent = ac.history.slice(-14);
    const items = recent
      .map(
        (d) => `
        <div class="ac-guard-cell" style="padding:8px 10px">
          <div class="k mono">${esc(d.dayUtc.slice(5))}</div>
          <div class="v tabular" style="font-size:13.5px">${d.liveTotalEpisodes} <span style="font-weight:400;font-size:11px;color:var(--text-muted)">${esc(tr("线上", "live"))}</span></div>
          <div class="k tabular">${esc(tr(`封存 ${d.sealedEpisodes} 篇`, `Sealed ${d.sealedEpisodes}`))}</div>
        </div>
      `,
      )
      .join("");
    return `
      <div style="margin-top:12px">
        <div class="ac-kpi-sub" style="margin-bottom:6px">${esc(tr("近期每日产出封存与上线水位轨迹（UTC 日期快照）", "Recent Daily Sealed & Live Trajectory (UTC Snapshots)"))}</div>
        <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:8px">${items}</div>
      </div>
    `;
  })();

  const guardrailsHtml = `
    <section class="section-card" style="margin-bottom:16px" aria-label="${esc(tr("三方账本一致性与质量门禁护栏", "Tri-Party Ledger Parity & Quality Guardrails"))}">
      <div class="section-head">
        <div>
          <h2>${esc(tr("三方账本对账与质量硬防线", "Tri-Party Ledger Reconciliation & Quality Guardrails"))}</h2>
          <p class="region-subtitle" style="margin:2px 0 0">${esc(tr("车间图纸目录 ↔ NAS 共享金库母版 ↔ 线上 content_ledger.json 跨账号 SHA-256 核账", "Workshop catalog ↔ NAS shared media vault ↔ Live content_ledger.json SHA-256 verification"))}</p>
        </div>
        <span class="badge ${dupNotes === 0 && dupEps === 0 ? "badge-ok" : "badge-bad"}">
          ${esc(dupNotes === 0 && dupEps === 0 ? tr("Single-Writer 零冲突", "Single-Writer Zero Conflict") : tr("检测到台账冲突!", "Ledger Conflict Detected!"))}
        </span>
      </div>
      <div class="ac-guardrail-grid">
        <div class="ac-guard-cell">
          <div class="k">${esc(tr("重复笔记 (DUP_NOTES)", "Duplicate Notes (DUP_NOTES)"))}</div>
          <div class="v tabular" style="color:${dupNotes === 0 ? "var(--ok)" : "var(--bad)"}">${dupNotes}</div>
        </div>
        <div class="ac-guard-cell">
          <div class="k">${esc(tr("重复条目 (DUP_ITEMS)", "Duplicate Items (DUP_ITEMS)"))}</div>
          <div class="v tabular" style="color:${dupEps === 0 ? "var(--ok)" : "var(--bad)"}">${dupEps}</div>
        </div>
        <div class="ac-guard-cell">
          <div class="k">${esc(tr("线上母版 SHA 对齐率", "Live SHA-256 Parity"))}</div>
          <div class="v tabular">${alignRate}%</div>
        </div>
        <div class="ac-guard-cell">
          <div class="k">${esc(tr("未决/待复核任务", "Unresolved Tasks"))}</div>
          <div class="v tabular" style="color:${unresolved === 0 ? "var(--text-primary)" : "var(--warn)"}">${unresolved}</div>
        </div>
        <div class="ac-guard-cell">
          <div class="k">${esc(tr("最新波次质检均分", "Latest Wave QA Avg"))}</div>
          <div class="v tabular">${typeof prod?.summary.latestWaveQaAvg === "number" ? `${prod.summary.latestWaveQaAvg.toFixed(1)} / 50` : "--"}</div>
        </div>
        <div class="ac-guard-cell">
          <div class="k">${esc(tr("智能卡死告警状态", "Smart Stall Watchdog"))}</div>
          <div class="v" style="font-size:13.5px">${esc(ac.deadman.status === "alerting" ? tr("告警激活中", "Alert Active") : tr("休眠免打扰就绪", "Sleep-Aware Ready"))}</div>
        </div>
      </div>
      ${historyStripHtml}
    </section>
  `;

  // 3. Full-Series Reconciliation Grid (Scoped to Account + Topic Domain)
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

  // Auto-show planning series if the user drilled into a pre-launch account/domain with 0 delivered series
  const effectiveSeriesFilter: AutoCastSeriesFilter =
    state.filter === "delivered" && deliveredSeriesList.length === 0 && planningScopedSeriesCount > 0
      ? "all"
      : state.filter;

  const q = state.search.trim().toLowerCase();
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
    if (!q) return true;
    const domText = `${s.topicDomainLabel || ""} ${s.topicDomainLabelEn || ""}`.toLowerCase();
    if (
      s.displayName.toLowerCase().includes(q) ||
      s.seriesId.toLowerCase().includes(q) ||
      domText.includes(q)
    ) {
      return true;
    }
    return s.episodes.some((e) => e.title.toLowerCase().includes(q) || e.episodeDir.toLowerCase().includes(q));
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

  const seriesCardsHtml = sortedSeries
    .map((s) => {
      const hasBacklog = s.stagedPendingCount > 0 || s.liveOutdatedCount > 0 || s.localOnlyCount > 0;
      const isPlanningOnly = s.sealedCount === 0 && s.liveVerifiedCount === 0;
      const statusPillText = isPlanningOnly
        ? tr(`在研 ${s.plannedCount} 篇`, `Planning ${s.plannedCount}`)
        : s.graduated
          ? tr(`${s.liveVerifiedCount}/${s.plannedCount} 已上线`, `${s.liveVerifiedCount}/${s.plannedCount} Live`)
          : tr(`已上 ${s.liveVerifiedCount}/${s.plannedCount}`, `Live ${s.liveVerifiedCount}/${s.plannedCount}`);
      const domLabel = pickLocale(s.topicDomainLabel, s.topicDomainLabelEn);
      const acctLabel = pickLocale(s.accountName, s.accountNameEn);
      const cellsHtml = s.episodes
        .map((ep) => {
          const epKey = `${s.accountId || defaultAcctId}::${s.seriesId}::${ep.episodeId}`;
          const isSel = state.selectedEpisodeKey === epKey;
          const label = String(ep.number).padStart(2, "0");
          const durTip = fmtDurationSec(ep.durationSeconds);
          const tip = `${s.displayName} · ${label} ${ep.title}${durTip ? ` (${durTip})` : ""} | ${stageLabel(ep.stage)}${ep.noteId ? ` | Note ${ep.noteId}` : ""}`;
          return `<button type="button" class="ac-ep-cell ac-stage-${esc(ep.stage)} ${isSel ? "is-selected" : ""}" data-ep-key="${esc(epKey)}" title="${esc(tip)}">${esc(label)}</button>`;
        })
        .join("");

      return `
        <div class="ac-series-card ${hasBacklog ? "has-backlog" : ""}">
          <div class="ac-series-top">
            <div class="ac-series-name">${esc(s.displayName)}</div>
            <span class="ac-style-tag ${s.graduated ? "is-papercut" : ""}">${esc(statusPillText)}</span>
          </div>
          <div class="ac-series-tags">
            ${!activeAccountId && accounts.length > 1 && acctLabel ? `<span class="ac-mini-tag">${esc(acctLabel)}</span>` : ""}
            ${domLabel ? `<span class="ac-mini-tag">${esc(domLabel)}</span>` : ""}
            ${s.engineId ? `<span class="ac-mini-tag is-engine mono">${esc(s.engineId)}</span>` : ""}
            ${s.mediaKind && s.mediaKind !== "video" ? `<span class="ac-mini-tag">${esc(formatMediaKindLabel(s.mediaKind))}</span>` : ""}
          </div>
          <div class="ac-ep-cells">${cellsHtml}</div>
          <div class="ac-series-foot">
            <span class="tabular">${esc(isPlanningOnly ? tr(`${s.engineId || "opl-autocast"} 规划筹备中`, `${s.engineId || "opl-autocast"} planned`) : tr(`核验 ${s.liveVerifiedCount}/${s.plannedCount} 篇${s.stagedPendingCount > 0 ? ` · 待发 ${s.stagedPendingCount}` : ""}${s.liveOutdatedCount > 0 ? ` · 待更 ${s.liveOutdatedCount}` : ""}`, `Verified ${s.liveVerifiedCount}/${s.plannedCount}${s.stagedPendingCount > 0 ? ` · Queued ${s.stagedPendingCount}` : ""}${s.liveOutdatedCount > 0 ? ` · Rev ${s.liveOutdatedCount}` : ""}`))}</span>
            <span class="tabular">${esc(s.views > 0 ? `▶ ${fmtCompactNum(s.views)} · ★ ${fmtCompactNum(s.collects)}` : isPlanningOnly ? tr("待投产", "Pre-launch") : tr("待首发/累积中", "Staged / Accumulating"))}</span>
          </div>
        </div>
      `;
    })
    .join("");

  const inspectorHtml = selectedInfo
    ? (() => {
        const durFormatted = fmtDurationSec(selectedInfo.ep.durationSeconds);
        const shotFormatted =
          typeof selectedInfo.ep.shotCount === "number" && selectedInfo.ep.shotCount > 0
            ? tr(`${selectedInfo.ep.shotCount} 镜`, `${selectedInfo.ep.shotCount} shots`)
            : "";
        return `
      <div class="ac-ep-inspector" role="region" aria-label="${esc(tr("选中作品对账详情", "Selected Item Reconciliation Details"))}">
        <div>
          <strong>${esc(selectedInfo.series.displayName)} · ${esc(tr(`#${String(selectedInfo.ep.number).padStart(2, "0")}：`, `#${String(selectedInfo.ep.number).padStart(2, "0")}: `))}${esc(selectedInfo.ep.title)}</strong>
          <div class="ac-kpi-sub" style="margin-top:3px">
            ${esc(tr("状态：", "Stage: "))}<strong>${esc(stageLabel(selectedInfo.ep.stage))}</strong>
            ${selectedInfo.series.engineId ? ` · ${esc(tr("引擎：", "Engine: "))}<code>${esc(selectedInfo.series.engineId)}</code>` : ""}
            ${durFormatted ? ` · ${esc(tr("时长：", "Duration: "))}<strong>${esc(durFormatted)}</strong>` : ""}
            ${shotFormatted ? ` · ${esc(tr("镜头：", "Shots: "))}<strong>${esc(shotFormatted)}</strong>` : ""}
            ${selectedInfo.ep.localVideoSha12 ? ` · ${esc(tr("金库母版 SHA：", "Vault Master SHA: "))}<code>${esc(selectedInfo.ep.localVideoSha12)}</code>` : ""}
            ${selectedInfo.ep.liveVideoSha12 ? ` · ${esc(tr("线上台账 SHA：", "Live Ledger SHA: "))}<code>${esc(selectedInfo.ep.liveVideoSha12)}</code>` : ""}
            ${selectedInfo.ep.noteId ? ` · Note ID: <code>${esc(selectedInfo.ep.noteId)}</code>` : ""}
            ${selectedInfo.ep.qaScore50 !== null ? ` · ${esc(tr("质检分：", "QA Score: "))}<strong>${selectedInfo.ep.qaScore50}/50</strong>` : ""}
          </div>
        </div>
        <button type="button" id="ac-clear-ep-btn" class="btn btn-sm">${esc(tr("关闭详情", "Close"))}</button>
      </div>
    `;
      })()
    : "";

  const matrixSectionHtml = `
    <section class="section-card" style="margin-bottom:16px" aria-label="${esc(tr("全专题全景对账矩阵", "Full-Series Reconciliation Matrix"))}">
      <div class="section-head">
        <div>
          <h2>${esc(tr(`专题全景对账矩阵（已交付 ${deliveredSeriesList.length} 专题 / ${scopedMetrics.sealedEpisodes} 篇${planningScopedSeriesCount > 0 ? ` · 在研 ${planningScopedSeriesCount} 专题` : ""}）`, `Series Reconciliation Matrix (Delivered ${deliveredSeriesList.length} Series / ${scopedMetrics.sealedEpisodes} Items${planningScopedSeriesCount > 0 ? ` · Planning ${planningScopedSeriesCount} Series` : ""})`))}</h2>
          <p class="region-subtitle" style="margin:2px 0 0">${esc(tr("点击任意编号色块可展开核查生产引擎、成片时长/镜头数、金库母版与线上 SHA-256 指纹及 Note ID", "Click any cell to inspect engine, duration/shots, vault master vs. live SHA-256 digests, and Note ID"))}</p>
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
          <button type="button" class="btn btn-sm ${effectiveSeriesFilter === "popular" ? "btn-toggle-active" : ""}" data-ac-filter="popular">${esc(tr(`高收藏热门专题 (${topPopularIds.size})`, `Top Saved (${topPopularIds.size})`))}</button>
        </div>
        <input type="search" id="ac-series-search" class="ac-search-input" placeholder="${esc(tr("搜索专题、主题或作品标题…", "Search series, topic, or item…"))}" value="${esc(state.search)}" aria-label="${esc(tr("搜索专题或单篇作品", "Search series or items"))}" />
      </div>

      <div class="ac-legend-row">
        <span><i class="ac-legend-dot ac-stage-live_verified"></i>${esc(tr(`线上已核验对齐 (${scopedMetrics.liveAlignedEpisodes})`, `Live Verified (${scopedMetrics.liveAlignedEpisodes})`))}</span>
        <span><i class="ac-legend-dot ac-stage-staged_pending_publish"></i>${esc(tr(`金库就绪待首发 (${scopedMetrics.stagedPendingPublishEpisodes})`, `Vault Staged (${scopedMetrics.stagedPendingPublishEpisodes})`))}</span>
        <span><i class="ac-legend-dot ac-stage-local_sealed_only"></i>${esc(tr(`车间封存待同步 (${scopedMetrics.localOnlyEpisodes})`, `Workshop Unsynced (${scopedMetrics.localOnlyEpisodes})`))}</span>
        ${scopedMetrics.liveOutdatedEpisodes > 0 ? `<span><i class="ac-legend-dot ac-stage-live_outdated"></i>${esc(tr(`修订待更新 (${scopedMetrics.liveOutdatedEpisodes})`, `Revision Queued (${scopedMetrics.liveOutdatedEpisodes})`))}</span>` : ""}
        ${scopedMetrics.planningEps > 0 ? `<span><i class="ac-legend-dot ac-stage-planned"></i>${esc(tr(`在研规划中 (${scopedMetrics.planningEps})`, `In Planning (${scopedMetrics.planningEps})`))}</span>` : ""}
      </div>

      ${inspectorHtml}

      <div class="ac-series-grid" style="margin-top:12px">
        ${seriesCardsHtml || `<div class="ac-kpi-sub">${esc(tr("无匹配当前筛选条件的专题", "No series match the active filter"))}</div>`}
      </div>
    </section>
  `;

  // 4. Audience Traffic & Evergreen Topic Compass (Scoped)
  const compassHtml = (() => {
    const metrics = pub?.metrics;
    const topEps = (metrics?.topEpisodes ?? []).filter((e) => {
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
    const snapTimeLabel = metrics?.refreshedAt ? fmtLocalTime(metrics.refreshedAt) : tr("待同步", "awaiting sync");

    return `
      <section class="section-card" aria-label="${esc(tr("真实流量反馈与热门选题洞察", "Audience Traffic & Evergreen Topic Compass"))}">
        <div class="section-head">
          <div>
            <h2>${esc(tr("真实流量反馈与热门选题罗盘", "Audience Traffic & Evergreen Topic Compass"))}</h2>
            <p class="region-subtitle" style="margin:2px 0 0">${esc(tr(`基于创作者后台快照（${snapTimeLabel}）洞察高收藏长尾选题，反哺多账号续更与跨媒介衍生`, `Derived from creator console snapshot (${snapTimeLabel}) to guide multi-account sequels and cross-media spin-offs`))}</p>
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
          <div class="ac-guardrail-grid" style="grid-template-columns:repeat(5,minmax(0,1fr));margin-bottom:14px">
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
          <div>
            <h3 style="font-size:13.5px;margin:0 0 8px">${esc(tr("高转化代表作品 Top 10", "Top 10 High-Conversion Items"))}</h3>
            <div class="ac-table-wrap">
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

          <div>
            <h3 style="font-size:13.5px;margin:0 0 8px">${esc(tr("高收藏热门专题 Top 10", "Top 10 Most-Saved Series"))}</h3>
            <div class="ac-table-wrap">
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
                            <td><strong>${esc(c.displayName)}</strong> <span class="ac-kpi-sub">(${esc(tr(`${c.episodeCount}篇`, `${c.episodeCount} items`))})</span></td>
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
    accountMatrixSectionHtml,
    scopeBannerHtml,
    funnelHtml,
    topicMatrixSectionHtml,
    `<section class="ac-lanes-grid" aria-label="${esc(tr("车间与工位实时运行态势", "Workshop & Station Live Operational Lanes"))}">${prodLaneHtml}${pubLaneHtml}</section>`,
    pendingQueueTableHtml,
    guardrailsHtml,
    matrixSectionHtml,
    compassHtml,
  ].join("");

  root.querySelector<HTMLButtonElement>("#test-autocast-alert-btn")?.addEventListener("click", async (ev) => {
    await callbacks.onTestAlert(ev.currentTarget as HTMLButtonElement);
  });

  root.querySelector<HTMLButtonElement>("#ac-toggle-queues-btn")?.addEventListener("click", () => {
    state.showPendingQueues = !state.showPendingQueues;
    callbacks.onStateChange();
  });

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

  root.querySelectorAll<HTMLButtonElement>("[data-ac-acct-card]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const raw = btn.dataset.acAcctCard || "";
      if (raw) toggleAccountScope(raw);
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
    const caret = searchInput.selectionStart ?? searchInput.value.length;
    state.search = searchInput.value;
    callbacks.onStateChange();
    const nextInput = root.querySelector<HTMLInputElement>("#ac-series-search");
    if (nextInput) {
      nextInput.focus({ preventScroll: true });
      nextInput.setSelectionRange(caret, caret);
    }
  });

  root.querySelectorAll<HTMLButtonElement>("[data-ep-key]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.epKey || null;
      state.selectedEpisodeKey = state.selectedEpisodeKey === key ? null : key;
      callbacks.onStateChange();
    });
  });

  root.querySelector<HTMLButtonElement>("#ac-clear-ep-btn")?.addEventListener("click", () => {
    state.selectedEpisodeKey = null;
    callbacks.onStateChange();
  });
}
