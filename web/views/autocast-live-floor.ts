import type {
  AutoCastLiveFloorAlert,
  AutoCastLiveFloorCategory,
  AutoCastLiveFloorInPlaceWave,
  AutoCastLiveFloorPremiereDay,
  AutoCastLiveFloorEpisode,
  AutoCastLiveFloorNode,
  AutoCastLiveFloorSlotItem,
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

export function formatStopwatchSec(sec: number | null | undefined): string {
  if (typeof sec !== "number" || !Number.isFinite(sec) || sec < 0) return "--:--";
  const total = Math.max(0, Math.floor(sec));
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const rem = total % 60;
  const mm = String(mins).padStart(2, "0");
  const ss = String(rem).padStart(2, "0");
  return hrs > 0 ? `${hrs}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function formatAgoSec(sec: number | null | undefined): string {
  if (typeof sec !== "number" || !Number.isFinite(sec) || sec < 0) return "--";
  const s = Math.max(0, Math.floor(sec));
  if (s < 5) return tr("刚刚", "just now");
  if (s < 60) return tr(`${s} 秒前`, `${s}s ago`);
  if (s < 3600) {
    const m = Math.floor(s / 60);
    const r = s % 60;
    return r > 0 ? tr(`${m} 分 ${r} 秒前`, `${m}m ${r}s ago`) : tr(`${m} 分钟前`, `${m}m ago`);
  }
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return m > 0 ? tr(`${h} 小时 ${m} 分前`, `${h}h ${m}m ago`) : tr(`${h} 小时前`, `${h}h ago`);
}

export function formatCountdownUntil(targetIso: string | null | undefined, nowMs = Date.now()): string {
  if (!targetIso) return "--:--:--";
  const targetMs = Date.parse(targetIso);
  if (!Number.isFinite(targetMs)) return "--:--:--";
  const diffSec = Math.max(0, Math.floor((targetMs - nowMs) / 1000));
  if (diffSec === 0) return tr("正在开闸连发中", "Publishing window open");
  const h = Math.floor(diffSec / 3600);
  const m = Math.floor((diffSec % 3600) / 60);
  const s = diffSec % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function fmtUptime(sec: number | null | undefined): string {
  if (typeof sec !== "number" || !Number.isFinite(sec) || sec <= 0) return "--";
  if (sec < 60) return tr(`${Math.round(sec)} 秒`, `${Math.round(sec)}s`);
  if (sec < 3600) return tr(`${Math.floor(sec / 60)} 分钟`, `${Math.floor(sec / 60)}m`);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return m > 0 ? tr(`${h} 小时 ${m} 分`, `${h}h ${m}m`) : tr(`${h} 小时`, `${h}h`);
}

function friendlyMachineName(nodeId: string, zh?: string | null, en?: string | null): string {
  if (zh || en) {
    return enSafe(zh, en, friendlyMachineName(nodeId));
  }
  switch (nodeId) {
    case "WS-M5":
      return tr("Mac mini M5 Pro · 主控渲染工作站", "Mac mini M5 Pro · Master Workstation");
    case "WS-4090":
      return tr("RTX 4090 · 主力算力工作站", "RTX 4090 · Flagship GPU Workstation");
    case "WS-3090":
      return tr("RTX 3090 · 协同算力工作站", "RTX 3090 · Co-Compute Workstation");
    case "WS-M1MAX":
      return tr("MacBook Pro M1 Max · 协同渲染工作站", "MacBook Pro M1 Max · Render Workstation");
    case "WS-IMAC":
      return tr("iMac Core i9 · 协同渲染工作站", "iMac Core i9 · Render Workstation");
    case "PUB-03":
      return tr("MacBook Pro Core i9 · 独立发布工作站", "MacBook Pro Core i9 · Publish Workstation");
    default:
      return nodeId;
  }
}

function shortStepWord(stepIndex: number): string {
  switch (stepIndex) {
    case 1:
      return tr("剧本", "Prep");
    case 2:
      return tr("配音", "Voice");
    case 3:
      return tr("字幕", "Mix");
    case 4:
      return tr("渲染", "Render");
    case 5:
      return tr("审片", "QA");
    case 6:
      return tr("存库", "NAS");
    default:
      return tr("发布", "Publish");
  }
}

function friendlyStageName(stageIdOrIdx: string | number, zh?: string | null, en?: string | null): string {
  if (zh || en) {
    return enSafe(zh, en, friendlyStageName(stageIdOrIdx));
  }
  const idx =
    typeof stageIdOrIdx === "number"
      ? stageIdOrIdx
      : Number(String(stageIdOrIdx).replace(/\D+/g, "")) || 4;
  switch (idx) {
    case 1:
      return tr("① 准备剧本分镜", "1 · Prep Storyboard");
    case 2:
      return tr("② AI 配音生成", "2 · AI Voiceover");
    case 3:
      return tr("③ 配乐与加字幕", "3 · Music & Subtitles");
    case 4:
      return tr("④ 渲染动画画面", "4 · Render Animation");
    case 5:
      return tr("⑤ 画面动作审片", "5 · Quality Check");
    case 6:
      return tr("⑥ 存入 NAS 片库", "6 · Save to NAS");
    default:
      return tr("⑦ 上传/替换小红书", "7 · Publish / Replace");
  }
}

function categoryMeta(cat: AutoCastLiveFloorCategory): { label: string; cls: string } {
  switch (cat) {
    case "remake":
      return { label: tr("旧片重做", "Video Remake"), cls: "is-cat-remake" };
    case "new_prod":
      return { label: tr("新片制作", "New Series"), cls: "is-cat-new" };
    case "in_place_update":
      return { label: tr("旧帖换新", "In-Place Swap"), cls: "is-cat-inplace" };
    default:
      return { label: tr("排队首发", "Premiere Queue"), cls: "is-cat-pub" };
  }
}

function poolStateBadge(state: string): { label: string; cls: string } {
  switch (state) {
    case "running":
      return { label: tr("正在制作", "Running"), cls: "badge-ok" };
    case "completed":
      return { label: tr("全部完工 ✓", "Finished ✓"), cls: "badge-neutral" };
    case "standby":
      return { label: tr("在线待命", "Standby"), cls: "badge-ok" };
    case "waiting_vault":
      return { label: tr("等待 NAS 连接", "Waiting NAS"), cls: "badge-warn" };
    case "backoff":
      return { label: tr("自动续跑准备中", "Auto-Resuming"), cls: "badge-warn" };
    default:
      return { label: tr("休眠", "Sleeping"), cls: "badge-bad" };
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
        etaLabel: tr("等待实时数据接入", "Awaiting live stream"),
        etaLabelEn: "Awaiting live stream",
        reason: tr("升级早期偏静态画面与双语字幕排版", "Upgrading legacy static visuals & bilingual subtitle layout"),
        reasonEn: "Upgrading legacy static visuals & bilingual subtitle layout",
      },
      newProd: {
        total: Math.max(f.planningEpisodesCount ?? 0, 0),
        completed: 0,
        inFlight: 0,
        remaining: Math.max(f.planningEpisodesCount ?? 0, 0),
        etaLabel: tr("按系列顺序推进中", "Advancing by series order"),
        etaLabelEn: "Advancing by series order",
        note: tr("多账号人类学与医学科普新专题", "Anthropology & medical explainer new series"),
        noteEn: "Anthropology & medical explainer new series",
      },
      inPlaceUpdate: {
        total: Math.max(f.liveOutdatedEpisodes, 0),
        completed: 0,
        readyOnVault: Math.max(f.liveOutdatedEpisodes, 0),
        inFlight: runnerBusy ? 1 : 0,
        remaining: Math.max(f.liveOutdatedEpisodes, 0),
        etaLabel: tr("发布专机后台持续替换中", "Publish Mac swapping notes in background"),
        etaLabelEn: "Publish Mac swapping notes in background",
        note: tr("保留原笔记点赞收藏并替换高清视频或图文", "Keeps likes & saves while replacing video or images"),
        noteEn: "Keeps likes & saves while replacing video or images",
      },
      newPublish: {
        totalQueued: f.stagedPendingPublishEpisodes + f.localOnlyEpisodes,
        dailyQuotaPerAccount: 50,
        activeAccounts: Math.max(ac.matrix?.accounts.length ?? 1, 1),
        nextWindowLabel: tr("每天 00:06 自动连发 · 单号每天上限 50 条", "00:06 daily auto-publish · 50/day per account"),
        nextWindowLabelEn: "00:06 daily auto-publish · 50/day per account",
      },
    },
    stages: [
      { id: "S1", index: 1, name: tr("① 准备剧本分镜", "1 · Prep Storyboard"), nameEn: "1 · Prep Storyboard", activeCount: 0, completedToday: 0, capacitySlots: 6, detail: tr("准备五幕剧本与剪纸角色", "Prepare 5-act script & cutouts"), detailEn: "Prepare 5-act script & cutouts" },
      { id: "S2", index: 2, name: tr("② AI 配音生成", "2 · AI Voiceover"), nameEn: "2 · AI Voiceover", activeCount: 0, completedToday: 0, capacitySlots: 3, detail: tr("双显卡生成自然人声配音", "Generate natural AI voiceover"), detailEn: "Generate natural AI voiceover" },
      { id: "S3", index: 3, name: tr("③ 配乐与加字幕", "3 · Music & Subtitles"), nameEn: "3 · Music & Subtitles", activeCount: 0, completedToday: 0, capacitySlots: 6, detail: tr("混音配乐与词级双语字幕", "Mix music & bilingual subtitles"), detailEn: "Mix music & bilingual subtitles" },
      { id: "S4", index: 4, name: tr("④ 渲染动画画面", "4 · Render Animation"), nameEn: "4 · Render Animation", activeCount: 0, completedToday: 0, capacitySlots: 13, detail: tr("三台机器 13 工位并行渲染", "3-machine 13-slot animation render"), detailEn: "3-machine 13-slot animation render" },
      { id: "S5", index: 5, name: tr("⑤ 画面动作审片", "5 · Quality Check"), nameEn: "5 · Quality Check", activeCount: 0, completedToday: 0, capacitySlots: 4, detail: tr("检查画面动态与字幕边界", "Verify motion & subtitle bounds"), detailEn: "Verify motion & subtitle bounds" },
      { id: "S6", index: 6, name: tr("⑥ 存入 NAS 片库", "6 · Save to NAS"), nameEn: "6 · Save to NAS", activeCount: 0, completedToday: f.sealedEpisodes, capacitySlots: 4, detail: tr("写入 NAS 共享片库并校验", "Save finished video to NAS"), detailEn: "Save finished video to NAS" },
      { id: "S7", index: 7, name: tr("⑦ 上传/替换小红书", "7 · Publish / Replace"), nameEn: "7 · Publish / Replace", activeCount: runnerBusy ? 1 : 0, completedToday: f.liveTotalEpisodes, capacitySlots: 3, detail: tr("独立发布专机后台操作", "Dedicated publish Mac dispatch"), detailEn: "Dedicated publish Mac dispatch" },
    ],
    nodes: [],
    workerPools: [],
    activeEpisodes: [],
  };
}

function renderSubItemsList(zhItems?: string[], enItems?: string[]): string {
  const list = getUiLocale() === "en" ? (enItems && enItems.length > 0 ? enItems : zhItems) : zhItems;
  if (!list || list.length === 0) return "";
  const safeRows = list
    .filter((line) => (getUiLocale() === "en" ? !CJK_RE.test(line) : Boolean(line)))
    .slice(0, 3);
  if (safeRows.length === 0) return "";
  return `<ul class="ac-lf-subitems">${safeRows.map((item) => `<li>${esc(item)}</li>`).join("")}</ul>`;
}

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

  const guardianStripHtml = `
    <section class="ac-lf-telemetry-strip" aria-label="${esc(tr("实时刷新状态与自动首发倒计时", "Live Refresh Status & Auto-Publish Countdown"))}">
      <div class="ac-lf-strip-left">
        ${transportBadge}
        <span class="ac-arch-chip ${g.vaultMounted ? "is-healthy" : "is-warn"} tabular">
          ${esc(g.vaultMounted ? tr("NAS 共享片库已连接", "NAS Shared Library Connected") : tr("NAS 共享片库未连接!", "NAS Shared Library Disconnected!"))}
        </span>
        <span class="ac-arch-chip ${g.online ? "is-healthy" : "is-warn"} tabular">
          ${esc(
            g.online
              ? tr(
                  `后台断线自动续跑守护中（已连续运行 ${fmtUptime(g.uptimeSeconds)}）`,
                  `Auto-Resume Guardian Online (Uptime ${fmtUptime(g.uptimeSeconds)})`,
                )
              : tr("后台守护待启动", "Guardian Standby"),
          )}
        </span>
        ${
          nextWinIso
            ? `<span class="ac-arch-chip is-healthy tabular">
                ${esc(tr("距 00:06 自动连发新片还有 ", "Next 00:06 Auto-Publish in "))}
                <strong class="mono" data-live-countdown-to="${esc(nextWinIso)}">${esc(countdownText)}</strong>
              </span>`
            : ""
        }
      </div>
      <div class="ac-lf-strip-right tabular">
        <span class="ac-lf-clock">${esc(tr("最新数据：", "Updated: "))}${fmtLocalTime(lf.collectedAt)}</span>
        ${
          syncSec !== null && transport !== "local_sse"
            ? `<span class="badge ${syncSec <= 20 ? "badge-ok" : "badge-neutral"}">${esc(formatAgoSec(syncSec))}</span>`
            : ""
        }
      </div>
    </section>
  `;

  // Section 1: Question 1 — 总共还有多少集要做？正在做几集？几点能做完？
  const activeCat = state.liveCategoryFilter || null;
  const remakePct = wl.remake.total > 0 ? Math.min(100, (wl.remake.completed / wl.remake.total) * 100) : 0;
  const newProdPct = wl.newProd.total > 0 ? Math.min(100, (wl.newProd.completed / wl.newProd.total) * 100) : 0;
  const inplacePct =
    wl.inPlaceUpdate.total > 0 ? Math.min(100, (wl.inPlaceUpdate.completed / wl.inPlaceUpdate.total) * 100) : 0;
  const inplaceReadyPct =
    wl.inPlaceUpdate.total > 0
      ? Math.min(100 - inplacePct, (wl.inPlaceUpdate.readyOnVault / wl.inPlaceUpdate.total) * 100)
      : 0;
  const dailyCombinedCap = Math.max(50, wl.newPublish.dailyQuotaPerAccount * Math.max(1, wl.newPublish.activeAccounts));
  const runwayDays = Math.max(1, Math.ceil(wl.newPublish.totalQueued / dailyCombinedCap));

  const workloadsHtml = `
    <section class="ac-lf-workloads-grid" aria-label="${esc(tr("四类任务总进度：总共多少集、正在做几集、还剩多少、预计几点完成", "Four Task Ledgers: Total, Doing Now, Remaining & ETA"))}">
      <article role="button" tabindex="0" class="ac-lf-work-card is-remake ${activeCat === "remake" ? "is-selected" : ""}" data-lf-cat="remake" aria-pressed="${activeCat === "remake" ? "true" : "false"}">
        <div class="ac-kpi-head">
          <span>${esc(tr("1 · 旧视频画面与配音重做", "1 · Legacy Video & Voice Remakes"))}</span>
          <span class="badge ${wl.remake.inFlight > 0 ? "badge-ok" : "badge-neutral"}">${esc(wl.remake.inFlight > 0 ? tr(`此刻正在做 ${wl.remake.inFlight} 集`, `${wl.remake.inFlight} doing now`) : tr("批次扫描中", "Scanning next"))}</span>
        </div>
        <div class="ac-kpi-val tabular">${esc(tr(`还剩 ${wl.remake.remaining} 集`, `${wl.remake.remaining} left`))}<small>${esc(tr(`（已做好 ${wl.remake.completed} / 共 ${wl.remake.total} 集）`, ` (${wl.remake.completed} / ${wl.remake.total} done)`))}</small></div>
        <div class="ac-lf-eta-row">
          <span class="ac-lf-eta-pill is-highlight">${esc(enSafe(wl.remake.etaLabel, wl.remake.etaLabelEn, "In progress"))}</span>
        </div>
        <div class="ac-progress-track">
          <div class="ac-progress-seg ac-seg-verified" style="width:${remakePct.toFixed(1)}%"></div>
        </div>
        ${renderSubItemsList(wl.remake.subItems, wl.remake.subItemsEn)}
        <div class="ac-lf-reason">${esc(enSafe(wl.remake.reason, wl.remake.reasonEn, "Upgrading static scenes, subtitles & voiceover"))}</div>
      </article>

      <article role="button" tabindex="0" class="ac-lf-work-card is-newprod ${activeCat === "new_prod" ? "is-selected" : ""}" data-lf-cat="new_prod" aria-pressed="${activeCat === "new_prod" ? "true" : "false"}">
        <div class="ac-kpi-head">
          <span>${esc(tr("2 · 新系列内容制作", "2 · New Series Production"))}</span>
          <span class="badge ${wl.newProd.inFlight > 0 ? "badge-ok" : "badge-neutral"}">${esc(wl.newProd.inFlight > 0 ? tr(`正在做 ${wl.newProd.inFlight} 篇`, `${wl.newProd.inFlight} doing now`) : tr("当前波次已完工", "Active wave done"))}</span>
        </div>
        <div class="ac-kpi-val tabular">${esc(tr(`已做好 ${wl.newProd.completed} 篇`, `${wl.newProd.completed} done`))}<small>${esc(tr(`（规划共 ${wl.newProd.total} 篇 · 待排产 ${wl.newProd.remaining} 篇）`, ` (of ${wl.newProd.total} · ${wl.newProd.remaining} staged)`))}</small></div>
        <div class="ac-lf-eta-row">
          <span class="ac-lf-eta-pill">${esc(enSafe(wl.newProd.etaLabel, wl.newProd.etaLabelEn, "Current wave finished"))}</span>
        </div>
        <div class="ac-progress-track">
          <div class="ac-progress-seg ac-seg-staged" style="width:${newProdPct.toFixed(1)}%"></div>
        </div>
        ${renderSubItemsList(wl.newProd.subItems, wl.newProd.subItemsEn)}
        <div class="ac-lf-reason">${esc(enSafe(wl.newProd.note, wl.newProd.noteEn, "Multi-season thematic series"))}</div>
      </article>

      <article role="button" tabindex="0" class="ac-lf-work-card is-inplace ${activeCat === "in_place_update" ? "is-selected" : ""}" data-lf-cat="in_place_update" aria-pressed="${activeCat === "in_place_update" ? "true" : "false"}">
        <div class="ac-kpi-head">
          <span>${esc(tr("3 · 已发笔记换新（保留原点赞收藏）", "3 · Replace Old Live Notes (Keep Likes)"))}</span>
          <span class="badge ${wl.inPlaceUpdate.readyOnVault > 0 ? "badge-ok" : "badge-neutral"}">${esc(tr(`现成可换 ${wl.inPlaceUpdate.readyOnVault} 篇`, `${wl.inPlaceUpdate.readyOnVault} ready to swap`))}</span>
        </div>
        <div class="ac-kpi-val tabular">${esc(tr(`已换好 ${wl.inPlaceUpdate.completed} 篇`, `${wl.inPlaceUpdate.completed} swapped`))}<small>${esc(tr(`（共 ${wl.inPlaceUpdate.total} 篇 · 还剩 ${wl.inPlaceUpdate.remaining} 篇）`, ` (of ${wl.inPlaceUpdate.total} · ${wl.inPlaceUpdate.remaining} left)`))}</small></div>
        <div class="ac-lf-eta-row">
          <span class="ac-lf-eta-pill">${esc(enSafe(wl.inPlaceUpdate.etaLabel, wl.inPlaceUpdate.etaLabelEn, "Swapping in background"))}</span>
        </div>
        <div class="ac-progress-track">
          <div class="ac-progress-seg ac-seg-verified" style="width:${inplacePct.toFixed(1)}%"></div>
          <div class="ac-progress-seg ac-seg-outdated" style="width:${inplaceReadyPct.toFixed(1)}%"></div>
        </div>
        ${renderSubItemsList(wl.inPlaceUpdate.subItems, wl.inPlaceUpdate.subItemsEn)}
        <div class="ac-lf-reason">${esc(enSafe(wl.inPlaceUpdate.note, wl.inPlaceUpdate.noteEn, "Replaces video or images without losing likes & saves"))}</div>
      </article>

      <article role="button" tabindex="0" class="ac-lf-work-card is-newpub ${activeCat === "new_publish" ? "is-selected" : ""}" data-lf-cat="new_publish" aria-pressed="${activeCat === "new_publish" ? "true" : "false"}">
        <div class="ac-kpi-head">
          <span>${esc(tr("4 · 已做好排队等首发的新片", "4 · Finished Episodes Queued to Publish"))}</span>
          <span class="badge badge-ok">${esc(tr(`双号每天共发 ${dailyCombinedCap} 条`, `${dailyCombinedCap}/day combined`))}</span>
        </div>
        <div class="ac-kpi-val tabular">${wl.newPublish.totalQueued}<small>${esc(tr(` 篇待发（约够连发 ${runwayDays} 天）`, ` queued (~${runwayDays} days supply)`))}</small></div>
        <div class="ac-lf-eta-row">
          <span class="ac-lf-eta-pill is-highlight">
            ${
              nextWinIso
                ? `${esc(tr("倒计时 ", "Opens in "))}<strong class="mono" data-live-countdown-to="${esc(nextWinIso)}">${esc(countdownText)}</strong>${esc(tr("（00:06 自动连发）", " (00:06 CST)"))}`
                : esc(enSafe(wl.newPublish.nextWindowLabel, wl.newPublish.nextWindowLabelEn, "00:06 daily auto-publish"))
            }
          </span>
        </div>
        <div class="ac-progress-track">
          <div class="ac-progress-seg ac-seg-local" style="width:100%"></div>
        </div>
        ${renderSubItemsList(wl.newPublish.subItems, wl.newPublish.subItemsEn)}
        <div class="ac-lf-reason">${esc(enSafe(wl.newPublish.nextWindowLabel, wl.newPublish.nextWindowLabelEn, "50/day per account automatic publishing"))}</div>
      </article>
    </section>
  `;

  // Section 2: Question 2 — 7 个制作环节，此刻分别有几集在跑？
  const activeStage = state.liveStageFilter || null;
  const conveyorNodesHtml = lf.stages
    .map((st: AutoCastLiveFloorStage) => {
      const isSel = activeStage === st.id;
      const isBusy = st.activeCount > 0;
      const cap = Math.max(st.capacitySlots, st.activeCount, 1);
      const fillPct = Math.min(100, Math.round((st.activeCount / cap) * 100));
      const stName = friendlyStageName(st.index, st.name, st.nameEn);
      const stDetail = enSafe(st.detail, st.detailEn, stName);
      const samples =
        getUiLocale() === "en"
          ? (st.sampleEpisodesEn || []).filter((x) => !CJK_RE.test(x))
          : st.sampleEpisodes || [];
      const sampleLine = samples[0] || "";

      return `
        <button type="button" class="ac-lf-stage-card ${isBusy ? "is-busy" : ""} ${st.bottleneck ? "is-bottleneck" : ""} ${isSel ? "is-selected" : ""}" data-lf-stage="${esc(st.id)}" aria-pressed="${isSel ? "true" : "false"}" title="${esc(stDetail)}">
          <div class="ac-lf-stage-top">
            <span class="ac-lf-stage-code">${esc(tr(`第 ${st.index} 步`, `Step ${st.index}`))}</span>
            <span class="ac-lf-stage-wip tabular ${isBusy ? "is-live" : ""}">
              ${isBusy ? `<i class="ac-lf-pulse-dot"></i>${esc(tr(`${st.activeCount} 集在跑`, `${st.activeCount} active`))}` : `<small>${esc(tr("空闲", "Idle"))}</small>`}
            </span>
          </div>
          <div class="ac-lf-stage-name">${esc(stName)}</div>
          <div class="ac-lf-stage-bar">
            <div class="ac-lf-stage-bar-fill" style="width:${fillPct}%"></div>
          </div>
          ${
            sampleLine
              ? `<div class="ac-lf-stage-sample" title="${esc(sampleLine)}">${esc(sampleLine)}</div>`
              : `<div class="ac-lf-stage-sample is-muted">${esc(stDetail)}</div>`
          }
          <div class="ac-lf-stage-foot">
            <span class="tabular">${esc(tr(`已过本步 ${st.completedToday} 集`, `Completed ${st.completedToday}`))}</span>
            ${st.bottleneck ? `<span class="ac-lf-bneck-tag">${esc(tr("满工位", "FULL"))}</span>` : ""}
          </div>
        </button>
      `;
    })
    .join("");

  const conveyorSectionHtml = `
    <section class="section-card ac-lf-section" aria-label="${esc(tr("一集动画从剧本到发布的 7 个环节实时分布", "7 Production Steps Live Breakdown"))}">
      <div class="section-head">
        <div>
          <h2>${esc(tr("一集动画的 7 个环节：此刻各环节有几集在做？", "7 Production Steps: Where Are Active Episodes Right Now?"))}</h2>
          <p class="region-subtitle" style="margin:2px 0 0">${esc(tr("从准备剧本、AI 配音、配乐字幕、渲染动画、审片、存入 NAS 到上传小红书；点击任意一步可筛选下方对应剧集", "From script prep, AI voiceover, music & subtitles, animation rendering, QA, NAS save to Xiaohongshu publishing; click any step to filter"))}</p>
        </div>
        <span class="badge ${runningEpisodes.length > 0 ? "badge-ok" : "badge-neutral"} tabular">
          ${esc(runningEpisodes.length > 0 ? tr(`此刻共有 ${runningEpisodes.length} 集正在制作中`, `${runningEpisodes.length} Episode(s) Currently Doing`) : tr("当前正在切换下一批任务", "Switching to next batch"))}
        </span>
      </div>
      <div class="ac-lf-conveyor-grid">${conveyorNodesHtml}</div>
    </section>
  `;

  // Section 3: Question 3 — 4 台机器现在各自在具体做什么？
  const activeNode = state.liveNodeFilter || null;
  const nodesSectionHtml =
    lf.nodes.length > 0
      ? `
      <section class="section-card ac-lf-section" aria-label="${esc(tr("4 台机器此刻各自正在处理的具体剧集", "4 Machines & Exact Episodes Running on Each Workbench"))}">
        <div class="section-head">
          <div>
            <h2>${esc(tr(`各台工作站此刻各自在具体做什么？（共 ${lf.nodes.length} 台协同）`, `What Is Each Workstation Doing Right Now? (${lf.nodes.length} Workstations)`))}</h2>
            <p class="region-subtitle" style="margin:2px 0 0">${esc(tr("Mac mini M5 Pro 主控站与 RTX 4090 / RTX 3090 等算力工作站联合做配音与动画渲染；MacBook Pro Core i9 独立发布工作站后台挂机发帖换片，绝不抢占主控窗口焦点", "Mac mini M5 Pro & RTX 4090 / RTX 3090 GPU Workstations run voiceover & rendering; MacBook Pro Core i9 Publish Workstation handles background publishing with zero local focus steal"))}</p>
          </div>
        </div>
        <div class="ac-lf-nodes-grid">
          ${lf.nodes
            .map((n: AutoCastLiveFloorNode) => {
              const isSel = activeNode === n.nodeId;
              const nTitle = enSafe(n.title, n.titleEn, friendlyMachineName(n.nodeId));
              const nRole = enSafe(n.role, n.roleEn, n.chipLabel);
              const nTask = enSafe(n.activeTaskSummary, n.activeTaskSummaryEn, n.online ? "Online" : "Standby");
              const vramText =
                typeof n.vramUsedMib === "number" && typeof n.vramTotalMib === "number" && n.vramTotalMib > 0
                  ? tr(
                      `显存 ${(n.vramUsedMib / 1024).toFixed(1)}/${(n.vramTotalMib / 1024).toFixed(0)}G`,
                      `VRAM ${(n.vramUsedMib / 1024).toFixed(1)}/${(n.vramTotalMib / 1024).toFixed(0)}G`,
                    )
                  : null;
              const gpuPct =
                typeof n.gpuUtilPct === "number"
                  ? tr(`显卡 ${n.gpuUtilPct.toFixed(0)}%`, `GPU ${n.gpuUtilPct.toFixed(0)}%`)
                  : null;
              const thermText = [
                typeof n.tempC === "number" ? `${n.tempC}°C` : null,
                typeof n.powerW === "number" ? `${n.powerW.toFixed(0)}W` : null,
              ]
                .filter(Boolean)
                .join(" · ");
              const cpuRamText = [
                typeof n.cpuLoad1 === "number"
                  ? tr(`CPU 负载 ${n.cpuLoad1.toFixed(1)}`, `CPU Load ${n.cpuLoad1.toFixed(1)}`)
                  : null,
                typeof n.memUsedGib === "number" && typeof n.memTotalGib === "number"
                  ? tr(`内存 ${n.memUsedGib.toFixed(0)}/${n.memTotalGib.toFixed(0)}G`, `RAM ${n.memUsedGib.toFixed(0)}/${n.memTotalGib.toFixed(0)}G`)
                  : null,
              ]
                .filter(Boolean)
                .join(" · ");

              const slotItems: AutoCastLiveFloorSlotItem[] = n.slotItems ?? [];
              const idleRemaining = Math.max(0, n.totalSlots - Math.max(n.busySlots, slotItems.length));

              const slotRowsHtml =
                slotItems.length > 0
                  ? `
                    <div class="ac-lf-slot-list">
                      ${slotItems
                        .map((si) => {
                          const sLabel = enSafe(si.slotLabel, si.slotLabelEn, "Slot");
                          const epTitle = enSafe(si.episodeTitle, si.episodeTitleEn, "Episode");
                          const actText = enSafe(si.actionLabel, si.actionLabelEn, "Processing");
                          const acctTag =
                            si.accountLabel || si.accountLabelEn
                              ? `<span class="ac-mini-tag">${esc(enSafe(si.accountLabel, si.accountLabelEn, "Account"))}</span>`
                              : "";
                          const timerHtml =
                            si.startedAt || typeof si.elapsedSec === "number"
                              ? `<span class="ac-lf-stopwatch mono tabular" ${si.startedAt ? `data-live-elapsed-since="${esc(si.startedAt)}"` : ""}>${esc(formatStopwatchSec(si.elapsedSec))}</span>`
                              : "";
                          return `
                            <div class="ac-lf-slot-row ${si.busy ? "is-busy" : "is-standby"}">
                              <div class="ac-lf-slot-row-main">
                                <span class="ac-lf-slot-pill ${si.busy ? "is-busy" : "is-idle"}">${esc(sLabel)}</span>
                                ${acctTag}
                                <strong class="ac-lf-slot-ep">${esc(epTitle)}</strong>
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
                          ? `<div class="ac-lf-slot-idle-note">${esc(tr(`其余 ${idleRemaining} 个工位空闲待命，上一集做完立即自动接下一集`, `${idleRemaining} remaining slot(s) ready for next episode`))}</div>`
                          : ""
                      }
                    </div>
                  `
                  : `<div class="ac-lf-slot-idle-note">${esc(n.online ? tr(`全部 ${n.totalSlots} 个工位在线待命，等待分派下一集任务`, `All ${n.totalSlots} slots online & ready for next episode`) : tr("当前处于节能休眠，有新配音或重制批次时自动唤醒", "In power-saving standby; wakes automatically when needed"))}</div>`;

              return `
                <article role="button" tabindex="0" class="ac-lf-node-card ${n.online ? "is-online" : "is-offline"} ${isSel ? "is-selected" : ""}" data-lf-node="${esc(n.nodeId)}" aria-pressed="${isSel ? "true" : "false"}">
                  <div class="ac-lf-node-head">
                    <div class="ac-lf-node-title-row">
                      <span class="status-dot status-${n.online ? "operational" : "degraded"}"></span>
                      <strong>${esc(nTitle)}</strong>
                    </div>
                    <span class="badge ${n.busySlots > 0 ? "badge-ok" : "badge-neutral"} tabular">
                      ${esc(
                        n.nodeId === "PUB-03"
                          ? tr("独立挂机在线", "Dedicated Online")
                          : n.online
                            ? tr(`正在忙 ${n.busySlots} / ${n.totalSlots} 工位`, `${n.busySlots} / ${n.totalSlots} slots active`)
                            : tr("休眠待命", "Standby"),
                      )}
                    </span>
                  </div>
                  <div class="ac-lf-node-role">${esc(nRole)}</div>
                  ${slotRowsHtml}
                  <div class="ac-lf-node-vitals tabular">
                    <span>${esc(nTask)}</span>
                    ${gpuPct ? `<span>${esc(gpuPct)}</span>` : ""}
                    ${vramText ? `<span>${esc(vramText)}</span>` : ""}
                    ${thermText ? `<span>${esc(thermText)}</span>` : ""}
                    ${cpuRamText ? `<span>${esc(cpuRamText)}</span>` : ""}
                  </div>
                </article>
              `;
            })
            .join("")}
        </div>
      </section>
    `
      : "";

  // Filter Bar
  const hasFilter = Boolean(activeCat || activeStage || activeNode);
  const filterStripHtml = hasFilter
    ? `
      <div class="ac-scope-banner" style="margin-bottom:14px" role="region" aria-label="${esc(tr("当前筛选条件", "Active Filters"))}">
        <div class="ac-scope-tags">
          <strong>${esc(tr("当前只看：", "Filtering by:"))}</strong>
          ${activeCat ? `<span class="badge badge-ok">${esc(categoryMeta(activeCat as AutoCastLiveFloorCategory).label)}</span>` : ""}
          ${activeStage ? `<span class="badge badge-ok">${esc(friendlyStageName(activeStage))}</span>` : ""}
          ${activeNode ? `<span class="badge badge-ok">${esc(friendlyMachineName(activeNode))}</span>` : ""}
        </div>
        <button type="button" id="ac-lf-clear-filters-btn" class="btn btn-sm">${esc(tr("查看全部剧集", "Show All Episodes"))}</button>
      </div>
    `
    : "";

  const filterEpisode = (ep: AutoCastLiveFloorEpisode): boolean => {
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

  const epInspectorHtml = selectedEp
    ? (() => {
        const sTitle = enSafe(selectedEp.seriesTitle, selectedEp.seriesTitleEn, "Series");
        const eTitle = enSafe(selectedEp.episodeTitle, selectedEp.episodeTitleEn, "Episode");
        const eDetail = enSafe(selectedEp.detail, selectedEp.detailEn, friendlyStageName(selectedEp.stageIndex));
        const mName = friendlyMachineName(selectedEp.nodeId, selectedEp.machineLabel, selectedEp.machineLabelEn);
        const stName = friendlyStageName(selectedEp.stageIndex, selectedEp.stepLabel, selectedEp.stepLabelEn);
        return `
          <div class="ac-ep-inspector" style="margin-bottom:12px" role="region" aria-label="${esc(tr("单集实时详情", "Episode Live Details"))}">
            <div>
              <strong>${esc(sTitle)} ${esc(eTitle)}</strong>
              <div class="ac-kpi-sub" style="margin-top:4px">
                ${esc(tr("当前所处环节：", "Current Step: "))}<strong>${esc(stName)}</strong>
                · ${esc(tr("所在机器：", "Machine: "))}<strong>${esc(mName)}</strong>
                ${typeof selectedEp.qaScore50 === "number" ? ` · ${esc(tr("审片得分：", "QA Score: "))}<strong>${selectedEp.qaScore50.toFixed(1)}/50</strong>` : ""}
                ${typeof selectedEp.shotCount === "number" ? ` · ${esc(tr("分镜数：", "Shots: "))}<strong>${selectedEp.shotCount}</strong>` : ""}
                ${selectedEp.videoSha12 ? ` · ${esc(tr("文件校验码：", "File Hash: "))}<code>${esc(selectedEp.videoSha12)}</code>` : ""}
              </div>
              <div class="ac-kpi-sub" style="margin-top:2px">${esc(eDetail)}</div>
            </div>
            <button type="button" id="ac-lf-close-ep-btn" class="btn btn-sm">${esc(tr("收起详情", "Close"))}</button>
          </div>
        `;
      })()
    : "";

  const renderEpisodeRow = (ep: AutoCastLiveFloorEpisode, isRunningRow: boolean): string => {
    const isSel = state.selectedLiveEpisodeKey === ep.key;
    const cat = categoryMeta(ep.category);
    const acctText = enSafe(ep.accountLabel, ep.accountLabelEn, ep.accountId);
    const sTitle = enSafe(ep.seriesTitle, ep.seriesTitleEn, "Series");
    const eTitle = enSafe(ep.episodeTitle, ep.episodeTitleEn, "Episode");
    const eDetail = enSafe(ep.detail, ep.detailEn, friendlyStageName(ep.stageIndex));
    const mName = friendlyMachineName(ep.nodeId, ep.machineLabel, ep.machineLabelEn);

    const stepsTrackHtml = [1, 2, 3, 4, 5, 6, 7]
      .map((idx) => {
        const cls =
          !isRunningRow && idx <= ep.stageIndex
            ? "is-done"
            : idx < ep.stageIndex
              ? "is-done"
              : idx === ep.stageIndex
                ? "is-current"
                : "is-pending";
        const word = shortStepWord(idx);
        const prefix = cls === "is-done" ? "✓" : cls === "is-current" ? "● " : "";
        return `<span class="ac-lf-step-chip ${cls}" title="${esc(friendlyStageName(idx))}">${esc(`${prefix}${word}`)}</span>`;
      })
      .join("");

    const timeMetaHtml = isRunningRow
      ? `<span class="ac-lf-stopwatch is-live mono tabular" ${ep.startedAt ? `data-live-elapsed-since="${esc(ep.startedAt)}"` : ""}>${esc(formatStopwatchSec(ep.heartbeatAgeSec))}</span>`
      : `<span class="tabular" ${ep.startedAt ? `data-live-ago-since="${esc(ep.startedAt)}"` : ""}>${esc(formatAgoSec(ep.heartbeatAgeSec))}</span>`;

    return `
      <button type="button" class="ac-lf-ep-row ${isRunningRow ? "is-running" : "is-sealed"} ${isSel ? "is-selected" : ""}" data-lf-ep="${esc(ep.key)}">
        <div class="ac-lf-ep-main">
          <div class="ac-lf-ep-title-line">
            <span class="ac-lf-cat-tag ${cat.cls}">${esc(cat.label)}</span>
            <span class="ac-mini-tag">${esc(acctText)}</span>
            <span class="ac-mini-tag is-workshop">${esc(mName)}</span>
            <strong>${esc(sTitle)}</strong>
            <span class="ac-lf-ep-name">${esc(eTitle)}</span>
          </div>
          <div class="ac-lf-ep-sub">${esc(eDetail)}</div>
        </div>
        <div class="ac-lf-ep-right">
          <div class="ac-lf-dots-track">${stepsTrackHtml}</div>
          <div class="ac-lf-ep-meta tabular">
            ${typeof ep.qaScore50 === "number" ? `<span class="is-qa">${esc(tr(`审片 ${ep.qaScore50.toFixed(1)}分`, `QA ${ep.qaScore50.toFixed(1)}`))}</span>` : ""}
            ${timeMetaHtml}
          </div>
        </div>
      </button>
    `;
  };

  // Section 4A: 此时此刻正在做的每一集
  const runningSectionHtml = `
    <section class="section-card ac-lf-section" aria-label="${esc(tr("此时此刻正在做的每一集实时进度单", "Episodes Being Produced Right Now"))}">
      <div class="section-head">
        <div>
          <h2>${esc(tr(`此时此刻正在做的每一集（共 ${filteredRunning.length} 集实时推进中）`, `Episodes Doing Right Now (${filteredRunning.length} Active)`))}</h2>
          <p class="region-subtitle" style="margin:2px 0 0">${esc(tr("直接显示中文系列名、集名、在哪台机器上跑、走到了 7 步里的哪一步，以及本集已运行秒表（每秒实时跳动）", "Shows exact series & episode title, which machine owns it, current step out of 7, and live ticking elapsed stopwatch"))}</p>
        </div>
      </div>
      ${epInspectorHtml}
      <div class="ac-lf-swimlane-list">
        ${
          filteredRunning.length > 0
            ? filteredRunning.map((ep) => renderEpisodeRow(ep, true)).join("")
            : `<div class="ac-lf-slot-idle-note">${esc(hasFilter ? tr("当前筛选条件下暂无正在做的单集，可点击「查看全部剧集」", "No active episodes match this filter") : tr("上一批剧集刚做完入库，正在装载下一批待重做剧集（约几秒内自动开始）", "Previous batch just saved to NAS; loading next episodes within seconds"))}</div>`
        }
      </div>
    </section>
  `;

  // Section 4B: 刚刚做好出炉的成片
  const finishedSectionHtml = `
    <section class="section-card ac-lf-section" aria-label="${esc(tr("刚刚做好存入 NAS 的最新成片流", "Recently Finished Episodes Saved to NAS"))}">
      <div class="section-head">
        <div>
          <h2>${esc(tr(`刚刚做好出炉的成片（最近 ${filteredFinished.length} 集已存入 NAS 片库）`, `Just Finished & Saved to NAS (Latest ${filteredFinished.length} Episodes)`))}</h2>
          <p class="region-subtitle" style="margin:2px 0 0">${esc(tr("每做完一集并通过 50 分审片，会立刻出现在这里：旧帖自动移交 MacBook Pro Core i9 独立发布工作站排队换新片，新片自动排入 00:06 首发日程表", "Every episode that finishes & passes 50pt QA lands here immediately: live notes go to MacBook Pro Core i9 for replacement, new episodes enter the 00:06 schedule"))}</p>
        </div>
      </div>
      <div class="ac-lf-swimlane-list">
        ${
          filteredFinished.length > 0
            ? filteredFinished.map((ep) => renderEpisodeRow(ep, false)).join("")
            : `<div class="ac-kpi-sub" style="padding:10px 0">${esc(tr("暂无匹配的最近完工记录", "No recently finished episodes match this filter"))}</div>`
        }
      </div>
    </section>
  `;

  // Section 5: 各批次任务总进度核对表（清爽大白话底表）
  const filteredPools = lf.workerPools.filter((p: AutoCastLiveFloorWorkerPool) => {
    if (activeCat && p.category !== activeCat) return false;
    if (activeStage && p.currentStageId !== activeStage) return false;
    if (activeNode && p.nodeId !== activeNode) return false;
    return true;
  });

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
            const stLabel = friendlyStageName(p.currentStageId);
            return `
              <tr>
                <td>
                  <strong>${esc(pLabel)}</strong>
                  <div class="ac-kpi-sub">${esc(pDetail)}</div>
                </td>
                <td><span class="ac-lf-cat-tag ${cat.cls}">${esc(cat.label)}</span></td>
                <td>${esc(mName)} · ${esc(tr(`${p.workers} 工位`, `${p.workers} slots`))}</td>
                <td>${esc(stLabel)}</td>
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
    <section class="section-card ac-lf-section" aria-label="${esc(tr("各批次任务总进度核对表", "Batch Task Progress Summary Table"))}">
      <div class="section-head">
        <div>
          <h2>${esc(tr("各批次任务总进度表（后台自动守护 · 断线自动续跑）", "All Task Batches Progress Summary (Auto-Guarded)"))}</h2>
          <p class="region-subtitle" style="margin:2px 0 0">${esc(tr("汇总各条重做、新制与发布后台任务的整体完工比例；即使机器重启或网络抖动也会从断点自动续跑", "Overall completion ratio across all remake, new series, and publishing tasks with automatic crash/reboot recovery"))}</p>
        </div>
      </div>
      <div class="ac-table-wrap">
        <table class="ac-table">
          <thead>
            <tr>
              <th>${esc(tr("任务批次 / 当前进展", "Task Batch / Current Progress"))}</th>
              <th>${esc(tr("任务类型", "Type"))}</th>
              <th>${esc(tr("所在机器 / 并行工位", "Machine / Slots"))}</th>
              <th>${esc(tr("所处环节", "Current Step"))}</th>
              <th>${esc(tr("已做好 / 总集数", "Completed / Total"))}</th>
              <th>${esc(tr("当前状态", "Status"))}</th>
              <th class="num">${esc(tr("最近更新", "Last Update"))}</th>
            </tr>
          </thead>
          <tbody>${poolsRowsHtml}</tbody>
        </table>
      </div>
    </section>
  `;


  // Proactive Milestone & Anomaly Alert Center
  const alertsList: AutoCastLiveFloorAlert[] = lf.alerts ?? [];
  const alertsOn = Boolean(state.liveAlertsEnabled);
  const alertSectionHtml = `
    <section class="ac-lf-alert-bar" aria-label="${esc(tr("完工播报与发布异常主动提醒", "Completion Milestones & Publish Health Alerts"))}">
      <div class="ac-lf-alert-items">
        ${
          alertsList.length > 0
            ? alertsList
                .map((a) => {
                  const lvl = a.level || "ok";
                  const aTitle = enSafe(a.title, a.titleEn, "Status Update");
                  const aDetail = enSafe(a.detail, a.detailEn, "");
                  const tagText =
                    lvl === "critical"
                      ? tr("紧急异常", "CRITICAL")
                      : lvl === "warn"
                        ? tr("需留意", "ATTENTION")
                        : lvl === "milestone"
                          ? tr("完工播报", "MILESTONE")
                          : tr("巡检正常", "HEALTHY");
                  return `
                    <div class="ac-lf-alert-item is-${esc(lvl)}">
                      <span class="ac-lf-alert-badge is-${esc(lvl)}">${esc(tagText)}</span>
                      <div class="ac-lf-alert-copy">
                        <strong>${esc(aTitle)}</strong>
                        ${aDetail ? `<span>${esc(aDetail)}</span>` : ""}
                      </div>
                    </div>
                  `;
                })
                .join("")
            : `<div class="ac-lf-alert-item is-ok"><span class="ac-lf-alert-badge is-ok">${esc(tr("巡检正常", "HEALTHY"))}</span><div class="ac-lf-alert-copy"><strong>${esc(tr("全工作站流水线与独立发布工作站运行平稳", "All workstations and publish queues operating normally"))}</strong></div></div>`
        }
      </div>
      <div class="ac-lf-alert-actions">
        <button type="button" id="ac-lf-toggle-alerts-btn" class="btn btn-sm ${alertsOn ? "is-active-alert-btn" : ""}" aria-pressed="${alertsOn ? "true" : "false"}">
          ${esc(alertsOn ? tr("桌面与提示音提醒：已开启", "Desktop & Sound Alerts: ON") : tr("开启完工与异常桌面提醒", "Enable Completion & Issue Alerts"))}
        </button>
        <button type="button" id="ac-lf-test-alert-btn" class="btn btn-sm">
          ${esc(tr("发送测试提醒", "Test Alert"))}
        </button>
      </div>
    </section>
  `;

  // Dual Schedule Section: Premiere Daily-50 Schedule + In-Place Replacement Waves Schedule
  const premRows: AutoCastLiveFloorPremiereDay[] = lf.premiereSchedule ?? [];
  const inplaceWaves: AutoCastLiveFloorInPlaceWave[] = lf.inPlaceSchedule ?? [];
  const schedAcctFilter = state.liveScheduleAccountFilter || "";
  const filteredPremRows = schedAcctFilter
    ? premRows.filter((r) => r.accountId === schedAcctFilter)
    : premRows;
  const taPremCount = premRows.filter((r) => r.accountId === "traveling-anthropologist").reduce((acc, r) => acc + r.episodeCount, 0);
  const dmPremCount = premRows.filter((r) => r.accountId === "dr-mie").reduce((acc, r) => acc + r.episodeCount, 0);
  const totalPremCount = taPremCount + dmPremCount;

  const premiereScheduleHtml =
    premRows.length > 0
      ? `
      <section class="section-card ac-lf-section" aria-label="${esc(tr("新片首发每日排期表", "Daily Premiere Schedule Table"))}">
        <div class="section-head ac-lf-sched-head">
          <div>
            <h2>${esc(tr(`新片首发每日排期表（共 ${totalPremCount} 集 · 按每账号每天 50 条上限自动连发）`, `New Episode Premiere Daily Schedule (${totalPremCount} Queued · 50/Day Cap per Account)`))}</h2>
            <p class="region-subtitle" style="margin:2px 0 0">${esc(tr("由 MacBook Pro Core i9 独立发布工作站每天 00:06:30 自动开闸发布；点击任意一天可展开当天全部系列剧单构成", "Dispatched automatically at 00:06:30 CST daily by MacBook Pro Core i9 Publish Workstation; click any row to expand full series breakdown"))}</p>
          </div>
          <div class="ac-lf-sched-toolbar" role="tablist" aria-label="${esc(tr("按账号筛选排期", "Filter schedule by account"))}">
            <button type="button" class="btn btn-sm ${schedAcctFilter === "" ? "is-active-filter" : ""}" data-lf-sched-acct="">
              ${esc(tr(`全部双账号 (${totalPremCount}集)`, `All Accounts (${totalPremCount})`))}
            </button>
            <button type="button" class="btn btn-sm ${schedAcctFilter === "traveling-anthropologist" ? "is-active-filter" : ""}" data-lf-sched-acct="traveling-anthropologist">
              ${esc(tr(`旅行中的人类学家 (${taPremCount}集)`, `Anthropologist (${taPremCount})`))}
            </button>
            <button type="button" class="btn btn-sm ${schedAcctFilter === "dr-mie" ? "is-active-filter" : ""}" data-lf-sched-acct="dr-mie">
              ${esc(tr(`Dr.咩 (${dmPremCount}集)`, `Dr. Mie (${dmPremCount})`))}
            </button>
          </div>
        </div>
        <div class="ac-table-wrap">
          <table class="ac-table">
            <thead>
              <tr>
                <th>${esc(tr("发布日期与时间窗", "Publish Date & Window"))}</th>
                <th>${esc(tr("发布账号", "Account"))}</th>
                <th>${esc(tr("当日排发 / 累计排空", "Daily Batch / Cumulative"))}</th>
                <th>${esc(tr("当日涵盖系列构成（点击展开全部）", "Series Included (Click to Expand)"))}</th>
                <th>${esc(tr("当日首条与收尾剧名", "First & Last Episode of Day"))}</th>
              </tr>
            </thead>
            <tbody>
              ${filteredPremRows
                .map((row) => {
                  const isExp = state.expandedScheduleDayKey === row.dayKey;
                  const dLabel = enSafe(row.dateLabel, row.dateLabelEn, row.isoDate);
                  const aLabel = enSafe(row.accountLabel, row.accountLabelEn, row.accountId);
                  const sSum = enSafe(row.seriesSummary, row.seriesSummaryEn, "");
                  const fEp = enSafe(row.firstEpisodeTitle, row.firstEpisodeTitleEn, "");
                  const lEp = enSafe(row.lastEpisodeTitle, row.lastEpisodeTitleEn, "");
                  const pct = row.accountTotalQueued > 0 ? Math.min(100, Math.round((row.cumulativeAfter / row.accountTotalQueued) * 100)) : 100;
                  const pillsRaw = getUiLocale() === "en" ? (row.seriesBreakdownEn ?? row.seriesBreakdown ?? []) : (row.seriesBreakdown ?? []);
                  const pills = pillsRaw.filter((x) => (getUiLocale() === "en" ? !CJK_RE.test(x) : Boolean(x)));
                  const expRow = isExp && pills.length > 0
                    ? `<tr class="ac-lf-sched-expand-row"><td colspan="5"><div class="ac-lf-sched-pills"><strong>${esc(tr("当日完整系列清单：", "Full Series Breakdown:"))}</strong>${pills.map((p) => `<span class="ac-mini-tag">${esc(p)}</span>`).join("")}</div></td></tr>`
                    : "";
                  return `
                    <tr class="ac-lf-sched-row ${row.dayOffset === 0 ? "is-tonight" : ""} ${isExp ? "is-expanded" : ""}" data-lf-sched-day="${esc(row.dayKey)}" tabindex="0" role="button" aria-expanded="${isExp ? "true" : "false"}">
                      <td style="white-space:nowrap">
                        <strong>${esc(dLabel)}</strong>
                      </td>
                      <td style="white-space:nowrap"><span class="ac-mini-tag">${esc(aLabel)}</span></td>
                      <td style="min-width:145px">
                        <div class="tabular" style="font-size:12px;font-weight:700">${esc(tr(`当日 ${row.episodeCount} 集`, `${row.episodeCount} eps`))} <span style="font-weight:400;opacity:0.78">(${row.cumulativeAfter}/${row.accountTotalQueued})</span></div>
                        <div class="ac-progress-track" style="margin-top:4px">
                          <div class="ac-progress-seg ac-seg-verified" style="width:${pct}%"></div>
                        </div>
                      </td>
                      <td>
                        <div>${esc(sSum)}</div>
                      </td>
                      <td>
                        <div class="ac-kpi-sub"><strong>${esc(tr("首条：", "First: "))}</strong>${esc(fEp)}</div>
                        ${row.episodeCount > 1 ? `<div class="ac-kpi-sub" style="margin-top:2px"><strong>${esc(tr("末条：", "Last: "))}</strong>${esc(lEp)}</div>` : ""}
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

  const inPlaceScheduleHtml =
    inplaceWaves.length > 0
      ? `
      <section class="section-card ac-lf-section" aria-label="${esc(tr("已发旧帖原位换新排期表", "In-Place Note Replacement Schedule Table"))}">
        <div class="section-head">
          <div>
            <h2>${esc(tr("已发旧帖原位换新排期表（不删旧帖 · 保留原有全部点赞收藏与评论）", "In-Place Note Replacement Schedule (Preserves Existing Likes, Saves & Comments)"))}</h2>
            <p class="region-subtitle" style="margin:2px 0 0">${esc(tr("按「现成图文池 → 英文发音修订 → 早期 7 季国语重配音 → 已上线视频立体剪纸升级 → 剩余图文收官」五波次自动推进；绿色代表已换完，琥珀色代表新片已在 NAS 备好待换", "Advances automatically across 5 waves; green shows swapped live notes, amber shows upgraded masters already ready on NAS awaiting swap"))}</p>
          </div>
        </div>
        <div class="ac-table-wrap">
          <table class="ac-table">
            <thead>
              <tr>
                <th>${esc(tr("换新波次与涵盖系列", "Replacement Wave & Series Scope"))}</th>
                <th>${esc(tr("所属账号 / 形态", "Account / Media"))}</th>
                <th>${esc(tr("已换好 + NAS 现成待换 / 总数", "Swapped + Ready on NAS / Total"))}</th>
                <th>${esc(tr("当前进展", "Status"))}</th>
                <th>${esc(tr("执行工作站与预计完成时间", "Workstation & Est. Finish"))}</th>
              </tr>
            </thead>
            <tbody>
              ${inplaceWaves
                .map((w) => {
                  const wTitle = enSafe(w.waveTitle, w.waveTitleEn, w.waveId);
                  const wSum = enSafe(w.seriesSummary, w.seriesSummaryEn, "");
                  const aLab = enSafe(w.accountLabel, w.accountLabelEn, "");
                  const mLab = enSafe(w.mediaLabel, w.mediaLabelEn, "");
                  const stLab = enSafe(w.statusLabel, w.statusLabelEn, w.status);
                  const macLab = enSafe(w.machineLabel, w.machineLabelEn, "");
                  const etaLab = enSafe(w.etaLabel, w.etaLabelEn, "");
                  const donePct = w.total > 0 ? Math.min(100, (w.completed / w.total) * 100) : 0;
                  const readyPct = w.total > 0 ? Math.min(100 - donePct, (w.readyOnVault / w.total) * 100) : 0;
                  const badgeCls = w.status === "swapping_now" || w.status === "producing_and_swapping" ? "badge-ok" : "badge-neutral";
                  return `
                    <tr>
                      <td>
                        <strong>${esc(wTitle)}</strong>
                        <div class="ac-kpi-sub" style="margin-top:2px">${esc(wSum)}</div>
                      </td>
                      <td style="white-space:nowrap">
                        <span class="ac-mini-tag">${esc(aLab)}</span>
                        <span class="ac-mini-tag is-workshop" style="margin-left:4px">${esc(mLab)}</span>
                      </td>
                      <td style="min-width:175px">
                        <div class="tabular" style="font-size:12px;font-weight:600">
                          ${esc(tr(`已换 ${w.completed} + 现成 ${w.readyOnVault} / 共 ${w.total}`, `${w.completed} done + ${w.readyOnVault} ready / ${w.total}`))}
                        </div>
                        <div class="ac-progress-track" style="margin-top:4px;display:flex">
                          <div class="ac-progress-seg ac-seg-verified" style="width:${donePct.toFixed(1)}%"></div>
                          <div class="ac-progress-seg ac-seg-ready" style="width:${readyPct.toFixed(1)}%"></div>
                        </div>
                      </td>
                      <td style="white-space:nowrap"><span class="badge ${badgeCls}">${esc(stLab)}</span></td>
                      <td>
                        <div style="font-size:12.5px;font-weight:600">${esc(etaLab)}</div>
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

  return [
    guardianStripHtml,
    alertSectionHtml,
    workloadsHtml,
    conveyorSectionHtml,
    nodesSectionHtml,
    premiereScheduleHtml,
    inPlaceScheduleHtml,
    filterStripHtml,
    runningSectionHtml,
    finishedSectionHtml,
    poolsSectionHtml,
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

  root.querySelectorAll<HTMLButtonElement>("[data-lf-sched-acct]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const acct = btn.dataset.lfSchedAcct || "";
      state.liveScheduleAccountFilter = acct || null;
      callbacks.onStateChange();
    });
  });

  root.querySelectorAll<HTMLElement>("[data-lf-sched-day]").forEach((row) => {
    const toggleDay = () => {
      const key = row.dataset.lfSchedDay || null;
      state.expandedScheduleDayKey = state.expandedScheduleDayKey === key ? null : key;
      callbacks.onStateChange();
    };
    row.addEventListener("click", toggleDay);
    row.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        toggleDay();
      }
    });
  });

  root.querySelector<HTMLButtonElement>("#ac-lf-toggle-alerts-btn")?.addEventListener("click", () => {
    const next = !state.liveAlertsEnabled;
    state.liveAlertsEnabled = next;
    try {
      localStorage.setItem("opl-autocast-live-alerts", next ? "1" : "0");
    } catch {
      // Ignore storage quota errors
    }
    if (next && typeof window !== "undefined" && "Notification" in window && Notification.permission === "default") {
      void Notification.requestPermission();
    }
    callbacks.onStateChange();
  });

  root.querySelector<HTMLButtonElement>("#ac-lf-test-alert-btn")?.addEventListener("click", (ev) => {
    const btn = ev.currentTarget as HTMLButtonElement;
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("opl-autocast-test-chime"));
    }
    void callbacks.onTestAlert(btn);
  });
}
