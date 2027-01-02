import deployConfig from "../../config/deploy.config.json" with { type: "json" };
import { base64UrlEncode, isAuthorizedAdmin, isHomeInfraOwner } from "../auth/oidc.ts";
import { CAPABILITIES_CONFIG, INSTANCE_CONFIG, SERVICES } from "../catalog.ts";
import {
  canFederateToEdge,
  federateApnsViaEdge,
  federateEmailViaEdge,
  probeEdgeCapabilities,
} from "../edge/federation.ts";
import { pemPrivateKeyToDer } from "../collectors/gcp.ts";
import { deleteKvCache, getKvCache, setKvCache } from "../storage.ts";
import type {
  AlertChannelStatus,
  AlertDeliveryRecord,
  AlertSettings,
  Env,
  IncidentTransition,
  OplLinkBoundAccount,
  OplLinkPushTarget,
  ServiceTier,
} from "../types.ts";
import { decodeBase64Flexible, encodeBase64UrlNoPad, sealOplLinkPush } from "./hpke.ts";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const NOTIFIED_INCIDENT_TTL_SEC = 30 * 86_400;

export function defaultAlertSettings(env: Env): AlertSettings {
  const brandEmailMinTier = (INSTANCE_CONFIG.brand as { defaultEmailMinTier?: ServiceTier }).defaultEmailMinTier;
  const emailMinTier: ServiceTier | undefined =
    brandEmailMinTier === "p0" || brandEmailMinTier === "p1" || brandEmailMinTier === "p2"
      ? brandEmailMinTier
      : undefined;
  return {
    enabled: true,
    minTier: "p1",
    notifyOnDegraded: false,
    notifyOnRecovery: true,
    cooldownMinutes: 60,
    email: {
      enabled: false,
      fromAddress: env.ALERT_EMAIL_FROM?.trim() || INSTANCE_CONFIG.brand.defaultAlertFromAddress,
      fromName: INSTANCE_CONFIG.brand.defaultAlertFromName,
      recipients: [],
      ...(emailMinTier ? { minTier: emailMinTier } : {}),
    },
    oplLinkPush: {
      enabled: true,
      boundAccounts: [],
      targets: [],
    },
    webhook: {
      enabled: false,
      url: "",
    },
  };
}

function tierRank(tier: ServiceTier): number {
  if (tier === "p0") return 0;
  if (tier === "p1") return 1;
  return 2;
}

export function normalizeAlertSettings(raw: unknown, fallback: AlertSettings): AlertSettings {
  if (!raw || typeof raw !== "object") return fallback;
  const obj = raw as Record<string, unknown>;
  const minTier: ServiceTier =
    obj.minTier === "p0" || obj.minTier === "p1" || obj.minTier === "p2" ? obj.minTier : fallback.minTier;
  const cooldownRaw = Number(obj.cooldownMinutes);
  const cooldownMinutes =
    Number.isFinite(cooldownRaw) && cooldownRaw >= 5 && cooldownRaw <= 1440
      ? Math.round(cooldownRaw)
      : fallback.cooldownMinutes;

  const emailRaw = (obj.email && typeof obj.email === "object" ? obj.email : {}) as Record<string, unknown>;
  const recipients = Array.isArray(emailRaw.recipients)
    ? emailRaw.recipients
        .map((x) => String(x).trim().toLowerCase())
        .filter((x) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x))
    : fallback.email.recipients;

  const fromAddressRaw = typeof emailRaw.fromAddress === "string" ? emailRaw.fromAddress.trim() : "";
  const fromAddress = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fromAddressRaw)
    ? fromAddressRaw
    : fallback.email.fromAddress;
  const emailMinTier: ServiceTier | undefined =
    emailRaw.minTier === "p0" || emailRaw.minTier === "p1" || emailRaw.minTier === "p2"
      ? emailRaw.minTier
      : fallback.email.minTier;

  const pushRaw = (obj.oplLinkPush && typeof obj.oplLinkPush === "object"
    ? obj.oplLinkPush
    : {}) as Record<string, unknown>;

  const boundAccounts: OplLinkBoundAccount[] = [];
  if (Array.isArray(pushRaw.boundAccounts)) {
    const existingAccountByEmail = new Map(
      fallback.oplLinkPush.boundAccounts.map((a) => [a.email.toLowerCase(), a]),
    );
    const seenEmails = new Set<string>();
    for (const item of pushRaw.boundAccounts) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const email = String(rec.email ?? "").trim().toLowerCase();
      if (!EMAIL_PATTERN.test(email) || seenEmails.has(email)) continue;
      seenEmails.add(email);
      const prev = existingAccountByEmail.get(email);
      boundAccounts.push({
        email,
        actorId: typeof rec.actorId === "string" && rec.actorId.trim() ? rec.actorId.trim() : prev?.actorId,
        lastSyncedAt: rec.lastSyncedAt !== undefined ? (rec.lastSyncedAt as string | null) : prev?.lastSyncedAt ?? null,
        deviceCount: typeof rec.deviceCount === "number" ? rec.deviceCount : prev?.deviceCount,
        lastError: rec.lastError !== undefined ? (rec.lastError as string | null) : prev?.lastError ?? null,
      });
    }
  } else {
    boundAccounts.push(...fallback.oplLinkPush.boundAccounts);
  }

  const targets: OplLinkPushTarget[] = [];
  if (Array.isArray(pushRaw.targets)) {
    const existingById = new Map(fallback.oplLinkPush.targets.map((t) => [t.id, t]));
    for (const item of pushRaw.targets) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const id = String(rec.id ?? "").trim() || `ios-${targets.length + 1}`;
      const existing = existingById.get(id);
      const tokenInput = typeof rec.apnsToken === "string" ? rec.apnsToken.trim() : "";
      const keyInput = typeof rec.publicKey === "string" ? rec.publicKey.trim() : "";
      const apnsToken =
        tokenInput && !tokenInput.includes("*") ? tokenInput : existing?.apnsToken ?? "";
      const publicKey =
        keyInput && !keyInput.includes("*") ? keyInput : existing?.publicKey ?? "";
      if (!/^(?:[0-9a-fA-F]{2}){16,256}$/.test(apnsToken)) continue;
      try {
        if (decodeBase64Flexible(publicKey).byteLength !== 32) continue;
      } catch {
        continue;
      }
      const rawSource = rec.source ?? existing?.source;
      const source: OplLinkPushTarget["source"] =
        rawSource === "opl_cloud" || rawSource === "qr_bind" || rawSource === "manual" || rawSource === "ingest"
          ? rawSource
          : "manual";
      const rawAccountEmail =
        typeof rec.accountEmail === "string" && rec.accountEmail.trim()
          ? rec.accountEmail.trim().toLowerCase()
          : existing?.accountEmail;
      targets.push({
        id,
        name: String(rec.name ?? "iPhone").trim().slice(0, 60) || "iPhone",
        apnsToken: apnsToken.toLowerCase(),
        publicKey,
        sandbox: Boolean(rec.sandbox),
        enabled: rec.enabled !== false,
        updatedAt: typeof rec.updatedAt === "string" ? rec.updatedAt : existing?.updatedAt,
        source,
        ...(rawAccountEmail ? { accountEmail: rawAccountEmail } : {}),
      });
    }
  } else {
    targets.push(...fallback.oplLinkPush.targets);
  }

  const webhookRaw = (obj.webhook && typeof obj.webhook === "object" ? obj.webhook : {}) as Record<string, unknown>;
  const webhookUrl =
    typeof webhookRaw.url === "string"
      ? webhookRaw.url.trim()
      : fallback.webhook.url;

  return {
    enabled: obj.enabled !== undefined ? Boolean(obj.enabled) : fallback.enabled,
    minTier,
    notifyOnDegraded:
      obj.notifyOnDegraded !== undefined ? Boolean(obj.notifyOnDegraded) : fallback.notifyOnDegraded,
    notifyOnRecovery:
      obj.notifyOnRecovery !== undefined ? Boolean(obj.notifyOnRecovery) : fallback.notifyOnRecovery,
    cooldownMinutes,
    email: {
      enabled: emailRaw.enabled !== undefined ? Boolean(emailRaw.enabled) : fallback.email.enabled,
      fromAddress,
      fromName:
        typeof emailRaw.fromName === "string" && emailRaw.fromName.trim()
          ? emailRaw.fromName.trim().slice(0, 80)
          : fallback.email.fromName,
      recipients: [...new Set(recipients)],
      ...(emailMinTier ? { minTier: emailMinTier } : {}),
    },
    oplLinkPush: {
      enabled: pushRaw.enabled !== undefined ? Boolean(pushRaw.enabled) : fallback.oplLinkPush.enabled,
      boundAccounts,
      targets,
    },
    webhook: {
      enabled: webhookRaw.enabled !== undefined ? Boolean(webhookRaw.enabled) : fallback.webhook.enabled,
      url: webhookUrl.startsWith("https://") || webhookUrl === "" ? webhookUrl : fallback.webhook.url,
    },
  };
}

