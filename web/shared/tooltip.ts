import { esc, infraStateLabel, stateLabel } from "./format.ts";
import { pickLocale, tr } from "./i18n.ts";
import type { StatusResponse } from "./types.ts";

function positionTooltip(tooltipEl: HTMLElement, target: HTMLElement): void {
  const rect = target.getBoundingClientRect();
  const tipRect = tooltipEl.getBoundingClientRect();
  const left = Math.max(
    8,
    Math.min(window.innerWidth - tipRect.width - 8, rect.left + rect.width / 2 - tipRect.width / 2),
  );
  const top = rect.top > tipRect.height + 16 ? rect.top - tipRect.height - 8 : rect.bottom + 8;
  tooltipEl.style.left = `${left}px`;
  tooltipEl.style.top = `${top}px`;
}

function renderInfoTooltipHtml(target: HTMLElement): string | null {
  const body = (target.dataset.tipBody || "").trim();
  if (!body) return null;
  const title = (target.dataset.tipTitle || "").trim();
  const lines = body
    .split("\n")
    .map((ln) => ln.trim())
    .filter(Boolean);
  if (lines.length === 0) return null;
  const bodyHtml =
    lines.length === 1
      ? `<div class="tip-body">${esc(lines[0]!)}</div>`
      : `<ul class="tip-list">${lines.map((ln) => `<li>${esc(ln)}</li>`).join("")}</ul>`;
  return `${title ? `<div class="tip-title">${esc(title)}</div>` : ""}${bodyHtml}`;
}

