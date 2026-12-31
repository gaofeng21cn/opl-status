/**
 * Pure presentation builders for AutoCast V3 Live Floor snapshots.
 * Prefers authoritative backend `view_model` (v2) projections for all state,
 * conservation, stage, account-pool, alert-suppression, and fleet metrics;
 * falls back to legacy snapshot fields only when `view_model` fields are absent.
 */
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
  AutoCastLiveFloorWorkloads,
  AutoCastV3AccountBreakdown,
  AutoCastV3DashboardSnapshot,
  AutoCastV3ViewModel,
} from "../types.ts";
import {
  CANONICAL_FRIENDLY_V3_NODE_IDS,
  V3_ACTION_LABELS,
  buildOnlineFenceLaggingAlert,
  classifyV3Bottleneck,
  computeNextDailyWindowIso,
  evaluateNodeSubEngineFence,
  humanizeEncoder,
  humanizeNodeRole,
  mapV3ActionToStageMeta,
  normalizeNodeSubEnginesMap,
  normalizeV3LogicalNodeId,
  normalizeV3StageIdFromActionOrStage,
  parseDispatchRuntimeState,
  parseEpisodeSlugLabel,
  replaceInternalActionTerms,
  resolveV3AccountLabels,
  resolveV3SeriesTitle,
} from "./autocast-formatters.ts";

export interface NormalizedV3Bottleneck {
  code?: string;
  stage?: string;
  level: "critical" | "warn" | "info";
  kind: "performance" | "error" | "capacity";
  recoveredFail: boolean;
  stageNorm: string;
  title: string;
  title_en: string;
  detail: string;
  detail_en: string;
  problem_type?: string;
  failure_domain?: string;
  auto_repair_tier?: string;
  chips?: string[];
  chips_en?: string[];
  action_hint?: string;
  action_hint_en?: string | null;
  raw_diagnostic?: string | null;
}

export function actionToStageId(actionKind: string): string {
  switch (actionKind) {
    case "build_audio":
      return "audio";
    case "build_srt":
      return "srt";
    case "build_video":
      return "video";
    case "build_cover":
      return "cover";
    default:
      return "publish";
  }
}

export function buildV3BottleneckList(
  snap: AutoCastV3DashboardSnapshot,
  v3HealthState: string,
): { bnList: NormalizedV3Bottleneck[]; bnByStage: Map<string, NormalizedV3Bottleneck[]> } {
  const tp = snap.throughput || { window_min: 60, committed_stages: 0, published_acks: 0, ep_per_hour: 0, by_action: {} };
  const quarantinedCnt =
    snap.view_model?.conservation?.quarantined !== undefined
      ? Number(snap.view_model.conservation.quarantined)
      : Number(snap.conservation_check?.quarantined_count || 0);
  const rawBnList = Array.isArray(snap.bottlenecks) ? snap.bottlenecks : [];
  const retryStages = new Set(
    rawBnList
      .filter((x) => String(x.code || "").trim().toLowerCase().startsWith("retry_"))
      .map((x) => normalizeV3StageIdFromActionOrStage(String(x.stage || ""))),
  );
  const recentEventsList = Array.isArray(snap.recent_events) ? snap.recent_events : [];
  const bnList: NormalizedV3Bottleneck[] = rawBnList.map((b) => {
    const kind = classifyV3Bottleneck(b);
    const codeLower = String(b.code || "").trim().toLowerCase();
    const stageNorm = normalizeV3StageIdFromActionOrStage(String(b.stage || ""));
    const rawActionKey = String(b.stage || "").trim();
    const actionTp = tp.by_action?.[rawActionKey];
    const recoverySuccessCount = Number(actionTp?.committed || 0) + Number(actionTp?.published_ack || 0);
    const stageRecentEvents = recentEventsList.filter((ev) => String(ev.action_kind || "").trim() === rawActionKey);
    const hasTrailingFailure = (() => {
      if (stageRecentEvents.length === 0) return false;
      let latestFailMs = -1;
      let latestOkMs = -1;
      for (const ev of stageRecentEvents) {
        const ts = Date.parse(String(ev.created_at || ""));
        const t = Number.isFinite(ts) ? ts : 0;
        if (ev.event_type === "failed" || ev.event_type === "quarantined") {
          if (t >= latestFailMs) latestFailMs = t;
        } else if (ev.event_type === "committed" || ev.event_type === "published_ack") {
          if (t >= latestOkMs) latestOkMs = t;
        }
      }
      return latestFailMs >= 0 && latestFailMs >= latestOkMs;
    })();
    const hasRecentRecoveryEvidence = recentEventsList.length > 0 && !hasTrailingFailure;
    const recoveredFail =
      codeLower.startsWith("fail_") &&
      quarantinedCnt === 0 &&
      !retryStages.has(stageNorm) &&
      v3HealthState === "operational" &&
      recoverySuccessCount >= 3 &&
      hasRecentRecoveryEvidence;
    const cleanTitleZh = replaceInternalActionTerms(String(b.title || b.code || ""), "zh");
    const cleanTitleEn = replaceInternalActionTerms(String(b.title_en || b.title || b.code || ""), "en");
    const baseDetailZh = replaceInternalActionTerms(String(b.detail || ""), "zh");
    const baseDetailEn = replaceInternalActionTerms(String(b.detail_en || b.detail || ""), "en");
    const cleanDetailZh = recoveredFail
      ? [baseDetailZh, `近窗口已连续恢复成功 ${recoverySuccessCount} 次`].filter(Boolean).join(" · ")
      : baseDetailZh;
    const cleanDetailEn = recoveredFail
      ? [baseDetailEn, `Recovered with ${recoverySuccessCount} recent completions`].filter(Boolean).join(" · ")
      : baseDetailEn;
    return {
      ...b,
      kind,
      recoveredFail,
      stageNorm,
      level: recoveredFail ? "info" : kind === "performance" ? "info" : b.level === "critical" ? "critical" : "warn",
      title: cleanTitleZh,
      title_en: cleanTitleEn,
      detail: cleanDetailZh,
      detail_en: cleanDetailEn,
    };
  });

  const bnByStage = new Map<string, NormalizedV3Bottleneck[]>();
  for (const b of bnList) {
    if (!b.stageNorm) continue;
    const arr = bnByStage.get(b.stageNorm) ?? [];
    arr.push(b);
    bnByStage.set(b.stageNorm, arr);
  }
  return { bnList, bnByStage };
}

export function buildLiveFloorAlerts(
  snap: AutoCastV3DashboardSnapshot,
  bnList: NormalizedV3Bottleneck[],
  nowIso: string,
): AutoCastLiveFloorAlert[] {
  const vm = snap.view_model;
  const suppressAutoHealingQuarantineAlert =
    typeof vm?.suppress_auto_healing_quarantine_alert === "boolean"
      ? vm.suppress_auto_healing_quarantine_alert
      : Boolean(snap.quarantine_repair?.enabled) &&
        Number(snap.quarantine_repair?.quarantined_active ?? snap.conservation_check?.quarantined_count ?? 0) > 0 &&
        Number(snap.quarantine_repair?.exhausted_count ?? 0) === 0;
  const suppressMaintenancePauseThroughputAlert =
    vm?.maintenance_pause_active === true ||
    (Array.isArray(snap.active_holds) &&
      snap.active_holds.some(
        (h) => Boolean(h?.pause_production) && (h.state === "active" || h.state === "canary"),
      ));
  return [
    ...(Array.isArray(snap.alerts) ? snap.alerts : [])
      .filter(
        (a) =>
          !(suppressAutoHealingQuarantineAlert && a.code === "quarantined_episodes") &&
          !(suppressMaintenancePauseThroughputAlert && a.code === "vault_throughput_zero"),
      )
      .map((a) => ({
        id: String(a.code || "v3_alert"),
        level: (a.level === "critical" ? "critical" : a.level === "warn" ? "warn" : "ok") as AutoCastLiveFloorAlert["level"],
        title: replaceInternalActionTerms(String(a.title || a.code || "Status"), "zh"),
        ...(a.title_en ? { titleEn: replaceInternalActionTerms(a.title_en, "en") } : {}),
        detail: replaceInternalActionTerms(String(a.detail || ""), "zh"),
        ...(a.detail_en ? { detailEn: replaceInternalActionTerms(a.detail_en, "en") } : {}),
        ...(a.problem_type ? { problemType: String(a.problem_type) } : {}),
        ...(a.failure_domain ? { failureDomain: String(a.failure_domain) } : {}),
        ...(a.auto_repair_tier ? { autoRepairTier: String(a.auto_repair_tier) } : {}),
        ...(Array.isArray(a.chips) ? { chips: a.chips.map((c) => String(c)) } : {}),
        ...(Array.isArray(a.chips_en) ? { chipsEn: a.chips_en.map((c) => String(c)) } : {}),
        ...(a.action_hint ? { actionHint: String(a.action_hint) } : {}),
        ...(a.action_hint_en ? { actionHintEn: String(a.action_hint_en) } : {}),
        ...(a.raw_diagnostic ? { rawDiagnostic: String(a.raw_diagnostic) } : {}),
        timestamp: snap.generated_at || nowIso,
      })),
    ...bnList
      .filter((b) => b.kind !== "performance" || b.recoveredFail)
      .slice(0, 8)
      .map((b) => ({
        id: String(b.code || "v3_bn"),
        level: (b.recoveredFail ? "perf" : b.level === "critical" ? "critical" : "warn") as AutoCastLiveFloorAlert["level"],
        title: b.title,
        titleEn: b.title_en,
        detail: b.detail,
        detailEn: b.detail_en,
        ...(b.problem_type ? { problemType: String(b.problem_type) } : {}),
        ...(b.failure_domain ? { failureDomain: String(b.failure_domain) } : {}),
        ...(b.auto_repair_tier ? { autoRepairTier: String(b.auto_repair_tier) } : {}),
        ...(Array.isArray(b.chips) ? { chips: b.chips.map((c) => String(c)) } : {}),
        ...(Array.isArray(b.chips_en) ? { chipsEn: b.chips_en.map((c) => String(c)) } : {}),
        ...(b.action_hint ? { actionHint: String(b.action_hint) } : {}),
        ...(b.action_hint_en ? { actionHintEn: String(b.action_hint_en) } : {}),
        ...(b.raw_diagnostic ? { rawDiagnostic: String(b.raw_diagnostic) } : {}),
        timestamp: snap.generated_at || nowIso,
      })),
  ].slice(0, 12);
}

export interface LiveFloorNodesResult {
  liveNodes: AutoCastLiveFloorNode[];
  runningEpisodes: AutoCastLiveFloorEpisode[];
  leasesByStage: Map<string, number>;
  sumOnlineTtsBusy: number;
  sumOnlineRenderBusy: number;
  sumPubActiveTasks: number;
  totalTtsCap: number;
  totalRenderCap: number;
  totalPubCap: number;
  fenceLagAlert: AutoCastLiveFloorAlert | null;
}

