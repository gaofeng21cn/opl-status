import { MONITORED_HOSTS } from "../../config/instance.config.ts";
import { getUiLocale, pickLocale, tr } from "./i18n.ts";
import type { HealthState } from "./types.ts";

export function esc(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function fmtLocalTime(iso: string | null | undefined): string {
  if (!iso) return tr("暂无记录", "No record");
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(getUiLocale(), {
    hour12: false,
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function fmtRelativeSync(
  iso: string | null | undefined,
  nowMs = Date.now(),
): { relative: string; exact: string; ageMinutes: number | null; isStale: boolean } {
  if (!iso) {
    return {
      relative: tr("等待同步", "Awaiting sync"),
      exact: tr("暂无记录", "No record"),
      ageMinutes: null,
      isStale: false,
    };
  }
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) {
    return { relative: iso, exact: iso, ageMinutes: null, isStale: false };
  }
  const diffSec = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  const ageMinutes = diffSec / 60;
  const exact = fmtLocalTime(iso);
  let relative = tr("刚刚同步", "Synced just now");
  if (diffSec >= 3600) {
    const hrs = Math.floor(diffSec / 3600);
    relative = tr(`${hrs} 小时前同步`, `Synced ${hrs}h ago`);
  } else if (diffSec >= 60) {
    const mins = Math.floor(diffSec / 60);
    relative = tr(`${mins} 分钟前同步`, `Synced ${mins}m ago`);
  }
  return {
    relative,
    exact,
    ageMinutes,
    isStale: ageMinutes >= 12,
  };
}

export function fmtBytes(bytes: number | null | undefined): string {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  return `${Math.round(bytes / 1024)} KiB`;
}

export function fmtMbps(mbps: number | null | undefined): string {
  if (typeof mbps !== "number" || !Number.isFinite(mbps) || mbps < 0) return "--";
  if (mbps < 1) return `${mbps.toFixed(2)} Mbps`;
  if (mbps < 100) return `${mbps.toFixed(1)} Mbps`;
  return `${Math.round(mbps)} Mbps`;
}

export function fmtRatePair(
  rxMbps: number | null | undefined,
  txMbps: number | null | undefined,
): string {
  const hasRx = typeof rxMbps === "number" && Number.isFinite(rxMbps) && rxMbps >= 0;
  const hasTx = typeof txMbps === "number" && Number.isFinite(txMbps) && txMbps >= 0;
  if (!hasRx && !hasTx) return "--";
  const fmtNum = (v: number | null | undefined): string => {
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0) return "--";
    if (v < 1) return v.toFixed(2);
    if (v < 100) return v.toFixed(1);
    return String(Math.round(v));
  };
  return `↓${fmtNum(rxMbps)} / ↑${fmtNum(txMbps)} Mbps`;
}

export function fmtGib(gib: number | null | undefined): string {
  if (typeof gib !== "number" || !Number.isFinite(gib) || gib < 0) return "--";
  if (gib < 1) return `${Math.round(gib * 1024)} MiB`;
  if (gib < 10) return `${gib.toFixed(2)} GiB`;
  return `${gib.toFixed(1)} GiB`;
}

export function daysUntil(dateStr: string, nowMs = Date.now()): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  const target = Date.parse(`${dateStr}T00:00:00Z`);
  return Math.ceil((target - nowMs) / 86_400_000);
}

export function buildDateSeries(days: number, endIso: string): string[] {
  const parsed = Date.parse(`${endIso.slice(0, 10)}T00:00:00Z`);
  const baseMs = Number.isNaN(parsed) ? Date.now() : parsed;
  const out: string[] = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    out.push(new Date(baseMs - i * 86_400_000).toISOString().slice(0, 10));
  }
  return out;
}

export function stateLabel(state: string, optional?: boolean, kind?: string): string {
  switch (state) {
    case "operational":
      return tr("运行正常", "Operational");
    case "degraded":
      return tr("性能波动", "Degraded");
    case "outage":
      return tr("服务异常", "Outage");
    default:
      if (kind === "github_runner") return tr("未接入探针", "Unconfigured");
      return optional ? tr("可选未启用", "Optional") : tr("待采集", "Pending");
  }
}

