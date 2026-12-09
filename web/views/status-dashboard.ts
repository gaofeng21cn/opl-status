import { INSTANCE_CONFIG } from "../../config/instance.config.ts";
import type { MonitoredHostSpec, RegionSectionSpec, RuntimeEnvironmentReport } from "../../src/types.ts";
import {
  badgeClassForState,
  containerHealthLabel,
  dataSourceLabel,
  dataSourceModeLabel,
  esc,
  fmtBytes,
  fmtGib,
  fmtLocalTime,
  fmtMbps,
  fmtRatePair,
  isPublicClickableDomain,
  stateLabel,
} from "../shared/format.ts";
import { tr } from "../shared/i18n.ts";
import type {
  BillingBaselineItem,
  HostNetworkMetrics,
  HostTelemetryPayload,
  IncidentView,
  RegionView,
  ServiceView,
  StatusResponse,
  TencentTrafficPackageItem,
} from "../shared/types.ts";
import {
  bindCloudTopologyEvents,
  renderCloudTopologySection,
  type CloudTopologyState,
} from "./cloud-topology.ts";

export interface StatusDashboardOptions {
  currentDays: number;
  expandedPanels: Set<string>;
  cloudTopoState: CloudTopologyState;
  dashboardNotice: string;
  onDaysChange: (days: 30 | 90) => void;
  onNoticeChange: (nextNotice: string) => void;
  onRerender: () => void;
  onReloadStatus: () => Promise<void>;
}

export interface BillingLifecycleSummary {
  fixedBreakdownText: string;
  nearestRenewalDays: number | null;
  nearestRenewalBadge: string;
  nearestRenewalValue: string;
  renewalSummaryText: string;
  recyclingCount: number;
}

function advanceDateByBillingCycle(isoDate: string, isYearly: boolean, nowMs: number): { dateStr: string; daysLeft: number } {
  const parts = isoDate.split("-").map(Number);
  let y = parts[0] ?? 2027;
  let m = (parts[1] ?? 1) - 1;
  const d = parts[2] ?? 1;
  let guard = 0;
  while (guard < 120) {
    const candidateMs = Date.UTC(y, m, d);
    const daysLeft = Math.ceil((candidateMs - nowMs) / 86_400_000);
    if (daysLeft >= 0) {
      const dateStr = new Date(candidateMs).toISOString().slice(0, 10);
      return { dateStr, daysLeft };
    }
    if (isYearly) y += 1;
    else m += 1;
    guard += 1;
  }
  const fallbackMs = Date.UTC(y, m, d);
  return {
    dateStr: new Date(fallbackMs).toISOString().slice(0, 10),
    daysLeft: Math.max(0, Math.ceil((fallbackMs - nowMs) / 86_400_000)),
  };
}

function shortBillingResourceLabel(name: string): string {
  for (const rule of INSTANCE_CONFIG.billing.shortLabelOverrides) {
    if (name.includes(rule.match)) return rule.label;
  }
  return name.replace(/^OPL\s+/, "").split(/\s*[（(]/)[0]?.trim() || name;
}

export function deriveBillingLifecycleSummary(
  baselineItems: readonly BillingBaselineItem[],
  nowMs = Date.now(),
): BillingLifecycleSummary {
  const activeItems = baselineItems.filter((i) => i.statusTag !== "refunded_recycling");
  const recyclingCount = baselineItems.filter((i) => i.statusTag === "refunded_recycling").length;

  const fixedPaid = activeItems.filter((i) => i.monthlyCnyEstimate > 0);
  const fixedParts = fixedPaid.map((i) => `${shortBillingResourceLabel(i.resourceName)} ¥${i.monthlyCnyEstimate.toFixed(0)}`);
  const fixedBreakdownText = [
    fixedParts.length > 0 ? fixedParts.join(" + ") : "按量弹性计费",
    recyclingCount > 0 ? `${recyclingCount} 项退费待自动回收` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  const datedRenewals: Array<{
    shortName: string;
    dateStr: string;
    daysLeft: number;
    autoRenew: boolean;
    statusTag: BillingBaselineItem["statusTag"];
  }> = [];

  for (const item of activeItems) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(item.expiresAt)) continue;
    if (item.statusTag === "grant_covered") continue;
    const rawTargetMs = Date.parse(`${item.expiresAt}T00:00:00Z`);
    const rawDaysLeft = Math.ceil((rawTargetMs - nowMs) / 86_400_000);
    if (rawDaysLeft < 0 && item.autoRenew) {
      const rolled = advanceDateByBillingCycle(item.expiresAt, item.billingModel.includes("年"), nowMs);
      datedRenewals.push({
        shortName: shortBillingResourceLabel(item.resourceName),
        dateStr: rolled.dateStr,
        daysLeft: rolled.daysLeft,
        autoRenew: true,
        statusTag: item.statusTag,
      });
    } else {
      datedRenewals.push({
        shortName: shortBillingResourceLabel(item.resourceName),
        dateStr: item.expiresAt,
        daysLeft: rawDaysLeft,
        autoRenew: item.autoRenew,
        statusTag: item.statusTag,
      });
    }
  }

  datedRenewals.sort((a, b) => a.daysLeft - b.daysLeft);
  const nearest = datedRenewals[0];
  if (!nearest) {
    return {
      fixedBreakdownText,
      nearestRenewalDays: null,
      nearestRenewalBadge: "常态运行",
      nearestRenewalValue: "长期有效",
      renewalSummaryText: recyclingCount > 0 ? `${recyclingCount} 项已退费实例等待回收清除` : "全部在役资源均处于有效周期内",
      recyclingCount,
    };
  }

  const nearestValue =
    nearest.daysLeft < 0
      ? `已逾期 ${Math.abs(nearest.daysLeft)} 天`
      : nearest.daysLeft === 0
        ? "今日续费"
        : `${nearest.daysLeft} 天`;
  const nearestBadge = nearest.dateStr.slice(0, 7);

  const summaryBits = datedRenewals.slice(0, 2).map((r) => {
    const mmdd = r.dateStr.slice(5);
    const dateDisplay = r.daysLeft > 180 ? r.dateStr : mmdd;
    return `${r.shortName} ${dateDisplay} ${r.autoRenew ? "自动续费" : "到期"}`;
  });
  if (recyclingCount > 0) {
    summaryBits.push(`${recyclingCount} 项退费待回收`);
  }

  return {
    fixedBreakdownText,
    nearestRenewalDays: nearest.daysLeft,
    nearestRenewalBadge: nearestBadge,
    nearestRenewalValue: nearestValue,
    renewalSummaryText: summaryBits.join(" · "),
    recyclingCount,
  };
}

function overallHeadline(data: StatusResponse): { title: string; sub: string } {
  const publicOnly = !data.authenticated;
  const overview = data.healthOverview;
  const state = data.overallState;
  const hl = INSTANCE_CONFIG.brand.headlines;
  if (state === "operational") {
    return {
      title: publicOnly ? hl.operational.publicTitle : hl.operational.adminTitle,
      sub: publicOnly ? hl.operational.publicSub : hl.operational.adminSub,
    };
  }
  if (state === "degraded") {
    if (overview && overview.coreState === "operational" && overview.auxAlertCount > 0) {
      const tpl = publicOnly ? hl.degradedAuxOnly.publicTitleTemplate : hl.degradedAuxOnly.adminTitleTemplate;
      return {
        title: tpl.replace("{count}", String(overview.auxAlertCount)),
        sub: publicOnly ? hl.degradedAuxOnly.publicSub : hl.degradedAuxOnly.adminSub,
      };
    }
    return {
      title: hl.degradedGeneral.title,
      sub: publicOnly ? hl.degradedGeneral.publicSub : hl.degradedGeneral.adminSub,
    };
  }
  if (state === "outage") {
    return {
      title: publicOnly ? hl.outage.publicTitle : hl.outage.adminTitle,
      sub: publicOnly ? hl.outage.publicSub : hl.outage.adminSub,
    };
  }
  return { title: hl.initializing.title, sub: hl.initializing.sub };
}

function computeAvgHttpLatencyMs(services: ServiceView[]): number | null {
  const samples = services.filter((s) => s.ok && s.kind === "http" && s.latencyMs > 0);
  if (samples.length === 0) return null;
  const sum = samples.reduce((acc, s) => acc + s.latencyMs, 0);
  return Math.round(sum / samples.length);
}

function renderActiveIncidentsSpotlight(openIncidents: IncidentView[]): string {
  if (openIncidents.length === 0) return "";
  const hasMajor = openIncidents.some((i) => i.severity === "major");
  const items = openIncidents
    .map(
      (inc) => `
      <article class="incident-item incident-item-open">
        <div class="incident-head">
          <div class="incident-title-group">
            <span class="status-dot ${inc.severity === "major" ? "status-outage" : "status-degraded"}"></span>
            <strong>${esc(inc.title)}</strong>
          </div>
          <span class="badge ${inc.severity === "major" ? "badge-bad" : "badge-warn"}">持续处理中 · 连续异常 ${inc.failStreak} 次</span>
        </div>
        <div class="incident-body">${esc(inc.summary)} · 发生于 ${fmtLocalTime(inc.startedAt)}</div>
      </article>`,
    )
    .join("");
  return `
    <section class="section-card active-incidents-spotlight ${hasMajor ? "is-major" : "is-minor"}" aria-label="当前活跃异常事件">
      <div class="spotlight-head">
        <h2>当前活跃异常事件（${openIncidents.length}）</h2>
        <span class="spotlight-sub">探测连续恢复 2 个周期后将自动解除并归档</span>
      </div>
      <div class="incident-list">${items}</div>
    </section>
  `;
}

