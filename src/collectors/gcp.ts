import { base64UrlEncode } from "../auth/oidc.ts";
import { INSTANCE_CONFIG, SERVICES } from "../catalog.ts";
import {
  getBillingSnapshot,
  getHostSnapshot,
  getKvCache,
  recordChecksAndIncidents,
  setKvCache,
  upsertBillingSnapshot,
  upsertHostSnapshot,
} from "../storage.ts";
import type { Env, GcpBillingSnapshot, HealthState, IncidentTransition, ServiceCheckRecord } from "../types.ts";

interface GcpServiceAccountJson {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

interface GcsObjectItem {
  name: string;
  size?: string;
  updated?: string;
  timeCreated?: string;
}

interface GcpInstanceItem {
  name: string;
  status: string;
  machineType?: string;
  creationTimestamp?: string;
  scheduling?: { provisioningModel?: string };
}

export function pemPrivateKeyToDer(pem: string): Uint8Array<ArrayBuffer> {
  const cleaned = pem
    .replace(/-----BEGIN [^-]+-----/g, "")
    .replace(/-----END [^-]+-----/g, "")
    .replace(/\s+/g, "");
  const raw = atob(cleaned);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) {
    out[i] = raw.charCodeAt(i);
  }
  return out;
}

export function isGcpCollectorConfigured(env: Env): boolean {
  return Boolean(env.GCP_READONLY_SA_JSON?.trim() || env.GCP_USE_METADATA_AUTH === "true");
}

export async function getGcpAccessToken(
  db: D1Database,
  saJsonRaw: string,
  nowMs = Date.now(),
  useMetadataAuth = false,
): Promise<string> {
  const cacheKey = "gcp:oauth:access_token:v2";
  const cached = await getKvCache<{ token: string }>(db, cacheKey, new Date(nowMs).toISOString());
  if (cached?.token) return cached.token;

  if (!saJsonRaw.trim() && useMetadataAuth) {
    const resp = await fetch(
      "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token",
      {
        headers: { "Metadata-Flavor": "Google" },
        signal: AbortSignal.timeout(5000),
      },
    );
    if (!resp.ok) {
      throw new Error(`GCP metadata token fetch failed: HTTP ${resp.status}`);
    }
    const payload = (await resp.json()) as { access_token?: string; expires_in?: number };
    if (!payload.access_token) {
      throw new Error("Missing access_token in GCP metadata response");
    }
    const ttlSeconds = Math.max(300, Math.min(3000, Number(payload.expires_in ?? 3600) - 120));
    await setKvCache(db, cacheKey, { token: payload.access_token }, ttlSeconds, nowMs);
    return payload.access_token;
  }

  const sa = JSON.parse(saJsonRaw) as GcpServiceAccountJson;
  if (!sa.client_email || !sa.private_key) {
    throw new Error("Invalid GCP service account JSON");
  }
  const tokenUri = sa.token_uri || "https://oauth2.googleapis.com/token";
  const nowSec = Math.floor(nowMs / 1000);
  const header = base64UrlEncode(new TextEncoder().encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const claim = base64UrlEncode(
    new TextEncoder().encode(
      JSON.stringify({
        iss: sa.client_email,
        scope:
          "https://www.googleapis.com/auth/cloud-platform.read-only https://www.googleapis.com/auth/compute.readonly",
        aud: tokenUri,
        iat: nowSec,
        exp: nowSec + 3600,
      }),
    ),
  );
  const signingInput = `${header}.${claim}`;
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemPrivateKeyToDer(sa.private_key),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(
    await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(signingInput)),
  );
  const jwt = `${signingInput}.${base64UrlEncode(sig)}`;

  const resp = await fetch(tokenUri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt,
    }).toString(),
    signal: AbortSignal.timeout(6000),
  });
  if (!resp.ok) {
    throw new Error(`GCP OAuth token exchange failed: HTTP ${resp.status}`);
  }
  const payload = (await resp.json()) as { access_token?: string };
  if (!payload.access_token) throw new Error("Missing access_token in GCP OAuth response");

  await setKvCache(db, cacheKey, { token: payload.access_token }, 3000, nowMs);
  return payload.access_token;
}

