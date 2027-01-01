import {
  base64UrlDecode,
  base64UrlEncode,
  getHomeInfraOwnerEmail,
  randomToken,
  sha256Hex,
  timingSafeEqualStrings,
} from "../auth/oidc.ts";
import { INSTANCE_CONFIG } from "../catalog.ts";
import { getKvCache, isD1QuotaError } from "../storage.ts";
import type {
  Env,
  TenantIngestScope,
  TenantIngestTokenInfo,
  TenantSpaceRecord,
  TenantSpaceView,
} from "../types.ts";

const VAULT_HKDF_SALT = "opl-status-tenant-vault-v1";
const VAULT_HKDF_INFO = "opl-status-private-space-aes256gcm";
const VAULT_GZIP_THRESHOLD_BYTES = 1024;
const VALID_SCOPES = new Set<TenantIngestScope>(["home_infra", "autocast"]);
const VAULT_READ_CACHE_TTL_MS = 15_000;
const VAULT_READ_CACHE_MAX_ENTRIES = 256;
const TOKEN_LAST_USED_WRITE_INTERVAL_MS = 240_000;

const derivedAesKeyCache = new Map<string, Promise<CryptoKey>>();
const tenantVaultMemFallback = new WeakMap<
  D1Database,
  Map<string, { value: unknown; expiresAtMs: number; version?: string }>
>();
const tenantVaultReadCache = new WeakMap<
  D1Database,
  Map<string, { value: unknown; cachedUntilMs: number; rowExpiresAt: string }>
>();

function getTenantMemMap(
  db: D1Database,
): Map<string, { value: unknown; expiresAtMs: number; version?: string }> {
  let map = tenantVaultMemFallback.get(db);
  if (!map) {
    map = new Map();
    tenantVaultMemFallback.set(db, map);
  }
  return map;
}

function getTenantReadCacheMap(
  db: D1Database,
): Map<string, { value: unknown; cachedUntilMs: number; rowExpiresAt: string }> {
  let map = tenantVaultReadCache.get(db);
  if (!map) {
    map = new Map();
    tenantVaultReadCache.set(db, map);
  }
  return map;
}

export function invalidateTenantVaultCache(db: D1Database, tenantSub?: string): void {
  const readMap = tenantVaultReadCache.get(db);
  if (!readMap) return;
  if (!tenantSub) {
    readMap.clear();
    return;
  }
  const prefix = `${tenantSub}::`;
  for (const k of readMap.keys()) {
    if (k.startsWith(prefix)) readMap.delete(k);
  }
}

function resolveVaultMasterSecret(env: Env): string {
  const explicit = env.TENANT_VAULT_KEY?.trim();
  if (explicit) return explicit;
  const sessionSecret = env.SESSION_SECRET?.trim();
  if (sessionSecret) return sessionSecret;
  throw new Error("Missing TENANT_VAULT_KEY or SESSION_SECRET for tenant vault encryption");
}

function deriveTenantAesKey(env: Env, usage: "encrypt" | "decrypt"): Promise<CryptoKey> {
  const secret = resolveVaultMasterSecret(env);
  const cacheKey = `${usage}:${secret}`;
  const cached = derivedAesKeyCache.get(cacheKey);
  if (cached) return cached;

  const pending = (async () => {
    const enc = new TextEncoder();
    const baseKey = await crypto.subtle.importKey("raw", enc.encode(secret), "HKDF", false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: enc.encode(VAULT_HKDF_SALT),
        info: enc.encode(VAULT_HKDF_INFO),
      },
      baseKey,
      { name: "AES-GCM", length: 256 },
      false,
      [usage],
    );
  })();

  if (derivedAesKeyCache.size >= 32) {
    const oldest = derivedAesKeyCache.keys().next().value;
    if (oldest) derivedAesKeyCache.delete(oldest);
  }
  derivedAesKeyCache.set(cacheKey, pending);
  return pending;
}

function buildVaultAad(version: "v1" | "v2", tenantSub: string, entryKey: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(JSON.stringify([version, tenantSub, entryKey]));
}

function buildLegacyVaultAad(version: "v1" | "v2", tenantSub: string, entryKey: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(`${version}:${tenantSub}:${entryKey}`);
}

async function gzipBytes(input: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const cs = new CompressionStream("gzip");
  const writer = cs.writable.getWriter();
  const readPromise = new Response(cs.readable).arrayBuffer();
  const writePromise = writer.write(input).then(() => writer.close());
  const [buf] = await Promise.all([readPromise, writePromise]);
  return new Uint8Array(buf);
}

async function gunzipBytes(input: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const ds = new DecompressionStream("gzip");
  const writer = ds.writable.getWriter();
  const readPromise = new Response(ds.readable).arrayBuffer();
  const writePromise = writer.write(input).then(() => writer.close());
  const [buf] = await Promise.all([readPromise, writePromise]);
  return new Uint8Array(buf);
}

