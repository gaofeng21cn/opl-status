import type {
  AutoCastLiveFloorCategory,
  AutoCastLiveFloorEpisode,
  AutoCastLiveFloorNode,
  AutoCastLiveFloorStage,
  AutoCastLiveFloorWorkerPool,
  AutoCastStoredLiveFloorSnapshot,
  AutoCastView,
} from "../../src/types.ts";
import { esc, fmtLocalTime } from "../shared/format.ts";
import { getUiLocale, tr } from "../shared/i18n.ts";
import type { AutoCastPageState, AutoCastRenderCallbacks } from "./autocast.ts";

const CJK_RE = /[\u4e00-\u9fff]/;

function enSafe(
  zhOrRaw: string | null | undefined,
  enText: string | null | undefined,
  fallbackEn: string,
): string {
  if (getUiLocale() === "en") {
    if (enText && enText.trim().length > 0 && !CJK_RE.test(enText)) {
      return enText.trim();
    }
    const raw = (zhOrRaw || "").trim();
    if (raw && !CJK_RE.test(raw)) {
      return raw;
    }
    return fallbackEn;
  }
  return (zhOrRaw && zhOrRaw.trim().length > 0 ? zhOrRaw.trim() : (enText || "").trim()) || fallbackEn;
}

function fmtAgeSec(sec: number | null | undefined): string {
  if (typeof sec !== "number" || !Number.isFinite(sec) || sec < 0) return "--";
  if (sec < 3) return tr("刚刚", "just now");
  if (sec < 60) return `${Math.round(sec)}s`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m${Math.round(sec % 60)}s`;
  return `${(sec / 3600).toFixed(1)}h`;
}

function fmtUptime(sec: number | null | undefined): string {
  if (typeof sec !== "number" || !Number.isFinite(sec) || sec <= 0) return "--";
  if (sec < 60) return `${Math.round(sec)}s`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m`;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return `${h}h${m > 0 ? `${m}m` : ""}`;
}

function categoryMeta(cat: AutoCastLiveFloorCategory): { label: string; cls: string } {
  switch (cat) {
    case "remake":
      return { label: tr("v2.2 重制", "v2.2 Remake"), cls: "is-cat-remake" };
    case "new_prod":
      return { label: tr("新季投产", "New Prod"), cls: "is-cat-new" };
    case "in_place_update":
      return { label: tr("原位更新", "In-Place Edit"), cls: "is-cat-inplace" };
    default:
      return { label: tr("队列首发", "Premiere FIFO"), cls: "is-cat-pub" };
  }
}

function poolStateBadge(state: string): { label: string; cls: string } {
  switch (state) {
    case "running":
      return { label: tr("运行中", "RUNNING"), cls: "badge-ok" };
    case "completed":
      return { label: tr("已收官", "COMPLETED"), cls: "badge-neutral" };
    case "standby":
      return { label: tr("在线值守", "STANDBY"), cls: "badge-ok" };
    case "waiting_vault":
      return { label: tr("等待金库", "WAIT VAULT"), cls: "badge-warn" };
    case "backoff":
      return { label: tr("退避自愈", "BACKOFF"), cls: "badge-warn" };
    default:
      return { label: tr("离线", "OFFLINE"), cls: "badge-bad" };
  }
}

