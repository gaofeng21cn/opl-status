import { invalidateStatusCache } from "../storage.ts";
import {
  canUserCreateSharedSpace,
  ensureSharedSpacesSchema,
  evaluateSharedSpaceAccess,
  getSharedSpaceRecord,
  listAccessibleSharedSpaceSummaries,
  listSharedSpaceAdminEmails,
  listSharedSpaceMembers,
  listUserExplicitSharedSpaceRoles,
  normalizeDomainList,
  normalizeSharedSpaceSlug,
  normalizeVisibilityMode,
  parseEmailBatch,
  sanitizeHomeInfraViewForSharedSpace,
  type SharedSpaceRecord,
  sharedSpaceVaultSub,
} from "../tenant/shared-spaces.ts";
import {
  createTenantIngestToken,
  ensureTenantSpace,
  revokeTenantIngestToken,
  setTenantVaultEntry,
} from "../tenant/vault.ts";
import type {
  Env,
  HomeInfraPayload,
  SharedSpaceMeta,
  SharedSpaceRole,
  TenantCloudTargetItem,
  TenantCloudTargetsConfig,
  UserSession,
} from "../types.ts";
import {
  buildHomeInfraViewForVaultTarget,
  dispatchSpaceHomeInfraAlert,
  persistTenantHomeInfraSnapshot,
  recordSpaceTestAlertEvent,
  removeCollectorFromTenantSpace,
} from "./home-infra.ts";
import { jsonResponse, requireTenantSession } from "./http.ts";
import {
  isSafePublicProbeUrl,
  runCloudTargetsProbeForSpace,
  VAULT_CLOUD_TARGETS_KEY,
} from "./tenant-cloud-targets.ts";

const CLOUD_TARGETS_TTL_SEC = 365 * 86_400;