export async function sealTenantJson(
  env: Env,
  tenantSub: string,
  entryKey: string,
  value: unknown,
): Promise<string> {
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const key = await deriveTenantAesKey(env, "encrypt");
  const rawBytes = new TextEncoder().encode(JSON.stringify(value));
  let version: "v1" | "v2" = "v1";
  let payloadBytes: Uint8Array<ArrayBuffer> = rawBytes;
  if (rawBytes.byteLength >= VAULT_GZIP_THRESHOLD_BYTES && typeof CompressionStream !== "undefined") {
    try {
      const compressed = await gzipBytes(rawBytes);
      if (compressed.byteLength < rawBytes.byteLength) {
        version = "v2";
        payloadBytes = compressed;
      }
    } catch {
      // Fallback to uncompressed v1 encoding if CompressionStream is unavailable
    }
  }
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: buildVaultAad(version, tenantSub, entryKey) },
      key,
      payloadBytes,
    ),
  );
  return `${version}.${base64UrlEncode(iv)}.${base64UrlEncode(ct)}`;
}

export async function openTenantJson<T>(
  env: Env,
  tenantSub: string,
  entryKey: string,
  sealed: string,
): Promise<T | null> {
  const parts = sealed.split(".");
  if (parts.length !== 3 || (parts[0] !== "v1" && parts[0] !== "v2")) return null;
  const version = parts[0];
  const [, ivB64, ctB64] = parts as [string, string, string];
  if (!ivB64 || !ctB64) return null;
  try {
    const iv = base64UrlDecode(ivB64);
    if (iv.byteLength !== 12) return null;
    const ct = base64UrlDecode(ctB64);
    const key = await deriveTenantAesKey(env, "decrypt");
    const primaryAad = buildVaultAad(version, tenantSub, entryKey);
    let plainBuf: ArrayBuffer;
    try {
      plainBuf = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv, additionalData: primaryAad },
        key,
        ct,
      );
    } catch (primaryErr) {
      // Backward-compatible one-shot fallback for ciphertexts sealed with the legacy colon-delimited AAD.
      const legacyAad = buildLegacyVaultAad(version, tenantSub, entryKey);
      const sameAad =
        primaryAad.byteLength === legacyAad.byteLength &&
        primaryAad.every((b, idx) => b === legacyAad[idx]);
      if (sameAad) throw primaryErr;
      plainBuf = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv, additionalData: legacyAad },
        key,
        ct,
      );
    }
    const plainBytes =
      version === "v2" ? await gunzipBytes(new Uint8Array(plainBuf)) : new Uint8Array(plainBuf);
    return JSON.parse(new TextDecoder().decode(plainBytes)) as T;
  } catch {
    return null;
  }
}

export async function getTenantVaultEntry<T>(
  env: Env,
  tenantSub: string,
  entryKey: string,
  nowIso = new Date().toISOString(),
): Promise<T | null> {
  const memKey = `${tenantSub}::${entryKey}`;
  const nowMs = Date.parse(nowIso) || Date.now();
  const readCache = getTenantReadCacheMap(env.DB);
  const hit = readCache.get(memKey);
  if (hit && hit.cachedUntilMs > nowMs && hit.rowExpiresAt > nowIso) {
    return hit.value as T;
  }

  try {
    const row = await env.DB.prepare(
      `SELECT ciphertext, expires_at FROM tenant_vault_entries WHERE tenant_sub = ?1 AND entry_key = ?2`,
    )
      .bind(tenantSub, entryKey)
      .first<{ ciphertext: string; expires_at: string }>();
    if (!row || row.expires_at <= nowIso) {
      readCache.delete(memKey);
      return null;
    }
    const opened = await openTenantJson<T>(env, tenantSub, entryKey, row.ciphertext);
    if (opened !== null) {
      if (readCache.size >= VAULT_READ_CACHE_MAX_ENTRIES) {
        const oldestKey = readCache.keys().next().value;
        if (oldestKey) readCache.delete(oldestKey);
      }
      readCache.set(memKey, {
        value: opened,
        cachedUntilMs: nowMs + VAULT_READ_CACHE_TTL_MS,
        rowExpiresAt: row.expires_at,
      });
    }
    return opened;
  } catch (err) {
    if (!isD1QuotaError(err)) throw err;
    const fb = getTenantMemMap(env.DB).get(memKey);
    if (!fb || fb.expiresAtMs <= nowMs) return null;
    return fb.value as T;
  }
}

