import deployConfig from "../../config/deploy.config.json" with { type: "json" };
import { dispatchIncidentTransitions } from "../alerts/dispatcher.ts";
import { getActiveSession, hasSessionCookie, isAuthorizedAdmin, isHomeInfraOwner, isMultiTenantLoginEnabled } from "../auth/oidc.ts";
import { evaluateRuntimeEnvironment } from "../../config/environment.config.ts";
import {
  BILLING_BASELINE,
  CAPABILITIES_CONFIG,
  computeConfiguredFixedMonthlyCny,
  INSTANCE_CONFIG,
  MONITORED_HOSTS,
  PUBLIC_SERVICES,
  REGIONS,
  SERVICES,
  TENCENT_STATIC_BASELINE,
} from "../catalog.ts";
import type { CapabilitiesConfig } from "../contracts/providers.ts";
import { createDefaultProviderRegistry } from "../contracts/registry.ts";
import {
  buildEdgeStatusCacheKey,
  federateEdgeCachePurge,
  getLocalEdgeCache,
  peekOrRefreshEdgeCapabilities,
  probeEdgeCapabilities,
} from "../edge/federation.ts";
import { isGcpCollectorConfigured } from "../collectors/gcp.ts";
import { probeSingleHttpService } from "../collectors/http-probes.ts";
import { buildBaselineTencentSnapshot } from "../collectors/tencent-billing.ts";
import {
  getAdminStatusMemoryCache,
  getAllHostSnapshots,
  getBillingSnapshot,
  getPublicStatusMemoryCache,
  invalidateStatusCache,
  isD1QuotaError,
  queryServiceViews,
  sanitizePublicDetail,
  setAdminStatusMemoryCache,
  setPublicStatusMemoryCache,
  upsertBillingSnapshot,
} from "../storage.ts";
import type { AdminStatusCachedData, ServiceViewItem } from "../storage.ts";
import {
  canUserCreateSharedSpace,
  listAccessibleSharedSpaceSummaries,
} from "../tenant/shared-spaces.ts";
import type {
  AutoCastView,
  Env,
  GcpBillingSnapshot,
  HealthState,
  HomeInfraView,
  IncidentTransition,
  PrivateSpacesNavSummary,
  RollupDay,
  ServiceCheckRecord,
  ServiceTier,
  SharedSpaceSummaryItem,
  TencentBillingSnapshot,
  UserSession,
} from "../types.ts";
import { buildAutoCastView, readAutoCastNavSummary } from "./autocast.ts";
import { buildHomeInfraView, readHomeInfraNavSummary } from "./home-infra.ts";
import {
  buildD1QuotaDegradedInfo,
  computeStableStatusWeakEtag,
  jsonResponse,
  jsonResponseWithEtag,
  jsonTextResponseWithEtag,
  requireAdminSession,
} from "./http.ts";

const STATUS_CACHE_TTL_MS = 60_000;
const STATUS_EDGE_CACHE_TTL_SEC = 60;
const STATUS_DEGRADED_CACHE_TTL_MS = 120_000;
const STATUS_DEGRADED_EDGE_TTL_SEC = 120;

export interface CollectionOptions {
  runGcp?: boolean;
  includeGcpBackups?: boolean;
  forceGitHubRefresh?: boolean;
  capabilities?: CapabilitiesConfig;
}

function computeHealthOverview(
  services: Array<{ tier: ServiceTier; optional?: boolean; ok: boolean; state: HealthState }>,
): {
  overallState: HealthState;
  coreState: HealthState;
  auxAlertCount: number;
  activeOnline: number;
  activeTotal: number;
} {
  const effective = services.filter((s) => !(s.optional && s.state === "unknown"));
  const p0 = effective.filter((s) => s.tier === "p0");
  const nonP0 = effective.filter((s) => s.tier !== "p0");

  const p0Outage = p0.some((s) => s.state === "outage");
  const p0Degraded = p0.some((s) => s.state === "degraded");
  const auxAlertCount = nonP0.filter((s) => s.state === "outage" || s.state === "degraded").length;

  const coreState: HealthState = p0Outage
    ? "outage"
    : p0Degraded
      ? "degraded"
      : p0.some((s) => s.state === "operational")
        ? "operational"
        : "unknown";

  let overallState: HealthState = "unknown";
  if (p0Outage) {
    overallState = "outage";
  } else if (p0Degraded || auxAlertCount > 0) {
    overallState = "degraded";
  } else if (effective.some((s) => s.state === "operational")) {
    overallState = "operational";
  }

  return {
    overallState,
    coreState,
    auxAlertCount,
    activeOnline: effective.filter((s) => s.ok).length,
    activeTotal: effective.length,
  };
}

