import deployConfig from "../../config/deploy.config.json" with { type: "json" };
import { INSTANCE_CONFIG, PUBLIC_SERVICES } from "../catalog.ts";
import { getKvCache, recordChecksAndIncidents, setKvCache } from "../storage.ts";
import type {
  DlPrewarmStats,
  DlProductStats,
  Env,
  HealthState,
  IncidentTransition,
  ServiceCheckRecord,
  ServiceDefinition,
} from "../types.ts";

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
  uptimeSeconds: number;
  cacheBytes: number;
  maxBytes: number;
  hotBytes: number;
  hotMaxBytes: number;
  heavyBytes: number;
  heavyMaxBytes: number;
  cachedFiles: number;
  routeCount: number;
  keepVersions: number;
  warmOnRange: boolean;
  swrEnabled: boolean;
  diskAvailBytes: number;
  writesPausedLowDisk: boolean;
  rateLimited429: number;
  productCount: number;
  prewarm?: DlPrewarmStats;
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
        hotBytes: Number(v.hot_bytes ?? 0),
        heavyBytes: Number(v.heavy_bytes ?? 0),
        requestsTotal: Number(v.requests_total ?? 0),
        cacheHits: Number(v.cache_hits ?? 0),
        cacheMisses: Number(v.cache_misses ?? 0),
        cacheStale: Number(v.cache_stale ?? 0),
        cacheBypasses: Number(v.cache_bypasses ?? 0),
        upstreamErrors: Number(v.upstream_errors ?? 0),
        bytesServed: Number(v.bytes_served ?? 0),
      };
    }
    let prewarm: DlPrewarmStats | undefined;
    if (data.prewarm && typeof data.prewarm === "object") {
      const pw = data.prewarm as Record<string, unknown>;
      prewarm = {
        enabled: Boolean(pw.enabled ?? false),
        githubTokenConfigured: Boolean(pw.github_token_configured ?? false),
        githubAuthStatus: typeof pw.github_auth_status === "string" ? pw.github_auth_status : "",
        githubAuthFallbacksTotal: Number(pw.github_auth_fallbacks_total ?? 0),
        githubLastAuthError: typeof pw.github_last_auth_error === "string" ? pw.github_last_auth_error : "",
        githubRateLimit: Number(pw.github_rate_limit ?? 0),
        githubRateRemaining: Number(pw.github_rate_remaining ?? 0),
        githubRateResetAt: typeof pw.github_rate_reset_at === "string" ? pw.github_rate_reset_at : "",
        githubTokenExpiresAt: typeof pw.github_token_expires_at === "string" ? pw.github_token_expires_at : "",
        active: Boolean(pw.active ?? false),
        queued: Boolean(pw.queued ?? false),
        intervalSeconds: Number(pw.interval_seconds ?? 0),
        leadSeconds: Number(pw.lead_seconds ?? 0),
        debounceMs: Number(pw.debounce_ms ?? 0),
        runsTotal: Number(pw.runs_total ?? 0),
        asyncTriggersTotal: Number(pw.async_triggers_total ?? 0),
        lastTriggerSource: typeof pw.last_trigger_source === "string" ? pw.last_trigger_source : "",
        lastRunAt: typeof pw.last_run_at === "string" ? pw.last_run_at : "",
        lastDurationMs: Number(pw.last_duration_ms ?? 0),
        checkedTargets: Number(pw.checked_targets ?? 0),
        warmedFiles: Number(pw.warmed_files ?? 0),
        renewedFiles: Number(pw.renewed_files ?? 0),
        freshFiles: Number(pw.fresh_files ?? 0),
        skippedFiles: Number(pw.skipped_files ?? 0),
        failedTargets: Number(pw.failed_targets ?? 0),
        bytesFetched: Number(pw.bytes_fetched ?? 0),
        lastError: typeof pw.last_error === "string" ? pw.last_error : "",
      };
    }
    return {
      uptimeSeconds: Number(data.uptime_seconds ?? 0),
      cacheBytes: Number(data.cache_bytes ?? 0),
      maxBytes: Number(data.max_bytes ?? 0),
      hotBytes: Number(data.hot_bytes ?? 0),
      hotMaxBytes: Number(data.hot_max_bytes ?? 0),
      heavyBytes: Number(data.heavy_bytes ?? 0),
      heavyMaxBytes: Number(data.heavy_max_bytes ?? 0),
      cachedFiles: Number(data.cached_files ?? 0),
      routeCount: Number(data.route_count ?? 0),
      keepVersions: Number(data.keep_versions ?? 0),
      warmOnRange: Boolean(data.warm_on_range ?? false),
      swrEnabled: Boolean(data.swr_enabled ?? false),
      diskAvailBytes: Number(data.disk_avail_bytes ?? 0),
      writesPausedLowDisk: Boolean(data.writes_paused_low_disk ?? false),
      rateLimited429: Number(data.rate_limited_429 ?? 0),
      productCount: Object.keys(products).length,
      ...(prewarm ? { prewarm } : {}),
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
  let httpLatencyMs = 0;
  try {
    const httpPromise = fetchImpl(svc.url, {
      method: "GET",
      redirect: "manual",
      headers: { "User-Agent": USER_AGENT, Accept: "application/json,text/plain,*/*" },
      signal: AbortSignal.timeout(6000),
    }).then(
      (response) => {
        httpLatencyMs = Math.max(1, Date.now() - started);
        return response;
      },
      (err) => {
        httpLatencyMs = Math.max(1, Date.now() - started);
        throw err;
      },
    );
    const [resp, resolvedIps] = await Promise.all([httpPromise, dnsPromise]);
    const latencyMs = httpLatencyMs > 0 ? httpLatencyMs : Math.max(1, Date.now() - started);
    const expected = svc.expectedStatuses ?? [200];
    const ok = expected.includes(resp.status);

    let detail: Record<string, unknown> = {};
    if (svc.parseDlHealthz && ok) {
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
    const latencyMs = httpLatencyMs > 0 ? httpLatencyMs : Math.max(1, Date.now() - started);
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

  for (let i = 0; i < PUBLIC_SERVICES.length; i += 1) {
    const svc = PUBLIC_SERVICES[i]!;
    const rec = results[i]!;
    if (!svc.parseDlHealthz || !rec.ok) continue;
    const pw = rec.detail.prewarm as DlPrewarmStats | undefined;
    if (!pw || typeof pw !== "object") continue;
    const targetHostId = svc.pushHost || "opl-hub-hk";
    const endpointLabel = svc.endpoint || svc.name;
    const prewarmKey = `alert:dl_prewarm:${targetHostId}`;
    const prevPw = await getKvCache<DlPrewarmAlertState>(env.DB, prewarmKey, nowIso);
    const decision = evaluateDlPrewarmAlertTransition(prevPw, pw, { endpointLabel });
    if (decision.stateChanged) {
      await setKvCache(
        env.DB,
        prewarmKey,
        decision.nextState,
        DNS_DRIFT_STATE_TTL_SEC,
        Number.isFinite(nowMs) ? nowMs : Date.now(),
      );
    }
    if (decision.transition) {
      dnsTransitions.push({
        eventType: decision.transition.eventType,
        serviceId: `dl-prewarm:${targetHostId}`,
        serviceName: `${svc.name} 静默预热`,
        tier: svc.tier,
        region: svc.region,
        visibility: "private",
        severity: decision.transition.severity,
        ...(decision.transition.openedSeverity ? { openedSeverity: decision.transition.openedSeverity } : {}),
        statusCode: rec.statusCode,
        latencyMs: pw.lastDurationMs || rec.latencyMs,
        summary: decision.transition.summary,
        occurredAt: nowIso,
      });
    }

    const ghAlerts = evaluateDlGitHubQuotaAlerts(pw, nowIso);
    const ghMessages = Object.values(ghAlerts);
    const ghQuotaKey = `alert:dl_github_quota:${targetHostId}`;
    const prevGh = await getKvCache<{ active: boolean; summary?: string }>(env.DB, ghQuotaKey, nowIso);
    if (ghMessages.length > 0 && !prevGh?.active) {
      const summary = ghMessages.join("；");
      await setKvCache(
        env.DB,
        ghQuotaKey,
        { active: true, summary },
        DNS_DRIFT_STATE_TTL_SEC,
        Number.isFinite(nowMs) ? nowMs : Date.now(),
      );
      dnsTransitions.push({
        eventType: "incident_open",
        serviceId: `dl-github-quota:${targetHostId}`,
        serviceName: `${svc.name} GitHub API 配额与令牌`,
        tier: svc.tier,
        region: svc.region,
        visibility: "private",
        severity: "dl:github_token_fallback" in ghAlerts || (pw.githubRateRemaining ?? 1) === 0 ? "major" : "minor",
        statusCode: rec.statusCode,
        latencyMs: rec.latencyMs,
        summary,
        occurredAt: nowIso,
      });
    } else if (ghMessages.length === 0 && prevGh?.active) {
      await setKvCache(
        env.DB,
        ghQuotaKey,
        { active: false },
        DNS_DRIFT_STATE_TTL_SEC,
        Number.isFinite(nowMs) ? nowMs : Date.now(),
      );
      const quotaText =
        (pw.githubRateLimit ?? 0) > 0
          ? `（当前配额 ${pw.githubRateRemaining ?? 0}/${pw.githubRateLimit}）`
          : "";
      dnsTransitions.push({
        eventType: "incident_resolved",
        serviceId: `dl-github-quota:${targetHostId}`,
        serviceName: `${svc.name} GitHub API 配额与令牌`,
        tier: svc.tier,
        region: svc.region,
        visibility: "private",
        severity: "minor",
        statusCode: rec.statusCode,
        latencyMs: rec.latencyMs,
        summary: `GitHub API 只读令牌与配额已恢复正常${quotaText}。`,
        occurredAt: nowIso,
      });
    }
  }

  return { results, transitions: [...baseTransitions, ...dnsTransitions] };
}

export const DL_GH_AUTH_QUOTA_LOW_REMAINING = 500;
export const DL_GH_ANON_QUOTA_LOW_REMAINING = 15;
export const DL_GH_TOKEN_EXPIRY_WARN_DAYS = 7;

export function dlGitHubQuotaWarnFloor(limit: number): number {
  if (!Number.isFinite(limit) || limit <= 0) return 0;
  if (limit >= 1000) return Math.min(DL_GH_AUTH_QUOTA_LOW_REMAINING, Math.max(1, Math.floor(limit / 10)));
  return Math.min(DL_GH_ANON_QUOTA_LOW_REMAINING, Math.max(1, Math.floor(limit / 4)));
}

export const DEFAULT_PREWARM_CONSECUTIVE_FAIL_THRESHOLD = 2;

export interface DlPrewarmAlertState {
  active: boolean;
  severity?: "major" | "minor";
  summary?: string;
  consecutiveFailedCycles?: number;
  lastFailedCycleKey?: string;
}

export interface DlPrewarmAlertEvalOptions {
  endpointLabel: string;
  extraAlerts?: Record<string, string>;
  requiredConsecutiveCycles?: number;
}

export interface DlPrewarmAlertDecision {
  nextState: DlPrewarmAlertState;
  stateChanged: boolean;
  transition?: {
    eventType: "incident_open" | "incident_resolved";
    severity: "major" | "minor";
    openedSeverity?: "major" | "minor";
    summary: string;
  };
}

function samePrewarmAlertState(a: DlPrewarmAlertState | null | undefined, b: DlPrewarmAlertState): boolean {
  if (!a) return false;
  return (
    Boolean(a.active) === Boolean(b.active) &&
    (a.severity ?? undefined) === (b.severity ?? undefined) &&
    (a.summary ?? undefined) === (b.summary ?? undefined) &&
    (a.consecutiveFailedCycles ?? 0) === (b.consecutiveFailedCycles ?? 0) &&
    (a.lastFailedCycleKey ?? undefined) === (b.lastFailedCycleKey ?? undefined)
  );
}

export function evaluateDlPrewarmAlertTransition(
  prev: DlPrewarmAlertState | null | undefined,
  pw: DlPrewarmStats | undefined,
  opts: DlPrewarmAlertEvalOptions,
): DlPrewarmAlertDecision {
  const extra = opts.extraAlerts ?? {};
  const hasDisabled = Boolean((pw && !pw.enabled) || extra["dl:prewarm_disabled"]);
  const hasStale = Boolean(extra["dl:prewarm_stale"]);
  const failedTargets = Number(pw?.failedTargets ?? 0);
  const checkedTargets = Number(pw?.checkedTargets ?? 0);
  const errText = (pw?.lastError ?? "").trim();
  const isTotalFailure = Boolean(pw && pw.enabled && checkedTargets > 0 && failedTargets >= checkedTargets);
  const hasCycleFailure = Boolean(
    (pw && pw.enabled && (failedTargets > 0 || errText.length > 0)) || (!hasDisabled && extra["dl:prewarm_failed"]),
  );
  const requiredCycles = Math.max(1, opts.requiredConsecutiveCycles ?? DEFAULT_PREWARM_CONSECUTIVE_FAIL_THRESHOLD);

  const lastRunAt = (pw?.lastRunAt ?? "").trim();
  const runsTotal = Number(pw?.runsTotal ?? 0);
  const cycleKey = lastRunAt
    ? `run:${lastRunAt}`
    : runsTotal > 0
      ? `runs:${runsTotal}`
      : `err:${failedTargets}:${(errText || extra["dl:prewarm_failed"] || "").slice(0, 80)}`;

  if (hasDisabled || hasStale || isTotalFailure) {
    const parts: string[] = [];
    if (hasDisabled) {
      parts.push(extra["dl:prewarm_disabled"] || `${opts.endpointLabel} 静默预热调度已禁用 (enabled=false)`);
    }
    if (hasStale) {
      parts.push(extra["dl:prewarm_stale"]!);
    }
    if (isTotalFailure) {
      const src = pw?.lastTriggerSource || "periodic";
      const errTail = errText ? ` · ${errText.slice(0, 140)}` : "";
      parts.push(
        `预热轮次全量失败：${failedTargets}/${checkedTargets} 项（来源 ${src} · 耗时 ${pw?.lastDurationMs ?? 0} ms${errTail}）`,
      );
    }
    const summary = parts.join("；");
    const nextStreak = isTotalFailure
      ? prev?.lastFailedCycleKey === cycleKey
        ? Math.max(prev.consecutiveFailedCycles ?? 1, 1)
        : (prev?.consecutiveFailedCycles ?? 0) + 1
      : prev?.consecutiveFailedCycles ?? 0;
    const nextState: DlPrewarmAlertState = {
      active: true,
      severity: prev?.active ? prev.severity ?? "major" : "major",
      summary,
      ...(nextStreak > 0 ? { consecutiveFailedCycles: nextStreak } : {}),
      ...(isTotalFailure ? { lastFailedCycleKey: cycleKey } : prev?.lastFailedCycleKey ? { lastFailedCycleKey: prev.lastFailedCycleKey } : {}),
    };
    const stateChanged = !samePrewarmAlertState(prev, nextState);
    if (!prev?.active) {
      return {
        nextState,
        stateChanged: true,
        transition: {
          eventType: "incident_open",
          severity: "major",
          summary,
        },
      };
    }
    return { nextState, stateChanged };
  }

  if (hasCycleFailure) {
    const nextStreak =
      prev?.lastFailedCycleKey === cycleKey
        ? Math.max(prev.consecutiveFailedCycles ?? 1, 1)
        : (prev?.consecutiveFailedCycles ?? 0) + 1;
    const ratioText = checkedTargets > 0 ? `${failedTargets}/${checkedTargets}` : String(failedTargets);
    const partialSummary = pw
      ? `连续 ${nextStreak} 轮预热部分异常：失败目标 ${ratioText} 项（来源 ${pw.lastTriggerSource || "periodic"} · 耗时 ${pw.lastDurationMs ?? 0} ms${errText ? ` · ${errText.slice(0, 140)}` : ""}）`
      : extra["dl:prewarm_failed"] || `${opts.endpointLabel} 预热部分异常`;

    if (prev?.active) {
      const nextState: DlPrewarmAlertState = {
        active: true,
        severity: prev.severity ?? "minor",
        summary: partialSummary,
        consecutiveFailedCycles: nextStreak,
        lastFailedCycleKey: cycleKey,
      };
      return { nextState, stateChanged: !samePrewarmAlertState(prev, nextState) };
    }
    if (nextStreak >= requiredCycles) {
      const nextState: DlPrewarmAlertState = {
        active: true,
        severity: "minor",
        summary: partialSummary,
        consecutiveFailedCycles: nextStreak,
        lastFailedCycleKey: cycleKey,
      };
      return {
        nextState,
        stateChanged: true,
        transition: {
          eventType: "incident_open",
          severity: "minor",
          summary: partialSummary,
        },
      };
    }
    const nextState: DlPrewarmAlertState = {
      active: false,
      consecutiveFailedCycles: nextStreak,
      lastFailedCycleKey: cycleKey,
    };
    return { nextState, stateChanged: !samePrewarmAlertState(prev, nextState) };
  }

  if (prev?.active) {
    const openedSeverity = prev.severity ?? "major";
    const resolvedSummary = pw
      ? `静默预热已恢复正常（累计 ${pw.runsTotal} 轮 · 最近耗时 ${pw.lastDurationMs} ms · 失败目标 0 项）。`
      : `${opts.endpointLabel} 下载镜像静默预热轮次已恢复正常。`;
    return {
      nextState: { active: false, consecutiveFailedCycles: 0 },
      stateChanged: true,
      transition: {
        eventType: "incident_resolved",
        severity: "minor",
        openedSeverity,
        summary: resolvedSummary,
      },
    };
  }
  if ((prev?.consecutiveFailedCycles ?? 0) > 0 || Boolean(prev?.lastFailedCycleKey)) {
    return {
      nextState: { active: false, consecutiveFailedCycles: 0 },
      stateChanged: true,
    };
  }
  return {
    nextState: { active: false, consecutiveFailedCycles: 0 },
    stateChanged: false,
  };
}

export function evaluateDlGitHubQuotaAlerts(
  pw: DlPrewarmStats | undefined,
  nowIso?: string,
): Record<string, string> {
  const alerts: Record<string, string> = {};
  if (!pw || typeof pw !== "object") return alerts;
  const configured = Boolean(pw.githubTokenConfigured);
  const status = (pw.githubAuthStatus ?? "").trim();
  const limit = Number(pw.githubRateLimit ?? 0);
  const remaining = Number(pw.githubRateRemaining ?? 0);
  const fallbacks = Number(pw.githubAuthFallbacksTotal ?? 0);
  const authErr = (pw.githubLastAuthError ?? "").trim();
  const resetAt = (pw.githubRateResetAt ?? "").trim();
  const expiresAt = (pw.githubTokenExpiresAt ?? "").trim();

  if (status === "fallback_anon" || (configured && limit > 0 && limit <= 60)) {
    const quotaPart = limit > 0 ? `，匿名池剩余 ${remaining}/${limit}` : "";
    const errPart = authErr ? `（${authErr.slice(0, 120)}）` : "";
    alerts["dl:github_token_fallback"] = `GitHub 只读令牌失效已自动回退匿名请求（累计回退 ${fallbacks} 次${quotaPart}）${errPart}`;
  }
  if (limit > 0) {
    const floor = dlGitHubQuotaWarnFloor(limit);
    if (remaining < floor) {
      const resetPart = resetAt ? ` · 重置时间 ${resetAt}` : "";
      alerts["dl:github_quota_low"] = `GitHub API 剩余配额低于阈值：${remaining}/${limit}（阈值 ${floor}${resetPart}）`;
    }
  }
  if (expiresAt) {
    const nowMs = nowIso ? Date.parse(nowIso) : Date.now();
    const expMs = Date.parse(expiresAt);
    if (Number.isFinite(nowMs) && Number.isFinite(expMs)) {
      const daysLeft = (expMs - nowMs) / 86_400_000;
      if (daysLeft <= DL_GH_TOKEN_EXPIRY_WARN_DAYS) {
        alerts["dl:github_token_expiring"] = `GitHub 只读令牌将于 ${daysLeft.toFixed(1)} 天内到期（${expiresAt}）`;
      }
    }
  }
  return alerts;
}
