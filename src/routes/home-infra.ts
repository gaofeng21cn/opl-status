import { sendOwnerOnlyHomeInfraAlert } from "../alerts/dispatcher.ts";
import { getHomeInfraOwnerEmail } from "../auth/oidc.ts";
import { INSTANCE_CONFIG } from "../catalog.ts";
import {
  ensureSharedSpacesSchema,
  listSharedSpaceAdminEmails,
  slugFromSharedSpaceVaultSub,
} from "../tenant/shared-spaces.ts";
import {
  authenticateTenantIngestRequest,
  buildTenantSpaceView,
  deleteTenantVaultEntry,
  ensureTenantSpace,
  getTenantVaultEntry,
  invalidateTenantVaultCache,
  listAllTenantSpaces,
  maybeMigrateLegacyKeysForTenant,
  resolveTenantTargetForSession,
  setTenantVaultEntry,
} from "../tenant/vault.ts";
import type {
  Env,
  HealthState,
  HomeInfraBackupSummary,
  HomeInfraDeadmanEvent,
  HomeInfraDeadmanState,
  HomeInfraDomainHealth,
  HomeInfraDomainStatus,
  HomeInfraGpuOwnerDetail,
  HomeInfraGpuVital,
  HomeInfraHardwareGroup,
  HomeInfraHistoryDay,
  HomeInfraHostPowerState,
  HomeInfraLocalNode,
  HomeInfraNavSummary,
  HomeInfraPayload,
  HomeInfraPveHostVitals,
  HomeInfraSchedulerNode,
  HomeInfraSchedulerPartition,
  HomeInfraSchedulerSummary,
  HomeInfraSiteSummary,
  HomeInfraStorageVolume,
  HomeInfraStoredSnapshot,
  HomeInfraUserHostUsage,
  HomeInfraUserResourceUsage,
  HomeInfraUserStorageItem,
  HomeInfraView,
  HomeInfraWanSummary,
  PrivateTopologyOverride,
  TenantSpaceRecord,
  UserSession,
} from "../types.ts";
import { jsonResponse, requireTenantSession } from "./http.ts";

const VAULT_SNAPSHOT_KEY = "home_infra:snapshot";
const VAULT_COLLECTORS_KEY = "home_infra:collectors";
const VAULT_HISTORY_KEY = "home_infra:history";
const VAULT_DEADMAN_KEY = "home_infra:deadman";
const VAULT_TOPOLOGY_KEY = "home_infra:topology";
const VAULT_SUMMARY_KEY = "home_infra:summary";
export const VAULT_CLOUD_TARGETS_KEY = "home_infra:cloud_targets";
export const VAULT_CLOUD_PROBE_KEY = "home_infra:cloud_probe";
export const ZERO_AGENT_CLOUD_COLLECTOR_HOST = "opl-cloud-probe";

const HOME_INFRA_SNAPSHOT_TTL_SEC = 30 * 86_400;
const HOME_INFRA_HISTORY_TTL_SEC = 45 * 86_400;
const HOME_INFRA_TOPOLOGY_TTL_SEC = 365 * 86_400;
const HOME_INFRA_NAV_CACHE_TTL_MS = 60_000;
const COLLECTOR_RETENTION_MS = 7 * 86_400 * 1000;
const MAX_FEDERATED_COLLECTORS = 32;

const homeInfraNavFallbackCache = new WeakMap<
  D1Database,
  Map<string, { value: HomeInfraNavSummary; cachedUntilMs: number; staleThresholdMinutes: number }>
>();

function getHomeInfraNavCacheMap(
  db: D1Database,
): Map<string, { value: HomeInfraNavSummary; cachedUntilMs: number; staleThresholdMinutes: number }> {
  let map = homeInfraNavFallbackCache.get(db);
  if (!map) {
    map = new Map();
    homeInfraNavFallbackCache.set(db, map);
  }
  return map;
}

function buildNavSplitCountsFromSnapshot(
  snap: HomeInfraStoredSnapshot | null,
  overallState: HealthState,
): Pick<
  HomeInfraNavSummary,
  | "hasFleetMonitor"
  | "fleetOnlineHosts"
  | "fleetSleepingHosts"
  | "fleetTotalHosts"
  | "fleetState"
  | "networkOnlineNodes"
  | "networkTotalNodes"
> {
  if (!snap) return {};
  const hosts = resolvePayloadHosts(snap);
  const hasMultiSite =
    snap.sites.length > 1 || snap.sites.some((s) => (s.devices?.length ?? 0) > 0);
  const isComputeCluster =
    Boolean(snap.scheduler) ||
    (snap.userResources?.length ?? 0) > 0 ||
    (!hasMultiSite && hosts.some((h) => (h.gpus?.length ?? 0) > 0));
  const hasFleetMonitor =
    !isComputeCluster &&
    hosts.length > 0 &&
    hosts.some(
      (h) =>
        Boolean(h.powerState) ||
        Boolean(h.remoteUrl) ||
        Boolean(h.chipModel) ||
        typeof h.netRxMbps === "number" ||
        typeof h.diskFreeGib === "number" ||
        (h.gpus?.length ?? 0) > 0,
    );
  if (!hasFleetMonitor) return { hasFleetMonitor: false };

  let fleetOnlineHosts = 0;
  let fleetSleepingHosts = 0;
  let fleetOfflineHosts = 0;
  for (const h of hosts) {
    if (h.powerState === "sleeping") fleetSleepingHosts += 1;
    else if (h.powerState === "offline" || !h.ok) fleetOfflineHosts += 1;
    else fleetOnlineHosts += 1;
  }
  const fleetState: HealthState =
    overallState === "outage" && fleetOnlineHosts === 0 && fleetSleepingHosts === 0
      ? "outage"
      : fleetOfflineHosts > 0
        ? "outage"
        : "operational";

  const ownedSites = snap.sites.filter((s) => !s.managedFriend);
  const ownedTotalDevs = ownedSites.reduce((acc, s) => acc + (s.deviceTotal || 0), 0);
  const ownedOnlineDevs = ownedSites.reduce((acc, s) => acc + (s.deviceOnline || 0), 0);
  const fleetOnlyHostIds = new Set(
    hosts
      .filter((h) => Boolean(h.powerState || h.remoteUrl || h.chipModel) && !(h.guests?.length))
      .map((h) => h.nodeId || h.id),
  );
  const infraNodes = snap.localNodes.filter((n) => !fleetOnlyHostIds.has(n.id));
  const networkTotalNodes = ownedTotalDevs > 0 ? ownedTotalDevs : infraNodes.length;
  const networkOnlineNodes =
    ownedTotalDevs > 0
      ? ownedOnlineDevs
      : infraNodes.filter((n) => n.ok || n.powerState === "sleeping").length;

  return {
    hasFleetMonitor: true,
    fleetOnlineHosts,
    fleetSleepingHosts,
    fleetTotalHosts: hosts.length,
    fleetState,
    networkOnlineNodes,
    networkTotalNodes,
  };
}

export function summarizeHomeInfraView(view: HomeInfraView): HomeInfraNavSummary {
  const nodes = view.snapshot?.localNodes ?? [];
  return {
    overallState: view.overallState,
    onlineNodes: nodes.filter((n) => n.ok || n.powerState === "sleeping").length,
    totalNodes: nodes.length,
    receivedAt: view.snapshot?.receivedAt ?? null,
    collectorHost: view.snapshot?.collectorHost ?? null,
    ...buildNavSplitCountsFromSnapshot(view.snapshot, view.overallState),
  };
}

export function summarizeHomeInfraSnapshot(snap: HomeInfraStoredSnapshot): HomeInfraNavSummary {
  return {
    overallState: snap.derivedState,
    onlineNodes: snap.localNodes.filter((n) => n.ok || n.powerState === "sleeping").length,
    totalNodes: snap.localNodes.length,
    receivedAt: snap.receivedAt ?? null,
    collectorHost: snap.collectorHost ?? null,
    ...buildNavSplitCountsFromSnapshot(snap, snap.derivedState),
  };
}

function applyDynamicStalenessToHomeNavSummary(
  summary: HomeInfraNavSummary,
  staleThresholdMinutes: number,
  nowMs: number,
): HomeInfraNavSummary {
  if (!summary.receivedAt || summary.collectorHost === ZERO_AGENT_CLOUD_COLLECTOR_HOST) {
    return summary;
  }
  const diffMs = nowMs - Date.parse(summary.receivedAt);
  if (Number.isFinite(diffMs) && diffMs >= Math.max(1, staleThresholdMinutes) * 60_000) {
    return {
      ...summary,
      overallState: "outage",
      ...(summary.hasFleetMonitor ? { fleetState: "outage" as HealthState } : {}),
    };
  }
  return summary;
}

export interface StoredCollectorEntry {
  collectorHost: string;
  receivedAt: string;
  payload: HomeInfraPayload;
}

export type StoredCollectorsMap = Record<string, StoredCollectorEntry>;

export interface StoredCloudProbeState {
  probedAt: string;
  siteName: string;
  nodes: HomeInfraLocalNode[];
}

function stripSyntheticCollectorSuffix(host: string): string {
  let cur = host.trim();
  while (/\s+\(\+\d+\)$/.test(cur)) {
    cur = cur.replace(/\s+\(\+\d+\)$/, "").trim();
  }
  return cur;
}

function isReservedOrSyntheticCollectorHost(rawHostOrKey: string): boolean {
  const lowered = rawHostOrKey.trim().toLowerCase();
  return !lowered || lowered === ZERO_AGENT_CLOUD_COLLECTOR_HOST || /\s+\(\+\d+\)$/.test(lowered);
}

function normalizeCollectorKey(host: string): string {
  return stripSyntheticCollectorSuffix(host).toLowerCase().slice(0, 80);
}

function slugifyCollectorId(host: string): string {
  return (
    host
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "node"
  );
}

function isConcreteHostIp(ip: string | undefined): boolean {
  if (!ip) return false;
  const s = ip.trim().toLowerCase();
  if (!s || s === "--" || s === "unknown" || s === "localhost" || s === "::1" || s === "已隐藏") {
    return false;
  }
  if (s.startsWith("127.")) return false;
  return /^(?:\d{1,3}\.){3}\d{1,3}$/.test(s) || (s.includes(":") && !s.startsWith("fe80:"));
}

function resolvePayloadHosts(payload: HomeInfraPayload | undefined): HomeInfraPveHostVitals[] {
  if (!payload) return [];
  if (Array.isArray(payload.nodes) && payload.nodes.length > 0) {
    return payload.nodes;
  }
  return Array.isArray(payload.pveHosts) ? payload.pveHosts : [];
}

function isV2Payload(payload: HomeInfraPayload | undefined): boolean {
  if (!payload) return false;
  return (
    payload.schemaVersion === 2 ||
    Array.isArray(payload.nodes) ||
    Boolean(payload.domains) ||
    Boolean(payload.scheduler) ||
    Array.isArray(payload.hardwareGroups)
  );
}

const DOMAIN_HEALTH_RANK: Record<HomeInfraDomainHealth, number> = {
  ok: 0,
  degraded: 1,
  stale: 2,
  unavailable: 3,
};

function normalizeDomainHealth(raw: string | undefined): HomeInfraDomainHealth {
  if (raw === "ok" || raw === "degraded" || raw === "stale" || raw === "unavailable") {
    return raw;
  }
  return "unavailable";
}

function evaluateSingleDomainFreshness(
  dom: HomeInfraDomainStatus,
  collectorStale: boolean,
  isComputeDomain: boolean,
  nowMs: number,
): HomeInfraDomainStatus {
  let status = normalizeDomainHealth(dom.status);
  const collectedMs = dom.collectedAt ? Date.parse(dom.collectedAt) : NaN;
  const ageSec = Number.isFinite(collectedMs) ? Math.max(0, Math.round((nowMs - collectedMs) / 1000)) : dom.ageSec;
  if (
    typeof dom.staleAfterSec === "number" &&
    dom.staleAfterSec > 0 &&
    typeof ageSec === "number" &&
    ageSec >= dom.staleAfterSec &&
    DOMAIN_HEALTH_RANK[status] < DOMAIN_HEALTH_RANK.stale
  ) {
    status = "stale";
  }
  if (isComputeDomain && collectorStale && DOMAIN_HEALTH_RANK[status] < DOMAIN_HEALTH_RANK.stale) {
    status = "stale";
  }
  return {
    ...dom,
    status,
    ...(typeof ageSec === "number" ? { ageSec } : {}),
  };
}