function renderAdminBillingKpis(data: StatusResponse): string {
  if (!data.authenticated || !data.billing) return "";
  const tx = data.billing.tencent;
  const gcp = data.billing.gcp;
  const lifecycle = deriveBillingLifecycleSummary(data.billing.baselineItems);

  const budgetPct =
    tx.monthSpendCny !== null && tx.monthlyBudgetCny > 0
      ? Math.min(100, Math.round((tx.monthSpendCny / tx.monthlyBudgetCny) * 1000) / 10)
      : 0;

  const txSourceBadge =
    tx.sourceMode === "live_api"
      ? `<span class="badge badge-ok">API 实时</span>`
      : tx.sourceMode === "manual_snapshot"
        ? `<span class="badge badge-neutral">手工校对</span>`
        : `<span class="badge badge-warn">台账基线</span>`;

  const renewalWarn = lifecycle.nearestRenewalDays !== null && lifecycle.nearestRenewalDays <= 14;

  return `
    <section class="kpi-grid" aria-label="跨云成本与预算概览">
      <article class="kpi-card">
        <div class="kpi-label">
          <span>腾讯云可用余额</span>
          ${txSourceBadge}
        </div>
        <div class="kpi-value">${tx.balanceCny !== null ? `¥${tx.balanceCny.toFixed(2)}` : "--"}</div>
        <div class="kpi-sub">${esc(tx.month)} 累计消耗：${tx.monthSpendCny !== null ? `¥${tx.monthSpendCny.toFixed(2)}` : "--"} / 月预算 ¥${tx.monthlyBudgetCny}</div>
        <div class="budget-meter"><div class="budget-meter-fill ${budgetPct >= 80 ? "warn" : ""}" style="width:${budgetPct}%"></div></div>
      </article>

      <article class="kpi-card">
        <div class="kpi-label">
          <span>月度固定承诺成本</span>
          <span class="badge badge-neutral">包年 / 包月</span>
        </div>
        <div class="kpi-value">¥${tx.fixedMonthlyCny.toFixed(0)} / 月</div>
        <div class="kpi-sub">${esc(lifecycle.fixedBreakdownText)}</div>
      </article>

      <article class="kpi-card">
        <div class="kpi-label">
          <span>GCP 按量消耗（赠金抵扣）</span>
          <span class="badge ${gcp.netOutOfPocketUsd > 0 ? "badge-warn" : "badge-ok"}">实付 $${gcp.netOutOfPocketUsd.toFixed(2)}</span>
        </div>
        <div class="kpi-value">~$${gcp.estimatedMonthUsd.toFixed(2)} / $${gcp.monthlyGrantUsd}</div>
        <div class="kpi-sub">Cloud Run + Spot CI ${gcp.spotVmCount} 台 + 冷备 ${fmtBytes(gcp.backupTotalBytes)} · 赠金有效至 ${esc(gcp.grantValidUntil)}</div>
      </article>

      <article class="kpi-card">
        <div class="kpi-label">
          <span>最近续费与回收倒计时</span>
          <span class="badge ${renewalWarn ? "badge-warn" : "badge-neutral"}">${esc(lifecycle.nearestRenewalBadge)}</span>
        </div>
        <div class="kpi-value">${esc(lifecycle.nearestRenewalValue)}</div>
        <div class="kpi-sub">${esc(lifecycle.renewalSummaryText)}</div>
      </article>
    </section>
  `;
}

type TelemetryIconKind =
  | "server"
  | "cloud"
  | "memory"
  | "disk"
  | "cpu"
  | "network"
  | "traffic"
  | "shield"
  | "queue"
  | "cert"
  | "runner"
  | "backup"
  | "wallet"
  | "calendar"
  | "mail"
  | "globe"
  | "external"
  | "chevron";

type MetricPillTone = "neutral" | "ok" | "warn" | "bad";

interface TelemetryPillSpec {
  icon: TelemetryIconKind;
  label: string;
  value: string;
  tone?: MetricPillTone;
  title?: string;
}

