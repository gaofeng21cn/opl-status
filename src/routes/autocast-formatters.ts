/**
 * Pure presentation formatters, node ranking, SemVer fence evaluation,
 * and topic-domain grouping extracted from `autocast.ts` so the route
 * stays focused on StateHub ViewModel pass-through and persistence.
 */
import type {
  AutoCastEpisodeStage,
  AutoCastLiveFloorAlert,
  AutoCastLiveFloorCategory,
  AutoCastLiveFloorNode,
  AutoCastLiveFloorNodeAccountRuntime,
  AutoCastMediaKind,
  AutoCastReconciledSeries,
  AutoCastTopicDomainSummary,
  AutoCastV3DashboardSnapshot,
} from "../types.ts";

export const AUTOCAST_FENCE_LAG_DEADMAN_MINUTES = 15;

export const V3_ACTION_LABELS: Record<string, { zh: string; en: string; stageId: string; stageIndex: number; cat: AutoCastLiveFloorCategory }> = {
  build_audio: { zh: "AI 配音合成", en: "AI Voiceover", stageId: "audio", stageIndex: 4, cat: "remake" },
  build_srt: { zh: "字幕时间轴对齐", en: "Subtitle Alignment", stageId: "srt", stageIndex: 5, cat: "remake" },
  build_video: { zh: "画面渲染封装", en: "Video Rendering", stageId: "video", stageIndex: 6, cat: "remake" },
  build_cover: { zh: "封面封装与质检", en: "Cover & QA Seal", stageId: "cover", stageIndex: 7, cat: "remake" },
  publish_new: { zh: "新片首发", en: "New Premiere", stageId: "publish", stageIndex: 8, cat: "new_publish" },
  swap_cover: { zh: "原位换封面", en: "Cover Swap", stageId: "publish", stageIndex: 8, cat: "in_place_update" },
  swap_copy: { zh: "原位换文案", en: "Copy Sync", stageId: "publish", stageIndex: 8, cat: "in_place_update" },
  swap_carousel: { zh: "原位换图文", en: "Carousel Swap", stageId: "publish", stageIndex: 8, cat: "in_place_update" },
  swap_video: { zh: "原位换视频", en: "Video Swap", stageId: "publish", stageIndex: 8, cat: "in_place_update" },
  republish_deleted: { zh: "重发修复", en: "Republish Repair", stageId: "publish", stageIndex: 8, cat: "in_place_update" },
};

const V3_STAGE_WORD_REPLACEMENTS: Array<[RegExp, string, string]> = [
  [/\bbuild_audio\b/gi, "AI 配音合成", "AI Voiceover"],
  [/\bbuild_srt\b/gi, "字幕时间轴对齐", "Subtitle Alignment"],
  [/\bbuild_video\b/gi, "画面渲染封装", "Video Rendering"],
  [/\bbuild_cover\b/gi, "封面封装与质检", "Cover & QA Seal"],
  [/\bpublish_new\b/gi, "新片首发", "New Premiere"],
  [/\bswap_video\b/gi, "原位换视频", "In-Place Video Swap"],
  [/\bswap_cover\b/gi, "原位换封面", "In-Place Cover Swap"],
  [/\bswap_copy\b/gi, "原位换文案", "In-Place Copy Sync"],
  [/\bswap_carousel\b/gi, "原位换图文", "In-Place Carousel Swap"],
  [/\brepublish_deleted\b/gi, "重发修复", "Republish Repair"],
];

export function mapV3ActionToStageMeta(
  actionKind: string,
  opts?: { liveState?: string | null; noteId?: string | null },
): { stageId: string; stageIndex: number; label: string; labelEn: string; cat: AutoCastLiveFloorCategory } {
  const hit = V3_ACTION_LABELS[actionKind];
  const isUnpublishedBuild =
    actionKind.startsWith("build_") &&
    (opts?.liveState === "unpublished" || (!opts?.liveState && opts?.noteId === null));
  if (hit) {
    return {
      stageId: hit.stageId,
      stageIndex: hit.stageIndex,
      label: hit.zh,
      labelEn: hit.en,
      cat: isUnpublishedBuild ? "new_prod" : hit.cat,
    };
  }
  return {
    stageId: "video",
    stageIndex: 6,
    label: actionKind || "处理中",
    labelEn: actionKind || "Processing",
    cat: isUnpublishedBuild ? "new_prod" : "remake",
  };
}

