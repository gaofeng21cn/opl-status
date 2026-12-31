import { esc } from "../../shared/format.ts";
import { tr } from "../../shared/i18n.ts";
import type { AutoCastV3DashboardSnapshot, AutoCastV3PlatformBreakdown } from "../../../src/types.ts";

export const PLATFORM_SORT_ORDER: readonly string[] = [
  "xiaohongshu",
  "bilibili",
  "wechat_channels",
  "douyin",
  "wechat_oa",
  "youtube",
];

export interface PlatformUiMeta {
  id: string;
  label: string;
  shortLabel: string;
  toneClass: string;
  iconSvg: string;
}

export function normalizePlatformId(raw: string | null | undefined): string {
  const key = String(raw || "").trim().toLowerCase();
  if (!key) return "xiaohongshu";
  if (key === "rednote" || key === "xhs") return "xiaohongshu";
  if (key === "bili" || key === "b\u7ad9") return "bilibili";
  return key;
}

export function sortPlatformIds(ids: Iterable<string>): string[] {
  const uniq = [...new Set([...ids].map((x) => normalizePlatformId(x)).filter(Boolean))];
  return uniq.sort((a, b) => {
    const ia = PLATFORM_SORT_ORDER.indexOf(a);
    const ib = PLATFORM_SORT_ORDER.indexOf(b);
    if (ia >= 0 && ib >= 0) return ia - ib;
    if (ia >= 0) return -1;
    if (ib >= 0) return 1;
    return a.localeCompare(b);
  });
}

const SVG_ATTRS = 'class="ac-plat-icon" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';

export function getPlatformUiMeta(raw: string | null | undefined): PlatformUiMeta {
  const id = normalizePlatformId(raw);
  switch (id) {
    case "xiaohongshu":
      return {
        id,
        label: tr("小红书", "RedNote"),
        shortLabel: tr("小红书", "RedNote"),
        toneClass: "is-plat-xhs",
        iconSvg: `<svg ${SVG_ATTRS}><rect x="2.4" y="2" width="11.2" height="12" rx="2.7"/><path d="M5.5 6.3h5M5.5 9.8h3.4"/></svg>`,
      };
    case "bilibili":
      return {
        id,
        label: tr("B站", "Bilibili"),
        shortLabel: tr("B站", "Bilibili"),
        toneClass: "is-plat-bili",
        iconSvg: `<svg ${SVG_ATTRS}><path d="M5.1 2.2 7 4.4M10.9 2.2 9 4.4"/><rect x="1.8" y="4.5" width="12.4" height="9" rx="2.7"/><path d="M5.6 8.3v2M10.4 8.3v2"/></svg>`,
      };
    case "wechat_channels":
      return {
        id,
        label: tr("视频号", "WeChat Channels"),
        shortLabel: tr("视频号", "Channels"),
        toneClass: "is-plat-wx",
        iconSvg: `<svg ${SVG_ATTRS}><path d="M8 2.1c2.2 0 3.7 1.4 3.7 3.1 0 1.9-1.4 2.8-3.7 2.8s-3.7.9-3.7 2.8c0 1.7 1.5 3.1 3.7 3.1"/><circle cx="8" cy="8" r="1.4"/></svg>`,
      };
    case "youtube":
      return {
        id,
        label: "YouTube",
        shortLabel: "YouTube",
        toneClass: "is-plat-yt",
        iconSvg: `<svg ${SVG_ATTRS}><rect x="1.8" y="3.4" width="12.4" height="9.2" rx="2.6"/><path d="M6.8 6.1 10.3 8 6.8 9.9z" fill="currentColor" stroke="none"/></svg>`,
      };
    case "douyin":
      return {
        id,
        label: tr("抖音", "Douyin"),
        shortLabel: tr("抖音", "Douyin"),
        toneClass: "is-plat-generic",
        iconSvg: `<svg ${SVG_ATTRS}><path d="M9.6 2.5v7.6a2.6 2.6 0 1 1-1.9-2.5"/><path d="M9.6 4.1c1 1.4 2.3 2.1 3.9 2.2"/></svg>`,
      };
    case "wechat_oa":
      return {
        id,
        label: tr("公众号", "WeChat OA"),
        shortLabel: tr("公众号", "WeChat OA"),
        toneClass: "is-plat-wx",
        iconSvg: `<svg ${SVG_ATTRS}><path d="M3 4.2a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v5.4a2 2 0 0 1-2 2H6.6L3.8 14v-2.4H5"/></svg>`,
      };
    default:
      return {
        id,
        label: String(raw || tr("其他平台", "Other")),
        shortLabel: String(raw || tr("其他", "Other")),
        toneClass: "is-plat-generic",
        iconSvg: `<svg ${SVG_ATTRS}><circle cx="8" cy="8" r="5.6"/><path d="M2.6 8h10.8M8 2.4c1.6 1.7 2.4 3.5 2.4 5.6S9.6 11.9 8 13.6M8 2.4C6.4 4.1 5.6 5.9 5.6 8s.8 3.9 2.4 5.6"/></svg>`,
      };
  }
}