function mergeCollectorDomains(
  entries: Array<{ entry: StoredCollectorEntry; isStale: boolean }>,
  nowMs: number,
): Record<string, HomeInfraDomainStatus> | undefined {
  const acc = new Map<
    string,
    {
      status: HomeInfraDomainHealth;
      oldestMs: number;
      oldestIso?: string | null;
      staleAfterSec?: number;
      maxAgeSec?: number;
      error?: string;
    }
  >();
  for (const { entry, isStale } of entries) {
    const domains = entry.payload.domains;
    if (!domains || typeof domains !== "object") continue;
    for (const [dKey, rawDom] of Object.entries(domains)) {
      if (!rawDom || typeof rawDom !== "object") continue;
      const evaluated = evaluateSingleDomainFreshness(rawDom, isStale, dKey === "compute", nowMs);
      const tsMs = evaluated.collectedAt ? Date.parse(evaluated.collectedAt) : NaN;
      const prev = acc.get(dKey);
      if (!prev) {
        acc.set(dKey, {
          status: evaluated.status,
          oldestMs: Number.isFinite(tsMs) ? tsMs : Infinity,
          oldestIso: evaluated.collectedAt,
          staleAfterSec: evaluated.staleAfterSec,
          maxAgeSec: typeof evaluated.ageSec === "number" ? evaluated.ageSec : undefined,
          error: evaluated.error,
        });
        continue;
      }
      if (DOMAIN_HEALTH_RANK[evaluated.status] > DOMAIN_HEALTH_RANK[prev.status]) {
        prev.status = evaluated.status;
      }
      if (Number.isFinite(tsMs) && tsMs < prev.oldestMs) {
        prev.oldestMs = tsMs;
        prev.oldestIso = evaluated.collectedAt;
      }
      if (typeof evaluated.staleAfterSec === "number" && evaluated.staleAfterSec > 0) {
        prev.staleAfterSec =
          typeof prev.staleAfterSec === "number"
            ? Math.min(prev.staleAfterSec, evaluated.staleAfterSec)
            : evaluated.staleAfterSec;
      }
      if (typeof evaluated.ageSec === "number") {
        prev.maxAgeSec = typeof prev.maxAgeSec === "number" ? Math.max(prev.maxAgeSec, evaluated.ageSec) : evaluated.ageSec;
      }
      if (!prev.error && evaluated.error) {
        prev.error = evaluated.error;
      }
    }
  }
  if (acc.size === 0) return undefined;
  const out: Record<string, HomeInfraDomainStatus> = {};
  for (const [dKey, item] of acc.entries()) {
    const defaultStaleSec = dKey === "storage" ? 1800 : 600;
    out[dKey] = {
      status: item.status,
      collectedAt: item.oldestIso ?? null,
      staleAfterSec: typeof item.staleAfterSec === "number" ? item.staleAfterSec : defaultStaleSec,
      error: item.error ?? "",
      ...(typeof item.maxAgeSec === "number" ? { ageSec: item.maxAgeSec } : {}),
    };
  }
  return out;
}

function mergeGpuOwnerDetails(
  prevDetails: HomeInfraGpuOwnerDetail[] | undefined,
  nextDetails: HomeInfraGpuOwnerDetail[] | undefined,
): HomeInfraGpuOwnerDetail[] | undefined {
  const hasPrev = Array.isArray(prevDetails) && prevDetails.length > 0;
  const hasNext = Array.isArray(nextDetails) && nextDetails.length > 0;
  if (!hasPrev && !hasNext) return undefined;
  if (!hasPrev) return nextDetails!.map((d) => ({ ...d }));
  if (!hasNext) return prevDetails!.map((d) => ({ ...d }));
  const byKey = new Map<string, HomeInfraGpuOwnerDetail>();
  for (const item of [...prevDetails!, ...nextDetails!]) {
    if (!item) continue;
    const key = String(item.userId || item.serviceName || item.displayName || "").trim().toLowerCase();
    if (!key) continue;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, { ...item });
    } else {
      byKey.set(key, {
        ...existing,
        ...item,
        vramMib: Math.max(Number(existing.vramMib) || 0, Number(item.vramMib) || 0),
        jobId: item.jobId ?? existing.jobId,
        serviceName: item.serviceName ?? existing.serviceName,
      });
    }
  }
  return [...byKey.values()].sort((a, b) => (b.vramMib || 0) - (a.vramMib || 0));
}

function mergeHostGpusOnSameNode(
  prevGpus: HomeInfraGpuVital[] | undefined,
  nextGpus: HomeInfraGpuVital[] | undefined,
  mergeBothFresh: boolean,
): HomeInfraGpuVital[] | undefined {
  if (!Array.isArray(nextGpus)) return prevGpus;
  if (!mergeBothFresh || !Array.isArray(prevGpus) || prevGpus.length === 0) return nextGpus;
  const prevByIdx = new Map<number, HomeInfraGpuVital>(prevGpus.map((g) => [g.index, g]));
  return nextGpus.map((g) => {
    const prev = prevByIdx.get(g.index);
    if (!prev) return g;
    const mergedOwnerDetails = mergeGpuOwnerDetails(prev.ownerDetails, g.ownerDetails);
    const mergedOwners =
      Array.isArray(g.owners) && g.owners.length > 0
        ? Array.isArray(prev.owners) && prev.owners.length > 0
          ? [...new Set([...g.owners, ...prev.owners])]
          : g.owners
        : prev.owners;
    return {
      ...prev,
      ...g,
      ...(mergedOwnerDetails ? { ownerDetails: mergedOwnerDetails } : {}),
      ...(mergedOwners && mergedOwners.length > 0 ? { owners: mergedOwners } : {}),
    };
  });
}

function extractPveHostIdentitySet(payload: HomeInfraPayload | undefined): Set<string> {
  const sigs = new Set<string>();
  if (!payload) return sigs;
  for (const h of resolvePayloadHosts(payload)) {
    if (h?.id && isConcreteHostIp(h.ip)) {
      sigs.add(`${h.id.trim().toLowerCase()}@${h.ip.trim().toLowerCase()}`);
    }
  }
  return sigs;
}

function filterSupersededHaCollectors(
  entries: StoredCollectorEntry[],
  thresholdMs: number,
  nowMs: number,
): StoredCollectorEntry[] {
  if (entries.length <= 1) return entries;
  const meta = entries.map((entry) => {
    const receivedMs = Date.parse(entry.receivedAt);
    const safeReceivedMs = Number.isFinite(receivedMs) ? receivedMs : 0;
    const isStale = Math.max(0, nowMs - safeReceivedMs) >= thresholdMs;
    const hostSigs = extractPveHostIdentitySet(entry.payload);
    return { entry, receivedMs: safeReceivedMs, isStale, hostSigs };
  });

  return meta
    .filter((cand, idx) => {
      if (cand.hostSigs.size === 0) return true;
      for (let j = 0; j < meta.length; j += 1) {
        if (j === idx) continue;
        const other = meta[j]!;
        if (other.hostSigs.size < cand.hostSigs.size) continue;
        const coversAll = [...cand.hostSigs].every((sig) => other.hostSigs.has(sig));
        if (!coversAll) continue;
        const otherPreferred =
          (!other.isStale && cand.isStale) ||
          (other.isStale === cand.isStale &&
            (other.receivedMs > cand.receivedMs ||
              (other.receivedMs === cand.receivedMs &&
                other.entry.collectorHost.localeCompare(cand.entry.collectorHost, "en", { numeric: true }) > 0)));
        if (otherPreferred) {
          return false;
        }
      }
      return true;
    })
    .map((m) => m.entry);
}

function defaultHomeInfraDeadman(): HomeInfraDeadmanState {
  return {
    status: "idle",
    staleSince: null,
    lastAlertAt: null,
    lastRecoveryAt: null,
    recentEvents: [],
  };
}

function appendDeadmanEvent(
  events: HomeInfraDeadmanEvent[],
  ev: HomeInfraDeadmanEvent,
): HomeInfraDeadmanEvent[] {
  return [ev, ...events].slice(0, 20);
}

export function sanitizeOptionalHttpUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim().slice(0, 256);
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function normalizeHostPowerState(raw: unknown): HomeInfraHostPowerState | undefined {
  if (raw === "online" || raw === "sleeping" || raw === "offline") {
    return raw;
  }
  return undefined;
}

export function normalizeInboundHomeInfraPayload(raw: Partial<HomeInfraPayload>): HomeInfraPayload {
  if (!raw || !isV2Payload(raw as HomeInfraPayload)) {
    if (!raw) return raw as HomeInfraPayload;
    const legacyNodes = Array.isArray(raw.localNodes)
      ? raw.localNodes.map((ln) => {
          const safeUrl = sanitizeOptionalHttpUrl(ln.remoteUrl);
          const pState = normalizeHostPowerState(ln.powerState);
          return {
            ...ln,
            ...(safeUrl ? { remoteUrl: safeUrl } : "remoteUrl" in ln ? { remoteUrl: undefined } : {}),
            ...(pState ? { powerState: pState } : {}),
          };
        })
      : raw.localNodes;
    const legacyPve = Array.isArray(raw.pveHosts)
      ? raw.pveHosts.map((h) => {
          const safeUrl = sanitizeOptionalHttpUrl(h.remoteUrl);
          const pState = normalizeHostPowerState(h.powerState);
          return {
            ...h,
            ...(safeUrl ? { remoteUrl: safeUrl } : "remoteUrl" in h ? { remoteUrl: undefined } : {}),
            ...(pState ? { powerState: pState } : {}),
          };
        })
      : raw.pveHosts;
    return {
      ...(raw as HomeInfraPayload),
      ...(legacyNodes ? { localNodes: legacyNodes } : {}),
      ...(legacyPve ? { pveHosts: legacyPve } : {}),
    };
  }
  const rec = raw as Record<string, unknown>;
  const normalizedNodes: HomeInfraPveHostVitals[] | undefined = Array.isArray(raw.nodes)
    ? raw.nodes.map((h) => {
        const hRec = h as unknown as Record<string, unknown>;
        const powerState = normalizeHostPowerState(h.powerState);
        const remoteUrl = sanitizeOptionalHttpUrl(h.remoteUrl);
        const cpuCoresTotal =
          typeof h.cpuCoresTotal === "number"
            ? h.cpuCoresTotal
            : typeof hRec.cpuCores === "number"
              ? (hRec.cpuCores as number)
              : null;
        const memTotalGib = typeof hRec.memoryTotalGib === "number" ? (hRec.memoryTotalGib as number) : null;
        const memUsedGib = typeof hRec.memoryUsedGib === "number" ? (hRec.memoryUsedGib as number) : 0;
        const memTotalMib =
          typeof h.memTotalMib === "number" && h.memTotalMib > 0
            ? h.memTotalMib
            : memTotalGib !== null
              ? Math.round(memTotalGib * 1024)
              : 0;
        const memAvailMib =
          typeof h.memAvailMib === "number" && typeof h.memTotalMib === "number" && h.memTotalMib > 0
            ? h.memAvailMib
            : memTotalGib !== null
              ? Math.max(0, Math.round((memTotalGib - memUsedGib) * 1024))
              : 0;
        const gpus: HomeInfraGpuVital[] | undefined = Array.isArray(h.gpus)
          ? h.gpus.map((g) => {
              const gRec = g as unknown as Record<string, unknown>;
              return {
                ...g,
                vramUsedMib:
                  typeof g.vramUsedMib === "number"
                    ? g.vramUsedMib
                    : typeof gRec.memUsedMib === "number"
                      ? (gRec.memUsedMib as number)
                      : g.vramUsedMib,
                vramTotalMib:
                  typeof g.vramTotalMib === "number"
                    ? g.vramTotalMib
                    : typeof gRec.memTotalMib === "number"
                      ? (gRec.memTotalMib as number)
                      : g.vramTotalMib,
              };
            })
          : undefined;
        const isSleeping = powerState === "sleeping";
        return {
          ...h,
          id: h.id || h.nodeId || h.hostName,
          nodeId: h.nodeId || h.id || h.hostName,
          ...(typeof h.sortOrder === "number" && Number.isFinite(h.sortOrder) ? { sortOrder: h.sortOrder } : {}),
          hostName: h.hostName || h.nodeId || h.id,
          displayName: h.displayName || h.hostName || h.nodeId || h.id,
          roleLabel: h.roleLabel || "",
          ip: h.ip || "--",
          ok: isSleeping ? true : Boolean(h.ok),
          state: (isSleeping ? "operational" : h.state || (h.ok ? "operational" : "outage")) as HealthState,
          ...(powerState ? { powerState } : {}),
          ...(remoteUrl ? { remoteUrl } : "remoteUrl" in h ? { remoteUrl: undefined } : {}),
          cpuCoresTotal,
          load1: typeof h.load1 === "number" ? h.load1 : 0,
          load5: typeof h.load5 === "number" ? h.load5 : 0,
          load15: typeof h.load15 === "number" ? h.load15 : 0,
          memAvailMib,
          memTotalMib,
          diskUsedPct: typeof h.diskUsedPct === "number" ? h.diskUsedPct : 0,
          ...(gpus ? { gpus } : {}),
        };
      })
    : undefined;

  const normalizedUsers: HomeInfraUserResourceUsage[] | undefined = Array.isArray(raw.userResources)
    ? raw.userResources.map((u) => {
        const uRec = u as unknown as Record<string, unknown>;
        const aiCardCount =
          typeof u.aiCardCount === "number"
            ? u.aiCardCount
            : typeof uRec.gpuCards === "number"
              ? (uRec.gpuCards as number)
              : 0;
        const aiVramUsedGib =
          typeof u.aiVramUsedGib === "number"
            ? u.aiVramUsedGib
            : typeof uRec.gpuVramGib === "number"
              ? (uRec.gpuVramGib as number)
              : 0;
        const cpuCoresUsed = typeof u.cpuCoresUsed === "number" ? u.cpuCoresUsed : 0;
        const dispUser = String(u.user || u.displayName || u.account || u.userId || "unknown");
        return {
          ...u,
          user: dispUser,
          cpuCoresUsed,
          cpuPct: typeof u.cpuPct === "number" ? u.cpuPct : Math.round(cpuCoresUsed * 100 * 10) / 10,
          memUsedGib: typeof u.memUsedGib === "number" ? u.memUsedGib : 0,
          aiCardCount,
          aiVramUsedGib,
          storageUsedGib: typeof u.storageUsedGib === "number" ? u.storageUsedGib : null,
          procCount: typeof u.procCount === "number" ? u.procCount : 0,
          activeHosts: Array.isArray(u.activeHosts) ? u.activeHosts : [],
        };
      })
    : undefined;

  const foundationServices = Array.isArray(raw.foundationServices)
    ? raw.foundationServices.map((svc) => {
        const safeUrl = sanitizeOptionalHttpUrl(svc.remoteUrl);
        return {
          ...svc,
          category: "service" as const,
          ip: svc.ip || "--",
          ok: Boolean(svc.ok),
          state: (svc.state || (svc.ok ? "operational" : "outage")) as HealthState,
          ...(safeUrl ? { remoteUrl: safeUrl } : "remoteUrl" in svc ? { remoteUrl: undefined } : {}),
          summary: svc.summary || svc.name,
        };
      })
    : undefined;

  const hasExplicitLocalNodes =
    Array.isArray(raw.localNodes) &&
    (raw.localNodes.length > 0 || !(normalizedNodes && normalizedNodes.length > 0));

  const localNodes: HomeInfraLocalNode[] = hasExplicitLocalNodes
    ? raw.localNodes!.map((ln) => {
        const pState = normalizeHostPowerState(ln.powerState);
        const isSleeping = pState === "sleeping";
        const safeUrl = sanitizeOptionalHttpUrl(ln.remoteUrl);
        return {
          ...ln,
          ok: isSleeping ? true : Boolean(ln.ok),
          state: (isSleeping ? "operational" : ln.state || (ln.ok ? "operational" : "outage")) as HealthState,
          ...(pState ? { powerState: pState } : {}),
          ...(safeUrl ? { remoteUrl: safeUrl } : "remoteUrl" in ln ? { remoteUrl: undefined } : {}),
        };
      })
    : [
        ...(foundationServices ?? []),
        ...(normalizedNodes ?? []).map((n) => ({
          id: n.nodeId || n.id,
          name: n.displayName || n.hostName || n.id,
          ...(n.displayNameEn ? { nameEn: n.displayNameEn } : {}),
          category: "pve" as const,
          ip: n.ip || "--",
          ok: n.powerState === "sleeping" ? true : Boolean(n.ok),
          state: (n.powerState === "sleeping" ? "operational" : n.state || (n.ok ? "operational" : "outage")) as HealthState,
          ...(n.powerState ? { powerState: n.powerState } : {}),
          ...(n.sleepingSince ? { sleepingSince: n.sleepingSince } : {}),
          ...(n.remoteUrl ? { remoteUrl: n.remoteUrl } : {}),
          summary: n.roleLabel || n.hostName || n.id,
          ...(n.roleLabelEn ? { summaryEn: n.roleLabelEn } : {}),
        })),
      ];

  const healthyCount = localNodes.filter((n) => n.ok || n.powerState === "sleeping").length;
  const hasExplicitSites =
    Array.isArray(raw.sites) && (raw.sites.length > 0 || localNodes.length === 0);
  const sites: HomeInfraSiteSummary[] = hasExplicitSites
    ? raw.sites!
    : [
        {
          id: "primary-home",
          name: String(rec.clusterName || "共享算力集群"),
          model: "Shared Compute Cluster",
          connected: localNodes.length === 0 || healthyCount > 0,
          state:
            localNodes.length === 0 || healthyCount === localNodes.length
              ? "operational"
              : healthyCount > 0
                ? "degraded"
                : "outage",
          deviceTotal: localNodes.length,
          deviceOnline: healthyCount,
          coreDevices: [],
          devices: [],
        },
      ];

  return {
    ...(raw as HomeInfraPayload),
    schemaVersion: 2,
    ...(foundationServices ? { foundationServices } : {}),
    localNodes,
    sites,
    backups: Array.isArray(raw.backups) ? raw.backups : [],
    ...(normalizedNodes ? { nodes: normalizedNodes } : {}),
    ...(normalizedUsers ? { userResources: normalizedUsers } : {}),
  };
}