export function resolveV3AccountLabels(
  accountId: string,
  snap: AutoCastV3DashboardSnapshot,
): { id: string; displayName: string; displayNameEn: string } {
  const meta = snap.overview?.accounts_meta?.[accountId];
  const acct = snap.accounts?.[accountId];
  const zh = (meta?.display_name || acct?.display_name || accountId).trim();
  const en = (meta?.display_name_en || acct?.display_name_en || meta?.display_name || acct?.display_name || accountId).trim();
  return { id: accountId, displayName: zh, displayNameEn: en };
}

export function resolveV3SeriesTitle(seriesId: string, snap: AutoCastV3DashboardSnapshot): string {
  const clean = seriesId.trim();
  if (!clean) return "";
  const hit = (snap.overview?.series || []).find((s) => s.series_id === clean);
  return hit?.display_name || clean;
}

export function replaceInternalActionTerms(text: string, lang: "zh" | "en"): string {
  let out = text;
  for (const [re, zh, en] of V3_STAGE_WORD_REPLACEMENTS) {
    out = out.replace(re, lang === "zh" ? zh : en);
  }
  return out;
}

export function classifyV3Bottleneck(b: { code?: string; kind?: string; level?: string }): "performance" | "error" | "capacity" {
  if (b.kind === "performance" || b.kind === "error" || b.kind === "capacity") return b.kind;
  const code = String(b.code || "").toLowerCase();
  if (code.startsWith("slow_")) return "performance";
  if (code.startsWith("no_online_") || code.startsWith("capacity_")) return "capacity";
  return "error";
}

export function normalizeV3StageIdFromActionOrStage(raw: string): string {
  const clean = String(raw || "").trim().toLowerCase();
  if (clean === "research") return "research";
  if (clean === "script" || clean === "storyboard") return "script";
  if (clean === "assets" || clean === "asset") return "assets";
  if (clean === "build_audio" || clean === "audio") return "audio";
  if (clean === "build_srt" || clean === "srt") return "srt";
  if (clean === "build_video" || clean === "video") return "video";
  if (clean === "build_cover" || clean === "cover") return "cover";
  if (clean === "publish_new" || clean === "swap_video" || clean === "swap_cover" || clean === "swap_copy" || clean === "swap_carousel" || clean === "republish_deleted" || clean === "publish") {
    return "publish";
  }
  return clean;
}

export function humanizeNodeRole(rawRole: string): { zh: string; en: string } {
  const tokens = String(rawRole || "")
    .split(/[+,]/)
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
  const zhParts: string[] = [];
  const enParts: string[] = [];
  for (const t of tokens) {
    if (t === "state-hub") {
      zhParts.push("状态中枢");
      enParts.push("State Hub");
    } else if (t === "reconciler") {
      zhParts.push("调度");
      enParts.push("Scheduler");
    } else if (t === "tts-worker" || t === "tts") {
      zhParts.push("AI 配音");
      enParts.push("AI Voiceover");
    } else if (t === "render-worker" || t === "render") {
      zhParts.push("画面渲染");
      enParts.push("Render");
    } else if (t === "publisher") {
      zhParts.push("平台发布");
      enParts.push("Publisher");
    } else {
      zhParts.push(t);
      enParts.push(t);
    }
  }
  return {
    zh: zhParts.length > 0 ? zhParts.join(" · ") : "协同节点",
    en: enParts.length > 0 ? enParts.join(" · ") : "Worker Node",
  };
}

export function humanizeEncoder(rawEnc: string): { zh: string; en: string } {
  const clean = rawEnc.trim().toLowerCase();
  if (clean === "h264_videotoolbox") return { zh: "硬件编码加速", en: "Hardware Encode" };
  if (clean === "h264_nvenc") return { zh: "NVIDIA 硬件编码", en: "NVENC Encode" };
  if (clean === "libx264") return { zh: "CPU 软编码", en: "Software Encode" };
  return { zh: rawEnc, en: rawEnc };
}