export async function getAlertSettings(env: Env): Promise<AlertSettings> {
  const defaults = defaultAlertSettings(env);
  const row = await env.DB
    .prepare(`SELECT config_json FROM alert_settings WHERE id = 1`)
    .first<{ config_json: string }>();
  if (!row) return defaults;
  try {
    return normalizeAlertSettings(JSON.parse(row.config_json), defaults);
  } catch {
    return defaults;
  }
}

export async function saveAlertSettings(
  env: Env,
  settings: AlertSettings,
  updatedBy: string,
  nowIso: string,
): Promise<void> {
  await env.DB
    .prepare(
      `INSERT INTO alert_settings (id, updated_at, updated_by, config_json)
       VALUES (1, ?1, ?2, ?3)
       ON CONFLICT(id) DO UPDATE SET
         updated_at = excluded.updated_at,
         updated_by = excluded.updated_by,
         config_json = excluded.config_json`,
    )
    .bind(nowIso, updatedBy, JSON.stringify(settings))
    .run();
}

export function redactAlertSettingsForClient(settings: AlertSettings): {
  enabled: boolean;
  minTier: ServiceTier;
  notifyOnDegraded: boolean;
  notifyOnRecovery: boolean;
  cooldownMinutes: number;
  email: AlertSettings["email"];
  oplLinkPush: {
    enabled: boolean;
    boundAccounts: OplLinkBoundAccount[];
    targets: Array<{
      id: string;
      name: string;
      tokenPreview: string;
      publicKeyPreview: string;
      sandbox: boolean;
      enabled: boolean;
      updatedAt?: string;
      source?: "opl_cloud" | "qr_bind" | "manual" | "ingest";
      accountEmail?: string;
    }>;
  };
  webhook: {
    enabled: boolean;
    hasUrl: boolean;
    urlPreview: string;
  };
} {
  const maskMid = (s: string) => (s.length <= 12 ? "****" : `${s.slice(0, 6)}...${s.slice(-4)}`);
  let urlPreview = "";
  if (settings.webhook.url) {
    try {
      const u = new URL(settings.webhook.url);
      urlPreview = `${u.origin}/***${settings.webhook.url.slice(-6)}`;
    } catch {
      urlPreview = "***";
    }
  }
  return {
    enabled: settings.enabled,
    minTier: settings.minTier,
    notifyOnDegraded: settings.notifyOnDegraded,
    notifyOnRecovery: settings.notifyOnRecovery,
    cooldownMinutes: settings.cooldownMinutes,
    email: settings.email,
    oplLinkPush: {
      enabled: settings.oplLinkPush.enabled,
      boundAccounts: settings.oplLinkPush.boundAccounts,
      targets: settings.oplLinkPush.targets.map((t) => ({
        id: t.id,
        name: t.name,
        tokenPreview: maskMid(t.apnsToken),
        publicKeyPreview: maskMid(t.publicKey),
        sandbox: t.sandbox,
        enabled: t.enabled,
        updatedAt: t.updatedAt,
        source: t.source ?? "manual",
        ...(t.accountEmail ? { accountEmail: t.accountEmail } : {}),
      })),
    },
    webhook: {
      enabled: settings.webhook.enabled,
      hasUrl: Boolean(settings.webhook.url),
      urlPreview,
    },
  };
}

export async function recordAlertDelivery(
  db: D1Database,
  rec: Omit<AlertDeliveryRecord, "id">,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO alert_deliveries (created_at, event_type, service_id, channel, target_summary, status, detail)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
    )
    .bind(rec.createdAt, rec.eventType, rec.serviceId, rec.channel, rec.targetSummary, rec.status, rec.detail.slice(0, 300))
    .run();
}

export async function listAlertDeliveries(db: D1Database, limit = 30): Promise<AlertDeliveryRecord[]> {
  const rows = await db
    .prepare(
      `SELECT id, created_at, event_type, service_id, channel, target_summary, status, detail
       FROM alert_deliveries ORDER BY id DESC LIMIT ?1`,
    )
    .bind(limit)
    .all<{
      id: number;
      created_at: string;
      event_type: "incident_open" | "incident_resolved" | "test";
      service_id: string | null;
      channel: "email" | "opl_link_push" | "webhook";
      target_summary: string;
      status: "sent" | "partial" | "failed" | "skipped";
      detail: string | null;
    }>();

  return (rows.results ?? []).map((r) => ({
    id: r.id,
    createdAt: r.created_at,
    eventType: r.event_type,
    serviceId: r.service_id,
    channel: r.channel,
    targetSummary: r.target_summary,
    status: r.status,
    detail: r.detail ?? "",
  }));
}

export type EmailProviderKind = AlertChannelStatus["email"]["provider"];

export function getLocalEmailProvider(env: Env): EmailProviderKind {
  const hasSendEmailBinding = Boolean(env.ALERT_EMAIL && typeof env.ALERT_EMAIL.send === "function");
  const hasResendKey = Boolean(env.ALERT_EMAIL_API_KEY?.trim());
  if (hasSendEmailBinding && hasResendKey) return "cloudflare_with_resend_fallback";
  if (hasSendEmailBinding) return "cloudflare_send_email";
  if (hasResendKey) return "resend";
  return "unconfigured";
}

export function hasLocalApnsCredentials(env: Env): boolean {
  return Boolean(
    env.APNS_TEAM_ID?.trim() &&
      env.APNS_KEY_ID?.trim() &&
      env.APNS_PRIVATE_KEY?.trim() &&
      env.APNS_BUNDLE_ID?.trim(),
  );
}

export async function resolveEmailProvider(env: Env): Promise<EmailProviderKind> {
  const local = getLocalEmailProvider(env);
  if (local !== "unconfigured") return local;
  const edgeCaps = await probeEdgeCapabilities(env);
  return edgeCaps?.emailProvider ?? "unconfigured";
}

export function getAlertChannelStatus(
  env: Env,
  settings: AlertSettings,
  resolvedEmailProvider?: EmailProviderKind,
  resolvedApnsConfigured?: boolean,
): AlertChannelStatus {
  const emailProvider = resolvedEmailProvider ?? getLocalEmailProvider(env);
  const apnsConfigured = resolvedApnsConfigured ?? hasLocalApnsCredentials(env);
  const enabledTargets = settings.oplLinkPush.targets.filter((t) => t.enabled);

  const emailConfigured = settings.email.enabled && settings.email.recipients.length > 0;
  return {
    email: {
      ready: emailProvider !== "unconfigured" && emailConfigured,
      provider: emailProvider,
      detail:
        emailProvider === "unconfigured"
          ? env.RUNTIME_KIND === "gcp-cloud-run"
            ? "需配置 ALERT_EMAIL_API_KEY (Resend) 或启用 Cloudflare 边缘发信网关"
            : "需绑定 Cloudflare Email Service (send_email) 或配置 ALERT_EMAIL_API_KEY"
          : !settings.email.enabled
            ? "未启用邮件通知；勾选启用并填入收件邮箱即可生效"
            : settings.email.recipients.length === 0
              ? "已启用邮件通知，请填写至少 1 个收件邮箱"
              : emailProvider === "cloudflare_with_resend_fallback"
                ? `Cloudflare Email Service + Resend 自动回退已就绪（发件域名 ${settings.email.fromAddress.split("@")[1] ?? INSTANCE_CONFIG.brand.defaultAlertFromAddress.split("@")[1] ?? "example.com"}）`
                : emailProvider === "cloudflare_send_email"
                  ? `Cloudflare Email Service 已就绪（发件域名 ${settings.email.fromAddress.split("@")[1] ?? INSTANCE_CONFIG.brand.defaultAlertFromAddress.split("@")[1] ?? "example.com"} · 免费版须使用 Cloudflare 已验证收件邮箱）`
                  : "Resend HTTPS API 已配置",
    },
    oplLinkPush: {
      ready: apnsConfigured && enabledTargets.length > 0,
      apnsConfigured,
      targetCount: settings.oplLinkPush.targets.length,
      enabledTargetCount: enabledTargets.length,
      detail: !apnsConfigured
        ? "缺少 Worker APNs 密钥（APNS_TEAM_ID / KEY_ID / PRIVATE_KEY / BUNDLE_ID）"
        : enabledTargets.length === 0
          ? "APNs 凭据已就绪，可绑定 OPL Cloud 账号或用 OPL Link 手机端扫码完成设备配置"
          : `APNs 凭据已就绪 · ${enabledTargets.length} 台设备已启用端到端加密推送`,
    },
    webhook: {
      ready: Boolean(settings.webhook.enabled && settings.webhook.url),
      detail: settings.webhook.url ? "已配置飞书 / 通用 HTTPS Webhook" : "未填写 Webhook URL（可选）",
    },
  };
}