function telemetryIcon(kind: TelemetryIconKind, cls = "metric-pill-icon"): string {
  let body = "";
  switch (kind) {
    case "server":
      body = `<rect x="2" y="2.5" width="12" height="4.5" rx="1.2"/><rect x="2" y="9" width="12" height="4.5" rx="1.2"/><circle cx="4.5" cy="4.75" r=".7" fill="currentColor" stroke="none"/><circle cx="4.5" cy="11.25" r=".7" fill="currentColor" stroke="none"/>`;
      break;
    case "cloud":
      body = `<path d="M4.5 12.5h7.2a2.8 2.8 0 0 0 .4-5.57A4.2 4.2 0 0 0 4 5.9a3.1 3.1 0 0 0 .5 6.6Z"/>`;
      break;
    case "memory":
      body = `<rect x="3" y="4" width="10" height="8" rx="1.2"/><path d="M5.5 7v2M8 7v2M10.5 7v2M5 2.3V4M11 2.3V4M5 12v1.7M11 12v1.7"/>`;
      break;
    case "disk":
      body = `<ellipse cx="8" cy="4.5" rx="5.2" ry="2"/><path d="M2.8 4.5v7c0 1.1 2.33 2 5.2 2s5.2-.9 5.2-2v-7"/><path d="M2.8 8c0 1.1 2.33 2 5.2 2s5.2-.9 5.2-2"/>`;
      break;
    case "cpu":
      body = `<rect x="4" y="4" width="8" height="8" rx="1.2"/><path d="M6.2 6.8h3.6v2.4H6.2zM6 2v2M10 2v2M6 12v2M10 12v2M2 6h2M2 10h2M12 6h2M12 10h2"/>`;
      break;
    case "network":
      body = `<path d="M5 12V4m0 0-2 2m2-2 2 2M11 4v8m0 0-2-2m2 2 2-2"/>`;
      break;
    case "traffic":
      body = `<path d="M2.5 11.5 6 7.5l3 2.5 4.5-5.5"/><path d="M10.5 4.5h3v3"/>`;
      break;
    case "shield":
      body = `<path d="M8 2.2 13 4.2v3.6c0 3.1-2.1 5.3-5 6.1-2.9-.8-5-3-5-6.1V4.2l5-2Z"/>`;
      break;
    case "queue":
      body = `<path d="M3 4.5h10M3 8h7M3 11.5h4"/><circle cx="12.2" cy="10.8" r="2"/>`;
      break;
    case "cert":
      body = `<rect x="3.2" y="7" width="9.6" height="6.5" rx="1.4"/><path d="M5.2 7V5.2a2.8 2.8 0 0 1 5.6 0V7"/>`;
      break;
    case "runner":
      body = `<path d="m4.5 3.5 8 4.5-8 4.5V3.5Z"/>`;
      break;
    case "backup":
      body = `<path d="M12.5 9.8v2.4a1.3 1.3 0 0 1-1.3 1.3H4.8a1.3 1.3 0 0 1-1.3-1.3V9.8"/><path d="M8 2.5v7.2M5.4 7.1 8 9.7l2.6-2.6"/>`;
      break;
    case "wallet":
      body = `<rect x="2.2" y="3.5" width="11.6" height="9" rx="1.5"/><path d="M2.2 6.5h11.6M10.5 9.3h1.3"/>`;
      break;
    case "calendar":
      body = `<rect x="2.5" y="3.2" width="11" height="10.3" rx="1.4"/><path d="M2.5 6.8h11M5.5 2v2.4M10.5 2v2.4"/>`;
      break;
    case "mail":
      body = `<rect x="2.2" y="3.6" width="11.6" height="8.8" rx="1.4"/><path d="m2.8 4.4 5.2 4.1 5.2-4.1"/>`;
      break;
    case "globe":
      body = `<circle cx="8" cy="8" r="5.6"/><path d="M2.4 8h11.2M8 2.4a8.2 8.2 0 0 1 0 11.2M8 2.4a8.2 8.2 0 0 0 0 11.2"/>`;
      break;
    case "external":
      body = `<path d="M6.2 3.5H3.8A1.3 1.3 0 0 0 2.5 4.8v7.4a1.3 1.3 0 0 0 1.3 1.3h7.4a1.3 1.3 0 0 0 1.3-1.3V9.8"/><path d="M9.5 2.5h4v4M13.3 2.7 7.5 8.5"/>`;
      break;
    case "chevron":
      body = `<path d="m4 6 4 4 4-4"/>`;
      break;
  }
  return `<svg class="${cls}" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}

function renderEndpointTag(svc: ServiceView): string {
  if (!svc.endpoint) return "";
  if (svc.visibility === "public" && isPublicClickableDomain(svc.endpoint)) {
    const domain = svc.endpoint.trim();
    return `<a class="service-endpoint service-endpoint-link" href="https://${esc(domain)}" target="_blank" rel="noopener noreferrer" title="在新标签页访问 https://${esc(domain)}"><span>${esc(domain)}</span>${telemetryIcon("external", "endpoint-ext-icon")}</a>`;
  }
  return `<span class="service-endpoint">${esc(svc.endpoint)}</span>`;
}

function renderMetricPill(spec: TelemetryPillSpec): string {
  const toneCls = spec.tone && spec.tone !== "neutral" ? ` metric-pill-${spec.tone}` : "";
  const titleAttr = spec.title ? ` title="${esc(spec.title)}"` : "";
  return `<span class="metric-pill${toneCls}"${titleAttr}>${telemetryIcon(spec.icon)}<span class="metric-pill-label">${esc(spec.label)}</span><strong class="metric-pill-value tabular">${esc(spec.value)}</strong></span>`;
}

function renderHostStripShell(opts: {
  icon: TelemetryIconKind;
  title: string;
  specTag: string;
  verdict?: string;
  verdictTone?: MetricPillTone;
  updatedAt?: string | null;
  toggleId?: string;
  toggleLabel?: string;
  isExpanded?: boolean;
  groups: TelemetryPillSpec[][];
  detailHtml?: string;
}): string {
  const vTone = opts.verdictTone ?? "ok";
  const verdictBadgeCls = vTone === "bad" ? "badge-bad" : vTone === "warn" ? "badge-warn" : vTone === "neutral" ? "badge-neutral" : "badge-ok";
  const groupsHtml = opts.groups
    .filter((g) => g.length > 0)
    .map((group) => `<div class="telemetry-group">${group.map(renderMetricPill).join("")}</div>`)
    .join(`<span class="telemetry-group-sep" aria-hidden="true"></span>`);

  const toggleBtn = opts.toggleId
    ? `<button type="button" class="btn btn-sm host-toggle-btn" data-toggle-panel="${esc(opts.toggleId)}" aria-expanded="${opts.isExpanded ? "true" : "false"}"><span>${esc(opts.isExpanded ? "收起明细" : (opts.toggleLabel ?? "查看明细"))}</span>${telemetryIcon("chevron", "host-toggle-chevron")}</button>`
    : "";

  return `
    <div class="host-strip">
      <div class="host-strip-head">
        <div class="host-identity">
          <span class="host-icon-badge">${telemetryIcon(opts.icon, "host-badge-svg")}</span>
          <strong class="host-title">${esc(opts.title)}</strong>
          ${opts.specTag ? `<span class="host-spec-tag mono">${esc(opts.specTag)}</span>` : ""}
          ${opts.verdict ? `<span class="badge ${verdictBadgeCls}">${esc(opts.verdict)}</span>` : ""}
        </div>
        <div class="host-strip-actions">
          ${opts.updatedAt ? `<span class="host-updated mono">上报于 ${esc(fmtLocalTime(opts.updatedAt))}</span>` : ""}
          ${toggleBtn}
        </div>
      </div>
      <div class="host-telemetry-groups">${groupsHtml}</div>
    </div>
    ${opts.detailHtml ?? ""}
  `;
}

function renderHostNetworkDetailGrid(
  net: HostNetworkMetrics | undefined,
  trafficPkg: TencentTrafficPackageItem | undefined,
  alerts: Record<string, string> | undefined,
): string {
  if (!net && !trafficPkg && !alerts) return "";
  const cards: string[] = [];
  if (net) {
    const rateVal =
      typeof net.rxMbps === "number" || typeof net.txMbps === "number"
        ? fmtRatePair(net.rxMbps, net.txMbps)
        : "等待下轮采样差分";
    const todayTotal = (net.todayRxGib ?? 0) + (net.todayTxGib ?? 0);
    const monthTotal = (net.monthRxGib ?? 0) + (net.monthTxGib ?? 0);
    const retransText =
      typeof net.tcpRetransPct === "number"
        ? `${net.tcpRetransPct.toFixed(2)}%${net.tcpRetransPct >= 3 ? "（偏高）" : ""}`
        : "--";
    const sendQKiB = typeof net.maxSendQBytes === "number" ? Math.round(net.maxSendQBytes / 1024) : 0;
    cards.push(
      `<div class="mini-item mini-item-net"><span>实时吞吐 (${esc(net.iface)})</span><strong>${esc(rateVal)}</strong></div>`,
      `<div class="mini-item mini-item-net"><span>今日累计流量</span><strong>${esc(fmtGib(todayTotal))}（↓${esc(fmtGib(net.todayRxGib))} / ↑${esc(fmtGib(net.todayTxGib))}）</strong></div>`,
      `<div class="mini-item mini-item-net"><span>本月累计流量</span><strong>${esc(fmtGib(monthTotal))}（近 1 小时 ${esc(fmtGib(net.hourTotalGib))}）</strong></div>`,
      `<div class="mini-item mini-item-net"><span>TCP 链路质量</span><strong class="${typeof net.tcpRetransPct === "number" && net.tcpRetransPct >= 3 ? "text-warn" : ""}">重传率 ${esc(retransText)} · 活跃连接 ${net.tcpEstab ?? "--"}</strong></div>`,
      `<div class="mini-item mini-item-net"><span>内核发送缓冲队列 (Send-Q)</span><strong class="${(net.maxSendQBytes ?? 0) >= 262144 ? "text-warn" : ""}">峰值 ${sendQKiB} KiB${net.congestedSockets ? ` · ${net.congestedSockets} 条连接拥塞` : " · 无积压"}</strong></div>`,
    );
    if (typeof net.minBbrBwMbps === "number") {
      cards.push(
        `<div class="mini-item mini-item-net"><span>TCP BBR 估算带宽下限</span><strong>${esc(fmtMbps(net.minBbrBwMbps))}</strong></div>`,
      );
    }
  }
  if (trafficPkg) {
    const clampedPct = Math.min(100, Math.max(0, trafficPkg.usedPct));
    cards.push(`
      <div class="mini-item mini-item-wide">
        <div style="width:100%">
          <div style="display:flex;justify-content:space-between;gap:8px">
            <span>腾讯云月度流量包额度 (${esc(trafficPkg.instanceId)})</span>
            <strong>${esc(fmtBytes(trafficPkg.usedBytes))} / ${esc(fmtBytes(trafficPkg.totalBytes))} (${trafficPkg.usedPct.toFixed(1)}%)</strong>
          </div>
          <progress class="quota-progress ${clampedPct >= 80 ? "warn" : ""}" max="100" value="${clampedPct}" aria-label="${esc(trafficPkg.instanceId)} 官方月流量包使用率"></progress>
        </div>
      </div>
    `);
  }
  const activeAlerts = Object.entries(alerts ?? {});
  const alertsHtml =
    activeAlerts.length > 0
      ? `<div class="detail-section"><strong class="detail-section-title">宿主机当前活跃告警 (${activeAlerts.length})</strong><div class="mini-grid">${activeAlerts
          .map(([k, v]) => `<div class="mini-item"><span>${esc(k)}</span><strong class="text-warn">${esc(v)}</strong></div>`)
          .join("")}</div></div>`
      : "";
  if (cards.length === 0 && !alertsHtml) return "";
  return `
    <div class="detail-section">
      <strong class="detail-section-title">网络吞吐与链路质量</strong>
      <div class="mini-grid">${cards.join("")}</div>
      ${alertsHtml}
    </div>
  `;
}

function buildHostNetworkPills(
  net: HostNetworkMetrics | undefined,
  trafficPkg: TencentTrafficPackageItem | undefined,
): TelemetryPillSpec[] {
  if (!net) return [];
  const pills: TelemetryPillSpec[] = [];
  if (typeof net.rxMbps === "number" || typeof net.txMbps === "number") {
    pills.push({
      icon: "network",
      label: "实时吞吐",
      value: fmtRatePair(net.rxMbps, net.txMbps),
      title: `网卡 ${net.iface} 实时下行 / 上行吞吐速率`,
    });
  }
  const monthTotal = (net.monthRxGib ?? 0) + (net.monthTxGib ?? 0);
  if (trafficPkg) {
    pills.push({
      icon: "traffic",
      label: "月流量包",
      value: `${fmtBytes(trafficPkg.usedBytes)} / ${fmtBytes(trafficPkg.totalBytes)}`,
      tone: trafficPkg.usedPct >= 80 ? "warn" : "neutral",
    });
  } else if (monthTotal > 0 || typeof net.todayRxGib === "number") {
    pills.push({
      icon: "traffic",
      label: "本月流量",
      value: fmtGib(monthTotal),
      title: `今日已传输 ${fmtGib((net.todayRxGib ?? 0) + (net.todayTxGib ?? 0))}`,
    });
  }
  if (typeof net.tcpRetransPct === "number") {
    pills.push({
      icon: "shield",
      label: "TCP 重传",
      value: `${net.tcpRetransPct.toFixed(2)}%`,
      tone: net.tcpRetransPct >= 3 ? "warn" : "ok",
      title: "TCP 报文重传率（达 3.0% 触发链路预警）",
    });
  }
  if (typeof net.maxSendQBytes === "number" && (net.maxSendQBytes >= 262_144 || (net.congestedSockets ?? 0) > 0)) {
    pills.push({
      icon: "queue",
      label: "发送积压",
      value: `${Math.round(net.maxSendQBytes / 1024)} KiB`,
      tone: "warn",
      title: "内核 TCP Send-Q 发送队列积压偏高",
    });
  }
  return pills;
}

function renderHostContainerMiniGrid(containers: HostTelemetryPayload["containers"]): string {
  const entries = Object.entries(containers ?? {});
  if (entries.length === 0) return `<span>暂无容器上报明细</span>`;
  return entries
    .map(([k, v]) => {
      const dotCls = !v.running ? "status-outage" : v.health === "unhealthy" ? "status-degraded" : "status-operational";
      const healthLabel = containerHealthLabel(v.running, v.health);
      const memPart =
        typeof v.memMib === "number" && typeof v.memLimitMib === "number" && v.memLimitMib > 0
          ? `${v.memMib.toFixed(0)}/${v.memLimitMib.toFixed(0)} MiB · `
          : typeof v.memMib === "number" && v.memMib > 0
            ? `${v.memMib.toFixed(0)} MiB · `
            : "";
      return `<div class="mini-item"><span class="mini-item-name"><span class="status-dot ${dotCls}"></span><span>${esc(k)}</span></span><span class="tabular">${esc(memPart + healthLabel)}</span></div>`;
    })
    .join("");
}

function renderConfiguredHostStrip(
  spec: MonitoredHostSpec,
  data: StatusResponse,
  expandedPanels: Set<string>,
): string {
  const hosts = data.hosts ?? {};
  let snap = hosts[spec.id];
  if (!snap && spec.legacyAliases) {
    for (const alias of spec.legacyAliases) {
      if (hosts[alias]) {
        snap = hosts[alias];
        break;
      }
    }
  }
  if (!snap) {
    return renderHostStripShell({
      icon: "server",
      title: spec.title,
      specTag: spec.specTag,
      verdict: "待上报",
      verdictTone: "neutral",
      groups: [[{ icon: "network", label: "遥测状态", value: "等待首次主机推送" }]],
    });
  }

  const trafficPackages = data.billing?.tencent?.trafficPackages ?? [];
  const pkg = trafficPackages.find((p) => p.hostId === spec.id);
  const toggleKey = `host:${spec.region}:${spec.id}`;
  const isExpanded = expandedPanels.has(toggleKey);
  const h = snap.host;
  const isAlert = snap.verdict === "ALERT" || Object.keys(snap.alerts ?? {}).length > 0;
  const hasSwap = Boolean(spec.showSwapAndCertDetails && (h.diskSwapUsedMib ?? 0) > 0);
  const swapWarnMib = spec.thresholds.swapWarnMib ?? 999999;

  const computeGroup: TelemetryPillSpec[] = [
    {
      icon: "memory",
      label: "可用内存",
      value: `${h.memAvailableMib?.toFixed(0) ?? "--"} MiB${hasSwap ? " · 含交换区" : ""}`,
      tone:
        (h.memAvailableMib ?? 99999) < spec.thresholds.memWarnMib || (h.diskSwapUsedMib ?? 0) > swapWarnMib
          ? "warn"
          : "neutral",
      title: spec.showSwapAndCertDetails
        ? `ZRAM 压缩内存 ${h.zramUsedMib?.toFixed(0) ?? "0"} MiB · 磁盘交换区 ${h.diskSwapUsedMib?.toFixed(0) ?? "0"} MiB`
        : h.memTotalMib
          ? `总物理内存 ${h.memTotalMib.toFixed(0)} MiB（低于 ${spec.thresholds.memWarnMib} MiB 预警）`
          : undefined,
    },
    {
      icon: "disk",
      label: "可用磁盘",
      value: `${h.diskFreeGib?.toFixed(1) ?? "--"} GiB`,
      tone: (h.diskFreeGib ?? 999) < spec.thresholds.diskWarnGib ? "warn" : "neutral",
    },
    {
      icon: "cpu",
      label: "15m 负载",
      value: h.load15?.toFixed(2) ?? "--",
      tone: (h.load15 ?? 0) >= spec.thresholds.load15Warn ? "warn" : "neutral",
      title: `15 分钟系统平均负载（预警阈值 ${spec.thresholds.load15Warn.toFixed(2)}）`,
    },
  ];
  const networkGroup = buildHostNetworkPills(snap.network, pkg);
  if (spec.showSwapAndCertDetails && snap.gatewayProbe) {
    networkGroup.push({
      icon: "cert",
      label: "TLS 证书余期",
      value: `${snap.gatewayProbe.certDaysLeft} 天`,
      tone: snap.gatewayProbe.certDaysLeft <= 14 ? "warn" : "ok",
    });
  }

  let detailHtml = "";
  if (isExpanded) {
    const memSectionHtml = spec.showSwapAndCertDetails
      ? `
        <div class="detail-section">
          <strong class="detail-section-title">物理内存、交换区与证书余期</strong>
          <div class="mini-grid">
            <div class="mini-item mini-item-net"><span>物理可用内存</span><strong>${h.memAvailableMib?.toFixed(0) ?? "--"} / ${h.memTotalMib?.toFixed(0) ?? "--"} MiB</strong></div>
            <div class="mini-item mini-item-net"><span>ZRAM 压缩已用</span><strong>${h.zramUsedMib?.toFixed(0) ?? "0"} MiB</strong></div>
            <div class="mini-item mini-item-net"><span>磁盘交换区 (DiskSwap)</span><strong class="${(h.diskSwapUsedMib ?? 0) > swapWarnMib ? "text-warn" : ""}">${h.diskSwapUsedMib?.toFixed(0) ?? "0"} MiB</strong></div>
            ${snap.gatewayProbe ? `<div class="mini-item mini-item-net"><span>网关 TLS 证书剩余有效期</span><strong class="${snap.gatewayProbe.certDaysLeft <= 14 ? "text-warn" : ""}">${snap.gatewayProbe.certDaysLeft} 天</strong></div>` : ""}
          </div>
        </div>
      `
      : "";
    const dl = spec.showDlCacheDetails ? snap.dlCache : undefined;
    const dlRows = dl
      ? Object.entries(dl.products)
          .sort((a, b) => b[1].bytesServed - a[1].bytesServed)
          .map(([p, s]) => {
            const hitPct = s.requestsTotal > 0 ? ((s.cacheHits / s.requestsTotal) * 100).toFixed(1) : "0.0";
            return `<div class="mini-item"><span>${esc(p)}</span><span class="tabular">${s.cachedFiles} 文件 · 命中 ${hitPct}% · 已分发 ${fmtBytes(s.bytesServed)}</span></div>`;
          })
          .join("")
      : "";
    detailHtml = `
      <div class="host-details-panel">
        <div><strong class="detail-section-title">${esc(spec.title)} (${esc(spec.specTag)}) 容器运行状态</strong><div class="mini-grid">${renderHostContainerMiniGrid(snap.containers)}</div></div>
        ${memSectionHtml}
        ${renderHostNetworkDetailGrid(snap.network, pkg, snap.alerts)}
        ${dlRows ? `<div class="detail-section"><strong class="detail-section-title">下载分发边缘缓存明细（缓存总计 ${fmtBytes(dl!.cacheBytes)} / ${dl!.cachedFiles} 个文件）</strong><div class="mini-grid">${dlRows}</div></div>` : ""}
      </div>
    `;
  }

  return renderHostStripShell({
    icon: "server",
    title: spec.title,
    specTag: spec.specTag,
    verdict: isAlert ? "指标预警" : "运行健康",
    verdictTone: isAlert ? "warn" : "ok",
    updatedAt: snap.collectedAt,
    toggleId: toggleKey,
    toggleLabel: spec.toggleLabel,
    isExpanded,
    groups: [computeGroup, networkGroup],
    detailHtml,
  });
}

function renderHostStrip(regionId: string, data: StatusResponse, expandedPanels: Set<string>): string {
  if (!data.authenticated || !data.hosts) return "";
  const regionHosts = INSTANCE_CONFIG.hosts.filter((h) => h.region === regionId);
  const parts = regionHosts.map((spec) => renderConfiguredHostStrip(spec, data, expandedPanels));

  const gcpStrip = INSTANCE_CONFIG.gcpSummaryStrip;
  if (regionId === gcpStrip.region) {
    const gcpHost = data.hosts[gcpStrip.hostSnapshotId];
    const runners = data.hosts[gcpStrip.runnerSnapshotId];
    if (gcpHost || runners) {
      const runnerOnline = runners?.host?.load5 ?? 0;
      const runnerTotal = runners?.host?.load15 ?? 0;
      const backupTotalMib = gcpHost?.host?.memTotalMib ?? 0;
      const runnerUnconfigured = runners?.verdict === "UNCONFIGURED";
      parts.push(
        renderHostStripShell({
          icon: "cloud",
          title: gcpStrip.title,
          specTag: gcpStrip.defaultSpecTag,
          verdict: runnerUnconfigured ? "部分待配" : "运行健康",
          verdictTone: runnerUnconfigured ? "neutral" : "ok",
          groups: [
            [
              { icon: "cloud", label: gcpStrip.engineLabel, value: gcpStrip.engineValue, tone: "ok" },
              {
                icon: "backup",
                label: gcpStrip.backupLabel,
                value: `${backupTotalMib} MiB（${gcpHost?.host?.load15 ?? 0} 份快照）`,
                tone: "ok",
              },
            ],
            [
              { icon: "cpu", label: gcpStrip.spotLabel, value: `${gcpHost?.host?.load1 ?? 0} 台运行中`, tone: "neutral" },
              {
                icon: "runner",
                label: gcpStrip.runnerLabel,
                value: runnerUnconfigured ? "待配置只读令牌" : `${runnerOnline}/${runnerTotal} 在线`,
                tone: runnerUnconfigured ? "neutral" : runnerOnline === runnerTotal && runnerTotal > 0 ? "ok" : "warn",
              },
            ],
          ],
        }),
      );
    }
  }

  return parts.join("");
}

function renderBarsHtml(svc: ServiceView, windowDays: number): string {
  const barsHtml = svc.bars
    .map(
      (b, idx) =>
        `<button type="button" class="bar-cell" data-svc="${esc(svc.id)}" data-day-idx="${idx}" data-state="${b.state}" aria-label="${esc(svc.name)} ${b.dayUtc} (UTC) ${stateLabel(b.state, svc.optional, svc.kind)}"></button>`,
    )
    .join("");
  return `
    <div class="bars-wrap" style="--bar-count:${windowDays}">${barsHtml}</div>
    <div class="bars-legend">
      <span>${esc(tr(`${windowDays} 天前`, `${windowDays}d ago`))}</span>
      <span class="bars-legend-hint">${esc(tr("按 UTC 自然日聚合 · 悬停或点按查看单日探测明细", "Aggregated by UTC day · Hover or tap for daily probe metrics"))}</span>
      <span>${esc(tr("今天 (UTC)", "Today (UTC)"))}</span>
    </div>
  `;
}

function renderServiceStatsHtml(svc: ServiceView, windowDays: number): string {
  const uptimeText = svc.uptimePct !== null ? `${svc.uptimePct.toFixed(2)}%` : "--";
  let probeMetricHtml = "";
  if (svc.latencyMs > 0) {
    probeMetricHtml = `<span class="stat-kv"><span class="stat-k">${esc(tr("响应", "Latency"))}</span><strong class="stat-v tabular">${svc.latencyMs} ms</strong></span>`;
  } else if (svc.kind === "gcp_cloudrun") {
    probeMetricHtml = `<span class="stat-mode-tag">${esc(tr("快照同步", "Snapshot"))}</span>`;
  } else if (svc.kind === "gcp_backup") {
    probeMetricHtml = `<span class="stat-mode-tag">${esc(tr("冷备校验", "Backup"))}</span>`;
  } else if (svc.kind.startsWith("gcp")) {
    probeMetricHtml = `<span class="stat-mode-tag">${esc(tr("实例巡检", "Compute"))}</span>`;
  }

  return `
    <div class="service-stats">
      ${probeMetricHtml}
      <span class="stat-kv"><span class="stat-k">${esc(tr(`${windowDays}天可用率`, `${windowDays}d Uptime`))}</span><strong class="stat-v tabular">${esc(uptimeText)}</strong></span>
      <span class="badge ${badgeClassForState(svc.state)}">${stateLabel(svc.state, svc.optional, svc.kind)}</span>
    </div>
  `;
}

function renderServiceRow(svc: ServiceView, windowDays: number, compact = false): string {
  let extraLine = "";
  if (svc.kind === "gcp_cloudrun") {
    if (typeof svc.detail?.sizeBytes === "number" && svc.detail?.updatedAt) {
      extraLine = `<span>运行引擎：${esc(String(svc.detail.runtime ?? "gcp-cloud-run"))} · GCS 原子快照：${fmtLocalTime(String(svc.detail.updatedAt))}（${svc.detail.ageMinutes ?? "--"} 分钟前 · ${fmtBytes(Number(svc.detail.sizeBytes))}）</span><span>边缘容灾：Cloudflare Workers + D1 自动热备</span>`;
    } else if (svc.detail?.error) {
      extraLine = `<span class="text-warn">探测异常：${esc(String(svc.detail.error))}</span><span>边缘容灾：Cloudflare Workers + D1 自动热备</span>`;
    } else {
      extraLine = `<span>边缘容灾：Cloudflare Workers + D1 自动热备</span>`;
    }
  } else if (svc.kind === "gcp_backup" && typeof svc.detail?.ageHours === "number") {
    extraLine = `<span>最新加密冷备：${fmtLocalTime(String(svc.detail.latestUpdatedAt ?? ""))}（距今 ${svc.detail.ageHours} 小时 · ${fmtBytes(Number(svc.detail.latestBytes ?? 0))}）</span><span>总留存 ${Number(svc.detail.objectCount ?? 0)} 份 / ${fmtBytes(Number(svc.detail.prefixBytes ?? 0))}</span>`;
  } else if (svc.detail?.dnsDrift === true) {
    extraLine = `<span class="text-warn">⚠ DNS A 记录漂移：${esc(String(svc.detail.dnsDriftSummary ?? "解析结果偏离预期源站"))}</span><span>请核对 Cloudflare DNS 解析或反向代理变更</span>`;
  } else if (svc.detail?.latencyDegraded === true) {
    extraLine = `<span class="text-warn">⚠ 探测耗时 ${svc.latencyMs} ms 超过基线阈值 (${svc.detail.latencyThresholdMs ?? 1500} ms)</span><span>请排查网关拥塞或跨境链路重传</span>`;
  } else if (svc.visibility === "private" && svc.checkedAt && !compact) {
    extraLine = `<span>私有探针最近校验：${fmtLocalTime(svc.checkedAt)}</span>`;
  }

  return `
    <div class="service-row ${compact ? "service-row-compact" : ""}">
      <div class="service-top">
        <div class="service-heading">
          <div class="service-name-group">
            <span class="status-dot status-${svc.state}"></span>
            <span class="service-name">${esc(svc.name)}</span>
            ${renderEndpointTag(svc)}
            ${svc.visibility === "private" ? `<span class="badge badge-neutral">内部探针</span>` : ""}
          </div>
          ${svc.description ? `<p class="service-desc">${esc(svc.description)}</p>` : ""}
        </div>
        ${renderServiceStatsHtml(svc, windowDays)}
      </div>
      ${renderBarsHtml(svc, windowDays)}
      ${extraLine ? `<div class="service-extra">${extraLine}</div>` : ""}
    </div>
  `;
}

function renderPackedRelayGrid(
  svcs: ServiceView[],
  windowDays: number,
  authenticated: boolean,
  expandedPanels: Set<string>,
  sec?: RegionSectionSpec,
): string {
  if (svcs.length === 0) return "";
  const packKey = `pack:${sec?.group ?? "hk-relay-pack"}`;
  const hasAlert = svcs.some((s) => s.state === "outage" || s.state === "degraded");
  const isExpandedAll = expandedPanels.has(packKey) || hasAlert;
  const onlineCount = svcs.filter((s) => s.ok).length;

  const tiles = svcs
    .map((svc) => {
      const uptimeText = svc.uptimePct !== null ? `${svc.uptimePct.toFixed(2)}%` : "--";
      const latencyText = svc.latencyMs > 0 ? `${svc.latencyMs} ms` : "--";
      const singleOpen = expandedPanels.has(`svc:${svc.id}`) || svc.state === "outage" || svc.state === "degraded";
      const showBars = singleOpen || isExpandedAll;
      return `
        <div class="pack-tile pack-tile-${svc.state}">
          <div class="pack-tile-head-row">
            <span class="pack-tile-title">
              <span class="status-dot status-${svc.state}"></span>
              <strong>${esc(svc.name)}</strong>
              ${svc.visibility === "private" ? `<span class="badge badge-neutral">内部</span>` : ""}
            </span>
            <span class="pack-tile-meta tabular">
              ${svc.latencyMs > 0 ? `<span title="最近探测响应耗时">${esc(latencyText)}</span><span aria-hidden="true">·</span>` : ""}
              <strong title="近 ${windowDays} 天可用率">${esc(uptimeText)}</strong>
            </span>
          </div>
          ${svc.description ? `<p class="pack-tile-desc">${esc(svc.description)}</p>` : ""}
          <div class="pack-tile-sub">
            ${renderEndpointTag(svc)}
            <button type="button" class="pack-trend-toggle" data-toggle-panel="svc:${esc(svc.id)}" aria-expanded="${showBars ? "true" : "false"}">${showBars ? "收起趋势" : `${windowDays}天趋势`}</button>
          </div>
          ${showBars ? `<div class="pack-tile-bars">${renderBarsHtml(svc, windowDays)}</div>` : ""}
        </div>
      `;
    })
    .join("");

  return `
    <div class="subpack-section">
      <div class="subpack-header">
        <div class="subpack-title">
          ${authenticated ? `${sec?.adminBadge ? `<span class="badge badge-neutral">${esc(sec.adminBadge)}</span>` : ""}<strong>${esc(sec?.adminTitle ?? "远程协作与组网转发套件")}</strong>` : `<strong>${esc(sec?.publicTitle ?? "远程协作与网络服务")}</strong>`}
          <span class="badge ${onlineCount === svcs.length ? "badge-ok" : "badge-warn"}">${onlineCount}/${svcs.length} 在线</span>
        </div>
        <button type="button" class="btn btn-sm" data-toggle-panel="${esc(packKey)}">${isExpandedAll ? `收起全部 ${windowDays} 天趋势` : `展开全部 ${windowDays} 天趋势`}</button>
      </div>
      <div class="pack-grid">${tiles}</div>
    </div>
  `;
}

function renderTaiwanBackupPack(svcs: ServiceView[], windowDays: number, expandedPanels: Set<string>, sec?: RegionSectionSpec): string {
  if (svcs.length === 0) return "";
  const packKey = `pack:${sec?.group ?? "tw-backups"}`;
  const isExpanded = expandedPanels.has(packKey) || svcs.some((s) => s.state !== "operational" && s.state !== "unknown");
  const okCount = svcs.filter((s) => s.ok).length;

  const cards = svcs
    .map((svc) => {
      const age = typeof svc.detail?.ageHours === "number" ? `${svc.detail.ageHours} 小时前` : "待采集";
      const latestSize = Number(svc.detail?.latestBytes ?? 0);
      const count = Number(svc.detail?.objectCount ?? 0);
      const prefixBytes = Number(svc.detail?.prefixBytes ?? 0);
      return `
        <div class="pack-tile pack-tile-${svc.state}">
          <div class="pack-tile-head-row">
            <span class="pack-tile-title">
              <span class="status-dot status-${svc.state}"></span>
              <strong>${esc(svc.name)}</strong>
              <span class="badge badge-neutral">内部探针</span>
            </span>
            <span class="badge ${badgeClassForState(svc.state)}">${stateLabel(svc.state)}</span>
          </div>
          ${svc.description ? `<p class="pack-tile-desc">${esc(svc.description)}</p>` : ""}
          <div class="backup-meta-line">
            <span>最新快照：<strong>${esc(age)}</strong>（${fmtBytes(latestSize)}）</span>
            <span>保留桶容量：${count} 份 / ${fmtBytes(prefixBytes)}</span>
          </div>
          ${isExpanded ? `<div class="pack-tile-bars">${renderBarsHtml(svc, windowDays)}</div>` : ""}
        </div>
      `;
    })
    .join("");

  return `
    <div class="subpack-section">
      <div class="subpack-header">
        <div class="subpack-title">
          ${sec?.adminBadge ? `<span class="badge badge-neutral">${esc(sec.adminBadge)}</span>` : ""}
          <strong>${esc(sec?.adminTitle ?? "异地加密冷备")}</strong>
          <span class="badge ${okCount === svcs.length ? "badge-ok" : "badge-warn"}">${okCount}/${svcs.length} 正常</span>
        </div>
        <button type="button" class="btn btn-sm" data-toggle-panel="${esc(packKey)}">${isExpanded ? `收起 ${windowDays} 天趋势` : `展开 ${windowDays} 天趋势`}</button>
      </div>
      <div class="pack-grid-2">${cards}</div>
    </div>
  `;
}

function renderCiRunnersPack(svcs: ServiceView[], windowDays: number, expandedPanels: Set<string>, sec?: RegionSectionSpec): string {
  if (svcs.length === 0) return "";
  const packKey = `pack:${sec?.group ?? "ci-runners"}`;
  const isExpanded = expandedPanels.has(packKey);
  const cards = svcs
    .map((svc) => {
      const uptimeText = svc.uptimePct !== null ? `${svc.uptimePct.toFixed(2)}%` : "--";
      const runnerBadge = svc.kind === "github_runner"
        ? `<span class="badge badge-neutral">常驻 VPC</span>`
        : svc.optional
          ? `<span class="badge badge-neutral">可选</span>`
          : "";
      const runnerMeta = svc.kind === "github_runner" && svc.state === "unknown"
        ? "常驻运行 · 待配置只读令牌"
        : `${windowDays}天可用率 ${uptimeText}`;
      return `
        <div class="pack-tile pack-tile-${svc.state}">
          <div class="pack-tile-head-row">
            <span class="pack-tile-title">
              <span class="status-dot status-${svc.state}"></span>
              <strong>${esc(svc.name)}</strong>
              ${runnerBadge}
            </span>
            <span class="badge ${badgeClassForState(svc.state)}">${stateLabel(svc.state, svc.optional, svc.kind)}</span>
          </div>
          ${svc.description ? `<p class="pack-tile-desc">${esc(svc.description)}</p>` : ""}
          <div class="pack-tile-sub">
            <span class="service-endpoint">${esc(svc.endpoint ?? "")}</span>
            <span class="mono">${esc(runnerMeta)}</span>
          </div>
          ${isExpanded ? `<div class="pack-tile-bars">${renderBarsHtml(svc, windowDays)}</div>` : ""}
        </div>
      `;
    })
    .join("");

  return `
    <div class="subpack-section">
      <div class="subpack-header">
        <div class="subpack-title">
          ${sec?.adminBadge ? `<span class="badge badge-neutral">${esc(sec.adminBadge)}</span>` : ""}
          <strong>${esc(sec?.adminTitle ?? "CI 与生产发布执行器")}</strong>
        </div>
        <button type="button" class="btn btn-sm" data-toggle-panel="${esc(packKey)}">${isExpanded ? `收起 ${windowDays} 天趋势` : `展开 ${windowDays} 天趋势`}</button>
      </div>
      <div class="pack-grid-2">${cards}</div>
    </div>
  `;
}

function renderCompactEdgeServices(svcs: ServiceView[], windowDays: number, expandedPanels: Set<string>): string {
  return svcs
    .map((svc) => {
      const isExpanded = expandedPanels.has(`svc:${svc.id}`) || svc.state === "outage" || svc.state === "degraded";
      return `
        <div class="service-row service-row-compact">
          <div class="service-top">
            <div class="service-heading">
              <div class="service-name-group">
                <span class="status-dot status-${svc.state}"></span>
                <span class="service-name">${esc(svc.name)}</span>
                ${renderEndpointTag(svc)}
              </div>
              ${svc.description ? `<p class="service-desc">${esc(svc.description)}</p>` : ""}
            </div>
            <div class="service-stats-wrap">
              ${renderServiceStatsHtml(svc, windowDays)}
              <button type="button" class="btn btn-sm" data-toggle-panel="svc:${esc(svc.id)}">${isExpanded ? `收起 ${windowDays} 天趋势` : `展开 ${windowDays} 天趋势`}</button>
            </div>
          </div>
          ${isExpanded ? renderBarsHtml(svc, windowDays) : ""}
        </div>
      `;
    })
    .join("");
}

function renderDeclarativeSection(
  sec: RegionSectionSpec,
  svcs: ServiceView[],
  data: StatusResponse,
  expandedPanels: Set<string>,
): string {
  if (svcs.length === 0) return "";
  if (sec.layout === "relay-tile-grid") {
    return renderPackedRelayGrid(svcs, data.windowDays, data.authenticated, expandedPanels, sec);
  }
  if (sec.layout === "backup-pack") {
    return renderTaiwanBackupPack(svcs, data.windowDays, expandedPanels, sec);
  }
  if (sec.layout === "runner-pack") {
    return renderCiRunnersPack(svcs, data.windowDays, expandedPanels, sec);
  }
  if (sec.layout === "compact-toggle-list") {
    return `<div class="service-list">${renderCompactEdgeServices(svcs, data.windowDays, expandedPanels)}</div>`;
  }

  const titleText = data.authenticated ? sec.adminTitle : (sec.publicTitle ?? sec.adminTitle);
  const badgeHtml =
    data.authenticated && sec.adminBadge ? `<span class="badge badge-neutral">${esc(sec.adminBadge)}</span>` : "";
  const metaRightHtml =
    data.authenticated && sec.metaRight
      ? `<span class="mono" style="font-size:0.75rem;color:var(--text-muted)">${esc(sec.metaRight)}</span>`
      : "";

  if (titleText && sec.metaRight) {
    return `
      <div class="subpack-section">
        <div class="subpack-header">
          <div class="subpack-title">${badgeHtml}<strong>${esc(titleText)}</strong></div>
          ${metaRightHtml}
        </div>
        <div class="service-list">
          ${svcs.map((s) => renderServiceRow(s, data.windowDays, Boolean(sec.compactRows))).join("")}
        </div>
      </div>
    `;
  }

  const inlineHeader = titleText
    ? `<div class="subpack-header subpack-header-inline"><div class="subpack-title">${badgeHtml}<strong>${esc(titleText)}</strong></div></div>`
    : "";
  return `
    ${inlineHeader}
    <div class="service-list">
      ${svcs.map((s) => renderServiceRow(s, data.windowDays, Boolean(sec.compactRows))).join("")}
    </div>
  `;
}

function renderRegionBody(reg: RegionView, data: StatusResponse, expandedPanels: Set<string>): string {
  const configuredReg = INSTANCE_CONFIG.regions.find((r) => r.id === reg.id);
  const sections = reg.sections ?? configuredReg?.sections;

  if (!sections || sections.length === 0) {
    const regionSvcs = data.services.filter((s) => s.region === reg.id);
    if (regionSvcs.length === 0) return "";
    return `
      ${renderHostStrip(reg.id, data, expandedPanels)}
      <div class="service-list">
        ${regionSvcs.map((s) => renderServiceRow(s, data.windowDays, false)).join("")}
      </div>
    `;
  }

  // Match services belonging to this region OR explicitly assigned to cross-region groups (like ci-runners in gcp)
  const sectionGroups = new Set(sections.map((s) => s.group));
  const otherRegionClaimedGroups = new Set<string>();
  for (const r of INSTANCE_CONFIG.regions) {
    if (r.id === reg.id) continue;
    for (const s of r.sections ?? []) otherRegionClaimedGroups.add(s.group);
  }

  const sectionHtmls = sections
    .map((sec) => {
      const svcs = data.services.filter(
        (s) =>
          s.group === sec.group &&
          (s.region === reg.id || (!otherRegionClaimedGroups.has(sec.group) && sectionGroups.has(s.group))),
      );
      return renderDeclarativeSection(sec, svcs, data, expandedPanels);
    })
    .filter(Boolean);

  if (sectionHtmls.length === 0) return "";
  return `${renderHostStrip(reg.id, data, expandedPanels)}${sectionHtmls.join("")}`;
}

function renderServiceMatrixToolbar(data: StatusResponse, currentDays: number): string {
  const title = data.authenticated
    ? INSTANCE_CONFIG.brand.matrixTitles.adminText
    : INSTANCE_CONFIG.brand.matrixTitles.publicText;
  return `
    <div class="matrix-toolbar" aria-label="${esc(tr("服务状态时间窗口控制", "Availability window controls"))}">
      <div class="matrix-toolbar-left">
        <h2 class="matrix-toolbar-title">${esc(title)}</h2>
        <div class="matrix-status-legend" aria-hidden="true">
          <span><i class="status-dot status-operational"></i>${esc(tr("正常", "Operational"))}</span>
          <span><i class="status-dot status-degraded"></i>${esc(tr("波动", "Degraded"))}</span>
          <span><i class="status-dot status-outage"></i>${esc(tr("异常", "Outage"))}</span>
        </div>
      </div>
      <div class="matrix-toolbar-right">
        <span class="matrix-window-label">${esc(tr("统计窗口", "Window"))}</span>
        <div class="segmented" role="group" aria-label="${esc(tr("历史可用率统计窗口", "Uptime history window"))}">
          <button type="button" class="seg-btn" data-days="30" aria-pressed="${currentDays === 30 ? "true" : "false"}">${esc(tr("近 30 天", "30 Days"))}</button>
          <button type="button" class="seg-btn" data-days="90" aria-pressed="${currentDays === 90 ? "true" : "false"}">${esc(tr("近 90 天", "90 Days"))}</button>
        </div>
      </div>
    </div>
  `;
}

function renderIncidentHistory(incidents: IncidentView[]): string {
  const resolved = incidents.filter((i) => i.status !== "open");
  const openCount = incidents.length - resolved.length;
  if (incidents.length === 0) {
    return `
      <section class="section-card">
        <h2>${esc(tr("异常事件历史（近 14 天）", "Incident History (Last 14 Days)"))}</h2>
        <p class="banner-sub" style="margin:0">${esc(tr("近 14 天内无连续故障事件记录，所有监测链路保持平稳。", "No continuous service incidents recorded in the past 14 days."))}</p>
      </section>
    `;
  }
  if (resolved.length === 0 && openCount > 0) {
    return `
      <section class="section-card">
        <h2>${esc(tr("已恢复事件归档（近 14 天）", "Resolved Incidents (Last 14 Days)"))}</h2>
        <p class="banner-sub" style="margin:0">${esc(tr("当前活跃事件已在页面顶部高亮置顶；近 14 天内暂无其他已结案历史事件。", "Active incidents are pinned at the top; no other resolved incidents in the past 14 days."))}</p>
      </section>
    `;
  }
  const items = resolved
    .map(
      (inc) => `
      <div class="incident-item">
        <div class="incident-head">
          <span>${esc(inc.title)}</span>
          <span class="badge badge-ok">${esc(tr("已恢复", "Resolved"))}</span>
        </div>
        <div class="incident-body">${esc(inc.summary)} · ${esc(tr("开始于", "Started"))} ${fmtLocalTime(inc.startedAt)}${inc.resolvedAt ? ` · ${esc(tr("恢复于", "Resolved"))} ${fmtLocalTime(inc.resolvedAt)}` : ""}</div>
      </div>`,
    )
    .join("");
  return `<section class="section-card"><h2>${esc(tr("已恢复事件归档（近 14 天）", "Resolved Incidents (Last 14 Days)"))}</h2><div class="incident-list">${items}</div></section>`;
}

function renderRuntimeEnvironmentMatrix(runtimeEnv: RuntimeEnvironmentReport | undefined): string {
  if (!runtimeEnv || runtimeEnv.items.length === 0) return "";
  const hostLabel = (host: string, state: string): { text: string; cls: string } => {
    if (state === "missing_required") return { text: "缺少必需配置", cls: "badge-bad" };
    if (state === "optional_unconfigured") return { text: "可选未配", cls: "badge-neutral" };
    if (state === "ready_edge_federated") return { text: "边缘网关桥接", cls: "badge-ok" };
    if (host === "both") return { text: "主备双端共享", cls: "badge-ok" };
    if (host === "edge") return { text: "边缘节点承载", cls: "badge-ok" };
    return { text: "主站直连就绪", cls: "badge-ok" };
  };

  const cards = runtimeEnv.items
    .map((item) => {
      const badge = hostLabel(item.activeHost, item.state);
      return `
        <div class="mini-item">
          <div style="min-width:0">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
              <strong>${esc(item.label)}</strong>
              <span class="mono" style="font-size:0.72rem;color:var(--text-muted)">${esc(item.envKeys.join(" / "))}</span>
            </div>
            <div class="resource-id-sub">${esc(item.detail)}</div>
          </div>
          <span class="badge ${badge.cls}">${badge.text}</span>
        </div>
      `;
    })
    .join("");

  const archSummary =
    runtimeEnv.architecture === "dual-cloud"
      ? `双云主备协同（主站 ${runtimeEnv.primaryRuntime} · 边缘联邦桥接${runtimeEnv.edgeFederated ? "已连通" : "待机"}）`
      : `单运行时模式（${runtimeEnv.primaryRuntime}）`;

  return `
    <div class="detail-section" style="margin-top:14px">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:8px">
        <strong class="detail-section-title" style="margin:0">服务器运行环境与跨云凭据归属矩阵（零密钥明文暴露）</strong>
        <span class="mono" style="font-size:0.75rem;color:var(--text-muted)">${esc(archSummary)}</span>
      </div>
      <div class="mini-grid">${cards}</div>
    </div>
  `;
}

function renderAdminBillingTable(data: StatusResponse, expandedPanels: Set<string>): string {
  if (!data.authenticated) return "";
  if (!data.billing) {
    if (!data.runtimeEnv && !data.dataSources) return "";
    return `
      <section class="section-card">
        <div class="ops-drawer" style="margin-top:0">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px">
            <strong style="font-size:0.88rem">数据源连通状态与跨云服务器运行环境自检</strong>
            <button type="button" class="btn btn-sm" data-toggle-panel="ops:drawer">${expandedPanels.has("ops:drawer") ? "收起面板" : "展开环境自检"}</button>
          </div>
          ${expandedPanels.has("ops:drawer") ? renderRuntimeEnvironmentMatrix(data.runtimeEnv) : ""}
        </div>
      </section>
    `;
  }
  const tx = data.billing.tencent;
  const gcp = data.billing.gcp;
  const activeItems = data.billing.baselineItems.filter((i) => i.statusTag !== "refunded_recycling");
  const recyclingItems = data.billing.baselineItems.filter((i) => i.statusTag === "refunded_recycling");

  const iconForItem = (item: (typeof activeItems)[number]): TelemetryIconKind => {
    const id = item.id.toLowerCase();
    if (id.includes("backup") || id.includes("gcs")) return "backup";
    if (id.includes("spot") || id.includes("ci") || id.includes("runner")) return "runner";
    if (id.includes("resend") || id.includes("mail")) return "mail";
    if (id.includes("edge") || id.includes("cloudflare")) return "globe";
    if (id.includes("gateway")) return "shield";
    if (id.includes("cloudrun") || id.includes("tke")) return "cloud";
    return "server";
  };

  const providerPillClass = (region: string): string => {
    if (region === "gcp") return "billing-provider-pill is-gcp";
    if (region === "edge") return "billing-provider-pill is-edge";
    return "billing-provider-pill is-tx";
  };

  const modelPillHtml = (item: (typeof activeItems)[number]): string => {
    if (item.statusTag === "free_tier") {
      return `<span class="billing-model-pill is-free">永久免费套餐</span>`;
    }
    if (item.statusTag === "grant_covered") {
      return `<span class="billing-model-pill is-grant">按量 · 赠金抵扣</span>`;
    }
    if (item.statusTag === "refunded_recycling") {
      return `<span class="billing-model-pill is-muted">${esc(item.billingModel)}</span>`;
    }
    if (item.billingModel.includes("按量")) {
      return `<span class="billing-model-pill is-payg">${esc(item.billingModel)}</span>`;
    }
    return `<span class="billing-model-pill is-paid">${esc(item.billingModel)}</span>`;
  };

  const renewalBadgeHtml = (item: (typeof activeItems)[number]): string => {
    if (item.statusTag === "free_tier" && item.expiresAt === "永久免费") {
      return `<span class="badge badge-ok">长期有效</span>`;
    }
    if (item.statusTag === "grant_covered") {
      return `<span class="badge badge-neutral">随订阅赠金抵扣</span>`;
    }
    if (item.statusTag === "refunded_recycling") {
      return `<span class="badge badge-neutral">已停止计费</span>`;
    }
    if (item.billingModel.includes("按量")) {
      return `<span class="badge badge-neutral">按量后付</span>`;
    }
    return item.autoRenew ? `<span class="badge badge-ok">自动续费</span>` : `<span class="badge badge-neutral">到期前手动续费</span>`;
  };

  const renderSpecChips = (spec: string): string =>
    `<div class="billing-spec-list">${spec
      .split(/\s*[·+]\s*/)
      .filter(Boolean)
      .map((part) => `<span class="billing-spec-chip">${esc(part.trim())}</span>`)
      .join("")}</div>`;

  const renderRows = (items: typeof activeItems) =>
    items
      .map(
        (item) => `
      <tr>
        <th scope="row">
          <div class="billing-res-cell">
            <span class="billing-res-icon">${telemetryIcon(iconForItem(item))}</span>
            <div style="min-width:0">
              <div>${esc(item.resourceName)}</div>
              ${item.resourceId ? `<div class="resource-id-sub mono">${esc(item.resourceId)}</div>` : ""}
            </div>
          </div>
        </th>
        <td data-label="云域">
          <span class="${providerPillClass(item.region)}">${telemetryIcon(item.region === "edge" ? "globe" : "cloud")}<span>${esc(item.provider)}</span></span>
        </td>
        <td data-label="规格">${renderSpecChips(item.spec)}</td>
        <td data-label="费用">
          <div class="billing-cost-cell">
            ${modelPillHtml(item)}
            <div class="billing-cost-sub mono">${esc(item.currencyLabel)}</div>
          </div>
        </td>
        <td data-label="到期与续费">
          <div class="billing-expiry-cell">
            <span class="billing-expiry-date mono">${telemetryIcon("calendar")}<span>${esc(item.expiresAt)}</span></span>
            ${renewalBadgeHtml(item)}
          </div>
        </td>
        <td data-label="备注">${esc(item.notes)}</td>
      </tr>`,
      )
      .join("");

  const billingSummaryStrip = `
    <div class="billing-summary-pills">
      ${renderMetricPill({ icon: "wallet", label: "固定包年/月", value: `¥${tx.fixedMonthlyCny.toFixed(0)}/月`, tone: "neutral" })}
      ${renderMetricPill({ icon: "cloud", label: "腾讯云按量上限", value: `预算 ¥${tx.monthlyBudgetCny}`, tone: "neutral" })}
      ${renderMetricPill({ icon: "cpu", label: "GCP 按量", value: `赠金抵扣 · 实付 $${gcp.netOutOfPocketUsd.toFixed(2)}`, tone: gcp.netOutOfPocketUsd > 0 ? "warn" : "ok" })}
      ${renderMetricPill({ icon: "globe", label: "免费托管套餐", value: `${activeItems.filter((i) => i.statusTag === "free_tier").length} 项 ($0)`, tone: "ok" })}
    </div>
  `;

  const productChips =
    tx.productBreakdown.length > 0
      ? `<div class="mini-grid" style="margin-bottom:14px">${tx.productBreakdown
          .map((p) => `<div class="mini-item"><span>${esc(p.productName)}</span><strong>¥${p.realCostCny.toFixed(2)}</strong></div>`)
          .join("")}</div>`
      : "";

  const ds = data.dataSources ?? {};
  const sourceChips = Object.entries(ds)
    .map(([k, v]) => {
      const ok = v.ok ?? (v.configured && !v.lastError);
      const modeText = dataSourceModeLabel(v.sourceMode);
      const subParts: string[] = [];
      if (modeText) subParts.push(modeText);
      if (v.updatedAt) subParts.push(`同步于 ${fmtLocalTime(v.updatedAt)}`);
      if (typeof v.alertsCount === "number" && v.alertsCount > 0) subParts.push(`${v.alertsCount} 项预警`);
      if (v.lastError) subParts.push(`异常：${v.lastError}`);
      const badgeCls = ok ? "badge-ok" : v.configured ? "badge-warn" : "badge-neutral";
      const badgeText = ok ? "已连通" : v.configured ? "同步异常" : "可选未配";
      return `
        <div class="mini-item">
          <div style="min-width:0">
            <strong>${esc(dataSourceLabel(k))}</strong>
            ${subParts.length > 0 ? `<div class="resource-id-sub">${esc(subParts.join(" · "))}</div>` : ""}
          </div>
          <span class="badge ${badgeCls}">${badgeText}</span>
        </div>`;
    })
    .join("");

  const showRecycling = expandedPanels.has("billing:recycling");
  const recyclingSection =
    recyclingItems.length > 0
      ? `
      <div class="ops-drawer">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px">
          <span style="font-size:0.84rem;color:var(--text-muted)"><strong>已退费待自动回收归档（${recyclingItems.length} 项）</strong> · 已停止计费，回收窗口期满后云端自动清除</span>
          <button type="button" class="btn btn-sm" data-toggle-panel="billing:recycling">${showRecycling ? "收起归档" : "查看退费归档"}</button>
        </div>
        ${
          showRecycling
            ? `<div class="table-wrapper" style="margin-top:10px"><table class="billing-table"><tbody>${renderRows(recyclingItems)}</tbody></table></div>`
            : ""
        }
      </div>`
      : "";

  return `
    <section class="section-card">
      <div class="subpack-header" style="padding:0;border:0;background:transparent;margin-bottom:12px">
        <h2 style="margin:0">跨云资源、成本与续费台账</h2>
        <span class="mono" style="font-size:0.75rem;color:var(--text-muted)">${activeItems.length} 项在役资源${recyclingItems.length > 0 ? ` · ${recyclingItems.length} 项退费待回收` : ""}</span>
      </div>
      ${billingSummaryStrip}
      ${productChips}
      <div class="table-wrapper" tabindex="0" role="region" aria-labelledby="billing-table-caption">
        <table class="billing-table">
          <caption id="billing-table-caption">${esc(tx.snapshotNote)}</caption>
          <thead>
            <tr>
              <th>资源实例与标识</th>
              <th>所属云域</th>
              <th>规格与配额</th>
              <th>计费模型</th>
              <th>到期与续费</th>
              <th>架构职责与治理备注</th>
            </tr>
          </thead>
          <tbody>${renderRows(activeItems)}</tbody>
        </table>
      </div>
      ${recyclingSection}

      <div class="ops-drawer">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px">
          <strong style="font-size:0.88rem">数据源连通状态、跨云服务器环境与手工账单校对</strong>
          <button type="button" class="btn btn-sm" data-toggle-panel="ops:drawer">${expandedPanels.has("ops:drawer") ? "收起面板" : "展开自检与校对"}</button>
        </div>
        ${
          expandedPanels.has("ops:drawer")
            ? `
          <div class="mini-grid" style="margin-top:10px">${sourceChips}</div>
          ${renderRuntimeEnvironmentMatrix(data.runtimeEnv)}
          <form id="manual-billing-form" class="inline-form">
            <label class="field">可用余额 (¥)<input name="balanceCny" type="number" step="0.01" value="${tx.balanceCny ?? ""}" /></label>
            <label class="field">本月已耗 (¥)<input name="monthSpendCny" type="number" step="0.01" value="${tx.monthSpendCny ?? ""}" /></label>
            <label class="field">月度预算 (¥)<input name="monthlyBudgetCny" type="number" step="1" value="${tx.monthlyBudgetCny}" /></label>
            <button type="submit" class="btn btn-primary">保存手工校对快照</button>
          </form>
        `
            : ""
        }
      </div>
    </section>
  `;
}

export function renderStatusDashboardView(
  appRoot: HTMLElement,
  data: StatusResponse,
  opts: StatusDashboardOptions,
): void {
  document.title = data.authenticated ? INSTANCE_CONFIG.brand.adminDashboardTitle : INSTANCE_CONFIG.brand.siteTitle;

  const prevCloudCanvas = appRoot.querySelector<HTMLElement>("#cloud-topo-canvas-scroll");
  const prevCloudScroll = prevCloudCanvas
    ? { left: prevCloudCanvas.scrollLeft, top: prevCloudCanvas.scrollTop }
    : null;

  const headline = overallHeadline(data);
  const onlineCount = data.healthOverview?.activeOnline ?? data.services.filter((s) => s.ok).length;
  const totalCount = data.healthOverview?.activeTotal ?? data.services.length;
  const avgLatencyMs = computeAvgHttpLatencyMs(data.services);
  const openIncidents = data.incidents.filter((i) => i.status === "open");

  const bannerHtml = `
    <section class="banner banner-${data.overallState}" aria-label="系统总体运行状态">
      <div class="banner-left">
        <span class="status-dot-wrap status-dot-wrap-${data.overallState}">
          <span class="status-dot status-${data.overallState}"></span>
        </span>
        <div>
          <h1>${esc(headline.title)}</h1>
          <p class="banner-sub">${esc(headline.sub)}</p>
        </div>
      </div>
      <div class="banner-right">
        ${avgLatencyMs !== null ? `<span class="banner-stat-pill tabular">${esc(tr("均值响应", "Avg Latency"))} <strong>${avgLatencyMs} ms</strong></span>` : ""}
        <span class="badge ${badgeClassForState(data.overallState)}">${onlineCount} / ${totalCount} ${esc(tr("项在线", "Online"))}</span>
      </div>
    </section>
  `;

  const matrixToolbarHtml = renderServiceMatrixToolbar(data, opts.currentDays);

  const regionsHtml = data.regions
    .map((reg) => {
      const body = renderRegionBody(reg, data, opts.expandedPanels);
      if (!body) return "";
      return `
        <section class="region-card" data-region-id="${esc(reg.id)}">
          <div class="region-header">
            <div class="region-title-wrap">
              <div class="region-title-row">
                <h2>${esc(reg.name)}</h2>
                <span class="badge ${(reg.badgeTone ?? INSTANCE_CONFIG.regions.find((r) => r.id === reg.id)?.badgeTone) === "ok" ? "badge-ok" : "badge-neutral"}">${esc(reg.tierLabel)}</span>
              </div>
              <p class="region-subtitle">${esc(reg.subtitle)}</p>
            </div>
            <div class="region-meta">
              ${reg.costSummary ? `<span class="badge badge-neutral">${esc(reg.costSummary)}</span>` : ""}
            </div>
          </div>
          ${body}
        </section>
      `;
    })
    .join("");

  const degradedNoticeHtml =
    data.authenticated && data.degradedMode?.message
      ? `<aside class="notice-bar notice-bar-warn" role="status"><strong>降级运行提示：</strong>${esc(data.degradedMode.message)}</aside>`
      : "";
  const dashboardNoticeHtml =
    data.authenticated && opts.dashboardNotice
      ? `<aside class="notice-bar notice-bar-warn" role="status">${esc(opts.dashboardNotice)}</aside>`
      : "";

  const activeIncidentsHtml = renderActiveIncidentsSpotlight(openIncidents);
  const topologyHtml = renderCloudTopologySection(data, opts.cloudTopoState);
  const incidentHistoryHtml = renderIncidentHistory(data.incidents);

  appRoot.innerHTML = data.authenticated
    ? [
        bannerHtml,
        degradedNoticeHtml,
        dashboardNoticeHtml,
        activeIncidentsHtml,
        renderAdminBillingKpis(data),
        topologyHtml,
        matrixToolbarHtml,
        regionsHtml,
        incidentHistoryHtml,
        renderAdminBillingTable(data, opts.expandedPanels),
      ].join("")
    : [
        bannerHtml,
        activeIncidentsHtml,
        matrixToolbarHtml,
        regionsHtml,
        topologyHtml,
        incidentHistoryHtml,
      ].join("");

  bindCloudTopologyEvents(appRoot, opts.cloudTopoState, opts.onRerender, prevCloudScroll);

  appRoot.querySelectorAll<HTMLButtonElement>(".seg-btn[data-days]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const days = Number(btn.dataset.days);
      if ((days === 30 || days === 90) && days !== opts.currentDays) {
        opts.onDaysChange(days);
      }
    });
  });

  appRoot.querySelectorAll<HTMLButtonElement>("[data-toggle-panel]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.togglePanel!;
      if (opts.expandedPanels.has(id)) opts.expandedPanels.delete(id);
      else opts.expandedPanels.add(id);
      opts.onRerender();
    });
  });

  const form = document.getElementById("manual-billing-form") as HTMLFormElement | null;
  form?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const resp = await fetch("/api/admin/billing-snapshot", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        balanceCny: Number(fd.get("balanceCny")),
        monthSpendCny: Number(fd.get("monthSpendCny")),
        monthlyBudgetCny: Number(fd.get("monthlyBudgetCny")),
      }),
    });
    if (!resp.ok) {
      const errBody = (await resp.json().catch(() => null)) as { message?: string } | null;
      opts.onNoticeChange(errBody?.message || `保存快照失败 (${resp.status})`);
      opts.onRerender();
      return;
    }
    opts.onNoticeChange("");
    await opts.onReloadStatus();
  });
}