export function parseEpisodeSlugLabel(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const m = /^(\d{1,3})_(.+)$/.exec(trimmed);
  if (m && m[1] && m[2]) return `第 ${Number(m[1])} 集 · ${m[2].replace(/_/g, " ")}`;
  return trimmed.replace(/_/g, " ");
}

export function parseDispatchRuntimeState(
  rawState: string,
  snap: AutoCastV3DashboardSnapshot,
): {
  stateKind: "running" | "cooldown" | "warmup" | "idle";
  stateLabel: string;
  stateLabelEn: string;
  actionLabel: string;
  actionLabelEn: string;
  currentItem: string | null;
} {
  const st = String(rawState || "idle").trim();
  const lower = st.toLowerCase();
  if (lower.startsWith("executing:")) {
    const parts = st.split(":");
    const act = (parts[1] || "").trim().toLowerCase();
    const rest = parts.slice(2).join(":").trim();
    let itemLabel: string | null = null;
    const colonSegs = rest.split(":");
    if (colonSegs.length >= 3) {
      const serName = resolveV3SeriesTitle(colonSegs[1] || "", snap);
      const epName = parseEpisodeSlugLabel(colonSegs.slice(2).join(":") || "");
      itemLabel = [serName, epName].filter(Boolean).join(" / ") || rest;
    } else if (rest.includes("/")) {
      const [serSlug, epSlug] = rest.split("/", 2);
      const serName = resolveV3SeriesTitle(serSlug || "", snap);
      const epName = parseEpisodeSlugLabel(epSlug || "");
      itemLabel = [serName, epName].filter(Boolean).join(" / ") || rest;
    } else if (rest) {
      itemLabel = parseEpisodeSlugLabel(rest);
    }
    const metaMap: Record<string, { sl: string; slEn: string; al: string; alEn: string }> = {
      swap_carousel: { sl: "换图文中", slEn: "Swapping Carousel", al: "原位换图文", alEn: "Carousel Swap" },
      swap_video: { sl: "换新中", slEn: "Swapping", al: "原位换视频", alEn: "Video Swap" },
      swap_cover: { sl: "换封面中", slEn: "Swapping Cover", al: "原位换封面", alEn: "Cover Swap" },
      swap_copy: { sl: "换文案中", slEn: "Syncing Copy", al: "原位换文案", alEn: "Copy Sync" },
      republish_deleted: { sl: "重发中", slEn: "Republishing", al: "重发修复", alEn: "Republish Repair" },
      publish_new: { sl: "发布中", slEn: "Publishing", al: "新片首发", alEn: "Premiere" },
    };
    const chosen = metaMap[act] || metaMap.publish_new!;
    return {
      stateKind: "running",
      stateLabel: chosen.sl,
      stateLabelEn: chosen.slEn,
      actionLabel: chosen.al,
      actionLabelEn: chosen.alEn,
      currentItem: itemLabel,
    };
  }
  if (st.startsWith("editing_live") || st.startsWith("publishing")) {
    const isEdit = st.startsWith("editing_live");
    const ref = st.includes(":") ? st.slice(st.indexOf(":") + 1).trim() : "";
    let itemLabel: string | null = null;
    if (ref.includes("/")) {
      const [serSlug, epSlug] = ref.split("/", 2);
      const serName = resolveV3SeriesTitle(serSlug || "", snap);
      const epName = parseEpisodeSlugLabel(epSlug || "");
      itemLabel = [serName, epName].filter(Boolean).join(" / ") || ref;
    } else if (ref) {
      itemLabel = parseEpisodeSlugLabel(ref);
    }
    return {
      stateKind: "running",
      stateLabel: isEdit ? "换新中" : "发布中",
      stateLabelEn: isEdit ? "Swapping" : "Publishing",
      actionLabel: isEdit ? "原位换视频" : "新片首发",
      actionLabelEn: isEdit ? "Video Swap" : "Premiere",
      currentItem: itemLabel,
    };
  }
  const warmupMatch = /^warmup_silent_seed_until_(\d{4}-\d{2}-\d{2})/i.exec(st);
  if (warmupMatch?.[1]) {
    const dateShort = warmupMatch[1].slice(5);
    return {
      stateKind: "warmup",
      stateLabel: `养号至 ${dateShort}`,
      stateLabelEn: `Warm-up until ${dateShort}`,
      actionLabel: "养号静默期",
      actionLabelEn: "Warm-up Silent",
      currentItem: null,
    };
  }
  if (lower.includes("cooldown") || lower.includes("14000")) {
    return {
      stateKind: "cooldown",
      stateLabel: "频控冷却",
      stateLabelEn: "Rate Cooldown",
      actionLabel: "平台频控冷却中",
      actionLabelEn: "Platform cooldown",
      currentItem: null,
    };
  }
  if (lower.includes("pause") || lower.includes("silent")) {
    return {
      stateKind: "warmup",
      stateLabel: "静默待命",
      stateLabelEn: "Silent Standby",
      actionLabel: "静默待命",
      actionLabelEn: "Silent standby",
      currentItem: null,
    };
  }
  if (lower.includes("run") || lower.includes("edit") || lower.includes("publish")) {
    return {
      stateKind: "running",
      stateLabel: "执行中",
      stateLabelEn: "Running",
      actionLabel: "发布处理中",
      actionLabelEn: "Publishing",
      currentItem: null,
    };
  }
  return {
    stateKind: "idle",
    stateLabel: "待命",
    stateLabelEn: "Standby",
    actionLabel: "在线待命",
    actionLabelEn: "Standby",
    currentItem: null,
  };
}