export async function resolveAlertChannelStatus(
  env: Env,
  settings: AlertSettings,
): Promise<AlertChannelStatus> {
  const localEmail = getLocalEmailProvider(env);
  const localApns = hasLocalApnsCredentials(env);
  if (localEmail !== "unconfigured" && localApns) {
    return getAlertChannelStatus(env, settings, localEmail, true);
  }
  const edgeCaps = await probeEdgeCapabilities(env);
  const effectiveEmail = localEmail !== "unconfigured" ? localEmail : (edgeCaps?.emailProvider ?? "unconfigured");
  const effectiveApns = localApns || Boolean(edgeCaps?.apnsConfigured);
  return getAlertChannelStatus(env, settings, effectiveEmail, effectiveApns);
}

export interface AlertMessageContent {
  eventType: "incident_open" | "incident_resolved" | "test";
  serviceId: string | null;
  title: string;
  subject: string;
  bodyText: string;
  bodyHtml: string;
  replyTo?: string;
  headers?: Record<string, string>;
}

function wrapTransactionalEmailHtml(title: string, innerHtml: string): string {
  return [
    "<!DOCTYPE html>",
    '<html lang="zh-CN">',
    "<head>",
    '<meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width,initial-scale=1" />',
    `<title>${escapeHtml(title)}</title>`,
    "</head>",
    '<body style="margin:0;padding:16px;background:#ffffff;color:#0f172a">',
    innerHtml,
    "</body>",
    "</html>",
  ].join("");
}

function buildAlertContent(
  transition: IncidentTransition,
  appOrigin = deployConfig.appOrigin,
  opts?: {
    fromAddress?: string;
    threadRef?: string;
    uniqueEventRef?: string;
  },
): AlertMessageContent {
  const dashboardUrl = `${(appOrigin.trim() || deployConfig.appOrigin).replace(/\/$/, "")}/`;
  const isOpen = transition.eventType === "incident_open";
  const tierTag = transition.tier.toUpperCase();
  const bindLabel = CAPABILITIES_CONFIG.alertChannels.encryptedPush.bindLabel;
  const subject = isOpen
    ? `${bindLabel} 状态通知：${transition.serviceName} (${tierTag}) 服务中断`
    : `Re: ${bindLabel} 状态通知：${transition.serviceName} (${tierTag}) 服务已恢复`;
  const title = isOpen
    ? `${transition.serviceName} (${tierTag}) 服务中断`
    : `${transition.serviceName} (${tierTag}) 服务已恢复`;
  const bodyText = [
    `${title}`,
    `时间：${transition.occurredAt}`,
    `区域：${transition.region.toUpperCase()} · 优先级：${tierTag}`,
    `详情：${transition.summary}`,
    `探测状态：${transition.statusCode || "无响应"} (${transition.latencyMs} ms)`,
    `状态看板：${dashboardUrl}`,
  ].join("\n");

  const accent = isOpen ? "#dc2626" : "#10b981";
  const cardHtml = `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;max-width:560px;margin:0 auto;padding:20px;color:#0f172a;border:1px solid #e2e8f0;border-radius:10px">
      <div style="border-left:4px solid ${accent};padding:10px 14px;background:#f8fafc;border-radius:6px">
        <h2 style="margin:0 0 6px;font-size:16px;line-height:1.4">${escapeHtml(title)}</h2>
        <p style="margin:0;color:#475569;font-size:13px;line-height:1.5">${escapeHtml(transition.summary)}</p>
      </div>
      <ul style="margin:14px 0;padding-left:18px;font-size:13px;color:#334155;line-height:1.7">
        <li>优先级：<strong>${tierTag}</strong> · 区域：${escapeHtml(transition.region.toUpperCase())}</li>
        <li>记录时间：${escapeHtml(transition.occurredAt)}</li>
        <li>探测状态：${transition.statusCode || "无响应"} (${transition.latencyMs} ms)</li>
      </ul>
      <p style="margin:12px 0 0;font-size:12px;color:#64748b">查看服务状态看板：<a href="${escapeHtml(dashboardUrl)}" style="color:#0f62fe;text-decoration:none">${escapeHtml(dashboardUrl)}</a></p>
    </div>
  `.trim();

  const headers: Record<string, string> = {};
  if (opts?.uniqueEventRef) {
    headers["X-Entity-Ref-ID"] = opts.uniqueEventRef;
  }
  if (opts?.threadRef) {
    headers["References"] = opts.threadRef;
    if (!isOpen) {
      headers["In-Reply-To"] = opts.threadRef;
    }
  }
  const replyTo =
    opts?.fromAddress && EMAIL_PATTERN.test(opts.fromAddress.trim())
      ? opts.fromAddress.trim()
      : undefined;

  return {
    eventType: transition.eventType,
    serviceId: transition.serviceId,
    title,
    subject,
    bodyText,
    bodyHtml: wrapTransactionalEmailHtml(title, cardHtml),
    ...(replyTo ? { replyTo } : {}),
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
  };
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

async function createApnsJwt(env: Env, nowSec = Math.floor(Date.now() / 1000)): Promise<string> {
  const teamId = env.APNS_TEAM_ID?.trim();
  const keyId = env.APNS_KEY_ID?.trim();
  const pem = env.APNS_PRIVATE_KEY?.trim()?.replace(/\\n/g, "\n");
  if (!teamId || !keyId || !pem) {
    throw new Error("APNs signing secrets incomplete");
  }
  const der = pemPrivateKeyToDer(pem);
  const signingKey = await crypto.subtle.importKey(
    "pkcs8",
    der,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const enc = new TextEncoder();
  const header = base64UrlEncode(enc.encode(JSON.stringify({ alg: "ES256", kid: keyId })));
  const claims = base64UrlEncode(enc.encode(JSON.stringify({ iss: teamId, iat: nowSec })));
  const signingInput = `${header}.${claims}`;
  const sig = new Uint8Array(
    await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, signingKey, enc.encode(signingInput)),
  );
  return `${signingInput}.${base64UrlEncode(sig)}`;
}

export function formatEmailDeliveryError(raw: string): string {
  const lower = raw.toLowerCase();
  if (
    lower.includes("destination address is not a verified address") ||
    lower.includes("allows sending only to verified addresses")
  ) {
    return "未完成 Cloudflare 收件验证（请查收验证邮件并点击确认，或在 Worker 中配置 ALERT_EMAIL_API_KEY 启用 Resend / 升级 Workers Paid）";
  }
  return raw;
}

async function sendViaResendOne(
  resendKey: string,
  settings: Pick<AlertSettings, "email">,
  rcpt: string,
  content: AlertMessageContent,
): Promise<{ ok: boolean; detail: string }> {
  try {
    const resp = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${resendKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: `${settings.email.fromName} <${settings.email.fromAddress}>`,
        to: [rcpt],
        subject: content.subject,
        text: content.bodyText,
        html: content.bodyHtml,
        ...(EMAIL_PATTERN.test(content.replyTo || settings.email.fromAddress)
          ? { reply_to: content.replyTo || settings.email.fromAddress }
          : {}),
        ...(content.headers && Object.keys(content.headers).length > 0 ? { headers: content.headers } : {}),
      }),
      signal: AbortSignal.timeout(6000),
    });
    if (!resp.ok) {
      return { ok: false, detail: `Resend HTTP ${resp.status}` };
    }
    return { ok: true, detail: "已通过 Resend 投递" };
  } catch (err) {
    return { ok: false, detail: err instanceof Error ? err.message : "Resend fetch failed" };
  }
}