export function buildLiveFloorNodesAndLeases(
  snap: AutoCastV3DashboardSnapshot,
  mergedNodes: AutoCastV3DashboardSnapshot["nodes"],
  onlineNodes: AutoCastV3DashboardSnapshot["nodes"],
  nowIso: string,
): LiveFloorNodesResult {
  const PUBLISH_STAGE_ACTIONS = new Set([
    "publish_new",
    "swap_video",
    "swap_cover",
    "swap_copy",
    "swap_carousel",
    "republish_deleted",
  ]);
  const isParkedPublishBackoffLease = (lease: Record<string, unknown>): boolean => {
    if (!PUBLISH_STAGE_ACTIONS.has(String(lease.action_kind || ""))) return false;
    const hbMs = typeof lease.heartbeat_at === "string" ? Date.parse(lease.heartbeat_at) : NaN;
    const expMs = typeof lease.expires_at === "string" ? Date.parse(lease.expires_at) : NaN;
    return Number.isFinite(hbMs) && Number.isFinite(expMs) && expMs - hbMs > 1200_000;
  };
  const rawLeases = (snap.active_leases || []).filter(
    (lease) => !isParkedPublishBackoffLease(lease as unknown as Record<string, unknown>),
  );
  const assignedLeaseNodes: string[] = rawLeases.map((lease) =>
    normalizeV3LogicalNodeId(String(lease.worker_node || "worker")),
  );
  const explicitVoiceCountByNode = new Map<string, number>();
  const explicitRenderCountByNode = new Map<string, number>();
  rawLeases.forEach((lease, idx) => {
    const nodeId = assignedLeaseNodes[idx]!;
    const meta = mapV3ActionToStageMeta(String(lease.action_kind || ""));
    if (meta.stageId === "audio") {
      explicitVoiceCountByNode.set(nodeId, (explicitVoiceCountByNode.get(nodeId) || 0) + 1);
    } else if (meta.stageId === "srt" || meta.stageId === "video" || meta.stageId === "cover") {
      explicitRenderCountByNode.set(nodeId, (explicitRenderCountByNode.get(nodeId) || 0) + 1);
    }
  });
  const m5Merged = mergedNodes.find((n) => n.node_id === "WS-M5");
  const m5Slots = (m5Merged?.slots || {}) as Record<string, unknown>;
  const m5TtsCap = m5Merged?.status === "online" ? Math.max(0, Number(m5Slots.tts_busy || 0)) : 0;
  const m5RenderCap = m5Merged?.status === "online" ? Math.max(0, Number(m5Slots.render_busy || 0)) : 0;
  const gpuOverflowCandidates = onlineNodes
    .filter((n) => n.node_id !== "WS-M5" && n.node_id !== "PUB-03" && !String(n.role || "").toLowerCase().includes("publisher"))
    .sort((a, b) => {
      const aGpu = Number((a.slots as Record<string, unknown> | undefined)?.gpu_util_pct || 0);
      const bGpu = Number((b.slots as Record<string, unknown> | undefined)?.gpu_util_pct || 0);
      if (bGpu !== aGpu) return bGpu - aGpu;
      const rank = (id: string) => (id === "WS-4090" ? 0 : id === "WS-3090" ? 1 : 2);
      return rank(a.node_id) - rank(b.node_id);
    });
  const voiceDeficitByNode = new Map<string, number>();
  const renderDeficitByNode = new Map<string, number>();
  for (const cand of gpuOverflowCandidates) {
    const sl = (cand.slots || {}) as Record<string, unknown>;
    const vDef = Math.max(0, Number(sl.tts_busy || 0) - (explicitVoiceCountByNode.get(cand.node_id) || 0));
    const rDef = Math.max(0, Number(sl.render_busy || 0) - (explicitRenderCountByNode.get(cand.node_id) || 0));
    if (vDef > 0) voiceDeficitByNode.set(cand.node_id, vDef);
    if (rDef > 0) renderDeficitByNode.set(cand.node_id, rDef);
  }
  let m5VoiceKept = 0;
  let m5RenderKept = 0;
  rawLeases.forEach((lease, idx) => {
    const rawWn = String(lease.worker_node || "").trim();
    if (assignedLeaseNodes[idx] !== "WS-M5" || !/-voice-slot-|-render-slot-/i.test(rawWn)) return;
    const meta = mapV3ActionToStageMeta(String(lease.action_kind || ""));
    if (meta.stageId === "audio") {
      if (m5VoiceKept < m5TtsCap) {
        m5VoiceKept += 1;
        return;
      }
      const targetCand = gpuOverflowCandidates.find((c) => (voiceDeficitByNode.get(c.node_id) || 0) > 0);
      if (targetCand) {
        assignedLeaseNodes[idx] = targetCand.node_id;
        voiceDeficitByNode.set(targetCand.node_id, (voiceDeficitByNode.get(targetCand.node_id) || 1) - 1);
      } else {
        m5VoiceKept += 1;
      }
    } else if (meta.stageId === "srt" || meta.stageId === "video" || meta.stageId === "cover") {
      if (m5RenderKept < m5RenderCap) {
        m5RenderKept += 1;
        return;
      }
      const targetCand = gpuOverflowCandidates.find((c) => (renderDeficitByNode.get(c.node_id) || 0) > 0);
      if (targetCand) {
        assignedLeaseNodes[idx] = targetCand.node_id;
        renderDeficitByNode.set(targetCand.node_id, (renderDeficitByNode.get(targetCand.node_id) || 1) - 1);
      } else {
        m5RenderKept += 1;
      }
    }
  });

  const leasesByNode = new Map<string, Array<Record<string, unknown>>>();
  const leasesByStage = new Map<string, number>();
  rawLeases.forEach((lease, idx) => {
    const wnKey = assignedLeaseNodes[idx]!;
    const arr = leasesByNode.get(wnKey) ?? [];
    arr.push(lease);
    leasesByNode.set(wnKey, arr);
    const meta = mapV3ActionToStageMeta(String(lease.action_kind || ""));
    leasesByStage.set(meta.stageId, (leasesByStage.get(meta.stageId) || 0) + 1);
  });

  let sumOnlineTtsBusy = 0;
  let sumOnlineRenderBusy = 0;
  let sumPubActiveTasks = 0;
  const pubHeartbeatFallbackEpisodes: AutoCastLiveFloorEpisode[] = [];

  const liveNodes: AutoCastLiveFloorNode[] = mergedNodes.map((n) => {
    const sl = (n.slots || {}) as Record<string, unknown>;
    const roleLower = String(n.role || "").toLowerCase();
    const isPub = roleLower.includes("publisher");
    const hasRenderCap = roleLower.includes("render") || Boolean(sl.render_ok) || Number(sl.render_total || 0) > 0;
    const renderBusy = Number(sl.render_busy || 0);
    const renderTotal = Number(sl.render_total || (isPub ? 2 : 1));
    const ttsBusy = sl.tts_busy !== undefined ? Number(sl.tts_busy || 0) : null;
    const ttsTotal = sl.tts_total !== undefined ? Number(sl.tts_total || 0) : null;
    const pubActive = Array.isArray(sl.active_tasks) ? (sl.active_tasks as Array<Record<string, unknown>>) : [];
    const nodeLeases = leasesByNode.get(n.node_id.toUpperCase()) || [];
    const isOnline = n.status === "online";

    if (isOnline) {
      if (ttsBusy && ttsBusy > 0) sumOnlineTtsBusy += ttsBusy;
      if (hasRenderCap && renderBusy > 0) sumOnlineRenderBusy += renderBusy;
      if (isPub && pubActive.length > 0) sumPubActiveTasks += pubActive.length;
    }

    const accountsRuntimeRaw =
      sl.accounts_runtime && typeof sl.accounts_runtime === "object"
        ? (sl.accounts_runtime as Record<string, Record<string, unknown>>)
        : null;
    const accountsRuntime: AutoCastLiveFloorNodeAccountRuntime[] = accountsRuntimeRaw
      ? Object.entries(accountsRuntimeRaw).map(([aid, st]) => {
          const acctLbl = resolveV3AccountLabels(aid, snap);
          const parsed = parseDispatchRuntimeState(String(st.dispatch_state || "idle"), snap);
          const rawCur = typeof st.current_item === "string" && st.current_item.trim() ? st.current_item.trim() : null;
          return {
            accountId: aid,
            displayName: acctLbl.displayName,
            displayNameEn: acctLbl.displayNameEn,
            stateKind: parsed.stateKind,
            stateLabel: parsed.stateLabel,
            stateLabelEn: parsed.stateLabelEn,
            currentItem: rawCur || parsed.currentItem,
            sessionVerified: Number(st.live_edits_verified_in_session || 0),
            loggedIn: Boolean(st.logged_in_verified),
          };
        })
      : [];

    const nodeLeaseAccountIds = new Set(
      nodeLeases
        .map((l) => String(l.account_id || String(l.episode_key || "").split(":")[0] || ""))
        .filter(Boolean),
    );
    const effectivePubActive = isPub
      ? pubActive.filter((t) => {
          const aid = String(t.account_id || "");
          return !aid || !nodeLeaseAccountIds.has(aid);
        })
      : pubActive;

    const slotItems: AutoCastLiveFloorSlotItem[] = [
      ...effectivePubActive.map((t, idx) => {
        const aid = String(t.account_id || "");
        const acctLbl = aid ? resolveV3AccountLabels(aid, snap) : { id: "", displayName: "", displayNameEn: "" };
        const parsed = parseDispatchRuntimeState(String(t.dispatch_state || t.action_label || ""), snap);
        const seriesName = typeof t.series_id === "string" && t.series_id.trim() ? resolveV3SeriesTitle(t.series_id, snap) : "";
        const epTitleRaw = typeof t.episode_title === "string" ? t.episode_title.trim() : "";
        const cleanEpOnly =
          epTitleRaw && !epTitleRaw.includes("editing_live") && !epTitleRaw.includes("publishing_")
            ? parseEpisodeSlugLabel(epTitleRaw) || epTitleRaw
            : parsed.currentItem || "活跃任务";
        const cleanEpOnlyEn =
          epTitleRaw && !epTitleRaw.includes("editing_live") && !epTitleRaw.includes("publishing_")
            ? cleanEpOnly
            : parsed.currentItem || "Active item";
        const cleanTitle = [seriesName, cleanEpOnly].filter(Boolean).join(" / ") || cleanEpOnly;
        const cleanTitleEn = [seriesName, cleanEpOnlyEn].filter(Boolean).join(" / ") || cleanEpOnlyEn;
        const rawAction = String(t.action_kind || t.action_label || "");
        const mappedAct = V3_ACTION_LABELS[rawAction];
        const actZh = mappedAct?.zh || parsed.actionLabel;
        const actEn = mappedAct?.en || parsed.actionLabelEn;
        const isBusy = Boolean(t.busy ?? true);
        if (isPub && n.node_id === "PUB-03" && isBusy) {
          const slashIdx = cleanEpOnly.indexOf(" / ");
          pubHeartbeatFallbackEpisodes.push({
            key: `pub:${n.node_id}:${aid || "default"}:${idx}`,
            accountId: aid || "default",
            accountLabel: acctLbl.displayName || aid || "default",
            accountLabelEn: acctLbl.displayNameEn || acctLbl.displayName || aid || "default",
            seriesTitle: seriesName || (slashIdx > 0 ? cleanEpOnly.slice(0, slashIdx).trim() : actZh || acctLbl.displayName || "线上同步"),
            seriesTitleEn: seriesName || (slashIdx > 0 ? cleanEpOnly.slice(0, slashIdx).trim() : actEn || acctLbl.displayNameEn || "Live Sync"),
            episodeTitle: !seriesName && slashIdx > 0 ? cleanEpOnly.slice(slashIdx + 3).trim() : cleanEpOnly,
            episodeTitleEn: !seriesName && slashIdx > 0 ? cleanEpOnlyEn.slice(slashIdx + 3).trim() : cleanEpOnlyEn,
            category: (actEn === "Premiere" || rawAction === "publish_new" ? "new_publish" : "in_place_update") as AutoCastLiveFloorCategory,
            nodeId: n.node_id,
            stageIndex: 8,
            stageId: "publish",
            stepLabel: actZh,
            stepLabelEn: actEn || actZh,
            status: "running" as const,
            startedAt: typeof t.started_at === "string" ? t.started_at : null,
            detail: `${actZh} · ${n.node_id}`,
            detailEn: `${actEn || actZh} · ${n.node_id}`,
          });
        }
        return {
          slotLabel: `发布槽 ${idx + 1}`,
          slotLabelEn: `Pub ${idx + 1}`,
          busy: isBusy,
          accountLabel: acctLbl.displayName || null,
          accountLabelEn: acctLbl.displayNameEn || null,
          episodeTitle: cleanTitle,
          episodeTitleEn: cleanTitleEn,
          actionLabel: actZh,
          actionLabelEn: actEn,
          startedAt: typeof t.started_at === "string" ? t.started_at : null,
        };
      }),
      ...nodeLeases.map((l, idx) => {
        const meta = mapV3ActionToStageMeta(String(l.action_kind || ""), {
          liveState: typeof l.live_state === "string" ? l.live_state : null,
          noteId: l.note_id === null ? null : typeof l.note_id === "string" ? l.note_id : undefined,
        });
        const epKey = String(l.episode_key || "");
        const parts = epKey.split(":");
        const aid = String(l.account_id || parts[0] || "");
        const acctLbl = aid ? resolveV3AccountLabels(aid, snap) : { id: "", displayName: "", displayNameEn: "" };
        const serDisp = String(l.series_display_name || (parts[1] ? resolveV3SeriesTitle(parts[1], snap) : ""));
        const epDisp = String(l.title || (parts[2] ? parseEpisodeSlugLabel(parts[2]) : epKey));
        const combinedTitle = serDisp && !epDisp.includes(serDisp) ? `${serDisp} / ${epDisp}` : epDisp;
        const pubSlotIdx = effectivePubActive.length + idx + 1;
        return {
          slotLabel: meta.stageId === "audio" ? `配音 ${idx + 1}` : isPub ? `发布槽 ${pubSlotIdx}` : `工位 ${idx + 1}`,
          slotLabelEn: meta.stageId === "audio" ? `Voice ${idx + 1}` : isPub ? `Pub ${pubSlotIdx}` : `Slot ${idx + 1}`,
          busy: true,
          accountLabel: acctLbl.displayName || null,
          accountLabelEn: acctLbl.displayNameEn || null,
          episodeTitle: combinedTitle,
          episodeTitleEn: combinedTitle,
          actionLabel: meta.label,
          actionLabelEn: meta.labelEn,
          startedAt: typeof l.claimed_at === "string" ? l.claimed_at : null,
        };
      }),
    ];

    const isVoiceItem = (si: AutoCastLiveFloorSlotItem): boolean =>
      si.slotLabel.startsWith("配音") || (si.slotLabelEn || "").toLowerCase().startsWith("voice");
    const matchedVoiceSlots = slotItems.filter(isVoiceItem).length;
    const matchedRenderSlots = isPub ? 0 : slotItems.filter((si) => si.busy && !isVoiceItem(si)).length;
    const gpuPctVal = typeof sl.gpu_util_pct === "number" ? sl.gpu_util_pct : null;
    const vramUsedVal = typeof sl.vram_used_mib === "number" ? sl.vram_used_mib : null;
    const vramTotalVal = typeof sl.vram_total_mib === "number" ? sl.vram_total_mib : null;
    const gpuHintZh = [
      gpuPctVal !== null ? `GPU ${gpuPctVal.toFixed(0)}%` : "",
      vramUsedVal !== null && vramTotalVal && vramTotalVal > 0 ? `显存 ${(vramUsedVal / 1024).toFixed(1)}/${(vramTotalVal / 1024).toFixed(0)}G` : "",
    ].filter(Boolean).join(" · ");
    const gpuHintEn = [
      gpuPctVal !== null ? `GPU ${gpuPctVal.toFixed(0)}%` : "",
      vramUsedVal !== null && vramTotalVal && vramTotalVal > 0 ? `VRAM ${(vramUsedVal / 1024).toFixed(1)}/${(vramTotalVal / 1024).toFixed(0)}G` : "",
    ].filter(Boolean).join(" · ");
    const gpuImpliesVoiceBusy =
      isOnline && !isPub && matchedVoiceSlots === 0 && matchedRenderSlots === 0 && renderBusy === 0 &&
      gpuPctVal !== null && gpuPctVal >= 25 && vramUsedVal !== null && vramUsedVal >= 4096;
    if (isOnline && !isPub) {
      const targetVoiceSlots = Math.max(ttsBusy ?? 0, gpuImpliesVoiceBusy ? 1 : 0);
      for (let i = matchedVoiceSlots; i < targetVoiceSlots; i += 1) {
        slotItems.push({
          slotLabel: `配音 ${i + 1}`,
          slotLabelEn: `Voice ${i + 1}`,
          busy: true,
          accountLabel: null,
          accountLabelEn: null,
          episodeTitle: gpuHintZh ? `AI 配音合成中（${gpuHintZh}）` : "AI 配音合成中",
          episodeTitleEn: gpuHintEn ? `AI Voiceover active (${gpuHintEn})` : "AI Voiceover active",
          actionLabel: "GPU 配音分片运行中",
          actionLabelEn: "GPU voice shard busy",
          startedAt: null,
        });
      }
      if (hasRenderCap) {
        for (let i = matchedRenderSlots; i < renderBusy; i += 1) {
          slotItems.push({
            slotLabel: `渲染 ${i + 1}`,
            slotLabelEn: `Render ${i + 1}`,
            busy: true,
            accountLabel: null,
            accountLabelEn: null,
            episodeTitle: gpuHintZh ? `24fps 画面渲染中（${gpuHintZh}）` : "24fps 画面渲染中",
            episodeTitleEn: gpuHintEn ? `24fps rendering active (${gpuHintEn})` : "24fps rendering active",
            actionLabel: "渲染工位运行中",
            actionLabelEn: "Render slot busy",
            startedAt: null,
          });
        }
      }
    }
    const effectiveVoiceBusy =
      ttsTotal && ttsTotal > 0 ? Math.min(ttsTotal, Math.max(ttsBusy ?? 0, gpuImpliesVoiceBusy ? 1 : 0)) : undefined;

    const roleHum = humanizeNodeRole(n.role);
    const summaryParts: string[] = [];
    const summaryPartsEn: string[] = [];
    if (sl.render_encoder) {
      const enc = humanizeEncoder(String(sl.render_encoder));
      summaryParts.push(enc.zh);
      summaryPartsEn.push(enc.en);
    }
    if (typeof sl.render_jobs_completed === "number") {
      summaryParts.push(`累计渲染 ${sl.render_jobs_completed} 集`);
      summaryPartsEn.push(`${sl.render_jobs_completed} rendered`);
    }
    if (typeof sl.outbox_pending === "number" && sl.outbox_pending > 0) {
      summaryParts.push(`待回传回执 ${sl.outbox_pending} 笔`);
      summaryPartsEn.push(`${sl.outbox_pending} receipt(s) queued`);
    }
    if (typeof sl.host_disk_free_gib === "number") {
      summaryParts.push(`磁盘余 ${sl.host_disk_free_gib.toFixed(0)}G`);
      summaryPartsEn.push(`Disk ${sl.host_disk_free_gib.toFixed(0)}G free`);
    } else if (typeof sl.disk_free_gib === "number") {
      summaryParts.push(`磁盘余 ${sl.disk_free_gib.toFixed(0)}G`);
      summaryPartsEn.push(`Disk ${sl.disk_free_gib.toFixed(0)}G free`);
    }
    if (summaryParts.length === 0) {
      summaryParts.push(roleHum.zh);
      summaryPartsEn.push(roleHum.en);
    }

    const statusChipZh = isOnline ? "在线" : n.status === "sleeping" ? "休眠待命" : "离线";
    const statusChipEn = isOnline ? "ONLINE" : n.status === "sleeping" ? "SLEEPING" : "OFFLINE";
    const subEngines = normalizeNodeSubEnginesMap(sl.sub_engines);
    const stagePlugins = normalizeNodeSubEnginesMap(sl.stage_plugins);
    const subprocessMode = typeof sl.subprocess_mode === "boolean" ? sl.subprocess_mode : null;
    const hotReloadProtocol = typeof sl.hot_reload_protocol === "string" && sl.hot_reload_protocol.trim() ? sl.hot_reload_protocol.trim() : null;
    const runtimeManifestSha = typeof n.runtime_manifest_sha256 === "string" && n.runtime_manifest_sha256.trim() ? n.runtime_manifest_sha256.trim() : null;
    const renderManifestSha = typeof sl.render_manifest_sha256 === "string" && sl.render_manifest_sha256.trim() ? sl.render_manifest_sha256.trim() : null;
    const paperTheatreSha = typeof sl.paper_theatre_sha256 === "string" && sl.paper_theatre_sha256.trim() ? sl.paper_theatre_sha256.trim() : null;
    const fenceEval = !isPub && (subEngines || stagePlugins) ? evaluateNodeSubEngineFence(subEngines || {}, snap, stagePlugins) : null;

    return {
      nodeId: n.node_id,
      title: CANONICAL_FRIENDLY_V3_NODE_IDS.has(n.node_id) ? "" : n.node_id,
      titleEn: CANONICAL_FRIENDLY_V3_NODE_IDS.has(n.node_id) ? "" : n.node_id,
      role: roleHum.zh,
      roleEn: roleHum.en,
      chipLabel: statusChipEn,
      online: isOnline,
      state: isOnline ? "operational" : n.status === "sleeping" ? "unknown" : "degraded",
      busySlots: isPub ? Math.max(pubActive.length, slotItems.filter((si) => si.busy).length) : renderBusy,
      totalSlots: isPub ? Math.max(Number(sl.publish_profiles || 3), 1) : Math.max(renderTotal, 1),
      ...(effectiveVoiceBusy !== undefined && ttsTotal && ttsTotal > 0 ? { voiceBusy: effectiveVoiceBusy, voiceTotal: ttsTotal } : {}),
      ...(typeof sl.cpu_load1 === "number" ? { cpuLoad1: sl.cpu_load1 } : {}),
      ...(typeof n.mem_used_gib === "number" ? { memUsedGib: n.mem_used_gib } : typeof sl.mem_used_gib === "number" ? { memUsedGib: sl.mem_used_gib } : {}),
      ...(typeof sl.mem_total_gib === "number" ? { memTotalGib: sl.mem_total_gib } : {}),
      ...(typeof sl.gpu_name === "string" ? { gpuName: sl.gpu_name } : {}),
      ...(typeof sl.gpu_util_pct === "number" ? { gpuUtilPct: sl.gpu_util_pct } : {}),
      ...(typeof sl.vram_used_mib === "number" ? { vramUsedMib: sl.vram_used_mib } : {}),
      ...(typeof sl.vram_total_mib === "number" ? { vramTotalMib: sl.vram_total_mib } : {}),
      ...(typeof n.gpu_temp_c === "number" ? { tempC: n.gpu_temp_c } : typeof sl.gpu_temp_c === "number" ? { tempC: sl.gpu_temp_c } : {}),
      activeTaskSummary: summaryParts.join(" · ") || statusChipZh,
      activeTaskSummaryEn: summaryPartsEn.join(" · "),
      slotLabels: slotItems.map((si) => si.slotLabel),
      slotItems,
      ...(accountsRuntime.length > 0 ? { accountsRuntime } : {}),
      ...(subEngines ? { subEngines } : {}),
      ...(stagePlugins ? { stagePlugins } : {}),
      ...(subprocessMode !== null ? { subprocessMode } : {}),
      ...(hotReloadProtocol ? { hotReloadProtocol } : {}),
      ...(runtimeManifestSha ? { runtimeManifestSha } : {}),
      ...(renderManifestSha ? { renderManifestSha } : {}),
      ...(paperTheatreSha ? { paperTheatreSha } : {}),
      ...(fenceEval ? { versionFenceState: fenceEval.state, laggingSubEngines: fenceEval.lagging } : {}),
    };
  });

  const fenceLagAlert = buildOnlineFenceLaggingAlert(liveNodes, snap.generated_at || nowIso);
  const nonPubLiveNodes = liveNodes.filter((n) => n.nodeId !== "PUB-03");
  const onlineNonPubLiveNodes = nonPubLiveNodes.filter((n) => n.online);
  const capLiveNodes = onlineNonPubLiveNodes.length > 0 ? onlineNonPubLiveNodes : nonPubLiveNodes;
  const vmFleet = snap.view_model?.fleet_summary;
  const totalTtsCap = Math.max(
    1,
    vmFleet?.total_voice_slots !== undefined && vmFleet.total_voice_slots > 0
      ? Number(vmFleet.total_voice_slots)
      : capLiveNodes.reduce((acc, n) => acc + (n.voiceTotal || 0), 0) || 4,
  );
  const totalRenderCap = Math.max(
    1,
    vmFleet?.total_render_slots !== undefined && vmFleet.total_render_slots > 0
      ? Number(vmFleet.total_render_slots)
      : capLiveNodes.reduce((acc, n) => acc + n.totalSlots, 0) || 7,
  );
  const totalPubCap = Math.max(1, liveNodes.find((n) => n.nodeId === "PUB-03")?.totalSlots || 3);

  const heldEpisodeKeys = new Set<string>();
  for (const s of snap.overview?.series || []) {
    for (const ep of s.episodes || []) {
      if (ep.held || (Array.isArray(ep.holds) && ep.holds.length > 0)) {
        const ek = typeof ep.ek === "string" && ep.ek.trim() ? ep.ek.trim() : `${s.account_id}:${s.series_id}:${ep.id}`;
        heldEpisodeKeys.add(ek);
      }
    }
  }

  const runningEpisodes: AutoCastLiveFloorEpisode[] = [
    ...rawLeases.map((l, idx) => {
      const epKey = String(l.episode_key || "").trim();
      const parts = epKey.split(":");
      const aid = String(l.account_id || parts[0] || "default");
      const acctLbl = resolveV3AccountLabels(aid, snap);
      const serTitle = String(l.series_display_name || (parts[1] ? resolveV3SeriesTitle(parts[1], snap) : epKey));
      const epTitle = String(l.title || (parts[2] ? parseEpisodeSlugLabel(parts[2]) : epKey));
      const meta = mapV3ActionToStageMeta(String(l.action_kind || ""), {
        liveState: typeof l.live_state === "string" ? l.live_state : null,
        noteId: l.note_id === null ? null : typeof l.note_id === "string" ? l.note_id : undefined,
      });
      const logicalNode = assignedLeaseNodes[idx] || normalizeV3LogicalNodeId(String(l.worker_node || "WS-M5"));
      return {
        key: `lease:${String(l.lease_id || epKey)}`,
        ...(epKey ? { episodeKey: epKey } : {}),
        ...(epKey && heldEpisodeKeys.has(epKey) ? { isHeld: true } : {}),
        accountId: aid,
        accountLabel: acctLbl.displayName,
        accountLabelEn: acctLbl.displayNameEn,
        seriesTitle: serTitle,
        seriesTitleEn: serTitle,
        episodeTitle: epTitle,
        episodeTitleEn: epTitle,
        category: meta.cat,
        nodeId: logicalNode,
        stageIndex: meta.stageIndex,
        stageId: meta.stageId,
        stepLabel: meta.label,
        stepLabelEn: meta.labelEn,
        status: "running" as const,
        startedAt: typeof l.claimed_at === "string" ? l.claimed_at : null,
        detail: `${meta.label} · ${logicalNode}`,
        detailEn: `${meta.labelEn} · ${logicalNode}`,
      };
    }),
    ...pubHeartbeatFallbackEpisodes,
  ];

  return {
    liveNodes,
    runningEpisodes,
    leasesByStage,
    sumOnlineTtsBusy,
    sumOnlineRenderBusy,
    sumPubActiveTasks,
    totalTtsCap,
    totalRenderCap,
    totalPubCap,
    fenceLagAlert,
  };
}