function synthesizeFallbackLiveFloor(ac: AutoCastView): AutoCastStoredLiveFloorSnapshot {
  const f = ac.funnel;
  const pub = ac.publish;
  const prod = ac.production;
  const runnerBusy = pub?.runner.state === "running";
  const nowIso = prod?.collectedAt || pub?.collectedAt || new Date().toISOString();
  return {
    schema: "opl.autocast_live_floor.v1",
    collectorHost: prod?.collectorHost || "OPL-WS-FLEET",
    collectedAt: nowIso,
    receivedAt: prod?.receivedAt || pub?.receivedAt || nowIso,
    activeWorkCount: runnerBusy ? 1 : 0,
    guardian: {
      online: Boolean(prod || pub),
      vaultMounted: prod?.summary.catalogCheckOk !== false,
      uptimeSeconds: 0,
      managedPoolsTotal: 6,
      poolsRunning: 0,
      poolsCompleted: 0,
      totalAutoHeals: 0,
    },
    workloads: {
      remake: {
        total: Math.max(f.liveOutdatedEpisodes, 0),
        completed: 0,
        inFlight: 0,
        remaining: Math.max(f.liveOutdatedEpisodes, 0),
        etaLabel: tr("等待车间守护脉冲上报", "Awaiting workshop guardian pulse"),
        etaLabelEn: "Awaiting workshop guardian pulse",
        reason: tr("升级 v2.2 立体剪纸剧场并消除静态画面与版式越界", "Upgrade to v2.2 papercut theatre with zero layout overflow"),
        reasonEn: "Upgrade to v2.2 papercut theatre with zero layout overflow",
      },
      newProd: {
        total: Math.max(f.planningEpisodesCount ?? 0, 0),
        completed: 0,
        inFlight: 0,
        remaining: Math.max(f.planningEpisodesCount ?? 0, 0),
        etaLabel: tr("按主题域批次推进", " advancing by thematic wave"),
        etaLabelEn: "Advancing by thematic wave",
        note: tr("多账号长线人类学与医学科普新专题", "Long-horizon anthropology & medical series"),
        noteEn: "Long-horizon anthropology & medical series",
      },
      inPlaceUpdate: {
        total: Math.max(f.liveOutdatedEpisodes, 0),
        completed: 0,
        readyOnVault: Math.max(f.liveOutdatedEpisodes, 0),
        inFlight: runnerBusy ? 1 : 0,
        remaining: Math.max(f.liveOutdatedEpisodes, 0),
        etaLabel: tr("独立发布台优先原位替换", "Publish station prioritizes in-place swaps"),
        etaLabelEn: "Publish station prioritizes in-place swaps",
        note: tr("保留原笔记互动数据并替换高清母版", "Preserves live note engagement while replacing media"),
        noteEn: "Preserves live note engagement while replacing media",
      },
      newPublish: {
        totalQueued: f.stagedPendingPublishEpisodes + f.localOnlyEpisodes,
        dailyQuotaPerAccount: 50,
        activeAccounts: Math.max(ac.matrix?.accounts.length ?? 1, 1),
        nextWindowLabel: tr("每日 00:06 自动开闸 · 单号上限 50 条/天", "00:06 daily window · 50 items/day/account cap"),
        nextWindowLabelEn: "00:06 daily window · 50 items/day/account cap",
      },
    },
    stages: [
      { id: "S1", index: 1, name: tr("剧本与分镜编排", "Script & Storyboard"), nameEn: "Script & Storyboard", activeCount: 0, completedToday: 0, capacitySlots: 6, detail: tr("五幕剧场分镜编排", "5-act storyboard"), detailEn: "5-act storyboard" },
      { id: "S2", index: 2, name: tr("双卡语音合成", "Dual-CUDA TTS"), nameEn: "Dual-CUDA TTS", activeCount: 0, completedToday: 0, capacitySlots: 3, detail: tr("双 GPU 动态租约合成", "Dual-GPU Lease v3 TTS"), detailEn: "Dual-GPU Lease v3 TTS" },
      { id: "S3", index: 3, name: tr("混音与词级字幕", "LUFS Mix & SRT"), nameEn: "LUFS Mix & SRT", activeCount: 0, completedToday: 0, capacitySlots: 6, detail: tr("-15 LUFS 母带与双语字幕", "-15 LUFS & bilingual SRT"), detailEn: "-15 LUFS & bilingual SRT" },
      { id: "S4", index: 4, name: tr("24fps 分布式渲染", "24fps Render Farm"), nameEn: "24fps Render Farm", activeCount: 0, completedToday: 0, capacitySlots: 13, detail: tr("三机 13 槽并行渲染", "3-node 13-slot render farm"), detailEn: "3-node 13-slot render farm" },
      { id: "S5", index: 5, name: tr("50 分运动质检", "50pt Motion QA"), nameEn: "50pt Motion QA", activeCount: 0, completedToday: 0, capacitySlots: 4, detail: tr("反 PPT 运动量与零越界门禁", "Anti-PPT motion & layout gate"), detailEn: "Anti-PPT motion & layout gate" },
      { id: "S6", index: 6, name: tr("NAS 金库封存", "NAS Vault Seal"), nameEn: "NAS Vault Seal", activeCount: 0, completedToday: f.sealedEpisodes, capacitySlots: 4, detail: tr("SHA-256 写后读回校验", "SHA-256 readback seal"), detailEn: "SHA-256 readback seal" },
      { id: "S7", index: 7, name: tr("免抢焦点分发", "Focus-Free Dispatch"), nameEn: "Focus-Free Dispatch", activeCount: runnerBusy ? 1 : 0, completedToday: f.liveTotalEpisodes, capacitySlots: 3, detail: tr("独立发布机三账号隔离", "Dedicated 3-account publish host"), detailEn: "Dedicated 3-account publish host" },
    ],
    nodes: [],
    workerPools: [],
    activeEpisodes: [],
  };
}

