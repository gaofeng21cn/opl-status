import type {
  AutoCastEpisodeStage,
  AutoCastReconciledEpisode,
  AutoCastReconciledSeries,
  AutoCastView,
} from "../../src/types.ts";
import { badgeClassForState, esc, fmtLocalTime } from "../shared/format.ts";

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
  if (n >= 10_000) {
    return `${(n / 10_000).toFixed(n >= 100_000 ? 1 : 2)}万`;
  }
  return n.toLocaleString("zh-CN");
}

function stageLabel(stage: AutoCastEpisodeStage): string {
  switch (stage) {
    case "live_verified":
      return "线上已核验（与本机母版 SHA-256 一致）";
    case "live_outdated":
      return "待勘误更新（本机已有修订母版）";
    case "staged_pending_publish":
      return "远端已落盘（待授权首发入账）";
    case "local_sealed_only":
      return "仅本机封存（待跨机同步至发布机）";
    default:
      return "在研规划 / 制作中";
  }
}

function pipelineStateLabel(state: AutoCastView["overallState"]): string {
  if (state === "operational") return "流水线正常";
  if (state === "degraded") return "存在待办/保护门禁";
  if (state === "outage") return "阻塞或红线告警";
  return "等待首次上报";
}

function syncBadgeHtml(label: string, mins: number | null, isActive = false): string {
  if (mins === null) {
    return `<span class="badge badge-neutral">${esc(label)}：待首次上报</span>`;
  }
  if (mins < 15) {
    return `<span class="badge badge-ok">${esc(label)}：${mins < 1 ? "刚刚" : `${mins.toFixed(1)}m 前`}</span>`;
  }
  if (mins < 120) {
    return `<span class="badge ${isActive ? "badge-warn" : "badge-neutral"}">${esc(label)}：${Math.round(mins)}m 前${isActive ? "" : "（空闲）"}</span>`;
  }
  const hrs = (mins / 60).toFixed(1);
  return `<span class="badge ${isActive ? "badge-bad" : "badge-neutral"}">${esc(label)}：${hrs}h 前${isActive ? "（失联）" : "（休眠静默）"}</span>`;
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
          <h1>科普视频产线与发布总控</h1>
          <span class="badge badge-neutral">私有空间 · ${esc(ac.ownerEmail)} · AES-256-GCM</span>
          <span class="badge ${badgeClassForState(ac.overallState)}">${esc(pipelineStateLabel(ac.overallState))}</span>
        </div>
        <p class="region-subtitle">${esc(ac.headline)} — ${esc(ac.subheadline)}</p>
      </div>
      <div class="home-page-actions">
        ${syncBadgeHtml("生产机", ac.prodSyncMinutes, false)}
        ${syncBadgeHtml("发布机", ac.pubSyncMinutes, Boolean(runnerActive))}
        <button type="button" id="test-autocast-alert-btn" class="btn btn-sm">测试产线告警</button>
      </div>
    </section>
  `;

  const noticeHtml = state.notice
    ? `<div class="notice-bar home-notice-bar" role="status">${esc(state.notice)}</div>`
    : "";

  if (!prod && !pub) {
    root.innerHTML = `
      ${headerHtml}
      ${noticeHtml}
      <section class="section-card">
        <h2>等待产线采集器首次推送</h2>
        <p class="home-empty-hint">租户加密接收总线已就绪（<code>/api/ingest/autocast/production</code> 与 <code>/api/ingest/autocast/publish</code>），在私有拓扑页签发包含 <code>autocast</code> 权限域的 <code>opls_</code> 令牌并推送快照后将自动点亮五大监控板块。</p>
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
    <section class="ac-funnel-grid" aria-label="全局产线漏斗与交付水位">
      <div class="ac-kpi-card">
        <div class="ac-kpi-head">
          <span>1 · 已封存正式系列</span>
          <span class="badge ${prod?.summary.catalogCheckOk !== false ? "badge-ok" : "badge-warn"}">${prod?.summary.catalogCheckOk !== false ? "交付包 0 缺漏" : "交付待核"}</span>
        </div>
        <div class="ac-kpi-val tabular">${f.sealedEpisodes}<small>集 / ${f.totalSeries} 季</small></div>
        <div class="ac-kpi-sub">整季完结上线 <strong>${f.graduatedSeriesCount}/${f.totalSeries}</strong> 季${planningSeries > 0 ? ` · 在研规划 ${planningSeries} 季 (${planningEps} 集)` : ""}</div>
        <div class="ac-progress-track" title="已交付系列完结率 ${Math.round((f.sealedEpisodes / totalBase) * 100)}%">
          <div class="ac-progress-seg ac-seg-verified" style="width:${Math.min(100, (f.sealedEpisodes / totalBase) * 100).toFixed(1)}%"></div>
        </div>
      </div>

      <div class="ac-kpi-card">
        <div class="ac-kpi-head">
          <span>2 · 线上已发布对齐</span>
          <span class="badge ${f.liveTotalEpisodes >= f.sealedEpisodes && f.sealedEpisodes > 0 ? "badge-ok" : "badge-neutral"}">${esc(pub?.account.name || "创作者账号")}</span>
        </div>
        <div class="ac-kpi-val tabular">${f.liveTotalEpisodes}<small>集 / ${f.totalSeries} 季</small></div>
        <div class="ac-kpi-sub">与本机母版 SHA-256 一致 <strong>${f.liveAlignedEpisodes}</strong> 集 · 全号总笔记 ${pub?.account.inventoryTotal ?? "--"} 条</div>
        <div class="ac-progress-track">
          <div class="ac-progress-seg ac-seg-verified" style="width:${pctVerified.toFixed(1)}%"></div>
          <div class="ac-progress-seg ac-seg-outdated" style="width:${pctOutdated.toFixed(1)}%"></div>
          <div class="ac-progress-seg ac-seg-staged" style="width:${pctStaged.toFixed(1)}%"></div>
          <div class="ac-progress-seg ac-seg-local" style="width:${pctLocal.toFixed(1)}%"></div>
        </div>
      </div>

      <div class="ac-kpi-card">
        <div class="ac-kpi-head">
          <span>3 · 待发差额与在研管线</span>
          <span class="badge ${backlogTotal === 0 ? "badge-ok" : "badge-warn"}">${backlogTotal === 0 ? "双端 100% 对齐" : `${backlogTotal} 集待推进`}</span>
        </div>
        <div class="ac-kpi-val tabular">${pendingNewTotal}<small>待首发</small>${f.liveOutdatedEpisodes > 0 ? ` + ${f.liveOutdatedEpisodes}<small>待勘误</small>` : ` · ${planningEps}<small>集在研</small>`}</div>
        <div class="ac-kpi-sub">远端落盘待发 ${f.stagedPendingPublishEpisodes} 集 · 本机待同步 ${f.localOnlyEpisodes} 集${planningSeries > 0 ? ` · 新波次规划 ${planningSeries} 季` : ""}</div>
        <div class="ac-progress-track">
          <div class="ac-progress-seg ac-seg-verified" style="width:${backlogTotal === 0 ? "100" : "0"}%"></div>
          <div class="ac-progress-seg ac-seg-staged" style="width:${backlogTotal > 0 ? ((f.stagedPendingPublishEpisodes / backlogTotal) * 100).toFixed(1) : "0"}%"></div>
          <div class="ac-progress-seg ac-seg-local" style="width:${backlogTotal > 0 ? ((f.localOnlyEpisodes / backlogTotal) * 100).toFixed(1) : "0"}%"></div>
          <div class="ac-progress-seg ac-seg-outdated" style="width:${backlogTotal > 0 ? ((f.liveOutdatedEpisodes / backlogTotal) * 100).toFixed(1) : "0"}%"></div>
        </div>
      </div>

      <div class="ac-kpi-card">
        <div class="ac-kpi-head">
          <span>4 · 全域长尾播放与收藏</span>
          <span class="badge badge-ok">播藏率 ${saveRatePct}</span>
        </div>
        <div class="ac-kpi-val tabular">${fmtCompactNum(metrics?.totalViews)}<small>播放</small></div>
        <div class="ac-kpi-sub">累计收藏 <strong>${fmtCompactNum(metrics?.totalCollects)}</strong> · 点赞 <strong>${fmtCompactNum(metrics?.totalLikes)}</strong></div>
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
              <h2 class="ac-lane-title"><span class="status-dot status-unknown"></span>生产工作台（Production）</h2>
              <p class="ac-lane-sub">等待生产节点采集器推送母版与交付包快照</p>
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
              <span>生产工作台 · ${esc(prod.collectorHost)}</span>
            </h2>
            <p class="ac-lane-sub">唯一写者辖区：workbench.yaml · productions/ · publish/ · 跨机只读交接清单</p>
          </div>
          <span class="badge badge-neutral">${fmtLocalTime(prod.collectedAt)}</span>
        </div>

        <div class="ac-runner-box">
          <div class="ac-runner-top">
            <span class="ac-runner-title">${esc(wave?.wave || prod.summary.latestWaveLabel || "当前产线封存基线")}</span>
            <span class="badge badge-ok">${esc(wave?.stage || (planningSeries > 0 ? `${planningSeries} 季新选题在研中` : "已交付系列全量封存"))}</span>
          </div>
          <div class="ac-kpi-sub">
            正式已封存 <strong>${f.totalSeries} 季 / ${f.sealedEpisodes} 集</strong>${planningSeries > 0 ? ` · 新波次规划 <strong>${planningSeries} 季 / ${planningEps} 集</strong>` : ""}
            ${typeof prod.summary.latestWaveQaAvg === "number" ? ` · 最新多模态质检均分 <strong>${prod.summary.latestWaveQaAvg.toFixed(1)} / 50</strong>` : ""}
          </div>
          ${wave?.note ? `<div class="ac-kpi-sub">${esc(wave.note)}</div>` : ""}
        </div>

        <div class="ac-gates-grid">
          <div class="ac-gate-pill ${prod.summary.catalogCheckOk ? "gate-ok" : "gate-bad"}">
            <span class="ac-gate-label">发布目录门禁</span>
            <span class="ac-gate-val">${prod.summary.catalogCheckOk ? "已封存成片 0 缺漏" : "存在缺件待核"}</span>
          </div>
          <div class="ac-gate-pill ${prod.summary.qualityDebtCount === 0 ? "gate-ok" : "gate-warn"}">
            <span class="ac-gate-label">交付完整性债</span>
            <span class="ac-gate-val">${prod.summary.qualityDebtCount === 0 ? "0 项清零" : `${prod.summary.qualityDebtCount} 项待补`}</span>
          </div>
          <div class="ac-gate-pill ${(vitals?.diskFreeGib ?? 100) >= 25 ? "gate-ok" : "gate-warn"}">
            <span class="ac-gate-label">工作台磁盘余量</span>
            <span class="ac-gate-val">${vitals ? `${vitals.diskFreeGib.toFixed(0)} GiB 可用 (${vitals.diskUsedPct.toFixed(0)}%)` : "--"}</span>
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
              <h2 class="ac-lane-title"><span class="status-dot status-unknown"></span>远端发布运维机（Publish Ops）</h2>
              <p class="ac-lane-sub">等待远端发布节点推送台账与探针心跳</p>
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
        ? "RUNNING · 实时发布中"
        : r.state === "stalled"
          ? "STALLED · 疑似卡死"
          : r.state === "paused"
            ? r.pid
              ? "QUOTA WAIT · 配额待续"
              : "PAUSED · 队列暂停"
            : "IDLE · 空闲待命";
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
              <span>远端发布运维机 · ${esc(pub.collectorHost)}</span>
            </h2>
            <p class="ac-lane-sub">唯一写者辖区：content_ledger.json · 发布队列 · 创作者后台双介质回读</p>
          </div>
          <span class="badge ${r.state === "stalled" ? "badge-bad" : r.state === "running" ? "badge-ok" : r.state === "paused" ? "badge-warn" : "badge-neutral"}">${esc(runnerBadgeLabel)}</span>
        </div>

        <div class="ac-runner-box ${runnerBoxCls}">
          <div class="ac-runner-top">
            <span class="ac-runner-title">${esc(r.batchLabel || r.activeScript || "无活跃发布进程")}</span>
            <span class="mono" style="font-size:12px;color:var(--text-muted)">
              ${r.pid ? `PID ${r.pid}` : "进程空闲"}
              ${typeof r.completedInBatch === "number" && typeof r.totalInBatch === "number" ? ` · 已入账 ${r.completedInBatch}/${r.totalInBatch} (${batchPct}%)` : ""}
            </span>
          </div>
          ${
            batchPct !== null
              ? `<div class="ac-progress-track"><div class="ac-progress-seg ac-seg-staged" style="width:${batchPct}%"></div></div>`
              : ""
          }
          ${r.currentItem ? `<div class="ac-kpi-sub">${r.state === "paused" ? "待续焦点" : "当前处理"}：<strong>${esc(r.currentItem)}</strong></div>` : ""}
          ${
            r.logTail && r.logTail.length > 0
              ? `<div class="ac-log-tail">${esc(r.logTail.join("\n"))}</div>`
              : `<div class="ac-kpi-sub">远端待首发队列 <strong>${pub.queues.pendingFirstPublishCount}</strong> 集${pub.queues.pendingFirstPublishWave ? `（${esc(pub.queues.pendingFirstPublishWave)}）` : ""}${pub.queues.pendingUpdatesCount > 0 ? ` · 勘误待更 <strong>${pub.queues.pendingUpdatesCount}</strong> 集` : " · 存量正式集数全部对齐"}</div>`
          }
        </div>

        <div class="ac-gates-grid" aria-label="远端发布前置门禁红绿灯">
          <div class="ac-gate-pill ${g.screenLocked && !g.opencliDaemonActive ? "gate-warn" : "gate-ok"}">
            <span class="ac-gate-label">1 · 屏幕锁状态</span>
            <span class="ac-gate-val">${g.screenLocked ? (g.opencliDaemonActive ? "已锁屏 (免解锁就绪)" : "已锁屏 (Locked)") : "已解锁 (Unlocked)"}</span>
          </div>
          <div class="ac-gate-pill ${g.caffeinateActive ? "gate-ok" : r.state === "running" || r.state === "paused" ? "gate-warn" : ""}">
            <span class="ac-gate-label">2 · 防休眠保活</span>
            <span class="ac-gate-val">${g.caffeinateActive ? "caffeinate 激活" : "未激活（随系统休眠）"}</span>
          </div>
          <div class="ac-gate-pill ${g.opencliDaemonActive ? "gate-ok" : r.state === "running" ? "gate-bad" : ""}">
            <span class="ac-gate-label">3 · 浏览器 CDP 桥</span>
            <span class="ac-gate-val">${g.opencliDaemonActive ? "守护进程在线" : "待唤醒"}</span>
          </div>
          <div class="ac-gate-pill ${g.batchLockHeld && !lockOwnedByActiveRunner ? "gate-bad" : "gate-ok"}">
            <span class="ac-gate-label">4 · 单写者并发锁</span>
            <span class="ac-gate-val">${g.batchLockHeld ? (r.state === "running" ? "当前批次持有" : lockOwnedByActiveRunner ? "守护进程持有 (待续)" : "残留锁占用!") : "无锁空闲"}</span>
          </div>
          <div class="ac-gate-pill ${g.queuePaused ? "gate-warn" : "gate-ok"}">
            <span class="ac-gate-label">5 · 队列暂停闸门</span>
            <span class="ac-gate-val">${g.queuePaused ? `保护待续${g.pauseReason ? ` (${esc(g.pauseReason)})` : ""}` : "正常放行"}</span>
          </div>
          <div class="ac-gate-pill ${g.diskFreeGib >= 20 ? "gate-ok" : "gate-warn"}">
            <span class="ac-gate-label">6 · 运维机磁盘</span>
            <span class="ac-gate-val">${g.diskFreeGib.toFixed(0)} GiB 可用 (${g.diskUsedPct.toFixed(0)}%)</span>
          </div>
        </div>

        ${
          pendingTotalQueue > 0
            ? `
            <div>
              <button type="button" id="ac-toggle-queues-btn" class="btn btn-sm">
                ${state.showPendingQueues ? "收起远端待发交接清单" : `展开远端待执行清单（共 ${pendingTotalQueue} 集）`}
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
          <td><span class="badge ${item.kind === "first_publish" ? "badge-ok" : "badge-warn"}">${item.kind === "first_publish" ? "新季首发" : "勘误更新"}</span></td>
          <td><strong>${esc(item.seriesDisplayName)}</strong></td>
          <td>${esc(item.episodeDir)}</td>
          <td>${esc(item.title)}</td>
          <td class="mono">${esc(item.wave || item.bucket || "--")}</td>
          <td class="mono">${esc(item.noteId ? item.noteId.slice(0, 12) : item.syncedOnDisk === false ? "缺文件!" : "就绪")}</td>
        </tr>
      `,
      )
      .join("");
    return `
      <section class="section-card" style="margin-bottom:16px">
        <div class="section-head">
          <h2>远端交接队列明细（单写者串行消费）</h2>
          <span class="badge badge-neutral">共 ${combined.length} 条待办</span>
        </div>
        <div class="ac-table-wrap">
          <table class="ac-table">
            <thead>
              <tr>
                <th>类型</th>
                <th>系列</th>
                <th>单集目录</th>
                <th>单集标题</th>
                <th>波次</th>
                <th>目标 Note / 落盘</th>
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
          <div class="v tabular" style="font-size:13.5px">${d.liveTotalEpisodes} <span style="font-weight:400;font-size:11px;color:var(--text-muted)">线上</span></div>
          <div class="k tabular">本机封存 ${d.sealedEpisodes} 集</div>
        </div>
      `,
      )
      .join("");
    return `
      <div style="margin-top:12px">
        <div class="ac-kpi-sub" style="margin-bottom:6px">近期每日正式系列产出与上线水位轨迹（UTC 日期快照）</div>
        <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:8px">${items}</div>
      </div>
    `;
  })();

  const guardrailsHtml = `
    <section class="section-card" style="margin-bottom:16px" aria-label="三方账本一致性与质量门禁护栏">
      <div class="section-head">
        <div>
          <h2>三方账本对账与质量硬防线</h2>
          <p class="region-subtitle" style="margin:2px 0 0">本机 publish/ 母版 ↔ 远端交付目录 ↔ 线上 content_ledger.json 正式系列 SHA-256 核账</p>
        </div>
        <span class="badge ${dupNotes === 0 && dupEps === 0 ? "badge-ok" : "badge-bad"}">
          ${dupNotes === 0 && dupEps === 0 ? "Single-Writer 零冲突" : "检测到台账冲突!"}
        </span>
      </div>
      <div class="ac-guardrail-grid">
        <div class="ac-guard-cell">
          <div class="k">重复笔记 (DUP_NOTES)</div>
          <div class="v tabular" style="color:${dupNotes === 0 ? "var(--ok)" : "var(--bad)"}">${dupNotes}</div>
        </div>
        <div class="ac-guard-cell">
          <div class="k">重复剧集 (DUP_EPS)</div>
          <div class="v tabular" style="color:${dupEps === 0 ? "var(--ok)" : "var(--bad)"}">${dupEps}</div>
        </div>
        <div class="ac-guard-cell">
          <div class="k">线上母版 SHA 对齐率</div>
          <div class="v tabular">${alignRate}%</div>
        </div>
        <div class="ac-guard-cell">
          <div class="k">未决/待复核任务</div>
          <div class="v tabular" style="color:${unresolved === 0 ? "var(--text-primary)" : "var(--warn)"}">${unresolved}</div>
        </div>
        <div class="ac-guard-cell">
          <div class="k">最新波次质检均分</div>
          <div class="v tabular">${typeof prod?.summary.latestWaveQaAvg === "number" ? `${prod.summary.latestWaveQaAvg.toFixed(1)} / 50` : "--"}</div>
        </div>
        <div class="ac-guard-cell">
          <div class="k">智能卡死告警状态</div>
          <div class="v" style="font-size:13.5px">${ac.deadman.status === "alerting" ? "告警激活中" : "休眠免打扰就绪"}</div>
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
        ? `在研 ${s.plannedCount} 集`
        : s.graduated
          ? `${s.liveVerifiedCount}/${s.plannedCount} 已上线`
          : `已上 ${s.liveVerifiedCount}/${s.plannedCount}`;
      const cellsHtml = s.episodes
        .map((ep) => {
          const epKey = `${s.seriesId}::${ep.episodeId}`;
          const isSel = state.selectedEpisodeKey === epKey;
          const label = String(ep.number).padStart(2, "0");
          const tip = `${s.displayName} · ${label} ${ep.title}｜${stageLabel(ep.stage)}${ep.noteId ? `｜Note ${ep.noteId}` : ""}`;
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
            <span class="tabular">${isPlanningOnly ? "新波次剧本/素材规划中" : `SHA 核验 ${s.liveVerifiedCount}/${s.plannedCount} 集${s.stagedPendingCount > 0 ? ` · 待发 ${s.stagedPendingCount}` : ""}${s.liveOutdatedCount > 0 ? ` · 待更 ${s.liveOutdatedCount}` : ""}`}</span>
            <span class="tabular">${s.views > 0 ? `▶ ${fmtCompactNum(s.views)} · ★ ${fmtCompactNum(s.collects)}` : isPlanningOnly ? "待制作" : "新季累积中"}</span>
          </div>
        </div>
      `;
    })
    .join("");

  const inspectorHtml = selectedInfo
    ? `
      <div class="ac-ep-inspector" role="region" aria-label="选中单集对账详情">
        <div>
          <strong>${esc(selectedInfo.series.displayName)} · 第 ${String(selectedInfo.ep.number).padStart(2, "0")} 集：${esc(selectedInfo.ep.title)}</strong>
          <div class="ac-kpi-sub" style="margin-top:3px">
            状态：<strong>${esc(stageLabel(selectedInfo.ep.stage))}</strong>
            ${selectedInfo.ep.localVideoSha12 ? ` · 本机母版 SHA：<code>${esc(selectedInfo.ep.localVideoSha12)}</code>` : ""}
            ${selectedInfo.ep.liveVideoSha12 ? ` · 线上台账 SHA：<code>${esc(selectedInfo.ep.liveVideoSha12)}</code>` : ""}
            ${selectedInfo.ep.noteId ? ` · Note ID：<code>${esc(selectedInfo.ep.noteId)}</code>` : ""}
            ${selectedInfo.ep.qaScore50 !== null ? ` · 质检分：<strong>${selectedInfo.ep.qaScore50}/50</strong>` : ""}
          </div>
        </div>
        <button type="button" id="ac-clear-ep-btn" class="btn btn-sm">关闭详情</button>
      </div>
    `
    : "";

  const matrixSectionHtml = `
    <section class="section-card" style="margin-bottom:16px" aria-label="全系列全景对账矩阵">
      <div class="section-head">
        <div>
          <h2>全系列全景对账矩阵（已交付 ${deliveredSeriesList.length} 季 / ${f.sealedEpisodes} 集${planningSeries > 0 ? ` · 在研 ${planningSeries} 季` : ""}）</h2>
          <p class="region-subtitle" style="margin:2px 0 0">点击任意单集色块可展开核查本机与线上三方 SHA-256 指纹及 Note ID</p>
        </div>
      </div>

      <div class="ac-matrix-toolbar">
        <div class="ac-filter-pills" role="tablist" aria-label="系列筛选">
          <button type="button" class="btn btn-sm ${state.filter === "delivered" ? "btn-toggle-active" : ""}" data-ac-filter="delivered">已交付正式系列 (${deliveredSeriesList.length})</button>
          ${
            planningSeries > 0
              ? `<button type="button" class="btn btn-sm ${state.filter === "all" ? "btn-toggle-active" : ""}" data-ac-filter="all">全部含在研 (${allSeries.length})</button>`
              : ""
          }
          <button type="button" class="btn btn-sm ${state.filter === "backlog" ? "btn-toggle-active" : ""}" data-ac-filter="backlog">有待发/待同步 (${backlogSeriesCount})</button>
          <button type="button" class="btn btn-sm ${state.filter === "popular" ? "btn-toggle-active" : ""}" data-ac-filter="popular">高收藏热门季 (${topPopularIds.size})</button>
        </div>
        <input type="search" id="ac-series-search" class="ac-search-input" placeholder="搜索系列或单集标题…" value="${esc(state.search)}" aria-label="搜索系列或单集" />
      </div>

      <div class="ac-legend-row">
        <span><i class="ac-legend-dot ac-stage-live_verified"></i>线上已核验对齐 (${f.liveAlignedEpisodes})</span>
        <span><i class="ac-legend-dot ac-stage-staged_pending_publish"></i>远端落盘待首发 (${f.stagedPendingPublishEpisodes})</span>
        <span><i class="ac-legend-dot ac-stage-local_sealed_only"></i>本机封存待同步 (${f.localOnlyEpisodes})</span>
        ${f.liveOutdatedEpisodes > 0 ? `<span><i class="ac-legend-dot ac-stage-live_outdated"></i>勘误修订待更新 (${f.liveOutdatedEpisodes})</span>` : ""}
        ${planningEps > 0 ? `<span><i class="ac-legend-dot ac-stage-planned"></i>在研规划中 (${planningEps})</span>` : ""}
      </div>

      ${inspectorHtml}

      <div class="ac-series-grid" style="margin-top:12px">
        ${seriesCardsHtml || `<div class="ac-kpi-sub">无匹配当前筛选条件的系列</div>`}
      </div>
    </section>
  `;

  const compassHtml = (() => {
    const topEps = metrics?.topEpisodes ?? [];
    const topSeries = ac.upgradeCandidates ?? [];

    return `
      <section class="section-card" aria-label="真实流量反馈与热门选题洞察">
        <div class="section-head">
          <div>
            <h2>真实流量反馈与热门选题罗盘</h2>
            <p class="region-subtitle" style="margin:2px 0 0">基于创作者后台快照（${esc(metrics?.refreshedAt ? fmtLocalTime(metrics.refreshedAt) : "待同步")}）洞察高需求选题，供后续延展或精品重做参考</p>
          </div>
          ${
            metrics
              ? `<span class="badge badge-ok">系列匹配 ${metrics.ledgerMatchedNotes} 篇 · 全号累计 ${metrics.accountNotesTotal} 篇</span>`
              : `<span class="badge badge-neutral">暂无流量快照</span>`
          }
        </div>

        ${
          metrics
            ? `
          <div class="ac-guardrail-grid" style="grid-template-columns:repeat(5,minmax(0,1fr));margin-bottom:14px">
            <div class="ac-guard-cell"><div class="k">累计总播放</div><div class="v tabular">${fmtCompactNum(metrics.totalViews)}</div></div>
            <div class="ac-guard-cell"><div class="k">累计总收藏</div><div class="v tabular">${fmtCompactNum(metrics.totalCollects)}</div></div>
            <div class="ac-guard-cell"><div class="k">累计总点赞</div><div class="v tabular">${fmtCompactNum(metrics.totalLikes)}</div></div>
            <div class="ac-guard-cell"><div class="k">单篇带动涨粉</div><div class="v tabular">+${fmtCompactNum(metrics.totalRiseFans)}</div></div>
            <div class="ac-guard-cell"><div class="k">平均播藏转化率</div><div class="v tabular">${saveRatePct}</div></div>
          </div>
        `
            : ""
        }

        <div class="ac-compass-split">
          <div>
            <h3 style="font-size:13.5px;margin:0 0 8px">高转化代表单集 Top 10</h3>
            <div class="ac-table-wrap">
              <table class="ac-table">
                <thead>
                  <tr>
                    <th>系列 / 单集</th>
                    <th class="num">播放</th>
                    <th class="num">收藏</th>
                    <th class="num">涨粉</th>
                    <th class="num">均播秒</th>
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
                      : `<tr><td colspan="5" class="ac-kpi-sub">等待远端流量快照上报</td></tr>`
                  }
                </tbody>
              </table>
            </div>
          </div>

          <div>
            <h3 style="font-size:13.5px;margin:0 0 8px">高收藏热门系列 Top 10</h3>
            <div class="ac-table-wrap">
              <table class="ac-table">
                <thead>
                  <tr>
                    <th>热门系列</th>
                    <th class="num">累计播放</th>
                    <th class="num">累计收藏</th>
                    <th>长尾反馈洞察</th>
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
                            <td><strong>${esc(c.displayName)}</strong> <span class="ac-kpi-sub">(${c.episodeCount}集)</span></td>
                            <td class="num">${fmtCompactNum(c.views)}</td>
                            <td class="num">${fmtCompactNum(c.collects)}</td>
                            <td><span class="ac-kpi-sub">${esc(c.recommendation)}</span></td>
                          </tr>
                        `,
                          )
                          .join("")
                      : `<tr><td colspan="4" class="ac-kpi-sub">等待系列流量数据同步</td></tr>`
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
    `<section class="ac-lanes-grid" aria-label="双机实时运行态势">${prodLaneHtml}${pubLaneHtml}</section>`,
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