export function buildLiveFloorRecentFinished(snap: AutoCastV3DashboardSnapshot): AutoCastLiveFloorEpisode[] {
  type V3RecentEv = NonNullable<AutoCastV3DashboardSnapshot["recent_events"]>[number];
  const hasExplicitSealed = Array.isArray(snap.recent_sealed) && snap.recent_sealed.length > 0;
  const rawFinishedCandidates = hasExplicitSealed
    ? snap.recent_sealed!
    : (snap.recent_events || [])
        .filter((ev) => ev.event_type !== "claimed" && ev.event_type !== "retried")
        .slice()
        .sort((a, b) => {
          const rank = (ev: V3RecentEv): number => {
            if (ev.event_type === "committed" && (ev.action_kind === "build_video" || ev.action_kind === "build_cover")) return 0;
            if (ev.event_type !== "failed" && ev.event_type !== "quarantined") return 1;
            return 2;
          };
          const dr = rank(a) - rank(b);
          if (dr !== 0) return dr;
          return String(b.created_at || "").localeCompare(String(a.created_at || ""));
        });
  const seenFinishedKeys = new Set<string>();
  const dedupedFinishedEvents: V3RecentEv[] = [];
  for (const ev of rawFinishedCandidates) {
    const dk = String(ev.episode_key || ev.event_id || "");
    if (dk && seenFinishedKeys.has(dk)) continue;
    if (dk) seenFinishedKeys.add(dk);
    dedupedFinishedEvents.push(ev);
    if (dedupedFinishedEvents.length >= 24) break;
  }

  const alignedEpisodeKeys = new Set<string>();
  const alignedNoteIds = new Set<string>();
  const heldEpisodeKeys = new Set<string>();
  for (const s of snap.overview?.series || []) {
    for (const ep of s.episodes || []) {
      const ek = typeof ep.ek === "string" && ep.ek.trim() ? ep.ek.trim() : `${s.account_id}:${s.series_id}:${ep.id}`;
      if (ep.st === "live_verified") {
        alignedEpisodeKeys.add(ek);
        if (ep.nid) alignedNoteIds.add(String(ep.nid));
      }
      if (ep.held || (Array.isArray(ep.holds) && ep.holds.length > 0)) {
        heldEpisodeKeys.add(ek);
      }
    }
  }

  return dedupedFinishedEvents.map((ev) => {
    const evEpKey = String(ev.episode_key || "").trim();
    const meta = mapV3ActionToStageMeta(ev.action_kind, { liveState: ev.live_state, noteId: ev.note_id });
    const isFailureEv = ev.event_type === "failed" || ev.event_type === "quarantined";
    const isCoverSealed =
      !isFailureEv &&
      (hasExplicitSealed || ev.cover_fresh === true || ev.action_kind === "build_cover" || ev.event_type === "published_ack");
    const isLiveAligned =
      !isFailureEv &&
      (ev.event_type === "published_ack" ||
        ev.next_action === "aligned" ||
        alignedEpisodeKeys.has(evEpKey) ||
        (Boolean(ev.note_id) && ev.next_action == null && alignedNoteIds.has(String(ev.note_id))));
    const resolvedStageIndex = isLiveAligned ? 8 : isCoverSealed ? Math.max(meta.stageIndex, 7) : meta.stageIndex;
    const resolvedStageId = isLiveAligned ? "publish" : resolvedStageIndex === 7 && meta.stageIndex < 7 ? "cover" : meta.stageId;
    const acctLbl = resolveV3AccountLabels(ev.account_id, snap);
    const durStr = typeof ev.duration_ms === "number" ? `${(ev.duration_ms / 1000).toFixed(1)}s` : "";
    return {
      key: `ev:${ev.event_id}`,
      ...(evEpKey && !evEpKey.startsWith("hold:") ? { episodeKey: evEpKey } : {}),
      ...(evEpKey && heldEpisodeKeys.has(evEpKey) ? { isHeld: true } : {}),
      accountId: ev.account_id,
      accountLabel: acctLbl.displayName,
      accountLabelEn: acctLbl.displayNameEn,
      seriesTitle: ev.series_display_name || ev.series_id,
      seriesTitleEn: ev.series_display_name || ev.series_id,
      episodeTitle: ev.title || ev.episode_key,
      episodeTitleEn: ev.title || ev.episode_key,
      category: meta.cat,
      nodeId: normalizeV3LogicalNodeId(String(ev.worker_node || "WS-M5")),
      stageIndex: resolvedStageIndex,
      stageId: resolvedStageId,
      stepLabel: meta.label,
      stepLabelEn: meta.labelEn,
      status: isFailureEv ? "attention" : "sealed",
      startedAt: ev.created_at,
      qaScore50: typeof ev.qa_score === "number" ? ev.qa_score : null,
      noteId: ev.note_id || null,
      detail: [meta.label, durStr, ev.note_id ? `笔记 ${ev.note_id.slice(0, 8)}` : ""].filter(Boolean).join(" · "),
      detailEn: [meta.labelEn, durStr, ev.note_id ? `Note ${ev.note_id.slice(0, 8)}` : ""].filter(Boolean).join(" · "),
    };
  });
}