export function renderPlatformBadgeHtml(
  raw: string | null | undefined,
  options?: { count?: number | null; compact?: boolean; title?: string; extraClass?: string },
): string {
  const meta = getPlatformUiMeta(raw);
  const label = options?.compact ? meta.shortLabel : meta.label;
  const countHtml =
    typeof options?.count === "number"
      ? `<span class="ac-plat-count tabular">${options.count}</span>`
      : "";
  const titleAttr = options?.title ? ` title="${esc(options.title)}"` : "";
  const extra = options?.extraClass ? ` ${options.extraClass}` : "";
  return `<span class="ac-plat-badge ${meta.toneClass}${extra}" data-plat-id="${esc(meta.id)}"${titleAttr}>${meta.iconSvg}<span class="ac-plat-label">${esc(label)}</span>${countHtml}</span>`;
}

export function renderPlatformFilterChipHtml(
  raw: string | null | undefined,
  count: number,
  active: boolean,
  options?: { attrName?: "data-lf-plat" | "data-lf-sched-plat" | "data-lf-inplace-plat"; title?: string; hideZero?: boolean },
): string {
  if (options?.hideZero && count <= 0 && !active) return "";
  const meta = getPlatformUiMeta(raw);
  const attr = options?.attrName || "data-lf-plat";
  const titleAttr = options?.title ? ` title="${esc(options.title)}"` : "";
  return `<button type="button" class="ac-plat-chip ${meta.toneClass} ${active ? "is-active" : ""}" ${attr}="${esc(meta.id)}" aria-pressed="${active ? "true" : "false"}"${titleAttr}>${active ? '<span class="ac-plat-chip-dot" aria-hidden="true"></span>' : meta.iconSvg}<span class="ac-plat-label">${esc(meta.shortLabel)}</span><span class="ac-plat-count tabular">${count}</span></button>`;
}

export interface AggregatedPlatformMetrics {
  platformId: string;
  totalActive: number;
  alignedCount: number;
  assetReadyCount: number;
  vaultPendingCount: number;
  livePendingCount: number;
  publishNewCount: number;
  swapCount: number;
  autoScheduled: number;
  cooldownFrozen: number;
  awaitingOwner: number;
  held: number;
  platformStandby: number;
}

