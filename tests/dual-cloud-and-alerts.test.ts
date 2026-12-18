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

  it("serves SPA HTML, app.js, split chunks, and static assets directly at the edge (X-OPL-Backend: edge-static) with inline theme boot and zero upstream fetches", async () => {
    const { EMBEDDED_ASSETS } = await import("../src/ui/embedded-assets.generated.ts");
    const db = createTestD1();
    const env = makeEnv(db, {
      PRIMARY_ORIGIN: "https://primary.example.test",
      PRIMARY_PROXY_SECRET: "shared-edge-bridge-key-0123456789",
    });

    const upstreamFetch = vi.fn(async () => new Response("should not be called", { status: 500 }));
    vi.stubGlobal("fetch", upstreamFetch);

    expect(EMBEDDED_ASSETS.indexHtml).not.toContain('src="/theme-boot.js"');
    expect(EMBEDDED_ASSETS.indexHtml).toContain("<script>");

    const chunkNames = Object.keys((EMBEDDED_ASSETS as { chunks?: Record<string, string> }).chunks ?? {});
    expect(chunkNames.length).toBeGreaterThanOrEqual(1);
    const sampleChunk = chunkNames[0]!;

    for (const reqPath of ["/", "/autocast", "/app.js?v=test", `/chunks/${sampleChunk}`, "/styles.css?v=test"]) {
      const resp = await handleWorkerFetch(new Request(`${env.APP_ORIGIN}${reqPath}`), env);
      expect(resp.status).toBe(200);
      expect(resp.headers.get("X-OPL-Backend")).toBe("edge-static");
      if (reqPath.startsWith("/chunks/")) {
        expect(resp.headers.get("Cache-Control")).toContain("immutable");
      }
    }
    expect(upstreamFetch).not.toHaveBeenCalled();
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

  it("atomically persists checks + incidents in one batch and coalesces duplicate open incidents (SM-017)", async () => {
    const { recordChecksAndIncidents } = await import("../src/storage.ts");
    const { SERVICES } = await import("../src/catalog.ts");
    const svc = SERVICES[0]!;
    const db = createTestD1();
    const batchSpy = vi.spyOn(db, "batch");

    // Seed two duplicate open incidents to verify self-healing & single-open invariant
    await db
      .prepare(
        `INSERT INTO incidents (service_id, visibility, severity, status, started_at, title, summary, fail_streak)
         VALUES (?1, ?2, 'major', 'open', '2026-12-11T00:00:00Z', 'dup-1', 's1', 2),
                (?1, ?2, 'major', 'open', '2026-12-11T00:01:00Z', 'dup-2', 's2', 2)`,
      )
      .bind(svc.id, svc.visibility)
      .run();

    await recordChecksAndIncidents(
      db,
      [
        {
          serviceId: svc.id,
          checkedAt: "2026-12-11T00:02:00Z",
          ok: false,
          state: "outage",
          statusCode: 502,
          latencyMs: 120,
          detail: {},
        },
      ],
      "2026-12-11T00:02:00Z",
    );
    expect(batchSpy).toHaveBeenCalledTimes(1);
    const openAfterFail = await db
      .prepare(`SELECT id, fail_streak FROM incidents WHERE service_id = ?1 AND status = 'open'`)
      .bind(svc.id)
      .all<{ id: number; fail_streak: number }>();
    expect(openAfterFail.results?.length).toBe(1);
    expect(openAfterFail.results?.[0]?.fail_streak).toBe(3);

    // Two consecutive OK probes must resolve all open incidents for the service
    await recordChecksAndIncidents(
      db,
      [
        {
          serviceId: svc.id,
          checkedAt: "2026-12-11T00:03:00Z",
          ok: true,
          state: "operational",
          statusCode: 200,
          latencyMs: 20,
          detail: {},
        },
        {
          serviceId: svc.id,
          checkedAt: "2026-12-11T00:04:00Z",
          ok: true,
          state: "operational",
          statusCode: 200,
          latencyMs: 18,
          detail: {},
        },
      ],
      "2026-12-11T00:04:00Z",
    );
    const openAfterRecover = await db
      .prepare(`SELECT id FROM incidents WHERE service_id = ?1 AND status = 'open'`)
      .bind(svc.id)
      .all<{ id: number }>();
    expect(openAfterRecover.results?.length).toBe(0);
  });

  it("preserves concurrent QR push bindings completed while OIDC device sync fetch is in flight (SM-027a)", async () => {
    const { getAlertSettings, syncOplCloudAccountPushDevices, upsertPushBindTarget } = await import(
      "../src/alerts/dispatcher.ts"
    );
    const db = createTestD1();
    const env = makeEnv(db, { OIDC_ISSUER: "https://id.example.test" });
    const pubA = encodeBase64UrlNoPad(x25519BasePoint(crypto.getRandomValues(new Uint8Array(32))));
    const pubB = encodeBase64UrlNoPad(x25519BasePoint(crypto.getRandomValues(new Uint8Array(32))));

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        // Simulate a concurrent QR bind finishing while external OIDC fetch is awaiting response
        await upsertPushBindTarget(
          env,
          {
            id: "qr:iphone-pro",
            name: "QR Bound iPhone",
            apnsToken: "aa".repeat(32),
            publicKey: pubA,
            sandbox: false,
            source: "qr_bind",
          },
          "qr-flow",
          "2026-12-11T01:00:01Z",
        );
        return new Response(
          JSON.stringify({
            actor_id: "usr_1",
            email: "owner@example.com",
            devices: [
              {
                device_id: "dev1",
                name: "Cloud iPad",
                apns_token: "bb".repeat(32),
                public_key: pubB,
                sandbox: false,
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }),
    );

    const res = await syncOplCloudAccountPushDevices(
      env,
      "oidc-token",
      "owner@example.com",
      "owner@example.com",
      "2026-12-11T01:00:02Z",
    );
    expect(res.ok).toBe(true);
    expect(res.syncedCount).toBe(1);
    const persisted = await getAlertSettings(env);
    expect(persisted.oplLinkPush.targets.map((t) => t.id).sort()).toEqual([
      "cloud:owner@example.com:dev1",
      "qr:iphone-pro",
    ]);
  });
});
