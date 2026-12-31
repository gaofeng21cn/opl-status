import type {
  AutoCastReconciledEpisode,
  AutoCastReconciledSeries,
  AutoCastV3DashboardSnapshot,
  AutoCastView,
} from "../../../src/types.ts";
import { esc } from "../../shared/format.ts";
import { tr } from "../../shared/i18n.ts";
import {
  readLocalReviewConsoleBaseUrl,
  renderEpisodeReviewActionLinksHtml,
} from "../../shared/local-review-console.ts";
import type { AutoCastPageState } from "../autocast.ts";

import { enSafe, getActionUiMeta, resolveAccountDisplay } from "./format-helpers.ts";
import { infoTipHtml } from "./layout-state.ts";
import {
  getPlatformUiMeta,
  inferSeriesPlatform,
  normalizePlatformId,
  renderPlatformBadgeHtml,
  renderPlatformFilterChipHtml,
  sortPlatformIds,
} from "./platform-ui.ts";

const PUBLISH_ACTIONS_SET = new Set([
  "publish_new",
  "swap_video",
  "swap_cover",
  "swap_copy",
  "swap_carousel",
  "republish_deleted",
]);

export function resolveEpisodePendingAction(ep: AutoCastReconciledEpisode, seriesMediaKind?: string): string {
  if (ep.pendingAction) return ep.pendingAction;
  if (ep.stage === "live_outdated") return seriesMediaKind === "image_carousel" ? "swap_carousel" : "swap_video";
  if (ep.stage === "staged_pending_publish") return "publish_new";
  if (ep.stage === "local_sealed_only") return "build_video";
  return "build_video";
}

interface PendingEpisodeRow {
  seriesKey: string;
  legacySeriesKey: string;
  seriesId: string;
  seriesName: string;
  editionLabel: string | null;
  editionLabelEn: string | null;
  firstPublishedAt: string | null;
  scheduledPremiereDate: string | null;
  accountId: string;
  accountLabel: string;
  targetPlatform: string;
  episode: AutoCastReconciledEpisode;
  canonicalEpisodeKey: string;
  actionKey: string;
  actionLabel: string;
  actionCls: string;
}

