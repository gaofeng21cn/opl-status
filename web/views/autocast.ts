import type {
  AutoCastEpisodeStage,
  AutoCastReconciledEpisode,
  AutoCastReconciledSeries,
  AutoCastView,
} from "../../src/types.ts";
import { badgeClassForState, esc, fmtLocalTime } from "../shared/format.ts";
import { getUiLocale, localizeDynamicText, tr } from "../shared/i18n.ts";

export type AutoCastSeriesFilter = "delivered" | "all" | "backlog" | "popular";

export interface AutoCastPageState {
  filter: AutoCastSeriesFilter;
  search: string;
  selectedEpisodeKey: string | null;
  showPendingQueues: boolean;
  notice: string;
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

function stageLabel(stage: AutoCastEpisodeStage): string {
  switch (stage) {
    case "live_verified":
      return tr("线上已核验（与本机母版 SHA-256 一致）", "Live Verified (matches local master SHA-256)");
    case "live_outdated":
      return tr("待勘误更新（本机已有修订母版）", "Revision Queued (updated master staged locally)");
    case "staged_pending_publish":
      return tr("远端已落盘（待授权首发入账）", "Remote Staged (awaiting premiere publish)");
    case "local_sealed_only":
      return tr("仅本机封存（待跨机同步至发布机）", "Sealed Locally (awaiting sync to publish host)");
    default:
      return tr("在研规划 / 制作中", "In Planning / Production");
  }
}

function pipelineStateLabel(state: AutoCastView["overallState"]): string {
  if (state === "operational") return tr("流水线正常", "Pipeline Healthy");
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

  const ac = data.autoCast;
  const prod = ac.production;
  const pub = ac.publish;
  const f = ac.funnel;
  const runnerActive = pub?.runner.state === "running" || pub?.runner.state === "stalled";

  const headerHtml = `
    <section class="home-page-head">
      <div class="home-page-title-block">
        <div class="region-title-row">
          <h1>${esc(tr("科普视频产线与发布总控", "Content Pipeline & Publishing Control"))}</h1>
          <span class="badge badge-neutral">${esc(tr("私有空间", "Private Vault"))} · ${esc(ac.ownerEmail)} · AES-256-GCM</span>
          <span class="badge ${badgeClassForState(ac.overallState)}">${esc(pipelineStateLabel(ac.overallState))}</span>
        </div>
        <p class="region-subtitle">${esc(localizeDynamicText(ac.headline))} — ${esc(localizeDynamicText(ac.subheadline))}</p>
      </div>
      <div class="home-page-actions">
        ${syncBadgeHtml(tr("生产机", "Prod"), ac.prodSyncMinutes, false)}
        ${syncBadgeHtml(tr("发布机", "Publish"), ac.pubSyncMinutes, Boolean(runnerActive))}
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
        <p class="home-empty-hint">${tr(
          "租户加密接收总线已就绪（<code>/api/ingest/autocast/production</code> 与 <code>/api/ingest/autocast/publish</code>），在私有拓扑页签发包含 <code>autocast</code> 权限域的 <code>opls_</code> 令牌并推送快照后将自动点亮五大监控板块。",
          "Encrypted tenant ingest endpoints (<code>/api/ingest/autocast/production</code> and <code>/api/ingest/autocast/publish</code>) are ready. Issue an <code>opls_</code> token with the <code>autocast</code> scope on Private Topology to light up all five pipeline panels.",
        )}</p>
      </section>
    `;
    root.querySelector<HTMLButtonElement>("#test-autocast-alert-btn")?.addEventListener("click", async (ev) => {
      await callbacks.onTestAlert(ev.currentTarget as HTMLButtonElement);
    });
    return;
  }

  const planningSeries = f.planningSeriesCount ?? 0;
  const planningEps = f.planningEpisodesCount ?? 0;
  const totalBase = Math.max(f.plannedEpisodes, f.sealedEpisodes, f.liveTotalEpisodes, 1);
  const pctVerified = Math.min(100, (f.liveAlignedEpisodes / totalBase) * 100);
  const pctOutdated = Math.min(100 - pctVerified, (f.liveOutdatedEpisodes / totalBase) * 100);
  const pctStaged = Math.min(100 - pctVerified - pctOutdated, (f.stagedPendingPublishEpisodes / totalBase) * 100);
  const pctLocal = Math.min(
    100 - pctVerified - pctOutdated - pctStaged,
    (f.localOnlyEpisodes / totalBase) * 100,
  );
  const pendingNewTotal = f.stagedPendingPublishEpisodes + f.localOnlyEpisodes;
  const backlogTotal = pendingNewTotal + f.liveOutdatedEpisodes;

  const metrics = pub?.metrics;
  const saveRatePct =
    metrics && metrics.totalViews > 0
      ? `${((metrics.totalCollects / metrics.totalViews) * 100).toFixed(1)}%`
      : "--";

