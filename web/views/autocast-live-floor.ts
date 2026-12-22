import type {
  AutoCastLiveFloorAlert,
  AutoCastLiveFloorCategory,
  AutoCastLiveFloorEpisode,
  AutoCastLiveFloorInPlaceWave,
  AutoCastLiveFloorNode,
  AutoCastLiveFloorPremiereDay,
  AutoCastLiveFloorSlotItem,
  AutoCastLiveFloorStage,
  AutoCastLiveFloorWorkerPool,
  AutoCastStoredLiveFloorSnapshot,
  AutoCastV3DashboardSnapshot,
  AutoCastView,
} from "../../src/types.ts";
import { esc, fmtLocalTime } from "../shared/format.ts";
import { getUiLocale, tr } from "../shared/i18n.ts";
import type { AutoCastPageState, AutoCastRenderCallbacks } from "./autocast.ts";

const CJK_RE = /[\u4e00-\u9fff]/;
const DEFAULT_FINISHED_LIMIT = 6;

const INFO_ICON_SVG = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="6.35"/><path d="M8 7.2v4.1"/><circle cx="8" cy="4.75" r="0.6" fill="currentColor" stroke="none"/></svg>`;

function infoTipHtml(title: string, lines: Array<string | null | undefined>): string {
  const cleanLines = lines.map((x) => (x || "").trim()).filter(Boolean);
  if (cleanLines.length === 0) return "";
  const body = cleanLines.join("\n");
  return `<span class="ac-info-btn" role="button" tabindex="0" aria-label="${esc(title || tr("查看说明", "Details"))}" data-tip-title="${esc(title)}" data-tip-body="${esc(body)}">${INFO_ICON_SVG}</span>`;
}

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
      return tr("RTX 4090 · 主力算力工作站", "RTX 4090 · Primary GPU Workstation");
    case "WS-3090":
      return tr("RTX 3090 · 协同算力工作站", "RTX 3090 · Co-Compute Workstation");
    case "WS-M4MAX":
      return tr("MacBook Pro M4 Max · 便携算力工作站", "MacBook Pro M4 Max · Portable Workstation");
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
      return { label: tr("笔记换新", "Note Swap"), cls: "is-cat-inplace" };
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
    case "standby_sleep":
      return { label: tr("在线待命", "Standby"), cls: "badge-ok" };
    case "paused_gaming":
      return { label: tr("游戏避让", "Gaming Yield"), cls: "badge-neutral" };
    case "waiting_vault":
      return { label: tr("等待 NAS", "Waiting NAS"), cls: "badge-warn" };
    case "backoff":
      return { label: tr("自动续跑中", "Auto-Resuming"), cls: "badge-warn" };
    case "stalled_circuit_open":
      return { label: tr("熔断待排查", "Circuit Open"), cls: "badge-bad" };
    case "blocked_untracked_tmp_script":
      return { label: tr("拦截临时脚本", "Blocked tmp"), cls: "badge-bad" };
    default:
      return { label: tr("休眠", "Sleeping"), cls: "badge-bad" };
  }
}

function compactEtaText(raw: string): string {
  const s = (raw || "").trim();
  if (!s) return "";
  const parenMatch = /\uff08([^\uff09]*?(?:12-|11-|01-|\d{1,2}:\d{2})[^\uff09]*)\uff09/.exec(s);
  if (parenMatch?.[1]) {
    return parenMatch[1].trim();
  }
  const enEstMatch = /\((est\.[^)]+)\)/i.exec(s);
  if (enEstMatch?.[1]) {
    return enEstMatch[1].replace(/^est\./i, "Est.").trim();
  }
  if (s.includes("MacBook Pro Core i9") && s.includes("\uff0c")) {
    const tail = s.split("\uff0c").pop()?.trim() || "";
    if (tail) return tail.replace("MacBook Pro Core i9 ", "");
  }
  if (s.includes(" · MacBook Pro Core i9 ")) {
    const tail = s.split(" · MacBook Pro Core i9 ").pop()?.trim() || "";
    if (tail) return tail.charAt(0).toUpperCase() + tail.slice(1);
  }
  return s;
}

function stripRedundantAlertPrefix(title: string): string {
  if (getUiLocale() === "en") {
    return title.replace(/^Milestone Reached:\s*/i, "").trim();
  }
  return title
    .replace(/^(?:\u5b8c\u5de5\u64ad\u62a5|\u7d27\u6025\u5f02\u5e38|\u9700\u7559\u610f|\u5de1\u68c0\u6b63\u5e38)[\uff1a:]\s*/, "")
    .trim();
}

function compactDisplayTitle(raw: string): string {
  if (getUiLocale() === "en") return raw.trim();
  return raw
    .replace(/\uff08\u7acb\u4f53\u526a\u7eb8\u7248\uff09/g, "")
    .replace(/\(\u7acb\u4f53\u526a\u7eb8\u7248\)/g, "")
    .trim();
}

function compactFinishedDetail(detail: string, hasNote: boolean): string {
  const s = (detail || "").trim();
  if (!s) return "";
  if (getUiLocale() === "en") {
    if (s.length > 56 && s.includes("50pt QA")) {
      return hasNote
        ? "50pt QA passed · Queued for in-place note swap"
        : "50pt QA passed · Queued for 00:06 premiere";
    }
    return s;
  }
  if ((s.length > 34 && s.includes("NAS")) || s.includes("保留原点赞收藏")) {
    return hasNote
      ? tr("审片通过 · 已移交发布工作站排队原位换新", "50pt QA passed · Queued for in-place swap")
      : tr("审片通过 · 已存入 NAS 排入 00:06 首发队列", "50pt QA passed · Queued for 00:06 premiere");
  }
  return s;
}

function normalizeSubItemRows(rawRows: string[]): Array<{ k: string; v: string; full: string; isTitle?: boolean }> {
  const expanded: string[] = [];
  for (const raw of rawRows) {
    const line = raw.trim();
    if (!line) continue;
    if (line.includes(" · Dr.") && (line.match(/[\uff1a:]/g) ?? []).length >= 2) {
      for (const seg of line.split(" · ")) {
        if (seg.trim()) expanded.push(seg.trim());
      }
    } else {
      expanded.push(line);
    }
  }

  return expanded.slice(0, 3).map((full) => {
    const sepMatch = /\uff1a\s*|:\s+/.exec(full);
    if (!sepMatch || sepMatch.index <= 0) {
      return { k: full, v: "", full };
    }
    let k = full.slice(0, sepMatch.index).trim();
    let v = full.slice(sepMatch.index + sepMatch[0].length).trim();

    if (getUiLocale() === "en") {
      k = k.replace(/\s*\d[\d,]*[- ]*ep(?:s)?\s*(?:\([^)]*\)|video remake|visual & cutout upgrade\s*(?:\([^)]*\))?)?/gi, "").trim();
    } else if (getUiLocale() !== "en") {
      k = k
        .replace(/\s*\d[\d,]*\s*(?:\u96c6|\u7bc7)\s*(?:\uff08[^)\uff09]*\uff09)?/g, "")
        .replace(/(?:\u753b\u9762\u4e0e\u526a\u7eb8\u5347\u7ea7|\u753b\u9762\u91cd\u505a|\u65b0\u4e13\u9898|\u7b14\u8bb0\u6362\u65b0|\u6362\u65b0)/g, "")
        .trim();
    }

    const isTitle = k.includes("00:06") || v.includes("\u300a");
    if (!isTitle) {
      if (getUiLocale() === "en") {
        const hasZeroLeft = /\(\s*0\s*left\s*\)/i.test(v) || v.includes("✓");
        v = v
          .replace(/\s*\(\s*0\s*left\s*\)/gi, "")
          .replace(/\b(?:episodes\s+finished\s*&\s*queued|finished\s*&\s*queued|done|swapped)\b/gi, "")
          .replace(/\s+/g, " ")
          .replace(/\s*✓/g, "")
          .trim();
        if (hasZeroLeft && v) v = `${v} ✓`;
      } else if (getUiLocale() !== "en") {
        const hasZeroLeft = /\uff08\s*\u5269\s*0\s*(?:\u96c6|\u7bc7)\s*\uff09/.test(v) || v.includes("✓");
        v = v
          .replace(/^(?:\u5df2\u505a\u597d|\u5df2\u6362\u597d)\s*/, "")
          .replace(/\s*\uff08\s*\u5269\s*0\s*(?:\u96c6|\u7bc7)\s*\uff09/g, "")
          .replace(/\u5df2\u5168\u90e8\u505a\u597d\u5e76\u6392\u5165\u9996\u53d1\u961f\u5217/g, "")
          .replace(/\s*✓/g, "")
          .trim();
        if (hasZeroLeft && v) v = `${v} ✓`;
      }
    } else if (getUiLocale() !== "en") {
      v = compactDisplayTitle(v);
    }

    return { k, v, full, isTitle };
  });
}

function renderSubItemsList(
  zhItems?: string[],
  enItems?: string[],
  fallbackZh?: string[],
  fallbackEn?: string[],
): string {
  const zhSrc = zhItems && zhItems.length > 0 ? zhItems : fallbackZh;
  const enSrc = enItems && enItems.length > 0 ? enItems : fallbackEn;
  const list = getUiLocale() === "en" ? (enSrc && enSrc.length > 0 ? enSrc : zhSrc) : zhSrc;
  if (!list || list.length === 0) return `<ul class="ac-lf-subitems"></ul>`;
  const safeRows = list.filter((line) => (getUiLocale() === "en" ? !CJK_RE.test(line) : Boolean(line)));
  if (safeRows.length === 0) return `<ul class="ac-lf-subitems"></ul>`;

  const rows = normalizeSubItemRows(safeRows);
  return `<ul class="ac-lf-subitems">${rows
    .map((r) =>
      r.v
        ? `<li class="ac-lf-subrow" data-tip-body="${esc(r.full)}"><span class="ac-lf-sub-k ${r.isTitle ? "is-title-key" : ""}">${esc(r.k)}</span><span class="ac-lf-sub-v tabular ${r.isTitle ? "is-title" : ""}">${esc(r.v)}</span></li>`
        : `<li class="ac-lf-subrow" data-tip-body="${esc(r.full)}"><span class="ac-lf-sub-k">${esc(r.k)}</span></li>`,
    )
    .join("")}</ul>`;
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
        etaLabel: tr("等待实时流接入", "Awaiting live stream"),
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
        etaLabel: tr("后台按高流量优先持续替换中", "Swapping high-traffic notes in background"),
        etaLabelEn: "Swapping high-traffic notes in background",
        note: tr("不删旧帖，保留原笔记点赞收藏与评论，后台直接替换为高清新版", "Keeps likes, saves & comments while replacing video or images in place"),
        noteEn: "Keeps likes, saves & comments while replacing video or images in place",
      },
      newPublish: {
        totalQueued: f.stagedPendingPublishEpisodes + f.localOnlyEpisodes,
        dailyQuotaPerAccount: 50,
        activeAccounts: Math.max(ac.matrix?.accounts.length ?? 1, 1),
        nextWindowLabel: tr("每天 00:06 自动连发 · 单号上限 50 条", "00:06 daily auto-publish · 50/day cap"),
        nextWindowLabelEn: "00:06 daily auto-publish · 50/day cap",
      },
    },
    stages: [
      { id: "S1", index: 1, name: tr("① 准备剧本分镜", "1 · Prep Storyboard"), nameEn: "1 · Prep Storyboard", activeCount: 0, completedToday: 0, capacitySlots: 6, detail: tr("解包五幕剧本与剪纸角色", "Prepare 5-act script & cutouts"), detailEn: "Prepare 5-act script & cutouts" },
      { id: "S2", index: 2, name: tr("② AI 配音生成", "2 · AI Voiceover"), nameEn: "2 · AI Voiceover", activeCount: 0, completedToday: 0, capacitySlots: 4, detail: tr("双显卡生成自然人声配音", "Generate natural AI voiceover"), detailEn: "Generate natural AI voiceover" },
      { id: "S3", index: 3, name: tr("③ 配乐与加字幕", "3 · Music & Subtitles"), nameEn: "3 · Music & Subtitles", activeCount: 0, completedToday: 0, capacitySlots: 6, detail: tr("混音配乐与词级双语字幕", "Mix music & bilingual subtitles"), detailEn: "Mix music & bilingual subtitles" },
      { id: "S4", index: 4, name: tr("④ 渲染动画画面", "4 · Render Animation"), nameEn: "4 · Render Animation", activeCount: 0, completedToday: 0, capacitySlots: 13, detail: tr("多工作站并行渲染 24fps 画面", "Multi-workstation 24fps render"), detailEn: "Multi-workstation 24fps render" },
      { id: "S5", index: 5, name: tr("⑤ 画面动作审片", "5 · Quality Check"), nameEn: "5 · Quality Check", activeCount: 0, completedToday: 0, capacitySlots: 4, detail: tr("检查画面动作与字幕边界", "Verify motion & subtitle bounds"), detailEn: "Verify motion & subtitle bounds" },
      { id: "S6", index: 6, name: tr("⑥ 存入 NAS 片库", "6 · Save to NAS"), nameEn: "6 · Save to NAS", activeCount: 0, completedToday: f.sealedEpisodes, capacitySlots: 4, detail: tr("写入 NAS 共享片库并校验", "Save finished video to NAS"), detailEn: "Save finished video to NAS" },
      { id: "S7", index: 7, name: tr("⑦ 上传/替换小红书", "7 · Publish / Replace"), nameEn: "7 · Publish / Replace", activeCount: runnerBusy ? 1 : 0, completedToday: f.liveTotalEpisodes, capacitySlots: 3, detail: tr("独立发布工作站后台操作", "Dedicated publish Mac dispatch"), detailEn: "Dedicated publish Mac dispatch" },
    ],
    nodes: [],
    workerPools: [],
    activeEpisodes: [],
  };
}

function isVoiceSlotItem(si: AutoCastLiveFloorSlotItem): boolean {
  const zh = (si.slotLabel || "").trim();
  const en = (si.slotLabelEn || "").trim().toLowerCase();
  return zh.startsWith("\u914d\u97f3") || en.startsWith("voice");
}

function buildV3StatePlanePanelHtml(v3: AutoCastV3DashboardSnapshot | undefined): string {
  if (!v3 || !v3.conservation_check) return "";
  const cc = v3.conservation_check;
  const tp = v3.throughput;
  const warmupEntries = Object.entries(v3.warmup_status || {});
  const primaryWarmup = warmupEntries[0]?.[1] ?? null;
  const qCount = cc.quarantined_count;

  const acctChips = Object.values(v3.accounts || {})
    .map(
      (a) =>
        `<span class="ac-arch-chip ${a.conservation_ok ? "is-healthy" : "is-warn"} tabular">` +
        `${esc(a.account_id)}: ${a.aligned_count}/${a.total_active} ${esc(tr("已对齐", "aligned"))}` +
        ` (${esc(tr("库待算", "vault"))} ${a.vault_pending_count} · ${esc(tr("待同步", "live"))} ${a.live_pending_count})</span>`,
    )
    .join("");

  const bnChips = (v3.bottlenecks || [])
    .slice(0, 6)
    .map(
      (b) =>
        `<span class="ac-arch-chip ${b.level === "critical" ? "is-warn" : "is-warn"} tabular" data-tip-body="${esc(enSafe(b.detail, b.detail_en, b.detail))}">` +
        `${esc(tr("瓶颈", "Bottleneck"))}: ${esc(enSafe(b.title, b.title_en, b.code))}</span>`,
    )
    .join("");

  return `
    <section class="ac-lf-v3-conservation-card" aria-label="${esc(tr("V3 单一状态面守恒与吞吐遥测", "V3 Unified State Plane Conservation & Throughput"))}">
      <div class="ac-lf-strip-left">
        <span class="ac-arch-chip ${v3.invariants_ok ? "is-healthy" : "is-warn"} tabular">
          ${esc(
            v3.invariants_ok
              ? tr(
                  `V3 守恒恒等 · ${cc.aligned_count} 对齐 + ${cc.vault_pending_count} 库待算 + ${cc.live_pending_count} 平台待同步 + ${cc.quarantined_count} 隔离 = ${cc.total_active}`,
                  `V3 Conserved · ${cc.aligned_count} aligned + ${cc.vault_pending_count} vault + ${cc.live_pending_count} live + ${cc.quarantined_count} quarantined = ${cc.total_active}`,
                )
              : tr("V3 守恒不变量异常!", "V3 Invariant Drift!"),
          )}
        </span>
        <span class="ac-arch-chip is-healthy tabular">
          ${esc(
            tr(
              `吞吐率 ${tp.ep_per_hour} 集/小时（近 ${tp.window_min}m 落盘 ${tp.committed_stages} · 发布回执 ${tp.published_acks}）`,
              `Throughput ${tp.ep_per_hour} ep/h (${tp.window_min}m commits ${tp.committed_stages} · acks ${tp.published_acks})`,
            ),
          )}
        </span>
        <span class="ac-arch-chip ${qCount === 0 ? "is-healthy" : "is-warn"} tabular">
          ${esc(qCount === 0 ? tr("隔离区 0 集", "Quarantine 0") : tr(`隔离区 ${qCount} 集`, `Quarantined ${qCount}`))}
        </span>
        ${
          primaryWarmup
            ? `<span class="ac-arch-chip ${primaryWarmup.ready_for_d3_unlock ? "is-healthy" : "is-warn"} tabular">
                ${esc(
                  tr(
                    `首发储备 ${primaryWarmup.vault_sealed_ready}/${primaryWarmup.total_reserve} (${primaryWarmup.target_unlock_date || "D3"})`,
                    `Launch Reserve ${primaryWarmup.vault_sealed_ready}/${primaryWarmup.total_reserve} (${primaryWarmup.target_unlock_date || "D3"})`,
                  ),
                )}
              </span>`
            : ""
        }
      </div>
      <div class="ac-lf-strip-left" style="margin-top:6px;">
        ${acctChips}
      </div>
      ${bnChips ? `<div class="ac-lf-strip-left" style="margin-top:6px;">${bnChips}</div>` : ""}
    </section>
  `;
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
                : tr("V3 状态中枢在线", "V3 State Hub Online")
              : tr("守护待启动", "Guardian Standby"),
          )}
          ${g.online ? infoTipHtml(tr("后台守护运行状态", "Auto-Resume Guardian"), guardianTipLines) : ""}
        </span>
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
        <nav class="ac-lf-jump-pills" aria-label="${esc(tr("三屏分区跳转", "Three-Zone Jump"))}">
          <button type="button" class="ac-lf-jump-btn" data-lf-jump="ac-lf-zone-overview">${esc(tr("① 今日总账", "1 · Ledgers"))}</button>
          <button type="button" class="ac-lf-jump-btn" data-lf-jump="ac-lf-zone-workshop">${esc(tr("② 实时车间", "2 · Live Floor"))}</button>
          <button type="button" class="ac-lf-jump-btn" data-lf-jump="ac-lf-zone-handoff">${esc(tr("③ 交接排期", "3 · Schedules"))}</button>
        </nav>
        <span class="ac-lf-clock">${esc(tr("更新：", "Updated: "))}${fmtLocalTime(lf.collectedAt)}</span>
        ${
          syncSec !== null && transport !== "local_sse"
            ? `<span class="badge ${syncSec <= 20 ? "badge-ok" : "badge-neutral"}">${esc(formatAgoSec(syncSec))}</span>`
            : ""
        }
      </div>
    </section>
  `;

  const v3PanelHtml = buildV3StatePlanePanelHtml(lf.v3Snapshot);

  // Proactive Milestone & Anomaly Alert Center (Zone 1)
  const v3FallbackAlerts: AutoCastLiveFloorAlert[] =
    Array.isArray(lf.v3Snapshot?.alerts) && lf.v3Snapshot!.alerts!.length > 0
      ? lf.v3Snapshot!.alerts!.map((a) => ({
          id: a.code,
          level: a.level === "critical" ? "critical" : a.level === "warn" ? "warn" : "ok",
          title: a.title,
          ...(a.title_en ? { titleEn: a.title_en } : {}),
          detail: a.detail,
          ...(a.detail_en ? { detailEn: a.detail_en } : {}),
        }))
      : [];
  const alertsList: AutoCastLiveFloorAlert[] =
    lf.alerts && lf.alerts.length > 0 ? lf.alerts : v3FallbackAlerts;
  const alertsOn = Boolean(state.liveAlertsEnabled);
  const alertSectionHtml = `
    <section class="ac-lf-alert-bar" aria-label="${esc(tr("完工播报与发布异常主动提醒", "Completion Milestones & Publish Health Alerts"))}">
      <div class="ac-lf-alert-items">
        ${
          alertsList.length > 0
            ? alertsList
                .map((a) => {
                  const lvl = a.level || "ok";
                  const aTitle = stripRedundantAlertPrefix(enSafe(a.title, a.titleEn, "Status Update"));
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
          ${esc(alertsOn ? tr("桌面提醒：已开启", "Alerts: ON") : tr("开启桌面提醒", "Enable Alerts"))}
        </button>
        <button type="button" id="ac-lf-test-alert-btn" class="btn btn-sm">
          ${esc(tr("测试提醒", "Test Alert"))}
        </button>
      </div>
    </section>
  `;

  // Zone 1: 4 Master Workload Cards — 5-Row Subgrid Pixel-Aligned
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
            <span class="ac-lf-title-text">${esc(tr("1 · 旧片升级重做", "1 · Legacy Video Remakes"))}</span>
            ${infoTipHtml(tr("旧片升级重做说明", "Video & Voice Remake Scope"), [remakeReason, remakeEtaFull])}
          </span>
          <span class="badge ${wl.remake.inFlight > 0 ? "badge-ok" : "badge-neutral"}">${esc(wl.remake.inFlight > 0 ? tr(`制作中 ${wl.remake.inFlight} 集`, `${wl.remake.inFlight} active`) : tr("批次扫描", "Scanning"))}</span>
        </div>
        <div class="ac-lf-kpi-row tabular">
          <span class="ac-lf-kpi-main">${esc(tr(`还剩 ${wl.remake.remaining} 集`, `${wl.remake.remaining} left`))}</span>
          <span class="ac-lf-kpi-sub">${esc(tr(`已完成 ${wl.remake.completed} / ${wl.remake.total}`, `${wl.remake.completed} / ${wl.remake.total} done`))}</span>
        </div>
        <div class="ac-lf-eta-row">
          <span class="ac-lf-eta-pill is-highlight" data-tip-body="${esc(remakeEtaFull)}">${esc(compactEtaText(remakeEtaFull))}</span>
        </div>
        <div class="ac-progress-track">
          <div class="ac-progress-seg ac-seg-verified" style="width:${remakePct.toFixed(1)}%"></div>
        </div>
        ${renderSubItemsList(
          wl.remake.subItems,
          wl.remake.subItemsEn,
          [tr(`重做完工进度：${wl.remake.completed} / ${wl.remake.total} 集`, `Completed: ${wl.remake.completed} / ${wl.remake.total}`)],
          [`Completed: ${wl.remake.completed} / ${wl.remake.total}`],
        )}
      </article>

      <article role="button" tabindex="0" class="ac-lf-work-card is-newprod ${activeCat === "new_prod" ? "is-selected" : ""}" data-lf-cat="new_prod" aria-pressed="${activeCat === "new_prod" ? "true" : "false"}">
        <div class="ac-kpi-head">
          <span class="ac-lf-title-with-tip">
            <span class="ac-lf-title-text">${esc(tr("2 · 新系列内容制作", "2 · New Series Production"))}</span>
            ${infoTipHtml(tr("新系列排产规划", "New Series Roadmap"), [newProdNote, newProdEtaFull])}
          </span>
          <span class="badge ${wl.newProd.inFlight > 0 ? "badge-ok" : "badge-neutral"}">${esc(wl.newProd.inFlight > 0 ? tr(`制作中 ${wl.newProd.inFlight} 篇`, `${wl.newProd.inFlight} active`) : tr("本波完工", "Wave done"))}</span>
        </div>
        <div class="ac-lf-kpi-row tabular">
          <span class="ac-lf-kpi-main">${esc(tr(`已做好 ${wl.newProd.completed} 篇`, `${wl.newProd.completed} done`))}</span>
          <span class="ac-lf-kpi-sub">${esc(tr(`共 ${wl.newProd.total} · 待产 ${wl.newProd.remaining}`, `${wl.newProd.total} total · ${wl.newProd.remaining} staged`))}</span>
        </div>
        <div class="ac-lf-eta-row">
          <span class="ac-lf-eta-pill" data-tip-body="${esc(newProdEtaFull)}">${esc(compactEtaText(newProdEtaFull))}</span>
        </div>
        <div class="ac-progress-track">
          <div class="ac-progress-seg ac-seg-staged" style="width:${newProdPct.toFixed(1)}%"></div>
        </div>
        ${renderSubItemsList(
          wl.newProd.subItems && wl.newProd.subItems.length === 2
            ? [...wl.newProd.subItems, tr(`下一波待排产储备：${wl.newProd.remaining} 篇`, `Next-wave staged reserve: ${wl.newProd.remaining} items`)]
            : wl.newProd.subItems,
          wl.newProd.subItemsEn && wl.newProd.subItemsEn.length === 2
            ? [...wl.newProd.subItemsEn, `Next-wave staged reserve: ${wl.newProd.remaining} items`]
            : wl.newProd.subItemsEn,
          [
            tr(`已完工入库：${wl.newProd.completed} 篇`, `Completed: ${wl.newProd.completed}`),
            tr(`规划总规模：${wl.newProd.total} 篇`, `Planned total: ${wl.newProd.total}`),
            tr(`下一波待排产储备：${wl.newProd.remaining} 篇`, `Next-wave staged reserve: ${wl.newProd.remaining} items`),
          ],
          [`Completed: ${wl.newProd.completed}`, `Planned total: ${wl.newProd.total}`, `Next-wave staged reserve: ${wl.newProd.remaining} items`],
        )}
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
        <div class="ac-progress-track">
          <div class="ac-progress-seg ac-seg-verified" style="width:${inplacePct.toFixed(1)}%"></div>
          <div class="ac-progress-seg ac-seg-outdated" style="width:${inplaceReadyPct.toFixed(1)}%"></div>
        </div>
        ${renderSubItemsList(
          wl.inPlaceUpdate.subItems,
          wl.inPlaceUpdate.subItemsEn,
          [
            tr(`NAS 就绪待换：${wl.inPlaceUpdate.readyOnVault} 篇`, `Ready on NAS: ${wl.inPlaceUpdate.readyOnVault}`),
            tr(`剩余待处理：${wl.inPlaceUpdate.remaining} 篇`, `Remaining: ${wl.inPlaceUpdate.remaining}`),
          ],
          [`Ready on NAS: ${wl.inPlaceUpdate.readyOnVault}`, `Remaining: ${wl.inPlaceUpdate.remaining}`],
        )}
      </article>

      <article role="button" tabindex="0" class="ac-lf-work-card is-newpub ${activeCat === "new_publish" ? "is-selected" : ""}" data-lf-cat="new_publish" aria-pressed="${activeCat === "new_publish" ? "true" : "false"}">
        <div class="ac-kpi-head">
          <span class="ac-lf-title-with-tip">
            <span class="ac-lf-title-text">${esc(tr("4 · 新片排队首发", "4 · Premiere Queue"))}</span>
            ${infoTipHtml(tr("每日自动首发规则", "Daily Auto-Premiere Rule"), [
              newPubWindowLabel,
              tr(`单账号每日上限 ${wl.newPublish.dailyQuotaPerAccount} 条（共 ${wl.newPublish.activeAccounts} 个活跃账号）`, `${wl.newPublish.dailyQuotaPerAccount}/day cap per account (${wl.newPublish.activeAccounts} active accounts)`),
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
        <div class="ac-progress-track">
          <div class="ac-progress-seg ac-seg-local" style="width:${todayPubPct.toFixed(1)}%"></div>
        </div>
        ${renderSubItemsList(
          wl.newPublish.subItems,
          wl.newPublish.subItemsEn,
          [tr(`单号日配额：${wl.newPublish.dailyQuotaPerAccount} 条/天`, `Per-account cap: ${wl.newPublish.dailyQuotaPerAccount}/day`)],
          [`Per-account cap: ${wl.newPublish.dailyQuotaPerAccount}/day`],
        )}
      </article>
    </section>
  `;

  // Zone 2: Live Interactive Floor — 7 Steps -> Filter Banner -> Active Episodes (Zero Interruption!) -> Workstations
  const activeStage = state.liveStageFilter || null;
  const activeNode = state.liveNodeFilter || null;
  const hasFilter = Boolean(activeCat || activeStage || activeNode);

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
      const sampleLine = compactDisplayTitle(samples[0] || "");
      const tipBody = [stDetail, ...samples].filter(Boolean).join("\n");

      return `
        <button type="button" class="ac-lf-stage-card ${isBusy ? "is-busy" : ""} ${st.bottleneck ? "is-bottleneck" : ""} ${isSel ? "is-selected" : ""}" data-lf-stage="${esc(st.id)}" aria-pressed="${isSel ? "true" : "false"}" data-tip-title="${esc(stName)}" data-tip-body="${esc(tipBody)}">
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
              ? `<div class="ac-lf-stage-sample">${esc(sampleLine)}</div>`
              : `<div class="ac-lf-stage-sample is-muted">${esc(isBusy ? stDetail : tr(`容量 ${cap} 工位`, `${cap} slot capacity`))}</div>`
          }
          <div class="ac-lf-stage-foot">
            <span class="tabular">${esc(tr(`今日 ${st.completedToday} 集`, `Today ${st.completedToday}`))}</span>
            ${st.bottleneck ? `<span class="ac-lf-bneck-tag">${esc(tr("满载", "FULL"))}</span>` : ""}
          </div>
        </button>
      `;
    })
    .join("");

  const conveyorSectionHtml = `
    <section class="section-card ac-lf-section" aria-label="${esc(tr("7 个制作环节实时分布", "7 Production Steps Live Status"))}">
      <div class="ac-lf-sec-head">
        <h2>
          <span>${esc(tr("7 个制作环节实时分布", "7 Production Steps Live Status"))}</span>
          ${infoTipHtml(tr("7 步流水线说明", "7-Step Pipeline Guide"), [
            tr("一集动画依次经过剧本分镜、AI 配音、配乐字幕、24fps 画面渲染、50 分动作审片、NAS 入库与小红书发布。", "Each episode flows through Storyboard, AI Voiceover, Mix & Subtitles, 24fps Render, 50pt QA, NAS Vault, and RedNote Publish."),
            tr("点击任意环节或工作站卡片，紧邻下方的在制单集列表会即时筛选联动。", "Click any step or workstation card to filter the active episodes immediately below."),
          ])}
        </h2>
        <span class="badge ${runningEpisodes.length > 0 ? "badge-ok" : "badge-neutral"} tabular">
          ${esc(runningEpisodes.length > 0 ? tr(`${runningEpisodes.length} 集在制/在发`, `${runningEpisodes.length} Active`) : tr("批次切换中", "Switching batch"))}
        </span>
      </div>
      <div class="ac-lf-conveyor-grid">${conveyorNodesHtml}</div>
    </section>
  `;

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
                ${esc(tr("当前环节：", "Current Step: "))}<strong>${esc(stName)}</strong>
                · ${esc(tr("工作站：", "Machine: "))}<strong>${esc(mName)}</strong>
                ${typeof selectedEp.qaScore50 === "number" ? ` · ${esc(tr("审片得分：", "QA Score: "))}<strong>${selectedEp.qaScore50.toFixed(1)}/50</strong>` : ""}
                ${typeof selectedEp.shotCount === "number" ? ` · ${esc(tr("分镜数：", "Shots: "))}<strong>${selectedEp.shotCount}</strong>` : ""}
                ${selectedEp.videoSha12 ? ` · ${esc(tr("校验码：", "Hash: "))}<code>${esc(selectedEp.videoSha12)}</code>` : ""}
              </div>
              <div class="ac-kpi-sub" style="margin-top:2px">${esc(eDetail)}</div>
            </div>
            <button type="button" id="ac-lf-close-ep-btn" class="btn btn-sm">${esc(tr("收起", "Close"))}</button>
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
    const rawDetail = enSafe(ep.detail, ep.detailEn, friendlyStageName(ep.stageIndex));
    const eDetail = isRunningRow ? rawDetail : compactFinishedDetail(rawDetail, Boolean(ep.noteId));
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
        return `<span class="ac-lf-step-chip ${cls}" data-tip-body="${esc(friendlyStageName(idx))}">${esc(`${prefix}${word}`)}</span>`;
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

  // Active Running Episodes — placed IMMEDIATELY below the 7 steps for zero-interruption linkage
  const runningSectionHtml = `
    <section class="section-card ac-lf-section" aria-label="${esc(tr("正在制作的单集", "Active Episodes"))}">
      <div class="ac-lf-sec-head">
        <h2>
          <span>${esc(tr(`正在制作的单集（${filteredRunning.length} 集）`, `Active Episodes (${filteredRunning.length})`))}</span>
          ${infoTipHtml(tr("实时单集列表说明", "Active Episodes Guide"), [
            tr("紧贴上方 7 个环节排布：点击上方任意环节或下方任意工作站即可即时筛选；点击单集行可查看校验码与分镜详情。", "Linked directly to the 7 steps above and workstations below; click any episode row to inspect SHA-256 hash and shot details."),
          ])}
        </h2>
      </div>
      ${epInspectorHtml && (!selectedEp || selectedEp.status === "running") ? epInspectorHtml : ""}
      <div class="ac-lf-swimlane-list">
        ${
          filteredRunning.length > 0
            ? filteredRunning.map((ep) => renderEpisodeRow(ep, true)).join("")
            : `<div class="ac-lf-slot-idle-note">${esc(hasFilter ? tr("当前筛选条件下暂无在制单集，可点击「查看全部剧集」", "No active episodes match this filter") : tr("上一批剧集刚入库，正在装载下一批任务", "Previous batch just saved to NAS; loading next episodes"))}</div>`
        }
      </div>
    </section>
  `;

  // Workstations Grid — Explicitly separating Render Slots vs GPU Voice Shards
  const nodesSectionHtml =
    lf.nodes.length > 0
      ? `
      <section class="section-card ac-lf-section" aria-label="${esc(tr("协同工作站实时工位", "Workstation Live Slots"))}">
        <div class="ac-lf-sec-head">
          <h2>
            <span>${esc(tr(`协同工作站实时工位（${lf.nodes.length} 台）`, `Workstation Live Slots (${lf.nodes.length})`))}</span>
            ${infoTipHtml(tr("多机协同与渲染/配音双引擎说明", "Render Slots vs GPU Voice Shards"), [
              tr("显卡工作站（RTX 4090 / RTX 3090）同时具备「24fps 渲染工位」与「双分片 AI 配音槽」，两类槽位独立计数、互不混淆。", "GPU workstations (RTX 4090 & RTX 3090) run independent 24fps Render Slots and 2-shard AI Voiceover engines."),
              tr("MacBook Pro Core i9 独立后台执行双号首发与原位换新，零主控焦点干扰。", "MacBook Pro Core i9 runs dual-account premieres & live note swaps in background with zero focus interference."),
            ])}
          </h2>
        </div>
        <div class="ac-lf-nodes-grid">
          ${lf.nodes
            .map((n: AutoCastLiveFloorNode) => {
              const isSel = activeNode === n.nodeId;
              const nTitle = enSafe(n.title, n.titleEn, friendlyMachineName(n.nodeId));
              const nRole = enSafe(n.role, n.roleEn, n.chipLabel);
              const nTask = enSafe(n.activeTaskSummary, n.activeTaskSummaryEn, n.online ? "Online" : "Standby");
              const hasDualVoiceEngine = typeof n.voiceTotal === "number" && n.voiceTotal > 0;
              const voiceBusyCnt = Math.max(0, Number(n.voiceBusy ?? 0));
              const voiceTotCnt = Math.max(0, Number(n.voiceTotal ?? 0));

              const vramText =
                typeof n.vramUsedMib === "number" && typeof n.vramTotalMib === "number" && n.vramTotalMib > 0
                  ? tr(
                      `显存 ${(n.vramUsedMib / 1024).toFixed(1)}/${(n.vramTotalMib / 1024).toFixed(0)}G`,
                      `VRAM ${(n.vramUsedMib / 1024).toFixed(1)}/${(n.vramTotalMib / 1024).toFixed(0)}G`,
                    )
                  : null;
              const gpuPct =
                typeof n.gpuUtilPct === "number"
                  ? `GPU ${n.gpuUtilPct.toFixed(0)}%`
                  : null;
              const thermText = [
                typeof n.tempC === "number" ? `${n.tempC}°C` : null,
                typeof n.powerW === "number" ? `${n.powerW.toFixed(0)}W` : null,
              ]
                .filter(Boolean)
                .join(" · ");
              const cpuText =
                typeof n.cpuLoad1 === "number" ? `CPU ${n.cpuLoad1.toFixed(1)}` : null;
              const ramText =
                typeof n.memUsedGib === "number" && typeof n.memTotalGib === "number"
                  ? tr(`内存 ${n.memUsedGib.toFixed(0)}/${n.memTotalGib.toFixed(0)}G`, `RAM ${n.memUsedGib.toFixed(0)}/${n.memTotalGib.toFixed(0)}G`)
                  : null;

              const hwMetrics = [gpuPct, vramText, thermText, cpuText, ramText].filter(Boolean);

              const slotItems: AutoCastLiveFloorSlotItem[] = n.slotItems ?? [];
              const busyRenderItemsCnt = slotItems.filter((si) => si.busy && !isVoiceSlotItem(si)).length;
              const idleRemaining = Math.max(0, n.totalSlots - Math.max(n.busySlots, busyRenderItemsCnt));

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
                          ? `<div class="ac-lf-slot-idle-note">${esc(
                              hasDualVoiceEngine
                                ? tr(`其余 ${idleRemaining} 个渲染工位在线待命`, `${idleRemaining} render slot(s) on standby`)
                                : tr(`其余 ${idleRemaining} 个工位在线待命`, `${idleRemaining} slot(s) on standby`),
                            )}</div>`
                          : ""
                      }
                    </div>
                  `
                  : `<div class="ac-lf-slot-idle-note">${esc(n.online ? tr(`全部 ${n.totalSlots} 个工位在线待命`, `All ${n.totalSlots} slots online & ready`) : tr("节能休眠待命（有批次自动唤醒）", "Power-saving standby (auto-wakes on batch)"))}</div>`;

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

              return `
                <article role="button" tabindex="0" class="ac-lf-node-card ${n.online ? "is-online" : "is-offline"} ${isSel ? "is-selected" : ""}" data-lf-node="${esc(n.nodeId)}" aria-pressed="${isSel ? "true" : "false"}">
                  <div class="ac-lf-node-head">
                    <div class="ac-lf-node-title-row">
                      <span class="status-dot status-${n.online ? "operational" : "degraded"}"></span>
                      <strong>${esc(nTitle)}</strong>
                      ${infoTipHtml(nTitle, [n.chipLabel, nRole, nTask])}
                    </div>
                    ${nodeBadgesHtml}
                  </div>
                  ${slotRowsHtml}
                  <div class="ac-lf-node-vitals tabular">
                    ${
                      hwMetrics.length > 0
                        ? `<div class="ac-lf-node-vitals-metrics">${hwMetrics.map((m) => `<span>${esc(m!)}</span>`).join("")}</div>`
                        : `<span>${esc(nTask)}</span>`
                    }
                    ${hwMetrics.length > 0 ? `<span class="ac-lf-clamp-1" style="max-width:240px" data-tip-body="${esc(nTask)}">${esc(n.chipLabel || "")}</span>` : ""}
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
      ${runningSectionHtml}
      ${nodesSectionHtml}
    </div>
  `;

  // Zone 3: Finished Handoff, Schedules (Including Today!) & Collapsible Background Worker Pools
  const showAllFinished = Boolean(state.showAllFinishedLiveEpisodes) || hasFilter;
  const visibleFinished = showAllFinished ? filteredFinished : filteredFinished.slice(0, DEFAULT_FINISHED_LIMIT);
  const canToggleFinished = !hasFilter && filteredFinished.length > DEFAULT_FINISHED_LIMIT;

  const finishedSectionHtml = `
    <section class="section-card ac-lf-section" aria-label="${esc(tr("最新完工入库成片", "Recently Finished Episodes Saved to NAS"))}">
      <div class="ac-lf-sec-head">
        <h2>
          <span>${esc(tr(`最新完工入库（最近 ${filteredFinished.length} 集）`, `Recently Finished & Saved (${filteredFinished.length})`))}</span>
          ${infoTipHtml(tr("成片入库与交接规则", "NAS Handoff & Dispatch Rule"), [
            tr("成片通过 50 分审片后自动写入 NAS 片库：已发旧帖移交独立发布工作站排队原位换新，未发新片排入每日首发日程。", "Episodes passing 50pt QA are sealed to NAS: live notes go to MacBook Pro Core i9 for in-place replacement; new episodes enter the daily premiere queue."),
          ])}
        </h2>
        ${
          canToggleFinished
            ? `<button type="button" id="ac-lf-toggle-finished-btn" class="btn btn-sm">${esc(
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
            : `<div class="ac-kpi-sub" style="padding:10px 0">${esc(tr("暂无匹配的最近完工记录", "No recently finished episodes match this filter"))}</div>`
        }
      </div>
    </section>
  `;

  // Dual Schedule Section: Premiere Daily-50 Schedule (Including Today's Active Batch!) + In-Place Waves
  const premRows: AutoCastLiveFloorPremiereDay[] = lf.premiereSchedule ?? [];
  const inplaceWaves: AutoCastLiveFloorInPlaceWave[] = lf.inPlaceSchedule ?? [];
  const schedAcctFilter = state.liveScheduleAccountFilter || "";
  const filteredPremRows = schedAcctFilter
    ? premRows.filter((r) => r.accountId === schedAcctFilter)
    : premRows;
  const taPremCount = premRows.filter((r) => r.accountId === "traveling-anthropologist").reduce((acc, r) => acc + r.episodeCount, 0);
  const dmPremCount = premRows.filter((r) => r.accountId === "dr-mie").reduce((acc, r) => acc + r.episodeCount, 0);
  const totalPremCount = taPremCount + dmPremCount;
  const todayIsoKey = wl.newPublish.todayDate || "";

  const premiereScheduleHtml =
    premRows.length > 0
      ? `
      <section class="section-card ac-lf-section" aria-label="${esc(tr("新片首发每日排期表", "Daily Premiere Schedule Table"))}">
        <div class="ac-lf-sched-head" style="margin-bottom:10px">
          <h2 style="margin:0;display:inline-flex;align-items:center;gap:6px">
            <span>${esc(tr(`新片首发每日排期表（共 ${totalPremCount} 集）`, `New Episode Premiere Daily Schedule (${totalPremCount} Queued)`))}</span>
            ${infoTipHtml(tr("自动首发排期说明", "Daily-50 Premiere Schedule"), [
              tr("若当日 50 条配额尚未发满，首行实时列出今日剩余待续发剧集；其余储备按每账号每日 50 条上限排入明晚起 00:06 自动连发日程。", "When today's 50-episode cap is still active, row 1 lists today's remaining batch; subsequent batches roll out automatically at 00:06:30 CST daily."),
              tr("点击任意一行可展开当天完整系列清单。", "Click any row to expand the full series breakdown for that day."),
            ])}
          </h2>
          <div class="ac-lf-sched-toolbar" role="tablist" aria-label="${esc(tr("按账号筛选排期", "Filter schedule by account"))}">
            <button type="button" class="btn btn-sm ${schedAcctFilter === "" ? "is-active-filter" : ""}" data-lf-sched-acct="">
              ${esc(tr(`全部 (${totalPremCount})`, `All (${totalPremCount})`))}
            </button>
            <button type="button" class="btn btn-sm ${schedAcctFilter === "traveling-anthropologist" ? "is-active-filter" : ""}" data-lf-sched-acct="traveling-anthropologist">
              ${esc(tr(`旅行中的人类学家 (${taPremCount})`, `Anthropologist (${taPremCount})`))}
            </button>
            <button type="button" class="btn btn-sm ${schedAcctFilter === "dr-mie" ? "is-active-filter" : ""}" data-lf-sched-acct="dr-mie">
              ${esc(tr(`Dr.咩 (${dmPremCount})`, `Dr. Mie (${dmPremCount})`))}
            </button>
          </div>
        </div>
        <div class="ac-table-wrap">
          <table class="ac-table">
            <thead>
              <tr>
                <th>${esc(tr("发布日期", "Date & Window"))}</th>
                <th>${esc(tr("账号", "Account"))}</th>
                <th>${esc(tr("当日 / 累计", "Batch / Cumulative"))}</th>
                <th>${esc(tr("涵盖系列（点击展开）", "Series Included (Click to Expand)"))}</th>
                <th>${esc(tr("首末剧集", "First & Last Episode"))}</th>
              </tr>
            </thead>
            <tbody>
              ${filteredPremRows
                .map((row) => {
                  const isExp = state.expandedScheduleDayKey === row.dayKey;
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
                      <td style="white-space:nowrap"><span class="ac-mini-tag">${esc(aLabel)}</span></td>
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
                        <div class="ac-lf-clamp-1" style="max-width:380px" data-tip-body="${esc(sSum)}">${esc(sSum)}</div>
                      </td>
                      <td>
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
          <div class="ac-lf-inline-legend">
            <span><i class="ac-legend-dot ac-seg-verified"></i>${esc(tr("已换完", "Swapped"))}</span>
            <span><i class="ac-legend-dot ac-seg-ready"></i>${esc(tr("NAS 就绪待换", "Ready on NAS"))}</span>
          </div>
        </div>
        <div class="ac-table-wrap">
          <table class="ac-table">
            <thead>
              <tr>
                <th>${esc(tr("换新波次", "Replacement Wave"))}</th>
                <th>${esc(tr("账号 / 形态", "Account / Media"))}</th>
                <th>${esc(tr("已换 + 就绪 / 总数", "Swapped + Ready / Total"))}</th>
                <th>${esc(tr("状态", "Status"))}</th>
                <th>${esc(tr("预计完成 / 工作站", "Est. Finish / Workstation"))}</th>
              </tr>
            </thead>
            <tbody>
              ${inplaceWaves
                .map((w) => {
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
                        <span class="ac-mini-tag">${esc(aLab)}</span>
                        <span class="ac-mini-tag is-workshop" style="margin-left:4px">${esc(mLab)}</span>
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
            const stLabel = friendlyStageName(p.currentStageId);
            return `
              <tr>
                <td>
                  <strong>${esc(pLabel)}</strong>
                  <div class="ac-kpi-sub ac-lf-clamp-1" style="max-width:420px" data-tip-body="${esc(pDetail)}">${esc(pDetail)}</div>
                </td>
                <td><span class="ac-lf-cat-tag ${cat.cls}">${esc(cat.label)}</span></td>
                <td style="white-space:nowrap">${esc(mName)} · ${esc(tr(`${p.workers} 工位`, `${p.workers} slots`))}</td>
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
    <details id="ac-lf-pools-details" class="section-card ac-lf-section ac-lf-pools-disclosure" aria-label="${esc(tr("各批次任务总进度表", "Task Batches Progress Summary"))}" ${isPoolsOpen ? "open" : ""}>
      <summary class="ac-lf-pools-summary">
        <div class="ac-lf-pools-summary-left">
          <h2>
            <span>${esc(tr("各批次任务总进度表", "Task Batches Progress Summary"))}</span>
            ${infoTipHtml(tr("后台批次自动守护机制", "Auto-Guarded Worker Pools"), [
              tr("汇总重做、新制与发布全部后台工作池的完工进度；机器休眠唤醒、网络波动或进程退出后均由守护服务从断点自动续跑。", "Tracks completion across all remake, new series, and publish pools with automatic crash, sleep, and network recovery."),
            ])}
          </h2>
        </div>
        <div class="ac-lf-pools-summary-right tabular">
          <span class="badge ${runningPoolsCount > 0 ? "badge-ok" : "badge-neutral"}">${esc(tr(`${runningPoolsCount} 运行中`, `${runningPoolsCount} Running`))}</span>
          <span class="badge badge-neutral">${esc(tr(`${completedPoolsCount} 已完工 ✓`, `${completedPoolsCount} Finished ✓`))}</span>
          <span class="ac-lf-pools-chevron">${esc(isPoolsOpen ? tr("收起明细 ▴", "Collapse ▴") : tr("展开明细 ▾", "Expand ▾"))}</span>
        </div>
      </summary>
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
    </details>
  `;

  const zoneHandoffHtml = `
    <div id="ac-lf-zone-handoff" class="ac-lf-zone">
      <div class="ac-lf-zone-head">
        <span class="ac-lf-zone-kicker">${esc(tr("第三屏 · 成片交接、排期日历与守护批次", "Zone 3 · Finished Handoff, Schedules & Guarded Pools"))}</span>
        <span class="ac-lf-zone-hint">${esc(tr("含今日剩余首发批次、按日 00:06 连发计划与原位换新波次", "Includes today's active premiere batch, 00:06 daily rollout & live note swaps"))}</span>
      </div>
      ${finishedSectionHtml}
      ${premiereScheduleHtml}
      ${inPlaceScheduleHtml}
      ${poolsSectionHtml}
    </div>
  `;

  return [
    guardianStripHtml,
    v3PanelHtml,
    alertSectionHtml,
    workloadsHtml,
    zoneWorkshopHtml,
    zoneHandoffHtml,
  ].join("");
}

export function bindAutoCastLiveFloorEvents(
  root: HTMLElement,
  state: AutoCastPageState,
  callbacks: AutoCastRenderCallbacks,
): void {
  const isInfoBtnTarget = (ev: Event): boolean => {
    const t = ev.target;
    return t instanceof Element && Boolean(t.closest(".ac-info-btn"));
  };

  root.querySelectorAll<HTMLButtonElement>("[data-lf-jump]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.preventDefault();
      const targetId = btn.dataset.lfJump || "";
      if (!targetId || typeof document === "undefined") return;
      const targetEl = document.getElementById(targetId);
      targetEl?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  });

  const toggleCat = (cat: string) => {
    state.liveCategoryFilter = state.liveCategoryFilter === cat ? null : cat;
    callbacks.onStateChange();
  };

  root.querySelectorAll<HTMLElement>("[data-lf-cat]").forEach((el) => {
    el.addEventListener("click", (ev) => {
      if (isInfoBtnTarget(ev)) return;
      const cat = el.dataset.lfCat || "";
      if (cat) toggleCat(cat);
    });
    el.addEventListener("keydown", (ev) => {
      if (isInfoBtnTarget(ev)) return;
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        const cat = el.dataset.lfCat || "";
        if (cat) toggleCat(cat);
      }
    });
  });

  root.querySelectorAll<HTMLButtonElement>("[data-lf-stage]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      if (isInfoBtnTarget(ev)) return;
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
    el.addEventListener("click", (ev) => {
      if (isInfoBtnTarget(ev)) return;
      const nid = el.dataset.lfNode || "";
      if (nid) toggleNode(nid);
    });
    el.addEventListener("keydown", (ev) => {
      if (isInfoBtnTarget(ev)) return;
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

  root.querySelector<HTMLButtonElement>("#ac-lf-toggle-finished-btn")?.addEventListener("click", () => {
    state.showAllFinishedLiveEpisodes = !state.showAllFinishedLiveEpisodes;
    callbacks.onStateChange();
  });

  const poolsDetails = root.querySelector<HTMLDetailsElement>("#ac-lf-pools-details");
  poolsDetails?.addEventListener("toggle", () => {
    if (Boolean(state.liveCategoryFilter || state.liveStageFilter || state.liveNodeFilter)) return;
    state.livePoolsExpanded = poolsDetails.open;
  });

  root.querySelectorAll<HTMLButtonElement>("[data-lf-sched-acct]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const acct = btn.dataset.lfSchedAcct || "";
      state.liveScheduleAccountFilter = acct || null;
      callbacks.onStateChange();
    });
  });

  root.querySelectorAll<HTMLElement>("[data-lf-sched-day]").forEach((row) => {
    const toggleDay = (ev: Event) => {
      if (isInfoBtnTarget(ev)) return;
      const key = row.dataset.lfSchedDay || null;
      state.expandedScheduleDayKey = state.expandedScheduleDayKey === key ? null : key;
      callbacks.onStateChange();
    };
    row.addEventListener("click", toggleDay);
    row.addEventListener("keydown", (ev) => {
      if (isInfoBtnTarget(ev)) return;
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        toggleDay(ev);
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
