import { getAlertSettings, normalizeAlertSettings, saveAlertSettings } from "./alerts/dispatcher.ts";
import { handleHttpRequest, handleScheduledRun, tryServeStaticAsset } from "./api.ts";
import { getActiveSession, hasSessionCookie, timingSafeEqualStrings } from "./auth/oidc.ts";
import { computeConfiguredFixedMonthlyCny, TENCENT_STATIC_BASELINE } from "./catalog.ts";
import {
  buildEdgeStatusCacheKey,
  getLocalEdgeCache,
  handleEdgeCapabilityRequest,
  purgeLocalEdgeStatusCache,
} from "./edge/federation.ts";
import { matchesIfNoneMatch } from "./routes/http.ts";
import {
  ingestRawAutoCastLiveFloorSnapshot,
  persistAutoCastProductionSnapshot,
  persistAutoCastPublishSnapshot,
} from "./routes/autocast.ts";
import {
  clearCloudTargetsProbeResult,
  clearTenantHomeInfraSnapshot,
  persistTenantHomeInfraSnapshot,
  removeCollectorFromTenantSpace,
  VAULT_CLOUD_TARGETS_KEY,
} from "./routes/home-infra.ts";
import { ingestNormalizedHostPayload } from "./routes/ingest.ts";
import { buildSharedSpaceComputeDemoPayload } from "./routes/shared-spaces.ts";
import { getBillingSnapshot, upsertBillingSnapshot } from "./storage.ts";
import {
  ensureSharedSpacesSchema,
  getSharedSpaceRecord,
  normalizeDomainList,
  normalizeSharedSpaceSlug,
  normalizeVisibilityMode,
  parseEmailBatch,
  sharedSpaceVaultSub,
} from "./tenant/shared-spaces.ts";
import {
  authenticateTenantIngestRequest,
  createTenantIngestToken,
  ensureTenantSpace,
  invalidateTenantVaultCache,
  revokeTenantIngestToken,
  setTenantVaultEntry,
} from "./tenant/vault.ts";
import type {
  AutoCastLiveFloorPayload,
  AutoCastProductionPayload,
  AutoCastPublishPayload,
  Env,
  HomeInfraPayload,
  HostTelemetryPayload,
  PrivateTopologyOverride,
  SharedSpaceMeta,
  SharedSpaceRole,
  TencentBillingSnapshot,
} from "./types.ts";

function cloneHeadersWithBackend(source: Headers, backend: string): Headers {
  const headers = new Headers(source);
  headers.set("X-OPL-Backend", backend);
  return headers;
}

function shouldFailoverStatus(method: string, status: number): boolean {
  if (status >= 502) return true;
  if (status >= 500 && (method === "GET" || method === "HEAD")) return true;
  return false;
}

async function mirrorAdminMutationToStandbyD1(
  request: Request,
  path: string,
  method: string,
  bodyBytes: ArrayBuffer,
  env: Env,
): Promise<void> {
  if (bodyBytes.byteLength === 0) return;
  const session = await getActiveSession(request, env);
  if (!session || session.isAdmin === false) return;
  const nowIso = new Date().toISOString();
  const rawJson = JSON.parse(new TextDecoder().decode(bodyBytes)) as Record<string, unknown>;

  if (method === "PUT" && path === "/api/admin/alerts") {
    const existing = await getAlertSettings(env);
    const webhookIn = (rawJson.webhook && typeof rawJson.webhook === "object"
      ? { ...(rawJson.webhook as Record<string, unknown>) }
      : undefined) as Record<string, unknown> | undefined;
    if (webhookIn && !webhookIn.clearUrl && (!webhookIn.url || String(webhookIn.url).trim() === "")) {
      webhookIn.url = existing.webhook.url;
    }
    const merged = webhookIn ? { ...rawJson, webhook: webhookIn } : rawJson;
    const nextSettings = normalizeAlertSettings(merged, existing);
    await saveAlertSettings(env, nextSettings, session.email, nowIso);
    return;
  }

  if (method === "POST" && path === "/api/admin/billing-snapshot") {
    const existing = await getBillingSnapshot<TencentBillingSnapshot>(env.DB, "tencent_cloud");
    const baseBudget = Number(env.TENCENT_MONTHLY_BUDGET_CNY || TENCENT_STATIC_BASELINE.monthlyBudgetCny) || 2500;
    const nextBalance =
      typeof rawJson.balanceCny === "number" && Number.isFinite(rawJson.balanceCny)
        ? Math.round(rawJson.balanceCny * 100) / 100
        : existing?.balanceCny ?? TENCENT_STATIC_BASELINE.balanceCny;
    const nextSpend =
      typeof rawJson.monthSpendCny === "number" && Number.isFinite(rawJson.monthSpendCny)
        ? Math.round(rawJson.monthSpendCny * 100) / 100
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
        typeof rawJson.monthlyBudgetCny === "number" && rawJson.monthlyBudgetCny > 0
          ? rawJson.monthlyBudgetCny
          : existing?.monthlyBudgetCny ?? baseBudget,
      balanceCny: nextBalance,
      monthSpendCny: nextSpend,
      fixedMonthlyCny: computeConfiguredFixedMonthlyCny(),
      idleMonthlyCny: 0,
      productBreakdown: existing?.productBreakdown ?? [],
      snapshotNote:
        typeof rawJson.note === "string" && rawJson.note.trim()
          ? rawJson.note.trim()
          : `由 ${session.email} 手工校对更新`,
    };
    await upsertBillingSnapshot(env.DB, "tencent_cloud", "manual_snapshot", snapshot, nowIso);
  }
}

