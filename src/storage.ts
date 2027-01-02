import { HOST_MAP, PUBLIC_SERVICES, SERVICE_MAP, SERVICES } from "./catalog.ts";
import type {
  DegradedModeInfo,
  GcpBillingSnapshot,
  HealthState,
  HostTelemetryPayload,
  IncidentItem,
  IncidentTransition,
  RegionId,
  RollupDay,
  ServiceCheckRecord,
  ServiceGroupId,
  ServiceTier,
  ServiceVisibility,
  TencentBillingSnapshot,
} from "./types.ts";

export interface ServiceViewItem {
  id: string;
  name: string;
  nameEn?: string;
  region: RegionId;
  tier: ServiceTier;
  group: ServiceGroupId;
  optional: boolean;
  visibility: ServiceVisibility;
  kind: string;
  endpoint?: string;
  probeTag?: string;
  probeTagEn?: string;
  description: string;
  descriptionEn?: string;
  state: HealthState;
  ok: boolean;
  statusCode: number;
  latencyMs: number;
  checkedAt: string | null;
  detail: Record<string, unknown>;
  uptimePct: number | null;
  bars: RollupDay[];
}

export interface AdminStatusCachedData {
  services: ServiceViewItem[];
  incidents: IncidentItem[];
  hosts: Record<string, HostTelemetryPayload>;
  txBillingRaw: TencentBillingSnapshot | null;
  gcpBillingRaw: GcpBillingSnapshot | null;
  degradedMode?: DegradedModeInfo;
}

interface StatusMemoryCache {
  publicJson: Map<number, { json: string; expiresAtMs: number }>;
  adminData: Map<number, { data: AdminStatusCachedData; expiresAtMs: number }>;
}

const statusCacheByDb = new WeakMap<D1Database, StatusMemoryCache>();

function getOrCreateCacheBucket(db: D1Database): StatusMemoryCache {
  let bucket = statusCacheByDb.get(db);
  if (!bucket) {
    bucket = { publicJson: new Map(), adminData: new Map() };
    statusCacheByDb.set(db, bucket);
  }
  return bucket;
}

export function getPublicStatusMemoryCache(db: D1Database, days: number, nowMs = Date.now()): string | null {
  const entry = statusCacheByDb.get(db)?.publicJson.get(days);
  if (!entry || entry.expiresAtMs <= nowMs) return null;
  return entry.json;
}

export function setPublicStatusMemoryCache(
  db: D1Database,
  days: number,
  json: string,
  ttlMs: number,
  nowMs = Date.now(),
): void {
  getOrCreateCacheBucket(db).publicJson.set(days, { json, expiresAtMs: nowMs + ttlMs });
}

export function getAdminStatusMemoryCache(
  db: D1Database,
  days: number,
  nowMs = Date.now(),
): AdminStatusCachedData | null {
  const entry = statusCacheByDb.get(db)?.adminData.get(days);
  if (!entry || entry.expiresAtMs <= nowMs) return null;
  return entry.data;
}

export function setAdminStatusMemoryCache(
  db: D1Database,
  days: number,
  data: AdminStatusCachedData,
  ttlMs: number,
  nowMs = Date.now(),
): void {
  getOrCreateCacheBucket(db).adminData.set(days, { data, expiresAtMs: nowMs + ttlMs });
}

export function isD1QuotaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /exceeded D1'?s free tier|daily row read limit|daily row write limit|D1_ERROR.*7500/i.test(msg);
}

export function invalidateStatusCache(db: D1Database): void {
  statusCacheByDb.delete(db);
}

export const MAX_TELEMETRY_FUTURE_SKEW_MS = 300_000;

