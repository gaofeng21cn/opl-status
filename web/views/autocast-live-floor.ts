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
} from "../../src/types.ts";
import { esc, fmtLocalTime } from "../shared/format.ts";
import { getUiLocale, tr } from "../shared/i18n.ts";
import type { AutoCastPageState, AutoCastRenderCallbacks } from "./autocast.ts";

const CJK_RE = /[\u4e00-\u9fff]/;
const DEFAULT_FINISHED_LIMIT = 6;
export const FACTORY_ORDER_STORAGE_KEY = "opl-autocast-factory-order-v1";
export const FACTORY_COLLAPSED_STORAGE_KEY = "opl-autocast-factory-collapsed-v1";
export const DEFAULT_FACTORY_CARD_ORDER = [
  "alerts",
  "workloads",
  "conveyor",
  "running",
  "nodes",
  "finished",
  "v3_plane",
  "quarantine_repair",
  "pending_queue",
  "premiere_schedule",
  "inplace_schedule",
  "preprod",
  "sub_engines",
  "pools",
] as const;
export const DEFAULT_FACTORY_COLLAPSED_CARDS = [
  "preprod",
  "sub_engines",
  "pools",
] as const;

type FactoryCardId = (typeof DEFAULT_FACTORY_CARD_ORDER)[number];

interface FactoryDeckCardItem {
  id: FactoryCardId;
  title: string;
  summary: string;
  bodyHtml: string;
  infoHtml?: string;
  forceExpanded?: boolean;
}

function resolveOrderedFactoryCardIds(customOrder?: string[]): FactoryCardId[] {
  const valid = new Set<string>(DEFAULT_FACTORY_CARD_ORDER);
  const out: FactoryCardId[] = [];
  const seen = new Set<string>();
  if (Array.isArray(customOrder)) {
    for (const raw of customOrder) {
      if (valid.has(raw) && !seen.has(raw)) {
        out.push(raw as FactoryCardId);
        seen.add(raw);
      }
    }
  }
  for (const id of DEFAULT_FACTORY_CARD_ORDER) {
    if (!seen.has(id)) out.push(id);
  }
  return out;
}

function resolveCollapsedCardSet(state: AutoCastPageState): Set<string> {
  if (Array.isArray(state.factoryCollapsedCards)) {
    return new Set(state.factoryCollapsedCards);
  }
  const defaults = new Set<string>(DEFAULT_FACTORY_COLLAPSED_CARDS);
  if (state.livePoolsExpanded === true) {
    defaults.delete("pools");
  }
  return defaults;
}

export interface StructuredAlertDetail {
  summary: string;
  chips: string[];
  rawCode: string | null;
}

export interface StructuredAlertBackendContext {
  problemType?: string | null;
  failureDomain?: string | null;
  autoRepairTier?: string | null;
  chips?: string[] | null;
  chipsEn?: string[] | null;
  actionHint?: string | null;
  actionHintEn?: string | null;
  rawDiagnostic?: string | null;
}

function sanitizeRawCodeForLocale(raw: string): string {
  const trimmed = raw.trim();
  if (getUiLocale() !== "en") return trimmed;
  return trimmed.replace(/[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]+/g, "...").replace(/(?:\.\.\.\s*){2,}/g, "... ").trim();
}

