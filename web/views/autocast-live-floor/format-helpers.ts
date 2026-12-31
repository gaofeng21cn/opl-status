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


import { CJK_RE } from "./layout-state.ts";

export function enSafe(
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

export function fmtUptime(sec: number | null | undefined): string {
  if (typeof sec !== "number" || !Number.isFinite(sec) || sec <= 0) return "--";
  if (sec < 60) return tr(`${Math.round(sec)} 秒`, `${Math.round(sec)}s`);
  if (sec < 3600) return tr(`${Math.floor(sec / 60)} 分钟`, `${Math.floor(sec / 60)}m`);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return m > 0 ? tr(`${h} 小时 ${m} 分`, `${h}h ${m}m`) : tr(`${h} 小时`, `${h}h`);
}

export function rankLiveFloorNode(n: AutoCastLiveFloorNode): number {
  const id = String(n.nodeId || "").trim().toUpperCase();
  const r = String(n.role || "").toLowerCase();
  if (id === "WS-M5" || ((r.includes("state-hub") || r.includes("master")) && id !== "PUB-03")) return 0;
  if (id === "WS-4090") return 1;
  if (id === "WS-3090") return 2;
  if (id === "PUB-03" || r.includes("publisher")) return 3;
  if (id === "WS-M4MAX") return 4;
  if (id === "WS-MBA-M2") return 5;
  if (id === "WS-M1MAX") return 6;
  if (id === "WS-IMAC") return 7;
  return n.online ? 50 : 60;
}

export function friendlyMachineName(nodeId: string, zh?: string | null, en?: string | null): string {
  if (zh || en) {
    return enSafe(zh, en, friendlyMachineName(nodeId));
  }
  switch (nodeId) {
    case "WS-M5":
      return tr("Mac Mini M5 Pro · 主控渲染工作站", "Mac Mini M5 Pro · Master Workstation");
    case "WS-4090":
      return tr("WS-4090 · 主力算力工作站", "WS-4090 · Primary GPU Workstation");
    case "WS-3090":
      return tr("WS-3090 · 协同算力工作站", "WS-3090 · Co-Compute Workstation");
    case "WS-M4MAX":
      return tr("MacBook Pro M4 Max · 便携算力工作站", "MacBook Pro M4 Max · Portable Workstation");
    case "WS-MBA-M2":
      return tr("MacBook Air M2 · 移动轻薄工作站", "MacBook Air M2 · Ultralight Workstation");
    case "WS-M1MAX":
      return tr("MacBook Pro M1 Max · 协同渲染工作站", "MacBook Pro M1 Max · Render Workstation");
    case "WS-IMAC":
      return tr("iMac Core i9 · 协同渲染工作站", "iMac Core i9 · Render Workstation");
    case "PUB-03":
      return tr("MacBook Pro Core i9 · 独立发布工作站", "MacBook Pro Core i9 · Publish Workstation");
    case "":
      return tr("暂无工位认领", "No active slot");
    default:
      return nodeId;
  }
}

export function getActionUiMeta(key: string): { label: string; cls: string } {
  switch (key) {
    case "build_audio":
      return { label: tr("AI 配音合成", "AI Voiceover"), cls: "is-act-build" };
    case "build_srt":
      return { label: tr("字幕时间轴对齐", "Subtitle Alignment"), cls: "is-act-build" };
    case "build_video":
      return { label: tr("画面渲染封装", "Video Rendering"), cls: "is-act-build" };
    case "build_cover":
      return { label: tr("封面封装与质检", "Cover & QA Seal"), cls: "is-act-build" };
    case "publish_new":
      return { label: tr("新片待首发", "Premiere Queue"), cls: "is-act-prem" };
    case "swap_video":
      return { label: tr("原位换视频", "Video Swap"), cls: "is-act-swap" };
    case "swap_cover":
      return { label: tr("原位换封面", "Cover Swap"), cls: "is-act-cover" };
    case "swap_copy":
      return { label: tr("原位换文案", "Copy Sync"), cls: "is-act-copy" };
    case "swap_carousel":
      return { label: tr("原位换图文", "Carousel Swap"), cls: "is-act-swap" };
    case "republish_deleted":
      return { label: tr("重发修复", "Republish Repair"), cls: "is-act-repub" };
    case "asset_ready":
      return { label: tr("底片已封存", "Asset Ready"), cls: "is-act-build" };
    case "blocked_compliance":
      return { label: tr("合规拦截", "Compliance Hold"), cls: "is-act-repub" };
    case "blocked_edit_cap_review":
      return { label: tr("修改上限复核", "Edit-Cap Review"), cls: "is-act-repub" };
    case "blocked_takedown_review":
      return { label: tr("下架复核", "Takedown Review"), cls: "is-act-repub" };
    case "quarantined":
      return { label: tr("异常隔离", "Quarantined"), cls: "is-act-repub" };
    default:
      return { label: humanizeInternalTerms(key), cls: "is-act-build" };
  }
}

export function humanizeInternalTerms(text: string): string {
  return text
    .replace(/\bbuild_audio\b/gi, tr("AI 配音合成", "AI Voiceover"))
    .replace(/\bbuild_srt\b/gi, tr("字幕时间轴对齐", "Subtitle Alignment"))
    .replace(/\bbuild_video\b/gi, tr("画面渲染封装", "Video Rendering"))
    .replace(/\bbuild_cover\b/gi, tr("封面封装与质检", "Cover & QA Seal"))
    .replace(/\bpublish_new\b/gi, tr("新片首发", "New Premiere"))
    .replace(/\bswap_video\b/gi, tr("原位换视频", "In-Place Video Swap"))
    .replace(/\bswap_cover\b/gi, tr("原位换封面", "In-Place Cover Swap"))
    .replace(/\bswap_copy\b/gi, tr("原位换文案", "In-Place Copy Sync"))
    .replace(/\bswap_carousel\b/gi, tr("原位换图文", "In-Place Carousel Swap"))
    .replace(/\brepublish_deleted\b/gi, tr("重发修复", "Republish Repair"))
    .replace(/\basset_ready\b/gi, tr("底片已封存", "Asset Ready"))
    .replace(/\bblocked_compliance\b/gi, tr("合规拦截", "Compliance Hold"))
    .replace(/\bblocked_edit_cap_review\b/gi, tr("修改上限复核", "Edit-Cap Review"))
    .replace(/\bblocked_takedown_review\b/gi, tr("下架复核", "Takedown Review"));
}

export function resolveAccountDisplay(
  ac: AutoCastView,
  v3: AutoCastV3DashboardSnapshot | undefined,
  accountId: string,
): { id: string; zh: string; en: string; label: string } {
  const meta = v3?.overview?.accounts_meta?.[accountId];
  const v3Acct = v3?.accounts?.[accountId];
  const matAcct = ac.matrix?.accounts.find((a) => a.accountId === accountId);
  const zh = (meta?.display_name || v3Acct?.display_name || matAcct?.displayName || accountId).trim();
  const en = (
    meta?.display_name_en ||
    v3Acct?.display_name_en ||
    matAcct?.displayNameEn ||
    meta?.display_name ||
    v3Acct?.display_name ||
    matAcct?.displayName ||
    accountId
  ).trim();
  return { id: accountId, zh, en, label: enSafe(zh, en, accountId) };
}

export function shortStepWord(stepIndex: number, totalSteps = 7, stage?: AutoCastLiveFloorStage): string {
  if (stage) {
    const id = String(stage.id || "").toLowerCase();
    if (id === "research") return tr("调研", "Brief");
    if (id === "script" || id === "storyboard") return tr("脚本", "Script");
    if (id === "assets" || id === "asset") return tr("素材", "Assets");
    if (id === "audio") return tr("配音", "Voice");
    if (id === "srt") return tr("字幕", "Sub");
    if (id === "video") return tr("渲染", "Render");
    if (id === "cover") return tr("封面", "Cover");
    if (id === "publish") return tr("发布", "Live");
  }
  if (totalSteps === 8) {
    switch (stepIndex) {
      case 1:
        return tr("调研", "Brief");
      case 2:
        return tr("脚本", "Script");
      case 3:
        return tr("素材", "Assets");
      case 4:
        return tr("配音", "Voice");
      case 5:
        return tr("字幕", "Sub");
      case 6:
        return tr("渲染", "Render");
      case 7:
        return tr("封面", "Cover");
      default:
        return tr("发布", "Live");
    }
  }
  if (totalSteps <= 5) {
    switch (stepIndex) {
      case 1:
        return tr("配音", "Voice");
      case 2:
        return tr("字幕", "Sub");
      case 3:
        return tr("渲染", "Render");
      case 4:
        return tr("封面", "Cover");
      default:
        return tr("发布", "Live");
    }
  }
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

export function friendlyStageName(
  stageIdOrIdx: string | number,
  zh?: string | null,
  en?: string | null,
  stages?: AutoCastLiveFloorStage[],
): string {
  if (zh || en) {
    return enSafe(zh, en, friendlyStageName(stageIdOrIdx, null, null, stages));
  }
  if (typeof stageIdOrIdx === "string" && stages && stages.length > 0) {
    const hit = stages.find((s) => s.id === stageIdOrIdx);
    if (hit) return enSafe(hit.name, hit.nameEn, hit.id);
  }
  if (typeof stageIdOrIdx === "string") {
    switch (stageIdOrIdx.toLowerCase()) {
      case "research":
        return tr("选题调研与证据", "Research & Evidence");
      case "script":
      case "storyboard":
        return tr("脚本与分镜编写", "Script & Storyboard");
      case "assets":
      case "asset":
        return tr("视觉与剪纸素材", "Visual & Cutout Assets");
      case "audio":
      case "build_audio":
        return tr("AI 配音合成", "AI Voiceover");
      case "srt":
      case "build_srt":
        return tr("字幕时间轴对齐", "Subtitle Alignment");
      case "video":
      case "build_video":
        return tr("画面渲染封装", "Video Rendering");
      case "cover":
      case "build_cover":
        return tr("封面封装与质检", "Cover & QA Seal");
      case "publish":
      case "publish_new":
      case "swap_video":
      case "swap_cover":
      case "swap_copy":
      case "swap_carousel":
      case "republish_deleted":
        return tr("平台发布与同步", "Platform Live Sync");
      default:
        break;
    }
  }
  const idx =
    typeof stageIdOrIdx === "number"
      ? stageIdOrIdx
      : Number(String(stageIdOrIdx).replace(/\D+/g, "")) || 4;
  if (stages && stages.length === 8) {
    const hit = stages.find((s) => s.index === idx);
    if (hit) return enSafe(hit.name, hit.nameEn, hit.id);
    switch (idx) {
      case 1:
        return tr("① 选题调研与证据", "1 · Research & Evidence");
      case 2:
        return tr("② 脚本与分镜编写", "2 · Script & Storyboard");
      case 3:
        return tr("③ 视觉与剪纸素材", "3 · Visual & Cutout Assets");
      case 4:
        return tr("④ AI 配音合成", "4 · AI Voiceover");
      case 5:
        return tr("⑤ 字幕时间轴对齐", "5 · Subtitle Alignment");
      case 6:
        return tr("⑥ 画面渲染封装", "6 · Video Rendering");
      case 7:
        return tr("⑦ 封面质检与入库", "7 · Cover, QA & Vault");
      default:
        return tr("⑧ 平台发布与同步", "8 · Platform Live Sync");
    }
  }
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

export function categoryMeta(cat: AutoCastLiveFloorCategory): { label: string; cls: string } {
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

export function poolStateBadge(state: string): { label: string; cls: string } {
  switch (state) {
    case "running":
      return { label: tr("正在制作", "Running"), cls: "badge-ok" };
    case "completed":
      return { label: tr("全部完工 ✓", "Finished ✓"), cls: "badge-neutral" };
    case "standby":
    case "standby_sleep":
      return { label: tr("在线待命", "Standby"), cls: "badge-ok" };
    case "queued":
      return { label: tr("队列待认领", "Queued"), cls: "badge-warn" };
    case "cooldown":
      return { label: tr("冷却重试中", "Cooldown"), cls: "badge-warn" };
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

export function compactEtaText(raw: string): string {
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

export function stripRedundantAlertPrefix(title: string): string {
  if (getUiLocale() === "en") {
    return title.replace(/^Milestone Reached:\s*/i, "").trim();
  }
  return title
    .replace(/^(?:\u5b8c\u5de5\u64ad\u62a5|\u7d27\u6025\u5f02\u5e38|\u9700\u7559\u610f|\u5de1\u68c0\u6b63\u5e38)[\uff1a:]\s*/, "")
    .trim();
}

export function compactDisplayTitle(raw: string): string {
  if (getUiLocale() === "en") return raw.trim();
  return raw
    .replace(/\uff08\u7acb\u4f53\u526a\u7eb8\u7248\uff09/g, "")
    .replace(/\(\u7acb\u4f53\u526a\u7eb8\u7248\)/g, "")
    .trim();
}

export function compactFinishedDetail(detail: string, hasNote: boolean): string {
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

export function normalizeSubItemRows(rawRows: string[], maxRows = 6): Array<{ k: string; v: string; full: string; isTitle?: boolean }> {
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

  return expanded.slice(0, maxRows).map((full) => {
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

export function renderSubItemsList(
  zhItems?: string[],
  enItems?: string[],
  fallbackZh?: string[],
  fallbackEn?: string[],
  maxRows = 6,
): string {
  const zhSrc = zhItems && zhItems.length > 0 ? zhItems : fallbackZh;
  const enSrc = enItems && enItems.length > 0 ? enItems : fallbackEn;
  const list = getUiLocale() === "en" ? (enSrc && enSrc.length > 0 ? enSrc : zhSrc) : zhSrc;
  if (!list || list.length === 0) return `<ul class="ac-lf-subitems"></ul>`;
  const safeRows = list.filter((line) => (getUiLocale() === "en" ? !CJK_RE.test(line) : Boolean(line)));
  if (safeRows.length === 0) return `<ul class="ac-lf-subitems"></ul>`;

  const rows = normalizeSubItemRows(safeRows, maxRows);
  return `<ul class="ac-lf-subitems">${rows
    .map((r) =>
      r.v
        ? `<li class="ac-lf-subrow" data-tip-body="${esc(r.full)}"><span class="ac-lf-sub-k ${r.isTitle ? "is-title-key" : ""}">${esc(r.k)}</span><span class="ac-lf-sub-v tabular ${r.isTitle ? "is-title" : ""}">${esc(r.v)}</span></li>`
        : `<li class="ac-lf-subrow" data-tip-body="${esc(r.full)}"><span class="ac-lf-sub-k">${esc(r.k)}</span></li>`,
    )
    .join("")}</ul>`;
}

export function synthesizeFallbackLiveFloor(ac: AutoCastView): AutoCastStoredLiveFloorSnapshot {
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

export function isVoiceSlotItem(si: AutoCastLiveFloorSlotItem): boolean {
  const zh = (si.slotLabel || "").trim();
  const en = (si.slotLabelEn || "").trim().toLowerCase();
  return zh.startsWith("\u914d\u97f3") || en.startsWith("voice");
}

export const NODE_CORE_SUB_ENGINE_ORDER: ReadonlyArray<string> = [
  "subtitle_engine",
  "voice_engine",
  "stage_engine",
  "qa_engine",
  "package_engine",
  "asset_engine",
];


