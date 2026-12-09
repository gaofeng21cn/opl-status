import { HOST_MAP } from "../catalog.ts";
import { getKvCache, setKvCache } from "../storage.ts";
import type { HostNetworkMetrics, HostTelemetryPayload, IncidentTransition, RegionId } from "../types.ts";

const TRAFFIC_STATE_TTL_SEC = 90 * 86_400;
const GIB = 1024 ** 3;
const RETRANS_WARN_PCT = 3.0;
const RETRANS_MIN_OUT_SEGS = 100;
const RETRANS_ALERT_MIN_OUT_SEGS = 200;
const SENDQ_WARN_BYTES = 262_144; // 256 KiB
const HK_BURST_TOTAL_MBPS = 25.0;
const HK_BURST_HOUR_GIB = 5.0;
const STREAK_REQUIRED = 2;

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
  activeNetAlerts: Record<string, string>;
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
  const collectedIso = payload.collectedAt || nowIso;
  const parsedCurMs = Date.parse(collectedIso);
  const curMs = Number.isFinite(parsedCurMs) ? parsedCurMs : Date.parse(nowIso);
  const dayUtc = new Date(curMs).toISOString().slice(0, 10);
  const monthUtc = dayUtc.slice(0, 7);
  const nowMs = Date.parse(nowIso);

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
    const dtSec = Number.isFinite(prevMs) ? (curMs - prevMs) / 1000 : -1;

    if (dtSec <= 0) {
      shouldAdvanceCounters = false;
      rxMbps = prev.lastRxMbps;
      txMbps = prev.lastTxMbps;
      tcpRetransPct = prev.lastTcpRetransPct;
    } else {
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
  const activeNetAlerts: Record<string, string> = {};

  if (shouldAdvanceCounters) {
    const highRetrans =
      typeof tcpRetransPct === "number" &&
      tcpRetransPct >= RETRANS_WARN_PCT &&
      (dOutSegs >= RETRANS_ALERT_MIN_OUT_SEGS || prev?.lastOutSegs === null);
    retransStreak = highRetrans ? retransStreak + 1 : 0;

    const maxSendQ = safeNonNegCounter(rawNet.maxSendQBytes) ?? 0;
    sendqStreak = maxSendQ >= SENDQ_WARN_BYTES ? sendqStreak + 1 : 0;

    const hostSpec = HOST_MAP.get(hostId);
    const burstMbpsLimit = hostSpec?.thresholds.burstTotalMbps;
    const burstHourGibLimit = hostSpec?.thresholds.burstHourGib;
    const totalMbps = (rxMbps ?? 0) + (txMbps ?? 0);
    const isBurst =
      (typeof burstMbpsLimit === "number" && totalMbps >= burstMbpsLimit) ||
      (typeof burstHourGibLimit === "number" && hourTotalGib >= burstHourGibLimit);
    burstStreak = isBurst ? burstStreak + 1 : 0;

    if (retransStreak >= STREAK_REQUIRED) {
      activeNetAlerts["net:tcp_retrans"] = `TCP 重传率 ${tcpRetransPct}% 连续 ${retransStreak} 次 >= ${RETRANS_WARN_PCT}%`;
    }
    if (sendqStreak >= STREAK_REQUIRED) {
      activeNetAlerts["net:sendq_backlog"] = `内核发送队列积压 ${Math.round(maxSendQ / 1024)} KiB 连续 ${sendqStreak} 次 >= 256 KiB`;
    }
    if (burstStreak >= STREAK_REQUIRED) {
      const titleLabel = hostSpec?.title ?? hostId;
      const alertKey = hostId === "opl-hub-hk" ? "net:hk_traffic_burst" : `net:${hostId}_traffic_burst`;
      activeNetAlerts[alertKey] = `${titleLabel}流量异常升高 (${roundTo(totalMbps, 1)} Mbps / 近1h ${hourTotalGib.toFixed(2)} GiB)`;
    }
  } else if (prev?.activeNetAlerts) {
    Object.assign(activeNetAlerts, prev.activeNetAlerts);
  }

  const prevNetAlerts = prev?.activeNetAlerts ?? {};
  const hadAlert = Object.keys(prevNetAlerts).length > 0;
  const hasAlert = Object.keys(activeNetAlerts).length > 0;

  const hostSpec = HOST_MAP.get(hostId);
  const transitions: IncidentTransition[] = [];
  const hostTier = hostSpec?.tier ?? "p1";
  const hostLabel = hostSpec?.title ?? hostId;
  if (!hadAlert && hasAlert) {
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
  } else if (hadAlert && !hasAlert) {
    transitions.push({
      eventType: "incident_resolved",
      serviceId: `host-net:${hostId}`,
      serviceName: `${hostLabel} 链路与网络性能`,
      tier: hostTier,
      region,
      visibility: "private",
      severity: "minor",
      statusCode: 200,
      latencyMs: 0,
      summary: `${hostLabel} 网络拥塞/重传或异常流量已恢复正常。`,
      occurredAt: collectedIso,
    });
  }

  const mergedAlerts = {
    ...stripNetAlerts(payload.alerts),
    ...activeNetAlerts,
  };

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
        activeNetAlerts,
      }
    : (prev as HostTrafficState);

  await setKvCache(db, cacheKey, nextState, TRAFFIC_STATE_TTL_SEC, Number.isFinite(nowMs) ? nowMs : Date.now());

  const hasAnyHostAlert = Object.keys(mergedAlerts).length > 0;
  const enrichedPayload: HostTelemetryPayload = {
    ...payload,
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