export async function deliverLocalEmailChannel(
  env: Env,
  settings: Pick<AlertSettings, "email">,
  content: AlertMessageContent,
): Promise<{ status: "sent" | "partial" | "failed" | "skipped"; detail: string }> {
  const recipients = settings.email.recipients;
  if (recipients.length === 0) {
    return { status: "skipped", detail: "未设置收件邮箱" };
  }

  const resendKey = env.ALERT_EMAIL_API_KEY?.trim() ?? "";
  const hasCfBinding = Boolean(env.ALERT_EMAIL && typeof env.ALERT_EMAIL.send === "function");

  if (resendKey) {
    const perRecipient = await Promise.all(
      recipients.map(async (rcpt) => {
        const primary = await sendViaResendOne(resendKey, settings, rcpt, content);
        if (primary.ok) {
          return { rcpt, ok: true, viaFallback: false, detail: primary.detail };
        }
        if (hasCfBinding) {
          try {
            await env.ALERT_EMAIL!.send({
              from: { name: settings.email.fromName, email: settings.email.fromAddress },
              to: rcpt,
              subject: content.subject,
              text: content.bodyText,
              html: content.bodyHtml,
            });
            return { rcpt, ok: true, viaFallback: true, detail: "已通过 Cloudflare 回退投递" };
          } catch (err) {
            const rawErr = err instanceof Error ? err.message : "send_email binding failed";
            return {
              rcpt,
              ok: false,
              viaFallback: true,
              detail: `${primary.detail}；${formatEmailDeliveryError(rawErr)}`,
            };
          }
        }
        return { rcpt, ok: false, viaFallback: false, detail: primary.detail };
      }),
    );
    const okCount = perRecipient.filter((r) => r.ok).length;
    if (okCount === perRecipient.length) {
      const usedCfFallback = perRecipient.some((r) => r.viaFallback);
      return {
        status: "sent",
        detail: usedCfFallback
          ? `已全部送达（含 Cloudflare 回退）：${perRecipient.map((r) => `${r.rcpt}: ${r.detail}`).join("; ")}`
          : `Resend API 已投递至 ${recipients.join(", ")}`,
      };
    }
    const summary = perRecipient.map((r) => `${r.rcpt}: ${r.detail}`).join("; ");
    return { status: okCount > 0 ? "partial" : "failed", detail: okCount > 0 ? `部分送达 (${summary})` : summary };
  }

  if (hasCfBinding) {
    const perRecipient = await Promise.all(
      recipients.map(async (rcpt) => {
        try {
          await env.ALERT_EMAIL!.send({
            from: { name: settings.email.fromName, email: settings.email.fromAddress },
            to: rcpt,
            subject: content.subject,
            text: content.bodyText,
            html: content.bodyHtml,
          });
          return { rcpt, ok: true, detail: "已投递" };
        } catch (err) {
          const rawErr = err instanceof Error ? err.message : "send_email binding failed";
          return { rcpt, ok: false, detail: formatEmailDeliveryError(rawErr) };
        }
      }),
    );
    const okCount = perRecipient.filter((r) => r.ok).length;
    if (okCount === perRecipient.length) {
      return {
        status: "sent",
        detail: `Cloudflare Email Service 已投递至 ${recipients.join(", ")}`,
      };
    }
    const summary = perRecipient.map((r) => `${r.rcpt}: ${r.detail}`).join("; ");
    if (okCount > 0) {
      return { status: "partial", detail: `部分送达 (${summary})` };
    }
    return { status: "failed", detail: summary };
  }

  return { status: "skipped", detail: "未绑定 Cloudflare Email Service 或 Resend API Key" };
}

async function sendEmailChannel(
  env: Env,
  settings: AlertSettings,
  content: AlertMessageContent,
): Promise<{ status: "sent" | "partial" | "failed" | "skipped"; detail: string }> {
  if (settings.email.recipients.length === 0) {
    return { status: "skipped", detail: "未设置收件邮箱" };
  }
  if (getLocalEmailProvider(env) !== "unconfigured") {
    return deliverLocalEmailChannel(env, settings, content);
  }
  if (canFederateToEdge(env)) {
    return federateEmailViaEdge(env, settings.email, content);
  }
  return { status: "skipped", detail: "未绑定 Cloudflare Email Service 或 Resend API Key" };
}

export interface SealedApnsDeliveryItem {
  name: string;
  apnsToken: string;
  sandbox: boolean;
  encB64Url: string;
  ctB64Url: string;
}

export interface ApnsHttpTransportResult {
  ok: boolean;
  status: number;
  reason?: string;
}

export type ApnsHttpTransport = (
  host: string,
  apnsToken: string,
  headers: Record<string, string>,
  body: string,
  timeoutMs: number,
) => Promise<ApnsHttpTransportResult>;

function extractApnsReason(rawText: string): string | undefined {
  const trimmed = rawText.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = JSON.parse(trimmed) as { reason?: unknown };
    if (typeof parsed.reason === "string" && parsed.reason.trim()) {
      return parsed.reason.trim();
    }
  } catch {
    // Ignore non-JSON body
  }
  return undefined;
}

export async function sendApnsViaNodeHttp2(
  host: string,
  apnsToken: string,
  headers: Record<string, string>,
  body: string,
  timeoutMs = 6000,
): Promise<ApnsHttpTransportResult> {
  const http2Module = "node:" + "http2";
  const http2 = (await import(http2Module)) as typeof import("node:http2");
  const authority = host.includes("://") ? host : `https://${host}`;

  return new Promise((resolve, reject) => {
    let settled = false;
    let client: import("node:http2").ClientHttp2Session | null = null;
    let req: import("node:http2").ClientHttp2Stream | null = null;

    const finish = (err: unknown, result?: ApnsHttpTransportResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (req && !req.destroyed) {
        try {
          req.close();
        } catch {
          // ignore
        }
      }
      if (client && !client.destroyed) {
        try {
          client.close();
        } catch {
          try {
            client.destroy();
          } catch {
            // ignore
          }
        }
      }
      if (err !== null && err !== undefined) {
        reject(err instanceof Error ? err : new Error(String(err)));
      } else {
        resolve(result!);
      }
    };

    const timer = setTimeout(() => {
      finish(new Error("APNs HTTP/2 timeout"));
    }, timeoutMs);

    try {
      client = http2.connect(authority);
      client.on("error", (err) => finish(err));

      const bodyBuf = Buffer.from(body, "utf8");
      req = client.request({
        ":method": "POST",
        ":path": `/3/device/${apnsToken}`,
        ...headers,
        "content-length": String(bodyBuf.byteLength),
      });

      const chunks: Buffer[] = [];
      let status = 0;

      req.on("response", (respHeaders) => {
        const rawStatus = respHeaders[":status"];
        status = typeof rawStatus === "number" ? rawStatus : Number(rawStatus) || 500;
      });
      req.on("data", (chunk: Buffer | string) => {
        chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
      });
      req.on("end", () => {
        const rawText = Buffer.concat(chunks).toString("utf8");
        const reason = extractApnsReason(rawText);
        finish(null, {
          ok: status >= 200 && status < 300,
          status: status || 500,
          ...(reason ? { reason } : {}),
        });
      });
      req.on("error", (err) => finish(err));

      req.end(bodyBuf);
    } catch (err) {
      finish(err);
    }
  });
}

function shouldUseNodeHttp2Apns(env: Env): boolean {
  return (
    env.RUNTIME_KIND === "gcp-cloud-run" &&
    typeof process !== "undefined" &&
    Boolean(process.versions?.node)
  );
}

