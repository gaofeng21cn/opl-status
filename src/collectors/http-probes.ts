import deployConfig from "../../config/deploy.config.json" with { type: "json" };
import { INSTANCE_CONFIG, PUBLIC_SERVICES } from "../catalog.ts";
import { getKvCache, recordChecksAndIncidents, setKvCache } from "../storage.ts";
import type { DlProductStats, Env, HealthState, IncidentTransition, ServiceCheckRecord, ServiceDefinition } from "../types.ts";

const USER_AGENT = `${INSTANCE_CONFIG.brand.probeUserAgentPrefix} (+${deployConfig.appOrigin})`;
const DNS_DRIFT_STATE_TTL_SEC = 30 * 86_400;

export type ProbeFetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

interface DnsJsonResponse {
  Status?: number;
  Answer?: Array<{
    type?: number;
    data?: string;
  }>;
}

export async function resolveDnsARecords(
  hostname: string,
  fetchImpl: ProbeFetchLike = fetch,
): Promise<string[] | null> {
  const cleanHost = hostname.trim();
  if (!cleanHost) return null;
  try {
    const resp = await fetchImpl(
      `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(cleanHost)}&type=A`,
      {
        method: "GET",
        headers: {
          Accept: "application/dns-json",
          "User-Agent": USER_AGENT,
        },
        signal: AbortSignal.timeout(3000),
      },
    );
    if (!resp.ok) {
      await resp.body?.cancel();
      return null;
    }
    const body = (await resp.json()) as DnsJsonResponse;
    if (body.Status !== 0 || !Array.isArray(body.Answer)) return null;
    const ips = body.Answer.filter((ans) => ans.type === 1 && typeof ans.data === "string")
      .map((ans) => String(ans.data).trim())
      .filter((ip) => /^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip));
    return ips.length > 0 ? [...new Set(ips)] : null;
  } catch {
    return null;
  }
}

export interface DlHealthzParsed {
  cacheBytes: number;
  cachedFiles: number;
  diskAvailBytes: number;
  writesPausedLowDisk: boolean;
  rateLimited429: number;
  productCount: number;
  products: Record<string, DlProductStats>;
}

export function parseDlHealthz(rawText: string): DlHealthzParsed | null {
  try {
    const data = JSON.parse(rawText) as Record<string, unknown>;
    const rawProds = (data.products ?? {}) as Record<string, Record<string, unknown>>;
    const products: Record<string, DlProductStats> = {};
    for (const [k, v] of Object.entries(rawProds)) {
      if (!v || typeof v !== "object") continue;
      products[k] = {
        cachedFiles: Number(v.cached_files ?? 0),
        cacheBytes: Number(v.cache_bytes ?? 0),
        requestsTotal: Number(v.requests_total ?? 0),
        cacheHits: Number(v.cache_hits ?? 0),
        cacheMisses: Number(v.cache_misses ?? 0),
        cacheStale: Number(v.cache_stale ?? 0),
        cacheBypasses: Number(v.cache_bypasses ?? 0),
        upstreamErrors: Number(v.upstream_errors ?? 0),
        bytesServed: Number(v.bytes_served ?? 0),
      };
    }
    return {
      cacheBytes: Number(data.cache_bytes ?? 0),
      cachedFiles: Number(data.cached_files ?? 0),
      diskAvailBytes: Number(data.disk_avail_bytes ?? 0),
      writesPausedLowDisk: Boolean(data.writes_paused_low_disk ?? false),
      rateLimited429: Number(data.rate_limited_429 ?? 0),
      productCount: Object.keys(products).length,
      products,
    };
  } catch {
    return null;
  }
}

