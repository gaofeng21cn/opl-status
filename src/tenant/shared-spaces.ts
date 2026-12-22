import { extractEmailDomain, isAuthorizedAdmin, isInternalMemberIdentity } from "../auth/oidc.ts";
import { CAPABILITIES_CONFIG, INSTANCE_CONFIG } from "../catalog.ts";
import { isD1QuotaError } from "../storage.ts";
import type {
  Env,
  HealthState,
  HomeInfraDeadmanState,
  HomeInfraStoredSnapshot,
  HomeInfraView,
  SharedSpaceMemberItem,
  SharedSpaceMeta,
  SharedSpaceRole,
  SharedSpaceSummaryItem,
  SharedSpaceVisibilityMode,
  UserSession,
} from "../types.ts";
import { ensureTenantSpace, getTenantVaultEntry, invalidateTenantVaultCache } from "./vault.ts";

export const SHARED_SPACE_VAULT_PREFIX = "space:";
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,36}[a-z0-9]$/;
const RESERVED_SLUGS = new Set(["new", "admin", "tenant", "status", "alerts", "autocast", "home-infra", "fleet"]);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

const schemaBootstrapped = new WeakSet<D1Database>();

export interface SharedSpaceRecord {
  slug: string;
  name: string;
  description: string;
  visibilityMode: SharedSpaceVisibilityMode;
  viewerDomains: string[];
  hideIpForViewers: boolean;
  createdBySub: string;
  createdByEmail: string;
  createdAt: string;
  updatedAt: string;
}

export function sharedSpaceVaultSub(slug: string): string {
  return `${SHARED_SPACE_VAULT_PREFIX}${slug}`;
}

export function isSharedSpaceVaultSub(tenantSub: string): boolean {
  return tenantSub.startsWith(SHARED_SPACE_VAULT_PREFIX);
}

export function slugFromSharedSpaceVaultSub(tenantSub: string): string | null {
  if (!isSharedSpaceVaultSub(tenantSub)) return null;
  const slug = tenantSub.slice(SHARED_SPACE_VAULT_PREFIX.length).trim();
  return isValidSharedSpaceSlug(slug) ? slug : null;
}

export function isValidSharedSpaceSlug(slug: string): boolean {
  return SLUG_RE.test(slug) && !RESERVED_SLUGS.has(slug);
}

export function normalizeSharedSpaceSlug(raw: unknown): string | null {
  const slug = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[_\s]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  return isValidSharedSpaceSlug(slug) ? slug : null;
}

export function normalizeVisibilityMode(raw: unknown): SharedSpaceVisibilityMode {
  if (raw === "internal_members" || raw === "all_authenticated" || raw === "members_only") {
    return raw;
  }
  return "members_only";
}

export function normalizeDomainList(raw: unknown): string[] {
  const parts = Array.isArray(raw)
    ? raw.map((x) => String(x ?? ""))
    : typeof raw === "string"
      ? raw.split(/[\s,;]+/)
      : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of parts) {
    const d = p.trim().toLowerCase().replace(/^@/, "");
    if (!d || !DOMAIN_RE.test(d) || seen.has(d)) continue;
    seen.add(d);
    out.push(d);
  }
  return out.slice(0, 20);
}

export function parseEmailBatch(raw: unknown): string[] {
  const parts = Array.isArray(raw)
    ? raw.map((x) => String(x ?? ""))
    : typeof raw === "string"
      ? raw.split(/[\s,;]+/)
      : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of parts) {
    const em = p.trim().toLowerCase();
    if (!em || !EMAIL_RE.test(em) || seen.has(em)) continue;
    seen.add(em);
    out.push(em);
  }
  return out.slice(0, 200);
}

export function canUserCreateSharedSpace(session: UserSession, env: Env): boolean {
  if (session.isAdmin || isAuthorizedAdmin(session.role, session.email, env)) return true;
  return Boolean(CAPABILITIES_CONFIG.auth.allowTenantCreateSharedSpaces);
}