export function initTooltipController(
  tooltipEl: HTMLElement,
  getCurrentData: () => StatusResponse | null,
): { hide: () => void } {
  let activeTarget: HTMLElement | null = null;
  let pinnedByClick = false;
  let lastShownAt = 0;

  const hide = (): void => {
    activeTarget = null;
    pinnedByClick = false;
    tooltipEl.hidden = true;
    tooltipEl.classList.remove("is-info-tip");
  };

  const show = (target: HTMLElement, pinned = false): void => {
    const infoHtml = renderInfoTooltipHtml(target);
    if (infoHtml) {
      tooltipEl.classList.add("is-info-tip");
      tooltipEl.innerHTML = infoHtml;
      activeTarget = target;
      pinnedByClick = pinned;
      lastShownAt = Date.now();
      tooltipEl.hidden = false;
      positionTooltip(tooltipEl, target);
      return;
    }

    tooltipEl.classList.remove("is-info-tip");
    const data = getCurrentData();
    if (!data) return;

    const homeDay = target.dataset.homeDay;
    if (homeDay && data.homeInfra) {
      const h = data.homeInfra.history.find((x) => x.dayUtc === homeDay);
      const st = (target.dataset.state ?? "unknown") as Parameters<typeof infraStateLabel>[0];
      const summaryText =
        h && h.totalTicks > 0
          ? tr(
              `正常 ${h.okTicks}/${h.totalTicks} · 波动 ${h.degradedTicks} · 失联 ${h.offlineTicks}`,
              `OK ${h.okTicks}/${h.totalTicks} · Degraded ${h.degradedTicks} · Offline ${h.offlineTicks}`,
            )
          : tr("当日暂无心跳记录", "No heartbeat ticks recorded");
      tooltipEl.innerHTML = `
        <div class="tip-title">${esc(tr("私有基础设施心跳", "Private Infrastructure Heartbeat"))}</div>
        <div class="tip-row"><span>${esc(tr("统计日期", "Date"))}</span><span class="mono">${esc(homeDay)} (UTC)</span></div>
        <div class="tip-row"><span>${esc(tr("当日定级", "Daily State"))}</span><strong>${esc(infraStateLabel(st))}</strong></div>
        <div class="tip-foot">${esc(summaryText)}</div>
      `;
      activeTarget = target;
      pinnedByClick = pinned;
      lastShownAt = Date.now();
      tooltipEl.hidden = false;
      positionTooltip(tooltipEl, target);
      return;
    }

    const svcId = target.dataset.svc;
    const idx = Number(target.dataset.dayIdx);
    const svc = data.services.find((s) => s.id === svcId);
    const day = svc?.bars[idx];
    if (!svc || !day) return;

    const isUnmonitored = target.dataset.state === "unmonitored";
    const stateText = isUnmonitored
      ? tr("尚未接入监测", "Prior to monitoring")
      : `${stateLabel(day.state, svc.optional, svc.kind)}${
          day.uptimePct !== null ? ` (${day.uptimePct.toFixed(2)}%)` : ""
        }`;

    tooltipEl.innerHTML = `
      <div class="tip-title">${esc(pickLocale(svc.name, svc.nameEn))}</div>
      <div class="tip-row"><span>${esc(tr("统计日期", "Date"))}</span><span class="mono">${esc(day.dayUtc)} (UTC)</span></div>
      <div class="tip-row"><span>${esc(tr("当日状态", "Status"))}</span><strong>${esc(stateText)}</strong></div>
      ${
        isUnmonitored
          ? `<div class="tip-foot">${esc(tr("该自然日早于此服务首次接入探针的建档时间", "Predates initial probe onboarding for this service"))}</div>`
          : `<div class="tip-row"><span>${esc(tr("成功探测", "Successful Probes"))}</span><span class="tabular">${day.okChecks} / ${day.totalChecks}${esc(tr(" 次", ""))}</span></div>`
      }
      ${
        !isUnmonitored && day.totalChecks > 0 && day.avgLatencyMs > 0
          ? `<div class="tip-row"><span>${esc(tr("响应延迟", "Latency"))}</span><span class="tabular">${esc(tr(`均值 ${day.avgLatencyMs} ms · 峰值 ${day.maxLatencyMs} ms`, `Avg ${day.avgLatencyMs} ms · Max ${day.maxLatencyMs} ms`))}</span></div>`
          : ""
      }
    `;
    activeTarget = target;
    pinnedByClick = pinned;
    lastShownAt = Date.now();
    tooltipEl.hidden = false;
    positionTooltip(tooltipEl, target);
  };

  const TIP_SELECTOR = "[data-tip-body], .bar-cell";

  document.addEventListener("mouseover", (e) => {
    const el = (e.target as HTMLElement | null)?.closest<HTMLElement>(TIP_SELECTOR);
    if (el && (!pinnedByClick || el !== activeTarget)) show(el, false);
  });
  document.addEventListener("mouseout", (e) => {
    if (pinnedByClick) return;
    const el = (e.target as HTMLElement | null)?.closest<HTMLElement>(TIP_SELECTOR);
    if (!el || el !== activeTarget) return;
    const rel = e.relatedTarget as Node | null;
    if (rel && el.contains(rel)) return;
    hide();
  });
  document.addEventListener("click", (e) => {
    const infoBtn = (e.target as HTMLElement | null)?.closest<HTMLElement>(".ac-info-btn[data-tip-body]");
    if (infoBtn) {
      e.preventDefault();
      e.stopPropagation();
      if (pinnedByClick && activeTarget === infoBtn && !tooltipEl.hidden) {
        hide();
      } else {
        show(infoBtn, true);
      }
      return;
    }
    const bar = (e.target as HTMLElement | null)?.closest<HTMLElement>(".bar-cell");
    if (bar) {
      show(bar, true);
      return;
    }
    if (!tooltipEl.hidden) hide();
  });
  document.addEventListener(
    "pointerdown",
    (e) => {
      if (tooltipEl.hidden) return;
      const el = (e.target as HTMLElement | null)?.closest<HTMLElement>(".ac-info-btn[data-tip-body], .bar-cell");
      if (!el) hide();
    },
    { passive: true },
  );
  document.addEventListener("focusin", (e) => {
    const el = (e.target as HTMLElement | null)?.closest<HTMLElement>(TIP_SELECTOR);
    if (el && !pinnedByClick) show(el, false);
  });
  document.addEventListener("focusout", (e) => {
    if (pinnedByClick) return;
    const el = (e.target as HTMLElement | null)?.closest<HTMLElement>(TIP_SELECTOR);
    if (el) hide();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") hide();
    if ((e.key === "Enter" || e.key === " ") && document.activeElement instanceof HTMLElement) {
      const infoBtn = document.activeElement.closest<HTMLElement>(".ac-info-btn[data-tip-body]");
      if (infoBtn) {
        e.preventDefault();
        e.stopPropagation();
        if (pinnedByClick && activeTarget === infoBtn && !tooltipEl.hidden) hide();
        else show(infoBtn, true);
      }
    }
  });
  window.addEventListener(
    "scroll",
    () => {
      if (!tooltipEl.hidden && Date.now() - lastShownAt > 120) hide();
    },
    { passive: true },
  );

  return { hide };
}