  const funnelHtml = `
    <section class="ac-funnel-grid" aria-label="${esc(tr("全局产线漏斗与交付水位", "Pipeline Delivery Funnel"))}">
      <div class="ac-kpi-card">
        <div class="ac-kpi-head">
          <span>${esc(tr("1 · 已封存正式系列", "1 · Sealed Official Series"))}</span>
          <span class="badge ${prod?.summary.catalogCheckOk !== false ? "badge-ok" : "badge-warn"}">${esc(prod?.summary.catalogCheckOk !== false ? tr("交付包 0 缺漏", "0 Missing Files") : tr("交付待核", "Verify Package"))}</span>
        </div>
        <div class="ac-kpi-val tabular">${f.sealedEpisodes}<small>${esc(tr(`集 / ${f.totalSeries} 季`, ` eps / ${f.totalSeries} series`))}</small></div>
        <div class="ac-kpi-sub">${tr(
          `整季完结上线 <strong>${f.graduatedSeriesCount}/${f.totalSeries}</strong> 季${planningSeries > 0 ? ` · 在研规划 ${planningSeries} 季 (${planningEps} 集)` : ""}`,
          `Graduated live: <strong>${f.graduatedSeriesCount}/${f.totalSeries}</strong> series${planningSeries > 0 ? ` · Planning ${planningSeries} series (${planningEps} eps)` : ""}`,
        )}</div>
        <div class="ac-progress-track" title="${esc(tr(`已交付系列完结率 ${Math.round((f.sealedEpisodes / totalBase) * 100)}%`, `Delivered completion ${Math.round((f.sealedEpisodes / totalBase) * 100)}%`))}">
          <div class="ac-progress-seg ac-seg-verified" style="width:${Math.min(100, (f.sealedEpisodes / totalBase) * 100).toFixed(1)}%"></div>
        </div>
      </div>

      <div class="ac-kpi-card">
        <div class="ac-kpi-head">
          <span>${esc(tr("2 · 线上已发布对齐", "2 · Live Verified Parity"))}</span>
          <span class="badge ${f.liveTotalEpisodes >= f.sealedEpisodes && f.sealedEpisodes > 0 ? "badge-ok" : "badge-neutral"}">${esc(pub?.account.name || tr("创作者账号", "Creator Account"))}</span>
        </div>
        <div class="ac-kpi-val tabular">${f.liveTotalEpisodes}<small>${esc(tr(`集 / ${f.totalSeries} 季`, ` eps / ${f.totalSeries} series`))}</small></div>
        <div class="ac-kpi-sub">${tr(
          `与本机母版 SHA-256 一致 <strong>${f.liveAlignedEpisodes}</strong> 集 · 全号总笔记 ${pub?.account.inventoryTotal ?? "--"} 条`,
          `SHA-256 matched: <strong>${f.liveAlignedEpisodes}</strong> eps · Account total ${pub?.account.inventoryTotal ?? "--"} notes`,
        )}</div>
        <div class="ac-progress-track">
          <div class="ac-progress-seg ac-seg-verified" style="width:${pctVerified.toFixed(1)}%"></div>
          <div class="ac-progress-seg ac-seg-outdated" style="width:${pctOutdated.toFixed(1)}%"></div>
          <div class="ac-progress-seg ac-seg-staged" style="width:${pctStaged.toFixed(1)}%"></div>
          <div class="ac-progress-seg ac-seg-local" style="width:${pctLocal.toFixed(1)}%"></div>
        </div>
      </div>

      <div class="ac-kpi-card">
        <div class="ac-kpi-head">
          <span>${esc(tr("3 · 待发差额与在研管线", "3 · Backlog & Active Waves"))}</span>
          <span class="badge ${backlogTotal === 0 ? "badge-ok" : "badge-warn"}">${esc(backlogTotal === 0 ? tr("双端 100% 对齐", "100% Synced") : tr(`${backlogTotal} 集待推进`, `${backlogTotal} eps queued`))}</span>
        </div>
        <div class="ac-kpi-val tabular">${pendingNewTotal}<small>${esc(tr("待首发", " queued"))}</small>${f.liveOutdatedEpisodes > 0 ? ` + ${f.liveOutdatedEpisodes}<small>${esc(tr("待勘误", " rev"))}</small>` : ` · ${planningEps}<small>${esc(tr("集在研", " in R&D"))}</small>`}</div>
        <div class="ac-kpi-sub">${esc(
          tr(
            `远端落盘待发 ${f.stagedPendingPublishEpisodes} 集 · 本机待同步 ${f.localOnlyEpisodes} 集${planningSeries > 0 ? ` · 新波次规划 ${planningSeries} 季` : ""}`,
            `Remote staged ${f.stagedPendingPublishEpisodes} · Local unsynced ${f.localOnlyEpisodes}${planningSeries > 0 ? ` · Planning ${planningSeries} series` : ""}`,
          ),
        )}</div>
        <div class="ac-progress-track">
          <div class="ac-progress-seg ac-seg-verified" style="width:${backlogTotal === 0 ? "100" : "0"}%"></div>
          <div class="ac-progress-seg ac-seg-staged" style="width:${backlogTotal > 0 ? ((f.stagedPendingPublishEpisodes / backlogTotal) * 100).toFixed(1) : "0"}%"></div>
          <div class="ac-progress-seg ac-seg-local" style="width:${backlogTotal > 0 ? ((f.localOnlyEpisodes / backlogTotal) * 100).toFixed(1) : "0"}%"></div>
          <div class="ac-progress-seg ac-seg-outdated" style="width:${backlogTotal > 0 ? ((f.liveOutdatedEpisodes / backlogTotal) * 100).toFixed(1) : "0"}%"></div>
        </div>
      </div>

      <div class="ac-kpi-card">
        <div class="ac-kpi-head">
          <span>${esc(tr("4 · 全域长尾播放与收藏", "4 · Evergreen Views & Saves"))}</span>
          <span class="badge badge-ok">${esc(tr(`播藏率 ${saveRatePct}`, `Save Rate ${saveRatePct}`))}</span>
        </div>
        <div class="ac-kpi-val tabular">${fmtCompactNum(metrics?.totalViews)}<small>${esc(tr("播放", " views"))}</small></div>
        <div class="ac-kpi-sub">${tr(
          `累计收藏 <strong>${fmtCompactNum(metrics?.totalCollects)}</strong> · 点赞 <strong>${fmtCompactNum(metrics?.totalLikes)}</strong>`,
          `Total saves <strong>${fmtCompactNum(metrics?.totalCollects)}</strong> · Likes <strong>${fmtCompactNum(metrics?.totalLikes)}</strong>`,
        )}</div>
        <div class="ac-progress-track">
          <div class="ac-progress-seg ac-seg-verified" style="width:${metrics ? "100" : "0"}%"></div>
        </div>
      </div>
    </section>
  `;