export function computeNextDailyWindowIso(baseIso: string): string {
  const baseMs = Date.parse(baseIso);
  const nowMs = Number.isFinite(baseMs) ? baseMs : Date.now();
  const cstOffsetMs = 8 * 3600 * 1000;
  const cstDate = new Date(nowMs + cstOffsetMs);
  const y = cstDate.getUTCFullYear();
  const m = cstDate.getUTCMonth();
  const d = cstDate.getUTCDate();
  const todayTargetMs = Date.UTC(y, m, d, 0, 6, 30) - cstOffsetMs;
  const targetMs = todayTargetMs > nowMs ? todayTargetMs : todayTargetMs + 24 * 3600 * 1000;
  return new Date(targetMs).toISOString();
}

export const CANONICAL_FRIENDLY_V3_NODE_IDS = new Set([
  "WS-M5",
  "WS-4090",
  "WS-3090",
  "WS-M4MAX",
  "WS-MBA-M2",
  "WS-M1MAX",
  "WS-IMAC",
  "PUB-03",
]);

export function normalizeV3LogicalNodeId(rawWorker: string): string {
  const clean = String(rawWorker || "").trim().toLowerCase();
  if (!clean) return "WS-M5";
  if (clean.startsWith("ws-m5")) return "WS-M5";
  if (clean.startsWith("ws-4090")) return "WS-4090";
  if (clean.startsWith("ws-3090")) return "WS-3090";
  if (clean.startsWith("ws-m4max")) return "WS-M4MAX";
  if (clean.startsWith("ws-mba-m2")) return "WS-MBA-M2";
  if (clean.startsWith("ws-m1max")) return "WS-M1MAX";
  if (clean.startsWith("ws-imac")) return "WS-IMAC";
  if (clean.startsWith("pub-03")) return "PUB-03";
  return clean.toUpperCase();
}

export function rankV3WorkstationNode(nodeId: string, role?: string, online?: boolean): number {
  const id = String(nodeId || "").trim().toUpperCase();
  const r = String(role || "").toLowerCase();
  if (id === "WS-M5" || ((r.includes("state-hub") || r.includes("master")) && id !== "PUB-03")) return 0;
  if (id === "WS-4090") return 1;
  if (id === "WS-3090") return 2;
  if (id === "PUB-03" || r.includes("publisher")) return 3;
  if (id === "WS-M4MAX") return 4;
  if (id === "WS-MBA-M2") return 5;
  if (id === "WS-M1MAX") return 6;
  if (id === "WS-IMAC") return 7;
  return online ? 50 : 60;
}