function deriveHomeInfraState(payload: HomeInfraPayload): HealthState {
  const criticalIds = new Set<string>(
    Array.isArray(payload.criticalNodeIds) && payload.criticalNodeIds.length > 0
      ? payload.criticalNodeIds
      : INSTANCE_CONFIG.homeInfra.criticalNodeIds,
  );
  const sites = Array.isArray(payload.sites) ? payload.sites : [];
  const localNodes = Array.isArray(payload.localNodes) ? payload.localNodes : [];
  const hosts = resolvePayloadHosts(payload);
  const backups = Array.isArray(payload.backups) ? payload.backups : [];
  const nonFriendSites = sites.filter((s) => !s.managedFriend);
  const homeSite = nonFriendSites.find((s) => /home/i.test(s.id) || /home/i.test(s.name));
  if (homeSite && !homeSite.connected) {
    return "outage";
  }
  for (const node of localNodes) {
    if (node.powerState === "sleeping") continue;
    if (criticalIds.has(node.id) && !node.ok) {
      return "outage";
    }
  }
  for (const host of hosts) {
    if (host.powerState === "sleeping") continue;
    if ((criticalIds.has(host.id) || criticalIds.has(host.nodeId)) && !host.ok) {
      return "outage";
    }
  }
  const hasDegradedNode = localNodes.some(
    (n) => n.powerState !== "sleeping" && (!n.ok || n.state !== "operational"),
  );
  const hasDegradedHost = hosts.some(
    (h) => h.powerState !== "sleeping" && (!h.ok || h.state !== "operational"),
  );
  const hasDegradedSite = nonFriendSites.some((s) => !s.connected || s.state !== "operational");
  const hasDegradedBackup = backups.some((b) => !b.ok);
  if (hasDegradedNode || hasDegradedHost || hasDegradedSite || hasDegradedBackup) {
    return "degraded";
  }
  return "operational";
}

