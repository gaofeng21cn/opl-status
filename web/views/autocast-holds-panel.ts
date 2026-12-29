import type { AutoCastV3DashboardSnapshot, AutoCastV3PublishHold } from "../../src/types.ts";
import { esc } from "../shared/format.ts";
import { getUiLocale, tr } from "../shared/i18n.ts";
import {
  DEFAULT_LOOPBACK_CONSOLE_URL,
  readLocalReviewConsoleBaseUrl,
} from "../shared/local-review-console.ts";

const CJK_RE = /[\u4e00-\u9fff]/;

function mapLangRouteLabel(code: string): string {
  switch (code.toLowerCase()) {
    case "yue":
      return tr("粤语", "Cantonese");
    case "en":
      return tr("英语", "English");
    case "polyglot":
      return tr("多语混讲", "Multilingual");
    case "zh_mandarin":
      return tr("普通话", "Mandarin");
    default:
      return tr("小语种/外语", "Other foreign languages");
  }
}

function mapStyleIdLabel(styleId: string): string {
  switch (styleId.toLowerCase()) {
    case "puppet_theatre":
      return tr("木偶剧", "Puppet Theatre");
    case "papercut_theatre":
      return tr("剪纸剧场", "Papercut Theatre");
    case "freeform_canvas":
      return tr("自由画布", "Freeform Canvas");
    case "clinician_explainer":
      return tr("专业讲解", "Explainer");
    case "image_carousel":
      return tr("图文轮播", "Image Carousel");
    default:
      return tr("指定视觉风格", "Visual cohort");
  }
}

export interface HumanizedHoldSummary {
  title: string;
  scopeSummary: string;
  impactPillText: string;
  impactPillClass: "is-active" | "is-canary" | "is-pause" | "is-rebuilding";
  recoveryText: string;
  isGlobalScope: boolean;
  techScopeSummary: string;
}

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

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => String(item ?? "").trim()).filter(Boolean);
}

function isGlobalEmptyScope(scope: Record<string, unknown> | undefined | null): boolean {
  return !scope || typeof scope !== "object" || Object.keys(scope).length === 0;
}