const V3_NODE_STATUS_RANK: Record<string, number> = { online: 3, degraded: 2, sleeping: 1, offline: 0 };

const DEFAULT_V3_TARGET_SUB_ENGINES: Record<string, string> = {
  subtitle_engine: "2.6.0",
  voice_engine: "2.5.0",
  stage_engine: "2.5.0",
  qa_engine: "2.5.0",
  package_engine: "2.5.0",
  asset_engine: "2.1.0",
};

export function parseV3SemverTuple(ver: unknown): [number, number, number] {
  const nums = [...String(ver ?? "0.0.0").matchAll(/\d+/g)].slice(0, 3).map((m) => Number(m[0] || 0));
  return [nums[0] ?? 0, nums[1] ?? 0, nums[2] ?? 0];
}

export function compareV3Semver(a: unknown, b: unknown): number {
  const ta = parseV3SemverTuple(a);
  const tb = parseV3SemverTuple(b);
  for (let i = 0; i < 3; i += 1) {
    if (ta[i] !== tb[i]) return (ta[i] ?? 0) - (tb[i] ?? 0);
  }
  return 0;
}

export function mergeConservativeSubEngineMaps(
  prev: Record<string, unknown>,
  next: Record<string, unknown>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const src of [prev, next]) {
    if (!src || typeof src !== "object" || Array.isArray(src)) continue;
    for (const [k, rawV] of Object.entries(src)) {
      const key = String(k || "").trim();
      const val = typeof rawV === "string" ? rawV.trim() : String(rawV ?? "").trim();
      if (!key || !val) continue;
      if (!(key in out) || compareV3Semver(val, out[key]) < 0) {
        out[key] = val;
      }
    }
  }
  return out;
}

export function normalizeNodeSubEnginesMap(raw: unknown): Record<string, string> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = String(k || "").trim();
    const val = typeof v === "string" ? v.trim() : "";
    if (key && val) out[key] = val;
  }
  return Object.keys(out).length > 0 ? out : null;
}

export function evaluateNodeSubEngineFence(
  subEngines: Record<string, string>,
  snap: AutoCastV3DashboardSnapshot,
  stagePlugins?: Record<string, string> | null,
): { state: "aligned" | "lagging"; lagging: string[] } {
  const etSub = snap.edition_telemetry?.subEngines || {};
  const etAccts = snap.edition_telemetry?.accounts || {};
  const lagging: string[] = [];
  for (const [engId, fallbackFloor] of Object.entries(DEFAULT_V3_TARGET_SUB_ENGINES)) {
    const floorVer =
      etSub[engId]?.requiredFloorSemver?.trim() ||
      etSub[engId]?.latestSemver?.trim() ||
      fallbackFloor;
    const curVer = subEngines[engId];
    if (curVer && compareV3Semver(curVer, floorVer) < 0) {
      lagging.push(`${engId}:${curVer}<${floorVer}`);
    }
    for (const [aid, acctEd] of Object.entries(etAccts)) {
      const scopedCur = subEngines[`${engId}:${aid}`];
      if (!scopedCur) continue;
      const acctFloor =
        acctEd?.subEngines?.[engId]?.requiredFloorSemver?.trim() ||
        acctEd?.subEngines?.[engId]?.latestSemver?.trim() ||
        "";
      if (acctFloor && compareV3Semver(scopedCur, acctFloor) < 0) {
        lagging.push(`${engId}:${aid}:${scopedCur}<${acctFloor}`);
      }
    }
  }
  if (stagePlugins && typeof stagePlugins === "object") {
    const pluginSummaries = etSub.stage_engine?.stagePlugins || {};
    for (const [pluginId, curVer] of Object.entries(stagePlugins)) {
      const pFloor = pluginSummaries[pluginId]?.requiredFloorSemver?.trim() || "";
      if (pFloor && compareV3Semver(curVer, pFloor) < 0) {
        lagging.push(`stage_plugin:${pluginId}:${curVer}<${pFloor}`);
      }
    }
  }
  return {
    state: lagging.length === 0 ? "aligned" : "lagging",
    lagging,
  };
}