export function mergeCollectorSnapshots(
  collectorsMap: StoredCollectorsMap,
  staleThresholdMinutes: number,
  nowMs: number,
  effectiveTopology?: PrivateTopologyOverride,
): HomeInfraStoredSnapshot | null {
  const rawEntries = Object.entries(collectorsMap)
    .filter(
      ([k, e]) =>
        !isReservedOrSyntheticCollectorHost(k) &&
        e &&
        typeof e.collectorHost === "string" &&
        !isReservedOrSyntheticCollectorHost(e.collectorHost) &&
        e.payload &&
        (Array.isArray(e.payload.localNodes) || isV2Payload(e.payload)),
    )
    .map(([, e]) => ({
      ...e,
      payload: normalizeInboundHomeInfraPayload(e.payload),
    }));
  if (rawEntries.length === 0) return null;

  const thresholdMs = Math.max(1, staleThresholdMinutes) * 60_000;
  const entries = filterSupersededHaCollectors(rawEntries, thresholdMs, nowMs);

  if (entries.length === 1) {
    const only = entries[0]!;
    const ageMs = Math.max(0, nowMs - Date.parse(only.receivedAt));
    const staleMin = Number.isFinite(ageMs) ? Math.round((ageMs / 60_000) * 10) / 10 : 0;
    const isStale = ageMs >= thresholdMs;
    const localNodes = only.payload.localNodes.map((n) =>
      isStale
        ? {
            ...n,
            ok: false,
            state: "outage" as HealthState,
            ...(n.powerState ? { powerState: "offline" as HomeInfraHostPowerState } : {}),
            summary: `心跳超时 (${Math.round(staleMin)}m 未上报) · ${n.summary}`,
          }
        : n,
    );
    const rawSingleHosts = resolvePayloadHosts(only.payload);
    const stampedHosts =
      rawSingleHosts.length > 0
        ? rawSingleHosts.map((h) => ({
            ...h,
            collectorHost: h.collectorHost || only.collectorHost,
            lastSeenAt: only.receivedAt,
            staleMinutes: staleMin,
            ...(isStale
              ? {
                  ok: false,
                  state: "outage" as HealthState,
                  ...(h.powerState ? { powerState: "offline" as HomeInfraHostPowerState } : {}),
                }
              : {}),
          }))
        : undefined;
    const singleV2 = isV2Payload(only.payload);
    const singleDomains = mergeCollectorDomains([{ entry: only, isStale }], nowMs);
    const single: HomeInfraPayload = {
      ...only.payload,
      ...(singleV2 ? { schemaVersion: 2 as const } : {}),
      ...(singleDomains ? { domains: singleDomains } : {}),
      localNodes,
      collectorHost: only.collectorHost.trim().slice(0, 80),
      ...(stampedHosts && (singleV2 || Array.isArray(only.payload.nodes)) ? { nodes: stampedHosts } : {}),
      ...(stampedHosts ? { pveHosts: stampedHosts } : {}),
      ...(effectiveTopology ? { topologyConfig: effectiveTopology } : {}),
    };
    return {
      ...single,
      receivedAt: only.receivedAt,
      derivedState: isStale ? "outage" : deriveHomeInfraState(single),
    };
  }

  // Sort deterministically by collectorHost for stable UI ordering, while tracking the freshest entry for header timestamps
  const sorted = [...entries].sort((a, b) =>
    a.collectorHost.localeCompare(b.collectorHost, "en", { numeric: true }),
  );
  const latestEntry = [...entries].sort(
    (a, b) => Date.parse(b.receivedAt) - Date.parse(a.receivedAt),
  )[0]!;

  const gatewayByIp = new Map<string, { fresh: boolean; receivedMs: number; node: HomeInfraLocalNode }>();
  const sharedServicesByKey = new Map<string, { fresh: boolean; receivedMs: number; node: HomeInfraLocalNode }>();
  const customByKey = new Map<string, { fresh: boolean; receivedMs: number; node: HomeInfraLocalNode }>();
  const hostNodes: HomeInfraLocalNode[] = [];
  const concreteNodeIndexByKey = new Map<string, { fresh: boolean; receivedMs: number; index: number }>();
  const usedNodeIds = new Set<string>();
  const mergedPveHosts: HomeInfraPveHostVitals[] = [];
  const concretePveIndexByKey = new Map<string, { fresh: boolean; receivedMs: number; index: number }>();
  const mergedBackups: HomeInfraBackupSummary[] = [];
  const sharedVolumesByKey = new Map<
    string,
    { fresh: boolean; receivedMs: number; vol: HomeInfraStorageVolume }
  >();
  const localVolumes: HomeInfraStorageVolume[] = [];
  const localVolumeIndexByHostMount = new Map<string, { fresh: boolean; receivedMs: number; index: number }>();
  const usedVolumeIds = new Set<string>();
  const anyV2 = sorted.some((e) => isV2Payload(e.payload));
  const domainInputs: Array<{ entry: StoredCollectorEntry; isStale: boolean }> = [];
  const hardwareGroupsById = new Map<string, HomeInfraHardwareGroup>();
  let freshestScheduler: { receivedMs: number; scheduler: HomeInfraSchedulerSummary } | null = null;
  let freshestWan: { fresh: boolean; receivedMs: number; wan: HomeInfraWanSummary } | null = null;
  let freshestCollectorVitals: {
    fresh: boolean;
    receivedMs: number;
    collector: NonNullable<HomeInfraPayload["collector"]>;
  } | null = null;
  const userAggByAccount = new Map<
    string,
    {
      user: string;
      userId?: string;
      account?: string;
      displayName?: string;
      cpuCoresUsed: number;
      cpuPct: number;
      memUsedGib: number;
      aiCardCount: number;
      aiVramUsedGib: number;
      procCount: number;
      activeHosts: Set<string>;
      hostUsageByNode: Map<string, { receivedMs: number; usage: HomeInfraUserHostUsage }>;
      bestCmdScore: number;
      topCommand?: string;
      sharedStorageByKey: Map<string, { fresh: boolean; receivedMs: number; item: HomeInfraUserStorageItem }>;
      localStorageByHostLabel: Map<string, HomeInfraUserStorageItem>;
    }
  >();
  const realSitesById = new Map<string, { receivedMs: number; site: HomeInfraSiteSummary }>();
  let preferredSyntheticSiteName = "";
  let freshCollectors = 0;

  for (const entry of sorted) {
    const receivedMs = Date.parse(entry.receivedAt);
    const ageMs = Number.isFinite(receivedMs) ? Math.max(0, nowMs - receivedMs) : 0;
    const staleMin = Math.round((ageMs / 60_000) * 10) / 10;
    const isStale = ageMs >= thresholdMs;
    if (!isStale) freshCollectors += 1;
    domainInputs.push({ entry, isStale });
    if (!isStale && entry.payload.scheduler) {
      if (!freshestScheduler || receivedMs >= freshestScheduler.receivedMs) {
        freshestScheduler = { receivedMs, scheduler: entry.payload.scheduler };
      }
    }
    if (entry.payload.wan) {
      const isBetterWan =
        !freshestWan ||
        (!isStale && (!freshestWan.fresh || receivedMs >= freshestWan.receivedMs)) ||
        (isStale && !freshestWan.fresh && receivedMs >= freshestWan.receivedMs);
      if (isBetterWan) {
        freshestWan = { fresh: !isStale, receivedMs, wan: entry.payload.wan };
      }
    }
    if (entry.payload.collector) {
      const isBetterCol =
        !freshestCollectorVitals ||
        (!isStale && (!freshestCollectorVitals.fresh || receivedMs >= freshestCollectorVitals.receivedMs)) ||
        (isStale && !freshestCollectorVitals.fresh && receivedMs >= freshestCollectorVitals.receivedMs);
      if (isBetterCol) {
        freshestCollectorVitals = { fresh: !isStale, receivedMs, collector: entry.payload.collector };
      }
    }
    const hostSlug = slugifyCollectorId(entry.collectorHost);
    const hostNodeIdMap = new Map<string, string>();

    for (const rawNode of entry.payload.localNodes) {
      const nodeOk = isStale ? false : rawNode.ok;
      const nodeState: HealthState = isStale ? "outage" : rawNode.state;
      const nodePowerState: HomeInfraHostPowerState | undefined =
        isStale && rawNode.powerState ? "offline" : rawNode.powerState;
      const nodeSummary = isStale
        ? `心跳超时 (${Math.round(staleMin)}m 未上报) · ${rawNode.summary}`
        : rawNode.summary;

      if (rawNode.id === "lan-gateway" || rawNode.category === "gateway") {
        const gwKey = `${rawNode.category}:${rawNode.ip}`;
        const prev = gatewayByIp.get(gwKey);
        if (
          !prev ||
          (!isStale && (!prev.fresh || receivedMs >= prev.receivedMs)) ||
          (isStale && !prev.fresh && receivedMs >= prev.receivedMs)
        ) {
          gatewayByIp.set(gwKey, {
            fresh: !isStale,
            receivedMs,
            node: {
              ...rawNode,
              ok: nodeOk,
              state: nodeState,
              summary: nodeSummary,
            },
          });
        }
        continue;
      }

      if (rawNode.category === "service") {
        const svcKey = `service:${rawNode.id.trim().toLowerCase()}`;
        const prev = sharedServicesByKey.get(svcKey);
        if (
          !prev ||
          (!isStale && (!prev.fresh || receivedMs >= prev.receivedMs)) ||
          (isStale && prev.fresh === false && receivedMs >= prev.receivedMs)
        ) {
          sharedServicesByKey.set(svcKey, {
            fresh: !isStale,
            receivedMs,
            node: {
              ...rawNode,
              collectorHost: entry.collectorHost,
              ok: nodeOk,
              state: nodeState,
              summary: nodeSummary,
            },
          });
        }
        continue;
      }

      if (rawNode.id.startsWith("custom-")) {
        const cKey = `${rawNode.id}:${rawNode.ip}`;
        const prev = customByKey.get(cKey);
        if (
          !prev ||
          (!isStale && (!prev.fresh || receivedMs >= prev.receivedMs)) ||
          (isStale && !prev.fresh && receivedMs >= prev.receivedMs)
        ) {
          customByKey.set(cKey, {
            fresh: !isStale,
            receivedMs,
            node: {
              ...rawNode,
              collectorHost: entry.collectorHost,
              ok: nodeOk,
              state: nodeState,
              summary: nodeSummary,
            },
          });
        }
        continue;
      }

      const concreteKey = isConcreteHostIp(rawNode.ip)
        ? `${rawNode.id.trim().toLowerCase()}@${rawNode.ip.trim().toLowerCase()}`
        : "";
      if (concreteKey && concreteNodeIndexByKey.has(concreteKey)) {
        const prev = concreteNodeIndexByKey.get(concreteKey)!;
        const existingNode = hostNodes[prev.index]!;
        hostNodeIdMap.set(rawNode.id, existingNode.id);
        const shouldReplace =
          (!isStale && (!prev.fresh || receivedMs >= prev.receivedMs)) ||
          (isStale && !prev.fresh && receivedMs >= prev.receivedMs);
        if (shouldReplace) {
          hostNodes[prev.index] = {
            ...rawNode,
            id: existingNode.id,
            collectorHost: entry.collectorHost,
            ok: nodeOk,
            state: nodeState,
            ...(nodePowerState ? { powerState: nodePowerState } : {}),
            summary: nodeSummary,
          };
          concreteNodeIndexByKey.set(concreteKey, { fresh: !isStale, receivedMs, index: prev.index });
        }
        continue;
      }

      let uniqueId = rawNode.id;
      if (usedNodeIds.has(uniqueId)) {
        uniqueId = `${rawNode.id}-${hostSlug}`.slice(0, 48);
      }
      usedNodeIds.add(uniqueId);
      hostNodeIdMap.set(rawNode.id, uniqueId);

      const nextIndex = hostNodes.length;
      hostNodes.push({
        ...rawNode,
        id: uniqueId,
        collectorHost: entry.collectorHost,
        ok: nodeOk,
        state: nodeState,
        ...(nodePowerState ? { powerState: nodePowerState } : {}),
        summary: nodeSummary,
      });
      if (concreteKey) {
        concreteNodeIndexByKey.set(concreteKey, { fresh: !isStale, receivedMs, index: nextIndex });
      }
    }

    for (const rawHost of resolvePayloadHosts(entry.payload)) {
      const mappedNodeId = hostNodeIdMap.get(rawHost.nodeId) ?? rawHost.nodeId;
      const concreteHostKey = isConcreteHostIp(rawHost.ip)
        ? `${rawHost.id.trim().toLowerCase()}@${rawHost.ip.trim().toLowerCase()}`
        : "";
      if (concreteHostKey && concretePveIndexByKey.has(concreteHostKey)) {
        const prev = concretePveIndexByKey.get(concreteHostKey)!;
        const existingHost = mergedPveHosts[prev.index]!;
        const bothFresh = !isStale && prev.fresh;
        const shouldReplace =
          (!isStale && (!prev.fresh || receivedMs >= prev.receivedMs)) ||
          (isStale && !prev.fresh && receivedMs >= prev.receivedMs);
        if (shouldReplace) {
          const mergedGpus = mergeHostGpusOnSameNode(existingHost.gpus, rawHost.gpus, bothFresh);
          mergedPveHosts[prev.index] = {
            ...existingHost,
            ...rawHost,
            ...(mergedGpus ? { gpus: mergedGpus } : {}),
            id: existingHost.id,
            nodeId: mappedNodeId,
            collectorHost: entry.collectorHost,
            lastSeenAt: entry.receivedAt,
            staleMinutes: staleMin,
            isCollector: entry.collectorHost === latestEntry.collectorHost,
            ok: isStale ? false : rawHost.ok,
            state: isStale ? "outage" : rawHost.state,
            ...(isStale && rawHost.powerState ? { powerState: "offline" } : {}),
          };
          concretePveIndexByKey.set(concreteHostKey, { fresh: !isStale, receivedMs, index: prev.index });
        } else if (bothFresh && Array.isArray(rawHost.gpus)) {
          const mergedGpus = mergeHostGpusOnSameNode(rawHost.gpus, existingHost.gpus, true);
          if (mergedGpus) {
            mergedPveHosts[prev.index] = { ...existingHost, gpus: mergedGpus };
          }
        }
        continue;
      }

      let uniqueHostId = rawHost.id;
      if (mergedPveHosts.some((x) => x.id === uniqueHostId)) {
        uniqueHostId = `${rawHost.id}-${hostSlug}`.slice(0, 48);
      }
      const nextHostIdx = mergedPveHosts.length;
      mergedPveHosts.push({
        ...rawHost,
        id: uniqueHostId,
        nodeId: mappedNodeId,
        collectorHost: entry.collectorHost,
        lastSeenAt: entry.receivedAt,
        staleMinutes: staleMin,
        isCollector: entry.collectorHost === latestEntry.collectorHost,
        ok: isStale ? false : rawHost.ok,
        state: isStale ? "outage" : rawHost.state,
        ...(isStale && rawHost.powerState ? { powerState: "offline" } : {}),
      });
      if (concreteHostKey) {
        concretePveIndexByKey.set(concreteHostKey, { fresh: !isStale, receivedMs, index: nextHostIdx });
      }
    }

    for (const hg of entry.payload.hardwareGroups ?? []) {
      if (!hg?.id) continue;
      const mappedIds = (hg.nodeIds ?? []).map((nid) => hostNodeIdMap.get(nid) ?? nid);
      const prevHg = hardwareGroupsById.get(hg.id);
      if (!prevHg) {
        hardwareGroupsById.set(hg.id, { ...hg, nodeIds: [...new Set(mappedIds)] });
      } else {
        hardwareGroupsById.set(hg.id, {
          ...prevHg,
          ...hg,
          nodeIds: [...new Set([...prevHg.nodeIds, ...mappedIds])],
        });
      }
    }

    const entryVolumes =
      Array.isArray(entry.payload.storageVolumes) && entry.payload.storageVolumes.length > 0
        ? entry.payload.storageVolumes
        : resolvePayloadHosts(entry.payload).flatMap((h) => h.storageVolumes ?? []);
    for (const rawVol of entryVolumes) {
      if (!rawVol || typeof rawVol.totalGib !== "number" || rawVol.totalGib <= 0) continue;
      if (rawVol.sharedKey) {
        const prev = sharedVolumesByKey.get(rawVol.sharedKey);
        if (!prev || (!isStale && (!prev.fresh || receivedMs >= prev.receivedMs))) {
          sharedVolumesByKey.set(rawVol.sharedKey, {
            fresh: !isStale,
            receivedMs,
            vol: {
              ...rawVol,
              hostName: "共享网络卷",
            },
          });
        }
      } else {
        const effHostName = (rawVol.hostName || entry.collectorHost).trim();
        const mountKey = `${effHostName.toLowerCase()}::${String(rawVol.mount || rawVol.id || "").trim().toLowerCase()}`;
        const existingVol = localVolumeIndexByHostMount.get(mountKey);
        if (existingVol) {
          const shouldReplaceVol =
            (!isStale && (!existingVol.fresh || receivedMs >= existingVol.receivedMs)) ||
            (isStale && !existingVol.fresh && receivedMs >= existingVol.receivedMs);
          if (shouldReplaceVol) {
            const prevId = localVolumes[existingVol.index]!.id;
            localVolumes[existingVol.index] = {
              ...rawVol,
              id: prevId,
              hostName: effHostName,
            };
            localVolumeIndexByHostMount.set(mountKey, {
              fresh: !isStale,
              receivedMs,
              index: existingVol.index,
            });
          }
          continue;
        }
        let volId = rawVol.id || `vol-${hostSlug}`;
        if (usedVolumeIds.has(volId)) {
          volId = `${volId}-${hostSlug}`.slice(0, 56);
        }
        usedVolumeIds.add(volId);
        const nextVolIdx = localVolumes.length;
        localVolumes.push({
          ...rawVol,
          id: volId,
          hostName: effHostName,
        });
        localVolumeIndexByHostMount.set(mountKey, {
          fresh: !isStale,
          receivedMs,
          index: nextVolIdx,
        });
      }
    }

    for (const rawUser of entry.payload.userResources ?? []) {
      const dispLabel = String(rawUser?.user || rawUser?.displayName || rawUser?.userId || rawUser?.account || "")
        .trim()
        .slice(0, 64);
      const rawKey = String(rawUser?.userId || rawUser?.account || dispLabel).trim().toLowerCase().slice(0, 64);
      if (!rawKey || !dispLabel) continue;
      let agg = userAggByAccount.get(rawKey);
      if (!agg) {
        agg = {
          user: dispLabel,
          userId: rawUser.userId,
          account: rawUser.account,
          displayName: rawUser.displayName,
          cpuCoresUsed: 0,
          cpuPct: 0,
          memUsedGib: 0,
          aiCardCount: 0,
          aiVramUsedGib: 0,
          procCount: 0,
          activeHosts: new Set<string>(),
          hostUsageByNode: new Map(),
          bestCmdScore: -1,
          sharedStorageByKey: new Map(),
          localStorageByHostLabel: new Map(),
        };
        userAggByAccount.set(rawKey, agg);
      } else {
        if (dispLabel.length > agg.user.length) agg.user = dispLabel;
        if (!agg.userId && rawUser.userId) agg.userId = rawUser.userId;
        if (!agg.account && rawUser.account) agg.account = rawUser.account;
        if (!agg.displayName && rawUser.displayName) agg.displayName = rawUser.displayName;
      }

      if (!isStale) {
        const uCpuCores = Math.max(0, Number(rawUser.cpuCoresUsed) || 0);
        const uCpuPct = Math.max(0, Number(rawUser.cpuPct) || 0);
        const uMemGib = Math.max(0, Number(rawUser.memUsedGib) || 0);
        const uAiCards = Math.max(0, Math.round(Number(rawUser.aiCardCount) || 0));
        const uAiVram = Math.max(0, Number(rawUser.aiVramUsedGib) || 0);
        const uProcs = Math.max(0, Math.round(Number(rawUser.procCount) || 0));

        agg.cpuCoresUsed += uCpuCores;
        agg.cpuPct += uCpuPct;
        agg.memUsedGib += uMemGib;
        agg.aiCardCount += uAiCards;
        agg.aiVramUsedGib += uAiVram;
        agg.procCount += uProcs;

        const hasLiveCompute =
          uAiCards > 0 || uAiVram > 0 || uCpuCores >= 0.05 || uMemGib >= 0.2 || uProcs > 0;
        if (hasLiveCompute) {
          if (Array.isArray(rawUser.activeHosts) && rawUser.activeHosts.length > 0) {
            for (const ah of rawUser.activeHosts) {
              if (ah) agg.activeHosts.add(ah);
            }
          } else {
            agg.activeHosts.add(entry.collectorHost);
          }
        }
        if (rawUser.hostUsage && typeof rawUser.hostUsage === "object") {
          for (const [hKey, hu] of Object.entries(rawUser.hostUsage)) {
            if (!hKey || !hu || typeof hu !== "object") continue;
            const mappedHostKey = hostNodeIdMap.get(hKey) ?? hKey;
            const prevHu = agg.hostUsageByNode.get(mappedHostKey);
            if (!prevHu || receivedMs >= prevHu.receivedMs) {
              agg.hostUsageByNode.set(mappedHostKey, {
                receivedMs,
                usage: {
                  cpuCores: Math.round((Number(hu.cpuCores) || 0) * 100) / 100,
                  memGib: Math.round((Number(hu.memGib) || 0) * 100) / 100,
                  gpuCards: Math.max(0, Math.round(Number(hu.gpuCards) || 0)),
                  gpuVramMib: Math.round((Number(hu.gpuVramMib) || 0) * 10) / 10,
                  procCount: Math.max(0, Math.round(Number(hu.procCount) || 0)),
                  ...(hu.topCommand ? { topCommand: hu.topCommand } : {}),
                  ...(hu.source ? { source: hu.source } : {}),
                  ...(Array.isArray(hu.jobIds) && hu.jobIds.length > 0 ? { jobIds: hu.jobIds } : {}),
                },
              });
            }
          }
        } else if (anyV2 && hasLiveCompute) {
          const fallbackHostKey =
            Array.isArray(rawUser.activeHosts) && rawUser.activeHosts.length === 1 && rawUser.activeHosts[0]
              ? rawUser.activeHosts[0]
              : entry.collectorHost;
          if (!agg.hostUsageByNode.has(fallbackHostKey)) {
            agg.hostUsageByNode.set(fallbackHostKey, {
              receivedMs,
              usage: {
                cpuCores: Math.round(uCpuCores * 100) / 100,
                memGib: Math.round(uMemGib * 100) / 100,
                gpuCards: uAiCards,
                gpuVramMib: Math.round(uAiVram * 1024 * 10) / 10,
                procCount: uProcs,
                ...(rawUser.topCommand ? { topCommand: rawUser.topCommand } : {}),
              },
            });
          }
        }
        const cmdScore = uAiVram * 100 + uCpuCores;
        if (rawUser.topCommand && cmdScore > agg.bestCmdScore) {
          agg.bestCmdScore = cmdScore;
          agg.topCommand = rawUser.topCommand;
        }
      }

      const rawBreakdown = Array.isArray(rawUser.storageBreakdown) ? rawUser.storageBreakdown : [];
      if (rawBreakdown.length > 0) {
        for (const item of rawBreakdown) {
          const itemGib = Number(item?.usedGib) || 0;
          if (itemGib <= 0) continue;
          const cleanLabel = String(item.label || "存储").trim();
          if (item.sharedKey) {
            const prevS = agg.sharedStorageByKey.get(item.sharedKey);
            if (!prevS || (!isStale && (!prevS.fresh || receivedMs >= prevS.receivedMs))) {
              agg.sharedStorageByKey.set(item.sharedKey, {
                fresh: !isStale,
                receivedMs,
                item: {
                  label: cleanLabel,
                  usedGib: Math.round(itemGib * 100) / 100,
                  sharedKey: item.sharedKey,
                },
              });
            }
          } else {
            const hostPrefixedLabel = cleanLabel.startsWith(`${entry.collectorHost}:`)
              ? cleanLabel
              : `${entry.collectorHost}:${cleanLabel}`;
            agg.localStorageByHostLabel.set(hostPrefixedLabel, {
              label: hostPrefixedLabel,
              usedGib: Math.round(itemGib * 100) / 100,
            });
          }
        }
      } else if (typeof rawUser.storageUsedGib === "number" && rawUser.storageUsedGib > 0) {
        const hostPrefixedLabel = `${entry.collectorHost}:本地目录`;
        agg.localStorageByHostLabel.set(hostPrefixedLabel, {
          label: hostPrefixedLabel,
          usedGib: Math.round(rawUser.storageUsedGib * 100) / 100,
        });
      }
    }

    for (const b of entry.payload.backups ?? []) {
      const prefixedName = b.name.includes(entry.collectorHost)
        ? b.name
        : `[${entry.collectorHost}] ${b.name}`;
      mergedBackups.push({
        ...b,
        name: prefixedName,
        ...(isStale
          ? {
              ok: false,
              detail: `心跳超时 (${Math.round(staleMin)}m 未上报) · ${b.detail}`,
            }
          : {}),
      });
    }

    for (const s of entry.payload.sites ?? []) {
      const isSynthetic = s.id === "primary-home" && (!s.devices || s.devices.length === 0);
      if (isSynthetic) {
        if (!preferredSyntheticSiteName && s.name && !s.name.endsWith("私有空间") && !s.name.endsWith("监控空间")) {
          preferredSyntheticSiteName = s.name;
        } else if (!preferredSyntheticSiteName && s.name) {
          preferredSyntheticSiteName = s.name;
        }
      } else {
        const prev = realSitesById.get(s.id);
        if (!prev || receivedMs >= prev.receivedMs) {
          realSitesById.set(s.id, { receivedMs, site: s });
        }
      }
    }
  }

  const mergedStorageVolumes: HomeInfraStorageVolume[] = [
    ...[...sharedVolumesByKey.values()].map((v) => v.vol),
    ...localVolumes,
  ];

  const mergedUserResources: HomeInfraUserResourceUsage[] = [];
  for (const [uname, agg] of userAggByAccount.entries()) {
    const breakdown: HomeInfraUserStorageItem[] = [
      ...[...agg.sharedStorageByKey.values()].map((s) => s.item),
      ...agg.localStorageByHostLabel.values(),
    ].sort((a, b) => b.usedGib - a.usedGib);

    const storageUsedGib =
      breakdown.length > 0
        ? Math.round(breakdown.reduce((acc, x) => acc + x.usedGib, 0) * 100) / 100
        : null;
    const cpuCoresUsed = Math.round(agg.cpuCoresUsed * 100) / 100;
    const cpuPct = Math.round(agg.cpuPct * 10) / 10;
    const memUsedGib = Math.round(agg.memUsedGib * 100) / 100;
    const aiVramUsedGib = Math.round(agg.aiVramUsedGib * 100) / 100;

    if (
      agg.aiCardCount === 0 &&
      aiVramUsedGib === 0 &&
      cpuCoresUsed < 0.05 &&
      memUsedGib < 0.2 &&
      !storageUsedGib
    ) {
      continue;
    }

    const hostUsageRecord: Record<string, HomeInfraUserHostUsage> = {};
    for (const [hk, hv] of agg.hostUsageByNode.entries()) {
      hostUsageRecord[hk] = hv.usage;
    }
    mergedUserResources.push({
      ...(agg.userId ? { userId: agg.userId } : {}),
      ...(agg.account ? { account: agg.account } : {}),
      ...(agg.displayName ? { displayName: agg.displayName } : {}),
      user: agg.user,
      cpuCoresUsed,
      cpuPct,
      memUsedGib,
      aiCardCount: agg.aiCardCount,
      aiVramUsedGib,
      storageUsedGib,
      ...(breakdown.length > 0 ? { storageBreakdown: breakdown } : {}),
      procCount: agg.procCount,
      activeHosts: [...agg.activeHosts],
      ...(Object.keys(hostUsageRecord).length > 0 ? { hostUsage: hostUsageRecord } : {}),
      ...(agg.topCommand ? { topCommand: agg.topCommand } : {}),
    });
  }

  mergedUserResources.sort((a, b) => {
    if (b.aiVramUsedGib !== a.aiVramUsedGib) return b.aiVramUsedGib - a.aiVramUsedGib;
    if (b.aiCardCount !== a.aiCardCount) return b.aiCardCount - a.aiCardCount;
    if (b.cpuCoresUsed !== a.cpuCoresUsed) return b.cpuCoresUsed - a.cpuCoresUsed;
    const sDiff = (b.storageUsedGib ?? 0) - (a.storageUsedGib ?? 0);
    if (sDiff !== 0) return sDiff;
    return b.memUsedGib - a.memUsedGib;
  });

  const mergedLocalNodes: HomeInfraLocalNode[] = [
    ...[...gatewayByIp.values()].map((g) => g.node),
    ...[...sharedServicesByKey.values()].map((s) => s.node),
    ...hostNodes,
    ...[...customByKey.values()].map((c) => c.node),
  ];

  const nodesHealthy = mergedLocalNodes.filter((n) => n.ok || n.powerState === "sleeping").length;
  let mergedSites: HomeInfraSiteSummary[];
  if (realSitesById.size > 0) {
    mergedSites = [...realSitesById.values()].map((v) => v.site);
  } else {
    const clusterState: HealthState =
      freshCollectors === 0
        ? "outage"
        : nodesHealthy === mergedLocalNodes.length && freshCollectors === sorted.length
          ? "operational"
          : "degraded";
    mergedSites = [
      {
        id: "primary-home",
        name: preferredSyntheticSiteName || "共享算力集群",
        model: `${sorted.length} 台节点联合上报`,
        connected: freshCollectors > 0,
        state: clusterState,
        deviceTotal: mergedLocalNodes.length,
        deviceOnline: nodesHealthy,
        wanSummary: `在线采集节点 ${freshCollectors}/${sorted.length} 台`,
        coreDevices: [],
        devices: [],
      },
    ];
  }

  const criticalUnion = new Set<string>();
  for (const e of sorted) {
    for (const cid of e.payload.criticalNodeIds ?? []) criticalUnion.add(cid);
  }

  const mergedDomains = mergeCollectorDomains(domainInputs, nowMs);
  const mergedHardwareGroups = [...hardwareGroupsById.values()];
  const effectiveWan = freshestWan?.wan ?? latestEntry.payload.wan;
  const mergedPayload: HomeInfraPayload = {
    ...(anyV2 ? { schemaVersion: 2 as const } : {}),
    collectorHost: `${latestEntry.collectorHost} (+${sorted.length - 1})`.slice(0, 80),
    collectedAt: latestEntry.payload.collectedAt || latestEntry.receivedAt,
    ...(mergedDomains ? { domains: mergedDomains } : {}),
    ...(freshestScheduler ? { scheduler: freshestScheduler.scheduler } : {}),
    ...(mergedHardwareGroups.length > 0 ? { hardwareGroups: mergedHardwareGroups } : {}),
    wan: effectiveWan
      ? {
          ...effectiveWan,
          clients:
            realSitesById.size > 0 && typeof effectiveWan.clients === "number" && effectiveWan.clients > 0
              ? effectiveWan.clients
              : mergedLocalNodes.length,
        }
      : undefined,
    localNodes: mergedLocalNodes,
    sites: mergedSites,
    backups: mergedBackups,
    ...(anyV2 && mergedPveHosts.length > 0 ? { nodes: mergedPveHosts } : {}),
    ...(mergedPveHosts.length > 0 ? { pveHosts: mergedPveHosts } : {}),
    ...(mergedStorageVolumes.length > 0 ? { storageVolumes: mergedStorageVolumes } : {}),
    ...(mergedUserResources.length > 0 ? { userResources: mergedUserResources } : {}),
    ...(criticalUnion.size > 0 ? { criticalNodeIds: [...criticalUnion] } : {}),
    ...(effectiveTopology ? { topologyConfig: effectiveTopology } : {}),
    collector: latestEntry.payload.collector ?? freshestCollectorVitals?.collector,
  };

  const baseState = deriveHomeInfraState(mergedPayload);
  const derivedState: HealthState =
    freshCollectors === 0 ? "outage" : baseState;

  return {
    ...mergedPayload,
    receivedAt: latestEntry.receivedAt,
    derivedState,
  };
}

