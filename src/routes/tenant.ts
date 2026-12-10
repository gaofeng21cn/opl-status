import { invalidateStatusCache } from "../storage.ts";
import {
  buildTenantSpaceView,
  createTenantIngestToken,
  ensureTenantSpace,
  getTenantVaultEntry,
  revokeTenantIngestToken,
  setTenantVaultEntry,
} from "../tenant/vault.ts";
import type { Env, PrivateTopologyOverride } from "../types.ts";
import { jsonResponse, requireTenantSession } from "./http.ts";

const TENANT_TOPOLOGY_TTL_SEC = 365 * 86_400;

export async function handleGetTenantSpace(request: Request, env: Env): Promise<Response> {
  const auth = await requireTenantSession(request, env);
  if (!auth.ok) return auth.response;
  const nowIso = new Date().toISOString();
  const space = await buildTenantSpaceView(env, auth.session, nowIso);
  const topologyConfig = await getTenantVaultEntry<PrivateTopologyOverride>(
    env,
    auth.session.sub,
    "home_infra:topology",
    nowIso,
  );
  return jsonResponse({
    ok: true,
    space,
    hasCustomTopology: Boolean(topologyConfig),
  });
}

export async function handleUpdateTenantSpace(request: Request, env: Env): Promise<Response> {
  const auth = await requireTenantSession(request, env, { sameOrigin: true });
  if (!auth.ok) return auth.response;
  let body: {
    displayName?: string;
    staleThresholdMinutes?: number;
    autocastStaleMinutes?: number;
    alertsEnabled?: boolean;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return jsonResponse({ error: "invalid_json" }, 400);
  }
  const nowIso = new Date().toISOString();
  await ensureTenantSpace(
    env,
    {
      tenantSub: auth.session.sub,
      tenantEmail: auth.session.email,
      displayName: body.displayName,
      staleThresholdMinutes: body.staleThresholdMinutes,
      autocastStaleMinutes: body.autocastStaleMinutes,
      alertsEnabled: body.alertsEnabled,
    },
    nowIso,
  );
  invalidateStatusCache(env.DB);
  const space = await buildTenantSpaceView(env, auth.session, nowIso);
  return jsonResponse({ ok: true, space });
}

export async function handleCreateTenantToken(request: Request, env: Env): Promise<Response> {
  const auth = await requireTenantSession(request, env, { sameOrigin: true });
  if (!auth.ok) return auth.response;
  let body: { label?: string; scopes?: string[] | string } = {};
  try {
    body = (await request.json().catch(() => ({}))) as typeof body;
  } catch {
    body = {};
  }
  const nowIso = new Date().toISOString();
  const created = await createTenantIngestToken(
    env,
    {
      tenantSub: auth.session.sub,
      tenantEmail: auth.session.email,
      label: body.label,
      scopes: body.scopes,
    },
    nowIso,
  );
  const space = await buildTenantSpaceView(env, auth.session, nowIso);
  return jsonResponse({
    ok: true,
    token: created.token,
    tokenInfo: created.info,
    space,
  });
}

export async function handleDeleteTenantToken(request: Request, env: Env): Promise<Response> {
  const auth = await requireTenantSession(request, env, { sameOrigin: true });
  if (!auth.ok) return auth.response;
  const url = new URL(request.url);
  let tokenId = url.searchParams.get("id")?.trim() ?? "";
  if (!tokenId) {
    const body = (await request.json().catch(() => ({}))) as { id?: string };
    tokenId = String(body.id ?? "").trim();
  }
  if (!tokenId) {
    return jsonResponse({ error: "missing_token_id" }, 400);
  }
  const deleted = await revokeTenantIngestToken(env.DB, auth.session.sub, tokenId);
  const space = await buildTenantSpaceView(env, auth.session, new Date().toISOString());
  return jsonResponse({ ok: true, deleted, space });
}

export async function handlePutTenantTopology(request: Request, env: Env): Promise<Response> {
  const auth = await requireTenantSession(request, env, { sameOrigin: true });
  if (!auth.ok) return auth.response;
  let body: { topologyConfig?: PrivateTopologyOverride | null };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return jsonResponse({ error: "invalid_json" }, 400);
  }
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  await ensureTenantSpace(
    env,
    { tenantSub: auth.session.sub, tenantEmail: auth.session.email },
    nowIso,
  );
  if (body.topologyConfig === null) {
    await env.DB.prepare(
      `DELETE FROM tenant_vault_entries WHERE tenant_sub = ?1 AND entry_key = 'home_infra:topology'`,
    )
      .bind(auth.session.sub)
      .run();
    return jsonResponse({ ok: true, cleared: true });
  }
  if (!body.topologyConfig || typeof body.topologyConfig !== "object") {
    return jsonResponse({ error: "invalid_topology_config" }, 400);
  }
  const storageMode = await setTenantVaultEntry(
    env,
    auth.session.sub,
    "home_infra:topology",
    body.topologyConfig,
    TENANT_TOPOLOGY_TTL_SEC,
    nowMs,
  );
  return jsonResponse({ ok: true, storageMode });
}
