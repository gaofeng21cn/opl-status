import type { AutoCastV3DashboardSnapshot, AutoCastV3PublishHold } from "../../src/types.ts";
import { esc } from "../shared/format.ts";
import { getUiLocale, tr } from "../shared/i18n.ts";
import {
  DEFAULT_LOOPBACK_CONSOLE_URL,
  readLocalReviewConsoleBaseUrl,
} from "../shared/local-review-console.ts";

const CJK_RE = /[\u4e00-\u9fff]/;

export function sanitizeHoldCopyForLocale(raw: string | null | undefined, fallbackAscii: string): string {
  const clean = typeof raw === "string" ? raw.trim() : "";
  if (!clean) return fallbackAscii;
  if (getUiLocale() === "en" && CJK_RE.test(clean)) {
    return fallbackAscii;
  }
  return clean;
}

export function getActivePublishHolds(v3: AutoCastV3DashboardSnapshot | null | undefined): AutoCastV3PublishHold[] {
  if (!v3 || !Array.isArray(v3.active_holds)) return [];
  return v3.active_holds.filter((h) => h && (h.state === "active" || h.state === "canary"));
}

export function isV3MaintenancePauseActive(v3: AutoCastV3DashboardSnapshot | null | undefined): boolean {
  if (!v3) return false;
  if (v3.view_model?.maintenance_pause_active === true) return true;
  return getActivePublishHolds(v3).some((h) => Boolean(h.pause_production));
}

export function resolveHeldLivePendingCount(v3: AutoCastV3DashboardSnapshot | null | undefined): number {
  if (!v3) return 0;
  const raw =
    v3.held_live_pending_count ??
    v3.view_model?.held_live_pending_count ??
    v3.conservation_check?.held_live_pending_count ??
    v3.queue_depth?.held_live_pending_count ??
    0;
  return Math.max(0, Number(raw || 0));
}

export function buildLocalReviewSettingsPanelHtml(isOpen: boolean): string {
  if (!isOpen) return "";
  const currentUrl = readLocalReviewConsoleBaseUrl() || "";
  const isConfigured = Boolean(currentUrl);
  return `
    <section class="section-card ac-review-settings-card" style="margin-bottom:14px" role="region" aria-label="${esc(tr("零隐私本地审片台深链设置", "Zero-Privacy Local Review Console Settings"))}">
      <div class="section-head">
        <div>
          <h2>${esc(tr("本地审片台深链设置（仅保存在当前浏览器）", "Local Review Console Deep-Link (Browser-Only)"))}</h2>
          <p class="region-subtitle" style="margin:2px 0 0">${esc(
            tr(
              "审片台地址仅写入当前浏览器的 localStorage，绝不上传云端或暴露给其他访客。配置后点击单集即可在新标签页打开回环审片台或唤起 OPL Fleet Bridge 本地定位。",
              "Saved strictly in your browser localStorage and never uploaded to the server or shown to visitors. Enables one-click new-tab review and OPL Fleet Bridge Finder reveal.",
            ),
          )}</p>
        </div>
        <span class="badge ${isConfigured ? "badge-ok" : "badge-neutral"}">${esc(
          isConfigured ? tr("本机已启用", "Configured Locally") : tr("未配置（对外隐藏深链）", "Unconfigured (Links Hidden)"),
        )}</span>
      </div>
      <div class="ac-review-settings-form">
        <input
          type="url"
          id="ac-local-console-url-input"
          class="ac-search-input ac-review-url-input mono"
          placeholder="${esc(DEFAULT_LOOPBACK_CONSOLE_URL)}"
          value="${esc(currentUrl)}"
          aria-label="${esc(tr("本地审片台基址 URL", "Local Review Console Base URL"))}"
        />
        <div class="ac-review-settings-actions">
          <button type="button" id="ac-fill-loopback-console-btn" class="btn btn-sm">${esc(tr("填入本机 :18950", "Use Loopback :18950"))}</button>
          <button type="button" id="ac-save-console-url-btn" class="btn btn-sm btn-toggle-active">${esc(tr("保存至浏览器", "Save in Browser"))}</button>
          ${
            isConfigured
              ? `<button type="button" id="ac-clear-console-url-btn" class="btn btn-sm">${esc(tr("清除并隐藏入口", "Clear & Hide Links"))}</button>`
              : ""
          }
          <button type="button" id="ac-close-review-settings-btn" class="btn btn-sm">${esc(tr("收起", "Close"))}</button>
        </div>
      </div>
    </section>
  `;
}