export function isMachineDiagnosticString(raw: string | null | undefined): boolean {
  const s = String(raw || "").trim();
  if (!s) return false;
  if (s.includes("\n")) return true;
  if (/Traceback \(most recent call last\)|\bFile ["'][^"']+["'], line \d+/i.test(s)) return true;
  if (/\b[A-Za-z_][A-Za-z0-9_]*(?:Error|Exception|Violation)\b/.test(s)) return true;
  if (/[a-z0-9_]{2,}:[a-z0-9_.-]{2,}:[a-z0-9_.-]{2,}/i.test(s)) return true;
  if (/[a-z0-9]+__[a-z0-9_]+/i.test(s)) return true;
  if (/\b[a-z0-9]+(?:_[a-z0-9]+){2,}\b/i.test(s)) return true;
  if (/(?:^|\s|['"(])(?:\/[A-Za-z0-9._-]+){2,}/.test(s)) return true;
  return false;
}

const FAILSAFE_ALERT_SUMMARY_ZH =
  "该工序执行出现异常并已进入保护隔离，系统已保留完整现场上下文；展开下方可查看原始诊断信息。";
const FAILSAFE_ALERT_SUMMARY_EN =
  "This stage encountered an execution fault and entered protective isolation; expand below to inspect raw diagnostics.";

export function formatStructuredAlertDetail(
  rawZhOrPrimary: string | null | undefined,
  rawEnOrSecondary?: string | null | undefined,
  humanizeFn?: (s: string) => string,
  backendCtx?: StructuredAlertBackendContext,
): StructuredAlertDetail {
  const isEn = getUiLocale() === "en";
  const candidate = String((isEn ? rawEnOrSecondary || rawZhOrPrimary : rawZhOrPrimary || rawEnOrSecondary) || "").trim();
  const explicitRawDiag = String(backendCtx?.rawDiagnostic || "").trim();
  const explicitChips = (isEn ? backendCtx?.chipsEn || backendCtx?.chips : backendCtx?.chips || backendCtx?.chipsEn) || [];
  const cleanExplicitChips = Array.isArray(explicitChips)
    ? explicitChips.map((c) => String(c || "").trim()).filter(Boolean).slice(0, 5)
    : [];
  const rawHint = String((isEn ? backendCtx?.actionHintEn || backendCtx?.actionHint : backendCtx?.actionHint || backendCtx?.actionHintEn) || "").trim();
  const cleanActionHint = rawHint && !isMachineDiagnosticString(rawHint) && !/^[a-z0-9_]+$/i.test(rawHint) ? rawHint : "";

  if (!candidate && !explicitRawDiag) {
    return { summary: "", chips: cleanExplicitChips, rawCode: null };
  }

  if (backendCtx?.problemType && candidate && !isMachineDiagnosticString(candidate)) {
    const proseBase = enSafe(rawZhOrPrimary, rawEnOrSecondary, candidate);
    const humanizedBase = humanizeFn ? humanizeFn(proseBase) : proseBase;
    const withHint =
      cleanActionHint && !humanizedBase.includes(cleanActionHint)
        ? `${humanizedBase} ${cleanActionHint}`.trim()
        : humanizedBase;
    return {
      summary: isMachineDiagnosticString(withHint)
        ? tr(FAILSAFE_ALERT_SUMMARY_ZH, FAILSAFE_ALERT_SUMMARY_EN)
        : withHint,
      chips: cleanExplicitChips,
      rawCode: explicitRawDiag ? sanitizeRawCodeForLocale(explicitRawDiag) : null,
    };
  }

  if (/missing_canonical_narration/i.test(candidate)) {
    const isRemaster = /bilibili-remaster/i.test(candidate);
    return {
      summary: isRemaster
        ? tr(
            "重制通道无需执行独立封面封包工序，控制面将自动跳过该阶段并解除误隔离。",
            "Remaster channel does not require standalone cover packaging; control plane auto-skips this stage.",
          )
        : tr(
            "当前剧集缺少标准口播文稿文件（narration.json），需补齐前置脚本后再执行合成。",
            "Canonical narration script (narration.json) is missing; generate preproduction script before synthesis.",
          ),
      chips:
        cleanExplicitChips.length > 0
          ? cleanExplicitChips
          : [isRemaster ? tr("L0 控制面自愈", "L0 Auto-Skip") : tr("缺少口播文稿", "Missing narration")],
      rawCode: sanitizeRawCodeForLocale(explicitRawDiag || candidate),
    };
  }

  const driftMatch = candidate.match(/srt_duration_drift\(\s*last_srt\s*=\s*([0-9.]+)s?\s*,\s*expected\s*=\s*([0-9.]+)s?\s*\)/i);
  if (driftMatch || /audio_subtitle_desync_blocked/i.test(candidate)) {
    const chips: string[] = [];
    if (driftMatch) {
      const lastSrt = Number(driftMatch[1]);
      const expected = Number(driftMatch[2]);
      chips.push(tr(`字幕末尾 ${driftMatch[1]}s`, `SRT end ${driftMatch[1]}s`));
      chips.push(tr(`预期时长 ${driftMatch[2]}s`, `Expected ${driftMatch[2]}s`));
      if (Number.isFinite(lastSrt) && Number.isFinite(expected)) {
        const delta = (lastSrt - expected).toFixed(2);
        const signed = Number(delta) > 0 ? `+${delta}` : delta;
        chips.push(tr(`偏差 ${signed}s`, `Drift ${signed}s`));
      }
    }
    if (/publish_gate_failed/i.test(candidate)) {
      chips.push(tr("封包发布门禁", "Publish seal gate"));
    }
    return {
      summary: tr(
        "封包前音画字幕时长一致性校验未通过，需刷新分镜时长缓存后重新封包。",
        "Pre-seal audio/subtitle duration gate blocked; requires refreshing timing cache and resealing.",
      ),
      chips,
      rawCode: sanitizeRawCodeForLocale(candidate),
    };
  }

  const srtAudioMatch = candidate.match(/srt_audio_drift_exceeded:srt_end=(\d+):audio=(\d+)/i);
  if (srtAudioMatch) {
    const srtMs = Number(srtAudioMatch[1]);
    const audMs = Number(srtAudioMatch[2]);
    const srtSec = Number.isFinite(srtMs) ? `${(srtMs / 1000).toFixed(1)}s` : srtAudioMatch[1];
    const audChip =
      Number.isFinite(audMs) && audMs <= 10
        ? tr("音频检查点待刷新", "Audio checkpoint stale")
        : tr(`音频 ${(audMs / 1000).toFixed(1)}s`, `Audio ${(audMs / 1000).toFixed(1)}s`);
    return {
      summary: tr(
        "字幕结束时间与音频母带时长不一致，需重新校验音频检查点并对齐字幕。",
        "Subtitle end timestamp drifted from audio master; requires audio checkpoint verification and SRT alignment.",
      ),
      chips: [tr(`字幕末尾 ${srtSec}`, `SRT end ${srtSec}`), audChip],
      rawCode: sanitizeRawCodeForLocale(candidate),
    };
  }

  const errnoFileMatch = candidate.match(/No such file or directory:\s*['"]?([^'"\n]+)['"]?/i);
  if (errnoFileMatch) {
    const fullPath = (errnoFileMatch[1] || "").trim();
    const segs = fullPath.split("/").filter(Boolean);
    const baseName = segs[segs.length - 1] || fullPath;
    const parentSeg = segs.length >= 2 ? `${segs[segs.length - 2]}/${baseName}` : baseName;
    return {
      summary: tr(
        `缺少前置工序产物文件（${baseName}），需补跑对应校验或构建步骤。`,
        `Missing upstream stage artifact (${baseName}); requires rebuilding the prerequisite check or asset.`,
      ),
      chips: [parentSeg],
      rawCode: sanitizeRawCodeForLocale(candidate),
    };
  }

  if (/unleased_vault_bundle_seal_blocked/i.test(candidate)) {
    return {
      summary: tr(
        "状态中枢租约门禁拦截：未持有有效工序租约，已阻断未登记直写封包。",
        "StateHub lease guard blocked an unleased Vault bundle write; active campaign lease required.",
      ),
      chips: [tr("需持租约写入", "Work lease required")],
      rawCode: sanitizeRawCodeForLocale(candidate),
    };
  }

  const unknownSeriesMatch = candidate.match(/Unknown series\s+['"]([^'"]+)['"]/i);
  if (unknownSeriesMatch) {
    const slug = unknownSeriesMatch[1] || "";
    return {
      summary: tr(
        `配音工作台尚未加载该剧季定义（${slug}），同步剧季配置后即可重试。`,
        `Series configuration (${slug}) is not yet registered in workbench; retry after syncing config.`,
      ),
      chips: slug ? [slug] : [],
      rawCode: candidate.length > 96 ? sanitizeRawCodeForLocale(candidate) : null,
    };
  }

  if (/narration_text_guard|unannotated_ascii_or_digit|Traceback \(most recent call last\)|render_narration failed/i.test(candidate)) {
    const beatMatches = Array.from(new Set(candidate.match(/\bB\d{2}\b/g) || [])).slice(0, 5);
    const ruleMatches = Array.from(
      new Set(Array.from(candidate.matchAll(/\[([a-z0-9_]{4,48})\]/gi), (m) => m[1] || "").filter(Boolean)),
    ).slice(0, 3);
    const chips: string[] = [];
    if (beatMatches.length > 0) {
      chips.push(tr(`涉及段落 ${beatMatches.join(", ")}`, `Beats ${beatMatches.join(", ")}`));
    }
    for (const r of ruleMatches) {
      chips.push(r);
    }
    const isTextGuard = /narration_text_guard|unannotated_ascii_or_digit|前置断句/i.test(candidate);
    return {
      summary: isTextGuard
        ? tr(
            "配音前置文本与断句门禁拦截：存在未转写数字、英文缩写或注音标签问题。",
            "Pre-TTS narration text/prosody guard blocked unannotated digits, symbols, or phoneme tags.",
          )
        : tr(
            "工序子进程执行异常退出，展开下方原始诊断码可查看完整调用栈。",
            "Stage worker subprocess exited with an exception; expand raw diagnostic detail for stack trace.",
          ),
      chips,
      rawCode: sanitizeRawCodeForLocale(candidate),
    };
  }

  const looksMachineChain =
    isMachineDiagnosticString(candidate) ||
    (candidate.length > 110 && !/[\u4e00-\u9fff]/.test(candidate) && /[_:/\\]/.test(candidate));
  if (looksMachineChain) {
    return {
      summary: tr(FAILSAFE_ALERT_SUMMARY_ZH, FAILSAFE_ALERT_SUMMARY_EN),
      chips: cleanExplicitChips.length > 0 ? cleanExplicitChips : [tr("诊断上下文已折叠", "Diagnostics collapsed")],
      rawCode: sanitizeRawCodeForLocale(explicitRawDiag || candidate),
    };
  }

  const prose = enSafe(rawZhOrPrimary, rawEnOrSecondary, "");
  const cleanProse = humanizeFn ? humanizeFn(prose) : prose;
  if (isMachineDiagnosticString(cleanProse)) {
    return {
      summary: tr(FAILSAFE_ALERT_SUMMARY_ZH, FAILSAFE_ALERT_SUMMARY_EN),
      chips: cleanExplicitChips.length > 0 ? cleanExplicitChips : [tr("诊断上下文已折叠", "Diagnostics collapsed")],
      rawCode: sanitizeRawCodeForLocale(explicitRawDiag || candidate),
    };
  }
  return {
    summary: cleanProse,
    chips: cleanExplicitChips,
    rawCode: explicitRawDiag ? sanitizeRawCodeForLocale(explicitRawDiag) : null,
  };
}

function persistFactoryLayout(state: AutoCastPageState): void {
  try {
    if (typeof localStorage === "undefined") return;
    if (Array.isArray(state.factoryCardOrder)) {
      localStorage.setItem(FACTORY_ORDER_STORAGE_KEY, JSON.stringify(state.factoryCardOrder));
    }
    if (Array.isArray(state.factoryCollapsedCards)) {
      localStorage.setItem(FACTORY_COLLAPSED_STORAGE_KEY, JSON.stringify(state.factoryCollapsedCards));
    }
  } catch {
    // Ignore storage quota errors
  }
}

function announceDeckUpdate(root: HTMLElement, message: string): void {
  const region = root.querySelector<HTMLElement>("#ac-lf-live-region");
  if (!region) return;
  region.textContent = "";
  requestAnimationFrame(() => {
    region.textContent = message;
  });
}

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

function rankLiveFloorNode(n: AutoCastLiveFloorNode): number {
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

function friendlyMachineName(nodeId: string, zh?: string | null, en?: string | null): string {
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

function getActionUiMeta(key: string): { label: string; cls: string } {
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
    default:
      return { label: humanizeInternalTerms(key), cls: "is-act-build" };
  }
}

function humanizeInternalTerms(text: string): string {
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
    .replace(/\brepublish_deleted\b/gi, tr("重发修复", "Republish Repair"));
}

function resolveAccountDisplay(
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

function shortStepWord(stepIndex: number, totalSteps = 7, stage?: AutoCastLiveFloorStage): string {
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

function friendlyStageName(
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

const NODE_CORE_SUB_ENGINE_ORDER: ReadonlyArray<string> = [
  "subtitle_engine",
  "voice_engine",
  "stage_engine",
  "qa_engine",
  "package_engine",
  "asset_engine",
];

function parseEditionSemverTuple(raw: string | null | undefined): [number, number, number] {
  const nums = [...String(raw ?? "0.0.0").matchAll(/\d+/g)].slice(0, 3).map((m) => Number(m[0] || 0));
  return [nums[0] ?? 0, nums[1] ?? 0, nums[2] ?? 0];
}

function compareEditionSemverTuple(a: string | null | undefined, b: string | null | undefined): number {
  const ta = parseEditionSemverTuple(a);
  const tb = parseEditionSemverTuple(b);
  for (let i = 0; i < 3; i += 1) {
    if (ta[i] !== tb[i]) return (ta[i] ?? 0) - (tb[i] ?? 0);
  }
  return 0;
}

function nodeSubEngineShortLabel(engId: string): string {
  const [baseId = "", scopedAcct = ""] = String(engId || "").split(":", 2);
  const suffix = scopedAcct ? ` [${scopedAcct}]` : "";
  switch (baseId) {
    case "subtitle_engine":
      return `${tr("字幕", "Sub")}${suffix}`;
    case "voice_engine":
      return `${tr("配音", "TTS")}${suffix}`;
    case "stage_engine":
      return `${tr("舞台", "Stage")}${suffix}`;
    case "qa_engine":
      return `${tr("审片", "QA")}${suffix}`;
    case "package_engine":
      return `${tr("封包", "Pkg")}${suffix}`;
    case "asset_engine":
      return `${tr("素材", "Asset")}${suffix}`;
    default:
      return engId;
  }
}

function shortProtocolTag(proto?: string | null): string {
  const clean = String(proto || "").trim();
  if (!clean) return "";
  if (clean === "manifest_pgid_respawn_v1") {
    return tr("热重载 · pgid_v1", "Hot-Reload · pgid_v1");
  }
  return clean;
}

function buildNodeProtocolTooltipLines(n: AutoCastLiveFloorNode): string[] {
  const lines: string[] = [];
  if (n.hotReloadProtocol || n.subprocessMode) {
    const protoTxt = n.hotReloadProtocol || "subprocess_v1";
    const spTxt = n.subprocessMode ? tr("短命子进程隔离已启用", "Isolated subprocess active") : tr("常驻守护", "Resident daemon");
    lines.push(tr(`热加载协议：${protoTxt}（${spTxt}）`, `Hot-reload protocol: ${protoTxt} (${spTxt})`));
  }
  const shaParts = [
    n.renderManifestSha ? `render:${n.renderManifestSha.slice(0, 8)}` : "",
    n.paperTheatreSha ? `theatre:${n.paperTheatreSha.slice(0, 8)}` : "",
    n.runtimeManifestSha ? `tts:${n.runtimeManifestSha.slice(0, 8)}` : "",
  ].filter(Boolean);
  if (shaParts.length > 0) {
    lines.push(tr(`运行时清单指纹：${shaParts.join(" · ")}`, `Runtime manifest SHAs: ${shaParts.join(" · ")}`));
  }
  if (n.subEngines && Object.keys(n.subEngines).length > 0) {
    const scopedAssets = Object.entries(n.subEngines)
      .filter(([k]) => k.startsWith("asset_engine:"))
      .map(([k, v]) => `${k.slice("asset_engine:".length)}=v${v}`);
    if (scopedAssets.length > 0) {
      lines.push(tr(`分账号素材库版本：${scopedAssets.join(" · ")}`, `Account asset packs: ${scopedAssets.join(" · ")}`));
    }
  }
  if (n.stagePlugins && Object.keys(n.stagePlugins).length > 0) {
    const pluginPairs = Object.entries(n.stagePlugins).map(([k, v]) => `${k}=v${v}`);
    lines.push(tr(`舞台插件：${pluginPairs.join(" · ")}`, `Stage plugins: ${pluginPairs.join(" · ")}`));
  }
  if (n.versionFenceState === "lagging" && (n.laggingSubEngines?.length ?? 0) > 0) {
    lines.push(tr(`版本栅栏拦截项：${n.laggingSubEngines!.join(", ")}`, `Version fence lagging: ${n.laggingSubEngines!.join(", ")}`));
  }
  return lines;
}

function buildNodeRuntimeSubEngineStripHtml(
  n: AutoCastLiveFloorNode,
  v3?: AutoCastV3DashboardSnapshot | null,
): string {
  if (n.nodeId === "PUB-03") return "";
  const se = n.subEngines;
  const hasSe = Boolean(se && Object.keys(se).length > 0);
  const hasProto = Boolean(n.hotReloadProtocol) || n.subprocessMode === true;
  if (!hasSe && !hasProto) return "";

  const headCode =
    v3?.edition_telemetry?.headTargetEditionCode ||
    (v3?.edition_telemetry?.headTargetEdition ? `Std ${v3.edition_telemetry.headTargetEdition}` : "Std 2.7");
  const lagSet = new Set(
    (n.laggingSubEngines || []).map((item) => String(item.split(":")[0] || "").trim()).filter(Boolean),
  );
  const fencePillHtml =
    n.versionFenceState === "lagging"
      ? `<span class="ac-lf-proto-pill is-fenced tabular" data-tip-body="${esc(tr(`版本栅栏拦截：${(n.laggingSubEngines || []).join(", ")}`, `Version fenced: ${(n.laggingSubEngines || []).join(", ")}`))}">${esc(tr(`栅栏拦截 (${lagSet.size || 1})`, `Fenced (${lagSet.size || 1})`))}</span>`
      : n.versionFenceState === "aligned"
        ? `<span class="ac-lf-proto-pill is-aligned tabular" data-tip-body="${esc(tr(`全部子引擎满足 ${headCode} 版本栅栏（HTTP 409 保护已启用）`, `All sub-engines satisfy ${headCode} version fence (HTTP 409 guard active)`))}">${esc(tr(`栅栏对齐 · ${headCode}`, `Fence OK · ${headCode}`))}</span>`
        : "";

  const shaHint = [
    n.renderManifestSha ? `render:${n.renderManifestSha.slice(0, 8)}` : "",
    n.paperTheatreSha ? `kit:${n.paperTheatreSha.slice(0, 8)}` : "",
    n.runtimeManifestSha ? `tts:${n.runtimeManifestSha.slice(0, 8)}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const protoTip = [
    n.hotReloadProtocol ? `protocol=${n.hotReloadProtocol}` : "",
    n.subprocessMode ? tr("短命子进程隔离", "Isolated subprocess") : "",
    shaHint,
  ]
    .filter(Boolean)
    .join(" · ");
  const protoLabel = n.hotReloadProtocol
    ? shortProtocolTag(n.hotReloadProtocol)
    : n.subprocessMode
      ? tr("短命子进程", "Subprocess")
      : "";
  const protoPillHtml = protoLabel
    ? `<span class="ac-lf-proto-pill is-hotreload mono tabular"${protoTip ? ` data-tip-body="${esc(protoTip)}"` : ""}>${esc(protoLabel)}</span>`
    : "";

  const seChipsHtml = hasSe
    ? NODE_CORE_SUB_ENGINE_ORDER.map((engId) => {
        const ver = se?.[engId];
        if (!ver) return "";
        const isLag = lagSet.has(engId);
        const targetLatest = v3?.edition_telemetry?.subEngines?.[engId]?.latestSemver?.trim() || "";
        const isHeadVer = Boolean(targetLatest && compareEditionSemverTuple(ver, targetLatest) >= 0);
        const cls = isLag ? "is-lag" : isHeadVer ? "is-head" : "";
        return `<span class="ac-lf-node-se-chip ${cls} mono tabular" data-node-se="${esc(engId)}">${esc(`${nodeSubEngineShortLabel(engId)} v${ver}`)}</span>`;
      })
        .filter(Boolean)
        .join("")
    : "";

  return `
    <div class="ac-lf-node-runtime-strip" data-lf-node-runtime="${esc(n.nodeId)}">
      ${fencePillHtml || protoPillHtml ? `<div class="ac-lf-node-proto-row">${fencePillHtml}${protoPillHtml}</div>` : ""}
      ${seChipsHtml ? `<div class="ac-lf-node-se-pills">${seChipsHtml}</div>` : ""}
    </div>
  `;
}

function buildClusterComputeFenceSummaryHtml(lf: AutoCastStoredLiveFloorSnapshot): string {
  const computeNodes = (lf.nodes || []).filter(
    (n) => n.nodeId !== "PUB-03" && ((n.subEngines && Object.keys(n.subEngines).length > 0) || Boolean(n.hotReloadProtocol)),
  );
  if (computeNodes.length === 0) return "";
  const alignedCnt = computeNodes.filter((n) => n.versionFenceState !== "lagging").length;
  const itemsHtml = computeNodes
    .map((n) => {
      const subVer = n.subEngines?.subtitle_engine ? `Sub v${n.subEngines.subtitle_engine}` : "";
      const ttsVer = n.subEngines?.voice_engine ? `TTS v${n.subEngines.voice_engine}` : "";
      const proto = n.hotReloadProtocol
        ? n.hotReloadProtocol === "manifest_pgid_respawn_v1"
          ? "pgid_v1"
          : n.hotReloadProtocol
        : n.subprocessMode
          ? "subproc"
          : "";
      const meta = [subVer, ttsVer, proto].filter(Boolean).join(" · ");
      const isLag = n.versionFenceState === "lagging";
      return `
        <span class="ac-lf-fence-node-chip ${isLag ? "is-lag" : "is-ok"} tabular" data-fence-node="${esc(n.nodeId)}">
          <strong>${esc(n.nodeId)}</strong>
          ${meta ? `<span class="mono">${esc(meta)}</span>` : ""}
        </span>
      `;
    })
    .join("");
  return `
    <div class="ac-lf-cluster-fence-bar" aria-label="${esc(tr("算力节点版本栅栏与热重载对齐", "Compute Node Version Fence & Hot-Reload Parity"))}">
      <span class="ac-lf-cluster-fence-title">${esc(tr(`算力节点版本栅栏（${alignedCnt}/${computeNodes.length} 台对齐）`, `Compute Fence Parity (${alignedCnt}/${computeNodes.length} aligned)`))}</span>
      <div class="ac-lf-cluster-fence-chips">${itemsHtml}</div>
    </div>
  `;
}

function buildV3StatePlanePanelHtml(
  ac: AutoCastView,
  lf: AutoCastStoredLiveFloorSnapshot,
  state: AutoCastPageState,
): string {
  const v3 = lf.v3Snapshot;
  if (!v3 || !v3.conservation_check) return "";
  const cc = v3.conservation_check;
  const tp = v3.throughput;
  const qCount = cc.quarantined_count;
  const activeAcctFilter = state.liveAccountFilter || null;

  const runtimeByAcct = new Map<string, AutoCastLiveFloorNodeAccountRuntime>();
  for (const n of lf.nodes || []) {
    for (const rt of n.accountsRuntime || []) {
      runtimeByAcct.set(rt.accountId, rt);
    }
  }

  const acctCardsHtml = Object.values(v3.accounts || {})
    .map((a) => {
      const disp = resolveAccountDisplay(ac, v3, a.account_id);
      const rt = runtimeByAcct.get(a.account_id);
      const ab = a.action_breakdown || {};
      const swapVid = Number(ab.swap_video || 0);
      const swapCov = Number(ab.swap_cover || 0);
      const swapCopy = Number(ab.swap_copy || 0);
      const swapCar = Number(ab.swap_carousel || 0);
      const pubNew = Number(ab.publish_new || 0);
      const repub = Number(ab.republish_deleted || 0);
      const pct = a.total_active > 0 ? Math.min(100, Math.round((a.aligned_count / a.total_active) * 100)) : 100;
      const isSel = activeAcctFilter === a.account_id;

      const cpol = v3.overview?.accounts_meta?.[a.account_id]?.cooldown_policy;
      const nowMs = Date.now();
      const heldEntries: Array<[string, string]> = [];
      if (cpol?.enabled) {
        if (cpol.write_hold_until && Date.parse(String(cpol.write_hold_until)) > nowMs) {
          heldEntries.push(["write_hold", String(cpol.write_hold_until)]);
        }
        if (cpol.action_holds && typeof cpol.action_holds === "object") {
          for (const [hk, hv] of Object.entries(cpol.action_holds)) {
            if (typeof hv === "string" && Date.parse(hv) > nowMs) {
              heldEntries.push([hk, hv]);
            }
          }
        }
      }
      const hasCooldownHold = heldEntries.length > 0;
      const maxHoldUntil = hasCooldownHold
        ? heldEntries.reduce((best, [, u]) => (Date.parse(u) > Date.parse(best) ? u : best), heldEntries[0]![1])
        : "";
      const holdDateShort = maxHoldUntil ? maxHoldUntil.slice(5, 10) : "";
      const holdLabel = heldEntries.some(([k]) => k === "write_hold")
        ? tr(`全量冻结至 ${holdDateShort}`, `Write Hold → ${holdDateShort}`)
        : tr(`冷静期冻结至 ${holdDateShort}`, `Cooldown → ${holdDateShort}`);

      const rtBadge = rt && rt.stateKind === "running"
        ? `<span class="ac-lf-acct-rt-pill is-running"><i class="ac-lf-pulse-dot"></i>${esc(enSafe(rt.stateLabel, rt.stateLabelEn, rt.stateKind))}</span>`
        : hasCooldownHold
          ? `<span class="ac-lf-acct-rt-pill is-cooldown">${esc(holdLabel)}</span>`
          : rt
            ? `<span class="ac-lf-acct-rt-pill is-${esc(rt.stateKind)}">${esc(enSafe(rt.stateLabel, rt.stateLabelEn, rt.stateKind))}</span>`
            : a.warmup_daily_cap === 0
              ? `<span class="ac-lf-acct-rt-pill is-warmup">${esc(tr("养号静默期", "Warm-up"))}</span>`
              : `<span class="ac-lf-acct-rt-pill is-idle">${esc(tr("待命", "Standby"))}</span>`;

      const acctEd = v3.edition_telemetry?.accounts?.[a.account_id];
      const headEdStr = String(acctEd?.headTargetEdition || "").trim();
      const headCode = acctEd?.headTargetEditionCode || (headEdStr ? `Std ${headEdStr}` : "");
      const editionTags = (() => {
        if (!acctEd || !(acctEd.totalAnimations > 0) || !headCode) return "";
        const pills: string[] = [
          `<span class="ac-lf-mini-pill ${acctEd.vaultBelowHeadCount === 0 ? "is-edition-head" : "is-edition"} tabular">${esc(`${headCode} ${acctEd.vaultAtHeadCount}/${acctEd.totalAnimations}`)}</span>`,
        ];
        const byEd = acctEd.vaultByEdition || {};
        const lowerEntries = Object.entries(byEd)
          .filter(([edKey, cnt]) => Number(cnt) > 0 && edKey !== headEdStr && `Std ${edKey}` !== headCode)
          .sort(([aKey], [bKey]) => bKey.localeCompare(aKey, undefined, { numeric: true }));
        for (const [edKey, cnt] of lowerEntries) {
          const lbl = edKey.startsWith("0.0") ? tr("待封存", "Unsealed") : `Std ${edKey}`;
          pills.push(`<span class="ac-lf-mini-pill is-edition tabular">${esc(`${lbl} ${cnt}`)}</span>`);
        }
        return pills.join("");
      })();

      const buildAud = Number(ab.build_audio || 0);
      const buildSrt = Number(ab.build_srt || 0);
      const buildVid = Number(ab.build_video || 0);
      const buildCov = Number(ab.build_cover || 0);
      const buildStageSum = buildAud + buildSrt + buildVid + buildCov;
      const buildPendingTags =
        a.vault_pending_count > 0
          ? buildStageSum > 0
            ? [
                buildAud > 0 ? `<span class="ac-lf-mini-pill is-build tabular">${esc(tr(`待配音 ${buildAud}`, `Voice ${buildAud}`))}</span>` : "",
                buildSrt > 0 ? `<span class="ac-lf-mini-pill is-build tabular">${esc(tr(`待字幕 ${buildSrt}`, `Sub ${buildSrt}`))}</span>` : "",
                buildVid > 0 ? `<span class="ac-lf-mini-pill is-build tabular">${esc(tr(`待渲染 ${buildVid}`, `Render ${buildVid}`))}</span>` : "",
                buildCov > 0 ? `<span class="ac-lf-mini-pill is-build tabular">${esc(tr(`待封面 ${buildCov}`, `Cover ${buildCov}`))}</span>` : "",
              ]
                .filter(Boolean)
                .join("")
            : `<span class="ac-lf-mini-pill is-build tabular">${esc(tr(`待制作 ${a.vault_pending_count}`, `Build ${a.vault_pending_count}`))}</span>`
          : "";

      const actionTags = [
        editionTags,
        hasCooldownHold ? `<span class="ac-lf-mini-pill is-cooldown tabular">${esc(tr(`冻结 ${heldEntries.length} 类写入`, `${heldEntries.length} holds`))}</span>` : "",
        swapVid > 0 ? `<span class="ac-lf-mini-pill is-swap tabular">${esc(tr(`换视频 ${swapVid}`, `Video ${swapVid}`))}</span>` : "",
        swapCov > 0 ? `<span class="ac-lf-mini-pill is-cover tabular">${esc(tr(`换封面 ${swapCov}`, `Cover ${swapCov}`))}</span>` : "",
        swapCopy > 0 ? `<span class="ac-lf-mini-pill is-copy tabular">${esc(tr(`换文案 ${swapCopy}`, `Copy ${swapCopy}`))}</span>` : "",
        swapCar > 0 ? `<span class="ac-lf-mini-pill is-swap tabular">${esc(tr(`换图文 ${swapCar}`, `Carousel ${swapCar}`))}</span>` : "",
        pubNew > 0 ? `<span class="ac-lf-mini-pill is-prem tabular">${esc(tr(`待首发 ${pubNew}`, `Premiere ${pubNew}`))}</span>` : "",
        repub > 0 ? `<span class="ac-lf-mini-pill is-repub tabular">${esc(tr(`重发 ${repub}`, `Republish ${repub}`))}</span>` : "",
        buildPendingTags,
      ]
        .filter(Boolean)
        .join("");

      const tipLines = [
        tr(`内部编号（ID）：${a.account_id}`, `Internal ID: ${a.account_id}`),
        tr(
          `对齐进度：${a.aligned_count} / ${a.total_active}（${pct}%） · 待制作 ${a.vault_pending_count} · 平台待同步 ${a.live_pending_count}`,
          `Aligned: ${a.aligned_count} / ${a.total_active} (${pct}%) · Build ${a.vault_pending_count} · Live ${a.live_pending_count}`,
        ),
        hasCooldownHold
          ? tr(
              `冷静期冻结：${heldEntries.map(([hk]) => (hk === "write_hold" ? "全量写入" : hk)).join(", ")}（至 ${maxHoldUntil}）${cpol?.reason ? ` · ${cpol.reason}` : ""}`,
              `Cooldown hold: ${heldEntries.map(([hk]) => hk).join(", ")} (until ${maxHoldUntil})${cpol?.reason ? ` · ${cpol.reason}` : ""}`,
            )
          : "",
        acctEd && acctEd.totalAnimations > 0
          ? tr(
              `总版本水位：${headCode || "Std 2.7"} ${acctEd.vaultAtHeadCount}/${acctEd.totalAnimations} 集（基线 Std ${acctEd.targetEdition} ${acctEd.vaultAtTargetCount}/${acctEd.totalAnimations}）`,
              `Edition Watermark: ${headCode || "Std 2.7"} ${acctEd.vaultAtHeadCount}/${acctEd.totalAnimations} (Floor Std ${acctEd.targetEdition} ${acctEd.vaultAtTargetCount}/${acctEd.totalAnimations})`,
            )
          : "",
        rt?.currentItem ? tr(`当前处理：${rt.currentItem}`, `Current: ${rt.currentItem}`) : "",
        rt && (rt.sessionVerified ?? 0) > 0
          ? tr(`本轮已核验：${rt.sessionVerified} 集`, `Verified this session: ${rt.sessionVerified}`)
          : "",
      ];

      return `
        <button type="button" class="ac-lf-v3-acct-card ${isSel ? "is-selected" : ""} ${!a.conservation_ok ? "is-error" : ""}" data-lf-acct="${esc(a.account_id)}" aria-pressed="${isSel ? "true" : "false"}">
          <div class="ac-lf-v3-acct-head">
            <div class="ac-lf-v3-acct-identity">
              <strong class="ac-lf-v3-acct-name">${esc(disp.label)}</strong>
              <span class="ac-lf-v3-acct-id mono" title="${esc(tr("账号内部 ID", "Internal account ID"))}">${esc(a.account_id)}</span>
              ${infoTipHtml(disp.label, tipLines)}
            </div>
            ${rtBadge}
          </div>
          <div class="ac-lf-v3-acct-metrics tabular">
            <span><strong>${a.aligned_count}</strong> / ${a.total_active} ${esc(tr("已对齐", "aligned"))}</span>
            <span class="ac-lf-v3-acct-sub">${esc(tr(`待制作 ${a.vault_pending_count} · 待同步 ${a.live_pending_count}`, `Build ${a.vault_pending_count} · Live ${a.live_pending_count}`))}</span>
          </div>
          <div class="ac-progress-track">
            <div class="ac-progress-seg ac-seg-verified" style="width:${pct}%"></div>
          </div>
          <div class="ac-lf-v3-acct-tags">
            ${actionTags || `<span class="ac-lf-mini-pill is-done">${esc(tr("全部对齐 ✓", "All aligned ✓"))}</span>`}
          </div>
        </button>
      `;
    })
    .join("");

  const warmupChips = Object.entries(v3.warmup_status || {})
    .map(([aid, w]) => {
      const disp = resolveAccountDisplay(ac, v3, aid);
      return `<span class="ac-arch-chip ${w.ready_for_d3_unlock ? "is-healthy" : "is-warn"} tabular">
        ${esc(
          tr(
            `${disp.label} 首发储备 ${w.vault_sealed_ready}/${w.total_reserve} (${w.target_unlock_date || "D3"})`,
            `${disp.label} Launch Reserve ${w.vault_sealed_ready}/${w.total_reserve} (${w.target_unlock_date || "D3"})`,
          ),
        )}
      </span>`;
    })
    .join("");

  const vaultChip =
    v3.vault && typeof v3.vault.free_tib === "number"
      ? `<span class="ac-arch-chip ${v3.vault.vault_mounted === false ? "is-error" : "is-healthy"} tabular">
          ${esc(
            tr(
              `片库余 ${v3.vault.free_tib.toFixed(1)} / ${(v3.vault.total_tib ?? v3.vault.free_tib).toFixed(1)} TiB`,
              `Vault ${v3.vault.free_tib.toFixed(1)} / ${(v3.vault.total_tib ?? v3.vault.free_tib).toFixed(1)} TiB free`,
            ),
          )}
        </span>`
      : "";

  const stageById = new Map<string, AutoCastLiveFloorStage>();
  for (const st of lf.stages || []) {
    stageById.set(st.id, st);
  }
  const mapBottleneckStageId = (raw: string): string => {
    const clean = raw.trim().toLowerCase();
    if (clean === "build_audio") return "audio";
    if (clean === "build_srt") return "srt";
    if (clean === "build_video") return "video";
    if (clean === "build_cover") return "cover";
    if (clean === "publish_new" || clean === "swap_video" || clean === "swap_cover" || clean === "swap_copy" || clean === "swap_carousel" || clean === "republish_deleted") return "publish";
    return clean;
  };
  const diagChips = (v3.bottlenecks || [])
    .filter((b) => {
      const codeLower = String(b.code || "").toLowerCase();
      const isPerf = b.kind === "performance" || codeLower.startsWith("slow_") || b.level === "info";
      if (!isPerf) return true;
      const mappedStage = b.stage ? stageById.get(mapBottleneckStageId(String(b.stage))) : undefined;
      if (!mappedStage) return true;
      return mappedStage.activeCount > 0 || (mappedStage.queuedCount ?? 0) > 0;
    })
    .slice(0, 6)
    .map((b) => {
      const codeLower = String(b.code || "").toLowerCase();
      const isPerf = b.kind === "performance" || codeLower.startsWith("slow_") || b.level === "info";
      const isCapacity = !isPerf && (b.kind === "capacity" || codeLower.startsWith("no_online_") || codeLower.startsWith("capacity_"));
      const isError = !isPerf && !isCapacity;
      const chipCls = isPerf ? "is-perf" : isError ? "is-error" : "is-warn";
      const prefix = isPerf
        ? tr("性能提示", "Perf Hint")
        : isError
          ? tr("异常报错", "Error")
          : tr("需关注", "Attention");
      const titleText = humanizeInternalTerms(enSafe(b.title, b.title_en, b.code));
      const detailText = humanizeInternalTerms(enSafe(b.detail, b.detail_en, ""));
      return (
        `<span class="ac-arch-chip ${chipCls} tabular" data-tip-title="${esc(prefix)}" data-tip-body="${esc(detailText || titleText)}">` +
        `${esc(prefix)}：${esc(titleText)}</span>`
      );
    })
    .join("");

  return `
    <section class="ac-lf-v3-conservation-card" aria-label="${esc(tr("状态守恒总控与分账号实时账本", "State Conservation & Account Ledgers"))}">
      <div class="ac-lf-v3-summary-row">
        <div class="ac-lf-strip-left">
          <span class="ac-arch-chip ${v3.invariants_ok ? "is-healthy" : "is-error"} tabular">
            ${esc(
              v3.invariants_ok
                ? tr(
                    `守恒恒等 · ${cc.aligned_count} 对齐 + ${cc.vault_pending_count} 待制作 + ${cc.live_pending_count} 待同步 + ${cc.quarantined_count} 隔离 = ${cc.total_active}`,
                    `Conserved · ${cc.aligned_count} aligned + ${cc.vault_pending_count} build + ${cc.live_pending_count} live + ${cc.quarantined_count} quarantined = ${cc.total_active}`,
                  )
                : tr("守恒不变量异常！", "Invariant Drift!"),
            )}
          </span>
          <span class="ac-arch-chip is-healthy tabular">
            ${esc(
              tp.stages_per_hour !== undefined || tp.sealed_ep_per_hour !== undefined
                ? typeof tp.stages_per_hour === "number" && tp.stages_per_hour > 0
                  ? typeof tp.sealed_ep_per_hour === "number" && tp.sealed_ep_per_hour > 0
                    ? tr(
                        `成片 ${tp.sealed_ep_per_hour} 集/时 · 工序 ${tp.stages_per_hour} 次/时（活跃 ${tp.active_burst_min ?? tp.window_min}m 落盘 ${tp.committed_stages} · 回执 ${tp.published_acks}）`,
                        `Sealed ${tp.sealed_ep_per_hour} ep/h · Stages ${tp.stages_per_hour}/h (active ${tp.active_burst_min ?? tp.window_min}m: ${tp.committed_stages} commits · ${tp.published_acks} acks)`,
                      )
                    : tr(
                        `成片封装中 · 工序 ${tp.stages_per_hour} 次/时（活跃 ${tp.active_burst_min ?? tp.window_min}m 落盘 ${tp.committed_stages} · 回执 ${tp.published_acks}）`,
                        `Sealing · Stages ${tp.stages_per_hour}/h (active ${tp.active_burst_min ?? tp.window_min}m: ${tp.committed_stages} commits · ${tp.published_acks} acks)`,
                      )
                  : tr(
                      `成片 0 集/时 · 工序 0 次/时（近 ${tp.window_min}m 落盘 ${tp.committed_stages} · 回执 ${tp.published_acks}）`,
                      `Sealed 0 ep/h · Stages 0/h (${tp.window_min}m: ${tp.committed_stages} commits · ${tp.published_acks} acks)`,
                    )
                : tr(
                    `吞吐 ${tp.ep_per_hour} 集/小时（近 ${tp.window_min}m 完成 ${tp.committed_stages} · 回执 ${tp.published_acks}）`,
                    `Throughput ${tp.ep_per_hour} ep/h (${tp.window_min}m commits ${tp.committed_stages} · acks ${tp.published_acks})`,
                  ),
            )}
          </span>
          <span class="ac-arch-chip ${qCount === 0 ? "is-healthy" : "is-error"} tabular">
            ${esc(qCount === 0 ? tr("隔离区 0 集", "Quarantine 0") : tr(`隔离区 ${qCount} 集`, `Quarantined ${qCount}`))}
          </span>
          ${buildQuarantineRepairChipHtml(v3)}
          ${vaultChip}
          ${warmupChips}
        </div>
      </div>
      ${acctCardsHtml ? `<div class="ac-lf-v3-acct-grid">${acctCardsHtml}</div>` : ""}
      ${diagChips ? `<div class="ac-lf-v3-diag-row">${diagChips}</div>` : ""}
    </section>
  `;
}

function buildQuarantineRepairChipHtml(v3: AutoCastV3DashboardSnapshot): string {
  const qr = v3.quarantine_repair;
  if (!qr) return "";
  const chipCls =
    qr.status === "alert" || qr.exhausted_count > 0
      ? "is-error"
      : qr.in_flight || qr.status === "running" || qr.status === "queued"
        ? "is-perf"
        : qr.enabled
          ? "is-healthy"
          : "is-warn";
  const label = !qr.enabled
    ? tr("自动修复 · 已停用", "Auto-Repair · Disabled")
    : qr.in_flight || qr.status === "running"
      ? tr(
          `自动修复中…（已自愈 ${qr.repaired_total} 集）`,
          `Auto-Repairing… (${qr.repaired_total} healed)`,
        )
      : qr.exhausted_count > 0
        ? tr(
            `自动修复 · 待人工复核 ${qr.exhausted_count} 集（已自愈 ${qr.repaired_total} 集）`,
            `Auto-Repair · ${qr.exhausted_count} need review (${qr.repaired_total} healed)`,
          )
        : qr.queued_count + qr.cooldown_retry_count > 0
          ? tr(
              `自动修复 · 排队待修 ${qr.queued_count + qr.cooldown_retry_count} 集（已自愈 ${qr.repaired_total} 集）`,
              `Auto-Repair · ${qr.queued_count + qr.cooldown_retry_count} queued (${qr.repaired_total} healed)`,
            )
          : Number(qr.repaired_l0_total || 0) > 0
            ? tr(
                `自动修复 · 已自愈 ${qr.repaired_total} 集 (L0 ${qr.repaired_l0_total} / L1 ${qr.repaired_l1_total} / L2 ${qr.repaired_l2_total})`,
                `Auto-Repair · ${qr.repaired_total} healed (L0 ${qr.repaired_l0_total} / L1 ${qr.repaired_l1_total} / L2 ${qr.repaired_l2_total})`,
              )
            : tr(
                `自动修复 · 已自愈 ${qr.repaired_total} 集 (L1 ${qr.repaired_l1_total} / L2 ${qr.repaired_l2_total})`,
                `Auto-Repair · ${qr.repaired_total} healed (L1 ${qr.repaired_l1_total} / L2 ${qr.repaired_l2_total})`,
              );
  return `<span class="ac-arch-chip ${chipCls} tabular" data-lf-qrepair-chip="${esc(qr.status)}">${esc(label)}</span>`;
}

function formatAsciiEpisodeSlug(itemId?: string, episodeKey?: string): string {
  const rawCand = (itemId || "").trim() || String(episodeKey || "").split(":").pop()?.trim() || "";
  const asciiCand = rawCand.replace(/[\u4e00-\u9fff]+/g, "").replace(/[_-]+/g, "_").replace(/^_+|_+$/g, "");
  const m = /^(\d{1,3})(?:_(.+))?$/.exec(asciiCand);
  if (m && m[1]) {
    const num = String(Number(m[1])).padStart(2, "0");
    const slug = (m[2] || "").replace(/_/g, " ").trim();
    return slug ? `Ep ${num} · ${slug}` : `Ep ${num}`;
  }
  if (asciiCand) return asciiCand.replace(/_/g, " ");
  return "Episode";
}

function resolveRepairCategoryLabel(
  cat?: string,
  files?: string[],
  rawHint?: string,
): string {
  const joined = `${(cat || "").toLowerCase()} ${(files || []).join(" ").toLowerCase()} ${(rawHint || "").toLowerCase()}`;
  if (joined.includes(".season.json") || joined.includes("storyboard") || joined.includes("season_config")) {
    return tr("剧季配置与脚本", "Season & Script");
  }
  if (joined.includes("narration_guard") || joined.includes("narration.json")) {
    return tr("旁白断句与注音", "Narration & Prosody");
  }
  if (joined.includes("subtitle_typography") || joined.includes("captions.json") || joined.includes("subtitles.srt")) {
    return tr("字幕时间轴与排版", "Subtitle & Timing");
  }
  if (
    joined.includes("visual_qa") ||
    joined.includes("visual_review_report") ||
    joined.includes("score.json") ||
    joined.includes("cover")
  ) {
    return tr("视觉审片与排版", "Visual QA & Layout");
  }
  if (joined.includes("schema_or_syntax")) {
    return tr("结构与语法校验", "Schema & Syntax");
  }
  return tr("门禁质检自愈", "Guardrail Triage");
}

function describeRepairedArtifactTarget(files: string[], cat?: string): string {
  const lower = files.map((f) => f.toLowerCase());
  const parts: string[] = [];
  if (lower.some((f) => f.endsWith(".season.json") || f.includes("storyboard"))) {
    parts.push(tr("剧季脚本配置", "season script config"));
  }
  if (lower.some((f) => f.includes("narration.json"))) {
    parts.push(tr("旁白断句与注音", "narration & prosody"));
  }
  if (lower.some((f) => f.includes("captions.json") || f.includes("subtitles.srt"))) {
    parts.push(tr("字幕与词界时间轴", "subtitle & word timing"));
  }
  if (lower.some((f) => f.includes("visual_review_report") || f.includes("score.json"))) {
    parts.push(tr("审片质检报告", "visual QA report"));
  }
  if (parts.length > 0) return parts.join(tr("、", ", "));
  const c = (cat || "").trim().toLowerCase();
  if (c === "narration_guard") return tr("旁白门禁项", "narration guardrails");
  if (c === "subtitle_typography") return tr("字幕排版与时间轴", "subtitle alignment");
  if (c === "stage_wiring") return tr("通道工序豁免收敛", "stage wiring skip");
  if (c === "routing_mismatch") return tr("通道路由亲和重置", "channel routing reset");
  if (c === "visual_qa_or_composition") return tr("画面审片与排版", "visual layout");
  return tr("源文件门禁项", "source guardrail items");
}

function formatRepairEngineBadge(ev?: AutoCastV3QuarantineRepairEvent | null): string {
  if (!ev) return tr("待分配诊断引擎", "Pending engine assignment");
  if (ev.tier === "L0_control_plane") {
    return tr("L0 控制面零Token编排自愈", "L0 Zero-Token Control-Plane Heal");
  }
  if (ev.tier === "L1_deterministic") {
    return tr("L1 零Token确定性规则引擎", "L1 Zero-Token Rule Engine");
  }
  const rawCli = (ev.agent_cli || "").trim().toLowerCase();
  const rawModel = (ev.agent_model || "").trim();
  const rawEffort = (ev.agent_effort || "").trim();
  let spec = rawModel ? `${rawCli ? `${rawCli}:` : ""}${rawModel}${rawEffort ? `@${rawEffort}` : ""}` : "";
  if (!spec) {
    const m = /L2\s*\(([^)]+)\)/i.exec(`${ev.summary_en || ""} ${ev.summary || ""}`);
    if (m && m[1]) spec = m[1].trim();
  }
  const lowerSpec = `${rawCli} ${spec}`.toLowerCase();
  let vendor = "Agent";
  if (lowerSpec.includes("deepseek") || lowerSpec.startsWith("dsh")) vendor = "DeepSeek";
  else if (lowerSpec.includes("codex") || lowerSpec.includes("gpt")) vendor = "Codex";
  else if (lowerSpec.includes("gemini") || lowerSpec.startsWith("agy")) vendor = "Gemini";
  return spec ? `${vendor} · ${spec}` : tr("L2 智能体诊断", "L2 Agent Triage");
}

function humanizeAttemptLogSummary(ev: AutoCastV3QuarantineRepairEvent, stFrom: string, stTo: string): string {
  const raw = `${ev.summary_en || ""} ${ev.summary || ""}`.trim();
  const lower = raw.toLowerCase();
  if (lower.includes("agent_made_no_file_changes")) {
    return tr("智能体诊断后未改写源文件（无安全落盘变更）", "Agent inspected files and made no source edits");
  }
  if (lower.includes("timeout")) {
    return tr("诊断执行超时，已安全中止并回滚临时状态", "Attempt timed out and rolled back cleanly");
  }
  if (ev.status === "repaired" || ev.ok) {
    const files = (ev.changed_files || []).map((f) => enSafe(f, null, "source-file")).filter(Boolean);
    const target = describeRepairedArtifactTarget(files, ev.category);
    const route = ev.retry_stage && ev.retry_stage !== ev.stage ? `${stFrom} → ${stTo}` : stTo;
    return tr(`修复${target}并通过门禁复验（流转：${route}）`, `Repaired ${target} and passed guardrails (${route})`);
  }
  const fallback = humanizeInternalTerms(
    enSafe(ev.summary, ev.summary_en, tr("修改未通过门禁复验，已原子回滚", "Failed guardrail verification; rolled back")),
  );
  return fallback;
}

interface QuarantineWorkOrder {
  episodeKey: string;
  accountId: string;
  accountLabel: string;
  seriesId: string;
  seriesLabel: string;
  episodeLabel: string;
  latestEvent: AutoCastV3QuarantineRepairEvent | null;
  attempts: AutoCastV3QuarantineRepairEvent[];
  currentlyQuarantined: boolean;
  quarantinedFailCount: number;
  quarantinedErrorCode: string | null;
  stage: string;
  retryStage: string;
  bucket: "active" | "healed";
  sortRank: number;
  statusCls: string;
  statusLabel: string;
  tierCls: string;
  tierLabel: string;
  categoryLabel: string;
  narrative: string;
  uniqueFiles: string[];
  engineBadge: string;
  latestAt: string;
}

function collectLiveQuarantinedInfo(v3: AutoCastV3DashboardSnapshot): {
  keys: Set<string>;
  hasAuthoritativeList: boolean;
  byKey: Map<string, { stage: string; failCount: number; lastErrorCode: string | null; updatedAt: string; ownerAccountId?: string }>;
} {
  const qrActive = Number(v3.quarantine_repair?.quarantined_active ?? 0);
  const qDepth = Number(v3.queue_depth?.quarantined ?? qrActive);
  const keys = new Set<string>();
  const byKey = new Map<
    string,
    { stage: string; failCount: number; lastErrorCode: string | null; updatedAt: string; ownerAccountId?: string }
  >();

  const qTop = Array.isArray(v3.quarantined_top) ? v3.quarantined_top : [];
  for (const item of qTop) {
    const ek = String(item.episode_key || "").trim();
    if (!ek) continue;
    keys.add(ek);
    byKey.set(ek, {
      stage: String(item.stage || "cover").trim(),
      failCount: Math.max(1, Number(item.fail_count || 1)),
      lastErrorCode: item.last_error_code || null,
      updatedAt: String(item.updated_at || ""),
      ownerAccountId: item.owner_account_id,
    });
  }

  let overviewHasEpisodes = false;
  for (const s of v3.overview?.series || []) {
    if (!Array.isArray(s.episodes) || s.episodes.length === 0) continue;
    overviewHasEpisodes = true;
    for (const ep of s.episodes) {
      if (ep.st === "quarantined" && ep.id) {
        const ek = `${s.account_id}:${s.series_id}:${ep.id}`;
        keys.add(ek);
      }
    }
  }

  if (qrActive === 0 && qDepth === 0 && qTop.length === 0) {
    return { keys: new Set<string>(), hasAuthoritativeList: true, byKey };
  }
  const hasAuthoritativeList = overviewHasEpisodes || (qTop.length > 0 && qTop.length >= qrActive);
  return { keys, hasAuthoritativeList, byKey };
}

function lookupOverviewEpisodeMeta(
  v3: AutoCastV3DashboardSnapshot,
  episodeKey: string,
): { seriesDisplayName?: string; episodeTitle?: string } {
  const parts = episodeKey.split(":");
  if (parts.length < 3) return {};
  const [aid, sid, ...rest] = parts;
  const itemId = rest.join(":");
  for (const s of v3.overview?.series || []) {
    if (s.account_id === aid && s.series_id === sid) {
      const ep = (s.episodes || []).find((e) => e.id === itemId);
      return {
        seriesDisplayName: s.display_name,
        episodeTitle: ep?.t,
      };
    }
  }
  return {};
}

function buildQuarantineRepairPanelHtml(
  ac: AutoCastView,
  lf: AutoCastStoredLiveFloorSnapshot,
  state: AutoCastPageState,
): string {
  const v3 = lf.v3Snapshot;
  const qr = v3?.quarantine_repair;
  if (!v3 || !qr) return "";

  const activeAcct = state.liveAccountFilter || null;
  const maxAtt = Math.max(1, Number(qr.max_attempts_per_digest ?? 2));
  const cooldownMin = Math.max(1, Math.round(Number(qr.cooldown_sec ?? 300) / 60));
  const pendingTotal = Math.max(0, Number(qr.queued_count || 0) + Number(qr.cooldown_retry_count || 0));

  const statusMeta = !qr.enabled
    ? { label: tr("已停用", "Disabled"), sub: tr("自动修复开关已关闭", "Auto-repair disabled"), cls: "is-muted" }
    : qr.in_flight || qr.status === "running"
      ? { label: tr("自动修复中", "Repairing"), sub: tr("正在执行门禁修复与复验", "Running repair & verification"), cls: "is-running" }
      : qr.exhausted_count > 0
        ? { label: tr("需人工复核", "Manual Review"), sub: tr(`${qr.exhausted_count} 集达重试上限或非自动修复类`, `${qr.exhausted_count} reached cap or non-auto`), cls: "is-alert" }
        : pendingTotal > 0
          ? { label: tr("排队待修", "Queued"), sub: tr(`待修 ${qr.queued_count} · 冷却 ${qr.cooldown_retry_count}`, `${qr.queued_count} ready · ${qr.cooldown_retry_count} cooling`), cls: "is-queued" }
          : {
              label: tr("值守就绪", "Standby"),
              sub: qr.last_poll_at
                ? `${tr("最近巡检 ", "Last poll ")}${fmtLocalTime(qr.last_poll_at)}`
                : tr("隔离区零积压 · 实时监听中", "Zero quarantine backlog · Watching live"),
              cls: "is-ok",
            };

  const allEvents = Array.isArray(qr.recent_events) ? qr.recent_events : [];
  const liveQuarantine = collectLiveQuarantinedInfo(v3);

  const groupedByEp = new Map<string, AutoCastV3QuarantineRepairEvent[]>();
  for (const ev of allEvents) {
    const ek = String(ev.episode_key || "").trim();
    if (!ek) continue;
    const list = groupedByEp.get(ek);
    if (list) list.push(ev);
    else groupedByEp.set(ek, [ev]);
  }

  for (const ek of liveQuarantine.byKey.keys()) {
    if (!groupedByEp.has(ek)) {
      groupedByEp.set(ek, []);
    }
  }

  const workOrders: QuarantineWorkOrder[] = [];
  let totalScopedRawEvents = 0;

  for (const [ek, rawList] of groupedByEp.entries()) {
    const attempts = [...rawList].sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")));
    const latestEv = attempts[0] || null;
    const qInfo = liveQuarantine.byKey.get(ek);
    const aid = (
      latestEv?.account_id ||
      qInfo?.ownerAccountId ||
      ek.split(":")[0] ||
      "default"
    ).trim();
    if (activeAcct && aid !== activeAcct) continue;
    totalScopedRawEvents += attempts.length;

    const currentlyQuarantined =
      typeof latestEv?.still_quarantined === "boolean"
        ? latestEv.still_quarantined
        : liveQuarantine.keys.has(ek)
          ? true
          : liveQuarantine.hasAuthoritativeList
            ? false
            : latestEv
              ? !(latestEv.status === "repaired" || latestEv.ok)
              : true;

    const overviewMeta = lookupOverviewEpisodeMeta(v3, ek);
    const acctDisp = resolveAccountDisplay(ac, v3, aid);
    const representativeEv = attempts.find((e) => e.title || e.series_display_name) || latestEv;
    const acctLabel = enSafe(
      representativeEv?.account_display_name || acctDisp.zh,
      representativeEv?.account_display_name_en || acctDisp.en,
      enSafe(aid, null, "account"),
    );
    const rawSeriesId = (representativeEv?.series_id || ek.split(":")[1] || "series").trim();
    const seriesLabel = enSafe(
      representativeEv?.series_display_name || overviewMeta.seriesDisplayName,
      null,
      enSafe(rawSeriesId, null, "series"),
    );
    const rawItemId = representativeEv?.item_id || ek.split(":").slice(2).join(":");
    const epFallback = formatAsciiEpisodeSlug(rawItemId, ek);
    const episodeLabel = enSafe(representativeEv?.title || overviewMeta.episodeTitle, null, epFallback);

    const uniqueFilesSet = new Set<string>();
    for (const att of attempts) {
      for (const f of att.changed_files || []) {
        const safeF = enSafe(f, null, "").trim();
        if (safeF) uniqueFilesSet.add(safeF);
      }
    }
    const uniqueFiles = Array.from(uniqueFilesSet);

    const stageKey = latestEv?.stage || qInfo?.stage || "cover";
    const retryStageKey = latestEv?.retry_stage || stageKey;
    const stFrom = friendlyStageName(stageKey, null, null, lf.stages);
    const stTo = friendlyStageName(retryStageKey, null, null, lf.stages);

    const healedPasses = attempts.filter((e) => e.status === "repaired" || e.ok);
    const primaryHealEv = latestEv && (latestEv.status === "repaired" || latestEv.ok) ? latestEv : healedPasses[0] || latestEv;

    let tierCls = "is-pending";
    let tierLabel = tr("待自动诊断", "Pending Triage");
    if (primaryHealEv) {
      if (primaryHealEv.tier === "L0_control_plane") {
        tierCls = "is-l1";
        tierLabel = tr("L0 编排自愈", "L0 Control Heal");
      } else if (primaryHealEv.tier === "L1_deterministic") {
        tierCls = "is-l1";
        tierLabel = tr("L1 规则直修", "L1 Rule Fix");
      } else {
        tierCls = "is-l2";
        tierLabel = tr("L2 智能体自愈", "L2 Agent Heal");
      }
    }

    const categoryLabel = resolveRepairCategoryLabel(
      primaryHealEv?.category,
      uniqueFiles,
      `${primaryHealEv?.summary_en || ""} ${primaryHealEv?.summary || ""} ${qInfo?.lastErrorCode || ""}`,
    );

    let bucket: "active" | "healed" = "healed";
    let sortRank = 3;
    let statusCls = "is-ok";
    let statusLabel = tr("已自愈重排 ✓", "Healed & Requeued ✓");
    let narrative = "";

    const rawLatestSum = `${latestEv?.summary_en || ""} ${latestEv?.summary || ""}`.toLowerCase();
    const targetDesc = describeRepairedArtifactTarget(uniqueFiles, primaryHealEv?.category);

    if (!currentlyQuarantined) {
      bucket = "healed";
      sortRank = 3;
      statusCls = "is-ok";
      if (latestEv && (latestEv.status === "repaired" || latestEv.ok)) {
        statusLabel = tr("已自愈重排 ✓", "Healed & Requeued ✓");
        const multiPrefix =
          healedPasses.length > 1
            ? tr(`累计完成 ${healedPasses.length} 轮门禁修复：`, `Completed ${healedPasses.length} repair passes: `)
            : "";
        narrative =
          retryStageKey && retryStageKey !== stageKey
            ? `${multiPrefix}${tr(`已自动修复${targetDesc}并通过门禁复验，因涉及上游台词或配置已回退至「${stTo}」重排。`, `Auto-repaired ${targetDesc}, passed guardrails, and escalated back to ${stTo} for rebuild.`)}`
            : `${multiPrefix}${tr(`已自动修复${targetDesc}并通过门禁复验，已重新排入「${stTo}」工序。`, `Auto-repaired ${targetDesc}, passed guardrails, and requeued to ${stTo}.`)}`;
      } else {
        statusLabel = tr("已复验放行 ✓", "Verified & Cleared ✓");
        if (rawLatestSum.includes("agent_made_no_file_changes")) {
          narrative =
            healedPasses.length > 0
              ? tr(
                  `前期已自愈${targetDesc}（${healedPasses.length} 次）；末轮巡检无需额外改写文件，当前已通过复验并移出隔离区。`,
                  `Previously healed ${targetDesc} (${healedPasses.length}x); final check required no extra edits and episode cleared quarantine.`,
                )
              : tr(
                  "末轮诊断确认无需改写源文件，当前单集已通过门禁复验并移出隔离区。",
                  "Latest diagnosis required no source edits; episode passed verification and cleared quarantine.",
                );
        } else {
          narrative = tr(
            "历史重试曾触发原子回滚保护，后续巡检已通过门禁复验并放行出列。",
            "Earlier retry triggered atomic rollback protection; a subsequent check verified and cleared this episode.",
          );
        }
      }
    } else {
      bucket = "active";
      if (!latestEv) {
        sortRank = 1;
        statusCls = "is-warn";
        statusLabel = tr("排队待诊断", "Queued for Triage");
        const failCnt = qInfo?.failCount || 1;
        narrative = tr(
          `在「${stFrom}」工序触发门禁拦截（连续失败 ${failCnt} 次），正等待自动修复工位拉取诊断。`,
          `Intercepted by ${stFrom} guardrails (${failCnt} failure(s)); queued for auto-repair diagnosis.`,
        );
      } else if (latestEv.status === "exhausted") {
        sortRank = 0;
        statusCls = "is-bad";
        statusLabel = tr("耗尽待人工", "Manual Review");
        const attCnt = Math.max(attempts.length, Number(latestEv.attempts || 1));
        const reasonText = rawLatestSum.includes("agent_made_no_file_changes")
          ? tr("智能体未找到可安全落盘的改写方案", "agent found no safe source edit")
          : rawLatestSum.includes("timeout")
            ? tr("修复诊断执行超时", "repair diagnosis timed out")
            : tr("修改未通过门禁复验已原子回滚", "edits failed guardrail verification and rolled back");
        narrative = tr(
          `已达自动重试上限（${attCnt} 次）：${reasonText}，源文件已安全回滚，需人工介入复核。`,
          `Reached auto-retry cap (${attCnt}x): ${reasonText}; source files safely rolled back for manual review.`,
        );
      } else {
        sortRank = 1;
        statusCls = "is-warn";
        statusLabel = tr("冷却待重试", "Cooldown Retry");
        const reasonText = rawLatestSum.includes("agent_made_no_file_changes")
          ? tr("本轮诊断暂未改写源文件", "no source edits applied in this pass")
          : rawLatestSum.includes("timeout")
            ? tr("本轮诊断超时已安全中止", "pass timed out and safely aborted")
            : tr("修改未通过门禁复验已原子回滚", "edits failed guardrail verification and rolled back");
        narrative = tr(
          `${reasonText}，将在 ${cooldownMin} 分钟冷却后自动重试「${stFrom}」门禁修复。`,
          `${reasonText}; scheduled for automatic retry on ${stFrom} after ${cooldownMin}m cooldown.`,
        );
      }
    }

    workOrders.push({
      episodeKey: ek,
      accountId: aid,
      accountLabel: acctLabel,
      seriesId: rawSeriesId,
      seriesLabel,
      episodeLabel,
      latestEvent: latestEv,
      attempts,
      currentlyQuarantined,
      quarantinedFailCount: qInfo?.failCount || 0,
      quarantinedErrorCode: qInfo?.lastErrorCode || null,
      stage: stageKey,
      retryStage: retryStageKey,
      bucket,
      sortRank,
      statusCls,
      statusLabel,
      tierCls,
      tierLabel,
      categoryLabel,
      narrative,
      uniqueFiles,
      engineBadge: formatRepairEngineBadge(primaryHealEv || latestEv),
      latestAt: latestEv?.at || qInfo?.updatedAt || "",
    });
  }

  workOrders.sort((a, b) => {
    if (a.sortRank !== b.sortRank) return a.sortRank - b.sortRank;
    return String(b.latestAt || "").localeCompare(String(a.latestAt || ""));
  });

  const activeOrdersCount = workOrders.filter((w) => w.bucket === "active").length;
  const healedOrdersCount = workOrders.filter((w) => w.bucket === "healed").length;
  const activeFilter: "all" | "active" | "healed" = state.liveRepairFilter || "all";
  const visibleOrders =
    activeFilter === "active"
      ? workOrders.filter((w) => w.bucket === "active")
      : activeFilter === "healed"
        ? workOrders.filter((w) => w.bucket === "healed")
        : workOrders;
  const expandedSet = new Set(state.expandedRepairEpisodeKeys || []);

  const toolbarHtml =
    workOrders.length > 0
      ? `
        <div class="ac-lf-qrepair-toolbar">
          <span class="ac-lf-qrepair-toolbar-note tabular">${esc(
            tr(
              `按单集聚合 · 近 ${workOrders.length} 集（合并 ${totalScopedRawEvents} 条工位流水）`,
              `Grouped by episode · ${workOrders.length} episode(s) (${totalScopedRawEvents} log event(s))`,
            ),
          )}</span>
          <div class="ac-lf-qrepair-filter-pills tabular" role="tablist" aria-label="${esc(tr("修复工单状态筛选", "Filter repair work orders"))}">
            <button type="button" class="ac-lf-qrepair-filter-pill ${activeFilter === "all" ? "is-active" : ""}" data-lf-qrepair-filter="all">${esc(tr(`全部单集 (${workOrders.length})`, `All (${workOrders.length})`))}</button>
            <button type="button" class="ac-lf-qrepair-filter-pill ${activeFilter === "active" ? "is-active" : ""} ${activeOrdersCount > 0 ? "has-alert" : ""}" data-lf-qrepair-filter="active">${esc(tr(`待处理·冷却中 (${activeOrdersCount})`, `Active / Cooling (${activeOrdersCount})`))}</button>
            <button type="button" class="ac-lf-qrepair-filter-pill ${activeFilter === "healed" ? "is-active" : ""}" data-lf-qrepair-filter="healed">${esc(tr(`已自愈放行 (${healedOrdersCount})`, `Healed & Cleared (${healedOrdersCount})`))}</button>
          </div>
        </div>
      `
      : "";

  const cardsHtml =
    visibleOrders.length > 0
      ? `<div class="ac-lf-qrepair-events">${visibleOrders
          .map((order) => {
            const stFrom = friendlyStageName(order.stage, null, null, lf.stages);
            const stTo = friendlyStageName(order.retryStage, null, null, lf.stages);
            const stageRoute = order.retryStage && order.retryStage !== order.stage ? `${stFrom} → ${stTo}` : stFrom;
            const isOpen = expandedSet.has(order.episodeKey);
            const attCount = Math.max(1, order.attempts.length || order.quarantinedFailCount || 1);
            const filesHtml =
              order.uniqueFiles.length > 0
                ? `<div class="ac-lf-qrepair-files"><span class="ac-lf-qrepair-files-label">${esc(tr("涉及文件", "Touched files"))}</span>${order.uniqueFiles
                    .map((f) => `<code class="mono">${esc(f)}</code>`)
                    .join("")}</div>`
                : "";
            const timelineHtml =
              order.attempts.length > 0
                ? `<div class="ac-lf-qrepair-timeline">${order.attempts
                    .map((att, idx) => {
                      const attNum = order.attempts.length - idx;
                      const aFrom = friendlyStageName(att.stage, null, null, lf.stages);
                      const aTo = att.retry_stage ? friendlyStageName(att.retry_stage, null, null, lf.stages) : aFrom;
                      const aEngine = formatRepairEngineBadge(att);
                      const aCls =
                        att.status === "repaired" || att.ok
                          ? "is-ok"
                          : att.status === "exhausted"
                            ? "is-bad"
                            : "is-warn";
                      const aBadge =
                        att.status === "repaired" || att.ok
                          ? tr("复验通过", "Verified")
                          : att.status === "exhausted"
                            ? tr("达上限回滚", "Cap Reached")
                            : tr("未变更/回滚", "No-Op / Rolled Back");
                      const aMsg = humanizeAttemptLogSummary(att, aFrom, aTo);
                      return `
                        <div class="ac-lf-qrepair-step ${aCls}">
                          <div class="ac-lf-qrepair-step-meta tabular">
                            <span class="ac-lf-qrepair-step-idx">#${attNum}</span>
                            ${att.at ? `<span class="ac-lf-qrepair-time">${esc(fmtLocalTime(att.at))}</span>` : ""}
                            <code class="mono ac-lf-qrepair-engine">${esc(aEngine)}</code>
                            <span class="ac-lf-qrepair-step-badge ${aCls}">${esc(aBadge)}</span>
                          </div>
                          <div class="ac-lf-qrepair-step-msg">${esc(aMsg)}</div>
                        </div>
                      `;
                    })
                    .join("")}</div>`
                : `<div class="ac-lf-qrepair-step-empty">${esc(
                    order.quarantinedErrorCode
                      ? `${tr("门禁诊断码：", "Guardrail code: ")}${enSafe(order.quarantinedErrorCode, null, "guardrail_check")}`
                      : tr("正在等待首次自动修复轮询拉取", "Waiting for initial auto-repair poll"),
                  )}</div>`;

            return `
              <article class="ac-lf-qrepair-card ${order.statusCls}" data-qrepair-ep="${esc(order.episodeKey)}">
                <div class="ac-lf-qrepair-card-head">
                  <div class="ac-lf-qrepair-ep-heading">
                    <strong class="ac-lf-qrepair-ep-primary">${esc(order.episodeLabel)}</strong>
                  </div>
                  <div class="ac-lf-qrepair-head-right tabular">
                    <span class="ac-lf-qrepair-status ${order.statusCls}">${esc(order.statusLabel)}</span>
                    ${order.latestAt ? `<span class="ac-lf-qrepair-time">${esc(fmtLocalTime(order.latestAt))}</span>` : ""}
                  </div>
                </div>
                <div class="ac-lf-qrepair-meta-row">
                  <span class="ac-lf-qrepair-tier ${order.tierCls}">${esc(order.tierLabel)}</span>
                  <span class="ac-mini-tag">${esc(order.accountLabel)}</span>
                  <span class="ac-lf-qrepair-series">${esc(order.seriesLabel)}</span>
                  <span class="ac-mini-tag is-workshop">${esc(order.categoryLabel)}</span>
                  <span class="ac-lf-qrepair-stage tabular">${esc(stageRoute)}</span>
                </div>
                <p class="ac-lf-qrepair-narrative">${esc(order.narrative)}</p>
                <details class="ac-lf-qrepair-drawer" data-qrepair-drawer="${esc(order.episodeKey)}"${isOpen ? " open" : ""}>
                  <summary class="ac-lf-qrepair-drawer-summary tabular">
                    <span class="ac-lf-qrepair-drawer-lead">
                      <code class="mono ac-lf-qrepair-engine">${esc(order.engineBadge)}</code>
                      ${order.uniqueFiles.length > 0 ? `<span>${esc(tr(`${order.uniqueFiles.length} 个源文件`, `${order.uniqueFiles.length} file(s)`))}</span>` : ""}
                      <span>${esc(tr(`${attCount} 次处理流水`, `${attCount} attempt(s)`))}</span>
                    </span>
                    <span class="ac-lf-qrepair-drawer-toggle">${esc(tr("诊断与文件明细", "Diagnostics & Files"))}</span>
                  </summary>
                  <div class="ac-lf-qrepair-drawer-body">
                    ${filesHtml}
                    ${timelineHtml}
                  </div>
                </details>
              </article>
            `;
          })
          .join("")}</div>`
      : workOrders.length > 0
        ? `<div class="ac-lf-qrepair-empty">${esc(
            activeFilter === "active"
              ? tr("当前零待处理或冷却单集，近期异常均已自愈或复验放行 ✓", "Zero active or cooling episodes — all recent issues are healed or cleared ✓")
              : tr("当前筛选条件下暂无自动修复记录", "No auto-repair work orders match the current filter"),
          )}</div>`
        : `<div class="ac-lf-qrepair-empty">${esc(
            activeAcct && allEvents.length > 0
              ? tr("当前筛选账号暂无近期自动修复记录", "No recent auto-repair events for the selected account")
              : tr(
                  "自动修复工位在线值守中：遇到旁白断句/多音字门禁、视觉审片排版、字幕时间轴或剧季配置等确定性异常时，自动按「L1 零Token规则直修 → L2 多模型智能体自愈 → 门禁复验通过 → 自动回写重排（失败原子回滚）」闭环处理。",
                  "Auto-Repair Station on standby: deterministic guardrail failures (narration/prosody, Visual QA layout, subtitle sync, season config) automatically flow through L1 Zero-Token Rules -> L2 Multi-Model Agents -> Guardrail Verification -> State Hub Requeue (with atomic rollback on failure).",
                ),
          )}</div>`;

  return `
    <section class="ac-lf-qrepair-panel" data-lf-qrepair-status="${esc(qr.status)}" aria-label="${esc(tr("自动修复工位（L1 规则引擎 + L2 多模型自愈）", "Auto-Repair Station (L1 Rules + L2 Multi-Agent)"))}">
      <div class="ac-lf-qrepair-head">
        <div class="ac-lf-qrepair-title-group">
          <h3 class="ac-lf-qrepair-title">${esc(tr("自动修复工位（L1 规则引擎 + L2 多模型自愈）", "Auto-Repair Station (L1 Rules + L2 Multi-Agent)"))}</h3>
        </div>
      </div>
      <div class="ac-lf-qrepair-kpis tabular">
        <div class="ac-lf-qrepair-kpi ${statusMeta.cls}">
          <span class="ac-lf-qrepair-kpi-label">${esc(tr("工位状态", "Station Status"))}</span>
          <strong class="ac-lf-qrepair-kpi-val">${qr.in_flight ? `<i class="ac-lf-pulse-dot"></i>` : ""}${esc(statusMeta.label)}</strong>
          <span class="ac-lf-qrepair-kpi-sub">${esc(statusMeta.sub)}</span>
        </div>
        <div class="ac-lf-qrepair-kpi">
          <span class="ac-lf-qrepair-kpi-label">${esc(tr("累计自动自愈", "Total Auto-Healed"))}</span>
          <strong class="ac-lf-qrepair-kpi-val">${esc(tr(`${qr.repaired_total} 集`, `${qr.repaired_total}`))}</strong>
          <span class="ac-lf-qrepair-kpi-sub">${esc(Number(qr.repaired_l0_total || 0) > 0 ? tr(`L0 编排 ${qr.repaired_l0_total} · L1 规则 ${qr.repaired_l1_total} · L2 智能体 ${qr.repaired_l2_total}`, `L0 Control ${qr.repaired_l0_total} · L1 Rules ${qr.repaired_l1_total} · L2 Agents ${qr.repaired_l2_total}`) : tr(`L1 规则 ${qr.repaired_l1_total} · L2 智能体 ${qr.repaired_l2_total}`, `L1 Rules ${qr.repaired_l1_total} · L2 Agents ${qr.repaired_l2_total}`))}</span>
        </div>
        <div class="ac-lf-qrepair-kpi ${qr.exhausted_count > 0 ? "is-alert" : pendingTotal > 0 ? "is-queued" : ""}">
          <span class="ac-lf-qrepair-kpi-label">${esc(tr("当前隔离积压", "Active Quarantine"))}</span>
          <strong class="ac-lf-qrepair-kpi-val">${esc(tr(`待处理 ${qr.quarantined_active} 集`, `${qr.quarantined_active} active`))}</strong>
          <span class="ac-lf-qrepair-kpi-sub">${esc(tr(`排队 ${qr.queued_count} · 冷却 ${qr.cooldown_retry_count} · 待人工 ${qr.exhausted_count}`, `Queued ${qr.queued_count} · Cooling ${qr.cooldown_retry_count} · Review ${qr.exhausted_count}`))}</span>
        </div>
        <div class="ac-lf-qrepair-kpi">
          <span class="ac-lf-qrepair-kpi-label">${esc(tr("安全回滚护栏", "Safety & Rollback Guard"))}</span>
          <strong class="ac-lf-qrepair-kpi-val">${esc(tr(`上限 ${maxAtt} 次 / ${cooldownMin}m`, `Max ${maxAtt}x / ${cooldownMin}m`))}</strong>
          <span class="ac-lf-qrepair-kpi-sub">${esc(tr(`未过复验原子回滚 ${qr.failed_total} 次`, `${qr.failed_total} atomic rollback(s)`))}</span>
        </div>
      </div>
      ${toolbarHtml}
      ${cardsHtml}
    </section>
  `;
}

interface PendingEpisodeRow {
  seriesKey: string;
  seriesName: string;
  editionLabel: string | null;
  editionLabelEn: string | null;
  firstPublishedAt: string | null;
  scheduledPremiereDate: string | null;
  accountId: string;
  accountLabel: string;
  episode: AutoCastReconciledEpisode;
  actionKey: string;
  actionLabel: string;
  actionCls: string;
}

function resolveEpisodePendingAction(ep: AutoCastReconciledEpisode, seriesMediaKind?: string): string {
  if (ep.pendingAction) return ep.pendingAction;
  if (ep.stage === "live_outdated") return seriesMediaKind === "image_carousel" ? "swap_carousel" : "swap_video";
  if (ep.stage === "staged_pending_publish") return "publish_new";
  if (ep.stage === "local_sealed_only") return "build_video";
  return "build_video";
}

function buildPendingQueueDrilldownHtml(
  ac: AutoCastView,
  v3: AutoCastV3DashboardSnapshot | undefined,
  state: AutoCastPageState,
): string {
  const allSeries: AutoCastReconciledSeries[] = ac.reconciledSeries || [];
  if (allSeries.length === 0) return "";

  const activeAcct = state.liveAccountFilter || null;
  const activeAct = state.livePendingActionFilter || null;
  const searchRaw = (state.livePendingSearch || "").trim();
  const searchLower = searchRaw.toLowerCase();

  const rows: PendingEpisodeRow[] = [];
  const countsByAction = new Map<string, number>();

  for (const s of allSeries) {
    const aid = s.accountId || "default";
    if (activeAcct && aid !== activeAcct) continue;
    const acctDisp = resolveAccountDisplay(ac, v3, aid).label;
    for (const ep of s.episodes || []) {
      if (ep.stage === "live_verified") continue;
      const actKey = resolveEpisodePendingAction(ep, s.mediaKind);
      countsByAction.set(actKey, (countsByAction.get(actKey) || 0) + 1);
      if (activeAct && actKey !== activeAct) continue;
      if (searchLower) {
        const hay = `${s.displayName} ${s.editionLabel || ""} ${s.editionLabelEn || ""} ${s.firstPublishedAt || ""} ${s.scheduledPremiereDate || ""} ${ep.title} ${acctDisp} ${ep.noteId || ""}`.toLowerCase();
        if (!hay.includes(searchLower)) continue;
      }
      const meta = getActionUiMeta(actKey);
      rows.push({
        seriesKey: `${aid}::${s.seriesId}`,
        seriesName: s.displayName || s.seriesId,
        editionLabel: s.editionLabel || null,
        editionLabelEn: s.editionLabelEn || null,
        firstPublishedAt: s.firstPublishedAt || null,
        scheduledPremiereDate: s.scheduledPremiereDate || null,
        accountId: aid,
        accountLabel: acctDisp,
        episode: ep,
        actionKey: actKey,
        actionLabel: meta.label,
        actionCls: meta.cls,
      });
    }
  }

  const totalUnfiltered = [...countsByAction.values()].reduce((acc, n) => acc + n, 0);
  if (totalUnfiltered === 0 && !activeAct && !searchRaw) return "";

  // Group filtered rows by series
  const groupsMap = new Map<
    string,
    {
      seriesKey: string;
      seriesName: string;
      editionLabel: string | null;
      editionLabelEn: string | null;
      firstPublishedAt: string | null;
      scheduledPremiereDate: string | null;
      accountId: string;
      accountLabel: string;
      items: PendingEpisodeRow[];
      actCounts: Map<string, number>;
    }
  >();
  for (const r of rows) {
    let g = groupsMap.get(r.seriesKey);
    if (!g) {
      g = {
        seriesKey: r.seriesKey,
        seriesName: r.seriesName,
        editionLabel: r.editionLabel,
        editionLabelEn: r.editionLabelEn,
        firstPublishedAt: r.firstPublishedAt,
        scheduledPremiereDate: r.scheduledPremiereDate,
        accountId: r.accountId,
        accountLabel: r.accountLabel,
        items: [],
        actCounts: new Map(),
      };
      groupsMap.set(r.seriesKey, g);
    }
    g.items.push(r);
    g.actCounts.set(r.actionKey, (g.actCounts.get(r.actionKey) || 0) + 1);
  }
  const groups = [...groupsMap.values()].sort((a, b) => b.items.length - a.items.length);
  const DEFAULT_SERIES_LIMIT = 8;
  const showAll = Boolean(state.livePendingExpanded) || Boolean(searchRaw);
  const visibleGroups = showAll ? groups : groups.slice(0, DEFAULT_SERIES_LIMIT);

  const actionOrder = ["swap_video", "swap_cover", "swap_copy", "swap_carousel", "publish_new", "republish_deleted", "build_audio", "build_srt", "build_video", "build_cover"];
  const actionKeys = [
    ...actionOrder.filter((k) => (countsByAction.get(k) || 0) > 0),
    ...[...countsByAction.keys()].filter((k) => !actionOrder.includes(k)),
  ];
  const filterPillsHtml = [
    `<button type="button" class="ac-lf-q-pill ${!activeAct ? "is-active" : ""}" data-lf-pend-act="">${esc(tr(`全部待处理 (${totalUnfiltered})`, `All Pending (${totalUnfiltered})`))}</button>`,
    ...actionKeys.map((k) => {
      const m = getActionUiMeta(k);
      const cnt = countsByAction.get(k) || 0;
      return `<button type="button" class="ac-lf-q-pill ${activeAct === k ? "is-active" : ""}" data-lf-pend-act="${esc(k)}">${esc(m.label)} (${cnt})</button>`;
    }),
  ].join("");

  const groupsHtml =
    visibleGroups.length > 0
      ? visibleGroups
          .map((g) => {
            const isExp = state.expandedPendingSeriesKey === g.seriesKey;
            const actSummary = [...g.actCounts.entries()]
              .map(([k, cnt]) => {
                const m = getActionUiMeta(k);
                return `<span class="ac-lf-mini-pill ${esc(m.cls)} tabular">${esc(m.label)} ${cnt}</span>`;
              })
              .join("");
            const epListHtml = isExp
              ? `<div class="ac-lf-queue-ep-list">${g.items
                  .map((it) => {
                    const ep = it.episode;
                    const durTxt = typeof ep.durationSeconds === "number" ? `${ep.durationSeconds.toFixed(0)}s` : "";
                    const qaTxt = typeof ep.qaScore50 === "number" ? tr(`审片 ${ep.qaScore50.toFixed(1)}`, `QA ${ep.qaScore50.toFixed(1)}`) : "";
                    const noteTxt = ep.noteId ? tr(`笔记 ${ep.noteId.slice(0, 8)}`, `Note ${ep.noteId.slice(0, 8)}`) : "";
                    const metaTxt = [qaTxt, durTxt, noteTxt].filter(Boolean).join(" · ");
                    return `
                      <div class="ac-lf-queue-ep-row">
                        <span class="ac-lf-queue-ep-num tabular">#${String(ep.number || 1).padStart(2, "0")}</span>
                        <span class="ac-lf-queue-ep-title" title="${esc(ep.title)}">${esc(ep.title)}</span>
                        <span class="ac-lf-mini-pill ${esc(it.actionCls)}">${esc(it.actionLabel)}</span>
                        ${metaTxt ? `<span class="ac-lf-queue-ep-meta tabular">${esc(metaTxt)}</span>` : ""}
                      </div>
                    `;
                  })
                  .join("")}</div>`
              : "";
            const editionTxt = g.editionLabel || g.editionLabelEn
              ? enSafe(g.editionLabel, g.editionLabelEn, "")
              : "";
            const dateBadgeHtml = g.firstPublishedAt
              ? `<span class="ac-lf-date-tag is-pub tabular">${esc(tr(`首发 ${g.firstPublishedAt}`, `First ${g.firstPublishedAt}`))}</span>`
              : g.scheduledPremiereDate
                ? `<span class="ac-lf-date-tag is-sched tabular">${esc(tr(`排期 ${g.scheduledPremiereDate}`, `Sched ${g.scheduledPremiereDate}`))}</span>`
                : `<span class="ac-lf-date-tag is-unsched">${esc(tr("待排期", "Unscheduled"))}</span>`;
            return `
              <div class="ac-lf-queue-series-wrap ${isExp ? "is-expanded" : ""}">
                <button type="button" class="ac-lf-queue-series-row" data-lf-pend-series="${esc(g.seriesKey)}" aria-expanded="${isExp ? "true" : "false"}">
                  <div class="ac-lf-queue-series-main">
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
            tr("此处完整列出尚未与片库定版完全对齐的每一集（含原位换视频、原位换封面、原位换图文、新片待首发、重发修复及待制作），点击任一专题可展开单集明细。", "Lists every episode not yet aligned with its vault master (video swaps, cover swaps, carousel swaps, premieres, republish repairs, and builds). Click any series to expand episodes."),
          ])}
        </h2>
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
  const v3FallbackAlerts: AutoCastLiveFloorAlert[] =
    Array.isArray(lf.v3Snapshot?.alerts) && lf.v3Snapshot!.alerts!.length > 0
      ? lf.v3Snapshot!.alerts!
          .filter(
            (a) =>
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
            ? `<div class="ac-progress-track is-segmented">
          <div class="ac-progress-seg ac-seg-verified" style="width:${remakePct.toFixed(1)}%"></div>
          <div class="ac-progress-seg ac-seg-danger ${remakeQuarantinedPct < 1.8 ? "is-min-visible" : ""}" style="width:${remakeQuarantinedPct.toFixed(1)}%" title="${esc(tr(`隔离异常 ${remakeQuarantined} 集`, `Quarantined: ${remakeQuarantined}`))}"></div>
        </div>`
            : `<div class="ac-progress-track">
          <div class="ac-progress-seg ac-seg-verified" style="width:${remakePct.toFixed(1)}%"></div>
        </div>`
        }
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
            : `<div class="ac-progress-track">
          <div class="ac-progress-seg ac-seg-staged" style="width:${newProdPct.toFixed(1)}%"></div>
        </div>`
        }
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

  // Zone 2: Live Interactive Floor — Dynamic N Steps -> Filter Banner -> Active Episodes -> Pending Queue Drill-down -> Workstations
  const activeStage = state.liveStageFilter || null;
  const activeNode = state.liveNodeFilter || null;
  const activeAcct = state.liveAccountFilter || null;
  const activePendAct = state.livePendingActionFilter || null;
  const hasFilter = Boolean(activeCat || activeStage || activeNode || activeAcct || activePendAct);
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

  const epInspectorHtml = selectedEp
    ? (() => {
        const sTitle = enSafe(selectedEp.seriesTitle, selectedEp.seriesTitleEn, "Series");
        const eTitle = enSafe(selectedEp.episodeTitle, selectedEp.episodeTitleEn, "Episode");
        const eDetail = enSafe(selectedEp.detail, selectedEp.detailEn, friendlyStageName(selectedEp.stageIndex, null, null, lf.stages));
        const mName = friendlyMachineName(selectedEp.nodeId, selectedEp.machineLabel, selectedEp.machineLabelEn);
        const stName = friendlyStageName(selectedEp.stageIndex, selectedEp.stepLabel, selectedEp.stepLabelEn, lf.stages);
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
                    : `<div class="ac-lf-slot-idle-note">${esc(
                      !n.online
                        ? tr("节能休眠待命（有批次自动唤醒）", "Power-saving standby (auto-wakes on batch)")
                        : voiceBusyCnt > 0 && n.busySlots > 0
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

  // Dual Schedule Section: Premiere Daily-50 Schedule (Including Today's Active Batch!) + In-Place Waves
  const premRows: AutoCastLiveFloorPremiereDay[] = lf.premiereSchedule ?? [];
  const inplaceWaves: AutoCastLiveFloorInPlaceWave[] = lf.inPlaceSchedule ?? [];
  const schedAcctFilter = state.liveScheduleAccountFilter || "";
  const filteredPremRows = schedAcctFilter
    ? premRows.filter((r) => r.accountId === schedAcctFilter)
    : premRows;
  const schedAcctGroups = new Map<string, { id: string; label: string; count: number }>();
  let totalPremCount = 0;
  for (const r of premRows) {
    totalPremCount += r.episodeCount;
    const prev = schedAcctGroups.get(r.accountId);
    const lbl = enSafe(r.accountLabel, r.accountLabelEn, resolveAccountDisplay(ac, lf.v3Snapshot, r.accountId).label);
    if (prev) {
      prev.count += r.episodeCount;
    } else {
      schedAcctGroups.set(r.accountId, { id: r.accountId, label: lbl, count: r.episodeCount });
    }
  }
  const schedFilterButtonsHtml = [
    `<button type="button" class="btn btn-sm ${schedAcctFilter === "" ? "is-active-filter" : ""}" data-lf-sched-acct="">${esc(tr(`全部 (${totalPremCount})`, `All (${totalPremCount})`))}</button>`,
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
            <span>${esc(tr(`新片首发每日排期表（共 ${totalPremCount} 集）`, `New Episode Premiere Daily Schedule (${totalPremCount} Queued)`))}</span>
            ${infoTipHtml(tr("自动首发排期说明", "Daily-50 Premiere Schedule"), [
              tr("若当日 50 条配额尚未发满，首行实时列出今日剩余待续发剧集；其余储备按每账号每日 50 条上限排入明晚起 00:06 自动连发日程。", "When today's 50-episode cap is still active, row 1 lists today's remaining batch; subsequent batches roll out automatically at 00:06:30 CST daily."),
              tr("点击任意一行可展开当天完整系列清单。", "Click any row to expand the full series breakdown for that day."),
            ])}
          </h2>
          <div class="ac-lf-sched-toolbar" role="tablist" aria-label="${esc(tr("按账号筛选排期", "Filter schedule by account"))}">
            ${schedFilterButtonsHtml}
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
  const cardRegistry = new Map<FactoryCardId, FactoryDeckCardItem>();
  cardRegistry.set("alerts", {
    id: "alerts",
    title: tr("告警与里程碑播报", "Alerts & Milestones"),
    summary:
      activeAlertsCount > 0
        ? tr(`${activeAlertsCount} 条待关注`, `${activeAlertsCount} active`)
        : tr("巡检正常", "Healthy"),
    bodyHtml: alertSectionHtml,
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
      forceExpanded: Boolean(qr.in_flight || qr.exhausted_count > 0 || qrPend > 0),
    });
  }
  if (pendingQueueSectionHtml) {
    cardRegistry.set("pending_queue", {
      id: "pending_queue",
      title: tr("待处理与待同步队列明细", "Pending Queue Breakdown"),
      summary: "",
      bodyHtml: pendingQueueSectionHtml,
    });
  }
  if (premiereScheduleHtml) {
    cardRegistry.set("premiere_schedule", {
      id: "premiere_schedule",
      title: tr("新片首发每日排期表", "Daily Premiere Schedule"),
      summary: tr(`${totalPremCount} 集待发`, `${totalPremCount} queued`),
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
  const visibleCards = orderedIds
    .map((id) => cardRegistry.get(id))
    .filter((c): c is FactoryDeckCardItem => Boolean(c));
  const allCollapsedNow =
    visibleCards.length > 0 && visibleCards.every((c) => !c.forceExpanded && collapsedSet.has(c.id));

  const renderedStripHtml = guardianStripHtml.replace(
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

  return [
    renderedStripHtml,
    filterStripHtml,
    `<div id="ac-lf-card-deck" class="ac-lf-deck">${deckCardsHtml}</div>`,
  ].join("");
}

const CANONICAL_SUB_ENGINES_ORDER = [
  "asset_engine",
  "stage_engine",
  "voice_engine",
  "subtitle_engine",
  "qa_engine",
  "package_engine",
] as const;

const CANONICAL_SURGICAL_ACTIONS_ORDER = [
  "no_op",
  "publish_swap_only",
  "metadata_or_qa_only",
  "cover_only",
  "subtitle_and_film_only",
  "stage_and_film_only",
  "revoice_and_render",
] as const;

function resolveSubEngineUiMeta(engineId: string, entry?: AutoCastV3SubEngineSummary): {
  label: string;
  costShort: string;
} {
  let label = engineId;
  let costFallback = "metadata_or_qa_only";
  switch (engineId) {
    case "asset_engine":
      label = enSafe(entry?.labelZh, entry?.labelEn, tr("剪纸视觉资产引擎", "Papercut & Skeletal Asset Engine"));
      costFallback = "stage_and_film_only";
      break;
    case "stage_engine":
      label = enSafe(entry?.labelZh, entry?.labelEn, tr("舞台动画与运镜引擎", "2.5D Stage & Camera Engine"));
      costFallback = "stage_and_film_only";
      break;
    case "voice_engine":
      label = enSafe(entry?.labelZh, entry?.labelEn, tr("配音与韵律母带引擎", "VoxCPM2 Voice & Prosody Engine"));
      costFallback = "revoice_and_render";
      break;
    case "subtitle_engine":
      label = enSafe(entry?.labelZh, entry?.labelEn, tr("字幕对齐与多语排版引擎", "Verbatim & Micro-Badge Subtitle Engine"));
      costFallback = "subtitle_and_film_only";
      break;
    case "qa_engine":
      label = enSafe(entry?.labelZh, entry?.labelEn, tr("质控与平台合规引擎", "50-Pt Motion QA & Compliance Engine"));
      costFallback = "metadata_or_qa_only";
      break;
    case "package_engine":
      label = enSafe(entry?.labelZh, entry?.labelEn, tr("封面与交付封装引擎", "4:3 Locked Poster & Packaging Engine"));
      costFallback = "cover_only";
      break;
    default:
      label = enSafe(entry?.labelZh || engineId, entry?.labelEn || engineId, engineId);
      break;
  }
  const costKey = entry?.upgradeCostAction || costFallback;
  const costMeta = resolveSurgicalActionUiMeta(costKey);
  return { label, costShort: costMeta.label };
}

function resolveSurgicalActionUiMeta(
  actionId: string,
  et?: AutoCastV3EditionTelemetry,
): { label: string; tier: string; chipKind: "clean" | "swap" | "work" } {
  const cat = et?.surgicalActionsCatalog?.[actionId];
  switch (actionId) {
    case "no_op":
      return {
        label: enSafe(cat?.labelZh, cat?.labelEn, tr("已达标免操作", "Up-to-Date (No-Op)")),
        tier: tr("免算力", "0 Compute"),
        chipKind: "clean",
      };
    case "publish_swap_only":
      return {
        label: enSafe(cat?.labelZh, cat?.labelEn, tr("仅线上后台换片/换封面", "In-Place Live Swap Only")),
        tier: tr("零重算", "0 Render"),
        chipKind: "swap",
      };
    case "metadata_or_qa_only":
      return {
        label: enSafe(cat?.labelZh, cat?.labelEn, tr("仅质控重审/溯源补签", "QA Re-Audit / Provenance")),
        tier: tr("纯 CPU", "CPU Meta"),
        chipKind: "work",
      };
    case "cover_only":
      return {
        label: enSafe(cat?.labelZh, cat?.labelEn, tr("仅 4:3 海报封面重出", "4:3 Poster Cover Only")),
        tier: tr("极速封面", "Fast Cover"),
        chipKind: "work",
      };
    case "subtitle_and_film_only":
      return {
        label: enSafe(cat?.labelZh, cat?.labelEn, tr("零配音字幕对齐/微铭牌重拍", "Zero-TTS Subtitle & Filming")),
        tier: tr("零配音", "Zero-TTS"),
        chipKind: "work",
      };
    case "stage_and_film_only":
      return {
        label: enSafe(cat?.labelZh, cat?.labelEn, tr("零配音剪纸/舞台升级重拍", "Zero-TTS Stage & Filming")),
        tier: tr("零配音", "Zero-TTS"),
        chipKind: "work",
      };
    case "revoice_and_render":
      return {
        label: enSafe(cat?.labelZh, cat?.labelEn, tr("重配音+全画面重制", "Re-Voice & Full Render")),
        tier: tr("GPU 配音", "GPU TTS"),
        chipKind: "work",
      };
    default:
      return {
        label: enSafe(cat?.labelZh || actionId, cat?.labelEn || actionId, actionId),
        tier: tr("增量", "Delta"),
        chipKind: "work",
      };
  }
}

function resolveStagePluginLabel(pluginId: string, summary?: { labelZh?: string; labelEn?: string }): string {
  switch (pluginId) {
    case "papercut_theatre":
      return enSafe(summary?.labelZh, summary?.labelEn, tr("立体剪纸", "Papercut"));
    case "motion_editorial":
      return enSafe(summary?.labelZh, summary?.labelEn, tr("信息杂志", "Editorial"));
    case "manim_mechanism":
      return enSafe(summary?.labelZh, summary?.labelEn, tr("Manim 动力学", "Manim"));
    case "three_npr_3d":
      return enSafe(summary?.labelZh, summary?.labelEn, tr("3D 剖面", "3D NPR"));
    case "stage_chrome":
      return enSafe(summary?.labelZh, summary?.labelEn, tr("舞台外框", "Chrome"));
    case "paper_theatre":
      return enSafe(summary?.labelZh, summary?.labelEn, tr("早期纸剧场", "Paper Legacy"));
    default:
      return enSafe(summary?.labelZh || pluginId, summary?.labelEn || pluginId, pluginId);
  }
}

function buildV3SubEngineEditionPanelHtml(
  ac: AutoCastView,
  lf: AutoCastStoredLiveFloorSnapshot,
  state: AutoCastPageState,
): string {
  const v3 = lf.v3Snapshot;
  const et = v3?.edition_telemetry;
  if (!et || !(et.totalAnimations > 0)) return "";

  const activeAcct =
    state.liveAccountFilter && et.accounts && et.accounts[state.liveAccountFilter]
      ? state.liveAccountFilter
      : null;
  const scopedAcct: AutoCastV3AccountEditionTelemetry | null = activeAcct ? et.accounts[activeAcct] || null : null;

  const tot = scopedAcct ? scopedAcct.totalAnimations : et.totalAnimations;
  const atTarget = scopedAcct ? scopedAcct.vaultAtTargetCount : et.vaultAtTargetCount;
  const atHead = scopedAcct ? scopedAcct.vaultAtHeadCount : et.vaultAtHeadCount;
  const headPct =
    tot > 0
      ? typeof (scopedAcct ? scopedAcct.vaultAtHeadPct : et.vaultAtHeadPct) === "number"
        ? Number((scopedAcct ? scopedAcct.vaultAtHeadPct : et.vaultAtHeadPct)!.toFixed(1))
        : Number(((atHead / tot) * 100).toFixed(1))
      : 100;
  const activeHeadEd = String((scopedAcct ? scopedAcct.headTargetEdition : et.headTargetEdition) || "2.7").trim();
  const headCode =
    (scopedAcct ? scopedAcct.headTargetEditionCode : et.headTargetEditionCode) ||
    `Std ${activeHeadEd}`;
  const targetCode =
    (scopedAcct ? scopedAcct.targetEditionCode : et.targetEditionCode) ||
    `Std ${(scopedAcct ? scopedAcct.targetEdition : et.targetEdition) || "2.4"}`;

  const byEditionMap = (scopedAcct ? scopedAcct.vaultByEdition : et.vaultByEdition) || {};
  const planCounts = (scopedAcct ? scopedAcct.subEngineUpgradePlanCounts : et.subEngineUpgradePlanCounts) || {};
  const subEnginesMap = (scopedAcct ? scopedAcct.subEngines : et.subEngines) || {};
  const subOrder =
    Array.isArray(et.subEnginesOrder) && et.subEnginesOrder.length > 0
      ? et.subEnginesOrder
      : [...CANONICAL_SUB_ENGINES_ORDER];
  const actionsOrder =
    Array.isArray(et.surgicalActionsOrder) && et.surgicalActionsOrder.length > 0
      ? et.surgicalActionsOrder
      : [...CANONICAL_SURGICAL_ACTIONS_ORDER];

  const revoiceDebt = Number(planCounts.revoice_and_render || 0);
  const scopeLabel = activeAcct
    ? resolveAccountDisplay(ac, v3, activeAcct).label
    : tr("全矩阵三账号", "All Matrix Accounts");

  const acctButtonsHtml = [
    `<button type="button" class="ac-lf-ed-scope-btn ${!activeAcct ? "is-active" : ""} tabular" data-lf-acct="" aria-pressed="${!activeAcct ? "true" : "false"}">${esc(tr(`全矩阵 (${et.totalAnimations})`, `All (${et.totalAnimations})`))}</button>`,
    ...Object.entries(et.accounts || {}).map(([aid, aEd]) => {
      const disp = resolveAccountDisplay(ac, v3, aid);
      const sel = activeAcct === aid;
      return `<button type="button" class="ac-lf-ed-scope-btn ${sel ? "is-active" : ""} tabular" data-lf-acct="${esc(aid)}" aria-pressed="${sel ? "true" : "false"}">${esc(`${disp.label} (${aEd.vaultAtHeadCount}/${aEd.totalAnimations})`)}</button>`;
    }),
  ].join("");

  const editionDistPills = Object.entries(byEditionMap)
    .filter(([, cnt]) => Number(cnt) > 0)
    .sort(([a], [b]) => b.localeCompare(a, undefined, { numeric: true }))
    .map(([edKey, cnt]) => {
      const label = edKey.startsWith("0.0") ? tr("待封存", "Unsealed") : `Std ${edKey}`;
      const isHeadPill = !edKey.startsWith("0.0") && compareEditionSemverTuple(edKey, activeHeadEd) >= 0;
      return `<span class="ac-lf-mini-pill ${isHeadPill ? "is-edition-head" : "is-edition"} tabular">${esc(`${label}: ${cnt}`)}</span>`;
    })
    .join("");

  const subEngineCardsHtml = subOrder
    .map((engId) => {
      const entry = subEnginesMap[engId];
      const ui = resolveSubEngineUiMeta(engId, entry);
      const totalC = entry ? entry.totalCount : tot;
      const readyC = entry ? entry.readyCount : tot;
      const lagC = entry ? entry.laggingCount : 0;
      const rPct = totalC > 0 ? Math.min(100, Number(((readyC / totalC) * 100).toFixed(1))) : 100;
      const latestBadge = entry?.latestSemverLabel || (entry?.latestSemver ? `v${entry.latestSemver}` : "v2.5.0");
      const semverEntries = Object.entries(entry?.bySemver || {})
        .filter(([, c]) => Number(c) > 0)
        .slice(0, 4);
      const semverPillsHtml = semverEntries
        .map(([sv, c]) => `<span class="ac-lf-semver-pill mono tabular">${esc(`v${sv} · ${c}`)}</span>`)
        .join("");

      let headerBadgeText = latestBadge;
      let headerBadgeTitle = tr("最新引擎目标版本", "Latest Target SemVer");
      let pillsContentHtml = semverPillsHtml || `<span class="ac-lf-semver-pill mono tabular">${esc(latestBadge)}</span>`;

      if (engId === "stage_engine" && entry?.stagePlugins && Object.keys(entry.stagePlugins).length > 0) {
        const spMap = entry.stagePlugins;
        const orderedIds: string[] = [];
        const seenIds = new Set<string>();
        for (const pid of entry.stagePluginsOrder || []) {
          if (pid in spMap && !seenIds.has(pid)) {
            orderedIds.push(pid);
            seenIds.add(pid);
          }
        }
        for (const pid of Object.keys(spMap).sort()) {
          if (!seenIds.has(pid)) {
            orderedIds.push(pid);
            seenIds.add(pid);
          }
        }
        const activePlugins = orderedIds.map((pid) => spMap[pid]!).filter((p) => Number(p.episodeCount || 0) > 0);
        const standbyPlugins = orderedIds.map((pid) => spMap[pid]!).filter((p) => Number(p.episodeCount || 0) === 0);
        if (activePlugins.length > 0) {
          if (activePlugins.length > 1) {
            headerBadgeText = tr(`${activePlugins.length} 插件`, `${activePlugins.length} plugins`);
            headerBadgeTitle = activePlugins
              .map((p) => `${resolveStagePluginLabel(p.pluginId, p)} v${p.latestSemver}`)
              .join(" · ");
          }
          const activePills = activePlugins
            .map((p) => {
              const pLabel = resolveStagePluginLabel(p.pluginId, p);
              const domVer = p.dominantSemver || p.latestSemver;
              const isLag = Number(p.laggingCount || 0) > 0;
              const floorTxt = p.requiredFloorSemver ? ` (floor v${p.requiredFloorSemver})` : "";
              const tip = `${pLabel} [${p.pluginId}] · v${domVer}${floorTxt} · ${tr(`${p.readyCount}/${p.episodeCount} 达标`, `${p.readyCount}/${p.episodeCount} ready`)}`;
              const lagEm = isLag ? ` <em>${esc(tr(`待升 ${p.laggingCount}`, `${p.laggingCount} lag`))}</em>` : "";
              return `<span class="ac-lf-semver-pill ac-lf-plugin-pill ${isLag ? "is-lag" : "is-ready"} mono tabular" data-stage-plugin="${esc(p.pluginId)}" title="${esc(tip)}">${esc(`${pLabel} v${domVer} · ${p.episodeCount}`)}${lagEm}</span>`;
            })
            .join("");
          const standbyPill =
            standbyPlugins.length > 0
              ? `<span class="ac-lf-semver-pill ac-lf-plugin-pill is-standby tabular" data-stage-plugins-standby="${standbyPlugins.length}" title="${esc(standbyPlugins.map((p) => `${resolveStagePluginLabel(p.pluginId, p)} v${p.latestSemver}`).join(" · "))}">${esc(tr(`+${standbyPlugins.length} 插件就绪`, `+${standbyPlugins.length} ready`))}</span>`
              : "";
          pillsContentHtml = `${activePills}${standbyPill}`;
        }
      }

      return `
        <article class="ac-lf-subengine-card ${lagC === 0 ? "is-ready" : "is-lagging"}" data-sub-engine="${esc(engId)}">
          <div class="ac-lf-se-top">
            <div class="ac-lf-se-name-wrap">
              <strong class="ac-lf-se-name">${esc(ui.label)}</strong>
              <span class="ac-lf-se-id mono">${esc(engId)}</span>
            </div>
            <span class="ac-lf-se-latest mono tabular" title="${esc(headerBadgeTitle)}">${esc(headerBadgeText)}</span>
          </div>
          <div class="ac-lf-se-waterline">
            <div class="ac-lf-se-counts tabular">
              <span><strong>${readyC}</strong> / ${totalC} ${esc(tr(`达标 (${rPct}%)`, `ready (${rPct}%)`))}</span>
              <span class="ac-lf-se-lag-tag ${lagC === 0 ? "is-ok" : "is-warn"}">${esc(lagC === 0 ? tr("满贯 ✓", "100% Ready") : tr(`待升级 ${lagC}`, `${lagC} Lagging`))}</span>
            </div>
            <div class="ac-progress-track">
              <div class="ac-progress-seg ${lagC === 0 ? "ac-seg-verified" : "ac-seg-staged"}" style="width:${Math.round(rPct)}%"></div>
            </div>
          </div>
          <div class="ac-lf-semver-pills">
            ${pillsContentHtml}
          </div>
          <div class="ac-lf-se-foot">
            <span>${esc(tr("升级路由", "Upgrade Route"))}</span>
            <span class="tabular">${esc(ui.costShort)}</span>
          </div>
        </article>
      `;
    })
    .join("");

  const hasPlanData = Object.keys(planCounts).length > 0;
  const routingChipsHtml = hasPlanData
    ? actionsOrder
        .map((actId) => {
          const cnt = Number(planCounts[actId] || 0);
          const sharePct = tot > 0 && cnt > 0 ? `${((cnt / tot) * 100).toFixed(1)}%` : "0%";
          const meta = resolveSurgicalActionUiMeta(actId, et);
          const stateCls = cnt === 0 ? "is-zero" : `is-active-${meta.chipKind}`;
          return `
            <div class="ac-lf-routing-chip ${stateCls}" data-upgrade-action="${esc(actId)}">
              <div class="ac-lf-routing-chip-top">
                <span class="ac-lf-routing-label">${esc(meta.label)}</span>
                <span class="ac-lf-routing-tier">${esc(meta.tier)}</span>
              </div>
              <div class="ac-lf-routing-val tabular">
                ${esc(tr(`${cnt} 集`, `${cnt} ep`))}<span class="ac-lf-routing-pct">(${esc(sharePct)})</span>
              </div>
            </div>
          `;
        })
        .join("")
    : "";

  const hasSubEngines = Object.keys(subEnginesMap).length > 0;
  if (!hasSubEngines && !hasPlanData) return "";

  return `
    <section class="ac-lf-edition-panel" aria-label="${esc(tr("六大子引擎 SemVer 水位与最小代价升级路由", "6-Sub-Engine SemVer Watermarks & Surgical Upgrade Routing"))}">
      <div class="ac-lf-edition-head">
        <div class="ac-lf-edition-title-group">
          <h3 class="ac-lf-edition-title">${esc(tr("六大子引擎 SemVer 水位与最小代价升级路由", "6-Sub-Engine SemVer Watermarks & Surgical Upgrade Routing"))}</h3>
          ${infoTipHtml(
            tr("OPL 模块化子引擎版本水位", "Modular 6-Sub-Engine Edition Watermarks"),
            [
              tr(
                "将每部动画拆分为资产、舞台、配音、字幕、质控、封装六大独立 SemVer 子引擎，精准定位待升级模块，杜绝整片盲目重配音。",
                "Splits each animation into 6 independent SemVer sub-engines (Asset, Stage, Voice, Subtitle, QA, Packaging) to route upgrades at minimal compute cost without redundant TTS re-voicing.",
              ),
              tr(
                "舞台引擎支持多风格插件并行共存并按各集实际依赖独立判定版本水位，未使用的插件升级不会误伤存量剧集。",
                "Stage engine hosts parallel style plugins with independent SemVer; lagging checks apply strictly to plugins each episode depends on, avoiding false legacy alerts.",
              ),
              tr(
                `当前视角：${scopeLabel} · 头排标准 ${headCode} 已达标 ${atHead}/${tot} 集（${headPct}%）`,
                `Current Scope: ${scopeLabel} · Head ${headCode} ready ${atHead}/${tot} (${headPct}%)`,
              ),
            ],
          )}
        </div>
        <div class="ac-lf-edition-kpis">
          <span class="ac-arch-chip ${atHead === tot ? "is-healthy" : "is-info"} tabular">${esc(tr(`${headCode} 达标 ${atHead}/${tot} (${headPct}%)`, `${headCode} Ready ${atHead}/${tot} (${headPct}%)`))}</span>
          <span class="ac-arch-chip ${atTarget === tot ? "is-healthy" : "is-warn"} tabular">${esc(tr(`基线 ${targetCode}+ ${atTarget}/${tot}`, `Floor ${targetCode}+ ${atTarget}/${tot}`))}</span>
          <span class="ac-arch-chip ${revoiceDebt === 0 ? "is-healthy" : "is-warn"} tabular">${esc(revoiceDebt === 0 ? tr("重配音欠账 0 集 · 100% 零配音路由", "0 Re-Voice Debt · 100% Zero-TTS") : tr(`待重配音 ${revoiceDebt} 集`, `${revoiceDebt} Re-Voice Needed`))}</span>
        </div>
      </div>
      <div class="ac-lf-edition-scope-bar">
        <div class="ac-lf-edition-acct-pills">${acctButtonsHtml}</div>
        <div class="ac-lf-edition-dist-pills">${editionDistPills}</div>
      </div>
      ${buildClusterComputeFenceSummaryHtml(lf)}
      ${hasSubEngines ? `<div class="ac-lf-subengine-grid">${subEngineCardsHtml}</div>` : ""}
      ${
        routingChipsHtml
          ? `<div class="ac-lf-routing-block">
              <div class="ac-lf-routing-head">
                <span class="ac-lf-routing-title">${esc(tr("最小代价手术式升级路由（7 档算力分层）", "Minimal-Cost Surgical Upgrade Routing (7 Compute Tiers)"))}</span>
                <span class="ac-lf-routing-hint">${esc(tr(`当前范围：${scopeLabel} · 共 ${tot} 集`, `Scope: ${scopeLabel} · ${tot} episodes`))}</span>
              </div>
              <div class="ac-lf-routing-strip">${routingChipsHtml}</div>
            </div>`
          : ""
      }
    </section>
  `;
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
      const next = state.liveStageFilter === st ? null : st;
      state.liveStageFilter = next;
      if (next === "audio") state.livePendingActionFilter = "build_audio";
      else if (next === "srt") state.livePendingActionFilter = "build_srt";
      else if (next === "video") state.livePendingActionFilter = "build_video";
      else if (next === "cover") state.livePendingActionFilter = "build_cover";
      else if (next === null) state.livePendingActionFilter = null;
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

  root.querySelectorAll<HTMLButtonElement>("[data-lf-acct]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      if (isInfoBtnTarget(ev)) return;
      const aid = btn.dataset.lfAcct || "";
      state.liveAccountFilter = !aid || state.liveAccountFilter === aid ? null : aid;
      callbacks.onStateChange();
    });
  });

  root.querySelectorAll<HTMLButtonElement>("[data-lf-pend-act]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const act = btn.dataset.lfPendAct || "";
      state.livePendingActionFilter = act || null;
      callbacks.onStateChange();
    });
  });

  root.querySelectorAll<HTMLButtonElement>("[data-lf-pend-series]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.lfPendSeries || null;
      state.expandedPendingSeriesKey = state.expandedPendingSeriesKey === key ? null : key;
      callbacks.onStateChange();
    });
  });

  root.querySelector<HTMLButtonElement>("#ac-lf-toggle-pending-series-btn")?.addEventListener("click", () => {
    state.livePendingExpanded = !state.livePendingExpanded;
    callbacks.onStateChange();
  });

  root.querySelector<HTMLInputElement>("#ac-lf-pending-search")?.addEventListener("input", (ev) => {
    const val = (ev.currentTarget as HTMLInputElement).value;
    state.livePendingSearch = val;
    callbacks.onStateChange();
    const el = document.getElementById("ac-lf-pending-search") as HTMLInputElement | null;
    if (el) {
      el.focus();
      try {
        el.setSelectionRange(val.length, val.length);
      } catch {
        // Ignore selection errors
      }
    }
  });

  const clearAllFilters = () => {
    state.liveCategoryFilter = null;
    state.liveStageFilter = null;
    state.liveNodeFilter = null;
    state.liveAccountFilter = null;
    state.livePendingActionFilter = null;
    state.livePendingSearch = "";
    state.liveRepairFilter = null;
    callbacks.onStateChange();
  };

  root.querySelectorAll<HTMLButtonElement>("[data-lf-qrepair-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const raw = btn.dataset.lfQrepairFilter;
      const next: "all" | "active" | "healed" =
        raw === "active" || raw === "healed" ? raw : "all";
      state.liveRepairFilter = next;
      callbacks.onStateChange();
    });
  });

  root.querySelectorAll<HTMLDetailsElement>("details[data-qrepair-drawer]").forEach((det) => {
    det.addEventListener("toggle", () => {
      const key = det.dataset.qrepairDrawer || "";
      if (!key) return;
      const cur = new Set(state.expandedRepairEpisodeKeys || []);
      if (det.open) cur.add(key);
      else cur.delete(key);
      state.expandedRepairEpisodeKeys = Array.from(cur);
    });
  });

  root.querySelector<HTMLButtonElement>("#ac-lf-clear-filters-btn")?.addEventListener("click", clearAllFilters);
  root.querySelector<HTMLButtonElement>("#ac-lf-show-all-finished-btn")?.addEventListener("click", clearAllFilters);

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
  if (poolsDetails && poolsDetails.tagName === "DETAILS") {
    poolsDetails.addEventListener("toggle", () => {
      if (Boolean(state.liveCategoryFilter || state.liveStageFilter || state.liveNodeFilter)) return;
      state.livePoolsExpanded = poolsDetails.open;
    });
  }

  const deck = root.querySelector<HTMLElement>("#ac-lf-card-deck");
  const syncDeckControls = () => {
    if (!deck) return;
    const cards = [...deck.querySelectorAll<HTMLElement>(":scope > .ac-lf-deck-card")];
    cards.forEach((card, idx) => {
      const upBtn = card.querySelector<HTMLButtonElement>('[data-lf-move-dir="-1"]');
      const downBtn = card.querySelector<HTMLButtonElement>('[data-lf-move-dir="1"]');
      if (upBtn) upBtn.disabled = idx === 0;
      if (downBtn) downBtn.disabled = idx === cards.length - 1;
    });
    const allBtn = root.querySelector<HTMLButtonElement>("#ac-lf-toggle-all-cards-btn");
    if (allBtn) {
      const allCollapsed = cards.length > 0 && cards.every((c) => c.classList.contains("is-collapsed"));
      allBtn.dataset.lfToggleAllMode = allCollapsed ? "expand" : "collapse";
      allBtn.setAttribute("aria-expanded", allCollapsed ? "false" : "true");
      allBtn.textContent = allCollapsed ? tr("全部展开", "Expand All") : tr("全部收起", "Collapse All");
    }
  };

  const applyCardCollapsed = (cardId: string, collapsed: boolean, skipAnnounce = false) => {
    const nextSet = resolveCollapsedCardSet(state);
    if (collapsed) nextSet.add(cardId);
    else nextSet.delete(cardId);
    state.factoryCollapsedCards = [...nextSet];
    if (cardId === "pools") state.livePoolsExpanded = !collapsed;
    persistFactoryLayout(state);

    const card = deck?.querySelector<HTMLElement>(`[data-lf-card="${cardId}"]`);
    const body = card?.querySelector<HTMLElement>(":scope > .ac-lf-deck-body");
    if (card && body) {
      card.classList.toggle("is-collapsed", collapsed);
      if (collapsed) body.setAttribute("hidden", "until-found");
      else body.removeAttribute("hidden");
      card.querySelectorAll<HTMLButtonElement>(`[data-lf-card-toggle="${cardId}"]`).forEach((btn) => {
        btn.setAttribute("aria-expanded", collapsed ? "false" : "true");
        if (btn.classList.contains("ac-lf-collapse-btn")) {
          const title = card.querySelector(".ac-lf-deck-title")?.textContent || cardId;
          btn.setAttribute("aria-label", collapsed ? tr(`展开「${title}」`, `Expand ${title}`) : tr(`收起「${title}」`, `Collapse ${title}`));
        }
      });
      if (!skipAnnounce) {
        const title = card.querySelector(".ac-lf-deck-title")?.textContent || cardId;
        announceDeckUpdate(root, collapsed ? tr(`已收起「${title}」`, `Collapsed ${title}`) : tr(`已展开「${title}」`, `Expanded ${title}`));
      }
    }
    syncDeckControls();
  };

  const moveCardInDeck = (card: HTMLElement, targetIndex: number, announce = true) => {
    if (!deck) return;
    const cards = [...deck.querySelectorAll<HTMLElement>(":scope > .ac-lf-deck-card")];
    const fromIndex = cards.indexOf(card);
    const clampedTarget = Math.max(0, Math.min(cards.length - 1, targetIndex));
    if (fromIndex === -1 || fromIndex === clampedTarget) return;

    const prefersReduced =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const preRects = new Map<HTMLElement, DOMRect>();
    if (!prefersReduced) {
      for (const el of cards) preRects.set(el, el.getBoundingClientRect());
    }

    const refNode = clampedTarget > fromIndex ? cards[clampedTarget]?.nextSibling ?? null : cards[clampedTarget] ?? null;
    const deckWithMove = deck as HTMLElement & { moveBefore?: (node: Node, child: Node | null) => void };
    if (typeof deckWithMove.moveBefore === "function") {
      deckWithMove.moveBefore(card, refNode);
    } else {
      deck.insertBefore(card, refNode);
    }

    const nextCards = [...deck.querySelectorAll<HTMLElement>(":scope > .ac-lf-deck-card")];
    const visibleOrder = nextCards.map((c) => c.dataset.lfCard || "").filter(Boolean);
    const fullCurrent = resolveOrderedFactoryCardIds(state.factoryCardOrder);
    const hiddenIds = fullCurrent.filter((id) => !visibleOrder.includes(id));
    state.factoryCardOrder = [...visibleOrder, ...hiddenIds];
    persistFactoryLayout(state);

    if (!prefersReduced) {
      for (const el of nextCards) {
        const prev = preRects.get(el);
        if (!prev) continue;
        const next = el.getBoundingClientRect();
        const dy = prev.top - next.top;
        if (Math.abs(dy) < 1) continue;
        if (typeof el.animate === "function") {
          el.animate(
            [{ transform: `translateY(${dy}px)` }, { transform: "translateY(0)" }],
            { duration: 200, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
          );
        }
      }
    }

    syncDeckControls();
    if (announce) {
      const title = card.querySelector(".ac-lf-deck-title")?.textContent || card.dataset.lfCard || "";
      announceDeckUpdate(
        root,
        tr(`已将「${title}」移动到第 ${clampedTarget + 1} 位`, `Moved ${title} to position ${clampedTarget + 1}`),
      );
    }
  };

  root.querySelectorAll<HTMLButtonElement>("[data-lf-card-toggle]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      if (isInfoBtnTarget(ev)) return;
      const cardId = btn.dataset.lfCardToggle || "";
      if (!cardId) return;
      const card = deck?.querySelector<HTMLElement>(`[data-lf-card="${cardId}"]`);
      const nextCollapsed = card ? !card.classList.contains("is-collapsed") : true;
      applyCardCollapsed(cardId, nextCollapsed);
    });
  });

  root.querySelectorAll<HTMLElement>(".ac-lf-deck-body").forEach((body) => {
    body.addEventListener("beforematch", () => {
      const card = body.closest<HTMLElement>(".ac-lf-deck-card");
      const cardId = card?.dataset.lfCard || "";
      if (cardId) applyCardCollapsed(cardId, false);
    });
  });

  root.querySelectorAll<HTMLButtonElement>("[data-lf-card-move]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const cardId = btn.dataset.lfCardMove || "";
      const dir = Number(btn.dataset.lfMoveDir || 0);
      if (!deck || !cardId || !dir) return;
      const cards = [...deck.querySelectorAll<HTMLElement>(":scope > .ac-lf-deck-card")];
      const card = deck.querySelector<HTMLElement>(`[data-lf-card="${cardId}"]`);
      if (!card) return;
      const idx = cards.indexOf(card);
      if (idx === -1) return;
      moveCardInDeck(card, idx + dir, true);
      btn.focus();
    });
  });

  root.querySelector<HTMLButtonElement>("#ac-lf-toggle-all-cards-btn")?.addEventListener("click", (ev) => {
    const btn = ev.currentTarget as HTMLButtonElement;
    const shouldCollapse = btn.dataset.lfToggleAllMode !== "expand";
    const cards = deck ? [...deck.querySelectorAll<HTMLElement>(":scope > .ac-lf-deck-card")] : [];
    const ids = cards.map((c) => c.dataset.lfCard || "").filter(Boolean);
    state.factoryCollapsedCards = shouldCollapse ? ids : [];
    state.livePoolsExpanded = !shouldCollapse;
    persistFactoryLayout(state);
    callbacks.onStateChange();
  });

  root.querySelector<HTMLButtonElement>("#ac-lf-reset-layout-btn")?.addEventListener("click", () => {
    state.factoryCardOrder = [...DEFAULT_FACTORY_CARD_ORDER];
    state.factoryCollapsedCards = [...DEFAULT_FACTORY_COLLAPSED_CARDS];
    state.livePoolsExpanded = false;
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.removeItem(FACTORY_ORDER_STORAGE_KEY);
        localStorage.removeItem(FACTORY_COLLAPSED_STORAGE_KEY);
      }
    } catch {
      // Ignore storage errors
    }
    callbacks.onStateChange();
  });

  if (deck) {
    let draggingCard: HTMLElement | null = null;
    let dragPointerId: number | null = null;
    let dragStartIndex = -1;
    let dragTargetIndex = -1;
    let dragMidpoints: number[] = [];
    let dragCardRects: DOMRect[] = [];

    const clearDropMarker = () => {
      delete deck.dataset.drop;
      deck.style.removeProperty("--drop-x");
      deck.style.removeProperty("--drop-y");
      deck.style.removeProperty("--drop-w");
    };

    const cleanupDrag = (commit: boolean) => {
      if (!draggingCard) return;
      const card = draggingCard;
      const target = dragTargetIndex;
      const start = dragStartIndex;
      draggingCard = null;
      dragPointerId = null;
      dragStartIndex = -1;
      dragTargetIndex = -1;
      dragMidpoints = [];
      dragCardRects = [];
      card.classList.remove("is-dragging");
      if (typeof document !== "undefined") {
        document.documentElement.classList.remove("ac-lf-dragging-active");
      }
      clearDropMarker();
      if (commit && target !== -1 && start !== -1 && target !== start) {
        moveCardInDeck(card, target, true);
      }
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape" && draggingCard) {
        ev.preventDefault();
        cleanupDrag(false);
        window.removeEventListener("keydown", onKeyDown);
      }
    };

    deck.querySelectorAll<HTMLButtonElement>("[data-lf-drag-handle]").forEach((handle) => {
      handle.addEventListener("pointerdown", (ev) => {
        if (ev.button !== 0 || draggingCard) return;
        const card = handle.closest<HTMLElement>(".ac-lf-deck-card");
        if (!card) return;
        const cards = [...deck.querySelectorAll<HTMLElement>(":scope > .ac-lf-deck-card")];
        const startIdx = cards.indexOf(card);
        if (startIdx === -1) return;

        ev.preventDefault();
        draggingCard = card;
        dragPointerId = ev.pointerId;
        dragStartIndex = startIdx;
        dragTargetIndex = startIdx;
        dragCardRects = cards.map((c) => c.getBoundingClientRect());
        dragMidpoints = dragCardRects.map((r) => r.top + r.height / 2);

        card.classList.add("is-dragging");
        if (typeof document !== "undefined") {
          document.documentElement.classList.add("ac-lf-dragging-active");
        }
        try {
          handle.setPointerCapture(ev.pointerId);
        } catch {
          // Ignore synthetic pointer errors
        }
        window.addEventListener("keydown", onKeyDown);
      });

      handle.addEventListener("pointermove", (ev) => {
        if (!draggingCard || ev.pointerId !== dragPointerId) return;
        const deckRect = deck.getBoundingClientRect();
        let insertSlot = dragMidpoints.length;
        for (let i = 0; i < dragMidpoints.length; i += 1) {
          if (ev.clientY < dragMidpoints[i]!) {
            insertSlot = i;
            break;
          }
        }
        const effectiveTarget = insertSlot > dragStartIndex ? insertSlot - 1 : insertSlot;
        dragTargetIndex = Math.max(0, Math.min(dragMidpoints.length - 1, effectiveTarget));

        let markerY = deckRect.top;
        if (insertSlot === 0 && dragCardRects[0]) {
          markerY = dragCardRects[0].top - 4;
        } else if (insertSlot >= dragCardRects.length && dragCardRects.length > 0) {
          markerY = dragCardRects[dragCardRects.length - 1]!.bottom + 4;
        } else if (dragCardRects[insertSlot] && dragCardRects[insertSlot - 1]) {
          markerY = (dragCardRects[insertSlot - 1]!.bottom + dragCardRects[insertSlot]!.top) / 2;
        }
        deck.dataset.drop = "active";
        deck.style.setProperty("--drop-x", `${Math.round(deckRect.left)}px`);
        deck.style.setProperty("--drop-y", `${Math.round(markerY)}px`);
        deck.style.setProperty("--drop-w", `${Math.round(deckRect.width)}px`);
      });

      const finish = (commit: boolean) => (ev: PointerEvent) => {
        if (!draggingCard || ev.pointerId !== dragPointerId) return;
        try {
          handle.releasePointerCapture(ev.pointerId);
        } catch {
          // Ignore release errors
        }
        window.removeEventListener("keydown", onKeyDown);
        cleanupDrag(commit);
      };

      handle.addEventListener("pointerup", finish(true));
      handle.addEventListener("pointercancel", finish(false));
    });
  }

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
