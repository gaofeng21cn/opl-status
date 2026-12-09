import { afterEach, describe, expect, it, vi } from "vitest";
import { handleHttpRequest, runFullCollection } from "../src/api.ts";
import { decryptSessionAccessToken, encryptSessionAccessToken, verifyIdTokenWithJWKS } from "../src/auth/oidc.ts";
import { extractConfiguredOidcRole } from "../src/contracts/providers.ts";
import { createTestD1 } from "./d1-mock.ts";
import { makeEnv } from "./helpers.ts";

describe("Public status, Zero-IdP Admin Token auth, OIDC role claims & host ingest", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("serves /api/health and anonymous /api/status without leaking admin payloads", async () => {
    const db = createTestD1();
    const env = makeEnv(db);

    const healthResp = await handleHttpRequest(new Request(`${env.APP_ORIGIN}/api/health`), env);
    expect(healthResp.status).toBe(200);
    const healthJson = (await healthResp.json()) as { ok: boolean; service: string };
    expect(healthJson.ok).toBe(true);
    expect(healthJson.service).toBe("opl-status");

    const statusResp = await handleHttpRequest(new Request(`${env.APP_ORIGIN}/api/status?days=30`), env);
    expect(statusResp.status).toBe(200);
    const statusJson = (await statusResp.json()) as {
      authenticated: boolean;
      windowDays: number;
      services: Array<{ id: string }>;
      hosts?: unknown;
      billing?: unknown;
    };
    expect(statusJson.authenticated).toBe(false);
    expect(statusJson.windowDays).toBe(30);
    expect(statusJson.services.length).toBeGreaterThanOrEqual(1);
    expect(statusJson.hosts).toBeUndefined();
    expect(statusJson.billing).toBeUndefined();
  });

  it("supports Zero-IdP ADMIN_ACCESS_TOKEN sign-in, authenticated admin APIs, and logout", async () => {
    const db = createTestD1();
    const adminPasscode = "example-admin-passcode-16chars-ok";
    const env = makeEnv(db, {
      ADMIN_ACCESS_TOKEN: adminPasscode,
      ADMIN_TOKEN_EMAIL: "ops@example.com",
    });

    const loginPageResp = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/auth/login?return_to=%2Falerts`),
      env,
    );
    expect(loginPageResp.status).toBe(200);
    const html = await loginPageResp.text();
    expect(html).toContain('action="/auth/token-login"');
    expect(html).toContain("ADMIN_ACCESS_TOKEN");

    const badResp = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/auth/token-login`, {
        method: "POST",
        headers: {
          Origin: env.APP_ORIGIN,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ token: "wrong-value", returnTo: "/alerts" }),
      }),
      env,
    );
    expect(badResp.status).toBe(401);

    const shortEnv = makeEnv(db, { ADMIN_ACCESS_TOKEN: "short-val" });
    const shortResp = await handleHttpRequest(
      new Request(`${shortEnv.APP_ORIGIN}/auth/token-login`, {
        method: "POST",
        headers: {
          Origin: shortEnv.APP_ORIGIN,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ token: "short-val" }),
      }),
      shortEnv,
    );
    expect(shortResp.status).toBe(401);

    const okResp = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/auth/token-login`, {
        method: "POST",
        headers: {
          Origin: env.APP_ORIGIN,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ token: adminPasscode, returnTo: "/alerts" }),
      }),
      env,
    );
    expect(okResp.status).toBe(200);
    const okBody = (await okResp.json()) as { ok: boolean; redirectTo: string };
    expect(okBody).toEqual({ ok: true, redirectTo: "/alerts" });
    const setCookie = okResp.headers.get("Set-Cookie") ?? "";
    expect(setCookie).toContain("opl_status_sid=");
    expect(setCookie).toContain("HttpOnly");
    const cookiePair = setCookie.split(";")[0]!;

    const authedStatus = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/status`, {
        headers: { Cookie: cookiePair },
      }),
      env,
    );
    const authedJson = (await authedStatus.json()) as {
      authenticated: boolean;
      user?: { email: string; role: string };
      runtimeEnv?: { architecture: string };
    };
    expect(authedJson.authenticated).toBe(true);
    expect(authedJson.user?.email).toBe("ops@example.com");
    expect(authedJson.runtimeEnv?.architecture).toBe("single-runtime");

    const logoutResp = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/auth/logout`, {
        method: "POST",
        headers: { Origin: env.APP_ORIGIN, Cookie: cookiePair },
      }),
      env,
    );
    expect(logoutResp.status).toBe(200);

    const afterLogout = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/status`, {
        headers: { Cookie: cookiePair },
      }),
      env,
    );
    const afterJson = (await afterLogout.json()) as { authenticated: boolean };
    expect(afterJson.authenticated).toBe(false);
  });

  it("extracts OIDC admin role from string claims and string[] group claims & seals OIDC access tokens", async () => {
    const authCfg = { roleClaims: ["role", "groups"], adminRoleValue: "admin", allowTokenLogin: true };
    expect(extractConfiguredOidcRole({ role: "admin" }, authCfg)).toBe("admin");
    expect(extractConfiguredOidcRole({ groups: ["viewer", "Admin"] }, authCfg)).toBe("admin");
    expect(extractConfiguredOidcRole({ groups: ["engineering"] }, authCfg)).toBe("engineering");

    const sealed = await encryptSessionAccessToken("test-hmac-key-0123456789", "sid-123", "sample-oidc-access");
    const opened = await decryptSessionAccessToken("test-hmac-key-0123456789", "sid-123", sealed);
    expect(opened).toBe("sample-oidc-access");
    const wrongSid = await decryptSessionAccessToken("test-hmac-key-0123456789", "sid-other", sealed);
    expect(wrongSid).toBeNull();
  });

  it("verifies RS256 OIDC ID Tokens against JWKS and records HTTP probe incident open/resolve transitions", async () => {
    const db = createTestD1();
    const env = makeEnv(db);
    const kp = await crypto.subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["sign", "verify"],
    );
    const pubJwk = await crypto.subtle.exportKey("jwk", kp.publicKey);
    const nowSec = Math.floor(Date.now() / 1000);
    const b64u = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString("base64url");
    const header = b64u({ alg: "RS256", kid: "k1" });
    const payload = b64u({
      iss: env.OIDC_ISSUER,
      sub: "user-1",
      aud: env.OIDC_CLIENT_ID,
      iat: nowSec,
      exp: nowSec + 300,
      nonce: "n-123",
      email: "admin@example.com",
      role: "admin",
    });
    const sig = await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      kp.privateKey,
      new TextEncoder().encode(`${header}.${payload}`),
    );
    const jwt = `${header}.${payload}.${Buffer.from(sig).toString("base64url")}`;
    const verified = await verifyIdTokenWithJWKS(
      jwt,
      { keys: [{ ...pubJwk, kid: "k1", alg: "RS256" }] },
      env.OIDC_ISSUER,
      env.OIDC_CLIENT_ID,
      "n-123",
      nowSec,
    );
    expect(verified.email).toBe("admin@example.com");

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("upstream error", { status: 503 })),
    );
    await runFullCollection(env, false, "2026-12-09T00:05:00Z");
    await runFullCollection(env, false, "2026-12-09T00:10:00Z");

    let statusResp = await handleHttpRequest(new Request(`${env.APP_ORIGIN}/api/status`), env);
    let statusData = (await statusResp.json()) as {
      overallState: string;
      incidents: Array<{ status: string }>;
    };
    expect(statusData.overallState).toBe("outage");
    expect(statusData.incidents.some((i) => i.status === "open")).toBe(true);

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const u = String(input);
        if (u.includes("cloudflare-dns.com")) {
          return new Response(JSON.stringify({ Answer: [] }), { status: 200 });
        }
        return new Response("ok", { status: 200 });
      }),
    );
    await runFullCollection(env, false, "2026-12-09T00:15:00Z");
    await runFullCollection(env, false, "2026-12-09T00:20:00Z");

    statusResp = await handleHttpRequest(new Request(`${env.APP_ORIGIN}/api/status`), env);
    statusData = (await statusResp.json()) as {
      overallState: string;
      incidents: Array<{ status: string }>;
    };
    expect(statusData.overallState).toBe("operational");
    expect(statusData.incidents.every((i) => i.status === "resolved")).toBe(true);
  });
});