function updateHomeInfraHistory(
  history: HomeInfraHistoryDay[],
  dayUtc: string,
  bucket: "ok" | "degraded" | "offline",
): HomeInfraHistoryDay[] {
  const map = new Map<string, HomeInfraHistoryDay>(history.map((d) => [d.dayUtc, { ...d }]));
  const row = map.get(dayUtc) ?? {
    dayUtc,
    totalTicks: 0,
    okTicks: 0,
    degradedTicks: 0,
    offlineTicks: 0,
  };
  row.totalTicks += 1;
  if (bucket === "ok") row.okTicks += 1;
  else if (bucket === "degraded") row.degradedTicks += 1;
  else row.offlineTicks += 1;
  map.set(dayUtc, row);
  return [...map.values()].sort((a, b) => a.dayUtc.localeCompare(b.dayUtc)).slice(-30);
}

async function resolveFallbackSingleTenant(
  env: Env,
  nowIso: string,
): Promise<{ tenantSub: string; tenantEmail: string; space: TenantSpaceRecord }> {
  const spaces = await listAllTenantSpaces(env.DB);
  if (spaces[0]) {
    return {
      tenantSub: spaces[0].tenantSub,
      tenantEmail: spaces[0].tenantEmail,
      space: spaces[0],
    };
  }
  const ownerEmail = getHomeInfraOwnerEmail(env) || "owner@example.com";
  const tenantSub = env.HOME_INFRA_OWNER_SUB?.trim() || `email:${ownerEmail}`;
  await maybeMigrateLegacyKeysForTenant(env, tenantSub, ownerEmail, nowIso);
  const space = await ensureTenantSpace(env, { tenantSub, tenantEmail: ownerEmail }, nowIso);
  return { tenantSub, tenantEmail: ownerEmail, space };
}