export async function probeSingleHttpService(
  svc: ServiceDefinition,
  checkedAt: string,
  opts?: { fetchImpl?: ProbeFetchLike; skipDnsCheck?: boolean },
): Promise<ServiceCheckRecord> {
  if (!svc.url) {
    return {
      serviceId: svc.id,
      checkedAt,
      ok: false,
      state: "unknown",
      statusCode: 0,
      latencyMs: 0,
      detail: { error: "missing probe url" },
    };
  }

  const fetchImpl = opts?.fetchImpl ?? fetch;
  const shouldCheckDns = !opts?.skipDnsCheck && Boolean(svc.expectedIps && svc.expectedIps.length > 0);
  const hostname = (() => {
    try {
      return new URL(svc.url!).hostname;
    } catch {
      return "";
    }
  })();

  const dnsPromise =
    shouldCheckDns && hostname ? resolveDnsARecords(hostname, fetchImpl) : Promise.resolve<string[] | null>(null);

  const started = Date.now();
  try {
    const [resp, resolvedIps] = await Promise.all([
      fetchImpl(svc.url, {
        method: "GET",
        redirect: "manual",
        headers: { "User-Agent": USER_AGENT, Accept: "application/json,text/plain,*/*" },
        signal: AbortSignal.timeout(6000),
      }),
      dnsPromise,
    ]);
    const latencyMs = Math.max(1, Date.now() - started);
    const expected = svc.expectedStatuses ?? [200];
    const ok = expected.includes(resp.status);

    let detail: Record<string, unknown> = {};
    if (svc.parseDlHealthz && ok) {
      // Bounded healthz JSON read (under 64 KiB)
      const text = (await resp.text()).slice(0, 65536);
      const parsed = parseDlHealthz(text);
      if (parsed) {
        detail = { ...parsed };
      }
    } else {
      await resp.body?.cancel();
    }

    let state: HealthState = ok ? "operational" : resp.status >= 500 || resp.status === 0 ? "outage" : "degraded";
    if (ok && svc.parseDlHealthz && detail.writesPausedLowDisk === true) {
      state = "degraded";
    }
    const latencyThreshold = svc.degradedLatencyMs ?? 3500;
    if (ok && latencyMs > latencyThreshold) {
      state = "degraded";
      detail.latencyDegraded = true;
      detail.latencyThresholdMs = latencyThreshold;
    }

    if (shouldCheckDns && resolvedIps && resolvedIps.length > 0 && svc.expectedIps) {
      const expectedSet = new Set(svc.expectedIps);
      const drifted = resolvedIps.filter((ip) => !expectedSet.has(ip));
      detail.dnsResolvedIps = resolvedIps;
      detail.dnsExpectedIps = [...svc.expectedIps];
      if (drifted.length > 0) {
        detail.dnsDrift = true;
        detail.dnsDriftSummary = `期望 ${svc.expectedIps.join(",")}，实际解析为 ${resolvedIps.join(",")}`;
        if (state === "operational") {
          state = "degraded";
        }
      } else {
        detail.dnsDrift = false;
      }
    }

    return {
      serviceId: svc.id,
      checkedAt,
      ok,
      state,
      statusCode: resp.status,
      latencyMs,
      detail,
    };
  } catch (err) {
    const latencyMs = Math.max(1, Date.now() - started);
    const resolvedIps = await dnsPromise.catch(() => null);
    const detail: Record<string, unknown> = {
      error: err instanceof Error ? err.message.slice(0, 180) : "probe failed",
    };
    if (shouldCheckDns && resolvedIps && resolvedIps.length > 0 && svc.expectedIps) {
      const expectedSet = new Set(svc.expectedIps);
      const drifted = resolvedIps.filter((ip) => !expectedSet.has(ip));
      detail.dnsResolvedIps = resolvedIps;
      detail.dnsExpectedIps = [...svc.expectedIps];
      detail.dnsDrift = drifted.length > 0;
      if (drifted.length > 0) {
        detail.dnsDriftSummary = `期望 ${svc.expectedIps.join(",")}，实际解析为 ${resolvedIps.join(",")}`;
      }
    }
    return {
      serviceId: svc.id,
      checkedAt,
      ok: false,
      state: "outage",
      statusCode: 0,
      latencyMs,
      detail,
    };
  }
}

export async function runPublicHttpProbes(
  env: Env,
  nowIso: string,
  opts?: { fetchImpl?: ProbeFetchLike; skipDnsCheck?: boolean },
): Promise<{ results: ServiceCheckRecord[]; transitions: IncidentTransition[] }> {
  const results = await Promise.all(
    PUBLIC_SERVICES.map((svc) => probeSingleHttpService(svc, nowIso, opts)),
  );
  const baseTransitions = await recordChecksAndIncidents(env.DB, results, nowIso);
  const dnsTransitions: IncidentTransition[] = [];
  const nowMs = Date.parse(nowIso);

  for (let i = 0; i < PUBLIC_SERVICES.length; i += 1) {
    const svc = PUBLIC_SERVICES[i]!;
    const rec = results[i]!;
    if (!svc.expectedIps || svc.expectedIps.length === 0) continue;
    const resolved = Array.isArray(rec.detail.dnsResolvedIps) ? (rec.detail.dnsResolvedIps as string[]) : null;
    if (!resolved || resolved.length === 0) continue;

    const driftKey = `alert:dns_drift:${svc.id}`;
    const prevDrift = await getKvCache<{ active: boolean; summary?: string }>(env.DB, driftKey, nowIso);
    const isDrift = rec.detail.dnsDrift === true;
    if (isDrift && !prevDrift?.active) {
      const summary = String(rec.detail.dnsDriftSummary || `DNS A 记录偏移至 ${resolved.join(",")}`);
      await setKvCache(
        env.DB,
        driftKey,
        { active: true, summary },
        DNS_DRIFT_STATE_TTL_SEC,
        Number.isFinite(nowMs) ? nowMs : Date.now(),
      );
      dnsTransitions.push({
        eventType: "incident_open",
        serviceId: `dns-drift:${svc.id}`,
        serviceName: `${svc.name} DNS 解析漂移`,
        tier: svc.tier,
        region: svc.region,
        visibility: "private",
        severity: "major",
        statusCode: rec.statusCode,
        latencyMs: rec.latencyMs,
        summary,
        occurredAt: nowIso,
      });
    } else if (!isDrift && prevDrift?.active) {
      await setKvCache(
        env.DB,
        driftKey,
        { active: false },
        DNS_DRIFT_STATE_TTL_SEC,
        Number.isFinite(nowMs) ? nowMs : Date.now(),
      );
      dnsTransitions.push({
        eventType: "incident_resolved",
        serviceId: `dns-drift:${svc.id}`,
        serviceName: `${svc.name} DNS 解析漂移`,
        tier: svc.tier,
        region: svc.region,
        visibility: "private",
        severity: "minor",
        statusCode: rec.statusCode,
        latencyMs: rec.latencyMs,
        summary: `DNS A 记录已恢复预期源站（${resolved.join(",")}）。`,
        occurredAt: nowIso,
      });
    }
  }

  return { results, transitions: [...baseTransitions, ...dnsTransitions] };
}