export function buildPublishHoldsBannerHtml(v3: AutoCastV3DashboardSnapshot | null | undefined): string {
  if (!v3) return "";
  const activeHolds = getActivePublishHolds(v3);
  const heldCount = resolveHeldLivePendingCount(v3);
  const pauseActive = isV3MaintenancePauseActive(v3);
  if (activeHolds.length === 0 && heldCount === 0 && !pauseActive) return "";

  const totalLivePending = Math.max(
    0,
    Number(
      v3.view_model?.conservation?.live_pending ??
        v3.conservation_check?.live_pending_count ??
        v3.queue_depth?.live_pending ??
        0,
    ),
  );
  const releasableCount = Math.max(0, totalLivePending - heldCount);
  const configuredConsoleBase = readLocalReviewConsoleBaseUrl();
  const consoleHomeActionHtml = configuredConsoleBase
    ? `<a class="btn btn-sm ac-review-deeplink-btn" href="${esc(configuredConsoleBase)}" target="_blank" rel="noopener noreferrer" data-ac-console-home="1">${esc(tr("打开本地审片台 ↗", "Open Review Console ↗"))}</a>`
    : "";

  const headline = pauseActive
    ? tr(
        `维护暂停与发布暂扣生效中 · 主动暂扣 ${heldCount} 集`,
        `Maintenance Pause & Publish Hold Active · ${heldCount} Held`,
      )
    : tr(
        `发布暂扣门禁（Hold）生效中 · 已暂扣 ${heldCount} 集`,
        `Publish Holds Active · ${heldCount} Episode(s) Held`,
      );
  const subline = pauseActive
    ? tr(
        `计划内停产/审片保护已启用（零落盘不会误报退化告警） · 当前平台待同步共 ${totalLivePending} 集：可发布待同步 ${releasableCount} 集 · 已暂扣（Hold）${heldCount} 集`,
        `Planned production pause active (zero-throughput alert noise suppressed) · Live pending ${totalLivePending}: Releasable ${releasableCount} · Held ${heldCount}`,
      )
    : tr(
        `当前平台待同步共 ${totalLivePending} 集：可发布待同步 ${releasableCount} 集 · 已暂扣（Hold）${heldCount} 集`,
        `Live pending ${totalLivePending}: Releasable ${releasableCount} · Held ${heldCount}`,
      );

  const holdRowsHtml = activeHolds
    .map((h) => {
      const safeTitle = sanitizeHoldCopyForLocale(h.title, h.hold_id);
      const safeReason = sanitizeHoldCopyForLocale(h.reason, "");
      const isCanary = h.state === "canary";
      const stateBadge = isCanary
        ? `<span class="ac-hold-state-pill is-canary">${esc(tr(`金丝雀放行 (${h.canary_limit || h.canary_episode_keys?.length || 0})`, `CANARY (${h.canary_limit || h.canary_episode_keys?.length || 0})`))}</span>`
        : `<span class="ac-hold-state-pill is-active">${esc(tr("暂扣生效", "ACTIVE HOLD"))}</span>`;
      const pauseBadge = h.pause_production
        ? `<span class="ac-hold-state-pill is-pause">${esc(tr("联动停产", "PAUSE PROD"))}</span>`
        : "";
      const matchedPending = Number(h.matched_live_pending_count ?? 0);
      const matchedTotal = Number(h.matched_episode_count ?? 0);
      const countsLabel =
        matchedTotal > 0 || matchedPending > 0
          ? tr(
              `拦截待发 ${matchedPending} 集 / 覆盖 ${matchedTotal} 集`,
              `${matchedPending} pending / ${matchedTotal} matched`,
            )
          : "";
      return `
        <div class="ac-hold-item" data-hold-id="${esc(h.hold_id)}">
          <div class="ac-hold-item-main">
            ${stateBadge}
            ${pauseBadge}
            <strong class="ac-hold-item-title">${esc(safeTitle)}</strong>
            <code class="ac-hold-item-id mono">${esc(h.hold_id)}</code>
            ${safeReason && safeReason !== safeTitle ? `<span class="ac-hold-item-reason">${esc(safeReason)}</span>` : ""}
          </div>
          ${countsLabel ? `<span class="ac-hold-item-counts tabular">${esc(countsLabel)}</span>` : ""}
        </div>
      `;
    })
    .join("");

  return `
    <section class="section-card ac-holds-banner-card ${pauseActive ? "is-maintenance-pause" : ""}" style="margin-bottom:14px" role="region" aria-label="${esc(tr("发布暂扣与维护状态", "Publish Holds & Maintenance Status"))}">
      <div class="ac-holds-banner-head">
        <div>
          <h2 class="ac-holds-banner-title">${esc(headline)}</h2>
          <p class="region-subtitle" style="margin:2px 0 0">${esc(subline)}</p>
        </div>
        <div class="ac-holds-banner-badges tabular">
          <span class="badge badge-ok">${esc(tr(`可发布待同步 ${releasableCount}`, `Releasable ${releasableCount}`))}</span>
          <span class="badge badge-warn">${esc(tr(`已暂扣 Hold ${heldCount}`, `Held ${heldCount}`))}</span>
          ${consoleHomeActionHtml}
        </div>
      </div>
      ${holdRowsHtml ? `<div class="ac-holds-list">${holdRowsHtml}</div>` : ""}
    </section>
  `;
}
