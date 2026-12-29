import type { HomeInfraStorageCapacityState, HomeInfraStorageVolume, HomeInfraStoredSnapshot } from "../../src/types.ts";
import { esc } from "../shared/format.ts";
import { localizeDynamicText, tr } from "../shared/i18n.ts";
import { renderDomainStalenessBadge, resolveSnapshotHosts } from "./compute-coordination.ts";

export const ROOT_VOLUME_CN = "\u7cfb\u7edf\u6839\u76d8";
const STORAGE_ELEVATED_PCT = 75;
const STORAGE_HIGH_WATERMARK_PCT = 85;
const STORAGE_CRITICAL_PCT = 92;
const VALID_CAPACITY_STATES = new Set<HomeInfraStorageCapacityState>([
  "healthy",
  "elevated",
  "high_watermark",
  "critical",
  "readonly",
]);

export function resolveStorageCapacityState(v: HomeInfraStorageVolume): HomeInfraStorageCapacityState {
  const isReadOnly = Boolean(v.readOnly || v.poolRole === "cold_archive");
  if (isReadOnly) return "readonly";
  if (v.capacityState && VALID_CAPACITY_STATES.has(v.capacityState)) {
    return v.capacityState;
  }
  const tagLower = String(v.healthTag ?? "").toLowerCase();
  if (v.usedPct >= STORAGE_CRITICAL_PCT) return "critical";
  if (
    v.usedPct >= STORAGE_HIGH_WATERMARK_PCT ||
    (Number(v.nearFullOsds) || 0) > 0 ||
    tagLower.includes("nearfull") ||
    tagLower.includes("near_full")
  ) {
    return "high_watermark";
  }
  if (v.usedPct >= STORAGE_ELEVATED_PCT) return "elevated";
  return "healthy";
}

function defaultMissionTag(v: HomeInfraStorageVolume): string {
  const explicit = String(v.missionTag ?? "").trim();
  if (explicit) return localizeDynamicText(explicit);
  if (v.poolRole === "ai_primary") return tr("AI · 影像主池", "AI · Imaging Primary");
  if (v.poolRole === "bio_active") return tr("生信 · 多组学主池", "Bioinformatics Primary");
  return tr("共享工作存储池", "Shared Workspace Pool");
}

export function fmtStorageGib(gib: number): string {
  if (!Number.isFinite(gib) || gib < 0) return "--";
  if (gib >= 1024) return `${(gib / 1024).toFixed(2)} TiB`;
  if (gib >= 100) return `${gib.toFixed(0)} GiB`;
  return `${gib.toFixed(1)} GiB`;
}

export function stripRedundantHostPrefix(rawLabel: string, hostName?: string): string {
  const s = (rawLabel ?? "").trim();
  if (!hostName) return s;
  if (s.startsWith(`${hostName}:`)) {
    return s.slice(hostName.length + 1).trim() || s;
  }
  if (s.startsWith(`${hostName} `)) {
    return s.slice(hostName.length + 1).trim() || s;
  }
  return s;
}

function formatScratchVolChipLabel(vol: HomeInfraStorageVolume): string {
  const baseLabel = vol.shortTitle || vol.label || vol.id;
  const cleanInner = localizeDynamicText(stripRedundantHostPrefix(baseLabel, vol.hostName));
  return vol.hostName ? `${vol.hostName}:${cleanInner}` : cleanInner;
}