export async function deliverLocalApnsSealedBatch(
  env: Env,
  items: SealedApnsDeliveryItem[],
  opts?: { transport?: ApnsHttpTransport },
): Promise<{ status: "sent" | "failed" | "skipped"; targetSummary: string; detail: string }> {
  if (items.length === 0) {
    return { status: "skipped", targetSummary: "0 台设备", detail: "未启用任何 OPL Link iOS 设备" };
  }
  const bundleId = env.APNS_BUNDLE_ID?.trim();
  if (!hasLocalApnsCredentials(env) || !bundleId) {
    return { status: "skipped", targetSummary: `${items.length} 台设备`, detail: "尚未配置 APNs 密钥" };
  }

  let jwt: string;
  try {
    jwt = await createApnsJwt(env);
  } catch (err) {
    return {
      status: "failed",
      targetSummary: `${items.length} 台设备`,
      detail: err instanceof Error ? err.message : "APNs JWT sign failed",
    };
  }

  const defaultSandbox = env.APNS_SANDBOX?.trim() === "true";
  const transport: ApnsHttpTransport | null =
    opts?.transport ?? (shouldUseNodeHttp2Apns(env) ? sendApnsViaNodeHttp2 : null);

  const results = await Promise.all(
    items.map(async (item) => {
      try {
        const body = JSON.stringify({
          aps: {
            alert: { title: "OPL Link", body: "收到一条服务状态更新" },
            "mutable-content": 1,
            sound: "default",
          },
          opl: {
            v: 1,
            enc: item.encB64Url,
            ct: item.ctB64Url,
          },
        });
        const host = item.sandbox || defaultSandbox ? "api.sandbox.push.apple.com" : "api.push.apple.com";
        const headers = {
          "apns-push-type": "alert",
          "apns-topic": bundleId,
          authorization: `bearer ${jwt}`,
          "content-type": "application/json",
        };
        if (transport) {
          const res = await transport(host, item.apnsToken, headers, body, 6000);
          if (!res.ok) {
            return {
              ok: false,
              name: item.name,
              msg: `HTTP ${res.status}${res.reason ? ` (${res.reason})` : ""}`,
            };
          }
          return { ok: true, name: item.name, msg: "APNs 200" };
        }
        const resp = await fetch(`https://${host}/3/device/${item.apnsToken}`, {
          method: "POST",
          headers,
          body,
          signal: AbortSignal.timeout(6000),
        });
        if (!resp.ok) {
          const reason = extractApnsReason(await resp.text().catch(() => ""));
          return {
            ok: false,
            name: item.name,
            msg: `HTTP ${resp.status}${reason ? ` (${reason})` : ""}`,
          };
        }
        return { ok: true, name: item.name, msg: "APNs 200" };
      } catch (err) {
        return { ok: false, name: item.name, msg: err instanceof Error ? err.message : "APNs error" };
      }
    }),
  );

  const okCount = results.filter((r) => r.ok).length;
  const summary = items.map((t) => t.name).join(", ");
  const detail = results.map((r) => `${r.name}:${r.msg}`).join("; ");
  return {
    status: okCount > 0 ? "sent" : "failed",
    targetSummary: summary,
    detail,
  };
}

export async function sendOplLinkPushChannel(
  env: Env,
  targets: OplLinkPushTarget[],
  content: AlertMessageContent,
  opts?: { transport?: ApnsHttpTransport },
): Promise<{ status: "sent" | "failed" | "skipped"; targetSummary: string; detail: string }> {
  const active = targets.filter((t) => t.enabled);
  if (active.length === 0) {
    return { status: "skipped", targetSummary: "0 台设备", detail: "未启用任何 OPL Link iOS 设备" };
  }

  const localApns = hasLocalApnsCredentials(env);
  if (!localApns && !canFederateToEdge(env)) {
    return { status: "skipped", targetSummary: `${active.length} 台设备`, detail: "尚未配置 APNs 密钥" };
  }

  const sealedItems: SealedApnsDeliveryItem[] = [];
  const sealErrors: string[] = [];
  for (const target of active) {
    try {
      const recipientPub = decodeBase64Flexible(target.publicKey);
      const wirePayload = JSON.stringify({
        v: 1,
        type: "status/alert",
        hostId: "opl-status",
        threadId: `opl-status-${content.serviceId ?? "global"}`,
        title: content.title.slice(0, 120),
        body: content.bodyText.slice(0, 800),
      });
      const sealed = await sealOplLinkPush(new TextEncoder().encode(wirePayload), recipientPub);
      sealedItems.push({
        name: target.name,
        apnsToken: target.apnsToken,
        sandbox: target.sandbox,
        encB64Url: encodeBase64UrlNoPad(sealed.enc),
        ctB64Url: encodeBase64UrlNoPad(sealed.ct),
      });
    } catch (err) {
      sealErrors.push(`${target.name}:${err instanceof Error ? err.message : "HPKE seal error"}`);
    }
  }

  if (sealedItems.length === 0) {
    return {
      status: "failed",
      targetSummary: active.map((t) => t.name).join(", "),
      detail: sealErrors.join("; ") || "HPKE 加密失败",
    };
  }

  if (localApns) {
    const localRes = await deliverLocalApnsSealedBatch(env, sealedItems, opts);
    if (localRes.status === "failed" && !/HTTP [45]\d\d/.test(localRes.detail) && canFederateToEdge(env)) {
      const federatedFallback = await federateApnsViaEdge(env, sealedItems);
      if (federatedFallback) return federatedFallback;
    }
    return localRes;
  }

  const federated = await federateApnsViaEdge(env, sealedItems);
  if (federated) return federated;
  return { status: "skipped", targetSummary: `${active.length} 台设备`, detail: "尚未配置 APNs 密钥" };
}

async function sendWebhookChannel(
  settings: AlertSettings,
  content: AlertMessageContent,
): Promise<{ status: "sent" | "failed" | "skipped"; detail: string }> {
  const url = settings.webhook.url.trim();
  if (!url) return { status: "skipped", detail: "未配置 Webhook URL" };
  try {
    const isFeishu = url.includes("open.feishu.cn/open-apis/bot/");
    const payload = isFeishu
      ? { msg_type: "text", content: { text: `${content.subject}\n${content.bodyText}` } }
      : {
          source: "opl-status",
          eventType: content.eventType,
          serviceId: content.serviceId,
          title: content.title,
          subject: content.subject,
          text: content.bodyText,
        };
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5000),
    });
    if (!resp.ok) return { status: "failed", detail: `Webhook HTTP ${resp.status}` };
    return { status: "sent", detail: `Webhook HTTP ${resp.status}` };
  } catch (err) {
    return { status: "failed", detail: err instanceof Error ? err.message : "Webhook failed" };
  }
}