function defaultGcpBaselineSnapshot(env: Env, nowIso: string): GcpBillingSnapshot {
  return {
    updatedAt: nowIso,
    sourceMode: "baseline",
    apiConfigured: isGcpCollectorConfigured(env),
    billingAccountId: env.GCP_BILLING_ACCOUNT_ID,
    monthlyGrantUsd: INSTANCE_CONFIG.billing.gcpGrant.monthlyGrantUsd,
    grantValidUntil: INSTANCE_CONFIG.billing.gcpGrant.grantValidUntil,
    budgetAmountUsd: INSTANCE_CONFIG.billing.gcpGrant.monthlyGrantUsd,
    estimatedMonthUsd: 0,
    netOutOfPocketUsd: 0,
    spotVmCount: 0,
    spotVmSpec: INSTANCE_CONFIG.billing.gcpGrant.defaultSpotSpec,
    backupTotalBytes: 0,
    backupObjectCount: 0,
    breakdown: [],
    snapshotNote: "等待首轮 GCP 采集写入实时预算与资源估耗。",
  };
}

export async function runFullCollection(
  env: Env,
  includeBilling: boolean,
  nowIso = new Date().toISOString(),
  opts: CollectionOptions = {},
): Promise<{
  checkedAt: string;
  publicOk: number;
  publicTotal: number;
  gcpConfigured: boolean;
  runnersConfigured: boolean;
  tencentSource: string;
}> {
  const caps = opts.capabilities ?? CAPABILITIES_CONFIG;
  const registry = createDefaultProviderRegistry(caps);
  const runGcp = (opts.runGcp ?? true) && registry.gcpCollector.isEnabled(caps);
  const runHttp = registry.httpProbes.isEnabled(caps);
  const runGh = registry.githubRunners.isEnabled(caps);
  const includeGcpBackups = opts.includeGcpBackups ?? includeBilling;
  const forceGitHubRefresh = opts.forceGitHubRefresh ?? includeBilling;

  const [httpRes, gcpRes, ghRes] = await Promise.all([
    runHttp
      ? registry.httpProbes.collect(env, nowIso, {
          includeBilling,
          includeBackups: false,
          forceRefresh: false,
        })
      : Promise.resolve({ configured: false, results: [], transitions: [] as IncidentTransition[] }),
    runGcp
      ? registry.gcpCollector.collect(env, nowIso, {
          includeBilling,
          includeBackups: includeGcpBackups,
          forceRefresh: false,
        })
      : Promise.resolve({
          configured: registry.gcpCollector.isConfigured(env),
          transitions: [] as IncidentTransition[],
        }),
    runGh
      ? registry.githubRunners.collect(env, nowIso, {
          includeBilling,
          includeBackups: false,
          forceRefresh: forceGitHubRefresh,
        })
      : Promise.resolve({
          configured: false,
          transitions: [] as IncidentTransition[],
        }),
  ]);

  const allTransitions: IncidentTransition[] = [
    ...httpRes.transitions,
    ...gcpRes.transitions,
    ...ghRes.transitions,
  ];
  if (allTransitions.length > 0) {
    try {
      await dispatchIncidentTransitions(env, allTransitions, nowIso);
    } catch {
      // Alert dispatching is fail-open so telemetry & probes never fail
    }
  }

  let txSource = "skipped";
  if (registry.tencentBilling.isEnabled(caps)) {
    if (includeBilling) {
      const tx = await registry.tencentBilling.collect(env, nowIso);
      txSource = tx.sourceMode;
    } else {
      const existingTx = await getBillingSnapshot<TencentBillingSnapshot>(
        env.DB,
        registry.tencentBilling.storageProviderKey,
      );
      const edgeCaps = await probeEdgeCapabilities(env);
      const shouldUpgradeBaseline =
        existingTx?.sourceMode === "baseline" &&
        !existingTx.lastError &&
        registry.tencentBilling.isConfigured(env, edgeCaps);
      if (!existingTx || shouldUpgradeBaseline) {
        const tx = await registry.tencentBilling.collect(env, nowIso);
        txSource = tx.sourceMode;
      } else {
        txSource = existingTx.sourceMode;
      }
    }
  }

  const probeResults = httpRes.results ?? [];
  return {
    checkedAt: nowIso,
    publicOk: probeResults.filter((r) => r.ok).length,
    publicTotal: probeResults.length,
    gcpConfigured: gcpRes.configured,
    runnersConfigured: ghRes.configured,
    tencentSource: txSource,
  };
}