export function renderStoragePoolsSection(
  snap: HomeInfraStoredSnapshot,
  opts: { isSharedCompute?: boolean } = {},
): string {
  const rawVols: HomeInfraStorageVolume[] =
    Array.isArray(snap.storageVolumes) && snap.storageVolumes.length > 0
      ? snap.storageVolumes
      : resolveSnapshotHosts(snap).flatMap((h) =>
          (h.storageVolumes ?? []).map((v) => ({ ...v, hostName: v.hostName ?? h.hostName })),
        );
  if (rawVols.length === 0) return "";

  const dedup = new Map<string, HomeInfraStorageVolume>();
  rawVols.forEach((v, idx) => {
    if (!v || v.totalGib <= 0) return;
    const key = v.sharedKey ? `shared:${v.sharedKey}` : `local:${v.hostName ?? ""}:${v.id || idx}`;
    if (!dedup.has(key)) {
      dedup.set(key, v);
    }
  });

  const poolVols: HomeInfraStorageVolume[] = [];
  const scratchVols: HomeInfraStorageVolume[] = [];
  for (const v of dedup.values()) {
    const isTieredPool = Boolean(v.sharedKey) || Boolean(v.poolRole && v.poolRole !== "local_scratch");
    if (isTieredPool) {
      poolVols.push(v);
    } else if (v.mount !== "/" && (v.label || v.shortTitle) !== ROOT_VOLUME_CN) {
      scratchVols.push(v);
    }
  }

  const highScratch = scratchVols
    .filter((v) => v.usedPct >= 85)
    .sort((a, b) => b.usedPct - a.usedPct);

  if (poolVols.length === 0 && highScratch.length === 0) {
    return "";
  }
  if (!opts.isSharedCompute && poolVols.every((v) => !v.poolRole) && highScratch.length === 0) {
    return "";
  }

  const roleRank = (v: HomeInfraStorageVolume): number => {
    if (v.poolRole === "ai_primary") return 1;
    if (v.poolRole === "bio_active") return 2;
    if (v.poolRole === "cold_archive" || v.readOnly) return 4;
    return 3;
  };
  poolVols.sort((a, b) => roleRank(a) - roleRank(b) || b.totalGib - a.totalGib);

  const renderPoolCard = (v: HomeInfraStorageVolume): string => {
    const freeGib = Math.max(0, v.totalGib - v.usedGib);
    const isReadOnly = Boolean(v.readOnly || v.poolRole === "cold_archive");
    const capState = resolveStorageCapacityState(v);
    const cardToneCls =
      capState === "readonly"
        ? ""
        : capState === "critical"
          ? "is-critical"
          : capState === "high_watermark"
            ? "is-restricted"
            : capState === "elevated"
              ? "is-elevated"
              : "is-healthy";

    const hasStructuredTitle = Boolean(v.fullTitle || v.shortTitle || typeof v.healthTag === "string");
    const rawLabel = v.fullTitle || v.shortTitle || v.label || v.id;
    const healthBracketMatch = hasStructuredTitle ? null : /^(.*?)\s*\[([^\]]+)\]\s*$/.exec(rawLabel);
    const cleanTitle = localizeDynamicText(
      hasStructuredTitle ? rawLabel : healthBracketMatch ? healthBracketMatch[1]!.trim() : rawLabel,
    );
    const healthAlertTag = hasStructuredTitle
      ? (v.healthTag ?? "").trim()
      : healthBracketMatch
        ? healthBracketMatch[2]!.trim()
        : "";

    const roleBadgeHtml =
      capState === "readonly"
        ? `<span class="badge badge-neutral">${esc(tr("只读冷归档", "Read-Only Cold Archive"))}</span>`
        : capState === "critical"
          ? `<span class="badge badge-bad">${esc(tr("临界禁写", "Critical · Writes Frozen"))}</span>`
          : capState === "high_watermark"
            ? `<span class="badge badge-warn">${esc(tr("高水位限写", "High-Watermark Restricted"))}</span>`
            : capState === "elevated"
              ? `<span class="badge badge-warn">${esc(tr("容量偏高", "Elevated · Plan Cleanup"))}</span>`
              : `<span class="badge badge-ok">${esc(tr("正常可写", "Writable · Healthy"))}</span>`;

    const freeHeadline = isReadOnly
      ? tr(`归档余量 ${fmtStorageGib(freeGib)}`, `Archive Free ${fmtStorageGib(freeGib)}`)
      : tr(`可写余量 ${fmtStorageGib(freeGib)}`, `Writable Free ${fmtStorageGib(freeGib)}`);

    const missionSummary = v.missionSummary ? localizeDynamicText(v.missionSummary) : "";
    const defaultGuidance = isReadOnly
      ? tr("全网只读挂载归档卷，新数据请联系管理员统一归档入库", "Cluster-wide read-only archive; coordinate with admins for archival ingest")
      : capState === "critical"
        ? tr("临界禁写保护（≥92%）：冻结常规大体积写入，仅允许清理、压缩与归档迁出，直至水位回落至 85% 以下", "Critical protection (>=92%): bulk writes frozen; clean up, compress, or archive until below 85%")
        : capState === "high_watermark"
          ? tr("高水位限写（≥85%）：暂停本区非紧急大体积新数据导入，仅保留在研任务增量写出；请通过冷归档或无损压缩泄压，勿跨区写入另一业务池", "High-watermark restricted (>=85%): pause non-urgent bulk imports and offload via cold archive/compression; do not spill across pools")
          : capState === "elevated"
            ? tr("容量偏高（仍可正常写入）：建议推进本区冷数据归档与无损压缩，避免逼近 85% 限写线", "Elevated usage (still writable): plan archival and lossless compression to stay below 85%")
            : missionSummary || tr("按本区课题归属正常使用，遵守单目录碎文件红线", "Dedicated workspace pool; follow project ownership and small-file guidelines");

    const guidanceText = v.guidance ? localizeDynamicText(v.guidance) : defaultGuidance;
    const meterWarn =
      capState === "critical" ||
      capState === "high_watermark" ||
      capState === "elevated" ||
      (isReadOnly && v.usedPct >= 95) ||
      Boolean(healthAlertTag);
    const missionChipHtml = !isReadOnly
      ? `<span class="badge badge-neutral">${esc(defaultMissionTag(v))}</span>`
      : v.missionTag
        ? `<span class="badge badge-neutral">${esc(localizeDynamicText(v.missionTag))}</span>`
        : "";

    return `
      <article class="storage-pool-card ${cardToneCls}">
        <div class="storage-pool-head">
          <div style="min-width:0">
            <strong>${esc(cleanTitle)}</strong>
            <div class="resource-id-sub mono" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
              ${missionChipHtml}
              <span>${esc(v.mount)}</span>
              ${healthAlertTag ? `<span class="badge badge-warn mono">${esc(healthAlertTag)}</span>` : ""}
            </div>
          </div>
          ${roleBadgeHtml}
        </div>
        <div class="storage-pool-free tabular">${esc(freeHeadline)}</div>
        <div class="collector-meter-label mono" style="margin-bottom:2px">
          <span>${esc(tr(`已用 ${fmtStorageGib(v.usedGib)} / ${fmtStorageGib(v.totalGib)}`, `Used ${fmtStorageGib(v.usedGib)} / ${fmtStorageGib(v.totalGib)}`))}</span>
          <span>${v.usedPct.toFixed(1)}%</span>
        </div>
        <div class="budget-meter"><div class="budget-meter-fill ${meterWarn ? "warn" : ""}" style="width:${Math.min(100, v.usedPct)}%"></div></div>
        <div class="storage-pool-guidance">${esc(guidanceText)}</div>
      </article>
    `;
  };

  const writablePools = poolVols.filter((v) => !v.readOnly && v.poolRole !== "cold_archive");
  const archivePools = poolVols.filter((v) => Boolean(v.readOnly || v.poolRole === "cold_archive"));

  let poolsLayoutHtml = "";
  if (writablePools.length === 2 && archivePools.length === 3) {
    poolsLayoutHtml = `
      <div class="storage-pools-stack">
        <div class="storage-pools-grid-writable">${writablePools.map(renderPoolCard).join("")}</div>
        <div class="storage-pools-grid-archive">${archivePools.map(renderPoolCard).join("")}</div>
      </div>`;
  } else if (poolVols.length > 0) {
    poolsLayoutHtml = `<div class="storage-pools-grid">${poolVols.map(renderPoolCard).join("")}</div>`;
  }

  const scratchStripHtml =
    highScratch.length > 0
      ? `
      <div class="scratch-alert-strip" role="status">
        <span class="badge badge-warn">${esc(tr(`本地暂存盘高水位预警 (${highScratch.length})`, `Local Scratch High-Watermark (${highScratch.length})`))}</span>
        ${highScratch
          .map((v) => {
            const freeGib = Math.max(0, v.totalGib - v.usedGib);
            return `<span class="badge badge-neutral mono">${esc(`${formatScratchVolChipLabel(v)} · ${v.usedPct.toFixed(0)}% (`)}${esc(tr(`余 ${fmtStorageGib(freeGib)}`, `${fmtStorageGib(freeGib)} free`))})</span>`;
          })
          .join("")}
        <span style="color:var(--text-muted)">${esc(tr("请及时将冷 Checkpoint 与结题中间文件迁入主工作池，避免满盘中断训练任务", "Migrate cold checkpoints and finished intermediates to primary storage to prevent disk-full job crashes"))}</span>
      </div>`
      : "";

  const writableFreeTotalGib = writablePools.reduce((s, v) => s + Math.max(0, v.totalGib - v.usedGib), 0);

  return `
    <section class="section-card" aria-label="${esc(tr("分层存储池准入指引与本地暂存盘水位", "Tiered Storage Admission Guidance & Local Scratch Watermarks"))}">
      <div class="inv-header">
        <div>
          <h2>${esc(tr("分层存储池准入指引与容量余量", "Tiered Storage Pools & Write Guidance"))}</h2>
          <p class="region-subtitle">${esc(tr("明确展示各存储池当前可写余量与数据落盘准入策略（新数据集写哪里、高水位池限写什么、只读归档挂载点）", "Displays remaining writable capacity and data placement rules across active workspace pools and read-only cold archives"))}</p>
        </div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">${renderDomainStalenessBadge(snap.domains?.storage, "存储", "Storage")}${
          writableFreeTotalGib > 0
            ? `<span class="badge badge-ok">${esc(tr(`共享池可写余量 ${fmtStorageGib(writableFreeTotalGib)}`, `${fmtStorageGib(writableFreeTotalGib)} Writable Shared Free`))}</span>`
            : ""
        }</div>
      </div>
      ${poolsLayoutHtml}
      ${scratchStripHtml}
    </section>
  `;
}