export function normalizeTelemetryCollectedAt(
  rawCollectedAt: unknown,
  nowMs: number,
): { iso: string; tsMs: number; clamped: boolean; invalid: boolean } {
  const safeNowMs = Number.isFinite(nowMs) ? nowMs : Date.now();
  const nowIso = new Date(safeNowMs).toISOString();
  if (rawCollectedAt === undefined || rawCollectedAt === null) {
    return { iso: nowIso, tsMs: safeNowMs, clamped: false, invalid: false };
  }
  if (typeof rawCollectedAt !== "string") {
    return { iso: nowIso, tsMs: safeNowMs, clamped: true, invalid: true };
  }
  const trimmed = rawCollectedAt.trim();
  if (!trimmed) {
    return { iso: nowIso, tsMs: safeNowMs, clamped: false, invalid: false };
  }
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) {
    return { iso: nowIso, tsMs: safeNowMs, clamped: true, invalid: true };
  }
  if (parsed > safeNowMs + MAX_TELEMETRY_FUTURE_SKEW_MS) {
    return { iso: nowIso, tsMs: safeNowMs, clamped: true, invalid: false };
  }
  return { iso: new Date(parsed).toISOString(), tsMs: parsed, clamped: false, invalid: false };
}

export function dayUtcOf(isoTs: string): string {
  return isoTs.slice(0, 10);
}

export function deriveDayState(
  total: number,
  ok: number,
  degraded: number,
  fail: number,
): HealthState {
  if (total <= 0) return "unknown";
  if (fail > 0 && fail / total >= 0.05) return "outage";
  if (fail > 0 || degraded > 0) return "degraded";
  if (ok > 0) return "operational";
  return "unknown";
}