function scrubInternalTokens(raw: string): string {
  return raw
    .replace(/defense-in-depth\s*:?/gi, "")
    .replace(/\bPR\s*#?\d+\b/gi, "")
    .replace(/\bTrack\s*\d+\b/gi, "")
    .replace(/\bhold-[a-z0-9-]+\b/gi, "")
    .replace(/\b[a-z0-9]+_[a-z0-9_]+\b/gi, "")
    .replace(/\bv?\d+\.\d+\.\d+\b/g, "")
    .replace(/[（(][^）)]*\d+\s*\u96c6[）)]/g, "")
    .replace(/[·•\-—:\s]+$/g, "")
    .replace(/^[·•\-—:\s]+/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function formatScopeForTechDrawer(scope: Record<string, unknown> | undefined | null): string {
  if (isGlobalEmptyScope(scope)) return "global (*)";
  const entries = Object.entries(scope as Record<string, unknown>)
    .map(([k, v]) => {
      if (Array.isArray(v)) {
        const items = v.map((x) => String(x)).filter(Boolean);
        if (items.length > 4) return `${k}=[${items.length} items]`;
        return `${k}=[${items.join(", ")}]`;
      }
      if (v === null || v === undefined || v === "") return "";
      return `${k}=${String(v)}`;
    })
    .filter(Boolean);
  return entries.length ? entries.join(" · ") : "global (*)";
}

function describeHoldForHumans(h: AutoCastV3PublishHold): HumanizedHoldSummary {
  const locale = getUiLocale();
  const isEn = locale === "en";
  const scope = h.scope && typeof h.scope === "object" ? h.scope : {};
  const isGlobalScope = isGlobalEmptyScope(scope);
  const rawTitle = String(h.title || "");
  const rawReason = String(h.reason || "");
  const combinedRaw = `${rawTitle} ${rawReason}`.toLowerCase();

  const langRoutes = asStringArray(scope.lang_routes);
  const ttsBackends = asStringArray(scope.tts_backends);
  const styleIds = asStringArray(scope.style_ids);
  const hasEngineRevGate = Boolean(scope.min_video_engine_rev || scope.min_audio_engine_rev);
  const hasBuiltBeforeGate = Boolean(scope.built_before);
  const isMissingPreprodAsset =
    combinedRaw.includes("director pack") ||
    combinedRaw.includes("导演包") ||
    combinedRaw.includes("stage 1") ||
    combinedRaw.includes("stage1");
  const isAutoCampaignHold = Boolean(h.auto_created_by) || h.hold_id.startsWith("hold-auto-");

  let title = "";
  let scopeSummary = "";

  if (isGlobalScope) {
    title = tr("全局发布紧急暂停", "Global Release Freeze");
    scopeSummary = tr("涉及：全部待发与更新队列", "Scope: All outgoing releases and updates");
  } else if (langRoutes.length > 0) {
    const mapped = Array.from(new Set(langRoutes.map((code) => mapLangRouteLabel(code))));
    title = tr("多语与外语配音质检保护", "Multilingual Voice Quality Hold");
    scopeSummary = tr(`涉及：${mapped.join("、")}`, `Scope: ${mapped.join(", ")}`);
  } else if (ttsBackends.length > 0) {
    title = tr("多语配音合成通道保护", "Voice Synthesis Backend Protection");
    scopeSummary = tr("涉及：多语配音合成通道相关剧集", "Scope: Episodes routed through protected voice synthesis backend");
  } else if (styleIds.length > 0) {
    const mappedStyles = Array.from(new Set(styleIds.map((sid) => mapStyleIdLabel(sid))));
    if (styleIds.includes("puppet_theatre")) {
      title = tr("木偶剧动画升级保护", "Puppet Animation Upgrade Hold");
      scopeSummary = tr("涉及：木偶剧与连环画风格剧集", "Scope: Puppet & storyboard-style episodes");
    } else {
      title = tr(
        `${mappedStyles.join(" / ")} 视觉质量保护`,
        `${mappedStyles.join(" / ")} Visual Quality Hold`,
      );
      scopeSummary = tr(`涉及：${mappedStyles.join("、")}`, `Scope: ${mappedStyles.join(", ")}`);
    }
  } else if (isMissingPreprodAsset) {
    title = tr("等待前序分镜与导演素材", "Awaiting Pre-production Director Assets");
    scopeSummary = tr("涉及：未封库的指定制作批次", "Scope: Unsealed production batch");
  } else if (isAutoCampaignHold) {
    title = tr("暂停制作批次联动保护", "Paused Batch Hold");
    scopeSummary = tr("涉及：联动暂停的专项制作批次", "Scope: Linked paused production batch");
  } else {
    const scrubbed = scrubInternalTokens(rawTitle);
    const fallbackTitle = tr("专项质量保护", "Quality Protection Hold");
    if (isEn) {
      title = scrubbed && !CJK_RE.test(scrubbed) ? scrubbed : fallbackTitle;
    } else {
      title = scrubbed || fallbackTitle;
    }
  }

  let impactPillText = "";
  let impactPillClass: HumanizedHoldSummary["impactPillClass"] = "is-active";
  if (h.state === "canary") {
    const canaryN = h.canary_limit || h.canary_episode_keys?.length || 0;
    impactPillText = tr(`金丝雀抽检中（放行 ${canaryN} 集）`, `Canary Review (${canaryN})`);
    impactPillClass = "is-canary";
  } else if (h.pause_production) {
    impactPillText = tr("暂停生产与发布", "Prod & Publish Paused");
    impactPillClass = "is-pause";
  } else {
    impactPillText = tr("生产正常重制 · 仅暂缓发布", "Rebuilding · Publish Held");
    impactPillClass = "is-rebuilding";
  }

  let recoveryText = "";
  if (hasEngineRevGate) {
    recoveryText = tr(
      "解除条件：新版引擎重制达标后自动放行，或审片通过后手动解除",
      "Releases automatically once rebuilt on upgraded engine, or via review sign-off",
    );
  } else if (hasBuiltBeforeGate) {
    recoveryText = tr(
      "解除条件：重制完成的新片自动越过闸门放行",
      "Newly rebuilt episodes pass the gate automatically",
    );
  } else if (h.state === "canary") {
    recoveryText = tr(
      "解除条件：抽检样片确认无误后一键全量放行",
      "Full release once canary samples pass review",
    );
  } else if (isMissingPreprodAsset) {
    recoveryText = tr(
      "解除条件：补齐前序分镜素材包后恢复生产",
      "Resumes production once pre-production assets are ready",
    );
  } else if (h.pause_production) {
    recoveryText = tr(
      "解除条件：专项调优并验收通过后解除",
      "Lifted after tuning and review sign-off",
    );
  } else {
    recoveryText = tr(
      "解除条件：审片确认达标后解除",
      "Lifted after review sign-off",
    );
  }

  return {
    title,
    scopeSummary,
    impactPillText,
    impactPillClass,
    recoveryText,
    isGlobalScope,
    techScopeSummary: formatScopeForTechDrawer(scope),
  };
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

export function buildQuietGuardrailChipHtml(v3: AutoCastV3DashboardSnapshot | null | undefined): string {
  if (!v3) return "";
  const activeHolds = getActivePublishHolds(v3);
  if (activeHolds.length === 0) return "";
  const heldCount = resolveHeldLivePendingCount(v3);
  const pausedVaultPending = Math.max(0, Number(v3.queue_depth?.paused_vault_pending ?? 0));
  const isGlobalFreeze = activeHolds.some((h) => isGlobalEmptyScope(h.scope));
  if (isGlobalFreeze || heldCount > 0 || pausedVaultPending > 0) return "";
  const tipLines = activeHolds.map((h) => {
    const desc = describeHoldForHumans(h);
    return `${desc.title} · ${desc.impactPillText}`;
  });
  return `<span class="ac-arch-chip is-healthy tabular" data-ac-quiet-guardrail="1" title="${esc(tipLines.join(" | "))}">${esc(
    tr(`护栏值守 · 0 拦截`, `Guardrails · 0 Held`),
  )}</span>`;
}

export function buildPublishHoldsBannerHtml(v3: AutoCastV3DashboardSnapshot | null | undefined): string {
  if (!v3) return "";
  const activeHolds = getActivePublishHolds(v3);
  const heldCount = resolveHeldLivePendingCount(v3);
  const pausedVaultPending = Math.max(0, Number(v3.queue_depth?.paused_vault_pending ?? 0));
  const isGlobalFreezeScope = activeHolds.some((h) => isGlobalEmptyScope(h.scope));
  if (!isGlobalFreezeScope && heldCount === 0 && pausedVaultPending === 0) return "";
  const pauseActive = isV3MaintenancePauseActive(v3);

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
  const releasablePct = totalLivePending > 0 ? Math.round((releasableCount / totalLivePending) * 100) : 0;
  const heldPct = totalLivePending > 0 ? Math.max(0, 100 - releasablePct) : 0;
  const isGlobalFreeze =
    activeHolds.some((h) => isGlobalEmptyScope(h.scope)) ||
    (totalLivePending > 0 && releasableCount === 0 && heldCount > 0);
  const isProductionActive =
    Number(v3.queue_depth?.active_leases ?? 0) > 0 ||
    v3.view_model?.runner_state === "running" ||
    (Number(v3.queue_depth?.runnable_vault_pending ?? 0) > 0 && !isGlobalFreeze);

  const configuredConsoleBase = readLocalReviewConsoleBaseUrl();
  const consoleHomeActionHtml = configuredConsoleBase
    ? `<a class="btn btn-sm ac-review-deeplink-btn" href="${esc(configuredConsoleBase)}" target="_blank" rel="noopener noreferrer" data-ac-console-home="1">${esc(tr("打开本地审片台 ↗", "Open Review Console ↗"))}</a>`
    : "";

  let headline = "";
  let subline = "";
  if (isGlobalFreeze) {
    headline = tr(
      `发布已全面暂停 · 暂扣 ${heldCount} 集待审`,
      `Publishing Frozen · ${heldCount} Episode(s) Held`,
    );
    subline = tr(
      "全部待发与更新任务已冻结，待核验或解除后恢复外发。",
      "All outgoing releases and updates are paused until reviewed or released.",
    );
  } else if (heldCount > 0) {
    headline = tr(
      `发布质量护栏生效中 · ${releasableCount} 集正常排期，${heldCount} 集暂缓外发`,
      `Release Guardrails Active · ${releasableCount} Ready, ${heldCount} Held`,
    );
    subline = tr(
      `${isProductionActive ? "主力产线与常规发布均正常运转；" : ""}仅命中专项质量规则的剧集被自动拦截，其余队列不受影响。`,
      `${isProductionActive ? "Mainline production and standard publishing continue normally; " : ""}only cohorts matching active quality rules are held back.`,
    );
  } else {
    headline = tr(
      "部分制作批次等待前序素材 · 外发通道正常",
      "Selected Production Batches Waiting · Publishing Normal",
    );
    subline = tr(
      "当前无待发剧集被拦截；仅未封库的指定批次暂停制作，等待前序素材或调优完成。",
      "No pending releases are blocked; only specific unsealed production batches are paused.",
    );
  }

  const describedHolds = activeHolds.map((h) => ({
    raw: h,
    human: describeHoldForHumans(h),
    matchedPending: Math.max(0, Number(h.matched_live_pending_count ?? 0)),
    matchedTotal: Math.max(0, Number(h.matched_episode_count ?? 0)),
  }));

  const publishBlockingHolds = describedHolds
    .filter((item) => item.matchedPending > 0 || item.human.isGlobalScope)
    .sort((a, b) => b.matchedPending - a.matchedPending);
  const productionOnlyHolds = describedHolds.filter(
    (item) => item.matchedPending === 0 && !item.human.isGlobalScope,
  );

  const sumRulePending = publishBlockingHolds.reduce((acc, item) => acc + item.matchedPending, 0);
  const hasOverlap = sumRulePending > heldCount && heldCount > 0;

  const progressRowHtml =
    totalLivePending > 0
      ? `
        <div class="ac-holds-progress-row">
          <div class="ac-holds-progress-meta tabular">
            <span class="ac-holds-progress-ready">${esc(tr(`可正常发布 ${releasableCount} 集（${releasablePct}%）`, `Ready ${releasableCount} (${releasablePct}%)`))}</span>
            <span class="ac-holds-progress-held">${esc(tr(`质量暂缓 ${heldCount} 集（${heldPct}%）`, `Held ${heldCount} (${heldPct}%)`))}</span>
          </div>
          <progress class="ac-holds-progress" value="${releasableCount}" max="${totalLivePending}" aria-label="${esc(tr(`可正常发布占比 ${releasablePct}%`, `Releasable share ${releasablePct}%`))}"></progress>
        </div>
      `
      : "";

  const primaryListHtml = publishBlockingHolds
    .map(({ raw, human, matchedPending, matchedTotal }) => {
      const reviewQuickLink = configuredConsoleBase
        ? `<a class="ac-hold-console-link" href="${esc(configuredConsoleBase)}" target="_blank" rel="noopener noreferrer">${esc(tr("审片 ↗", "Review ↗"))}</a>`
        : "";
      const scopeFoot =
        matchedTotal > matchedPending
          ? `<span class="ac-hold-item-scope-count tabular">${esc(tr(`覆盖片库 ${matchedTotal} 集`, `${matchedTotal} in scope`))}</span>`
          : "";
      return `
        <div class="ac-hold-item" data-hold-cohort="${esc(human.impactPillClass)}">
          <div class="ac-hold-item-body">
            <div class="ac-hold-item-top">
              <strong class="ac-hold-item-title">${esc(human.title)}</strong>
              <span class="ac-hold-state-pill ${human.impactPillClass}">${esc(human.impactPillText)}</span>
              ${human.scopeSummary ? `<span class="ac-hold-item-scope">${esc(human.scopeSummary)}</span>` : ""}
            </div>
            <div class="ac-hold-item-recovery">${esc(human.recoveryText)}</div>
          </div>
          <div class="ac-hold-item-metric">
            <span class="ac-hold-item-held-count tabular">${esc(tr(`暂缓发布 ${matchedPending} 集`, `Holding ${matchedPending} pending`))}</span>
            <div class="ac-hold-item-metric-sub">
              ${scopeFoot}
              ${reviewQuickLink}
            </div>
          </div>
        </div>
      `;
    })
    .join("");

  const overlapNoteHtml = hasOverlap
    ? `<p class="ac-holds-overlap-note">${esc(
        tr(
          `注：部分剧集同时命中多项保护规则，上方汇总 ${heldCount} 集已自动去重。`,
          `Note: Some episodes match multiple rules; the ${heldCount} held total above is deduplicated.`,
        ),
      )}</p>`
    : "";

  const prereqDetailsHtml =
    productionOnlyHolds.length > 0
      ? `
        <details class="ac-holds-disclosure ac-holds-prereq-details">
          <summary class="ac-holds-disclosure-summary">${esc(
            tr(
              `制作前序等待（${productionOnlyHolds.length} 项 · 暂不影响发布）`,
              `Production Pre-requisite Waits (${productionOnlyHolds.length} · 0 publish impact)`,
            ),
          )}</summary>
          <div class="ac-holds-disclosure-body">
            ${productionOnlyHolds
              .map(
                ({ human, matchedTotal }) => `
                  <div class="ac-hold-subitem">
                    <div class="ac-hold-subitem-main">
                      <span class="ac-hold-subitem-title">${esc(human.title)}</span>
                      <span class="ac-hold-subitem-recovery">${esc(human.recoveryText)}</span>
                    </div>
                    <span class="ac-hold-item-scope-count tabular">${esc(tr(`覆盖 ${matchedTotal} 集`, `${matchedTotal} matched`))}</span>
                  </div>
                `,
              )
              .join("")}
          </div>
        </details>
      `
      : "";

  const techDetailsHtml =
    activeHolds.length > 0
      ? `
        <details class="ac-holds-disclosure ac-holds-tech-details">
          <summary class="ac-holds-disclosure-summary">${esc(
            tr(
              `查看工程规则明细（${activeHolds.length} 条）`,
              `Technical Rule Details (${activeHolds.length})`,
            ),
          )}</summary>
          <div class="ac-holds-disclosure-body">
            ${describedHolds
              .map(({ raw, human, matchedPending, matchedTotal }) => {
                const safeReason = sanitizeHoldCopyForLocale(raw.reason, "—");
                return `
                  <div class="ac-hold-tech-row">
                    <div class="ac-hold-tech-head">
                      <code class="ac-hold-item-id mono">${esc(raw.hold_id)}</code>
                      <span class="ac-hold-tech-meta tabular">${esc(tr(`待发 ${matchedPending} / 覆盖 ${matchedTotal}`, `pending ${matchedPending} / matched ${matchedTotal}`))}</span>
                    </div>
                    <div class="ac-hold-tech-scope mono">${esc(human.techScopeSummary)}</div>
                    ${safeReason && safeReason !== "—" ? `<div class="ac-hold-tech-reason">${esc(safeReason)}</div>` : ""}
                  </div>
                `;
              })
              .join("")}
          </div>
        </details>
      `
      : "";

  return `
    <section class="section-card ac-holds-banner-card ${isGlobalFreeze ? "is-global-freeze" : pauseActive ? "is-maintenance-pause" : ""}" style="margin-bottom:14px" role="region" aria-label="${esc(tr("发布质量护栏与暂扣状态", "Publish Guardrails & Hold Status"))}">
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
      ${progressRowHtml}
      ${primaryListHtml ? `<div class="ac-holds-list ac-holds-primary-list">${primaryListHtml}</div>` : ""}
      ${overlapNoteHtml}
      ${prereqDetailsHtml}
      ${techDetailsHtml}
    </section>
  `;
}