export function buildLiveFloorWorkerPools(
  snap: AutoCastV3DashboardSnapshot,
  accts: AutoCastV3AccountBreakdown[],
  liveNodes: AutoCastLiveFloorNode[],
  runningEpisodes: AutoCastLiveFloorEpisode[],
  activeCooldownsByAction: Map<string, NonNullable<AutoCastV3DashboardSnapshot["worker_health"]>[number]>,
  publisherOnline: boolean,
  calcAgeSec: (isoStr?: string | null) => number | null,
): AutoCastLiveFloorWorkerPool[] {
  const vmPools = snap.view_model?.account_pools;
  const pubNodeLive = liveNodes.find((n) => n.nodeId === "PUB-03");
  return accts.flatMap((a) => {
    const acctLbl = resolveV3AccountLabels(a.account_id, snap);
    const ab = a.action_breakdown || {};
    const vmPool = vmPools?.[a.account_id];
    const out: AutoCastLiveFloorWorkerPool[] = [];
    const buildRem = Number(ab.build_audio || 0) + Number(ab.build_srt || 0) + Number(ab.build_video || 0) + Number(ab.build_cover || 0);
    const acctQuarantined = Math.max(0, Number(a.quarantined_count || 0));
    if (buildRem > 0 || acctQuarantined > 0 || (a.vault_ready_count ?? 0) > 0 || vmPool) {
      const remPartsZh = [
        Number(ab.build_audio || 0) > 0 ? `配音 ${ab.build_audio}` : "",
        Number(ab.build_srt || 0) > 0 ? `字幕 ${ab.build_srt}` : "",
        Number(ab.build_video || 0) > 0 ? `渲染 ${ab.build_video}` : "",
        Number(ab.build_cover || 0) > 0 ? `封面 ${ab.build_cover}` : "",
        acctQuarantined > 0 ? `隔离 ${acctQuarantined}` : "",
      ].filter(Boolean);
      const remPartsEn = [
        Number(ab.build_audio || 0) > 0 ? `Voice ${ab.build_audio}` : "",
        Number(ab.build_srt || 0) > 0 ? `Subtitles ${ab.build_srt}` : "",
        Number(ab.build_video || 0) > 0 ? `Render ${ab.build_video}` : "",
        Number(ab.build_cover || 0) > 0 ? `Cover ${ab.build_cover}` : "",
        acctQuarantined > 0 ? `Quarantined ${acctQuarantined}` : "",
      ].filter(Boolean);
      const unpubBuild = Number(a.unpublished_build_pending_count || 0);
      const isNewProdPool = buildRem > 0 && unpubBuild >= Math.ceil(buildRem / 2);
      const acctComputeLeases = runningEpisodes.filter(
        (e) => e.accountId === a.account_id && (e.stageId === "audio" || e.stageId === "srt" || e.stageId === "video" || e.stageId === "cover"),
      );
      const pendingActions = (["build_audio", "build_srt", "build_video", "build_cover"] as const).filter((ak) => Number(ab[ak] || 0) > 0);
      let blockingCooldown: NonNullable<AutoCastV3DashboardSnapshot["worker_health"]>[number] | undefined;
      for (const ak of pendingActions) {
        const hit = activeCooldownsByAction.get(ak);
        if (hit && (!blockingCooldown || Number(hit.consecutive_failures || 0) > Number(blockingCooldown.consecutive_failures || 0))) {
          blockingCooldown = hit;
        }
      }
      const fallbackStageId =
        Number(ab.build_audio || 0) > 0 ? "audio"
          : Number(ab.build_srt || 0) > 0 ? "srt"
            : Number(ab.build_cover || 0) > 0 || acctQuarantined > 0 ? "cover" : "video";

      let poolState: AutoCastLiveFloorWorkerPool["state"];
      let poolNodeId = "";
      let poolMachineZh: string | undefined;
      let poolMachineEn: string | undefined;
      let poolWorkers = 0;
      let poolStageId = fallbackStageId;
      let poolCurrentItem: string | null = null;
      let poolHeartbeatAgeSec: number | null = null;
      let poolDetailZh = remPartsZh.length > 0 ? `待处理：${remPartsZh.join(" · ")}` : "全部母版已就绪入库";
      let poolDetailEn = remPartsEn.length > 0 ? `Pending: ${remPartsEn.join(" · ")}` : "All masters ready in vault";

      if (vmPool) {
        poolState = vmPool.vault_state;
        poolWorkers = Number(vmPool.vault_workers || 0);
        poolStageId = vmPool.vault_stage_id || fallbackStageId;
        if (acctComputeLeases.length > 0) {
          const lead = acctComputeLeases[0]!;
          const distinctNodes = Array.from(new Set(acctComputeLeases.map((e) => e.nodeId).filter(Boolean)));
          poolNodeId = distinctNodes[0] || "";
          if (distinctNodes.length > 1) {
            poolMachineZh = `${distinctNodes.length} 台协同工作站`;
            poolMachineEn = `${distinctNodes.length} active workstations`;
          }
          poolCurrentItem = lead.episodeTitle;
          const ages = acctComputeLeases.map((e) => calcAgeSec(e.startedAt)).filter((v): v is number => v !== null);
          poolHeartbeatAgeSec = ages.length > 0 ? Math.min(...ages) : 0;
        } else if (poolState === "cooldown") {
          poolMachineZh = "冷却重试中（待恢复）";
          poolMachineEn = "Cooldown retry";
        } else if (poolState === "queued") {
          poolMachineZh = "暂无工位认领";
          poolMachineEn = "No active slot";
        } else if (poolState === "backoff") {
          poolMachineZh = "自动修复站接管";
          poolMachineEn = "Auto-Repair Station";
        } else {
          poolMachineZh = "片库已就绪";
          poolMachineEn = "Vault ready";
        }
      } else if (acctComputeLeases.length > 0) {
        const lead = acctComputeLeases[0]!;
        const distinctNodes = Array.from(new Set(acctComputeLeases.map((e) => e.nodeId).filter(Boolean)));
        poolState = "running";
        poolWorkers = acctComputeLeases.length;
        poolNodeId = distinctNodes[0] || "";
        if (distinctNodes.length > 1) {
          poolMachineZh = `${distinctNodes.length} 台协同工作站`;
          poolMachineEn = `${distinctNodes.length} active workstations`;
        }
        poolStageId = lead.stageId;
        poolCurrentItem = lead.episodeTitle;
        const ages = acctComputeLeases.map((e) => calcAgeSec(e.startedAt)).filter((v): v is number => v !== null);
        poolHeartbeatAgeSec = ages.length > 0 ? Math.min(...ages) : 0;
      } else if (buildRem > 0) {
        if (blockingCooldown) {
          poolState = "cooldown";
          poolNodeId = normalizeV3LogicalNodeId(String(blockingCooldown.worker_node || ""));
          poolMachineZh = "冷却重试中（待恢复）";
          poolMachineEn = "Cooldown retry";
          const fails = Number(blockingCooldown.consecutive_failures || 0);
          poolDetailZh = `${poolDetailZh} · 连续失败 ${fails} 次，冷却中`;
          poolDetailEn = `${poolDetailEn} · ${fails} consecutive failures, cooling down`;
          poolStageId = actionToStageId(String(blockingCooldown.action_kind || ""));
        } else {
          poolState = "queued";
          poolMachineZh = "暂无工位认领";
          poolMachineEn = "No active slot";
        }
      } else if (acctQuarantined > 0) {
        poolState = "backoff";
        poolMachineZh = "自动修复站接管";
        poolMachineEn = "Auto-Repair Station";
      } else {
        poolState = "completed";
        poolMachineZh = "片库已就绪";
        poolMachineEn = "Vault ready";
      }

      out.push({
        poolId: `${a.account_id}-vault`,
        label: `${acctLbl.displayName} · ${isNewProdPool ? "新片排产" : "片库生产"}`,
        labelEn: `${acctLbl.displayNameEn} · ${isNewProdPool ? "New Production" : "Vault Production"}`,
        nodeId: poolNodeId,
        ...(poolMachineZh ? { machineLabel: poolMachineZh } : {}),
        ...(poolMachineEn ? { machineLabelEn: poolMachineEn } : {}),
        category: isNewProdPool ? "new_prod" : "remake",
        state: poolState,
        workers: poolWorkers,
        completedCount: vmPool ? Number(vmPool.vault_completed) : Math.max(0, a.total_active - a.vault_pending_count - acctQuarantined),
        totalCount: vmPool ? Number(vmPool.vault_total) : a.total_active,
        restartCount: 0,
        ...(poolCurrentItem ? { currentItem: poolCurrentItem } : {}),
        currentStageId: poolStageId,
        heartbeatAgeSec: poolHeartbeatAgeSec,
        detail: poolDetailZh,
        detailEn: poolDetailEn,
      });
    }
    const swapRem =
      vmPool?.swap_remaining !== undefined
        ? Number(vmPool.swap_remaining)
        : Number(ab.swap_video || 0) + Number(ab.swap_cover || 0) + Number(ab.swap_copy || 0) + Number(ab.swap_carousel || 0) + Number(ab.republish_deleted || 0);
    if (swapRem > 0) {
      const swapPartsZh = [
        Number(ab.swap_video || 0) > 0 ? `换视频 ${ab.swap_video}` : "",
        Number(ab.swap_cover || 0) > 0 ? `换封面 ${ab.swap_cover}` : "",
        Number(ab.swap_copy || 0) > 0 ? `换文案 ${ab.swap_copy}` : "",
        Number(ab.swap_carousel || 0) > 0 ? `换图文 ${ab.swap_carousel}` : "",
        Number(ab.republish_deleted || 0) > 0 ? `重发 ${ab.republish_deleted}` : "",
      ].filter(Boolean);
      const swapPartsEn = [
        Number(ab.swap_video || 0) > 0 ? `Video ${ab.swap_video}` : "",
        Number(ab.swap_cover || 0) > 0 ? `Cover ${ab.swap_cover}` : "",
        Number(ab.swap_copy || 0) > 0 ? `Copy ${ab.swap_copy}` : "",
        Number(ab.swap_carousel || 0) > 0 ? `Carousel ${ab.swap_carousel}` : "",
        Number(ab.republish_deleted || 0) > 0 ? `Republish ${ab.republish_deleted}` : "",
      ].filter(Boolean);
      const acctPubLeases = runningEpisodes.filter((e) => e.accountId === a.account_id && e.stageId === "publish");
      const acctPubRuntimeRunning = Boolean(pubNodeLive?.accountsRuntime?.some((ar) => ar.accountId === a.account_id && ar.stateKind === "running"));
      const isPubActive = acctPubLeases.length > 0 || acctPubRuntimeRunning;
      const pubAges = acctPubLeases.map((e) => calcAgeSec(e.startedAt)).filter((v): v is number => v !== null);
      out.push({
        poolId: `${a.account_id}-swap`,
        label: `${acctLbl.displayName} · 线上换新`,
        labelEn: `${acctLbl.displayNameEn} · Live Swaps`,
        nodeId: "PUB-03",
        category: "in_place_update",
        state: vmPool?.swap_state ?? (isPubActive ? "running" : publisherOnline ? "standby" : "offline"),
        workers: vmPool?.swap_workers !== undefined ? Number(vmPool.swap_workers) : acctPubLeases.length > 0 ? acctPubLeases.length : acctPubRuntimeRunning ? 1 : 0,
        completedCount: vmPool?.swap_completed !== undefined ? Number(vmPool.swap_completed) : a.aligned_count,
        totalCount: vmPool?.swap_total !== undefined ? Number(vmPool.swap_total) : a.aligned_count + swapRem,
        restartCount: 0,
        currentStageId: "publish",
        heartbeatAgeSec: pubAges.length > 0 ? Math.min(...pubAges) : null,
        detail: swapPartsZh.join(" · "),
        detailEn: swapPartsEn.join(" · "),
      });
    }
    return out;
  });
}