export async function recordChecksAndIncidents(
  db: D1Database,
  records: ServiceCheckRecord[],
  nowIso: string,
): Promise<IncidentTransition[]> {
  const transitions: IncidentTransition[] = [];
  if (records.length === 0) return transitions;

  // Fetch materialized latest states + currently open incidents in 2 tiny indexed reads (no batch SELECT)
  const [latestRes, openIncRes] = await Promise.all([
    db.prepare(`SELECT service_id, ok FROM service_latest`).all<{ service_id: string; ok: number }>(),
    db
      .prepare(`SELECT id, service_id, severity, fail_streak FROM incidents WHERE status = 'open' ORDER BY id DESC`)
      .all<{ id: number; service_id: string; severity: string; fail_streak: number }>(),
  ]);

  const prevOkByService = new Map<string, number>();
  for (const row of latestRes.results ?? []) {
    prevOkByService.set(row.service_id, row.ok);
  }

  const openIncidentsByService = new Map<string, Array<{ id: number; severity: "major" | "minor"; fail_streak: number }>>();
  for (const row of openIncRes.results ?? []) {
    const severity: "major" | "minor" = row.severity === "major" ? "major" : "minor";
    const bucket = openIncidentsByService.get(row.service_id);
    if (bucket) {
      bucket.push({ id: row.id, severity, fail_streak: row.fail_streak });
    } else {
      openIncidentsByService.set(row.service_id, [{ id: row.id, severity, fail_streak: row.fail_streak }]);
    }
  }

  const todayUtc = new Date().toISOString().slice(0, 10);
  let hasHistoricalDay = false;
  const statements: D1PreparedStatement[] = [];
  const incidentStatements: D1PreparedStatement[] = [];
  const updatedStreaksByService = new Map<string, number>();

  for (const rec of records) {
    const day = dayUtcOf(rec.checkedAt);
    if (day < todayUtc) {
      hasHistoricalDay = true;
    }
    const curOk = rec.ok ? 1 : 0;
    const prevOk = prevOkByService.get(rec.serviceId) ?? null;
    const okInc = rec.state === "operational" ? 1 : 0;
    const degInc = rec.state === "degraded" ? 1 : 0;
    const failInc = rec.state === "outage" ? 1 : 0;
    const detailStr = JSON.stringify(rec.detail ?? {});

    if (!rec.ok || rec.state !== "operational") {
      statements.push(
        db
          .prepare(
            `INSERT INTO service_checks (service_id, checked_at, ok, state, status_code, latency_ms, detail_json)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
          )
          .bind(rec.serviceId, rec.checkedAt, curOk, rec.state, rec.statusCode, rec.latencyMs, detailStr),
      );
    }

    statements.push(
      db
        .prepare(
          `INSERT INTO service_latest (service_id, checked_at, ok, state, status_code, latency_ms, detail_json, prev_ok)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
           ON CONFLICT(service_id) DO UPDATE SET
             checked_at = excluded.checked_at,
             ok = excluded.ok,
             state = excluded.state,
             status_code = excluded.status_code,
             latency_ms = excluded.latency_ms,
             detail_json = excluded.detail_json,
             prev_ok = service_latest.ok`,
        )
        .bind(rec.serviceId, rec.checkedAt, curOk, rec.state, rec.statusCode, rec.latencyMs, detailStr, prevOk),
    );

    statements.push(
      db
        .prepare(
          `INSERT INTO daily_rollups (day_utc, service_id, total_checks, ok_checks, degraded_checks, fail_checks, latency_sum_ms, latency_max_ms, updated_at)
           VALUES (?1, ?2, 1, ?3, ?4, ?5, ?6, ?6, ?7)
           ON CONFLICT(day_utc, service_id) DO UPDATE SET
             total_checks = daily_rollups.total_checks + 1,
             ok_checks = daily_rollups.ok_checks + excluded.ok_checks,
             degraded_checks = daily_rollups.degraded_checks + excluded.degraded_checks,
             fail_checks = daily_rollups.fail_checks + excluded.fail_checks,
             latency_sum_ms = daily_rollups.latency_sum_ms + excluded.latency_sum_ms,
             latency_max_ms = MAX(daily_rollups.latency_max_ms, excluded.latency_max_ms),
             updated_at = excluded.updated_at`,
        )
        .bind(day, rec.serviceId, okInc, degInc, failInc, rec.latencyMs, nowIso),
    );

    prevOkByService.set(rec.serviceId, curOk);

    // Hysteresis incident manager: open on N consecutive non-ok probes (default 2, configurable per service via minFailStreak), resolve on 2 consecutive ok probes
    const svc = SERVICE_MAP.get(rec.serviceId);
    if (!svc) continue;
    const requiredStreak = Math.max(2, Math.min(12, Math.round(svc.minFailStreak ?? 2)));
    const failStreakKey = `probe:fail_streak:${rec.serviceId}`;
    const openBucket = openIncidentsByService.get(rec.serviceId);
    const activeIncident = openBucket && openBucket.length > 0 ? openBucket[0] : undefined;

    if (!rec.ok) {
      if (activeIncident) {
        activeIncident.fail_streak += 1;
        updatedStreaksByService.set(rec.serviceId, activeIncident.fail_streak);
        // INV-S03-21: Escalate an active minor incident to major as soon as a probe reports outage.
        if (activeIncident.severity === "minor" && rec.state === "outage") {
          const detailCode = rec.statusCode > 0 ? `HTTP ${rec.statusCode}` : "连接异常或超时";
          activeIncident.severity = "major";
          incidentStatements.push(
            db
              .prepare(
                `UPDATE incidents SET severity = 'major', summary = ?1
                 WHERE service_id = ?2 AND status = 'open'`,
              )
              .bind(
                `故障由降级升级为中断（${detailCode}），系统正在持续观测。`,
                rec.serviceId,
              ),
          );
          transitions.push({
            eventType: "incident_open",
            serviceId: rec.serviceId,
            serviceName: svc.name,
            tier: svc.tier,
            region: svc.region,
            visibility: svc.visibility,
            severity: "major",
            statusCode: rec.statusCode,
            latencyMs: rec.latencyMs,
            summary: `故障由降级升级为中断（${detailCode}），已升级为 major 故障事件。`,
            occurredAt: rec.checkedAt,
          });
        }
        // Coalesce any legacy duplicate open rows for the same service so at most 1 open incident remains
        if (openBucket && openBucket.length > 1 && activeIncident.id > 0) {
          incidentStatements.push(
            db
              .prepare(
                `UPDATE incidents SET status = 'resolved', resolved_at = ?1
                 WHERE service_id = ?2 AND status = 'open' AND id != ?3`,
              )
              .bind(rec.checkedAt, rec.serviceId, activeIncident.id),
          );
          openIncidentsByService.set(rec.serviceId, [activeIncident]);
        }
      } else if (requiredStreak > 2) {
        const cachedStreak = await getKvCache<{ streak: number }>(db, failStreakKey, nowIso);
        const nextStreak = (cachedStreak?.streak ?? 0) + 1;
        if (nextStreak >= requiredStreak) {
          await deleteKvCache(db, failStreakKey);
          const severity: "major" | "minor" = rec.state === "outage" ? "major" : "minor";
          openIncidentsByService.set(rec.serviceId, [{ id: -1, severity, fail_streak: nextStreak }]);
          const detailCode = rec.statusCode > 0 ? `HTTP ${rec.statusCode}` : "连接异常或超时";
          incidentStatements.push(
            db
              .prepare(
                `INSERT INTO incidents (service_id, visibility, severity, status, started_at, title, summary, fail_streak)
                 SELECT ?1, ?2, ?3, 'open', ?4, ?5, ?6, ?7
                 WHERE NOT EXISTS (SELECT 1 FROM incidents WHERE service_id = ?1 AND status = 'open')`,
              )
              .bind(
                rec.serviceId,
                svc.visibility,
                severity,
                rec.checkedAt,
                `${svc.name} 可用性异常`,
                `连续 ${nextStreak} 次探活未通过（${detailCode}），系统正在持续观测。`,
                nextStreak,
              ),
          );
          transitions.push({
            eventType: "incident_open",
            serviceId: rec.serviceId,
            serviceName: svc.name,
            tier: svc.tier,
            region: svc.region,
            visibility: svc.visibility,
            severity,
            statusCode: rec.statusCode,
            latencyMs: rec.latencyMs,
            summary: `连续 ${nextStreak} 次探活未通过（${detailCode}），已触发故障事件。`,
            occurredAt: rec.checkedAt,
          });
        } else {
          const parsedMs = Date.parse(rec.checkedAt);
          await setKvCache(
            db,
            failStreakKey,
            { streak: nextStreak },
            3600,
            Number.isFinite(parsedMs) ? parsedMs : Date.now(),
          );
        }
      } else if (prevOk === 0) {
        const severity: "major" | "minor" = rec.state === "outage" ? "major" : "minor";
        openIncidentsByService.set(rec.serviceId, [{ id: -1, severity, fail_streak: 2 }]);
        const detailCode = rec.statusCode > 0 ? `HTTP ${rec.statusCode}` : "连接异常或超时";
        incidentStatements.push(
          db
            .prepare(
              `INSERT INTO incidents (service_id, visibility, severity, status, started_at, title, summary, fail_streak)
               SELECT ?1, ?2, ?3, 'open', ?4, ?5, ?6, 2
               WHERE NOT EXISTS (SELECT 1 FROM incidents WHERE service_id = ?1 AND status = 'open')`,
            )
            .bind(
              rec.serviceId,
              svc.visibility,
              severity,
              rec.checkedAt,
              `${svc.name} 可用性异常`,
              `连续 2 次探活未通过（${detailCode}），系统正在持续观测。`,
            ),
        );
        transitions.push({
          eventType: "incident_open",
          serviceId: rec.serviceId,
          serviceName: svc.name,
          tier: svc.tier,
          region: svc.region,
          visibility: svc.visibility,
          severity,
          statusCode: rec.statusCode,
          latencyMs: rec.latencyMs,
          summary: `连续 2 次探活未通过（${detailCode}），已触发故障事件。`,
          occurredAt: rec.checkedAt,
        });
      }
    } else {
      if (requiredStreak > 2 && prevOk === 0) {
        await deleteKvCache(db, failStreakKey);
      }
      if (activeIncident && prevOk === 1) {
        const openedSeverity = activeIncident.severity;
        updatedStreaksByService.delete(rec.serviceId);
        openIncidentsByService.delete(rec.serviceId);
        incidentStatements.push(
          db
            .prepare(`UPDATE incidents SET status = 'resolved', resolved_at = ?1 WHERE service_id = ?2 AND status = 'open'`)
            .bind(rec.checkedAt, rec.serviceId),
        );
        transitions.push({
          eventType: "incident_resolved",
          serviceId: rec.serviceId,
          serviceName: svc.name,
          tier: svc.tier,
          region: svc.region,
          visibility: svc.visibility,
          severity: openedSeverity,
          openedSeverity,
          statusCode: rec.statusCode,
          latencyMs: rec.latencyMs,
          summary: "连续 2 次探测通过，服务已恢复正常。",
          occurredAt: rec.checkedAt,
        });
      }
    }
  }

  for (const [serviceId, streak] of updatedStreaksByService) {
    if (openIncidentsByService.has(serviceId)) {
      incidentStatements.push(
        db
          .prepare(`UPDATE incidents SET fail_streak = ?1 WHERE service_id = ?2 AND status = 'open'`)
          .bind(streak, serviceId),
      );
    }
  }

  if (hasHistoricalDay) {
    statements.push(
      db.prepare(`DELETE FROM kv_cache WHERE cache_key >= 'rollups:hist:v1:' AND cache_key < 'rollups:hist:v1;'`),
    );
  }

  // Execute check persistence and incident state transitions in a single atomic D1 batch
  const allStatements = [...statements, ...incidentStatements];
  if (allStatements.length > 0) {
    await db.batch(allStatements);
  }
  invalidateStatusCache(db);
  return transitions;
}

export async function pruneOldChecks(db: D1Database, nowMs = Date.now()): Promise<void> {
  const checksCutoff = new Date(nowMs - 48 * 3600 * 1000).toISOString();
  const rollupCutoff = new Date(nowMs - 95 * 24 * 3600 * 1000).toISOString().slice(0, 10);
  const nowIso = new Date(nowMs).toISOString();
  const statements: D1PreparedStatement[] = [
    db.prepare(`DELETE FROM service_checks WHERE checked_at < ?1`).bind(checksCutoff),
    db.prepare(`DELETE FROM daily_rollups WHERE day_utc < ?1`).bind(rollupCutoff),
    db.prepare(`DELETE FROM sessions WHERE expires_at < ?1`).bind(nowIso),
    db.prepare(`DELETE FROM kv_cache WHERE expires_at < ?1`).bind(nowIso),
    db.prepare(`DELETE FROM tenant_vault_entries WHERE expires_at < ?1`).bind(nowIso),
  ];

  if (new Date(nowMs).getUTCHours() === 0) {
    const alertCutoff = new Date(nowMs - 90 * 24 * 3600 * 1000).toISOString();
    const resolvedIncidentCutoff = new Date(nowMs - 180 * 24 * 3600 * 1000).toISOString();
    statements.push(
      db.prepare(`DELETE FROM alert_deliveries WHERE created_at < ?1`).bind(alertCutoff),
      db.prepare(`DELETE FROM incidents WHERE status = 'resolved' AND started_at < ?1`).bind(resolvedIncidentCutoff),
    );
  }

  await db.batch(statements);
  invalidateStatusCache(db);
}

export async function getKvCache<T>(db: D1Database, key: string, nowIso = new Date().toISOString()): Promise<T | null> {
  const row = await db
    .prepare(`SELECT value_json, expires_at FROM kv_cache WHERE cache_key = ?1`)
    .bind(key)
    .first<{ value_json: string; expires_at: string }>();
  if (!row || row.expires_at <= nowIso) return null;
  try {
    return JSON.parse(row.value_json) as T;
  } catch {
    return null;
  }
}

export async function setKvCache(
  db: D1Database,
  key: string,
  value: unknown,
  ttlSeconds: number,
  nowMs = Date.now(),
): Promise<void> {
  const expiresAt = new Date(nowMs + ttlSeconds * 1000).toISOString();
  await db
    .prepare(
      `INSERT INTO kv_cache (cache_key, value_json, expires_at) VALUES (?1, ?2, ?3)
       ON CONFLICT(cache_key) DO UPDATE SET value_json = excluded.value_json, expires_at = excluded.expires_at`,
    )
    .bind(key, JSON.stringify(value), expiresAt)
    .run();
}

export async function deleteKvCache(db: D1Database, key: string): Promise<void> {
  await db.prepare(`DELETE FROM kv_cache WHERE cache_key = ?1`).bind(key).run();
}

export async function upsertHostSnapshot(
  db: D1Database,
  snapshot: HostTelemetryPayload,
  nowIso: string,
): Promise<void> {
  const upsertStmt = db
    .prepare(
      `INSERT INTO host_snapshots (host_id, region, updated_at, payload_json)
       VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT(host_id) DO UPDATE SET
         region = excluded.region,
         updated_at = excluded.updated_at,
         payload_json = excluded.payload_json`,
    )
    .bind(snapshot.hostId, snapshot.region, nowIso, JSON.stringify(snapshot));

  const aliases = (HOST_MAP.get(snapshot.hostId)?.legacyAliases ?? []).filter(
    (alias) => alias && alias !== snapshot.hostId,
  );
  if (aliases.length > 0) {
    await db.batch([
      upsertStmt,
      ...aliases.map((alias) =>
        db.prepare(`DELETE FROM host_snapshots WHERE host_id = ?1`).bind(alias),
      ),
    ]);
  } else {
    await upsertStmt.run();
  }
  invalidateStatusCache(db);
}

export async function getHostSnapshot(db: D1Database, hostId: string): Promise<HostTelemetryPayload | null> {
  const row = await db
    .prepare(`SELECT payload_json FROM host_snapshots WHERE host_id = ?1`)
    .bind(hostId)
    .first<{ payload_json: string }>();
  if (!row) return null;
  try {
    return JSON.parse(row.payload_json) as HostTelemetryPayload;
  } catch {
    return null;
  }
}

export async function getAllHostSnapshots(db: D1Database): Promise<Record<string, HostTelemetryPayload>> {
  const rows = await db
    .prepare(`SELECT host_id, payload_json FROM host_snapshots`)
    .all<{ host_id: string; payload_json: string }>();
  const out: Record<string, HostTelemetryPayload> = {};
  for (const row of rows.results ?? []) {
    try {
      out[row.host_id] = JSON.parse(row.payload_json) as HostTelemetryPayload;
    } catch {
      // ignore corrupted row
    }
  }
  return out;
}

export async function upsertBillingSnapshot(
  db: D1Database,
  provider: string,
  sourceMode: string,
  payload: unknown,
  nowIso: string,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO billing_snapshots (provider, updated_at, source_mode, payload_json)
       VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT(provider) DO UPDATE SET
         updated_at = excluded.updated_at,
         source_mode = excluded.source_mode,
         payload_json = excluded.payload_json`,
    )
    .bind(provider, nowIso, sourceMode, JSON.stringify(payload))
    .run();
  invalidateStatusCache(db);
}

export async function getBillingSnapshot<T>(db: D1Database, provider: string): Promise<T | null> {
  const row = await db
    .prepare(`SELECT payload_json FROM billing_snapshots WHERE provider = ?1`)
    .bind(provider)
    .first<{ payload_json: string }>();
  if (!row) return null;
  try {
    return JSON.parse(row.payload_json) as T;
  } catch {
    return null;
  }
}

export function buildDateSeries(days: number, nowMs = Date.now()): string[] {
  const out: string[] = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    out.push(new Date(nowMs - i * 86_400_000).toISOString().slice(0, 10));
  }
  return out;
}

type HistRollupTuple = [
  day_utc: string,
  service_id: string,
  total_checks: number,
  ok_checks: number,
  degraded_checks: number,
  fail_checks: number,
  latency_sum_ms: number,
  latency_max_ms: number,
];

interface RollupRow {
  day_utc: string;
  service_id: string;
  total_checks: number;
  ok_checks: number;
  degraded_checks: number;
  fail_checks: number;
  latency_sum_ms: number;
  latency_max_ms: number;
}

export async function queryServiceViews(
  db: D1Database,
  includePrivate: boolean,
  days: number,
  nowMs = Date.now(),
): Promise<{
  services: ServiceViewItem[];
  incidents: IncidentItem[];
}> {
  const targetServices = includePrivate ? SERVICES : PUBLIC_SERVICES;
  const serviceIdSet = new Set(targetServices.map((s) => s.id));
  const dates = buildDateSeries(days, nowMs);
  const nowIso = new Date(nowMs).toISOString();
  const todayUtc = nowIso.slice(0, 10);
  const minDate = dates[0] ?? todayUtc;
  const histMinDate = buildDateSeries(90, nowMs)[0] ?? todayUtc;
  const histCacheKey = `rollups:hist:v1:${todayUtc}`;
  const incidentCutoff = new Date(nowMs - 14 * 86_400_000).toISOString();
  const visibilityFilter = includePrivate ? "" : "AND visibility = 'public'";

  const [latestRows, todayRollupRows, cachedHistTuples, incRows] = await Promise.all([
    db
      .prepare(
        `SELECT service_id, checked_at, ok, state, status_code, latency_ms, detail_json
         FROM service_latest`,
      )
      .all<{
        service_id: string;
        checked_at: string;
        ok: number;
        state: HealthState;
        status_code: number;
        latency_ms: number;
        detail_json: string | null;
      }>(),
    db
      .prepare(
        `SELECT day_utc, service_id, total_checks, ok_checks, degraded_checks, fail_checks, latency_sum_ms, latency_max_ms
         FROM daily_rollups WHERE day_utc = ?1`,
      )
      .bind(todayUtc)
      .all<RollupRow>(),
    histMinDate < todayUtc ? getKvCache<HistRollupTuple[]>(db, histCacheKey, nowIso) : Promise.resolve([]),
    db
      .prepare(
        `SELECT id, service_id, visibility, severity, status, started_at, resolved_at, title, summary, fail_streak
         FROM (
           SELECT id, service_id, visibility, severity, status, started_at, resolved_at, title, summary, fail_streak
           FROM incidents
           WHERE status = 'open' ${visibilityFilter}
           UNION
           SELECT id, service_id, visibility, severity, status, started_at, resolved_at, title, summary, fail_streak
           FROM incidents
           WHERE started_at >= ?1 ${visibilityFilter}
         )
         ORDER BY id DESC LIMIT 30`,
      )
      .bind(incidentCutoff)
      .all<{
        id: number;
        service_id: string;
        visibility: ServiceVisibility;
        severity: "major" | "minor";
        status: "open" | "resolved";
        started_at: string;
        resolved_at: string | null;
        title: string;
        summary: string;
        fail_streak: number;
      }>(),
  ]);

  let histTuples = cachedHistTuples;
  if (!histTuples && histMinDate < todayUtc) {
    const histRes = await db
      .prepare(
        `SELECT day_utc, service_id, total_checks, ok_checks, degraded_checks, fail_checks, latency_sum_ms, latency_max_ms
         FROM daily_rollups WHERE day_utc >= ?1 AND day_utc < ?2`,
      )
      .bind(histMinDate, todayUtc)
      .all<RollupRow>();
    histTuples = (histRes.results ?? []).map((r) => [
      r.day_utc,
      r.service_id,
      r.total_checks,
      r.ok_checks,
      r.degraded_checks,
      r.fail_checks,
      r.latency_sum_ms,
      r.latency_max_ms,
    ]);
    await setKvCache(db, histCacheKey, histTuples, 25 * 3600, nowMs);
  }

  const latestByService = new Map<string, (typeof latestRows.results)[number]>();
  for (const row of latestRows.results ?? []) {
    if (serviceIdSet.has(row.service_id)) {
      latestByService.set(row.service_id, row);
    }
  }

  const rollupIndex = new Map<string, RollupRow>();
  for (const t of histTuples ?? []) {
    if (t[0] >= minDate && serviceIdSet.has(t[1])) {
      rollupIndex.set(`${t[1]}:${t[0]}`, {
        day_utc: t[0],
        service_id: t[1],
        total_checks: t[2],
        ok_checks: t[3],
        degraded_checks: t[4],
        fail_checks: t[5],
        latency_sum_ms: t[6],
        latency_max_ms: t[7],
      });
    }
  }
  for (const r of todayRollupRows.results ?? []) {
    if (serviceIdSet.has(r.service_id)) {
      rollupIndex.set(`${r.service_id}:${r.day_utc}`, r);
    }
  }

  const servicesOut = targetServices.map((svc) => {
    const latest = latestByService.get(svc.id);
    let detail: Record<string, unknown> = {};
    if (latest?.detail_json) {
      try {
        const parsed = JSON.parse(latest.detail_json) as Record<string, unknown>;
        detail = includePrivate ? parsed : sanitizePublicDetail(svc.id, parsed);
      } catch {
        detail = {};
      }
    }

    let totalSum = 0;
    let okSum = 0;
    const bars: RollupDay[] = [];
    for (const d of dates) {
      const r = rollupIndex.get(`${svc.id}:${d}`);
      if (!r || r.total_checks === 0) continue;
      totalSum += r.total_checks;
      okSum += r.ok_checks + r.degraded_checks;
      const uptimePct = Math.round(((r.ok_checks + r.degraded_checks) / r.total_checks) * 10000) / 100;
      bars.push({
        dayUtc: d,
        totalChecks: r.total_checks,
        okChecks: r.ok_checks,
        degradedChecks: r.degraded_checks,
        failChecks: r.fail_checks,
        avgLatencyMs: Math.round(r.latency_sum_ms / r.total_checks),
        maxLatencyMs: r.latency_max_ms,
        state: deriveDayState(r.total_checks, r.ok_checks, r.degraded_checks, r.fail_checks),
        uptimePct,
      });
    }

    const overallUptime = totalSum > 0 ? Math.round((okSum / totalSum) * 10000) / 100 : null;
    return {
      id: svc.id,
      name: includePrivate ? svc.name : (svc.publicName ?? svc.name),
      nameEn: includePrivate ? svc.nameEn : (svc.publicNameEn ?? (!svc.publicName ? svc.nameEn : undefined)),
      region: svc.region,
      tier: svc.tier,
      group: svc.group,
      optional: Boolean(svc.optional),
      visibility: svc.visibility,
      kind: svc.kind,
      endpoint: svc.endpoint,
      ...(svc.probeTag ? { probeTag: svc.probeTag } : {}),
      ...(svc.probeTagEn ? { probeTagEn: svc.probeTagEn } : {}),
      description: includePrivate ? svc.description : (svc.publicDescription ?? svc.description),
      descriptionEn: includePrivate
        ? svc.descriptionEn
        : (svc.publicDescriptionEn ?? (!svc.publicDescription ? svc.descriptionEn : undefined)),
      state: latest ? latest.state : "unknown",
      ok: latest ? latest.ok === 1 : false,
      statusCode: latest ? latest.status_code : 0,
      latencyMs: latest ? latest.latency_ms : 0,
      checkedAt: latest ? latest.checked_at : null,
      detail,
      uptimePct: overallUptime,
      bars,
    };
  });

  const incidents: IncidentItem[] = (incRows.results ?? []).map((row) => {
    const svc = SERVICE_MAP.get(row.service_id);
    const displayName = includePrivate ? (svc?.name ?? row.service_id) : (svc?.publicName ?? svc?.name ?? row.service_id);
    const displayNameEn = includePrivate
      ? svc?.nameEn
      : (svc?.publicNameEn ?? (!svc?.publicName ? svc?.nameEn : undefined));
    return {
      id: row.id,
      serviceId: row.service_id,
      serviceName: displayName,
      serviceNameEn: displayNameEn,
      visibility: row.visibility,
      severity: row.severity,
      status: row.status,
      startedAt: row.started_at,
      resolvedAt: row.resolved_at,
      title: includePrivate ? row.title : `${displayName} 可用性异常`,
      summary: includePrivate ? row.summary : sanitizePublicIncidentSummary(row.summary),
      failStreak: row.fail_streak,
    };
  });

function sanitizePublicIncidentSummary(summary: string): string {
  return summary.replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, "[已脱敏]");
}

  return { services: servicesOut, incidents };
}

export function sanitizePublicDetail(serviceId: string, detail: Record<string, unknown>): Record<string, unknown> {
  if (SERVICE_MAP.get(serviceId)?.parseDlHealthz) {
    return {
      cachedFiles: typeof detail.cachedFiles === "number" ? detail.cachedFiles : undefined,
      writesPausedLowDisk: Boolean(detail.writesPausedLowDisk),
      productCount: typeof detail.productCount === "number" ? detail.productCount : undefined,
    };
  }
  return {};
}