export async function dispatchIncidentTransitions(
  env: Env,
  transitions: IncidentTransition[],
  nowIso: string,
): Promise<void> {
  if (transitions.length === 0) return;
  const settings = await getAlertSettings(env);
  if (!settings.enabled) return;

  const minRank = tierRank(settings.minTier);
  const brandEmailMinTier = (INSTANCE_CONFIG.brand as { defaultEmailMinTier?: ServiceTier }).defaultEmailMinTier;
  const emailMinRank = tierRank(settings.email.minTier ?? brandEmailMinTier ?? settings.minTier);
  const parsedNowMs = Date.parse(nowIso);
  const nowMs = Number.isFinite(parsedNowMs) ? parsedNowMs : Date.now();
  const fromDomain =
    settings.email.fromAddress.split("@")[1] ||
    INSTANCE_CONFIG.brand.defaultAlertFromAddress.split("@")[1] ||
    "example.com";

  for (const tr of transitions) {
    if (tierRank(tr.tier) > minRank) continue;
    if (tr.eventType === "incident_resolved" && !settings.notifyOnRecovery) continue;
    if (tr.eventType === "incident_open" && tr.severity === "minor" && !settings.notifyOnDegraded) {
      continue;
    }
    if (tr.eventType === "incident_resolved" && tr.openedSeverity === "minor" && !settings.notifyOnDegraded) {
      continue;
    }

    const notifiedKey = `alert:notified:${tr.serviceId}`;
    const openCooldownKey = `alert:cooldown:${tr.serviceId}:incident_open`;
    const safeSvc = tr.serviceId.replace(/[^a-zA-Z0-9._-]/g, "-");
    let threadRef: string;

    if (tr.eventType === "incident_resolved") {
      const prevNotified = await getKvCache<{
        sentAt: string;
        severity?: "major" | "minor";
        threadRef?: string;
      }>(env.DB, notifiedKey, nowIso);
      if (!prevNotified) {
        continue;
      }
      threadRef = prevNotified.threadRef || `<opl-incident-${safeSvc}@${fromDomain}>`;
    } else {
      const cooled = await getKvCache<{ sentAt: string }>(env.DB, openCooldownKey, nowIso);
      if (cooled) continue;
      threadRef = `<opl-incident-${safeSvc}-${Math.floor(nowMs / 1000)}@${fromDomain}>`;
    }

    const eventEpochMs = Number.isFinite(Date.parse(tr.occurredAt)) ? Date.parse(tr.occurredAt) : nowMs;
    const content = buildAlertContent(tr, env.APP_ORIGIN, {
      fromAddress: settings.email.fromAddress,
      threadRef,
      uniqueEventRef: `opl-status-${safeSvc}-${tr.eventType}-${eventEpochMs}`,
    });
    const jobs: Array<Promise<"sent" | "partial" | "failed" | "skipped">> = [];

    if (settings.email.enabled && tierRank(tr.tier) <= emailMinRank) {
      jobs.push(
        sendEmailChannel(env, settings, content).then(async (res) => {
          await recordAlertDelivery(env.DB, {
            createdAt: nowIso,
            eventType: tr.eventType,
            serviceId: tr.serviceId,
            channel: "email",
            targetSummary: settings.email.recipients.join(", ") || "(未填)",
            status: res.status,
            detail: res.detail,
          });
          return res.status;
        }),
      );
    }

    if (settings.oplLinkPush.enabled && settings.oplLinkPush.targets.some((t) => t.enabled)) {
      jobs.push(
        sendOplLinkPushChannel(env, settings.oplLinkPush.targets, content).then(async (res) => {
          await recordAlertDelivery(env.DB, {
            createdAt: nowIso,
            eventType: tr.eventType,
            serviceId: tr.serviceId,
            channel: "opl_link_push",
            targetSummary: res.targetSummary,
            status: res.status,
            detail: res.detail,
          });
          return res.status;
        }),
      );
    }

    if (settings.webhook.enabled && settings.webhook.url) {
      jobs.push(
        sendWebhookChannel(settings, content).then(async (res) => {
          await recordAlertDelivery(env.DB, {
            createdAt: nowIso,
            eventType: tr.eventType,
            serviceId: tr.serviceId,
            channel: "webhook",
            targetSummary: "HTTPS Webhook",
            status: res.status,
            detail: res.detail,
          });
          return res.status;
        }),
      );
    }

    const outcomes = await Promise.allSettled(jobs);
    const deliveredAny = outcomes.some(
      (o) => o.status === "fulfilled" && (o.value === "sent" || o.value === "partial"),
    );
    if (deliveredAny) {
      if (tr.eventType === "incident_open") {
        await Promise.all([
          setKvCache(env.DB, openCooldownKey, { sentAt: nowIso }, settings.cooldownMinutes * 60, nowMs),
          setKvCache(
            env.DB,
            notifiedKey,
            { sentAt: nowIso, severity: tr.severity, threadRef },
            NOTIFIED_INCIDENT_TTL_SEC,
            nowMs,
          ),
        ]);
      } else {
        await deleteKvCache(env.DB, notifiedKey);
      }
    }
  }
}

export async function sendTestAlert(
  env: Env,
  channel: "email" | "opl_link_push" | "webhook" | "all",
  actorEmail: string,
  nowIso: string,
): Promise<Array<{ channel: string; status: string; detail: string }>> {
  const settings = await getAlertSettings(env);
  const sampleService = SERVICES[0];
  const bindLabel = CAPABILITIES_CONFIG.alertChannels.encryptedPush.bindLabel;
  const content = buildAlertContent(
    {
      eventType: "incident_open",
      serviceId: sampleService?.id ?? "core-service",
      serviceName: `${sampleService?.name ?? INSTANCE_CONFIG.brand.parentName} (演练测试)`,
      tier: "p0",
      region: sampleService?.region ?? "sv",
      visibility: "public",
      severity: "major",
      statusCode: 200,
      latencyMs: 42,
      summary: `由管理员 ${actorEmail} 触发的告警通道连通性测试（非真实故障）。`,
      occurredAt: nowIso,
    },
    env.APP_ORIGIN,
    {
      fromAddress: settings.email.fromAddress,
      uniqueEventRef: `opl-status-test-${Date.parse(nowIso) || Date.now()}`,
    },
  );
  content.eventType = "test";
  content.subject = `${bindLabel} 状态通知：告警通道连通性验证`;
  content.title = `${bindLabel} 告警通道验证`;

  const results: Array<{ channel: string; status: string; detail: string }> = [];

  if (channel === "email" || channel === "all") {
    const res = await sendEmailChannel(env, settings, content);
    await recordAlertDelivery(env.DB, {
      createdAt: nowIso,
      eventType: "test",
      serviceId: null,
      channel: "email",
      targetSummary: settings.email.recipients.join(", ") || "(未填)",
      status: res.status,
      detail: res.detail,
    });
    results.push({ channel: "email", ...res });
  }

  if (channel === "opl_link_push" || channel === "all") {
    const res = await sendOplLinkPushChannel(env, settings.oplLinkPush.targets, content);
    await recordAlertDelivery(env.DB, {
      createdAt: nowIso,
      eventType: "test",
      serviceId: null,
      channel: "opl_link_push",
      targetSummary: res.targetSummary,
      status: res.status,
      detail: res.detail,
    });
    results.push({ channel: "opl_link_push", status: res.status, detail: res.detail });
  }

  if (channel === "webhook" || channel === "all") {
    const res = await sendWebhookChannel(settings, content);
    await recordAlertDelivery(env.DB, {
      createdAt: nowIso,
      eventType: "test",
      serviceId: null,
      channel: "webhook",
      targetSummary: "HTTPS Webhook",
      status: res.status,
      detail: res.detail,
    });
    results.push({ channel: "webhook", ...res });
  }

  return results;
}

interface CloudPushDevicePayload {
  device_id?: string;
  name?: string;
  apns_token?: string;
  public_key?: string;
  sandbox?: boolean;
  updated_at?: string;
}

function updateBoundAccountList(
  accounts: OplLinkBoundAccount[],
  nextEntry: OplLinkBoundAccount,
): OplLinkBoundAccount[] {
  const email = nextEntry.email.toLowerCase();
  const filtered = accounts.filter((a) => a.email.toLowerCase() !== email);
  return [...filtered, nextEntry];
}

