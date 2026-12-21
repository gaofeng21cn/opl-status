import { CAPABILITIES_CONFIG, INSTANCE_CONFIG } from "../catalog.ts";
import { extractConfiguredOidcRole } from "../contracts/providers.ts";
import { getKvCache, isD1QuotaError, setKvCache } from "../storage.ts";
import type { Env, UserSession } from "../types.ts";

const SESSION_COOKIE_NAME = "opl_status_sid";
const TX_COOKIE_NAME = "opl_status_oidc_tx";
const SESSION_TTL_SECONDS = 7 * 24 * 3600;
const TX_TTL_SECONDS = 600;

interface OIDCDiscoveryDoc {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_endpoint?: string;
  jwks_uri: string;
}

interface JWKKey extends JsonWebKey {
  kid?: string;
  alg?: string;
  use?: string;
}

interface JWKSDoc {
  keys: JWKKey[];
}

interface OIDCTransaction {
  state: string;
  nonce: string;
  codeVerifier: string;
  returnTo: string;
  exp: number;
}

interface SignedSessionPayload {
  v: 1;
  sid: string;
  sub: string;
  email: string;
  name: string;
  role: string;
  segment?: string;
  notificationEmail: string | null;
  notificationEmailVerified: boolean;
  exp: number;
  d1Persisted: boolean;
  eat?: string;
}

async function deriveOidcTokenAesKey(secret: string, usage: "encrypt" | "decrypt"): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey("raw", enc.encode(secret), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: enc.encode("opl-status-hkdf-salt-v1"),
      info: enc.encode("opl-status-oidc-access-token-v1"),
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    [usage],
  );
}

export async function encryptSessionAccessToken(
  secret: string,
  sid: string,
  accessToken: string,
): Promise<string> {
  const enc = new TextEncoder();
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const key = await deriveOidcTokenAesKey(secret, "encrypt");
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: enc.encode(sid) },
      key,
      enc.encode(accessToken),
    ),
  );
  return `${base64UrlEncode(iv)}.${base64UrlEncode(ct)}`;
}

export async function decryptSessionAccessToken(
  secret: string,
  sid: string,
  sealed: string,
): Promise<string | null> {
  const dotIdx = sealed.indexOf(".");
  if (dotIdx <= 0) return null;
  const ivB64 = sealed.slice(0, dotIdx);
  const ctB64 = sealed.slice(dotIdx + 1);
  if (!ivB64 || !ctB64) return null;
  try {
    const iv = base64UrlDecode(ivB64);
    if (iv.byteLength !== 12) return null;
    const ct = base64UrlDecode(ctB64);
    const key = await deriveOidcTokenAesKey(secret, "decrypt");
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(sid) },
      key,
      ct,
    );
    const token = new TextDecoder().decode(plain).trim();
    return token || null;
  } catch {
    return null;
  }
}

async function parseSignedSession(raw: string, env: Env): Promise<SignedSessionPayload | null> {
  if (!env.SESSION_SECRET || !raw.includes(".")) return null;
  const payload = await verifySignedPayload<SignedSessionPayload>(env.SESSION_SECRET, raw);
  if (
    !payload ||
    payload.v !== 1 ||
    typeof payload.sid !== "string" ||
    payload.sid.length === 0 ||
    typeof payload.sub !== "string" ||
    typeof payload.email !== "string" ||
    typeof payload.exp !== "number"
  ) {
    return null;
  }
  return payload;
}

export function isMultiTenantLoginEnabled(): boolean {
  return Boolean(CAPABILITIES_CONFIG.auth.allowMultiTenantLogin);
}

function buildSignedUserSession(
  payload: SignedSessionPayload,
  env: Env,
  nowSec = Math.floor(Date.now() / 1000),
): UserSession | null {
  if (payload.exp <= nowSec) return null;
  const isAdmin = isAuthorizedAdmin(payload.role, payload.email, env);
  if (!isAdmin && !isMultiTenantLoginEnabled()) return null;
  const { notificationEmail, notificationEmailVerified } = normalizeVerifiedEmail(
    payload.notificationEmail,
    payload.notificationEmailVerified,
  );
  const isInternal = isInternalMemberIdentity({ role: payload.role, email: payload.email, segment: payload.segment, isAdmin }, env);
  return {
    sub: payload.sub,
    email: payload.email,
    name: payload.name || payload.email,
    role: payload.role,
    ...(payload.segment ? { segment: payload.segment } : {}),
    isAdmin,
    isInternal,
    notificationEmail,
    notificationEmailVerified,
    expiresAt: new Date(payload.exp * 1000).toISOString(),
  };
}

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function base64UrlDecode(input: string): Uint8Array<ArrayBuffer> {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
  const raw = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) {
    out[i] = raw.charCodeAt(i);
  }
  return out;
}

export async function sha256Base64Url(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return base64UrlEncode(new Uint8Array(digest));
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function randomToken(byteLen = 32): string {
  const buf = new Uint8Array(byteLen);
  crypto.getRandomValues(buf);
  return base64UrlEncode(buf);
}

export async function timingSafeEqualStrings(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const keyData = new Uint8Array(32);
  crypto.getRandomValues(keyData);
  const key = await crypto.subtle.importKey("raw", keyData, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sigA = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(a)));
  const sigB = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(b)));
  if (sigA.length !== sigB.length) return false;
  let diff = 0;
  for (let i = 0; i < sigA.length; i += 1) {
    diff |= sigA[i]! ^ sigB[i]!;
  }
  return diff === 0;
}

export async function signPayload(secret: string, payloadJson: string): Promise<string> {
  const enc = new TextEncoder();
  const payloadB64 = base64UrlEncode(enc.encode(payloadJson));
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(payloadB64)));
  return `${payloadB64}.${base64UrlEncode(sig)}`;
}

