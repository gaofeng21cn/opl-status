import { afterEach, describe, expect, it, vi } from "vitest";
import { evaluateRuntimeEnvironment } from "../config/environment.config.ts";
import { defaultAlertSettings, deliverLocalEmailChannel, getAlertChannelStatus } from "../src/alerts/dispatcher.ts";
import { encodeBase64UrlNoPad, openOplLinkPush, sealOplLinkPush, x25519BasePoint } from "../src/alerts/hpke.ts";
import { handleWorkerFetch } from "../src/worker.ts";
import { createTestD1 } from "./d1-mock.ts";
import { makeEnv } from "./helpers.ts";

describe("Dual-Cloud Active-Passive Failover, Edge Federation, Email Fallback & HPKE Push", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("proxies traffic to PRIMARY_ORIGIN when healthy and fails over seamlessly to Standby D1 on 503", async () => {
    const standbyDb = createTestD1();
    const env = makeEnv(standbyDb, {
      PRIMARY_ORIGIN: "https://primary.example.test",
      PRIMARY_PROXY_SECRET: "shared-edge-bridge-key-0123456789",
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ ok: true, source: "primary" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );
    const primaryResp = await handleWorkerFetch(
      new Request(`${env.APP_ORIGIN}/api/status`),
      env,
    );
    expect(primaryResp.status).toBe(200);
    expect(primaryResp.headers.get("X-OPL-Backend")).toBe("primary");

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("Service Unavailable", { status: 503 })),
    );
    const fallbackResp = await handleWorkerFetch(
      new Request(`${env.APP_ORIGIN}/api/status`),
      env,
    );
    expect(fallbackResp.status).toBe(200);
    expect(fallbackResp.headers.get("X-OPL-Backend")).toBe("fallback");
    const fallbackJson = (await fallbackResp.json()) as { services: unknown[] };
    expect(Array.isArray(fallbackJson.services)).toBe(true);
  });

  it("validates /internal/edge-capability bridge auth and evaluates runtime environment without secret leakage", async () => {
    const db = createTestD1();
    const bridgeKey = "shared-edge-bridge-key-0123456789";
    const env = makeEnv(db, {
      PRIMARY_PROXY_SECRET: bridgeKey,
      ALERT_EMAIL_API_KEY: "test-mail-provider-placeholder",
    });

    const unauth = await handleWorkerFetch(
      new Request(`${env.APP_ORIGIN}/internal/edge-capability`, {
        method: "GET",
      }),
      env,
    );
    expect(unauth.status).toBe(401);

    const authHeaderKey = "Authorization";
    const authed = await handleWorkerFetch(
      new Request(`${env.APP_ORIGIN}/internal/edge-capability`, {
        method: "GET",
        headers: {
          [authHeaderKey]: `Bearer ${bridgeKey}`,
        },
      }),
      env,
    );
    expect(authed.status).toBe(200);
    const body = (await authed.json()) as {
      ok: boolean;
      capabilities: { emailProvider: string };
    };
    expect(body.ok).toBe(true);
    expect(body.capabilities.emailProvider).toBe("resend");

    const report = evaluateRuntimeEnvironment(
      makeEnv(db, {
        RUNTIME_KIND: "gcp-cloud-run",
        PRIMARY_PROXY_SECRET: bridgeKey,
        STATE_GCS_BUCKET: "status-state-bucket",
      }),
      {
        emailProvider: "cloudflare_with_resend_fallback",
        tencentBillingConfigured: false,
        apnsConfigured: true,
        oidcConfigured: true,
        edgeCacheAvailable: true,
      },
    );
    expect(report.architecture).toBe("dual-cloud");
    expect(report.edgeFederated).toBe(true);
    expect(JSON.stringify(report)).not.toContain(bridgeKey);
  });

  it("automatically falls back from Cloudflare Email Service to Resend API for unverified recipients", async () => {
    const db = createTestD1();
    const env = makeEnv(db, {
      ALERT_EMAIL_API_KEY: "test-mail-provider-placeholder",
      ALERT_EMAIL: {
        async send() {
          throw new Error("destination address is not a verified address");
        },
      },
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ id: "email_123" }), { status: 200 })),
    );

    const settings = defaultAlertSettings(env);
    settings.email.enabled = true;
    settings.email.recipients = ["ops@example.com"];

    const chanStatus = getAlertChannelStatus(env, settings);
    expect(chanStatus.email.provider).toBe("cloudflare_with_resend_fallback");
    expect(chanStatus.email.ready).toBe(true);

    const res = await deliverLocalEmailChannel(env, settings, {
      eventType: "test",
      serviceId: null,
      title: "Test Alert",
      subject: "[Test] Alert Verification",
      bodyText: "All systems test",
      bodyHtml: "<p>All systems test</p>",
    });
    expect(res.status).toBe("sent");
    expect(res.detail).toContain("Resend");
  });

  it("seals and opens RFC 9180 HPKE (X25519 + HKDF-SHA256 + AES-256-GCM) end-to-end encrypted push payloads", async () => {
    const recipientPriv = crypto.getRandomValues(new Uint8Array(32));
    const recipientPub = x25519BasePoint(recipientPriv);
    expect(recipientPub.byteLength).toBe(32);

    const message = JSON.stringify({
      v: 1,
      type: "status/alert",
      title: "Core API Degraded",
      body: "Latency exceeded threshold",
    });
    const sealed = await sealOplLinkPush(new TextEncoder().encode(message), recipientPub);
    expect(encodeBase64UrlNoPad(sealed.enc).length).toBeGreaterThan(20);

    const openedBytes = await openOplLinkPush(sealed.enc, sealed.ct, recipientPriv);
    expect(new TextDecoder().decode(openedBytes)).toBe(message);
  });
});