function buildSingleDayServiceBar(rec: ServiceCheckRecord, todayUtc: string, uptimePct: number): RollupDay {
  return {
    dayUtc: todayUtc,
    totalChecks: 1,
    okChecks: rec.state === "operational" ? 1 : 0,
    degradedChecks: rec.state === "degraded" ? 1 : 0,
    failChecks: rec.state === "outage" ? 1 : 0,
    avgLatencyMs: rec.latencyMs,
    maxLatencyMs: rec.latencyMs,
    state: rec.state,
    uptimePct,
  };
}

async function buildLivePublicFallbackViews(
  _windowDays: number,
  nowMs: number,
): Promise<{ services: ServiceViewItem[]; incidents: [] }> {
  const nowIso = new Date(nowMs).toISOString();
  const todayUtc = nowIso.slice(0, 10);
  const records = await Promise.all(
    PUBLIC_SERVICES.map((svc) => probeSingleHttpService(svc, nowIso, { skipDnsCheck: true })),
  );

  const services: ServiceViewItem[] = PUBLIC_SERVICES.map((svc, idx) => {
    const rec = records[idx]!;
    const uptimePct = rec.state === "outage" ? 0 : 100;
    return {
      id: svc.id,
      name: svc.publicName ?? svc.name,
      nameEn: svc.publicNameEn ?? (!svc.publicName ? svc.nameEn : undefined),
      region: svc.region,
      tier: svc.tier,
      group: svc.group,
      optional: Boolean(svc.optional),
      visibility: svc.visibility,
      kind: svc.kind,
      endpoint: svc.endpoint,
      ...(svc.probeTag ? { probeTag: svc.probeTag } : {}),
      ...(svc.probeTagEn ? { probeTagEn: svc.probeTagEn } : {}),
      description: svc.publicDescription ?? svc.description,
      descriptionEn: svc.publicDescriptionEn ?? (!svc.publicDescription ? svc.descriptionEn : undefined),
      state: rec.state,
      ok: rec.ok,
      statusCode: rec.statusCode,
      latencyMs: rec.latencyMs,
      checkedAt: rec.checkedAt,
      detail: sanitizePublicDetail(svc.id, rec.detail),
      uptimePct,
      bars: [buildSingleDayServiceBar(rec, todayUtc, uptimePct)],
    };
  });

  return { services, incidents: [] };
}