export async function verifySignedPayload<T>(secret: string, token: string): Promise<T | null> {
  const dotIdx = token.indexOf(".");
  if (dotIdx <= 0) return null;
  const payloadB64 = token.slice(0, dotIdx);
  const sigB64 = token.slice(dotIdx + 1);
  if (!payloadB64 || !sigB64) return null;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const expectedSig = base64UrlEncode(new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(payloadB64))));
  if (!(await timingSafeEqualStrings(expectedSig, sigB64))) return null;
  try {
    return JSON.parse(new TextDecoder().decode(base64UrlDecode(payloadB64))) as T;
  } catch {
    return null;
  }
}

export function parseCookies(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

export function parseAllowedEmails(raw: string): Set<string> {
  return new Set(
    raw
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
}

export function isAuthorizedAdmin(role: string | undefined, email: string | undefined, env: Env): boolean {
  const targetAdmin = CAPABILITIES_CONFIG.auth.adminRoleValue.trim().toLowerCase();
  if (role?.trim().toLowerCase() === targetAdmin) return true;
  const emergencyEmails = env.ALLOWED_ADMIN_EMAILS?.trim();
  return Boolean(email && emergencyEmails && parseAllowedEmails(emergencyEmails).has(email.trim().toLowerCase()));
}

export function extractEmailDomain(email: string | undefined): string {
  const trimmed = (email ?? "").trim().toLowerCase();
  const at = trimmed.lastIndexOf("@");
  if (at < 0 || at + 1 >= trimmed.length) return "";
  return trimmed.slice(at + 1);
}

export function isInternalMemberIdentity(
  subject: { role?: string; email?: string; segment?: string; isAdmin?: boolean },
  env: Env,
): boolean {
  if (subject.isAdmin || isAuthorizedAdmin(subject.role, subject.email, env)) return true;
  const allowedSegments = new Set(
    (CAPABILITIES_CONFIG.auth.internalSegmentValues ?? ["internal_staff", "internal"]).map((s) =>
      s.trim().toLowerCase(),
    ),
  );
  if (subject.role && allowedSegments.has(subject.role.trim().toLowerCase())) return true;
  if (subject.segment && allowedSegments.has(subject.segment.trim().toLowerCase())) return true;
  const domain = extractEmailDomain(subject.email);
  if (!domain) return false;
  const internalDomains = (CAPABILITIES_CONFIG.auth.internalEmailDomains ?? []).map((d) =>
    d.trim().toLowerCase().replace(/^@/, ""),
  );
  return internalDomains.includes(domain);
}

function extractOidcSegmentClaim(claimsRecord: Record<string, unknown>): string | undefined {
  for (const key of ["opl_segment", "segment"]) {
    const v = claimsRecord[key];
    if (typeof v === "string" && v.trim()) return v.trim().toLowerCase();
  }
  const groups = claimsRecord.groups;
  if (Array.isArray(groups)) {
    const allowed = new Set(
      (CAPABILITIES_CONFIG.auth.internalSegmentValues ?? ["internal_staff", "internal"]).map((s) =>
        s.trim().toLowerCase(),
      ),
    );
    const hit = groups.find((g): g is string => typeof g === "string" && allowed.has(g.trim().toLowerCase()));
    if (hit) return hit.trim().toLowerCase();
  }
  return undefined;
}

export function getHomeInfraOwnerEmail(env: Env): string {
  return (env.HOME_INFRA_OWNER_EMAIL?.trim() || INSTANCE_CONFIG.homeInfra.defaultOwnerEmail || "").toLowerCase();
}

export function isHomeInfraOwner(session: Pick<UserSession, "email"> | null | undefined, env: Env): boolean {
  const email = session?.email?.trim().toLowerCase();
  if (!email) return false;
  const ownerEmail = getHomeInfraOwnerEmail(env);
  if (!ownerEmail) return true;
  return email === ownerEmail;
}

const discoveryMemCache = new Map<string, { doc: OIDCDiscoveryDoc; expiresAtMs: number }>();
const jwksMemCache = new Map<string, { jwks: JWKSDoc; expiresAtMs: number }>();

async function fetchDiscovery(env: Env): Promise<OIDCDiscoveryDoc> {
  const issuer = env.OIDC_ISSUER.replace(/\/$/, "");
  const nowMs = Date.now();
  const mem = discoveryMemCache.get(issuer);
  if (mem && mem.expiresAtMs > nowMs) return mem.doc;

  try {
    const cached = await getKvCache<OIDCDiscoveryDoc>(env.DB, "oidc:discovery");
    if (cached) {
      discoveryMemCache.set(issuer, { doc: cached, expiresAtMs: nowMs + 600_000 });
      return cached;
    }
  } catch {
    // Fail open when D1 cache is unavailable or quota-limited
  }

  const url = `${issuer}/.well-known/openid-configuration`;
  const resp = await fetch(url, { signal: AbortSignal.timeout(5000) });
  if (!resp.ok) throw new Error(`OIDC discovery failed: HTTP ${resp.status}`);
  const doc = (await resp.json()) as OIDCDiscoveryDoc;
  if (!doc.authorization_endpoint || !doc.token_endpoint || !doc.jwks_uri) {
    throw new Error("OIDC discovery missing required endpoints");
  }
  discoveryMemCache.set(issuer, { doc, expiresAtMs: nowMs + 600_000 });
  try {
    await setKvCache(env.DB, "oidc:discovery", doc, 600);
  } catch {
    // Fail open when D1 cache write fails
  }
  return doc;
}

async function fetchJWKS(env: Env, jwksUri: string, forceRefresh = false): Promise<JWKSDoc> {
  const nowMs = Date.now();
  if (!forceRefresh) {
    const mem = jwksMemCache.get(jwksUri);
    if (mem && mem.expiresAtMs > nowMs) return mem.jwks;
    try {
      const cached = await getKvCache<JWKSDoc>(env.DB, "oidc:jwks");
      if (cached) {
        jwksMemCache.set(jwksUri, { jwks: cached, expiresAtMs: nowMs + 300_000 });
        return cached;
      }
    } catch {
      // Fail open when D1 cache is unavailable or quota-limited
    }
  }
  const resp = await fetch(jwksUri, { signal: AbortSignal.timeout(5000) });
  if (!resp.ok) throw new Error(`OIDC JWKS fetch failed: HTTP ${resp.status}`);
  const jwks = (await resp.json()) as JWKSDoc;
  if (!Array.isArray(jwks.keys)) throw new Error("Invalid JWKS payload");
  jwksMemCache.set(jwksUri, { jwks, expiresAtMs: nowMs + 300_000 });
  try {
    await setKvCache(env.DB, "oidc:jwks", jwks, 300);
  } catch {
    // Fail open when D1 cache write fails
  }
  return jwks;
}

export interface VerifiedIdTokenClaims {
  iss: string;
  sub: string;
  aud: string | string[];
  exp: number;
  iat: number;
  nonce?: string;
  email?: string;
  email_verified?: boolean;
  notification_email?: string;
  notification_email_verified?: boolean;
  name?: string;
  preferred_username?: string;
  opl_role?: string;
  role?: string;
}

function normalizeVerifiedEmail(
  emailVal: unknown,
  verifiedVal: unknown,
): { notificationEmail: string | null; notificationEmailVerified: boolean } {
  if (verifiedVal !== true || typeof emailVal !== "string") {
    return { notificationEmail: null, notificationEmailVerified: false };
  }
  const normalized = emailVal.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
    return { notificationEmail: null, notificationEmailVerified: false };
  }
  return { notificationEmail: normalized, notificationEmailVerified: true };
}

export async function verifyIdTokenWithJWKS(
  idToken: string,
  jwks: JWKSDoc,
  expectedIssuer: string,
  expectedClientId: string,
  expectedNonce: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<VerifiedIdTokenClaims> {
  const parts = idToken.split(".");
  if (parts.length !== 3) throw new Error("Malformed JWT");
  const [headerB64, payloadB64, sigB64] = parts as [string, string, string];
  const header = JSON.parse(new TextDecoder().decode(base64UrlDecode(headerB64))) as {
    alg?: string;
    kid?: string;
  };
  if (header.alg !== "RS256") throw new Error(`Unsupported JWT alg: ${header.alg}`);

  const candidates = jwks.keys.filter(
    (k) => k.kty === "RSA" && (!header.kid || !k.kid || k.kid === header.kid),
  );
  if (candidates.length === 0) throw new Error("No matching RSA JWK");

  const sigBytes = base64UrlDecode(sigB64);
  const signingInput = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
  let verified = false;
  for (const jwk of candidates) {
    const key = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    if (await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, sigBytes, signingInput)) {
      verified = true;
      break;
    }
  }
  if (!verified) throw new Error("ID token signature verification failed");

  const claims = JSON.parse(new TextDecoder().decode(base64UrlDecode(payloadB64))) as VerifiedIdTokenClaims;
  const normIss = expectedIssuer.replace(/\/$/, "");
  if (claims.iss.replace(/\/$/, "") !== normIss) throw new Error("Issuer mismatch");

  const audMatches = Array.isArray(claims.aud)
    ? claims.aud.includes(expectedClientId)
    : claims.aud === expectedClientId;
  if (!audMatches) throw new Error("Audience mismatch");
  if (typeof claims.exp !== "number" || claims.exp + 60 < nowSec) throw new Error("ID token expired");
  if (typeof claims.iat !== "number" || claims.iat - 60 > nowSec) throw new Error("ID token issued in future");
  if (!claims.sub) throw new Error("Missing subject");
  if (expectedNonce && claims.nonce !== expectedNonce) throw new Error("Nonce mismatch");
  return claims;
}

export function isAdminTokenLoginAvailable(env: Env): boolean {
  return Boolean(CAPABILITIES_CONFIG.auth.allowTokenLogin && env.ADMIN_ACCESS_TOKEN?.trim());
}

export async function startOidcLogin(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const returnToRaw = url.searchParams.get("return_to") ?? "/";
  const returnTo = returnToRaw.startsWith("/") && !returnToRaw.startsWith("//") ? returnToRaw : "/";
  const forceTokenMode = url.searchParams.get("mode") === "token";

  if ((!env.OIDC_CLIENT_SECRET || forceTokenMode) && isAdminTokenLoginAvailable(env)) {
    return new Response(
      renderAdminTokenLoginHtml(returnTo, Boolean(env.OIDC_CLIENT_SECRET), undefined, request),
      { status: 200, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store" } },
    );
  }

  if (!env.OIDC_CLIENT_SECRET) {
    return new Response(
      renderAuthErrorHtml(
        `${INSTANCE_CONFIG.brand.authProviderName} OIDC 尚未配置`,
        "请配置 OIDC_CLIENT_SECRET 启用单点登录，或配置 ADMIN_ACCESS_TOKEN（至少 16 位）启用免 IdP 运维令牌登录。",
        request,
        `${INSTANCE_CONFIG.brand.authProviderName} OIDC Not Configured`,
        "Configure OIDC_CLIENT_SECRET for SSO, or set ADMIN_ACCESS_TOKEN (16+ chars) to enable direct token sign-in.",
      ),
      { status: 503, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store" } },
    );
  }

  const discovery = await fetchDiscovery(env);
  const state = randomToken(24);
  const nonce = randomToken(24);
  const codeVerifier = randomToken(32);
  const codeChallenge = await sha256Base64Url(codeVerifier);

  const txPayload: OIDCTransaction = {
    state,
    nonce,
    codeVerifier,
    returnTo,
    exp: Math.floor(Date.now() / 1000) + TX_TTL_SECONDS,
  };
  const signedTx = await signPayload(env.SESSION_SECRET, JSON.stringify(txPayload));

  const authUrl = new URL(discovery.authorization_endpoint);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("client_id", env.OIDC_CLIENT_ID);
  authUrl.searchParams.set("redirect_uri", `${env.APP_ORIGIN.replace(/\/$/, "")}/auth/callback`);
  authUrl.searchParams.set("scope", "openid profile email");
  authUrl.searchParams.set("state", state);
  authUrl.searchParams.set("nonce", nonce);
  authUrl.searchParams.set("code_challenge", codeChallenge);
  authUrl.searchParams.set("code_challenge_method", "S256");

  return new Response(null, {
    status: 302,
    headers: {
      Location: authUrl.toString(),
      "Cache-Control": "private, no-store",
      "Set-Cookie": `${TX_COOKIE_NAME}=${encodeURIComponent(signedTx)}; HttpOnly; Secure; SameSite=Lax; Path=/auth; Max-Age=${TX_TTL_SECONDS}`,
    },
  });
}

export async function handleOidcCallback(
  request: Request,
  env: Env,
  onLoginSync?: (accessToken: string, email: string, nowIso: string) => Promise<void>,
): Promise<Response> {
  const url = new URL(request.url);
  const errParam = url.searchParams.get("error");
  if (errParam) {
    const desc = url.searchParams.get("error_description") ?? "OPL Cloud 拒绝了此次授权请求。";
    return new Response(renderAuthErrorHtml(`登录未通过 (${errParam})`, desc), {
      status: 403,
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store" },
    });
  }

  const code = url.searchParams.get("code") ?? "";
  const state = url.searchParams.get("state") ?? "";
  const cookies = parseCookies(request.headers.get("Cookie"));
  const signedTx = cookies[TX_COOKIE_NAME] ?? "";
  const tx = signedTx ? await verifySignedPayload<OIDCTransaction>(env.SESSION_SECRET, signedTx) : null;
  if (!tx || !code || !state || tx.exp < Math.floor(Date.now() / 1000) || !(await timingSafeEqualStrings(tx.state, state))) {
    return new Response(renderAuthErrorHtml("登录会话校验失败", "授权状态已过期或不匹配，请返回首页重试 OPL Cloud 登录。"), {
      status: 400,
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store" },
    });
  }

  if (!env.OIDC_CLIENT_SECRET) {
    return new Response(renderAuthErrorHtml("OIDC 密钥未配置", "请先配置 Worker Secret OIDC_CLIENT_SECRET。"), {
      status: 503,
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store" },
    });
  }

  const discovery = await fetchDiscovery(env);
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: `${env.APP_ORIGIN.replace(/\/$/, "")}/auth/callback`,
    client_id: env.OIDC_CLIENT_ID,
    client_secret: env.OIDC_CLIENT_SECRET,
    code_verifier: tx.codeVerifier,
  });

  const tokenResp = await fetch(discovery.token_endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
    signal: AbortSignal.timeout(8000),
  });
  if (!tokenResp.ok) {
    const bodyText = await tokenResp.text().catch(() => "");
    return new Response(
      renderAuthErrorHtml("令牌交换失败", `OPL Cloud token endpoint 返回 HTTP ${tokenResp.status}。${bodyText.slice(0, 160)}`),
      { status: 502, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store" } },
    );
  }
  const tokens = (await tokenResp.json()) as { access_token?: string; id_token?: string };
  if (!tokens.id_token) {
    return new Response(renderAuthErrorHtml("缺少 ID Token", "OPL Cloud 响应未包含 id_token。"), {
      status: 502,
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store" },
    });
  }

  let claims: VerifiedIdTokenClaims;
  try {
    const jwks = await fetchJWKS(env, discovery.jwks_uri, false);
    try {
      claims = await verifyIdTokenWithJWKS(tokens.id_token, jwks, env.OIDC_ISSUER, env.OIDC_CLIENT_ID, tx.nonce);
    } catch {
      const freshJwks = await fetchJWKS(env, discovery.jwks_uri, true);
      claims = await verifyIdTokenWithJWKS(tokens.id_token, freshJwks, env.OIDC_ISSUER, env.OIDC_CLIENT_ID, tx.nonce);
    }
  } catch (err) {
    return new Response(
      renderAuthErrorHtml("ID Token 验签失败", err instanceof Error ? err.message : "未知校验错误"),
      { status: 403, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store" } },
    );
  }

  let email = claims.email;
  let name = claims.name ?? claims.preferred_username ?? "";
  const claimsRec = claims as unknown as Record<string, unknown>;
  const claimedRole = extractConfiguredOidcRole(claimsRec, CAPABILITIES_CONFIG.auth);
  let role = claimedRole ?? "user";
  let segment = extractOidcSegmentClaim(claimsRec);
  let rawNotifEmail: unknown = claims.notification_email;
  let rawNotifVerified: unknown = claims.notification_email_verified;
  const missingProfileClaim = !email || !name || claims.notification_email === undefined || claimedRole === undefined;
  if (missingProfileClaim && tokens.access_token && discovery.userinfo_endpoint) {
    try {
      const uiResp = await fetch(discovery.userinfo_endpoint, {
        headers: { Authorization: `Bearer ${tokens.access_token}` },
        signal: AbortSignal.timeout(5000),
      });
      if (uiResp.ok) {
        const ui = (await uiResp.json()) as Record<string, unknown> & {
          email?: string;
          name?: string;
          preferred_username?: string;
          notification_email?: string;
          notification_email_verified?: boolean;
        };
        email = email ?? ui.email;
        name = name || ui.name || ui.preferred_username || "";
        role = claimedRole ?? extractConfiguredOidcRole(ui, CAPABILITIES_CONFIG.auth) ?? role;
        segment = segment ?? extractOidcSegmentClaim(ui);
        if (rawNotifEmail === undefined && ui.notification_email !== undefined) {
          rawNotifEmail = ui.notification_email;
        }
        if (rawNotifVerified === undefined && ui.notification_email_verified !== undefined) {
          rawNotifVerified = ui.notification_email_verified;
        }
      }
    } catch {
      // Fail-open when essential claims were already verified via ID token
    }
  }

  const isAdmin = Boolean(email && isAuthorizedAdmin(role, email, env));
  if (!email || (!isAdmin && !isMultiTenantLoginEnabled())) {
    const providerLabel = INSTANCE_CONFIG.brand.authProviderName;
    const roleHint = `${CAPABILITIES_CONFIG.auth.roleClaims[0] ?? "role"}=${CAPABILITIES_CONFIG.auth.adminRoleValue}`;
    return new Response(
      renderAuthErrorHtml(
        "账号无权访问管理视图",
        `当前账号未获授 ${providerLabel} 运维管理员权限 (${roleHint})，仅可访问公开可用性视图。`,
      ),
      { status: 403, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store" } },
    );
  }

  const { notificationEmail, notificationEmailVerified } = normalizeVerifiedEmail(rawNotifEmail, rawNotifVerified);
  const sid = randomToken(24);
  const sessionHash = await sha256Hex(sid);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + SESSION_TTL_SECONDS * 1000).toISOString();
  const edgeAuthDelegated = Boolean(env.PRIMARY_ORIGIN?.trim()) && env.PRIMARY_HANDLE_AUTH !== "true";

  let d1Persisted = !edgeAuthDelegated;
  if (!edgeAuthDelegated) {
    try {
      await env.DB.prepare(
        `INSERT INTO sessions (session_hash, sub, email, name, role, notification_email, notification_email_verified, oidc_access_token, created_at, expires_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`,
      )
        .bind(
          sessionHash,
          claims.sub,
          email!,
          name || email!,
          role,
          notificationEmail,
          notificationEmailVerified ? 1 : 0,
          tokens.access_token ?? null,
          nowIso,
          expiresAt,
        )
        .run();
    } catch (err) {
      if (!isD1QuotaError(err)) throw err;
      d1Persisted = false;
      console.warn(JSON.stringify({ message: "session_d1_write_quota_degraded", email }));
    }

    if (isAdmin && d1Persisted && tokens.access_token && onLoginSync) {
      try {
        await onLoginSync(tokens.access_token, email!, nowIso);
      } catch {
        // Login must remain fail-open if bound device sync fails
      }
    }
  }

  const ttlSeconds =
    edgeAuthDelegated || d1Persisted ? SESSION_TTL_SECONDS : Math.min(SESSION_TTL_SECONDS, 24 * 3600);
  const trimmedAccessToken = tokens.access_token?.trim() ?? "";
  const sealedAccessToken =
    trimmedAccessToken && trimmedAccessToken.length <= 1024
      ? await encryptSessionAccessToken(env.SESSION_SECRET, sid, trimmedAccessToken)
      : undefined;
  const sessionPayload: SignedSessionPayload = {
    v: 1,
    sid,
    sub: claims.sub,
    email: email!,
    name: name || email!,
    role,
    ...(segment ? { segment } : {}),
    notificationEmail,
    notificationEmailVerified,
    exp: Math.floor(nowMs / 1000) + ttlSeconds,
    d1Persisted,
    ...(sealedAccessToken ? { eat: sealedAccessToken } : {}),
  };
  const signedSessionToken = await signPayload(env.SESSION_SECRET, JSON.stringify(sessionPayload));

  const headers = new Headers({
    Location: tx.returnTo,
    "Cache-Control": "private, no-store",
  });
  headers.append("Set-Cookie", `${TX_COOKIE_NAME}=; HttpOnly; Secure; SameSite=Lax; Path=/auth; Max-Age=0`);
  headers.append(
    "Set-Cookie",
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(signedSessionToken)}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${ttlSeconds}`,
  );
  return new Response(null, { status: 302, headers });
}

export function hasSessionCookie(request: Request): boolean {
  const cookies = parseCookies(request.headers.get("Cookie"));
  return Boolean(cookies[SESSION_COOKIE_NAME]);
}

async function loadDbUserSession(sessionHash: string, env: Env): Promise<UserSession | null> {
  const row = await env.DB.prepare(
    `SELECT sub, email, name, role, notification_email, notification_email_verified, expires_at
     FROM sessions WHERE session_hash = ?1`,
  )
    .bind(sessionHash)
    .first<{
      sub: string;
      email: string;
      name: string;
      role: string;
      notification_email: string | null;
      notification_email_verified: number | null;
      expires_at: string;
    }>();
  if (!row || row.expires_at <= new Date().toISOString()) return null;
  const isAdmin = isAuthorizedAdmin(row.role, row.email, env);
  if (!isAdmin && !isMultiTenantLoginEnabled()) return null;
  const { notificationEmail, notificationEmailVerified } = normalizeVerifiedEmail(
    row.notification_email,
    row.notification_email_verified === 1,
  );
  const isInternal = isInternalMemberIdentity({ role: row.role, email: row.email, isAdmin }, env);
  return {
    sub: row.sub,
    email: row.email,
    name: row.name,
    role: row.role,
    isAdmin,
    isInternal,
    notificationEmail,
    notificationEmailVerified,
    expiresAt: row.expires_at,
  };
}

export async function getActiveSession(request: Request, env: Env): Promise<UserSession | null> {
  const cookies = parseCookies(request.headers.get("Cookie"));
  const raw = cookies[SESSION_COOKIE_NAME];
  if (!raw) return null;

  if (raw.includes(".")) {
    const signed = await parseSignedSession(raw, env);
    if (!signed) return null;
    const signedUser = buildSignedUserSession(signed, env);
    if (!signedUser) return null;
    if (!signed.d1Persisted) return signedUser;

    const sessionHash = await sha256Hex(signed.sid);
    try {
      const dbUser = await loadDbUserSession(sessionHash, env);
      if (!dbUser) return null;
      if (signed.segment) {
        dbUser.segment = signed.segment;
        dbUser.isInternal = isInternalMemberIdentity(
          { role: dbUser.role, email: dbUser.email, segment: signed.segment, isAdmin: dbUser.isAdmin },
          env,
        );
      }
      return dbUser;
    } catch (err) {
      if (isD1QuotaError(err)) {
        return signedUser;
      }
      throw err;
    }
  }

  try {
    return await loadDbUserSession(await sha256Hex(raw), env);
  } catch (err) {
    if (isD1QuotaError(err)) {
      return null;
    }
    throw err;
  }
}

export async function getSessionOidcAccessToken(request: Request, env: Env): Promise<string | null> {
  const cookies = parseCookies(request.headers.get("Cookie"));
  const raw = cookies[SESSION_COOKIE_NAME];
  if (!raw) return null;
  let tokenId = raw;
  if (raw.includes(".")) {
    const signed = await parseSignedSession(raw, env);
    if (!signed) return null;
    if (!buildSignedUserSession(signed, env)) return null;
    if (signed.eat) {
      const decrypted = await decryptSessionAccessToken(env.SESSION_SECRET, signed.sid, signed.eat);
      if (decrypted) return decrypted;
    }
    if (!signed.d1Persisted) return null;
    tokenId = signed.sid;
  }
  const sessionHash = await sha256Hex(tokenId);
  try {
    const row = await env.DB.prepare(
      `SELECT role, email, oidc_access_token, expires_at FROM sessions WHERE session_hash = ?1`,
    )
      .bind(sessionHash)
      .first<{ role: string; email: string; oidc_access_token: string | null; expires_at: string }>();
    if (!row || row.expires_at <= new Date().toISOString()) return null;
    const isAdmin = isAuthorizedAdmin(row.role, row.email, env);
    if (!isAdmin && !isMultiTenantLoginEnabled()) return null;
    const token = row.oidc_access_token?.trim() ?? "";
    return token || null;
  } catch (err) {
    if (isD1QuotaError(err)) return null;
    throw err;
  }
}

export async function handleLogout(request: Request, env: Env): Promise<Response> {
  const cookies = parseCookies(request.headers.get("Cookie"));
  const raw = cookies[SESSION_COOKIE_NAME];
  if (raw) {
    let tokenId: string | null = raw;
    if (raw.includes(".")) {
      const signed = await parseSignedSession(raw, env);
      tokenId = signed ? signed.sid : null;
    }
    if (tokenId) {
      const sessionHash = await sha256Hex(tokenId);
      try {
        await env.DB.prepare(`DELETE FROM sessions WHERE session_hash = ?1`).bind(sessionHash).run();
      } catch (err) {
        if (!isD1QuotaError(err)) throw err;
      }
    }
  }
  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "private, no-store",
      "Set-Cookie": `${SESSION_COOKIE_NAME}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`,
    },
  });
}

export async function handleAdminTokenLogin(request: Request, env: Env): Promise<Response> {
  if (!isAdminTokenLoginAvailable(env)) {
    return new Response(
      renderAuthErrorHtml(
        "管理令牌登录未启用",
        "请先配置 ADMIN_ACCESS_TOKEN 并在 capabilities.config.ts 中启用 allowTokenLogin。",
        request,
        "Admin Token Sign-In Disabled",
        "Configure ADMIN_ACCESS_TOKEN and enable allowTokenLogin in capabilities.config.ts first.",
      ),
      { status: 403, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store" } },
    );
  }

  const contentType = (request.headers.get("Content-Type") ?? "").toLowerCase();
  const isJson = contentType.includes("application/json");
  let providedToken = "";
  let returnToRaw = "/";

  if (isJson) {
    const body = (await request.json().catch(() => ({}))) as { token?: string; returnTo?: string };
    providedToken = String(body.token ?? "").trim();
    returnToRaw = String(body.returnTo ?? "/");
  } else {
    const form = await request.formData().catch(() => null);
    providedToken = String(form?.get("token") ?? "").trim();
    returnToRaw = String(form?.get("return_to") ?? "/");
  }

  const returnTo = returnToRaw.startsWith("/") && !returnToRaw.startsWith("//") ? returnToRaw : "/";
  const expectedToken = env.ADMIN_ACCESS_TOKEN!.trim();
  const valid =
    providedToken.length > 0 &&
    expectedToken.length >= 16 &&
    (await timingSafeEqualStrings(providedToken, expectedToken));

  if (!valid) {
    if (isJson) {
      return new Response(JSON.stringify({ error: "invalid_admin_token" }), {
        status: 401,
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, no-store" },
      });
    }
    const isEn = resolveServerUiLang(request) === "en";
    return new Response(
      renderAdminTokenLoginHtml(
        returnTo,
        Boolean(env.OIDC_CLIENT_SECRET),
        expectedToken.length < 16
          ? isEn
            ? "ADMIN_ACCESS_TOKEN must be at least 16 characters."
            : "ADMIN_ACCESS_TOKEN 长度须至少 16 位字符。"
          : isEn
            ? "Invalid ADMIN_ACCESS_TOKEN. Please verify and try again."
            : "管理令牌校验未通过，请核对后重试。",
        request,
      ),
      { status: 401, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store" } },
    );
  }

  const fallbackAllowed = env.ALLOWED_ADMIN_EMAILS?.split(",")[0]?.trim();
  const adminEmail = (
    env.ADMIN_TOKEN_EMAIL?.trim() ||
    fallbackAllowed ||
    INSTANCE_CONFIG.homeInfra.defaultOwnerEmail ||
    "admin@example.com"
  ).toLowerCase();
  const role = CAPABILITIES_CONFIG.auth.adminRoleValue;
  const sid = randomToken(24);
  const sessionHash = await sha256Hex(sid);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + SESSION_TTL_SECONDS * 1000).toISOString();
  const edgeAuthDelegated = Boolean(env.PRIMARY_ORIGIN?.trim()) && env.PRIMARY_HANDLE_AUTH !== "true";

  let d1Persisted = !edgeAuthDelegated;
  if (!edgeAuthDelegated) {
    try {
      await env.DB.prepare(
        `INSERT INTO sessions (session_hash, sub, email, name, role, notification_email, notification_email_verified, oidc_access_token, created_at, expires_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`,
      )
        .bind(sessionHash, `token:${adminEmail}`, adminEmail, "Admin", role, adminEmail, 1, null, nowIso, expiresAt)
        .run();
    } catch (err) {
      if (!isD1QuotaError(err)) throw err;
      d1Persisted = false;
    }
  }

  const ttlSeconds =
    edgeAuthDelegated || d1Persisted ? SESSION_TTL_SECONDS : Math.min(SESSION_TTL_SECONDS, 24 * 3600);
  const sessionPayload: SignedSessionPayload = {
    v: 1,
    sid,
    sub: `token:${adminEmail}`,
    email: adminEmail,
    name: "Admin",
    role,
    notificationEmail: adminEmail,
    notificationEmailVerified: true,
    exp: Math.floor(nowMs / 1000) + ttlSeconds,
    d1Persisted,
  };
  const signedSessionToken = await signPayload(env.SESSION_SECRET, JSON.stringify(sessionPayload));
  const cookieHeader = `${SESSION_COOKIE_NAME}=${encodeURIComponent(signedSessionToken)}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${ttlSeconds}`;

  if (isJson) {
    return new Response(JSON.stringify({ ok: true, redirectTo: returnTo }), {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "private, no-store",
        "Set-Cookie": cookieHeader,
      },
    });
  }

  return new Response(null, {
    status: 303,
    headers: {
      Location: returnTo,
      "Cache-Control": "private, no-store",
      "Set-Cookie": cookieHeader,
    },
  });
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function resolveServerUiLang(request?: Request): "zh-CN" | "en" {
  if (!request) return "zh-CN";
  const cookies = parseCookies(request.headers.get("Cookie"));
  const cookieLang = (cookies.opl_lang ?? "").trim().toLowerCase();
  if (cookieLang.startsWith("en")) return "en";
  if (cookieLang.startsWith("zh")) return "zh-CN";
  const acceptLang = (request.headers.get("Accept-Language") ?? "").trim().toLowerCase();
  if (acceptLang.startsWith("en")) return "en";
  return "zh-CN";
}

function resolveServerTheme(request?: Request): "light" | "dark" | "" {
  if (!request) return "";
  const cookies = parseCookies(request.headers.get("Cookie"));
  const t = (cookies.opl_theme ?? "").trim().toLowerCase();
  if (t === "light" || t === "dark") return t;
  return "";
}

function buildAuthPageBaseCss(theme: "light" | "dark" | ""): string {
  const scheme = theme === "light" ? "light" : theme === "dark" ? "dark" : "light dark";
  return `
    :root {
      color-scheme: ${scheme};
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", system-ui, sans-serif;
      --bg: light-dark(#f6f7f9, #090d14);
      --card: light-dark(rgba(255, 255, 255, 0.92), rgba(18, 24, 36, 0.92));
      --subtle: light-dark(#f1f5f9, #101725);
      --border: light-dark(#e2e8f0, #233044);
      --fg: light-dark(#0f172a, #e2e8f0);
      --muted: light-dark(#475569, #94a3b8);
      --accent: light-dark(#0369a1, #38bdf8);
      --cta-bg: light-dark(#0f172a, #e2e8f0);
      --cta-fg: light-dark(#ffffff, #0b0f17);
    }
    body {
      margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px;
      background: radial-gradient(circle at 50% 0%, color-mix(in srgb, var(--accent) 10%, transparent), transparent 58%), var(--bg);
      color: var(--fg);
    }
    main {
      width: min(448px, 100%); box-sizing: border-box; padding: 28px; border-radius: 18px;
      background: var(--card); border: 1px solid var(--border);
      backdrop-filter: blur(16px); -webkit-backdrop-filter: blur(16px);
      box-shadow: 0 18px 42px rgba(15, 23, 42, 0.1);
    }
    .brand-lockup {
      display: inline-flex; align-items: center; gap: 9px; margin-bottom: 18px;
      text-decoration: none; color: var(--fg); font-size: 0.92rem; font-weight: 650;
    }
    .brand-lockup img { border-radius: 6px; }
    .brand-icon-dark { display: none; }
    @media (prefers-color-scheme: dark) {
      :root:not([data-theme="light"]) .brand-icon-light { display: none; }
      :root:not([data-theme="light"]) .brand-icon-dark { display: inline-block; }
    }
    :root[data-theme="dark"] .brand-icon-light { display: none; }
    :root[data-theme="dark"] .brand-icon-dark { display: inline-block; }
    .brand-sep { opacity: 0.36; font-weight: 400; }
    .brand-prod { color: var(--muted); font-weight: 560; }
    h1 { margin: 0 0 8px; font-size: 1.18rem; letter-spacing: -0.015em; }
    p { margin: 0 0 18px; line-height: 1.56; color: var(--muted); font-size: 0.89rem; }
    code { padding: 1px 6px; border-radius: 5px; background: var(--subtle); border: 1px solid var(--border); font-size: 0.82rem; }
    .err {
      margin: 0 0 15px; padding: 10px 12px; border-radius: 10px; font-size: 0.85rem;
      background: light-dark(#fef2f2, #31151b); color: light-dark(#b91c1c, #fca5a5);
      border: 1px solid light-dark(#fecaca, #5c212b);
    }
    label { display: block; font-size: 0.82rem; font-weight: 620; margin-bottom: 6px; }
    input[type="password"] {
      width: 100%; box-sizing: border-box; padding: 10px 12px; border-radius: 10px;
      border: 1px solid var(--border); background: var(--subtle);
      color: inherit; font-size: 0.93rem; margin-bottom: 16px;
    }
    input[type="password"]:focus { outline: 2px solid var(--accent); outline-offset: -1px; background: var(--card); }
    .actions { display: flex; gap: 12px; align-items: center; justify-content: space-between; flex-wrap: wrap; }
    .btn-cta {
      display: inline-flex; align-items: center; justify-content: center;
      padding: 9px 18px; border-radius: 10px; border: 0; cursor: pointer; text-decoration: none;
      background: var(--cta-bg); color: var(--cta-fg); font-weight: 620; font-size: 0.88rem;
    }
    .link-muted { color: var(--muted); font-size: 0.84rem; text-decoration: none; }
    .link-muted:hover { color: var(--fg); text-decoration: underline; }
  `;
}

function renderBrandHeaderHtml(): string {
  return `<a class="brand-lockup" href="/">
    <img class="brand-icon-light" src="/opl-app-icon.webp" width="26" height="26" alt="" />
    <img class="brand-icon-dark" src="/opl-app-icon-dark.webp" width="26" height="26" alt="" />
    <span>${escapeHtml(INSTANCE_CONFIG.brand.parentName)}</span>
    <span class="brand-sep" aria-hidden="true">/</span>
    <span class="brand-prod">${escapeHtml(INSTANCE_CONFIG.brand.productName)}</span>
  </a>`;
}

function renderAdminTokenLoginHtml(
  returnTo: string,
  hasOidcFallback: boolean,
  errorMsg?: string,
  request?: Request,
): string {
  const lang = resolveServerUiLang(request);
  const isEn = lang === "en";
  const theme = resolveServerTheme(request);
  const themeAttr = theme ? ` data-theme="${theme}"` : "";
  const siteTitle = isEn
    ? INSTANCE_CONFIG.brand.siteTitleEn || INSTANCE_CONFIG.brand.siteTitle
    : INSTANCE_CONFIG.brand.siteTitle;
  const oidcHref = `/auth/login?return_to=${encodeURIComponent(returnTo)}`;
  return `<!doctype html>
<html lang="${lang}"${themeAttr}>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(isEn ? "Admin Console Sign-In" : "运维控制台登录")} — ${escapeHtml(siteTitle)}</title>
  <link rel="icon" type="image/webp" href="/opl-app-icon.webp" />
  <style>${buildAuthPageBaseCss(theme)}</style>
</head>
<body>
  <main>
    ${renderBrandHeaderHtml()}
    <h1>${escapeHtml(isEn ? "Admin Console Token Sign-In" : "运维控制台令牌登录")}</h1>
    <p>${
      isEn
        ? "Enter your deployment <code>ADMIN_ACCESS_TOKEN</code> to access operator diagnostics and alerting without an external IdP."
        : "输入部署时配置的 <code>ADMIN_ACCESS_TOKEN</code> 即可免外部身份源进入管理与告警控制台。"
    }</p>
    ${errorMsg ? `<div class="err" role="alert">${escapeHtml(errorMsg)}</div>` : ""}
    <form method="POST" action="/auth/token-login">
      <input type="hidden" name="return_to" value="${escapeHtml(returnTo)}" />
      <label for="admin-token">ADMIN_ACCESS_TOKEN</label>
      <input id="admin-token" name="token" type="password" autocomplete="current-password" required autofocus placeholder="${escapeHtml(isEn ? "Enter 16+ character admin token" : "输入至少 16 位管理令牌")}" />
      <div class="actions">
        <button type="submit" class="btn-cta">${escapeHtml(isEn ? "Sign In" : "登录控制台")}</button>
        <a class="link-muted" href="/">${escapeHtml(isEn ? "← Back to Public Status" : "← 返回公开状态页")}</a>
      </div>
    </form>
    ${
      hasOidcFallback
        ? `<p style="margin:16px 0 0;font-size:0.82rem"><a class="link-muted" href="${escapeHtml(oidcHref)}">${escapeHtml(
            isEn
              ? `Switch to ${INSTANCE_CONFIG.brand.authProviderName} OIDC Sign-In →`
              : `切换为 ${INSTANCE_CONFIG.brand.authProviderName} OIDC 单点登录 →`,
          )}</a></p>`
        : ""
    }
  </main>
</body>
</html>`;
}

function renderAuthErrorHtml(
  title: string,
  message: string,
  request?: Request,
  titleEn?: string,
  messageEn?: string,
): string {
  const lang = resolveServerUiLang(request);
  const isEn = lang === "en";
  const theme = resolveServerTheme(request);
  const themeAttr = theme ? ` data-theme="${theme}"` : "";
  const resolvedTitle = isEn && titleEn ? titleEn : title;
  const resolvedMessage = isEn && messageEn ? messageEn : message;
  const siteTitle = isEn
    ? INSTANCE_CONFIG.brand.siteTitleEn || INSTANCE_CONFIG.brand.siteTitle
    : INSTANCE_CONFIG.brand.siteTitle;
  return `<!doctype html>
<html lang="${lang}"${themeAttr}>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(resolvedTitle)} — ${escapeHtml(siteTitle)}</title>
  <link rel="icon" type="image/webp" href="/opl-app-icon.webp" />
  <style>${buildAuthPageBaseCss(theme)}</style>
</head>
<body>
  <main>
    ${renderBrandHeaderHtml()}
    <h1>${escapeHtml(resolvedTitle)}</h1>
    <p>${escapeHtml(resolvedMessage)}</p>
    <a class="btn-cta" href="/">${escapeHtml(isEn ? "Back to Status Overview" : "返回状态总览")}</a>
  </main>
</body>
</html>`;
}