const V3_SUB_ENGINE_ALERT_NAMES: Record<string, { zh: string; en: string }> = {
  subtitle_engine: { zh: "字幕引擎", en: "Subtitle" },
  voice_engine: { zh: "配音引擎", en: "Voice" },
  stage_engine: { zh: "舞台引擎", en: "Stage" },
  qa_engine: { zh: "审片引擎", en: "QA" },
  package_engine: { zh: "封包引擎", en: "Package" },
  asset_engine: { zh: "素材引擎", en: "Asset" },
};

const V3_STAGE_PLUGIN_ALERT_NAMES: Record<string, { zh: string; en: string }> = {
  papercut_theatre: { zh: "立体剪纸", en: "Papercut" },
  motion_editorial: { zh: "信息杂志", en: "Editorial" },
  manim_mechanism: { zh: "Manim 动力学", en: "Manim" },
  three_npr_3d: { zh: "3D 剖面", en: "3D NPR" },
  stage_chrome: { zh: "舞台外框", en: "Chrome" },
  paper_theatre: { zh: "早期纸剧场", en: "Paper Legacy" },
};

export function formatFenceLagToken(rawTok: string, locale: "zh" | "en"): string {
  const m = String(rawTok || "").trim().match(/^([a-z0-9_:.-]+):([^<]+)<(.+)$/i);
  if (!m) return String(rawTok || "").trim();
  const rawEngId = m[1] || "";
  const [baseEngId = "", scopedAcct = ""] = rawEngId.split(":", 2);
  const curV = m[2] || "";
  const reqV = m[3] || "";
  if (baseEngId === "stage_plugin") {
    const pNames = V3_STAGE_PLUGIN_ALERT_NAMES[scopedAcct];
    if (locale === "zh") {
      return `舞台插件 [${pNames?.zh || scopedAcct}] v${curV}（需 v${reqV}+）`;
    }
    return `Stage Plugin [${pNames?.en || scopedAcct}] v${curV} (requires v${reqV}+)`;
  }
  const acctSuffix = scopedAcct ? ` [${scopedAcct}]` : "";
  const names = V3_SUB_ENGINE_ALERT_NAMES[baseEngId];
  if (locale === "zh") {
    const lbl = `${names?.zh || baseEngId}${acctSuffix}`;
    return `${lbl} v${curV}（需 v${reqV}+）`;
  }
  const lblEn = `${names?.en || baseEngId}${acctSuffix}`;
  return `${lblEn} v${curV} (requires v${reqV}+)`;
}

export function buildOnlineFenceLaggingAlert(
  nodes: AutoCastLiveFloorNode[],
  timestamp: string,
): AutoCastLiveFloorAlert | null {
  const laggingOnline = nodes.filter(
    (n) => n.online && n.nodeId !== "PUB-03" && n.versionFenceState === "lagging",
  );
  if (laggingOnline.length === 0) return null;
  const sig = laggingOnline
    .map((n) => `${n.nodeId}:${(n.laggingSubEngines || []).join(",")}`)
    .join("|");
  const nodeIdsZh = laggingOnline.map((n) => n.nodeId).join("、");
  const nodeIdsEn = laggingOnline.map((n) => n.nodeId).join(", ");
  const title =
    laggingOnline.length === 1
      ? `在线算力节点 ${nodeIdsZh} 子引擎版本落后，已被版本栅栏自动拦截`
      : `${laggingOnline.length} 台在线算力节点（${nodeIdsZh}）子引擎版本落后，已被版本栅栏自动拦截`;
  const titleEn =
    laggingOnline.length === 1
      ? `Online compute node ${nodeIdsEn} sub-engine lagging — automatically fenced out`
      : `${laggingOnline.length} online compute nodes (${nodeIdsEn}) lagging — automatically fenced out`;
  const detailZhParts = laggingOnline.map((n) => {
    const items = (n.laggingSubEngines || []).map((t) => formatFenceLagToken(t, "zh")).join("、");
    return items ? `${n.nodeId}：${items}` : n.nodeId;
  });
  const detailEnParts = laggingOnline.map((n) => {
    const items = (n.laggingSubEngines || []).map((t) => formatFenceLagToken(t, "en")).join(", ");
    return items ? `${n.nodeId}: ${items}` : n.nodeId;
  });
  return {
    id: `v3_version_fence_lagging:${sig}`,
    level: "warn",
    title,
    titleEn,
    detail: `${detailZhParts.join("；")} · 新任务已自动切流至达标节点，同步工作台清单后热重载即恢复`,
    detailEn: `${detailEnParts.join("; ")} · Jobs routed to aligned nodes; sync workbench manifest to hot-reload`,
    timestamp,
  };
}

