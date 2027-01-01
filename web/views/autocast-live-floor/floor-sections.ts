import type {
  AutoCastLiveFloorAlert,
  AutoCastLiveFloorCategory,
  AutoCastLiveFloorEpisode,
  AutoCastLiveFloorInPlaceWave,
  AutoCastLiveFloorNode,
  AutoCastLiveFloorNodeAccountRuntime,
  AutoCastLiveFloorPremiereDay,
  AutoCastLiveFloorSlotItem,
  AutoCastLiveFloorStage,
  AutoCastLiveFloorWorkerPool,
  AutoCastReconciledEpisode,
  AutoCastReconciledSeries,
  AutoCastStoredLiveFloorSnapshot,
  AutoCastV3AccountEditionTelemetry,
  AutoCastV3DashboardSnapshot,
  AutoCastV3EditionTelemetry,
  AutoCastV3PreprodTask,
  AutoCastV3QuarantineRepairEvent,
  AutoCastV3SubEngineSummary,
  AutoCastView,
} from "../../../src/types.ts";
import { esc, fmtLocalTime } from "../../shared/format.ts";
import { getUiLocale, tr } from "../../shared/i18n.ts";
import type { AutoCastPageState, AutoCastRenderCallbacks } from "../autocast.ts";


import {
  CJK_RE,
  DEFAULT_FACTORY_CARD_ORDER,
  DEFAULT_FACTORY_COLLAPSED_CARDS,
  DEFAULT_FINISHED_LIMIT,
  FACTORY_COLLAPSED_STORAGE_KEY,
  FACTORY_ORDER_STORAGE_KEY,
  announceDeckUpdate,
  infoTipHtml,
  persistFactoryLayout,
  resolveCollapsedCardSet,
  resolveOrderedFactoryCardIds,
  type FactoryCardId,
  type FactoryDeckCardItem,
} from "./layout-state.ts";
import { formatStructuredAlertDetail, isMachineDiagnosticString } from "./alerts-format.ts";
import {
  categoryMeta,
  compactDisplayTitle,
  compactEtaText,
  compactFinishedDetail,
  enSafe,
  fmtUptime,
  formatAgoSec,
  formatCountdownUntil,
  formatStopwatchSec,
  friendlyMachineName,
  friendlyStageName,
  getActionUiMeta,
  humanizeInternalTerms,
  isVoiceSlotItem,
  normalizeSubItemRows,
  poolStateBadge,
  rankLiveFloorNode,
  renderSubItemsList,
  resolveAccountDisplay,
  shortStepWord,
  stripRedundantAlertPrefix,
  synthesizeFallbackLiveFloor,
} from "./format-helpers.ts";
import {
  buildClusterComputeFenceSummaryHtml,
  buildNodeProtocolTooltipLines,
  buildNodeRuntimeSubEngineStripHtml,
  compareEditionSemverTuple,
  nodeSubEngineShortLabel,
  parseEditionSemverTuple,
  shortProtocolTag,
} from "./node-protocol-strip.ts";
import {
  buildV3StatePlanePanelHtml,
  buildV3SubEngineEditionPanelHtml,
  resolveStagePluginLabel,
  resolveSubEngineUiMeta,
  resolveSurgicalActionUiMeta,
} from "./v3-state-plane-panel.ts";
import {
  buildQuarantineRepairChipHtml,
  buildQuarantineRepairPanelHtml,
  collectLiveQuarantinedInfo,
  describeRepairedArtifactTarget,
  formatAsciiEpisodeSlug,
  formatRepairEngineBadge,
  humanizeAttemptLogSummary,
  lookupOverviewEpisodeMeta,
  resolveRepairCategoryLabel,
} from "./quarantine-panel.ts";
import { buildPendingQueueDrilldownHtml, resolveEpisodePendingAction } from "./pending-queue-panel.ts";
import {
  collectPlatformBreakdownByPlatform,
  formatPlatformBucketTooltip,
  getPlatformUiMeta,
  inferSchedulePlatform,
  normalizePlatformId,
  renderPlatformBadgeHtml,
  renderPlatformFilterChipHtml,
  resolveXhsHoldLabel,
  sortPlatformIds,
} from "./platform-ui.ts";
import { buildPublishHoldsBannerHtml, buildQuietGuardrailChipHtml, isV3MaintenancePauseActive } from "../autocast-holds-panel.ts";
import { readLocalReviewConsoleBaseUrl, renderEpisodeReviewActionLinksHtml } from "../../shared/local-review-console.ts";

