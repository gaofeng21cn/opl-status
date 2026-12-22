import { decodeBase64Flexible } from "../alerts/hpke.ts";
import { getActiveSession, isAuthorizedAdmin, timingSafeEqualStrings } from "../auth/oidc.ts";
import type { DegradedModeInfo, Env, UserSession } from "../types.ts";

export const FACTORY_3D_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' blob: https://cloudflareinsights.com; frame-ancestors 'self'; base-uri 'self'";

export function factory3dSecurityHeaders(contentType: string, cacheControl = "private, no-store"): Headers {
  return new Headers({
    "Content-Type": contentType,
    "Cache-Control": cacheControl,
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "SAMEORIGIN",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Content-Security-Policy": FACTORY_3D_CSP,
  });
}

export function securityHeaders(contentType: string, cacheControl = "private, no-store"): Headers {
  return new Headers({
    "Content-Type": contentType,
    "Cache-Control": cacheControl,
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Content-Security-Policy":
      "default-src 'self'; script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' blob: https://cloudflareinsights.com; frame-ancestors 'none'; base-uri 'self'",
  });
}

export function jsonResponse(payload: unknown, status = 200, cacheControl = "private, no-store"): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: securityHeaders("application/json; charset=utf-8", cacheControl),
  });
}

function fnv1aPairHex(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i += 1) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

export function computeStableStatusWeakEtag(jsonText: string, prefix = "st"): string {
  const canonical = jsonText.replace(/"generatedAt":"[^"]+",?/g, "");
  return `W/"${prefix}-${canonical.length.toString(36)}-${fnv1aPairHex(canonical)}"`;
}

export function matchesIfNoneMatch(request: Request, etag: string): boolean {
  const inm = request.headers.get("If-None-Match");
  if (!inm) return false;
  const bare = etag.startsWith("W/") ? etag.slice(2) : etag;
  return inm.split(",").some((raw) => {
    const token = raw.trim();
    if (token === "*") return true;
    const tokenBare = token.startsWith("W/") ? token.slice(2) : token;
    return tokenBare === bare;
  });
}

export function jsonTextResponseWithEtag(
  request: Request,
  jsonText: string,
  etag: string,
  cacheControl = "private, no-cache",
): Response {
  const headers = securityHeaders("application/json; charset=utf-8", cacheControl);
  headers.set("ETag", etag);
  if (matchesIfNoneMatch(request, etag)) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(jsonText, { status: 200, headers });
}

export function jsonResponseWithEtag(
  request: Request,
  payload: unknown,
  etag?: string,
  cacheControl = "private, no-cache",
): Response {
  const jsonText = JSON.stringify(payload);
  const resolvedEtag = etag ?? computeStableStatusWeakEtag(jsonText);
  return jsonTextResponseWithEtag(request, jsonText, resolvedEtag, cacheControl);
}

export function verifySameOrigin(request: Request, env: Env): boolean {
  const origin = request.headers.get("Origin");
  if (!origin) return true;
  const normalized = origin.replace(/\/$/, "");
  if (normalized === env.APP_ORIGIN.replace(/\/$/, "")) return true;
  const extra = (env.ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((s) => s.trim().replace(/\/$/, ""))
    .filter(Boolean);
  return extra.includes(normalized);
}

export async function requireTenantSession(
  request: Request,
  env: Env,
  opts: { sameOrigin?: boolean } = {},
): Promise<{ ok: true; session: UserSession } | { ok: false; response: Response }> {
  if (opts.sameOrigin && !verifySameOrigin(request, env)) {
    return { ok: false, response: jsonResponse({ error: "invalid_origin" }, 403) };
  }
  const session = await getActiveSession(request, env);
  if (!session) {
    return { ok: false, response: jsonResponse({ error: "unauthorized" }, 401) };
  }
  return { ok: true, session };
}

export async function requireAdminSession(
  request: Request,
  env: Env,
  opts: { sameOrigin?: boolean } = {},
): Promise<{ ok: true; session: UserSession } | { ok: false; response: Response }> {
  const res = await requireTenantSession(request, env, opts);
  if (!res.ok) return res;
  if (res.session.isAdmin === false || !isAuthorizedAdmin(res.session.role, res.session.email, env)) {
    return { ok: false, response: jsonResponse({ error: "forbidden_admin_only" }, 403) };
  }
  return res;
}

export async function requireBearerToken(request: Request, expectedToken: string): Promise<Response | null> {
  const auth = request.headers.get("Authorization") ?? "";
  if (!auth.startsWith("Bearer ") || !expectedToken) {
    return jsonResponse({ error: "unauthorized" }, 401);
  }
  const token = auth.slice(7).trim();
  if (!(await timingSafeEqualStrings(token, expectedToken))) {
    return jsonResponse({ error: "forbidden" }, 403);
  }
  return null;
}

export function parsePushDeviceCredentials(
  apnsTokenRaw: unknown,
  publicKeyRaw: unknown,
): { ok: true; apnsToken: string; publicKey: string } | { ok: false; response: Response } {
  const apnsToken = String(apnsTokenRaw ?? "").trim().toLowerCase();
  const publicKey = String(publicKeyRaw ?? "").trim();
  if (!/^(?:[0-9a-f]{2}){16,256}$/.test(apnsToken)) {
    return { ok: false, response: jsonResponse({ error: "invalid_apns_token" }, 400) };
  }
  try {
    if (decodeBase64Flexible(publicKey).byteLength !== 32) {
      return { ok: false, response: jsonResponse({ error: "invalid_public_key" }, 400) };
    }
  } catch {
    return { ok: false, response: jsonResponse({ error: "invalid_public_key" }, 400) };
  }
  return { ok: true, apnsToken, publicKey };
}

export function nextUtcMidnightIso(nowMs: number): string {
  const d = new Date(nowMs);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 0, 0, 0)).toISOString();
}

export function buildD1QuotaDegradedInfo(nowMs: number): DegradedModeInfo {
  return {
    reason: "d1_quota_exceeded",
    message:
      "Cloudflare D1 免费版今日行读取配额已用尽，已自动切换为免数据库实时探活模式；管理员会话保持有效，历史趋势、主机遥测快照与告警配置读写将在次日 00:00 UTC（北京时间 08:00）配额重置后自动恢复。",
    resetsAtUtc: nextUtcMidnightIso(nowMs),
  };
}