async function mirrorHostIngestToStandbyD1(
  request: Request,
  bodyBytes: ArrayBuffer,
  env: Env,
): Promise<void> {
  if (bodyBytes.byteLength === 0) return;
  const expectedToken = env.INGEST_TOKEN?.trim() || "";
  if (!expectedToken) return;
  const authHeader = request.headers.get("Authorization") ?? "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  if (!token || !(await timingSafeEqualStrings(token, expectedToken))) return;

  const body = JSON.parse(new TextDecoder().decode(bodyBytes)) as HostTelemetryPayload;
  if (!body || !body.hostId || !body.region || !body.host) return;
  await ingestNormalizedHostPayload(body, env, new Date().toISOString(), undefined, {
    skipAlertDispatch: true,
  });
}

async function mirrorTenantIngestToStandbyD1(
  request: Request,
  path: string,
  bodyBytes: ArrayBuffer,
  env: Env,
): Promise<void> {
  if (bodyBytes.byteLength === 0) return;
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const scope = path === "/api/ingest/home-infra" ? "home_infra" : "autocast";
  const auth = await authenticateTenantIngestRequest(request, env, scope, nowIso);
  if (!auth.ok) return;
  const rawJson = JSON.parse(new TextDecoder().decode(bodyBytes));
  if (path === "/api/ingest/home-infra") {
    await persistTenantHomeInfraSnapshot(env, auth, rawJson as HomeInfraPayload, nowMs, {
      skipAlertDispatch: true,
    });
  } else if (path === "/api/ingest/autocast/production") {
    await persistAutoCastProductionSnapshot(env, rawJson as AutoCastProductionPayload, nowMs, auth);
  } else if (path === "/api/ingest/autocast/publish") {
    await persistAutoCastPublishSnapshot(env, rawJson as AutoCastPublishPayload, nowMs, {
      skipAlertDispatch: true,
      target: auth,
    });
  } else if (path === "/api/ingest/autocast/live-floor") {
    await ingestRawAutoCastLiveFloorSnapshot(env, rawJson as Record<string, unknown>, nowMs, auth, {
      skipAlertDispatch: true,
    });
  }
}

