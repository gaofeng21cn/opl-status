import { HOST_MAP } from "../catalog.ts";
import {
  evaluateDlGitHubQuotaAlerts,
  evaluateDlPrewarmAlertTransition,
  type DlPrewarmAlertState,
} from "./http-probes.ts";
import {
  getKvCache,
  MAX_TELEMETRY_FUTURE_SKEW_MS,
  normalizeTelemetryCollectedAt,
  setKvCache,
} from "../storage.ts";
import type { HostNetworkMetrics, HostTelemetryPayload, IncidentTransition, RegionId } from "../types.ts";

const TRAFFIC_STATE_TTL_SEC = 90 * 86_400;
const GIB = 1024 ** 3;
const RETRANS_WARN_PCT = 6.0;
const RETRANS_MIN_OUT_SEGS = 100;
const RETRANS_ALERT_MIN_OUT_SEGS = 5000;
const SENDQ_WARN_BYTES = 262_144; // 256 KiB
const DEFAULT_SENDQ_MIN_CONGESTED = 2;
const STREAK_REQUIRED = 2;
const RETRANS_STREAK_REQUIRED = 3;
const SEVERE_RETRANS_PCT = 20.0;
const SEVERE_RETRANS_STREAK = 6; // 30 min consecutive
const SEVERE_SENDQ_BYTES = 2_097_152; // 2 MiB
const SEVERE_SENDQ_STREAK = 4; // 20 min consecutive
const SEVERE_SENDQ_MIN_CONGESTED = 2;
const SEVERE_BURST_MULTIPLIER = 1.4;
const SEVERE_BURST_STREAK = 4;

interface RecentTrafficDelta {
  tsMs: number;
  bytes: number;
}

export interface HostTrafficState {
  lastCollectedAt: string;
  lastRxBytes: number;
  lastTxBytes: number;
  lastOutSegs: number | null;
  lastRetransSegs: number | null;
  lastRxMbps: number | null;
  lastTxMbps: number | null;
  lastTcpRetransPct: number | null;
  dayUtc: string;
  dayRxBytes: number;
  dayTxBytes: number;
  monthUtc: string;
  monthRxBytes: number;
  monthTxBytes: number;
  recentDeltas: RecentTrafficDelta[];
  retransStreak: number;
  sendqStreak: number;
  burstStreak: number;
  resolveStreak?: number;
  activeNetAlerts: Record<string, string>;
  activeNetAlertSeverity?: "major" | "minor";
}

function roundTo(val: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(val * factor) / factor;
}

function safeNonNegCounter(raw: unknown): number | null {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) return null;
  return Math.floor(raw);
}

function counterDelta(cur: number, prev: number | null | undefined): number {
  if (typeof prev !== "number" || !Number.isFinite(prev) || prev < 0) return 0;
  return cur >= prev ? cur - prev : cur;
}

function extractRawNetwork(payload: HostTelemetryPayload): HostNetworkMetrics | null {
  if (payload.network && typeof payload.network === "object") {
    const rxBytes = safeNonNegCounter(payload.network.rxBytes ?? payload.host.eth0RxBytes);
    const txBytes = safeNonNegCounter(payload.network.txBytes ?? payload.host.eth0TxBytes);
    if (rxBytes === null || txBytes === null) return null;
    return {
      ...payload.network,
      iface: String(payload.network.iface || "eth0").trim() || "eth0",
      rxBytes,
      txBytes,
    };
  }
  const rxBytes = safeNonNegCounter(payload.host.eth0RxBytes);
  const txBytes = safeNonNegCounter(payload.host.eth0TxBytes);
  if (rxBytes === null || txBytes === null) return null;
  return {
    iface: "eth0",
    rxBytes,
    txBytes,
  };
}

function stripNetAlerts(alerts: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(alerts ?? {})) {
    if (!k.startsWith("net:")) out[k] = v;
  }
  return out;
}