async function buildLiveAdminFallbackData(env: Env, nowMs: number): Promise<AdminStatusCachedData> {
  const nowIso = new Date(nowMs).toISOString();
  const todayUtc = nowIso.slice(0, 10);
  const probeRecords = await Promise.all(
    PUBLIC_SERVICES.map((svc) => probeSingleHttpService(svc, nowIso, { skipDnsCheck: true })),
  );
  const probeMap = new Map<string, ServiceCheckRecord>();
  for (let i = 0; i < PUBLIC_SERVICES.length; i += 1) {
    probeMap.set(PUBLIC_SERVICES[i]!.id, probeRecords[i]!);
  }

  const services: ServiceViewItem[] = SERVICES.map((svc) => {
    const rec = probeMap.get(svc.id);
    if (!rec) {
      return {
        id: svc.id,
        name: svc.name,
        nameEn: svc.nameEn,
        region: svc.region,
        tier: svc.tier,
        group: svc.group,
        optional: Boolean(svc.optional),
        visibility: svc.visibility,
        kind: svc.kind,
        endpoint: svc.endpoint,
        description: svc.description,
        descriptionEn: svc.descriptionEn,
        state: "unknown",
        ok: false,
        statusCode: 0,
        latencyMs: 0,
        checkedAt: null,
        detail: { degradedReason: "d1_quota_exceeded" },
        uptimePct: null,
        bars: [],
      };
    }
    const uptimePct = rec.state === "outage" ? 0 : 100;
    return {
      id: svc.id,
      name: svc.name,
      nameEn: svc.nameEn,
      region: svc.region,
      tier: svc.tier,
      group: svc.group,
      optional: Boolean(svc.optional),
      visibility: svc.visibility,
      kind: svc.kind,
      endpoint: svc.endpoint,
      description: svc.description,
      descriptionEn: svc.descriptionEn,
      state: rec.state,
      ok: rec.ok,
      statusCode: rec.statusCode,
      latencyMs: rec.latencyMs,
      checkedAt: rec.checkedAt,
      detail: rec.detail,
      uptimePct,
      bars: [buildSingleDayServiceBar(rec, todayUtc, uptimePct)],
    };
  });

  return {
    services,
    incidents: [],
    hosts: {},
    txBillingRaw: {
      ...buildBaselineTencentSnapshot(env, nowIso),
      snapshotNote: "D1 读取配额重置中，暂以台账基准展示；次日 00:00 UTC 后自动恢复实时快照。",
    },
    gcpBillingRaw: {
      ...defaultGcpBaselineSnapshot(env, nowIso),
      snapshotNote: "D1 读取配额重置中，暂以赠金基线展示；次日 00:00 UTC 后自动恢复实时快照。",
    },
    degradedMode: buildD1QuotaDegradedInfo(nowMs),
  };
}

function scheduleBg(ctx: ExecutionContext | undefined, task: Promise<unknown>): void {
  const safe = task.catch(() => undefined);
  if (ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(safe);
  }
}

export function purgePublicStatusCaches(db: D1Database, ctx?: ExecutionContext, env?: Env): void {
  invalidateStatusCache(db);
  const appOrigin = env?.APP_ORIGIN || deployConfig.appOrigin;
  const cache = getLocalEdgeCache();
  if (cache) {
    scheduleBg(
      ctx,
      Promise.all([
        cache.delete(buildEdgeStatusCacheKey(appOrigin, 30)),
        cache.delete(buildEdgeStatusCacheKey(appOrigin, 90)),
      ]),
    );
  } else if (env) {
    scheduleBg(ctx, federateEdgeCachePurge(env));
  }
}

async function getOrBuildPublicStatusJson(
  env: Env,
  windowDays: number,
  ctx?: ExecutionContext,
): Promise<string> {
  const nowMs = Date.now();
  const memHit = getPublicStatusMemoryCache(env.DB, windowDays, nowMs);
  if (memHit) return memHit;

  const cache = getLocalEdgeCache();
  const cacheKey = buildEdgeStatusCacheKey(env.APP_ORIGIN, windowDays);
  if (cache) {
    try {
      const edgeHit = await cache.match(cacheKey);
      if (edgeHit) {
        const text = await edgeHit.text();
        setPublicStatusMemoryCache(env.DB, windowDays, text, STATUS_CACHE_TTL_MS, nowMs);
        return text;
      }
    } catch {
      // Fail open on edge cache read errors
    }
  }

  let services: ServiceViewItem[];
  let incidents: Awaited<ReturnType<typeof queryServiceViews>>["incidents"];
  let degradedFallback = false;
  try {
    ({ services, incidents } = await queryServiceViews(env.DB, false, windowDays, nowMs));
  } catch (err) {
    if (!isD1QuotaError(err)) throw err;
    ({ services, incidents } = await buildLivePublicFallbackViews(windowDays, nowMs));
    degradedFallback = true;
  }

  const memTtlMs = degradedFallback ? STATUS_DEGRADED_CACHE_TTL_MS : STATUS_CACHE_TTL_MS;
  const edgeTtlSec = degradedFallback ? STATUS_DEGRADED_EDGE_TTL_SEC : STATUS_EDGE_CACHE_TTL_SEC;
  const healthOverview = computeHealthOverview(services);
  const nowIso = new Date(nowMs).toISOString();
  const orderedRegions = [...REGIONS].sort((a, b) => a.priority - b.priority);
  const publicRegionIds = new Set(services.map((s) => s.region));

  // Public view strictly omits private services, host internals, infra topology/specs, alert settings, and financial metadata.
  const payload = {
    authenticated: false,
    windowDays,
    generatedAt: nowIso,
    overallState: healthOverview.overallState,
    healthOverview,
    regions: orderedRegions
      .filter((r) => publicRegionIds.has(r.id))
      .map((r) => ({
        id: r.id,
        priority: r.priority,
        name: r.publicName ?? r.name,
        nameEn: r.publicNameEn ?? (!r.publicName ? r.nameEn : undefined),
        tierLabel: r.publicTierLabel ?? r.tierLabel,
        tierLabelEn: r.publicTierLabelEn ?? (!r.publicTierLabel ? r.tierLabelEn : undefined),
        subtitle: r.publicSubtitle ?? "",
        subtitleEn: r.publicSubtitleEn ?? "",
        badgeTone: r.badgeTone,
        sections: r.sections?.map((sec) => ({
          group: sec.group,
          layout: sec.layout,
          ...(sec.compactRows !== undefined ? { compactRows: sec.compactRows } : {}),
          ...(sec.publicTitle ? { publicTitle: sec.publicTitle } : {}),
          ...(sec.publicTitleEn ? { publicTitleEn: sec.publicTitleEn } : {}),
        })),
      })),
    services,
    incidents,
    auth: {
      providerName: INSTANCE_CONFIG.brand.authProviderName,
      loginUrl: "/auth/login",
    },
  };

  const jsonText = JSON.stringify(payload);
  setPublicStatusMemoryCache(env.DB, windowDays, jsonText, memTtlMs, nowMs);

  if (cache) {
    scheduleBg(
      ctx,
      cache.put(
        cacheKey,
        new Response(jsonText, {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": `public, max-age=${edgeTtlSec}`,
          },
        }),
      ),
    );
  }

  return jsonText;
}