async function mirrorTenantMutationToStandbyD1(
  request: Request,
  path: string,
  method: string,
  reqBodyBytes: ArrayBuffer | undefined,
  respClone: Response | null,
  env: Env,
): Promise<void> {
  const session = await getActiveSession(request, env);
  if (!session) return;
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  if (method === "POST" && path === "/api/tenant/tokens" && respClone) {
    const data = (await respClone.json().catch(() => null)) as {
      ok?: boolean;
      token?: string;
      tokenInfo?: { id?: string; label?: string; scopes?: string[] };
    } | null;
    if (data?.ok && data.token) {
      await createTenantIngestToken(
        env,
        {
          tenantSub: session.sub,
          tenantEmail: session.email,
          label: data.tokenInfo?.label,
          scopes: data.tokenInfo?.scopes,
          explicitRawToken: data.token,
          explicitTokenId: data.tokenInfo?.id,
        },
        nowIso,
      );
    }
    return;
  }

  if (method === "DELETE" && path === "/api/tenant/tokens") {
    const url = new URL(request.url);
    let tokenId = url.searchParams.get("id")?.trim() ?? "";
    if (!tokenId && reqBodyBytes && reqBodyBytes.byteLength > 0) {
      const parsed = JSON.parse(new TextDecoder().decode(reqBodyBytes)) as { id?: string };
      tokenId = String(parsed.id ?? "").trim();
    }
    if (tokenId) {
      await revokeTenantIngestToken(env.DB, session.sub, tokenId);
    }
    return;
  }

  if (method === "POST" && path === "/api/tenant/demo-snapshot") {
    const space = await ensureTenantSpace(env, { tenantSub: session.sub, tenantEmail: session.email }, nowIso);
    const { buildDemoHomeInfraPayload } = await import("./routes/tenant.ts");
    await persistTenantHomeInfraSnapshot(
      env,
      { tenantSub: session.sub, tenantEmail: session.email, space },
      buildDemoHomeInfraPayload(session.email, nowIso),
      nowMs,
      { skipAlertDispatch: true },
    );
    return;
  }

  if (!reqBodyBytes || reqBodyBytes.byteLength === 0) return;
  const rawJson = JSON.parse(new TextDecoder().decode(reqBodyBytes)) as Record<string, unknown>;

  if (method === "PUT" && path === "/api/tenant/space") {
    await ensureTenantSpace(
      env,
      {
        tenantSub: session.sub,
        tenantEmail: session.email,
        displayName: typeof rawJson.displayName === "string" ? rawJson.displayName : undefined,
        staleThresholdMinutes:
          typeof rawJson.staleThresholdMinutes === "number" ? rawJson.staleThresholdMinutes : undefined,
        autocastStaleMinutes:
          typeof rawJson.autocastStaleMinutes === "number" ? rawJson.autocastStaleMinutes : undefined,
        alertsEnabled: typeof rawJson.alertsEnabled === "boolean" ? rawJson.alertsEnabled : undefined,
      },
      nowIso,
    );
  } else if (method === "PUT" && path === "/api/tenant/topology") {
    if (rawJson.topologyConfig === null) {
      await env.DB.prepare(
        `DELETE FROM tenant_vault_entries WHERE tenant_sub = ?1 AND entry_key = 'home_infra:topology'`,
      )
        .bind(session.sub)
        .run();
    } else if (rawJson.topologyConfig && typeof rawJson.topologyConfig === "object") {
      await setTenantVaultEntry(
        env,
        session.sub,
        "home_infra:topology",
        rawJson.topologyConfig as PrivateTopologyOverride,
        365 * 86_400,
        nowMs,
      );
    }
  } else if (method === "PUT" && path === "/api/tenant/cloud-targets") {
    const targets = Array.isArray(rawJson.targets) ? rawJson.targets.slice(0, 12) : [];
    await setTenantVaultEntry(
      env,
      session.sub,
      VAULT_CLOUD_TARGETS_KEY,
      {
        siteName: typeof rawJson.siteName === "string" ? rawJson.siteName.slice(0, 48) : "我的私有服务空间",
        targets,
        updatedAt: nowIso,
      },
      365 * 86_400,
      nowMs,
    );
    if (targets.length === 0) {
      await clearCloudTargetsProbeResult(env, session.sub, nowMs);
    }
  }
}