export async function dispatchSpaceHomeInfraAlert(
  env: Env,
  tenantSub: string,
  fallbackEmail: string,
  opts: Parameters<typeof sendOwnerOnlyHomeInfraAlert>[2],
): Promise<{ status: "sent" | "partial" | "failed" | "skipped"; detail: string }> {
  const sharedSlug = slugFromSharedSpaceVaultSub(tenantSub);
  if (!sharedSlug) {
    return sendOwnerOnlyHomeInfraAlert(env, fallbackEmail, opts);
  }
  const adminEmails = await listSharedSpaceAdminEmails(env.DB, sharedSlug);
  if (adminEmails.length === 0) {
    return { status: "skipped", detail: "该共享空间暂无有效管理员收件邮箱" };
  }
  const perAdmin = await Promise.all(
    adminEmails.map((em) => sendOwnerOnlyHomeInfraAlert(env, em, opts)),
  );
  const sentCount = perAdmin.filter((r) => r.status === "sent").length;
  const status =
    sentCount === adminEmails.length
      ? "sent"
      : sentCount > 0
        ? "partial"
        : perAdmin.every((r) => r.status === "skipped")
          ? "skipped"
          : "failed";
  return {
    status,
    detail: perAdmin.map((r, i) => `${adminEmails[i]}: ${r.detail}`).join("; ").slice(0, 300),
  };
}

export async function recordSpaceTestAlertEvent(
  env: Env,
  tenantSub: string,
  summary: string,
  result: { status: "sent" | "partial" | "failed" | "skipped"; detail: string },
  nowMs: number,
): Promise<HomeInfraDeadmanState> {
  const nowIso = new Date(nowMs).toISOString();
  const prev =
    (await getTenantVaultEntry<HomeInfraDeadmanState>(env, tenantSub, VAULT_DEADMAN_KEY, nowIso)) ??
    defaultHomeInfraDeadman();
  const next: HomeInfraDeadmanState = {
    ...prev,
    recentEvents: appendDeadmanEvent(prev.recentEvents, {
      at: nowIso,
      kind: "test",
      status: result.status,
      summary,
      detail: result.detail,
    }),
  };
  await setTenantVaultEntry(env, tenantSub, VAULT_DEADMAN_KEY, next, HOME_INFRA_HISTORY_TTL_SEC, nowMs);
  return next;
}

function buildZeroAgentCloudProbeSnapshot(
  probe: StoredCloudProbeState,
  effectiveTopology?: PrivateTopologyOverride,
): HomeInfraStoredSnapshot {
  const probedNodes = probe.nodes;
  const okCount = probedNodes.filter((n) => n.ok).length;
  const rttSamples = probedNodes.filter((n) => typeof n.latencyMs === "number");
  const avgRtt = rttSamples.reduce((s, n) => s + (n.latencyMs ?? 0), 0) / Math.max(1, rttSamples.length);
  const gwNode: HomeInfraLocalNode = {
    id: "cloud-edge-gw",
    name: "云端定时探活网关",
    category: "gateway",
    ip: "Edge Cron (5m)",
    ok: okCount > 0,
    state: okCount === probedNodes.length ? "operational" : okCount > 0 ? "degraded" : "outage",
    latencyMs: avgRtt > 0 ? Math.round(avgRtt) : undefined,
    summary: `在线 ${okCount}/${probedNodes.length} 项私有服务`,
    metrics: { 巡检周期: "每 5 分钟自动探活", 在线率: `${okCount}/${probedNodes.length}` },
  };
  const payload: HomeInfraPayload = {
    collectorHost: ZERO_AGENT_CLOUD_COLLECTOR_HOST,
    collectedAt: probe.probedAt,
    wan: {
      status: okCount > 0 ? "online" : "offline",
      downloadMbps: null,
      uploadMbps: null,
      latencyMs: avgRtt > 0 ? Math.round(avgRtt * 10) / 10 : null,
      clients: probedNodes.length,
      source: "Cloud HTTPS Probe",
    },
    localNodes: [gwNode, ...probedNodes],
    sites: [
      {
        id: "primary-home",
        name: probe.siteName || "我的私有服务空间",
        model: "Zero-Agent Cloud Probe",
        connected: okCount > 0,
        state: okCount === probedNodes.length ? "operational" : okCount > 0 ? "degraded" : "outage",
        deviceTotal: probedNodes.length,
        deviceOnline: okCount,
        wanSummary: `零探针云端巡检 · ${okCount}/${probedNodes.length} 在线`,
        coreDevices: [],
        devices: [],
      },
    ],
    backups: [],
    ...(effectiveTopology ? { topologyConfig: effectiveTopology } : {}),
  };
  return {
    ...payload,
    receivedAt: probe.probedAt,
    derivedState: deriveHomeInfraState(payload),
  };
}

function overlayCloudProbeOntoSnapshot(
  baseSnap: HomeInfraStoredSnapshot | null,
  cloudProbe: StoredCloudProbeState | null,
  effectiveTopology?: PrivateTopologyOverride,
): HomeInfraStoredSnapshot | null {
  if (!cloudProbe || !Array.isArray(cloudProbe.nodes) || cloudProbe.nodes.length === 0) {
    if (baseSnap && baseSnap.collectorHost === ZERO_AGENT_CLOUD_COLLECTOR_HOST) {
      return null;
    }
    return baseSnap
      ? {
          ...baseSnap,
          localNodes: baseSnap.localNodes.filter((n) => !n.id.startsWith("cloud-")),
        }
      : null;
  }
  if (!baseSnap || baseSnap.collectorHost === ZERO_AGENT_CLOUD_COLLECTOR_HOST) {
    return buildZeroAgentCloudProbeSnapshot(cloudProbe, effectiveTopology ?? baseSnap?.topologyConfig);
  }
  const nonCloudLocals = baseSnap.localNodes.filter((n) => !n.id.startsWith("cloud-"));
  const mergedPayload: HomeInfraPayload = {
    ...baseSnap,
    localNodes: [...nonCloudLocals, ...cloudProbe.nodes],
    ...(baseSnap.topologyConfig || !effectiveTopology ? {} : { topologyConfig: effectiveTopology }),
  };
  return {
    ...mergedPayload,
    receivedAt: baseSnap.receivedAt,
    derivedState:
      baseSnap.derivedState === "outage"
        ? "outage"
        : deriveHomeInfraState(mergedPayload),
  };
}

export async function persistCloudTargetsProbeResult(
  env: Env,
  target: { tenantSub: string; tenantEmail: string; space: TenantSpaceRecord },
  probeState: StoredCloudProbeState,
  nowMs = Date.now(),
): Promise<void> {
  const nowIso = new Date(nowMs).toISOString();
  const [collectorsRaw, historyRaw, savedTopology] = await Promise.all([
    getTenantVaultEntry<StoredCollectorsMap>(env, target.tenantSub, VAULT_COLLECTORS_KEY, nowIso),
    getTenantVaultEntry<HomeInfraHistoryDay[]>(env, target.tenantSub, VAULT_HISTORY_KEY, nowIso),
    getTenantVaultEntry<PrivateTopologyOverride>(env, target.tenantSub, VAULT_TOPOLOGY_KEY, nowIso),
  ]);

  const realLanCollectors: StoredCollectorsMap = {};
  let hadPollutedEntries = false;
  if (collectorsRaw && typeof collectorsRaw === "object") {
    for (const [k, v] of Object.entries(collectorsRaw)) {
      if (isReservedOrSyntheticCollectorHost(k) || (v && isReservedOrSyntheticCollectorHost(v.collectorHost))) {
        hadPollutedEntries = true;
        continue;
      }
      if (v && typeof v.receivedAt === "string") {
        realLanCollectors[k] = v;
      }
    }
  }

  const writes: Array<Promise<unknown>> = [
    setTenantVaultEntry(env, target.tenantSub, VAULT_CLOUD_PROBE_KEY, probeState, HOME_INFRA_SNAPSHOT_TTL_SEC, nowMs),
    deleteTenantVaultEntry(env.DB, target.tenantSub, VAULT_SUMMARY_KEY),
  ];
  if (hadPollutedEntries) {
    if (Object.keys(realLanCollectors).length > 0) {
      writes.push(
        setTenantVaultEntry(env, target.tenantSub, VAULT_COLLECTORS_KEY, realLanCollectors, HOME_INFRA_SNAPSHOT_TTL_SEC, nowMs),
      );
    } else {
      writes.push(deleteTenantVaultEntry(env.DB, target.tenantSub, VAULT_COLLECTORS_KEY));
    }
  }

  // Only synthesize VAULT_SNAPSHOT_KEY when zero real LAN collectors exist (Zero-Agent Cloud Probe mode);
  // never overwrite LAN receivedAt or fork synthetic (+N) collector entries into VAULT_COLLECTORS_KEY.
  if (Object.keys(realLanCollectors).length === 0) {
    const zeroAgentSnap = buildZeroAgentCloudProbeSnapshot(probeState, savedTopology ?? undefined);
    const bucket: "ok" | "degraded" | "offline" =
      zeroAgentSnap.derivedState === "operational"
        ? "ok"
        : zeroAgentSnap.derivedState === "outage"
          ? "offline"
          : "degraded";
    const nextHistory = updateHomeInfraHistory(
      Array.isArray(historyRaw) ? historyRaw : [],
      nowIso.slice(0, 10),
      bucket,
    );
    writes.push(
      setTenantVaultEntry(env, target.tenantSub, VAULT_SNAPSHOT_KEY, zeroAgentSnap, HOME_INFRA_SNAPSHOT_TTL_SEC, nowMs),
      setTenantVaultEntry(env, target.tenantSub, VAULT_HISTORY_KEY, nextHistory, HOME_INFRA_HISTORY_TTL_SEC, nowMs),
    );
  }

  await Promise.all(writes);
  getHomeInfraNavCacheMap(env.DB).delete(target.tenantSub);
  invalidateTenantVaultCache(env.DB, target.tenantSub);
}

export async function clearCloudTargetsProbeResult(
  env: Env,
  tenantSub: string,
  nowMs = Date.now(),
): Promise<void> {
  const nowIso = new Date(nowMs).toISOString();
  const [rawSnap, collectorsRaw, savedTopology, spaceRow] = await Promise.all([
    getTenantVaultEntry<HomeInfraStoredSnapshot>(env, tenantSub, VAULT_SNAPSHOT_KEY, nowIso),
    getTenantVaultEntry<StoredCollectorsMap>(env, tenantSub, VAULT_COLLECTORS_KEY, nowIso),
    getTenantVaultEntry<PrivateTopologyOverride>(env, tenantSub, VAULT_TOPOLOGY_KEY, nowIso),
    ensureTenantSpace(env, { tenantSub, tenantEmail: "" }, nowIso),
  ]);
  const realLanCollectors: StoredCollectorsMap = {};
  if (collectorsRaw && typeof collectorsRaw === "object") {
    for (const [k, v] of Object.entries(collectorsRaw)) {
      if (!isReservedOrSyntheticCollectorHost(k) && v && !isReservedOrSyntheticCollectorHost(v.collectorHost)) {
        realLanCollectors[k] = v;
      }
    }
  }
  const ops: Array<Promise<unknown>> = [
    deleteTenantVaultEntry(env.DB, tenantSub, VAULT_CLOUD_PROBE_KEY),
    deleteTenantVaultEntry(env.DB, tenantSub, VAULT_SUMMARY_KEY),
  ];
  if (Object.keys(realLanCollectors).length > 0) {
    const staleThreshold = spaceRow.staleThresholdMinutes || INSTANCE_CONFIG.homeInfra.staleThresholdMinutes;
    const rebuilt = mergeCollectorSnapshots(realLanCollectors, staleThreshold, nowMs, savedTopology ?? undefined);
    ops.push(
      setTenantVaultEntry(env, tenantSub, VAULT_COLLECTORS_KEY, realLanCollectors, HOME_INFRA_SNAPSHOT_TTL_SEC, nowMs),
      rebuilt
        ? setTenantVaultEntry(env, tenantSub, VAULT_SNAPSHOT_KEY, rebuilt, HOME_INFRA_SNAPSHOT_TTL_SEC, nowMs)
        : deleteTenantVaultEntry(env.DB, tenantSub, VAULT_SNAPSHOT_KEY),
    );
  } else {
    ops.push(deleteTenantVaultEntry(env.DB, tenantSub, VAULT_COLLECTORS_KEY));
    if (rawSnap?.collectorHost === ZERO_AGENT_CLOUD_COLLECTOR_HOST) {
      ops.push(deleteTenantVaultEntry(env.DB, tenantSub, VAULT_SNAPSHOT_KEY));
    } else if (rawSnap && rawSnap.localNodes.some((n) => n.id.startsWith("cloud-"))) {
      const cleaned: HomeInfraStoredSnapshot = {
        ...rawSnap,
        localNodes: rawSnap.localNodes.filter((n) => !n.id.startsWith("cloud-")),
      };
      ops.push(setTenantVaultEntry(env, tenantSub, VAULT_SNAPSHOT_KEY, cleaned, HOME_INFRA_SNAPSHOT_TTL_SEC, nowMs));
    }
  }
  await Promise.all(ops);
  getHomeInfraNavCacheMap(env.DB).delete(tenantSub);
  invalidateTenantVaultCache(env.DB, tenantSub);
}