async function resolveSessionPrivateSpaces(
  env: Env,
  session: UserSession,
  nowMs: number,
  requestedViewParam = "",
): Promise<{
  homeInfra?: HomeInfraView;
  autoCast?: AutoCastView;
  privateSpacesSummary?: PrivateSpacesNavSummary;
  sharedSpaces: SharedSpaceSummaryItem[];
}> {
  const canAccessTenantSpaces =
    isMultiTenantLoginEnabled() || isHomeInfraOwner(session, env);
  if (!canAccessTenantSpaces) {
    return { sharedSpaces: [] };
  }

  const homeEnabled = INSTANCE_CONFIG.homeInfra.enabled && CAPABILITIES_CONFIG.extensions.homeInfra.enabled;
  const autoCastEnabled = Boolean(INSTANCE_CONFIG.autoCast?.enabled && CAPABILITIES_CONFIG.extensions.autoCast?.enabled);
  const needFullHomeInfra = !requestedViewParam || requestedViewParam === "home-infra";
  const needFullAutoCast = !requestedViewParam || requestedViewParam === "autocast";
  const includeEmptyAutoCast = requestedViewParam === "autocast";

  let homeInfra: HomeInfraView | undefined;
  let sharedSpaces: SharedSpaceSummaryItem[] = [];
  const summary: PrivateSpacesNavSummary = {};

  if (homeEnabled) {
    try {
      const [homeRes, sharedRes] = await Promise.all([
        needFullHomeInfra
          ? buildHomeInfraView(env, nowMs, session)
          : readHomeInfraNavSummary(env, nowMs, session),
        listAccessibleSharedSpaceSummaries(env, session, nowMs),
      ]);
      sharedSpaces = sharedRes;
      if (needFullHomeInfra) {
        homeInfra = homeRes as HomeInfraView;
        const nodes = homeInfra.snapshot?.localNodes ?? [];
        summary.homeInfra = {
          overallState: homeInfra.overallState,
          onlineNodes: nodes.filter((n) => n.ok).length,
          totalNodes: nodes.length,
          receivedAt: homeInfra.snapshot?.receivedAt ?? null,
          collectorHost: homeInfra.snapshot?.collectorHost ?? null,
        };
      } else {
        summary.homeInfra = homeRes as PrivateSpacesNavSummary["homeInfra"];
      }
    } catch (err) {
      if (!isD1QuotaError(err)) throw err;
    }
  }

  let autoCast: AutoCastView | undefined;
  if (autoCastEnabled) {
    try {
      if (needFullAutoCast) {
        autoCast = await buildAutoCastView(env, nowMs, session, {
          onlyIfActive: !includeEmptyAutoCast,
        });
        if (autoCast) {
          summary.autoCast = {
            overallState: autoCast.overallState,
            accountCount: autoCast.matrix?.accounts.length ?? 0,
            liveTotalEpisodes: autoCast.funnel.liveTotalEpisodes,
            sealedEpisodes: autoCast.funnel.sealedEpisodes,
            runnerState: autoCast.publish?.runner.state ?? "idle",
          };
        }
      } else {
        const acSummary = await readAutoCastNavSummary(env, nowMs, session, {
          onlyIfActive: true,
        });
        if (acSummary) {
          summary.autoCast = acSummary;
        }
      }
    } catch (err) {
      if (!isD1QuotaError(err)) throw err;
    }
  }

  const privateSpacesSummary =
    summary.homeInfra || summary.autoCast ? summary : undefined;
  return { homeInfra, autoCast, privateSpacesSummary, sharedSpaces };
}