async function mirrorSharedSpaceMutationToStandbyD1(
  request: Request,
  path: string,
  method: string,
  reqBodyBytes: ArrayBuffer | undefined,
  respClone: Response | null,
  env: Env,
): Promise<void> {
  const cleanPath = path.replace(/\/+$/, "") || "/";
  const session = await getActiveSession(request, env);
  if (!session) return;
  await ensureSharedSpacesSchema(env.DB);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const parseReqJson = (): Record<string, unknown> => {
    if (!reqBodyBytes || reqBodyBytes.byteLength === 0) return {};
    try {
      return JSON.parse(new TextDecoder().decode(reqBodyBytes)) as Record<string, unknown>;
    } catch {
      return {};
    }
  };

  if (cleanPath === "/api/spaces" && method === "POST") {
    const body = parseReqJson();
    const slug = normalizeSharedSpaceSlug(body.slug);
    const name = String(body.name ?? "").trim().slice(0, 64);
    if (!slug || !name) return;
    const description = String(body.description ?? "").trim().slice(0, 160);
    const visibilityMode = normalizeVisibilityMode(body.visibilityMode);
    const viewerDomains = normalizeDomainList(body.viewerDomains);
    const hideIpForViewers = body.hideIpForViewers !== false;
    const creatorEmail = session.email.trim().toLowerCase();

    await env.DB.prepare(
      `INSERT INTO shared_spaces (slug, name, description, visibility_mode, viewer_domains, hide_ip_for_viewers, created_by_sub, created_by_email, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)
       ON CONFLICT(slug) DO UPDATE SET
         name = excluded.name,
         description = excluded.description,
         visibility_mode = excluded.visibility_mode,
         viewer_domains = excluded.viewer_domains,
         hide_ip_for_viewers = excluded.hide_ip_for_viewers,
         updated_at = excluded.updated_at`,
    )
      .bind(
        slug,
        name,
        description,
        visibilityMode,
        viewerDomains.join(","),
        hideIpForViewers ? 1 : 0,
        session.sub,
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

    const vaultSub = sharedSpaceVaultSub(slug);
    await ensureTenantSpace(env, { tenantSub: vaultSub, tenantEmail: creatorEmail, displayName: name }, nowIso);
    invalidateTenantVaultCache(env.DB, vaultSub);
    return;
  }

  const match = /^\/api\/spaces\/([a-zA-Z0-9_-]+)(?:\/([a-z-]+))?$/.exec(cleanPath);
  if (!match) return;
  const slug = normalizeSharedSpaceSlug(match[1]);
  const subRoute = match[2] ?? "";
  if (!slug) return;

  const space = await getSharedSpaceRecord(env.DB, slug);
  const vaultSub = sharedSpaceVaultSub(slug);
  const ownerEmail = space?.createdByEmail || session.email.trim().toLowerCase();

  if (!subRoute && method === "PUT") {
    const body = parseReqJson();
    let respMeta: SharedSpaceMeta | undefined;
    if (respClone) {
      const respJson = (await respClone.json().catch(() => null)) as {
        spaceView?: { sharedSpace?: SharedSpaceMeta };
      } | null;
      respMeta = respJson?.spaceView?.sharedSpace;
    }
    const nextName =
      (typeof body.name === "string" && body.name.trim() ? body.name.trim().slice(0, 64) : undefined) ??
      respMeta?.name ??
      space?.name ??
      slug;
    const nextDesc =
      (typeof body.description === "string" ? body.description.trim().slice(0, 160) : undefined) ??
      respMeta?.description ??
      space?.description ??
      "";
    const nextVis =
      body.visibilityMode !== undefined
        ? normalizeVisibilityMode(body.visibilityMode)
        : respMeta?.visibilityMode ?? space?.visibilityMode ?? "members_only";
    const nextDomains =
      body.viewerDomains !== undefined
        ? normalizeDomainList(body.viewerDomains)
        : respMeta?.viewerDomains ?? space?.viewerDomains ?? [];
    const nextHideIp =
      typeof body.hideIpForViewers === "boolean"
        ? body.hideIpForViewers
        : respMeta?.hideIpForViewers ?? space?.hideIpForViewers ?? true;
    const creatorEmail = respMeta?.createdByEmail || ownerEmail;

    await env.DB.prepare(
      `INSERT INTO shared_spaces (slug, name, description, visibility_mode, viewer_domains, hide_ip_for_viewers, created_by_sub, created_by_email, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)
       ON CONFLICT(slug) DO UPDATE SET
         name = excluded.name,
         description = excluded.description,
         visibility_mode = excluded.visibility_mode,
         viewer_domains = excluded.viewer_domains,
         hide_ip_for_viewers = excluded.hide_ip_for_viewers,
         updated_at = excluded.updated_at`,
    )
      .bind(
        slug,
        nextName,
        nextDesc,
        nextVis,
        nextDomains.join(","),
        nextHideIp ? 1 : 0,
        space?.createdBySub || session.sub,
        creatorEmail,
        nowIso,
      )
      .run();

    await ensureTenantSpace(
      env,
      {
        tenantSub: vaultSub,
        tenantEmail: creatorEmail,
        displayName: nextName,
        staleThresholdMinutes:
          typeof body.staleThresholdMinutes === "number" ? body.staleThresholdMinutes : undefined,
        alertsEnabled: typeof body.alertsEnabled === "boolean" ? body.alertsEnabled : undefined,
      },
      nowIso,
    );
    invalidateTenantVaultCache(env.DB, vaultSub);
    return;
  }

  if (!subRoute && method === "DELETE") {
    await env.DB.batch([
      env.DB.prepare(`DELETE FROM shared_space_members WHERE space_slug = ?1`).bind(slug),
      env.DB.prepare(`DELETE FROM shared_spaces WHERE slug = ?1`).bind(slug),
      env.DB.prepare(`DELETE FROM tenant_ingest_tokens WHERE tenant_sub = ?1`).bind(vaultSub),
      env.DB.prepare(`DELETE FROM tenant_vault_entries WHERE tenant_sub = ?1`).bind(vaultSub),
      env.DB.prepare(`DELETE FROM tenant_spaces WHERE tenant_sub = ?1`).bind(vaultSub),
    ]);
    invalidateTenantVaultCache(env.DB, vaultSub);
    return;
  }

  if (subRoute === "members" && method === "PUT") {
    const body = parseReqJson();
    const emails = parseEmailBatch(body.emails ?? body.email);
    if (emails.length === 0) return;
    const role: SharedSpaceRole = body.role === "admin" ? "admin" : "viewer";
    const actorEmail = session.email.trim().toLowerCase();
    await env.DB.batch(
      emails.map((em) =>
        env.DB.prepare(
          `INSERT INTO shared_space_members (space_slug, member_email, role, added_by_email, created_at, updated_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?5)
           ON CONFLICT(space_slug, member_email) DO UPDATE SET
             role = excluded.role,
             added_by_email = excluded.added_by_email,
             updated_at = excluded.updated_at`,
        ).bind(slug, em, role, actorEmail, nowIso),
      ),
    );
    return;
  }

  if (subRoute === "members" && method === "DELETE") {
    const url = new URL(request.url);
    let targetEmail = (url.searchParams.get("email") ?? "").trim().toLowerCase();
    if (!targetEmail) {
      const body = parseReqJson();
      targetEmail = String(body.email ?? "").trim().toLowerCase();
    }
    if (targetEmail) {
      await env.DB.prepare(`DELETE FROM shared_space_members WHERE space_slug = ?1 AND member_email = ?2`)
        .bind(slug, targetEmail)
        .run();
    }
    return;
  }

  if (method === "POST" && subRoute === "tokens" && respClone) {
    const data = (await respClone.json().catch(() => null)) as {
      ok?: boolean;
      token?: string;
      tokenInfo?: { id?: string; label?: string; scopes?: string[] };
    } | null;
    if (data?.ok && data.token) {
      await createTenantIngestToken(
        env,
        {
          tenantSub: vaultSub,
          tenantEmail: ownerEmail,
          label: data.tokenInfo?.label,
          scopes: data.tokenInfo?.scopes,
          explicitRawToken: data.token,
          explicitTokenId: data.tokenInfo?.id,
        },
        nowIso,
      );
    }
    return;
  }

  if (method === "DELETE" && subRoute === "tokens") {
    const url = new URL(request.url);
    let tokenId = url.searchParams.get("id")?.trim() ?? "";
    if (!tokenId) {
      const parsed = parseReqJson();
      tokenId = String(parsed.id ?? "").trim();
    }
    if (tokenId) {
      await revokeTenantIngestToken(env.DB, vaultSub, tokenId);
    }
    return;
  }

  if (method === "PUT" && subRoute === "cloud-targets") {
    const body = parseReqJson();
    const targets = Array.isArray(body.targets) ? body.targets.slice(0, 16) : [];
    const siteName =
      (typeof body.siteName === "string" && body.siteName.trim() ? body.siteName.trim().slice(0, 48) : "") ||
      space?.name ||
      slug;
    await ensureTenantSpace(
      env,
      { tenantSub: vaultSub, tenantEmail: ownerEmail, displayName: space?.name || slug },
      nowIso,
    );
    await setTenantVaultEntry(
      env,
      vaultSub,
      VAULT_CLOUD_TARGETS_KEY,
      { siteName, targets, updatedAt: nowIso },
      365 * 86_400,
      nowMs,
    );
    if (targets.length === 0) {
      await clearCloudTargetsProbeResult(env, vaultSub, nowMs);
    }
    return;
  }

  if (subRoute === "demo-snapshot" && method === "POST") {
    const spaceName = space?.name || slug;
    const tenantRecord = await ensureTenantSpace(
      env,
      { tenantSub: vaultSub, tenantEmail: ownerEmail, displayName: spaceName },
      nowIso,
    );
    const demo = buildSharedSpaceComputeDemoPayload(spaceName, slug, nowIso);
    await persistTenantHomeInfraSnapshot(
      env,
      { tenantSub: vaultSub, tenantEmail: ownerEmail, space: tenantRecord },
      demo,
      nowMs,
      { skipAlertDispatch: true, replaceCollectors: true },
    );
    return;
  }

  if (subRoute === "demo-snapshot" && method === "DELETE") {
    await clearTenantHomeInfraSnapshot(env, vaultSub);
    return;
  }

  if (subRoute === "collectors" && method === "DELETE") {
    const url = new URL(request.url);
    let targetHost = (url.searchParams.get("host") ?? "").trim();
    if (!targetHost) {
      const body = parseReqJson();
      targetHost = String(body.host ?? "").trim();
    }
    if (!targetHost) return;
    const tenantRecord = await ensureTenantSpace(
      env,
      { tenantSub: vaultSub, tenantEmail: ownerEmail, displayName: space?.name || slug },
      nowIso,
    );
    await removeCollectorFromTenantSpace(
      env,
      { tenantSub: vaultSub, tenantEmail: ownerEmail, space: tenantRecord },
      targetHost,
      nowMs,
    );
  }
}

export async function handleWorkerFetch(
  request: Request,
  env: Env,
  ctx?: ExecutionContext,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const path = url.pathname;
    const cleanPath = path.replace(/\/+$/, "") || "/";
    const method = request.method.toUpperCase();

    if (method === "GET" && path === "/api/health" && url.searchParams.get("backend") === "edge") {
      const localResp = await handleHttpRequest(request, env, ctx);
      return new Response(localResp.body, {
        status: localResp.status,
        statusText: localResp.statusText,
        headers: cloneHeadersWithBackend(localResp.headers, "edge"),
      });
    }

    if (path === "/internal/edge-capability" || path === "/internal/edge-email") {
      return await handleEdgeCapabilityRequest(request, env);
    }

    const primaryOrigin = env.PRIMARY_ORIGIN?.trim().replace(/\/$/, "") ?? "";
    if (!primaryOrigin) {
      return await handleHttpRequest(request, env, ctx);
    }

    if (
      (path === "/auth/login" || path === "/auth/callback" || path === "/auth/token-login") &&
      env.PRIMARY_HANDLE_AUTH !== "true"
    ) {
      const edgeAuthResp = await handleHttpRequest(request, env, ctx);
      if (path === "/auth/callback" && edgeAuthResp.status === 302) {
        const setCookies =
          typeof edgeAuthResp.headers.getSetCookie === "function"
            ? edgeAuthResp.headers.getSetCookie()
            : [edgeAuthResp.headers.get("Set-Cookie") ?? ""];
        const sidHeader = setCookies.find((c) => c.startsWith("opl_status_sid=") && !c.includes("Max-Age=0"));
        const sidPair = sidHeader?.split(";")[0]?.trim() ?? "";
        if (sidPair) {
          const syncHeaders = new Headers({
            Cookie: sidPair,
            Origin: url.origin,
            "X-Forwarded-Host": url.host,
            "X-Forwarded-Proto": url.protocol.replace(/:$/, "") || "https",
          });
          if (env.PRIMARY_PROXY_SECRET?.trim()) {
            syncHeaders.set("X-OPL-Edge-Proxy", env.PRIMARY_PROXY_SECRET.trim());
          }
          try {
            const syncResp = await fetch(`${primaryOrigin}/api/admin/alerts/opl-link/sync`, {
              method: "POST",
              headers: syncHeaders,
              signal: AbortSignal.timeout(3500),
            });
            await syncResp.body?.cancel();
          } catch {
            // Fail-open if primary auto-sync on login times out
          }
        }
      }
      return new Response(edgeAuthResp.body, {
        status: edgeAuthResp.status,
        statusText: edgeAuthResp.statusText,
        headers: cloneHeadersWithBackend(edgeAuthResp.headers, "edge-auth"),
      });
    }

    const edgeStaticResp = tryServeStaticAsset(request, url, method);
    if (edgeStaticResp) {
      return new Response(edgeStaticResp.body, {
        status: edgeStaticResp.status,
        statusText: edgeStaticResp.statusText,
        headers: cloneHeadersWithBackend(edgeStaticResp.headers, "edge-static"),
      });
    }

    if ((method === "GET" || method === "HEAD") && path === "/autocast/3d") {
      return new Response(null, {
        status: 302,
        headers: { Location: `/autocast/3d/${url.search}` },
      });
    }

    if ((method === "GET" || method === "HEAD") && path.startsWith("/autocast/3d/") && env.ASSETS) {
      const assetReq =
        path === "/autocast/3d/"
          ? new Request(`${url.origin}/autocast/3d/index.html`, { method, headers: request.headers })
          : request;
      const assetResp = await env.ASSETS.fetch(assetReq).catch(() => null);
      if (assetResp && (assetResp.status === 200 || assetResp.status === 304)) {
        const isImmutable = path.includes("/assets/") || path.includes("/models/");
        const headers = cloneHeadersWithBackend(assetResp.headers, "edge-assets");
        headers.set(
          "Cache-Control",
          isImmutable ? "public, max-age=31536000, immutable" : "no-cache, must-revalidate",
        );
        headers.set("X-Content-Type-Options", "nosniff");
        headers.set(
          "Content-Security-Policy",
          "default-src 'self'; script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' blob: https://cloudflareinsights.com; frame-ancestors 'none'; base-uri 'self'",
        );
        return new Response(method === "HEAD" ? null : assetResp.body, {
          status: assetResp.status,
          headers,
        });
      }
    }

    const isAnonymousPublicStatusGet =
      (method === "GET" || method === "HEAD") && path === "/api/status" && !hasSessionCookie(request);
    const edgeCache = isAnonymousPublicStatusGet ? getLocalEdgeCache() : null;
    const edgeStatusDays = Number(url.searchParams.get("days") ?? "90") === 30 ? 30 : 90;
    const edgeStatusCacheKey = edgeCache ? buildEdgeStatusCacheKey(env.APP_ORIGIN, edgeStatusDays) : "";

    if (edgeCache && edgeStatusCacheKey) {
      try {
        const edgeHit = await edgeCache.match(edgeStatusCacheKey);
        if (edgeHit) {
          const hitHeaders = cloneHeadersWithBackend(edgeHit.headers, "edge-cache");
          hitHeaders.set("Cache-Control", "private, no-cache");
          const hitEtag = edgeHit.headers.get("ETag");
          if (hitEtag && matchesIfNoneMatch(request, hitEtag)) {
            await edgeHit.body?.cancel();
            return new Response(null, { status: 304, headers: hitHeaders });
          }
          return new Response(method === "HEAD" ? null : edgeHit.body, {
            status: 200,
            headers: hitHeaders,
          });
        }
      } catch {
        // Fail-open to primary origin on Edge Cache API error
      }
    }

    const hasBody = method !== "GET" && method !== "HEAD";
    const bodyBuffer = hasBody ? await request.arrayBuffer() : undefined;

    const targetUrl = `${primaryOrigin}${path}${url.search}`;
    const fwdHeaders = new Headers();
    request.headers.forEach((value, key) => {
      const lower = key.toLowerCase();
      if (lower === "host") return;
      if (edgeCache && lower === "if-none-match") return;
      fwdHeaders.set(key, value);
    });
    fwdHeaders.set("X-Forwarded-Host", url.host);
    fwdHeaders.set("X-Forwarded-Proto", url.protocol.replace(/:$/, "") || "https");
    if (env.PRIMARY_PROXY_SECRET?.trim()) {
      fwdHeaders.set("X-OPL-Edge-Proxy", env.PRIMARY_PROXY_SECRET.trim());
    }

    const parsedTimeout = Number(env.PRIMARY_TIMEOUT_MS);
    const baseTimeout = Number.isFinite(parsedTimeout) && parsedTimeout > 0 ? parsedTimeout : 8000;
    const isColdTolerantMutation = path === "/api/admin/refresh" || path.startsWith("/api/ingest/");
    const timeoutMs = isColdTolerantMutation ? Math.max(baseTimeout, 20_000) : baseTimeout;

    let failoverReason = "";
    try {
      const upstreamResp = await fetch(targetUrl, {
        method,
        headers: fwdHeaders,
        body: bodyBuffer && bodyBuffer.byteLength > 0 ? bodyBuffer.slice(0) : undefined,
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!shouldFailoverStatus(method, upstreamResp.status)) {
        if (edgeCache && edgeStatusCacheKey && method === "GET" && upstreamResp.status === 200 && !upstreamResp.headers.has("set-cookie")) {
          const copyForEdge = upstreamResp.clone();
          const edgeStoreHeaders = new Headers(copyForEdge.headers);
          edgeStoreHeaders.set("Cache-Control", "public, max-age=30");
          const cachePutTask = copyForEdge
            .arrayBuffer()
            .then((bytes) =>
              edgeCache.put(edgeStatusCacheKey, new Response(bytes, { status: 200, headers: edgeStoreHeaders })),
            )
            .catch(() => undefined);
          if (ctx && typeof ctx.waitUntil === "function") {
            ctx.waitUntil(cachePutTask);
          }
          const upstreamEtag = upstreamResp.headers.get("ETag");
          if (upstreamEtag && matchesIfNoneMatch(request, upstreamEtag)) {
            await upstreamResp.body?.cancel();
            return new Response(null, {
              status: 304,
              headers: cloneHeadersWithBackend(upstreamResp.headers, "primary"),
            });
          }
        }
        if (upstreamResp.ok && ctx && typeof ctx.waitUntil === "function") {
          if (method === "POST" && path === "/api/admin/refresh") {
            ctx.waitUntil(purgeLocalEdgeStatusCache(env.APP_ORIGIN).catch(() => undefined));
          }
          if (
            bodyBuffer &&
            ((method === "PUT" && path === "/api/admin/alerts") ||
              (method === "POST" && path === "/api/admin/billing-snapshot"))
          ) {
            ctx.waitUntil(
              mirrorAdminMutationToStandbyD1(request, path, method, bodyBuffer.slice(0), env).catch(() => undefined),
            );
          } else if (bodyBuffer && method === "POST" && path === "/api/ingest/host") {
            ctx.waitUntil(mirrorHostIngestToStandbyD1(request, bodyBuffer.slice(0), env).catch(() => undefined));
          } else if (
            bodyBuffer &&
            method === "POST" &&
            (path === "/api/ingest/home-infra" ||
              path === "/api/ingest/autocast/production" ||
              path === "/api/ingest/autocast/publish" ||
              path === "/api/ingest/autocast/live-floor")
          ) {
            ctx.waitUntil(
              mirrorTenantIngestToStandbyD1(request, path, bodyBuffer.slice(0), env).catch(() => undefined),
            );
          } else if (
            path.startsWith("/api/tenant/") &&
            (method === "POST" || method === "PUT" || method === "DELETE")
          ) {
            const respCopy = method === "POST" && path === "/api/tenant/tokens" ? upstreamResp.clone() : null;
            ctx.waitUntil(
              mirrorTenantMutationToStandbyD1(
                request,
                path,
                method,
                bodyBuffer ? bodyBuffer.slice(0) : undefined,
                respCopy,
                env,
              ).catch(() => undefined),
            );
          } else if (
            (cleanPath === "/api/spaces" || cleanPath.startsWith("/api/spaces/")) &&
            (method === "POST" || method === "PUT" || method === "DELETE") &&
            !cleanPath.endsWith("/test-alert")
          ) {
            const needsRespClone =
              (method === "POST" && cleanPath.endsWith("/tokens")) ||
              (method === "PUT" && /^\/api\/spaces\/[a-zA-Z0-9_-]+$/.test(cleanPath));
            const respCopy = needsRespClone ? upstreamResp.clone() : null;
            ctx.waitUntil(
              mirrorSharedSpaceMutationToStandbyD1(
                request,
                cleanPath,
                method,
                bodyBuffer ? bodyBuffer.slice(0) : undefined,
                respCopy,
                env,
              ).catch(() => undefined),
            );
          }
        }
        return new Response(upstreamResp.body, {
          status: upstreamResp.status,
          statusText: upstreamResp.statusText,
          headers: cloneHeadersWithBackend(upstreamResp.headers, "primary"),
        });
      }
      await upstreamResp.body?.cancel();
      failoverReason = `upstream_http_${upstreamResp.status}`;
    } catch (err) {
      failoverReason = err instanceof Error ? err.message : String(err);
    }

    console.warn(
      JSON.stringify({
        message: "primary_http_failover",
        path,
        method,
        reason: failoverReason,
      }),
    );

    const replayReq = hasBody
      ? new Request(request.url, {
          method,
          headers: request.headers,
          body: bodyBuffer && bodyBuffer.byteLength > 0 ? bodyBuffer.slice(0) : undefined,
        })
      : request;
    const fallbackResp = await handleHttpRequest(replayReq, env, ctx);
    return new Response(fallbackResp.body, {
      status: fallbackResp.status,
      statusText: fallbackResp.statusText,
      headers: cloneHeadersWithBackend(fallbackResp.headers, "fallback"),
    });
  } catch (err) {
    console.error(
      JSON.stringify({
        message: "unhandled_fetch_error",
        path: new URL(request.url).pathname,
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    return new Response(JSON.stringify({ error: "internal_error" }), {
      status: 500,
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, no-store" },
    });
  }
}

export async function handleWorkerScheduled(
  scheduledTimeMs: number,
  env: Env,
  ctx?: ExecutionContext,
): Promise<void> {
  const primaryOrigin = env.PRIMARY_ORIGIN?.trim().replace(/\/$/, "") ?? "";
  if (primaryOrigin) {
    let healthy = false;
    let reason = "";
    try {
      const resp = await fetch(`${primaryOrigin}/api/health`, {
        method: "GET",
        headers: { "User-Agent": "opl-status-edge-cron-guard/1.0" },
        signal: AbortSignal.timeout(8000),
      });
      if (resp.ok) {
        const data = (await resp.json().catch(() => null)) as { ok?: boolean } | null;
        if (data?.ok === true) {
          healthy = true;
        } else {
          reason = "health_payload_not_ok";
        }
      } else {
        await resp.body?.cancel();
        reason = `health_http_${resp.status}`;
      }
    } catch (err) {
      reason = err instanceof Error ? err.message : String(err);
    }

    if (healthy) {
      return;
    }

    console.warn(
      JSON.stringify({
        message: "primary_cron_failover",
        reason,
      }),
    );
  }

  await handleScheduledRun(env, scheduledTimeMs, ctx);
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return handleWorkerFetch(request, env, ctx);
  },

  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      handleWorkerScheduled(controller.scheduledTime, env, ctx).catch((err) => {
        console.error(
          JSON.stringify({
            message: "scheduled_collection_failed",
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }),
    );
  },
} satisfies ExportedHandler<Env>;