function toSafeNum(val: unknown): number {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function extractEntryMetrics(platformId: string, raw: AutoCastV3PlatformBreakdown): AggregatedPlatformMetrics {
  const swapFromParts =
    toSafeNum(raw.swap_video_count) +
    toSafeNum(raw.swap_cover_count) +
    toSafeNum(raw.swap_copy_count) +
    toSafeNum(raw.swap_carousel_count) +
    toSafeNum(raw.republish_deleted_count);
  const livePending = toSafeNum(raw.live_pending_count);
  const hasExplicitPubNew = raw.publish_new_count !== undefined;
  const hasExplicitSwap = raw.swap_count !== undefined || swapFromParts > 0;
  const swapCount = raw.swap_count !== undefined ? toSafeNum(raw.swap_count) : swapFromParts;
  const pb = raw.premiere_buckets;
  const pbTotal = toSafeNum(pb?.total);
  const publishNewCount = hasExplicitPubNew
    ? toSafeNum(raw.publish_new_count)
    : pbTotal > 0
      ? pbTotal
      : hasExplicitSwap
        ? Math.max(0, livePending - swapCount)
        : 0;
  return {
    platformId,
    totalActive: toSafeNum(raw.total_active),
    alignedCount: toSafeNum(raw.aligned_count),
    assetReadyCount: toSafeNum(raw.asset_ready_count),
    vaultPendingCount: toSafeNum(raw.vault_pending_count),
    livePendingCount: livePending,
    publishNewCount,
    swapCount: hasExplicitSwap ? swapCount : Math.max(0, livePending - publishNewCount),
    autoScheduled: toSafeNum(pb?.auto_scheduled),
    cooldownFrozen: toSafeNum(pb?.cooldown_frozen),
    awaitingOwner: toSafeNum(pb?.awaiting_owner),
    held: toSafeNum(pb?.held),
    platformStandby: toSafeNum(pb?.platform_standby),
  };
}

export function collectPlatformBreakdownByPlatform(
  v3: AutoCastV3DashboardSnapshot | undefined,
): AggregatedPlatformMetrics[] {
  if (!v3) return [];
  const merged = new Map<string, AggregatedPlatformMetrics>();
  const ensure = (pid: string): AggregatedPlatformMetrics => {
    const id = normalizePlatformId(pid);
    let cur = merged.get(id);
    if (!cur) {
      cur = {
        platformId: id,
        totalActive: 0,
        alignedCount: 0,
        assetReadyCount: 0,
        vaultPendingCount: 0,
        livePendingCount: 0,
        publishNewCount: 0,
        swapCount: 0,
        autoScheduled: 0,
        cooldownFrozen: 0,
        awaitingOwner: 0,
        held: 0,
        platformStandby: 0,
      };
      merged.set(id, cur);
    }
    return cur;
  };

  if (v3.by_platform && Object.keys(v3.by_platform).length > 0) {
    for (const [pk, pv] of Object.entries(v3.by_platform)) {
      if (!pv || typeof pv !== "object") continue;
      merged.set(normalizePlatformId(pk), extractEntryMetrics(normalizePlatformId(pk), pv));
    }
  } else {
    for (const acct of Object.values(v3.accounts || {})) {
      const bp = acct.by_platform;
      if (bp && Object.keys(bp).length > 0) {
        const acctHasSinglePlat = Object.keys(bp).length === 1;
        for (const [pk, pv] of Object.entries(bp)) {
          if (!pv || typeof pv !== "object") continue;
          const id = normalizePlatformId(pk);
          const item = extractEntryMetrics(id, pv);
          if (acctHasSinglePlat && pv.publish_new_count === undefined && acct.action_breakdown) {
            const ab = acct.action_breakdown;
            const sw =
              toSafeNum(ab.swap_video) +
              toSafeNum(ab.swap_cover) +
              toSafeNum(ab.swap_copy) +
              toSafeNum(ab.swap_carousel) +
              toSafeNum(ab.republish_deleted);
            item.publishNewCount = toSafeNum(ab.publish_new);
            item.swapCount = sw;
            if (acct.premiere_buckets && !pv.premiere_buckets) {
              item.autoScheduled = toSafeNum(acct.premiere_buckets.auto_scheduled);
              item.cooldownFrozen = toSafeNum(acct.premiere_buckets.cooldown_frozen);
              item.awaitingOwner = toSafeNum(acct.premiere_buckets.awaiting_owner);
              item.held = toSafeNum(acct.premiere_buckets.held);
              item.platformStandby = toSafeNum(acct.premiere_buckets.platform_standby);
            }
          }
          const acc = ensure(id);
          acc.totalActive += item.totalActive;
          acc.alignedCount += item.alignedCount;
          acc.assetReadyCount += item.assetReadyCount;
          acc.vaultPendingCount += item.vaultPendingCount;
          acc.livePendingCount += item.livePendingCount;
          acc.publishNewCount += item.publishNewCount;
          acc.swapCount += item.swapCount;
          acc.autoScheduled += item.autoScheduled;
          acc.cooldownFrozen += item.cooldownFrozen;
          acc.awaitingOwner += item.awaitingOwner;
          acc.held += item.held;
          acc.platformStandby += item.platformStandby;
        }
      }
    }
  }

  return sortPlatformIds(merged.keys())
    .map((id) => merged.get(id)!)
    .filter(Boolean);
}

export function formatPlatformBucketTooltip(m: AggregatedPlatformMetrics): string {
  const meta = getPlatformUiMeta(m.platformId);
  const parts = [tr(`${meta.label} 待首发 ${m.publishNewCount} 篇`, `${meta.label} ${m.publishNewCount} queued`)];
  if (m.autoScheduled > 0) parts.push(tr(`自动 ${m.autoScheduled}`, `${m.autoScheduled} auto`));
  if (m.cooldownFrozen > 0) parts.push(tr(`冷静期 ${m.cooldownFrozen}`, `${m.cooldownFrozen} cooldown`));
  if (m.awaitingOwner > 0) parts.push(tr(`未放行 ${m.awaitingOwner}`, `${m.awaitingOwner} unapproved`));
  if (m.held > 0) parts.push(tr(`暂扣 ${m.held}`, `${m.held} held`));
  if (m.platformStandby > 0) parts.push(tr(`待绑定 ${m.platformStandby}`, `${m.platformStandby} standby`));
  return parts.join(" · ");
}

export function inferSeriesPlatform(
  targetPlatform: string | null | undefined,
  seriesId: string | null | undefined,
  fallbackPlatform: string | null | undefined,
): string {
  if (targetPlatform && targetPlatform.trim()) return normalizePlatformId(targetPlatform);
  const sid = String(seriesId || "").toLowerCase();
  if (sid === "bilibili-longform" || sid.startsWith("bilibili-")) return "bilibili";
  if (fallbackPlatform && fallbackPlatform.trim()) return normalizePlatformId(fallbackPlatform);
  return "xiaohongshu";
}

export function inferSchedulePlatform(
  explicitPlatform: string | null | undefined,
  hintText: string | null | undefined,
): string {
  if (explicitPlatform && explicitPlatform.trim()) return normalizePlatformId(explicitPlatform);
  const s = String(hintText || "").toLowerCase();
  if (s.includes("bilibili") || s.includes("b站")) return "bilibili";
  if (s.includes("wechat_channels") || s.includes("视频号")) return "wechat_channels";
  if (s.includes("youtube")) return "youtube";
  if (s.includes("douyin") || s.includes("抖音")) return "douyin";
  return "xiaohongshu";
}

export function resolveXhsHoldLabel(
  wInfo:
    | {
        unlock_state?: string | null;
        cooldown_publish_until?: string | null;
        effective_unlock_date?: string | null;
        target_unlock_date?: string | null;
      }
    | undefined,
): string {
  if (!wInfo) return "";
  const uState = wInfo.unlock_state;
  if (uState === "cooldown_frozen") {
    const coolThru = String(wInfo.cooldown_publish_until || "").slice(5, 10);
    return coolThru ? tr(`冷静至 ${coolThru}`, `thru ${coolThru}`) : tr("冷静冻结", "cooldown");
  }
  if (uState === "warmup_locked") {
    const effDate = String(wInfo.effective_unlock_date || wInfo.target_unlock_date || "").slice(5, 10);
    return effDate ? tr(`${effDate} 解锁`, `opens ${effDate}`) : tr("养号静默", "warm-up");
  }
  return "";
}