export function buildLiveFloorSchedules(snap: AutoCastV3DashboardSnapshot): {
  inPlaceSchedule: AutoCastLiveFloorInPlaceWave[];
  premiereSchedule: AutoCastLiveFloorPremiereDay[];
} {
  const inPlaceSchedule: AutoCastLiveFloorInPlaceWave[] = (snap.schedules?.in_place || []).map((w, idx) => {
    const acctLbl = resolveV3AccountLabels(w.account_id, snap);
    const isCarousel = String(w.wave_id || "").toLowerCase().includes("carousel") || String(w.wave_title || "").includes("图文");
    const waveIdLow = String(w.wave_id || "").toLowerCase();
    const inferredPlat = w.platform
      ? String(w.platform).trim().toLowerCase()
      : waveIdLow.includes("bilibili") || String(w.wave_title || "").includes("B站")
        ? "bilibili"
        : "xiaohongshu";
    return {
      waveId: w.wave_id,
      order: idx + 1,
      accountId: w.account_id,
      platform: inferredPlat,
      accountLabel: w.account_label || acctLbl.displayName,
      accountLabelEn: w.account_label_en || acctLbl.displayNameEn,
      mediaLabel: isCarousel ? "图文" : "视频 / 封面",
      mediaLabelEn: isCarousel ? "Carousel" : "Video / Cover",
      waveTitle: w.wave_title,
      waveTitleEn: w.wave_title_en || w.wave_title,
      seriesSummary: `已对齐 ${w.completed} / 共 ${w.total} 集`,
      seriesSummaryEn: `${w.completed} / ${w.total} aligned`,
      total: w.total,
      completed: w.completed,
      readyOnVault: w.ready_on_vault,
      remaining: w.remaining,
      status: w.status === "running" ? "swapping_now" : w.status,
      statusLabel: w.status === "running" ? "推进中" : w.status === "done" ? "已对齐" : "待命",
      statusLabelEn: w.status === "running" ? "Running" : w.status === "done" ? "Aligned" : "Standby",
      machineLabel: "MacBook Pro Core i9 · 独立发布站",
      machineLabelEn: "MacBook Pro Core i9 · Publish Station",
      etaLabel: w.eta_label,
      etaLabelEn: w.eta_label_en || w.eta_label,
    };
  });
  const premiereSchedule: AutoCastLiveFloorPremiereDay[] = (snap.schedules?.premiere || []).map((p) => {
    const acctLbl = resolveV3AccountLabels(p.account_id, snap);
    const sHint = `${p.day_key || ""} ${p.series_summary || ""}`.toLowerCase();
    const inferredPlat = p.platform
      ? String(p.platform).trim().toLowerCase()
      : sHint.includes("bilibili") || sHint.includes("b站")
        ? "bilibili"
        : "xiaohongshu";
    return {
      dayKey: p.day_key,
      isoDate: p.iso_date,
      dayOffset: p.day_offset,
      dateLabel: p.iso_date,
      dateLabelEn: p.iso_date,
      accountId: p.account_id,
      platform: inferredPlat,
      accountLabel: p.account_label || acctLbl.displayName,
      accountLabelEn: p.account_label_en || acctLbl.displayNameEn,
      episodeCount: p.episode_count,
      cumulativeAfter: p.cumulative_after,
      accountTotalQueued: p.account_total_queued,
      seriesSummary: p.series_summary,
      seriesSummaryEn: p.series_summary_en || p.series_summary,
      ...(Array.isArray(p.series_breakdown) && p.series_breakdown.length > 0
        ? { seriesBreakdown: p.series_breakdown, seriesBreakdownEn: p.series_breakdown }
        : {}),
      firstEpisodeTitle: p.first_episode_title,
      firstEpisodeTitleEn: p.first_episode_title,
      lastEpisodeTitle: p.last_episode_title,
      lastEpisodeTitleEn: p.last_episode_title,
    };
  });
  return { inPlaceSchedule, premiereSchedule };
}

export interface WorkloadsAndStagesInput {
  snap: AutoCastV3DashboardSnapshot;
  vm: AutoCastV3ViewModel | undefined;
  accts: AutoCastV3AccountBreakdown[];
  collectedAtIso: string;
  bnByStage: Map<string, NormalizedV3Bottleneck[]>;
  activeCooldownsByStage: Map<string, NonNullable<AutoCastV3DashboardSnapshot["worker_health"]>[number]>;
  runningEpisodes: AutoCastLiveFloorEpisode[];
  nodesRes: LiveFloorNodesResult;
}

