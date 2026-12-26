import { enSafe } from "./format-helpers.ts";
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

export function sanitizeRawCodeForLocale(raw: string): string {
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

export function trFailsafeAlertSummary(): string {
  return tr(
    "该工序执行出现异常并已进入保护隔离，系统已保留完整现场上下文；展开下方可查看原始诊断信息。",
    "This stage encountered an execution fault and entered protective isolation; expand below to inspect raw diagnostics.",
  );
}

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
        ? trFailsafeAlertSummary()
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
      summary: trFailsafeAlertSummary(),
      chips: cleanExplicitChips.length > 0 ? cleanExplicitChips : [tr("诊断上下文已折叠", "Diagnostics collapsed")],
      rawCode: sanitizeRawCodeForLocale(explicitRawDiag || candidate),
    };
  }

  const prose = enSafe(rawZhOrPrimary, rawEnOrSecondary, "");
  const cleanProse = humanizeFn ? humanizeFn(prose) : prose;
  if (isMachineDiagnosticString(cleanProse)) {
    return {
      summary: trFailsafeAlertSummary(),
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