export function evaluateBackupFreshness(
  latestUpdatedIso: string | null,
  nowMs = Date.now(),
): { ok: boolean; state: HealthState; ageHours: number | null } {
  if (!latestUpdatedIso) return { ok: false, state: "outage", ageHours: null };
  const parsed = Date.parse(latestUpdatedIso);
  if (Number.isNaN(parsed)) return { ok: false, state: "outage", ageHours: null };
  const ageHours = Math.round(((nowMs - parsed) / 3_600_000) * 10) / 10;
  if (ageHours <= 26) return { ok: true, state: "operational", ageHours };
  if (ageHours <= 36) return { ok: true, state: "degraded", ageHours };
  return { ok: false, state: "outage", ageHours };
}

export function evaluateStateSnapshotFreshness(
  latestUpdatedIso: string | null,
  nowMs = Date.now(),
): { ok: boolean; state: HealthState; ageMinutes: number | null } {
  if (!latestUpdatedIso) return { ok: false, state: "outage", ageMinutes: null };
  const parsed = Date.parse(latestUpdatedIso);
  if (Number.isNaN(parsed)) return { ok: false, state: "outage", ageMinutes: null };
  const ageMinutes = Math.max(0, Math.round(((nowMs - parsed) / 60_000) * 10) / 10);
  if (ageMinutes <= 20) return { ok: true, state: "operational", ageMinutes };
  if (ageMinutes <= 60) return { ok: true, state: "degraded", ageMinutes };
  return { ok: false, state: "outage", ageMinutes };
}

export function estimateGcpMonthlyCostUsd(
  runningSpotVmCount: number,
  backupTotalBytes: number,
  dayOfMonth: number,
  daysInMonth: number,
): { estimatedMonthUsd: number; breakdown: Array<{ item: string; estimatedUsd: number; detail: string }> } {
  // e2-medium Spot in us-west1-b ~$0.011/hr + 30GB pd-standard ~$1.20/mo; asia-east1 GCS ~$0.023/GB-mo
  const progress = Math.max(1 / Math.max(daysInMonth, 28), Math.min(1, dayOfMonth / Math.max(daysInMonth, 28)));
  const hoursElapsed = Math.round(dayOfMonth * 24);
  const vmFullMonth = runningSpotVmCount * (0.011 * 730 + 1.2);
  const vmMtd = Math.round(vmFullMonth * progress * 100) / 100;
  const storageGib = backupTotalBytes / (1024 * 1024 * 1024);
  const storageMtd = Math.round(Math.max(0.01, storageGib * 0.023 * progress) * 100) / 100;
  const total = Math.round((vmMtd + storageMtd) * 100) / 100;

  return {
    estimatedMonthUsd: total,
    breakdown: [
      {
        item: "Compute Engine Spot (e2-medium + 30G 磁盘)",
        estimatedUsd: vmMtd,
        detail: `${runningSpotVmCount} 台运行中 · 本月约 ${hoursElapsed}h 估算 (全月约 $${vmFullMonth.toFixed(2)})`,
      },
      {
        item: "Cloud Storage 台湾冷备桶 (asia-east1)",
        estimatedUsd: storageMtd,
        detail: `当前占用 ${(backupTotalBytes / (1024 * 1024)).toFixed(1)} MiB · 30 天保留策略`,
      },
      {
        item: "Cloud Run 状态主引擎 + GCS 快照 (asia-east1)",
        estimatedUsd: 0,
        detail: "min=0/max=1 · 免费额度及赠金覆盖",
      },
    ],
  };
}