export function buildAutoCastLiveFloorHtml(
  ac: AutoCastView,
  state: AutoCastPageState,
): string {
  const lf = ac.liveFloor ?? synthesizeFallbackLiveFloor(ac);
  const hasRealtimePayload = Boolean(ac.liveFloor);
  const transport = state.liveTransport ?? (hasRealtimePayload ? "cloud_pulse" : "snapshot");
  const syncSec = ac.liveFloorSyncSeconds ?? null;

  const transportBadge =
    transport === "local_sse"
      ? `<span class="ac-lf-transport-pill is-sse"><i class="ac-lf-pulse-dot"></i>${esc(tr("LOCAL SSE · 1s 本机直连流", "LOCAL SSE · 1s Loopback Stream"))}</span>`
      : transport === "cloud_pulse"
        ? `<span class="ac-lf-transport-pill is-cloud"><i class="ac-lf-pulse-dot"></i>${esc(tr("CLOUD PULSE · 15s 云端增量流", "CLOUD PULSE · 15s Cloud Delta"))}</span>`
        : `<span class="ac-lf-transport-pill is-snap">${esc(tr("VAULT SNAPSHOT · 待脉冲接入", "VAULT SNAPSHOT · Awaiting Pulse"))}</span>`;

  const g = lf.guardian;
  const healSummary = enSafe(g.lastHealSummary, g.lastHealSummaryEn, "All pools healthy");
  const guardianStripHtml = `
    <section class="ac-lf-telemetry-strip" aria-label="${esc(tr("双速遥测链路与持久心跳守护状态", "Dual-Speed Telemetry & Persistent Guardian Status"))}">
      <div class="ac-lf-strip-left">
        ${transportBadge}
        <span class="ac-arch-chip ${g.online ? "is-healthy" : "is-warn"} tabular">
          ${esc(
            g.online
              ? tr(
                  `持久守护在线 (${fmtUptime(g.uptimeSeconds)}) · 活跃工作池 ${g.poolsRunning}/${g.managedPoolsTotal}`,
                  `Guardian Online (${fmtUptime(g.uptimeSeconds)}) · Pools ${g.poolsRunning}/${g.managedPoolsTotal}`,
                )
              : tr("守护待唤醒", "Guardian Standby"),
          )}
        </span>
        <span class="ac-arch-chip ${g.vaultMounted ? "is-healthy" : "is-warn"} tabular">
          ${esc(g.vaultMounted ? tr("NAS 母版金库已挂载", "NAS Master Vault Mounted") : tr("NAS 金库未挂载!", "NAS Vault Unmounted!"))}
        </span>
        <span class="ac-arch-chip tabular" title="${esc(healSummary)}">
          ${esc(tr(`自动自愈拉起 ${g.totalAutoHeals} 次`, `Auto-Heals: ${g.totalAutoHeals}`))}
        </span>
      </div>
      <div class="ac-lf-strip-right tabular">
        <span class="ac-lf-clock">${esc(tr("采集时刻：", "Collected: "))}${fmtLocalTime(lf.collectedAt)}</span>
        ${
          syncSec !== null && transport !== "local_sse"
            ? `<span class="badge ${syncSec <= 45 ? "badge-ok" : "badge-neutral"}">${esc(tr(`云端同步 ${fmtAgeSec(syncSec)}`, `Synced ${fmtAgeSec(syncSec)}`))}</span>`
            : ""
        }
      </div>
    </section>
  `;

  // 1. 4-Category Master Workload & ETA Cards
  const wl = lf.workloads;
  const activeCat = state.liveCategoryFilter || null;
  const remakePct = wl.remake.total > 0 ? Math.min(100, (wl.remake.completed / wl.remake.total) * 100) : 0;
  const newProdPct = wl.newProd.total > 0 ? Math.min(100, (wl.newProd.completed / wl.newProd.total) * 100) : 0;
  const inplacePct =
    wl.inPlaceUpdate.total > 0 ? Math.min(100, (wl.inPlaceUpdate.completed / wl.inPlaceUpdate.total) * 100) : 0;
  const inplaceReadyPct =
    wl.inPlaceUpdate.total > 0
      ? Math.min(100 - inplacePct, (wl.inPlaceUpdate.readyOnVault / wl.inPlaceUpdate.total) * 100)
      : 0;

  const workloadsHtml = `
    <section class="ac-lf-workloads-grid" aria-label="${esc(tr("四大产线任务池总览与预计完成时间", "Four Master Workload Pools & ETAs"))}">
      <article role="button" tabindex="0" class="ac-lf-work-card is-remake ${activeCat === "remake" ? "is-selected" : ""}" data-lf-cat="remake" aria-pressed="${activeCat === "remake" ? "true" : "false"}">
        <div class="ac-kpi-head">
          <span>${esc(tr("1 · 正在重制（v2.2 剧场升级）", "1 · Remaking (v2.2 Theatre Upgrade)"))}</span>
          <span class="badge ${wl.remake.inFlight > 0 ? "badge-ok" : "badge-neutral"}">${esc(tr(`${wl.remake.inFlight} 集并行中`, `${wl.remake.inFlight} in-flight`))}</span>
        </div>
        <div class="ac-kpi-val tabular">${wl.remake.completed}<small> / ${wl.remake.total} ${esc(tr("集已封存", "sealed"))}</small></div>
        <div class="ac-lf-eta-row">
          <span class="ac-lf-eta-pill">${esc(enSafe(wl.remake.etaLabel, wl.remake.etaLabelEn, "In progress"))}</span>
          <span class="tabular ac-kpi-sub">${esc(tr(`剩余 ${wl.remake.remaining} 集`, `${wl.remake.remaining} remaining`))}</span>
        </div>
        <div class="ac-progress-track">
          <div class="ac-progress-seg ac-seg-verified" style="width:${remakePct.toFixed(1)}%"></div>
        </div>
        <div class="ac-lf-reason">${esc(enSafe(wl.remake.reason, wl.remake.reasonEn, "v2.2 theatre motion & layout upgrade"))}</div>
      </article>

      <article role="button" tabindex="0" class="ac-lf-work-card is-newprod ${activeCat === "new_prod" ? "is-selected" : ""}" data-lf-cat="new_prod" aria-pressed="${activeCat === "new_prod" ? "true" : "false"}">
        <div class="ac-kpi-head">
          <span>${esc(tr("2 · 正在新制（新专题排产）", "2 · New Production (Active Waves)"))}</span>
          <span class="badge ${wl.newProd.inFlight > 0 ? "badge-ok" : "badge-neutral"}">${esc(tr(`${wl.newProd.inFlight} 集制作中`, `${wl.newProd.inFlight} active`))}</span>
        </div>
        <div class="ac-kpi-val tabular">${wl.newProd.completed}<small> / ${wl.newProd.total} ${esc(tr("篇已交付", "delivered"))}</small></div>
        <div class="ac-lf-eta-row">
          <span class="ac-lf-eta-pill">${esc(enSafe(wl.newProd.etaLabel, wl.newProd.etaLabelEn, "Wave pipeline active"))}</span>
          <span class="tabular ac-kpi-sub">${esc(tr(`待产 ${wl.newProd.remaining} 篇`, `${wl.newProd.remaining} staged`))}</span>
        </div>
        <div class="ac-progress-track">
          <div class="ac-progress-seg ac-seg-staged" style="width:${newProdPct.toFixed(1)}%"></div>
        </div>
        <div class="ac-lf-reason">${esc(enSafe(wl.newProd.note, wl.newProd.noteEn, "Multi-season thematic production"))}</div>
      </article>

      <article role="button" tabindex="0" class="ac-lf-work-card is-inplace ${activeCat === "in_place_update" ? "is-selected" : ""}" data-lf-cat="in_place_update" aria-pressed="${activeCat === "in_place_update" ? "true" : "false"}">
        <div class="ac-kpi-head">
          <span>${esc(tr("3 · 线上原位更新（保赞藏换片）", "3 · Live In-Place Updates"))}</span>
          <span class="badge ${wl.inPlaceUpdate.readyOnVault > 0 ? "badge-warn" : "badge-ok"}">${esc(tr(`金库就绪 ${wl.inPlaceUpdate.readyOnVault} 集`, `${wl.inPlaceUpdate.readyOnVault} ready on Vault`))}</span>
        </div>
        <div class="ac-kpi-val tabular">${wl.inPlaceUpdate.completed}<small> / ${wl.inPlaceUpdate.total} ${esc(tr("篇已替换", "swapped"))}</small></div>
        <div class="ac-lf-eta-row">
          <span class="ac-lf-eta-pill">${esc(enSafe(wl.inPlaceUpdate.etaLabel, wl.inPlaceUpdate.etaLabelEn, "Quota-guarded edits"))}</span>
        </div>
        <div class="ac-progress-track">
          <div class="ac-progress-seg ac-seg-verified" style="width:${inplacePct.toFixed(1)}%"></div>
          <div class="ac-progress-seg ac-seg-outdated" style="width:${inplaceReadyPct.toFixed(1)}%"></div>
        </div>
        <div class="ac-lf-reason">${esc(enSafe(wl.inPlaceUpdate.note, wl.inPlaceUpdate.noteEn, "In-place media replacement without losing engagement"))}</div>
      </article>

      <article role="button" tabindex="0" class="ac-lf-work-card is-newpub ${activeCat === "new_publish" ? "is-selected" : ""}" data-lf-cat="new_publish" aria-pressed="${activeCat === "new_publish" ? "true" : "false"}">
        <div class="ac-kpi-head">
          <span>${esc(tr("4 · 待新发布（FIFO 首发总队列）", "4 · Premiere FIFO Dispatch Queue"))}</span>
          <span class="badge badge-ok">${esc(tr(`${wl.newPublish.activeAccounts} 账号独立配额`, `${wl.newPublish.activeAccounts} Accts Active`))}</span>
        </div>
        <div class="ac-kpi-val tabular">${wl.newPublish.totalQueued}<small> ${esc(tr("篇待首发", "items queued"))}</small></div>
        <div class="ac-lf-eta-row">
          <span class="ac-lf-eta-pill">${esc(tr(`单号日上限 ${wl.newPublish.dailyQuotaPerAccount} 条`, `${wl.newPublish.dailyQuotaPerAccount}/day/account cap`))}</span>
          <span class="tabular ac-kpi-sub">${esc(tr(`约 ${Math.max(1, Math.ceil(wl.newPublish.totalQueued / Math.max(50, wl.newPublish.dailyQuotaPerAccount)))} 天排期`, `~${Math.max(1, Math.ceil(wl.newPublish.totalQueued / Math.max(50, wl.newPublish.dailyQuotaPerAccount)))}d runway`))}</span>
        </div>
        <div class="ac-progress-track">
          <div class="ac-progress-seg ac-seg-local" style="width:100%"></div>
        </div>
        <div class="ac-lf-reason">${esc(enSafe(wl.newPublish.nextWindowLabel, wl.newPublish.nextWindowLabelEn, "00:06 daily premiere window"))}</div>
      </article>
    </section>
  `;

  // 2. 7-Stage Pipeline Conveyor Belt
  const activeStage = state.liveStageFilter || null;
  const conveyorNodesHtml = lf.stages
    .map((st: AutoCastLiveFloorStage) => {
      const isSel = activeStage === st.id;
      const isBusy = st.activeCount > 0;
      const cap = Math.max(st.capacitySlots, st.activeCount, 1);
      const fillPct = Math.min(100, Math.round((st.activeCount / cap) * 100));
      const stName = enSafe(st.name, st.nameEn, st.id);
      const stDetail = enSafe(st.detail, st.detailEn, st.id);
      return `
        <button type="button" class="ac-lf-stage-card ${isBusy ? "is-busy" : ""} ${st.bottleneck ? "is-bottleneck" : ""} ${isSel ? "is-selected" : ""}" data-lf-stage="${esc(st.id)}" aria-pressed="${isSel ? "true" : "false"}" title="${esc(stDetail)}">
          <div class="ac-lf-stage-top">
            <span class="ac-lf-stage-code mono">${esc(st.id)}</span>
            <span class="ac-lf-stage-wip tabular ${isBusy ? "is-live" : ""}">
              ${isBusy ? `<i class="ac-lf-pulse-dot"></i>` : ""}${st.activeCount}<small>/${cap}</small>
            </span>
          </div>
          <div class="ac-lf-stage-name">${esc(stName)}</div>
          <div class="ac-lf-stage-bar">
            <div class="ac-lf-stage-bar-fill" style="width:${fillPct}%"></div>
          </div>
          <div class="ac-lf-stage-foot">
            <span class="tabular">${esc(tr(`累计 ${st.completedToday}`, `Done ${st.completedToday}`))}</span>
            ${st.bottleneck ? `<span class="ac-lf-bneck-tag">${esc(tr("满载", "FULL"))}</span>` : ""}
          </div>
        </button>
      `;
    })
    .join("");

  const conveyorSectionHtml = `
    <section class="section-card ac-lf-section" aria-label="${esc(tr("7 道工业工序实时传送带", "7-Stage Production Pipeline Conveyor"))}">
      <div class="section-head">
        <div>
          <h2>${esc(tr("7 道工序实时流水线（Conveyor WIP）", "7-Stage Live Pipeline Conveyor (Stage WIP)"))}</h2>
          <p class="region-subtitle" style="margin:2px 0 0">${esc(tr("展示从五幕剧本、双卡语音合成、24fps 分布式渲染、50 分运动门禁到免抢焦点发布台的实时在制品水位；点击任意工序可筛选下方剧集", "Live work-in-progress across storyboard, dual-CUDA TTS, 24fps render farm, 50pt motion QA, vault seal, and focus-free publish; click any stage to filter"))}</p>
        </div>
        <span class="badge ${lf.activeWorkCount > 0 ? "badge-ok" : "badge-neutral"} tabular">
          ${esc(tr(`在途并发任务 ${lf.activeWorkCount} 路`, `${lf.activeWorkCount} Active Streams`))}
        </span>
      </div>
      <div class="ac-lf-conveyor-grid">${conveyorNodesHtml}</div>
    </section>
  `;

  // 3. 4-Node Hardware Workshop & Publish Station Bays
  const activeNode = state.liveNodeFilter || null;
  const nodesSectionHtml =
    lf.nodes.length > 0
      ? `
      <section class="section-card ac-lf-section" aria-label="${esc(tr("四机分布式车间与工位槽位矩阵", "4-Node Distributed Workshop & Publish Bays"))}">
        <div class="section-head">
          <div>
            <h2>${esc(tr("分布式车间算力与发布工位（4 节点实时槽位）", "Distributed Compute Workshops & Publish Bays (4-Node Live Slots)"))}</h2>
            <p class="region-subtitle" style="margin:2px 0 0">${esc(tr("主控编排、双 RTX GPU 语音/渲染站与独立多账号发布专机解耦运行，彻底消除本机前台焦点抢占；点击节点卡可过滤对应任务", "Decoupled master orchestrator, dual RTX CUDA voice/render workstations, and dedicated focus-free publish Mac; click any bay to filter"))}</p>
          </div>
        </div>
        <div class="ac-lf-nodes-grid">
          ${lf.nodes
            .map((n: AutoCastLiveFloorNode) => {
              const isSel = activeNode === n.nodeId;
              const nTitle = enSafe(n.title, n.titleEn, n.nodeId);
              const nRole = enSafe(n.role, n.roleEn, n.chipLabel);
              const nTask = enSafe(n.activeTaskSummary, n.activeTaskSummaryEn, n.online ? "Online" : "Standby");
              const vramText =
                typeof n.vramUsedMib === "number" && typeof n.vramTotalMib === "number" && n.vramTotalMib > 0
                  ? `${(n.vramUsedMib / 1024).toFixed(1)}/${(n.vramTotalMib / 1024).toFixed(0)}G VRAM`
                  : null;
              const gpuPct = typeof n.gpuUtilPct === "number" ? `${n.gpuUtilPct.toFixed(0)}% GPU` : null;
              const thermText = [
                typeof n.tempC === "number" ? `${n.tempC}°C` : null,
                typeof n.powerW === "number" ? `${n.powerW.toFixed(0)}W` : null,
              ]
                .filter(Boolean)
                .join(" · ");
              const cpuRamText = [
                typeof n.cpuLoad1 === "number" ? `Load ${n.cpuLoad1.toFixed(1)}` : null,
                typeof n.memUsedGib === "number" && typeof n.memTotalGib === "number"
                  ? `RAM ${n.memUsedGib.toFixed(0)}/${n.memTotalGib.toFixed(0)}G`
                  : null,
              ]
                .filter(Boolean)
                .join(" · ");

              const slotsHtml = (n.slotLabels || [])
                .map((sl, idx) => {
                  const slotBusy = idx < n.busySlots;
                  return `<span class="ac-lf-slot-pill ${slotBusy ? "is-busy" : "is-idle"} mono">${esc(sl)}</span>`;
                })
                .join("");

              return `
                <article role="button" tabindex="0" class="ac-lf-node-card ${n.online ? "is-online" : "is-offline"} ${isSel ? "is-selected" : ""}" data-lf-node="${esc(n.nodeId)}" aria-pressed="${isSel ? "true" : "false"}">
                  <div class="ac-lf-node-head">
                    <div class="ac-lf-node-title-row">
                      <span class="status-dot status-${n.online ? "operational" : "degraded"}"></span>
                      <strong>${esc(nTitle)}</strong>
                    </div>
                    <span class="ac-mini-tag mono">${esc(n.chipLabel)}</span>
                  </div>
                  <div class="ac-lf-node-role">${esc(nRole)}</div>
                  <div class="ac-lf-slot-grid">${slotsHtml}</div>
                  <div class="ac-lf-node-vitals tabular">
                    <span>${esc(tr(`槽位 ${n.busySlots}/${n.totalSlots}`, `Slots ${n.busySlots}/${n.totalSlots}`))}</span>
                    ${gpuPct ? `<span>${esc(gpuPct)}</span>` : ""}
                    ${vramText ? `<span>${esc(vramText)}</span>` : ""}
                    ${thermText ? `<span>${esc(thermText)}</span>` : ""}
                    ${cpuRamText ? `<span>${esc(cpuRamText)}</span>` : ""}
                  </div>
                  <div class="ac-lf-node-task">${esc(nTask)}</div>
                </article>
              `;
            })
            .join("")}
        </div>
      </section>
    `
      : "";

  // 4. Filter Bar + Worker-Pool Supervisor Table + Episode 7-Dot Swimlanes
  const hasFilter = Boolean(activeCat || activeStage || activeNode);
  const filterStripHtml = hasFilter
    ? `
      <div class="ac-scope-banner" style="margin-bottom:14px" role="region" aria-label="${esc(tr("实时车间当前筛选条件", "Active Factory Floor Filters"))}">
        <div class="ac-scope-tags">
          <strong>${esc(tr("车间筛选：", "Floor Filter:"))}</strong>
          ${activeCat ? `<span class="badge badge-ok">${esc(categoryMeta(activeCat as AutoCastLiveFloorCategory).label)}</span>` : ""}
          ${activeStage ? `<span class="badge badge-ok mono">${esc(activeStage)}</span>` : ""}
          ${activeNode ? `<span class="badge badge-ok mono">${esc(activeNode)}</span>` : ""}
        </div>
        <button type="button" id="ac-lf-clear-filters-btn" class="btn btn-sm">${esc(tr("清除车间筛选", "Clear Floor Filters"))}</button>
      </div>
    `
    : "";

  const filteredPools = lf.workerPools.filter((p: AutoCastLiveFloorWorkerPool) => {
    if (activeCat && p.category !== activeCat) return false;
    if (activeStage && p.currentStageId !== activeStage) return false;
    if (activeNode && p.nodeId !== activeNode) return false;
    return true;
  });

  const filteredEpisodes = lf.activeEpisodes.filter((ep: AutoCastLiveFloorEpisode) => {
    if (activeCat && ep.category !== activeCat) return false;
    if (activeStage && ep.stageId !== activeStage) return false;
    if (activeNode && ep.nodeId !== activeNode) return false;
    return true;
  });

  const selectedEp =
    state.selectedLiveEpisodeKey
      ? lf.activeEpisodes.find((e) => e.key === state.selectedLiveEpisodeKey) ?? null
      : null;

  const epInspectorHtml = selectedEp
    ? (() => {
        const sTitle = enSafe(selectedEp.seriesTitle, selectedEp.seriesTitleEn, selectedEp.key.split(":")[1] || "Series");
        const eTitle = enSafe(selectedEp.episodeTitle, selectedEp.episodeTitleEn, selectedEp.key.split(":")[2] || "Episode");
        const eDetail = enSafe(selectedEp.detail, selectedEp.detailEn, selectedEp.stageId);
        return `
          <div class="ac-ep-inspector" style="margin-bottom:12px" role="region" aria-label="${esc(tr("单集工序遥测检视器", "Episode Stage Telemetry Inspector"))}">
            <div>
              <strong>${esc(sTitle)} · ${esc(eTitle)}</strong>
              <div class="ac-kpi-sub" style="margin-top:4px">
                ${esc(tr("当前工序：", "Stage: "))}<strong class="mono">${esc(selectedEp.stageId)}</strong>
                · ${esc(tr("承接节点：", "Node: "))}<code class="mono">${esc(selectedEp.nodeId)}</code>
                ${typeof selectedEp.qaScore50 === "number" ? ` · ${esc(tr("运动版式质检：", "Motion/Layout QA: "))}<strong>${selectedEp.qaScore50.toFixed(1)}/50</strong>` : ""}
                ${typeof selectedEp.motionL1 === "number" ? ` · dM: <strong>${selectedEp.motionL1.toFixed(3)}</strong>` : ""}
                ${typeof selectedEp.shotCount === "number" ? ` · ${esc(tr("镜头：", "Shots: "))}<strong>${selectedEp.shotCount}</strong>` : ""}
                ${typeof selectedEp.f0Hz === "number" ? ` · F0: <strong>${selectedEp.f0Hz.toFixed(1)} Hz</strong>` : ""}
                ${typeof selectedEp.lufs === "number" ? ` · Loudness: <strong>${selectedEp.lufs.toFixed(1)} LUFS</strong>` : ""}
                ${selectedEp.videoSha12 ? ` · SHA-256: <code>${esc(selectedEp.videoSha12)}</code>` : ""}
                ${selectedEp.noteId ? ` · Note: <code>${esc(selectedEp.noteId)}</code>` : ""}
                · ${esc(tr("心跳：", "Heartbeat: "))}<strong>${esc(fmtAgeSec(selectedEp.heartbeatAgeSec))}</strong>
              </div>
              <div class="ac-kpi-sub" style="margin-top:2px">${esc(eDetail)}</div>
            </div>
            <button type="button" id="ac-lf-close-ep-btn" class="btn btn-sm">${esc(tr("收起", "Close"))}</button>
          </div>
        `;
      })()
    : "";

  const poolsRowsHtml =
    filteredPools.length > 0
      ? filteredPools
          .map((p) => {
            const st = poolStateBadge(p.state);
            const cat = categoryMeta(p.category);
            const pct = p.totalCount > 0 ? Math.min(100, Math.round((p.completedCount / p.totalCount) * 100)) : 0;
            const pLabel = enSafe(p.label, p.labelEn, p.poolId);
            const pDetail = enSafe(p.detail, p.detailEn, p.state);
            return `
              <tr>
                <td>
                  <strong>${esc(pLabel)}</strong>
                  <div class="ac-kpi-sub">${esc(pDetail)}</div>
                </td>
                <td><span class="ac-lf-cat-tag ${cat.cls}">${esc(cat.label)}</span></td>
                <td class="mono">${esc(p.nodeId)} · ${p.workers}w</td>
                <td class="mono">${esc(p.currentStageId)}</td>
                <td style="min-width:130px">
                  <div class="tabular" style="font-size:12px;font-weight:600">${p.completedCount}/${p.totalCount} (${pct}%)</div>
                  <div class="ac-progress-track" style="margin-top:4px">
                    <div class="ac-progress-seg ac-seg-verified" style="width:${pct}%"></div>
                  </div>
                </td>
                <td><span class="badge ${st.cls}">${esc(st.label)}</span></td>
                <td class="num tabular mono">${esc(fmtAgeSec(p.heartbeatAgeSec))}${p.restartCount > 0 ? ` · ↻${p.restartCount}` : ""}</td>
              </tr>
            `;
          })
          .join("")
      : `<tr><td colspan="7" class="ac-kpi-sub">${esc(tr("当前筛选条件下无匹配的工作池", "No worker pools match the active filter"))}</td></tr>`;

  const swimlaneRowsHtml =
    filteredEpisodes.length > 0
      ? filteredEpisodes
          .map((ep) => {
            const isSel = state.selectedLiveEpisodeKey === ep.key;
            const cat = categoryMeta(ep.category);
            const acctText = enSafe(ep.accountLabel, ep.accountLabelEn, ep.accountId);
            const sTitle = enSafe(ep.seriesTitle, ep.seriesTitleEn, ep.key.split(":")[1] || "Series");
            const eTitle = enSafe(ep.episodeTitle, ep.episodeTitleEn, ep.key.split(":")[2] || "Episode");
            const eDetail = enSafe(ep.detail, ep.detailEn, ep.stageId);
            const dotsHtml = [1, 2, 3, 4, 5, 6, 7]
              .map((idx) => {
                const cls =
                  ep.status === "sealed" && idx <= ep.stageIndex
                    ? "is-done"
                    : idx < ep.stageIndex
                      ? "is-done"
                      : idx === ep.stageIndex
                        ? "is-current"
                        : "is-pending";
                return `<span class="ac-lf-step-dot ${cls}" title="S${idx}">S${idx}</span>`;
              })
              .join("");

            return `
              <button type="button" class="ac-lf-ep-row ${ep.status === "running" ? "is-running" : "is-sealed"} ${isSel ? "is-selected" : ""}" data-lf-ep="${esc(ep.key)}">
                <div class="ac-lf-ep-main">
                  <div class="ac-lf-ep-title-line">
                    <span class="ac-lf-cat-tag ${cat.cls}">${esc(cat.label)}</span>
                    <span class="ac-mini-tag">${esc(acctText)}</span>
                    <span class="ac-mini-tag mono">${esc(ep.nodeId)}</span>
                    <strong>${esc(sTitle)}</strong>
                    <span class="ac-lf-ep-name">${esc(eTitle)}</span>
                  </div>
                  <div class="ac-lf-ep-sub">${esc(eDetail)}</div>
                </div>
                <div class="ac-lf-ep-right">
                  <div class="ac-lf-dots-track" aria-label="${esc(tr(`当前工序 ${ep.stageId}`, `Stage ${ep.stageId}`))}">${dotsHtml}</div>
                  <div class="ac-lf-ep-meta tabular mono">
                    ${typeof ep.qaScore50 === "number" ? `<span class="is-qa">${ep.qaScore50.toFixed(1)}/50</span>` : ""}
                    <span>${esc(fmtAgeSec(ep.heartbeatAgeSec))}</span>
                  </div>
                </div>
              </button>
            `;
          })
          .join("")
      : `<div class="ac-kpi-sub" style="padding:12px 0">${esc(tr("当前筛选条件下暂无在途或刚封存的单集记录", "No in-flight or recently sealed episodes match the active filter"))}</div>`;

  const bottomSectionsHtml = `
    <section class="section-card ac-lf-section" aria-label="${esc(tr("持久心跳工作池总表", "Managed Worker-Pool Supervisor Table"))}">
      <div class="section-head">
        <div>
          <h2>${esc(tr("持久守护工作池总控表（Worker-Pool Supervisor）", "Managed Worker-Pool Supervisor"))}</h2>
          <p class="region-subtitle" style="margin:2px 0 0">${esc(tr("所有后台重制池、新制波次池与重配音池均纳入 LaunchAgent 心跳自愈托管（NAS 挂载校验 + 抖动指数退避 + 12 MiB 日志轮转）", "All remake, new-season, and re-voice worker pools run under LaunchAgent auto-healing with NAS mount check, jittered backoff, and 12 MiB log rotation"))}</p>
        </div>
      </div>
      <div class="ac-table-wrap">
        <table class="ac-table">
          <thead>
            <tr>
              <th>${esc(tr("工作池名称 / 实时状态说明", "Worker Pool / Live Status"))}</th>
              <th>${esc(tr("任务类别", "Category"))}</th>
              <th>${esc(tr("节点 / 并发", "Node / Workers"))}</th>
              <th>${esc(tr("工序", "Stage"))}</th>
              <th>${esc(tr("批次完成进度", "Batch Progress"))}</th>
              <th>${esc(tr("守护状态", "State"))}</th>
              <th class="num">${esc(tr("心跳 / 自愈", "Heartbeat / Heals"))}</th>
            </tr>
          </thead>
          <tbody>${poolsRowsHtml}</tbody>
        </table>
      </div>
    </section>

    <section class="section-card ac-lf-section" aria-label="${esc(tr("在途单集与波次 7 工序泳道", "In-Flight Episode & Wave 7-Stage Swimlanes"))}">
      <div class="section-head">
        <div>
          <h2>${esc(tr(`单集与波次实时工序泳道（共 ${filteredEpisodes.length} 条活跃/新封存流）`, `Live Episode & Wave 7-Stage Swimlanes (${filteredEpisodes.length} Streams)`))}</h2>
          <p class="region-subtitle" style="margin:2px 0 0">${esc(tr("实时探测单集级文件锁（flock）与最新通过 50 分门禁封存的母版包；点击任意条目可展开声学 F0、响度 LUFS、运动量 dM 与 SHA-256 指纹", "Probes live flock episode locks and newly sealed 50pt masters; click any row to inspect F0 pitch, LUFS loudness, intra-shot motion dM, and SHA-256"))}</p>
        </div>
      </div>
      ${epInspectorHtml}
      <div class="ac-lf-swimlane-list">${swimlaneRowsHtml}</div>
    </section>
  `;

  return [
    guardianStripHtml,
    workloadsHtml,
    conveyorSectionHtml,
    nodesSectionHtml,
    filterStripHtml,
    bottomSectionsHtml,
  ].join("");
}