export function buildAutoCastLiveFloorHtml(
  ac: AutoCastView,
  state: AutoCastPageState,
): string {
  const lf = ac.liveFloor ?? synthesizeFallbackLiveFloor(ac);
  const hasRealtimePayload = Boolean(ac.liveFloor);
  const transport = state.liveTransport ?? (hasRealtimePayload ? "cloud_pulse" : "snapshot");
  const syncSec = ac.liveFloorSyncSeconds ?? null;

  const runningEpisodes = lf.activeEpisodes.filter((e) => e.status === "running");
  const recentFinishedEpisodes = lf.activeEpisodes.filter((e) => e.status !== "running");

  const transportBadge =
    transport === "local_sse"
      ? `<span class="ac-lf-transport-pill is-sse"><i class="ac-lf-pulse-dot"></i>${esc(tr("本机实时直连 · 每秒自动刷新", "Live Local Stream · 1s Auto-Refresh"))}</span>`
      : transport === "cloud_pulse"
        ? `<span class="ac-lf-transport-pill is-cloud"><i class="ac-lf-pulse-dot"></i>${esc(tr("云端实时同步 · 每 5 秒刷新", "Live Cloud Sync · 5s Auto-Refresh"))}</span>`
        : `<span class="ac-lf-transport-pill is-snap">${esc(tr("片库快照 · 正在连接实时流", "Library Snapshot · Connecting Live Stream"))}</span>`;

  const g = lf.guardian;
  const wl = lf.workloads;
  const nextWinIso = wl.newPublish.nextWindowIso || "";
  const countdownText = nextWinIso ? formatCountdownUntil(nextWinIso) : "";

  const guardianHealNote = enSafe(g.lastHealSummary, g.lastHealSummaryEn, "");
  const guardianTipLines = [
    tr(
      `纳管工作池：${g.poolsRunning} 运行中 / 共 ${g.managedPoolsTotal} 项（已完工 ${g.poolsCompleted} 项）`,
      `Managed pools: ${g.poolsRunning} running / ${g.managedPoolsTotal} total (${g.poolsCompleted} completed)`,
    ),
    g.totalAutoHeals > 0
      ? tr(`累计断点自动自愈：${g.totalAutoHeals} 次`, `Total auto-heals: ${g.totalAutoHeals}`)
      : "",
    guardianHealNote,
  ];

  const guardianStripHtml = `
    <section id="ac-lf-zone-overview" class="ac-lf-telemetry-strip" aria-label="${esc(tr("实时刷新状态与三屏快速定位", "Live Refresh Status & Three-Zone Quick Jump"))}">
      <div class="ac-lf-strip-left">
        ${transportBadge}
        <span class="ac-arch-chip ${g.vaultMounted ? "is-healthy" : "is-warn"} tabular">
          ${esc(g.vaultMounted ? tr("NAS 片库已连接", "NAS Connected") : tr("NAS 片库未连接!", "NAS Disconnected!"))}
        </span>
        <span class="ac-arch-chip ${g.online ? "is-healthy" : "is-warn"} tabular">
          ${esc(
            g.online
              ? g.uptimeSeconds > 0
                ? tr(`自动续跑守护 · ${fmtUptime(g.uptimeSeconds)}`, `Auto-Resume · ${fmtUptime(g.uptimeSeconds)}`)
                : tr("V4 状态中枢在线", "V4 State Hub Online")
              : tr("守护待启动", "Guardian Standby"),
          )}
          ${g.online ? infoTipHtml(tr("后台守护运行状态", "Auto-Resume Guardian"), guardianTipLines) : ""}
        </span>
        __HEALTH_PILLS_SLOT__
        ${
          nextWinIso
            ? `<span class="ac-arch-chip is-healthy tabular">
                ${esc(tr("下一 00:06 窗口 ", "Next 00:06 Window "))}
                <strong class="mono" data-live-countdown-to="${esc(nextWinIso)}">${esc(countdownText)}</strong>
              </span>`
            : ""
        }
      </div>
      <div class="ac-lf-strip-right tabular">
        <nav class="ac-lf-jump-pills" aria-label="${esc(tr("分区快速定位", "Quick Jump"))}">
          <button type="button" class="ac-lf-jump-btn" data-lf-jump="ac-lf-zone-overview">${esc(tr("① 总览", "1 · Overview"))}</button>
          <button type="button" class="ac-lf-jump-btn" data-lf-jump="ac-lf-card-conveyor">${esc(tr("② 流水线", "2 · Pipeline"))}</button>
          <button type="button" class="ac-lf-jump-btn" data-lf-jump="ac-lf-card-finished">${esc(tr("③ 完工排期", "3 · Finished"))}</button>
        </nav>
        <div class="ac-lf-layout-controls" role="group" aria-label="${esc(tr("卡片布局控制", "Card Layout Controls"))}">
          <button type="button" id="ac-lf-toggle-all-cards-btn" class="ac-lf-jump-btn" data-lf-toggle-all-mode="collapse" aria-expanded="true">${esc(tr("全部收起", "Collapse All"))}</button>
          <button type="button" id="ac-lf-reset-layout-btn" class="ac-lf-jump-btn">${esc(tr("恢复默认布局", "Reset Layout"))}</button>
        </div>
        <span class="ac-lf-clock">${esc(tr("更新：", "Updated: "))}${fmtLocalTime(lf.collectedAt)}</span>
        ${
          syncSec !== null && transport !== "local_sse"
            ? `<span class="badge ${syncSec <= 20 ? "badge-ok" : "badge-neutral"}">${esc(formatAgoSec(syncSec))}</span>`
            : ""
        }
      </div>
      <div id="ac-lf-live-region" class="ac-lf-sr-only" aria-live="polite" aria-atomic="true"></div>
    </section>
  `;

  const v3PanelHtml = buildV3StatePlanePanelHtml(ac, lf, state);
  const qRepairPanelHtml = buildQuarantineRepairPanelHtml(ac, lf, state);
  const v3EditionPanelHtml = buildV3SubEngineEditionPanelHtml(ac, lf, state);
  const isV3Floor = Boolean(lf.v3Snapshot);

  // Proactive Milestone & Anomaly Alert Center (Zone 1)
  const maintenancePauseOnFloor = isV3MaintenancePauseActive(lf.v3Snapshot);
  const v3FallbackAlerts: AutoCastLiveFloorAlert[] =
    Array.isArray(lf.v3Snapshot?.alerts) && lf.v3Snapshot!.alerts!.length > 0
      ? lf.v3Snapshot!.alerts!
          .filter(
            (a) =>
              !(maintenancePauseOnFloor && a.code === "vault_throughput_zero") &&
              !(
                a.code === "quarantined_episodes" &&
                Boolean(lf.v3Snapshot?.quarantine_repair?.enabled) &&
                Number(lf.v3Snapshot?.quarantine_repair?.quarantined_active ?? 0) > 0 &&
                Number(lf.v3Snapshot?.quarantine_repair?.exhausted_count ?? 0) === 0
              ),
          )
          .map((a) => ({
            id: a.code,
            level: a.level === "critical" ? "critical" : a.level === "warn" ? "warn" : "ok",
            title: a.title,
            ...(a.title_en ? { titleEn: a.title_en } : {}),
            detail: a.detail,
            ...(a.detail_en ? { detailEn: a.detail_en } : {}),
          }))
      : [];
  const baseAlertsList: AutoCastLiveFloorAlert[] =
    lf.alerts && lf.alerts.length > 0 ? [...lf.alerts] : [...v3FallbackAlerts];
  const laggingOnlineViewNodes = (lf.nodes || []).filter(
    (n) => n.online && n.nodeId !== "PUB-03" && n.versionFenceState === "lagging",
  );
  if (
    laggingOnlineViewNodes.length > 0 &&
    !baseAlertsList.some((a) => String(a.id || "").startsWith("v3_version_fence_lagging"))
  ) {
    const idsText = laggingOnlineViewNodes.map((n) => n.nodeId).join(", ");
    const lagDetailText = laggingOnlineViewNodes
      .map((n) => {
        const items = (n.laggingSubEngines || [])
          .map((tok) => {
            const m = String(tok || "").trim().match(/^([a-z0-9_:.-]+):([^<]+)<(.+)$/i);
            if (!m) return tok;
            return `${nodeSubEngineShortLabel(m[1] || "")} v${m[2]} (${tr(`需 v${m[3]}+`, `requires v${m[3]}+`)})`;
          })
          .join(", ");
        return items ? `${n.nodeId}: ${items}` : n.nodeId;
      })
      .join(" · ");
    const synthAlert: AutoCastLiveFloorAlert = {
      id: `v3_version_fence_lagging:${laggingOnlineViewNodes.map((n) => n.nodeId).join("|")}`,
      level: "warn",
      title:
        laggingOnlineViewNodes.length === 1
          ? tr(
              `在线算力节点 ${idsText} 子引擎版本落后，已被版本栅栏自动拦截`,
              `Online compute node ${idsText} sub-engine lagging — automatically fenced out`,
            )
          : tr(
              `${laggingOnlineViewNodes.length} 台在线算力节点（${idsText}）子引擎版本落后，已被版本栅栏自动拦截`,
              `${laggingOnlineViewNodes.length} online compute nodes (${idsText}) lagging — automatically fenced out`,
            ),
      detail: tr(
        `${lagDetailText} · 新任务已自动切流至达标节点，同步工作台清单后热重载即恢复`,
        `${lagDetailText} · Jobs routed to aligned nodes; sync workbench manifest to hot-reload`,
      ),
    };
    const insIdx = baseAlertsList.findIndex((a) => a.level !== "critical");
    if (insIdx < 0) baseAlertsList.push(synthAlert);
    else baseAlertsList.splice(insIdx, 0, synthAlert);
  }
  const alertsList: AutoCastLiveFloorAlert[] = baseAlertsList;
  const alertsOn = Boolean(state.liveAlertsEnabled);
  const critAlertCnt = alertsList.filter((a) => a.level === "critical").length;
  const warnAlertCnt = alertsList.filter((a) => a.level === "warn").length;
  const toolbarStatusHtml =
    critAlertCnt > 0 || warnAlertCnt > 0
      ? `
        ${critAlertCnt > 0 ? `<span class="ac-lf-alert-count-pill is-critical tabular">${esc(tr(`异常 ${critAlertCnt}`, `${critAlertCnt} error`))}</span>` : ""}
        ${warnAlertCnt > 0 ? `<span class="ac-lf-alert-count-pill is-warn tabular">${esc(tr(`留意 ${warnAlertCnt}`, `${warnAlertCnt} attention`))}</span>` : ""}
      `
      : `<span class="ac-lf-alert-count-pill is-ok">${esc(tr("自动修复优先 · 零人工待办", "Auto-Repair first · 0 human action needed"))}</span>`;
  const alertSectionHtml = `
    <section class="ac-lf-alert-bar" aria-label="${esc(tr("完工播报与发布异常主动提醒", "Completion Milestones & Publish Health Alerts"))}">
      <div class="ac-lf-alert-toolbar">
        <div class="ac-lf-alert-toolbar-meta">${toolbarStatusHtml}</div>
        <div class="ac-lf-alert-actions">
          <button type="button" id="ac-lf-toggle-alerts-btn" class="btn btn-sm ${alertsOn ? "is-active-alert-btn" : ""}" aria-pressed="${alertsOn ? "true" : "false"}">
            ${esc(alertsOn ? tr("桌面提醒：已开启", "Alerts: ON") : tr("开启桌面提醒", "Enable Alerts"))}
          </button>
          <button type="button" id="ac-lf-test-alert-btn" class="btn btn-sm">
            ${esc(tr("测试提醒", "Test Alert"))}
          </button>
        </div>
      </div>
      <div class="ac-lf-alert-items">
        ${
          alertsList.length > 0
            ? alertsList
                .map((a) => {
                  const lvl = a.level || "ok";
                  const aTitle = humanizeInternalTerms(stripRedundantAlertPrefix(enSafe(a.title, a.titleEn, "Status Update")));
                  const parsedDetail = formatStructuredAlertDetail(a.detail, a.detailEn, humanizeInternalTerms, {
                    problemType: a.problemType,
                    failureDomain: a.failureDomain,
                    autoRepairTier: a.autoRepairTier,
                    chips: a.chips,
                    chipsEn: a.chipsEn,
                    actionHint: a.actionHint,
                    actionHintEn: a.actionHintEn,
                    rawDiagnostic: a.rawDiagnostic,
                  });
                  const tagText =
                    lvl === "critical"
                      ? tr("异常报错", "ERROR")
                      : lvl === "perf"
                        ? tr("性能提示", "PERF HINT")
                        : lvl === "warn"
                          ? tr("需留意", "ATTENTION")
                          : lvl === "milestone"
                            ? tr("完工播报", "MILESTONE")
                            : tr("巡检正常", "HEALTHY");
                  return `
                    <div class="ac-lf-alert-item is-${esc(lvl)}">
                      <span class="ac-lf-alert-badge is-${esc(lvl)}">${esc(tagText)}</span>
                      <div class="ac-lf-alert-copy">
                        <strong class="ac-lf-alert-title">${esc(aTitle)}</strong>
                        ${parsedDetail.summary ? `<p class="ac-lf-alert-summary">${esc(parsedDetail.summary)}</p>` : ""}
                        ${
                          parsedDetail.chips.length > 0
                            ? `<div class="ac-lf-alert-chips">${parsedDetail.chips
                                .map((chip) => `<span class="ac-lf-alert-chip mono tabular">${esc(chip)}</span>`)
                                .join("")}</div>`
                            : ""
                        }
                        ${
                          parsedDetail.rawCode
                            ? `<details class="ac-lf-alert-raw"><summary>${esc(tr("查看原始诊断码", "Raw diagnostic detail"))}</summary><pre class="mono">${esc(parsedDetail.rawCode)}</pre></details>`
                            : ""
                        }
                      </div>
                    </div>
                  `;
                })
                .join("")
            : `<div class="ac-lf-alert-item is-ok"><span class="ac-lf-alert-badge is-ok">${esc(tr("巡检正常", "HEALTHY"))}</span><div class="ac-lf-alert-copy"><strong class="ac-lf-alert-title">${esc(tr("全工作站流水线与独立发布工作站运行平稳", "All workstations and publish queues operating normally"))}</strong></div></div>`
        }
      </div>
    </section>
  `;

  // Zone 1: 4 Master Workload Cards — 5-Row Subgrid Pixel-Aligned
  const activeCat = state.liveCategoryFilter || null;
  const remakePct = wl.remake.total > 0 ? Math.min(100, (wl.remake.completed / wl.remake.total) * 100) : 0;
  const remakeQuarantined = isV3Floor
    ? Math.max(0, Number(wl.remake.quarantined ?? lf.v3Snapshot?.conservation_check?.quarantined_count ?? 0))
    : 0;
  const remakeAutoHealing =
    remakeQuarantined > 0 &&
    Boolean(
      wl.remake.quarantineAutoHealing ??
        (lf.v3Snapshot?.quarantine_repair?.enabled &&
          (lf.v3Snapshot?.quarantine_repair?.in_flight ||
            Number(lf.v3Snapshot?.quarantine_repair?.queued_count || 0) > 0 ||
            Number(lf.v3Snapshot?.quarantine_repair?.cooldown_retry_count || 0) > 0)),
    );
  const remakeQuarantinedPct =
    remakeQuarantined > 0 && wl.remake.total > 0
      ? Math.min(Math.max(0, 100 - remakePct), (remakeQuarantined / wl.remake.total) * 100)
      : 0;
  const newProdPct = wl.newProd.total > 0 ? Math.min(100, (wl.newProd.completed / wl.newProd.total) * 100) : 0;
  const npBreakdown = (() => {
    if (!isV3Floor) return null;
    if (wl.newProd.breakdown) return wl.newProd.breakdown;
    const ccFallback = lf.v3Snapshot?.conservation_check;
    if (!ccFallback) return null;
    const acctsFallback = Object.values(lf.v3Snapshot?.accounts || {});
    let swapSum = 0;
    let premSum = 0;
    for (const a of acctsFallback) {
      const ab = a.action_breakdown || {};
      swapSum +=
        Number(ab.swap_video || 0) + Number(ab.swap_cover || 0) + Number(ab.swap_copy || 0) + Number(ab.swap_carousel || 0) + Number(ab.republish_deleted || 0);
      premSum += Number(ab.publish_new || 0);
    }
    const aligned = Number(ccFallback.aligned_count || 0);
    const blocked = Number(ccFallback.quarantined_count || 0) + Number(ccFallback.blocked_compliance_count || 0);
    const vaultPending = Number(ccFallback.vault_pending_count || 0);
    if (swapSum === 0 && premSum === 0 && Number(ccFallback.live_pending_count || 0) > 0) {
      swapSum = Number(ccFallback.live_pending_count || 0);
    }
    return {
      aligned,
      syncing: swapSum,
      premiereQueued: premSum,
      vaultPending,
      blocked,
      livePublished: aligned + swapSum,
    };
  })();
  const npTotalBase = Math.max(1, wl.newProd.total || (npBreakdown ? npBreakdown.aligned + npBreakdown.syncing + npBreakdown.premiereQueued + npBreakdown.vaultPending + npBreakdown.blocked : 0));
  const npAlignedPct = npBreakdown ? Math.min(100, (npBreakdown.aligned / npTotalBase) * 100) : newProdPct;
  const npSyncingPct = npBreakdown ? Math.min(Math.max(0, 100 - npAlignedPct), (npBreakdown.syncing / npTotalBase) * 100) : 0;
  const npPremierePct = npBreakdown ? Math.min(Math.max(0, 100 - npAlignedPct - npSyncingPct), (npBreakdown.premiereQueued / npTotalBase) * 100) : 0;
  const npBlockedPct = npBreakdown ? Math.min(Math.max(0, 100 - npAlignedPct - npSyncingPct - npPremierePct), (npBreakdown.blocked / npTotalBase) * 100) : 0;
  const npLiveAlignPct =
    npBreakdown && npBreakdown.livePublished > 0
      ? ((npBreakdown.aligned / npBreakdown.livePublished) * 100).toFixed(1)
      : "100.0";
  const npIsAllRollingOut = Boolean(
    isV3Floor &&
      wl.newProd.inFlight === 0 &&
      npBreakdown &&
      npBreakdown.vaultPending === 0 &&
      npBreakdown.syncing === 0 &&
      npBreakdown.blocked === 0 &&
      npBreakdown.premiereQueued > 0,
  );
  const npBadgeText =
    wl.newProd.inFlight > 0
      ? tr(`处理中 ${wl.newProd.inFlight} 集`, `${wl.newProd.inFlight} active`)
      : npIsAllRollingOut
        ? tr("按日排期首发", "Rolling out")
        : isV3Floor
          ? tr("持续校验", "Verifying")
          : tr("本波完工", "Wave done");
  const npBadgeCls = wl.newProd.inFlight > 0 || npIsAllRollingOut ? "badge-ok" : "badge-neutral";
  const npKpiSubText =
    isV3Floor && npBreakdown && npBreakdown.livePublished > 0 && npBreakdown.premiereQueued > 0
      ? tr(`共 ${wl.newProd.total} · 已发对齐 ${npLiveAlignPct}%`, `${wl.newProd.total} total · ${npLiveAlignPct}% live`)
      : tr(`共 ${wl.newProd.total} · 待对齐 ${wl.newProd.remaining}`, `${wl.newProd.total} total · ${wl.newProd.remaining} left`);
  const npProgressAria = npBreakdown
    ? tr(
        `全矩阵 ${wl.newProd.total} 集：已对齐 ${npBreakdown.aligned}，换新/重发 ${npBreakdown.syncing}，排期首发 ${npBreakdown.premiereQueued}，待产 ${npBreakdown.vaultPending}，异常 ${npBreakdown.blocked}`,
        `Matrix ${wl.newProd.total}: ${npBreakdown.aligned} aligned, ${npBreakdown.syncing} swapping, ${npBreakdown.premiereQueued} scheduled, ${npBreakdown.vaultPending} building, ${npBreakdown.blocked} blocked`,
      )
    : tr(`完成度 ${newProdPct.toFixed(1)}%`, `${newProdPct.toFixed(1)}% complete`);
  const npLegendItems = npBreakdown
    ? [
        npBreakdown.aligned > 0
          ? `<span class="ac-seg-legend-item"><i class="ac-seg-dot ac-seg-verified" aria-hidden="true"></i>${esc(tr(`对齐 ${Math.round(npAlignedPct)}%`, `${Math.round(npAlignedPct)}% aligned`))}</span>`
          : "",
        npBreakdown.syncing > 0
          ? `<span class="ac-seg-legend-item"><i class="ac-seg-dot ac-seg-outdated" aria-hidden="true"></i>${esc(tr(`换新 ${npBreakdown.syncing}`, `${npBreakdown.syncing} swap`))}</span>`
          : "",
        npBreakdown.premiereQueued > 0
          ? `<span class="ac-seg-legend-item"><i class="ac-seg-dot ac-seg-premiere" aria-hidden="true"></i>${esc(tr(`排期 ${npBreakdown.premiereQueued}`, `${npBreakdown.premiereQueued} queued`))}</span>`
          : "",
        npBreakdown.vaultPending > 0
          ? `<span class="ac-seg-legend-item"><i class="ac-seg-dot ac-seg-planned" aria-hidden="true"></i>${esc(tr(`待产 ${npBreakdown.vaultPending}`, `${npBreakdown.vaultPending} build`))}</span>`
          : "",
        npBreakdown.blocked > 0
          ? `<span class="ac-seg-legend-item"><i class="ac-seg-dot ac-seg-danger" aria-hidden="true"></i>${esc(tr(`异常 ${npBreakdown.blocked}`, `${npBreakdown.blocked} blocked`))}</span>`
          : "",
      ].filter(Boolean)
    : [];
  const inplacePct =
    wl.inPlaceUpdate.total > 0 ? Math.min(100, (wl.inPlaceUpdate.completed / wl.inPlaceUpdate.total) * 100) : 0;
  const inplaceReadyPct =
    wl.inPlaceUpdate.total > 0
      ? Math.min(100 - inplacePct, (wl.inPlaceUpdate.readyOnVault / wl.inPlaceUpdate.total) * 100)
      : 0;
  const dailyCombinedCap = Math.max(50, wl.newPublish.dailyQuotaPerAccount * Math.max(1, wl.newPublish.activeAccounts));
  const runwayDays = Math.max(1, Math.ceil(wl.newPublish.totalQueued / dailyCombinedCap));

  const hasTodayPubBreakdown =
    typeof wl.newPublish.combinedTodayPublished === "number" &&
    typeof wl.newPublish.combinedDailyQuota === "number" &&
    wl.newPublish.combinedDailyQuota > 0;
  const combTodayPub = wl.newPublish.combinedTodayPublished ?? 0;
  const combTodayCap = wl.newPublish.combinedDailyQuota ?? dailyCombinedCap;
  const combTodayRem = wl.newPublish.combinedTodayRemaining ?? Math.max(0, combTodayCap - combTodayPub);
  const allQuotasFull = wl.newPublish.allQuotasFull === true || (hasTodayPubBreakdown && combTodayPub >= combTodayCap);
  const todayPubPct = hasTodayPubBreakdown
    ? Math.min(100, Math.max(6, (combTodayPub / Math.max(1, combTodayCap)) * 100))
    : 100;

  const remakeEtaFull = enSafe(wl.remake.etaLabel, wl.remake.etaLabelEn, "In progress");
  const remakeReason = enSafe(wl.remake.reason, wl.remake.reasonEn, "Upgrading static scenes, subtitles & voiceover");
  const newProdEtaFull = enSafe(wl.newProd.etaLabel, wl.newProd.etaLabelEn, "Current wave finished");
  const newProdNote = enSafe(wl.newProd.note, wl.newProd.noteEn, "Multi-season thematic series");
  const inplaceEtaFull = enSafe(wl.inPlaceUpdate.etaLabel, wl.inPlaceUpdate.etaLabelEn, "Swapping in background");
  const inplaceNote = enSafe(
    wl.inPlaceUpdate.note,
    wl.inPlaceUpdate.noteEn,
    "Replaces video or images in place without losing existing likes, saves & comments",
  );
  const newPubWindowLabel = enSafe(
    wl.newPublish.nextWindowLabel,
    wl.newPublish.nextWindowLabelEn,
    "00:06 daily auto-publish",
  );
  const headOfLine = enSafe(wl.newPublish.headOfLineTitle, wl.newPublish.headOfLineTitleEn, "");

  const newPubBadgeText = hasTodayPubBreakdown
    ? allQuotasFull
      ? tr(`今日 ${combTodayCap}/${combTodayCap} 已满`, `Today ${combTodayCap}/${combTodayCap} ✓`)
      : tr(`今日已发 ${combTodayPub}/${combTodayCap}`, `Today ${combTodayPub}/${combTodayCap}`)
    : tr(`每日 ${dailyCombinedCap} 条`, `${dailyCombinedCap}/day`);

  const newPubEtaInnerHtml =
    hasTodayPubBreakdown && !allQuotasFull
      ? `${esc(tr(`今日余 ${combTodayRem} 条发送中`, `${combTodayRem} sending today`))}${
          nextWinIso
            ? `${esc(tr(" · 明晚 ", " · Next "))}<strong class="mono" data-live-countdown-to="${esc(nextWinIso)}">${esc(countdownText)}</strong>`
            : ""
        }`
      : nextWinIso
        ? `${esc(tr("倒计时 ", "Opens in "))}<strong class="mono" data-live-countdown-to="${esc(nextWinIso)}">${esc(countdownText)}</strong>${esc(tr(" · 00:06 连发", " · 00:06 CST"))}`
        : esc(compactEtaText(newPubWindowLabel));

  const workloadsHtml = `
    <section class="ac-lf-workloads-grid" aria-label="${esc(tr("四类任务总进度", "Four Task Ledgers"))}">
      <article role="button" tabindex="0" class="ac-lf-work-card is-remake ${activeCat === "remake" ? "is-selected" : ""}" data-lf-cat="remake" aria-pressed="${activeCat === "remake" ? "true" : "false"}">
        <div class="ac-kpi-head">
          <span class="ac-lf-title-with-tip">
            <span class="ac-lf-title-text">${esc(isV3Floor ? tr("1 · 片库生产与重算", "1 · Vault Production") : tr("1 · 旧片升级重做", "1 · Legacy Video Remakes"))}</span>
            ${infoTipHtml(isV3Floor ? tr("片库生产与重算说明", "Vault Production Scope") : tr("旧片升级重做说明", "Video & Voice Remake Scope"), [remakeReason, remakeEtaFull])}
          </span>
          <span class="badge ${wl.remake.inFlight > 0 ? "badge-ok" : wl.remake.remaining === 0 ? (remakeQuarantined > 0 ? "badge-warn" : "badge-ok") : "badge-neutral"}">${esc(wl.remake.inFlight > 0 ? tr(`运行中 ${wl.remake.inFlight} 集`, `${wl.remake.inFlight} active`) : wl.remake.remaining === 0 ? (remakeQuarantined > 0 ? (remakeAutoHealing ? tr(`隔离自愈中 ${remakeQuarantined} 集`, `Auto-healing ${remakeQuarantined}`) : tr(`隔离 ${remakeQuarantined} 集`, `${remakeQuarantined} quarantined`)) : tr("全部就绪 ✓", "All ready ✓")) : tr("排队待制", "Queued"))}</span>
        </div>
        <div class="ac-lf-kpi-row tabular">
          <span class="ac-lf-kpi-main">${esc(isV3Floor && wl.remake.remaining === 0 ? (remakeQuarantined > 0 ? tr(`隔离待修 ${remakeQuarantined} 集`, `${remakeQuarantined} quarantined`) : tr("待制作 0 集 ✓", "0 pending ✓")) : remakeQuarantined > 0 ? tr(`还剩 ${wl.remake.remaining} 集 · 隔离 ${remakeQuarantined}`, `${wl.remake.remaining} left · ${remakeQuarantined} quar.`) : tr(`还剩 ${wl.remake.remaining} 集`, `${wl.remake.remaining} left`))}</span>
          <span class="ac-lf-kpi-sub">${esc(tr(`已完成 ${wl.remake.completed} / ${wl.remake.total}`, `${wl.remake.completed} / ${wl.remake.total} done`))}</span>
        </div>
        <div class="ac-lf-eta-row">
          <span class="ac-lf-eta-pill ${remakeQuarantined > 0 && wl.remake.remaining === 0 ? "" : "is-highlight"}" data-tip-body="${esc(remakeEtaFull)}">${esc(compactEtaText(remakeEtaFull))}</span>
        </div>
        ${
          remakeQuarantined > 0
            ? `<div class="ac-progress-block">
          <div class="ac-progress-track is-segmented">
            <div class="ac-progress-seg ac-seg-verified" style="width:${remakePct.toFixed(1)}%"></div>
            <div class="ac-progress-seg ac-seg-danger ${remakeQuarantinedPct < 1.8 ? "is-min-visible" : ""}" style="width:${remakeQuarantinedPct.toFixed(1)}%" title="${esc(tr(`隔离异常 ${remakeQuarantined} 集`, `Quarantined: ${remakeQuarantined}`))}"></div>
          </div>
          <div class="ac-progress-legend tabular"><span class="ac-seg-legend-item"><i class="ac-seg-dot ac-seg-verified" aria-hidden="true"></i>${esc(tr(`已完成 ${remakePct.toFixed(0)}%`, `${remakePct.toFixed(0)}% vaulted`))}</span><span class="ac-seg-legend-item"><i class="ac-seg-dot ac-seg-danger" aria-hidden="true"></i>${esc(tr(`隔离 ${remakeQuarantined}`, `${remakeQuarantined} quarantined`))}</span></div>
        </div>`
            : `<div class="ac-progress-block">
          <div class="ac-progress-track">
            <div class="ac-progress-seg ac-seg-verified" style="width:${remakePct.toFixed(1)}%"></div>
          </div>
          <div class="ac-progress-legend tabular"><span class="ac-seg-legend-item"><i class="ac-seg-dot ac-seg-verified" aria-hidden="true"></i>${esc(wl.remake.remaining === 0 ? tr("母版 100% 就绪", "100% vaulted") : tr(`已完成 ${remakePct.toFixed(0)}%`, `${remakePct.toFixed(0)}% vaulted`))}</span></div>
        </div>`
        }
        <div class="ac-lf-work-card-foot">
        ${renderSubItemsList(
          wl.remake.subItems,
          wl.remake.subItemsEn,
          [tr(`重做完工进度：${wl.remake.completed} / ${wl.remake.total} 集`, `Completed: ${wl.remake.completed} / ${wl.remake.total}`)],
          [`Completed: ${wl.remake.completed} / ${wl.remake.total}`],
        )}
        </div>
      </article>

      <article role="button" tabindex="0" class="ac-lf-work-card is-newprod ${activeCat === "new_prod" ? "is-selected" : ""}" data-lf-cat="new_prod" aria-pressed="${activeCat === "new_prod" ? "true" : "false"}">
        <div class="ac-kpi-head">
          <span class="ac-lf-title-with-tip">
            <span class="ac-lf-title-text">${esc(isV3Floor ? tr("2 · 全矩阵核验对齐", "2 · Matrix Parity Check") : tr("2 · 新系列内容制作", "2 · New Series Production"))}</span>
            ${infoTipHtml(isV3Floor ? tr("全矩阵核验对齐说明", "Matrix Parity Scope") : tr("新系列排产规划", "New Series Roadmap"), [newProdNote, newProdEtaFull])}
          </span>
          <span class="badge ${npBadgeCls}">${esc(npBadgeText)}</span>
        </div>
        <div class="ac-lf-kpi-row tabular">
          <span class="ac-lf-kpi-main">${esc(isV3Floor ? tr(`已对齐 ${wl.newProd.completed} 集`, `${wl.newProd.completed} aligned`) : tr(`已做好 ${wl.newProd.completed} 篇`, `${wl.newProd.completed} done`))}</span>
          <span class="ac-lf-kpi-sub">${esc(npKpiSubText)}</span>
        </div>
        <div class="ac-lf-eta-row">
          <span class="ac-lf-eta-pill" data-tip-body="${esc(newProdEtaFull)}">${esc(compactEtaText(newProdEtaFull))}</span>
        </div>
        ${
          isV3Floor && npBreakdown
            ? `<div class="ac-progress-block">
          <div class="ac-progress-track is-segmented" role="img" aria-label="${esc(npProgressAria)}">
            ${npBreakdown.aligned > 0 ? `<div class="ac-progress-seg ac-seg-verified" style="width:${npAlignedPct.toFixed(1)}%" title="${esc(tr(`已线上对齐 ${npBreakdown.aligned} 集 (${npAlignedPct.toFixed(1)}%)`, `Aligned live: ${npBreakdown.aligned} (${npAlignedPct.toFixed(1)}%)`))}"></div>` : ""}
            ${npBreakdown.syncing > 0 ? `<div class="ac-progress-seg ac-seg-outdated ${npSyncingPct < 1.8 ? "is-min-visible" : ""}" style="width:${npSyncingPct.toFixed(1)}%" title="${esc(tr(`原位换新/重发中 ${npBreakdown.syncing} 集 (${npSyncingPct.toFixed(1)}%)`, `Swapping/republish: ${npBreakdown.syncing} (${npSyncingPct.toFixed(1)}%)`))}"></div>` : ""}
            ${npBreakdown.premiereQueued > 0 ? `<div class="ac-progress-seg ac-seg-premiere" style="width:${npPremierePct.toFixed(1)}%" title="${esc(tr(`片库就绪·排期首发 ${npBreakdown.premiereQueued} 集 (${npPremierePct.toFixed(1)}%)`, `Vault-ready scheduled: ${npBreakdown.premiereQueued} (${npPremierePct.toFixed(1)}%)`))}"></div>` : ""}
            ${npBreakdown.blocked > 0 ? `<div class="ac-progress-seg ac-seg-danger ${npBlockedPct < 1.8 ? "is-min-visible" : ""}" style="width:${npBlockedPct.toFixed(1)}%" title="${esc(tr(`隔离/拦截 ${npBreakdown.blocked} 集 (${npBlockedPct.toFixed(1)}%)`, `Blocked/quarantined: ${npBreakdown.blocked} (${npBlockedPct.toFixed(1)}%)`))}"></div>` : ""}
          </div>
          ${npLegendItems.length > 0 ? `<div class="ac-progress-legend tabular">${npLegendItems.join("")}</div>` : ""}
        </div>`
            : `<div class="ac-progress-block">
          <div class="ac-progress-track">
            <div class="ac-progress-seg ac-seg-staged" style="width:${newProdPct.toFixed(1)}%"></div>
          </div>
        </div>`
        }
        <div class="ac-lf-work-card-foot">
        ${renderSubItemsList(
          !isV3Floor && wl.newProd.subItems && wl.newProd.subItems.length === 2
            ? [...wl.newProd.subItems, tr(`下一波待排产储备：${wl.newProd.remaining} 篇`, `Next-wave staged reserve: ${wl.newProd.remaining} items`)]
            : wl.newProd.subItems,
          !isV3Floor && wl.newProd.subItemsEn && wl.newProd.subItemsEn.length === 2
            ? [...wl.newProd.subItemsEn, `Next-wave staged reserve: ${wl.newProd.remaining} items`]
            : wl.newProd.subItemsEn,
          [
            tr(`已完工入库：${wl.newProd.completed} 篇`, `Completed: ${wl.newProd.completed}`),
            tr(`规划总规模：${wl.newProd.total} 篇`, `Planned total: ${wl.newProd.total}`),
            tr(`剩余待处理：${wl.newProd.remaining} 篇`, `Remaining: ${wl.newProd.remaining}`),
          ],
          [`Completed: ${wl.newProd.completed}`, `Planned total: ${wl.newProd.total}`, `Remaining: ${wl.newProd.remaining}`],
        )}
        </div>
      </article>

      <article role="button" tabindex="0" class="ac-lf-work-card is-inplace ${activeCat === "in_place_update" ? "is-selected" : ""}" data-lf-cat="in_place_update" aria-pressed="${activeCat === "in_place_update" ? "true" : "false"}">
        <div class="ac-kpi-head">
          <span class="ac-lf-title-with-tip">
            <span class="ac-lf-title-text">${esc(tr("3 · 已发笔记换新", "3 · Live Note Swaps"))}</span>
            ${infoTipHtml(tr("已发笔记原位换新机制", "In-Place Note Replacement"), [inplaceNote, inplaceEtaFull])}
          </span>
          <span class="badge ${wl.inPlaceUpdate.readyOnVault > 0 ? "badge-ok" : "badge-neutral"}">${esc(tr(`可换 ${wl.inPlaceUpdate.readyOnVault} 篇`, `${wl.inPlaceUpdate.readyOnVault} ready`))}</span>
        </div>
        <div class="ac-lf-kpi-row tabular">
          <span class="ac-lf-kpi-main">${esc(tr(`已换好 ${wl.inPlaceUpdate.completed} 篇`, `${wl.inPlaceUpdate.completed} swapped`))}</span>
          <span class="ac-lf-kpi-sub">${esc(tr(`共 ${wl.inPlaceUpdate.total} · 待换 ${wl.inPlaceUpdate.remaining}`, `${wl.inPlaceUpdate.total} total · ${wl.inPlaceUpdate.remaining} left`))}</span>
        </div>
        <div class="ac-lf-eta-row">
          <span class="ac-lf-eta-pill" data-tip-body="${esc(inplaceEtaFull)}">${esc(compactEtaText(inplaceEtaFull))}</span>
        </div>
        <div class="ac-progress-block">
          <div class="ac-progress-track">
            <div class="ac-progress-seg ac-seg-verified" style="width:${inplacePct.toFixed(1)}%"></div>
            <div class="ac-progress-seg ac-seg-outdated" style="width:${inplaceReadyPct.toFixed(1)}%"></div>
          </div>
          <div class="ac-progress-legend tabular">
            <span class="ac-seg-legend-item"><i class="ac-seg-dot ac-seg-verified" aria-hidden="true"></i>${esc(tr(`已换 ${wl.inPlaceUpdate.completed}`, `${wl.inPlaceUpdate.completed} swapped`))}</span>
            ${wl.inPlaceUpdate.readyOnVault > 0 ? `<span class="ac-seg-legend-item"><i class="ac-seg-dot ac-seg-outdated" aria-hidden="true"></i>${esc(tr(`待换 ${wl.inPlaceUpdate.readyOnVault}`, `${wl.inPlaceUpdate.readyOnVault} ready`))}</span>` : ""}
          </div>
        </div>
        <div class="ac-lf-work-card-foot">
        ${(() => {
          const pRows = collectPlatformBreakdownByPlatform(lf.v3Snapshot).filter((m) => m.swapCount > 0);
          if (pRows.length === 0) return "";
          const activeP = state.livePlatformFilter ? normalizePlatformId(state.livePlatformFilter) : null;
          return `<div class="ac-lf-plat-strip" role="group" aria-label="${esc(tr("按平台筛选换新任务", "Filter swaps by platform"))}">${pRows
            .map((m) =>
              renderPlatformFilterChipHtml(m.platformId, m.swapCount, activeP === m.platformId, {
                attrName: "data-lf-plat",
                title: tr(`${getPlatformUiMeta(m.platformId).label} 待换新 ${m.swapCount} 篇`, `${getPlatformUiMeta(m.platformId).label} ${m.swapCount} pending swaps`),
              }),
            )
            .join("")}</div>`;
        })()}
        ${renderSubItemsList(
          wl.inPlaceUpdate.subItems,
          wl.inPlaceUpdate.subItemsEn,
          [
            tr(`NAS 就绪待换：${wl.inPlaceUpdate.readyOnVault} 篇`, `Ready on NAS: ${wl.inPlaceUpdate.readyOnVault}`),
            tr(`剩余待处理：${wl.inPlaceUpdate.remaining} 篇`, `Remaining: ${wl.inPlaceUpdate.remaining}`),
          ],
          [`Ready on NAS: ${wl.inPlaceUpdate.readyOnVault}`, `Remaining: ${wl.inPlaceUpdate.remaining}`],
        )}
        </div>
      </article>

      ${(() => {
        const pb = isV3Floor ? lf.v3Snapshot?.premiere_buckets : undefined;
        const hasPb = Boolean(pb && Number(pb.total || 0) > 0);
        const pbAuto = hasPb ? Math.max(0, Number(pb!.auto_scheduled || 0)) : 0;
        const pbCool = hasPb ? Math.max(0, Number(pb!.cooldown_frozen || 0)) : 0;
        const pbUnapp = hasPb ? Math.max(0, Number(pb!.awaiting_owner || 0)) : 0;
        const pbHeld = hasPb ? Math.max(0, Number(pb!.held || 0)) : 0;
        const pbBase = Math.max(1, pbAuto + pbCool + pbUnapp + pbHeld);
        const pbAutoPct = Math.min(100, (pbAuto / pbBase) * 100);
        const pbCoolPct = Math.min(Math.max(0, 100 - pbAutoPct), (pbCool / pbBase) * 100);
        const pbUnappPct = Math.min(Math.max(0, 100 - pbAutoPct - pbCoolPct), (pbUnapp / pbBase) * 100);
        const pbHeldPct = Math.min(Math.max(0, 100 - pbAutoPct - pbCoolPct - pbUnappPct), (pbHeld / pbBase) * 100);
        const awaitingAccts = hasPb && pbUnapp > 0 && lf.v3Snapshot
          ? Object.values(lf.v3Snapshot.accounts || {})
              .filter((a) => Number(a.premiere_buckets?.awaiting_owner || 0) > 0)
              .map((a) => `${resolveAccountDisplay(ac, lf.v3Snapshot!, a.account_id).label} ${a.premiere_buckets!.awaiting_owner}`)
          : [];
        const pbLegendItems = hasPb
          ? [
              pbAuto > 0
                ? `<span class="ac-seg-legend-item" title="${esc(tr("每日配额自动排队发布", "Auto-queued within daily quota"))}"><i class="ac-seg-dot ac-seg-verified" aria-hidden="true"></i>${esc(tr(`自动 ${pbAuto}`, `${pbAuto} auto`))}</span>`
                : "",
              pbCool > 0
                ? `<span class="ac-seg-legend-item" title="${esc(tr("账号处于冷静期冻结，解禁日自动恢复", "Paused during account cooldown; resumes automatically on unlock date"))}"><i class="ac-seg-dot ac-seg-outdated" aria-hidden="true"></i>${esc(tr(`冷静 ${pbCool}`, `${pbCool} cooldown`))}</span>`
                : "",
              pbUnapp > 0
                ? `<span class="ac-seg-legend-item" title="${esc(tr("尚未放行（publish_approved=0），常见于新渠道未绑定账号或待人工 approve", "Not yet approved (publish_approved=0), typically pending channel binding or manual approve"))}"><i class="ac-seg-dot ac-seg-planned" aria-hidden="true"></i>${esc(tr(`未放行 ${pbUnapp}`, `${pbUnapp} unapproved`))}</span>`
                : "",
              pbHeld > 0
                ? `<span class="ac-seg-legend-item" title="${esc(tr("命中活跃发布暂扣（Hold）", "Matched by an active publish Hold"))}"><i class="ac-seg-dot ac-seg-danger" aria-hidden="true"></i>${esc(tr(`暂扣 ${pbHeld}`, `${pbHeld} held`))}</span>`
                : "",
            ].filter(Boolean)
          : [];
        const pbAriaParts = [
          pbAuto > 0 ? tr(`自动排期 ${pbAuto}`, `${pbAuto} auto`) : "",
          pbCool > 0 ? tr(`冷静期 ${pbCool}`, `${pbCool} cooldown`) : "",
          pbUnapp > 0 ? tr(`未放行 ${pbUnapp}`, `${pbUnapp} unapproved`) : "",
          pbHeld > 0 ? tr(`暂扣 ${pbHeld}`, `${pbHeld} held`) : "",
        ].filter(Boolean);
        const pbAria = hasPb
          ? tr(`待首发分桶：${pbAriaParts.join("，")}`, `Premiere buckets: ${pbAriaParts.join(", ")}`)
          : "";
        const premPlatformTotals = collectPlatformBreakdownByPlatform(lf.v3Snapshot).filter(
          (m) => m.publishNewCount > 0,
        );
        const activePremPlat = state.livePlatformFilter ? normalizePlatformId(state.livePlatformFilter) : null;
        const premPlatStripHtml =
          premPlatformTotals.length > 0
            ? `<div class="ac-lf-plat-strip" role="group" aria-label="${esc(tr("按平台筛选待首发任务", "Filter premieres by platform"))}">${premPlatformTotals
                .map((m) =>
                  renderPlatformFilterChipHtml(m.platformId, m.publishNewCount, activePremPlat === m.platformId, {
                    attrName: "data-lf-plat",
                    title: formatPlatformBucketTooltip(m),
                  }),
                )
                .join("")}</div>`
            : "";
        const premMultiPlatSubItemsHtml = (() => {
          if (!isV3Floor || !lf.v3Snapshot?.accounts) return "";
          const acctsWithPub = Object.values(lf.v3Snapshot.accounts).filter(
            (a) => Number(a.action_breakdown?.publish_new || 0) > 0,
          );
          const hasAnyMulti = acctsWithPub.some(
            (a) => Object.keys(a.by_platform || {}).filter((pk) => Number(a.by_platform?.[pk]?.publish_new_count ?? a.by_platform?.[pk]?.premiere_buckets?.total ?? 0) > 0).length >= 2,
          );
          if (!hasAnyMulti) return "";
          return `<div class="ac-lf-subitems">${acctsWithPub
            .map((a) => {
              const disp = resolveAccountDisplay(ac, lf.v3Snapshot!, a.account_id);
              const bp = a.by_platform || {};
              const wInfo = lf.v3Snapshot!.warmup_status?.[a.account_id];
              const xhsHoldLabel = resolveXhsHoldLabel(wInfo);
              const platIds = sortPlatformIds(Object.keys(bp)).filter((pk) => {
                const pv = bp[pk];
                return pv && Number(pv.publish_new_count ?? pv.premiere_buckets?.total ?? 0) > 0;
              });
              if (platIds.length === 0) {
                const cnt = Number(a.action_breakdown?.publish_new || 0);
                return `<div class="ac-lf-subitem-plat-row"><span class="ac-lf-subitem-plat-name">${esc(disp.label)}</span><span class="tabular">${esc(tr(`${cnt} 集`, `${cnt} eps`))}</span></div>`;
              }
              const pills = platIds
                .map((pk) => {
                  const pv = bp[pk]!;
                  const cnt = Number(pv.publish_new_count ?? pv.premiere_buckets?.total ?? 0);
                  const unapp = Number(pv.premiere_buckets?.awaiting_owner || 0);
                  const isCool = pk === "xiaohongshu" && Boolean(xhsHoldLabel);
                  const tipParts = [
                    tr(`${getPlatformUiMeta(pk).label} 待首发 ${cnt} 集`, `${getPlatformUiMeta(pk).label} ${cnt} queued`),
                    isCool ? xhsHoldLabel : "",
                    unapp > 0 ? tr(`未放行 ${unapp}`, `${unapp} unapproved`) : "",
                  ].filter(Boolean);
                  return renderPlatformBadgeHtml(pk, {
                    count: cnt,
                    compact: true,
                    extraClass: `is-micro${isCool ? " is-micro-warn" : ""}`,
                    title: tipParts.join(" · "),
                  });
                })
                .join("");
              return `<div class="ac-lf-subitem-plat-row"><span class="ac-lf-subitem-plat-name">${esc(disp.label)}</span><span class="ac-lf-subitem-plat-pills">${pills}</span></div>`;
            })
            .join("")}</div>`;
        })();
        return `
      <article role="button" tabindex="0" class="ac-lf-work-card is-newpub ${activeCat === "new_publish" ? "is-selected" : ""}" data-lf-cat="new_publish" aria-pressed="${activeCat === "new_publish" ? "true" : "false"}">
        <div class="ac-kpi-head">
          <span class="ac-lf-title-with-tip">
            <span class="ac-lf-title-text">${esc(tr("4 · 新片排队首发", "4 · Premiere Queue"))}</span>
            ${infoTipHtml(tr("每日自动首发与分桶说明", "Daily Auto-Premiere & Bucket Guide"), [
              newPubWindowLabel,
              tr(`单账号每日上限 ${wl.newPublish.dailyQuotaPerAccount} 条（共 ${wl.newPublish.activeAccounts} 个活跃账号）`, `${wl.newPublish.dailyQuotaPerAccount}/day cap per account (${wl.newPublish.activeAccounts} active accounts)`),
              hasPb ? tr("自动排期：已放行且无冻结，按每日配额自动首发", "Auto: approved and unfrozen, queued for daily rollout") : "",
              hasPb ? tr("冷静期：账号冷静期冻结中，到期解禁日自动恢复", "Cooldown: paused until account cooldown unlock date") : "",
              hasPb ? tr(
                awaitingAccts.length > 0
                  ? `未放行：publish_approved=0（多为新渠道未绑定账号或待人工 approve）；当前涉及：${awaitingAccts.join("、")}`
                  : "未放行：publish_approved=0（多为新渠道未绑定账号或待人工 approve）",
                awaitingAccts.length > 0
                  ? `Unapproved: publish_approved=0 (typically pending channel binding or manual approve); currently: ${awaitingAccts.join(", ")}`
                  : "Unapproved: publish_approved=0 (typically pending channel binding or manual approve)",
              ) : "",
              hasPb ? tr("暂扣：命中活跃发布暂扣（Hold），解除后自动回流", "Held: blocked by an active publish Hold until released") : "",
              headOfLine ? tr(`下一待发首条：${headOfLine}`, `Next #1 in line: ${headOfLine}`) : "",
            ])}
          </span>
          <span class="badge badge-ok tabular">${esc(newPubBadgeText)}</span>
        </div>
        <div class="ac-lf-kpi-row tabular">
          <span class="ac-lf-kpi-main">${esc(tr(`待首发 ${wl.newPublish.totalQueued} 篇`, `${wl.newPublish.totalQueued} queued`))}</span>
          <span class="ac-lf-kpi-sub">${esc(tr(`约可连发 ${runwayDays} 天`, `~${runwayDays} days supply`))}</span>
        </div>
        <div class="ac-lf-eta-row">
          <span class="ac-lf-eta-pill is-highlight" data-tip-body="${esc(newPubWindowLabel)}">
            ${newPubEtaInnerHtml}
          </span>
        </div>
        ${
          hasPb
            ? `<div class="ac-progress-block">
          <div class="ac-progress-track is-segmented" role="img" aria-label="${esc(pbAria)}">
            ${pbAuto > 0 ? `<div class="ac-progress-seg ac-seg-verified" style="width:${pbAutoPct.toFixed(1)}%" title="${esc(tr(`自动排期 ${pbAuto} 篇 (${pbAutoPct.toFixed(1)}%)`, `Auto-scheduled: ${pbAuto} (${pbAutoPct.toFixed(1)}%)`))}"></div>` : ""}
            ${pbCool > 0 ? `<div class="ac-progress-seg ac-seg-outdated ${pbCoolPct < 1.8 ? "is-min-visible" : ""}" style="width:${pbCoolPct.toFixed(1)}%" title="${esc(tr(`冷静期 ${pbCool} 篇 (${pbCoolPct.toFixed(1)}%)`, `Cooldown: ${pbCool} (${pbCoolPct.toFixed(1)}%)`))}"></div>` : ""}
            ${pbUnapp > 0 ? `<div class="ac-progress-seg ac-seg-planned ${pbUnappPct < 1.8 ? "is-min-visible" : ""}" style="width:${pbUnappPct.toFixed(1)}%" title="${esc(tr(`未放行 ${pbUnapp} 篇 (${pbUnappPct.toFixed(1)}%)`, `Unapproved: ${pbUnapp} (${pbUnappPct.toFixed(1)}%)`))}"></div>` : ""}
            ${pbHeld > 0 ? `<div class="ac-progress-seg ac-seg-danger ${pbHeldPct < 1.8 ? "is-min-visible" : ""}" style="width:${pbHeldPct.toFixed(1)}%" title="${esc(tr(`暂扣 ${pbHeld} 篇 (${pbHeldPct.toFixed(1)}%)`, `Held: ${pbHeld} (${pbHeldPct.toFixed(1)}%)`))}"></div>` : ""}
          </div>
          ${pbLegendItems.length > 0 ? `<div class="ac-progress-legend tabular">${pbLegendItems.join("")}</div>` : ""}
        </div>`
            : `<div class="ac-progress-block">
          <div class="ac-progress-track">
            <div class="ac-progress-seg ac-seg-local" style="width:${todayPubPct.toFixed(1)}%"></div>
          </div>
        </div>`
        }
        <div class="ac-lf-work-card-foot">
        ${premPlatStripHtml}
        ${premMultiPlatSubItemsHtml || renderSubItemsList(
          wl.newPublish.subItems,
          wl.newPublish.subItemsEn,
          [tr(`单号日配额：${wl.newPublish.dailyQuotaPerAccount} 条/天`, `Per-account cap: ${wl.newPublish.dailyQuotaPerAccount}/day`)],
          [`Per-account cap: ${wl.newPublish.dailyQuotaPerAccount}/day`],
        )}
        </div>
      </article>`;
      })()}
    </section>
  `;

  // Zone 2: Live Interactive Floor — Dynamic N Steps -> Filter Banner -> Active Episodes -> Pending Queue Drill-down -> Workstations
  const activeStage = state.liveStageFilter || null;
  const activeNode = state.liveNodeFilter || null;
  const activeAcct = state.liveAccountFilter || null;
  const activePlat = state.livePlatformFilter ? normalizePlatformId(state.livePlatformFilter) : null;
  const activePendAct = state.livePendingActionFilter || null;
  const hasFilter = Boolean(activeCat || activeStage || activeNode || activeAcct || activePlat || activePendAct);
  const stageCount = Math.max(1, lf.stages.length);
  const preprodStages = lf.stages.filter((s) => s.phase === "preprod");
  const prodStages = lf.stages.filter((s) => s.phase === "production");
  const isTwoPhasePipeline = preprodStages.length > 0 && prodStages.length > 0;

  const renderStageCard = (st: AutoCastLiveFloorStage): string => {
    const isSel = activeStage === st.id;
    const isPreprod = st.phase === "preprod";
    const isBusy = st.activeCount > 0;
    const isStreaming = !isPreprod && Boolean(st.liveSyncing);
    const isActiveLike = isBusy || isStreaming;
    const hasRate = typeof st.ratePerHour === "number" && st.ratePerHour > 0;
    const rateRounded = hasRate ? Math.round(st.ratePerHour!) : 0;
    const queuedCnt = Math.max(0, Number(st.queuedCount ?? 0));
    const hasQueue = queuedCnt > 0;
    const bnKind = st.bottleneckKind ?? (st.bottleneck ? "capacity" : null);
    const isReady = isPreprod && !isBusy && !hasQueue && bnKind !== "error";
    const cap = Math.max(st.capacitySlots, st.activeCount, 1);
    const fillPct = isReady
      ? 100
      : isStreaming && typeof st.progressPct === "number"
        ? Math.max(4, Math.min(100, Math.round(st.progressPct)))
        : isPreprod && isBusy
          ? Math.max(12, Math.min(100, Math.round((st.activeCount / cap) * 100)))
          : Math.min(100, Math.round((st.activeCount / cap) * 100));
    const stName = friendlyStageName(st.index, st.name, st.nameEn, lf.stages);
    const stDetail = humanizeInternalTerms(enSafe(st.detail, st.detailEn, stName));
    const samples =
      getUiLocale() === "en"
        ? (st.sampleEpisodesEn || []).filter((x) => !CJK_RE.test(x))
        : st.sampleEpisodes || [];
    const sampleLine = compactDisplayTitle(samples[0] || "");
    const bdParts = (st.queuedBreakdown || [])
      .map((it) => `${getUiLocale() === "en" ? (it.labelEn || it.label) : it.label} ${it.count}`)
      .join(" · ");
    const bnTagText =
      bnKind === "slow"
        ? enSafe(st.bottleneckLabel, st.bottleneckLabelEn, tr("耗时偏高", "SLOW AVG"))
        : bnKind === "error"
          ? enSafe(st.bottleneckLabel, st.bottleneckLabelEn, tr("有报错", "ERRORS"))
          : bnKind === "capacity"
            ? enSafe(st.bottleneckLabel, st.bottleneckLabelEn, tr("满载", "FULL"))
            : "";
    const cardStateCls = [
      isReady ? "is-ready" : isActiveLike ? "is-busy" : hasQueue ? "is-queued" : "",
      bnKind === "error" ? "is-error" : bnKind === "slow" ? "is-slow" : bnKind === "capacity" ? "is-bottleneck" : "",
      isSel ? "is-selected" : "",
    ]
      .filter(Boolean)
      .join(" ");
    const topRightHtml = isPreprod
      ? isBusy
        ? `<i class="ac-lf-pulse-dot"></i>${esc(tr(`${st.activeCount} 项筹备中`, `${st.activeCount} active`))}`
        : hasQueue
          ? `<span class="ac-lf-stage-queued-text">${esc(tr(`待筹备 ${queuedCnt} 项`, `${queuedCnt} pending`))}</span>`
          : isReady
            ? `<span class="ac-lf-stage-ready-text">${esc(tr("已就绪 ✓", "Ready ✓"))}</span>`
            : `<small>${esc(tr("待核查", "Check"))}</small>`
      : isStreaming && hasRate
        ? `<i class="ac-lf-pulse-dot"></i>${esc(tr(`同步中 · ${rateRounded} 篇/时`, `Syncing · ${rateRounded}/h`))}`
        : isStreaming
          ? `<i class="ac-lf-pulse-dot"></i>${esc(tr("实时同步中", "Syncing Live"))}`
          : isBusy && hasRate
            ? `<i class="ac-lf-pulse-dot"></i>${esc(tr(`${st.activeCount} 集运行 · ${rateRounded}/时`, `${st.activeCount} active · ${rateRounded}/h`))}`
            : isBusy
              ? `<i class="ac-lf-pulse-dot"></i>${esc(tr(`${st.activeCount} 集运行中`, `${st.activeCount} active`))}`
              : hasQueue
                ? `<span class="ac-lf-stage-queued-text">${esc(tr(`待处理 ${queuedCnt} 集`, `${queuedCnt} queued`))}</span>`
                : `<small>${esc(tr("空闲", "Idle"))}</small>`;
    const etaTxt = st.etaLabel || st.etaLabelEn ? enSafe(st.etaLabel, st.etaLabelEn, "") : "";
    const lastActTxt =
      st.lastActivityLabel || st.lastActivityLabelEn
        ? enSafe(st.lastActivityLabel, st.lastActivityLabelEn, "")
        : "";
    const livePaceMid =
      !isPreprod && (hasRate || lastActTxt)
        ? [
            st.avgDurationSec ? tr(`约 ${st.avgDurationSec}s/篇`, `~${st.avgDurationSec}s/item`) : "",
            etaTxt,
            lastActTxt,
          ]
            .filter(Boolean)
            .join(" · ")
        : "";
    const midText = isPreprod
      ? stDetail
      : livePaceMid ||
        (sampleLine && hasQueue && isBusy
          ? `${sampleLine} · ${tr(`待处理 ${queuedCnt} 集`, `${queuedCnt} queued`)}`
          : sampleLine ||
            bdParts ||
            (isBusy
              ? stDetail
              : hasQueue
                ? st.avgDurationSec
                  ? tr(`待处理 ${queuedCnt} 集 · 均耗 ${st.avgDurationSec}s/集`, `${queuedCnt} queued · Avg ${st.avgDurationSec}s/item`)
                  : tr(`待处理 ${queuedCnt} 集 · 容量 ${cap} 工位`, `${queuedCnt} queued · ${cap} slot capacity`)
                : st.avgDurationSec
                  ? tr(`均耗 ${st.avgDurationSec}s/集`, `Avg ${st.avgDurationSec}s/item`)
                  : tr(`容量 ${cap} 工位`, `${cap} slot capacity`)));
    const midIsMuted = !isPreprod && !livePaceMid && !sampleLine && !bdParts && !isBusy;
    const footLeftRaw =
      !isPreprod && (st.syncProgressLabel || st.syncProgressLabelEn)
        ? enSafe(st.syncProgressLabel, st.syncProgressLabelEn, "")
        : st.completedWindowLabel || st.completedWindowLabelEn
          ? enSafe(st.completedWindowLabel, st.completedWindowLabelEn, tr(`完成 ${st.completedToday} 集`, `${st.completedToday} done`))
          : tr(`今日 ${st.completedToday} 集`, `Today ${st.completedToday}`);
    const footRightLiveTag =
      !bnTagText && isStreaming && (st.completedWindowLabel || st.completedWindowLabelEn)
        ? enSafe(st.completedWindowLabel, st.completedWindowLabelEn, "").split("·")[0]?.trim() || ""
        : "";
    const tipBody = [
      stDetail,
      hasQueue
        ? isPreprod
          ? tr(`待筹备任务：${queuedCnt} 项`, `Pending tasks: ${queuedCnt}`)
          : tr(`待处理队列：${queuedCnt} 集${bdParts ? `（${bdParts}）` : ""}`, `Queued backlog: ${queuedCnt}${bdParts ? ` (${bdParts})` : ""}`)
        : "",
      typeof st.avgDurationSec === "number" ? tr(`近窗口平均耗时：${st.avgDurationSec}s/集`, `Avg duration: ${st.avgDurationSec}s/item`) : "",
      ...samples,
    ]
      .filter(Boolean)
      .join("\n");
    const barTitle = isPreprod
      ? isReady
        ? tr("筹备已全部就绪", "All pre-production ready")
        : tr(`筹备进度 ${st.activeCount}/${cap}`, `Prep ${st.activeCount}/${cap}`)
      : isStreaming && typeof st.progressPct === "number"
        ? tr(`全库同步进度 ${st.progressPct}%`, `Sync progress ${st.progressPct}%`)
        : tr(`工位占用 ${st.activeCount}/${cap}`, `Slots ${st.activeCount}/${cap}`);

    return `
      <button type="button" class="ac-lf-stage-card ${cardStateCls}" data-lf-stage="${esc(st.id)}" aria-pressed="${isSel ? "true" : "false"}" data-tip-title="${esc(stName)}" data-tip-body="${esc(tipBody)}">
        <div class="ac-lf-stage-top">
          <span class="ac-lf-stage-code">${esc(tr(`第 ${st.index} 步`, `Step ${st.index}`))}</span>
          <span class="ac-lf-stage-wip tabular ${isActiveLike ? "is-live" : ""}">
            ${topRightHtml}
          </span>
        </div>
        <div class="ac-lf-stage-name">${esc(stName)}</div>
        <div class="ac-lf-stage-bar" title="${esc(barTitle)}">
          <div class="ac-lf-stage-bar-fill ${isReady ? "is-ready" : isStreaming ? "is-streaming" : bnKind === "slow" && !isBusy ? "is-slow" : ""}" style="width:${fillPct}%"></div>
        </div>
        <div class="ac-lf-stage-sample ${midIsMuted ? "is-muted" : ""}">${esc(midText)}</div>
        <div class="ac-lf-stage-foot">
          <span class="tabular">${esc(footLeftRaw)}</span>
          ${bnTagText ? `<span class="ac-lf-bneck-tag is-${esc(bnKind || "capacity")}">${esc(bnTagText)}</span>` : footRightLiveTag ? `<span class="ac-lf-stage-live-tag tabular">${esc(footRightLiveTag)}</span>` : ""}
        </div>
      </button>
    `;
  };

  const preprodReadyCount = preprodStages.filter(
    (s) => s.activeCount <= 0 && (s.queuedCount ?? 0) <= 0 && s.bottleneckKind !== "error",
  ).length;

  const conveyorNodesHtml = isTwoPhasePipeline
    ? `
      <div class="ac-lf-phase-group">
        <div class="ac-lf-phase-head">
          <span class="ac-lf-phase-title">${esc(tr(`第一阶段 · 前期内容与素材筹备（第 1–${preprodStages.length} 步）`, `Phase 1 · Pre-Production & Assets (Steps 1–${preprodStages.length})`))}</span>
          <span class="ac-lf-phase-sub">${esc(tr("选题调研、脚本分镜与剪纸素材入库登记", "Research briefs, scripts, storyboards & asset registry"))}</span>
        </div>
        <div class="ac-lf-conveyor-grid" style="--lf-stage-cols:${Math.max(1, Math.min(preprodStages.length, 4))}">${preprodStages.map(renderStageCard).join("")}</div>
      </div>
      <div class="ac-lf-phase-group">
        <div class="ac-lf-phase-head">
          <span class="ac-lf-phase-title">${esc(tr(`第二阶段 · 动画音画生产与平台交付（第 ${preprodStages.length + 1}–${stageCount} 步）`, `Phase 2 · Animation Production & Delivery (Steps ${preprodStages.length + 1}–${stageCount})`))}</span>
          <span class="ac-lf-phase-sub">${esc(tr("AI 配音、字幕对齐、画面渲染、封面质检与发布同步", "Voiceover, subtitles, rendering, cover QA & publishing"))}</span>
        </div>
        <div class="ac-lf-conveyor-grid" style="--lf-stage-cols:${Math.max(1, Math.min(prodStages.length, 6))}">${prodStages.map(renderStageCard).join("")}</div>
      </div>
    `
    : `<div class="ac-lf-conveyor-grid" style="--lf-stage-cols:${Math.max(1, Math.min(stageCount, 7))}">${lf.stages.map(renderStageCard).join("")}</div>`;

  const pipelineHeading = isTwoPhasePipeline
    ? tr(`全链路 ${stageCount} 个生产环节实时分布`, `${stageCount}-Stage End-to-End Pipeline Live Status`)
    : stageCount === 7
      ? tr("7 个制作环节实时分布", "7 Production Steps Live Status")
      : tr(`${stageCount} 个产线环节实时分布`, `${stageCount} Pipeline Stages Live Status`);
  const pipelineGuideLines = isTwoPhasePipeline
    ? [
        tr("完整生产线分为两阶段：第 1–3 步为前期内容与素材筹备（调研建档、脚本分镜与合规审校、视觉与剪纸素材库），第 4–8 步为动画音画生产与平台交付。", "The end-to-end pipeline spans two phases: Steps 1–3 track pre-production & asset readiness, and Steps 4–8 execute voiceover, subtitles, rendering, cover QA, and live sync."),
        tr("前期环节显示真实语料与素材库基线，「已就绪 ✓」表示无待办阻塞；新系列筹备任务可登记到台账跟踪进度。「耗时偏高」仅表示性能参考（蓝色），「满载」为工位饱和（琥珀），「有报错」才是异常（红色）。", "Pre-production steps surface real corpus and asset baselines; Ready ✓ means zero pending blockers. Slow Avg (blue) is a performance hint, Full (amber) means saturated slots, and Errors (red) indicates failures."),
      ]
    : stageCount === 7
      ? [
          tr("一集动画依次经过剧本分镜、AI 配音、配乐字幕、24fps 画面渲染、50 分动作审片、NAS 入库与小红书发布。", "Each episode flows through Storyboard, AI Voiceover, Mix & Subtitles, 24fps Render, 50pt QA, NAS Vault, and RedNote Publish."),
          tr("点击任意环节或工作站卡片，紧邻下方的在制单集列表会即时筛选联动。", "Click any step or workstation card to filter the active episodes immediately below."),
        ]
      : [
          tr("一集内容在产线中依次经过 AI 配音合成、字幕时间轴对齐、画面渲染封装、封面封装与质检、平台发布与同步。", "Each episode flows through AI Voiceover, Subtitle Alignment, Video Rendering, Cover & QA Seal, and Platform Live Sync."),
          tr("「运行中」代表此刻占用的实时工位；「待处理」代表队列待办数，二者严格区分，不再混淆。「耗时偏高」仅表示性能参考（蓝色），「满载」为工位饱和（琥珀），「有报错」才是异常（红色）。", "Running counts live active slots, distinct from queued backlog. Slow Avg (blue) is a performance hint, Full (amber) means saturated slots, and Errors (red) indicates real failures."),
        ];

  const liveProdStages = isTwoPhasePipeline ? prodStages : lf.stages;
  const pipelineActiveSlots = Math.max(
    runningEpisodes.length,
    liveProdStages.reduce((acc, s) => acc + Math.max(0, Number(s.activeCount || 0)), 0),
  );

  const conveyorBadgesHtml = isTwoPhasePipeline
    ? `
      <span class="badge ${preprodReadyCount === preprodStages.length ? "badge-ok" : "badge-neutral"}">
        ${esc(tr(`前期就绪 ${preprodReadyCount}/${preprodStages.length}`, `Pre-Prod Ready ${preprodReadyCount}/${preprodStages.length}`))}
      </span>
      <span class="badge ${pipelineActiveSlots > 0 ? "badge-ok" : "badge-neutral"}">
        ${esc(pipelineActiveSlots > 0 ? tr(`${pipelineActiveSlots} 集实时运行`, `${pipelineActiveSlots} Running Now`) : tr("当前无占用槽位", "0 Active Slots"))}
      </span>
    `
    : `
      <span class="badge ${pipelineActiveSlots > 0 ? "badge-ok" : "badge-neutral"}">
        ${esc(pipelineActiveSlots > 0 ? tr(`${pipelineActiveSlots} 集实时运行`, `${pipelineActiveSlots} Running Now`) : tr("当前无占用槽位", "0 Active Slots"))}
      </span>
    `;

  const conveyorSectionHtml = `
    <section class="section-card ac-lf-section" aria-label="${esc(pipelineHeading)}">
      <div class="ac-lf-sec-head">
        <h2>
          <span>${esc(pipelineHeading)}</span>
          ${infoTipHtml(tr("流水线环节与状态色说明", "Pipeline Guide & Status Colors"), pipelineGuideLines)}
        </h2>
        <div class="ac-lf-sec-badges tabular">
          ${conveyorBadgesHtml}
        </div>
      </div>
      ${conveyorNodesHtml}
    </section>
  `;

  const activeAcctLabel = activeAcct ? resolveAccountDisplay(ac, lf.v3Snapshot, activeAcct).label : "";
  const filterStripHtml = hasFilter
    ? `
      <div class="ac-scope-banner" style="margin-bottom:14px" role="region" aria-label="${esc(tr("当前筛选条件", "Active Filters"))}">
        <div class="ac-scope-tags">
          <strong>${esc(tr("当前只看：", "Filtering by:"))}</strong>
          ${activeAcctLabel ? `<span class="badge badge-ok">${esc(activeAcctLabel)}</span>` : ""}
          ${activePlat ? renderPlatformBadgeHtml(activePlat, { compact: false }) : ""}
          ${activeCat ? `<span class="badge badge-ok">${esc(categoryMeta(activeCat as AutoCastLiveFloorCategory).label)}</span>` : ""}
          ${activeStage ? `<span class="badge badge-ok">${esc(friendlyStageName(activeStage, null, null, lf.stages))}</span>` : ""}
          ${activePendAct ? `<span class="badge badge-ok">${esc(getActionUiMeta(activePendAct).label)}</span>` : ""}
          ${activeNode ? `<span class="badge badge-ok">${esc(friendlyMachineName(activeNode))}</span>` : ""}
        </div>
        <button type="button" id="ac-lf-clear-filters-btn" class="btn btn-sm">${esc(tr("查看全部剧集", "Show All Episodes"))}</button>
      </div>
    `
    : "";

  const filterEpisode = (ep: AutoCastLiveFloorEpisode): boolean => {
    if (activeAcct && ep.accountId !== activeAcct) return false;
    if (activeCat && ep.category !== activeCat) return false;
    if (activeStage && ep.stageId !== activeStage) return false;
    if (activeNode && ep.nodeId !== activeNode) return false;
    return true;
  };

  const filteredRunning = runningEpisodes.filter(filterEpisode);
  const filteredFinished = recentFinishedEpisodes.filter(filterEpisode);

  const selectedEp =
    state.selectedLiveEpisodeKey
      ? lf.activeEpisodes.find((e) => e.key === state.selectedLiveEpisodeKey) ?? null
      : null;

  const allPreprodTasks: AutoCastV3PreprodTask[] = Array.isArray(lf.preprodTasks) ? lf.preprodTasks : [];
  const isPreprodStageSelected = activeStage === "research" || activeStage === "script" || activeStage === "assets";
  const filteredPreprodTasks = allPreprodTasks.filter((t) => {
    if (isPreprodStageSelected && t.stage !== activeStage) return false;
    if (activeAcct && t.account_id !== activeAcct) return false;
    return true;
  });

  const preprodStateMeta = (st: string): { label: string; cls: string } => {
    switch (st) {
      case "in_progress":
        return { label: tr("筹备中", "In Progress"), cls: "is-running" };
      case "planned":
        return { label: tr("待启动", "Planned"), cls: "is-planned" };
      case "blocked":
        return { label: tr("阻塞", "Blocked"), cls: "is-blocked" };
      case "ready":
        return { label: tr("已就绪", "Ready"), cls: "is-ready" };
      default:
        return { label: st || tr("待核查", "Check"), cls: "is-planned" };
    }
  };

  const preprodPanelHtml =
    allPreprodTasks.length > 0 || isPreprodStageSelected
      ? `
      <section class="section-card ac-lf-section ac-lf-preprod-panel" aria-label="${esc(tr("前期筹备与素材登记台账", "Pre-Production & Asset Registry"))}">
        <div class="ac-lf-sec-head">
          <h2>
            <span>${esc(tr(`前期筹备与素材登记台账（${filteredPreprodTasks.length} 项）`, `Pre-Production & Asset Registry (${filteredPreprodTasks.length})`))}</span>
            ${infoTipHtml(tr("前期筹备台账说明", "Pre-Production Registry Guide"), [
              tr("登记管理尚未进入动画生产的选题调研、脚本分镜编写与视觉剪纸素材筹备任务。", "Tracks research, script/storyboard, and cutout asset preparation tasks before episodes enter animation production."),
            ])}
          </h2>
          ${
            allPreprodTasks.length > 0
              ? `<span class="badge badge-neutral tabular">${esc(tr(`共登记 ${allPreprodTasks.length} 项`, `${allPreprodTasks.length} Registered`))}</span>`
              : ""
          }
        </div>
        ${
          filteredPreprodTasks.length > 0
            ? `<div class="ac-lf-preprod-list">
                ${filteredPreprodTasks
                  .map((t) => {
                    const acctDisp = resolveAccountDisplay(ac, lf.v3Snapshot, t.account_id);
                    const acctName = enSafe(t.account_display_name || acctDisp.zh, t.account_display_name_en || acctDisp.en, t.account_id);
                    const seriesName = enSafe(t.series_display_name, null, t.series_id);
                    const stageLabel = friendlyStageName(t.stage, null, null, lf.stages);
                    const stMeta = preprodStateMeta(t.state);
                    const totalU = Math.max(1, Number(t.total_units || 1));
                    const doneU = Math.max(0, Math.min(totalU, Number(t.completed_units || 0)));
                    const pct = Math.round((doneU / totalU) * 100);
                    const sumText = enSafe(t.artifact_summary, t.artifact_summary_en, tr("已登记筹备进度", "Registered in pre-production"));
                    return `
                      <div class="ac-lf-preprod-row is-${esc(t.state)}">
                        <div class="ac-lf-preprod-main">
                          <div class="ac-lf-preprod-title-line">
                            <span class="ac-mini-tag">${esc(acctName)}</span>
                            <span class="ac-mini-tag is-workshop">${esc(stageLabel)}</span>
                            <strong>${esc(seriesName)}</strong>
                          </div>
                          <div class="ac-lf-preprod-summary">${esc(sumText)}</div>
                        </div>
                        <div class="ac-lf-preprod-right tabular">
                          <span class="ac-lf-preprod-bar" title="${esc(`${doneU}/${totalU} (${pct}%)`)}">
                            <span class="ac-lf-preprod-bar-fill is-${esc(t.state)}" style="width:${pct}%"></span>
                          </span>
                          <span class="ac-lf-preprod-units">${esc(`${doneU}/${totalU}`)}</span>
                          <span class="ac-lf-preprod-state ${stMeta.cls}">${esc(stMeta.label)}</span>
                        </div>
                      </div>
                    `;
                  })
                  .join("")}
              </div>`
            : `<div class="ac-lf-slot-idle-note">${esc(
                tr(
                  "当前在制系列已全部完成前期筹备并进入音画生产；新系列可通过 matrix_ctl.py preprod-register 登记调研、脚本与素材进度。",
                  "All active series have completed pre-production and entered animation production. Register new series via matrix_ctl.py preprod-register.",
                ),
              )}</div>`
        }
      </section>
    `
      : "";

  const configuredConsoleBaseUrl = readLocalReviewConsoleBaseUrl();
  const epInspectorHtml = selectedEp
    ? (() => {
        const sTitle = enSafe(selectedEp.seriesTitle, selectedEp.seriesTitleEn, "Series");
        const eTitle = enSafe(selectedEp.episodeTitle, selectedEp.episodeTitleEn, "Episode");
        const eDetail = enSafe(selectedEp.detail, selectedEp.detailEn, friendlyStageName(selectedEp.stageIndex, null, null, lf.stages));
        const mName = friendlyMachineName(selectedEp.nodeId, selectedEp.machineLabel, selectedEp.machineLabelEn);
        const stName = friendlyStageName(selectedEp.stageIndex, selectedEp.stepLabel, selectedEp.stepLabelEn, lf.stages);
        const reviewActionsHtml = renderEpisodeReviewActionLinksHtml(selectedEp.episodeKey, configuredConsoleBaseUrl);
        const heldPillHtml = selectedEp.isHeld
          ? ` · <span class="ac-lf-mini-pill is-hold">${esc(tr("已暂扣（Hold）", "Held"))}</span>`
          : "";
        return `
          <div class="ac-ep-inspector" style="margin-bottom:12px" role="region" aria-label="${esc(tr("单集实时详情", "Episode Live Details"))}">
            <div>
              <strong>${esc(sTitle)} ${esc(eTitle)}</strong>
              <div class="ac-kpi-sub" style="margin-top:4px">
                ${esc(tr("当前环节：", "Current Step: "))}<strong>${esc(stName)}</strong>
                · ${esc(tr("工作站：", "Machine: "))}<strong>${esc(mName)}</strong>${heldPillHtml}
                ${typeof selectedEp.qaScore50 === "number" ? ` · ${esc(tr("审片得分：", "QA Score: "))}<strong>${selectedEp.qaScore50.toFixed(1)}/50</strong>` : ""}
                ${typeof selectedEp.shotCount === "number" ? ` · ${esc(tr("分镜数：", "Shots: "))}<strong>${selectedEp.shotCount}</strong>` : ""}
                ${selectedEp.videoSha12 ? ` · ${esc(tr("校验码：", "Hash: "))}<code>${esc(selectedEp.videoSha12)}</code>` : ""}
              </div>
              <div class="ac-kpi-sub" style="margin-top:2px">${esc(eDetail)}</div>
            </div>
            <div class="ac-ep-inspector-actions">
              ${reviewActionsHtml}
              <button type="button" id="ac-lf-close-ep-btn" class="btn btn-sm">${esc(tr("收起", "Close"))}</button>
            </div>
          </div>
        `;
      })()
    : "";

  const renderEpisodeRow = (ep: AutoCastLiveFloorEpisode, isRunningRow: boolean): string => {
    const isSel = state.selectedLiveEpisodeKey === ep.key;
    const cat = categoryMeta(ep.category);
    const acctText = enSafe(ep.accountLabel, ep.accountLabelEn, ep.accountId);
    const sTitle = compactDisplayTitle(enSafe(ep.seriesTitle, ep.seriesTitleEn, "Series"));
    const eTitle = enSafe(ep.episodeTitle, ep.episodeTitleEn, "Episode");
    const rawDetail = enSafe(ep.detail, ep.detailEn, friendlyStageName(ep.stageIndex, null, null, lf.stages));
    const eDetail = isRunningRow ? rawDetail : compactFinishedDetail(rawDetail, Boolean(ep.noteId));
    const mName = friendlyMachineName(ep.nodeId, ep.machineLabel, ep.machineLabelEn);

    const trackStages = lf.stages.length > 0 ? lf.stages : [];
    const totalTrackSteps = trackStages.length > 0 ? trackStages.length : 7;
    const stepsTrackHtml = (trackStages.length > 0 ? trackStages.map((s) => s.index) : [1, 2, 3, 4, 5, 6, 7])
      .map((idx, pos) => {
        const stObj = trackStages[pos];
        const cls =
          !isRunningRow && idx <= ep.stageIndex
            ? "is-done"
            : idx < ep.stageIndex
              ? "is-done"
              : idx === ep.stageIndex
                ? "is-current"
                : "is-pending";
        const word = shortStepWord(idx, totalTrackSteps, stObj);
        const prefix = cls === "is-done" ? "✓" : cls === "is-current" ? "● " : "";
        return `<span class="ac-lf-step-chip ${cls}" data-tip-body="${esc(friendlyStageName(stObj?.id ?? idx, stObj?.name, stObj?.nameEn, lf.stages))}">${esc(`${prefix}${word}`)}</span>`;
      })
      .join("");

    const timeMetaHtml = isRunningRow
      ? `<span class="ac-lf-stopwatch is-live mono tabular" ${ep.startedAt ? `data-live-elapsed-since="${esc(ep.startedAt)}"` : ""}>${esc(formatStopwatchSec(ep.heartbeatAgeSec))}</span>`
      : `<span class="tabular" ${ep.startedAt ? `data-live-ago-since="${esc(ep.startedAt)}"` : ""}>${esc(formatAgoSec(ep.heartbeatAgeSec))}</span>`;
    const heldRowPill = ep.isHeld ? `<span class="ac-lf-mini-pill is-hold">${esc(tr("已暂扣 Hold", "Held"))}</span>` : "";

    return `
      <button type="button" class="ac-lf-ep-row ${isRunningRow ? "is-running" : "is-sealed"} ${isSel ? "is-selected" : ""}" data-lf-ep="${esc(ep.key)}">
        <div class="ac-lf-ep-main">
          <div class="ac-lf-ep-title-line">
            <span class="ac-lf-cat-tag ${cat.cls}">${esc(cat.label)}</span>
            <span class="ac-mini-tag">${esc(acctText)}</span>
            <span class="ac-mini-tag is-workshop">${esc(mName)}</span>
            ${heldRowPill}
            <strong>${esc(sTitle)}</strong>
            <span class="ac-lf-ep-name" data-tip-body="${esc(`${sTitle} ${eTitle}`)}">${esc(eTitle)}</span>
          </div>
          <div class="ac-lf-ep-sub">${esc(eDetail)}</div>
        </div>
        <div class="ac-lf-ep-right">
          <div class="ac-lf-dots-track">${stepsTrackHtml}</div>
          <div class="ac-lf-ep-meta tabular">
            ${typeof ep.qaScore50 === "number" ? `<span class="is-qa">${esc(tr(`审片 ${ep.qaScore50.toFixed(1)}`, `QA ${ep.qaScore50.toFixed(1)}`))}</span>` : ""}
            ${timeMetaHtml}
          </div>
        </div>
      </button>
    `;
  };

  // Active Running Episodes — placed IMMEDIATELY below the pipeline steps for zero-interruption linkage
  const scopedActiveSlots = !hasFilter
    ? pipelineActiveSlots
    : activeStage && !activeAcct && !activeCat && !activeNode && !activePendAct
      ? Math.max(filteredRunning.length, Number(lf.stages.find((s) => s.id === activeStage)?.activeCount || 0))
      : activeNode && !activeAcct && !activeCat && !activeStage && !activePendAct
        ? Math.max(filteredRunning.length, Number(lf.nodes.find((n) => n.nodeId === activeNode)?.busySlots || 0))
        : filteredRunning.length;
  const offQueueBusySlots = Math.max(0, scopedActiveSlots - filteredRunning.length);
  const offQueueBadgeHtml =
    offQueueBusySlots > 0
      ? filteredRunning.length === 0
        ? `<span class="badge badge-ok tabular">${esc(tr(`${offQueueBusySlots} 个后台工位运行中`, `${offQueueBusySlots} background slot(s) active`))}</span>`
        : `<span class="badge badge-neutral tabular">${esc(tr(`另有 ${offQueueBusySlots} 个旁路工位运行中`, `+${offQueueBusySlots} off-queue slot(s) busy`))}</span>`
      : "";
  const runningEmptyCopy = hasFilter && offQueueBusySlots === 0
    ? tr("当前筛选条件下暂无在制单集，可点击「查看全部剧集」", "No active episodes match this filter")
    : offQueueBusySlots > 0
      ? tr(
          `当前有 ${offQueueBusySlots} 个工位正在后台执行返修/批量任务（未登记单集租约，单集完工后会自动出现在下方最近完成记录中）`,
          `${offQueueBusySlots} workstation slot(s) are actively running an off-queue remediation/batch job (no per-episode lease registered; completions appear in recent activity below)`,
        )
      : tr("上一批剧集刚入库，正在装载下一批任务", "Previous batch just saved to NAS; loading next episodes");

  const runningSectionHtml = `
    <section class="section-card ac-lf-section" aria-label="${esc(tr("正在制作的单集", "Active Episodes"))}">
      <div class="ac-lf-sec-head">
        <h2>
          <span>${esc(tr(`正在制作的单集（${filteredRunning.length} 集）`, `Active Episodes (${filteredRunning.length})`))}</span>
          ${infoTipHtml(tr("实时单集列表说明", "Active Episodes Guide"), [
            tr("紧贴上方环节分布排布：点击上方任意环节、账号卡或下方任意工作站即可即时筛选；点击单集行可查看校验码与分镜详情。", "Linked directly to the steps above and workstations below; click any episode row to inspect hash and shot details."),
          ])}
        </h2>
        ${offQueueBadgeHtml}
      </div>
      ${epInspectorHtml && (!selectedEp || selectedEp.status === "running") ? epInspectorHtml : ""}
      <div class="ac-lf-swimlane-list">
        ${
          filteredRunning.length > 0
            ? filteredRunning.map((ep) => renderEpisodeRow(ep, true)).join("")
            : `<div class="ac-lf-slot-idle-note">${esc(runningEmptyCopy)}</div>`
        }
      </div>
    </section>
  `;

  const pendingQueueSectionHtml = buildPendingQueueDrilldownHtml(ac, lf.v3Snapshot, state);

  // Workstations Grid — Explicitly separating Render Slots vs GPU Voice Shards
  const nodesSectionHtml =
    lf.nodes.length > 0
      ? `
      <section class="section-card ac-lf-section" aria-label="${esc(tr("协同工作站实时工位", "Workstation Live Slots"))}">
        <div class="ac-lf-sec-head">
          <h2>
            <span>${esc(tr(`协同工作站实时工位（${lf.nodes.length} 台）`, `Workstation Live Slots (${lf.nodes.length})`))}</span>
            ${infoTipHtml(tr("多机协同与渲染/配音双引擎说明", "Render Slots vs GPU Voice Shards"), [
              tr("显卡工作站（WS-4090 / WS-3090）同时具备「24fps 渲染工位」与「双分片 AI 配音槽」，两类槽位独立计数、互不混淆。", "GPU workstations (WS-4090 & WS-3090) run independent 24fps Render Slots and 2-shard AI Voiceover engines."),
              tr("MacBook Pro Core i9 独立后台执行双号首发与原位换新，零主控焦点干扰。", "MacBook Pro Core i9 runs dual-account premieres & live note swaps in background with zero focus interference."),
            ])}
          </h2>
        </div>
        <div class="ac-lf-nodes-grid${lf.nodes.length === 5 ? " is-five-nodes" : ""}">
          ${[...lf.nodes]
            .sort((a, b) => {
              const ra = rankLiveFloorNode(a);
              const rb = rankLiveFloorNode(b);
              if (ra !== rb) return ra - rb;
              return a.nodeId.localeCompare(b.nodeId);
            })
            .map((n: AutoCastLiveFloorNode) => {
              const isSel = activeNode === n.nodeId;
              const nTitle = enSafe(n.title, n.titleEn, friendlyMachineName(n.nodeId));
              const nRole = enSafe(n.role, n.roleEn, n.chipLabel);
              const nTask = enSafe(n.activeTaskSummary, n.activeTaskSummaryEn, n.online ? "Online" : "Standby");
              const hasDualVoiceEngine = typeof n.voiceTotal === "number" && n.voiceTotal > 0;
              const voiceBusyCnt = Math.max(0, Number(n.voiceBusy ?? 0));
              const voiceTotCnt = Math.max(0, Number(n.voiceTotal ?? 0));

              const thermTag = [
                typeof n.tempC === "number" && n.tempC > 0 ? `${Math.round(n.tempC)}°C` : null,
                typeof n.powerW === "number" && n.powerW > 0 ? `${n.powerW.toFixed(0)}W` : null,
              ]
                .filter(Boolean)
                .join(" · ");
              const meterTone = (pct: number, subtle = false): string =>
                pct >= 95 ? "is-bad" : pct >= 80 ? "warn" : subtle ? "is-subtle" : "is-ok";
              const meterBlocks: string[] = [];
              if (typeof n.gpuUtilPct === "number" && Number.isFinite(n.gpuUtilPct)) {
                const gPct = Math.max(0, Math.min(100, n.gpuUtilPct));
                const gVal = thermTag ? `${gPct.toFixed(0)}% · ${thermTag}` : `${gPct.toFixed(0)}%`;
                meterBlocks.push(
                  `<div class="ac-lf-meter"><div class="ac-lf-meter-label"><span>GPU</span><span class="ac-lf-meter-val">${esc(gVal)}</span></div><div class="budget-meter"><div class="budget-meter-fill ${meterTone(gPct)}" style="width:${gPct.toFixed(0)}%"></div></div></div>`,
                );
              }
              if (typeof n.vramUsedMib === "number" && typeof n.vramTotalMib === "number" && n.vramTotalMib > 0) {
                const vPct = Math.max(0, Math.min(100, (n.vramUsedMib / n.vramTotalMib) * 100));
                const vLabel = tr("显存", "VRAM");
                const vVal = `${(n.vramUsedMib / 1024).toFixed(1)}/${(n.vramTotalMib / 1024).toFixed(0)}G`;
                meterBlocks.push(
                  `<div class="ac-lf-meter"><div class="ac-lf-meter-label"><span>${esc(vLabel)}</span><span class="ac-lf-meter-val">${esc(vVal)}</span></div><div class="budget-meter"><div class="budget-meter-fill ${meterTone(vPct, true)}" style="width:${vPct.toFixed(0)}%"></div></div></div>`,
                );
              }
              if (typeof n.memUsedGib === "number" && typeof n.memTotalGib === "number" && n.memTotalGib > 0) {
                const rPct = Math.max(0, Math.min(100, (n.memUsedGib / n.memTotalGib) * 100));
                const rLabel = tr("内存", "RAM");
                const rVal = `${n.memUsedGib.toFixed(0)}/${n.memTotalGib.toFixed(0)}G`;
                meterBlocks.push(
                  `<div class="ac-lf-meter"><div class="ac-lf-meter-label"><span>${esc(rLabel)}</span><span class="ac-lf-meter-val">${esc(rVal)}</span></div><div class="budget-meter"><div class="budget-meter-fill ${meterTone(rPct, true)}" style="width:${rPct.toFixed(0)}%"></div></div></div>`,
                );
              }
              const cpuPillText = typeof n.cpuLoad1 === "number" && Number.isFinite(n.cpuLoad1)
                ? `CPU ${n.cpuLoad1.toFixed(1)}`
                : "";
              const nodeMetersHtml = meterBlocks.length > 0
                ? `<div class="ac-lf-node-meters tabular">${meterBlocks.join("")}</div>`
                : "";

              const slotItems: AutoCastLiveFloorSlotItem[] = n.slotItems ?? [];
              const busyRenderItemsCnt = slotItems.filter((si) => si.busy && !isVoiceSlotItem(si)).length;
              const idleRemaining = Math.max(0, n.totalSlots - Math.max(n.busySlots, busyRenderItemsCnt));

              const acctRuntimeList = n.accountsRuntime || [];
              const acctRuntimeHtml =
                acctRuntimeList.length > 0
                  ? `<div class="ac-lf-acct-rt-list">
                      ${acctRuntimeList
                        .map((rt) => {
                          const rtDisp = enSafe(rt.displayName, rt.displayNameEn, rt.accountId);
                          const stTxt = enSafe(rt.stateLabel, rt.stateLabelEn, rt.stateKind);
                          const extraInfo = rt.currentItem
                            ? rt.currentItem
                            : (rt.sessionVerified ?? 0) > 0
                              ? tr(`本轮已核验 ${rt.sessionVerified} 集`, `${rt.sessionVerified} verified`)
                              : rt.loggedIn
                                ? tr("登录有效", "Signed in")
                                : "";
                          return `
                            <div class="ac-lf-acct-rt-row">
                              <div class="ac-lf-acct-rt-left">
                                <span class="ac-lf-acct-rt-name">${esc(rtDisp)}</span>
                                ${extraInfo ? `<span class="ac-lf-acct-rt-detail" title="${esc(extraInfo)}">${esc(extraInfo)}</span>` : ""}
                              </div>
                              <span class="ac-lf-acct-rt-pill is-${esc(rt.stateKind)}">${rt.stateKind === "running" ? `<i class="ac-lf-pulse-dot"></i>` : ""}${esc(stTxt)}</span>
                            </div>
                          `;
                        })
                        .join("")}
                    </div>`
                  : "";

              const slotRowsHtml =
                slotItems.length > 0
                  ? `
                    <div class="ac-lf-slot-list">
                      ${slotItems
                        .map((si) => {
                          const isVoice = isVoiceSlotItem(si);
                          const rawSLabel = enSafe(si.slotLabel, si.slotLabelEn, "Slot");
                          const sLabel =
                            (si.accountLabel || si.accountLabelEn) && rawSLabel.includes(" · ")
                              ? (rawSLabel.split(" · ")[0] ?? rawSLabel).trim()
                              : rawSLabel;
                          const epTitleFull = enSafe(si.episodeTitle, si.episodeTitleEn, "Episode");
                          const epTitleShort = compactDisplayTitle(epTitleFull).replace(/\s*\uff08\u540e\u7eed\u542f\u7528[^)\uff09]*\uff09/g, "");
                          const actText = enSafe(si.actionLabel, si.actionLabelEn, "Processing");
                          const acctTag =
                            si.accountLabel || si.accountLabelEn
                              ? `<span class="ac-mini-tag">${esc(enSafe(si.accountLabel, si.accountLabelEn, "Account"))}</span>`
                              : "";
                          const timerHtml =
                            si.startedAt || typeof si.elapsedSec === "number"
                              ? `<span class="ac-lf-stopwatch mono tabular" ${si.startedAt ? `data-live-elapsed-since="${esc(si.startedAt)}"` : ""}>${esc(formatStopwatchSec(si.elapsedSec))}</span>`
                              : "";
                          const pillCls = !si.busy ? "is-idle" : isVoice ? "is-voice" : "is-busy";
                          return `
                            <div class="ac-lf-slot-row ${si.busy ? "is-busy" : "is-standby"} ${isVoice ? "is-voice-row" : ""}">
                              <div class="ac-lf-slot-row-main">
                                <span class="ac-lf-slot-pill ${pillCls}">${esc(sLabel)}</span>
                                ${acctTag}
                                <strong class="ac-lf-slot-ep" data-tip-body="${esc(epTitleFull)}">${esc(epTitleShort)}</strong>
                              </div>
                              <div class="ac-lf-slot-row-right">
                                <span class="ac-lf-slot-action">${esc(actText)}</span>
                                ${timerHtml}
                              </div>
                            </div>
                          `;
                        })
                        .join("")}
                      ${
                        idleRemaining > 0 && n.nodeId !== "PUB-03"
                          ? `<div class="ac-lf-slot-idle-caption">${esc(
                              hasDualVoiceEngine
                                ? tr(`其余 ${idleRemaining} 个渲染工位在线待命`, `${idleRemaining} render slot(s) on standby`)
                                : tr(`其余 ${idleRemaining} 个工位在线待命`, `${idleRemaining} slot(s) on standby`),
                            )}</div>`
                          : ""
                      }
                    </div>
                  `
                  : acctRuntimeList.length > 0
                    ? ""
                    : !n.online
                      ? `<div class="ac-lf-node-standby-bay">
                          <div class="ac-lf-node-standby-caps tabular">
                            <span class="ac-lf-node-standby-chip">${esc(tr(`24fps 渲染工位 × ${n.totalSlots}`, `24fps Render × ${n.totalSlots}`))}</span>
                            ${hasDualVoiceEngine ? `<span class="ac-lf-node-standby-chip">${esc(tr(`AI 配音分片 × ${voiceTotCnt}`, `AI Voice × ${voiceTotCnt}`))}</span>` : ""}
                            <span class="ac-lf-node-standby-chip is-wake">${esc(tr("按需自动唤醒", "Auto-Wake Ready"))}</span>
                          </div>
                          <div class="ac-lf-slot-idle-note">${esc(tr("节能休眠待命（有批次自动唤醒）", "Power-saving standby (auto-wakes on batch)"))}</div>
                        </div>`
                      : `<div class="ac-lf-slot-idle-note">${esc(
                        voiceBusyCnt > 0 && n.busySlots > 0
                          ? tr(`渲染 ${n.busySlots}/${n.totalSlots} · 配音 ${voiceBusyCnt}/${voiceTotCnt || voiceBusyCnt} 实时运行中`, `Render ${n.busySlots}/${n.totalSlots} · Voice ${voiceBusyCnt}/${voiceTotCnt || voiceBusyCnt} actively running`)
                          : voiceBusyCnt > 0
                            ? tr(`AI 配音分片 ${voiceBusyCnt}/${voiceTotCnt || voiceBusyCnt} 实时运行中${typeof n.gpuUtilPct === "number" ? `（GPU ${n.gpuUtilPct.toFixed(0)}%）` : ""}`, `AI Voice shard ${voiceBusyCnt}/${voiceTotCnt || voiceBusyCnt} active${typeof n.gpuUtilPct === "number" ? ` (GPU ${n.gpuUtilPct.toFixed(0)}%)` : ""}`)
                            : n.busySlots > 0
                              ? tr(`${n.busySlots} / ${n.totalSlots} 个工位实时运行中`, `${n.busySlots} / ${n.totalSlots} slot(s) actively running`)
                              : typeof n.gpuUtilPct === "number" && n.gpuUtilPct >= 20
                                ? tr(`GPU 负载 ${n.gpuUtilPct.toFixed(0)}% · 后台任务运行中`, `GPU ${n.gpuUtilPct.toFixed(0)}% · Background job active`)
                                : tr(`全部 ${n.totalSlots} 个工位在线待命`, `All ${n.totalSlots} slots online & ready`),
                      )}</div>`;

              const nodeBadgesHtml =
                n.nodeId === "PUB-03"
                  ? `<span class="badge ${n.busySlots > 0 ? "badge-ok" : "badge-neutral"} tabular">${esc(tr("独立挂机在线", "Dedicated Online"))}</span>`
                  : !n.online
                    ? `<span class="badge badge-neutral tabular">${esc(tr("休眠待命", "Standby"))}</span>`
                    : hasDualVoiceEngine
                      ? `<div class="ac-lf-node-badges tabular">
                          <span class="badge ${n.busySlots > 0 ? "badge-ok" : "badge-neutral"}">${esc(tr(`渲染 ${n.busySlots}/${n.totalSlots}`, `Render ${n.busySlots}/${n.totalSlots}`))}</span>
                          <span class="badge ${voiceBusyCnt > 0 ? "is-voice-badge" : "badge-neutral"}">${esc(tr(`配音 ${voiceBusyCnt}/${voiceTotCnt}`, `Voice ${voiceBusyCnt}/${voiceTotCnt}`))}</span>
                        </div>`
                      : `<span class="badge ${n.busySlots > 0 ? "badge-ok" : "badge-neutral"} tabular">${esc(tr(`${n.busySlots} / ${n.totalSlots} 工位`, `${n.busySlots} / ${n.totalSlots} slots`))}</span>`;

              const nodeRuntimeProtoHtml = buildNodeRuntimeSubEngineStripHtml(n, lf.v3Snapshot);
              const nodeTipLines = [n.chipLabel, nRole, nTask, ...buildNodeProtocolTooltipLines(n)];

              return `
                <article role="button" tabindex="0" class="ac-lf-node-card ${n.online ? "is-online" : "is-offline"} ${isSel ? "is-selected" : ""}" data-lf-node="${esc(n.nodeId)}" aria-pressed="${isSel ? "true" : "false"}">
                  <div class="ac-lf-node-head">
                    <div class="ac-lf-node-title-row">
                      <span class="status-dot status-${n.online ? "operational" : "degraded"}"></span>
                      <strong>${esc(nTitle)}</strong>
                      ${infoTipHtml(nTitle, nodeTipLines)}
                    </div>
                    ${nodeBadgesHtml}
                  </div>
                  ${slotRowsHtml}
                  ${acctRuntimeHtml}
                  ${nodeMetersHtml}
                  ${nodeRuntimeProtoHtml}
                  <div class="ac-lf-node-foot tabular">
                    <span class="ac-lf-node-foot-summary" data-tip-body="${esc(nTask)}">${esc(nTask)}</span>
                    ${cpuPillText ? `<span class="ac-lf-node-foot-cpu">${esc(cpuPillText)}</span>` : ""}
                  </div>
                </article>
              `;
            })
            .join("")}
        </div>
      </section>
    `
      : "";

  const zoneWorkshopHtml = `
    <div id="ac-lf-zone-workshop" class="ac-lf-zone">
      <div class="ac-lf-zone-head">
        <span class="ac-lf-zone-kicker">${esc(tr("第二屏 · 实时联动车间", "Zone 2 · Live Production Floor"))}</span>
        <span class="ac-lf-zone-hint">${esc(tr("点击环节或工作站卡片，在制单集即时联动筛选", "Click any step or workstation to filter active episodes"))}</span>
      </div>
      ${conveyorSectionHtml}
      ${filterStripHtml}
      ${preprodPanelHtml}
      ${runningSectionHtml}
      ${pendingQueueSectionHtml}
      ${nodesSectionHtml}
    </div>
  `;

  // Zone 3: Finished Handoff, Schedules (Including Today!) & Collapsible Background Worker Pools
  const showAllFinished = Boolean(state.showAllFinishedLiveEpisodes) || hasFilter;
  const visibleFinished = showAllFinished ? filteredFinished : filteredFinished.slice(0, DEFAULT_FINISHED_LIMIT);
  const canToggleFinished = !hasFilter && filteredFinished.length > DEFAULT_FINISHED_LIMIT;

  const isFinishedFilteredOut =
    filteredFinished.length === 0 && recentFinishedEpisodes.length > 0 && hasFilter;
  const finishedHeading = isFinishedFilteredOut
    ? tr(
        `最新完工入库（筛选命中 0 / 共 ${recentFinishedEpisodes.length} 集）`,
        `Recently Finished & Saved (0 / ${recentFinishedEpisodes.length} matching)`,
      )
    : tr(
        `最新完工入库（最近 ${filteredFinished.length} 集）`,
        `Recently Finished & Saved (${filteredFinished.length})`,
      );

  const finishedSectionHtml = `
    <section class="section-card ac-lf-section" aria-label="${esc(tr("最新完工入库成片", "Recently Finished Episodes Saved to NAS"))}">
      <div class="ac-lf-sec-head">
        <h2>
          <span>${esc(finishedHeading)}</span>
          ${infoTipHtml(tr("成片入库与交接规则", "NAS Handoff & Dispatch Rule"), [
            tr("成片通过 50 分审片后自动写入 NAS 片库：已发旧帖移交独立发布工作站排队原位换新，未发新片排入每日首发日程。", "Episodes passing 50pt QA are sealed to NAS: live notes go to MacBook Pro Core i9 for in-place replacement; new episodes enter the daily premiere queue."),
          ])}
        </h2>
        ${
          canToggleFinished
            ? `<span class="ac-lf-deck-subnote tabular">${esc(
                tr(
                  `默认展示最近 ${visibleFinished.length} / ${filteredFinished.length} 集入库母版 · 点击单集可查看审计与审片交接`,
                  `Showing latest ${visibleFinished.length} of ${filteredFinished.length} vaulted masters · click any row to inspect`,
                ),
              )}</span><button type="button" id="ac-lf-toggle-finished-btn" class="btn btn-sm">${esc(
                showAllFinished
                  ? tr(`收起至最近 ${DEFAULT_FINISHED_LIMIT} 集`, `Show Latest ${DEFAULT_FINISHED_LIMIT}`)
                  : tr(`展开全部 ${filteredFinished.length} 集`, `Show All ${filteredFinished.length}`),
              )}</button>`
            : ""
        }
      </div>
      ${epInspectorHtml && selectedEp && selectedEp.status !== "running" ? epInspectorHtml : ""}
      <div class="ac-lf-swimlane-list">
        ${
          visibleFinished.length > 0
            ? visibleFinished.map((ep) => renderEpisodeRow(ep, false)).join("")
            : isFinishedFilteredOut
              ? `<div class="ac-lf-finished-empty">
                  <span class="ac-kpi-sub">${esc(tr(`当前筛选条件未命中最近完工记录（库内共有 ${recentFinishedEpisodes.length} 集近期记录）`, `No recent completions match the current filter (${recentFinishedEpisodes.length} total available)`))}</span>
                  <button type="button" id="ac-lf-show-all-finished-btn" class="btn btn-sm">${esc(tr("查看全部最近完工", "Show All Recent Completions"))}</button>
                </div>`
              : `<div class="ac-kpi-sub" style="padding:10px 0">${esc(tr("暂无匹配的最近完工记录", "No recently finished episodes match this filter"))}</div>`
        }
      </div>
    </section>
  `;

  // Dual Schedule Section: Premiere Daily Schedule (Platform-Separated!) + In-Place Waves
  const premRows: AutoCastLiveFloorPremiereDay[] = lf.premiereSchedule ?? [];
  const inplaceWaves: AutoCastLiveFloorInPlaceWave[] = lf.inPlaceSchedule ?? [];
  const schedAcctFilter = state.liveScheduleAccountFilter || "";
  const schedPlatFilter = state.liveSchedulePlatformFilter
    ? normalizePlatformId(state.liveSchedulePlatformFilter)
    : "";
  const premPlatCounts = new Map<string, number>();
  const schedAcctGroups = new Map<string, { id: string; label: string; count: number }>();
  let totalPremCount = 0;
  for (const r of premRows) {
    const rPlat = inferSchedulePlatform(r.platform, `${r.dayKey} ${r.seriesSummary}`);
    premPlatCounts.set(rPlat, (premPlatCounts.get(rPlat) || 0) + r.episodeCount);
    totalPremCount += r.episodeCount;
    if (schedPlatFilter && rPlat !== schedPlatFilter) continue;
    const prev = schedAcctGroups.get(r.accountId);
    const lbl = enSafe(r.accountLabel, r.accountLabelEn, resolveAccountDisplay(ac, lf.v3Snapshot, r.accountId).label);
    if (prev) {
      prev.count += r.episodeCount;
    } else {
      schedAcctGroups.set(r.accountId, { id: r.accountId, label: lbl, count: r.episodeCount });
    }
  }
  const filteredPremRows = premRows.filter((r) => {
    const rPlat = inferSchedulePlatform(r.platform, `${r.dayKey} ${r.seriesSummary}`);
    if (schedPlatFilter && rPlat !== schedPlatFilter) return false;
    if (schedAcctFilter && r.accountId !== schedAcctFilter) return false;
    return true;
  });
  const orderedPremPlats = sortPlatformIds(premPlatCounts.keys());
  const schedPlatButtonsHtml =
    orderedPremPlats.length >= 2 || schedPlatFilter
      ? `<div class="ac-lf-toolbar-group" role="group" aria-label="${esc(tr("按发布平台筛选排期", "Filter schedule by platform"))}">
          <button type="button" class="btn btn-sm ${schedPlatFilter === "" ? "is-active-filter" : ""}" data-lf-sched-plat="">${esc(tr(`全平台 (${totalPremCount} 集)`, `All (${totalPremCount} eps)`))}</button>
          ${orderedPremPlats
            .map((pid) =>
              renderPlatformFilterChipHtml(pid, premPlatCounts.get(pid) || 0, schedPlatFilter === pid, {
                attrName: "data-lf-sched-plat",
              }),
            )
            .join("")}
        </div>`
      : "";
  const schedAcctTotal = [...schedAcctGroups.values()].reduce((acc, g) => acc + g.count, 0);
  const schedFilterButtonsHtml = [
    `<button type="button" class="btn btn-sm ${schedAcctFilter === "" ? "is-active-filter" : ""}" data-lf-sched-acct="">${esc(tr(`全部账号 (${schedAcctTotal})`, `All Accts (${schedAcctTotal})`))}</button>`,
    ...[...schedAcctGroups.values()].map(
      (g) =>
        `<button type="button" class="btn btn-sm ${schedAcctFilter === g.id ? "is-active-filter" : ""}" data-lf-sched-acct="${esc(g.id)}">${esc(g.label)} (${g.count})</button>`,
    ),
  ].join("");
  const todayIsoKey = wl.newPublish.todayDate || "";

  const premiereScheduleHtml =
    premRows.length > 0
      ? `
      <section class="section-card ac-lf-section" aria-label="${esc(tr("新片首发每日排期表", "Daily Premiere Schedule Table"))}">
        <div class="ac-lf-sched-head" style="margin-bottom:10px">
          <h2 style="margin:0;display:inline-flex;align-items:center;gap:6px">
            <span>${esc(tr(`新片首发每日排期表（窗口 ${totalPremCount} 集）`, `New Episode Premiere Daily Schedule (${totalPremCount} eps window)`))}</span>
            ${infoTipHtml(tr("分平台独立排期说明", "Per-Platform Premiere Schedule"), [
              tr("小红书与 B 站等平台各自读取独立日更配额与冷静期（小红书冷静期不影响 B 站每日 1 支定时日更），绝不混排。", "Each platform uses its own daily quota and cooldown window independently (e.g. Bilibili 1/day never shares RedNote cooldowns)."),
              tr("点击任意一行可展开当天完整系列清单。", "Click any row to expand the full series breakdown for that day."),
            ])}
          </h2>
          <div class="ac-lf-toolbar-controls">
            ${schedPlatButtonsHtml}
            <div class="ac-lf-toolbar-group ac-lf-sched-toolbar" role="group" aria-label="${esc(tr("按账号筛选排期", "Filter schedule by account"))}">
              ${schedFilterButtonsHtml}
            </div>
          </div>
        </div>
        <div class="ac-table-wrap" tabindex="0" role="region" aria-label="${esc(tr("新片首发每日排期表", "Daily Premiere Schedule Table"))}">
          <table class="ac-table">
            <thead>
              <tr>
                <th>${esc(tr("发布日期", "Date & Window"))}</th>
                <th>${esc(tr("平台 / 账号", "Platform / Account"))}</th>
                <th>${esc(tr("当日 / 累计", "Batch / Cumulative"))}</th>
                <th>${esc(tr("涵盖系列（点击展开）", "Series Included (Click to Expand)"))}</th>
                <th style="text-align:left">${esc(tr("首末剧集", "First & Last Episode"))}</th>
              </tr>
            </thead>
            <tbody>
              ${filteredPremRows
                .map((row) => {
                  const isExp = state.expandedScheduleDayKey === row.dayKey;
                  const rPlat = inferSchedulePlatform(row.platform, `${row.dayKey} ${row.seriesSummary}`);
                  const dLabel = enSafe(row.dateLabel, row.dateLabelEn, row.isoDate);
                  const aLabel = enSafe(row.accountLabel, row.accountLabelEn, row.accountId);
                  const sSum = compactDisplayTitle(enSafe(row.seriesSummary, row.seriesSummaryEn, ""));
                  const fEp = compactDisplayTitle(enSafe(row.firstEpisodeTitle, row.firstEpisodeTitleEn, ""));
                  const lEp = compactDisplayTitle(enSafe(row.lastEpisodeTitle, row.lastEpisodeTitleEn, ""));
                  const pct = row.accountTotalQueued > 0 ? Math.min(100, Math.round((row.cumulativeAfter / row.accountTotalQueued) * 100)) : 100;
                  const isTodayActive =
                    (todayIsoKey && row.isoDate === todayIsoKey) ||
                    dLabel.includes("今日批次") ||
                    dLabel.includes("Today's Batch");
                  const pillsRaw = getUiLocale() === "en" ? (row.seriesBreakdownEn ?? row.seriesBreakdown ?? []) : (row.seriesBreakdown ?? []);
                  const pills = pillsRaw.filter((x) => (getUiLocale() === "en" ? !CJK_RE.test(x) : Boolean(x)));
                  const expRow = isExp && pills.length > 0
                    ? `<tr class="ac-lf-sched-expand-row"><td colspan="5"><div class="ac-lf-sched-pills"><strong>${esc(tr("当日完整系列：", "Full Breakdown:"))}</strong>${pills.map((p) => `<span class="ac-mini-tag">${esc(compactDisplayTitle(p))}</span>`).join("")}</div></td></tr>`
                    : "";
                  return `
                    <tr class="ac-lf-sched-row ${isTodayActive ? "is-today-active" : row.dayOffset === 0 ? "is-tonight" : ""} ${isExp ? "is-expanded" : ""}" data-lf-sched-day="${esc(row.dayKey)}" tabindex="0" role="button" aria-expanded="${isExp ? "true" : "false"}">
                      <td style="white-space:nowrap">
                        <div class="ac-lf-sched-date-cell">
                          ${isTodayActive ? `<span class="ac-lf-today-tag"><i class="ac-lf-pulse-dot"></i>${esc(tr("今日待续发", "TODAY"))}</span>` : ""}
                          <strong>${esc(dLabel)}</strong>
                        </div>
                      </td>
                      <td style="white-space:nowrap">
                        <div class="ac-lf-sched-acct-cell">
                          ${renderPlatformBadgeHtml(rPlat, { compact: true, extraClass: "is-micro" })}
                          <span class="ac-mini-tag">${esc(aLabel)}</span>
                        </div>
                      </td>
                      <td style="min-width:140px">
                        <div class="tabular" style="font-size:12px;font-weight:700">${esc(
                          isTodayActive
                            ? tr(`余 ${row.episodeCount} 集待发`, `${row.episodeCount} left today`)
                            : tr(`当日 ${row.episodeCount} 集`, `${row.episodeCount} eps`),
                        )} <span style="font-weight:400;opacity:0.78">(${row.cumulativeAfter}/${row.accountTotalQueued})</span></div>
                        <div class="ac-progress-track" style="margin-top:4px">
                          <div class="ac-progress-seg ac-seg-verified" style="width:${pct}%"></div>
                        </div>
                      </td>
                      <td>
                        <div class="ac-lf-clamp-2" style="max-width:480px" data-tip-body="${esc(sSum)}" title="${esc(sSum)}">${esc(sSum)}</div>
                      </td>
                      <td style="text-align:left">
                        <div class="ac-lf-sched-ep-pair">
                          <div class="ac-kpi-sub ac-lf-clamp-1" data-tip-body="${esc(fEp)}"><strong>${esc(tr("首：", "1st: "))}</strong>${esc(fEp)}</div>
                          ${row.episodeCount > 1 ? `<div class="ac-kpi-sub ac-lf-clamp-1" data-tip-body="${esc(lEp)}"><strong>${esc(tr("末：", "Last: "))}</strong>${esc(lEp)}</div>` : ""}
                        </div>
                      </td>
                    </tr>
                    ${expRow}
                  `;
                })
                .join("")}
            </tbody>
          </table>
        </div>
      </section>
      `
      : "";

  const inplacePlatFilter = state.liveInPlacePlatformFilter
    ? normalizePlatformId(state.liveInPlacePlatformFilter)
    : "";
  const inplacePlatCounts = new Map<string, number>();
  for (const w of inplaceWaves) {
    const wp = inferSchedulePlatform(w.platform, `${w.waveId} ${w.waveTitle}`);
    inplacePlatCounts.set(wp, (inplacePlatCounts.get(wp) || 0) + 1);
  }
  const orderedInplacePlats = sortPlatformIds(inplacePlatCounts.keys());
  const filteredInplaceWaves = inplacePlatFilter
    ? inplaceWaves.filter((w) => inferSchedulePlatform(w.platform, `${w.waveId} ${w.waveTitle}`) === inplacePlatFilter)
    : inplaceWaves;
  const inplacePlatToolbarHtml =
    orderedInplacePlats.length >= 2 || inplacePlatFilter
      ? `<div class="ac-lf-toolbar-group" role="group" aria-label="${esc(tr("按发布平台筛选换新波次", "Filter swap waves by platform"))}">
          <button type="button" class="btn btn-sm ${inplacePlatFilter === "" ? "is-active-filter" : ""}" data-lf-inplace-plat="">${esc(tr(`全平台 (${inplaceWaves.length})`, `All (${inplaceWaves.length})`))}</button>
          ${orderedInplacePlats
            .map((pid) =>
              renderPlatformFilterChipHtml(pid, inplacePlatCounts.get(pid) || 0, inplacePlatFilter === pid, {
                attrName: "data-lf-inplace-plat",
              }),
            )
            .join("")}
        </div>`
      : "";

  const inPlaceScheduleHtml =
    inplaceWaves.length > 0
      ? `
      <section class="section-card ac-lf-section" aria-label="${esc(tr("已发旧帖原位换新排期表", "In-Place Note Replacement Schedule Table"))}">
        <div class="ac-lf-sec-head" style="margin-bottom:10px">
          <h2>
            <span>${esc(tr("已发旧帖原位换新排期表", "In-Place Note Replacement Schedule"))}</span>
            ${infoTipHtml(tr("原位换新策略说明", "In-Place Replacement Policy"), [
              tr("不删旧帖，完整保留原笔记点赞、收藏与评论，后台直接将旧视频或旧图替换为高清定版。", "Preserves all existing likes, saves, and comments while swapping upgraded video or slides in place."),
              tr("遵循「全部已发视频优先换完 → 历史图文接力」顺序自动推进。", "Executes All-Videos-First replacement before draining sealed carousels."),
            ])}
          </h2>
          <div class="ac-lf-toolbar-controls">
            ${
              inplacePlatToolbarHtml ||
              `<span class="ac-lf-deck-subnote">${esc(
                tr(
                  "完整保留原笔记链接与历史互动数据，按全视频优先策略原位替换高清定版",
                  "Preserves existing note URLs & engagement; swaps upgraded masters video-first",
                ),
              )}</span>`
            }
            <div class="ac-lf-inline-legend">
              <span><i class="ac-legend-dot ac-seg-verified"></i>${esc(tr("已换完", "Swapped"))}</span>
              <span><i class="ac-legend-dot ac-seg-ready"></i>${esc(tr("NAS 就绪待换", "Ready on NAS"))}</span>
            </div>
          </div>
        </div>
        <div class="ac-table-wrap" tabindex="0" role="region" aria-label="${esc(tr("已发旧帖原位换新排期表", "In-Place Note Replacement Schedule Table"))}">
          <table class="ac-table">
            <thead>
              <tr>
                <th>${esc(tr("换新波次", "Replacement Wave"))}</th>
                <th>${esc(tr("平台 / 账号 / 形态", "Platform / Account / Media"))}</th>
                <th>${esc(tr("已换 + 就绪 / 总数", "Swapped + Ready / Total"))}</th>
                <th>${esc(tr("状态", "Status"))}</th>
                <th>${esc(tr("预计完成 / 工作站", "Est. Finish / Workstation"))}</th>
              </tr>
            </thead>
            <tbody>
              ${filteredInplaceWaves
                .map((w) => {
                  const wPlat = inferSchedulePlatform(w.platform, `${w.waveId} ${w.waveTitle}`);
                  const wTitle = enSafe(w.waveTitle, w.waveTitleEn, w.waveId);
                  const wTitleShort = wTitle
                    .replace(/\s*\uff08[^)\uff09]*\uff09/g, "")
                    .replace(/\s*\([^)]*\)/g, "")
                    .trim();
                  const wSum = enSafe(w.seriesSummary, w.seriesSummaryEn, "");
                  const aLab = enSafe(w.accountLabel, w.accountLabelEn, "")
                    .replace(/\s*\([^)]*\)/g, "")
                    .replace(/\s*\uff08[^)\uff09]*\uff09/g, "")
                    .trim();
                  const mLab = enSafe(w.mediaLabel, w.mediaLabelEn, "");
                  const stLab = enSafe(w.statusLabel, w.statusLabelEn, w.status);
                  const stShort =
                    stLab.length > 16
                      ? (stLab.split(" · ")[0] ?? stLab)
                          .replace(/\s*\uff08[^)\uff09]*\uff09/g, "")
                          .replace(/\s*\([^)]*\)/g, "")
                          .trim()
                      : stLab;
                  const macLab = enSafe(w.machineLabel, w.machineLabelEn, "");
                  const etaLab = enSafe(w.etaLabel, w.etaLabelEn, "");
                  const etaShort = etaLab
                    .replace(/\uff08[^)\uff09]{1,3}\uff09/g, " ")
                    .replace(/\s*\uff08[^)\uff09]*\uff09/g, "")
                    .replace(/\s+/g, " ")
                    .trim();
                  const donePct = w.total > 0 ? Math.min(100, (w.completed / w.total) * 100) : 0;
                  const readyPct = w.total > 0 ? Math.min(100 - donePct, (w.readyOnVault / w.total) * 100) : 0;
                  const badgeCls = w.status === "swapping_now" || w.status === "producing_and_swapping" ? "badge-ok" : "badge-neutral";
                  return `
                    <tr>
                      <td>
                        <div class="ac-lf-wave-title-wrap">
                          <strong class="ac-lf-wave-title" data-tip-body="${esc(wTitle)}">${esc(wTitleShort)}</strong>
                          ${wSum || wTitle !== wTitleShort ? infoTipHtml(wTitleShort, [wTitle !== wTitleShort ? wTitle : "", wSum]) : ""}
                        </div>
                        ${wSum ? `<div class="ac-kpi-sub ac-lf-clamp-1 ac-lf-wave-sub" style="margin-top:2px" data-tip-body="${esc(wSum)}">${esc(wSum)}</div>` : ""}
                      </td>
                      <td style="white-space:nowrap">
                        <div class="ac-lf-sched-acct-cell">
                          ${renderPlatformBadgeHtml(wPlat, { compact: true, extraClass: "is-micro" })}
                          <span class="ac-mini-tag">${esc(aLab)}</span>
                          <span class="ac-mini-tag is-workshop">${esc(mLab)}</span>
                        </div>
                      </td>
                      <td style="min-width:155px;white-space:nowrap">
                        <div class="tabular" style="font-size:12px;font-weight:600">
                          ${esc(tr(`已换 ${w.completed} + 就绪 ${w.readyOnVault} / ${w.total}`, `${w.completed} + ${w.readyOnVault} / ${w.total}`))}
                        </div>
                        <div class="ac-progress-track" style="margin-top:4px;display:flex">
                          <div class="ac-progress-seg ac-seg-verified" style="width:${donePct.toFixed(1)}%"></div>
                          <div class="ac-progress-seg ac-seg-ready" style="width:${readyPct.toFixed(1)}%"></div>
                        </div>
                      </td>
                      <td style="white-space:nowrap"><span class="badge ${badgeCls}" data-tip-body="${esc(stLab)}">${esc(stShort)}</span></td>
                      <td style="white-space:nowrap">
                        <div style="font-size:12.5px;font-weight:600" data-tip-body="${esc(etaLab)}">${esc(etaShort)}</div>
                        <div class="ac-kpi-sub">${esc(macLab)}</div>
                      </td>
                    </tr>
                  `;
                })
                .join("")}
            </tbody>
          </table>
        </div>
      </section>
      `
      : "";

  // Collapsible Background Worker Pools Table (Zone 3 bottom)
  const filteredPools = lf.workerPools.filter((p: AutoCastLiveFloorWorkerPool) => {
    if (activeCat && p.category !== activeCat) return false;
    if (activeStage && p.currentStageId !== activeStage) return false;
    if (activeNode && p.nodeId !== activeNode) return false;
    return true;
  });
  const runningPoolsCount = filteredPools.filter((p) => p.state === "running").length;
  const queuedOrCooldownPoolsCount = filteredPools.filter((p) => p.state === "queued" || p.state === "cooldown").length;
  const completedPoolsCount = filteredPools.filter((p) => p.state === "completed").length;
  const isPoolsOpen = Boolean(state.livePoolsExpanded) || hasFilter;

  const poolsRowsHtml =
    filteredPools.length > 0
      ? filteredPools
          .map((p) => {
            const st = poolStateBadge(p.state);
            const cat = categoryMeta(p.category);
            const pct = p.totalCount > 0 ? Math.min(100, Math.round((p.completedCount / p.totalCount) * 100)) : 0;
            const pLabel = enSafe(p.label, p.labelEn, p.poolId);
            const pDetail = enSafe(p.detail, p.detailEn, p.state);
            const mName = friendlyMachineName(p.nodeId, p.machineLabel, p.machineLabelEn);
            const stLabel = friendlyStageName(p.currentStageId, null, null, lf.stages);
            return `
              <tr>
                <td>
                  <strong>${esc(pLabel)}</strong>
                  <div class="ac-kpi-sub ac-lf-clamp-1" style="max-width:420px" data-tip-body="${esc(pDetail)}">${esc(pDetail)}</div>
                </td>
                <td><span class="ac-lf-cat-tag ${cat.cls}">${esc(cat.label)}</span></td>
                <td style="white-space:nowrap">${esc(p.workers > 0 ? `${mName} · ${tr(`${p.workers} 工位`, `${p.workers} slots`)}` : mName)}</td>
                <td style="white-space:nowrap">${esc(stLabel)}</td>
                <td style="min-width:140px">
                  <div class="tabular" style="font-size:12px;font-weight:600">${p.completedCount} / ${p.totalCount} (${pct}%)</div>
                  <div class="ac-progress-track" style="margin-top:4px">
                    <div class="ac-progress-seg ac-seg-verified" style="width:${pct}%"></div>
                  </div>
                </td>
                <td><span class="badge ${st.cls}">${esc(st.label)}</span></td>
                <td class="num tabular">${esc(formatAgoSec(p.heartbeatAgeSec))}</td>
              </tr>
            `;
          })
          .join("")
      : `<tr><td colspan="7" class="ac-kpi-sub">${esc(tr("当前筛选条件下无匹配的任务批次", "No task batches match the active filter"))}</td></tr>`;

  const poolsSectionHtml = `
    <section class="section-card ac-lf-section ac-lf-pools-disclosure" aria-label="${esc(tr("各批次任务总进度表", "Task Batches Progress Summary"))}">
      <div class="ac-lf-sec-head">
        <h2>
          <span>${esc(tr("各批次任务总进度表", "Task Batches Progress Summary"))}</span>
          ${infoTipHtml(tr("后台批次自动守护机制", "Auto-Guarded Worker Pools"), [
            tr("汇总重做、新制与发布全部后台工作池的完工进度；机器休眠唤醒、网络波动或进程退出后均由守护服务从断点自动续跑。", "Tracks completion across all remake, new series, and publish pools with automatic crash, sleep, and network recovery."),
          ])}
        </h2>
        <div class="ac-lf-sec-badges tabular">
          <span class="badge ${runningPoolsCount > 0 ? "badge-ok" : "badge-neutral"}">${esc(tr(`${runningPoolsCount} 运行中`, `${runningPoolsCount} Running`))}</span>
          ${queuedOrCooldownPoolsCount > 0 ? `<span class="badge badge-warn">${esc(tr(`${queuedOrCooldownPoolsCount} 待认领/冷却`, `${queuedOrCooldownPoolsCount} Queued/Cooldown`))}</span>` : ""}
          <span class="badge badge-neutral">${esc(tr(`${completedPoolsCount} 已完工 ✓`, `${completedPoolsCount} Finished ✓`))}</span>
        </div>
      </div>
      <div class="ac-table-wrap" style="margin-top:12px">
        <table class="ac-table">
          <thead>
            <tr>
              <th>${esc(tr("任务批次", "Task Batch"))}</th>
              <th>${esc(tr("类型", "Type"))}</th>
              <th>${esc(tr("工作站 / 工位", "Workstation / Slots"))}</th>
              <th>${esc(tr("当前环节", "Step"))}</th>
              <th>${esc(tr("已完成 / 总集数", "Completed / Total"))}</th>
              <th>${esc(tr("状态", "Status"))}</th>
              <th class="num">${esc(tr("更新", "Updated"))}</th>
            </tr>
          </thead>
          <tbody>${poolsRowsHtml}</tbody>
        </table>
      </div>
    </section>
  `;

  const etHead = lf.v3Snapshot?.edition_telemetry;
  const subEngineSummary = etHead
    ? `${etHead.headTargetEditionCode || `Std ${etHead.headTargetEdition || "2.7"}`} ${etHead.vaultAtHeadCount}/${etHead.totalAnimations}`
    : "";
  const v3Summary = lf.v3Snapshot?.conservation_check
    ? `${lf.v3Snapshot.conservation_check.aligned_count}/${lf.v3Snapshot.conservation_check.total_active}`
    : "";
  const activeAlertsCount = alertsList.filter((a) => a.level === "critical" || a.level === "warn").length;
  const quarantinedTopCount = isV3Floor
    ? Math.max(0, Number(lf.v3Snapshot?.conservation_check?.quarantined_count ?? 0))
    : 0;
  const quietGuardrailChipHtml = buildQuietGuardrailChipHtml(lf.v3Snapshot);
  const topHealthPillsHtml = [
    `<button type="button" class="ac-arch-chip ${activeAlertsCount > 0 ? "is-warn" : "is-healthy"} tabular" data-lf-jump="ac-lf-card-alerts">${esc(
      activeAlertsCount > 0 ? tr(`${activeAlertsCount} 告警`, `${activeAlertsCount} Alerts`) : tr("0 告警", "0 Alerts"),
    )}</button>`,
    isV3Floor
      ? `<button type="button" class="ac-arch-chip ${quarantinedTopCount > 0 ? "is-warn" : "is-healthy"} tabular" data-lf-jump="ac-lf-card-quarantine_repair">${esc(
          quarantinedTopCount > 0 ? tr(`隔离 ${quarantinedTopCount}`, `Quarantined ${quarantinedTopCount}`) : tr("0 隔离", "0 Quarantined"),
        )}</button>`
      : "",
    quietGuardrailChipHtml,
  ]
    .filter(Boolean)
    .join("");
  const pbSummary = lf.v3Snapshot?.premiere_buckets;
  const premPlatSummaryParts = collectPlatformBreakdownByPlatform(lf.v3Snapshot)
    .filter((m) => m.publishNewCount > 0)
    .map((m) => `${getPlatformUiMeta(m.platformId).shortLabel} ${m.publishNewCount}`);
  const premBucketSummaryText =
    pbSummary && typeof pbSummary.total === "number"
      ? [
          tr(`${Number(pbSummary.auto_scheduled || 0)} 自动`, `${Number(pbSummary.auto_scheduled || 0)} auto`),
          Number(pbSummary.cooldown_frozen || 0) > 0
            ? tr(`${Number(pbSummary.cooldown_frozen)} 冷静`, `${Number(pbSummary.cooldown_frozen)} cooldown`)
            : "",
          Number(pbSummary.awaiting_owner || 0) > 0
            ? tr(`${Number(pbSummary.awaiting_owner)} 未放行`, `${Number(pbSummary.awaiting_owner)} unapproved`)
            : "",
          Number(pbSummary.held || 0) > 0
            ? tr(`${Number(pbSummary.held)} 暂扣`, `${Number(pbSummary.held)} held`)
            : "",
        ]
          .filter(Boolean)
          .join(" · ")
      : tr(`${totalPremCount} 集待发`, `${totalPremCount} queued`);
  const premiereCardSummary =
    premPlatSummaryParts.length > 0
      ? `${premBucketSummaryText}${tr(" ｜ ", " | ")}${premPlatSummaryParts.join(" · ")}`
      : premBucketSummaryText;
  const cardRegistry = new Map<FactoryCardId, FactoryDeckCardItem>();
  cardRegistry.set("alerts", {
    id: "alerts",
    title: tr("告警与里程碑播报", "Alerts & Milestones"),
    summary:
      activeAlertsCount > 0
        ? tr(`${activeAlertsCount} 条待关注`, `${activeAlertsCount} active`)
        : tr("巡检正常", "Healthy"),
    bodyHtml: alertSectionHtml,
    forceExpanded: activeAlertsCount > 0,
  });
  cardRegistry.set("workloads", {
    id: "workloads",
    title: tr("四类任务总进度", "Four Task Ledgers"),
    summary: tr(`待同步 ${wl.inPlaceUpdate.remaining} · 待首发 ${wl.newPublish.totalQueued}`, `Swap ${wl.inPlaceUpdate.remaining} · Queue ${wl.newPublish.totalQueued}`),
    bodyHtml: workloadsHtml,
  });
  cardRegistry.set("conveyor", {
    id: "conveyor",
    title: pipelineHeading,
    summary: pipelineActiveSlots > 0 ? tr(`${pipelineActiveSlots} 集运行中`, `${pipelineActiveSlots} active`) : tr("空闲", "Idle"),
    infoHtml: infoTipHtml(tr("流水线环节与状态色说明", "Pipeline Guide & Status Colors"), pipelineGuideLines),
    bodyHtml: conveyorSectionHtml,
  });
  cardRegistry.set("running", {
    id: "running",
    title: tr("正在制作的单集", "Active Episodes"),
    summary: tr(`${filteredRunning.length} 集`, `${filteredRunning.length}`),
    infoHtml: infoTipHtml(tr("实时单集列表说明", "Active Episodes Guide"), [
      tr("紧贴上方环节分布排布：点击上方任意环节、账号卡或下方任意工作站即可即时筛选；点击单集行可查看校验码与分镜详情。", "Linked directly to the steps above and workstations below; click any episode row to inspect hash and shot details."),
    ]),
    bodyHtml: runningSectionHtml,
  });
  cardRegistry.set("nodes", {
    id: "nodes",
    title: tr("协同工作站实时工位", "Workstation Live Slots"),
    summary: tr(`${lf.nodes.filter((n) => n.online).length}/${lf.nodes.length} 在线`, `${lf.nodes.filter((n) => n.online).length}/${lf.nodes.length} online`),
    infoHtml: infoTipHtml(tr("多机协同与渲染/配音双引擎说明", "Render Slots vs GPU Voice Shards"), [
      tr("显卡工作站（WS-4090 / WS-3090）同时具备「24fps 渲染工位」与「双分片 AI 配音槽」，两类槽位独立计数、互不混淆。", "GPU workstations (WS-4090 & WS-3090) run independent 24fps Render Slots and 2-shard AI Voiceover engines."),
      tr("MacBook Pro Core i9 独立后台执行双号首发与原位换新，零主控焦点干扰。", "MacBook Pro Core i9 runs dual-account premieres & live note swaps in background with zero focus interference."),
    ]),
    bodyHtml: nodesSectionHtml,
  });
  cardRegistry.set("finished", {
    id: "finished",
    title: tr("最新完工入库", "Recently Finished & Saved"),
    summary: isFinishedFilteredOut
      ? `0 / ${recentFinishedEpisodes.length}`
      : tr(`${filteredFinished.length} 集`, `${filteredFinished.length}`),
    infoHtml: infoTipHtml(tr("成片入库与交接规则", "NAS Handoff & Dispatch Rule"), [
      tr("成片通过 50 分审片后自动写入 NAS 片库：已发旧帖移交独立发布工作站排队原位换新，未发新片排入每日首发日程。", "Episodes passing 50pt QA are sealed to NAS: live notes go to MacBook Pro Core i9 for in-place replacement; new episodes enter the daily premiere queue."),
    ]),
    bodyHtml: finishedSectionHtml,
  });
  if (v3PanelHtml) {
    cardRegistry.set("v3_plane", {
      id: "v3_plane",
      title: tr("状态守恒总控与分账号账本", "State Conservation & Account Ledgers"),
      summary: v3Summary,
      bodyHtml: v3PanelHtml,
    });
  }
  if (qRepairPanelHtml && lf.v3Snapshot?.quarantine_repair) {
    const qr = lf.v3Snapshot.quarantine_repair;
    const qrPend = Math.max(0, Number(qr.queued_count || 0) + Number(qr.cooldown_retry_count || 0));
    const qrSummary = !qr.enabled
      ? tr("已停用", "Disabled")
      : qr.in_flight || qr.status === "running"
        ? tr("自动修复中…", "Repairing…")
        : qr.exhausted_count > 0
          ? tr(`待人工复核 ${qr.exhausted_count} 集`, `${qr.exhausted_count} need review`)
          : qrPend > 0
            ? tr(`待修 ${qrPend} 集`, `${qrPend} queued`)
            : qr.repaired_total > 0
              ? tr(`累计自愈 ${qr.repaired_total} 集`, `${qr.repaired_total} healed`)
              : tr("值守就绪", "Standby");
    cardRegistry.set("quarantine_repair", {
      id: "quarantine_repair",
      title: tr("自动修复工位（L1 规则引擎 + L2 多模型自愈）", "Auto-Repair Station (L1 Rules + L2 Multi-Agent)"),
      summary: qrSummary,
      infoHtml: infoTipHtml(
        tr("两级自动修复与单集工单闭环", "Two-Tier Auto-Repair & Work-Order Guardrails"),
        [
          tr(
            "按单集聚合展示当前真实处置状态：L1 零Token确定性规则毫秒级自愈断词、字幕对齐与注音；L2 多模型智能体（Gemini / DeepSeek / Codex）按故障画像协同修复复杂语义断句、审片排版与剧季脚本配置。",
            "Aggregates logs into one work order per episode with live quarantine reconciliation: Tier L1 Zero-Token Rules fix cue splits, timing, and prosody in milliseconds; Tier L2 Multi-Model Agents (Gemini / DeepSeek / Codex) heal semantic phrasing, Visual QA layout, and season configs.",
          ),
          tr(
            "所有改写必须通过原始门禁复验才原子落盘并自动重排（涉及口播或上游配置自动回退至 AI 配音合成）；未过复验立即原子回滚，绝不污染制品库。",
            "Every edit must pass authoritative guardrails before atomic commit and State Hub requeue (escalating to AI Voiceover when spoken text or upstream config changes); unverified edits roll back atomically.",
          ),
        ],
      ),
      bodyHtml: qRepairPanelHtml,
      forceExpanded: Boolean(qr.in_flight || qr.exhausted_count > 0 || qrPend > 0 || quarantinedTopCount > 0),
    });
  }
  if (pendingQueueSectionHtml) {
    let pendingEpTotal = 0;
    let pendingSeriesTotal = 0;
    for (const sr of ac.reconciledSeries || []) {
      if (activeAcct && (sr.accountId || "default") !== activeAcct) continue;
      let srCnt = 0;
      for (const ep of sr.episodes || []) {
        if (ep.stage !== "live_verified") srCnt += 1;
      }
      if (srCnt > 0) {
        pendingEpTotal += srCnt;
        pendingSeriesTotal += 1;
      }
    }
    const pendingDeckSummary =
      pendingEpTotal > 0
        ? tr(`${pendingEpTotal} 集 · ${pendingSeriesTotal} 专题`, `${pendingEpTotal} items · ${pendingSeriesTotal} series`)
        : "";
    cardRegistry.set("pending_queue", {
      id: "pending_queue",
      title: tr("待处理与待同步队列明细", "Pending Queue Breakdown"),
      summary: pendingDeckSummary,
      bodyHtml: pendingQueueSectionHtml,
      forceExpanded: Boolean(
        state.livePendingActionFilter ||
          state.livePlatformFilter ||
          state.livePendingExpanded ||
          (state.livePendingSearch || "").trim(),
      ),
    });
  }
  if (premiereScheduleHtml) {
    cardRegistry.set("premiere_schedule", {
      id: "premiere_schedule",
      title: tr("新片首发每日排期表", "Daily Premiere Schedule"),
      summary: premiereCardSummary,
      bodyHtml: premiereScheduleHtml,
    });
  }
  if (inPlaceScheduleHtml) {
    cardRegistry.set("inplace_schedule", {
      id: "inplace_schedule",
      title: tr("已发旧帖原位换新排期表", "In-Place Replacement Schedule"),
      summary: tr(`${inplaceWaves.length} 波次`, `${inplaceWaves.length} wave(s)`),
      bodyHtml: inPlaceScheduleHtml,
    });
  }
  if (preprodPanelHtml) {
    cardRegistry.set("preprod", {
      id: "preprod",
      title: tr("前期筹备与素材登记台账", "Pre-Production & Asset Registry"),
      summary: tr(`${filteredPreprodTasks.length} 项`, `${filteredPreprodTasks.length}`),
      bodyHtml: preprodPanelHtml,
      forceExpanded: isPreprodStageSelected,
    });
  }
  if (v3EditionPanelHtml) {
    cardRegistry.set("sub_engines", {
      id: "sub_engines",
      title: tr("六大子引擎 SemVer 水位与最小代价升级路由", "6-Sub-Engine SemVer Watermarks & Routing"),
      summary: subEngineSummary,
      bodyHtml: v3EditionPanelHtml,
    });
  }
  cardRegistry.set("pools", {
    id: "pools",
    title: tr("各批次任务总进度表", "Task Batches Progress Summary"),
    summary: tr(`${runningPoolsCount} 运行 / ${completedPoolsCount} 完工`, `${runningPoolsCount} active / ${completedPoolsCount} done`),
    bodyHtml: poolsSectionHtml,
    forceExpanded: hasFilter,
  });

  const orderedIds = resolveOrderedFactoryCardIds(state.factoryCardOrder);
  const collapsedSet = resolveCollapsedCardSet(state);
  if (!Array.isArray(state.factoryCollapsedCards) && filteredRunning.length === 0 && !hasFilter) {
    collapsedSet.add("running");
  }
  const visibleCards = orderedIds
    .map((id) => cardRegistry.get(id))
    .filter((c): c is FactoryDeckCardItem => Boolean(c));
  const allCollapsedNow =
    visibleCards.length > 0 && visibleCards.every((c) => !c.forceExpanded && collapsedSet.has(c.id));

  const renderedStripHtml = guardianStripHtml
    .replace("__HEALTH_PILLS_SLOT__", topHealthPillsHtml)
    .replace(
    'data-lf-toggle-all-mode="collapse" aria-expanded="true">' + esc(tr("全部收起", "Collapse All")),
    allCollapsedNow
      ? 'data-lf-toggle-all-mode="expand" aria-expanded="false">' + esc(tr("全部展开", "Expand All"))
      : 'data-lf-toggle-all-mode="collapse" aria-expanded="true">' + esc(tr("全部收起", "Collapse All")),
  );

  const deckCardsHtml = visibleCards
    .map((card, idx) => {
      const isCollapsed = !card.forceExpanded && collapsedSet.has(card.id);
      const bodyId = card.id === "pools" ? "ac-lf-pools-details" : `ac-lf-card-body-${card.id}`;
      return `
        <div id="ac-lf-card-${esc(card.id)}" class="ac-lf-deck-card ${isCollapsed ? "is-collapsed" : ""}" data-lf-card="${esc(card.id)}">
          <div class="ac-lf-deck-bar">
            <button type="button" class="ac-lf-drag-handle" data-lf-drag-handle="${esc(card.id)}" aria-label="${esc(tr(`拖拽调整「${card.title}」顺序`, `Drag to reorder ${card.title}`))}" title="${esc(tr("按住拖拽调整卡片顺序", "Drag to reorder card"))}">
              <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true">
                <circle cx="5.5" cy="4" r="1.2"/><circle cx="10.5" cy="4" r="1.2"/>
                <circle cx="5.5" cy="8" r="1.2"/><circle cx="10.5" cy="8" r="1.2"/>
                <circle cx="5.5" cy="12" r="1.2"/><circle cx="10.5" cy="12" r="1.2"/>
              </svg>
            </button>
            <div class="ac-lf-deck-title-wrap">
              <button type="button" class="ac-lf-deck-title-btn" data-lf-card-toggle="${esc(card.id)}" aria-expanded="${isCollapsed ? "false" : "true"}" aria-controls="${esc(bodyId)}">
                <span class="ac-lf-deck-title">${esc(card.title)}</span>
                ${card.summary ? `<span class="ac-lf-deck-summary tabular">${esc(card.summary)}</span>` : ""}
              </button>
              ${card.infoHtml || ""}
            </div>
            <div class="ac-lf-card-actions">
              <button type="button" class="ac-lf-icon-btn" data-lf-card-move="${esc(card.id)}" data-lf-move-dir="-1" aria-label="${esc(tr(`上移「${card.title}」`, `Move ${card.title} up`))}" ${idx === 0 ? "disabled" : ""}>↑</button>
              <button type="button" class="ac-lf-icon-btn" data-lf-card-move="${esc(card.id)}" data-lf-move-dir="1" aria-label="${esc(tr(`下移「${card.title}」`, `Move ${card.title} down`))}" ${idx === visibleCards.length - 1 ? "disabled" : ""}>↓</button>
              <button type="button" class="ac-lf-icon-btn ac-lf-collapse-btn" data-lf-card-toggle="${esc(card.id)}" aria-expanded="${isCollapsed ? "false" : "true"}" aria-controls="${esc(bodyId)}" aria-label="${esc(isCollapsed ? tr(`展开「${card.title}」`, `Expand ${card.title}`) : tr(`收起「${card.title}」`, `Collapse ${card.title}`))}">
                <span class="ac-lf-chevron" aria-hidden="true">▾</span>
              </button>
            </div>
          </div>
          <div id="${esc(bodyId)}" class="ac-lf-deck-body" ${isCollapsed ? 'hidden="until-found"' : ""}>
            ${card.bodyHtml}
          </div>
        </div>
      `;
    })
    .join("");

  const holdsBannerHtml = buildPublishHoldsBannerHtml(lf.v3Snapshot);
  return [
    renderedStripHtml,
    holdsBannerHtml,
    filterStripHtml,
    `<div id="ac-lf-card-deck" class="ac-lf-deck">${deckCardsHtml}</div>`,
  ].join("");
}

export const CANONICAL_SUB_ENGINES_ORDER = [
  "asset_engine",
  "stage_engine",
  "voice_engine",
  "subtitle_engine",
  "qa_engine",
  "package_engine",
] as const;

export const CANONICAL_SURGICAL_ACTIONS_ORDER = [
  "no_op",
  "publish_swap_only",
  "metadata_or_qa_only",
  "cover_only",
  "subtitle_and_film_only",
  "stage_and_film_only",
  "revoice_and_render",
] as const;