export async function ensureSharedSpacesSchema(db: D1Database): Promise<void> {
  if (schemaBootstrapped.has(db)) return;
  try {
    await db.batch([
      db.prepare(
        `CREATE TABLE IF NOT EXISTS shared_spaces (
          slug TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          visibility_mode TEXT NOT NULL DEFAULT 'members_only',
          viewer_domains TEXT NOT NULL DEFAULT '',
          hide_ip_for_viewers INTEGER NOT NULL DEFAULT 1,
          created_by_sub TEXT NOT NULL,
          created_by_email TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )`,
      ),
      db.prepare(
        `CREATE TABLE IF NOT EXISTS shared_space_members (
          space_slug TEXT NOT NULL,
          member_email TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT 'viewer',
          added_by_email TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (space_slug, member_email)
        )`,
      ),
      db.prepare(
        `CREATE INDEX IF NOT EXISTS idx_shared_space_members_email ON shared_space_members (member_email)`,
      ),
    ]);

    const retired = CAPABILITIES_CONFIG.extensions.homeInfra.retiredSharedSpaceSlugs ?? [];
    const retiredSet = new Set(
      retired.map((s) => normalizeSharedSpaceSlug(s)).filter((s): s is string => Boolean(s)),
    );
    const presets = (CAPABILITIES_CONFIG.extensions.homeInfra.presetSharedSpaces ?? []).filter(
      (p) => {
        const norm = normalizeSharedSpaceSlug(p.slug);
        return norm ? !retiredSet.has(norm) : false;
      },
    );
    if (presets.length > 0) {
      await seedPresetSharedSpaces(db, presets);
    }
    if (retiredSet.size > 0) {
      await retireConfiguredSharedSpaces(db, [...retiredSet]);
    }

    schemaBootstrapped.add(db);
  } catch (err) {
    if (!isD1QuotaError(err)) throw err;
  }
}