export function bindAutoCastLiveFloorEvents(
  root: HTMLElement,
  state: AutoCastPageState,
  callbacks: AutoCastRenderCallbacks,
): void {
  const toggleCat = (cat: string) => {
    state.liveCategoryFilter = state.liveCategoryFilter === cat ? null : cat;
    callbacks.onStateChange();
  };

  root.querySelectorAll<HTMLElement>("[data-lf-cat]").forEach((el) => {
    el.addEventListener("click", () => {
      const cat = el.dataset.lfCat || "";
      if (cat) toggleCat(cat);
    });
    el.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        const cat = el.dataset.lfCat || "";
        if (cat) toggleCat(cat);
      }
    });
  });

  root.querySelectorAll<HTMLButtonElement>("[data-lf-stage]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const st = btn.dataset.lfStage || "";
      state.liveStageFilter = state.liveStageFilter === st ? null : st;
      callbacks.onStateChange();
    });
  });

  const toggleNode = (nodeId: string) => {
    state.liveNodeFilter = state.liveNodeFilter === nodeId ? null : nodeId;
    callbacks.onStateChange();
  };

  root.querySelectorAll<HTMLElement>("[data-lf-node]").forEach((el) => {
    el.addEventListener("click", () => {
      const nid = el.dataset.lfNode || "";
      if (nid) toggleNode(nid);
    });
    el.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        const nid = el.dataset.lfNode || "";
        if (nid) toggleNode(nid);
      }
    });
  });

  root.querySelector<HTMLButtonElement>("#ac-lf-clear-filters-btn")?.addEventListener("click", () => {
    state.liveCategoryFilter = null;
    state.liveStageFilter = null;
    state.liveNodeFilter = null;
    callbacks.onStateChange();
  });

  root.querySelectorAll<HTMLButtonElement>("[data-lf-ep]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.lfEp || null;
      state.selectedLiveEpisodeKey = state.selectedLiveEpisodeKey === key ? null : key;
      callbacks.onStateChange();
    });
  });

  root.querySelector<HTMLButtonElement>("#ac-lf-close-ep-btn")?.addEventListener("click", () => {
    state.selectedLiveEpisodeKey = null;
    callbacks.onStateChange();
  });
}