export function buildLiveFloorWorkloadsAndStages(input: WorkloadsAndStagesInput): {
  workloads: AutoCastLiveFloorWorkloads;
  stages: AutoCastLiveFloorStage[];
  activeWorkCount: number;
} {
  const { snap, vm, accts, collectedAtIso, bnByStage, activeCooldownsByStage, runningEpisodes, nodesRes } = input;
  const cc = snap.conservation_check;
  const vmCons = vm?.conservation;
  const vmTotals = vm && vm.version >= 1 ? vm.action_totals : undefined;
  const vmStages = vm?.stage_summary;
  const vmFleet = vm?.fleet_summary;
  const qd = snap.queue_depth || { vault_pending: 0, live_pending: 0, active_leases: 0, quarantined: 0 };
  const tp = snap.throughput || { window_min: 60, committed_stages: 0, published_acks: 0, ep_per_hour: 0, by_action: {} };

  const totalActive = vmCons?.total_active !== undefined ? Number(vmCons.total_active) : Number(cc.total_active || 0);
  const alignedCount = vmCons?.aligned !== undefined ? Number(vmCons.aligned) : Number(cc.aligned_count || 0);
  const vaultPending = vmCons?.vault_pending !== undefined ? Number(vmCons.vault_pending) : Number(cc.vault_pending_count || 0);
  const livePending = vmCons?.live_pending !== undefined ? Number(vmCons.live_pending) : Number(cc.live_pending_count || 0);
  const quarantinedTotal = Math.max(0, vmCons?.quarantined !== undefined ? Number(vmCons.quarantined) : Number(cc.quarantined_count || 0));
  const blockedCompliance = vmCons?.blocked_compliance !== undefined ? Number(vmCons.blocked_compliance) : Number(cc.blocked_compliance_count || 0);
  const sealedReady = vmCons?.sealed_ready !== undefined ? Number(vmCons.sealed_ready) : Math.max(0, totalActive - vaultPending - quarantinedTotal);

  const totalBuildAudio = vmTotals?.build_audio !== undefined ? Number(vmTotals.build_audio) : accts.reduce((acc, a) => acc + Number(a.action_breakdown?.build_audio || 0), 0);
  const totalBuildSrt = vmTotals?.build_srt !== undefined ? Number(vmTotals.build_srt) : accts.reduce((acc, a) => acc + Number(a.action_breakdown?.build_srt || 0), 0);
  const totalBuildVideo = vmTotals?.build_video !== undefined ? Number(vmTotals.build_video) : accts.reduce((acc, a) => acc + Number(a.action_breakdown?.build_video || 0), 0);
  const totalBuildCover = vmTotals?.build_cover !== undefined ? Number(vmTotals.build_cover) : accts.reduce((acc, a) => acc + Number(a.action_breakdown?.build_cover || 0), 0);
  const totalPublishNew = vmTotals?.publish_new !== undefined ? Number(vmTotals.publish_new) : accts.reduce((acc, a) => acc + Number(a.action_breakdown?.publish_new || 0), 0);
  const totalSwapVideo = vmTotals?.swap_video !== undefined ? Number(vmTotals.swap_video) : accts.reduce((acc, a) => acc + Number(a.action_breakdown?.swap_video || 0), 0);
  const totalSwapCover = vmTotals?.swap_cover !== undefined ? Number(vmTotals.swap_cover) : accts.reduce((acc, a) => acc + Number(a.action_breakdown?.swap_cover || 0), 0);
  const totalSwapCopy = vmTotals?.swap_copy !== undefined ? Number(vmTotals.swap_copy) : accts.reduce((acc, a) => acc + Number(a.action_breakdown?.swap_copy || 0), 0);
  const totalSwapCarousel = vmTotals?.swap_carousel !== undefined ? Number(vmTotals.swap_carousel) : accts.reduce((acc, a) => acc + Number(a.action_breakdown?.swap_carousel || 0), 0);
  const totalRepublish = vmTotals?.republish_deleted !== undefined ? Number(vmTotals.republish_deleted) : accts.reduce((acc, a) => acc + Number(a.action_breakdown?.republish_deleted || 0), 0);
  const totalSwap = vmTotals?.swap_total !== undefined ? Number(vmTotals.swap_total) : totalSwapVideo + totalSwapCover + totalSwapCopy + totalSwapCarousel + totalRepublish;

  const fallbackStageDiag = (stageId: string, activeCnt: number, capSlots: number, queuedCnt = 0): {
    bottleneck: boolean;
    bottleneckKind: "capacity" | "slow" | "error" | null;
    bottleneckLabel: string | null;
    bottleneckLabelEn: string | null;
  } => {
    const items = bnByStage.get(stageId) || [];
    if (items.some((x) => x.kind === "error" && !x.recoveredFail)) {
      return { bottleneck: true, bottleneckKind: "error", bottleneckLabel: "有报错", bottleneckLabelEn: "ERRORS" };
    }
    const cd = activeCooldownsByStage.get(stageId);
    if (queuedCnt > 0 && cd && Number(cd.consecutive_failures || 0) >= 3) {
      return { bottleneck: true, bottleneckKind: "error", bottleneckLabel: "冷却报错", bottleneckLabelEn: "COOLDOWN ERR" };
    }
    if (activeCnt > 0 && activeCnt >= capSlots) {
      return { bottleneck: true, bottleneckKind: "capacity", bottleneckLabel: "满载", bottleneckLabelEn: "FULL" };
    }
    if ((activeCnt > 0 || queuedCnt > 0) && items.some((x) => x.kind === "performance")) {
      return { bottleneck: true, bottleneckKind: "slow", bottleneckLabel: "耗时偏高", bottleneckLabelEn: "SLOW AVG" };
    }
    return { bottleneck: false, bottleneckKind: null, bottleneckLabel: null, bottleneckLabelEn: null };
  };

  const labelForBottleneckKind = (kind: "capacity" | "slow" | "error" | null): { bottleneckLabel: string | null; bottleneckLabelEn: string | null } => {
    if (kind === "error") return { bottleneckLabel: "有报错", bottleneckLabelEn: "ERRORS" };
    if (kind === "capacity") return { bottleneckLabel: "满载", bottleneckLabelEn: "FULL" };
    if (kind === "slow") return { bottleneckLabel: "耗时偏高", bottleneckLabelEn: "SLOW AVG" };
    return { bottleneckLabel: null, bottleneckLabelEn: null };
  };

  const avgSecFor = (keys: string[]): number | null => {
    let best: number | null = null;
    for (const k of keys) {
      const ms = tp.by_action?.[k]?.avg_duration_ms;
      if (typeof ms === "number" && Number.isFinite(ms) && ms > 0) {
        const s = Math.round(ms / 100) / 10;
        if (best === null || s > best) best = s;
      }
    }
    return best;
  };
  const avgRtfFor = (keys: string[]): number | null => {
    let best: number | null = null;
    for (const k of keys) {
      const rtf = tp.by_action?.[k]?.avg_rtf;
      if (typeof rtf === "number" && Number.isFinite(rtf) && rtf > 0) {
        const r = Math.round(rtf * 100) / 100;
        if (best === null || r > best) best = r;
      }
    }
    return best;
  };

  const resolveStageMetrics = (
    stageId: string,
    fallbackActive: number,
    fallbackQueued: number,
    fallbackDone: number,
    fallbackCap: number,
    fallbackAvgSec: number | null,
    fallbackRtf: number | null,
  ) => {
    const s = vmStages?.[stageId];
    if (s) {
      const bk = s.bottleneck ? s.bottleneck_kind : null;
      return {
        active: Number(s.active),
        queued: Number(s.queued),
        done: Number(s.completed_window),
        cap: Math.max(1, Number(s.capacity || fallbackCap || 1)),
        avgSec: s.avg_duration_sec !== undefined ? s.avg_duration_sec : fallbackAvgSec,
        rtf: s.avg_rtf !== undefined ? s.avg_rtf : fallbackRtf,
        diag: {
          bottleneck: Boolean(s.bottleneck),
          bottleneckKind: bk,
          ...labelForBottleneckKind(bk),
        },
      };
    }
    return {
      active: fallbackActive,
      queued: fallbackQueued,
      done: fallbackDone,
      cap: fallbackCap,
      avgSec: fallbackAvgSec,
      rtf: fallbackRtf,
      diag: fallbackStageDiag(stageId, fallbackActive, fallbackCap, fallbackQueued),
    };
  };

  const fbAudioActive = Math.max(nodesRes.leasesByStage.get("audio") || 0, nodesRes.sumOnlineTtsBusy);
  const fbSrtActive = nodesRes.leasesByStage.get("srt") || 0;
  const fbCoverActive = nodesRes.leasesByStage.get("cover") || 0;
  const fbVideoActive = Math.max(nodesRes.leasesByStage.get("video") || 0, Math.max(0, nodesRes.sumOnlineRenderBusy - fbSrtActive - fbCoverActive));
  const fbPubActive = Math.max(nodesRes.leasesByStage.get("publish") || 0, nodesRes.sumPubActiveTasks);

  const audioM = resolveStageMetrics("audio", fbAudioActive, totalBuildAudio, Number(tp.by_action?.build_audio?.committed || 0), nodesRes.totalTtsCap, avgSecFor(["build_audio"]), avgRtfFor(["build_audio"]));
  const srtM = resolveStageMetrics("srt", fbSrtActive, totalBuildSrt, Number(tp.by_action?.build_srt?.committed || 0), nodesRes.totalRenderCap, avgSecFor(["build_srt"]), null);
  const videoM = resolveStageMetrics("video", fbVideoActive, totalBuildVideo, Number(tp.by_action?.build_video?.committed || 0), nodesRes.totalRenderCap, avgSecFor(["build_video"]), avgRtfFor(["build_video"]));
  const coverM = resolveStageMetrics("cover", fbCoverActive, totalBuildCover, Number(tp.by_action?.build_cover?.committed || 0), nodesRes.totalRenderCap, avgSecFor(["build_cover"]), null);
  const pubM = resolveStageMetrics("publish", fbPubActive, livePending, Number(tp.published_acks || 0), nodesRes.totalPubCap, avgSecFor(["swap_video", "swap_cover", "swap_copy", "swap_carousel", "publish_new"]), null);

  const winMin = tp.window_min || 60;
  const computeInFlight = audioM.active + srtM.active + videoM.active + coverM.active;
  const totalSyncing = totalSwap;
  const totalPremiere = totalPublishNew;
  const totalBlocked = vmCons?.blocked_total !== undefined ? Number(vmCons.blocked_total) : quarantinedTotal + blockedCompliance;
  const totalLivePublished = vmCons?.live_published !== undefined ? Number(vmCons.live_published) : alignedCount + totalSyncing;
  const liveAlignPct = totalLivePublished > 0 ? ((alignedCount / totalLivePublished) * 100).toFixed(1) : "100.0";
  const alignPct = totalActive > 0 ? ((alignedCount / totalActive) * 100).toFixed(1) : "100.0";
  const nextWindowIso = computeNextDailyWindowIso(collectedAtIso);

  const quarantineAutoHealing =
    typeof vmCons?.quarantine_auto_healing === "boolean"
      ? vmCons.quarantine_auto_healing
      : quarantinedTotal > 0 &&
        Boolean(
          snap.quarantine_repair?.enabled &&
            (snap.quarantine_repair?.in_flight ||
              Number(snap.quarantine_repair?.queued_count || 0) > 0 ||
              Number(snap.quarantine_repair?.cooldown_retry_count || 0) > 0),
        );

  const sampleNamesForStage = (stageId: string): string[] =>
    runningEpisodes.filter((e) => e.stageId === stageId).map((e) => e.episodeTitle).slice(0, 2);

  const pubBreakdown = [
    totalSwapVideo > 0 ? { key: "swap_video", label: "换视频", labelEn: "Video swap", count: totalSwapVideo } : null,
    totalSwapCover > 0 ? { key: "swap_cover", label: "换封面", labelEn: "Cover swap", count: totalSwapCover } : null,
    totalSwapCopy > 0 ? { key: "swap_copy", label: "换文案", labelEn: "Copy sync", count: totalSwapCopy } : null,
    totalSwapCarousel > 0 ? { key: "swap_carousel", label: "换图文", labelEn: "Carousel swap", count: totalSwapCarousel } : null,
    totalPublishNew > 0 ? { key: "publish_new", label: "待首发", labelEn: "Premiere", count: totalPublishNew } : null,
    totalRepublish > 0 ? { key: "republish_deleted", label: "重发", labelEn: "Republish", count: totalRepublish } : null,
  ].filter((x): x is { key: string; label: string; labelEn: string; count: number } => Boolean(x));

  const vaultSubZh = accts.map((a) => {
    const lbl = resolveV3AccountLabels(a.account_id, snap);
    const aq = Math.max(0, Number(a.quarantined_count || 0));
    const ready = Math.max(0, a.total_active - a.vault_pending_count - aq);
    return aq > 0 ? `${lbl.displayName}：${ready} / ${a.total_active}（隔离 ${aq}）` : `${lbl.displayName}：${ready} / ${a.total_active}${a.vault_pending_count === 0 ? " ✓" : ""}`;
  });
  const vaultSubEn = accts.map((a) => {
    const lbl = resolveV3AccountLabels(a.account_id, snap);
    const aq = Math.max(0, Number(a.quarantined_count || 0));
    const ready = Math.max(0, a.total_active - a.vault_pending_count - aq);
    return aq > 0 ? `${lbl.displayNameEn}: ${ready} / ${a.total_active} (${aq} quarantined)` : `${lbl.displayNameEn}: ${ready} / ${a.total_active}${a.vault_pending_count === 0 ? " ✓" : ""}`;
  });
  const alignSubZh = accts.map((a) => {
    const lbl = resolveV3AccountLabels(a.account_id, snap);
    if (a.aligned_count >= a.total_active) return `${lbl.displayName}：${a.aligned_count} / ${a.total_active} ✓`;
    const ab = a.action_breakdown || {};
    const acctSwap = Number(ab.swap_video || 0) + Number(ab.swap_cover || 0) + Number(ab.swap_copy || 0) + Number(ab.swap_carousel || 0) + Number(ab.republish_deleted || 0);
    const acctPrem = Number(ab.publish_new || 0);
    const acctBuild = Number(a.vault_pending_count || 0);
    const acctBlock = Number(a.quarantined_count || 0) + Number(a.blocked_compliance_count || 0);
    const isWarmup = (typeof a.warmup_daily_cap === "number" && a.warmup_daily_cap > 0) || Number(snap.warmup_status?.[a.account_id]?.daily_cap || 0) > 0;
    const reasons = [
      acctSwap > 0 ? `换 ${acctSwap}` : "",
      acctPrem > 0 ? (isWarmup ? `养号排期 ${acctPrem}` : `排期首发 ${acctPrem}`) : "",
      acctBuild > 0 ? `待产 ${acctBuild}` : "",
      acctBlock > 0 ? `异常 ${acctBlock}` : "",
    ].filter(Boolean);
    return `${lbl.displayName}：${a.aligned_count}/${a.total_active}${reasons.length > 0 ? ` · ${reasons.join(" / ")}` : ""}`;
  });
  const alignSubEn = accts.map((a) => {
    const lbl = resolveV3AccountLabels(a.account_id, snap);
    if (a.aligned_count >= a.total_active) return `${lbl.displayNameEn}: ${a.aligned_count} / ${a.total_active} ✓`;
    const ab = a.action_breakdown || {};
    const acctSwap = Number(ab.swap_video || 0) + Number(ab.swap_cover || 0) + Number(ab.swap_copy || 0) + Number(ab.swap_carousel || 0) + Number(ab.republish_deleted || 0);
    const acctPrem = Number(ab.publish_new || 0);
    const acctBuild = Number(a.vault_pending_count || 0);
    const acctBlock = Number(a.quarantined_count || 0) + Number(a.blocked_compliance_count || 0);
    const isWarmup = (typeof a.warmup_daily_cap === "number" && a.warmup_daily_cap > 0) || Number(snap.warmup_status?.[a.account_id]?.daily_cap || 0) > 0;
    const reasons = [
      acctSwap > 0 ? `${acctSwap} swap` : "",
      acctPrem > 0 ? (isWarmup ? `${acctPrem} warmup` : `${acctPrem} queued`) : "",
      acctBuild > 0 ? `${acctBuild} build` : "",
      acctBlock > 0 ? `${acctBlock} blocked` : "",
    ].filter(Boolean);
    return `${lbl.displayNameEn}: ${a.aligned_count}/${a.total_active}${reasons.length > 0 ? ` · ${reasons.join(" / ")}` : ""}`;
  });
  const swapSubZh = accts
    .filter((a) => Number(a.action_breakdown?.swap_video || 0) + Number(a.action_breakdown?.swap_cover || 0) + Number(a.action_breakdown?.swap_copy || 0) + Number(a.action_breakdown?.swap_carousel || 0) + Number(a.action_breakdown?.republish_deleted || 0) > 0)
    .map((a) => {
      const lbl = resolveV3AccountLabels(a.account_id, snap);
      const ab = a.action_breakdown || {};
      return `${lbl.displayName}：${[Number(ab.swap_video || 0) > 0 ? `视频 ${ab.swap_video}` : "", Number(ab.swap_cover || 0) > 0 ? `封面 ${ab.swap_cover}` : "", Number(ab.swap_copy || 0) > 0 ? `文案 ${ab.swap_copy}` : "", Number(ab.swap_carousel || 0) > 0 ? `图文 ${ab.swap_carousel}` : "", Number(ab.republish_deleted || 0) > 0 ? `重发 ${ab.republish_deleted}` : ""].filter(Boolean).join(" · ")}`;
    });
  const swapSubEn = accts
    .filter((a) => Number(a.action_breakdown?.swap_video || 0) + Number(a.action_breakdown?.swap_cover || 0) + Number(a.action_breakdown?.swap_copy || 0) + Number(a.action_breakdown?.swap_carousel || 0) + Number(a.action_breakdown?.republish_deleted || 0) > 0)
    .map((a) => {
      const lbl = resolveV3AccountLabels(a.account_id, snap);
      const ab = a.action_breakdown || {};
      return `${lbl.displayNameEn}: ${[Number(ab.swap_video || 0) > 0 ? `video ${ab.swap_video}` : "", Number(ab.swap_cover || 0) > 0 ? `cover ${ab.swap_cover}` : "", Number(ab.swap_copy || 0) > 0 ? `copy ${ab.swap_copy}` : "", Number(ab.swap_carousel || 0) > 0 ? `carousel ${ab.swap_carousel}` : "", Number(ab.republish_deleted || 0) > 0 ? `republish ${ab.republish_deleted}` : ""].filter(Boolean).join(" · ")}`;
    });
  const formatWarmupUnlockSuffix = (
    warmup: NonNullable<AutoCastV3DashboardSnapshot["warmup_status"]>[string] | undefined,
    lang: "zh" | "en",
  ): string => {
    if (!warmup) return "";
    const state = warmup.unlock_state;
    const effDate = String(warmup.effective_unlock_date || warmup.target_unlock_date || "").slice(5, 10);
    const coolThru = String(warmup.cooldown_publish_until || "").slice(5, 10);
    const cap = typeof warmup.daily_cap === "number" ? warmup.daily_cap : null;
    const cstToday = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
    const rawTarget = String(warmup.target_unlock_date || "").slice(0, 10);
    if (state === "cooldown_frozen") {
      if (lang === "en") return effDate ? ` (opens ${effDate})` : coolThru ? ` (cooldown thru ${coolThru})` : " (cooldown)";
      return effDate ? `（${effDate} 解禁）` : "（冷静期中）";
    }
    if (state === "warmup_locked" || (!state && rawTarget && rawTarget > cstToday)) {
      if (lang === "en") return effDate ? ` (opens ${effDate})` : " (warming up)";
      return effDate ? `（${effDate} 解锁）` : "（养号静默期）";
    }
    if (state === "unlocked" || (!state && rawTarget && rawTarget <= cstToday)) {
      if (cap !== null && cap > 0) {
        return lang === "en" ? ` (${cap}/d live)` : `（日限 ${cap} 篇）`;
      }
      return lang === "en" ? " (unlocked)" : "（已解锁）";
    }
    return "";
  };
  const formatPremAccountSuffix = (
    warmup: NonNullable<AutoCastV3DashboardSnapshot["warmup_status"]>[string] | undefined,
    acctPb: NonNullable<AutoCastV3DashboardSnapshot["premiere_buckets"]> | undefined,
    lang: "zh" | "en",
  ): string => {
    const parts: string[] = [];
    const base = formatWarmupUnlockSuffix(warmup, lang).replace(/^[（(]|[）)]$/g, "").trim();
    if (base) parts.push(base);
    const awaiting = Math.max(0, Number(acctPb?.awaiting_owner || 0));
    if (awaiting > 0) {
      parts.push(lang === "en" ? `${awaiting} unapproved` : `含 ${awaiting} 未放行`);
    }
    if (parts.length === 0) return "";
    return lang === "en" ? ` (${parts.join(" · ")})` : `（${parts.join(" · ")}）`;
  };
  const premSubZh = accts
    .filter((a) => Number(a.action_breakdown?.publish_new || 0) > 0)
    .map((a) => {
      const lbl = resolveV3AccountLabels(a.account_id, snap);
      const warmup = snap.warmup_status?.[a.account_id];
      return `${lbl.displayName}：${a.action_breakdown?.publish_new || 0} 集${formatPremAccountSuffix(warmup, a.premiere_buckets, "zh")}`;
    });
  const premSubEn = accts
    .filter((a) => Number(a.action_breakdown?.publish_new || 0) > 0)
    .map((a) => {
      const lbl = resolveV3AccountLabels(a.account_id, snap);
      const warmup = snap.warmup_status?.[a.account_id];
      return `${lbl.displayNameEn}: ${a.action_breakdown?.publish_new || 0}${formatPremAccountSuffix(warmup, a.premiere_buckets, "en")}`;
    });

  const totalSeriesCount = accts.reduce((acc, a) => acc + Number(a.series_count || 0), 0) || (snap.overview?.series?.length ?? 0);
  const totalPlannedEps = accts.reduce((acc, a) => acc + Number(a.total_planned || 0), 0);
  const pp = snap.preprod;
  const ppResearch = pp?.research;
  const ppScript = pp?.script;
  const ppAssets = pp?.assets;

  const researchActive = Number(ppResearch?.active_count || 0);
  const researchQueued = Number(ppResearch?.queued_count ?? totalPlannedEps);
  const researchBlocked = Number(ppResearch?.blocked_count || 0);
  const researchSeriesCovered = Number(ppResearch?.series_covered ?? totalSeriesCount);
  const scriptActive = Number(ppScript?.active_count || 0);
  const scriptQueued = Number(ppScript?.queued_count ?? blockedCompliance);
  const scriptBlocked = Number(ppScript?.blocked_count ?? blockedCompliance);
  const scriptEpsReady = Number(ppScript?.episodes_ready ?? Math.max(0, totalActive - blockedCompliance));
  const assetsActive = Number(ppAssets?.active_count || 0);
  const assetsQueued = Number(ppAssets?.queued_count || 0);
  const assetsBlocked = Number(ppAssets?.blocked_count || 0);
  const assetsCuratedTotal = Number(ppAssets?.curated_assets_total || 0);

  const lp = tp.live_publish;
  const pubLiveSyncing = Boolean(lp?.is_actively_syncing) || pubM.active > 0;
  const isColdStartSingleSample = lp?.rate_per_hour === 1 && (lp?.median_sec_per_item === null || lp?.median_sec_per_item === undefined) && Number(lp?.real_acks_60m ?? 0) <= 1;
  const pubRatePerHr = !isColdStartSingleSample && typeof lp?.rate_per_hour === "number" && lp.rate_per_hour > 0 ? lp.rate_per_hour : null;
  const pubMedianSec = typeof lp?.median_sec_per_item === "number" && lp.median_sec_per_item > 0 ? Math.round(lp.median_sec_per_item) : pubM.avgSec;
  const pubProgressPct = totalActive > 0 ? Math.min(100, Math.round((alignedCount / totalActive) * 1000) / 10) : 0;
  const pubEtaHours = !isColdStartSingleSample && typeof lp?.eta_hours === "number" && lp.eta_hours > 0 ? lp.eta_hours : null;
  const pubLastTitle = lp?.last_ack_title ? String(lp.last_ack_title).trim() : "";
  const pubReal15m = typeof lp?.real_acks_15m === "number" ? lp.real_acks_15m : null;
  const pubReal60m = typeof lp?.real_acks_60m === "number" ? lp.real_acks_60m : null;
  const pubDetailPartsZh = [pubMedianSec ? `均约 ${pubMedianSec}s/篇` : null, pubEtaHours !== null ? `预计 ${pubEtaHours}h` : null, pubLastTitle ? `刚完成：${pubLastTitle}` : null].filter(Boolean);
  const pubDetailPartsEn = [pubMedianSec ? `~${pubMedianSec}s/item` : null, pubEtaHours !== null ? `~${pubEtaHours}h left` : null, pubLastTitle ? `Last: ${pubLastTitle}` : null].filter(Boolean);
  const pubBacklogSummaryZh = `待同步 ${livePending} 集 · 换视频 ${totalSwapVideo} · 换封面 ${totalSwapCover}${totalSwapCopy > 0 ? ` · 换文案 ${totalSwapCopy}` : ""}${totalSwapCarousel > 0 ? ` · 换图文 ${totalSwapCarousel}` : ""} · 首发 ${totalPublishNew}`;
  const pubBacklogSummaryEn = `${livePending} queued · Video ${totalSwapVideo} · Cover ${totalSwapCover}${totalSwapCopy > 0 ? ` · Copy ${totalSwapCopy}` : ""}${totalSwapCarousel > 0 ? ` · Carousel ${totalSwapCarousel}` : ""} · Premiere ${totalPublishNew}`;

  const workloads: AutoCastLiveFloorWorkloads = {
    remake: {
      total: totalActive,
      completed: sealedReady,
      inFlight: computeInFlight,
      remaining: vaultPending,
      ...(quarantinedTotal > 0 ? { quarantined: quarantinedTotal, quarantineAutoHealing } : {}),
      etaLabel:
        vaultPending === 0
          ? quarantinedTotal > 0
            ? quarantineAutoHealing ? `常规队列已清空 · 隔离自愈中 ${quarantinedTotal} 集` : `常规队列已清空 · 隔离待修 ${quarantinedTotal} 集`
            : "片库母版全部就绪 ✓"
          : tp.stages_per_hour !== undefined || tp.sealed_ep_per_hour !== undefined
            ? typeof tp.stages_per_hour === "number" && tp.stages_per_hour > 0
              ? typeof tp.sealed_ep_per_hour === "number" && tp.sealed_ep_per_hour > 0
                ? `成片 ${tp.sealed_ep_per_hour} 集/时 · 工序 ${tp.stages_per_hour} 次/时`
                : `成片封装中 · 工序 ${tp.stages_per_hour} 次/时`
              : computeInFlight > 0 ? "首集测速采样中 · 工序运行中" : "成片 0 集/时 · 工序 0 次/时"
            : `速率 ${tp.ep_per_hour} 集/小时`,
      etaLabelEn:
        vaultPending === 0
          ? quarantinedTotal > 0
            ? quarantineAutoHealing ? `Build queue clear · Auto-healing ${quarantinedTotal} quarantined` : `Build queue clear · ${quarantinedTotal} quarantined`
            : "All vault masters ready ✓"
          : tp.stages_per_hour !== undefined || tp.sealed_ep_per_hour !== undefined
            ? typeof tp.stages_per_hour === "number" && tp.stages_per_hour > 0
              ? typeof tp.sealed_ep_per_hour === "number" && tp.sealed_ep_per_hour > 0
                ? `${tp.sealed_ep_per_hour} ep/h · ${tp.stages_per_hour} stages/h`
                : `Sealing 1st ep · ${tp.stages_per_hour} stages/h`
              : computeInFlight > 0 ? "Sampling active batch…" : "0 ep/h · 0 stages/h"
            : `${tp.ep_per_hour} ep/h`,
      reason: `待配音 ${totalBuildAudio} · 待字幕 ${totalBuildSrt} · 待渲染 ${totalBuildVideo} · 待封面 ${totalBuildCover}${quarantinedTotal > 0 ? ` · 隔离 ${quarantinedTotal}` : ""}`,
      reasonEn: `Voice ${totalBuildAudio} · Subtitles ${totalBuildSrt} · Render ${totalBuildVideo} · Cover ${totalBuildCover}${quarantinedTotal > 0 ? ` · Quarantined ${quarantinedTotal}` : ""}`,
      subItems: vaultSubZh,
      subItemsEn: vaultSubEn,
    },
    newProd: {
      total: totalActive,
      completed: alignedCount,
      inFlight: computeInFlight + pubM.active,
      remaining: Math.max(0, totalActive - alignedCount),
      etaLabel:
        alignedCount >= totalActive
          ? "全矩阵 100% 已对齐 ✓"
          : [vaultPending === 0 && totalBlocked === 0 ? "全库就绪" : null, totalSyncing > 0 ? `换新 ${totalSyncing}` : null, totalPremiere > 0 ? `排期首发 ${totalPremiere}` : null, vaultPending > 0 ? `待产 ${vaultPending}` : null, totalBlocked > 0 ? `异常 ${totalBlocked}` : null].filter(Boolean).join(" · ") || `对齐率 ${alignPct}% · ${tp.ep_per_hour} 集/小时`,
      etaLabelEn:
        alignedCount >= totalActive
          ? "100% matrix aligned ✓"
          : [vaultPending === 0 && totalBlocked === 0 ? "Vault ready" : null, totalSyncing > 0 ? `${totalSyncing} swap` : null, totalPremiere > 0 ? `${totalPremiere} scheduled` : null, vaultPending > 0 ? `${vaultPending} build` : null, totalBlocked > 0 ? `${totalBlocked} blocked` : null].filter(Boolean).join(" · ") || `${alignPct}% aligned · ${tp.ep_per_hour} ep/h`,
      note: `共 ${totalActive} 集：已线上对齐 ${alignedCount} 集（已发对齐率 ${liveAlignPct}% · 含未首发总占比 ${alignPct}%），原位换新/重发 ${totalSyncing} 集，片库就绪排期首发 ${totalPremiere} 集，待生产 ${vaultPending} 集，异常隔离 ${totalBlocked} 集`,
      noteEn: `${totalActive} total: ${alignedCount} aligned (${liveAlignPct}% of live, ${alignPct}% overall), ${totalSyncing} swapping/republish, ${totalPremiere} vault-ready queued for premiere, ${vaultPending} building, ${totalBlocked} blocked`,
      subItems: alignSubZh,
      subItemsEn: alignSubEn,
      breakdown: { aligned: alignedCount, syncing: totalSyncing, premiereQueued: totalPremiere, vaultPending, blocked: totalBlocked, livePublished: totalLivePublished },
    },
    inPlaceUpdate: {
      total: totalSwap + alignedCount,
      completed: alignedCount,
      readyOnVault: totalSwap,
      inFlight: pubM.active,
      remaining: totalSwap,
      etaLabel: `近 ${winMin}m 回执 ${pubM.done} 笔`,
      etaLabelEn: `${pubM.done} acks in ${winMin}m`,
      note: `待换视频 ${totalSwapVideo} · 待换封面 ${totalSwapCover}${totalSwapCopy > 0 ? ` · 待换文案 ${totalSwapCopy}` : ""}${totalSwapCarousel > 0 ? ` · 待换图文 ${totalSwapCarousel}` : ""}${totalRepublish > 0 ? ` · 待重发 ${totalRepublish}` : ""}`,
      noteEn: `Video ${totalSwapVideo} · Cover ${totalSwapCover}${totalSwapCopy > 0 ? ` · Copy ${totalSwapCopy}` : ""}${totalSwapCarousel > 0 ? ` · Carousel ${totalSwapCarousel}` : ""}${totalRepublish > 0 ? ` · Republish ${totalRepublish}` : ""}`,
      subItems: swapSubZh,
      subItemsEn: swapSubEn,
    },
    newPublish: {
      totalQueued: totalPublishNew,
      dailyQuotaPerAccount: 50,
      activeAccounts: accts.length,
      nextWindowIso,
      nextWindowLabel: `待首发队列 ${totalPublishNew} 集 · 每日 00:06 自动开闸`,
      nextWindowLabelEn: `${totalPublishNew} queued · 00:06 CST daily rollout`,
      subItems: premSubZh,
      subItemsEn: premSubEn,
    },
  };

  const audioSamples = sampleNamesForStage("audio");
  const srtSamples = sampleNamesForStage("srt");
  const videoSamples = sampleNamesForStage("video");
  const coverSamples = sampleNamesForStage("cover");
  const pubSamples = sampleNamesForStage("publish");

  const stages: AutoCastLiveFloorStage[] = [
    {
      id: "research", index: 1, phase: "preprod", name: "选题调研与证据", nameEn: "Research & Evidence",
      activeCount: researchActive, queuedCount: researchQueued, completedToday: researchSeriesCovered,
      completedWindowLabel: `已建档 ${researchSeriesCovered} 季`, completedWindowLabelEn: `${researchSeriesCovered} series ready`,
      capacitySlots: Math.max(1, researchActive + researchQueued),
      bottleneck: researchBlocked > 0, bottleneckKind: researchBlocked > 0 ? "error" : null,
      bottleneckLabel: researchBlocked > 0 ? "有阻塞" : null, bottleneckLabelEn: researchBlocked > 0 ? "BLOCKED" : null,
      detail: ppResearch?.summary || `已立项并建档 ${researchSeriesCovered} 季`, detailEn: ppResearch?.summary_en || `${researchSeriesCovered} series documented`,
    },
    {
      id: "script", index: 2, phase: "preprod", name: "脚本与分镜编写", nameEn: "Script & Storyboard",
      activeCount: scriptActive, queuedCount: scriptQueued, completedToday: scriptEpsReady,
      completedWindowLabel: `合规就绪 ${scriptEpsReady} 集`, completedWindowLabelEn: `${scriptEpsReady} eps ready`,
      capacitySlots: Math.max(1, scriptActive + scriptQueued),
      bottleneck: scriptBlocked > 0, bottleneckKind: scriptBlocked > 0 ? "error" : null,
      bottleneckLabel: scriptBlocked > 0 ? "待修合规" : null, bottleneckLabelEn: scriptBlocked > 0 ? "COMPLIANCE" : null,
      detail: ppScript?.summary || (blockedCompliance === 0 ? `在制脚本与分镜 ${totalActive}/${totalActive} 已就绪 · 合规全过` : `脚本与分镜就绪 ${scriptEpsReady}/${totalActive} · 合规待修 ${blockedCompliance} 集`),
      detailEn: ppScript?.summary_en || (blockedCompliance === 0 ? `${totalActive}/${totalActive} scripts & storyboards ready · Compliance OK` : `${scriptEpsReady}/${totalActive} ready · ${blockedCompliance} compliance blocked`),
    },
    {
      id: "assets", index: 3, phase: "preprod", name: "视觉与剪纸素材", nameEn: "Visual & Cutout Assets",
      activeCount: assetsActive, queuedCount: assetsQueued, completedToday: assetsCuratedTotal,
      completedWindowLabel: assetsCuratedTotal > 0 ? `素材库 ${assetsCuratedTotal} 件` : "素材已就绪",
      completedWindowLabelEn: assetsCuratedTotal > 0 ? `${assetsCuratedTotal} assets` : "Assets ready",
      capacitySlots: Math.max(1, assetsActive + assetsQueued),
      bottleneck: assetsBlocked > 0, bottleneckKind: assetsBlocked > 0 ? "error" : null,
      bottleneckLabel: assetsBlocked > 0 ? "缺素材" : null, bottleneckLabelEn: assetsBlocked > 0 ? "MISSING" : null,
      detail: ppAssets?.summary || (assetsCuratedTotal > 0 ? `剪纸素材 ${assetsCuratedTotal} 件` : "角色与场景剪纸素材已就绪"),
      detailEn: ppAssets?.summary_en || (assetsCuratedTotal > 0 ? `${assetsCuratedTotal} cutouts ready` : "Character & scene cutout assets ready"),
    },
    {
      id: "audio", index: 4, phase: "production", name: "AI 配音合成", nameEn: "AI Voiceover",
      activeCount: audioM.active, queuedCount: audioM.queued, avgDurationSec: audioM.avgSec, completedToday: audioM.done,
      completedWindowLabel: `近 ${winMin}m 完成 ${audioM.done} 集`, completedWindowLabelEn: `${audioM.done} in ${winMin}m`,
      capacitySlots: audioM.cap, ...audioM.diag,
      detail: audioM.avgSec ? (audioM.rtf !== null ? `均耗 ${audioM.avgSec}s/集 · ${audioM.rtf.toFixed(2)}×实时` : `均耗 ${audioM.avgSec}s/集`) : audioM.active > 0 && audioM.queued === 0 ? `工位 ${audioM.active}/${audioM.cap} 占用 · 返修合成中` : `待合成 ${audioM.queued} 集`,
      detailEn: audioM.avgSec ? (audioM.rtf !== null ? `Avg ${audioM.avgSec}s/item · ${audioM.rtf.toFixed(2)}x RT` : `Avg ${audioM.avgSec}s/item`) : audioM.active > 0 && audioM.queued === 0 ? `Slots ${audioM.active}/${audioM.cap} busy · Synthesizing` : `${audioM.queued} queued`,
      ...(audioSamples.length > 0 ? { sampleEpisodes: audioSamples, sampleEpisodesEn: audioSamples } : {}),
    },
    {
      id: "srt", index: 5, phase: "production", name: "字幕时间轴对齐", nameEn: "Subtitle Alignment",
      activeCount: srtM.active, queuedCount: srtM.queued, avgDurationSec: srtM.avgSec, completedToday: srtM.done,
      completedWindowLabel: `近 ${winMin}m 完成 ${srtM.done} 集`, completedWindowLabelEn: `${srtM.done} in ${winMin}m`,
      capacitySlots: srtM.cap, ...srtM.diag,
      detail: srtM.avgSec ? `均耗 ${srtM.avgSec}s/集` : srtM.active > 0 && srtM.queued === 0 ? `工位 ${srtM.active}/${srtM.cap} 占用 · 返修对齐中` : `待对齐 ${srtM.queued} 集`,
      detailEn: srtM.avgSec ? `Avg ${srtM.avgSec}s/item` : srtM.active > 0 && srtM.queued === 0 ? `Slots ${srtM.active}/${srtM.cap} busy · Aligning` : `${srtM.queued} queued`,
      ...(srtSamples.length > 0 ? { sampleEpisodes: srtSamples, sampleEpisodesEn: srtSamples } : {}),
    },
    {
      id: "video", index: 6, phase: "production", name: "画面渲染封装", nameEn: "Video Rendering",
      activeCount: videoM.active, queuedCount: videoM.queued, avgDurationSec: videoM.avgSec, completedToday: videoM.done,
      completedWindowLabel: `近 ${winMin}m 完成 ${videoM.done} 集`, completedWindowLabelEn: `${videoM.done} in ${winMin}m`,
      capacitySlots: videoM.cap, ...videoM.diag,
      detail: videoM.avgSec ? (videoM.rtf !== null ? `均耗 ${videoM.avgSec}s/集 · ${videoM.rtf.toFixed(2)}×实时` : `均耗 ${videoM.avgSec}s/集`) : videoM.active > 0 && videoM.queued === 0 ? `工位 ${videoM.active}/${videoM.cap} 占用 · 返修重渲中` : `待渲染 ${videoM.queued} 集`,
      detailEn: videoM.avgSec ? (videoM.rtf !== null ? `Avg ${videoM.avgSec}s/item · ${videoM.rtf.toFixed(2)}x RT` : `Avg ${videoM.avgSec}s/item`) : videoM.active > 0 && videoM.queued === 0 ? `Slots ${videoM.active}/${videoM.cap} busy · Re-rendering` : `${videoM.queued} queued`,
      ...(videoSamples.length > 0 ? { sampleEpisodes: videoSamples, sampleEpisodesEn: videoSamples } : {}),
    },
    {
      id: "cover", index: 7, phase: "production", name: "封面质检与入库", nameEn: "Cover, QA & Vault",
      activeCount: coverM.active, queuedCount: coverM.queued, avgDurationSec: coverM.avgSec, completedToday: coverM.done,
      completedWindowLabel: `近 ${winMin}m 完成 ${coverM.done} 集`, completedWindowLabelEn: `${coverM.done} in ${winMin}m`,
      capacitySlots: coverM.cap, ...coverM.diag,
      detail: coverM.avgSec ? `均耗 ${coverM.avgSec}s/集` : coverM.active > 0 && coverM.queued === 0 ? `工位 ${coverM.active}/${coverM.cap} 占用 · 质检封装中` : `待封面质检 ${coverM.queued} 集`,
      detailEn: coverM.avgSec ? `Avg ${coverM.avgSec}s/item` : coverM.active > 0 && coverM.queued === 0 ? `Slots ${coverM.active}/${coverM.cap} busy · Checking` : `${coverM.queued} queued`,
      ...(coverSamples.length > 0 ? { sampleEpisodes: coverSamples, sampleEpisodesEn: coverSamples } : {}),
    },
    {
      id: "publish", index: 8, phase: "production", name: "平台发布与同步", nameEn: "Platform Live Sync",
      activeCount: pubM.active, queuedCount: pubM.queued, queuedBreakdown: pubBreakdown, avgDurationSec: pubMedianSec,
      liveSyncing: pubLiveSyncing, ratePerHour: pubRatePerHr,
      etaLabel: pubEtaHours !== null ? `预计 ${pubEtaHours}h` : null, etaLabelEn: pubEtaHours !== null ? `~${pubEtaHours}h left` : null,
      progressPct: pubProgressPct,
      lastActivityLabel: pubLastTitle ? `刚完成：${pubLastTitle}` : null, lastActivityLabelEn: pubLastTitle ? `Last: ${pubLastTitle}` : null,
      syncProgressLabel: `已同步 ${alignedCount}/${totalActive} · 待同步 ${livePending}`,
      syncProgressLabelEn: `${alignedCount}/${totalActive} synced · ${livePending} pending`,
      completedToday: pubReal60m ?? pubM.done,
      completedWindowLabel: pubReal15m !== null && pubReal60m !== null ? `近15m ${pubReal15m}篇 · 近60m ${pubReal60m}篇` : `近 ${winMin}m 回执 ${pubM.done} 笔`,
      completedWindowLabelEn: pubReal15m !== null && pubReal60m !== null ? `${pubReal15m} in 15m · ${pubReal60m} in 60m` : `${pubM.done} acks in ${winMin}m`,
      capacitySlots: pubM.cap, ...pubM.diag,
      detail: pubDetailPartsZh.length > 0 ? `${pubDetailPartsZh.join(" · ")} | ${pubBacklogSummaryZh}` : pubBacklogSummaryZh,
      detailEn: pubDetailPartsEn.length > 0 ? `${pubDetailPartsEn.join(" · ")} | ${pubBacklogSummaryEn}` : pubBacklogSummaryEn,
      ...(pubSamples.length > 0 ? { sampleEpisodes: pubSamples, sampleEpisodesEn: pubSamples } : {}),
    },
  ];

  const activeWorkCount =
    vmFleet?.active_work_count !== undefined
      ? Number(vmFleet.active_work_count)
      : Math.max(runningEpisodes.length, computeInFlight + pubM.active, Number(qd.active_leases || 0));

  return { workloads, stages, activeWorkCount };
}