export function buildSharedSpaceComputeDemoPayload(spaceName: string, slug: string, nowIso: string): HomeInfraPayload {
  return {
    collectorHost: `${slug}-gpu-01`,
    collectedAt: nowIso,
    wan: {
      status: "online",
      downloadMbps: 940,
      uploadMbps: 920,
      latencyMs: 2.6,
      clients: 4,
      source: "Lab Spine 10GbE",
    },
    localNodes: [
      {
        id: "lab-core-gw",
        name: "课题组算力内网交换网关",
        category: "gateway",
        ip: "10.20.0.1",
        ok: true,
        state: "operational",
        latencyMs: 0.4,
        summary: "10GbE 光口互联在线 · 0.4ms",
        metrics: {
          链路速率: "10 GbE",
          上联延迟: "2.6ms",
        },
      },
      {
        id: "gpu-node-01",
        name: "主力算力机 GPU-01 (2×4090)",
        category: "pve",
        ip: "10.20.0.11",
        ok: true,
        state: "operational",
        latencyMs: 0.2,
        summary: "CPU 28% · 内存 46% · 根盘 51%",
        metrics: {
          角色: "深度学习训练节点（示例预览）",
          CPU负载: "4.20 / 3.85 / 3.10",
          内存: "59904 / 131072 MiB (46%)",
          状态: "空闲可投递任务",
        },
      },
      {
        id: "gpu-node-02",
        name: "推理工作站 Mac Studio Ultra",
        category: "pve",
        ip: "10.20.0.12",
        ok: true,
        state: "operational",
        latencyMs: 0.5,
        summary: "统一内存 34% · 磁盘 39%",
        metrics: {
          角色: "本地大模型推理与评测节点（示例预览）",
          CPU负载: "2.10 / 1.95 / 1.80",
          内存: "67584 / 196608 MiB (34%)",
        },
      },
      {
        id: "lab-shared-nas",
        name: "课题组共享数据集 NAS",
        category: "nas",
        ip: "10.20.0.20",
        ok: true,
        state: "operational",
        latencyMs: 0.7,
        summary: "NFSv4 / SMB 在线 · 0.7ms",
        metrics: {
          服务协议: "NFSv4 + SMB3",
          状态: "共享数据集卷健康",
        },
      },
    ],
    sites: [
      {
        id: "primary-home",
        name: `${spaceName}（示例预览）`,
        model: "Shared Compute Cluster",
        connected: true,
        state: "operational",
        deviceTotal: 4,
        deviceOnline: 4,
        wanSummary: "示例预览 · 在算力节点安装 private-probe.py 或保存云端探活地址后自动替换为真实数据",
        coreDevices: [],
        devices: [],
      },
    ],
    backups: [
      {
        name: "课题组代码与实验结果每日冷备（示例）",
        ok: true,
        ageHours: 4.2,
        sizeBytes: 12_884_901_888,
        latestFile: "lab-datasets-incremental.tar.zst",
        detail: "最近同步 4.2h 前（阈值 26h）",
      },
    ],
    pveHosts: [
      {
        id: "gpu-node-01",
        nodeId: "gpu-node-01",
        hostName: `${slug}-gpu-01`,
        displayName: "主力算力机 GPU-01 (2×4090)",
        roleLabel: "深度学习训练节点",
        ip: "10.20.0.11",
        collectorHost: `${slug}-gpu-01`,
        isCollector: true,
        ok: true,
        state: "operational",
        load1: 4.2,
        load5: 3.85,
        load15: 3.1,
        cpuPct: 28.4,
        memTotalMib: 131072,
        memAvailMib: 71168,
        diskUsedPct: 51.2,
        tempC: 58.0,
        uptimeSec: 1_209_600,
        gpus: [
          {
            index: 0,
            name: "RTX 4090",
            vendor: "nvidia",
            utilPct: 78,
            vramUsedMib: 19200,
            vramTotalMib: 24564,
            tempC: 63,
            powerW: 295,
            activeProcs: 1,
          },
          {
            index: 1,
            name: "RTX 4090",
            vendor: "nvidia",
            utilPct: 3,
            vramUsedMib: 420,
            vramTotalMib: 24564,
            tempC: 39,
            powerW: 24,
            activeProcs: 0,
          },
        ],
      },
      {
        id: "gpu-node-02",
        nodeId: "gpu-node-02",
        hostName: `${slug}-studio-ultra`,
        displayName: "推理工作站 Mac Studio Ultra",
        roleLabel: "统一内存推理节点",
        ip: "10.20.0.12",
        collectorHost: `${slug}-studio-ultra`,
        isCollector: false,
        ok: true,
        state: "operational",
        load1: 2.1,
        load5: 1.95,
        load15: 1.8,
        cpuPct: 16.5,
        memTotalMib: 196608,
        memAvailMib: 129024,
        diskUsedPct: 39.0,
        tempC: 44.0,
        uptimeSec: 864_000,
        gpus: [
          {
            index: 0,
            name: "Apple M2 Ultra (76-core GPU)",
            vendor: "apple",
            utilPct: null,
            vramUsedMib: 67584,
            vramTotalMib: 196608,
            tempC: 44,
            powerW: null,
            activeProcs: null,
          },
        ],
      },
    ],
  };
}

async function resolveAuthorizedSharedSpace(
  env: Env,
  slugRaw: string,
  session: UserSession,
  opts: { requireAdmin?: boolean } = {},
): Promise<
  | {
      ok: true;
      space: SharedSpaceRecord;
      myRole: SharedSpaceRole;
      canManage: boolean;
      canDelete: boolean;
    }
  | { ok: false; response: Response }
> {
  const slug = normalizeSharedSpaceSlug(slugRaw);
  if (!slug) {
    return { ok: false, response: jsonResponse({ error: "invalid_space_slug" }, 400) };
  }
  const [space, explicitMap] = await Promise.all([
    getSharedSpaceRecord(env.DB, slug),
    listUserExplicitSharedSpaceRoles(env.DB, session.email),
  ]);
  if (!space) {
    return { ok: false, response: jsonResponse({ error: "space_not_found" }, 404) };
  }
  const access = evaluateSharedSpaceAccess(space, explicitMap.get(slug), session, env);
  if (!access) {
    return {
      ok: false,
      response: jsonResponse(
        {
          error: "forbidden_space_access",
          message: "当前账号不在该多人共享大屏的授权查看范围内。",
        },
        403,
      ),
    };
  }
  if (opts.requireAdmin && !access.canManage) {
    return {
      ok: false,
      response: jsonResponse(
        {
          error: "forbidden_space_admin_only",
          message: "当前账号在此共享大屏为只读查看权限，仅空间管理员可修改配置或管理凭证。",
        },
        403,
      ),
    };
  }
  return {
    ok: true,
    space,
    myRole: access.myRole,
    canManage: access.canManage,
    canDelete: access.canDelete,
  };
}