export async function processHostNetworkTelemetry(
  db: D1Database,
  hostId: string,
  region: RegionId,
  payload: HostTelemetryPayload,
  nowIso: string,
): Promise<{
  payload: HostTelemetryPayload;
  transitions: IncidentTransition[];
}> {
  const rawNet = extractRawNetwork(payload);
  if (!rawNet) {
    return { payload, transitions: [] };
  }

  const cacheKey = `host:traffic:v1:${hostId}`;
  const parsedNowMs = Date.parse(nowIso);
  const nowMs = Number.isFinite(parsedNowMs) ? parsedNowMs : Date.now();
  const normCollected = normalizeTelemetryCollectedAt(payload.collectedAt, nowMs);
  const collectedIso = normCollected.iso;
  const curMs = normCollected.tsMs;
  const dayUtc = new Date(curMs).toISOString().slice(0, 10);
  const monthUtc = dayUtc.slice(0, 7);

  const prev = await getKvCache<HostTrafficState>(db, cacheKey, nowIso);
  const baseRxBytes = prev && prev.dayUtc === dayUtc ? prev.dayRxBytes : 0;
  const baseTxBytes = prev && prev.dayUtc === dayUtc ? prev.dayTxBytes : 0;
  const baseMonthRxBytes = prev && prev.monthUtc === monthUtc ? prev.monthRxBytes : 0;
  const baseMonthTxBytes = prev && prev.monthUtc === monthUtc ? prev.monthTxBytes : 0;

  let dayRxBytes = baseRxBytes;
  let dayTxBytes = baseTxBytes;
  let monthRxBytes = baseMonthRxBytes;
  let monthTxBytes = baseMonthTxBytes;
  let rxMbps: number | null = rawNet.rxMbps ?? null;
  let txMbps: number | null = rawNet.txMbps ?? null;
  let tcpRetransPct: number | null = rawNet.tcpRetransPct ?? null;
  let recentDeltas: RecentTrafficDelta[] = Array.isArray(prev?.recentDeltas)
    ? prev.recentDeltas.filter((item) => item && Number.isFinite(item.tsMs) && curMs - item.tsMs <= 3_600_000)
    : [];

  let dOutSegs = 0;
  let shouldAdvanceCounters = true;

  if (prev) {
    const prevMs = Date.parse(prev.lastCollectedAt);
    // Self-heal watermarks corrupted by legacy NaN or far-future (>+300s) collectedAt values.
    const prevPoisoned = !Number.isFinite(prevMs) || prevMs > nowMs + MAX_TELEMETRY_FUTURE_SKEW_MS;
    const dtSec = prevPoisoned ? 0 : (curMs - prevMs) / 1000;

    if (!prevPoisoned && dtSec <= 0) {
      shouldAdvanceCounters = false;
      rxMbps = prev.lastRxMbps;
      txMbps = prev.lastTxMbps;
      tcpRetransPct = prev.lastTcpRetransPct;
    } else if (!prevPoisoned) {
      const dRx = counterDelta(rawNet.rxBytes, prev.lastRxBytes);
      const dTx = counterDelta(rawNet.txBytes, prev.lastTxBytes);
      dayRxBytes += dRx;
      dayTxBytes += dTx;
      monthRxBytes += dRx;
      monthTxBytes += dTx;
      recentDeltas.push({ tsMs: curMs, bytes: dRx + dTx });

      if (dtSec >= 10 && dtSec <= 3600) {
        rxMbps = roundTo((dRx * 8) / dtSec / 1_000_000, 2);
        txMbps = roundTo((dTx * 8) / dtSec / 1_000_000, 2);
      } else {
        rxMbps = rawNet.rxMbps ?? prev.lastRxMbps ?? null;
        txMbps = rawNet.txMbps ?? prev.lastTxMbps ?? null;
      }

      const curOut = safeNonNegCounter(rawNet.tcpOutSegs);
      const curRetrans = safeNonNegCounter(rawNet.tcpRetransSegs);
      if (curOut !== null && curRetrans !== null && prev.lastOutSegs !== null && prev.lastRetransSegs !== null) {
        dOutSegs = counterDelta(curOut, prev.lastOutSegs);
        const dRetrans = counterDelta(curRetrans, prev.lastRetransSegs);
        if (dOutSegs >= RETRANS_MIN_OUT_SEGS) {
          tcpRetransPct = roundTo((dRetrans / dOutSegs) * 100, 2);
        } else if (dRetrans < 20) {
          tcpRetransPct = 0;
        } else {
          tcpRetransPct = rawNet.tcpRetransPct ?? prev.lastTcpRetransPct ?? null;
        }
      }
    }
  }

  recentDeltas = recentDeltas.filter((item) => curMs - item.tsMs <= 3_600_000);
  const hourBytes = recentDeltas.reduce((acc, item) => acc + Math.max(0, item.bytes), 0);
  const hourTotalGib = roundTo(hourBytes / GIB, 3);
  const todayRxGib = roundTo(dayRxBytes / GIB, 3);
  const todayTxGib = roundTo(dayTxBytes / GIB, 3);
  const monthRxGib = roundTo(monthRxBytes / GIB, 2);
  const monthTxGib = roundTo(monthTxBytes / GIB, 2);

  let retransStreak = prev?.retransStreak ?? 0;
  let sendqStreak = prev?.sendqStreak ?? 0;
  let burstStreak = prev?.burstStreak ?? 0;
  let resolveStreak = prev?.resolveStreak ?? 0;
  const activeNetAlerts: Record<string, string> = {};
  const hostSpec = HOST_MAP.get(hostId);
  const prevNetAlerts = prev?.activeNetAlerts ?? {};
  const hadAlert = Object.keys(prevNetAlerts).length > 0;
  const prevSeverity: "major" | "minor" = prev?.activeNetAlertSeverity ?? "major";
  let nextSeverity: "major" | "minor" | undefined = prev?.activeNetAlertSeverity;
  let curSeverity: "major" | "minor" = "minor";

  if (shouldAdvanceCounters) {
    const retransWarnPct = hostSpec?.thresholds.retransWarnPct ?? RETRANS_WARN_PCT;
    const retransMinOutSegs = hostSpec?.thresholds.retransMinOutSegs ?? RETRANS_ALERT_MIN_OUT_SEGS;
    const retransStreakRequired = hostSpec?.thresholds.retransStreakRequired ?? RETRANS_STREAK_REQUIRED;
    const sendqWarnBytes = hostSpec?.thresholds.sendqWarnBytes ?? SENDQ_WARN_BYTES;
    const sendqStreakRequired = hostSpec?.thresholds.sendqStreakRequired ?? STREAK_REQUIRED;
    const sendqMinCongested = hostSpec?.thresholds.sendqMinCongestedSockets ?? DEFAULT_SENDQ_MIN_CONGESTED;
    const resolveStreakRequired = Math.max(1, Math.floor(hostSpec?.thresholds.resolveStreakRequired ?? 1));

    const highRetrans =
      typeof tcpRetransPct === "number" &&
      tcpRetransPct >= retransWarnPct &&
      (dOutSegs >= retransMinOutSegs || prev?.lastOutSegs === null);
    retransStreak = highRetrans ? retransStreak + 1 : 0;

    const maxSendQ = safeNonNegCounter(rawNet.maxSendQBytes) ?? 0;
    const rawCongested = safeNonNegCounter(rawNet.congestedSockets);
    const sendqCongestedOk = rawCongested === null ? true : rawCongested >= sendqMinCongested;
    sendqStreak = maxSendQ >= sendqWarnBytes && sendqCongestedOk ? sendqStreak + 1 : 0;

    const burstMbpsLimit = hostSpec?.thresholds.burstTotalMbps;
    const burstHourGibLimit = hostSpec?.thresholds.burstHourGib;
    const totalMbps = (rxMbps ?? 0) + (txMbps ?? 0);
    const isBurst =
      (typeof burstMbpsLimit === "number" && totalMbps >= burstMbpsLimit) ||
      (typeof burstHourGibLimit === "number" && hourTotalGib >= burstHourGibLimit);
    burstStreak = isBurst ? burstStreak + 1 : 0;

    const evaluatedNetAlerts: Record<string, string> = {};
    if (retransStreak >= retransStreakRequired) {
      evaluatedNetAlerts["net:tcp_retrans"] = `TCP 重传率 ${tcpRetransPct}% 连续 ${retransStreak} 次 >= ${retransWarnPct}%`;
    }
    if (sendqStreak >= sendqStreakRequired) {
      evaluatedNetAlerts["net:sendq_backlog"] = `内核发送队列积压 ${Math.round(maxSendQ / 1024)} KiB 连续 ${sendqStreak} 次 >= ${Math.round(sendqWarnBytes / 1024)} KiB`;
    }
    if (burstStreak >= STREAK_REQUIRED) {
      const titleLabel = hostSpec?.title ?? hostId;
      const alertKey = hostId === "opl-hub-hk" ? "net:hk_traffic_burst" : `net:${hostId}_traffic_burst`;
      evaluatedNetAlerts[alertKey] = `${titleLabel}流量异常升高 (${roundTo(totalMbps, 1)} Mbps / 近1h ${hourTotalGib.toFixed(2)} GiB)`;
    }

    const congestedSockets = rawCongested ?? 0;
    const severeRetrans =
      retransStreak >= Math.max(retransStreakRequired, SEVERE_RETRANS_STREAK) &&
      typeof tcpRetransPct === "number" &&
      tcpRetransPct >= Math.max(retransWarnPct, SEVERE_RETRANS_PCT);
    const severeSendq =
      sendqStreak >= Math.max(sendqStreakRequired, SEVERE_SENDQ_STREAK) &&
      maxSendQ >= Math.max(sendqWarnBytes, SEVERE_SENDQ_BYTES) &&
      congestedSockets >= SEVERE_SENDQ_MIN_CONGESTED;
    const severeBurst =
      burstStreak >= SEVERE_BURST_STREAK &&
      ((typeof burstMbpsLimit === "number" && totalMbps >= burstMbpsLimit * SEVERE_BURST_MULTIPLIER) ||
        (typeof burstHourGibLimit === "number" && hourTotalGib >= burstHourGibLimit * SEVERE_BURST_MULTIPLIER));
    curSeverity = severeRetrans || severeSendq || severeBurst ? "major" : "minor";

    if (Object.keys(evaluatedNetAlerts).length > 0) {
      resolveStreak = 0;
      Object.assign(activeNetAlerts, evaluatedNetAlerts);
    } else if (hadAlert) {
      resolveStreak += 1;
      if (resolveStreak < resolveStreakRequired) {
        Object.assign(activeNetAlerts, prevNetAlerts);
        curSeverity = prevSeverity;
      } else {
        resolveStreak = 0;
      }
    } else {
      resolveStreak = 0;
    }
  } else if (prev?.activeNetAlerts) {
    Object.assign(activeNetAlerts, prev.activeNetAlerts);
    curSeverity = prevSeverity;
  }

  const hasAlert = Object.keys(activeNetAlerts).length > 0;

  const transitions: IncidentTransition[] = [];
  const hostTier = hostSpec?.tier ?? "p1";
  const hostLabel = hostSpec?.title ?? hostId;
  if (!shouldAdvanceCounters) {
    nextSeverity = prev?.activeNetAlertSeverity;
  } else if (!hadAlert && hasAlert) {
    nextSeverity = curSeverity;
    transitions.push({
      eventType: "incident_open",
      serviceId: `host-net:${hostId}`,
      serviceName: `${hostLabel} 链路与网络性能`,
      tier: hostTier,
      region,
      visibility: "private",
      severity: curSeverity,
      statusCode: 0,
      latencyMs: 0,
      summary: Object.values(activeNetAlerts).join("；"),
      occurredAt: collectedIso,
    });
  } else if (hadAlert && hasAlert && prevSeverity === "minor" && curSeverity === "major") {
    nextSeverity = "major";
    transitions.push({
      eventType: "incident_open",
      serviceId: `host-net:${hostId}`,
      serviceName: `${hostLabel} 链路与网络性能`,
      tier: hostTier,
      region,
      visibility: "private",
      severity: "major",
      statusCode: 0,
      latencyMs: 0,
      summary: Object.values(activeNetAlerts).join("；"),
      occurredAt: collectedIso,
    });
  } else if (hadAlert && hasAlert) {
    nextSeverity = prevSeverity === "major" ? "major" : curSeverity;
  } else if (hadAlert && !hasAlert) {
    nextSeverity = undefined;
    transitions.push({
      eventType: "incident_resolved",
      serviceId: `host-net:${hostId}`,
      serviceName: `${hostLabel} 链路与网络性能`,
      tier: hostTier,
      region,
      visibility: "private",
      severity: "minor",
      openedSeverity: prevSeverity,
      statusCode: 200,
      latencyMs: 0,
      summary: `${hostLabel} 网络拥塞/重传或异常流量已恢复正常。`,
      occurredAt: collectedIso,
    });
  } else {
    nextSeverity = undefined;
  }

  const mergedAlerts = {
    ...stripNetAlerts(payload.alerts),
    ...activeNetAlerts,
  };

  const prewarmAlertEntries = Object.entries(mergedAlerts).filter(([k]) => k.startsWith("dl:prewarm_"));
  const pwSnap = payload.dlCache?.prewarm;
  const pwErr = (pwSnap?.lastError ?? "").trim();
  const hasPrewarmAnomaly =
    prewarmAlertEntries.length > 0 ||
    Boolean(pwSnap && (!pwSnap.enabled || pwSnap.failedTargets > 0 || pwErr.length > 0));
  if (hasPrewarmAnomaly && prewarmAlertEntries.length === 0 && pwSnap) {
    if (!pwSnap.enabled) {
      mergedAlerts["dl:prewarm_disabled"] = "download cache silent prewarm is disabled (enabled=false)";
    } else {
      mergedAlerts["dl:prewarm_failed"] = `download cache prewarm failed_targets=${pwSnap.failedTargets} (source=${pwSnap.lastTriggerSource || "prewarm"})${pwErr ? `: ${pwErr.slice(0, 140)}` : ""}`;
    }
  }
  if (payload.dlCache || prewarmAlertEntries.length > 0) {
    const prewarmKey = `alert:dl_prewarm:${hostId}`;
    const prevPw = await getKvCache<DlPrewarmAlertState>(db, prewarmKey, nowIso);
    const prewarmAlertMap: Record<string, string> = {};
    for (const [k, v] of Object.entries(mergedAlerts)) {
      if (k.startsWith("dl:prewarm_")) {
        prewarmAlertMap[k] = v;
      }
    }
    const decision = evaluateDlPrewarmAlertTransition(prevPw, pwSnap, {
      endpointLabel: hostLabel,
      extraAlerts: prewarmAlertMap,
    });
    if (decision.stateChanged) {
      await setKvCache(
        db,
        prewarmKey,
        decision.nextState,
        TRAFFIC_STATE_TTL_SEC,
        Number.isFinite(nowMs) ? nowMs : Date.now(),
      );
    }
    if (decision.transition) {
      transitions.push({
        eventType: decision.transition.eventType,
        serviceId: `dl-prewarm:${hostId}`,
        serviceName: `${hostLabel} 下载镜像静默预热`,
        tier: hostTier,
        region,
        visibility: "private",
        severity: decision.transition.severity,
        ...(decision.transition.openedSeverity ? { openedSeverity: decision.transition.openedSeverity } : {}),
        statusCode: decision.transition.eventType === "incident_resolved" ? 200 : 0,
        latencyMs: pwSnap?.lastDurationMs ?? 0,
        summary: decision.transition.summary,
        occurredAt: collectedIso,
      });
    }
  }

  const derivedGhAlerts = evaluateDlGitHubQuotaAlerts(pwSnap, collectedIso);
  for (const [k, msg] of Object.entries(derivedGhAlerts)) {
    if (!(k in mergedAlerts)) {
      mergedAlerts[k] = msg;
    }
  }
  const ghAlertEntries = Object.entries(mergedAlerts).filter(([k]) => k.startsWith("dl:github_"));
  if (payload.dlCache || ghAlertEntries.length > 0) {
    const ghQuotaKey = `alert:dl_github_quota:${hostId}`;
    const prevGh = await getKvCache<{ active: boolean; summary?: string }>(db, ghQuotaKey, nowIso);
    const curGhMessages = ghAlertEntries.map(([, v]) => v);
    if (curGhMessages.length > 0 && !prevGh?.active) {
      const summary = curGhMessages.join("；");
      await setKvCache(
        db,
        ghQuotaKey,
        { active: true, summary },
        TRAFFIC_STATE_TTL_SEC,
        Number.isFinite(nowMs) ? nowMs : Date.now(),
      );
      transitions.push({
        eventType: "incident_open",
        serviceId: `dl-github-quota:${hostId}`,
        serviceName: `${hostLabel} GitHub API 配额与令牌`,
        tier: hostTier,
        region,
        visibility: "private",
        severity:
          "dl:github_token_fallback" in mergedAlerts || (pwSnap?.githubRateRemaining ?? 1) === 0 ? "major" : "minor",
        statusCode: 0,
        latencyMs: pwSnap?.lastDurationMs ?? 0,
        summary,
        occurredAt: collectedIso,
      });
    } else if (curGhMessages.length === 0 && prevGh?.active) {
      await setKvCache(
        db,
        ghQuotaKey,
        { active: false },
        TRAFFIC_STATE_TTL_SEC,
        Number.isFinite(nowMs) ? nowMs : Date.now(),
      );
      const quotaText =
        (pwSnap?.githubRateLimit ?? 0) > 0
          ? `（当前配额 ${pwSnap?.githubRateRemaining ?? 0}/${pwSnap?.githubRateLimit}）`
          : "";
      transitions.push({
        eventType: "incident_resolved",
        serviceId: `dl-github-quota:${hostId}`,
        serviceName: `${hostLabel} GitHub API 配额与令牌`,
        tier: hostTier,
        region,
        visibility: "private",
        severity: "minor",
        statusCode: 200,
        latencyMs: pwSnap?.lastDurationMs ?? 0,
        summary: `${hostLabel} GitHub API 只读令牌与配额已恢复正常${quotaText}。`,
        occurredAt: collectedIso,
      });
    }
  }

  const enrichedNetwork: HostNetworkMetrics = {
    ...rawNet,
    rxMbps,
    txMbps,
    todayRxGib,
    todayTxGib,
    monthRxGib,
    monthTxGib,
    hourTotalGib,
    tcpRetransPct,
  };

  const nextState: HostTrafficState = shouldAdvanceCounters
    ? {
        lastCollectedAt: collectedIso,
        lastRxBytes: rawNet.rxBytes,
        lastTxBytes: rawNet.txBytes,
        lastOutSegs: safeNonNegCounter(rawNet.tcpOutSegs),
        lastRetransSegs: safeNonNegCounter(rawNet.tcpRetransSegs),
        lastRxMbps: rxMbps,
        lastTxMbps: txMbps,
        lastTcpRetransPct: tcpRetransPct,
        dayUtc,
        dayRxBytes,
        dayTxBytes,
        monthUtc,
        monthRxBytes,
        monthTxBytes,
        recentDeltas,
        retransStreak,
        sendqStreak,
        burstStreak,
        resolveStreak,
        activeNetAlerts,
        ...(nextSeverity ? { activeNetAlertSeverity: nextSeverity } : {}),
      }
    : (prev as HostTrafficState);

  await setKvCache(db, cacheKey, nextState, TRAFFIC_STATE_TTL_SEC, Number.isFinite(nowMs) ? nowMs : Date.now());

  const hasAnyHostAlert = Object.keys(mergedAlerts).length > 0;
  const enrichedPayload: HostTelemetryPayload = {
    ...payload,
    collectedAt: collectedIso,
    verdict: hasAnyHostAlert ? "ALERT" : payload.verdict || "OK",
    host: {
      ...payload.host,
      eth0RxBytes: payload.host.eth0RxBytes ?? rawNet.rxBytes,
      eth0TxBytes: payload.host.eth0TxBytes ?? rawNet.txBytes,
    },
    network: enrichedNetwork,
    alerts: mergedAlerts,
  };

  return { payload: enrichedPayload, transitions };
}