export function infraStateLabel(state: HealthState): string {
  switch (state) {
    case "operational":
      return tr("运行正常", "Operational");
    case "degraded":
      return tr("性能波动", "Degraded");
    case "outage":
      return tr("离线异常", "Offline");
    default:
      return tr("未知 / 未接入", "Unknown");
  }
}

export function badgeClassForState(state: string): string {
  if (state === "operational") return "badge-ok";
  if (state === "degraded") return "badge-warn";
  if (state === "outage") return "badge-bad";
  return "badge-neutral";
}

export function deliveryStatusMeta(status: string): { label: string; badgeCls: string } {
  switch (status) {
    case "sent":
      return { label: tr("已投递", "Delivered"), badgeCls: "badge-ok" };
    case "partial":
      return { label: tr("部分送达", "Partial"), badgeCls: "badge-warn" };
    case "failed":
      return { label: tr("投递失败", "Failed"), badgeCls: "badge-bad" };
    default:
      return { label: tr("已跳过", "Skipped"), badgeCls: "badge-neutral" };
  }
}

export function deliveryStatusBadge(status: string): string {
  const meta = deliveryStatusMeta(status);
  return `<span class="badge ${meta.badgeCls}">${meta.label}</span>`;
}

export function alertChannelLabel(channel: string): string {
  switch (channel) {
    case "email":
      return tr("邮件通知", "Email");
    case "opl_link_push":
      return tr("OPL Link 手机推送", "OPL Link Push");
    case "webhook":
      return tr("Webhook 机器人", "Webhook Bot");
    default:
      return channel;
  }
}

export function containerHealthLabel(running: boolean, health?: string): string {
  if (!running) return tr("已停止", "Stopped");
  const normalized = (health ?? "").trim().toLowerCase();
  if (normalized === "healthy") return tr("健康", "Healthy");
  if (normalized === "unhealthy") return tr("健康检查异常", "Unhealthy");
  if (normalized === "starting") return tr("启动中", "Starting");
  return tr("运行中", "Running");
}

export function guestStatusLabel(status: string): string {
  const normalized = (status ?? "").trim().toLowerCase();
  if (normalized === "running") return tr("运行中", "Running");
  if (normalized === "stopped") return tr("已停止", "Stopped");
  if (normalized === "paused") return tr("已暂停", "Paused");
  if (normalized === "unknown" || !normalized) return tr("待读取", "Pending");
  return status;
}

export function dataSourceLabel(key: string): string {
  const hostMatch = MONITORED_HOSTS.find((h) => h.dataSourceKey === key);
  if (hostMatch) return pickLocale(hostMatch.dataSourceLabel, hostMatch.dataSourceLabelEn);
  switch (key) {
    case "publicProbes":
      return tr("公开服务 HTTP 探针", "Public HTTP Availability Probes");
    case "gcpCollector":
      return tr("GCP 资源与冷备巡检", "GCP Compute & Backup Collector");
    case "tencentBilling":
      return tr("腾讯云账单与流量包 API", "Tencent Cloud Billing & Traffic API");
    case "githubRunners":
      return tr("GitHub 执行器探针", "GitHub Actions Runners Probe");
    default:
      return key;
  }
}

export function dataSourceModeLabel(mode?: string): string {
  switch (mode) {
    case "live_api":
      return tr("API 实时", "Live API");
    case "bill_derived":
      return tr("账单联动", "Bill-Synced");
    case "manual_snapshot":
      return tr("手工校对", "Manual Snapshot");
    case "baseline":
      return tr("台账基线", "Ledger Baseline");
    default:
      return "";
  }
}

export function isPublicClickableDomain(endpoint?: string): boolean {
  if (!endpoint) return false;
  return /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i.test(endpoint.trim());
}