export async function syncOplCloudAccountPushDevices(
  env: Env,
  oidcAccessToken: string,
  targetEmail: string,
  actorEmail: string,
  nowIso: string,
): Promise<{ ok: boolean; syncedCount: number; error?: string; settings: AlertSettings }> {
  const normTarget = targetEmail.trim().toLowerCase();
  const normActor = actorEmail.trim().toLowerCase();
  if (!EMAIL_PATTERN.test(normTarget)) {
    const current = await getAlertSettings(env);
    return { ok: false, syncedCount: 0, error: "邮箱格式无效", settings: current };
  }

  const pushCfg = CAPABILITIES_CONFIG.alertChannels.encryptedPush;
  const baseIssuer = env.OIDC_ISSUER.replace(/\/$/, "");
  const devicesPath = pushCfg.oidcDevicesPath.startsWith("/")
    ? pushCfg.oidcDevicesPath
    : `/${pushCfg.oidcDevicesPath}`;
  const query = normTarget !== normActor ? `?email=${encodeURIComponent(normTarget)}` : "";
  const url = `${baseIssuer}${devicesPath}${query}`;

  let resp: Response;
  try {
    resp = await fetch(url, {
      headers: { Authorization: `Bearer ${oidcAccessToken}` },
      signal: AbortSignal.timeout(6000),
    });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : `请求 ${INSTANCE_CONFIG.brand.authProviderName} 失败`;
    const latest = await getAlertSettings(env);
    const existing = latest.oplLinkPush.boundAccounts.find((a) => a.email.toLowerCase() === normTarget);
    const nextSettings: AlertSettings = {
      ...latest,
      oplLinkPush: {
        ...latest.oplLinkPush,
        boundAccounts: updateBoundAccountList(latest.oplLinkPush.boundAccounts, {
          email: normTarget,
          actorId: existing?.actorId,
          deviceCount: existing?.deviceCount,
          lastSyncedAt: nowIso,
          lastError: errMsg,
        }),
      },
    };
    await saveAlertSettings(env, nextSettings, actorEmail, nowIso);
    return { ok: false, syncedCount: 0, error: errMsg, settings: nextSettings };
  }

  if (!resp.ok) {
    const idpName = INSTANCE_CONFIG.brand.authProviderName;
    const errMsg =
      resp.status === 404
        ? `${idpName} 服务端尚未启用推送设备同步接口，可先使用下方扫码绑定`
        : resp.status === 401
          ? `${idpName} 登录令牌已过期，请点击顶部重新登录后再同步`
          : resp.status === 403
            ? `无权读取该 ${idpName} 账号的推送设备`
            : `${idpName} 返回 HTTP ${resp.status}`;
    const latest = await getAlertSettings(env);
    const existing = latest.oplLinkPush.boundAccounts.find((a) => a.email.toLowerCase() === normTarget);
    const nextSettings: AlertSettings = {
      ...latest,
      oplLinkPush: {
        ...latest.oplLinkPush,
        boundAccounts: updateBoundAccountList(latest.oplLinkPush.boundAccounts, {
          email: normTarget,
          actorId: existing?.actorId,
          lastSyncedAt: existing?.lastSyncedAt ?? null,
          deviceCount: existing?.deviceCount,
          lastError: errMsg,
        }),
      },
    };
    await saveAlertSettings(env, nextSettings, actorEmail, nowIso);
    return { ok: false, syncedCount: 0, error: errMsg, settings: nextSettings };
  }

  const body = (await resp.json()) as {
    actor_id?: string;
    email?: string;
    devices?: CloudPushDevicePayload[];
  };
  // Re-read fresh settings AFTER external OIDC network I/O so concurrent QR binds or admin edits are preserved
  const latest = await getAlertSettings(env);
  const resolvedEmail = (body.email?.trim().toLowerCase() || normTarget).toLowerCase();
  const existingEnabledById = new Map(latest.oplLinkPush.targets.map((t) => [t.id, t.enabled]));
  const syncedTargets: OplLinkPushTarget[] = [];

  for (const dev of Array.isArray(body.devices) ? body.devices : []) {
    const devId = String(dev.device_id ?? "").trim();
    const apnsToken = String(dev.apns_token ?? "").trim().toLowerCase();
    const publicKey = String(dev.public_key ?? "").trim();
    if (!devId || !/^(?:[0-9a-f]{2}){16,256}$/.test(apnsToken)) continue;
    try {
      if (decodeBase64Flexible(publicKey).byteLength !== 32) continue;
    } catch {
      continue;
    }
    const targetId = `cloud:${resolvedEmail}:${devId}`;
    syncedTargets.push({
      id: targetId,
      name: String(dev.name ?? pushCfg.deviceDefaultName).trim().slice(0, 60) || pushCfg.deviceDefaultName,
      apnsToken,
      publicKey,
      sandbox: Boolean(dev.sandbox),
      enabled: existingEnabledById.get(targetId) ?? true,
      updatedAt: dev.updated_at || nowIso,
      source: "opl_cloud",
      accountEmail: resolvedEmail,
    });
  }

  const retainedTargets = latest.oplLinkPush.targets.filter(
    (t) => !(t.source === "opl_cloud" && (t.accountEmail?.toLowerCase() === resolvedEmail || t.accountEmail?.toLowerCase() === normTarget)),
  );
  const nextSettings: AlertSettings = {
    ...latest,
    oplLinkPush: {
      enabled: latest.oplLinkPush.enabled,
      boundAccounts: updateBoundAccountList(latest.oplLinkPush.boundAccounts, {
        email: resolvedEmail,
        actorId: body.actor_id,
        lastSyncedAt: nowIso,
        deviceCount: syncedTargets.length,
        lastError: null,
      }),
      targets: [...retainedTargets, ...syncedTargets],
    },
  };
  await saveAlertSettings(env, nextSettings, `sync:${actorEmail}`, nowIso);
  return { ok: true, syncedCount: syncedTargets.length, settings: nextSettings };
}

export async function bindOplCloudPushAccount(
  env: Env,
  oidcAccessToken: string | null,
  targetEmail: string,
  actorEmail: string,
  nowIso: string,
): Promise<{ ok: boolean; syncedCount: number; warning?: string; settings: AlertSettings }> {
  const normTarget = targetEmail.trim().toLowerCase();
  if (!EMAIL_PATTERN.test(normTarget)) {
    throw new Error("invalid_email");
  }
  const current = await getAlertSettings(env);
  if (!oidcAccessToken) {
    const warning = "已记录绑定账号；当前会话缺少 OPL Cloud 同步令牌，请退出并用 OPL Cloud 重新登录以自动拉取设备（或先使用下方扫码绑定）。";
    const nextSettings: AlertSettings = {
      ...current,
      oplLinkPush: {
        ...current.oplLinkPush,
        boundAccounts: updateBoundAccountList(current.oplLinkPush.boundAccounts, {
          email: normTarget,
          lastSyncedAt: null,
          deviceCount: 0,
          lastError: warning,
        }),
      },
    };
    await saveAlertSettings(env, nextSettings, actorEmail, nowIso);
    return { ok: true, syncedCount: 0, warning, settings: nextSettings };
  }

  const res = await syncOplCloudAccountPushDevices(env, oidcAccessToken, normTarget, actorEmail, nowIso);
  return {
    ok: true,
    syncedCount: res.syncedCount,
    ...(res.error ? { warning: res.error } : {}),
    settings: res.settings,
  };
}

export async function syncBoundOplCloudPushDevices(
  env: Env,
  oidcAccessToken: string,
  actorEmail: string,
  nowIso: string,
): Promise<{ syncedAccounts: number; totalSyncedDevices: number; warnings: string[]; settings: AlertSettings }> {
  let latest = await getAlertSettings(env);
  const accounts = [...latest.oplLinkPush.boundAccounts];
  if (accounts.length === 0) {
    return { syncedAccounts: 0, totalSyncedDevices: 0, warnings: [], settings: latest };
  }
  let syncedAccounts = 0;
  let totalSyncedDevices = 0;
  const warnings: string[] = [];
  for (const acc of accounts) {
    const res = await syncOplCloudAccountPushDevices(env, oidcAccessToken, acc.email, actorEmail, nowIso);
    latest = res.settings;
    if (res.ok) {
      syncedAccounts += 1;
      totalSyncedDevices += res.syncedCount;
    } else if (res.error) {
      warnings.push(`${acc.email}: ${res.error}`);
    }
  }
  return { syncedAccounts, totalSyncedDevices, warnings, settings: latest };
}

export async function unbindOplCloudPushAccount(
  env: Env,
  targetEmail: string,
  actorEmail: string,
  nowIso: string,
): Promise<AlertSettings> {
  const norm = targetEmail.trim().toLowerCase();
  const current = await getAlertSettings(env);
  const nextSettings: AlertSettings = {
    ...current,
    oplLinkPush: {
      enabled: current.oplLinkPush.enabled,
      boundAccounts: current.oplLinkPush.boundAccounts.filter((a) => a.email.toLowerCase() !== norm),
      targets: current.oplLinkPush.targets.filter(
        (t) => !(t.source === "opl_cloud" && t.accountEmail?.toLowerCase() === norm),
      ),
    },
  };
  await saveAlertSettings(env, nextSettings, actorEmail, nowIso);
  return nextSettings;
}