export async function setTenantVaultEntry(
  env: Env,
  tenantSub: string,
  entryKey: string,
  value: unknown,
  ttlSeconds: number,
  nowMs = Date.now(),
): Promise<"d1" | "memory_fallback"> {
  const nowIso = new Date(nowMs).toISOString();
  const expiresAtMs = nowMs + ttlSeconds * 1000;
  const expiresAt = new Date(expiresAtMs).toISOString();
  const memKey = `${tenantSub}::${entryKey}`;
  const commitToMemoryCaches = (): void => {
    getTenantMemMap(env.DB).set(memKey, { value, expiresAtMs });
    const readCache = getTenantReadCacheMap(env.DB);
    if (readCache.size >= VAULT_READ_CACHE_MAX_ENTRIES && !readCache.has(memKey)) {
      const oldestKey = readCache.keys().next().value;
      if (oldestKey) readCache.delete(oldestKey);
    }
    readCache.set(memKey, {
      value,
      cachedUntilMs: nowMs + VAULT_READ_CACHE_TTL_MS,
      rowExpiresAt: expiresAt,
    });
  };

  const ciphertext = await sealTenantJson(env, tenantSub, entryKey, value);
  try {
    await env.DB.prepare(
      `INSERT INTO tenant_vault_entries (tenant_sub, entry_key, ciphertext, updated_at, expires_at)
       VALUES (?1, ?2, ?3, ?4, ?5)
       ON CONFLICT(tenant_sub, entry_key) DO UPDATE SET
         ciphertext = excluded.ciphertext,
         updated_at = excluded.updated_at,
         expires_at = excluded.expires_at`,
    )
      .bind(tenantSub, entryKey, ciphertext, nowIso, expiresAt)
      .run();
    getTenantMemMap(env.DB).set(memKey, { value, expiresAtMs, version: ciphertext });
    const readCache = getTenantReadCacheMap(env.DB);
    if (readCache.size >= VAULT_READ_CACHE_MAX_ENTRIES && !readCache.has(memKey)) {
      const oldestKey = readCache.keys().next().value;
      if (oldestKey) readCache.delete(oldestKey);
    }
    readCache.set(memKey, {
      value,
      cachedUntilMs: nowMs + VAULT_READ_CACHE_TTL_MS,
      rowExpiresAt: expiresAt,
    });
    return "d1";
  } catch (err) {
    if (!isD1QuotaError(err)) throw err;
    commitToMemoryCaches();
    getTenantMemMap(env.DB).set(memKey, { value, expiresAtMs, version: ciphertext });
    return "memory_fallback";
  }
}

export async function getTenantVaultEntryWithVersion<T>(
  env: Env,
  tenantSub: string,
  entryKey: string,
  nowIso = new Date().toISOString(),
): Promise<{ value: T; version: string } | null> {
  const memKey = `${tenantSub}::${entryKey}`;
  const nowMs = Date.parse(nowIso) || Date.now();
  try {
    const row = await env.DB.prepare(
      `SELECT ciphertext, expires_at FROM tenant_vault_entries WHERE tenant_sub = ?1 AND entry_key = ?2`,
    )
      .bind(tenantSub, entryKey)
      .first<{ ciphertext: string; expires_at: string }>();
    if (!row || row.expires_at <= nowIso) {
      getTenantReadCacheMap(env.DB).delete(memKey);
      return null;
    }
    const opened = await openTenantJson<T>(env, tenantSub, entryKey, row.ciphertext);
    if (opened === null) return null;
    return { value: opened, version: row.ciphertext };
  } catch (err) {
    if (!isD1QuotaError(err)) throw err;
    const fb = getTenantMemMap(env.DB).get(memKey);
    if (!fb || fb.expiresAtMs <= nowMs) return null;
    return { value: fb.value as T, version: fb.version ?? "mem:0" };
  }
}