async function buildSharedSpaceFullView(
  env: Env,
  space: SharedSpaceRecord,
  access: { myRole: SharedSpaceRole; canManage: boolean; canDelete: boolean },
  nowMs = Date.now(),
) {
  const vaultSub = sharedSpaceVaultSub(space.slug);
  const [rawView, members] = await Promise.all([
    buildHomeInfraViewForVaultTarget(
      env,
      nowMs,
      { tenantSub: vaultSub, tenantEmail: space.createdByEmail, displayName: space.name },
      { includeTokens: access.canManage },
    ),
    access.canManage ? listSharedSpaceMembers(env.DB, space.slug) : Promise.resolve(undefined),
  ]);

  const meta: SharedSpaceMeta = {
    slug: space.slug,
    name: space.name,
    description: space.description,
    visibilityMode: space.visibilityMode,
    viewerDomains: space.viewerDomains,
    hideIpForViewers: space.hideIpForViewers,
    myRole: access.myRole,
    canManage: access.canManage,
    canDelete: access.canDelete,
    createdByEmail: space.createdByEmail,
    ...(access.canManage ? { members: members ?? [] } : {}),
  };

  return sanitizeHomeInfraViewForSharedSpace(rawView, meta);
}

export async function handleSharedSpacesApi(
  request: Request,
  env: Env,
): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const method = request.method.toUpperCase();

  if (path === "/api/spaces" && method === "GET") {
    const auth = await requireTenantSession(request, env);
    if (!auth.ok) return auth.response;
    const spaces = await listAccessibleSharedSpaceSummaries(env, auth.session, Date.now());
    return jsonResponse({
      ok: true,
      canCreateSharedSpace: canUserCreateSharedSpace(auth.session, env),
      spaces,
    });
  }

  if (path === "/api/spaces" && method === "POST") {
    const auth = await requireTenantSession(request, env, { sameOrigin: true });
    if (!auth.ok) return auth.response;
    if (!canUserCreateSharedSpace(auth.session, env)) {
      return jsonResponse(
        {
          error: "forbidden_create_shared_space",
          message: "当前实例仅允许平台运维管理员上架新的多人共享大屏（创建后可委派课题组协管员日常管理）。",
        },
        403,
      );
    }

    let body: {
      slug?: string;
      name?: string;
      description?: string;
      visibilityMode?: string;
      viewerDomains?: string[] | string;
      hideIpForViewers?: boolean;
      adminEmails?: string[] | string;
      viewerEmails?: string[] | string;
    };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return jsonResponse({ error: "invalid_json" }, 400);
    }

    const slug = normalizeSharedSpaceSlug(body.slug);
    if (!slug) {
      return jsonResponse(
        {
          error: "invalid_space_slug",
          message: "空间标识（Slug）须为 3–38 位小写字母、数字或连字符（如 lab-compute）。",
        },
        400,
      );
    }
    const name = String(body.name ?? "").trim().slice(0, 64);
    if (!name) {
      return jsonResponse({ error: "missing_space_name", message: "请填写共享大屏名称（如：课题组计算资源）。" }, 400);
    }

    await ensureSharedSpacesSchema(env.DB);
    const existing = await getSharedSpaceRecord(env.DB, slug);
    if (existing) {
      return jsonResponse({ error: "space_slug_exists", message: `空间标识 ${slug} 已存在，请更换其他标识。` }, 409);
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const description = String(body.description ?? "").trim().slice(0, 160);
    const visibilityMode = normalizeVisibilityMode(body.visibilityMode);
    const viewerDomains = normalizeDomainList(body.viewerDomains);
    const hideIpForViewers = body.hideIpForViewers !== false;
    const creatorEmail = auth.session.email.trim().toLowerCase();

    await env.DB.prepare(
      `INSERT INTO shared_spaces (slug, name, description, visibility_mode, viewer_domains, hide_ip_for_viewers, created_by_sub, created_by_email, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)`,
    )
      .bind(
        slug,
        name,
        description,
        visibilityMode,
        viewerDomains.join(","),
        hideIpForViewers ? 1 : 0,
        auth.session.sub,
        creatorEmail,
        nowIso,
      )
      .run();

    const adminEmails = new Set<string>([creatorEmail, ...parseEmailBatch(body.adminEmails)]);
    const viewerEmails = parseEmailBatch(body.viewerEmails).filter((em) => !adminEmails.has(em));

    const stmts: D1PreparedStatement[] = [];
    for (const em of adminEmails) {
      stmts.push(
        env.DB.prepare(
          `INSERT INTO shared_space_members (space_slug, member_email, role, added_by_email, created_at, updated_at)
           VALUES (?1, ?2, 'admin', ?3, ?4, ?4)
           ON CONFLICT(space_slug, member_email) DO UPDATE SET role = 'admin', updated_at = excluded.updated_at`,
        ).bind(slug, em, creatorEmail, nowIso),
      );
    }
    for (const em of viewerEmails) {
      stmts.push(
        env.DB.prepare(
          `INSERT INTO shared_space_members (space_slug, member_email, role, added_by_email, created_at, updated_at)
           VALUES (?1, ?2, 'viewer', ?3, ?4, ?4)
           ON CONFLICT(space_slug, member_email) DO UPDATE SET role = 'viewer', updated_at = excluded.updated_at`,
        ).bind(slug, em, creatorEmail, nowIso),
      );
    }
    if (stmts.length > 0) {
      await env.DB.batch(stmts);
    }

    await ensureTenantSpace(
      env,
      { tenantSub: sharedSpaceVaultSub(slug), tenantEmail: creatorEmail, displayName: name },
      nowIso,
    );
    invalidateStatusCache(env.DB);

    const created = (await getSharedSpaceRecord(env.DB, slug))!;
    const view = await buildSharedSpaceFullView(
      env,
      created,
      { myRole: "admin", canManage: true, canDelete: true },
      nowMs,
    );
    const summaries = await listAccessibleSharedSpaceSummaries(env, auth.session, nowMs);
    return jsonResponse({ ok: true, spaceView: view, sharedSpaces: summaries }, 201);
  }

  const match = /^\/api\/spaces\/([a-zA-Z0-9_-]+)(?:\/([a-z-]+))?$/.exec(path);
  if (!match) return null;

  const rawSlug = match[1]!;
  const subRoute = match[2] ?? "";

  if (!subRoute && method === "GET") {
    const auth = await requireTenantSession(request, env);
    if (!auth.ok) return auth.response;
    const resolved = await resolveAuthorizedSharedSpace(env, rawSlug, auth.session);
    if (!resolved.ok) return resolved.response;
    const spaceView = await buildSharedSpaceFullView(env, resolved.space, resolved);
    return jsonResponse({ ok: true, spaceView });
  }

  if (!subRoute && method === "PUT") {
    const auth = await requireTenantSession(request, env, { sameOrigin: true });
    if (!auth.ok) return auth.response;
    const resolved = await resolveAuthorizedSharedSpace(env, rawSlug, auth.session, { requireAdmin: true });
    if (!resolved.ok) return resolved.response;

    let body: {
      name?: string;
      description?: string;
      visibilityMode?: string;
      viewerDomains?: string[] | string;
      hideIpForViewers?: boolean;
      staleThresholdMinutes?: number;
      alertsEnabled?: boolean;
    };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return jsonResponse({ error: "invalid_json" }, 400);
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const nextName =
      typeof body.name === "string" && body.name.trim()
        ? body.name.trim().slice(0, 64)
        : resolved.space.name;
    const nextDesc =
      typeof body.description === "string"
        ? body.description.trim().slice(0, 160)
        : resolved.space.description;
    const nextVis =
      body.visibilityMode !== undefined
        ? normalizeVisibilityMode(body.visibilityMode)
        : resolved.space.visibilityMode;
    const nextDomains =
      body.viewerDomains !== undefined
        ? normalizeDomainList(body.viewerDomains)
        : resolved.space.viewerDomains;
    const nextHideIp =
      typeof body.hideIpForViewers === "boolean"
        ? body.hideIpForViewers
        : resolved.space.hideIpForViewers;

    await env.DB.prepare(
      `UPDATE shared_spaces
       SET name = ?2, description = ?3, visibility_mode = ?4, viewer_domains = ?5, hide_ip_for_viewers = ?6, updated_at = ?7
       WHERE slug = ?1`,
    )
      .bind(
        resolved.space.slug,
        nextName,
        nextDesc,
        nextVis,
        nextDomains.join(","),
        nextHideIp ? 1 : 0,
        nowIso,
      )
      .run();

    await ensureTenantSpace(
      env,
      {
        tenantSub: sharedSpaceVaultSub(resolved.space.slug),
        tenantEmail: resolved.space.createdByEmail,
        displayName: nextName,
        staleThresholdMinutes: body.staleThresholdMinutes,
        alertsEnabled: body.alertsEnabled,
      },
      nowIso,
    );
    invalidateStatusCache(env.DB);

    const updated = (await getSharedSpaceRecord(env.DB, resolved.space.slug))!;
    const spaceView = await buildSharedSpaceFullView(env, updated, resolved, nowMs);
    const sharedSpaces = await listAccessibleSharedSpaceSummaries(env, auth.session, nowMs);
    return jsonResponse({ ok: true, spaceView, sharedSpaces });
  }

  if (!subRoute && method === "DELETE") {
    const auth = await requireTenantSession(request, env, { sameOrigin: true });
    if (!auth.ok) return auth.response;
    const resolved = await resolveAuthorizedSharedSpace(env, rawSlug, auth.session, { requireAdmin: true });
    if (!resolved.ok) return resolved.response;
    if (!resolved.canDelete) {
      return jsonResponse(
        { error: "forbidden_delete_space", message: "仅空间创建者或平台运维管理员可删除整块共享大屏。" },
        403,
      );
    }

    const vaultSub = sharedSpaceVaultSub(resolved.space.slug);
    await env.DB.batch([
      env.DB.prepare(`DELETE FROM shared_space_members WHERE space_slug = ?1`).bind(resolved.space.slug),
      env.DB.prepare(`DELETE FROM shared_spaces WHERE slug = ?1`).bind(resolved.space.slug),
      env.DB.prepare(`DELETE FROM tenant_ingest_tokens WHERE tenant_sub = ?1`).bind(vaultSub),
      env.DB.prepare(`DELETE FROM tenant_vault_entries WHERE tenant_sub = ?1`).bind(vaultSub),
      env.DB.prepare(`DELETE FROM tenant_spaces WHERE tenant_sub = ?1`).bind(vaultSub),
    ]);
    invalidateStatusCache(env.DB);
    const sharedSpaces = await listAccessibleSharedSpaceSummaries(env, auth.session, Date.now());
    return jsonResponse({ ok: true, deleted: resolved.space.slug, sharedSpaces });
  }

  if (subRoute === "members" && method === "PUT") {
    const auth = await requireTenantSession(request, env, { sameOrigin: true });
    if (!auth.ok) return auth.response;
    const resolved = await resolveAuthorizedSharedSpace(env, rawSlug, auth.session, { requireAdmin: true });
    if (!resolved.ok) return resolved.response;

    let body: { emails?: string[] | string; email?: string; role?: string };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return jsonResponse({ error: "invalid_json" }, 400);
    }
    const emails = parseEmailBatch(body.emails ?? body.email);
    if (emails.length === 0) {
      return jsonResponse({ error: "invalid_member_emails", message: "请输入至少一个有效成员邮箱。" }, 400);
    }
    const role: SharedSpaceRole = body.role === "admin" ? "admin" : "viewer";

    if (role === "viewer") {
      const currentMembers = await listSharedSpaceMembers(env.DB, resolved.space.slug);
      const remainingAdmins = currentMembers.filter((m) => m.role === "admin" && !emails.includes(m.email));
      if (remainingAdmins.length === 0) {
        return jsonResponse(
          { error: "last_space_admin", message: "每个共享大屏至少须保留 1 位空间管理员。" },
          400,
        );
      }
    }

    const nowIso = new Date().toISOString();
    const actorEmail = auth.session.email.trim().toLowerCase();
    await env.DB.batch(
      emails.map((em) =>
        env.DB.prepare(
          `INSERT INTO shared_space_members (space_slug, member_email, role, added_by_email, created_at, updated_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?5)
           ON CONFLICT(space_slug, member_email) DO UPDATE SET
             role = excluded.role,
             added_by_email = excluded.added_by_email,
             updated_at = excluded.updated_at`,
        ).bind(resolved.space.slug, em, role, actorEmail, nowIso),
      ),
    );

    const spaceView = await buildSharedSpaceFullView(env, resolved.space, resolved);
    return jsonResponse({ ok: true, addedCount: emails.length, spaceView });
  }

  if (subRoute === "members" && method === "DELETE") {
    const auth = await requireTenantSession(request, env, { sameOrigin: true });
    if (!auth.ok) return auth.response;
    const resolved = await resolveAuthorizedSharedSpace(env, rawSlug, auth.session, { requireAdmin: true });
    if (!resolved.ok) return resolved.response;

    let targetEmail = (url.searchParams.get("email") ?? "").trim().toLowerCase();
    if (!targetEmail) {
      const body = (await request.json().catch(() => ({}))) as { email?: string };
      targetEmail = String(body.email ?? "").trim().toLowerCase();
    }
    if (!targetEmail) {
      return jsonResponse({ error: "missing_member_email" }, 400);
    }

    const currentMembers = await listSharedSpaceMembers(env.DB, resolved.space.slug);
    const targetRow = currentMembers.find((m) => m.email === targetEmail);
    if (targetRow?.role === "admin") {
      const otherAdmins = currentMembers.filter((m) => m.role === "admin" && m.email !== targetEmail);
      if (otherAdmins.length === 0) {
        return jsonResponse(
          { error: "last_space_admin", message: "不能移除最后一位空间管理员，请先指定其他协管员。" },
          400,
        );
      }
    }

    await env.DB.prepare(
      `DELETE FROM shared_space_members WHERE space_slug = ?1 AND member_email = ?2`,
    )
      .bind(resolved.space.slug, targetEmail)
      .run();

    const spaceView = await buildSharedSpaceFullView(env, resolved.space, resolved);
    return jsonResponse({ ok: true, removed: targetEmail, spaceView });
  }

  if (subRoute === "tokens" && method === "POST") {
    const auth = await requireTenantSession(request, env, { sameOrigin: true });
    if (!auth.ok) return auth.response;
    const resolved = await resolveAuthorizedSharedSpace(env, rawSlug, auth.session, { requireAdmin: true });
    if (!resolved.ok) return resolved.response;

    const body = (await request.json().catch(() => ({}))) as { label?: string; scopes?: string[] | string };
    const nowIso = new Date().toISOString();
    const vaultSub = sharedSpaceVaultSub(resolved.space.slug);
    const created = await createTenantIngestToken(
      env,
      {
        tenantSub: vaultSub,
        tenantEmail: resolved.space.createdByEmail,
        label: body.label?.trim() || `${resolved.space.slug}-probe`,
        scopes: body.scopes ?? ["home_infra"],
      },
      nowIso,
    );
    const spaceView = await buildSharedSpaceFullView(env, resolved.space, resolved);
    return jsonResponse({
      ok: true,
      token: created.token,
      tokenInfo: created.info,
      spaceView,
    });
  }

  if (subRoute === "tokens" && method === "DELETE") {
    const auth = await requireTenantSession(request, env, { sameOrigin: true });
    if (!auth.ok) return auth.response;
    const resolved = await resolveAuthorizedSharedSpace(env, rawSlug, auth.session, { requireAdmin: true });
    if (!resolved.ok) return resolved.response;

    let tokenId = url.searchParams.get("id")?.trim() ?? "";
    if (!tokenId) {
      const body = (await request.json().catch(() => ({}))) as { id?: string };
      tokenId = String(body.id ?? "").trim();
    }
    if (!tokenId) return jsonResponse({ error: "missing_token_id" }, 400);

    const deleted = await revokeTenantIngestToken(env.DB, sharedSpaceVaultSub(resolved.space.slug), tokenId);
    const spaceView = await buildSharedSpaceFullView(env, resolved.space, resolved);
    return jsonResponse({ ok: true, deleted, spaceView });
  }

  if (subRoute === "cloud-targets" && method === "PUT") {
    const auth = await requireTenantSession(request, env, { sameOrigin: true });
    if (!auth.ok) return auth.response;
    const resolved = await resolveAuthorizedSharedSpace(env, rawSlug, auth.session, { requireAdmin: true });
    if (!resolved.ok) return resolved.response;

    let body: { siteName?: string; targets?: Array<{ name?: string; url?: string; category?: string }> };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return jsonResponse({ error: "invalid_json" }, 400);
    }

    const rawTargets = Array.isArray(body.targets) ? body.targets.slice(0, 16) : [];
    const normalizedTargets: TenantCloudTargetItem[] = [];
    for (const item of rawTargets) {
      const targetUrl = String(item?.url ?? "").trim();
      if (!targetUrl) continue;
      if (!isSafePublicProbeUrl(targetUrl)) {
        return jsonResponse(
          {
            error: "unsafe_or_private_url",
            message: `云端零探针模式仅支持公网可达的 HTTP/HTTPS 地址（内网算力机请使用下方单文件探针上报）：${targetUrl}`,
          },
          400,
        );
      }
      const fallbackName = new URL(targetUrl).hostname;
      normalizedTargets.push({
        name: String(item?.name ?? "").trim().slice(0, 48) || fallbackName,
        url: targetUrl,
        category:
          item?.category === "nas" ||
          item?.category === "pve" ||
          item?.category === "router" ||
          item?.category === "gateway" ||
          item?.category === "power"
            ? item.category
            : "service",
      });
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const vaultSub = sharedSpaceVaultSub(resolved.space.slug);
    const tenantRecord = await ensureTenantSpace(
      env,
      { tenantSub: vaultSub, tenantEmail: resolved.space.createdByEmail, displayName: resolved.space.name },
      nowIso,
    );
    const cfg: TenantCloudTargetsConfig = {
      siteName: String(body.siteName ?? "").trim().slice(0, 48) || resolved.space.name,
      targets: normalizedTargets,
      updatedAt: nowIso,
    };
    await setTenantVaultEntry(env, vaultSub, VAULT_CLOUD_TARGETS_KEY, cfg, CLOUD_TARGETS_TTL_SEC, nowMs);
    if (normalizedTargets.length > 0) {
      await runCloudTargetsProbeForSpace(env, tenantRecord, cfg, nowMs, { skipAlertDispatch: true });
    }
    const spaceView = await buildSharedSpaceFullView(env, resolved.space, resolved, nowMs);
    const sharedSpaces = await listAccessibleSharedSpaceSummaries(env, auth.session, nowMs);
    return jsonResponse({ ok: true, cloudTargets: cfg, spaceView, sharedSpaces });
  }

  if (subRoute === "demo-snapshot" && method === "POST") {
    const auth = await requireTenantSession(request, env, { sameOrigin: true });
    if (!auth.ok) return auth.response;
    const resolved = await resolveAuthorizedSharedSpace(env, rawSlug, auth.session, { requireAdmin: true });
    if (!resolved.ok) return resolved.response;

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const vaultSub = sharedSpaceVaultSub(resolved.space.slug);
    const tenantRecord = await ensureTenantSpace(
      env,
      { tenantSub: vaultSub, tenantEmail: resolved.space.createdByEmail, displayName: resolved.space.name },
      nowIso,
    );
    const demo = buildSharedSpaceComputeDemoPayload(resolved.space.name, resolved.space.slug, nowIso);
    await persistTenantHomeInfraSnapshot(
      env,
      { tenantSub: vaultSub, tenantEmail: resolved.space.createdByEmail, space: tenantRecord },
      demo,
      nowMs,
      { skipAlertDispatch: true, replaceCollectors: true },
    );
    const spaceView = await buildSharedSpaceFullView(env, resolved.space, resolved, nowMs);
    const sharedSpaces = await listAccessibleSharedSpaceSummaries(env, auth.session, nowMs);
    return jsonResponse({ ok: true, demo: true, spaceView, sharedSpaces });
  }

  if (subRoute === "collectors" && method === "DELETE") {
    const auth = await requireTenantSession(request, env, { sameOrigin: true });
    if (!auth.ok) return auth.response;
    const resolved = await resolveAuthorizedSharedSpace(env, rawSlug, auth.session, { requireAdmin: true });
    if (!resolved.ok) return resolved.response;

    let targetHost = (url.searchParams.get("host") ?? "").trim();
    if (!targetHost) {
      const body = (await request.json().catch(() => ({}))) as { host?: string };
      targetHost = String(body.host ?? "").trim();
    }
    if (!targetHost) return jsonResponse({ error: "missing_collector_host" }, 400);

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const vaultSub = sharedSpaceVaultSub(resolved.space.slug);
    const tenantRecord = await ensureTenantSpace(
      env,
      { tenantSub: vaultSub, tenantEmail: resolved.space.createdByEmail, displayName: resolved.space.name },
      nowIso,
    );
    const res = await removeCollectorFromTenantSpace(
      env,
      { tenantSub: vaultSub, tenantEmail: resolved.space.createdByEmail, space: tenantRecord },
      targetHost,
      nowMs,
    );
    const spaceView = await buildSharedSpaceFullView(env, resolved.space, resolved, nowMs);
    const sharedSpaces = await listAccessibleSharedSpaceSummaries(env, auth.session, nowMs);
    return jsonResponse({ ok: true, ...res, spaceView, sharedSpaces });
  }

  if (subRoute === "test-alert" && method === "POST") {
    const auth = await requireTenantSession(request, env, { sameOrigin: true });
    if (!auth.ok) return auth.response;
    const resolved = await resolveAuthorizedSharedSpace(env, rawSlug, auth.session, { requireAdmin: true });
    if (!resolved.ok) return resolved.response;

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const vaultSub = sharedSpaceVaultSub(resolved.space.slug);
    const adminEmails = await listSharedSpaceAdminEmails(env.DB, resolved.space.slug);
    const result = await dispatchSpaceHomeInfraAlert(env, vaultSub, resolved.space.createdByEmail, {
      kind: "test",
      subject: `[测试] 共享大屏「${resolved.space.name}」告警通道验证 - OPL Status`,
      title: `共享大屏「${resolved.space.name}」告警验证`,
      summary: `由空间管理员 ${auth.session.email} 触发的多人共享空间告警连通性验证（仅投递至本空间管理员，不打扰只读查看成员）。`,
      details: [
        `共享空间：${resolved.space.name} (/spaces/${resolved.space.slug})`,
        `收件管理员 (${adminEmails.length})：${adminEmails.join(", ")}`,
      ],
      occurredAt: nowIso,
    });
    const deadman = await recordSpaceTestAlertEvent(
      env,
      vaultSub,
      `共享空间告警测试（${adminEmails.length} 位管理员）`,
      result,
      nowMs,
    );
    return jsonResponse({ ok: true, result, recipients: adminEmails, deadman });
  }

  return null;
}
