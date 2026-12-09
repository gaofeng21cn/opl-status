import {
  bindOplCloudPushAccount,
  resolveAlertChannelStatus,
  getAlertSettings,
  listAlertDeliveries,
  normalizeAlertSettings,
  redactAlertSettingsForClient,
  saveAlertSettings,
  sendTestAlert,
  syncBoundOplCloudPushDevices,
  unbindOplCloudPushAccount,
  upsertPushBindTarget,
} from "../alerts/dispatcher.ts";
import { getSessionOidcAccessToken, randomToken, sha256Hex } from "../auth/oidc.ts";
import { CAPABILITIES_CONFIG, INSTANCE_CONFIG } from "../catalog.ts";
import { getKvCache, setKvCache } from "../storage.ts";
import type { Env, UserSession } from "../types.ts";
import { jsonResponse, parsePushDeviceCredentials, requireAdminSession } from "./http.ts";

interface QrBindChallengeRecord {
  pollKey: string;
  createdBy: string;
  createdAt: string;
}

interface QrBindStatusRecord {
  status: "pending" | "completed";
  deviceName?: string;
  expiresAt?: string;
  completedAt?: string;
}

function buildSuggestedEmail(session: UserSession): {
  email: string;
  verified: boolean;
  source: "oidc_notification_email";
} | null {
  if (!session.notificationEmailVerified || !session.notificationEmail) return null;
  return {
    email: session.notificationEmail,
    verified: true,
    source: "oidc_notification_email",
  };
}

export async function handleGetAdminAlerts(request: Request, env: Env): Promise<Response> {
  const auth = await requireAdminSession(request, env);
  if (!auth.ok) return auth.response;
  const { session } = auth;
  const [settings, deliveries] = await Promise.all([
    getAlertSettings(env),
    listAlertDeliveries(env.DB, 30),
  ]);
  return jsonResponse({
    settings: redactAlertSettingsForClient(settings),
    channels: await resolveAlertChannelStatus(env, settings),
    deliveries,
    suggestedEmail: buildSuggestedEmail(session),
  });
}

export async function handlePutAdminAlerts(request: Request, env: Env): Promise<Response> {
  const auth = await requireAdminSession(request, env, { sameOrigin: true });
  if (!auth.ok) return auth.response;
  const { session } = auth;

  let rawBody: Record<string, unknown>;
  try {
    rawBody = (await request.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: "invalid_json" }, 400);
  }

  const existing = await getAlertSettings(env);
  const webhookIn = (rawBody.webhook && typeof rawBody.webhook === "object"
    ? { ...(rawBody.webhook as Record<string, unknown>) }
    : undefined) as Record<string, unknown> | undefined;
  if (webhookIn && !webhookIn.clearUrl && (!webhookIn.url || String(webhookIn.url).trim() === "")) {
    webhookIn.url = existing.webhook.url;
  }

  const mergedInput = webhookIn ? { ...rawBody, webhook: webhookIn } : rawBody;
  const nextSettings = normalizeAlertSettings(mergedInput, existing);
  const nowIso = new Date().toISOString();
  await saveAlertSettings(env, nextSettings, session.email, nowIso);

  return jsonResponse({
    ok: true,
    settings: redactAlertSettingsForClient(nextSettings),
    channels: await resolveAlertChannelStatus(env, nextSettings),
    suggestedEmail: buildSuggestedEmail(session),
  });
}