export async function buildHomeInfraViewForVaultTarget(
  env: Env,
  nowMs: number,
  targetInput: { tenantSub: string; tenantEmail: string; displayName?: string },
  opts: { includeTokens?: boolean } = {},
): Promise<HomeInfraView> {
  const nowIso = new Date(nowMs).toISOString();
  const space = await ensureTenantSpace(
    env,
    {
      tenantSub: targetInput.tenantSub,
      tenantEmail: targetInput.tenantEmail,
      displayName: targetInput.displayName,
    },
    nowIso,
  );
  const includeTokens = opts.includeTokens !== false;
  const [rawSnap, collectorsRaw, historyRaw, deadmanRaw, savedTopology, tenantSpace, cloudTargets, cloudProbe] =
    await Promise.all([
      getTenantVaultEntry<HomeInfraStoredSnapshot>(env, targetInput.tenantSub, VAULT_SNAPSHOT_KEY, nowIso),
      getTenantVaultEntry<StoredCollectorsMap>(env, targetInput.tenantSub, VAULT_COLLECTORS_KEY, nowIso),
      getTenantVaultEntry<HomeInfraHistoryDay[]>(env, targetInput.tenantSub, VAULT_HISTORY_KEY, nowIso),
      getTenantVaultEntry<HomeInfraDeadmanState>(env, targetInput.tenantSub, VAULT_DEADMAN_KEY, nowIso),
      getTenantVaultEntry<PrivateTopologyOverride>(env, targetInput.tenantSub, VAULT_TOPOLOGY_KEY, nowIso),
      includeTokens
        ? buildTenantSpaceView(env, { sub: targetInput.tenantSub, email: targetInput.tenantEmail }, nowIso)
        : Promise.resolve(undefined),
      getTenantVaultEntry<HomeInfraView["cloudTargets"]>(
        env,
        targetInput.tenantSub,
        VAULT_CLOUD_TARGETS_KEY,
        nowIso,
      ),
      getTenantVaultEntry<StoredCloudProbeState>(env, targetInput.tenantSub, VAULT_CLOUD_PROBE_KEY, nowIso),
    ]);

  const staleThreshold = space.staleThresholdMinutes || INSTANCE_CONFIG.homeInfra.staleThresholdMinutes;
  const effectiveTopology = savedTopology ?? rawSnap?.topologyConfig;
  const liveMerged =
    collectorsRaw && Object.keys(collectorsRaw).length >= 1
      ? mergeCollectorSnapshots(
          collectorsRaw,
          staleThreshold,
          nowMs,
          effectiveTopology,
        )
      : null;

  const baseSnapshot: HomeInfraStoredSnapshot | null = liveMerged
    ? liveMerged
    : rawSnap
      ? {
          ...rawSnap,
          ...(rawSnap.topologyConfig || !savedTopology ? {} : { topologyConfig: savedTopology }),
        }
      : null;

  const activeCloudProbe =
    cloudTargets && Array.isArray(cloudTargets.targets) && cloudTargets.targets.length > 0
      ? cloudProbe
      : null;
  const snapshot = overlayCloudProbeOntoSnapshot(baseSnapshot, activeCloudProbe, effectiveTopology);

  const deadman = deadmanRaw ?? defaultHomeInfraDeadman();
  const history = Array.isArray(historyRaw) ? historyRaw : [];
  let staleMinutes: number | null = null;
  if (snapshot?.receivedAt) {
    const diffMs = nowMs - Date.parse(snapshot.receivedAt);
    if (Number.isFinite(diffMs)) {
      staleMinutes = Math.max(0, Math.round((diffMs / 60_000) * 10) / 10);
    }
  }
  const isStale = staleMinutes !== null && staleMinutes >= staleThreshold;
  const overallState: HealthState = !snapshot
    ? "unknown"
    : isStale || (deadman.status === "stale" && snapshot.collectorHost !== ZERO_AGENT_CLOUD_COLLECTOR_HOST)
      ? "outage"
      : snapshot.derivedState;

  return {
    tenantSub: targetInput.tenantSub,
    ownerEmail: targetInput.tenantEmail,
    staleThresholdMinutes: staleThreshold,
    staleMinutes,
    isStale,
    overallState,
    snapshot,
    history,
    deadman,
    ...(tenantSpace ? { tenantSpace } : {}),
    cloudTargets: includeTokens ? (cloudTargets ?? null) : null,
  };
}

export async function buildHomeInfraView(
  env: Env,
  nowMs: number,
  session?: Pick<UserSession, "sub" | "email"> | null,
): Promise<HomeInfraView> {
  const nowIso = new Date(nowMs).toISOString();
  const target = session
    ? await resolveTenantTargetForSession(env, session, nowIso)
    : await resolveFallbackSingleTenant(env, nowIso);
  return buildHomeInfraViewForVaultTarget(env, nowMs, target);
}

export async function readHomeInfraNavSummary(
  env: Env,
  nowMs: number,
  session?: Pick<UserSession, "sub" | "email"> | null,
): Promise<HomeInfraNavSummary> {
  const nowIso = new Date(nowMs).toISOString();
  const target = session
    ? await resolveTenantTargetForSession(env, session, nowIso)
    : await resolveFallbackSingleTenant(env, nowIso);
  const staleThreshold = target.space.staleThresholdMinutes || INSTANCE_CONFIG.homeInfra.staleThresholdMinutes;

  const storedSummary = await getTenantVaultEntry<HomeInfraNavSummary>(
    env,
    target.tenantSub,
    VAULT_SUMMARY_KEY,
    nowIso,
  );
  if (storedSummary) {
    return applyDynamicStalenessToHomeNavSummary(storedSummary, staleThreshold, nowMs);
  }

  const cacheMap = getHomeInfraNavCacheMap(env.DB);
  const cached = cacheMap.get(target.tenantSub);
  if (cached && cached.cachedUntilMs > nowMs) {
    return applyDynamicStalenessToHomeNavSummary(cached.value, staleThreshold, nowMs);
  }

  const fullView = await buildHomeInfraViewForVaultTarget(env, nowMs, target, { includeTokens: false });
  const summary = summarizeHomeInfraView(fullView);
  cacheMap.set(target.tenantSub, {
    value: summary,
    cachedUntilMs: nowMs + HOME_INFRA_NAV_CACHE_TTL_MS,
    staleThresholdMinutes: staleThreshold,
  });
  return summary;
}

export async function persistTenantHomeInfraSnapshot(
  env: Env,
  target: { tenantSub: string; tenantEmail: string; space: TenantSpaceRecord },
  body: HomeInfraPayload,
  nowMs = Date.now(),
  opts: { skipAlertDispatch?: boolean; replaceCollectors?: boolean } = {},
): Promise<{
  stored: HomeInfraStoredSnapshot;
  storageMode: "d1" | "memory_fallback";
  collectorCount: number;
}> {
  const nowIso = new Date(nowMs).toISOString();
  const [collectorsRaw, historyRaw, deadmanRaw, savedTopology] = await Promise.all([
    opts.replaceCollectors
      ? Promise.resolve(null)
      : getTenantVaultEntry<StoredCollectorsMap>(env, target.tenantSub, VAULT_COLLECTORS_KEY, nowIso),
    getTenantVaultEntry<HomeInfraHistoryDay[]>(env, target.tenantSub, VAULT_HISTORY_KEY, nowIso),
    getTenantVaultEntry<HomeInfraDeadmanState>(env, target.tenantSub, VAULT_DEADMAN_KEY, nowIso),
    getTenantVaultEntry<PrivateTopologyOverride>(env, target.tenantSub, VAULT_TOPOLOGY_KEY, nowIso),
  ]);

  const effectiveTopology =
    body.topologyConfig && typeof body.topologyConfig === "object"
      ? body.topologyConfig
      : savedTopology ?? undefined;

  const cleanHost = stripSyntheticCollectorSuffix(body.collectorHost).slice(0, 80) || "collector";
  const hostKey = normalizeCollectorKey(cleanHost);
  const incomingHostSigs = extractPveHostIdentitySet(body);
  const nextCollectors: StoredCollectorsMap = {};

  if (collectorsRaw && typeof collectorsRaw === "object" && !opts.replaceCollectors) {
    for (const [k, v] of Object.entries(collectorsRaw)) {
      if (!v || typeof v.receivedAt !== "string") continue;
      if (isReservedOrSyntheticCollectorHost(k) || isReservedOrSyntheticCollectorHost(v.collectorHost)) {
        continue;
      }
      const age = nowMs - Date.parse(v.receivedAt);
      if (!Number.isFinite(age) || age > COLLECTOR_RETENTION_MS) continue;
      if (k !== hostKey && incomingHostSigs.size > 0) {
        const prevHostSigs = extractPveHostIdentitySet(v.payload);
        if (
          prevHostSigs.size > 0 &&
          [...prevHostSigs].every((sig) => incomingHostSigs.has(sig))
        ) {
          // Superseded HA peer or renamed centralized collector reporting the exact same cluster hosts
          continue;
        }
      }
      nextCollectors[k] = v;
    }
  }
  nextCollectors[hostKey] = {
    collectorHost: cleanHost,
    receivedAt: nowIso,
    payload: {
      ...body,
      collectorHost: cleanHost,
      collectedAt: body.collectedAt || nowIso,
      backups: Array.isArray(body.backups) ? body.backups : [],
    },
  };

  // Cap total federated collectors to prevent unbounded growth
  const allKeys = Object.keys(nextCollectors);
  if (allKeys.length > MAX_FEDERATED_COLLECTORS) {
    const oldest = allKeys
      .sort(
        (a, b) =>
          Date.parse(nextCollectors[a]!.receivedAt) - Date.parse(nextCollectors[b]!.receivedAt),
      )
      .slice(0, allKeys.length - MAX_FEDERATED_COLLECTORS);
    for (const k of oldest) {
      if (k !== hostKey) delete nextCollectors[k];
    }
  }

  const staleThreshold =
    target.space.staleThresholdMinutes || INSTANCE_CONFIG.homeInfra.staleThresholdMinutes;
  const normalized = mergeCollectorSnapshots(
    nextCollectors,
    staleThreshold,
    nowMs,
    effectiveTopology,
  )!;

  const bucket: "ok" | "degraded" | "offline" =
    normalized.derivedState === "operational"
      ? "ok"
      : normalized.derivedState === "outage"
        ? "offline"
        : "degraded";
  const nextHistory = updateHomeInfraHistory(
    Array.isArray(historyRaw) ? historyRaw : [],
    nowIso.slice(0, 10),
    bucket,
  );

  let nextDeadman: HomeInfraDeadmanState = deadmanRaw ?? defaultHomeInfraDeadman();
  if (nextDeadman.status === "stale") {
    let alertRes: { status: "sent" | "partial" | "failed" | "skipped"; detail: string } = {
      status: "skipped",
      detail: "恢复通知未投递",
    };
    if (!opts.skipAlertDispatch && target.space.alertsEnabled) {
      try {
        alertRes = await dispatchSpaceHomeInfraAlert(env, target.tenantSub, target.tenantEmail, {
          kind: "recovered",
          subject: "[恢复] 私有网络与算力基础设施心跳已恢复 - OPL Status",
          title: "私有网络与算力基础设施心跳恢复",
          summary: `采集节点 ${cleanHost} 已恢复正常心跳推送，当前空间状态：${normalized.derivedState}。`,
          details: [
            `原失联起点：${nextDeadman.staleSince ?? "未知"}`,
            `恢复时间：${nowIso}`,
            `站点与节点数：${normalized.sites.length} 站点 / ${normalized.localNodes.length} 节点`,
          ],
          occurredAt: nowIso,
        });
      } catch {
        alertRes = { status: "failed", detail: "恢复通知发送异常" };
      }
    }
    nextDeadman = {
      status: "ok",
      staleSince: null,
      lastAlertAt: nextDeadman.lastAlertAt,
      lastRecoveryAt: nowIso,
      recentEvents: appendDeadmanEvent(nextDeadman.recentEvents, {
        at: nowIso,
        kind: "recovered",
        status: alertRes.status,
        summary: `${cleanHost} 心跳恢复`,
        detail: alertRes.detail,
      }),
    };
  } else {
    nextDeadman = {
      ...nextDeadman,
      status: "ok",
      staleSince: null,
    };
  }

  const navSummary = summarizeHomeInfraSnapshot(normalized);
  const writes: Array<Promise<"d1" | "memory_fallback">> = [
    setTenantVaultEntry(env, target.tenantSub, VAULT_SNAPSHOT_KEY, normalized, HOME_INFRA_SNAPSHOT_TTL_SEC, nowMs),
    setTenantVaultEntry(env, target.tenantSub, VAULT_COLLECTORS_KEY, nextCollectors, HOME_INFRA_SNAPSHOT_TTL_SEC, nowMs),
    setTenantVaultEntry(env, target.tenantSub, VAULT_HISTORY_KEY, nextHistory, HOME_INFRA_HISTORY_TTL_SEC, nowMs),
    setTenantVaultEntry(env, target.tenantSub, VAULT_DEADMAN_KEY, nextDeadman, HOME_INFRA_HISTORY_TTL_SEC, nowMs),
    setTenantVaultEntry(env, target.tenantSub, VAULT_SUMMARY_KEY, navSummary, HOME_INFRA_SNAPSHOT_TTL_SEC, nowMs),
  ];
  if (body.topologyConfig && typeof body.topologyConfig === "object") {
    writes.push(
      setTenantVaultEntry(
        env,
        target.tenantSub,
        VAULT_TOPOLOGY_KEY,
        body.topologyConfig,
        HOME_INFRA_TOPOLOGY_TTL_SEC,
        nowMs,
      ),
    );
  }
  const modes = await Promise.all(writes);
  getHomeInfraNavCacheMap(env.DB).set(target.tenantSub, {
    value: navSummary,
    cachedUntilMs: nowMs + HOME_INFRA_NAV_CACHE_TTL_MS,
    staleThresholdMinutes: staleThreshold,
  });
  const storageMode = modes.includes("memory_fallback") ? "memory_fallback" : "d1";
  return {
    stored: normalized,
    storageMode,
    collectorCount: Object.keys(nextCollectors).length,
  };
}