export async function upsertPushBindTarget(
  env: Env,
  input: {
    id: string;
    name: string;
    apnsToken: string;
    publicKey: string;
    sandbox: boolean;
    source: "qr_bind" | "ingest";
  },
  updatedBy: string,
  nowIso: string,
): Promise<AlertSettings> {
  const current = await getAlertSettings(env);
  const apnsToken = input.apnsToken.trim().toLowerCase();
  const nextTargets = current.oplLinkPush.targets.filter(
    (t) => t.id !== input.id && t.apnsToken !== apnsToken,
  );
  nextTargets.push({
    id: input.id,
    name: input.name,
    apnsToken,
    publicKey: input.publicKey.trim(),
    sandbox: input.sandbox,
    enabled: true,
    updatedAt: nowIso,
    source: input.source,
  });
  const nextSettings: AlertSettings = {
    ...current,
    oplLinkPush: {
      enabled: current.oplLinkPush.enabled,
      boundAccounts: current.oplLinkPush.boundAccounts,
      targets: nextTargets,
    },
  };
  await saveAlertSettings(env, nextSettings, updatedBy, nowIso);
  return nextSettings;
}

export function selectOwnerOplLinkTargets(
  env: Env,
  targets: OplLinkPushTarget[],
  ownerEmail: string,
): OplLinkPushTarget[] {
  const normOwner = ownerEmail.trim().toLowerCase();
  if (!EMAIL_PATTERN.test(normOwner)) return [];
  const exactMatches = targets.filter(
    (t) => t.enabled && t.accountEmail?.trim().toLowerCase() === normOwner,
  );
  if (exactMatches.length > 0) return exactMatches;
  if (isHomeInfraOwner({ email: normOwner }, env) || isAuthorizedAdmin(undefined, normOwner, env)) {
    return targets.filter((t) => t.enabled && !t.accountEmail?.trim());
  }
  return [];
}

export async function sendOwnerOnlyOplLinkAlert(
  env: Env,
  ownerEmail: string,
  opts: {
    eventType?: "incident_open" | "incident_resolved" | "test";
    serviceId?: string;
    title: string;
    summary: string;
    details: string[];
    occurredAt: string;
    apnsTransport?: ApnsHttpTransport;
  },
): Promise<{ status: "sent" | "failed" | "skipped"; targetSummary: string; detail: string }> {
  const normOwner = ownerEmail.trim().toLowerCase();
  if (!EMAIL_PATTERN.test(normOwner)) {
    return { status: "skipped", targetSummary: "0 台设备", detail: "所有者邮箱无效" };
  }

  const sharedSettings = await getAlertSettings(env);
  if (!sharedSettings.oplLinkPush.enabled) {
    return { status: "skipped", targetSummary: "0 台设备", detail: "OPL Link 加密推送未启用" };
  }

  const ownerTargets = selectOwnerOplLinkTargets(env, sharedSettings.oplLinkPush.targets, normOwner);
  if (ownerTargets.length === 0) {
    return { status: "skipped", targetSummary: "0 台设备", detail: "当前租户未绑定已启用的 OPL Link 设备" };
  }

  const resolvedOrigin = (env.APP_ORIGIN?.trim() || deployConfig.appOrigin).replace(/\/$/, "");
  const detailLines = opts.details.filter(Boolean);
  const bodyText = [
    opts.title,
    `时间：${opts.occurredAt}`,
    `摘要：${opts.summary}`,
    ...detailLines.map((line) => `- ${line}`),
    `算力监控：${resolvedOrigin}/autocast?view=factory`,
  ].join("\n");

  const eventType = opts.eventType ?? "incident_open";
  const serviceId = opts.serviceId ?? "autocast-version-fence";
  const content: AlertMessageContent = {
    eventType,
    serviceId,
    title: opts.title,
    subject: opts.title,
    bodyText,
    bodyHtml: `<p>${escapeHtml(opts.summary)}</p>`,
  };

  const pushRes = await sendOplLinkPushChannel(
    env,
    ownerTargets,
    content,
    opts.apnsTransport ? { transport: opts.apnsTransport } : undefined,
  );
  try {
    await recordAlertDelivery(env.DB, {
      createdAt: opts.occurredAt,
      eventType,
      serviceId,
      channel: "opl_link_push",
      targetSummary: pushRes.targetSummary,
      status: pushRes.status,
      detail: pushRes.detail,
    });
  } catch {
    // Audit log persistence is fail-open under D1 quota constraints
  }
  return pushRes;
}

export async function sendOwnerOnlyHomeInfraAlert(
  env: Env,
  ownerEmail: string,
  opts: {
    kind: "stale_alert" | "recovered" | "test";
    subject: string;
    title: string;
    summary: string;
    details: string[];
    occurredAt: string;
  },
): Promise<{ status: "sent" | "partial" | "failed" | "skipped"; detail: string }> {
  const normOwner = ownerEmail.trim().toLowerCase();
  if (!EMAIL_PATTERN.test(normOwner)) {
    return { status: "skipped", detail: "所有者邮箱无效" };
  }

  const fromAddress = env.ALERT_EMAIL_FROM?.trim() || INSTANCE_CONFIG.brand.defaultAlertFromAddress;
  const resolvedOrigin = (env.APP_ORIGIN?.trim() || deployConfig.appOrigin).replace(/\/$/, "");
  const ownerEmailSettings: AlertSettings = {
    ...defaultAlertSettings(env),
    enabled: true,
    email: {
      enabled: true,
      fromAddress,
      fromName: `${INSTANCE_CONFIG.brand.defaultAlertFromName} · Private Topology`,
      recipients: [normOwner],
    },
  };

  const detailLines = opts.details.filter(Boolean);
  const bodyText = [
    opts.title,
    `时间：${opts.occurredAt}`,
    `摘要：${opts.summary}`,
    ...detailLines.map((line) => `- ${line}`),
    `私有看板（仅 ${normOwner} 登录后可见）：${resolvedOrigin}/`,
  ].join("\n");

  const accent = opts.kind === "recovered" ? "#10b981" : opts.kind === "test" ? "#0f62fe" : "#dc2626";
  const bodyHtml = `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;max-width:560px;margin:0 auto;padding:20px;color:#0f172a">
      <div style="border-left:4px solid ${accent};padding:8px 14px;background:#f8fafc;border-radius:6px">
        <h2 style="margin:0 0 6px;font-size:16px">${escapeHtml(opts.title)}</h2>
        <p style="margin:0;color:#475569;font-size:13px">${escapeHtml(opts.summary)}</p>
      </div>
      <ul style="margin:14px 0;padding-left:18px;font-size:13px;color:#334155;line-height:1.7">
        <li>触发时间：${escapeHtml(opts.occurredAt)}</li>
        ${detailLines.map((line) => `<li>${escapeHtml(line)}</li>`).join("")}
      </ul>
      <p style="font-size:12px;color:#64748b">仅 ${escapeHtml(normOwner)} 登录查看：<a href="${escapeHtml(`${resolvedOrigin}/`)}">${escapeHtml(`${resolvedOrigin}/`)}</a></p>
    </div>
  `.trim();

  const content: AlertMessageContent = {
    eventType: opts.kind === "recovered" ? "incident_resolved" : opts.kind === "test" ? "test" : "incident_open",
    serviceId: "home-infra",
    title: opts.title,
    subject: opts.subject,
    bodyText,
    bodyHtml,
  };

  const emailRes = await sendEmailChannel(env, ownerEmailSettings, content);

  let pushSummary = "";
  let pushSent = false;
  try {
    const sharedSettings = await getAlertSettings(env);
    if (sharedSettings.oplLinkPush.enabled) {
      const ownerTargets = selectOwnerOplLinkTargets(env, sharedSettings.oplLinkPush.targets, normOwner);
      if (ownerTargets.length > 0) {
        const pushRes = await sendOplLinkPushChannel(env, ownerTargets, content);
        pushSent = pushRes.status === "sent";
        pushSummary = `; OPL Link (${pushRes.targetSummary}): ${pushRes.status}`;
      }
    }
  } catch {
    // Owner-only push is fail-open
  }

  const finalStatus: "sent" | "partial" | "failed" | "skipped" =
    emailRes.status === "sent" || (emailRes.status === "skipped" && pushSent)
      ? "sent"
      : emailRes.status;
  return {
    status: finalStatus,
    detail: `${emailRes.detail}${pushSummary}`.slice(0, 300),
  };
}