export function buildPendingQueueDrilldownHtml(
  ac: AutoCastView,
  v3: AutoCastV3DashboardSnapshot | undefined,
  state: AutoCastPageState,
): string {
  const allSeries: AutoCastReconciledSeries[] = ac.reconciledSeries || [];
  if (allSeries.length === 0) return "";

  const activeAcct = state.liveAccountFilter || null;
  const activePlat = state.livePlatformFilter ? normalizePlatformId(state.livePlatformFilter) : null;
  const activeAct = state.livePendingActionFilter || null;
  const searchRaw = (state.livePendingSearch || "").trim();
  const searchLower = searchRaw.toLowerCase();
  const configuredConsoleUrl = readLocalReviewConsoleBaseUrl();

  const rows: PendingEpisodeRow[] = [];
  const countsByAction = new Map<string, number>();
  const countsByPlatform = new Map<string, number>();
  let totalHeldPublishCount = 0;
  let totalReleasablePublishCount = 0;

  const platformsByLegacyKey = new Map<string, Set<string>>();
  for (const s of allSeries) {
    const aid = s.accountId || "default";
    const lk = `${aid}::${s.seriesId}`;
    const pid = inferSeriesPlatform(
      s.targetPlatform,
      s.seriesId,
      v3?.overview?.accounts_meta?.[aid]?.primary_platform,
    );
    let set = platformsByLegacyKey.get(lk);
    if (!set) {
      set = new Set();
      platformsByLegacyKey.set(lk, set);
    }
    set.add(pid);
  }

  for (const s of allSeries) {
    const aid = s.accountId || "default";
    if (activeAcct && aid !== activeAcct) continue;
    const acctDisp = resolveAccountDisplay(ac, v3, aid).label;
    const platId = inferSeriesPlatform(
      s.targetPlatform,
      s.seriesId,
      v3?.overview?.accounts_meta?.[aid]?.primary_platform,
    );
    const platMeta = getPlatformUiMeta(platId);
    for (const ep of s.episodes || []) {
      if (ep.stage === "live_verified") continue;
      countsByPlatform.set(platId, (countsByPlatform.get(platId) || 0) + 1);
      if (activePlat && platId !== activePlat) continue;
      const actKey = resolveEpisodePendingAction(ep, s.mediaKind);
      countsByAction.set(actKey, (countsByAction.get(actKey) || 0) + 1);
      if (PUBLISH_ACTIONS_SET.has(actKey)) {
        if (ep.isHeld) totalHeldPublishCount += 1;
        else totalReleasablePublishCount += 1;
      }
      if (activeAct === "__held_only__" && !ep.isHeld) continue;
      if (activeAct === "__releasable_only__" && (ep.isHeld || !PUBLISH_ACTIONS_SET.has(actKey))) continue;
      if (activeAct && activeAct !== "__held_only__" && activeAct !== "__releasable_only__" && actKey !== activeAct) {
        continue;
      }
      if (searchLower) {
        const hay = `${s.displayName} ${platId} ${platMeta.label} ${s.editionLabel || ""} ${s.editionLabelEn || ""} ${s.firstPublishedAt || ""} ${s.scheduledPremiereDate || ""} ${ep.title} ${acctDisp} ${ep.noteId || ""} ${(ep.holdIds || []).join(" ")}`.toLowerCase();
        if (!hay.includes(searchLower)) continue;
      }
      const meta = getActionUiMeta(actKey);
      const canonicalEpisodeKey = ep.episodeKey || `${aid}:${s.seriesId}:${ep.episodeId}`;
      const legacySeriesKey = `${aid}::${s.seriesId}`;
      const hasPlatCollision = (platformsByLegacyKey.get(legacySeriesKey)?.size || 0) > 1;
      rows.push({
        seriesKey: hasPlatCollision ? `${aid}::${platId}::${s.seriesId}` : legacySeriesKey,
        legacySeriesKey,
        seriesId: s.seriesId,
        seriesName: s.displayName || s.seriesId,
        editionLabel: s.editionLabel || null,
        editionLabelEn: s.editionLabelEn || null,
        firstPublishedAt: s.firstPublishedAt || null,
        scheduledPremiereDate: s.scheduledPremiereDate || null,
        accountId: aid,
        accountLabel: acctDisp,
        targetPlatform: platId,
        episode: ep,
        canonicalEpisodeKey,
        actionKey: actKey,
        actionLabel: meta.label,
        actionCls: meta.cls,
      });
    }
  }

  const totalAllPlatforms = [...countsByPlatform.values()].reduce((acc, n) => acc + n, 0);
  const totalUnfiltered = [...countsByAction.values()].reduce((acc, n) => acc + n, 0);
  if (totalAllPlatforms === 0 && !activeAct && !activePlat && !searchRaw) return "";

  const groupsMap = new Map<
    string,
    {
      seriesKey: string;
      legacySeriesKey: string;
      seriesName: string;
      editionLabel: string | null;
      editionLabelEn: string | null;
      firstPublishedAt: string | null;
      scheduledPremiereDate: string | null;
      accountId: string;
      accountLabel: string;
      targetPlatform: string;
      items: PendingEpisodeRow[];
      actCounts: Map<string, number>;
      heldItemsCount: number;
    }
  >();
  for (const r of rows) {
    let g = groupsMap.get(r.seriesKey);
    if (!g) {
      g = {
        seriesKey: r.seriesKey,
        legacySeriesKey: r.legacySeriesKey,
        seriesName: r.seriesName,
        editionLabel: r.editionLabel,
        editionLabelEn: r.editionLabelEn,
        firstPublishedAt: r.firstPublishedAt,
        scheduledPremiereDate: r.scheduledPremiereDate,
        accountId: r.accountId,
        accountLabel: r.accountLabel,
        targetPlatform: r.targetPlatform,
        items: [],
        actCounts: new Map(),
        heldItemsCount: 0,
      };
      groupsMap.set(r.seriesKey, g);
    }
    g.items.push(r);
    g.actCounts.set(r.actionKey, (g.actCounts.get(r.actionKey) || 0) + 1);
    if (r.episode.isHeld) g.heldItemsCount += 1;
  }
  const groups = [...groupsMap.values()].sort((a, b) => b.items.length - a.items.length);
  const DEFAULT_SERIES_LIMIT = 8;
  const showAll = Boolean(state.livePendingExpanded) || Boolean(searchRaw);
  const visibleGroups = showAll ? groups : groups.slice(0, DEFAULT_SERIES_LIMIT);

  const actionOrder = [
    "swap_video",
    "swap_cover",
    "swap_copy",
    "swap_carousel",
    "publish_new",
    "republish_deleted",
    "build_audio",
    "build_srt",
    "build_video",
    "build_cover",
  ];
  const actionKeys = [
    ...actionOrder.filter((k) => (countsByAction.get(k) || 0) > 0),
    ...[...countsByAction.keys()].filter((k) => !actionOrder.includes(k)),
  ];
  const holdFilterPills =
    totalHeldPublishCount > 0
      ? [
          `<button type="button" class="ac-lf-q-pill ${activeAct === "__releasable_only__" ? "is-active" : ""}" data-lf-pend-act="__releasable_only__">${esc(tr(`可发布待同步 (${totalReleasablePublishCount})`, `Releasable (${totalReleasablePublishCount})`))}</button>`,
          `<button type="button" class="ac-lf-q-pill is-hold-pill ${activeAct === "__held_only__" ? "is-active" : ""}" data-lf-pend-act="__held_only__">${esc(tr(`已暂扣 Hold (${totalHeldPublishCount})`, `Held (${totalHeldPublishCount})`))}</button>`,
        ]
      : [];
  const filterPillsHtml = [
    `<button type="button" class="ac-lf-q-pill ${!activeAct ? "is-active" : ""}" data-lf-pend-act="">${esc(tr(`全部待处理 (${totalUnfiltered})`, `All Pending (${totalUnfiltered})`))}</button>`,
    ...holdFilterPills,
    ...actionKeys.map((k) => {
      const m = getActionUiMeta(k);
      const cnt = countsByAction.get(k) || 0;
      return `<button type="button" class="ac-lf-q-pill ${activeAct === k ? "is-active" : ""}" data-lf-pend-act="${esc(k)}">${esc(m.label)} (${cnt})</button>`;
    }),
  ].join("");

  const orderedPlatforms = sortPlatformIds(countsByPlatform.keys());
  const platformBarHtml =
    orderedPlatforms.length >= 2 || activePlat
      ? `<div class="ac-lf-queue-plat-bar" role="group" aria-label="${esc(tr("按发布平台筛选", "Filter by publish platform"))}">
          <span class="ac-lf-queue-plat-label">${esc(tr("发布平台", "Platform"))}</span>
          <button type="button" class="ac-lf-q-pill ${!activePlat ? "is-active" : ""}" data-lf-plat="">${esc(tr(`全部 (${totalAllPlatforms})`, `All (${totalAllPlatforms})`))}</button>
          ${orderedPlatforms
            .map((pid) => renderPlatformFilterChipHtml(pid, countsByPlatform.get(pid) || 0, activePlat === pid, { attrName: "data-lf-plat" }))
            .join("")}
        </div>`
      : "";

  const groupsHtml =
    visibleGroups.length > 0
      ? visibleGroups
          .map((g) => {
            const isExp =
              state.expandedPendingSeriesKey === g.seriesKey ||
              state.expandedPendingSeriesKey === g.legacySeriesKey;
            const heldGroupPill =
              g.heldItemsCount > 0
                ? `<span class="ac-lf-mini-pill is-hold tabular">${esc(tr(`暂扣 ${g.heldItemsCount}`, `Held ${g.heldItemsCount}`))}</span>`
                : "";
            const actSummary = [
              heldGroupPill,
              ...[...g.actCounts.entries()].map(([k, cnt]) => {
                const m = getActionUiMeta(k);
                return `<span class="ac-lf-mini-pill ${esc(m.cls)} tabular">${esc(m.label)} ${cnt}</span>`;
              }),
            ]
              .filter(Boolean)
              .join("");
            const epListHtml = isExp
              ? `<div class="ac-lf-queue-ep-list">${g.items
                  .map((it) => {
                    const ep = it.episode;
                    const durTxt = typeof ep.durationSeconds === "number" ? `${ep.durationSeconds.toFixed(0)}s` : "";
                    const qaTxt =
                      typeof ep.qaScore50 === "number"
                        ? tr(`审片 ${ep.qaScore50.toFixed(1)}`, `QA ${ep.qaScore50.toFixed(1)}`)
                        : "";
                    const noteTxt = ep.noteId ? tr(`笔记 ${ep.noteId.slice(0, 8)}`, `Note ${ep.noteId.slice(0, 8)}`) : "";
                    const metaTxt = [qaTxt, durTxt, noteTxt].filter(Boolean).join(" · ");
                    const holdStateBadge = ep.isHeld
                      ? `<span class="ac-lf-mini-pill is-hold" title="${esc((ep.holdIds || []).join(", "))}">${esc(tr("已暂扣 Hold", "Held"))}</span>`
                      : PUBLISH_ACTIONS_SET.has(it.actionKey) && totalHeldPublishCount > 0
                        ? `<span class="ac-lf-mini-pill is-done">${esc(tr("可发布待同步", "Releasable"))}</span>`
                        : "";
                    const reviewLinksHtml = renderEpisodeReviewActionLinksHtml(
                      it.canonicalEpisodeKey,
                      configuredConsoleUrl,
                      true,
                    );
                    return `
                      <div class="ac-lf-queue-ep-row ${ep.isHeld ? "is-held-row" : ""}">
                        <span class="ac-lf-queue-ep-num tabular">#${String(ep.number || 1).padStart(2, "0")}</span>
                        <span class="ac-lf-queue-ep-title" title="${esc(ep.title)}">${esc(ep.title)}</span>
                        ${holdStateBadge}
                        <span class="ac-lf-mini-pill ${esc(it.actionCls)}">${esc(it.actionLabel)}</span>
                        ${metaTxt ? `<span class="ac-lf-queue-ep-meta tabular">${esc(metaTxt)}</span>` : ""}
                        ${reviewLinksHtml ? `<span class="ac-lf-queue-ep-actions">${reviewLinksHtml}</span>` : ""}
                      </div>
                    `;
                  })
                  .join("")}</div>`
              : "";
            const editionTxt =
              g.editionLabel || g.editionLabelEn ? enSafe(g.editionLabel, g.editionLabelEn, "") : "";
            const dateBadgeHtml = g.firstPublishedAt
              ? `<span class="ac-lf-date-tag is-pub tabular">${esc(tr(`首发 ${g.firstPublishedAt}`, `First ${g.firstPublishedAt}`))}</span>`
              : g.scheduledPremiereDate
                ? `<span class="ac-lf-date-tag is-sched tabular">${esc(tr(`排期 ${g.scheduledPremiereDate}`, `Sched ${g.scheduledPremiereDate}`))}</span>`
                : `<span class="ac-lf-date-tag is-unsched">${esc(tr("待排期", "Unscheduled"))}</span>`;
            return `
              <div class="ac-lf-queue-series-wrap ${isExp ? "is-expanded" : ""}">
                <button type="button" class="ac-lf-queue-series-row" data-lf-pend-series="${esc(g.seriesKey)}" aria-expanded="${isExp ? "true" : "false"}">
                  <div class="ac-lf-queue-series-main">
                    ${renderPlatformBadgeHtml(g.targetPlatform, { compact: true, extraClass: "is-micro" })}
                    <span class="ac-mini-tag">${esc(g.accountLabel)}</span>
                    ${editionTxt ? `<span class="ac-lf-edition-tag">${esc(editionTxt)}</span>` : ""}
                    <strong class="ac-lf-queue-series-name">${esc(g.seriesName)}</strong>
                    ${dateBadgeHtml}
                  </div>
                  <div class="ac-lf-queue-series-right">
                    <div class="ac-lf-queue-series-acts">${actSummary}</div>
                    <span class="ac-lf-queue-series-count tabular">${esc(tr(`${g.items.length} 集`, `${g.items.length} ep`))} ${isExp ? "▴" : "▾"}</span>
                  </div>
                </button>
                ${epListHtml}
              </div>
            `;
          })
          .join("")
      : `<div class="ac-lf-slot-idle-note">${esc(tr("当前筛选条件下暂无待处理单集", "No pending episodes match this filter"))}</div>`;

  const canToggleMore = !searchRaw && groups.length > DEFAULT_SERIES_LIMIT;
  return `
    <section id="ac-lf-pending-queue" class="section-card ac-lf-section ac-lf-queue-panel" aria-label="${esc(tr("待处理与待同步队列明细", "Pending Queue Breakdown"))}">
      <div class="ac-lf-sec-head">
        <h2>
          <span>${esc(tr(`待处理与待同步队列明细（${rows.length} 集 · ${groups.length} 个专题）`, `Pending Queue Breakdown (${rows.length} items · ${groups.length} series)`))}</span>
          ${infoTipHtml(tr("队列下钻说明", "Queue Drill-down Guide"), [
            tr(
              "此处完整列出尚未与片库定版完全对齐的每一集（含原位换视频、原位换封面、原位换图文、新片待首发、重发修复及待制作），并明确区分「可发布待同步」与「已暂扣（Hold）」。",
              "Lists every episode not yet aligned with its vault master and distinguishes releasable items from active Publish Holds.",
            ),
          ])}
        </h2>
      </div>
      <div class="ac-lf-queue-top-bar">
        ${platformBarHtml}
        <div class="ac-lf-queue-search-wrap">
          <input type="search" id="ac-lf-pending-search" class="ac-lf-queue-search" placeholder="${esc(tr("搜专题名 / 版本 / 首发日期 / 笔记 ID…", "Search series / edition / date / note ID…"))}" value="${esc(searchRaw)}" aria-label="${esc(tr("筛选待处理队列", "Filter pending queue"))}" />
        </div>
      </div>
      <div class="ac-lf-queue-toolbar" role="group" aria-label="${esc(tr("按待执行动作筛选", "Filter by pending action"))}">
        ${filterPillsHtml}
      </div>
      <div class="ac-lf-queue-groups">${groupsHtml}</div>
      ${
        canToggleMore
          ? `<div class="ac-lf-queue-more-row">
              <button type="button" id="ac-lf-toggle-pending-series-btn" class="btn btn-sm">
                ${esc(showAll ? tr(`收起至前 ${DEFAULT_SERIES_LIMIT} 个专题`, `Show Top ${DEFAULT_SERIES_LIMIT} Series`) : tr(`展开全部 ${groups.length} 个专题`, `Show All ${groups.length} Series`))}
              </button>
            </div>`
          : ""
      }
    </section>
  `;
}