export async function removeCollectorFromTenantSpace(
  env: Env,
  target: { tenantSub: string; tenantEmail: string; space: TenantSpaceRecord },
  collectorHostRaw: string,
  nowMs = Date.now(),
): Promise<{ removed: boolean; remainingCollectors: number }> {
  const nowIso = new Date(nowMs).toISOString();
  const hostKey = normalizeCollectorKey(collectorHostRaw);
  if (!hostKey) return { removed: false, remainingCollectors: 0 };

  const [collectorsRaw, savedTopology] = await Promise.all([
    getTenantVaultEntry<StoredCollectorsMap>(env, target.tenantSub, VAULT_COLLECTORS_KEY, nowIso),
    getTenantVaultEntry<PrivateTopologyOverride>(env, target.tenantSub, VAULT_TOPOLOGY_KEY, nowIso),
  ]);

  if (!collectorsRaw || !(hostKey in collectorsRaw)) {
    return {
      removed: false,
      remainingCollectors: collectorsRaw ? Object.keys(collectorsRaw).length : 0,
    };
  }

  const nextCollectors: StoredCollectorsMap = { ...collectorsRaw };
  delete nextCollectors[hostKey];
  const remaining = Object.keys(nextCollectors).length;

  if (remaining === 0) {
    await Promise.all([
      deleteTenantVaultEntry(env.DB, target.tenantSub, VAULT_COLLECTORS_KEY),
      deleteTenantVaultEntry(env.DB, target.tenantSub, VAULT_SNAPSHOT_KEY),
      deleteTenantVaultEntry(env.DB, target.tenantSub, VAULT_SUMMARY_KEY),
    ]);
  } else {
    const staleThreshold =
      target.space.staleThresholdMinutes || INSTANCE_CONFIG.homeInfra.staleThresholdMinutes;
    const rebuilt = mergeCollectorSnapshots(
      nextCollectors,
      staleThreshold,
      nowMs,
      savedTopology ?? undefined,
    );
    await Promise.all([
      setTenantVaultEntry(
        env,
        target.tenantSub,
        VAULT_COLLECTORS_KEY,
        nextCollectors,
        HOME_INFRA_SNAPSHOT_TTL_SEC,
        nowMs,
      ),
      rebuilt
        ? setTenantVaultEntry(
            env,
            target.tenantSub,
            VAULT_SNAPSHOT_KEY,
            rebuilt,
            HOME_INFRA_SNAPSHOT_TTL_SEC,
            nowMs,
          )
        : deleteTenantVaultEntry(env.DB, target.tenantSub, VAULT_SNAPSHOT_KEY),
      rebuilt
        ? setTenantVaultEntry(
            env,
            target.tenantSub,
            VAULT_SUMMARY_KEY,
            summarizeHomeInfraSnapshot(rebuilt),
            HOME_INFRA_SNAPSHOT_TTL_SEC,
            nowMs,
          )
        : deleteTenantVaultEntry(env.DB, target.tenantSub, VAULT_SUMMARY_KEY),
    ]);
  }
  getHomeInfraNavCacheMap(env.DB).delete(target.tenantSub);
  invalidateTenantVaultCache(env.DB, target.tenantSub);
  return { removed: true, remainingCollectors: remaining };
}

export async function clearTenantHomeInfraSnapshot(
  env: Env,
  tenantSub: string,
): Promise<void> {
  await Promise.all([
    deleteTenantVaultEntry(env.DB, tenantSub, VAULT_COLLECTORS_KEY),
    deleteTenantVaultEntry(env.DB, tenantSub, VAULT_SNAPSHOT_KEY),
    deleteTenantVaultEntry(env.DB, tenantSub, VAULT_SUMMARY_KEY),
  ]);
  getHomeInfraNavCacheMap(env.DB).delete(tenantSub);
  invalidateTenantVaultCache(env.DB, tenantSub);
}

export async function handleIngestHomeInfra(request: Request, env: Env): Promise<Response> {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const auth = await authenticateTenantIngestRequest(request, env, "home_infra", nowIso);
  if (!auth.ok) {
    return jsonResponse({ error: auth.error }, auth.status);
  }

  let rawBody: Partial<HomeInfraPayload>;
  try {
    rawBody = (await request.json()) as Partial<HomeInfraPayload>;
  } catch {
    return jsonResponse({ error: "invalid_json" }, 400);
  }
  const incomingIsV2 = isV2Payload(rawBody as HomeInfraPayload);
  if (
    !rawBody ||
    typeof rawBody.collectorHost !== "string" ||
    !rawBody.collectorHost.trim() ||
    typeof rawBody.collectedAt !== "string" ||
    (incomingIsV2
      ? !Array.isArray(rawBody.nodes) && !Array.isArray(rawBody.localNodes)
      : !Array.isArray(rawBody.localNodes) || !Array.isArray(rawBody.sites))
  ) {
    return jsonResponse({ error: "missing_required_fields" }, 400);
  }
  const body = normalizeInboundHomeInfraPayload(rawBody);

  const res = await persistTenantHomeInfraSnapshot(env, auth, body, nowMs);
  return jsonResponse({
    ok: true,
    tenantSub: auth.tenantSub,
    collectorHost: res.stored.collectorHost,
    collectorCount: res.collectorCount,
    derivedState: res.stored.derivedState,
    receivedAt: nowIso,
    storageMode: res.storageMode,
  });
}

async function evaluateSingleTenantHomeInfraDeadman(
  env: Env,
  space: TenantSpaceRecord,
  nowMs: number,
  nowIso: string,
): Promise<void> {
  const [snapshotRaw, collectorsRaw, savedTopology] = await Promise.all([
    getTenantVaultEntry<HomeInfraStoredSnapshot>(env, space.tenantSub, VAULT_SNAPSHOT_KEY, nowIso),
    getTenantVaultEntry<StoredCollectorsMap>(env, space.tenantSub, VAULT_COLLECTORS_KEY, nowIso),
    getTenantVaultEntry<PrivateTopologyOverride>(env, space.tenantSub, VAULT_TOPOLOGY_KEY, nowIso),
  ]);
  if (!snapshotRaw?.receivedAt) return;
  if (snapshotRaw.collectorHost === ZERO_AGENT_CLOUD_COLLECTOR_HOST && (!collectorsRaw || Object.keys(collectorsRaw).length === 0)) {
    return;
  }

  const staleThreshold = space.staleThresholdMinutes || INSTANCE_CONFIG.homeInfra.staleThresholdMinutes;
  let effectiveSnap = snapshotRaw;
  if (collectorsRaw && Object.keys(collectorsRaw).length >= 1) {
    const refreshed = mergeCollectorSnapshots(
      collectorsRaw,
      staleThreshold,
      nowMs,
      savedTopology ?? snapshotRaw.topologyConfig,
    );
    if (refreshed) {
      effectiveSnap = refreshed;
      if (refreshed.derivedState !== snapshotRaw.derivedState || refreshed.collectorHost !== snapshotRaw.collectorHost) {
        await setTenantVaultEntry(
          env,
          space.tenantSub,
          VAULT_SNAPSHOT_KEY,
          refreshed,
          HOME_INFRA_SNAPSHOT_TTL_SEC,
          nowMs,
        );
      }
    }
  }

  const staleMs = nowMs - Date.parse(effectiveSnap.receivedAt);
  if (!Number.isFinite(staleMs) || staleMs < staleThreshold * 60_000) return;

  const [historyRaw, deadmanRaw] = await Promise.all([
    getTenantVaultEntry<HomeInfraHistoryDay[]>(env, space.tenantSub, VAULT_HISTORY_KEY, nowIso),
    getTenantVaultEntry<HomeInfraDeadmanState>(env, space.tenantSub, VAULT_DEADMAN_KEY, nowIso),
  ]);

  const nextHistory = updateHomeInfraHistory(
    Array.isArray(historyRaw) ? historyRaw : [],
    nowIso.slice(0, 10),
    "offline",
  );
  await setTenantVaultEntry(env, space.tenantSub, VAULT_HISTORY_KEY, nextHistory, HOME_INFRA_HISTORY_TTL_SEC, nowMs);

  const deadman = deadmanRaw ?? defaultHomeInfraDeadman();
  if (deadman.status === "stale") return;

  const staleMin = Math.round(staleMs / 60_000);
  let alertRes: { status: "sent" | "partial" | "failed" | "skipped"; detail: string } = {
    status: "skipped",
    detail: space.alertsEnabled ? "死信邮件通道未启用" : "租户已关闭私有死信告警",
  };
  if (space.alertsEnabled) {
    try {
      alertRes = await dispatchSpaceHomeInfraAlert(env, space.tenantSub, space.tenantEmail, {
        kind: "stale_alert",
        subject: "[告警] 私有网络与算力基础设施采集失联 - OPL Status",
        title: "私有网络与算力基础设施失联告警",
        summary: `采集节点 ${snapshotRaw.collectorHost} 已超过 ${staleMin} 分钟未上报心跳（可能断网、停电或采集器离线）。`,
        details: [
          `最后上报：${snapshotRaw.receivedAt}`,
          `超时阈值：${staleThreshold} 分钟`,
          `采集宿主机：${snapshotRaw.collectorHost}`,
        ],
        occurredAt: nowIso,
      });
    } catch {
      alertRes = { status: "failed", detail: "死信通知发送异常" };
    }
  }

  const deliveryFailed = space.alertsEnabled && alertRes.status === "failed";
  const nextDeadman: HomeInfraDeadmanState = {
    status: deliveryFailed ? deadman.status : "stale",
    staleSince: deliveryFailed ? deadman.staleSince : snapshotRaw.receivedAt,
    lastAlertAt: deliveryFailed ? deadman.lastAlertAt : nowIso,
    lastRecoveryAt: deadman.lastRecoveryAt,
    recentEvents: appendDeadmanEvent(deadman.recentEvents, {
      at: nowIso,
      kind: "stale_alert",
      status: alertRes.status,
      summary: `${snapshotRaw.collectorHost} 超过 ${staleMin} 分钟未上报心跳`,
      detail: alertRes.detail,
    }),
  };
  await setTenantVaultEntry(env, space.tenantSub, VAULT_DEADMAN_KEY, nextDeadman, HOME_INFRA_HISTORY_TTL_SEC, nowMs);
}

export async function evaluateHomeInfraDeadman(env: Env, nowIso: string): Promise<void> {
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(nowMs)) return;

  await ensureSharedSpacesSchema(env.DB);
  let spaces = await listAllTenantSpaces(env.DB);
  if (spaces.length === 0) {
    const legacyEmail = getHomeInfraOwnerEmail(env);
    if (legacyEmail) {
      const legacySub = env.HOME_INFRA_OWNER_SUB?.trim() || `email:${legacyEmail}`;
      const migrated = await maybeMigrateLegacyKeysForTenant(env, legacySub, legacyEmail, nowIso);
      if (migrated) {
        spaces = await listAllTenantSpaces(env.DB);
      }
    }
  }
  for (const space of spaces) {
    await evaluateSingleTenantHomeInfraDeadman(env, space, nowMs, nowIso);
  }
}

export async function handleTestHomeInfraAlert(request: Request, env: Env): Promise<Response> {
  const auth = await requireTenantSession(request, env, { sameOrigin: true });
  if (!auth.ok) return auth.response;
  const { session } = auth;

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const target = await resolveTenantTargetForSession(env, session, nowIso);
  const recipientEmail =
    session.notificationEmailVerified && session.notificationEmail
      ? session.notificationEmail
      : target.tenantEmail;

  const result = await sendOwnerOnlyHomeInfraAlert(env, recipientEmail, {
    kind: "test",
    subject: "[测试] 私有基础设施告警通道验证 - OPL Status",
    title: "私有基础设施告警验证",
    summary: `由租户 ${session.email} 手动触发的私有空间告警连通性验证（仅发送至 ${recipientEmail}，不进全局审计流）。`,
    details: [
      `租户隔离：owner_sub=${target.tenantSub}（AES-256-GCM 密文金库）`,
      `收件人隔离：仅 ${recipientEmail}`,
      `死信阈值：${target.space.staleThresholdMinutes} 分钟未收到推送自动告警`,
    ],
    occurredAt: nowIso,
  });

  const prevDeadman =
    (await getTenantVaultEntry<HomeInfraDeadmanState>(env, target.tenantSub, VAULT_DEADMAN_KEY, nowIso)) ??
    defaultHomeInfraDeadman();
  const nextDeadman: HomeInfraDeadmanState = {
    ...prevDeadman,
    recentEvents: appendDeadmanEvent(prevDeadman.recentEvents, {
      at: nowIso,
      kind: "test",
      status: result.status,
      summary: `私人告警测试（仅 ${recipientEmail}）`,
      detail: result.detail,
    }),
  };
  await setTenantVaultEntry(env, target.tenantSub, VAULT_DEADMAN_KEY, nextDeadman, HOME_INFRA_HISTORY_TTL_SEC, nowMs);
  return jsonResponse({ ok: true, result, deadman: nextDeadman });
}