export async function retireConfiguredSharedSpaces(
  db: D1Database,
  retiredSlugs: readonly string[],
): Promise<void> {
  for (const rawSlug of retiredSlugs) {
    try {
      const slug = normalizeSharedSpaceSlug(rawSlug);
      if (!slug) continue;
      const vaultSub = sharedSpaceVaultSub(slug);
      const existingShared = await db
        .prepare(`SELECT 1 AS ok FROM shared_spaces WHERE slug = ?1`)
        .bind(slug)
        .first<{ ok: number }>()
        .catch(() => null);
      const existingTenant = existingShared
        ? existingShared
        : await db
            .prepare(`SELECT 1 AS ok FROM tenant_spaces WHERE tenant_sub = ?1`)
            .bind(vaultSub)
            .first<{ ok: number }>()
            .catch(() => null);
      if (!existingShared && !existingTenant) continue;
      await db.batch([
        db.prepare(`DELETE FROM shared_space_members WHERE space_slug = ?1`).bind(slug),
        db.prepare(`DELETE FROM shared_spaces WHERE slug = ?1`).bind(slug),
        db.prepare(`DELETE FROM tenant_ingest_tokens WHERE tenant_sub = ?1`).bind(vaultSub),
        db.prepare(`DELETE FROM tenant_vault_entries WHERE tenant_sub = ?1`).bind(vaultSub),
        db.prepare(`DELETE FROM tenant_spaces WHERE tenant_sub = ?1`).bind(vaultSub),
      ]);
      invalidateTenantVaultCache(db, vaultSub);
    } catch (err) {
      if (!isD1QuotaError(err)) {
        console.error(
          JSON.stringify({
            message: "shared_space_retire_failed",
            slug: rawSlug,
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }
    }
  }
}

export async function seedPresetSharedSpaces(
  db: D1Database,
  presets: readonly {
    slug: string;
    name: string;
    description?: string;
    visibilityMode?: string;
    viewerDomains?: readonly string[];
    hideIpForViewers?: boolean;
    ownerEmail?: string;
    adminEmails?: readonly string[];
  }[],
): Promise<void> {
  const nowIso = new Date().toISOString();
  for (const preset of presets) {
    try {
      const slug = normalizeSharedSpaceSlug(preset.slug);
      const name = String(preset.name ?? "").trim().slice(0, 64);
      if (!slug || !name) continue;
      const markerKey = `shared_space:seeded:${slug}`;
      const marker = await db
        .prepare(`SELECT 1 AS ok FROM kv_cache WHERE cache_key = ?1`)
        .bind(markerKey)
        .first<{ ok: number }>()
        .catch(() => null);
      if (marker?.ok === 1) continue;

      const ownerEmail = (
        preset.ownerEmail?.trim() ||
        INSTANCE_CONFIG.homeInfra.defaultOwnerEmail ||
        "admin@example.com"
      ).toLowerCase();
      const desc = String(preset.description ?? "").trim().slice(0, 160);
      const vis = normalizeVisibilityMode(preset.visibilityMode ?? "internal_members");
      const domains = normalizeDomainList(preset.viewerDomains ?? []);
      const hideIp = preset.hideIpForViewers !== false ? 1 : 0;
      const adminEmails = new Set<string>([ownerEmail, ...parseEmailBatch(preset.adminEmails ?? [])]);

      const seedBatch: D1PreparedStatement[] = [
        db
          .prepare(
            `INSERT OR IGNORE INTO shared_spaces (slug, name, description, visibility_mode, viewer_domains, hide_ip_for_viewers, created_by_sub, created_by_email, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)`,
          )
          .bind(slug, name, desc, vis, domains.join(","), hideIp, `preset:${ownerEmail}`, ownerEmail, nowIso),
        ...Array.from(adminEmails).map((em) =>
          db
            .prepare(
              `INSERT OR IGNORE INTO shared_space_members (space_slug, member_email, role, added_by_email, created_at, updated_at)
               VALUES (?1, ?2, 'admin', ?3, ?4, ?4)`,
            )
            .bind(slug, em, ownerEmail, nowIso),
        ),
        db
          .prepare(
            `INSERT OR REPLACE INTO kv_cache (cache_key, value_json, expires_at)
             VALUES (?1, 'true', '2099-01-01T00:00:00Z')`,
          )
          .bind(markerKey),
      ];
      await db.batch(seedBatch);
    } catch (err) {
      if (!isD1QuotaError(err)) {
        console.error(
          JSON.stringify({
            message: "preset_shared_space_seed_failed",
            slug: preset.slug,
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }
    }
  }
}

interface RawSharedSpaceRow {
  slug: string;
  name: string;
  description: string;
  visibility_mode: string;
  viewer_domains: string;
  hide_ip_for_viewers: number;
  created_by_sub: string;
  created_by_email: string;
  created_at: string;
  updated_at: string;
}

function rowToSharedSpaceRecord(r: RawSharedSpaceRow): SharedSpaceRecord {
  return {
    slug: r.slug,
    name: r.name,
    description: r.description ?? "",
    visibilityMode: normalizeVisibilityMode(r.visibility_mode),
    viewerDomains: normalizeDomainList(r.viewer_domains),
    hideIpForViewers: r.hide_ip_for_viewers !== 0,
    createdBySub: r.created_by_sub,
    createdByEmail: r.created_by_email.trim().toLowerCase(),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export async function getSharedSpaceRecord(db: D1Database, slug: string): Promise<SharedSpaceRecord | null> {
  await ensureSharedSpacesSchema(db);
  try {
    const row = await db
      .prepare(
        `SELECT slug, name, description, visibility_mode, viewer_domains, hide_ip_for_viewers, created_by_sub, created_by_email, created_at, updated_at
         FROM shared_spaces WHERE slug = ?1`,
      )
      .bind(slug)
      .first<RawSharedSpaceRow>();
    return row ? rowToSharedSpaceRecord(row) : null;
  } catch (err) {
    if (isD1QuotaError(err)) return null;
    throw err;
  }
}

export async function listAllSharedSpaceRecords(db: D1Database): Promise<SharedSpaceRecord[]> {
  await ensureSharedSpacesSchema(db);
  try {
    const rows = await db
      .prepare(
        `SELECT slug, name, description, visibility_mode, viewer_domains, hide_ip_for_viewers, created_by_sub, created_by_email, created_at, updated_at
         FROM shared_spaces ORDER BY created_at ASC`,
      )
      .all<RawSharedSpaceRow>();
    return (rows.results ?? []).map(rowToSharedSpaceRecord);
  } catch (err) {
    if (isD1QuotaError(err)) return [];
    throw err;
  }
}

export async function listSharedSpaceMembers(
  db: D1Database,
  slug: string,
): Promise<SharedSpaceMemberItem[]> {
  await ensureSharedSpacesSchema(db);
  try {
    const rows = await db
      .prepare(
        `SELECT member_email, role, added_by_email, updated_at
         FROM shared_space_members WHERE space_slug = ?1
         ORDER BY CASE WHEN role = 'admin' THEN 0 ELSE 1 END, member_email ASC`,
      )
      .bind(slug)
      .all<{
        member_email: string;
        role: string;
        added_by_email: string;
        updated_at: string;
      }>();
    return (rows.results ?? []).map((r) => ({
      email: r.member_email.trim().toLowerCase(),
      role: r.role === "admin" ? "admin" : "viewer",
      addedByEmail: r.added_by_email,
      updatedAt: r.updated_at,
    }));
  } catch (err) {
    if (isD1QuotaError(err)) return [];
    throw err;
  }
}

export async function listUserExplicitSharedSpaceRoles(
  db: D1Database,
  email: string,
): Promise<Map<string, SharedSpaceRole>> {
  await ensureSharedSpacesSchema(db);
  const normEmail = email.trim().toLowerCase();
  const out = new Map<string, SharedSpaceRole>();
  if (!normEmail) return out;
  try {
    const rows = await db
      .prepare(`SELECT space_slug, role FROM shared_space_members WHERE member_email = ?1`)
      .bind(normEmail)
      .all<{ space_slug: string; role: string }>();
    for (const r of rows.results ?? []) {
      out.set(r.space_slug, r.role === "admin" ? "admin" : "viewer");
    }
    return out;
  } catch (err) {
    if (isD1QuotaError(err)) return out;
    throw err;
  }
}

export async function listSharedSpaceAdminEmails(db: D1Database, slug: string): Promise<string[]> {
  const [space, members] = await Promise.all([
    getSharedSpaceRecord(db, slug),
    listSharedSpaceMembers(db, slug),
  ]);
  const admins = members.filter((m) => m.role === "admin").map((m) => m.email);
  if (admins.length > 0) return [...new Set(admins)];
  if (space?.createdByEmail && EMAIL_RE.test(space.createdByEmail)) {
    return [space.createdByEmail];
  }
  return [];
}

export function evaluateSharedSpaceAccess(
  space: SharedSpaceRecord,
  explicitRole: SharedSpaceRole | undefined,
  session: UserSession,
  env: Env,
): { myRole: SharedSpaceRole; canManage: boolean; canDelete: boolean } | null {
  const normEmail = session.email.trim().toLowerCase();
  const isGlobalAdmin = Boolean(session.isAdmin || isAuthorizedAdmin(session.role, session.email, env));
  const isCreator =
    space.createdBySub === session.sub || (Boolean(normEmail) && space.createdByEmail === normEmail);

  if (isGlobalAdmin || explicitRole === "admin" || (!explicitRole && isCreator)) {
    return {
      myRole: "admin",
      canManage: true,
      canDelete: isGlobalAdmin || isCreator,
    };
  }

  if (explicitRole === "viewer") {
    return {
      myRole: "viewer",
      canManage: false,
      canDelete: false,
    };
  }

  if (space.visibilityMode === "internal_members") {
    const domain = extractEmailDomain(normEmail);
    const domainHit = Boolean(domain && space.viewerDomains.includes(domain));
    const internalHit = isInternalMemberIdentity(
      {
        role: session.role,
        email: session.email,
        segment: session.segment,
        isAdmin: isGlobalAdmin,
      },
      env,
    );
    if (internalHit || domainHit) {
      return { myRole: "viewer", canManage: false, canDelete: false };
    }
    return null;
  }

  if (space.visibilityMode === "all_authenticated") {
    return { myRole: "viewer", canManage: false, canDelete: false };
  }

  return null;
}

export async function listAccessibleSharedSpaceSummaries(
  env: Env,
  session: UserSession,
  nowMs: number,
): Promise<SharedSpaceSummaryItem[]> {
  const [spaces, explicitMap] = await Promise.all([
    listAllSharedSpaceRecords(env.DB),
    listUserExplicitSharedSpaceRoles(env.DB, session.email),
  ]);
  if (spaces.length === 0) return [];

  const nowIso = new Date(nowMs).toISOString();
  const matched: Array<{
    space: SharedSpaceRecord;
    access: { myRole: SharedSpaceRole; canManage: boolean };
  }> = [];
  for (const sp of spaces) {
    const access = evaluateSharedSpaceAccess(sp, explicitMap.get(sp.slug), session, env);
    if (access) matched.push({ space: sp, access });
  }
  if (matched.length === 0) return [];

  return Promise.all(
    matched.map(async ({ space, access }) => {
      const vaultSub = sharedSpaceVaultSub(space.slug);
      const [snap, deadman, tenantSpace] = await Promise.all([
        getTenantVaultEntry<HomeInfraStoredSnapshot>(env, vaultSub, "home_infra:snapshot", nowIso),
        getTenantVaultEntry<HomeInfraDeadmanState>(env, vaultSub, "home_infra:deadman", nowIso),
        ensureTenantSpace(
          env,
          { tenantSub: vaultSub, tenantEmail: space.createdByEmail, displayName: space.name },
          nowIso,
        ),
      ]);
      const threshold = tenantSpace.staleThresholdMinutes || INSTANCE_CONFIG.homeInfra.staleThresholdMinutes;
      let staleMinutes: number | null = null;
      if (snap?.receivedAt) {
        const diffMs = nowMs - Date.parse(snap.receivedAt);
        if (Number.isFinite(diffMs)) {
          staleMinutes = Math.max(0, Math.round((diffMs / 60_000) * 10) / 10);
        }
      }
      const isStale = staleMinutes !== null && staleMinutes >= threshold;
      const overallState: HealthState = !snap
        ? "unknown"
        : isStale || deadman?.status === "stale"
          ? "outage"
          : snap.derivedState;

      return {
        slug: space.slug,
        name: space.name,
        description: space.description,
        visibilityMode: space.visibilityMode,
        viewerDomains: space.viewerDomains,
        hideIpForViewers: space.hideIpForViewers,
        myRole: access.myRole,
        canManage: access.canManage,
        overallState,
        staleMinutes,
        isStale,
      };
    }),
  );
}

function sanitizeMetricsForViewer(
  metrics: Record<string, string | number | boolean | null> | undefined,
): Record<string, string | number | boolean | null> | undefined {
  if (!metrics) return undefined;
  const out: Record<string, string | number | boolean | null> = {};
  for (const [k, v] of Object.entries(metrics)) {
    if (/ip|地址|url|endpoint/i.test(k)) continue;
    if (typeof v === "string" && (/https?:\/\//i.test(v) || /\b\d{1,3}(?:\.\d{1,3}){3}\b/.test(v))) {
      continue;
    }
    out[k] = v;
  }
  return out;
}

export function sanitizeHomeInfraViewForSharedSpace(
  view: HomeInfraView,
  meta: SharedSpaceMeta,
): HomeInfraView {
  if (meta.canManage) {
    return {
      ...view,
      sharedSpace: meta,
    };
  }

  let snapshot = view.snapshot;
  if (snapshot && meta.hideIpForViewers) {
    const redactHostVitals = <
      T extends { ip: string; sshCommand?: string; remoteUrl?: string; serviceSummary?: string },
    >(
      hosts: T[],
    ): T[] =>
      hosts.map((h) => ({
        ...h,
        ip: "已隐藏",
        sshCommand: undefined,
        remoteUrl: undefined,
        ...(h.serviceSummary
          ? {
              serviceSummary: h.serviceSummary.replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, "已隐藏"),
            }
          : {}),
      }));
    const redactLocalNodes = <
      T extends {
        ip: string;
        remoteUrl?: string;
        metrics?: Record<string, string | number | boolean | null>;
      },
    >(
      nodes: T[],
    ): T[] =>
      nodes.map((n) => ({
        ...n,
        ip: "已隐藏",
        remoteUrl: undefined,
        metrics: sanitizeMetricsForViewer(n.metrics),
      }));

    snapshot = {
      ...snapshot,
      localNodes: redactLocalNodes(snapshot.localNodes),
      ...(snapshot.foundationServices
        ? { foundationServices: redactLocalNodes(snapshot.foundationServices) }
        : {}),
      ...(snapshot.nodes ? { nodes: redactHostVitals(snapshot.nodes) } : {}),
      ...(snapshot.pveHosts ? { pveHosts: redactHostVitals(snapshot.pveHosts) } : {}),
      sites: snapshot.sites.map((s) => ({
        ...s,
        ...(s.wanMetrics
          ? {
              wanMetrics: {
                ...s.wanMetrics,
                externalIp: undefined,
              },
            }
          : {}),
        coreDevices: s.coreDevices.map((d) => ({ ...d, ip: "已隐藏" })),
        devices: s.devices.map((d) => ({ ...d, ip: "已隐藏" })),
      })),
    };
  }

  return {
    tenantSub: view.tenantSub,
    ownerEmail: meta.name,
    staleThresholdMinutes: view.staleThresholdMinutes,
    staleMinutes: view.staleMinutes,
    isStale: view.isStale,
    overallState: view.overallState,
    snapshot,
    history: view.history,
    deadman: {
      ...view.deadman,
      recentEvents: view.deadman.recentEvents.map((ev) => ({
        ...ev,
        summary: ev.summary.replace(/\b[\w.%+-]+@[\w.-]+\.[a-z]{2,}\b/gi, "空间管理员"),
        detail: ev.detail.replace(/\b[\w.%+-]+@[\w.-]+\.[a-z]{2,}\b/gi, "空间管理员"),
      })),
    },
    sharedSpace: {
      ...meta,
      members: undefined,
    },
  };
}