export async function setTenantVaultEntryIfVersion(
  env: Env,
  tenantSub: string,
  entryKey: string,
  expectedVersion: string | null,
  value: unknown,
  ttlSeconds: number,
  nowMs = Date.now(),
): Promise<{ ok: boolean; storageMode: "d1" | "memory_fallback"; version?: string }> {
  const nowIso = new Date(nowMs).toISOString();
  const expiresAtMs = nowMs + ttlSeconds * 1000;
  const expiresAt = new Date(expiresAtMs).toISOString();
  const memKey = `${tenantSub}::${entryKey}`;
  const ciphertext = await sealTenantJson(env, tenantSub, entryKey, value);
  const readCache = getTenantReadCacheMap(env.DB);
  const updateCaches = (): void => {
    getTenantMemMap(env.DB).set(memKey, { value, expiresAtMs, version: ciphertext });
    if (readCache.size >= VAULT_READ_CACHE_MAX_ENTRIES && !readCache.has(memKey)) {
      const oldestKey = readCache.keys().next().value;
      if (oldestKey) readCache.delete(oldestKey);
    }
    readCache.set(memKey, {
      value,
      cachedUntilMs: nowMs + VAULT_READ_CACHE_TTL_MS,
      rowExpiresAt: expiresAt,
    });
  };

  try {
    let res: D1Result;
    if (expectedVersion === null) {
      res = await env.DB.prepare(
        `INSERT INTO tenant_vault_entries (tenant_sub, entry_key, ciphertext, updated_at, expires_at)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(tenant_sub, entry_key) DO UPDATE SET
           ciphertext = excluded.ciphertext,
           updated_at = excluded.updated_at,
           expires_at = excluded.expires_at
         WHERE tenant_vault_entries.expires_at <= ?4`,
      )
        .bind(tenantSub, entryKey, ciphertext, nowIso, expiresAt)
        .run();
    } else {
      res = await env.DB.prepare(
        `UPDATE tenant_vault_entries
         SET ciphertext = ?3, updated_at = ?4, expires_at = ?5
         WHERE tenant_sub = ?1 AND entry_key = ?2 AND ciphertext = ?6`,
      )
        .bind(tenantSub, entryKey, ciphertext, nowIso, expiresAt, expectedVersion)
        .run();
    }
    if (Number(res.meta?.changes ?? 0) === 0) {
      readCache.delete(memKey);
      return { ok: false, storageMode: "d1" };
    }
    updateCaches();
    return { ok: true, storageMode: "d1", version: ciphertext };
  } catch (err) {
    if (!isD1QuotaError(err)) throw err;
    const memMap = getTenantMemMap(env.DB);
    const fb = memMap.get(memKey);
    const liveFb = fb && fb.expiresAtMs > nowMs ? fb : undefined;
    const curVer = liveFb ? (liveFb.version ?? "mem:0") : null;
    if (curVer !== expectedVersion) {
      readCache.delete(memKey);
      return { ok: false, storageMode: "memory_fallback" };
    }
    updateCaches();
    return { ok: true, storageMode: "memory_fallback", version: ciphertext };
  }
}

export async function updateTenantVaultEntryWithCas<T>(
  env: Env,
  tenantSub: string,
  entryKey: string,
  ttlSeconds: number,
  nowMs: number,
  updater: (current: T | null) => T | null,
  maxAttempts = 8,
): Promise<{ committed: boolean; value: T | null; attempts: number }> {
  const nowIso = new Date(nowMs).toISOString();
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const snap = await getTenantVaultEntryWithVersion<T>(env, tenantSub, entryKey, nowIso);
    const next = updater(snap ? snap.value : null);
    if (next === null) {
      return { committed: false, value: snap?.value ?? null, attempts: attempt };
    }
    const res = await setTenantVaultEntryIfVersion(
      env,
      tenantSub,
      entryKey,
      snap?.version ?? null,
      next,
      ttlSeconds,
      nowMs,
    );
    if (res.ok) {
      return { committed: true, value: next, attempts: attempt };
    }
  }
  return { committed: false, value: null, attempts: maxAttempts };
}

export async function deleteTenantVaultEntry(
  db: D1Database,
  tenantSub: string,
  entryKey: string,
): Promise<void> {
  const memKey = `${tenantSub}::${entryKey}`;
  try {
    await db
      .prepare(`DELETE FROM tenant_vault_entries WHERE tenant_sub = ?1 AND entry_key = ?2`)
      .bind(tenantSub, entryKey)
      .run();
    getTenantMemMap(db).delete(memKey);
    tenantVaultReadCache.get(db)?.delete(memKey);
  } catch (err) {
    if (!isD1QuotaError(err)) throw err;
    getTenantMemMap(db).delete(memKey);
    tenantVaultReadCache.get(db)?.delete(memKey);
  }
}