export function mergeCanonicalV3Nodes(nodes: AutoCastV3DashboardSnapshot["nodes"]): AutoCastV3DashboardSnapshot["nodes"] {
  const map = new Map<string, AutoCastV3DashboardSnapshot["nodes"][number]>();
  for (const n of nodes || []) {
    const rawId = String(n.node_id || "").trim();
    if (!rawId) continue;
    const key = normalizeV3LogicalNodeId(rawId);
    if (!key) continue;
    const prev = map.get(key);
    if (!prev) {
      map.set(key, {
        ...n,
        node_id: key,
        capabilities: Array.isArray(n.capabilities) ? [...n.capabilities] : [],
        slots: n.slots && typeof n.slots === "object" ? { ...n.slots } : {},
      });
      continue;
    }
    const roleSet = new Set<string>();
    for (const raw of [prev.role, n.role]) {
      for (const seg of String(raw || "").split(/[+,]/)) {
        const clean = seg.trim();
        if (clean) roleSet.add(clean);
      }
    }
    const capSet = new Set<string>([...(prev.capabilities || []), ...(n.capabilities || [])]);
    const mergedSlots: Record<string, unknown> = { ...(prev.slots || {}) };
    for (const [k, v] of Object.entries(n.slots || {})) {
      if (v === null || v === undefined) continue;
      const pv = mergedSlots[k];
      if (pv === null || pv === undefined) {
        mergedSlots[k] = v;
      } else if ((k === "sub_engines" || k === "stage_plugins") && typeof v === "object" && typeof pv === "object" && !Array.isArray(v) && !Array.isArray(pv)) {
        mergedSlots[k] = mergeConservativeSubEngineMaps(pv as Record<string, unknown>, v as Record<string, unknown>);
      } else if (k === "subprocess_mode") {
        mergedSlots[k] = Boolean(pv && v);
      } else if (Array.isArray(v)) {
        mergedSlots[k] = v.length > 0 ? v : Array.isArray(pv) ? pv : v;
      } else if (typeof v === "object" && typeof pv === "object" && !Array.isArray(pv)) {
        mergedSlots[k] = { ...(pv as Record<string, unknown>), ...(v as Record<string, unknown>) };
      } else if (k === "render_ok" || k === "tts_ok") {
        mergedSlots[k] = Boolean(pv || v);
      } else if (["render_busy", "render_total", "tts_busy", "tts_total", "publish_busy", "publish_profiles", "outbox_pending", "xhs_outbox_pending", "bili_outbox_pending"].includes(k)) {
        mergedSlots[k] = Math.max(Number(pv || 0), Number(v || 0));
      } else {
        mergedSlots[k] = v;
      }
    }
    const prevRank = V3_NODE_STATUS_RANK[prev.status] ?? 0;
    const nextRank = V3_NODE_STATUS_RANK[n.status] ?? 0;
    const prevTs = Date.parse(prev.last_seen_at || "");
    const nextTs = Date.parse(n.last_seen_at || "");
    map.set(key, {
      ...prev,
      role: [...roleSet].join("+") || prev.role,
      capabilities: [...capSet],
      slots: mergedSlots,
      runtime_manifest_sha256: prev.runtime_manifest_sha256 || n.runtime_manifest_sha256 || null,
      gpu_temp_c: prev.gpu_temp_c ?? n.gpu_temp_c ?? null,
      mem_used_gib: prev.mem_used_gib ?? n.mem_used_gib ?? null,
      status: nextRank > prevRank ? n.status : prev.status,
      last_seen_at: Number.isFinite(nextTs) && (!Number.isFinite(prevTs) || nextTs >= prevTs) ? n.last_seen_at : prev.last_seen_at,
    });
  }
  return [...map.values()].sort((a, b) => {
    const ra = rankV3WorkstationNode(a.node_id, a.role, a.status === "online");
    const rb = rankV3WorkstationNode(b.node_id, b.role, b.status === "online");
    if (ra !== rb) return ra - rb;
    return a.node_id.localeCompare(b.node_id);
  });
}