export async function handleBindOplCloudPushAccount(request: Request, env: Env): Promise<Response> {
  const auth = await requireAdminSession(request, env, { sameOrigin: true });
  if (!auth.ok) return auth.response;
  const { session } = auth;

  let body: { email?: string } = {};
  try {
    body = (await request.json()) as { email?: string };
  } catch {
    body = {};
  }
  const targetEmail = (body.email ?? session.email).trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmail)) {
    return jsonResponse({ error: "invalid_email" }, 400);
  }
  const oidcToken = await getSessionOidcAccessToken(request, env);
  const res = await bindOplCloudPushAccount(env, oidcToken, targetEmail, session.email, new Date().toISOString());
  const needsOidcRefresh =
    !oidcToken || Boolean(res.warning && res.warning.includes("登录令牌已过期"));
  return jsonResponse({
    ok: true,
    syncedCount: res.syncedCount,
    needsOidcRefresh,
    ...(res.warning ? { warning: res.warning } : {}),
    settings: redactAlertSettingsForClient(res.settings),
    channels: await resolveAlertChannelStatus(env, res.settings),
  });
}

export async function handleSyncOplCloudPushDevices(request: Request, env: Env): Promise<Response> {
  const auth = await requireAdminSession(request, env, { sameOrigin: true });
  if (!auth.ok) return auth.response;
  const { session } = auth;

  const oidcToken = await getSessionOidcAccessToken(request, env);
  if (!oidcToken) {
    return jsonResponse(
      {
        error: "missing_oidc_token",
        needsOidcRefresh: true,
        message: "正在刷新 OPL Cloud 同步令牌…",
      },
      409,
    );
  }
  const res = await syncBoundOplCloudPushDevices(env, oidcToken, session.email, new Date().toISOString());
  const needsOidcRefresh = res.warnings.some((w) => w.includes("登录令牌已过期"));
  return jsonResponse({
    ok: true,
    syncedAccounts: res.syncedAccounts,
    totalSyncedDevices: res.totalSyncedDevices,
    needsOidcRefresh,
    warnings: res.warnings,
    settings: redactAlertSettingsForClient(res.settings),
    channels: await resolveAlertChannelStatus(env, res.settings),
  });
}

export async function handleUnbindOplCloudPushAccount(request: Request, env: Env): Promise<Response> {
  const auth = await requireAdminSession(request, env, { sameOrigin: true });
  if (!auth.ok) return auth.response;
  const { session } = auth;

  let body: { email?: string };
  try {
    body = (await request.json()) as { email?: string };
  } catch {
    return jsonResponse({ error: "invalid_json" }, 400);
  }
  const email = (body.email ?? "").trim().toLowerCase();
  if (!email) {
    return jsonResponse({ error: "missing_email" }, 400);
  }
  const nextSettings = await unbindOplCloudPushAccount(env, email, session.email, new Date().toISOString());
  return jsonResponse({
    ok: true,
    settings: redactAlertSettingsForClient(nextSettings),
    channels: await resolveAlertChannelStatus(env, nextSettings),
  });
}

export async function handleCreateQrPushBind(request: Request, env: Env): Promise<Response> {
  const auth = await requireAdminSession(request, env, { sameOrigin: true });
  if (!auth.ok) return auth.response;
  const { session } = auth;

  const rawToken = randomToken(32);
  const tokenHash = await sha256Hex(rawToken);
  const pollKey = randomToken(16);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const ttlSeconds = 300;
  const expiresAt = new Date(nowMs + ttlSeconds * 1000).toISOString();

  await Promise.all([
    setKvCache(
      env.DB,
      `pushbind:${tokenHash}`,
      { pollKey, createdBy: session.email, createdAt: nowIso } satisfies QrBindChallengeRecord,
      ttlSeconds,
      nowMs,
    ),
    setKvCache(
      env.DB,
      `pushbind_status:${pollKey}`,
      { status: "pending", expiresAt } satisfies QrBindStatusRecord,
      ttlSeconds,
      nowMs,
    ),
  ]);

  const pushCfg = CAPABILITIES_CONFIG.alertChannels.encryptedPush;
  const completeUrl = `${env.APP_ORIGIN.replace(/\/$/, "")}/api/push-bind/complete`;
  const uri = `${pushCfg.uriScheme}://push-bind?endpoint=${encodeURIComponent(completeUrl)}&token=${encodeURIComponent(rawToken)}&label=${encodeURIComponent(pushCfg.bindLabel)}`;
  return jsonResponse({ ok: true, pollKey, uri, expiresAt });
}