export async function handleStatusApi(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const daysParam = Number(url.searchParams.get("days") ?? "90");
  const windowDays = daysParam === 30 ? 30 : 90;
  const viewParam = (url.searchParams.get("view") ?? "").trim().toLowerCase();

  let session: UserSession | null = null;
  if (hasSessionCookie(request)) {
    try {
      session = await getActiveSession(request, env);
    } catch (err) {
      if (!isD1QuotaError(err)) throw err;
      session = null;
    }
  }
  if (!session) {
    const publicJson = await getOrBuildPublicStatusJson(env, windowDays, ctx);
    const etag = computeStableStatusWeakEtag(publicJson, "pub");
    return jsonTextResponseWithEtag(request, publicJson, etag, "private, no-cache");
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const isAdmin =
    session.isAdmin !== undefined
      ? session.isAdmin
      : isAuthorizedAdmin(session.role, session.email, env);
  const normalizedUser: UserSession = { ...session, isAdmin };
  const canCreateSharedSpace = canUserCreateSharedSpace(normalizedUser, env);
  const { homeInfra, autoCast, privateSpacesSummary, sharedSpaces } = await resolveSessionPrivateSpaces(
    env,
    normalizedUser,
    nowMs,
    viewParam,
  );

  // Regular authenticated OIDC tenant (non-admin): receives strictly sanitized public service views
  // plus their own `session.sub`-encrypted Private Space and authorized Shared Spaces (zero team billing/host/infra leaks).
  if (!isAdmin) {
    const publicPayload = JSON.parse(await getOrBuildPublicStatusJson(env, windowDays, ctx)) as Record<
      string,
      unknown
    >;
    return jsonResponseWithEtag(request, {
      ...publicPayload,
      authenticated: true,
      isAdmin: false,
      canCreateSharedSpace,
      user: normalizedUser,
      sharedSpaces,
      ...(privateSpacesSummary ? { privateSpacesSummary } : {}),
      ...(homeInfra ? { homeInfra } : {}),
      ...(autoCast ? { autoCast } : {}),
      auth: {
        providerName: INSTANCE_CONFIG.brand.authProviderName,
        loginUrl: "/auth/login",
        logoutUrl: "/auth/logout",
      },
    });
  }

  let cachedAdmin = getAdminStatusMemoryCache(env.DB, windowDays, nowMs);
  if (!cachedAdmin) {
    try {
      const [{ services, incidents }, hosts, txBillingRaw, gcpBillingRaw] = await Promise.all([
        queryServiceViews(env.DB, true, windowDays, nowMs),
        getAllHostSnapshots(env.DB),
        getBillingSnapshot<TencentBillingSnapshot>(env.DB, "tencent_cloud"),
        getBillingSnapshot<GcpBillingSnapshot>(env.DB, "gcp"),
      ]);
      cachedAdmin = { services, incidents, hosts, txBillingRaw, gcpBillingRaw };
      setAdminStatusMemoryCache(env.DB, windowDays, cachedAdmin, STATUS_CACHE_TTL_MS, nowMs);
    } catch (err) {
      if (!isD1QuotaError(err)) throw err;
      cachedAdmin = await buildLiveAdminFallbackData(env, nowMs);
      setAdminStatusMemoryCache(env.DB, windowDays, cachedAdmin, STATUS_DEGRADED_CACHE_TTL_MS, nowMs);
    }
  }

  const { services, incidents, txBillingRaw, gcpBillingRaw } = cachedAdmin;
  const hosts = { ...cachedAdmin.hosts };
  const healthOverview = computeHealthOverview(services);
  const orderedRegions = [...REGIONS].sort((a, b) => a.priority - b.priority);

  for (const h of MONITORED_HOSTS) {
    if (h.legacyAliases) {
      for (const alias of h.legacyAliases) {
        if (!hosts[h.id] && hosts[alias]) {
          hosts[h.id] = { ...hosts[alias]!, hostId: h.id };
        }
        if (alias !== h.id && alias in hosts) {
          delete hosts[alias];
        }
      }
    }
  }

  const txBilling = txBillingRaw ?? buildBaselineTencentSnapshot(env, nowIso);
  const gcpBilling = gcpBillingRaw ?? defaultGcpBaselineSnapshot(env, nowIso);
  const edgeCaps = await peekOrRefreshEdgeCapabilities(env, ctx);
  const runtimeEnv = evaluateRuntimeEnvironment(env, edgeCaps);

  const hostDataSources = Object.fromEntries(
    MONITORED_HOSTS.map((h) => [
      h.dataSourceKey,
      {
        ok: Boolean(hosts[h.id]),
        updatedAt: hosts[h.id]?.collectedAt ?? null,
        alertsCount: Object.keys(hosts[h.id]?.alerts ?? {}).length,
      },
    ]),
  );

  const localTencentConfigured = Boolean(
    env.TENCENTCLOUD_BILLING_SECRET_ID?.trim() && env.TENCENTCLOUD_BILLING_SECRET_KEY?.trim(),
  );
  const runnerSnapId = INSTANCE_CONFIG.gcpSummaryStrip.runnerSnapshotId;

  return jsonResponseWithEtag(request, {
    authenticated: true,
    isAdmin: true,
    canCreateSharedSpace,
    user: normalizedUser,
    sharedSpaces,
    ...(privateSpacesSummary ? { privateSpacesSummary } : {}),
    ...(homeInfra ? { homeInfra } : {}),
    ...(autoCast ? { autoCast } : {}),
    windowDays,
    generatedAt: nowIso,
    overallState: healthOverview.overallState,
    healthOverview,
    regions: orderedRegions.map((r) => ({
      id: r.id,
      priority: r.priority,
      name: r.name,
      nameEn: r.nameEn,
      tierLabel: r.tierLabel,
      tierLabelEn: r.tierLabelEn,
      roleBadge: r.roleBadge,
      roleBadgeEn: r.roleBadgeEn,
      subtitle: r.subtitle,
      subtitleEn: r.subtitleEn,
      costSummary: r.costSummaryPrivate,
      costSummaryEn: r.costSummaryPrivateEn,
      billingCycle: r.billingCycle,
      billingCycleEn: r.billingCycleEn,
      expiresAt: r.expiresAt ?? null,
      badgeTone: r.badgeTone,
      sections: r.sections,
    })),
    services,
    incidents,
    hosts,
    ...(CAPABILITIES_CONFIG.billing.enabled
      ? {
          billing: {
            tencent: txBilling,
            gcp: gcpBilling,
            baselineItems: BILLING_BASELINE,
          },
        }
      : {}),
    runtimeEnv,
    dataSources: {
      publicProbes: { ok: true, count: PUBLIC_SERVICES.length },
      ...hostDataSources,
      ...(CAPABILITIES_CONFIG.collectors.gcpResources.enabled
        ? {
            gcpCollector: {
              configured: isGcpCollectorConfigured(env),
              updatedAt: gcpBilling.updatedAt,
              sourceMode: gcpBilling.sourceMode,
              lastError: gcpBilling.lastError ?? null,
            },
          }
        : {}),
      ...(CAPABILITIES_CONFIG.billing.enabled && CAPABILITIES_CONFIG.billing.tencentCloud.enabled
        ? {
            tencentBilling: {
              configured: Boolean(txBilling.apiConfigured || localTencentConfigured || edgeCaps?.tencentBillingConfigured),
              updatedAt: txBilling.updatedAt,
              sourceMode: txBilling.sourceMode,
              lastError: txBilling.lastError ?? null,
            },
          }
        : {}),
      ...(CAPABILITIES_CONFIG.collectors.githubRunners.enabled
        ? {
            githubRunners: {
              configured: Boolean(env.GITHUB_RUNNERS_TOKEN),
              updatedAt: hosts[runnerSnapId]?.collectedAt ?? null,
            },
          }
        : {}),
    },
    auth: {
      providerName: INSTANCE_CONFIG.brand.authProviderName,
      loginUrl: "/auth/login",
      logoutUrl: "/auth/logout",
    },
    ...(cachedAdmin.degradedMode ? { degradedMode: cachedAdmin.degradedMode } : {}),
  });
}

export async function handleAdminRefresh(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  const auth = await requireAdminSession(request, env, { sameOrigin: true });
  if (!auth.ok) return auth.response;
  const result = await runFullCollection(env, true);
  purgePublicStatusCaches(env.DB, ctx, env);
  return jsonResponse({ ok: true, ...result });
}

export async function handleAdminBillingSnapshot(request: Request, env: Env): Promise<Response> {
  const auth = await requireAdminSession(request, env, { sameOrigin: true });
  if (!auth.ok) return auth.response;
  const { session } = auth;
  let input: {
    balanceCny?: number;
    monthSpendCny?: number;
    monthlyBudgetCny?: number;
    note?: string;
  };
  try {
    input = (await request.json()) as typeof input;
  } catch {
    return jsonResponse({ error: "invalid_json" }, 400);
  }
  const nowIso = new Date().toISOString();
  const existing = await getBillingSnapshot<TencentBillingSnapshot>(env.DB, "tencent_cloud");
  const baseBudget = Number(env.TENCENT_MONTHLY_BUDGET_CNY || TENCENT_STATIC_BASELINE.monthlyBudgetCny) || 2500;
  const nextBalance =
    typeof input.balanceCny === "number" && Number.isFinite(input.balanceCny)
      ? Math.round(input.balanceCny * 100) / 100
      : existing?.balanceCny ?? TENCENT_STATIC_BASELINE.balanceCny;
  const nextSpend =
    typeof input.monthSpendCny === "number" && Number.isFinite(input.monthSpendCny)
      ? Math.round(input.monthSpendCny * 100) / 100
      : existing?.monthSpendCny ?? TENCENT_STATIC_BASELINE.monthSpendCny;
  const snapshot: TencentBillingSnapshot = {
    updatedAt: nowIso,
    sourceMode: "manual_snapshot",
    balanceSourceMode: "manual_snapshot",
    spendSourceMode: existing?.spendSourceMode === "live_api" ? "live_api" : "manual_snapshot",
    balanceAnchor: {
      date: nowIso.slice(0, 10),
      month: nowIso.slice(0, 7),
      balanceCny: nextBalance,
      monthSpendCny: nextSpend,
    },
    ...(existing?.settledMonthSpend ? { settledMonthSpend: existing.settledMonthSpend } : {}),
    ...(existing?.trafficPackages ? { trafficPackages: existing.trafficPackages } : {}),
    apiConfigured: Boolean(env.TENCENTCLOUD_BILLING_SECRET_ID && env.TENCENTCLOUD_BILLING_SECRET_KEY),
    month: nowIso.slice(0, 7),
    monthlyBudgetCny:
      typeof input.monthlyBudgetCny === "number" && input.monthlyBudgetCny > 0
        ? input.monthlyBudgetCny
        : existing?.monthlyBudgetCny ?? baseBudget,
    balanceCny: nextBalance,
    monthSpendCny: nextSpend,
    fixedMonthlyCny: computeConfiguredFixedMonthlyCny(),
    idleMonthlyCny: 0,
    productBreakdown: existing?.productBreakdown ?? [],
    snapshotNote: input.note?.trim() || `由 ${session.email} 手工校对更新`,
  };
  await upsertBillingSnapshot(env.DB, "tencent_cloud", "manual_snapshot", snapshot, nowIso);
  invalidateStatusCache(env.DB);
  return jsonResponse({ ok: true, snapshot });
}

export async function handleGetAdminRuntime(request: Request, env: Env): Promise<Response> {
  const auth = await requireAdminSession(request, env);
  if (!auth.ok) return auth.response;
  const edgeCaps = await probeEdgeCapabilities(env);
  return jsonResponse({
    ok: true,
    runtimeEnv: evaluateRuntimeEnvironment(env, edgeCaps),
  });
}
