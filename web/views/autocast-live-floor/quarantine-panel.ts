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


import { CJK_RE, infoTipHtml } from "./layout-state.ts";
import { formatStructuredAlertDetail, isMachineDiagnosticString } from "./alerts-format.ts";
import { enSafe, formatAgoSec, formatCountdownUntil, friendlyStageName, humanizeInternalTerms, resolveAccountDisplay } from "./format-helpers.ts";

export function buildQuarantineRepairChipHtml(v3: AutoCastV3DashboardSnapshot): string {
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

export function formatAsciiEpisodeSlug(itemId?: string, episodeKey?: string): string {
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

export function resolveRepairCategoryLabel(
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

export function describeRepairedArtifactTarget(files: string[], cat?: string): string {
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

export function formatRepairEngineBadge(ev?: AutoCastV3QuarantineRepairEvent | null): string {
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

export function humanizeAttemptLogSummary(ev: AutoCastV3QuarantineRepairEvent, stFrom: string, stTo: string): string {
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

export interface QuarantineWorkOrder {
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

export function collectLiveQuarantinedInfo(v3: AutoCastV3DashboardSnapshot): {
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

export function lookupOverviewEpisodeMeta(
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

export function buildQuarantineRepairPanelHtml(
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

export interface PendingEpisodeRow {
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


