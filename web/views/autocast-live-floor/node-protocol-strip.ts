import { NODE_CORE_SUB_ENGINE_ORDER } from "./format-helpers.ts";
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


import { infoTipHtml } from "./layout-state.ts";

export function parseEditionSemverTuple(raw: string | null | undefined): [number, number, number] {
  const nums = [...String(raw ?? "0.0.0").matchAll(/\d+/g)].slice(0, 3).map((m) => Number(m[0] || 0));
  return [nums[0] ?? 0, nums[1] ?? 0, nums[2] ?? 0];
}

export function compareEditionSemverTuple(a: string | null | undefined, b: string | null | undefined): number {
  const ta = parseEditionSemverTuple(a);
  const tb = parseEditionSemverTuple(b);
  for (let i = 0; i < 3; i += 1) {
    if (ta[i] !== tb[i]) return (ta[i] ?? 0) - (tb[i] ?? 0);
  }
  return 0;
}

export function nodeSubEngineShortLabel(engId: string): string {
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

export function shortProtocolTag(proto?: string | null): string {
  const clean = String(proto || "").trim();
  if (!clean) return "";
  if (clean === "manifest_pgid_respawn_v1") {
    return tr("热重载 · pgid_v1", "Hot-Reload · pgid_v1");
  }
  return clean;
}

export function buildNodeProtocolTooltipLines(n: AutoCastLiveFloorNode): string[] {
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

export function buildNodeRuntimeSubEngineStripHtml(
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

export function buildClusterComputeFenceSummaryHtml(lf: AutoCastStoredLiveFloorSnapshot): string {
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