export function normalizeV3EpisodeStage(raw: string): AutoCastEpisodeStage {
  if (raw === "live_verified" || raw === "live_outdated" || raw === "staged_pending_publish" || raw === "local_sealed_only" || raw === "planned") {
    return raw;
  }
  if (raw === "quarantined") return "local_sealed_only";
  return "local_sealed_only";
}

export function buildV3TopicDomains(seriesList: AutoCastReconciledSeries[], defaultAcctId: string): AutoCastTopicDomainSummary[] {
  const map = new Map<string, AutoCastTopicDomainSummary>();
  for (const s of seriesList) {
    const domId = (s.topicDomainId || "general_content").trim();
    const domLabel = (s.topicDomainLabel || "综合科普专题").trim();
    const domLabelEn = s.topicDomainLabelEn || (domId === "general_content" ? "General Content" : domLabel);
    let row = map.get(domId);
    if (!row) {
      row = {
        domainId: domId,
        label: domLabel,
        labelEn: domLabelEn,
        accountIds: [],
        engines: [],
        mediaKinds: [],
        topicCount: 0,
        deliveredSeriesCount: 0,
        planningSeriesCount: 0,
        plannedEpisodes: 0,
        sealedEpisodes: 0,
        planningEpisodes: 0,
        graduatedSeriesCount: 0,
        liveVerifiedEpisodes: 0,
        stagedPendingEpisodes: 0,
        localOnlyEpisodes: 0,
        liveOutdatedEpisodes: 0,
        vaultGib: 0,
        views: 0,
        collects: 0,
        likes: 0,
        riseFans: 0,
        saveRatePct: 0,
        topSeriesName: null,
        topSeriesViews: 0,
      };
      map.set(domId, row);
    }
    const aid = s.accountId || defaultAcctId;
    if (!row.accountIds.includes(aid)) row.accountIds.push(aid);
    const eng = s.engineId || "opl-autocast";
    if (!row.engines.includes(eng)) row.engines.push(eng);
    const mk: AutoCastMediaKind = s.mediaKind || "video";
    if (!row.mediaKinds.includes(mk)) row.mediaKinds.push(mk);
    row.topicCount += 1;
    row.deliveredSeriesCount += 1;
    row.plannedEpisodes += s.plannedCount;
    row.sealedEpisodes += s.sealedCount;
    if (s.graduated) row.graduatedSeriesCount += 1;
    row.liveVerifiedEpisodes += s.liveVerifiedCount;
    row.liveOutdatedEpisodes += s.liveOutdatedCount;
    row.stagedPendingEpisodes += s.stagedPendingCount;
    row.localOnlyEpisodes += s.localOnlyCount;
    row.views += s.views;
    row.collects += s.collects;
    row.likes += s.likes;
    row.riseFans += s.riseFans;
    if (s.views > row.topSeriesViews) {
      row.topSeriesViews = s.views;
      row.topSeriesName = s.displayName;
    }
  }
  return [...map.values()].map((d) => ({
    ...d,
    saveRatePct: d.views > 0 ? Math.round((d.collects / d.views) * 10_000) / 100 : 0,
  }));
}