  const prodLaneHtml = (() => {
    if (!prod) {
      return `
        <div class="ac-lane-card">
          <div class="ac-lane-header">
            <div>
              <h2 class="ac-lane-title"><span class="status-dot status-unknown"></span>${esc(tr("生产工作台（Production）", "Production Workbench"))}</h2>
              <p class="ac-lane-sub">${esc(tr("等待生产节点采集器推送母版与交付包快照", "Awaiting master catalog & delivery package snapshot from production host"))}</p>
            </div>
          </div>
        </div>
      `;
    }
    const wave = prod.activeWave;
    const vitals = prod.hostVitals;
    return `
      <div class="ac-lane-card">
        <div class="ac-lane-header">
          <div>
            <h2 class="ac-lane-title">
              <span class="status-dot status-${prod.summary.catalogCheckOk ? "operational" : "degraded"}"></span>
              <span>${esc(tr("生产工作台", "Production Workbench"))} · ${esc(prod.collectorHost)}</span>
            </h2>
            <p class="ac-lane-sub">${esc(tr("唯一写者辖区：workbench.yaml · productions/ · publish/ · 跨机只读交接清单", "Single-writer scope: workbench.yaml · productions/ · publish/ · read-only handoff manifest"))}</p>
          </div>
          <span class="badge badge-neutral">${fmtLocalTime(prod.collectedAt)}</span>
        </div>

        <div class="ac-runner-box">
          <div class="ac-runner-top">
            <span class="ac-runner-title">${esc(wave?.wave || prod.summary.latestWaveLabel || tr("当前产线封存基线", "Current Sealed Baseline"))}</span>
            <span class="badge badge-ok">${esc(wave?.stage || (planningSeries > 0 ? tr(`${planningSeries} 季新选题在研中`, `${planningSeries} series in active R&D`) : tr("已交付系列全量封存", "All delivered series sealed")))}</span>
          </div>
          <div class="ac-kpi-sub">
            ${tr(
              `正式已封存 <strong>${f.totalSeries} 季 / ${f.sealedEpisodes} 集</strong>`,
              `Official sealed: <strong>${f.totalSeries} series / ${f.sealedEpisodes} eps</strong>`,
            )}${planningSeries > 0 ? tr(` · 新波次规划 <strong>${planningSeries} 季 / ${planningEps} 集</strong>`, ` · Next wave: <strong>${planningSeries} series / ${planningEps} eps</strong>`) : ""}
            ${typeof prod.summary.latestWaveQaAvg === "number" ? tr(` · 最新多模态质检均分 <strong>${prod.summary.latestWaveQaAvg.toFixed(1)} / 50</strong>`, ` · Latest multimodal QA avg <strong>${prod.summary.latestWaveQaAvg.toFixed(1)} / 50</strong>`) : ""}
          </div>
          ${wave?.note ? `<div class="ac-kpi-sub">${esc(wave.note)}</div>` : ""}
        </div>

        <div class="ac-gates-grid">
          <div class="ac-gate-pill ${prod.summary.catalogCheckOk ? "gate-ok" : "gate-bad"}">
            <span class="ac-gate-label">${esc(tr("发布目录门禁", "Publish Catalog Gate"))}</span>
            <span class="ac-gate-val">${esc(prod.summary.catalogCheckOk ? tr("已封存成片 0 缺漏", "0 missing master files") : tr("存在缺件待核", "Missing artifacts"))}</span>
          </div>
          <div class="ac-gate-pill ${prod.summary.qualityDebtCount === 0 ? "gate-ok" : "gate-warn"}">
            <span class="ac-gate-label">${esc(tr("交付完整性债", "Quality Debt"))}</span>
            <span class="ac-gate-val">${esc(prod.summary.qualityDebtCount === 0 ? tr("0 项清零", "0 items") : tr(`${prod.summary.qualityDebtCount} 项待补`, `${prod.summary.qualityDebtCount} open`))}</span>
          </div>
          <div class="ac-gate-pill ${(vitals?.diskFreeGib ?? 100) >= 25 ? "gate-ok" : "gate-warn"}">
            <span class="ac-gate-label">${esc(tr("工作台磁盘余量", "Workbench Free Disk"))}</span>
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
              <h2 class="ac-lane-title"><span class="status-dot status-unknown"></span>${esc(tr("远端发布运维机（Publish Ops）", "Remote Publish Ops Host"))}</h2>
              <p class="ac-lane-sub">${esc(tr("等待远端发布节点推送台账与探针心跳", "Awaiting ledger & runner heartbeat from remote publish host"))}</p>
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

    return `
      <div class="ac-lane-card">
        <div class="ac-lane-header">
          <div>
            <h2 class="ac-lane-title">
              <span class="status-dot status-${runnerDot}"></span>
              <span>${esc(tr("远端发布运维机", "Remote Publish Ops"))} · ${esc(pub.collectorHost)}</span>
            </h2>
            <p class="ac-lane-sub">${esc(tr("唯一写者辖区：content_ledger.json · 发布队列 · 创作者后台双介质回读", "Single-writer scope: content_ledger.json · publish queue · creator console dual-readback"))}</p>
          </div>
          <span class="badge ${r.state === "stalled" ? "badge-bad" : r.state === "running" ? "badge-ok" : r.state === "paused" ? "badge-warn" : "badge-neutral"}">${esc(runnerBadgeLabel)}</span>
        </div>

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
              : `<div class="ac-kpi-sub">${tr(
                  `远端待首发队列 <strong>${pub.queues.pendingFirstPublishCount}</strong> 集${pub.queues.pendingFirstPublishWave ? `（${esc(pub.queues.pendingFirstPublishWave)}）` : ""}${pub.queues.pendingUpdatesCount > 0 ? ` · 勘误待更 <strong>${pub.queues.pendingUpdatesCount}</strong> 集` : " · 存量正式集数全部对齐"}`,
                  `Premiere queue: <strong>${pub.queues.pendingFirstPublishCount}</strong> eps${pub.queues.pendingFirstPublishWave ? ` (${esc(pub.queues.pendingFirstPublishWave)})` : ""}${pub.queues.pendingUpdatesCount > 0 ? ` · Revisions queued: <strong>${pub.queues.pendingUpdatesCount}</strong>` : " · All existing live episodes aligned"}`,
                )}</div>`
          }
        </div>

        <div class="ac-gates-grid" aria-label="${esc(tr("远端发布前置门禁红绿灯", "Remote Publish Preflight Gates"))}">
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
            <span class="ac-gate-label">${esc(tr("6 · 运维机磁盘", "6 · Publish Host Disk"))}</span>
            <span class="ac-gate-val">${esc(tr(`${g.diskFreeGib.toFixed(0)} GiB 可用 (${g.diskUsedPct.toFixed(0)}%)`, `${g.diskFreeGib.toFixed(0)} GiB free (${g.diskUsedPct.toFixed(0)}%)`))}</span>
          </div>
        </div>

        ${
          pendingTotalQueue > 0
            ? `
            <div>
              <button type="button" id="ac-toggle-queues-btn" class="btn btn-sm">
                ${esc(state.showPendingQueues ? tr("收起远端待发交接清单", "Hide Remote Handoff Queue") : tr(`展开远端待执行清单（共 ${pendingTotalQueue} 集）`, `Show Remote Handoff Queue (${pendingTotalQueue} eps)`))}
              </button>
            </div>
          `
            : ""
        }
      </div>
    `;
  })();

  const pendingQueueTableHtml = (() => {
    if (!state.showPendingQueues || !pub) return "";
    const combined = [
      ...pub.queues.pendingFirstPublishItems,
      ...pub.queues.pendingUpdatesItems,
    ];
    if (combined.length === 0) return "";
    const rowsHtml = combined
      .slice(0, 48)
      .map(
        (item) => `
        <tr>
          <td><span class="badge ${item.kind === "first_publish" ? "badge-ok" : "badge-warn"}">${esc(item.kind === "first_publish" ? tr("新季首发", "Premiere") : tr("勘误更新", "Revision"))}</span></td>
          <td><strong>${esc(item.seriesDisplayName)}</strong></td>
          <td>${esc(item.episodeDir)}</td>
          <td>${esc(item.title)}</td>
          <td class="mono">${esc(item.wave || item.bucket || "--")}</td>
          <td class="mono">${esc(item.noteId ? item.noteId.slice(0, 12) : item.syncedOnDisk === false ? tr("缺文件!", "Missing!") : tr("就绪", "Ready"))}</td>
        </tr>
      `,
      )
      .join("");
    return `
      <section class="section-card" style="margin-bottom:16px">
        <div class="section-head">
          <h2>${esc(tr("远端交接队列明细（单写者串行消费）", "Remote Handoff Queue Details (Single-Writer Serial)"))}</h2>
          <span class="badge badge-neutral">${esc(tr(`共 ${combined.length} 条待办`, `${combined.length} queued`))}</span>
        </div>
        <div class="ac-table-wrap">
          <table class="ac-table">
            <thead>
              <tr>
                <th>${esc(tr("类型", "Type"))}</th>
                <th>${esc(tr("系列", "Series"))}</th>
                <th>${esc(tr("单集目录", "Episode Dir"))}</th>
                <th>${esc(tr("单集标题", "Episode Title"))}</th>
                <th>${esc(tr("波次", "Wave"))}</th>
                <th>${esc(tr("目标 Note / 落盘", "Target Note / Disk"))}</th>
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
    f.liveTotalEpisodes > 0 ? ((f.liveAlignedEpisodes / f.liveTotalEpisodes) * 100).toFixed(1) : "100.0";

  const historyStripHtml = (() => {
    if (!ac.history || ac.history.length === 0) return "";
    const recent = ac.history.slice(-14);
    const items = recent
      .map(
        (d) => `
        <div class="ac-guard-cell" style="padding:8px 10px">
          <div class="k mono">${esc(d.dayUtc.slice(5))}</div>
          <div class="v tabular" style="font-size:13.5px">${d.liveTotalEpisodes} <span style="font-weight:400;font-size:11px;color:var(--text-muted)">${esc(tr("线上", "live"))}</span></div>
          <div class="k tabular">${esc(tr(`本机封存 ${d.sealedEpisodes} 集`, `Sealed ${d.sealedEpisodes} eps`))}</div>
        </div>
      `,
      )
      .join("");
    return `
      <div style="margin-top:12px">
        <div class="ac-kpi-sub" style="margin-bottom:6px">${esc(tr("近期每日正式系列产出与上线水位轨迹（UTC 日期快照）", "Recent Daily Sealed & Live Episode Trajectory (UTC Snapshots)"))}</div>
        <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:8px">${items}</div>
      </div>
    `;
  })();

  const guardrailsHtml = `
    <section class="section-card" style="margin-bottom:16px" aria-label="${esc(tr("三方账本一致性与质量门禁护栏", "Tri-Party Ledger Parity & Quality Guardrails"))}">
      <div class="section-head">
        <div>
          <h2>${esc(tr("三方账本对账与质量硬防线", "Tri-Party Ledger Reconciliation & Quality Guardrails"))}</h2>
          <p class="region-subtitle" style="margin:2px 0 0">${esc(tr("本机 publish/ 母版 ↔ 远端交付目录 ↔ 线上 content_ledger.json 正式系列 SHA-256 核账", "Local publish/ masters ↔ Remote staged packages ↔ Live content_ledger.json SHA-256 verification"))}</p>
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
          <div class="k">${esc(tr("重复剧集 (DUP_EPS)", "Duplicate Episodes (DUP_EPS)"))}</div>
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

  const allSeries = ac.reconciledSeries;
  const deliveredSeriesList = allSeries.filter(
    (s) => s.sealedCount > 0 || s.liveVerifiedCount > 0 || s.liveOutdatedCount > 0,
  );
  const backlogSeriesCount = allSeries.filter(
    (s) => s.stagedPendingCount > 0 || s.liveOutdatedCount > 0 || s.localOnlyCount > 0,
  ).length;
  const topPopularIds = new Set(
    [...deliveredSeriesList]
      .filter((s) => s.views > 0 || s.collects > 0)
      .sort((a, b) => b.collects * 6 + b.views - (a.collects * 6 + a.views))
      .slice(0, 20)
      .map((s) => s.seriesId),
  );

  const q = state.search.trim().toLowerCase();
  const filteredSeries = allSeries.filter((s) => {
    const isDelivered = s.sealedCount > 0 || s.liveVerifiedCount > 0 || s.liveOutdatedCount > 0;
    if (state.filter === "delivered") {
      if (!isDelivered) return false;
    } else if (state.filter === "backlog") {
      const hasDiff = s.stagedPendingCount > 0 || s.liveOutdatedCount > 0 || s.localOnlyCount > 0;
      if (!hasDiff) return false;
    } else if (state.filter === "popular") {
      if (!topPopularIds.has(s.seriesId)) return false;
    }
    if (!q) return true;
    if (s.displayName.toLowerCase().includes(q) || s.seriesId.toLowerCase().includes(q)) return true;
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
    for (const s of allSeries) {
      for (const ep of s.episodes) {
        if (`${s.seriesId}::${ep.episodeId}` === state.selectedEpisodeKey) {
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
        ? tr(`在研 ${s.plannedCount} 集`, `Planning ${s.plannedCount} eps`)
        : s.graduated
          ? tr(`${s.liveVerifiedCount}/${s.plannedCount} 已上线`, `${s.liveVerifiedCount}/${s.plannedCount} Live`)
          : tr(`已上 ${s.liveVerifiedCount}/${s.plannedCount}`, `Live ${s.liveVerifiedCount}/${s.plannedCount}`);
      const cellsHtml = s.episodes
        .map((ep) => {
          const epKey = `${s.seriesId}::${ep.episodeId}`;
          const isSel = state.selectedEpisodeKey === epKey;
          const label = String(ep.number).padStart(2, "0");
          const tip = `${s.displayName} · ${label} ${ep.title} | ${stageLabel(ep.stage)}${ep.noteId ? ` | Note ${ep.noteId}` : ""}`;
          return `<button type="button" class="ac-ep-cell ac-stage-${esc(ep.stage)} ${isSel ? "is-selected" : ""}" data-ep-key="${esc(epKey)}" title="${esc(tip)}">${esc(label)}</button>`;
        })
        .join("");

      return `
        <div class="ac-series-card ${hasBacklog ? "has-backlog" : ""}">
          <div class="ac-series-top">
            <div class="ac-series-name">${esc(s.displayName)}</div>
            <span class="ac-style-tag ${s.graduated ? "is-papercut" : ""}">${esc(statusPillText)}</span>
          </div>
          <div class="ac-ep-cells">${cellsHtml}</div>
          <div class="ac-series-foot">
            <span class="tabular">${esc(isPlanningOnly ? tr("新波次剧本/素材规划中", "Wave script & assets in planning") : tr(`SHA 核验 ${s.liveVerifiedCount}/${s.plannedCount} 集${s.stagedPendingCount > 0 ? ` · 待发 ${s.stagedPendingCount}` : ""}${s.liveOutdatedCount > 0 ? ` · 待更 ${s.liveOutdatedCount}` : ""}`, `SHA ${s.liveVerifiedCount}/${s.plannedCount} eps${s.stagedPendingCount > 0 ? ` · Queued ${s.stagedPendingCount}` : ""}${s.liveOutdatedCount > 0 ? ` · Rev ${s.liveOutdatedCount}` : ""}`))}</span>
            <span class="tabular">${esc(s.views > 0 ? `▶ ${fmtCompactNum(s.views)} · ★ ${fmtCompactNum(s.collects)}` : isPlanningOnly ? tr("待制作", "Pending") : tr("新季累积中", "Accumulating"))}</span>
          </div>
        </div>
      `;
    })
    .join("");

  const inspectorHtml = selectedInfo
    ? `
      <div class="ac-ep-inspector" role="region" aria-label="${esc(tr("选中单集对账详情", "Selected Episode Reconciliation Details"))}">
        <div>
          <strong>${esc(selectedInfo.series.displayName)} · ${esc(tr(`第 ${String(selectedInfo.ep.number).padStart(2, "0")} 集：`, `Ep ${String(selectedInfo.ep.number).padStart(2, "0")}: `))}${esc(selectedInfo.ep.title)}</strong>
          <div class="ac-kpi-sub" style="margin-top:3px">
            ${esc(tr("状态：", "Stage: "))}<strong>${esc(stageLabel(selectedInfo.ep.stage))}</strong>
            ${selectedInfo.ep.localVideoSha12 ? ` · ${esc(tr("本机母版 SHA：", "Local Master SHA: "))}<code>${esc(selectedInfo.ep.localVideoSha12)}</code>` : ""}
            ${selectedInfo.ep.liveVideoSha12 ? ` · ${esc(tr("线上台账 SHA：", "Live Ledger SHA: "))}<code>${esc(selectedInfo.ep.liveVideoSha12)}</code>` : ""}
            ${selectedInfo.ep.noteId ? ` · Note ID: <code>${esc(selectedInfo.ep.noteId)}</code>` : ""}
            ${selectedInfo.ep.qaScore50 !== null ? ` · ${esc(tr("质检分：", "QA Score: "))}<strong>${selectedInfo.ep.qaScore50}/50</strong>` : ""}
          </div>
        </div>
        <button type="button" id="ac-clear-ep-btn" class="btn btn-sm">${esc(tr("关闭详情", "Close"))}</button>
      </div>
    `
    : "";

  const matrixSectionHtml = `
    <section class="section-card" style="margin-bottom:16px" aria-label="${esc(tr("全系列全景对账矩阵", "Full-Series Reconciliation Matrix"))}">
      <div class="section-head">
        <div>
          <h2>${esc(
            tr(
              `全系列全景对账矩阵（已交付 ${deliveredSeriesList.length} 季 / ${f.sealedEpisodes} 集${planningSeries > 0 ? ` · 在研 ${planningSeries} 季` : ""}）`,
              `Full-Series Reconciliation Matrix (Delivered ${deliveredSeriesList.length} Series / ${f.sealedEpisodes} Eps${planningSeries > 0 ? ` · Planning ${planningSeries} Series` : ""})`,
            ),
          )}</h2>
          <p class="region-subtitle" style="margin:2px 0 0">${esc(tr("点击任意单集色块可展开核查本机与线上三方 SHA-256 指纹及 Note ID", "Click any episode cell to inspect local vs. live SHA-256 digests and Note ID"))}</p>
        </div>
      </div>

      <div class="ac-matrix-toolbar">
        <div class="ac-filter-pills" role="tablist" aria-label="${esc(tr("系列筛选", "Series Filters"))}">
          <button type="button" class="btn btn-sm ${state.filter === "delivered" ? "btn-toggle-active" : ""}" data-ac-filter="delivered">${esc(tr(`已交付正式系列 (${deliveredSeriesList.length})`, `Delivered Series (${deliveredSeriesList.length})`))}</button>
          ${
            planningSeries > 0
              ? `<button type="button" class="btn btn-sm ${state.filter === "all" ? "btn-toggle-active" : ""}" data-ac-filter="all">${esc(tr(`全部含在研 (${allSeries.length})`, `All incl. Planning (${allSeries.length})`))}</button>`
              : ""
          }
          <button type="button" class="btn btn-sm ${state.filter === "backlog" ? "btn-toggle-active" : ""}" data-ac-filter="backlog">${esc(tr(`有待发/待同步 (${backlogSeriesCount})`, `Has Backlog (${backlogSeriesCount})`))}</button>
          <button type="button" class="btn btn-sm ${state.filter === "popular" ? "btn-toggle-active" : ""}" data-ac-filter="popular">${esc(tr(`高收藏热门季 (${topPopularIds.size})`, `Top Saved (${topPopularIds.size})`))}</button>
        </div>
        <input type="search" id="ac-series-search" class="ac-search-input" placeholder="${esc(tr("搜索系列或单集标题…", "Search series or episode title…"))}" value="${esc(state.search)}" aria-label="${esc(tr("搜索系列或单集", "Search series or episodes"))}" />
      </div>

      <div class="ac-legend-row">
        <span><i class="ac-legend-dot ac-stage-live_verified"></i>${esc(tr(`线上已核验对齐 (${f.liveAlignedEpisodes})`, `Live Verified (${f.liveAlignedEpisodes})`))}</span>
        <span><i class="ac-legend-dot ac-stage-staged_pending_publish"></i>${esc(tr(`远端落盘待首发 (${f.stagedPendingPublishEpisodes})`, `Remote Staged (${f.stagedPendingPublishEpisodes})`))}</span>
        <span><i class="ac-legend-dot ac-stage-local_sealed_only"></i>${esc(tr(`本机封存待同步 (${f.localOnlyEpisodes})`, `Local Unsynced (${f.localOnlyEpisodes})`))}</span>
        ${f.liveOutdatedEpisodes > 0 ? `<span><i class="ac-legend-dot ac-stage-live_outdated"></i>${esc(tr(`勘误修订待更新 (${f.liveOutdatedEpisodes})`, `Revision Queued (${f.liveOutdatedEpisodes})`))}</span>` : ""}
        ${planningEps > 0 ? `<span><i class="ac-legend-dot ac-stage-planned"></i>${esc(tr(`在研规划中 (${planningEps})`, `In Planning (${planningEps})`))}</span>` : ""}
      </div>

      ${inspectorHtml}

      <div class="ac-series-grid" style="margin-top:12px">
        ${seriesCardsHtml || `<div class="ac-kpi-sub">${esc(tr("无匹配当前筛选条件的系列", "No series match the active filter"))}</div>`}
      </div>
    </section>
  `;

  const compassHtml = (() => {
    const topEps = metrics?.topEpisodes ?? [];
    const topSeries = ac.upgradeCandidates ?? [];

    return `
      <section class="section-card" aria-label="${esc(tr("真实流量反馈与热门选题洞察", "Audience Traffic & Evergreen Topic Compass"))}">
        <div class="section-head">
          <div>
            <h2>${esc(tr("真实流量反馈与热门选题罗盘", "Audience Traffic & Evergreen Topic Compass"))}</h2>
            <p class="region-subtitle" style="margin:2px 0 0">${esc(
              tr(
                `基于创作者后台快照（${metrics?.refreshedAt ? fmtLocalTime(metrics.refreshedAt) : "待同步"}）洞察高需求选题，供后续延展或精品重做参考`,
                `Derived from creator console snapshot (${metrics?.refreshedAt ? fmtLocalTime(metrics.refreshedAt) : "awaiting sync"}) to surface high-save evergreen topics`,
              ),
            )}</p>
          </div>
          ${
            metrics
              ? `<span class="badge badge-ok">${esc(tr(`系列匹配 ${metrics.ledgerMatchedNotes} 篇 · 全号累计 ${metrics.accountNotesTotal} 篇`, `Matched ${metrics.ledgerMatchedNotes} notes · Account total ${metrics.accountNotesTotal}`))}</span>`
              : `<span class="badge badge-neutral">${esc(tr("暂无流量快照", "No traffic snapshot"))}</span>`
          }
        </div>

        ${
          metrics
            ? `
          <div class="ac-guardrail-grid" style="grid-template-columns:repeat(5,minmax(0,1fr));margin-bottom:14px">
            <div class="ac-guard-cell"><div class="k">${esc(tr("累计总播放", "Total Views"))}</div><div class="v tabular">${fmtCompactNum(metrics.totalViews)}</div></div>
            <div class="ac-guard-cell"><div class="k">${esc(tr("累计总收藏", "Total Saves"))}</div><div class="v tabular">${fmtCompactNum(metrics.totalCollects)}</div></div>
            <div class="ac-guard-cell"><div class="k">${esc(tr("累计总点赞", "Total Likes"))}</div><div class="v tabular">${fmtCompactNum(metrics.totalLikes)}</div></div>
            <div class="ac-guard-cell"><div class="k">${esc(tr("单篇带动涨粉", "Attributed Followers"))}</div><div class="v tabular">+${fmtCompactNum(metrics.totalRiseFans)}</div></div>
            <div class="ac-guard-cell"><div class="k">${esc(tr("平均播藏转化率", "Avg Save-to-View Rate"))}</div><div class="v tabular">${saveRatePct}</div></div>
          </div>
        `
            : ""
        }

        <div class="ac-compass-split">
          <div>
            <h3 style="font-size:13.5px;margin:0 0 8px">${esc(tr("高转化代表单集 Top 10", "Top 10 High-Conversion Episodes"))}</h3>
            <div class="ac-table-wrap">
              <table class="ac-table">
                <thead>
                  <tr>
                    <th>${esc(tr("系列 / 单集", "Series / Episode"))}</th>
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
                      : `<tr><td colspan="5" class="ac-kpi-sub">${esc(tr("等待远端流量快照上报", "Awaiting remote traffic snapshot"))}</td></tr>`
                  }
                </tbody>
              </table>
            </div>
          </div>

          <div>
            <h3 style="font-size:13.5px;margin:0 0 8px">${esc(tr("高收藏热门系列 Top 10", "Top 10 Most-Saved Series"))}</h3>
            <div class="ac-table-wrap">
              <table class="ac-table">
                <thead>
                  <tr>
                    <th>${esc(tr("热门系列", "Series"))}</th>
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
                            <td><strong>${esc(c.displayName)}</strong> <span class="ac-kpi-sub">(${esc(tr(`${c.episodeCount}集`, `${c.episodeCount} eps`))})</span></td>
                            <td class="num">${fmtCompactNum(c.views)}</td>
                            <td class="num">${fmtCompactNum(c.collects)}</td>
                            <td><span class="ac-kpi-sub">${esc(localizeDynamicText(c.recommendation))}</span></td>
                          </tr>
                        `,
                          )
                          .join("")
                      : `<tr><td colspan="4" class="ac-kpi-sub">${esc(tr("等待系列流量数据同步", "Awaiting series traffic sync"))}</td></tr>`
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
    funnelHtml,
    `<section class="ac-lanes-grid" aria-label="${esc(tr("双机实时运行态势", "Dual-Host Live Operational Lanes"))}">${prodLaneHtml}${pubLaneHtml}</section>`,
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