export async function collectGcpStatus(
  env: Env,
  nowIso: string,
  options: boolean | { includeBilling?: boolean; includeBackups?: boolean } = true,
): Promise<{
  configured: boolean;
  hkBackupAgeHours: number | null;
  svBackupAgeHours: number | null;
  spotVmRunning: number;
  transitions: IncidentTransition[];
  error?: string;
}> {
  const includeBilling = typeof options === "boolean" ? options : (options.includeBilling ?? true);
  const includeBackupsOpt = typeof options === "boolean" ? options : (options.includeBackups ?? includeBilling);

  const saRaw = env.GCP_READONLY_SA_JSON?.trim() ?? "";
  const useMetadataAuth = env.GCP_USE_METADATA_AUTH === "true";
  if (!saRaw && !useMetadataAuth) {
    return { configured: false, hkBackupAgeHours: null, svBackupAgeHours: null, spotVmRunning: 0, transitions: [] };
  }

  let token: string;
  try {
    token = await getGcpAccessToken(env.DB, saRaw, Date.now(), useMetadataAuth);
  } catch (err) {
    return {
      configured: true,
      hkBackupAgeHours: null,
      svBackupAgeHours: null,
      spotVmRunning: 0,
      transitions: [],
      error: err instanceof Error ? err.message : "GCP auth failed",
    };
  }

  const [existingHost, existingBilling] =
    !includeBackupsOpt || !includeBilling
      ? await Promise.all([
          !includeBackupsOpt ? getHostSnapshot(env.DB, INSTANCE_CONFIG.gcpSummaryStrip.hostSnapshotId) : Promise.resolve(null),
          !includeBilling ? getBillingSnapshot<GcpBillingSnapshot>(env.DB, "gcp") : Promise.resolve(null),
        ])
      : [null, null];

  const needBilling = includeBilling || !existingBilling;
  const needBackups = includeBackupsOpt || !existingHost || needBilling;

  const checks: ServiceCheckRecord[] = [];
  const errors: string[] = [];
  let hkAge: number | null = needBackups ? null : (existingHost?.host.memAvailableMib ?? null);
  let svAge: number | null = needBackups ? null : (existingHost?.host.memUsedMib ?? null);
  let totalBackupBytes = needBackups ? 0 : Math.round((existingHost?.host.memTotalMib ?? 0) * 1024 * 1024);
  let totalBackupObjects = needBackups ? 0 : (existingHost?.host.load15 ?? 0);
  const nowMs = Date.parse(nowIso);

  if (needBackups) {
    const backupTargets = SERVICES.filter((s) => s.kind === "gcp_backup" && Boolean(s.backupPrefix)).map((s) => ({
      serviceId: s.id,
      prefix: s.backupPrefix!,
    }));
    for (const target of backupTargets) {
      try {
        const u = new URL(`https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(env.GCP_BACKUP_BUCKET)}/o`);
        u.searchParams.set("prefix", target.prefix);
        u.searchParams.set("fields", "items(name,size,updated,timeCreated)");
        const resp = await fetch(u.toString(), {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(6000),
        });
        if (!resp.ok) throw new Error(`GCS ${target.prefix} HTTP ${resp.status}`);
        const data = (await resp.json()) as { items?: GcsObjectItem[] };
        const objects = (data.items ?? []).filter((o) => !o.name.endsWith("/") && Number(o.size ?? 0) > 0);
        objects.sort((a, b) => Date.parse(b.updated ?? b.timeCreated ?? "") - Date.parse(a.updated ?? a.timeCreated ?? ""));
        const latest = objects[0];
        const latestTs = latest?.updated ?? latest?.timeCreated ?? null;
        const latestBytes = Number(latest?.size ?? 0);
        const prefixBytes = objects.reduce((acc, o) => acc + Number(o.size ?? 0), 0);
        totalBackupBytes += prefixBytes;
        totalBackupObjects += objects.length;

        const fresh = evaluateBackupFreshness(latestTs, nowMs);
        if (target.prefix === "hk-hub/") hkAge = fresh.ageHours;
        else if (target.prefix === "sub2api-gateway/") svAge = fresh.ageHours;

        checks.push({
          serviceId: target.serviceId,
          checkedAt: nowIso,
          ok: fresh.ok,
          state: fresh.state,
          statusCode: 200,
          latencyMs: 0,
          detail: {
            bucket: env.GCP_BACKUP_BUCKET,
            prefix: target.prefix,
            objectCount: objects.length,
            prefixBytes,
            latestName: latest?.name ?? null,
            latestBytes,
            latestUpdatedAt: latestTs,
            ageHours: fresh.ageHours,
          },
        });
      } catch (err) {
        errors.push(err instanceof Error ? err.message : `GCS ${target.prefix} failed`);
        checks.push({
          serviceId: target.serviceId,
          checkedAt: nowIso,
          ok: false,
          state: "outage",
          statusCode: 0,
          latencyMs: 0,
          detail: { error: errors[errors.length - 1] },
        });
      }
    }
  }

  let spotInstances: GcpInstanceItem[] = [];
  let runningCount = 0;
  try {
    const computeUrl = `https://compute.googleapis.com/compute/v1/projects/${encodeURIComponent(env.GCP_PROJECT_ID)}/zones/${encodeURIComponent(env.GCP_COMPUTE_ZONE)}/instances`;
    const resp = await fetch(computeUrl, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(6000),
    });
    if (!resp.ok) throw new Error(`Compute API HTTP ${resp.status}`);
    const data = (await resp.json()) as { items?: GcpInstanceItem[] };
    spotInstances = data.items ?? [];
    runningCount = spotInstances.filter((i) => i.status === "RUNNING").length;
    const vmOk = runningCount >= 1;
    checks.push({
      serviceId: "gcp-ci-spot",
      checkedAt: nowIso,
      ok: vmOk,
      state: vmOk ? "operational" : "degraded",
      statusCode: 200,
      latencyMs: 0,
      detail: {
        zone: env.GCP_COMPUTE_ZONE,
        runningCount,
        instances: spotInstances.map((i) => ({
          name: i.name,
          status: i.status,
          machineType: i.machineType?.split("/").pop() ?? "e2-medium",
          provisioningModel: i.scheduling?.provisioningModel ?? "SPOT",
          createdAt: i.creationTimestamp ?? null,
        })),
      },
    });
  } catch (err) {
    errors.push(err instanceof Error ? err.message : "Compute API failed");
    checks.push({
      serviceId: "gcp-ci-spot",
      checkedAt: nowIso,
      ok: false,
      state: "degraded",
      statusCode: 0,
      latencyMs: 0,
      detail: { error: errors[errors.length - 1] },
    });
  }

  const isSelfCloudRun = env.RUNTIME_KIND === "gcp-cloud-run";
  const stateBucket = env.STATE_GCS_BUCKET?.trim() || "";
  const stateObject = env.STATE_GCS_OBJECT?.trim() || "state/opl-status.db";
  const primaryOrigin = env.PRIMARY_ORIGIN?.trim().replace(/\/$/, "") || "";

  if (isSelfCloudRun || stateBucket || primaryOrigin) {
    let runtimeName = env.RUNTIME_KIND || "gcp-cloud-run";
    let healthOk = false;
    let statusCode = 0;
    let latencyMs = 0;
    let snapshotState: HealthState = "operational";
    let snapshotOk = true;
    let sizeBytes: number | null = null;
    let updatedAt: string | null = null;
    let ageMinutes: number | null = null;
    let generation: string | null = null;
    let detailError: string | undefined;

    if (isSelfCloudRun) {
      try {
        const dbCheck = await env.DB.prepare("SELECT 1 AS ok").first<{ ok: number }>();
        healthOk = dbCheck?.ok === 1;
        statusCode = healthOk ? 200 : 500;
        if (!healthOk) detailError = "Local SQLite SELECT 1 failed";
      } catch (err) {
        healthOk = false;
        statusCode = 500;
        detailError = err instanceof Error ? err.message : "Local SQLite probe failed";
      }
    } else if (primaryOrigin) {
      const started = Date.now();
      try {
        const resp = await fetch(`${primaryOrigin}/api/health`, {
          method: "GET",
          headers: { "User-Agent": "opl-status-failover-probe/1.0" },
          signal: AbortSignal.timeout(5000),
        });
        latencyMs = Math.max(1, Date.now() - started);
        statusCode = resp.status;
        if (resp.ok) {
          const body = (await resp.json().catch(() => null)) as { ok?: boolean; runtime?: string } | null;
          if (body?.ok === true) {
            healthOk = true;
            if (body.runtime) runtimeName = body.runtime;
          } else {
            detailError = "Cloud Run /api/health returned ok != true";
          }
        } else {
          await resp.body?.cancel();
          detailError = `Cloud Run /api/health HTTP ${resp.status}`;
        }
      } catch (err) {
        latencyMs = Math.max(1, Date.now() - started);
        detailError = err instanceof Error ? err.message : "Cloud Run /api/health unreachable";
      }
    } else {
      healthOk = true;
      statusCode = 200;
    }

    if (stateBucket) {
      const gcsStarted = Date.now();
      try {
        const objUrl = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(stateBucket)}/o/${encodeURIComponent(stateObject)}?fields=name,size,updated,generation`;
        const resp = await fetch(objUrl, {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(5000),
        });
        if (latencyMs === 0) {
          latencyMs = Math.max(1, Date.now() - gcsStarted);
        }
        if (resp.status === 404) {
          if (isSelfCloudRun && healthOk) {
            snapshotOk = true;
            snapshotState = "degraded";
            detailError = "等待首次原子快照写入";
          } else {
            snapshotOk = false;
            snapshotState = "outage";
            detailError = detailError || "GCS 状态快照不存在 (404)";
          }
        } else if (resp.ok) {
          const item = (await resp.json()) as { size?: string; updated?: string; generation?: string };
          sizeBytes = Number(item.size ?? 0);
          updatedAt = item.updated ?? null;
          generation = item.generation ?? null;
          const fresh = evaluateStateSnapshotFreshness(updatedAt, nowMs);
          snapshotOk = fresh.ok;
          snapshotState = fresh.state;
          ageMinutes = fresh.ageMinutes;
          if (!fresh.ok) {
            detailError = detailError || `GCS 快照超时 (${fresh.ageMinutes ?? "?"} 分钟未同步)`;
          }
        } else {
          await resp.body?.cancel();
          snapshotOk = false;
          snapshotState = resp.status >= 500 || resp.status === 0 ? "outage" : "degraded";
          detailError = detailError || `GCS state HTTP ${resp.status}`;
        }
      } catch (err) {
        if (latencyMs === 0) {
          latencyMs = Math.max(1, Date.now() - gcsStarted);
        }
        snapshotOk = false;
        snapshotState = "outage";
        detailError = detailError || (err instanceof Error ? err.message : "GCS state check failed");
      }
    }

    const finalOk = healthOk && snapshotOk;
    const finalState: HealthState = !healthOk ? "outage" : snapshotState;
    if (!finalOk && detailError) {
      errors.push(detailError);
    }

    checks.push({
      serviceId: "gcp-status-cloudrun",
      checkedAt: nowIso,
      ok: finalOk,
      state: finalState,
      statusCode: healthOk ? statusCode || 200 : statusCode,
      latencyMs,
      detail: {
        runtime: runtimeName,
        probeMode: isSelfCloudRun ? "self_and_gcs" : "remote_health_and_gcs",
        bucket: stateBucket || null,
        object: stateObject,
        sizeBytes,
        updatedAt,
        ageMinutes,
        generation,
        ...(detailError ? { error: detailError } : {}),
      },
    });
  }

  const transitions = await recordChecksAndIncidents(env.DB, checks, nowIso);

  await upsertHostSnapshot(
    env.DB,
    {
      hostId: INSTANCE_CONFIG.gcpSummaryStrip.hostSnapshotId,
      region: "gcp",
      collectedAt: nowIso,
      verdict: errors.length > 0 ? "WATCH" : "OK",
      host: {
        load1: runningCount,
        load5: spotInstances.length,
        load15: totalBackupObjects,
        memTotalMib: Math.round(totalBackupBytes / (1024 * 1024)),
        memAvailableMib: hkAge ?? 0,
        memUsedMib: svAge ?? 0,
        diskFreeGib: 0,
        diskUsedPct: 0,
      },
      containers: Object.fromEntries(
        spotInstances.map((i) => [
          i.name,
          {
            running: i.status === "RUNNING",
            health: `${i.machineType?.split("/").pop() ?? "e2-medium"} (${i.scheduling?.provisioningModel ?? "SPOT"})`,
            restarts: 0,
            oomKilled: false,
          },
        ]),
      ),
      alerts: errors.length > 0 ? { gcp: errors.join("; ") } : {},
    },
    nowIso,
  );

  if (needBilling) {
    let budgetAmountUsd: number | null = 100;
    let budgetNote = "按量计费，当前由 AI Ultra / Developer $100/月赠金抵扣（停订后转为按量实付）";
    let lastError: string | undefined = errors.length > 0 ? errors.join("; ") : undefined;
    try {
      const bResp = await fetch(
        `https://billingbudgets.googleapis.com/v1/billingAccounts/${encodeURIComponent(env.GCP_BILLING_ACCOUNT_ID)}/budgets`,
        {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(5000),
        },
      );
      if (bResp.ok) {
        const bData = (await bResp.json()) as {
          budgets?: Array<{
            displayName?: string;
            amount?: { specifiedAmount?: { units?: string; currencyCode?: string } };
          }>;
        };
        const firstBudget = bData.budgets?.[0];
        const units = firstBudget?.amount?.specifiedAmount?.units;
        if (units && !Number.isNaN(Number(units))) {
          budgetAmountUsd = Number(units);
        }
        if (firstBudget?.displayName) {
          budgetNote = `预算策略「${firstBudget.displayName}」($${budgetAmountUsd}/月)；按量计费，当前由 $100/月订阅赠金抵扣`;
        }
      }
    } catch {
      // Billing budgets read is optional; keep estimate
    }

    const nowDate = new Date(nowMs);
    const daysInMonth = new Date(Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth() + 1, 0)).getUTCDate();
    const est = estimateGcpMonthlyCostUsd(Math.max(runningCount, spotInstances.length > 0 ? 1 : 0), totalBackupBytes, nowDate.getUTCDate(), daysInMonth);
    const snapshot: GcpBillingSnapshot = {
      updatedAt: nowIso,
      sourceMode: "live_api",
      apiConfigured: true,
      lastError,
      billingAccountId: env.GCP_BILLING_ACCOUNT_ID,
      monthlyGrantUsd: 100,
      grantValidUntil: "2027-11-27",
      budgetAmountUsd,
      estimatedMonthUsd: est.estimatedMonthUsd,
      netOutOfPocketUsd: Math.max(0, Math.round((est.estimatedMonthUsd - 100) * 100) / 100),
      spotVmCount: runningCount,
      spotVmSpec: spotInstances[0]?.machineType?.split("/").pop() ?? "e2-medium",
      backupTotalBytes: totalBackupBytes,
      backupObjectCount: totalBackupObjects,
      breakdown: est.breakdown,
      snapshotNote: budgetNote,
    };
    await upsertBillingSnapshot(env.DB, "gcp", "live_api", snapshot, nowIso);
  }

  return {
    configured: true,
    hkBackupAgeHours: hkAge,
    svBackupAgeHours: svAge,
    spotVmRunning: runningCount,
    transitions,
    error: errors.length > 0 ? errors.join("; ") : undefined,
  };
}