export async function ensureTenantSpace(
  env: Env,
  params: {
    tenantSub: string;
    tenantEmail: string;
    displayName?: string;
    staleThresholdMinutes?: number;
    autocastStaleMinutes?: number;
    alertsEnabled?: boolean;
  },
  nowIso = new Date().toISOString(),
): Promise<TenantSpaceRecord> {
  const normSub = params.tenantSub.trim();
  const normEmail = params.tenantEmail.trim().toLowerCase();
  const defaultStale = INSTANCE_CONFIG.homeInfra.staleThresholdMinutes || 15;
  const defaultAcStale = INSTANCE_CONFIG.autoCast?.staleRunningMinutes ?? 20;

  try {
    const existing = await env.DB.prepare(
      `SELECT tenant_sub, tenant_email, display_name, stale_threshold_minutes, autocast_stale_minutes, alerts_enabled, created_at, updated_at
       FROM tenant_spaces WHERE tenant_sub = ?1`,
    )
      .bind(normSub)
      .first<{
        tenant_sub: string;
        tenant_email: string;
        display_name: string;
        stale_threshold_minutes: number;
        autocast_stale_minutes: number;
        alerts_enabled: number;
        created_at: string;
        updated_at: string;
      }>();

    if (existing) {
      const nextEmail = normEmail || existing.tenant_email;
      const nextDisplay = params.displayName?.trim() ?? existing.display_name;
      const nextStale =
        typeof params.staleThresholdMinutes === "number" && params.staleThresholdMinutes >= 3
          ? Math.min(1440, Math.round(params.staleThresholdMinutes))
          : existing.stale_threshold_minutes;
      const nextAcStale =
        typeof params.autocastStaleMinutes === "number" && params.autocastStaleMinutes >= 5
          ? Math.min(1440, Math.round(params.autocastStaleMinutes))
          : existing.autocast_stale_minutes;
      const nextAlerts =
        typeof params.alertsEnabled === "boolean" ? (params.alertsEnabled ? 1 : 0) : existing.alerts_enabled;

      if (
        nextEmail !== existing.tenant_email ||
        nextDisplay !== existing.display_name ||
        nextStale !== existing.stale_threshold_minutes ||
        nextAcStale !== existing.autocast_stale_minutes ||
        nextAlerts !== existing.alerts_enabled
      ) {
        await env.DB.prepare(
          `UPDATE tenant_spaces
           SET tenant_email = ?2, display_name = ?3, stale_threshold_minutes = ?4, autocast_stale_minutes = ?5, alerts_enabled = ?6, updated_at = ?7
           WHERE tenant_sub = ?1`,
        )
          .bind(normSub, nextEmail, nextDisplay, nextStale, nextAcStale, nextAlerts, nowIso)
          .run();
      }
      return {
        tenantSub: normSub,
        tenantEmail: nextEmail,
        displayName: nextDisplay,
        staleThresholdMinutes: nextStale,
        autocastStaleMinutes: nextAcStale,
        alertsEnabled: nextAlerts === 1,
        createdAt: existing.created_at,
        updatedAt: nowIso,
      };
    }

    const display = params.displayName?.trim() || "";
    const stale =
      typeof params.staleThresholdMinutes === "number" && params.staleThresholdMinutes >= 3
        ? Math.min(1440, Math.round(params.staleThresholdMinutes))
        : defaultStale;
    const acStale =
      typeof params.autocastStaleMinutes === "number" && params.autocastStaleMinutes >= 5
        ? Math.min(1440, Math.round(params.autocastStaleMinutes))
        : defaultAcStale;
    const alerts = params.alertsEnabled === false ? 0 : 1;

    await env.DB.prepare(
      `INSERT INTO tenant_spaces (tenant_sub, tenant_email, display_name, stale_threshold_minutes, autocast_stale_minutes, alerts_enabled, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)`,
    )
      .bind(normSub, normEmail, display, stale, acStale, alerts, nowIso)
      .run();

    return {
      tenantSub: normSub,
      tenantEmail: normEmail,
      displayName: display,
      staleThresholdMinutes: stale,
      autocastStaleMinutes: acStale,
      alertsEnabled: alerts === 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  } catch (err) {
    if (!isD1QuotaError(err)) throw err;
    return {
      tenantSub: normSub,
      tenantEmail: normEmail,
      displayName: params.displayName?.trim() || "",
      staleThresholdMinutes: defaultStale,
      autocastStaleMinutes: defaultAcStale,
      alertsEnabled: true,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  }
}

export async function listAllTenantSpaces(db: D1Database): Promise<TenantSpaceRecord[]> {
  try {
    const rows = await db
      .prepare(
        `SELECT tenant_sub, tenant_email, display_name, stale_threshold_minutes, autocast_stale_minutes, alerts_enabled, created_at, updated_at
         FROM tenant_spaces`,
      )
      .all<{
        tenant_sub: string;
        tenant_email: string;
        display_name: string;
        stale_threshold_minutes: number;
        autocast_stale_minutes: number;
        alerts_enabled: number;
        created_at: string;
        updated_at: string;
      }>();
    return (rows.results ?? []).map((r) => ({
      tenantSub: r.tenant_sub,
      tenantEmail: r.tenant_email,
      displayName: r.display_name,
      staleThresholdMinutes: r.stale_threshold_minutes,
      autocastStaleMinutes: r.autocast_stale_minutes,
      alertsEnabled: r.alerts_enabled === 1,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  } catch (err) {
    if (isD1QuotaError(err)) return [];
    throw err;
  }
}

export function normalizeIngestScopes(raw?: readonly string[] | string | null): TenantIngestScope[] {
  const items = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw.split(",")
      : ["home_infra", "autocast"];
  const out: TenantIngestScope[] = [];
  for (const item of items) {
    const s = String(item || "").trim() as TenantIngestScope;
    if (VALID_SCOPES.has(s) && !out.includes(s)) {
      out.push(s);
    }
  }
  return out.length > 0 ? out : ["home_infra"];
}

export async function listTenantIngestTokens(
  db: D1Database,
  tenantSub: string,
): Promise<TenantIngestTokenInfo[]> {
  try {
    const rows = await db
      .prepare(
        `SELECT token_id, token_prefix, label, scopes, created_at, last_used_at
         FROM tenant_ingest_tokens WHERE tenant_sub = ?1 ORDER BY created_at DESC`,
      )
      .bind(tenantSub)
      .all<{
        token_id: string;
        token_prefix: string;
        label: string;
        scopes: string;
        created_at: string;
        last_used_at: string | null;
      }>();
    return (rows.results ?? []).map((r) => ({
      id: r.token_id,
      prefix: r.token_prefix,
      label: r.label,
      scopes: normalizeIngestScopes(r.scopes),
      createdAt: r.created_at,
      lastUsedAt: r.last_used_at,
    }));
  } catch (err) {
    if (isD1QuotaError(err)) return [];
    throw err;
  }
}

export async function createTenantIngestToken(
  env: Env,
  params: {
    tenantSub: string;
    tenantEmail: string;
    label?: string;
    scopes?: readonly string[] | string;
    explicitRawToken?: string;
    explicitTokenId?: string;
  },
  nowIso = new Date().toISOString(),
): Promise<{ token: string; info: TenantIngestTokenInfo }> {
  await ensureTenantSpace(
    env,
    { tenantSub: params.tenantSub, tenantEmail: params.tenantEmail },
    nowIso,
  );
  const rawToken = params.explicitRawToken?.trim() || `opls_${randomToken(32)}`;
  const tokenId = params.explicitTokenId?.trim() || `tok_${randomToken(12)}`;
  const tokenHash = await sha256Hex(rawToken);
  const tokenPrefix = `${rawToken.slice(0, 11)}…${rawToken.slice(-4)}`;
  const label = (params.label?.trim() || "默认采集器").slice(0, 64);
  const scopes = normalizeIngestScopes(params.scopes);

  await env.DB.prepare(
    `INSERT INTO tenant_ingest_tokens (token_id, token_sha256, token_prefix, tenant_sub, tenant_email, label, scopes, created_at, last_used_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, NULL)
     ON CONFLICT(token_sha256) DO UPDATE SET
       tenant_sub = excluded.tenant_sub,
       tenant_email = excluded.tenant_email,
       label = excluded.label,
       scopes = excluded.scopes`,
  )
    .bind(
      tokenId,
      tokenHash,
      tokenPrefix,
      params.tenantSub.trim(),
      params.tenantEmail.trim().toLowerCase(),
      label,
      scopes.join(","),
      nowIso,
    )
    .run();

  return {
    token: rawToken,
    info: {
      id: tokenId,
      prefix: tokenPrefix,
      label,
      scopes,
      createdAt: nowIso,
      lastUsedAt: null,
    },
  };
}

export async function revokeTenantIngestToken(
  db: D1Database,
  tenantSub: string,
  tokenId: string,
): Promise<boolean> {
  const res = await db
    .prepare(`DELETE FROM tenant_ingest_tokens WHERE tenant_sub = ?1 AND token_id = ?2`)
    .bind(tenantSub, tokenId)
    .run();
  return Number(res.meta?.changes ?? 0) > 0;
}

export async function resolveTenantTargetForSession(
  env: Env,
  session: { sub: string; email: string },
  nowIso = new Date().toISOString(),
): Promise<{ tenantSub: string; tenantEmail: string; space: TenantSpaceRecord }> {
  const normSub = session.sub.trim();
  const normEmail = session.email.trim().toLowerCase();

  // Seamless legacy single-owner upgrade: if legacy unencrypted keys exist for this exact email
  // and the tenant vault has not yet been populated, migrate & encrypt them under `session.sub`.
  await maybeMigrateLegacyKeysForTenant(env, normSub, normEmail, nowIso);

  const space = await ensureTenantSpace(env, { tenantSub: normSub, tenantEmail: normEmail }, nowIso);
  return { tenantSub: normSub, tenantEmail: space.tenantEmail || normEmail, space };
}

export async function maybeMigrateLegacyKeysForTenant(
  env: Env,
  tenantSub: string,
  tenantEmail: string,
  nowIso = new Date().toISOString(),
): Promise<boolean> {
  const legacyOwner = getHomeInfraOwnerEmail(env);
  if (!legacyOwner || tenantEmail.trim().toLowerCase() !== legacyOwner) {
    return false;
  }

  try {
    const existingSnap = await env.DB.prepare(
      `SELECT 1 AS ok FROM tenant_vault_entries WHERE tenant_sub = ?1 LIMIT 1`,
    )
      .bind(tenantSub)
      .first<{ ok: number }>();
    if (existingSnap?.ok === 1) return false;

    const safeTenant = legacyOwner.replace(/[^a-z0-9._@-]/g, "_").slice(0, 80) || "default";
    const scopedPrefix = `autocast:space:${safeTenant}`;
    const legacyPairs: Array<{ legacyKey: string; vaultKey: string; ttlSec: number }> = [
      { legacyKey: "home_infra:snapshot:v1", vaultKey: "home_infra:snapshot", ttlSec: 30 * 86_400 },
      { legacyKey: "home_infra:history:v1", vaultKey: "home_infra:history", ttlSec: 45 * 86_400 },
      { legacyKey: "home_infra:deadman:v1", vaultKey: "home_infra:deadman", ttlSec: 45 * 86_400 },
      { legacyKey: `${scopedPrefix}:prod_snapshot:v1`, vaultKey: "autocast:prod", ttlSec: 90 * 86_400 },
      { legacyKey: `${scopedPrefix}:pub_snapshot:v1`, vaultKey: "autocast:pub", ttlSec: 90 * 86_400 },
      { legacyKey: `${scopedPrefix}:history:v1`, vaultKey: "autocast:history", ttlSec: 120 * 86_400 },
      { legacyKey: `${scopedPrefix}:deadman:v1`, vaultKey: "autocast:deadman", ttlSec: 120 * 86_400 },
      { legacyKey: "autocast:prod_snapshot:v1", vaultKey: "autocast:prod", ttlSec: 90 * 86_400 },
      { legacyKey: "autocast:pub_snapshot:v1", vaultKey: "autocast:pub", ttlSec: 90 * 86_400 },
      { legacyKey: "autocast:history:v1", vaultKey: "autocast:history", ttlSec: 120 * 86_400 },
      { legacyKey: "autocast:deadman:v1", vaultKey: "autocast:deadman", ttlSec: 120 * 86_400 },
    ];

    const nowMs = Date.parse(nowIso) || Date.now();
    const migratedVaultKeys = new Set<string>();
    let migratedAny = false;
    for (const item of legacyPairs) {
      if (migratedVaultKeys.has(item.vaultKey)) continue;
      const val = await getKvCache<unknown>(env.DB, item.legacyKey, nowIso);
      if (val !== null) {
        await setTenantVaultEntry(env, tenantSub, item.vaultKey, val, item.ttlSec, nowMs);
        migratedVaultKeys.add(item.vaultKey);
        migratedAny = true;
      }
    }
    if (migratedAny) {
      await ensureTenantSpace(env, { tenantSub, tenantEmail }, nowIso);
      await env.DB.prepare(
        `DELETE FROM kv_cache WHERE cache_key IN (
          'home_infra:snapshot:v1','home_infra:history:v1','home_infra:deadman:v1',
          'autocast:prod_snapshot:v1','autocast:pub_snapshot:v1','autocast:history:v1','autocast:deadman:v1'
        ) OR cache_key LIKE ?1`,
      )
        .bind(`${scopedPrefix}:%`)
        .run();
    }
    return migratedAny;
  } catch {
    return false;
  }
}

export async function authenticateTenantIngestRequest(
  request: Request,
  env: Env,
  requiredScope: TenantIngestScope,
  nowIso = new Date().toISOString(),
): Promise<
  | { ok: true; tenantSub: string; tenantEmail: string; space: TenantSpaceRecord }
  | { ok: false; status: 401 | 403; error: string }
> {
  const auth = request.headers.get("Authorization") ?? "";
  if (!auth.startsWith("Bearer ")) {
    return { ok: false, status: 401, error: "unauthorized" };
  }
  const rawToken = auth.slice(7).trim();
  if (!rawToken) {
    return { ok: false, status: 401, error: "unauthorized" };
  }

  const tokenHash = await sha256Hex(rawToken);
  try {
    const row = await env.DB.prepare(
      `SELECT token_id, tenant_sub, tenant_email, scopes, last_used_at
       FROM tenant_ingest_tokens WHERE token_sha256 = ?1`,
    )
      .bind(tokenHash)
      .first<{
        token_id: string;
        tenant_sub: string;
        tenant_email: string;
        scopes: string;
        last_used_at: string | null;
      }>();

    if (row) {
      const scopes = normalizeIngestScopes(row.scopes);
      if (!scopes.includes(requiredScope)) {
        return { ok: false, status: 403, error: "insufficient_token_scope" };
      }
      const nowMs = Date.parse(nowIso) || Date.now();
      const prevUsedMs = row.last_used_at ? Date.parse(row.last_used_at) : 0;
      if (!prevUsedMs || nowMs - prevUsedMs >= TOKEN_LAST_USED_WRITE_INTERVAL_MS) {
        await env.DB.prepare(`UPDATE tenant_ingest_tokens SET last_used_at = ?2 WHERE token_id = ?1`)
          .bind(row.token_id, nowIso)
          .run()
          .catch(() => undefined);
      }

      const space = await ensureTenantSpace(
        env,
        { tenantSub: row.tenant_sub, tenantEmail: row.tenant_email },
        nowIso,
      );
      return {
        ok: true,
        tenantSub: row.tenant_sub,
        tenantEmail: space.tenantEmail || row.tenant_email,
        space,
      };
    }
  } catch (err) {
    if (!isD1QuotaError(err)) throw err;
  }

  // Rolling-upgrade compatibility fallback when legacy static env tokens are explicitly configured:
  const legacyCandidates =
    requiredScope === "autocast"
      ? [env.AUTOCAST_INGEST_TOKEN?.trim(), env.HOME_INFRA_INGEST_TOKEN?.trim(), env.INGEST_TOKEN?.trim()]
      : [env.HOME_INFRA_INGEST_TOKEN?.trim(), env.INGEST_TOKEN?.trim()];
  const expectedLegacy = legacyCandidates.find((t) => Boolean(t)) ?? "";

  if (expectedLegacy && (await timingSafeEqualStrings(rawToken, expectedLegacy))) {
    const ownerEmail = getHomeInfraOwnerEmail(env) || "owner@example.com";
    let resolvedSub = env.HOME_INFRA_OWNER_SUB?.trim() || "";
    if (!resolvedSub) {
      try {
        const sessRow = await env.DB.prepare(
          `SELECT sub FROM sessions WHERE LOWER(email) = ?1 ORDER BY created_at DESC LIMIT 1`,
        )
          .bind(ownerEmail)
          .first<{ sub: string }>();
        if (sessRow?.sub) resolvedSub = sessRow.sub;
      } catch {
        // Ignore session lookup error
      }
    }
    const tenantSub = resolvedSub || `email:${ownerEmail}`;
    await maybeMigrateLegacyKeysForTenant(env, tenantSub, ownerEmail, nowIso);
    const space = await ensureTenantSpace(env, { tenantSub, tenantEmail: ownerEmail }, nowIso);
    return { ok: true, tenantSub, tenantEmail: ownerEmail, space };
  }

  return { ok: false, status: 403, error: "forbidden" };
}

export async function buildTenantSpaceView(
  env: Env,
  session: { sub: string; email: string },
  nowIso = new Date().toISOString(),
): Promise<TenantSpaceView> {
  const { tenantSub, space } = await resolveTenantTargetForSession(env, session, nowIso);
  const tokens = await listTenantIngestTokens(env.DB, tenantSub);
  return {
    tenantSub,
    tenantEmail: space.tenantEmail,
    displayName: space.displayName,
    staleThresholdMinutes: space.staleThresholdMinutes,
    autocastStaleMinutes: space.autocastStaleMinutes,
    alertsEnabled: space.alertsEnabled,
    encryption: "AES-256-GCM",
    tokens,
  };
}

export async function pruneSupersededEmailTenantSpaces(db: D1Database): Promise<number> {
  try {
    const candidates = await db
      .prepare(
        `SELECT ts.tenant_sub AS tenant_sub
         FROM tenant_spaces ts
         WHERE ts.tenant_sub = 'email:' || LOWER(ts.tenant_email)
           AND EXISTS (
             SELECT 1
             FROM tenant_spaces oidc
             INNER JOIN tenant_vault_entries tve ON tve.tenant_sub = oidc.tenant_sub
             WHERE LOWER(oidc.tenant_email) = LOWER(ts.tenant_email)
               AND oidc.tenant_sub NOT LIKE 'email:%'
               AND oidc.tenant_sub NOT LIKE 'shared:%'
           )
           AND NOT EXISTS (
             SELECT 1
             FROM tenant_ingest_tokens tok
             WHERE tok.tenant_sub = ts.tenant_sub
           )`,
      )
      .all<{ tenant_sub: string }>();

    const subs = (candidates.results ?? []).map((r) => r.tenant_sub).filter(Boolean);
    if (subs.length === 0) return 0;

    const stmts: D1PreparedStatement[] = [];
    for (const sub of subs) {
      stmts.push(db.prepare(`DELETE FROM tenant_vault_entries WHERE tenant_sub = ?1`).bind(sub));
      stmts.push(db.prepare(`DELETE FROM tenant_spaces WHERE tenant_sub = ?1`).bind(sub));
    }
    await db.batch(stmts);
    for (const sub of subs) {
      invalidateTenantVaultCache(db, sub);
    }
    return subs.length;
  } catch (err) {
    if (isD1QuotaError(err)) return 0;
    return 0;
  }
}