export async function handleGetQrPushBindStatus(request: Request, env: Env): Promise<Response> {
  const auth = await requireAdminSession(request, env);
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const pollKey = (url.searchParams.get("key") ?? "").trim();
  if (!pollKey || pollKey.length > 64) {
    return jsonResponse({ error: "invalid_poll_key" }, 400);
  }
  const st = await getKvCache<QrBindStatusRecord>(env.DB, `pushbind_status:${pollKey}`);
  if (!st) {
    return jsonResponse({ status: "expired" });
  }
  return jsonResponse(st);
}

export async function handleCompleteQrPushBind(request: Request, env: Env): Promise<Response> {
  let body: {
    token?: string;
    deviceId?: string;
    name?: string;
    apnsToken?: string;
    publicKey?: string;
    sandbox?: boolean;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return jsonResponse({ error: "invalid_json" }, 400);
  }

  const rawToken = String(body.token ?? "").trim();
  if (!rawToken || rawToken.length < 16) {
    return jsonResponse({ error: "invalid_bind_token" }, 401);
  }
  const parsedCreds = parsePushDeviceCredentials(body.apnsToken, body.publicKey);
  if (!parsedCreds.ok) return parsedCreds.response;
  const { apnsToken, publicKey } = parsedCreds;

  const nowIso = new Date().toISOString();
  const tokenHash = await sha256Hex(rawToken);
  const cacheKey = `pushbind:${tokenHash}`;
  const challenge = await getKvCache<QrBindChallengeRecord>(env.DB, cacheKey, nowIso);
  if (!challenge) {
    return jsonResponse({ error: "bind_token_expired_or_invalid" }, 401);
  }
  // Atomically consume the single-use challenge before mutating alert_settings
  const delRes = await env.DB.prepare(`DELETE FROM kv_cache WHERE cache_key = ?1`).bind(cacheKey).run();
  if (Number(delRes.meta?.changes ?? 0) !== 1) {
    return jsonResponse({ error: "bind_token_already_consumed" }, 409);
  }

  const pushCfg = CAPABILITIES_CONFIG.alertChannels.encryptedPush;
  const cleanDeviceId = String(body.deviceId ?? "")
    .trim()
    .replace(/[^0-9A-Za-z._-]/g, "")
    .slice(0, 64);
  const targetId = `qr-${cleanDeviceId || apnsToken.slice(0, 8)}`;
  const deviceName =
    String(body.name ?? pushCfg.deviceDefaultName).trim().slice(0, 60) || pushCfg.deviceDefaultName;

  await upsertPushBindTarget(
    env,
    {
      id: targetId,
      name: deviceName,
      apnsToken,
      publicKey,
      sandbox: Boolean(body.sandbox),
      source: "qr_bind",
    },
    `qr:${challenge.createdBy}`,
    nowIso,
  );
  await setKvCache(
    env.DB,
    `pushbind_status:${challenge.pollKey}`,
    { status: "completed", deviceName, completedAt: nowIso } satisfies QrBindStatusRecord,
    120,
  );

  return jsonResponse({ ok: true, id: targetId, deviceName, label: pushCfg.bindLabel });
}

export async function handleTestAdminAlerts(request: Request, env: Env): Promise<Response> {
  const auth = await requireAdminSession(request, env, { sameOrigin: true });
  if (!auth.ok) return auth.response;
  const { session } = auth;

  let body: { channel?: string } = {};
  try {
    body = (await request.json()) as { channel?: string };
  } catch {
    body = {};
  }
  const channel =
    body.channel === "email" || body.channel === "opl_link_push" || body.channel === "webhook"
      ? body.channel
      : "all";
  const nowIso = new Date().toISOString();
  const results = await sendTestAlert(env, channel, session.email, nowIso);
  const deliveries = await listAlertDeliveries(env.DB, 30);
  return jsonResponse({ ok: true, results, deliveries });
}
