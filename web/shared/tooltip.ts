import { esc, infraStateLabel, stateLabel } from "./format.ts";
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
  };

  const show = (target: HTMLElement, pinned = false): void => {
    const data = getCurrentData();
    if (!data) return;

    const homeDay = target.dataset.homeDay;
    if (homeDay && data.homeInfra) {
      const h = data.homeInfra.history.find((x) => x.dayUtc === homeDay);
      const st = (target.dataset.state ?? "unknown") as Parameters<typeof infraStateLabel>[0];
      const summaryText =
        h && h.totalTicks > 0
          ? `正常 ${h.okTicks}/${h.totalTicks} · 波动 ${h.degradedTicks} · 失联 ${h.offlineTicks}`
          : "当日暂无心跳记录";
      tooltipEl.innerHTML = `
        <div class="tip-title">私有基础设施心跳</div>
        <div class="tip-row"><span>统计日期</span><span class="mono">${esc(homeDay)} (UTC)</span></div>
        <div class="tip-row"><span>当日定级</span><strong>${esc(infraStateLabel(st))}</strong></div>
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

    const stateText = `${stateLabel(day.state, svc.optional, svc.kind)}${
      day.uptimePct !== null ? ` (${day.uptimePct.toFixed(2)}%)` : ""
    }`;

    tooltipEl.innerHTML = `
      <div class="tip-title">${esc(svc.name)}</div>
      <div class="tip-row"><span>统计日期</span><span class="mono">${esc(day.dayUtc)} (UTC)</span></div>
      <div class="tip-row"><span>当日状态</span><strong>${esc(stateText)}</strong></div>
      <div class="tip-row"><span>成功探测</span><span class="tabular">${day.okChecks} / ${day.totalChecks} 次</span></div>
      ${
        day.totalChecks > 0 && day.avgLatencyMs > 0
          ? `<div class="tip-row"><span>响应延迟</span><span class="tabular">均值 ${day.avgLatencyMs} ms · 峰值 ${day.maxLatencyMs} ms</span></div>`
          : ""
      }
    `;
    activeTarget = target;
    pinnedByClick = pinned;
    lastShownAt = Date.now();
    tooltipEl.hidden = false;
    positionTooltip(tooltipEl, target);
  };

  document.addEventListener("mouseover", (e) => {
    const bar = (e.target as HTMLElement | null)?.closest<HTMLElement>(".bar-cell");
    if (bar && (!pinnedByClick || bar !== activeTarget)) show(bar, false);
  });
  document.addEventListener("mouseout", (e) => {
    if (pinnedByClick) return;
    const bar = (e.target as HTMLElement | null)?.closest<HTMLElement>(".bar-cell");
    if (bar && bar === activeTarget) hide();
  });
  document.addEventListener("click", (e) => {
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
      const bar = (e.target as HTMLElement | null)?.closest<HTMLElement>(".bar-cell");
      if (!bar) hide();
    },
    { passive: true },
  );
  document.addEventListener("focusin", (e) => {
    const bar = (e.target as HTMLElement | null)?.closest<HTMLElement>(".bar-cell");
    if (bar && !pinnedByClick) show(bar, false);
  });
  document.addEventListener("focusout", (e) => {
    if (pinnedByClick) return;
    const bar = (e.target as HTMLElement | null)?.closest<HTMLElement>(".bar-cell");
    if (bar) hide();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") hide();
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
